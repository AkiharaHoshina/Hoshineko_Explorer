/**
 * 插件宿主：目录扫描、manifest 校验、后端进程监管、UDS/JSON-RPC 通道。
 *
 * v1 范围（见 `docs/插件体系可行性报告.md` §十二）：
 * - JS 后端（`ELECTRON_RUN_AS_NODE=1` + 内置 Node）每插件一个进程；
 * - 宿主是 UDS server，插件是 client；首帧 `plugin/initialize` 带 token；
 * - 心跳、请求超时、崩溃退避重启；
 * - 配置读写经主进程（插件只能读写自己的 `plugins.<id>.*`）。
 *
 * v1.5 起支持原生后端、zip 安装、host/fs.watch 与 UI 直连通道信息下发；
 * 插件市场（索引/下载）仍属 v2。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { RpcPeer } from './rpc';
import { parsePluginManifest, type PluginManifest } from './manifest';
import { checkCompatibility, type CompatibilityResult } from './compat';
import { PermissionBroker, type PermissionAuditEvent } from './permissions';
import { ArchiveError, type InstallErrorCode } from './archive';
import {
  copyPluginTree,
  finalizeStagedTree,
  loadStagedManifest,
  prepareArchiveToStage,
} from './install';

/** 运行时状态 */
export type PluginRuntimeStatus = 'stopped' | 'starting' | 'running' | 'crashed' | 'ui-only' | 'incompatible';

/** 对渲染层的插件信息 */
export interface PluginInfo {
  manifest: PluginManifest;
  enabled: boolean;
  status: PluginRuntimeStatus;
  /** 最近一次错误（启动失败/崩溃原因） */
  error?: string;
  /** 来自 plugins-dev.json 的开发插件（only GUI） */
  dev?: boolean;
  /** 开发 generation（UI URL 缓存失效/后端重启用） */
  devGeneration?: number;
  /** 安装/更新序号（每次同 id 更新 +1；UI 缓存失效） */
  revision?: number;
}

/** 安装失败（`code` 供渲染层 i18n；`error` 保留具体细节） */
export interface PluginInstallFailure {
  error: string;
  code: InstallErrorCode;
}

/** 宿主依赖注入：配置与通知由 main.ts 提供 */
export interface PluginHostOptions {
  /** 只读配置值（用于握手与 host/config.get） */
  getConfigValue: (key: string) => unknown;
  /** 写入插件自己的配置键；返回错误消息或 null */
  setConfigValue: (key: string, value: unknown) => string | null;
  /** 宿主 toast（host/notification.show / 插件崩溃提示） */
  notify: (message: string) => void;
  /** 运行状态变化（渲染层刷新列表） */
  onChange: () => void;
  /** 插件目录根：<XDG_DATA_HOME>/HoshinekoFM/plugins */
  pluginsDir: string;
  /** 插件可写数据根：<XDG_DATA_HOME>/HoshinekoFM/plugins-data */
  dataDir: string;
  /** 插件启用状态文件（<XDG_CONFIG_HOME>/HoshinekoFM/plugins-state.json） */
  stateFile: string;
  /** 语言（握手；取 settings.locale 的生效值） */
  locale: () => string;
  /** 宿主应用版本（`engines.hoshineko` 门控用；main.ts 传 `app.getVersion()`） */
  hostVersion: () => string;
  /** 插件后端主动推给 UI 的消息（plugin/ui.message） */
  onMessage?: (pluginId: string, payload: unknown) => void;
  /** 开发插件注册表（GUI only；不传则禁用 dev 插件） */
  devRegistryFile?: string;
  /** 权限审计回调（拒绝/兼容放行） */
  onPermissionAudit?: (event: PermissionAuditEvent) => void;
}

/** 单个插件的运行实例 */
interface PluginRuntime {
  info: PluginInfo;
  dir: string;
  peer: RpcPeer | null;
  socket: net.Server | null;
  child: ChildProcess | null;
  socketPath: string | null;
  token: string | null;
  /** 插件自行监听的 UI 直连 socket（v1.5；插件可选实现） */
  uiSocketPath: string | null;
  uiToken: string | null;
  heartbeat: ReturnType<typeof setInterval> | null;
  restartTimer: ReturnType<typeof setTimeout> | null;
  /** 60s 窗口内的崩溃次数（退避上限 3） */
  crashTimes: number[];
  /** 主动停止中：不触发自动重启 */
  stopping: boolean;
  /** host/fs.watch 的目录监听句柄 */
  watchers: Map<string, fs.FSWatcher>;
  /** 开发插件 generation（undefined = 安装目录插件） */
  devGeneration?: number;
  /** 安装/更新序号（每次同 id 更新 +1；UI 缓存失效） */
  revision: number;
}

