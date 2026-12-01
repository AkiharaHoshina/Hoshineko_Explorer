/**
 * 配置存储（v0 步 1）：加载 / 校验 / 原子写 / 两代备份。
 *
 * **本模块不改任何 UI 行为**：步 1 没有 IPC、没有调用方，只提供可单测的
 * store。接线（`config:snapshot` / `config:set` / `config:migrate`）在步 2。
 *
 * 文件布局（`dir` 由调用方注入，真实值 = `$XDG_CONFIG_HOME/HoshinekoFM`）：
 *
 * ```
 * <dir>/config.json       设置（38 键）
 * <dir>/state.json        数据 / 系统状态（5 键：4 个数据键 + prevDefaultFileManager）
 * <dir>/config.json.bak   上一版；.bak2 上上版
 * <dir>/config.json.bad-<ts>  校验失败/解析失败时留的证据
 * ```
 *
 * 加载阶梯固定为 `主文件 → .bak → .bak2`，全都没有才算「没有配置」（status
 * `fresh`）。恢复后立刻回写主文件，并把坏文件另存为 `.bad-<ts>`（不删）。
 *
 * 设计文档：`docs/配置存储v0设计.md` §十一 / §十二。
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { cleanupTempFiles, ensurePrivateDir, readJsonFile, writeJsonAtomic } from './config/atomicFile';
import { isAllowedConfigKey, isConfigKey, configPartOf, validateAllowedValue, validateValue, type ConfigPart } from './config/schema';

/** 信封格式版本；结构变化时递增并写迁移 */
const ENVELOPE_SCHEMA = 1;
/** checksum 算法版本：2 = 先做 JSON 往返再规范化（Date 等非 JSON 值按写入后的形态计算） */
const CHECKSUM_VERSION = 2;

/** 目标文件与备份的代数（`.bak` + `.bak2`） */
const BACKUP_GENERATIONS = 2;

/**
 * 加载诊断状态。
 *
 * - `ok`：从主文件正常加载；
 * - `repaired`：主文件损坏/缺失，已从 `.bak` / `.bak2` 恢复并回写；
 * - `fresh`：目录里没有任何配置文件（首次安装或已被手动清空）。
 */
export type ConfigStatus = 'ok' | 'repaired' | 'fresh';

/** 对外快照（渲染层首帧读的就是它） */
export interface ConfigSnapshot {
  /** 加载诊断 */
  status: ConfigStatus;
  /** 单调递增的修订号；两个文件取最大值 */
  revision: number;
  /** 只含显式设置过的键（稀疏），不含默认值 */
  values: Readonly<Record<string, unknown>>;
  /** 非空表示这份配置由旧存储迁移而来（仅诊断展示，不参与逻辑） */
  migratedFrom?: 'localstorage';
  /**
   * `settings` 文件是否已存在（= 设置已经迁移过 / 写过）。
   *
   * 渲染层用它判断「还要不要再尝试从旧存储补齐设置」：`state` 文件被最近
   * 访问列表先建出来是正常现象，不能当成设置已迁移。
   */
  settingsExists: boolean;
  /**
   * 服务模式占位标记：`values` 恒为空、不可写。
   * 按 allowlist 下发 picker 需要的最小集合在 v0 步 6 接入，见设计文档 §六。
   */
  restricted?: boolean;
}

/** 单键变更广播（`config:changed` 的载荷；主进程是唯一广播者） */
export interface ConfigChange {
  /** 被写入 / 被删除的键 */
  key: string;
  /** 写入后的值（已通过 schema 校验）；`removed: true` 时缺省 */
  value?: unknown;
  /**
   * `true` = 该键已从配置里删除（恢复默认）。
   *
   * 订阅方应回到**自己声明的默认值**，而不是把 `undefined` 当值——
   * 稀疏存储里「键不存在」与「显式设成 null/默认值」是两回事。
   */
  removed?: boolean;
  /** 本次写入后的全局修订号（可用于丢弃乱序的旧消息） */
  revision: number;
}

