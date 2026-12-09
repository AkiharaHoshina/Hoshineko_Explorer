import { contextBridge, ipcRenderer } from 'electron';
import { connect } from 'node:net';
import type { ConfigChange, ConfigDiagnostics, ConfigSetResult, ConfigSnapshot } from './configStore';

/** 对象写成功广播载荷（review 25 ④；与 src/types/electron.d.ts 的 ObjectWriteEvent 同构） */
interface ObjectWriteEventPayload {
  kind: 'write' | 'nice' | 'nice-batch';
  classId?: string;
  instanceId?: string;
  key?: string;
  value?: number;
  pid?: number;
  pids?: number[];
  nice?: number;
}

/**
 * 插件 UI 消息订阅（单 ipcRenderer 监听 + 按 pluginId 分发）。
 *
 * 每个插件视图都调用 `onPluginUiMessage`；若每次直接 `ipcRenderer.on`，
 * 反复挂载/订阅会撞 EventEmitter 监听上限并泄漏。这里只保留一个底层
 * 监听器，按插件 id 分发给当前订阅者。
 */
const pluginUiMessageListeners = new Map<string, Set<(payload: unknown) => void>>();
let pluginUiMessageDispatcherAttached = false;

function ensurePluginUiMessageDispatcher(): void {
  if (pluginUiMessageDispatcherAttached) return;
  pluginUiMessageDispatcherAttached = true;
  ipcRenderer.on('plugin:ui-message', (_event, pluginId: string, payload: unknown) => {
    const listeners = pluginUiMessageListeners.get(pluginId);
    if (!listeners) return;
    for (const listener of [...listeners]) {
      try {
        listener(payload);
      } catch (error) {
        console.error('[plugin] UI 消息处理器失败：', error);
      }
    }
  });
}

/**
 * 订阅指定插件的后端主动消息。
 *
 * @param pluginId - 插件 id。
 * @param callback - 收到 `plugin/ui.message` 时调用。
 * @returns 取消订阅函数。
 */
function subscribePluginUiMessage(pluginId: string, callback: (payload: unknown) => void): () => void {
  ensurePluginUiMessageDispatcher();
  let listeners = pluginUiMessageListeners.get(pluginId);
  if (!listeners) {
    listeners = new Set();
    pluginUiMessageListeners.set(pluginId, listeners);
  }
  listeners.add(callback);
  return () => {
    const current = pluginUiMessageListeners.get(pluginId);
    if (!current) return;
    current.delete(callback);
    if (current.size === 0) pluginUiMessageListeners.delete(pluginId);
  };
}

/** 插件直连通道的帧上限（与宿主 RPC 一致） */
const DIRECT_FRAME_MAX = 4 * 1024 * 1024;

/** `pluginsOpenDirect` 返回给插件 UI 的直连通道（函数经 contextBridge 代理） */
export interface PluginDirectChannel {
  /** 发请求并等待插件后端响应 */
  call: (method: string, params?: unknown) => Promise<unknown>;
  /** 单向通知（不等待响应） */
  notify: (method: string, params?: unknown) => void;
  /** 订阅插件后端主动推送的方法（如 `ui/event`） */
  onMessage: (callback: (method: string, params: unknown) => void) => () => void;
  /** 关闭 socket；之后的调用会 reject */
  close: () => void;
}

function encodeDirectFrame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value));
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length, 0);
  return Buffer.concat([head, body]);
}

/**
 * 连接插件后端自行监听的 UI socket（v1.5 UI↔后端直连）。
 *
 * 通道不经过主进程 JSON-RPC 中继：preload 用 `node:net` 直接连插件的
 * `HOSHINEKO_PLUGIN_UI_SOCKET`，首帧 `ui/initialize` 携带宿主下发的 token。
 * 插件未实现该 socket 时连接失败，调用方回落到 `pluginsCall`。
 */
function openDirectChannel(info: { path: string; token: string; pluginId: string }, retries = 10): Promise<PluginDirectChannel> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let buf = Buffer.alloc(0);
    let nextId = 1;
    const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
    const listeners = new Set<(method: string, params: unknown) => void>();
    const socket = connect(info.path);
    const failAll = (error: Error) => {
      for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
      pending.clear();
    };
    const send = (value: unknown) => {
      if (socket.destroyed) throw new Error('直连通道已关闭');
      socket.write(encodeDirectFrame(value));
    };
    const request = (method: string, params?: unknown): Promise<unknown> => {
      const id = nextId++;
      return new Promise((res, rej) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          rej(new Error(`直连调用超时：${method}`));
        }, 10_000);
        pending.set(id, { resolve: res, reject: rej, timer });
        try { send({ jsonrpc: '2.0', id, method, params }); } catch (error) { clearTimeout(timer); pending.delete(id); rej(error as Error); }
      });
    };
    const channel: PluginDirectChannel = {
      call: (method, params) => request(method, params),
      notify: (method, params) => send({ jsonrpc: '2.0', method, params }),
      onMessage: (callback) => { listeners.add(callback); return () => listeners.delete(callback); },
      close: () => socket.destroy(),
    };
    const retryOrReject = (error: Error) => {
      if (settled) return;
      socket.destroy();
      if (retries > 0) { setTimeout(() => { openDirectChannel(info, retries - 1).then(resolve, reject); }, 100); return; }
      reject(new Error(`无法连接插件 UI 直连通道（${info.pluginId}）：${error.message}`));
    };
    socket.on('connect', () => {
      request('ui/initialize', { token: info.token, pluginId: info.pluginId }).then(() => {
        settled = true;
        resolve(channel);
      }, retryOrReject);
    });
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 4) {
        const len = buf.readUInt32BE(0);
        if (len > DIRECT_FRAME_MAX) { socket.destroy(); failAll(new Error('直连帧过大')); return; }
        if (buf.length < 4 + len) break;
        const text = buf.subarray(4, 4 + len).toString();
        buf = buf.subarray(4 + len);
        let message: { id?: number; result?: unknown; error?: { message?: string }; method?: string; params?: unknown };
        try { message = JSON.parse(text); } catch { continue; }
        if (typeof message.id === 'number' && pending.has(message.id)) {
          const entry = pending.get(message.id)!;
          pending.delete(message.id);
          clearTimeout(entry.timer);
          if (message.error) entry.reject(new Error(message.error.message ?? '直连调用失败'));
          else entry.resolve(message.result);
        } else if (message.method) {
          for (const listener of listeners) listener(message.method, message.params);
        }
      }
    });
    socket.on('error', (error) => { if (!settled) retryOrReject(error); else failAll(error); });
    socket.on('close', () => { if (settled) failAll(new Error('直连通道已关闭')); });
  });
}

