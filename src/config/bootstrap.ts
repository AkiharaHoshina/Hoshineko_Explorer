/**
 * 配置的同步读取出口（v0 步 3）。
 *
 * 为什么需要这个模块：有三处读取发生在**模块求值或事件回调**里，没有
 * hook 生命周期——`main.tsx` 首帧前的缩放、`i18n` 模块加载时定语言、
 * `fileOperations` 调用时读「是否统计目录大小」。改成异步会直接改变启动
 * 行为（缩放晚一拍 → AutoSizer 初始测量为 0、文件列表不出行；语言晚一拍
 * → 首屏文案跳变）。
 *
 * 数据来源是 preload 顶层用 `sendSync('config:snapshot')` 拿到的
 * `window.electron.configSnapshot`（见 `electron/preload.ts`），**不是**
 * 再读一次磁盘——渲染层没有文件系统权限，这也正是「权威不在前端」的边界。
 *
 * 回退规则（顺序固定）：
 * 1. 没有快照（非 Electron 环境 / preload 读取异常）→ 旧 localStorage；
 * 2. 快照 `restricted`（服务模式）→ **只读白名单子集**：白名单里有键用配置值，
 *    缺键回落旧 localStorage（保住选择器自己的会话级覆盖，v0 步 6b）；
 * 3. 快照 `status === 'fresh'`（还没有配置文件，尚未迁移）→ 旧 localStorage
 *    ——此时它才是当前唯一的数据源；
 * 4. 快照 `ok` / `repaired`：键存在就用配置值，**不存在就返回调用方给的
 *    默认值**（`values` 是稀疏的：缺键 = 用户从未修改过）。
 *
 * 注意本模块**不能 import 任何有副作用的模块**：它必须能在 `i18n` 之前求值。
 */

import type { ConfigSnapshot } from '../types/electron';

/**
 * 取启动快照。
 *
 * @returns 快照；preload 未提供或格式异常时 `undefined`
 */
function snapshot(): ConfigSnapshot | undefined {
  const value = window.electron?.configSnapshot;
  return value && typeof value === 'object' ? value : undefined;
}

/**
 * 读旧 localStorage 值（仅用于「配置尚未接管」的场景）。
 *
 * @param key - 存储键（如 `settings.locale`）
 * @param fallback - 键缺失或解析失败时的返回值
 */
function readLegacy<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * 运行期值覆盖层（本窗口内存，不回盘）。
 *
 * 启动快照是**静态**的，而配置在运行期会变（本窗口写、其他窗口写、恢复默认）。
 * `fileOperations` 这类「调用时才读」的消费方如果只认快照，就会一直读到启动
 * 时刻的旧值。写入口与 `config:changed` 订阅者会把最新值同步进来。
 */
const runtimeValues = new Map<string, unknown>();

/**
 * 记录一个键的运行期最新值（写入口 / 广播订阅方调用）。
 *
 * @param key - 配置键
 * @param value - 最新值
 */
export function setRuntimeValue(key: string, value: unknown): void {
  runtimeValues.set(key, value);
}

/**
 * 清除运行期覆盖（恢复默认：该键回到「未显式设置」）。
 *
 * @param key - 配置键
 */
export function clearRuntimeValue(key: string): void {
  runtimeValues.delete(key);
}

/**
 * 同步读取一个配置键。
 *
 * @param key - 配置键（与 `electron/config/schema.ts` 的注册表同名）
 * @param fallback - 键未显式设置时的默认值（须与 schema 默认值一致）
 * @returns 配置值 / 旧存储值 / `fallback`
 */
export function syncGet<T>(key: string, fallback: T): T {
  if (runtimeValues.has(key)) return runtimeValues.get(key) as T;
  const snap = snapshot();
  // 没有快照：非 Electron 环境，旧存储是唯一数据源
  if (!snap) return readLegacy(key, fallback);
  // 服务模式（只读白名单子集）：命中白名单键用配置值；不在白名单里的键
  // （以及白名单里但用户从未设置过的键）仍回落旧存储——选择器自己的
  // 会话级覆盖（排序/分组/视图）靠它跨窗口保留。
  if (snap.restricted) {
    return Object.prototype.hasOwnProperty.call(snap.values, key)
      ? (snap.values[key] as T)
      : readLegacy(key, fallback);
  }
  // 配置尚未接管：磁盘上还没有配置文件
  if (snap.status === 'fresh') {
    return readLegacy(key, fallback);
  }
  if (Object.prototype.hasOwnProperty.call(snap.values, key)) {
    return snap.values[key] as T;
  }
  // 稀疏存储：配置里没有这个键 = 用户从未改过 → 用调用方默认值，
  // 不再回看 localStorage（迁移后被冻结的旧值不许复活）。
  return fallback;
}

/** 旧存储迁移结果：`skipped` = 还没迁移成功（无旧值 / 非 Electron / 只迁了数据键） */
let migrationOutcome: 'ok' | 'failed' | 'skipped' = 'skipped';

/**
 * 设置是否已经「迁移齐了」。
 *
 * 只有三种情况算齐：启动快照里 `settings` 文件已存在、迁移返回
 * `ALREADY_MIGRATED`、或本次迁移的旧值里确实含 `settings.*` 键。
 * 启动时先写最近访问列表会创建 `state.json`，那**不算**——否则之后再出现
 * 的设置旧值（e2e 先建窗口再种数据、旧版本并行写入）就永远迁不进去了。
 */
let settingsReady = Boolean(snapshot()?.settingsExists);

/**
 * 收集旧 localStorage 里可迁移的键值。
 *
 * 不在这里维护键清单：主进程的 `migrate` 按 schema 过滤未知键与非法值，
 * 渲染层只负责把「看起来像配置」的键原样交过去。旧存储格式是
 * `JSON.stringify(value)`（与 `useLocalStorage` 历史的写入一致）。
 *
 * @returns 键值对（解析失败的键被跳过）
 */