/** 写入结果 */
export type ConfigSetResult =
  | { ok: true; revision: number }
  | {
    ok: false;
    /**
     * 失败类别：
     * - `INVALID_KEY` / `INVALID_VALUE`：校验拒绝（store 层）
     * - `REVISION_CONFLICT`：调用方版本落后（store 层）
     * - `WRITE_FAILED`：落盘异常（store 层）
     * - `ALREADY_MIGRATED`：已有配置文件，拒绝用旧值覆盖（store 层）
     * - `READ_ONLY`：服务模式不可写（IPC 层）
     * - `INVALID_PAYLOAD`：IPC 载荷格式非法（IPC 层）
     */
    code:
      | 'INVALID_KEY'
      | 'INVALID_VALUE'
      | 'REVISION_CONFLICT'
      | 'WRITE_FAILED'
      | 'ALREADY_MIGRATED'
      | 'READ_ONLY'
      | 'INVALID_PAYLOAD';
    /** 出错的键（校验类错误才有） */
    key?: string;
    /** 错误描述（校验类错误为校验器输出，其余为异常信息） */
    message?: string;
    /** 当前快照（`REVISION_CONFLICT` 时供调用方重读后重试） */
    current?: ConfigSnapshot;
  };

/** 诊断信息（`config:diagnostics` 的载荷，步 2 才暴露给渲染层） */
export interface ConfigDiagnostics {
  /** 配置目录绝对路径 */
  dir: string;
  /** 加载诊断状态 */
  status: ConfigStatus;
  /** 当前修订号 */
  revision: number;
  /** 各文件的键数量（稀疏计数，不含默认值） */
  keys: { settings: number; state: number };
  /** 存在的备份文件（按新→旧） */
  backups: string[];
  /** 解析失败 / 校验失败而被跳过的文件（含 `.bad-*`） */
  badFiles: string[];
  /** 加载时被丢弃的键（未知键或类型非法） */
  rejectedKeys: string[];
  /** 缺少 `checksum` 字段的文件（人工编辑过，仍被接受） */
  checksumMissing: string[];
  /** 上次落盘失败的异常信息（成功写入后清空） */
  lastError?: string;
}

/** 配置存储实例 */
export interface ConfigStore {
  /** 当前快照（值已深拷贝并冻结，调用方改不到内部状态） */
  snapshot(): ConfigSnapshot;
  /** 该键是否有显式设置的值（≠ 有默认值） */
  has(key: string): boolean;
  /**
   * 读取某个键的显式值。
   *
   * @param key - 配置键
   * @returns 值（深拷贝）；未显式设置时返回 `undefined`（**不**回落默认值）
   */
  get<T = unknown>(key: string): T | undefined;
  /**
   * 写入一批键（唯一写入口）。
   *
   * @param patch - 键值对；未知键/非法值整体拒绝，不产生部分写入
   * @param expectedRevision - 调用方看到的修订号；不一致返回 `REVISION_CONFLICT`
   */
  set(patch: Record<string, unknown>, expectedRevision?: number): ConfigSetResult;
  /**
   * 删除一批键（恢复默认）。
   *
   * 删的是「显式设置」这一事实：删除后该键回到 schema 默认值，且配置文件里
   * 不再保留它——稀疏存储里「缺键」才表示「用户从未改过」。文件本身保留
   * （写空 values），否则状态退回 `fresh` 会让冻结的旧 localStorage 复活。
   *
   * @param keys - 待删除的键（未知键整体拒绝）
   */
  unset(keys: string[]): ConfigSetResult;
  /**
   * 从旧存储迁移（只在没有任何配置文件时生效）。
   *
   * @param legacy - 旧 localStorage 里**实际存在且解析成功**的键值对
   */
  migrate(legacy: Record<string, unknown>): ConfigSetResult;
  /**
   * 从磁盘重新加载（仅当内容确实变化时替换内存态）。
   *
   * 服务模式（`--portal` / `--filemanager1`）是**只读观察者**：GUI 写入后
   * 它必须跟上，但绝不能写盘。因此这个方法与启动加载 `loadPart` 故意不同：
   * - 不修复（主文件缺失时不从 `.bak` 反推并回写，否则可能用旧配置覆盖
   *   GUI 刚写的新配置）；
   * - 不隔离坏文件、不改诊断计数；
   * - 解析失败时**保持现状**（瞬时坏读不能把内存态打回默认值）。
   *
   * @returns `true` 表示内存态确实发生了更新
   */
  reloadIfChanged(): boolean;
  /** 诊断信息 */
  diagnostics(): ConfigDiagnostics;
}