/** 安装 staging 目录前缀：`.` 开头，`list()` 会跳过，不会被当成插件 */
const STAGING_PREFIX = '.staging-';
/** staging 残留的清理阈值（1 小时） */
const STAGING_MAX_AGE_MS = 60 * 60 * 1000;
/** zip 安装的 wall time 上限（与 archive.ts 的默认 timeoutMs 一致） */
const INSTALL_TIMEOUT_MS = 120_000;
/** 目录安装上限放宽（受慢速磁盘/大目录影响，但仍需有界） */
const DIRECTORY_INSTALL_TIMEOUT_MS = 300_000;

/** 组合调用方取消信号与安装总超时 */
function installDeadline(signal: AbortSignal | undefined, timeoutMs = INSTALL_TIMEOUT_MS): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** 协议/API 版本（v1） */
export const PLUGIN_PROTOCOL_VERSION = 1;
export const PLUGIN_API_VERSION = '1.0.0';

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    return null;
  }
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

/** 安装错误 → 面向用户的失败对象（归档错误直接展示，其它补上下文） */
function toInstallFailure(error: unknown): PluginInstallFailure {
  if (error instanceof ArchiveError) return { error: error.message, code: error.code };
  return { error: `安装失败：${(error as Error)?.message ?? String(error)}`, code: 'io' };
}

/** 插件 id 只允许安全字符；扫描时已校验，这里再做一道路径安全 */
function safeDirName(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]/g, '_');
}

/** dev 注册表条目（CLI 写入；host 只读）。 */
interface DevRegistryEntry {
  out: string;
  generation: number;
}

/** 读取 dev 注册表；坏文件/坏条目静默跳过。 */
function readDevRegistry(file: string | undefined): Map<string, DevRegistryEntry> {
  const out = new Map<string, DevRegistryEntry>();
  if (!file) return out;
  const raw = readJson(file);
  if (!raw || typeof raw !== 'object') return out;
  const plugins = (raw as { plugins?: unknown }).plugins;
  if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins)) return out;
  for (const [id, value] of Object.entries(plugins)) {
    if (!value || typeof value !== 'object') continue;
    const entry = value as Record<string, unknown>;
    if (typeof entry.out !== 'string' || !entry.out || !path.isAbsolute(entry.out)) continue;
    const generation = typeof entry.generation === 'number' && Number.isFinite(entry.generation)
      ? Math.floor(entry.generation)
      : 0;
    out.set(id, { out: entry.out, generation });
  }
  return out;
}

/**
 * 插件管理器。
 */