/**
 * 从本窗口的 localStorage 收集旧配置键（迁移源）。
 *
 * 只在 preload 里做：**必须在取快照之前**，否则快照里会缺刚迁移的键。
 * 不维护键清单——主进程的 `migrate` 按 schema 过滤未知键与非法值。
 *
 * @returns 键值对；读取失败（禁用存储等）返回空表
 */
function collectLegacyConfig(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key) continue;
      if (!key.startsWith('settings.') && !key.startsWith('sidebar.') && !key.startsWith('dashboard.')) continue;
      const raw = localStorage.getItem(key);
      if (raw === null) continue;
      try {
        out[key] = JSON.parse(raw);
      } catch {
        // 历史脏数据（裸字符串等）：跳过，主进程也会按 schema 拒绝
      }
    }
  } catch (error) {
    console.error('[config] 读取旧存储失败：', error);
  }
  return out;
}

/**
 * 把旧存储**同步**交给主进程补齐（settings 文件已存在时主进程直接返回
 * `ALREADY_MIGRATED`，代价很小）。旧存储为空则完全跳过这次 IPC。
 */
const legacyMigrationResult = (() => {
  try {
    const legacy = collectLegacyConfig();
    if (Object.keys(legacy).length === 0) return null;
    return ipcRenderer.sendSync('config:migrate-sync', legacy) as ConfigSetResult | null;
  } catch (error) {
    console.error('[config] 同步迁移失败：', error);
    return null;
  }
})();

/**
 * 启动配置快照：在 preload 顶层**同步**取一次（迁移之后，保证含刚补齐的键）。
 *
 * 必须在页面脚本之前拿到——`settings.uiScale` 要在 React 首帧前 `setUiZoom`
 * （异步会让 AutoSizer 初始测量为 0、文件列表不出行），`settings.locale` 要在
 * i18n 模块求值时可用。窗口由主进程在 `app.whenReady()` 之后创建，此时
 * `config:snapshot` 的 handler 已注册。
 *
 * 任何异常都回落 `undefined`（渲染层用 schema 默认值），不让配置读失败把窗口
 * 拖成白屏。
 */
const configSnapshot: ConfigSnapshot | undefined = (() => {
  try {
    const result = ipcRenderer.sendSync('config:snapshot') as ConfigSnapshot | undefined;
    return result && typeof result === 'object' && 'values' in result ? result : undefined;
  } catch (error) {
    console.error('[config] 启动快照获取失败：', error);
    return undefined;
  }
})();

/**
 * 配置变更订阅者（每个窗口一个 `ipcRenderer` 监听，见 `configOnChanged`）。
 * @type {Set<(change: ConfigChange) => void>}
 */
const configChangeListeners = new Set<(change: ConfigChange) => void>();

/**
 * 广播分发：一个监听 → 所有订阅者。单个订阅者抛错不能拖垮其余订阅者
 * （某个 hook 的 setState 失败不该让其他设置失去同步）。
 */
ipcRenderer.on('config:changed', (_event, change: ConfigChange) => {
  for (const listener of [...configChangeListeners]) {
    try {
      listener(change);
    } catch (error) {
      console.error('[config] 变更订阅者异常：', error);
    }
  }
});