function collectLegacyConfig(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key) continue;
      // 只有这三类前缀属于配置（settings.* / sidebar.* / dashboard.*）
      if (!key.startsWith('settings.') && !key.startsWith('sidebar.') && !key.startsWith('dashboard.')) continue;
      const raw = localStorage.getItem(key);
      if (raw === null) continue;
      try {
        out[key] = JSON.parse(raw);
      } catch {
        // 历史脏数据（如裸字符串）：跳过，迁移层本来也会按 schema 拒绝
      }
    }
  } catch (error) {
    console.error('[config] 读取旧存储失败：', error);
  }
  return out;
}

/**
 * 执行一次旧存储迁移（收集当前 localStorage 再交给主进程）。
 *
 * 不建缓存、不判启动状态：`migrate` 只补「配置里还没有的键」，
 * `settings` 文件一存在就立刻返回 `ALREADY_MIGRATED`，所以重复调用很廉价。
 *
 * @returns 迁移结束（不抛；结果记在 `migrationOutcome`）
 */
function runMigration(): Promise<void> {
  const snap = snapshot();
  const api = window.electron;
  if (!api?.configMigrate || !snap || snap.restricted) return Promise.resolve();
  const legacy = collectLegacyConfig();
  // 旧存储没有配置键：保持 skipped，下次写入时再试（测试/旧版本可能后写）
  if (Object.keys(legacy).length === 0) {
    migrationOutcome = 'skipped';
    return Promise.resolve();
  }

  const hasSettingsKeys = Object.keys(legacy).some((key) => key.startsWith('settings.'));
  return api.configMigrate(legacy).then((result) => {
    if (result.ok) {
      if (hasSettingsKeys) {
        settingsReady = true;
        migrationOutcome = 'ok';
      }
      return;
    }
    // 设置已经迁移过（settings 文件存在）：正常路径
    if (result.code === 'ALREADY_MIGRATED') {
      settingsReady = true;
      migrationOutcome = 'ok';
      return;
    }
    migrationOutcome = 'failed';
    console.error('[config] 旧存储迁移失败：', result);
  }).catch((error) => {
    migrationOutcome = 'failed';
    console.error('[config] 旧存储迁移异常：', error);
  });
}

/** 进行中的迁移（避免并发重复提交） */
let migrationInFlight: Promise<void> | null = null;

/**
 * 保证「写入之前」旧存储已经被补齐。
 *
 * 主路径其实在 **preload**：建窗时同步迁移、迁移完再取快照，所以窗口刚起来
 * 时配置已经是完整的。这里只兜「窗口起来之后旧存储才出现键」的情况
 * （e2e 先建窗口再种 localStorage、旧版本并行运行写入）：
 *
 * - 顺序上仍然关键——迁移必须早于第一次 `config:set`。否则先写一个键会创建
 *   `settings` 文件，后续迁移被 `ALREADY_MIGRATED` 拒掉，其余旧值永久失联。
 * - 没有旧值时保持 `skipped`，下一次写入会再试，不会被一次性记忆卡死。
 *
 * @returns 迁移闸门（失败不抛，由调用方查 `hasMigrationFailed()`）
 */
export function ensureLegacyMigrated(): Promise<void> {
  if (settingsReady) return Promise.resolve();
  if (migrationInFlight) return migrationInFlight;
  migrationInFlight = runMigration().finally(() => {
    migrationInFlight = null;
  });
  return migrationInFlight;
}

/**
 * 该键在「配置或旧存储」里是否有显式的值（≠ 有默认值）。
 *
 * 用于「首次启动才播种默认值」这类判断：只看旧 localStorage 会在
 * 配置已接管后判断错——比如配置文件里有 `dashboard.pinned`、而旧存储被清空
 * （换机/导入配置），应用会误以为首次启动并用默认固定项覆盖用户列表。
 *
 * @param key - 配置键
 * @returns `true` 表示有显式值
 */
export function hasStoredValue(key: string): boolean {
  if (runtimeValues.has(key)) return true;
  const snap = snapshot();
  if (snap && !snap.restricted && snap.status !== 'fresh') {
    return Object.prototype.hasOwnProperty.call(snap.values, key);
  }
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

/**
 * 设置是否已迁移齐（写入口据此决定「是否可以立刻发 IPC」）。
 *
 * 迁移没完成时写入必须排队，否则可能先建出 `settings` 文件让迁移被拒。
 *
 * @returns `true` 表示可以直接写
 */
export function isSettingsMigrated(): boolean {
  return settingsReady;
}

/**
 * 本窗口是否应该把写入交给主进程。
 *
 * `false` 的场景：服务模式（`restricted`，偏好只是会话覆盖）、非 Electron
 * 环境、旧存储迁移失败（保守回退到旧行为）。
 *
 * @returns `true` 表示写入走 `config:set`
 */
export function isConfigWritable(): boolean {
  const snap = snapshot();
  return Boolean(snap && !snap.restricted && window.electron?.configSet);
}

/**
 * 迁移是否失败（写入口据此决定是否回退到旧存储）。
 *
 * @returns `true` 表示迁移失败过，本次会话不要把写入交给主进程
 */
export function hasMigrationFailed(): boolean {
  return migrationOutcome === 'failed';
}

/**
 * 当前配置是否已接管读取（供诊断/测试判断走的是哪条路径）。
 *
 * @returns `true` 表示 `syncGet` 会以配置文件为准
 */
export function isConfigAuthoritative(): boolean {
  const snap = snapshot();
  return Boolean(snap && !snap.restricted && snap.status !== 'fresh');
}