/** 单个文件的内部状态 */
interface PartState {
  /** 主文件绝对路径 */
  file: string;
  /** 主文件当前是否存在于磁盘（决定「有没有配置」） */
  exists: boolean;
  /** 显式设置过的键值（稀疏） */
  values: Record<string, unknown>;
  /** 该文件最近一次写入的修订号 */
  revision: number;
}

/** 两个文件的固定顺序（决定写入顺序与备份轮转） */
const PART_ORDER: readonly ConfigPart[] = ['settings', 'state'];

/** 文件名映射 */
const PART_FILES: Record<ConfigPart, string> = {
  settings: 'config.json',
  state: 'state.json',
};

/**
 * 规范化 JSON（对象键递归排序、数组保序、无空白），用于计算 checksum。
 *
 * @param value - 任意可序列化值
 * @returns 键有序的新值
 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/**
 * 计算 `values` 的校验和。
 *
 * 只覆盖 `values`，不覆盖 `revision`——否则「只改修订号」也会让内容校验失败。
 *
 * @param values - 稀疏键值表
 * @returns `sha256:<hex>`
 */
export function computeChecksum(values: Record<string, unknown>): string {
  // 关键：checksum 必须覆盖**写入文件后的 JSON 形态**。旧实现直接对内存值
  // 规范化，Date 对象会被 canonicalize 当成空对象 {}，写入文件后变成 ISO
  // 字符串 → 下次启动 checksum 永远不匹配（dashboard.recent 的 mtime 即
  // 典型受害者，表现为最近访问重启后丢失）。先做 JSON 往返再算。
  const stored = JSON.parse(JSON.stringify(values)) as Record<string, unknown>;
  const digest = createHash('sha256').update(JSON.stringify(canonicalize(stored))).digest('hex');
  return `sha256:${digest}`;
}

/**
 * 旧版 checksum（v1）：Date 对象被当成 {}。
 *
 * 已发布版本写出的文件可能是该形态；加载时兼容，避免升级后立刻把合法
 * 数据当损坏隔离（尤其是 `dashboard.recent[].mtime`）。
 */
function computeLegacyChecksum(values: Record<string, unknown>): string {
  const legacy = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(legacy);
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
        // 旧实现里 Date 的 canonicalize 结果是 {}；落盘后 Date 只剩 ISO 字符串，
        // 无法区分普通字符串，只对已知日期字段 mtime 还原。
        out[key] = key === 'mtime' && typeof v === 'string' ? {} : legacy(v);
      }
      return out;
    }
    return value;
  };
  const digest = createHash('sha256')
    .update(JSON.stringify(canonicalize(legacy(values))))
    .digest('hex');
  return `sha256:${digest}`;
}

/** 信封解析结果 */
type Envelope =
  | { ok: true; values: Record<string, unknown>; revision: number; checksumMissing: boolean }
  | { ok: false };

/**
 * 解析配置文件信封，并校验结构与 checksum。
 *
 * 规则：
 * - 缺 `checksum` → **接受**（用户手改过），由诊断记录 `checksumMissing`；
 * - `checksum` 存在但不匹配 → 视为损坏（合法 JSON 但内容被改坏）；
 * - `schema` / `values` / `revision` 结构非法 → 视为损坏。
 *
 * @param raw - `JSON.parse` 的结果
 */