contextBridge.exposeInMainWorld('electron', {
  /** 启动时的配置快照（只读；运行期变更订阅见 configOnChanged，v0 步 4） */
  configSnapshot,
  /**
   * 本窗口建窗时同步迁移旧存储的结果（null = 旧存储里没有可迁移的键）。
   * 仅供诊断/测试断言；正常逻辑不依赖它。
   */
  configLegacyMigration: legacyMigrationResult,
  /** 配置诊断：目录/状态/修订号/坏文件清单（不含配置值） */
  configDiagnostics: () => ipcRenderer.invoke('config:diagnostics') as Promise<ConfigDiagnostics>,
  /** 首次升级迁移：把旧 localStorage 里实际存在的键交给主进程落盘（服务模式返回 READ_ONLY） */
  configMigrate: (legacy: Record<string, unknown>) =>
    ipcRenderer.invoke('config:migrate', legacy) as Promise<ConfigSetResult>,
  /**
   * 写入一个键值批次（主进程是唯一写者；服务模式返回 READ_ONLY）。
   *
   * @param patch - 键值对（可跨 `config.json` / `state.json`）
   * @param expectedRevision - 可选 CAS：与当前修订号不符时返回 REVISION_CONFLICT
   */
  configSet: (patch: Record<string, unknown>, expectedRevision?: number) =>
    ipcRenderer.invoke('config:set', patch, expectedRevision) as Promise<ConfigSetResult>,
  // ── 插件 v1（v5.x）────────────────────────────────────────────────────
  pluginsList: () => ipcRenderer.invoke('plugins:list'),
  pluginsSetEnabled: (id: string, enabled: boolean) => ipcRenderer.invoke('plugins:set-enabled', id, enabled),
  pluginsCall: (id: string, method: string, params?: unknown) => ipcRenderer.invoke('plugins:call', id, method, params),
  pluginsInstall: (dir: string) => ipcRenderer.invoke('plugins:install', dir),
  /**
   * 严格 zip 安装（P0-C）。
   *
   * @param zipPath - 归档路径。
   * @param requestId - 可选取消标识（配合 `pluginsInstallCancel`）。
   */
  pluginsInstallZip: (zipPath: string, requestId?: string) =>
    ipcRenderer.invoke('plugins:install-zip', zipPath, requestId),
  /** 取消进行中的 zip 安装（requestId 需与安装时一致） */
  pluginsInstallCancel: (requestId: string) => ipcRenderer.invoke('plugins:install-cancel', requestId),
  pluginsUninstall: (id: string) => ipcRenderer.invoke('plugins:uninstall', id),
  pluginsConfigGet: (id: string, key: string) => ipcRenderer.invoke('plugins:config-get', id, key),
  pluginsConfigSet: (id: string, key: string, value: unknown) => ipcRenderer.invoke('plugins:config-set', id, key, value),
  pluginsOpenDirect: async (id: string): Promise<PluginDirectChannel> => {
    const info = await ipcRenderer.invoke('plugins:direct-channel', id) as { ok?: boolean; path?: string; token?: string; error?: string };
    if (!info.ok || !info.path || !info.token) throw new Error(info.error ?? '插件未提供直连通道');
    return openDirectChannel({ path: info.path, token: info.token, pluginId: id });
  },
  onPluginUiMessage: subscribePluginUiMessage,
  onPluginsChanged: (callback: (list: unknown[]) => void) => {
    const handler = (_: Electron.IpcRendererEvent, list: unknown[]) => callback(list);
    ipcRenderer.on('plugins:changed', handler);
    return () => ipcRenderer.removeListener('plugins:changed', handler);
  },
  /**
   * 恢复默认设置：删除所有设置类配置键（主进程侧按 schema 的 `part` 判定）。
   *
   * 服务模式返回 READ_ONLY。成功后主进程会为每个被删除的键广播
   * `config:changed { removed: true }`，订阅方各自回落到默认值。
   */
  configResetSettings: () => ipcRenderer.invoke('config:reset-settings') as Promise<ConfigSetResult>,
  /**
   * 订阅运行期配置变更（主进程写入成功后向所有窗口广播）。
   *
   * 每个窗口只有**一个** `ipcRenderer` 监听，由本模块分发给所有订阅者：
   * `useLocalStorage` 在每个窗口有 60+ 个实例，逐个挂 `ipcRenderer.on`
   * 会撞上 EventEmitter 的 10 个监听上限（实测 MaxListenersExceededWarning）。
   *
   * @param listener - 收到单键变更时调用
   * @returns 取消订阅函数（组件卸载时调用）
   */
  configOnChanged: (listener: (change: ConfigChange) => void) => {
    configChangeListeners.add(listener);
    return () => {
      configChangeListeners.delete(listener);
    };
  },
  /** 读取 Matugen 主题 CSS（传 customPath 时读该文件，否则读默认 ~/.config/matugen/theme.css） */
  getThemeCss: (customPath?: string) => ipcRenderer.invoke('theme:get-css', customPath),
  /** 加载用户选择的 Matugen 配置文件/目录（css 或颜色 json；目录内自动查找） */
  loadMatugen: (pickedPath: string) => ipcRenderer.invoke('theme:load-matugen', pickedPath),
  readDmsTheme: () => ipcRenderer.invoke('theme:read-dms'),
  /** 检测系统明暗偏好（跟随系统默认值） */
  detectColorScheme: () => ipcRenderer.invoke('theme:detect-color-scheme'),
  /** 设置应用级明暗来源（dark/light/system），全局立即生效 */
  setThemeSource: (source: 'dark' | 'light' | 'system') => ipcRenderer.invoke('theme:set-source', source),
  findWallpaper: () => ipcRenderer.invoke('theme:find-wallpaper'),
  genWallpaperTheme: (imagePath: string, type: string, contrast: number) => ipcRenderer.invoke('theme:gen-wallpaper', imagePath, type, contrast),
  /** 订阅系统明暗变化（跟随系统模式下主进程检测链变化时广播） */
  onSystemSchemeChanged: (callback: (mode: 'dark' | 'light') => void) => {
    const handler = (_: Electron.IpcRendererEvent, mode: unknown) => {
      if (mode === 'dark' || mode === 'light') callback(mode);
    };
    ipcRenderer.on('theme:system-scheme-changed', handler);
    return () => ipcRenderer.removeListener('theme:system-scheme-changed', handler);
  },
  /** 订阅固定项快照变化（服务模式常驻进程广播，打开中的选择器/保存器实时跟随） */
  onPickerPinnedDirsChanged: (callback: (dirs: Array<{ name: string; path: string; isDir: boolean }>) => void) => {
    const handler = (_: Electron.IpcRendererEvent, dirs: unknown) => {
      if (Array.isArray(dirs)) {
        callback(dirs as Array<{ name: string; path: string; isDir: boolean }>);
      }
    };
    ipcRenderer.on('picker:pinned-dirs-changed', handler);
    return () => ipcRenderer.removeListener('picker:pinned-dirs-changed', handler);
  },
  /** 订阅主题快照变化（服务模式常驻进程广播；null = 快照被清/无主题，回落注入值/默认） */
  onPickerThemeChanged: (callback: (theme: {
    config: {
      kind: 'preset' | 'custom' | 'wallpaper' | 'matugen';
      seed?: string;
      presetId?: string;
      wallpaperPath?: string;
      /** 壁纸来源动作（'auto' 自动探测 / 'pick' 手动选图） */
      wallpaperSource?: 'auto' | 'pick';
      /** Matugen 主题实际使用的配置文件路径 */
      matugenPath?: string;
      scheme?: string;
      contrast?: number;
    } | null;
    darkMode: boolean | null;
  } | null) => void) => {
    const handler = (_: Electron.IpcRendererEvent, theme: unknown) => {
      if (theme === null || typeof theme === 'object') callback(theme as never);
    };
    ipcRenderer.on('picker:theme-changed', handler);
    return () => ipcRenderer.removeListener('picker:theme-changed', handler);
  },
  /** 订阅选择器设置快照变化（确认时同步组；null = 快照被清，回落注入值/默认） */
  onPickerSettingsChanged: (callback: (settings: {
    searchGroupByDir: boolean;
    showFullPathTitle: boolean;
    locale?: string;
  } | null) => void) => {
    const handler = (_: Electron.IpcRendererEvent, settings: unknown) => {
      if (settings === null || typeof settings === 'object') {
        callback(settings as { searchGroupByDir: boolean; showFullPathTitle: boolean; locale?: string } | null);
      }
    };
    ipcRenderer.on('picker:settings-changed', handler);
    return () => ipcRenderer.removeListener('picker:settings-changed', handler);
  },
  /** 订阅选择器显示偏好变化（服务模式常驻进程广播；null = 快照被清，回落注入值/默认） */
  onPickerViewPrefsChanged: (callback: (prefs: {
    viewMode: 'grid' | 'list';
    iconSize: number;
    showHiddenFiles: boolean;
    filledIcons: boolean;
    marqueeEnabled: boolean;
  } | null) => void) => {
    const handler = (_: Electron.IpcRendererEvent, prefs: unknown) => {
      if (prefs === null || typeof prefs === 'object') {
        callback(prefs as {
          viewMode: 'grid' | 'list';
          iconSize: number;
          showHiddenFiles: boolean;
          filledIcons: boolean;
          marqueeEnabled: boolean;
        } | null);
      }
    };
    ipcRenderer.on('picker:view-prefs-changed', handler);
    return () => ipcRenderer.removeListener('picker:view-prefs-changed', handler);
  },
  listDir: (path: string) => ipcRenderer.invoke('fs:list-dir', path),
  getParentPath: (path: string) => ipcRenderer.invoke('fs:get-parent', path),
  getHomePath: () => ipcRenderer.invoke('fs:get-home'),
  getHomeMap: () => ipcRenderer.invoke('fs:get-home-map'),
  getPlaces: () => ipcRenderer.invoke('fs:get-places'),
  listTrash: () => ipcRenderer.invoke('fs:trash-list'),
  removeFromTrash: (names: string[]) => ipcRenderer.invoke('fs:trash-remove', names),
  removeTrashInfo: (names: string[]) => ipcRenderer.invoke('fs:trash-remove-info', names),
  emptyTrash: () => ipcRenderer.invoke('fs:trash-empty'),
  getTrashDir: () => ipcRenderer.invoke('fs:get-trash-dir'),
  copyFile: (source: string, dest: string) => ipcRenderer.invoke('fs:copy', source, dest),
  moveFile: (source: string, dest: string) => ipcRenderer.invoke('fs:move', source, dest),
  /** 修改文件/目录权限（3 位八进制模式，如 '755'） */
  chmodFile: (path: string, mode: string) => ipcRenderer.invoke('fs:chmod', path, mode),
  trashFile: (path: string) => ipcRenderer.invoke('fs:trash', path),
  renameFile: (oldPath: string, newPath: string) => ipcRenderer.invoke('fs:rename', oldPath, newPath),
  createDirectory: (path: string) => ipcRenderer.invoke('fs:mkdir', path),
  openPath: (path: string) => ipcRenderer.invoke('fs:open', path),
  extractFile: (path: string) => ipcRenderer.invoke('fs:extract', path),
  /** 压缩为 zip / tar.gz（同目录条目 → 归档文件） */
  compress: (params: { paths: string[]; destPath: string; format: 'zip' | 'tar.gz' }) => ipcRenderer.invoke('fs:compress', params),
  getApps: () => ipcRenderer.invoke('system:get-apps'),
  openWith: (exec: string, path: string, desktopFile?: string) => ipcRenderer.invoke('system:open-with', exec, path, desktopFile),
  /** 手动默认打开方式规则（DefaultOpenRule 目录，按 MIME 键，覆盖系统默认） */
  getOpenRule: (path: string) => ipcRenderer.invoke('system:get-open-rule', path),
  setOpenRule: (path: string, exec: string, desktopFile?: string, name?: string) => ipcRenderer.invoke('system:set-open-rule', path, exec, desktopFile, name),
  deleteOpenRule: (path: string) => ipcRenderer.invoke('system:delete-open-rule', path),
  /** 打开方式配置管理（按 MIME 键，无文件路径场景）：列表/系统默认枚举/直写/直删/清空/推荐程序 */
  listOpenRules: () => ipcRenderer.invoke('system:list-open-rules'),
  listSystemDefaultHandlers: () => ipcRenderer.invoke('system:list-system-defaults'),
  setOpenRuleMime: (mime: string, exec: string, desktopFile?: string, name?: string) => ipcRenderer.invoke('system:set-open-rule-mime', mime, exec, desktopFile, name),
  deleteOpenRuleMime: (mime: string) => ipcRenderer.invoke('system:delete-open-rule-mime', mime),
  clearAllOpenRules: () => ipcRenderer.invoke('system:clear-all-open-rules'),
  getRecommendedAppsMime: (mime: string) => ipcRenderer.invoke('system:get-recommended-apps-mime', mime),
  openFileDialog: () => ipcRenderer.invoke('dialog:open-file'),
  pickFile: () => ipcRenderer.invoke('dialog:pick-file'),
  pickDirectory: () => ipcRenderer.invoke('dialog:pick-directory'),
  /**
   * 内置文件选择器（独立窗口）。
   * mode 是第三方程序接入时声明可选条目类型的接口：
   * - 'file'：仅文件可选
   * - 'folder'：仅文件夹可选
   * - 'files'：仅文件可选（多选语义别名，与 file 行为一致）
   * - 'items'：全部可选——文件与文件夹皆可选
   * file/folder/files/items 均支持多选（框选），调用方按需取结果。
   */
  openPicker: (options: { mode: 'file' | 'folder' | 'files' | 'items' }) => ipcRenderer.invoke('picker:open', options),
  getPickerConfig: () => ipcRenderer.invoke('picker:get-config'),
  resolvePicker: (paths: string[] | null) => ipcRenderer.invoke('picker:resolve', paths),
  readFile: (path: string) => ipcRenderer.invoke('fs:read-file', path),
  readPreviewText: (path: string) => ipcRenderer.invoke('fs:read-preview-text', path),
  listArchive: (path: string, requestId?: string) => ipcRenderer.invoke('fs:list-archive', path, requestId),
  /** 取消指定 requestId 的归档列表（切文件时调用，杀掉后台 unzip/tar 进程组） */
  cancelArchiveList: (requestId: string) => ipcRenderer.send('fs:cancel-archive-list', requestId),
  getDirInfo: (path: string) => ipcRenderer.invoke('fs:get-dir-info', path),
  /** 窗口管理器类型检测（自定义标题栏跟随系统模式） */
  detectWindowManager: () => ipcRenderer.invoke('system:detect-window-manager'),
  /** 默认文件管理器：查询/设置 inode/directory 的默认处理程序（xdg-mime） */
  getDirMimeHandler: () => ipcRenderer.invoke('system:get-dir-mime-handler'),
  setDirMimeHandler: (handler: string) => ipcRenderer.invoke('system:set-dir-mime-handler', handler),
  /** 清除本应用的默认文件管理器关联（无恢复记录时的兜底，回落系统默认） */
  clearDirMimeHandler: () => ipcRenderer.invoke('system:clear-dir-mime-handler'),
  /** 系统集成一键安装（portal 配置 + D-Bus 激活文件，经 pkexec 授权） */
  installSystemIntegration: (userOnly?: boolean) => ipcRenderer.invoke('system:install-system-integration', userOnly ?? false),
  /** 系统集成一键卸载（install.sh 的逆操作，经 pkexec 授权移除 root 级文件） */
  uninstallSystemIntegration: (userOnly?: boolean) => ipcRenderer.invoke('system:uninstall-system-integration', userOnly ?? false),
  /** 系统集成一键重装（版本不一致弹窗「一键重装」：卸载+安装单次 pkexec） */
  reinstallSystemIntegration: (userOnly?: boolean) => ipcRenderer.invoke('system:reinstall-system-integration', userOnly ?? false),
  getSystemIntegrationStatus: () => ipcRenderer.invoke('system:get-system-integration-status'),
  /** portal 运行时诊断信息（版本对比 + 安装状态 + 后端注册结果 + 冲突报告） */
  getPortalRuntimeInfo: () => ipcRenderer.invoke('system:get-portal-runtime-info'),
  /** 后端总线名冲突报告（注册失败诊断：旧版常驻/僵尸占名；无冲突为空数组） */
  getBackendConflicts: () => ipcRenderer.invoke('system:get-backend-conflicts'),
  /** 重启会话总线（清除僵尸占名；成功后主进程自动重新注册后端） */
  restartSessionBus: () => ipcRenderer.invoke('system:restart-session-bus'),
  /** 结束当前实例与所有 Hoshineko portal 常驻（桥/选择器/FileManager1） */
  killInstanceAndPortals: () => ipcRenderer.invoke('system:kill-instance-and-portals'),
  /** 自定义标题栏窗口控制 */
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximizeWindow: () => ipcRenderer.invoke('window:toggle-maximize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  isWindowMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  /** 新建窗口（标题栏 v 菜单项；共享同一主进程后端） */
  /** 新窗口（可携带目标目录：右键「在新窗口打开」） */
  newWindow: (targetPath?: string) => ipcRenderer.invoke('window:new', targetPath),
  onWindowMaximizeChange: (callback: (maximized: boolean) => void) => {
    const handler = (_event: unknown, maximized: boolean) => callback(maximized);
    ipcRenderer.on('window:maximized-changed', handler);
    return () => ipcRenderer.removeListener('window:maximized-changed', handler);
  },
  startDrag: (paths: string | string[], files?: { path: string; name: string; isDirectory: boolean; trashOriginalPath?: string }[], object?: boolean) => ipcRenderer.send('dnd:start', { paths, files, object }),
  claimDragFiles: () => ipcRenderer.invoke('dnd:claim-files'),
  consumeDrag: () => ipcRenderer.invoke('dnd:consume'),
  onDragConsumedExternally: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('dnd:externally-consumed', handler);
    return () => ipcRenderer.removeListener('dnd:externally-consumed', handler);
  },
  cacheDragIcon: (name: string, pngBase64: string) => ipcRenderer.send('cache:drag-icon', name, pngBase64),

  // 跨窗口剪贴板（主进程持有，广播到所有窗口）
  clipboardSet: (data: unknown) => ipcRenderer.invoke('clipboard:set', data),
  clipboardGet: () => ipcRenderer.invoke('clipboard:get'),
  clipboardClear: () => ipcRenderer.invoke('clipboard:clear'),
  /** 读取系统剪贴板中的本地文件（text/uri-list）或图片；无内容返回 null */
  clipboardReadExternal: () => ipcRenderer.invoke('clipboard:read-external'),
  /** 把文件路径写入系统剪贴板（text/uri-list），供外部应用粘贴 */
  clipboardWriteFiles: (paths: string[]) => ipcRenderer.invoke('clipboard:write-files', paths),
  onClipboardChange: (callback: (data: unknown) => void) => {
    const handler = (_: Electron.IpcRendererEvent, data: unknown) => callback(data);
    ipcRenderer.on('clipboard:changed', handler);
    return () => ipcRenderer.removeListener('clipboard:changed', handler);
  },
  getStorageUsage: () => ipcRenderer.invoke('system:get-storage-usage'),
  getStorageUsages: (paths: string[]) => ipcRenderer.invoke('system:get-storage-usages', paths),
  /** 缩略图缓存占用统计（设置页显示） */
  getThumbnailCacheInfo: () => ipcRenderer.invoke('system:get-thumbnail-cache-info'),
  /** 清空缩略图缓存，返回清除前文件数与释放字节数 */
  clearThumbnailCache: () => ipcRenderer.invoke('system:clear-thumbnail-cache'),
  getStartupPath: () => ipcRenderer.invoke('app:get-startup-path'),
  getStartupRequest: () => ipcRenderer.invoke('app:get-startup-request'),
  /**
   * 确保启动器条目存在（桌面快捷方式 / 应用程序菜单条目）：
   * 主进程经 marker 实现「创建一次，删掉不补」，已存在绝不覆盖。
   */
  ensureLauncherEntry: (kind: 'desktop' | 'appmenu') => ipcRenderer.invoke('app:ensure-launcher-entry', kind),
  /**
   * 删除启动器条目（开关关闭并确定时调用）：删除 .desktop 并清除
   * marker，开关重新打开并确定时可再次创建。
   */
  removeLauncherEntry: (kind: 'desktop' | 'appmenu') => ipcRenderer.invoke('app:remove-launcher-entry', kind),
  /** 启动器条目存在性查询（review 29：快捷方式设置页「创建/移除」按钮显隐） */
  getLauncherEntryStatus: () => ipcRenderer.invoke('app:get-launcher-entry-status'),
  getVersion: () => ipcRenderer.invoke('app:get-version'),
  openExternal: (url: string) => ipcRenderer.invoke('shell:open-external', url),
  exists: (path: string) => ipcRenderer.invoke('fs:exists', path),
  existsBatch: (paths: string[]) => ipcRenderer.invoke('fs:exists-batch', paths),
  setIcon: (iconPath: string) => ipcRenderer.invoke('window:set-icon', iconPath),
  /** 界面缩放：设置本窗口 zoom factor（0.5–2.0），跨窗口同步由 storage 事件驱动各窗口自行调用 */
  setUiZoom: (factor: number) => ipcRenderer.invoke('window:set-zoom', factor),
  search: (dir: string, query: string, options?: { type?: 'f' | 'd'; minSize?: string; maxSize?: string; extensions?: string[]; limit?: number | null; timeoutMs?: number | null }) => ipcRenderer.invoke('system:search', dir, query, options),
  /** 取消当前窗口正在进行的搜索（搜索页「取消搜索」按钮） */
  cancelSearch: () => ipcRenderer.invoke('system:cancel-search'),
  /** Object Panel：枚举全部对象（按类分组，主进程短 TTL 缓存） */
  listObjects: (force?: boolean) => ipcRenderer.invoke('system:list-objects', force),
  /** Object Panel：读取对象实时读数（cpu/memory/storage；tty 走流式通道） */
  readObject: (classId: string, instanceId: string) => ipcRenderer.invoke('system:read-object', classId, instanceId),
  /** Object Panel：解析对象在文件系统中的位置（右键菜单「定位至对象位置」；
   *  传入点击时的实例快照——进程读 /proc/<pid>/exe、磁盘/分区回块设备节点、
   *  其余回枚举的 nativePath） */
  resolveObjectLocation: (inst: unknown) => ipcRenderer.invoke('system:resolve-object-location', inst),
  /** Object Panel：开始读取 tty 输出流（v1 只读） */
  ttyStart: (ttyId: string) => ipcRenderer.invoke('objects:tty-start', ttyId),
  /** Object Panel：停止 tty 输出流 */
  ttyStop: (streamId: number) => ipcRenderer.invoke('objects:tty-stop', streamId),
  ttyOnData: (streamId: number, callback: (chunk: string) => void) => {
    const handler = (_: Electron.IpcRendererEvent, chunk: string) => callback(chunk);
    ipcRenderer.on(`objects:tty-data:${streamId}`, handler);
    return () => ipcRenderer.removeListener(`objects:tty-data:${streamId}`, handler);
  },
  ttyOnError: (streamId: number, callback: (message: string) => void) => {
    const handler = (_: Electron.IpcRendererEvent, message: string) => callback(message);
    ipcRenderer.on(`objects:tty-error:${streamId}`, handler);
    return () => ipcRenderer.removeListener(`objects:tty-error:${streamId}`, handler);
  },
  ttyOnClose: (streamId: number, callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on(`objects:tty-close:${streamId}`, handler);
    return () => ipcRenderer.removeListener(`objects:tty-close:${streamId}`, handler);
  },
  /** Object Panel：终止进程（TERM/KILL 白名单；自身/跨用户由主进程护栏） */
  processSignal: (pid: number, signal: 'TERM' | 'KILL') => ipcRenderer.invoke('system:process-signal', pid, signal),
  /** Object Panel：调整进程 nice（-20..19，renice） */
  processNice: (pid: number, nice: number) => ipcRenderer.invoke('system:process-nice', pid, nice),
  /** Object Panel：提前授权全部特权滑条写入（任一「解锁」按钮——一次 pkexec，本会话有效，review 22 全局化） */
  privilegedAuth: () => ipcRenderer.invoke('system:privileged-auth'),
  /** Object Panel：撤销全部特权授权（任一「锁定」按钮——kill 通用特权助手） */
  privilegedLock: () => ipcRenderer.invoke('system:privileged-lock'),
  /** 特权解锁态查询（review 25：主进程为唯一真相源，助手存活 = 已解锁） */
  getPrivilegedState: () => ipcRenderer.invoke('system:get-privileged-state'),
  /** 特权解锁态变化订阅（跨窗口解锁/锁定/助手退出广播，review 25） */
  onPrivilegedStateChanged: (callback: (state: { active: boolean }) => void) => {
    const handler = (_: Electron.IpcRendererEvent, state: { active: boolean }) => callback(state);
    ipcRenderer.on('system:privileged-state-changed', handler);
    return () => ipcRenderer.removeListener('system:privileged-state-changed', handler);
  },
  /** 对象写成功广播订阅（跨窗口滑条进度即时同步，review 25 ④；排除源窗口） */
  onObjectWriteApplied: (callback: (event: ObjectWriteEventPayload) => void) => {
    const handler = (_: Electron.IpcRendererEvent, event: ObjectWriteEventPayload) => callback(event);
    ipcRenderer.on('system:object-write-applied', handler);
    return () => ipcRenderer.removeListener('system:object-write-applied', handler);
  },
  /** Object Panel：批量终止进程（多选；逐项聚合结果） */
  processSignalBatch: (pids: number[], signal: 'TERM' | 'KILL') => ipcRenderer.invoke('system:process-signal-batch', pids, signal),
  /** Object Panel：批量调整进程 nice（多选预设档；逐项聚合结果） */
  processNiceBatch: (pids: number[], nice: number) => ipcRenderer.invoke('system:process-nice-batch', pids, nice),
  /** Object Panel：读取性能模式（power-profiles-daemon；检测到才显示） */
  powerProfileInfo: () => ipcRenderer.invoke('system:power-profile-info'),
  /** Object Panel：设置性能模式（白名单档位；EPERM 经 pkexec 回落） */
  powerProfileSet: (mode: string) => ipcRenderer.invoke('system:power-profile-set', mode),
  /** 读取搜索历史（'file' | 'object'；~/.config/HoshinekoFM 落盘） */
  loadSearchHistory: (kind: 'file' | 'object' | 'settings') => ipcRenderer.invoke('system:load-search-history', kind),
  /** 保存搜索历史（原子写；逐条校验 + 上限 100） */
  saveSearchHistory: (kind: 'file' | 'object' | 'settings', entries: unknown[]) => ipcRenderer.invoke('system:save-search-history', kind, entries),
  /** Object Panel：读取块设备 SMART 健康（smartctl 一次性静态信息） */
  smartInfo: (devicePath: string) => ipcRenderer.invoke('system:smart-info', devicePath),
  /** Object Panel：白名单写（v2 仅 backlight/brightness）；回传旧值供「恢复原值」 */
  writeObject: (classId: string, instanceId: string, key: string, value: number) => ipcRenderer.invoke('system:write-object', classId, instanceId, key, value),
  /** Object Panel：网络接口 up/down（普通用户直接尝试，EPERM 回落 pkexec） */
  networkSet: (iface: string, up: boolean) => ipcRenderer.invoke('system:network-set', iface, up),
  /** 系统注册文件格式枚举（按格式筛选的快捷添加/描述查表数据源） */
  listRegisteredMime: () => ipcRenderer.invoke('system:list-registered-mime'),
  getDirectorySize: (path: string, requestId?: string) => ipcRenderer.invoke('system:get-directory-size', path, requestId),
  /** 取消目录大小统计（团体属性对话框关闭时杀残留 du；requestId 定向匹配） */
  cancelDirectorySize: (requestId?: string) => ipcRenderer.send('system:cancel-directory-size', requestId),
  getDrives: () => ipcRenderer.invoke('system:get-drives'),
  getAllDevices: () => ipcRenderer.invoke('system:get-all-devices'),
  getGvfsVolumes: () => ipcRenderer.invoke('system:get-gvfs-volumes'),
  mountGvfs: (deviceId: string, name: string) => ipcRenderer.invoke('system:mount-gvfs', deviceId, name),
  unmountGvfs: (mountpoint: string) => ipcRenderer.invoke('system:unmount-gvfs', mountpoint),
  getMountMap: () => ipcRenderer.invoke('system:get-mount-map'),
  mountDevice: (devicePath: string) => ipcRenderer.invoke('system:mount-device', devicePath),
  unmountDevice: (devicePath: string) => ipcRenderer.invoke('system:unmount-device', devicePath),
  ejectDevice: (devicePath: string) => ipcRenderer.invoke('system:eject-device', devicePath),
  getSymlinkTarget: (path: string) => ipcRenderer.invoke('fs:get-symlink-target', path),
  checkSymlinks: (paths: string[]) => ipcRenderer.invoke('fs:check-symlinks', paths),
  realpath: (path: string) => ipcRenderer.invoke('fs:realpath', path),
  stat: (path: string) => ipcRenderer.invoke('fs:stat', path),
  getRecommendedApps: (path: string) => ipcRenderer.invoke('system:get-recommended-apps', path),
  openTerminal: (dir: string) => ipcRenderer.invoke('system:open-terminal', dir),

  // PTY
  ptySpawn: (cwd: string) => ipcRenderer.invoke('terminal:spawn', cwd),
  ptyWrite: (pid: number, data: string) => ipcRenderer.send('terminal:write', pid, data),
  ptyResize: (pid: number, cols: number, rows: number) => ipcRenderer.send('terminal:resize', pid, cols, rows),
  createFile: (filePath: string) => ipcRenderer.invoke('fs:create-file', filePath),
  ptyKill: (pid: number) => ipcRenderer.send('terminal:kill', pid),
  ptyOnData: (pid: number, callback: (data: string) => void) => {
    const handler = (_: Electron.IpcRendererEvent, data: string) => callback(data);
    ipcRenderer.on(`terminal:data:${pid}`, handler);
    return () => ipcRenderer.removeListener(`terminal:data:${pid}`, handler);
  },
  ptyOnExit: (pid: number, callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on(`terminal:exit:${pid}`, handler);
    return () => ipcRenderer.removeListener(`terminal:exit:${pid}`, handler);
  },

  // 终端右键菜单辅助：系统剪贴板读写与日志导出
  ptyClipboardWrite: (text: string) => ipcRenderer.invoke('terminal:clipboard-write', text),
  ptyClipboardRead: () => ipcRenderer.invoke('terminal:clipboard-read') as Promise<string>,
  ptyExportLog: (content: string) => ipcRenderer.invoke('terminal:export-log', content) as Promise<{ ok: boolean; canceled: boolean; path?: string }>,

  // File watching
  watchDirectory: (dir: string) => ipcRenderer.invoke('fs:watch-dir', dir),
  unwatchDirectory: (dir: string) => ipcRenderer.invoke('fs:unwatch-dir', dir),
  onDirChanged: (callback: (dir: string) => void) => {
    const handler = (_: Electron.IpcRendererEvent, dir: string) => callback(dir);
    ipcRenderer.on('fs:dir-changed', handler);
    return () => ipcRenderer.removeListener('fs:dir-changed', handler);
  },

  // Device event push
  onDeviceChange: (callback: (devices: unknown[]) => void) => {
    const handler = (_: Electron.IpcRendererEvent, devices: unknown[]) => callback(devices);
    ipcRenderer.on('system:devices-changed', handler);
    return () => ipcRenderer.removeListener('system:devices-changed', handler);
  },
  // GVfs session devices (MTP phones / PTP cameras) event push
  onGvfsChange: (callback: (volumes: unknown[]) => void) => {
    const handler = (_: Electron.IpcRendererEvent, volumes: unknown[]) => callback(volumes);
    ipcRenderer.on('system:gvfs-changed', handler);
    return () => ipcRenderer.removeListener('system:gvfs-changed', handler);
  },
  hasDeviceWatcher: () => ipcRenderer.invoke('system:has-device-watcher'),

  // Job system (batch file operations with progress + cancel)
  startJob: (params: unknown) => ipcRenderer.invoke('job:start', params),
  cancelJob: (jobId: string) => ipcRenderer.invoke('job:cancel', jobId),
  onJobProgress: (jobId: string, callback: (data: unknown) => void) => {
    const handler = (_: Electron.IpcRendererEvent, data: unknown) => {
      if ((data as { jobId?: string }).jobId === jobId) callback(data);
    };
    ipcRenderer.on('job:progress', handler);
    return () => ipcRenderer.removeListener('job:progress', handler);
  },
  onJobComplete: (jobId: string, callback: (data: unknown) => void) => {
    const handler = (_: Electron.IpcRendererEvent, data: unknown) => {
      if ((data as { jobId?: string }).jobId === jobId) {
        callback(data);
        ipcRenderer.removeListener('job:complete', handler);
      }
    };
    ipcRenderer.on('job:complete', handler);
    return () => ipcRenderer.removeListener('job:complete', handler);
  },
});