export class PluginHost {
  private readonly runtimes = new Map<string, PluginRuntime>();
  private readonly enabled = new Set<string>();
  private readonly opts: PluginHostOptions;
  private stateLoaded = false;
  private devWatch: fs.StatWatcher | null = null;
  private devWatchTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: PluginHostOptions) {
    this.opts = opts;
  }

  /** 扫描插件目录并加载启用状态（幂等） */
  list(): PluginInfo[] {
    this.ensureStateLoaded();
    const found = new Map<string, { manifest: PluginManifest; dir: string; devGeneration?: number }>();
    if (fs.existsSync(this.opts.pluginsDir)) {
      for (const entry of fs.readdirSync(this.opts.pluginsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        // 安装中的 staging 目录不是插件（也不是用户可安装的目录）
        if (entry.name.startsWith('.')) continue;
        const dir = path.join(this.opts.pluginsDir, entry.name);
        const result = parsePluginManifest(readJson(path.join(dir, 'manifest.json')));
        if (!result.ok) continue;
        found.set(result.manifest.id, { manifest: result.manifest, dir });
      }
    }

    // 开发插件注册表：GUI 专用；dev 条目覆盖同 id 安装目录（MVP 语义）
    const devEntries = readDevRegistry(this.opts.devRegistryFile);
    for (const [id, entry] of devEntries) {
      const dir = path.resolve(entry.out);
      const result = parsePluginManifest(readJson(path.join(dir, 'manifest.json')));
      if (!result.ok || result.manifest.id !== id) continue;
      found.set(id, { manifest: result.manifest, dir, devGeneration: entry.generation });
    }

    for (const id of [...this.runtimes.keys()]) {
      if (!found.has(id)) {
        this.stopPlugin(id);
        this.runtimes.delete(id);
      }
    }

    const infos: PluginInfo[] = [];
    for (const [id, { manifest, dir, devGeneration }] of found) {
      const existing = this.runtimes.get(id);
      if (existing) {
        const devChanged = existing.devGeneration !== devGeneration || existing.dir !== dir;
        existing.info.manifest = manifest;
        existing.dir = dir;
        existing.devGeneration = devGeneration;
        existing.info.dev = devGeneration !== undefined;
        existing.info.devGeneration = devGeneration;
        // 门控：清单变化后即时反映兼容性
        const compat = this.checkManifest(manifest);
        if (!compat.ok) {
          existing.info.status = 'incompatible';
          existing.info.error = compat.message;
        } else if (existing.info.status === 'incompatible') {
          existing.info.status = manifest.backend ? 'stopped' : 'ui-only';
          existing.info.error = undefined;
        }
        if (devChanged && existing.info.enabled) this.restartRuntime(existing);
        infos.push(existing.info);
        continue;
      }
      const compat = this.checkManifest(manifest);
      const runtime: PluginRuntime = {
        info: {
          manifest,
          enabled: this.enabled.has(id),
          status: compat.ok ? (manifest.backend ? 'stopped' : 'ui-only') : 'incompatible',
          ...(compat.ok ? {} : { error: compat.message }),
          dev: devGeneration !== undefined,
          ...(devGeneration !== undefined ? { devGeneration } : {}),
          revision: 0,
        },
        dir,
        devGeneration,
        revision: 0,
        peer: null,
        socket: null,
        child: null,
        socketPath: null,
        token: null,
        uiSocketPath: null,
        uiToken: null,
        heartbeat: null,
        restartTimer: null,
        crashTimes: [],
        stopping: false,
        watchers: new Map(),
      };
      this.runtimes.set(id, runtime);
      if (runtime.info.enabled && compat.ok) this.startPlugin(id);
      infos.push(runtime.info);
    }
    return infos.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  }

  /** 启动所有已启用插件（应用 ready 后调用） */
  startAll(): void {
    for (const info of this.list()) {
      if (info.enabled) this.startPlugin(info.manifest.id);
    }
    this.watchDevRegistry();
  }

  /** 设置启用状态并启停 */
  setEnabled(id: string, enabled: boolean): PluginInfo | null {
    this.ensureStateLoaded();
    const runtime = this.runtimes.get(id) ?? this.loadRuntime(id);
    if (!runtime) return null;
    runtime.info.enabled = enabled;
    if (enabled) this.enabled.add(id);
    else this.enabled.delete(id);
    this.saveState();
    if (enabled) this.startPlugin(id);
    else this.stopPlugin(id);
    this.opts.onChange();
    return runtime.info;
  }

  /** 渲染层调用插件后端方法 */
  async call(id: string, method: string, params?: unknown): Promise<unknown> {
    const runtime = this.runtimes.get(id);
    if (!runtime?.peer) throw new Error('插件后端未运行');
    return runtime.peer.request(method, params);
  }

  /** 读插件配置（缺省回落 manifest 设置默认值） */
  getConfig(id: string, key: string): unknown {
    const runtime = this.runtimes.get(id);
    const settingId = key.startsWith(`plugins.${id}.`) ? key.slice(`plugins.${id}.`.length) : key;
    const setting = runtime?.info.manifest.contributes.settings.find((s) => s.id === settingId);
    const full = `plugins.${id}.${settingId}`;
    const stored = this.opts.getConfigValue(full);
    return stored === undefined ? setting?.default : stored;
  }

  /** 写插件配置（只允许自己的命名空间） */
  setConfig(id: string, key: string, value: unknown): string | null {
    const runtime = this.runtimes.get(id);
    if (!runtime) return '插件不存在';
    const settingId = key.startsWith(`plugins.${id}.`) ? key.slice(`plugins.${id}.`.length) : key;
    if (!settingId || settingId.includes('/') || settingId.includes('..')) return '非法键';
    const full = `plugins.${id}.${settingId}`;
    const error = this.opts.setConfigValue(full, value);
    if (error) return error;
    // 只通知目标插件：短键 `{key,value}` 没有 pluginId，广播会给别的插件写入错误快照
    this.runtimes.get(id)?.peer?.notify('event/configChanged', { key: settingId, value });
    this.opts.onChange();
    return null;
  }

  /**
   * 从目录安装插件。
   *
   * P0-C 起与 zip 共用同一套校验：限额/符号链接/严格 manifest/入口存在/integrity。
   * 先把内容复制到插件目录下的私有 staging，全部通过后再 `rename` 提升——失败不会
   * 留下半装好的目录，也不会让 `list()` 看到未完成的内容。
   *
   * @param sourceDir - 用户选择的插件目录。
   * @param options - 取消信号。
   * @returns 安装后的插件信息，或面向用户的错误。
   */
  async installFromDirectory(
    sourceDir: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<PluginInfo | PluginInstallFailure> {
    const abs = path.resolve(sourceDir);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(abs);
    } catch {
      return { error: '目录不存在', code: 'not-found' };
    }
    if (stat.isSymbolicLink()) return { error: '插件目录不能是符号链接', code: 'unsafe-path' };
    if (!stat.isDirectory()) return { error: '不是目录', code: 'invalid-argument' };

    const signal = installDeadline(options.signal, DIRECTORY_INSTALL_TIMEOUT_MS);
    let stage: string | null = null;
    try {
      this.assertNotCancelled(signal, DIRECTORY_INSTALL_TIMEOUT_MS);
      // 预检只用于快速失败；复制完成后会以 staging 内的 manifest 为准重新校验
      await loadStagedManifest(abs, (m) => this.checkManifest(m));

      stage = this.createStagingDir();
      const files = await copyPluginTree(abs, stage, { signal });
      this.assertNotCancelled(signal, DIRECTORY_INSTALL_TIMEOUT_MS);
      // 权威 manifest 来自真正落盘的 staging，避免「源目录在安装期间被改写」
      const { manifest, warnings } = await loadStagedManifest(stage, (m) => this.checkManifest(m));
      warnings.push(...(await finalizeStagedTree(stage, manifest, files, { signal })));
      this.assertNotCancelled(signal, DIRECTORY_INSTALL_TIMEOUT_MS);
      const result = this.commitStage(stage, manifest, warnings);
      if (result.committed) stage = null;
      return result.error
        ? { error: result.error, code: result.code ?? 'unknown' }
        : (result.info as PluginInfo);
    } catch (error) {
      return toInstallFailure(error);
    } finally {
      if (stage) this.removeStaging(stage);
    }
  }

  /**
   * 从 zip 安装（v1.5，P0-C 起严格校验）。
   *
   * 顺序：解析中央目录并校验路径/限额/类型 → 读 manifest 并做兼容门控 →
   * 解压到 staging（边写边计数/哈希）→ 入口/权限/integrity 校验 → `rename` 提升。
   * 任何一步失败都会删除 staging，不会写出插件目录。
   *
   * @param zipPath - zip 路径。
   * @param options - 取消信号（渲染层「取消安装」）。
   * @returns 安装后的插件信息，或面向用户的错误。
   */
  async installFromArchive(
    zipPath: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<PluginInfo | PluginInstallFailure> {
    const abs = path.resolve(zipPath);
    if (!abs.toLowerCase().endsWith('.zip')) return { error: '仅支持 .zip', code: 'invalid-argument' };
    const signal = installDeadline(options.signal);
    let stage: string | null = null;
    try {
      stage = this.createStagingDir();
      const { manifest, warnings } = await prepareArchiveToStage({
        zipPath: abs,
        stageDir: stage,
        signal,
        checkCompatibility: (m) => this.checkManifest(m),
      });
      this.assertNotCancelled(signal);
      const result = this.commitStage(stage, manifest, warnings);
      if (result.committed) stage = null;
      return result.error
        ? { error: result.error, code: result.code ?? 'unknown' }
        : (result.info as PluginInfo);
    } catch (error) {
      return toInstallFailure(error);
    } finally {
      if (stage) this.removeStaging(stage);
    }
  }

  /**
   * 把 staging 原子提升为正式插件目录，并刷新插件列表。
   *
   * 明确区分「提交」与「刷新」：只有 rename 成功才算 committed（调用方交出 staging
   * 所有权）；rename 失败保留 staging 给调用方清理。提交后 `list()` 异常不再伪装成
   * 「未安装」，而是提示重新打开设置页。
   *
   * @param stage - 已通过全部校验的 staging 目录。
   * @param manifest - 已校验 manifest。
   * @param warnings - 安装提示（通过 toast 告知）。
   * @returns 安装结果（`committed` 表示 staging 已变成正式目录）。
   */
  private commitStage(
    stage: string,
    manifest: PluginManifest,
    warnings: string[],
  ): { committed: boolean; info?: PluginInfo; error?: string; code?: InstallErrorCode } {
    const target = path.join(this.opts.pluginsDir, safeDirName(manifest.id));
    const runtime = this.runtimes.get(manifest.id);
    const hadExisting = fs.existsSync(target);
    const backup = hadExisting
      ? path.join(this.opts.pluginsDir, `.old-${safeDirName(manifest.id)}-${randomUUID()}`)
      : null;
    // 先移走旧目录，再提升 staging；失败时恢复旧目录，保证不会留下“半更新”
    if (backup) {
      try {
        fs.renameSync(target, backup);
      } catch (error) {
        return { committed: false, error: `更新失败：无法移走旧版本（${(error as Error).message}）`, code: 'io' };
      }
    }
    try {
      fs.renameSync(stage, target);
    } catch (error) {
      if (backup) {
        try { fs.renameSync(backup, target); } catch { /* 恢复失败时保留备份供人工处理 */ }
      }
      return { committed: false, error: `安装失败：${(error as Error).message}`, code: 'io' };
    }
    if (backup) {
      try { fs.rmSync(backup, { recursive: true, force: true }); } catch { /* 旧版本清理失败不影响新版本 */ }
    }
    if (runtime) {
      runtime.revision += 1;
      runtime.info.revision = runtime.revision;
    }

    // rename 成功即已提交：后续刷新/通知失败都不能再退回「未安装」
    let info: PluginInfo | null;
    try {
      info = this.list().find((p) => p.manifest.id === manifest.id) ?? null;
    } catch (error) {
      return {
        committed: true,
        error: `已安装到插件目录，但刷新插件列表失败：${(error as Error).message}；请重新打开设置页`,
        code: 'refresh',
      };
    }
    if (!info) {
      return {
        committed: true,
        error: '已安装到插件目录，但刷新插件列表失败；请重新打开设置页',
        code: 'refresh',
      };
    }
    if (runtime) info.revision = runtime.revision;
    // 已启用的插件更新后重启后端并广播；UI 用 revision 绕过 import 缓存。
    if (runtime?.info.enabled) this.restartRuntime(runtime);
    if (warnings.length > 0) {
      try {
        this.opts.notify(warnings.join('；'));
      } catch {
        // 提示失败不影响安装结果
      }
    }
    return { committed: true, info };
  }

  /** 创建插件目录下的私有 staging（同一文件系统，便于原子 rename） */
  private createStagingDir(): string {
    ensureDir(this.opts.pluginsDir);
    this.cleanupStaging();
    return fs.mkdtempSync(path.join(this.opts.pluginsDir, STAGING_PREFIX));
  }

  /** 删除 staging（失败/取消路径） */
  private removeStaging(stage: string): void {
    try {
      fs.rmSync(stage, { recursive: true, force: true });
    } catch {
      /* 清理失败不影响安装结果，残留由 cleanupStaging 兜底 */
    }
  }

  /** 清理超过 1 小时的 staging 残留（进程崩溃/强杀留下的） */
  private cleanupStaging(): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.opts.pluginsDir, { withFileTypes: true });
    } catch {
      return;
    }
    const cutoff = Date.now() - STAGING_MAX_AGE_MS;
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith(STAGING_PREFIX)) continue;
      const abs = path.join(this.opts.pluginsDir, entry.name);
      try {
        if (fs.statSync(abs).mtimeMs < cutoff) this.removeStaging(abs);
      } catch {
        /* 并发安装/已删除：忽略 */
      }
    }
  }

  /** 取消/超时检查（异步步骤之间以及提交前的兜底） */
  private assertNotCancelled(signal: AbortSignal | undefined, timeoutMs = INSTALL_TIMEOUT_MS): void {
    if (!signal?.aborted) return;
    const reason = signal.reason as { name?: string } | undefined;
    if (reason?.name === 'TimeoutError') {
      throw new ArchiveError(`安装超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`, 'timeout');
    }
    throw new ArchiveError('安装已取消', 'aborted');
  }

  /** 卸载插件（删安装目录；数据目录按约定保留） */
  uninstall(id: string): { ok: true } | { ok: false; error: string } {
    const runtime = this.runtimes.get(id) ?? this.loadRuntime(id);
    if (!runtime) return { ok: false, error: '插件不存在' };
    this.stopPlugin(id);
    try {
      fs.rmSync(runtime.dir, { recursive: true, force: true });
    } catch (error) {
      return { ok: false, error: `删除失败：${(error as Error).message}` };
    }
    this.runtimes.delete(id);
    this.enabled.delete(id);
    this.saveState();
    this.opts.onChange();
    return { ok: true };
  }

  /**
   * UI 直连通道信息（v1.5）：插件后端可在 `HOSHINEKO_PLUGIN_UI_SOCKET`
   * 上自行监听，preload 用返回的路径/token 直接建立 UDS；不经过宿主 RPC。
   */
  getDirectChannel(id: string): { path: string; token: string } | null {
    const runtime = this.runtimes.get(id);
    if (!runtime?.uiSocketPath || !runtime.uiToken) return null;
    return { path: runtime.uiSocketPath, token: runtime.uiToken };
  }

  /** 插件目录（协议处理用） */
  getPluginDir(id: string): string | null {
    return this.runtimes.get(id)?.dir ?? null;
  }

  /** 向所有运行中的插件广播事件 */
  /** 停止所有插件并清理 socket（退出用） */
  stopAll(): void {
    if (this.devWatch) {
      fs.unwatchFile(this.opts.devRegistryFile ?? '', this.onDevRegistryChanged);
      this.devWatch = null;
    }
    if (this.devWatchTimer) {
      clearTimeout(this.devWatchTimer);
      this.devWatchTimer = null;
    }
    for (const id of [...this.runtimes.keys()]) this.stopPlugin(id);
  }

  /** 监听 dev 注册表（CLI link/dev 写入），变更后重扫并广播。 */
  private watchDevRegistry(): void {
    const file = this.opts.devRegistryFile;
    if (!file || this.devWatch) return;
    this.devWatch = fs.watchFile(file, { interval: 300 }, this.onDevRegistryChanged);
  }

  /** dev 注册表变化回调（节流，避免构建产生多次重扫）。 */
  private readonly onDevRegistryChanged = (): void => {
    if (this.devWatchTimer) clearTimeout(this.devWatchTimer);
    this.devWatchTimer = setTimeout(() => {
      this.devWatchTimer = null;
      this.list();
      this.opts.onChange();
    }, 150);
  };

  /** 启用状态文件 */
  private ensureStateLoaded(): void {
    if (this.stateLoaded) return;
    this.stateLoaded = true;
    const raw = readJson(this.opts.stateFile);
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const list = (raw as { enabled?: unknown }).enabled;
      if (Array.isArray(list)) {
        for (const id of list) {
          if (typeof id === 'string') this.enabled.add(id);
        }
      }
    }
  }

  private saveState(): void {
    try {
      ensureDir(path.dirname(this.opts.stateFile));
      const tmp = `${this.opts.stateFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ enabled: [...this.enabled].sort() }, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.opts.stateFile);
    } catch {
      /* 状态落盘失败只影响下次启动的启用集合，不阻塞本次 */
    }
  }

  /** 按 id 建立 runtime（list 未扫描时使用） */
  private loadRuntime(id: string): PluginRuntime | null {
    this.list();
    return this.runtimes.get(id) ?? null;
  }

  /**
   * 清单与当前宿主的兼容性检查（`apiVersion` + `engines.hoshineko`）。
   *
   * @param manifest - 已校验的 manifest。
   * @returns 兼容结果；不兼容时 message 面向用户。
   */
  private checkManifest(manifest: PluginManifest): CompatibilityResult {
    return checkCompatibility(manifest, {
      hostVersion: this.opts.hostVersion(),
      hostApiVersion: PLUGIN_API_VERSION,
    });
  }

  /**
   * 重启一个运行中的插件（dev generation 变化）：更新 info 后停旧进程，
   * 等其退出再启动。子进程退出事件会先由 startPlugin 注册的处理器清空。
   */
  private restartRuntime(runtime: PluginRuntime): void {
    const id = runtime.info.manifest.id;
    const child = runtime.child;
    this.stopPlugin(id);
    const start = (): void => {
      if (!runtime.info.enabled) return;
      runtime.stopping = false;
      this.startPlugin(id);
      this.opts.onChange();
    };
    if (child && child.exitCode === null && child.signalCode === null) {
      child.once('exit', start);
    } else {
      start();
    }
  }

  /** 启动一次后端进程 */
  private startPlugin(id: string): void {
    const runtime = this.runtimes.get(id);
    if (!runtime || !runtime.info.manifest.backend) return;
    const compat = this.checkManifest(runtime.info.manifest);
    if (!compat.ok) {
      runtime.info.status = 'incompatible';
      runtime.info.error = compat.message;
      this.opts.onChange();
      return;
    }
    if (runtime.child || runtime.info.status === 'starting') return;
    runtime.stopping = false;
    runtime.info.status = 'starting';
    runtime.info.error = undefined;
    this.opts.onChange();

    const backend = runtime.info.manifest.backend;
    const entry = path.resolve(runtime.dir, backend.entry);
    if (!entry.startsWith(runtime.dir + path.sep) || !fs.existsSync(entry)) {
      runtime.info.status = 'crashed';
      runtime.info.error = '后端入口不存在';
      this.opts.onChange();
      return;
    }

    // 每次启动使用唯一 socket，避免旧连接/残留路径干扰
    const runtimeRoot = process.env.XDG_RUNTIME_DIR
      ? path.join(process.env.XDG_RUNTIME_DIR, 'hoshineko', String(process.pid))
      : path.join(os.tmpdir(), `hoshineko-${process.getuid?.() ?? 'user'}`, String(process.pid));
    ensureDir(runtimeRoot);
    const socketPath = path.join(runtimeRoot, `${safeDirName(id)}-${randomBytes(4).toString('hex')}.sock`);
    runtime.socketPath = socketPath;
    runtime.token = randomBytes(32).toString('hex');
    runtime.uiSocketPath = path.join(runtimeRoot, `${safeDirName(id)}-ui-${randomBytes(4).toString('hex')}.sock`);
    runtime.uiToken = randomBytes(32).toString('hex');
    const token = runtime.token;
    const uiSocketPath = runtime.uiSocketPath;
    const uiToken = runtime.uiToken;

    const server = net.createServer((socket) => {
      if (runtime.peer) {
        socket.destroy();
        return;
      }
      runtime.peer = new RpcPeer(socket, (method, params) => this.handleHostRequest(runtime, method, params));
      runtime.peer.request('plugin/initialize', {
        protocolVersion: PLUGIN_PROTOCOL_VERSION,
        apiVersion: PLUGIN_API_VERSION,
        token,
        pluginId: id,
        instanceId: randomUUID(),
        locale: this.opts.locale(),
        config: this.configSnapshotFor(id),
        permissions: runtime.info.manifest.permissions,
      }).then(() => {
        runtime.info.status = 'running';
        runtime.info.error = undefined;
        runtime.peer?.notify('plugin/activate');
        this.opts.onChange();
        this.broadcastConfigSnapshot(id);
      }).catch((error) => {
        runtime.info.status = 'crashed';
        runtime.info.error = `初始化失败：${(error as Error).message}`;
        this.opts.notify(`${runtime.info.manifest.name} 初始化失败`);
        this.opts.onChange();
        this.teardownRuntime(runtime);
      });
    });
    runtime.socket = server;
    server.on('error', (error) => {
      runtime.info.status = 'crashed';
      runtime.info.error = `UDS 监听失败：${error.message}`;
      this.opts.onChange();
    });
    server.listen(socketPath);

    const dataDir = path.join(this.opts.dataDir, safeDirName(id));
    ensureDir(dataDir);
    const isNative = backend.kind === 'native';
    if (isNative) {
      try {
        fs.accessSync(entry, fs.constants.X_OK);
      } catch {
        runtime.info.status = 'crashed';
        runtime.info.error = '原生后端不可执行（缺少 X_OK）';
        this.teardownRuntime(runtime);
        this.opts.onChange();
        return;
      }
    }
    let child: ChildProcess;
    try {
      child = spawn(isNative ? entry : process.execPath, isNative ? [] : [entry], {
        cwd: runtime.dir,
        env: {
          ...process.env,
          ...(isNative ? {} : { ELECTRON_RUN_AS_NODE: '1' }),
          HOSHINEKO_PLUGIN_TOKEN: token,
          HOSHINEKO_PLUGIN_ID: id,
          HOSHINEKO_PLUGIN_SOCKET: socketPath,
          HOSHINEKO_PLUGIN_DATA_DIR: dataDir,
          HOSHINEKO_PLUGIN_UI_SOCKET: uiSocketPath,
          HOSHINEKO_PLUGIN_UI_TOKEN: uiToken,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      runtime.info.status = 'crashed';
      runtime.info.error = `启动失败：${(error as Error).message}`;
      this.teardownRuntime(runtime);
      this.opts.onChange();
      return;
    }
    runtime.child = child;
    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf-8').trim();
      if (text) this.handlePluginLog(runtime, '[stdout]', text);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf-8').trim();
      if (text) this.handlePluginLog(runtime, '[stderr]', text);
    });
    child.on('exit', (code, signal) => {
      if (runtime.child !== child) return;
      runtime.child = null;
      this.teardownRuntime(runtime);
      if (runtime.stopping) {
        runtime.info.status = 'stopped';
        this.opts.onChange();
        return;
      }
      runtime.info.status = 'crashed';
      runtime.info.error = `后端退出（code=${code ?? '-'}, signal=${signal ?? '-'}）`;
      this.scheduleRestart(runtime);
      this.opts.onChange();
    });

    // 心跳：20s 无回应判死（先 ping，下一次仍未回应则杀进程）
    runtime.heartbeat = setInterval(() => {
      const peer = runtime.peer;
      if (!peer || !runtime.child) return;
      Promise.race([
        peer.request('plugin/ping', undefined, 10_000),
        new Promise((_, reject) => setTimeout(() => reject(new Error('心跳超时')), 10_000)),
      ]).catch(() => {
        runtime.info.error = '心跳超时，重启后端';
        runtime.child?.kill('SIGTERM');
      });
    }, 10_000);
  }

  /** 停止一个插件（主动，不触发重启） */
  private stopPlugin(id: string): void {
    const runtime = this.runtimes.get(id);
    if (!runtime) return;
    runtime.stopping = true;
    if (runtime.restartTimer) {
      clearTimeout(runtime.restartTimer);
      runtime.restartTimer = null;
    }
    try {
      runtime.peer?.notify('plugin/shutdown');
    } catch { /* ignore */ }
    const child = runtime.child;
    if (child) {
      child.kill('SIGTERM');
      // 后端可能卡死/忽略 SIGTERM（例如 Python 信号处理重入死锁）：
      // 宽限 3s 后强制 SIGKILL，避免遗留子进程导致无法重新启用。
      const killTimer = setTimeout(() => {
        if (runtime.child !== child) return;
        runtime.info.error = '后端未响应 SIGTERM，已强制终止';
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }, 3000);
      killTimer.unref?.();
      child.once('exit', () => clearTimeout(killTimer));
    }
    this.stopTeardown(runtime);
    runtime.info.status = runtime.info.manifest.backend ? 'stopped' : 'ui-only';
    this.opts.onChange();
  }

  /** 清理连接/监听/心跳（保留 child 引用由调用方处理） */
  private stopTeardown(runtime: PluginRuntime): void {
    if (runtime.heartbeat) {
      clearInterval(runtime.heartbeat);
      runtime.heartbeat = null;
    }
    runtime.peer?.close();
    runtime.peer = null;
    for (const watcher of runtime.watchers.values()) {
      try { watcher.close(); } catch { /* ignore */ }
    }
    runtime.watchers.clear();
    runtime.socket?.close();
    runtime.socket = null;
    if (runtime.socketPath) {
      try { fs.rmSync(runtime.socketPath, { force: true }); } catch { /* ignore */ }
      runtime.socketPath = null;
    }
    if (runtime.uiSocketPath) {
      try { fs.rmSync(runtime.uiSocketPath, { force: true }); } catch { /* ignore */ }
      runtime.uiSocketPath = null;
    }
    runtime.uiToken = null;
  }

  /** 完整 teardown（child 已退出后调用） */
  private teardownRuntime(runtime: PluginRuntime): void {
    this.stopTeardown(runtime);
    runtime.child = null;
  }

  /** 崩溃退避：1s / 2s / 4s，60s 内最多 3 次 */
  private scheduleRestart(runtime: PluginRuntime): void {
    if (runtime.stopping || !runtime.info.enabled) return;
    if (runtime.info.manifest.backend?.autoRestart === false) return;
    const now = Date.now();
    runtime.crashTimes = runtime.crashTimes.filter((t) => now - t < 60_000);
    if (runtime.crashTimes.length >= 3) {
      runtime.info.error = '后端连续崩溃，已停止自动重启';
      return;
    }
    runtime.crashTimes.push(now);
    const delay = [1000, 2000, 4000][Math.min(runtime.crashTimes.length - 1, 2)];
    runtime.restartTimer = setTimeout(() => {
      runtime.restartTimer = null;
      if (runtime.info.enabled) this.startPlugin(runtime.info.manifest.id);
    }, delay);
  }

  /** 插件 → 宿主方法 */
  private async handleHostRequest(runtime: PluginRuntime, method: string, params: unknown): Promise<unknown> {
    const p = (params ?? {}) as Record<string, unknown>;
    const id = runtime.info.manifest.id;
    switch (method) {
    case 'host/log': {
      this.handlePluginLog(runtime, '[plugin]', String(p.message ?? ''));
      return null;
    }
    case 'host/config.get': {
      const key = typeof p.key === 'string' ? p.key : '';
      // 缺失且无 manifest 默认值时返回 null：JSON-RPC result 不能是 undefined
      // （会被 JSON.stringify 丢掉 result，对端按非法响应拒绝）
      return this.getConfig(id, key) ?? null;
    }
    case 'host/config.set': {
      const key = typeof p.key === 'string' ? p.key : '';
      const error = this.setConfig(id, key, p.value);
      if (error) throw new Error(error);
      return true;
    }
    case 'host/fs.watch': {
      const rawPath = typeof p.path === 'string' ? p.path : '';
      if (!rawPath || !path.isAbsolute(rawPath)) throw new Error('watch 路径必须是绝对路径');
      this.permissionBroker(runtime).require('fs.read', method, ['fs.watch']);
      let real: string;
      try {
        real = fs.realpathSync(rawPath);
        if (!fs.statSync(real).isDirectory()) throw new Error('不是目录');
      } catch (error) {
        throw new Error(`无法监听：${(error as Error).message}`, { cause: error });
      }
      if (runtime.watchers.has(real)) return true;
      const watcher = fs.watch(real, { persistent: false }, (eventType, filename) => {
        runtime.peer?.notify('event/fileChanged', {
          path: real,
          filename: filename ? String(filename) : null,
          eventType,
        });
      });
      watcher.on('error', () => { runtime.watchers.delete(real); });
      runtime.watchers.set(real, watcher);
      return true;
    }
    case 'host/fs.unwatch': {
      const rawPath = typeof p.path === 'string' ? p.path : '';
      try {
        const real = fs.realpathSync(rawPath);
        runtime.watchers.get(real)?.close();
        runtime.watchers.delete(real);
      } catch { /* 已不存在 */ }
      return true;
    }
    case 'plugin/ui.message': {
      this.opts.onMessage?.(id, params);
      return null;
    }
    case 'host/notification.show': {
      this.permissionBroker(runtime).require('notifications', method);
      const message = typeof p.message === 'string' ? p.message : String(p.title ?? '');
      if (message) this.opts.notify(message);
      return true;
    }
    default:
      throw new Error(`宿主方法不存在：${method}`);
    }
  }

  /** 为当前 runtime 构造权限 broker（manifest 更新后重新读取）。 */
  private permissionBroker(runtime: PluginRuntime): PermissionBroker {
    const manifest = runtime.info.manifest;
    return new PermissionBroker(
      manifest.id,
      manifest.permissions,
      manifest.permissionsDeclared === true,
      this.opts.onPermissionAudit,
    );
  }

  private handlePluginLog(runtime: PluginRuntime, prefix: string, text: string): void {
    const line = `${runtime.info.manifest.id} ${prefix} ${text}`;
    // 插件日志不打断用户，只进主进程 stderr；崩溃错误另行展示
    console.error(`[plugin] ${line}`);
  }

  /** 插件配置全量（握手快照） */
  private configSnapshotFor(id: string): Record<string, unknown> {
    const runtime = this.runtimes.get(id);
    const out: Record<string, unknown> = {};
    if (!runtime) return out;
    for (const setting of runtime.info.manifest.contributes.settings) {
      out[setting.id] = this.getConfig(id, setting.id);
    }
    return out;
  }

  private broadcastConfigSnapshot(id: string): void {
    const runtime = this.runtimes.get(id);
    runtime?.peer?.notify('event/configChanged', { config: this.configSnapshotFor(id) });
  }
}
