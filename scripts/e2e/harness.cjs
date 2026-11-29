/**
 * e2e 测试公共 harness。
 *
 * 以 `pnpm exec electron scripts/e2e/<name>.test.cjs` 方式运行（Electron 自身
 * 即测试框架）：加载真实构建产物（dist/index.html + dist-electron/preload.js），
 * 用 sendInputEvent 模拟鼠标/键盘、executeJavaScript 读取/操作页面状态、
 * node:assert 断言。不引入任何测试框架依赖。
 *
 * 使用方式：
 *   const h = require('./harness.cjs');
 *   h.run('测试名', async (h) => { ... });
 *   h.finish();
 *
 * 已知坑点（编写测试时注意）：
 * - React 受控输入：直接 el.value = 不触发 onChange，必须用
 *   HTMLInputElement.prototype 的 value setter 写入再派发 input 事件
 *   （setReactInput 已封装；md-* 组件需定位 shadow root 内 input）。
 * - sendInputEvent 坐标：DIP 坐标，窗口有 zoom 时需按 zoom factor 换算
 *   （clickEl 已封装，内部自动换算）。
 * - lit-react 事件映射：md-* 组件交互以宿主元素为目标（click 挂宿主）；
 *   受控组件（md-text-field 等）需改 shadow 内 input。
 * - Dialog 串行化：连续弹窗有 250ms 间隔（DIALOG_GAP_MS），
 *   对话框关闭动画 ~200ms，操作间用 waitDialogAnim() 等待。
 *
 * 与 electron/main.ts 的一致性约定：本文件中的 scheme 注册、
 * preview:// 协议、main.ts 顶层直接注册的 handler（theme:get-css、
 * app:get-startup-path、picker:get-config、fs:watch-dir
 * 等）均为主进程实现的手工复制——修改 main.ts 时须同步更新这里。
 * **例外**：D-Bus 服务后端（portal FileChooser / FileManager1）已抽成
 * electron/backends.ts 共享模块、启动器条目创建抽成
 * electron/launcherEntry.ts 共享模块——main.ts 与 harness 走同一条接线
 * （无手工副本，改坏注册接线 e2e 直接失败）；后端总线名用进程级
 * 随机名隔离（见 E2E_PORTAL_BUS_NAME）。
 */
const { app, BrowserWindow, protocol, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const { createReadStream } = require('fs');
const { Readable } = require('stream');

// 与 main.ts 同源：libuv 线程池扩容须在首个 fs 操作前（harness 即主进程）
process.env.UV_THREADPOOL_SIZE ||= '8';

const ROOT = path.resolve(__dirname, '..', '..');
const DIST = path.join(ROOT, 'dist');
const DIST_ELECTRON = path.join(ROOT, 'dist-electron');

// ── scheme 注册（与 electron/main.ts 同步）──
protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { secure: true, supportFetchAPI: true, bypassCSP: true } },
  { scheme: 'preview', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, bypassCSP: true } },
]);

/**
 * 解析单段 Range 请求头（与 electron/main.ts 的 parseRangeHeader 同步）。
 */
function parseRangeHeader(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return 'invalid';
  const first = m[1];
  const last = m[2];
  if (first === '' && last === '') return 'invalid';
  let start;
  let end;
  if (first === '') {
    const suffix = parseInt(last, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid';
    start = Math.max(size - suffix, 0);
    end = size - 1;
  } else {
    start = parseInt(first, 10);
    end = last === '' ? size - 1 : parseInt(last, 10);
    if (!Number.isFinite(start) || (last !== '' && !Number.isFinite(end))) return 'invalid';
    end = Math.min(end, size - 1);
  }
  if (start < 0 || end < start || start >= size) return 'invalid';
  return { start, end };
}

/**
 * 配置写入助手（`h.setConfig` / `h.unsetConfig` 的实现，setupApp 时装配）。
 * @type {null | ((patch: Record<string, unknown>) => void)}
 */
let setConfigImpl = null;
/** @type {null | ((keys: string[]) => void)} */
let unsetConfigImpl = null;

/** 所有测试窗口集合（getWindows 供窗口级广播 handler 使用） */
const windows = new Set();

/**
 * 最近创建的测试窗口（失败工件/诊断快照用：`h.run` 不知道具体用例用了哪个窗口）。
 * @type {Electron.BrowserWindow|null}
 */
let lastCreatedWindow = null;

/**
 * 用例筛选（`--only <子串>` 或 `HOSHINEKO_E2E_ONLY`）：
 * 只跑名字包含该子串的 `h.run`，便于单条迭代（00 秒级反馈，而不是整文件 40s）。
 * @type {string|null}
 */
const ONLY_FILTER = (() => {
  const i = process.argv.indexOf('--only');
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  return process.env.HOSHINEKO_E2E_ONLY || null;
})();
/** 每窗口启动路径（app:get-startup-path，与 main.ts 同步） */
const startupPathByWindow = new WeakMap();
/** 每窗口启动定位提示（FileManager1 ShowItems/ShowItemProperties，与 main.ts 同步） */
const startupSelectByWindow = new WeakMap();
/** 每窗口选择器配置（picker:get-config，与 main.ts 同步） */
const pickerConfigByWindow = new WeakMap();
/** 每窗口目录监听（fs:watch-dir/unwatch-dir，与 main.ts 同步） */
const watchListenersByWindow = new WeakMap();
/** 设备卸载/弹出前的释放回调记录（与 main.ts 的 releaseDevicePins 同位置接线） */
const releasePinCalls = [];
/** 固定项快照缓存与文件（与 main.ts 的 app:set-pinned-dirs / loadPinnedSnapshot 同步） */
let pinnedSnapshotCache = null;
const pinnedSnapshotFile = () => path.join(app.getPath('userData'), 'sidebar-pinned.json');
/** 选择器显示偏好快照缓存与文件（与 main.ts 的 app:set-picker-view-prefs 同步） */
let pickerViewPrefsCache = null;
const pickerViewPrefsFile = () => path.join(app.getPath('userData'), 'picker-prefs.json');
/** 选择器设置快照缓存与文件（与 main.ts 的 app:set-picker-settings 同步，确认时同步组） */
let pickerSettingsCache = null;
const pickerSettingsFile = () => path.join(app.getPath('userData'), 'picker-settings.json');
/** 主题快照缓存与文件（与 main.ts 的 app:set-theme-snapshot / loadThemeSnapshot 同步） */
let themeSnapshotCache = null;
const themeSnapshotFile = () => path.join(app.getPath('userData'), 'theme-snapshot.json');
/**
 * 选择器快照注入开关（默认 true = 服务模式语义）：置 false 模拟真实
 * main.ts 的 GUI 模式——选择器不注入快照，回落共享 session 的
 * localStorage（e2e 43 测此路径）。
 */
let injectPickerSnapshots = true;
/** 设置选择器快照注入开关（须在创建选择器窗口前调用） */
function setPickerSnapshotInjection(enabled) {
  injectPickerSnapshots = Boolean(enabled);
}

/**
 * 服务模式配置快照模拟（v0 步 6b）：置 true 后新建窗口的 preload 会拿到
 * `restricted: true` + 选择器白名单子集（与 main.ts 的 SERVICE_ONLY_MODE 一致）。
 * 须在创建目标窗口之前调用（快照在 preload 顶层只取一次）。
 *
 * @type {boolean}
 */
let restrictedConfigSnapshot = false;

/**
 * 设置「服务模式配置快照」模拟开关。
 *
 * @param {boolean} enabled - 是否只下发白名单子集
 */
function setRestrictedConfigSnapshot(enabled) {
  restrictedConfigSnapshot = Boolean(enabled);
}

/**
 * 校验选择器设置快照（与 main.ts sanitizePickerSettings 同步）：
 * 任一字段非法则整体丢弃返回 null（不注入）。locale 可选（老版本
 * 快照无该字段仍可用）：'auto' 或 `xx-XX` 形态。
 */
function sanitizePickerSettings(input) {
  const it = (input ?? {}) || {};
  if (typeof it.searchGroupByDir !== 'boolean') return null;
  if (typeof it.showFullPathTitle !== 'boolean') return null;
  const settings = {
    searchGroupByDir: it.searchGroupByDir,
    showFullPathTitle: it.showFullPathTitle,
  };
  if (it.locale !== undefined) {
    if (typeof it.locale !== 'string' || !/^(auto|[a-z]{2}-[A-Z]{2})$/.test(it.locale)) return null;
    settings.locale = it.locale;
  }
  return settings;
}

/**
 * 校验主题快照（与 main.ts sanitizeThemeSnapshot 同步）：任一字段非法
 * 则整体丢弃返回 null（不注入）。
 */
function sanitizeThemeSnapshot(input) {
  const it = (input ?? {}) || {};
  const darkMode = it.darkMode;
  if (darkMode !== null && typeof darkMode !== 'boolean') return null;
  const cfg = it.config;
  if (cfg === null) return { config: null, darkMode };
  if (typeof cfg !== 'object') return null;
  const KINDS = new Set(['preset', 'custom', 'wallpaper', 'matugen']);
  if (typeof cfg.kind !== 'string' || !KINDS.has(cfg.kind)) return null;
  const config = { kind: cfg.kind };
  for (const f of ['seed', 'presetId', 'wallpaperPath', 'matugenPath', 'scheme']) {
    if (cfg[f] !== undefined) {
      if (typeof cfg[f] !== 'string') return null;
      config[f] = cfg[f];
    }
  }
  if (cfg.wallpaperSource !== undefined) {
    if (cfg.wallpaperSource !== 'auto' && cfg.wallpaperSource !== 'pick') return null;
    config.wallpaperSource = cfg.wallpaperSource;
  }
  if (cfg.contrast !== undefined) {
    if (typeof cfg.contrast !== 'number' || !Number.isFinite(cfg.contrast)) return null;
    config.contrast = cfg.contrast;
  }
  return { config, darkMode };
}

/**
 * 后端总线名（进程级随机隔离）：每个测试文件是独立 Electron 进程，
 * pid + 随机后缀保证互不抢名、残留进程不串扰。元素首字符须非数字
 * （D-Bus 规范），故以 p/r 前缀。测试内请用 h.E2E_PORTAL_BUS_NAME /
 * h.E2E_FM1_BUS_NAME 作代理目标，勿再硬编码固定名。
 */
/** 最近 window:new 调用的目标目录（null = 无参数新窗口；e2e 断言用） */
const newWindowCalls = [];

const E2E_BUS_TAG = `p${process.pid}.r${Math.random().toString(36).slice(2, 8)}`;
const E2E_PORTAL_BUS_NAME = `org.freedesktop.impl.portal.desktop.hoshineko.e2e.${E2E_BUS_TAG}`;
const E2E_FM1_BUS_NAME = `org.freedesktop.FileManager1.hoshineko.e2e.${E2E_BUS_TAG}`;

/** 本进程的后端注册结果 Promise（registerIpc 内启动，测试 await 断言） */
let backendRegistrationPromise = null;

function getWindows() {
  return Array.from(windows);
}

let registered = false;
let watchdogArmed = false;

/**
 * 初始化测试环境：隔离 userData（临时目录）、注册全部 IPC handler
 * 与 media/preview 协议。重复调用幂等（单测试文件内只初始化一次）。
 *
 * @returns { userData: string } 隔离的用户数据目录（含 clipboard.json 等）
 */
async function setupApp() {
  // HOSHINEKO_E2E_USER_DATA 覆盖：多进程两段式测试（持久化回归）共享
  // 同一 userData；缺省仍为临时随机目录（进程级隔离）
  const userData = process.env.HOSHINEKO_E2E_USER_DATA
    ? process.env.HOSHINEKO_E2E_USER_DATA
    : (() => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-'));
      tempDirs.push(dir);
      return dir;
    })();
  app.setPath('userData', userData);
  // 沙箱 portal 配置目录：开发者机可能装有真实的 hoshineko.portal
  // （且无版本文件），启动版本检查会弹「版本不一致」弹窗干扰用例——
  // 默认指向不存在的沙箱目录（portalInstalled=false → 不弹）。需测
  // 版本弹窗的用例须在 setupApp 前自行设置 HOSHINEKO_PORTALS_DIR。
  // 注意：system.js 的 registerSystemHandlers 在 registerIpc 内读取该
  // 环境变量，必须在首次 setupApp 前设置。
  if (process.env.HOSHINEKO_PORTALS_DIR === undefined) {
    process.env.HOSHINEKO_PORTALS_DIR = path.join(userData, 'e2e-portals');
  }
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
  /**
   * 关掉 Chromium 的「遮挡/后台窗口降级」启发式。
   *
   * 多窗口 e2e（以及 `mutter --headless` 下 minimize 过的窗口）会被判定为
   * 被遮挡/后台化，Chromium 随即**停止为该窗口产出帧**——定时器照常，但
   * `requestAnimationFrame` 与 `ResizeObserver` 双双静默。表现为
   * `react-virtualized-auto-sizer` 永远测到 0 尺寸（`<div data-auto-sizer>`
   * 无子节点）、文件列表空白，且窗口 resize 也不自愈（e2e 105b、15 实测）。
   * 真实桌面上窗口重新可见会自行恢复，e2e 里必须关掉这段启发式，
   * 否则「先开的窗口被后开的窗口盖住」就会随机失败。
   */
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  // 全局看门狗：任一环节挂起（如 Wayland 合成器竞态导致 whenReady 不落定）
  // 时强制退出，避免测试进程无限期静默挂住
  if (!watchdogArmed) {
    watchdogArmed = true;
    const watchdog = setTimeout(() => {
      console.error('  ✗ WATCHDOG TIMEOUT（测试进程挂起，强制退出）');
      app.exit(1);
    }, 120_000);
    watchdog.unref();
  }
  if (!registered) {
    registered = true;
    await app.whenReady();
    registerIpc();
    registerProtocols();
  }
  return { userData };
}