function decodeEnvelope(raw: unknown): Envelope {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };
  const obj = raw as Record<string, unknown>;
  if (obj.schema !== ENVELOPE_SCHEMA) return { ok: false };
  if (typeof obj.revision !== 'number' || !Number.isInteger(obj.revision) || obj.revision < 0) {
    return { ok: false };
  }
  const values = obj.values;
  if (!values || typeof values !== 'object' || Array.isArray(values)) return { ok: false };
  const checksum = obj.checksum;
  if (checksum === undefined) {
    return {
      ok: true,
      values: values as Record<string, unknown>,
      revision: obj.revision,
      checksumMissing: true,
    };
  }
  if (typeof checksum !== 'string') return { ok: false };
  const table = values as Record<string, unknown>;
  const checksumOk = checksum === computeChecksum(table)
    // 兼容旧版（信封无 checksumVersion）：Date 字段按 {} 计算
    || (obj.checksumVersion === undefined && checksum === computeLegacyChecksum(table));
  if (!checksumOk) return { ok: false };
  return {
    ok: true,
    values: values as Record<string, unknown>,
    revision: obj.revision,
    checksumMissing: false,
  };
}

/**
 * 构造写入信封。
 *
 * @param values - 稀疏键值表
 * @param revision - 本次修订号
 */
function encodeEnvelope(values: Record<string, unknown>, revision: number): Record<string, unknown> {
  return { schema: ENVELOPE_SCHEMA, revision, checksumVersion: CHECKSUM_VERSION, checksum: computeChecksum(values), values };
}

/**
 * 创建配置存储。
 *
 * @param options.dir - 配置目录（不存在则创建，权限 0700）
 * @param options.now - 时间源（测试注入）；默认 `Date.now`
 * @returns 存储实例；首次调用任一无副作用方法时才真正读盘
 */