/** 注册全部 IPC handler（dist-electron 编译产物 + main.ts 顶层 handler 副本） */
function registerIpc() {
  // 编译产物注册段（与 main.ts 相同的模块集合）
  require(path.join(DIST_ELECTRON, 'handlers', 'fs.js')).registerFsHandlers();
  // 第三参 = 与 main.ts 的 releaseDevicePins 同位置接线：e2e 只记录
  // 收到的挂载点列表（释放语义由真实 main.ts 实现；e2e 109 断言接线）
  require(path.join(DIST_ELECTRON, 'handlers', 'system.js')).registerSystemHandlers(
    undefined,
    undefined,
    async (mountpoints) => {
      releasePinCalls.push([...mountpoints]);
    },
  );
  // 新建窗口工厂：e2e 只记录调用参数（含「在新窗口打开」携带的目录），
  // 不真正创建窗口——避免测试里多出无法回收的窗口；需要断言时读
  // `h.newWindowCalls`。
  require(path.join(DIST_ELECTRON, 'handlers', 'window.js')).registerWindowHandlers(
    getWindows,
    (targetPath) => { newWindowCalls.push(targetPath ?? null); },
  );
  require(path.join(DIST_ELECTRON, 'handlers', 'theme.js')).registerThemeHandlers();
  require(path.join(DIST_ELECTRON, 'handlers', 'picker.js')).registerPickerHandlers(
    (config, parent) => createTestWindow({ picker: true, pickerConfig: config, parent }),
  );
  require(path.join(DIST_ELECTRON, 'jobs.js')).initJobHandlers();
  require(path.join(DIST_ELECTRON, 'pty.js')).setupPtyHandlers();

  // D-Bus 服务后端（portal FileChooser + FileManager1）：与 main.ts 共用
  // 同一条接线（backends.js 编译产物），**不做手工副本**——改坏注册
  // 接线 e2e 立即失败。总线名用进程级随机名（pid + 随机后缀）隔离：
  // 残留 e2e 进程（watchdog kill/Ctrl-C 遗留）持旧名也不串扰、不误判。
  backendRegistrationPromise = require(path.join(DIST_ELECTRON, 'backends.js')).registerServiceBackends({
    createPicker: (config, parent) => createTestWindow({ picker: true, pickerConfig: config, parent }),
    openWindow: (targetPath, opts) =>
      createTestWindow({
        argv: ['electron', targetPath],
        startupSelect: opts && opts.selectFileName
          ? { fileName: opts.selectFileName, openProperties: opts.openProperties }
          : null,
      }),
    portalBusName: E2E_PORTAL_BUS_NAME,
    fileManager1BusName: E2E_FM1_BUS_NAME,
  });

  const { startWatching, stopWatching } = require(path.join(DIST_ELECTRON, 'fsWatcher.js'));

  // 配置存储（v0 步 2–4，与 main.ts 的 config:snapshot / config:diagnostics /
  // config:migrate / config:set（含 config:changed 广播）同步）：
  // **preload 顶层会 sendSync('config:snapshot')**，
  // 缺这个 handler 会让窗口创建直接挂死。目录固定指向沙箱
  // （HOSHINEKO_E2E_CONFIG_DIR 可覆盖），绝不碰真实 ~/.config。
  const configDir = process.env.HOSHINEKO_E2E_CONFIG_DIR
    || path.join(app.getPath('userData'), 'config');
  const configStore = require(path.join(DIST_ELECTRON, 'configStore.js'))
    .createConfigStore({ dir: configDir });
  ipcMain.on('config:snapshot', (event) => {
    // 服务模式模拟（v0 步 6b）：只下发选择器白名单子集，restricted=true
    if (restrictedConfigSnapshot) {
      const { buildPickerConfigValues } = require(
        path.join(DIST_ELECTRON, 'config/pickerAllowlist.js'),
      );
      event.returnValue = {
        status: 'fresh',
        revision: 0,
        values: buildPickerConfigValues(configStore),
        restricted: true,
      };
      return;
    }
    const snap = configStore.snapshot();
    // 与 main.ts 同步：把合并队列里未落盘的写并入快照（新窗口首帧用）
    event.returnValue = Object.keys(pendingConfigPatch).length === 0
      ? snap
      : { ...snap, values: Object.freeze({ ...snap.values, ...pendingConfigPatch }) };
  });
  ipcMain.handle('config:diagnostics', () => configStore.diagnostics());
  ipcMain.handle('config:migrate', (_event, legacy) => {
    if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy)) {
      return { ok: false, code: 'INVALID_PAYLOAD' };
    }
    return configStore.migrate(legacy);
  });
  // preload 建窗时的同步迁移（与 main.ts 的 config:migrate-sync 同步）
  ipcMain.on('config:migrate-sync', (event, legacy) => {
    if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy)) {
      event.returnValue = { ok: false, code: 'INVALID_PAYLOAD' };
      return;
    }
    event.returnValue = configStore.migrate(legacy);
  });
  // 恢复默认：删除所有 settings 键（与 main.ts 的 config:reset-settings 同步）
  const { CONFIG_KEYS } = require(path.join(DIST_ELECTRON, 'config/schema.js'));
  // 种配置助手：走真实 store 校验与广播（等价于「用户上次会话改过这个键」）
  setConfigImpl = (patch) => {
    const result = configStore.set(patch);
    if (!result.ok) throw new Error(`setConfig 失败：${JSON.stringify(result)}`);
    broadcastPatch(patch, result.revision);
  };
  unsetConfigImpl = (keys) => {
    const result = configStore.unset(keys);
    if (!result.ok) throw new Error(`unsetConfig 失败：${JSON.stringify(result)}`);
    for (const win of getWindows()) {
      if (win.isDestroyed()) continue;
      for (const key of keys) {
        win.webContents.send('config:changed', { key, removed: true, revision: result.revision });
      }
    }
  };
  ipcMain.handle('config:reset-settings', () => {
    flushConfigWrites();
    const keys = Object.keys(CONFIG_KEYS).filter((key) => CONFIG_KEYS[key].part === 'settings');
    const present = keys.filter((key) => configStore.has(key));
    const result = configStore.unset(keys);
    if (result.ok) {
      for (const win of getWindows()) {
        if (win.isDestroyed()) continue;
        for (const key of present) {
          win.webContents.send('config:changed', { key, removed: true, revision: result.revision });
        }
      }
    }
    return result;
  });
  // 写入入口 + 单键广播（与 main.ts 的 config:set / config:changed 同步）
  //
  // 200 ms 合并窗口同样照搬：e2e 124b 断言的正是「同一窗口内多次写入只产生
  // 一个 revision」，harness 若不合并就测不到真实行为。
  const CONFIG_WRITE_MERGE_MS = 200;
  let pendingConfigPatch = {};
  let pendingConfigResolvers = [];
  let configFlushTimer = null;
  const broadcastPatch = (patch, revision) => {
    for (const win of getWindows()) {
      if (win.isDestroyed()) continue;
      for (const [key, value] of Object.entries(patch)) {
        win.webContents.send('config:changed', { key, value, revision });
      }
    }
  };
  const flushConfigWrites = () => {
    if (configFlushTimer) {
      clearTimeout(configFlushTimer);
      configFlushTimer = null;
    }
    const patch = pendingConfigPatch;
    const resolvers = pendingConfigResolvers;
    pendingConfigPatch = {};
    pendingConfigResolvers = [];
    if (Object.keys(patch).length === 0) {
      const idle = { ok: true, revision: configStore.snapshot().revision };
      for (const resolve of resolvers) resolve(idle);
      return idle;
    }
    const result = configStore.set(patch);
    if (result.ok) broadcastPatch(patch, result.revision);
    for (const resolve of resolvers) resolve(result);
    return result;
  };
  ipcMain.handle('config:set', (_event, patch, expectedRevision) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return { ok: false, code: 'INVALID_PAYLOAD' };
    }
    if (typeof expectedRevision === 'number') {
      flushConfigWrites();
      const result = configStore.set(patch, expectedRevision);
      if (result.ok) broadcastPatch(patch, result.revision);
      return result;
    }
    Object.assign(pendingConfigPatch, patch);
    return new Promise((resolve) => {
      pendingConfigResolvers.push(resolve);
      if (!configFlushTimer) configFlushTimer = setTimeout(flushConfigWrites, CONFIG_WRITE_MERGE_MS);
    });
  });

  // ── 以下与 main.ts 顶层直接注册的 handler 一一对应 ──
  ipcMain.handle('theme:get-css', async (_e, customPath) => {
    // 与 main.ts 同步：指定 Matugen 配置文件时读它，否则回落默认路径
    const themePath = typeof customPath === 'string' && path.isAbsolute(customPath)
      ? customPath
      : path.join(os.homedir(), '.config', 'matugen', 'theme.css');
    try {
      return await fs.promises.readFile(themePath, 'utf-8');
    } catch {
      return null;
    }
  });

  ipcMain.handle('app:get-version', () => app.getVersion());

  ipcMain.handle('shell:open-external', async (_event, url) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
    return false; // 测试环境不真正打开外部浏览器
  });

  ipcMain.handle('fs:watch-dir', (event, dir) => {
    const sender = event.sender;
    let listeners = watchListenersByWindow.get(sender);
    if (!listeners) {
      listeners = new Map();
      watchListenersByWindow.set(sender, listeners);
    }
    if (listeners.has(dir)) return;
    const listener = (changedDir) => {
      if (!sender.isDestroyed()) sender.send('fs:dir-changed', changedDir);
    };
    listeners.set(dir, listener);
    try {
      startWatching(dir, listener);
    } catch {
      /* 目录不可访问：静默跳过 */
    }
  });

  ipcMain.handle('fs:unwatch-dir', (event, dir) => {
    const listeners = watchListenersByWindow.get(event.sender);
    if (!listeners) return;
    const listener = listeners.get(dir);
    if (listener) {
      listeners.delete(dir);
      stopWatching(dir, listener);
    }
  });

  ipcMain.handle('app:get-startup-path', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return win ? (startupPathByWindow.get(win) ?? null) : null;
  });

  ipcMain.handle('app:get-startup-request', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const select = win ? startupSelectByWindow.get(win) : undefined;
    return {
      startPath: win ? (startupPathByWindow.get(win) ?? null) : null,
      selectFileName: select?.fileName,
      openProperties: select?.openProperties ?? false,
    };
  });

  ipcMain.handle('picker:get-config', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return win ? (pickerConfigByWindow.get(win) ?? null) : null;
  });

  // 与 main.ts 的 app:set-pinned-dirs 同步：GUI 渲染进程上报固定项，
  // 内存缓存 + 原子落盘快照，供选择器窗口注入（见 createTestWindow）
  ipcMain.handle('app:set-pinned-dirs', async (_event, input) => {
    const dirs = Array.isArray(input)
      ? input
          .filter((it) => it && typeof it.path === 'string' && it.path.startsWith('/') && typeof it.name === 'string')
          .map((it) => ({ name: it.name.slice(0, 255), path: it.path, isDir: it.isDir === true }))
          .slice(0, 100)
      : [];
    pinnedSnapshotCache = dirs;
    try {
      const tmp = `${pinnedSnapshotFile()}.tmp`;
      await fs.promises.writeFile(tmp, JSON.stringify(dirs), 'utf-8');
      await fs.promises.rename(tmp, pinnedSnapshotFile());
    } catch {
      /* 写快照失败：仅影响固定项注入，不阻塞测试 */
    }
    // 模拟 main.ts 服务模式的快照实时监听（startSnapshotWatcher）：
    // GUI 改动即广播到所有窗口（打开中的选择器/保存器实时跟随）
    for (const w of windows) {
      if (!w.isDestroyed()) w.webContents.send('picker:pinned-dirs-changed', dirs);
    }
  });

  // 与 main.ts 的 app:set-picker-view-prefs 同步：GUI 渲染进程上报
  // 选择器只读显示偏好（视图模式/分类/排序等，立即同步组），
  // 内存缓存 + 原子落盘快照
  ipcMain.handle('app:set-picker-view-prefs', async (_event, input) => {
    const it = (input ?? {}) || {};
    const valid =
      (it.viewMode === 'grid' || it.viewMode === 'list') &&
      typeof it.iconSize === 'number' &&
      typeof it.showHiddenFiles === 'boolean' &&
      typeof it.filledIcons === 'boolean' &&
      typeof it.marqueeEnabled === 'boolean' &&
      (it.sortBy === 'name' || it.sortBy === 'size' || it.sortBy === 'date') &&
      (it.sortOrder === 'asc' || it.sortOrder === 'desc') &&
      typeof it.groupingEnabled === 'boolean' &&
      // 与 main.ts sanitizePickerViewPrefs 同步：可选向后兼容旧快照
      (it.sortControlsCollapsed === undefined || typeof it.sortControlsCollapsed === 'boolean') &&
      (it.sortControlsAutoCollapse === undefined || typeof it.sortControlsAutoCollapse === 'boolean');
    pickerViewPrefsCache = valid
      ? {
          viewMode: it.viewMode,
          iconSize: Math.min(128, Math.max(16, Math.round(it.iconSize))),
          showHiddenFiles: it.showHiddenFiles,
          filledIcons: it.filledIcons,
          marqueeEnabled: it.marqueeEnabled,
          sortBy: it.sortBy,
          sortOrder: it.sortOrder,
          groupingEnabled: it.groupingEnabled,
          sortControlsCollapsed: it.sortControlsCollapsed ?? false,
          sortControlsAutoCollapse: it.sortControlsAutoCollapse ?? false,
        }
      : null;
    try {
      const tmp = `${pickerViewPrefsFile()}.tmp`;
      await fs.promises.writeFile(tmp, JSON.stringify(pickerViewPrefsCache ?? {}), 'utf-8');
      await fs.promises.rename(tmp, pickerViewPrefsFile());
    } catch {
      /* 写快照失败：仅影响偏好注入，不阻塞测试 */
    }
    // 模拟 main.ts 服务模式的快照实时监听（startSnapshotWatcher）：
    // GUI 改动即广播到所有窗口（打开中的选择器/保存器实时跟随）
    for (const w of windows) {
      if (!w.isDestroyed()) w.webContents.send('picker:view-prefs-changed', pickerViewPrefsCache);
    }
  });

  // 与 main.ts 的 app:set-theme-snapshot 同步：GUI 渲染进程上报主题
  // （settings.theme + settings.darkMode），内存缓存 + 原子落盘快照，
  // 供选择器窗口注入（见 createTestWindow），并广播实时跟随
  ipcMain.handle('app:set-theme-snapshot', async (_event, input) => {
    themeSnapshotCache = sanitizeThemeSnapshot(input);
    try {
      const tmp = `${themeSnapshotFile()}.tmp`;
      await fs.promises.writeFile(tmp, JSON.stringify(themeSnapshotCache ?? {}), 'utf-8');
      await fs.promises.rename(tmp, themeSnapshotFile());
    } catch {
      /* 写快照失败：仅影响主题注入，不阻塞测试 */
    }
    // 模拟 main.ts 服务模式的快照实时监听（startSnapshotWatcher）
    for (const w of windows) {
      if (!w.isDestroyed()) w.webContents.send('picker:theme-changed', themeSnapshotCache);
    }
  });

  // 与 main.ts 的 app:set-picker-settings 同步：GUI 渲染进程在设置
  // 按下确定/退出时上报选择器设置（确认时同步组，如搜索分类），
  // 内存缓存 + 原子落盘快照，供选择器窗口注入，并广播实时跟随
  ipcMain.handle('app:set-picker-settings', async (_event, input) => {
    pickerSettingsCache = sanitizePickerSettings(input);
    try {
      const tmp = `${pickerSettingsFile()}.tmp`;
      await fs.promises.writeFile(tmp, JSON.stringify(pickerSettingsCache ?? {}), 'utf-8');
      await fs.promises.rename(tmp, pickerSettingsFile());
    } catch {
      /* 写快照失败：仅影响设置注入，不阻塞测试 */
    }
    // 模拟 main.ts 服务模式的快照实时监听（startSnapshotWatcher）
    for (const w of windows) {
      if (!w.isDestroyed()) w.webContents.send('picker:settings-changed', pickerSettingsCache);
    }
  });

  // 与 main.ts 的 app:ensure-launcher-entry 同一接线：核心逻辑在
  // launcherEntry.js 共享模块（编译产物），**不做手工副本**——仅环境
  // 路径不同（沙箱目录）。main.ts 用真实路径（app.getPath('desktop') /
  // XDG_DATA_HOME / APPIMAGE / resourcesPath 图标），harness 用沙箱
  // userData 下目录 + 环境变量覆盖（测试可改 exec 路径测转义）。gio
  // 传 null 跳过 metadata::trusted（沙箱无意义且不依赖系统 glib）。
  const launcherEntry = require(path.join(DIST_ELECTRON, 'launcherEntry.js'));
  const launcherEnv = () => {
    const userData = app.getPath('userData');
    const dataHome = path.join(userData, 'xdg-data');
    return {
      desktopDir: process.env.HOSHINEKO_E2E_DESKTOP_DIR || path.join(userData, 'Desktop'),
      applicationsDir: process.env.HOSHINEKO_E2E_APPMENU_DIR || path.join(dataHome, 'applications'),
      iconsDir: path.join(dataHome, 'icons', 'hicolor', 'scalable'),
      userDataDir: userData,
      execPath: process.env.HOSHINEKO_E2E_LAUNCHER_EXEC || '/opt/HoshinekoFM/HoshinekoFM',
      appImage: process.env.HOSHINEKO_E2E_LAUNCHER_APPIMAGE || null,
      iconSource: path.join(__dirname, '..', '..', 'src', 'icon.svg'),
      gioExecutable: null,
    };
  };
  ipcMain.handle('app:ensure-launcher-entry', async (_event, kind) => {
    if (kind !== 'desktop' && kind !== 'appmenu') {
      return { success: false, created: false, code: 'INVALID_KIND' };
    }
    return launcherEntry.ensureLauncherEntry(kind, launcherEnv());
  });
  ipcMain.handle('app:remove-launcher-entry', async (_event, kind) => {
    if (kind !== 'desktop' && kind !== 'appmenu') {
      return { success: false, removed: false, code: 'INVALID_KIND' };
    }
    return launcherEntry.removeLauncherEntry(kind, launcherEnv());
  });
  // review 29 #9：启动器条目存在性查询（快捷方式设置页「创建/移除」显隐）
  ipcMain.handle('app:get-launcher-entry-status', async () => {
    const env = launcherEnv();
    const [desktop, appmenu] = await Promise.all([
      launcherEntry.getLauncherEntryExists('desktop', env),
      launcherEntry.getLauncherEntryExists('appmenu', env),
    ]);
    return { desktop, appmenu };
  });
}

/** 注册 media/preview 协议（与 main.ts 的 handler 同步） */
function registerProtocols() {
  const { getThumbnail, detectMime, THUMB_QUEUE_DROPPED } = require(path.join(DIST_ELECTRON, 'fsUtils.js'));

  // 与 main.ts 同步：1×1 透明 PNG 占位图（队列淘汰哨兵 / 请求已取消时回退）
  const THUMB_PLACEHOLDER_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64',
  );

  protocol.handle('media', async (request) => {
    // 与 main.ts media 协议同步：URL 形态 `media://<路径>[?v=<世代>&s=<尺寸>]`，
    // 世代仅作缩略图队列优先级、尺寸随图标大小动态调整（缓存 key 含尺寸）
    const raw = request.url.slice('media://'.length);
    const qIdx = raw.indexOf('?');
    const decodedPath = decodeURIComponent(qIdx === -1 ? raw : raw.slice(0, qIdx));
    const params = qIdx === -1 ? new URLSearchParams() : new URLSearchParams(raw.slice(qIdx + 1));
    const epoch = Number(params.get('v')) || 0;
    const sizeRaw = Number(params.get('s')) || 256;
    const size = Math.min(512, Math.max(16, Math.round(sizeRaw)));
    const thumbPath = await getThumbnail(decodedPath, size, false, epoch, request.signal);
    if (request.signal.aborted || thumbPath === THUMB_QUEUE_DROPPED) {
      return new Response(THUMB_PLACEHOLDER_PNG, {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'Content-Length': String(THUMB_PLACEHOLDER_PNG.length),
        },
      });
    }
    if (thumbPath) {
      const { net } = require('electron');
      const { pathToFileURL } = require('url');
      return net.fetch(pathToFileURL(thumbPath).toString());
    }
    const { net } = require('electron');
    const { pathToFileURL } = require('url');
    return net.fetch(pathToFileURL(decodedPath).toString());
  });

  protocol.handle('preview', async (request) => {
    const filePath = decodeURIComponent(new URL(request.url).pathname);
    if (!path.isAbsolute(filePath)) return new Response('invalid path', { status: 400 });
    let stats;
    try {
      stats = await fs.promises.stat(filePath);
    } catch {
      return new Response('not found', { status: 404 });
    }
    if (!stats.isFile()) return new Response('not a regular file', { status: 400 });
    const mime = await detectMime(filePath).catch(() => null);
    const baseHeaders = {
      'Accept-Ranges': 'bytes',
      'Content-Type': mime ?? 'application/octet-stream',
    };
    const rangeHeader = request.headers.get('Range');
    if (rangeHeader) {
      const parsed = parseRangeHeader(rangeHeader, stats.size);
      if (parsed === 'invalid' || parsed === null) {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${stats.size}` } });
      }
      const { start, end } = parsed;
      const stream = createReadStream(filePath, { start, end });
      return new Response(Readable.toWeb(stream), {
        status: 206,
        headers: {
          ...baseHeaders,
          'Content-Length': String(end - start + 1),
          'Content-Range': `bytes ${start}-${end}/${stats.size}`,
        },
      });
    }
    const stream = createReadStream(filePath);
    return new Response(Readable.toWeb(stream), {
      status: 200,
      headers: { ...baseHeaders, 'Content-Length': String(stats.size) },
    });
  });
}

/** 解析启动路径（与 main.ts resolveStartupPath 逻辑一致） */
function resolveStartupPath(argv) {
  const lastArg = argv[argv.length - 1];
  if (!lastArg || lastArg === '.') return null;
  // 白名单虚拟根页（与 main.ts v4.0.1000 同步）
  if (lastArg === 'settings://' || lastArg === 'objects://') return lastArg;
  try {
    const st = fs.statSync(lastArg);
    if (st.isDirectory()) return lastArg;
    if (st.isFile()) return path.dirname(lastArg);
  } catch {
    /* 不存在：忽略 */
  }
  return null;
}

/**
 * 创建测试窗口（默认加载真实 dist/index.html + 真实 preload）。
 * argv 最后一个参数为存在的目录/文件时作为启动路径（与 main.ts 一致）；
 * picker=true 时以 `?mode=picker` 加载选择器界面并登记配置。
 *
 * 快照注入开关（injectPickerSnapshots，默认 true）：真实 main.ts 只在
 * 服务模式（--portal/--filemanager1）注入快照，GUI 模式选择器共享
 * session 走 localStorage 回落（见 FilePicker 的 localSearchGroupByDir /
 * localShowFullPathTitle）。harness 无服务模式进程，默认按服务模式语义
 * 注入（e2e 32/33/40/41 覆盖该链路）；测 GUI 模式回落用
 * `h.setPickerSnapshotInjection(false)` 关闭注入（e2e 43）。
 */
/**
 * 把本测试进程的窗口挪到 niri 的**隐藏工作区**（niri 专用，可选）。
 *
 * 目的：跑全量 e2e 时窗口不要占着用户的桌面（一轮 20 分钟、124 个窗口）。
 * 由 `HOSHINEKO_E2E_HIDDEN_WS=1` 开启（仅 niri 生效：需要 `NIRI_SOCKET` 与
 * `niri` CLI）。实现要点：
 * - 按 PID 认领窗口（测试窗口都属于本测试进程，不依赖标题/app_id）；
 * - 目标工作区 id 缓存；工作区空掉会被 niri 自动回收，下次重新在末尾 +1 建一个；
 * - `--focus false`：焦点留在用户原工作区，不把用户视角拽走；
 * - niri 不可用/命令失败时静默跳过（不影响用例，只是窗口会留在桌面）。
 */
let hiddenWorkspaceId = null;

function parkE2EWindows() {
  if (process.env.HOSHINEKO_E2E_HIDDEN_WS !== '1' || !process.env.NIRI_SOCKET) return;
  try {
    const run = (args) => spawnSync('niri', ['msg', ...args], { encoding: 'utf-8', timeout: 3000 });
    const workspaces = JSON.parse(run(['--json', 'workspaces']).stdout || '[]');
    const allWindows = JSON.parse(run(['--json', 'windows']).stdout || '[]');
    const before = allWindows.filter((w) => w.pid === process.pid);
    if (before.length === 0) return;
    let target = workspaces.find((w) => w.id === hiddenWorkspaceId);
    if (!target) {
      // 目标 = 序号最大的工作区；若它已有窗口（是用户在用的）则再往后建一个
      const maxIdx = workspaces.reduce((m, w) => Math.max(m, w.idx ?? 0), 0);
      const last = workspaces.find((w) => w.idx === maxIdx);
      const occupied = new Set(allWindows.map((w) => w.workspace_id));
      const idx = last && !occupied.has(last.id) ? maxIdx : maxIdx + 1;
      target = { idx, id: null };
    }
    for (const w of before) {
      if (target.id !== null && w.workspace_id === target.id) continue;
      run(['action', 'move-window-to-workspace', '--window-id', String(w.id), '--focus', 'false', String(target.idx)]);
    }
    const after = JSON.parse(run(['--json', 'windows']).stdout || '[]')
      .filter((w) => w.pid === process.pid);
    if (after.length > 0) hiddenWorkspaceId = after[0].workspace_id;
  } catch { /* niri 不可用：保持窗口在桌面，不影响测试 */ }
}

async function createTestWindow({ argv = [], picker = false, pickerConfig = null, parent = null, width = 1400, height = 900, startupSelect = null } = {}) {
  const startupPath = resolveStartupPath(argv);
  const win = new BrowserWindow({
    show: true,
    width,
    height,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(DIST_ELECTRON, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
    },
    ...(parent ? { parent } : {}),
  });
  windows.add(win);
  lastCreatedWindow = win;
  win.on('closed', () => {
    windows.delete(win);
    if (lastCreatedWindow === win) lastCreatedWindow = null;
  });
  // 隐藏工作区（可选）：窗口映射后挪走，再补一次兜底（映射可能滞后）
  setTimeout(parkE2EWindows, 150);
  setTimeout(parkE2EWindows, 600);
  // 最大化状态推送（与 main.ts createWindow 同步）：
  // 自定义标题栏的 最大化/还原 按钮图标随状态切换
  const emitMaximizeState = () => {
    if (!win.isDestroyed()) win.webContents.send('window:maximized-changed', win.isMaximized());
  };
  win.on('maximize', emitMaximizeState);
  win.on('unmaximize', emitMaximizeState);
  if (startupPath) startupPathByWindow.set(win, startupPath);
  if (startupSelect) startupSelectByWindow.set(win, startupSelect);
  if (picker && pickerConfig && injectPickerSnapshots) {
    // 与 main.ts 服务模式注入同步：选择器窗口补上固定项与显示偏好快照
    // （userData 隔离下 localStorage 读不到 GUI 固定项/偏好）
    if (pinnedSnapshotCache === null) {
      try {
        const raw = await fs.promises.readFile(pinnedSnapshotFile(), 'utf-8');
        pinnedSnapshotCache = JSON.parse(raw);
      } catch {
        pinnedSnapshotCache = [];
      }
    }
    if (pickerViewPrefsCache === null) {
      try {
        const raw = await fs.promises.readFile(pickerViewPrefsFile(), 'utf-8');
        pickerViewPrefsCache = JSON.parse(raw);
      } catch {
        pickerViewPrefsCache = null;
      }
    }
    if (themeSnapshotCache === null) {
      try {
        const raw = await fs.promises.readFile(themeSnapshotFile(), 'utf-8');
        themeSnapshotCache = sanitizeThemeSnapshot(JSON.parse(raw));
      } catch {
        themeSnapshotCache = null;
      }
    }
    if (pickerSettingsCache === null) {
      try {
        const raw = await fs.promises.readFile(pickerSettingsFile(), 'utf-8');
        pickerSettingsCache = sanitizePickerSettings(JSON.parse(raw));
      } catch {
        pickerSettingsCache = null;
      }
    }
    if (pinnedSnapshotCache.length > 0) {
      pickerConfig = { ...pickerConfig, pinnedDirs: pinnedSnapshotCache };
    }
    if (pickerViewPrefsCache) {
      pickerConfig = { ...pickerConfig, viewPrefs: pickerViewPrefsCache };
    }
    if (themeSnapshotCache) {
      pickerConfig = { ...pickerConfig, theme: themeSnapshotCache };
    }
    if (pickerSettingsCache) {
      pickerConfig = { ...pickerConfig, settings: pickerSettingsCache };
    }
  }
  if (picker && pickerConfig) {
    // 与 main.ts createWindow 一致：两种模式都登记配置（pickering:get-config
    // 的来源），快照注入只是服务模式分支（上面的 injectPickerSnapshots 块）
    pickerConfigByWindow.set(win, pickerConfig);
  }
  // headless mutter：新窗口与 reload 之后不一定能拿到帧（rAF/ResizeObserver
  // 静默 → AutoSizer 恒测 0 尺寸 → 文件列表空白）。每次文档加载完成都主动
  // 踢一帧，保证「窗口可用 = 帧在流动」，用例不必各自记得调 pumpFrames。
  win.webContents.on('did-finish-load', () => { void pumpFrames(win); });
  if (picker) {
    await win.loadFile(path.join(DIST, 'index.html'), { query: { mode: 'picker' } });
  } else {
    await win.loadFile(path.join(DIST, 'index.html'));
  }
  // 建窗即保证帧流动（capturePage 一次即可；真实桌面第一次就返回）
  await pumpFrames(win);
  return win;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 在窗口内执行 JS 表达式并返回结构化结果（异常不抛到主进程）。
 */
async function js(win, expr, userGesture = false) {
  try {
    const value = await win.webContents.executeJavaScript(expr, userGesture);
    return { ok: true, value };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/**
 * 轮询等待窗口内表达式为真（React 渲染异步，断言一律用它）。
 * @returns 表达式最终值
 */
async function waitFor(win, expr, { timeout = 10000, interval = 100 } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const r = await js(win, expr);
    if (r.ok && r.value) return r.value;
    await sleep(interval);
  }
  // 失败路径附带状态快照：不用再手写调试脚本复现（见 docs/e2e无头运行与可靠性方案.md P0-2）
  const snap = await failureSnapshot(win);
  throw new Error(
    `waitFor timeout: ${expr}\n  屏幕状态: ${JSON.stringify(snap)}`,
  );
}

/**
 * 强制合成器出帧（headless mutter 专用兜底），直到 rAF 恢复。
 *
 * **背景**：`mutter --headless` 下窗口经过一次真实 `minimize()` → `restore()`
 * 之后，该窗口的 compositor 不再产出帧——`requestAnimationFrame` 与
 * `ResizeObserver` 双双静默（实测：定时器正常、rAF/RO 永不回调）。重载后
 * `react-virtualized-auto-sizer` 因此永远测到 0 尺寸（`<div data-auto-sizer>`
 * 无子节点），文件列表空白且**不会自愈**（窗口 resize 也无效）。
 *
 * `webContents.capturePage()` 会请求一次绘制，能把这个窗口的帧管线踢活
 * （实测调用后 rAF/RO 恢复、列表正常渲染）。reload 之后的调用要等文档
 * 起来才有效，因此这里**轮询到 rAF 真的回调**为止（每轮最多等 ~700ms）。
 * 真实桌面会话 rAF 天然正常，一次就返回。
 *
 * 触发时机：`createTestWindow()`（建窗后 + 每次 `did-finish-load`）与需要
 * 后续交互的 minimize/restore 段（用例显式调用）。
 *
 * @param {Electron.BrowserWindow} win 目标窗口
 * @param {number} [attempts=6] 最多尝试次数（每轮 capturePage + 等 rAF）
 */
async function pumpFrames(win, attempts = 6) {
  for (let i = 0; i < attempts; i++) {
    try {
      await win.webContents.capturePage();
    } catch { /* 窗口已销毁/不可捕获：忽略 */ }
    const flowing = await Promise.race([
      js(win, `new Promise((r) => requestAnimationFrame(() => r(true)))`)
        .then((r) => r.ok && r.value === true)
        .catch(() => false),
      sleep(700).then(() => false),
    ]);
    if (flowing) return true;
    await sleep(200);
  }
  return false;
}

/**
 * 失败诊断快照：`waitFor` 超时时附加「屏幕上到底有什么」。
 *
 * 只做一次 DOM 快照（失败路径专用，不影响正常路径性能），把最容易被
 * 误判成「产品坏了」的信息一次性摊开：当前标签页/路径、可见视图、
 * 列表条数、AutoSizer 是否测到尺寸、是否开着对话框/右键菜单、焦点落点、
 * 正文前 200 字，以及 **rAF 是否还在流动**（headless 下 compositor 停帧
 * 会让列表永远渲染不出来）。
 *
 * @param {Electron.BrowserWindow} win 目标窗口
 * @returns {Promise<object|null>} 快照（窗口不可用时为 null）
 */
async function failureSnapshot(win) {
  if (!win || win.isDestroyed()) return null;
  const rafFlowing = await Promise.race([
    js(win, `new Promise((r) => requestAnimationFrame(() => r(true)))`)
      .then((r) => r.ok && r.value === true)
      .catch(() => false),
    sleep(400).then(() => false),
  ]);
  const snap = await js(win, `(() => {
    const q = (sel) => document.querySelector(sel);
    const n = (sel) => document.querySelectorAll(sel).length;
    const active = document.activeElement;
    return {
      tab: q('.tab-title')?.textContent?.trim() ?? null,
      tabCount: n('.tab-title'),
      path: [...document.querySelectorAll('.breadcrumb-chip, .breadcrumb-item')]
        .map((e) => e.textContent.trim()).join(' / ') || null,
      view: {
        dashboard: !!q('.dashboard-container'),
        settings: !!q('.settings-page'),
        files: !!q('[data-kb-zone="files"]'),
        objectPanel: !!q('.object-panel'),
        search: !!q('.omnibar.mode-search'),
      },
      fileItems: n('.file-list-item'),
      gridItems: n('.file-grid-item'),
      autoSizerChildren: q('[data-auto-sizer]')?.children.length ?? -1,
      openDialogs: [...document.querySelectorAll('md-dialog')].filter((d) => d.open).length,
      contextMenus: n('.context-menu'),
      active: active ? (active.tagName + '.' + (active.className || '')) : null,
      text: (document.body?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 200),
    };
  })()`);
  return { rafFlowing, ...(snap.ok ? snap.value : { domError: snap.error }) };
}

/** 计算窗口内元素中心点（CSS 像素，含 zoom 换算后的输入坐标由 click 处理） */
async function elementCenter(win, selector, index = 0) {
  // Places 分页：目标条目若在非当前页会 display:none（rect 全 0），
  // 先点对应圆点切页再取坐标。非侧边栏元素/已可见时无副作用。
  await activateSidebarPageFor(win, selector, index);
  const r = await js(
    win,
    `(() => {
      const els = document.querySelectorAll(${JSON.stringify(selector)});
      const el = els[${index}];
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, w: rect.width, h: rect.height };
    })()`,
  );
  if (!r.ok || !r.value) throw new Error(`elementCenter not found: ${selector}[${index}]`);
  return r.value;
}

/**
 * 把指定元素所在的分页切到当前页（Places 分页改造后的坐标交互前置）。
 * 元素不在侧边栏、已处于当前页、或分页圆点不可用（收起态/单页）时
 * 直接返回。切页后等 React 提交 data-active。
 */
async function activateSidebarPageFor(win, selector, index = 0) {
  const r = await js(
    win,
    `(() => {
      const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
      if (!el) return { changed: false };
      const page = el.closest('.sidebar-page');
      if (!page || page.hasAttribute('data-active')) return { changed: false };
      const pages = [...page.parentElement.querySelectorAll('.sidebar-page')];
      const pageIdx = pages.indexOf(page);
      const dot = document.querySelectorAll('.sidebar-dot')[pageIdx];
      if (!dot) return { changed: false };
      dot.click();
      return { changed: true };
    })()`,
  );
  if (!r.ok || !r.value?.changed) return;
  await waitFor(
    win,
    `(() => {
      const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
      return !!el && !!el.closest('.sidebar-page')?.hasAttribute('data-active');
    })()`,
    { timeout: 4000 },
  );
  await sleep(80);
}

/**
 * 发送鼠标事件（坐标按 zoom factor 换算——sendInputEvent 的坐标
 * 空间与 CSS 像素差一个 zoom factor）。
 */
async function sendMouse(win, type, x, y, opts = {}) {
  const zf = win.webContents.getZoomFactor();
  const px = Math.round(x * zf);
  const py = Math.round(y * zf);
  const button = opts.button || 'left';
  await win.webContents.sendInputEvent({
    type,
    x: px,
    y: py,
    button,
    clickCount: opts.clickCount || 1,
    ...(opts.modifiers ? { modifiers: opts.modifiers } : {}),
    ...(type === 'mouseDown' ? { clickCount: opts.clickCount || 1 } : {}),
  });
}

/** 滚动元素进入视野（对话框内容超出视口时点击前必须滚动） */
/**
 * 在打开对话框的 shadow scroller 内把元素滚到视口中央（并避开吸顶
 * sticky 区）——原生 scrollIntoView 不滚动 shadow 内 scroller（实测
 * 无效）。md-dialog 打开动画收尾后会聚焦首个元素（语言选择）并把
 * 它滚回视野，可能晚于本滚动——循环「滚动 → 几何验证」直到元素
 * 确实位于 scroller 视口内（在 sticky 区下方），幂等自愈。
 * 验证用几何矩形（elementFromPoint 在本环境软件渲染下不可靠）。
 */
const shadowScrollExpr = (selector, index) => `(() => {
    const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
    if (!el) return false;
    const d = [...document.querySelectorAll('md-dialog')].find((x) => x.open === true);
    const sc = d ? d.shadowRoot.querySelector('.scroller') : null;
    if (!sc || sc.scrollHeight <= sc.clientHeight) {
      el.scrollIntoView({ block: 'center' });
      return true;
    }
    const sr = sc.getBoundingClientRect();
    let er = el.getBoundingClientRect();
    sc.scrollTop += (er.top - sr.top) - (sr.height - er.height) / 2;
    // 吸顶 sticky 区（外观预览/主题固定区）会盖住居中位置（e2e 69
    // 预览区加高后 04/15 曾因此点击落空）：元素被遮时滚到 sticky 区
    // 下方（scrollTop 增加 = 内容上移 = 元素顶边减小）
    const sticky = document.querySelector('.settings-preview-fixed, .theme-color-fixed');
    if (sticky) {
      const pr = sticky.getBoundingClientRect();
      const stuck = pr.top <= sr.top + 1 && pr.bottom > sr.top;
      if (stuck) {
        er = el.getBoundingClientRect();
        if (er.top < pr.bottom) sc.scrollTop += er.top - (pr.bottom + 8);
      }
    }
    return true;
  })()`;

const shadowScrollVisibleExpr = (selector, index) => `(() => {
    const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
    if (!el) return false;
    const d = [...document.querySelectorAll('md-dialog')].find((x) => x.open === true);
    const sc = d ? d.shadowRoot.querySelector('.scroller') : null;
    if (!sc) return true;
    const sr = sc.getBoundingClientRect();
    const er = el.getBoundingClientRect();
    if (er.top < sr.top || er.bottom > sr.bottom) return false;
    const sticky = document.querySelector('.settings-preview-fixed, .theme-color-fixed');
    if (sticky) {
      const pr = sticky.getBoundingClientRect();
      if (pr.top <= sr.top + 1 && pr.bottom > sr.top && er.top < pr.bottom) return false;
    }
    return true;
  })()`;

async function scrollIntoView(win, selector, index = 0) {
  const exists = await js(win, `!!document.querySelectorAll(${JSON.stringify(selector)})[${index}]`);
  if (!exists.ok || !exists.value) throw new Error(`scrollIntoView not found: ${selector}[${index}]`);
  // 等 Dialog 的焦点滚动校正解除武装（focusin 后武装 400ms）——立即
  // 滚动会被校正顶回顶部，与其互搏产生滚动风暴（曾致测试挂起）
  await sleep(500);
  const start = Date.now();
  while (Date.now() - start < 4000) {
    await js(win, shadowScrollExpr(selector, index));
    await sleep(250);
    const v = await js(win, shadowScrollVisibleExpr(selector, index));
    if (v.ok && v.value === true) return;
  }
  throw new Error(`scrollIntoView 无法使 ${selector}[${index}] 进入 scroller 视口`);
}

/**
 * 选择 md-select/md-outlined-select 的选项：调用公开的 select(value)
 * 并手动派发 input 事件——md-select 的 select() 是静默的（不派发事件），
 * React 的 onInput 处理器需要 input 事件才会更新状态。
 */
async function selectOption(win, selector, value, index = 0) {
  const r = await js(
    win,
    `(() => {
      const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
      if (!el || typeof el.select !== 'function') return false;
      el.select(${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`,
  );
  if (!r.ok || !r.value) throw new Error(`selectOption failed: ${selector}[${index}] → ${value}`);
}

/**
 * 点击 segmented button set（@material/web labs 组件）的第 index 个按钮。
 * labs 组件 `host.click()` 不触发选择（选择逻辑在按钮 shadow 内的
 * `<button>` 上——@click 处理器）——直接向 set 子按钮派发组件内部真实
 * 点击路径所派发的 `segmented-button-interaction`（bubbles + composed），
 * set 的 handleSegmentedButtonInteraction 经它 toggleSelection（与真实
 * 点击完全同一条代码路径；niri 软件渲染下真实坐标点击偶发失手，
 * 合成派发确定性更高）。
 */
async function segmentClick(win, selector, index = 0) {
  const r = await js(
    win,
    `(() => {
      const set = document.querySelectorAll(${JSON.stringify(selector)})[0];
      if (!set) return false;
      const btn = set.children[${index}];
      if (!btn) return false;
      btn.dispatchEvent(new Event('segmented-button-interaction', { bubbles: true, composed: true }));
      return true;
    })()`,
  );
  if (!r.ok || !r.value) throw new Error(`segmentClick failed: ${selector}[${index}]`);
}

/** 点击指定元素（selector 可命中 md-* 宿主，自动换算 zoom） */
async function clickEl(win, selector, opts = {}) {
  const c = await elementCenter(win, selector, opts.index ?? 0);
  await sendMouse(win, 'mouseDown', c.x, c.y, opts);
  await sendMouse(win, 'mouseUp', c.x, c.y, opts);
}

/** 右键点击指定元素 */
async function rightClickEl(win, selector, opts = {}) {
  const c = await elementCenter(win, selector, opts.index ?? 0);
  await sendMouse(win, 'mouseDown', c.x, c.y, { ...opts, button: 'right' });
  await sendMouse(win, 'mouseUp', c.x, c.y, { ...opts, button: 'right' });
}

/**
 * Shift+点击指定元素：先移动（带 shift 修饰）再按下/抬起——注入事件
 * 的修饰键状态以最新输入事件为准，move 预置可避免 down/up 偶发丢 shift。
 */
async function shiftClickEl(win, selector, opts = {}) {
  const c = await elementCenter(win, selector, opts.index ?? 0);
  const zf = win.webContents.getZoomFactor();
  const x = Math.round(c.x * zf);
  const y = Math.round(c.y * zf);
  await win.webContents.sendInputEvent({ type: 'mouseMove', x, y, modifiers: ['shift'] });
  await win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1, modifiers: ['shift'] });
  await win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1, modifiers: ['shift'] });
}

/**
 * 双击指定元素：发送两对 down/up（间隔 60ms）——应用内导航用
 * 手动双次 click 检测（lastClickRef + 时间阈值），必须产生两个
 * 独立 click 事件；第二对带 clickCount:2 使浏览器 dblclick 语义正确。
 */
async function doubleClickEl(win, selector, opts = {}) {
  const c = await elementCenter(win, selector, opts.index ?? 0);
  await sendMouse(win, 'mouseDown', c.x, c.y, opts);
  await sendMouse(win, 'mouseUp', c.x, c.y, opts);
  await sleep(60);
  await sendMouse(win, 'mouseDown', c.x, c.y, { ...opts, clickCount: 2 });
  await sendMouse(win, 'mouseUp', c.x, c.y, { ...opts, clickCount: 2 });
}

/** 在坐标 (x, y) 点击（CSS 像素，自动换算 zoom） */
async function clickAt(win, x, y, opts = {}) {
  await sendMouse(win, 'mouseDown', x, y, opts);
  await sendMouse(win, 'mouseUp', x, y, opts);
}

/** 在坐标 (x, y) 右键点击（CSS 像素，自动换算 zoom） */
async function rightClickAt(win, x, y, opts = {}) {
  await sendMouse(win, 'mouseDown', x, y, { ...opts, button: 'right' });
  await sendMouse(win, 'mouseUp', x, y, { ...opts, button: 'right' });
}

/** 发送按键（keyCode 如 'a' / 'F5' / 'Escape' / 'Enter'） */
async function key(win, keyCode, modifiers = []) {
  await win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  await win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
}

/** 键盘组合键（如 Ctrl+A / Shift+Delete） */
async function hotkey(win, keyCode, modifiers) {
  await key(win, keyCode, modifiers);
}

/**
 * React 受控输入赋值：prototype value setter + input 事件（React onChange
 * 依赖原生 setter 触发）。md-* 文本域（md-text-field 等）自动穿透
 * shadow root 定位内部 input。
 */
async function setReactInput(win, selector, value, index = 0) {
  const r = await js(
    win,
    `(() => {
      const els = document.querySelectorAll(${JSON.stringify(selector)});
      const el = els[${index}];
      if (!el) return false;
      const input = el.shadowRoot ? (el.shadowRoot.querySelector('input') || el) : (el.tagName === 'INPUT' ? el : (el.querySelector('input') || el));
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, ${JSON.stringify(value)});
      // composed: true——md-* 文本域的内部 input 在 shadow root 内，
      // 事件必须可跨 shadow 边界冒泡才能到达宿主上的 React onInput 监听
      input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      return true;
    })()`,
    true,
  );
  if (!r.ok || !r.value) throw new Error(`setReactInput not found: ${selector}[${index}]`);
}

/** 对话框关闭动画 + 串行化间隔等待（DIALOG_GAP_MS 250ms + 关闭动画） */
async function waitDialogAnim() {
  await sleep(400);
}

/**
 * 经地址栏显式状态机发起搜索（v0.11.49-dev FM 搜索重构起）：
 * 已在搜索态 → 直接在搜索输入框改词回车（改 query 重搜，选项沿用）；
 * 否则点编辑 → 点「进入搜索」按钮 → 输入关键词 → Enter。
 * 旧「地址栏直接输词」入口已废弃——编辑态只认路径/schema，输词必须
 * 先切搜索态（否则 toast「地址不存在」）。Enter 经合成 KeyboardEvent
 * 派发到搜索输入框（React onKeyDown 可达；焦点落点不可靠时不依赖
 * 原生 key 派发——与 87d 的 Escape 同手法）。
 */
async function searchViaOmnibar(win, query) {
  // 导航在途时地址栏会被重建（编辑/搜索态元素整体换掉），单次流程可能
  // 在 setReactInput 时拿不到输入框（103k 实测）。整段最多重试 3 次。
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const inSearch = await js(win, `!!document.querySelector('.omnibar.mode-search .omnibar-input')`);
      if (!inSearch.value) {
        const editing = await js(win, `!!document.querySelector('.omnibar.mode-edit .omnibar-input')`);
        if (!editing.value) {
          await clickEl(win, '.omnibar-trigger');
          await waitFor(win, `!!document.querySelector('.omnibar-input')`, { timeout: 8000 });
        }
        await clickEl(win, '.omnibar-enter-search');
        await waitFor(win, `!!document.querySelector('.omnibar.mode-search .omnibar-input')`, { timeout: 8000 });
      }
      await setReactInput(win, '.omnibar.mode-search .omnibar-input', query);
      const dispatched = await js(
        win,
        `(() => {
          const el = document.querySelector('.omnibar.mode-search .omnibar-input');
          if (!el) return false;
          el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          return true;
        })()`,
        true,
      );
      if (dispatched.ok && dispatched.value) return;
      lastErr = new Error('searchViaOmnibar: 搜索输入框已消失');
    } catch (e) {
      lastErr = e;
    }
    await sleep(300);
  }
  throw lastErr ?? new Error('searchViaOmnibar failed');
}

/**
 * 搜索态按 Esc 显式退出（导航回进入搜索前的 url）：合成派发到搜索
 * 输入框（B3 定案——不靠焦点判断，Esc 由输入框 onKeyDown 处理）。
 */
async function escCloseSearch(win) {
  await js(
    win,
    `(() => {
      const el = document.querySelector('.omnibar.mode-search .omnibar-input');
      if (!el) return false;
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return true;
    })()`,
    true,
  );
}

/**
 * js 点击设置对话框底部「确定」按钮（应用全部草稿并关闭）。
 * v0.11.48 起 Escape/遮罩关闭语义改为「取消」（丢弃草稿不保存退出，
 * 与主题颜色对话框一致）——e2e 里「应用并退出」必须显式点击确定
 * 按钮。查询限定在 open 且含 .settings-content 的 md-dialog（关闭的
 * 对话框常驻 DOM，见 AGENTS.md 坑点；内容区还有视图模式按钮等
 * md-filled-button，故必须限定在 actions 槽内）。
 */

/**
 * review 26：打开设置页（导航栏最后一个按钮 = 设置 → settings:// 根）。
 * categoryRe 非空时点击匹配的分类卡片并等待分类页（.settings-page .object-panel-header）。
 * 返回后设置页仍留在该标签页（再次点击导航栏按钮 = 重新导航到根）。
 */
async function openSettingsPage(win, categoryRe) {
  // review 30：导航栏已删除——设置入口改经 Places（侧边栏 settings 条目）。
  // Places 分页后设置条目可能在非当前页：clickPlace 会自动切页
  await clickPlace(win, 'settings');
  await waitFor(win, `!!document.querySelector('.settings-page')`, { timeout: 8000 });
  if (categoryRe) {
    await waitFor(win, `!!document.querySelector('.settings-category-card')`, { timeout: 8000 });
    await js(
      win,
      `(() => {
        const cards = [...document.querySelectorAll('.settings-category-card')];
        const c = cards.find((x) => ${categoryRe}.test(x.textContent ?? ''));
        if (!c) return false;
        c.click();
        return true;
      })()`,
      true,
    );
    await waitFor(win, `!!document.querySelector('.settings-page .object-panel-header')`, { timeout: 8000 });
  }
}

/**
 * 设置页内滚动（.settings-page-scroll 为普通滚动容器——review 26 页面化
 * 后不再有 md-dialog shadow scroller，原生 scrollIntoView 即可）。
 */
async function scrollSettingsTo(win, selector, index = 0) {
  await js(
    win,
    `(() => {
      const els = document.querySelectorAll(${JSON.stringify(selector)});
      const el = els[${index}] ?? null;
      if (!el) return false;
      el.scrollIntoView({ block: 'center' });
      return true;
    })()`,
    true,
  );
  await sleep(200);
}


/**
 * review 30：Places 条目点击（左侧导航栏已删除——经侧边栏 Places 的
 * md-icon ligature 定位条目并 js 点击导航）。ligature：dashboard/
 * home/delete/settings/terminal/widgets 等。
 */
async function clickPlace(win, ligature) {
  // Places 已分页：目标条目可能不在当前页（如矮窗口下回收站落到第 2 页），
  // 先切页再点击；头部按钮（折叠/终端）也在此范围。
  const expr = `(() => {
    const items = [...document.querySelectorAll('.sidebar-page .sidebar-item, .sidebar-header .sidebar-header-btn')];
    const it = items.find((x) => (x.querySelector('md-icon')?.textContent ?? '') === ${JSON.stringify(ligature)});
    if (!it) return { found: false };
    const page = it.closest('.sidebar-page');
    if (page && !page.hasAttribute('data-active')) {
      const pages = [...document.querySelectorAll('.sidebar-page')];
      const dot = document.querySelectorAll('.sidebar-dot')[pages.indexOf(page)];
      if (dot) {
        dot.click();
        return { found: true, switched: true };
      }
    }
    it.click();
    return { found: true, switched: false };
  })()`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await js(win, expr, true);
    if (!r.ok || !r.value?.found) throw new Error(`clickPlace: 未找到 Places 条目 ${ligature}`);
    if (!r.value.switched) return;
    await sleep(250);
  }
}

/**
 * 运行单个测试：捕获异常并记录失败，最后 finish() 汇总退出码。
 */
let failures = 0;
/**
 * 保存失败工件（截图），返回文件路径（失败不影响测试结果）。
 *
 * @param {string} name 用例名（做文件名字符安全化）
 * @returns {Promise<string|null>} 截图路径；不可用时 null
 */
async function saveFailureArtifact(name) {
  const dir = process.env.HOSHINEKO_E2E_ARTIFACTS || '/tmp/opencode/artifacts';
  const win = lastCreatedWindow && !lastCreatedWindow.isDestroyed()
    ? lastCreatedWindow
    : [...windows].find((w) => !w.isDestroyed());
  if (!win) return null;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const safe = name.replace(/[^\w\u4e00-\u9fa5.-]+/g, '_').slice(0, 60);
    const file = path.join(dir, `${safe}-${Date.now()}.png`);
    const img = await win.webContents.capturePage();
    fs.writeFileSync(file, img.toPNG());
    return file;
  } catch {
    return null;
  }
}

/**
 * 运行单个用例：捕获异常、记录失败，并自动留证据（截图 + 屏幕状态快照）。
 *
 * `--only <子串>`（或 `HOSHINEKO_E2E_ONLY`）存在时，名字不含该子串的用例
 * 直接跳过（不计通过/失败）——单条迭代用。
 *
 * @param {string} name 用例名（用于断言输出与筛选）
 * @param {() => Promise<void>} fn 用例主体
 */
async function run(name, fn) {
  if (ONLY_FILTER && !name.includes(ONLY_FILTER)) return;
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failures += 1;
    console.error(`  ✗ ${name}`);
    console.error(`    ${(e && e.stack) || e}`);
    const shot = await saveFailureArtifact(name);
    if (shot) console.error(`    截图: ${shot}`);
    const snap = await failureSnapshot(lastCreatedWindow);
    if (snap) console.error(`    屏幕状态: ${JSON.stringify(snap)}`);
  }
}

function finish() {
  app.exit(failures > 0 ? 1 : 0);
}

/**
 * 本进程创建的临时目录：进程退出时统一清理。
 *
 * 为什么必须自己收：每个用例是一个独立进程，`mkdtemp` 不清理的话，跑几轮全量
 * 就会在 /tmp（tmpfs）里堆出上万个目录——实测一天后 /tmp 用到 80%，e2e 从
 * 某一套开始全线报 `Unknown system error -122`（EDQUOT 磁盘配额），看起来像
 * 产品坏了，其实是环境被自己的残留塞满。
 *
 * 只清本进程创建的目录；`HOSHINEKO_E2E_USER_DATA` 这类共享目录不在此列。
 *
 * @type {string[]}
 */
const tempDirs = [];

/**
 * 启动时清掉 3 小时前留下的残留目录。
 *
 * 覆盖「用例自己 `fs.mkdtempSync` 建的沙箱」这一类（无法在退出时逐个跟踪）：
 * 实测一天跑十几轮全量会堆到上万个目录、/tmp 用到 80%，之后所有用例报
 * `Unknown system error -122`（EDQUOT）。3 小时的阈值保证不会误删并发运行的
 * 其他进程的目录（单轮全量约 40 分钟）。
 */
(() => {
  const cutoff = Date.now() - 3 * 60 * 60 * 1000;
  let entries = [];
  try {
    entries = fs.readdirSync(os.tmpdir());
  } catch {
    return;
  }
  for (const name of entries) {
    if (!name.startsWith('hoshineko-e2e-') && !name.startsWith('hoshineko-persist-')) continue;
    const target = path.join(os.tmpdir(), name);
    try {
      if (fs.statSync(target).mtimeMs >= cutoff) continue;
      fs.rmSync(target, { recursive: true, force: true });
    } catch {
      /* 忽略：可能是别的进程正在用 */
    }
  }
})();

process.on('exit', () => {
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 清理失败不影响测试结论 */
    }
  }
});

/**
 * 创建临时目录（进程退出时自动删除）。
 *
 * @param {string} [prefix] - 目录前缀（默认 hoshineko-e2e-）
 * @returns {string} 目录绝对路径
 */
function tempDir(prefix = 'hoshineko-e2e-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** 在目录中创建一组测试文件/子目录 */
function makeFileTree(dir, entries) {
  for (const [rel, content] of Object.entries(entries)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content ?? '');
  }
  return dir;
}

/** 1x1 透明 PNG 的 base64（图片/缩略图测试用） */
const PNG_1PX_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/**
 * 1x1 **不透明** PNG（#383e58）的 base64。
 *
 * 壁纸取色测试必须用它而不是上面的透明 PNG：未安装 `matugen` 时后端会
 * 回落「位图取种子色」（`extractSeedFromImage`），而它跳过 alpha < 128
 * 的像素——全透明图会得到 0 个像素 → 取色失败（e2e 117 曾因此在无
 * matugen 的机器上稳定失败）。
 */
const PNG_1PX_OPAQUE_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mOwsIsAAAGAAM/5CxW/AAAAAElFTkSuQmCC';

/** 最小合法单页 PDF 字节（PDF 预览测试用） */
function minimalPdfBytes() {
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    '4 0 obj << /Length 44 >> stream\nBT /F1 24 Tf 100 700 Td (Hello) Tj ET\nendstream endobj',
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj + '\n';
  }
  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

/** 用系统 zip 命令创建归档（测试归档列表用）；zip 缺失时抛错 */
function makeZip(zipPath, entries) {
  const dir = tempDir('hoshineko-e2e-zip-');
  const names = [];
  for (const [rel, content] of Object.entries(entries)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content ?? '');
    names.push(rel);
  }
  execFileSync('zip', ['-r', zipPath, ...names], { cwd: dir });
  fs.rmSync(dir, { recursive: true, force: true });
  return zipPath;
}

module.exports = {
  ROOT,
  DIST,
  DIST_ELECTRON,
  /** 本进程 portal 后端总线名（进程级随机隔离，测试代理目标用） */
  E2E_PORTAL_BUS_NAME,
  /** 本进程 FileManager1 后端总线名（同上） */
  E2E_FM1_BUS_NAME,
  /** await 本进程后端注册结果（{ portal: boolean; fileManager1: boolean }） */
  getBackendRegistration: () => backendRegistrationPromise,
  /** 读取卸载/弹出前的释放回调记录（e2e 109：每次调用收到的挂载点数组） */
  getReleasePinCalls: () => releasePinCalls,
  setupApp,
  /**
   * 直接写入配置（走 schema 校验 + 广播），用于「模拟上次会话的设置」。
   * 取代「写 localStorage 再 reload」：配置才是权威源，旧存储只是影子副本。
   *
   * @param {Record<string, unknown>} patch - 键值对
   */
  setConfig: (patch) => setConfigImpl(patch),
  /**
   * 删除配置键（模拟「从未设置过」，恢复默认语义）。
   *
   * @param {string[]} keys - 配置键
   */
  unsetConfig: (keys) => unsetConfigImpl(keys),
  createTestWindow,
  setPickerSnapshotInjection,
  setRestrictedConfigSnapshot,
  getWindows,
  sleep,
  js,
  waitFor,
  pumpFrames,
  failureSnapshot,
  saveFailureArtifact,
  elementCenter,
  activateSidebarPageFor,
  clickAt,
  clickEl,
  rightClickEl,
  rightClickAt,
  shiftClickEl,
  doubleClickEl,
  key,
  hotkey,
  setReactInput,
  searchViaOmnibar,
  escCloseSearch,
  scrollIntoView,
  openSettingsPage,
  clickPlace,
  scrollSettingsTo,
  selectOption,
  segmentClick,
  waitDialogAnim,
  run,
  finish,
  tempDir,
  newWindowCalls,
  makeFileTree,
  makeZip,
  minimalPdfBytes,
  PNG_1PX_BASE64,
  PNG_1PX_OPAQUE_BASE64,
  assert,
};