export function createConfigStore(options: { dir: string; now?: () => number }): ConfigStore {
  const { dir } = options;
  const now = options.now ?? Date.now;

  const parts: Record<ConfigPart, PartState> = {
    settings: { file: path.join(dir, PART_FILES.settings), exists: false, values: {}, revision: 0 },
    state: { file: path.join(dir, PART_FILES.state), exists: false, values: {}, revision: 0 },
  };

  let loaded = false;
  let repaired = false;
  let migratedFrom: 'localstorage' | undefined;
  const badFiles: string[] = [];
  const rejectedKeys = new Set<string>();
  const checksumMissing: string[] = [];
  let lastError: string | undefined;

  /**
   * 读取单个文件，按 `主文件 → .bak → .bak2` 的顺序回落。
   *
   * @param part - 目标文件状态（原地更新）
   */
  function loadPart(part: PartState): void {
    const candidates: Array<{ file: string; main: boolean }> = [
      { file: part.file, main: true },
      { file: `${part.file}.bak`, main: false },
      { file: `${part.file}.bak2`, main: false },
    ];

    for (const candidate of candidates) {
      const read = readJsonFile(candidate.file);
      if (!read.ok) {
        if (read.reason !== 'missing') {
          badFiles.push(candidate.file);
          if (candidate.main) quarantine(part.file);
        }
        continue;
      }
      const envelope = decodeEnvelope(read.value);
      if (!envelope.ok) {
        badFiles.push(candidate.file);
        if (candidate.main) quarantine(part.file);
        continue;
      }
      if (candidate.main && envelope.checksumMissing) checksumMissing.push(candidate.file);

      const values = sanitize(envelope.values);
      if (!candidate.main) {
        repaired = true;
        try {
          // 用备份内容修复主文件：不再轮转，避免把坏文件推回 .bak
          writeJsonAtomic(part.file, encodeEnvelope(values, envelope.revision), { backups: 0 });
        } catch (error) {
          lastError = `恢复 ${part.file} 失败：${String(error)}`;
        }
      }
      part.values = values;
      part.revision = envelope.revision;
      part.exists = true;
      return;
    }

    part.exists = false;
  }

  /**
   * 逐键校验：未知键/非法值丢弃并记账。
   *
   * 与快照 sanitize「任一字段非法整体丢弃」**故意相反**——配置是用户数据，
   * 丢一个键好过丢全部；只有 checksum 不匹配才算整份损坏。
   *
   * @param raw - 文件里的原始键值表
   * @returns 只含合法键的新表
   */
  function sanitize(raw: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (!isAllowedConfigKey(key)) {
        rejectedKeys.add(key);
        continue;
      }
      if (validateAllowedValue(key, value) !== null) {
        rejectedKeys.add(key);
        continue;
      }
      out[key] = value;
    }
    return out;
  }

  /**
   * 把损坏的主文件另存为 `.bad-<ts>`（**不删原文件**，用户可能手改过）。
   *
   * @param file - 主文件路径
   */
  function quarantine(file: string): void {
    try {
      if (!fs.existsSync(file)) return;
      const target = `${file}.bad-${now()}`;
      fs.copyFileSync(file, target);
      badFiles.push(target);
    } catch (error) {
      lastError = `备份损坏文件失败：${String(error)}`;
    }
  }

  /** 首次访问时加载两个文件（**只读，不创建目录**） */
  function ensureLoaded(): void {
    if (loaded) return;
    // 目录不存在 = 全新安装：此时不能为了读而把目录建出来，
    // 否则「只看一眼配置」也会在用户 ~/.config 里留下空目录。
    // 目录由第一次写入（set / migrate）负责创建。
    if (fs.existsSync(dir)) cleanupTempFiles(dir);
    for (const part of PART_ORDER) loadPart(parts[part]);
    loaded = true;
  }

  /** 当前全局修订号（两文件取最大值） */
  function currentRevision(): number {
    return Math.max(parts.settings.revision, parts.state.revision);
  }

  /** 计算加载状态 */
  function currentStatus(): ConfigStatus {
    if (repaired) return 'repaired';
    if (!parts.settings.exists && !parts.state.exists) return 'fresh';
    return 'ok';
  }

  /** 合并两个文件的稀疏值（state 在后，键不重叠，顺序仅决定输出稳定性） */
  function mergedValues(): Record<string, unknown> {
    return { ...parts.settings.values, ...parts.state.values };
  }

  /**
   * 校验一批写入：未知键 / 非法值立刻返回（不产生任何部分写入）。
   *
   * @param patch - 待写入键值对
   */
  function validatePatch(patch: Record<string, unknown>): ConfigSetResult | null {
    for (const [key, value] of Object.entries(patch)) {
      if (!isAllowedConfigKey(key)) return { ok: false, code: 'INVALID_KEY', key };
      const message = validateAllowedValue(key, value);
      if (message !== null) return { ok: false, code: 'INVALID_VALUE', key, message };
    }
    return null;
  }

  /** 当前快照（值深拷贝并冻结） */
  function snapshot(): ConfigSnapshot {
    ensureLoaded();
    const values = mergedValues();
    const result: ConfigSnapshot = {
      status: currentStatus(),
      revision: currentRevision(),
      values: Object.freeze(structuredClone(values)),
      settingsExists: parts.settings.exists,
    };
    if (migratedFrom) result.migratedFrom = migratedFrom;
    return result;
  }

  /**
   * 把「每个文件的完整 values」落盘（写入口的唯一实现，带跨文件回滚）。
   *
   * @param targets - 需要改写内容的文件 → 该文件写完后的完整 values
   */
  function commitParts(
    targets: Partial<Record<ConfigPart, Record<string, unknown>>>,
  ): ConfigSetResult {
    const touched = PART_ORDER.filter((part) => targets[part] !== undefined);
    if (touched.length === 0) return { ok: true, revision: currentRevision() };

    ensurePrivateDir(dir);
    const nextRevision = currentRevision() + 1;
    const previous = new Map<ConfigPart, PartState>();
    for (const part of touched) {
      previous.set(part, { ...parts[part], values: { ...parts[part].values } });
    }

    try {
      for (const part of touched) {
        const values = targets[part] as Record<string, unknown>;
        writeJsonAtomic(parts[part].file, encodeEnvelope(values, nextRevision), {
          backups: BACKUP_GENERATIONS,
        });
        parts[part].values = values;
        parts[part].revision = nextRevision;
        parts[part].exists = true;
      }
    } catch (error) {
      lastError = String(error);
      // 跨文件写入无法做到真正的事务：已落盘的部分回滚到写前内容（尽力而为）
      for (const part of touched) {
        const before = previous.get(part);
        if (!before) continue;
        try {
          if (before.exists) {
            writeJsonAtomic(parts[part].file, encodeEnvelope(before.values, before.revision), { backups: 0 });
          } else {
            fs.rmSync(parts[part].file, { force: true });
          }
        } catch {
          // 回滚也失败：保留 lastError，下次启动会从备份恢复
        }
        parts[part].values = before.values;
        parts[part].revision = before.revision;
        parts[part].exists = before.exists;
      }
      return { ok: false, code: 'WRITE_FAILED', message: lastError };
    }

    lastError = undefined;
    return { ok: true, revision: nextRevision };
  }

  /**
   * 写入一批键（唯一写入口）。
   *
   * @param patch - 键值对
   * @param expectedRevision - 调用方看到的修订号
   */
  function set(patch: Record<string, unknown>, expectedRevision?: number): ConfigSetResult {
    ensureLoaded();
    const invalid = validatePatch(patch);
    if (invalid) return invalid;

    if (expectedRevision !== undefined && expectedRevision !== currentRevision()) {
      return { ok: false, code: 'REVISION_CONFLICT', current: snapshot() };
    }

    // 按归属文件分组：一次 patch 可能同时触及两个文件
    const grouped: Record<ConfigPart, Record<string, unknown>> = { settings: {}, state: {} };
    for (const [key, value] of Object.entries(patch)) {
      const part = configPartOf(key);
      grouped[part][key] = value;
    }

    const targets: Partial<Record<ConfigPart, Record<string, unknown>>> = {};
    for (const part of PART_ORDER) {
      if (Object.keys(grouped[part]).length === 0) continue;
      targets[part] = { ...parts[part].values, ...grouped[part] };
    }
    return commitParts(targets);
  }

  /**
   * 删除一批键（恢复默认）。
   *
   * @param keys - 待删除的键
   */
  function unset(keys: string[]): ConfigSetResult {
    ensureLoaded();
    for (const key of keys) {
      if (!isAllowedConfigKey(key)) return { ok: false, code: 'INVALID_KEY', key };
    }

    const targets: Partial<Record<ConfigPart, Record<string, unknown>>> = {};
    for (const part of PART_ORDER) {
      const present = keys.filter(
        (key) => configPartOf(key) === part && key in parts[part].values,
      );
      if (present.length === 0) continue;
      const values = { ...parts[part].values };
      for (const key of present) delete values[key];
      targets[part] = values;
    }

    // 没有任何键处于「显式设置」状态（fresh / 已经全是默认值）：不建文件、不动 revision
    if (Object.keys(targets).length === 0) return { ok: true, revision: currentRevision() };
    return commitParts(targets);
  }

  /**
   * 从旧存储迁移。
   *
   * 只做「补齐」：`settings` 文件一旦存在就认为设置已经迁移过（返回
   * `ALREADY_MIGRATED`），否则把旧存储里**配置还没有**的键写进去；
   * 已存在的键（例如刚写入的 `dashboard.recent`）绝不被旧值覆盖。
   *
   * 为什么允许 `state` 文件已存在：应用启动时的正常写入（最近访问列表）
   * 会先创建 `state.json`，那不代表设置已经迁移过。
   *
   * @param legacy - 旧 localStorage 里实际存在且解析成功的键值对
   */
  function migrate(legacy: Record<string, unknown>): ConfigSetResult {
    ensureLoaded();
    if (parts.settings.exists) {
      return { ok: false, code: 'ALREADY_MIGRATED', current: snapshot() };
    }

    const clean: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(legacy)) {
      if (!isConfigKey(key) || validateValue(key, value) !== null) {
        rejectedKeys.add(key);
        continue;
      }
      // 已经在配置里的键（多为本次会话刚写入的状态）保持现状
      if (key in mergedValues()) continue;
      clean[key] = value;
    }
    // 旧存储里没有任何可迁移的键：保持现状，不写空文件
    if (Object.keys(clean).length === 0) return { ok: true, revision: currentRevision() };

    const result = set(clean);
    if (result.ok) migratedFrom = 'localstorage';
    return result;
  }

  /**
   * 从磁盘重载（服务模式只读观察者用）。
   *
   * 与 `loadPart` 的差别见接口注释：这里**绝不写盘**，且任何「读不到 / 解析
   * 失败」都按「保持现状」处理——GUI 用 tmp + rename 原子写，读者不会看到
   * 半截文件；真出现解析失败说明文件被外部改坏，交给下次启动的加载阶梯处理，
   * 不能因此把常驻进程的内存态打回默认值。
   *
   * 只比较主文件，不回落 `.bak`：主文件被删（用户手动回滚）就应当回到
   * `fresh`，从备份复活会把已删除的配置重新带回内存。
   */
  function reloadIfChanged(): boolean {
    ensureLoaded();
    let changed = false;
    for (const partName of PART_ORDER) {
      const part = parts[partName];
      const read = readJsonFile(part.file);
      if (!read.ok) {
        // 仅「确实不存在」接受 fresh；IO 错误 / 解析失败保持现状
        if (read.reason === 'missing' && part.exists) {
          part.exists = false;
          part.values = {};
          part.revision = 0;
          changed = true;
        }
        continue;
      }
      const envelope = decodeEnvelope(read.value);
      if (!envelope.ok) continue;
      const values = sanitize(envelope.values);
      const same = part.exists
        && part.revision === envelope.revision
        && JSON.stringify(canonicalize(part.values)) === JSON.stringify(canonicalize(values));
      if (same) continue;
      part.exists = true;
      part.values = values;
      part.revision = envelope.revision;
      changed = true;
    }
    return changed;
  }

  /** 诊断信息 */
  function diagnostics(): ConfigDiagnostics {
    ensureLoaded();
    const backups: string[] = [];
    for (const generation of ['.bak', '.bak2']) {
      for (const part of PART_ORDER) {
        const file = `${parts[part].file}${generation}`;
        if (fs.existsSync(file)) backups.push(file);
      }
    }
    const result: ConfigDiagnostics = {
      dir,
      status: currentStatus(),
      revision: currentRevision(),
      keys: {
        settings: Object.keys(parts.settings.values).length,
        state: Object.keys(parts.state.values).length,
      },
      backups,
      badFiles: [...new Set(badFiles)],
      rejectedKeys: [...rejectedKeys],
      checksumMissing: [...checksumMissing],
    };
    if (lastError) result.lastError = lastError;
    return result;
  }

  return {
    snapshot,
    has(key: string): boolean {
      ensureLoaded();
      if (!isAllowedConfigKey(key)) return false;
      return key in mergedValues();
    },
    get<T = unknown>(key: string): T | undefined {
      ensureLoaded();
      if (!isAllowedConfigKey(key)) return undefined;
      const values = mergedValues();
      if (!(key in values)) return undefined;
      return structuredClone(values[key]) as T;
    },
    set,
    unset,
    migrate,
    reloadIfChanged,
    diagnostics,
  };
}
