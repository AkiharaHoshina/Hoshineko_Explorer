import { app, BrowserWindow, Menu, protocol, net, ipcMain, shell, type WebContents } from 'electron';
import path from 'path';
import url from 'url';
import os from 'os';
import { promises as fs, createReadStream, watch, type FSWatcher } from 'fs';
import { Readable } from 'stream';
import { setupPtyHandlers, killAllPty } from './pty';
import { getThumbnail, detectMime, THUMB_QUEUE_DROPPED, cancelThumbnailJobsUnder } from './fsUtils';
import { startWatching, stopWatching, stopAllWatching, stopWatchingUnder } from './fsWatcher';
import { registerFsHandlers, cancelDirectorySizeUnder } from './handlers/fs';
import { registerSystemHandlers, setupUdisks2Monitor, setupGvfsMonitor, startBackendConflictQuery, resetBackendConflictCache, runIntegrationScript, killAllPrivilegedHelpers } from './handlers/system';
import type { BackendKind } from './handlers/backendInfo';
import { registerWindowHandlers } from './handlers/window';
import { registerThemeHandlers, startColorSchemeWatcher, stopColorSchemeWatcher } from './handlers/theme';
import { registerPickerHandlers, type PickerConfig, type PinnedDirEntry, type PickerViewPrefs, type PickerThemeSnapshot, type PickerSettings } from './handlers/picker';
import { createConfigStore, type ConfigChange, type ConfigSetResult } from './configStore';
import { startConfigWatch, type ConfigWatcherHandle } from './config/watcher';
import { buildPickerConfigValues } from './config/pickerAllowlist';
import { CONFIG_KEYS, type ConfigKey } from './config/schema';
import { registerServiceBackends } from './backends';
import { PORTAL_INTERNAL_BUS_NAME } from './portalNames';
import { ensureLauncherEntry, removeLauncherEntry, getLauncherEntryExists, type LauncherEntryEnv, type LauncherEntryKind } from './launcherEntry';
import { initJobHandlers } from './jobs';

/**
 * libuv 线程池扩容（默认 4，须在首个 fs 操作前设置）：对象枚举每轮
 * ~1800 个并行 fs 读，tty 读流等阻塞读每条占死一个线程——4 线程被占满
 * 时全应用文件 I/O 冻结（无报错、只剩旧缓存值）。8 线程 + 读流上限
 * 守卫 + 枚举/读数整体超时三保险（见 docs/ObjectPanel进程类加载阻塞排查报告.md）。
 */
process.env.UV_THREADPOOL_SIZE ||= '8';

/**
 * 运行时应用名：任务栏/DMS 等把窗口显示为「应用名 · 窗口标题」——
 * package.json 的 name（npm 包名 hoshineko-fm）作为前缀不够友好，
 * 改为品牌名 HoshinekoFM。注意 setName 会连带改变 userData 默认
 * 路径，必须先读取旧路径再写回，保证既有数据（剪贴板/设置）不迁移；
 * 必须在 ready 之前、任何 userData 读取之前执行。
 */
const LEGACY_USER_DATA_DIR = app.getPath('userData');
app.setName('HoshinekoFM');
app.setPath('userData', LEGACY_USER_DATA_DIR);
// Wayland app_id 与打包产物 .desktop 对齐（productName = HoshinekoFM）
app.setDesktopName('HoshinekoFM.desktop');

/** 所有打开的窗口（单实例多窗口，共享一个后端） */
const windows = new Set<BrowserWindow>();

/** 每个窗口的启动路径（由启动参数解析，键为窗口实例） */
const startupPathByWindow = new WeakMap<BrowserWindow, string | null>();
/** 启动路径解析 Promise（get-startup-request 在解析完成前等待它） */
const startupPathPromiseByWindow = new WeakMap<BrowserWindow, Promise<string | null>>();

/** 选择器窗口的配置（键为窗口实例；普通窗口无条目） */
const pickerConfigByWindow = new WeakMap<BrowserWindow, PickerConfig>();

/** 每窗口启动定位提示（FileManager1 ShowItems/ShowItemProperties） */
const startupSelectByWindow = new WeakMap<BrowserWindow, { fileName: string; openProperties?: boolean }>();

/** 每个窗口注册的目录监听器（窗口关闭时统一移除） */
const watchListenersByWindow = new WeakMap<WebContents, Map<string, (dir: string) => void>>();

/**
 * 侧边栏固定项快照文件：GUI 渲染进程经 `app:set-pinned-dirs` 上报，
 * 主进程原子落盘（写在 **GUI 的 userData** 目录，即 LEGACY_USER_DATA_DIR，
 * 而非服务模式的 `<userData>-service`）。
 *
 * 存在原因：服务模式（--portal / --filemanager1）常驻进程的 userData
 * 与 GUI 完全隔离（见 SERVICE_ONLY_MODE 注释），其选择器窗口读不到
 * GUI 的 localStorage，侧边栏固定项为空。落一份**纯 JSON 快照**到
 * GUI 目录即可让常驻进程读取——只读我们自己的 JSON 文件、绝不触碰
 * GUI 的 Local Storage LevelDB（那是共享 userData 灾难的根源），
 * 隔离约束完好保留。
 */
const PINNED_SNAPSHOT_FILE = path.join(LEGACY_USER_DATA_DIR, 'sidebar-pinned.json');

/** 固定项快照内存缓存（GUI 模式由 IPC 上报保持最新；服务模式首次读取后缓存） */
let pinnedSnapshotCache: PinnedDirEntry[] | null = null;

/**
 * 选择器显示偏好快照文件：与固定项快照同一机制（GUI 经 IPC 上报、
 * 主进程原子落盘到 GUI userData），供服务模式常驻进程的选择器/
 * 保存器窗口注入——其 userData 隔离读不到 GUI 的 localStorage，
 * 视图模式（网格/列表）等只读偏好会永远停留在默认值。
 */
const PICKER_PREFS_SNAPSHOT_FILE = path.join(LEGACY_USER_DATA_DIR, 'picker-prefs.json');

/** 选择器偏好快照内存缓存（GUI 模式由 IPC 上报保持最新；服务模式现读文件） */
let pickerViewPrefsSnapshotCache: PickerViewPrefs | null = null;

/**
 * 选择器设置快照文件（确认时同步组）：设置对话框里开关的个性化设置
 * （如搜索分类），在主窗口设置按下确定/退出时经 IPC 上报落盘，
 * 供服务模式常驻进程的选择器/保存器窗口注入（见 docs/选择器同步规则.md）。
 */
const PICKER_SETTINGS_SNAPSHOT_FILE = path.join(LEGACY_USER_DATA_DIR, 'picker-settings.json');

/** 选择器设置快照内存缓存（GUI 模式由 IPC 上报保持最新；服务模式现读文件） */
let pickerSettingsSnapshotCache: PickerSettings | null = null;

/**
 * 校验选择器设置快照：任一字段非法则整体丢弃（返回 null，不注入）。
 * locale 可选（老版本 GUI 快照无该字段仍可用）：'auto' 或 `xx-XX` 形态。
 */
function sanitizePickerSettings(input: unknown): PickerSettings | null {
  const it = (input ?? {}) as Record<string, unknown>;
  if (typeof it.searchGroupByDir !== 'boolean') return null;
  if (typeof it.showFullPathTitle !== 'boolean') return null;
  const settings: PickerSettings = {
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
 * 读取选择器设置快照（服务模式选择器窗口注入用）：
 * - GUI 模式下缓存由 `app:set-picker-settings` 保持最新，命中缓存直接返回；
 * - 服务模式下缓存恒为 null，**每次调用现读文件**——GUI 确认设置后
 *   常驻进程下次弹选择器立即看到，无需重启。
 */
async function loadPickerSettingsSnapshot(): Promise<PickerSettings | null> {
  if (pickerSettingsSnapshotCache !== null) return pickerSettingsSnapshotCache;
  try {
    const raw = await fs.readFile(PICKER_SETTINGS_SNAPSHOT_FILE, 'utf-8');
    return sanitizePickerSettings(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * 主题快照文件：与固定项/选择器偏好快照同一机制（GUI 经 IPC 上报、
 * 主进程原子落盘到 GUI userData），供服务模式常驻进程的选择器/
 * 保存器窗口注入——其 userData 隔离读不到 GUI 的 localStorage，
 * settings.theme（颜色配置）与 settings.darkMode（明暗）永远停在默认。
 */
const THEME_SNAPSHOT_FILE = path.join(LEGACY_USER_DATA_DIR, 'theme-snapshot.json');

/** 主题快照内存缓存（GUI 模式由 IPC 上报保持最新；服务模式现读文件） */
let themeSnapshotCache: PickerThemeSnapshot | null = null;

/**
 * 校验主题快照（来源可能是快照文件，可能被手改/损坏）：任一字段非法
 * 则整体丢弃（返回 null，不注入）——快照由本应用 GUI 写入，损坏意味着
 * 不该信任。config 为 null（GUI 未选主题，走 matugen 传统加载）合法。
 */
function sanitizeThemeSnapshot(input: unknown): PickerThemeSnapshot | null {
  const it = (input ?? {}) as Record<string, unknown>;
  const darkMode = it.darkMode;
  if (darkMode !== null && typeof darkMode !== 'boolean') return null;
  const cfg = it.config;
  if (cfg === null) return { config: null, darkMode: darkMode as boolean | null };
  if (typeof cfg !== 'object') return null;
  const c = cfg as Record<string, unknown>;
  const KINDS = new Set(['preset', 'custom', 'wallpaper', 'matugen']);
  if (typeof c.kind !== 'string' || !KINDS.has(c.kind)) return null;
  const config: NonNullable<PickerThemeSnapshot['config']> = {
    kind: c.kind as NonNullable<PickerThemeSnapshot['config']>['kind'],
  };
  for (const field of ['seed', 'presetId', 'wallpaperPath', 'matugenPath', 'scheme'] as const) {
    const v = c[field];
    if (v !== undefined) {
      if (typeof v !== 'string') return null;
      config[field] = v;
    }
  }
  if (c.wallpaperSource !== undefined) {
    if (c.wallpaperSource !== 'auto' && c.wallpaperSource !== 'pick') return null;
    config.wallpaperSource = c.wallpaperSource;
  }
  if (c.contrast !== undefined) {
    if (typeof c.contrast !== 'number' || !Number.isFinite(c.contrast)) return null;
    config.contrast = c.contrast;
  }
  return { config, darkMode: darkMode as boolean | null };
}

/**
 * 读取主题快照（服务模式选择器窗口注入用）：
 * - GUI 模式下缓存由 `app:set-theme-snapshot` 保持最新，命中缓存直接返回；
 * - 服务模式下缓存恒为 null，**每次调用现读文件**——GUI 改动主题后
 *   常驻进程下次弹选择器立即看到，无需重启。
 */
async function loadThemeSnapshot(): Promise<PickerThemeSnapshot | null> {
  if (themeSnapshotCache !== null) return themeSnapshotCache;
  try {
    const raw = await fs.readFile(THEME_SNAPSHOT_FILE, 'utf-8');
    return sanitizeThemeSnapshot(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * 校验选择器显示偏好快照（来源可能是快照文件，可能被手改/损坏）：
 * 任一字段非法则整体丢弃（返回 null，不注入）——快照由本应用 GUI
 * 写入，损坏意味着不该信任。iconSize 钳制到 [16, 128]。
 * 立即同步组：视图模式/图标大小/隐藏文件/实心图标/跑马灯 +
 * 分类/排序（文件区个性化，随主窗口立即同步，见 docs/选择器同步规则.md）。
 */
function sanitizePickerViewPrefs(input: unknown): PickerViewPrefs | null {
  const it = (input ?? {}) as Record<string, unknown>;
  if (typeof it.viewMode !== 'string' || (it.viewMode !== 'grid' && it.viewMode !== 'list')) return null;
  if (typeof it.iconSize !== 'number' || !Number.isFinite(it.iconSize)) return null;
  if (typeof it.showHiddenFiles !== 'boolean') return null;
  if (typeof it.filledIcons !== 'boolean') return null;
  if (typeof it.marqueeEnabled !== 'boolean') return null;
  if (typeof it.sortBy !== 'string' || !['name', 'size', 'date'].includes(it.sortBy)) return null;
  if (typeof it.sortOrder !== 'string' || (it.sortOrder !== 'asc' && it.sortOrder !== 'desc')) return null;
  if (typeof it.groupingEnabled !== 'boolean') return null;
  // 可选向后兼容旧快照：控件组折叠状态缺省视为展开
  if (it.sortControlsCollapsed !== undefined && typeof it.sortControlsCollapsed !== 'boolean') return null;
  // 可选向后兼容旧快照：地址栏按钮自动收缩缺省关闭
  if (it.sortControlsAutoCollapse !== undefined && typeof it.sortControlsAutoCollapse !== 'boolean') return null;
  return {
    viewMode: it.viewMode as PickerViewPrefs['viewMode'],
    iconSize: Math.min(128, Math.max(16, Math.round(it.iconSize))),
    showHiddenFiles: it.showHiddenFiles,
    filledIcons: it.filledIcons,
    marqueeEnabled: it.marqueeEnabled,
    sortBy: it.sortBy as PickerViewPrefs['sortBy'],
    sortOrder: it.sortOrder as PickerViewPrefs['sortOrder'],
    groupingEnabled: it.groupingEnabled,
    sortControlsCollapsed: it.sortControlsCollapsed ?? false,
    sortControlsAutoCollapse: it.sortControlsAutoCollapse ?? false,
  };
}

/**
 * 读取选择器显示偏好快照（服务模式选择器窗口注入用）：
 * - GUI 模式下缓存由 `app:set-picker-view-prefs` 保持最新，命中缓存直接返回；
 * - 服务模式下缓存恒为 null，**每次调用现读文件**——GUI 改动
 *   视图模式后常驻进程下次弹选择器立即看到，无需重启。
 *   读取失败/文件不存在时返回 null（不注入，前端回退 localStorage 默认）。
 */
async function loadPickerViewPrefsSnapshot(): Promise<PickerViewPrefs | null> {
  if (pickerViewPrefsSnapshotCache !== null) return pickerViewPrefsSnapshotCache;
  try {
    const raw = await fs.readFile(PICKER_PREFS_SNAPSHOT_FILE, 'utf-8');
    return sanitizePickerViewPrefs(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * 快照文件实时监听（仅服务模式）：GUI 改动固定项/选择器偏好后，
 * 常驻进程经 fs.watch（inotify，目录级——GUI 是 tmp+rename 原子写，
 * 文件级 watch 在 rename 后失联）监听到变化，**按内容对比过滤**后
 * 立即广播到所有打开中的选择器/保存器窗口——实时继承，不再只在
 * 创建时读取一次。GUI userData 目录里 LevelDB 等文件会频繁触发
 * watcher，内容不变则不广播（两文件各只有几百字节，毫秒级）。
 * 独立生命周期：不受 window-all-closed 的 stopAllWatching 影响
 * （服务模式窗口全关后进程常驻，监听必须存活），退出时停止。
 */
let snapshotWatcher: FSWatcher | null = null;
let snapshotWatchTimer: ReturnType<typeof setTimeout> | null = null;
/** 上次广播的原始内容（按内容对比，避免 LevelDB 噪声引发无意义广播） */
let lastPinnedSnapshotRaw: string | null = null;
let lastPrefsSnapshotRaw: string | null = null;
let lastThemeSnapshotRaw: string | null = null;
let lastSettingsSnapshotRaw: string | null = null;

function startSnapshotWatcher(): void {
  if (snapshotWatcher) return;
  const broadcast = async () => {
    try {
      const [pinnedRaw, prefsRaw, themeRaw, settingsRaw] = await Promise.all([
        fs.readFile(PINNED_SNAPSHOT_FILE, 'utf-8').catch(() => null),
        fs.readFile(PICKER_PREFS_SNAPSHOT_FILE, 'utf-8').catch(() => null),
        fs.readFile(THEME_SNAPSHOT_FILE, 'utf-8').catch(() => null),
        fs.readFile(PICKER_SETTINGS_SNAPSHOT_FILE, 'utf-8').catch(() => null),
      ]);
      if (pinnedRaw !== null && pinnedRaw !== lastPinnedSnapshotRaw) {
        lastPinnedSnapshotRaw = pinnedRaw;
        const dirs = sanitizePinnedDirs(JSON.parse(pinnedRaw));
        for (const win of getWindows()) {
          if (!win.isDestroyed()) win.webContents.send('picker:pinned-dirs-changed', dirs);
        }
      }
      if (prefsRaw !== null && prefsRaw !== lastPrefsSnapshotRaw) {
        lastPrefsSnapshotRaw = prefsRaw;
        const prefs = sanitizePickerViewPrefs(JSON.parse(prefsRaw));
        for (const win of getWindows()) {
          if (!win.isDestroyed()) win.webContents.send('picker:view-prefs-changed', prefs);
        }
      }
      if (themeRaw !== null && themeRaw !== lastThemeSnapshotRaw) {
        lastThemeSnapshotRaw = themeRaw;
        const theme = sanitizeThemeSnapshot(JSON.parse(themeRaw));
        for (const win of getWindows()) {
          if (!win.isDestroyed()) win.webContents.send('picker:theme-changed', theme);
        }
      }
      if (settingsRaw !== null && settingsRaw !== lastSettingsSnapshotRaw) {
        lastSettingsSnapshotRaw = settingsRaw;
        const settings = sanitizePickerSettings(JSON.parse(settingsRaw));
        for (const win of getWindows()) {
          if (!win.isDestroyed()) win.webContents.send('picker:settings-changed', settings);
        }
      }
    } catch {
      /* 瞬时读失败/解析失败：保持现状，等下一次事件 */
    }
  };
  try {
    // 目录可能尚不存在（GUI 从未运行）：先建目录再 watch
    fs.mkdir(LEGACY_USER_DATA_DIR, { recursive: true })
      .then(() => {
        snapshotWatcher = watch(LEGACY_USER_DATA_DIR, () => {
          if (snapshotWatchTimer) clearTimeout(snapshotWatchTimer);
          snapshotWatchTimer = setTimeout(() => {
            snapshotWatchTimer = null;
            void broadcast();
          }, 300);
        });
        snapshotWatcher.on('error', () => {
          snapshotWatcher?.close();
          snapshotWatcher = null;
          // 5s 后重试（GUI 重启/目录重建等场景恢复实时继承）
          setTimeout(() => startSnapshotWatcher(), 5000);
        });
      })
      .catch(() => { /* mkdir 失败：无实时继承，创建时读取仍兜底 */ });
  } catch {
    snapshotWatcher = null;
  }
}

function stopSnapshotWatcher(): void {
  if (snapshotWatchTimer) {
    clearTimeout(snapshotWatchTimer);
    snapshotWatchTimer = null;
  }
  snapshotWatcher?.close();
  snapshotWatcher = null;
}

/**
 * 校验固定项数组（来源可能是 localStorage 快照文件，可能被手改/损坏）：
 * 只保留 name/path/isDir 合法且 path 为绝对路径的条目，超长截断。
 */
function sanitizePinnedDirs(input: unknown): PinnedDirEntry[] {
  if (!Array.isArray(input)) return [];
  const result: PinnedDirEntry[] = [];
  for (const item of input.slice(0, 100)) {
    const it = (item ?? {}) as Record<string, unknown>;
    // 对象投影条目（阴影投影，path = objects://…）、搜索 schema 条目
    // （review 18 定案，path = search://…/objectsearch://…）与设置分类
    // 条目（settings://…）不满足 '/' 前缀校验，被有意排除：选择器/
    // 保存器固定区只导航真实目录，对象虚拟页、搜索虚拟 url 与设置页
    // 在选择器无语义（Objects 入口本就仅主窗口；搜索固定条目同为导航
    // 别名）。判定与渲染层共用同一语义（isSearchSchemaPath——见
    // src/utils/searchSchema.ts，未来新增搜索 schema 无需改此处）。
    if (typeof it.path !== 'string' || !it.path.startsWith('/')) continue;
    const name =
      typeof it.name === 'string' && it.name.trim()
        ? it.name.trim().slice(0, 255)
        : it.path.split('/').pop() || it.path;
    result.push({ name, path: it.path, isDir: it.isDir === true });
  }
  return result;
}

/**
 * 读取固定项快照（服务模式选择器窗口注入用）：
 * - GUI 模式下缓存由 `app:set-pinned-dirs` 保持最新，命中缓存直接返回；
 * - 服务模式下缓存恒为 null（无渲染进程上报），**每次调用现读文件**——
 *   GUI 运行期间改动固定项，常驻进程下次弹选择器立即看到，无需重启。
 *   读取失败/文件不存在时退化为空数组（纯 JSON 读取，不碰 LevelDB）。
 */
async function loadPinnedSnapshot(): Promise<PinnedDirEntry[]> {
  if (pinnedSnapshotCache !== null) return pinnedSnapshotCache;
  try {
    const raw = await fs.readFile(PINNED_SNAPSHOT_FILE, 'utf-8');
    return sanitizePinnedDirs(JSON.parse(raw));
  } catch {
    return [];
  }
}

function getWindows(): BrowserWindow[] {
  return Array.from(windows);
}

/**
 * 从启动参数解析启动路径：最后一个参数若是存在的目录则直接使用，
 * 若是文件则取其所在目录；否则返回 null。
 */
async function resolveStartupPath(argv: string[]): Promise<string | null> {
  const lastArg = argv[argv.length - 1];

  if (!lastArg || lastArg === '.' || lastArg === process.execPath) {
    return null;
  }

  // 白名单虚拟根页（v4.0.1000）：侧边栏右键「在新窗口打开」以虚拟路径
  // 作为启动参数，主进程不能 stat，直接原样交给渲染端的启动导航
  if (lastArg === 'settings://' || lastArg === 'objects://') {
    return lastArg;
  }

  try {
    if (path.isAbsolute(lastArg)) {
      const stats = await fs.stat(lastArg);
      if (stats.isDirectory()) {
        return lastArg;
      } else if (stats.isFile()) {
        return path.dirname(lastArg);
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * 创建一个新窗口。所有窗口共享同一主进程后端
 * （模块级缓存、UDISKS2 连接、inotify watcher 去重等）。
 *
 * 窗口对象同步构造并立即加入 `windows` 集合，再异步解析启动路径写入
 * `startupPathByWindow`——这样 second-instance 处理器 await 返回后拿到的
 * 一定是刚创建的窗口，不会误取到旧窗口（旧实现先 await 后构造，处理器
 * 同步取"最后一个窗口"时新窗口尚未入集合，focus 到旧窗口导致 Wayland
 * 合成器（niri 等）视口跳转到旧窗口所在工作区）。
 *
 * @param startupArgs - 启动参数，用于解析窗口专属启动路径
 * @param options - 附加选项；picker 模式创建文件选择器窗口
 * @returns 创建的窗口实例
 */
async function createWindow(
  startupArgs: string[] = process.argv,
  options: {
    picker?: boolean;
    pickerConfig?: PickerConfig;
    parent?: BrowserWindow;
    /** 启动定位提示（FileManager1 ShowItems/ShowItemProperties）：
     *  窗口打开后选中该条目，openProperties 时再弹属性对话框 */
    startupSelect?: { fileName: string; openProperties?: boolean };
  } = {},
): Promise<BrowserWindow> {
  // 新窗口的配置快照在 preload 里**同步**取，必须先把 200 ms 合并队列里
  // 待写的设置落盘——否则「关掉设置立刻打开选择器」会拿到落后一拍的值
  // （e2e 50/54 的 GUI 模式回落即此场景）。flush 是同步实现，代价一次 fsync。
  flushConfigWrites();
  const isPicker = options.picker === true;
  // 服务模式选择器：userData 隔离读不到 GUI 的 localStorage（侧边栏
  // 固定项、视图模式、主题等），主进程从 GUI userData 的快照文件补齐注入。
  // GUI 模式不做注入——选择器窗口与主窗口共享 session，FilePicker 直接
  // 读 localStorage（含 storage 事件实时同步），行为保持不变。
  if (isPicker && options.pickerConfig && SERVICE_ONLY_MODE) {
    const [pinned, viewPrefs, theme, settings] = await Promise.all([
      loadPinnedSnapshot(),
      loadPickerViewPrefsSnapshot(),
      loadThemeSnapshot(),
      loadPickerSettingsSnapshot(),
    ]);
    if (pinned.length > 0 || viewPrefs || theme || settings) {
      options.pickerConfig = {
        ...options.pickerConfig,
        ...(pinned.length > 0 ? { pinnedDirs: pinned } : {}),
        ...(viewPrefs ? { viewPrefs } : {}),
        ...(theme ? { theme } : {}),
        ...(settings ? { settings } : {}),
      };
    }
  }
  const win = new BrowserWindow({
    width: isPicker ? 900 : 1200,
    height: isPicker ? 620 : 800,
    minWidth: isPicker ? 640 : 480,
    minHeight: isPicker ? 480 : 360,
    show: false,
    // 首帧渲染前的底色，避免白屏闪烁；ready-to-show 后才会真正显示窗口
    backgroundColor: '#1b1b1f',
    // frameless：彻底隐藏原生标题栏，由前端 M3 自定义标题栏接管
    // （拖动经 -webkit-app-region: drag，窗口控制经 window:* IPC）
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false
    },
    autoHideMenuBar: true,
    // 选择器窗口关联发起窗口：保持堆叠关系（Wayland 下经 xdg-foreign 处理）
    ...(isPicker && options.parent ? { parent: options.parent } : {}),
  });

  const wc = win.webContents;
  windows.add(win);

  // 诊断用：渲染进程 console 转发到主进程 stdout（仅调试开关开启）
  if (DEBUG_LOG) {
    wc.on('console-message', (details) => {
      console.log(`[renderer-dbg +${Date.now() - DEBUG_T0}ms] ${details.message}`);
    });
  }

  // F12 开发人员工具：应用菜单已移除（屏蔽 Alt 顶栏），Chromium 的
  // 菜单快捷键随之失效——在此手动补回 F12 开关 devtools
  wc.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      wc.toggleDevTools();
      event.preventDefault();
    }
  });

  // 最大化状态推送：自定义标题栏的 最大化/还原 按钮图标随状态切换
  const emitMaximizeState = () => {
    if (!win.isDestroyed()) {
      wc.send('window:maximized-changed', win.isMaximized());
    }
  };
  win.on('maximize', emitMaximizeState);
  win.on('unmaximize', emitMaximizeState);

  if (isPicker && options.pickerConfig) {
    pickerConfigByWindow.set(win, options.pickerConfig);
  }

  // 启动定位提示（渲染进程挂载时经 app:get-startup-request 读取）
  if (options.startupSelect) {
    startupSelectByWindow.set(win, options.startupSelect);
  }

  // 窗口专属的启动路径：异步解析，并保留 Promise——渲染进程若在解析完成
  // 前就调用 get-startup-request（新窗口打开很快时可能发生），处理器会
  // await 该 Promise，而不是返回 null 让渲染进程误走 loadHome（历史症状：
  // 带路径的新窗口“标签页已建但不激活/内容空白”）
  const startupPathPromise = resolveStartupPath(startupArgs);
  startupPathPromiseByWindow.set(win, startupPathPromise);
  void startupPathPromise.then((startupPath) => {
    if (!win.isDestroyed()) {
      startupPathByWindow.set(win, startupPath);
    }
  });

  win.once('closed', () => {
    windows.delete(win);
    // 清理该窗口注册的目录监听器，避免 watcher 集合泄漏
    const listeners = watchListenersByWindow.get(wc);
    if (listeners) {
      for (const [dir, listener] of listeners) {
        stopWatching(dir, listener);
      }
      watchListenersByWindow.delete(wc);
    }
  });

  // 等首帧渲染完成再显示：直接显示会白屏，多实例启动时
  // GPU/CPU 争抢会拉长白屏时间
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.show();
    }
  });

  if (process.env.NODE_ENV === 'development') {
    win.loadURL('http://localhost:5173' + (isPicker ? '?mode=picker' : ''));
    if (!isPicker) win.webContents.openDevTools();
  } else {
    win.loadFile(
      path.join(__dirname, '../dist/index.html'),
      isPicker ? { search: '?mode=picker' } : {},
    );
  }

  return win;
}

// Initialize PTY handlers
setupPtyHandlers();

// Register protocol before app ready
protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { secure: true, supportFetchAPI: true, bypassCSP: true } },
  // preview 必须 standard + corsEnabled：pdf.js 经 fetch() 拉取预览文件，
  // 缺 corsEnabled 时跨源 fetch 直接失败（Unexpected server response (0)）。
  // standard 使 URL 按「主机+路径」解析（渲染侧统一用 preview://localhost
  // 前缀，pdf.js 的 URL 往返序列化不会吃掉路径首斜杠）。
  { scheme: 'preview', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, bypassCSP: true } }
]);

// Wayland & GPU Flags
app.commandLine.appendSwitch('enable-features', 'WaylandWindowDecorations');
app.commandLine.appendSwitch('ozone-platform-hint', 'auto');

/** 诊断日志开关（HOSHINEKO_DEBUG_LOG=1 时启用；复现缩略图卡顿用，事后移除） */
const DEBUG_LOG = process.env.HOSHINEKO_DEBUG_LOG === '1';
/** 诊断日志起点（相对时间戳，便于对比事件顺序） */
const DEBUG_T0 = Date.now();
/** 诊断日志输出：仅调试开关开启时打印，带相对毫秒时间戳 */
function dlog(...args: unknown[]): void {
  if (!DEBUG_LOG) return;
  console.log(`[main-dbg +${Date.now() - DEBUG_T0}ms]`, ...args);
}

/**
 * 主进程事件循环滞后监视器：每 250ms 对比期望与实际间隔，
 * 滞后 > 100ms 时打印（捕捉主进程被同步 IO/IPC 阻塞的时刻）。
 */
if (DEBUG_LOG) {
  let lastTick = Date.now();
  setInterval(() => {
    const now = Date.now();
    const lag = now - lastTick - 250;
    if (lag > 100) {
      console.log(`[main-dbg +${now - DEBUG_T0}ms] EVENT-LOOP-LAG ${lag}ms`);
    }
    lastTick = now;
  }, 250);
}

/** --portal 启动参数：仅注册 portal 后端服务（D-Bus 激活用，不创建主窗口）。
 *  注意：生产环境的对外名字由 hoshineko-portal-bridge（纯 Node 桥，
 *  见 electron/portalBridge.ts）持有——本参数保留给 e2e 与手工诊断，
 *  直接持对外名字在冷激活时会被 Chromium 启动期的门户查询卡 25 秒。 */
const PORTAL_ONLY_MODE = process.argv.includes('--portal');
/** --portal-service 启动参数：选择器后端（持有**内部**总线名
 *  `PORTAL_INTERNAL_BUS_NAME`，由桥进程转发调用；同样不创建主窗口） */
const PORTAL_SERVICE_MODE = process.argv.includes('--portal-service');
/** --filemanager1 启动参数：仅注册 FileManager1 后端服务（同上） */
const FM1_ONLY_MODE = process.argv.includes('--filemanager1');
/** 服务模式（portal / portal-service / filemanager1）：只注册 D-Bus 后端，
 *  不创建主窗口 */
const SERVICE_ONLY_MODE = PORTAL_ONLY_MODE || PORTAL_SERVICE_MODE || FM1_ONLY_MODE;

/**
 * CLI 子命令（一次性模式）：`hoshineko --help` / `--install-portal` /
 * `--remove-portal` / `--reinstall-portal` / `--admin` 命中即执行后退出——
 * 不创建窗口、**不请求单实例锁**（GUI 已运行时 CLI 命令必须独立执行，
 * 不能经 second-instance 转发给 GUI），不注册 D-Bus 后端。
 * 未命中返回 null，走通常模式启动。
 */
type CliAction =
  | { kind: 'help' }
  | { kind: 'admin' }
  | { kind: 'script'; scriptName: 'install.sh' | 'uninstall.sh' | 'reinstall.sh'; label: string };

function parseCliAction(argv: string[]): CliAction | null {
  if (argv.includes('--help') || argv.includes('-H')) return { kind: 'help' };
  if (argv.includes('--admin') || argv.includes('-A')) return { kind: 'admin' };
  if (argv.includes('--install-portal')) return { kind: 'script', scriptName: 'install.sh', label: 'portal 安装' };
  if (argv.includes('--remove-portal')) return { kind: 'script', scriptName: 'uninstall.sh', label: 'portal 卸载' };
  if (argv.includes('--reinstall-portal')) return { kind: 'script', scriptName: 'reinstall.sh', label: 'portal 重装' };
  return null;
}

const CLI_HELP_TEXT = `HoshinekoFM — 文件管理器

用法:
  hoshineko [选项] [路径]

选项:
  -H, --help              显示本帮助并退出
  -A, --admin             管理员权限入口（预留）
      --install-portal    安装 portal 系统集成（含 pkexec 授权），完成后退出
      --remove-portal     卸载 portal 系统集成（含 pkexec 授权），完成后退出
      --reinstall-portal  重装 portal 系统集成（单次 pkexec 授权），完成后退出

不带选项时以图形界面启动；给定路径时在该目录打开。
内部选项（D-Bus 服务激活，勿手动使用）: --portal / --portal-service / --filemanager1`;

/**
 * 执行 CLI 子命令并返回进程退出码（0 成功 / 1 失败）。
 * 脚本命令经 runIntegrationScript 的 stream 模式执行——stdio 直通
 * 终端，脚本进度与 pkexec 提示实时可见；结束后打印结果行。
 */
async function runCliAction(action: CliAction): Promise<number> {
  if (action.kind === 'help') {
    console.log(CLI_HELP_TEXT);
    return 0;
  }
  if (action.kind === 'admin') {
    console.log('管理员权限入口');
    return 0;
  }
  const res = await runIntegrationScript(action.scriptName, [], { stream: true });
  if (res.success) {
    console.log(`[HoshinekoFM] ${action.label}完成`);
    return 0;
  }
  const detail = res.error.trim();
  console.error(
    `[HoshinekoFM] ${action.label}失败${res.code ? `（${res.code}）` : ''}${detail ? `：${detail}` : ''}`,
  );
  return 1;
}

/** 本次启动的 CLI 子命令（null = 通常模式启动） */
const CLI_ACTION = parseCliAction(process.argv);
if (CLI_ACTION) {
  void runCliAction(CLI_ACTION).then((code) => app.exit(code));
}

/**
 * 服务模式隔离 userData：常驻服务（dbus 激活的 --portal / --filemanager1）
 * 与 GUI 共享同一 userData 时，两个进程会同时打开 Local Storage 的
 * LevelDB——后启动的常驻进程（如为外部应用弹起选择器窗口时）会持有
 * 数据库锁，GUI 的 storage 句柄空闲后无法重新打开，之后的
 * localStorage 提交全部静默失败；常驻进程退出时还会用它读到的旧
 * 快照覆盖落盘，表现为「设置/固定项/最近文件重启后全部消失」。
 * 服务模式不承载用户持久化数据（选择器窗口用默认设置即可），
 * 因此把它的 userData 指到 `<userData>-service`，与 GUI 数据完全隔离。
 * 必须在 ready 之前、任何 session/storage 使用之前执行。
 */
if (SERVICE_ONLY_MODE) {
  app.setPath('userData', `${LEGACY_USER_DATA_DIR}-service`);
}

// ── 单实例锁：第二次启动复用已有后端，为其再开一个窗口 ──
// 服务模式（--portal / --filemanager1）**不请求单实例锁**：服务形态靠
// D-Bus 名字仲裁（requestName DO_NOT_QUEUE，失败即 exit(1)，见
// whenReady）——若也持锁，升级后新服务进程会被旧常驻的锁挡在门外
// （second-instance 把 argv 转发给旧进程 → 永远跑旧代码、新版本不生效）。
// CLI 子命令同样不持锁：GUI 运行时执行 `hoshineko --install-portal`
// 等命令必须在独立进程里跑完（持锁会把 argv 转发给 GUI，命令永不执行）。
// GUI 模式保持锁：多次启动共享同一后端多开窗口。
if (!SERVICE_ONLY_MODE && !CLI_ACTION) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', (_event, argv) => {
      // 已有实例运行：打开新窗口（共享同一个后端）。
      // 必须 await 新窗口实例后再 focus：新窗口由 niri 等 Wayland 合成器
      // 映射到"当前活动工作区"，若误 focus 旧窗口会把视口拉回旧窗口的
      // 工作区，新窗口随后也会开在那里（跨工作区回跳问题）。
      const open = async () => {
        const win = await createWindow(argv);
        if (win.isDestroyed()) return;
        if (win.isMinimized()) win.restore();
        // 新窗口显示后由合成器按 open-focused 规则自动聚焦，
        // 这里只在已显示时补一次 focus，绝不触碰其他窗口
        if (win.isVisible()) win.focus();
      };
      if (app.isReady()) {
        void open();
      } else {
        app.whenReady().then(() => void open());
      }
    });
  }
}

ipcMain.handle('theme:get-css', async (_event, customPath?: unknown) => {
  // 指定了 Matugen 配置文件（设置 → 主题 → Matugen 卡）时读它，否则回落
  // 传统默认路径；路径只接受绝对路径（渲染进程来源可信，但仍做基本校验）
  const themePath = typeof customPath === 'string' && path.isAbsolute(customPath)
    ? customPath
    : path.join(os.homedir(), '.config', 'matugen', 'theme.css');
  try {
    return await fs.readFile(themePath, 'utf-8');
  } catch {
    return null;
  }
});

// ── 配置存储（v0 步 2–4：读已接管，写仍在渲染层 localStorage）──
// 步 2 只把「主进程读配置」这条链路接上；步 3 起渲染层用它做首帧同步读，
// 步 4 起 hook 也改读配置并订阅 `config:changed`。写入 IPC 已就绪，但渲染层
// 的 setter 仍写 localStorage——切换在步 5（含一次性迁移与写合并）。

/**
 * 配置目录：`$XDG_CONFIG_HOME/HoshinekoFM`，缺省 `~/.config/HoshinekoFM`。
 *
 * GUI 与服务模式**共用**这一份；服务模式只读（`config:migrate` 返回
 * `READ_ONLY`），因此不受 userData 隔离影响。按 XDG 规范，`XDG_CONFIG_HOME`
 * 只接受绝对路径——相对路径忽略并回落到 `~/.config`。
 */
const CONFIG_DIR = path.join(
  process.env.XDG_CONFIG_HOME && path.isAbsolute(process.env.XDG_CONFIG_HOME)
    ? process.env.XDG_CONFIG_HOME
    : path.join(os.homedir(), '.config'),
  'HoshinekoFM',
);

/** 主进程侧配置存储（懒加载：首次访问才读盘，只读不会创建目录） */
const configStore = createConfigStore({ dir: CONFIG_DIR });

// ── 服务模式的配置监听（v0 步 6a）──────────────────────────────────────────
// 服务模式（--portal / --filemanager1）是只读观察者：GUI 写配置后它必须跟上，
// 但它绝不能写盘（不能修复、不能回写备份）。`configStore.reloadIfChanged()`
// 就是为此设计的只读重载；监听实现（目录/父目录双监听、原子写合并）在
// `electron/config/watcher.ts`。本步只维护内存态，消费方（picker allowlist
// 下发）在 6b/6c 接入。

/** 配置目录监听句柄（服务模式；GUI 模式为 null） */
let configWatcher: ConfigWatcherHandle | null = null;

/** 启动服务模式配置监听（幂等） */
function startConfigWatcher(): void {
  if (configWatcher) return;
  configWatcher = startConfigWatch({
    dir: CONFIG_DIR,
    onChange: () => {
      try {
        const changed = configStore.reloadIfChanged();
        if (changed && DEBUG_LOG) {
          console.log('[config] 服务模式检测到配置变化，已重载内存态');
        }
      } catch (error) {
        console.error('[config] 服务模式重载配置失败：', error);
      }
    },
  });
}

/** 停止配置监听（退出用；常驻进程生命周期与快照监听一致） */
function stopConfigWatcher(): void {
  configWatcher?.stop();
  configWatcher = null;
}

/**
 * 启动快照（**同步** IPC）：preload 顶层调用一次，结果挂到
 * `window.electron.configSnapshot`，供步 3 的 `syncGet()` 使用。
 *
 * 为什么必须同步：`settings.uiScale` 要在 React 首帧前生效（改异步会让
 * AutoSizer 初始测量为 0、文件列表不出行），`settings.locale` 要在 i18n
 * 模块求值时可用。窗口总在 `app.whenReady()` 之后创建，此时 store 已能加载。
 *
 * 服务模式返回**白名单子集**（`restricted: true`）：picker 只该看到画界面
 * 需要的 16 个键，其余个性化设置一律不下发（见 `config/pickerAllowlist.ts`）。
 * **绝不下发全量 values。**
 */
ipcMain.on('config:snapshot', (event) => {
  try {
    if (SERVICE_ONLY_MODE) {
      event.returnValue = {
        status: 'fresh',
        revision: 0,
        values: buildPickerConfigValues(configStore),
        restricted: true,
      };
      return;
    }
    const snap = configStore.snapshot();
    // 把 200 ms 合并队列里还没落盘的写合并进快照：新窗口的 preload 用快照当
    // 首帧数据，「刚改完设置立刻打开选择器」不能拿到落后一拍的值。
    event.returnValue = Object.keys(pendingConfigPatch).length === 0
      ? snap
      : { ...snap, values: Object.freeze({ ...snap.values, ...pendingConfigPatch }) };
  } catch (error) {
    // 配置读失败不能把窗口拖成白屏：回落空快照，渲染层用 schema 默认值
    console.error('[config] 读取启动快照失败：', error);
    event.returnValue = { status: 'fresh', revision: 0, values: {}, restricted: false };
  }
});

/** 诊断信息（不含配置值；服务模式也可读，便于排查） */
ipcMain.handle('config:diagnostics', () => configStore.diagnostics());

/**
 * 首次升级迁移：把旧 localStorage 里实际存在的键交给主进程落盘。
 *
 * 服务模式直接拒绝（唯一写者是 GUI）；`config.json` 已存在时 store 返回
 * `ALREADY_MIGRATED`，**绝不用旧值覆盖新配置**。
 */
ipcMain.handle('config:migrate', (_event, legacy: unknown): ConfigSetResult => {
  if (SERVICE_ONLY_MODE) return { ok: false, code: 'READ_ONLY' };
  if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy)) {
    return { ok: false, code: 'INVALID_PAYLOAD' };
  }
  return configStore.migrate(legacy as Record<string, unknown>);
});

/**
 * 同步迁移（**preload 顶层、取快照之前**调用）。
 *
 * 为什么必须同步：渲染层首帧读的是 preload 拿到的快照。若迁移晚一步完成，
 * 快照里就没有刚迁移的键，hook 会先按默认值渲染并**写回**，把用户的旧设置
 * 覆盖掉（快照是静态的，不会自愈）。
 *
 * 放在 preload 而不是渲染层模块求值：每个新窗口（含选择器）建窗时都会先
 * 补齐一次，保证「配置已创建但旧存储还有没迁移的键」的窗口也能读到旧值。
 * `migrate` 只补缺失键，重复调用是廉价的（settings 文件存在即返回）。
 */
ipcMain.on('config:migrate-sync', (event, legacy: unknown) => {
  if (SERVICE_ONLY_MODE) {
    event.returnValue = { ok: false, code: 'READ_ONLY' };
    return;
  }
  if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy)) {
    event.returnValue = { ok: false, code: 'INVALID_PAYLOAD' };
    return;
  }
  try {
    event.returnValue = configStore.migrate(legacy as Record<string, unknown>);
  } catch (error) {
    console.error('[config] 同步迁移失败：', error);
    event.returnValue = { ok: false, code: 'WRITE_FAILED', message: String(error) };
  }
});

/**
 * 把一次成功写入按**单键**广播给所有窗口（含选择器窗口）。
 *
 * 为什么按单键而不是整份快照：渲染层的消费方是 `useLocalStorage`（每个
 * 实例只关心自己那个键），整份广播会让 60 多个 hook 全部重新渲染。载荷里
 * 带 `revision`，订阅方可用它丢弃乱序的旧消息。
 *
 * @param change - 单键变更载荷（`removed: true` 表示恢复默认删除了该键）
 */
function broadcastConfigChange(change: ConfigChange): void {
  for (const win of getWindows()) {
    if (win.isDestroyed()) continue;
    win.webContents.send('config:changed', change);
  }
}

/** 配置写入合并窗口（ms）：一次拖动/连续开关只落盘一次 */
const CONFIG_WRITE_MERGE_MS = 200;

/** 待落盘的键值（同键后写覆盖前写） */
let pendingConfigPatch: Record<string, unknown> = {};
/** 等待本次落盘结果的 IPC 调用方 */
let pendingConfigResolvers: Array<(result: ConfigSetResult) => void> = [];
/** 合并定时器（null = 没有待落盘内容） */
let configFlushTimer: NodeJS.Timeout | null = null;

/**
 * 立即把待写内容落盘并广播。
 *
 * 同步实现：`configStore.set` 是同步的（临时文件 + fsync + rename），
 * 因此退出前的 flush 也能在 `before-quit` 里跑完。
 *
 * @returns 本次落盘结果
 */
function flushConfigWrites(): ConfigSetResult {
  if (configFlushTimer) {
    clearTimeout(configFlushTimer);
    configFlushTimer = null;
  }
  const patch = pendingConfigPatch;
  const resolvers = pendingConfigResolvers;
  pendingConfigPatch = {};
  pendingConfigResolvers = [];

  if (Object.keys(patch).length === 0) {
    const idle: ConfigSetResult = { ok: true, revision: configStore.snapshot().revision };
    for (const resolve of resolvers) resolve(idle);
    return idle;
  }

  const result = configStore.set(patch);
  if (result.ok) {
    // 写入值已过 schema 校验；广播前深拷贝，避免与 store 内部状态共享引用
    //（广播跨进程会结构化克隆，但同进程的 e2e harness 不会）
    for (const [key, value] of Object.entries(patch)) {
      broadcastConfigChange({ key, value: structuredClone(value), revision: result.revision });
    }
  }
  for (const resolve of resolvers) resolve(result);
  return result;
}

/**
 * 配置写入（唯一写入口）。
 *
 * 渲染层的 `useLocalStorage` 在 v0 步 5 起改走这里；旧 localStorage 只作为
 * 影子副本继续写（回滚与既有测试依赖），**读取不看它**。
 *
 * 无 `expectedRevision` 的写入进 200 ms 合并队列（拖动改宽度、连续开关这种
 * 高频场景只落盘一次）；带 CAS 的写入立即执行，避免版本语义被合并推迟。
 * 退出前由 `before-quit` 调 `flushConfigWrites()` 兜底，不丢最后一次改动。
 *
 * 服务模式拒绝写：picker 的偏好是会话级覆盖，不落盘（见设计稿 §六）。
 *
 * @param patch - 键值对批次（可跨 `config.json` / `state.json`）
 * @param expectedRevision - 可选 CAS：与当前修订号不符时返回 `REVISION_CONFLICT`
 * @returns 写入结果；成功时会向所有窗口广播 `config:changed`
 */
ipcMain.handle('config:set', (_event, patch: unknown, expectedRevision?: unknown): ConfigSetResult | Promise<ConfigSetResult> => {
  if (SERVICE_ONLY_MODE) return { ok: false, code: 'READ_ONLY' };
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, code: 'INVALID_PAYLOAD' };
  }
  const expected = typeof expectedRevision === 'number' ? expectedRevision : undefined;
  if (expected !== undefined) {
    // CAS：先落盘未决写入，保证比较的是磁盘上的最新修订号
    flushConfigWrites();
    const result = configStore.set(patch as Record<string, unknown>, expected);
    if (result.ok) {
      for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
        broadcastConfigChange({ key, value: structuredClone(value), revision: result.revision });
      }
    }
    return result;
  }

  Object.assign(pendingConfigPatch, patch);
  return new Promise<ConfigSetResult>((resolve) => {
    pendingConfigResolvers.push(resolve);
    if (!configFlushTimer) {
      configFlushTimer = setTimeout(flushConfigWrites, CONFIG_WRITE_MERGE_MS);
    }
  });
});

/**
 * 恢复默认设置：删除所有 `part: 'settings'` 的键（**删键而非写默认值**）。
 *
 * 为什么删：稀疏存储里「缺键」才表示「用户从未改过」——写入默认值会让
 * 配置文件里塞满默认值，还会把「语言跟随系统」变成「显式 auto」。
 * 文件保留（写空 values），状态仍是 `ok`，旧 localStorage 不会重新获得
 * 读取优先权。
 *
 * 只广播**确实删除过**的键，避免 38 条无意义消息；订阅方收到 `removed`
 * 后回落到自己声明的默认值。
 */
ipcMain.handle('config:reset-settings', (): ConfigSetResult => {
  if (SERVICE_ONLY_MODE) return { ok: false, code: 'READ_ONLY' };
  flushConfigWrites();
  const keys = Object.keys(CONFIG_KEYS).filter((key) => CONFIG_KEYS[key as ConfigKey].part === 'settings');
  const present = keys.filter((key) => configStore.has(key));
  const result = configStore.unset(keys);
  if (result.ok) {
    for (const key of present) {
      broadcastConfigChange({ key, removed: true, revision: result.revision });
    }
  }
  return result;
});

/**
 * 构造启动器条目环境（真实路径）：桌面目录经 Electron XDG 解析
 * （中文「桌面」等本地化目录可用），菜单目录走 XDG_DATA_HOME，
 * 图标源为仓库/打包产物的 src/icon.svg（AppImage 挂载路径每次随机，
 * Icon= 必须引用复制到 hicolor 的稳定落点，见 launcherEntry.ts）。
 */
function buildLauncherEnv(): LauncherEntryEnv {
  let desktopDir = '';
  try {
    desktopDir = app.getPath('desktop');
  } catch {
    /* 解析失败：保持空字符串，走 ~/Desktop 回落 */
  }
  if (!desktopDir) desktopDir = path.join(os.homedir(), 'Desktop');
  const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return {
    desktopDir,
    applicationsDir: path.join(dataHome, 'applications'),
    iconsDir: path.join(dataHome, 'icons', 'hicolor', 'scalable'),
    userDataDir: app.getPath('userData'),
    execPath: process.execPath,
    appImage: process.env.APPIMAGE ?? null,
    iconSource: app.isPackaged
      ? path.join(process.resourcesPath, 'src', 'icon.svg')
      : path.resolve(__dirname, '../src/icon.svg'),
  };
}

/**
 * 确保启动器条目存在（桌面快捷方式 / 应用程序菜单条目，GUI 设置
 * 「自动创建」开关开启并确定时由渲染进程调用，首次挂载亦按当前
 * 开关值创建）。核心逻辑在 launcherEntry.ts 共享模块（与 e2e harness
 * 同一代码路径，无手工副本）——marker 保证「创建一次，删掉不补」，
 * 已存在绝不覆盖。
 */
ipcMain.handle('app:ensure-launcher-entry', (_event, kind: unknown) => {
  if (kind !== 'desktop' && kind !== 'appmenu') {
    return { success: false, created: false, code: 'INVALID_KIND' };
  }
  return ensureLauncherEntry(kind as LauncherEntryKind, buildLauncherEnv());
});

/**
 * 删除启动器条目（开关关闭并确定时调用）：删除 .desktop 并清除 marker
 * （开关重新打开并确定时可再次创建）。共享模块同一代码路径。
 */
ipcMain.handle('app:remove-launcher-entry', (_event, kind: unknown) => {
  if (kind !== 'desktop' && kind !== 'appmenu') {
    return { success: false, removed: false, code: 'INVALID_KIND' };
  }
  return removeLauncherEntry(kind as LauncherEntryKind, buildLauncherEnv());
});

/**
 * 启动器条目存在性查询（review 29：快捷方式设置页「创建/移除」按钮
 * 显隐驱动——文件真实存在与否）。共享模块同一代码路径。
 */
ipcMain.handle('app:get-launcher-entry-status', () => {
  const env = buildLauncherEnv();
  return Promise.all([
    getLauncherEntryExists('desktop', env),
    getLauncherEntryExists('appmenu', env),
  ]).then(([desktop, appmenu]) => ({ desktop, appmenu }));
});

/**
 * 主题颜色跨窗口同步不再走广播：主题对话框调整颜色只改预览卡，
 * 「应用」/「确定」保存后各窗口经 localStorage storage 事件
 * （useLocalStorage 的 settings.theme）同步应用（见 App.tsx）。
 */

/** 返回应用版本号（package.json 的 version），设置弹窗"关于"部分显示 */
ipcMain.handle('app:get-version', () => app.getVersion());

/**
 * 用系统默认浏览器打开外部链接。
 * 仅允许 http/https 协议，防止任意 scheme 被打开。
 */
ipcMain.handle('shell:open-external', async (_event, url: string) => {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
  try {
    await shell.openExternal(url);
    return true;
  } catch {
    return false;
  }
});

// 每个窗口独立注册目录监听；watcher 在 main 进程内按目录去重
ipcMain.handle('fs:watch-dir', (event, dir: string) => {
  const sender = event.sender;
  let listeners = watchListenersByWindow.get(sender);
  if (!listeners) {
    listeners = new Map();
    watchListenersByWindow.set(sender, listeners);
  }
  if (listeners.has(dir)) return;

  const listener = (changedDir: string) => {
    if (!sender.isDestroyed()) {
      sender.send('fs:dir-changed', changedDir);
    }
  };
  listeners.set(dir, listener);

  try {
    startWatching(dir, listener);
  } catch {
    // directory already gone or inaccessible — silently skip
  }
});

ipcMain.handle('fs:unwatch-dir', (event, dir: string) => {
  const listeners = watchListenersByWindow.get(event.sender);
  if (!listeners) return;
  const listener = listeners.get(dir);
  if (listener) {
    listeners.delete(dir);
    stopWatching(dir, listener);
  }
});

// 启动路径按发起请求的窗口返回
/** 取窗口启动路径：尚未解析完成时等待解析 Promise（避免竞态返回 null） */
async function getStartupPathFor(win: BrowserWindow | null): Promise<string | null> {
  if (!win) return null;
  if (!startupPathByWindow.has(win)) {
    const pending = startupPathPromiseByWindow.get(win);
    if (pending) {
      const resolved = await pending;
      if (!win.isDestroyed()) startupPathByWindow.set(win, resolved);
    }
  }
  return win.isDestroyed() ? null : (startupPathByWindow.get(win) ?? null);
}

ipcMain.handle('app:get-startup-path', (event) =>
  getStartupPathFor(BrowserWindow.fromWebContents(event.sender)));

// 启动请求（路径 + 定位/属性提示）按发起请求的窗口返回：
// FileManager1 ShowItems/ShowItemProperties 经此让渲染进程打开目录后
// 选中条目（必要时弹属性对话框）
ipcMain.handle('app:get-startup-request', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const select = win ? startupSelectByWindow.get(win) : undefined;
  return {
    startPath: await getStartupPathFor(win),
    selectFileName: select?.fileName,
    openProperties: select?.openProperties ?? false,
  };
});

// 选择器窗口读取自身配置（普通窗口返回 null）
ipcMain.handle('picker:get-config', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return win ? (pickerConfigByWindow.get(win) ?? null) : null;
});

// GUI 渲染进程上报侧边栏固定项：更新内存缓存 + 原子落盘快照
// （tmp + rename，防半写），供服务模式常驻进程的选择器窗口读取。
ipcMain.handle('app:set-pinned-dirs', async (_event, input: unknown) => {
  const dirs = sanitizePinnedDirs(input);
  pinnedSnapshotCache = dirs;
  const tmp = `${PINNED_SNAPSHOT_FILE}.tmp`;
  try {
    await fs.mkdir(LEGACY_USER_DATA_DIR, { recursive: true });
    await fs.writeFile(tmp, JSON.stringify(dirs), 'utf-8');
    await fs.rename(tmp, PINNED_SNAPSHOT_FILE);
  } catch {
    await fs.rm(tmp, { force: true }).catch(() => { });
  }
});

// GUI 渲染进程上报选择器显示偏好（视图模式等）：更新内存缓存 +
// 原子落盘快照，供服务模式常驻进程的选择器/保存器窗口注入。
ipcMain.handle('app:set-picker-view-prefs', async (_event, input: unknown) => {
  const prefs = sanitizePickerViewPrefs(input);
  pickerViewPrefsSnapshotCache = prefs;
  const tmp = `${PICKER_PREFS_SNAPSHOT_FILE}.tmp`;
  try {
    await fs.mkdir(LEGACY_USER_DATA_DIR, { recursive: true });
    await fs.writeFile(tmp, JSON.stringify(prefs ?? {}), 'utf-8');
    await fs.rename(tmp, PICKER_PREFS_SNAPSHOT_FILE);
  } catch {
    await fs.rm(tmp, { force: true }).catch(() => { });
  }
});

// GUI 渲染进程上报主题快照（settings.theme 颜色配置 + settings.darkMode
// 明暗）：更新内存缓存 + 原子落盘快照，供服务模式常驻进程的选择器/
// 保存器窗口注入（userData 隔离读不到 GUI 的 localStorage）。
ipcMain.handle('app:set-theme-snapshot', async (_event, input: unknown) => {
  const theme = sanitizeThemeSnapshot(input);
  themeSnapshotCache = theme;
  const tmp = `${THEME_SNAPSHOT_FILE}.tmp`;
  try {
    await fs.mkdir(LEGACY_USER_DATA_DIR, { recursive: true });
    await fs.writeFile(tmp, JSON.stringify(theme ?? {}), 'utf-8');
    await fs.rename(tmp, THEME_SNAPSHOT_FILE);
  } catch {
    await fs.rm(tmp, { force: true }).catch(() => { });
  }
});

// GUI 渲染进程上报选择器设置快照（确认时同步组，如搜索分类）：
// 设置对话框按下确定/退出时调用，更新内存缓存 + 原子落盘快照，
// 供服务模式常驻进程的选择器/保存器窗口注入（见 docs/选择器同步规则.md）。
ipcMain.handle('app:set-picker-settings', async (_event, input: unknown) => {
  const settings = sanitizePickerSettings(input);
  pickerSettingsSnapshotCache = settings;
  const tmp = `${PICKER_SETTINGS_SNAPSHOT_FILE}.tmp`;
  try {
    await fs.mkdir(LEGACY_USER_DATA_DIR, { recursive: true });
    await fs.writeFile(tmp, JSON.stringify(settings ?? {}), 'utf-8');
    await fs.rename(tmp, PICKER_SETTINGS_SNAPSHOT_FILE);
  } catch {
    await fs.rm(tmp, { force: true }).catch(() => { });
  }
});

// ── D-Bus 服务后端注册（可重复调用：会话总线重启后重新注册恢复）──

/** 后端注册工厂：portal 选择器窗口 + FileManager1 导航窗口（与 e2e
 *  harness 同一条 backends.ts 接线） */
const registerBackends = () =>
  registerServiceBackends({
    // 生产环境（--portal-service）只持内部名字：对外名字由不启动 Chromium
    // 的桥进程持有，否则冷激活时 Chromium 启动期的门户查询会把注册卡 25s
    // （见 AGENTS.md「启动期环」）。--portal 保持原语义供 e2e 使用。
    portalBusName: PORTAL_SERVICE_MODE ? PORTAL_INTERNAL_BUS_NAME : undefined,
    // 服务模式的后端在 app ready 之前就注册（见下方说明），请求可能立刻到达。
    // Electron 在 ready 之前 `new BrowserWindow` 会抛——表现为「首次调用窗口
    // 不出现」（被 picker 层当成用户取消）。先等 ready 再建窗。
    createPicker: async (config, parent) => {
      await app.whenReady();
      return createWindow(process.argv, { picker: true, pickerConfig: config, parent });
    },
    openWindow: async (targetPath, opts) => {
      await app.whenReady();
      return createWindow(['hoshinekofm', targetPath], {
        startupSelect: opts?.selectFileName
          ? { fileName: opts.selectFileName, openProperties: opts?.openProperties }
          : undefined,
      });
    },
  });

/**
 * 后端注册结果处理：服务模式注册失败 → 非零退出（dbus-daemon 把激活
 * 失败报告给调用方），杜绝「无窗口、无服务、永不退出」的空转常驻进程；
 * GUI 模式注册失败 → 启动总线名冲突探测（旧版常驻/僵尸占名 → 提示）。
 */
const handleBackendsResult = ({ portal, fileManager1 }: { portal: boolean; fileManager1: boolean }) => {
  if (SERVICE_ONLY_MODE) {
    const failed =
      ((PORTAL_ONLY_MODE || PORTAL_SERVICE_MODE) && !portal) ||
      (FM1_ONLY_MODE && !fileManager1);
    if (failed) {
      console.error('[backend] 服务模式后端注册失败，进程退出（exit 1）');
      app.exit(1);
    }
    // 实时继承：监听 GUI userData 下的快照文件变化，广播到
    // 打开中的选择器/保存器窗口（见 startSnapshotWatcher 注释）
    startSnapshotWatcher();
    // 配置存储 v0 步 6a：GUI 写 config.json / state.json 后重载内存态
    //（服务模式只读观察者，绝不写盘；消费方在 6b/6c 接入）
    startConfigWatcher();
  } else {
    // GUI 模式：后端名被占用（旧版常驻/僵尸占名）时启动冲突探测，
    // 渲染进程经 system:get-backend-conflicts 取报告提示用户
    // （旧版常驻 → 卸载重装；无响应 → 重装/重启会话总线）。
    const failedKinds: BackendKind[] = [];
    if (!portal) failedKinds.push('portal');
    if (!fileManager1) failedKinds.push('fileManager1');
    if (failedKinds.length > 0) {
      void startBackendConflictQuery(failedKinds);
    }
  }
};

registerFsHandlers();
// 后端重新注册统一入口（会话总线重启后 / 系统集成安装·卸载·重装成功后）：
// 作废冲突探测缓存并重新注册后端——僵尸占名随总线重建消失、旧常驻随
// 集成脚本击杀，注册恢复成功；仍失败则重新探测给出新报告。
// 注册到「本进程既有连接仍持名」时 setup 内已按自持名视为成功
// （见 portalFileChooser.ts / fileManager1.ts），不会误报冲突。
const reRegisterBackends = () => {
  resetBackendConflictCache();
  void registerBackends().then(handleBackendsResult);
};
/**
 * 设备卸载/弹出前释放本应用对挂载点的占用（system:unmount-device /
 * system:eject-device 执行 udisksctl 之前回调）：
 * - inotify 目录监听：fs.watch 的 inotify fd 会 pin vfsmount——停在
 *   盘内目录时卸载必 EBUSY；按挂载点前缀全量释放（各标签页切回该
 *   目录时由 fs:watch-dir 重新建立）；
 * - 窗口监听登记表同步清理：不清的话下次 watchDirectory 会因
 *   `listeners.has(dir)` 早退、watcher 永远不重建（监听静默失效）；
 * - 缩略图队列：进行中 convert 打开的源图 fd 同样 pin——排队项撤出、
 *   进行中杀进程并清理半成品缓存（详见 fsUtils.cancelThumbnailJobsUnder）；
 * - 目录大小统计 du：属性对话框发起的 du 打开的目录 fd 同样 pin——
 *   慢速盘上 du 处于 D 状态时 10s 超时的 SIGKILL 被内核挂起、进程
 *   残留数分钟持续占用设备（详见 fs.cancelDirectorySizeUnder）。
 */
const releaseDevicePins = async (mountpoints: string[]) => {
  for (const mp of mountpoints) {
    stopWatchingUnder(mp);
    for (const win of getWindows()) {
      if (!win || win.isDestroyed()) continue;
      const listeners = watchListenersByWindow.get(win.webContents);
      if (!listeners) continue;
      for (const dir of [...listeners.keys()]) {
        if (dir === mp || dir.startsWith(mp + path.sep)) listeners.delete(dir);
      }
    }
    cancelThumbnailJobsUnder(mp);
    cancelDirectorySizeUnder(mp);
  }
};
registerSystemHandlers(reRegisterBackends, reRegisterBackends, releaseDevicePins);
registerWindowHandlers(getWindows, (targetPath) => {
  // 携带目标目录时作为窗口启动路径（新窗口浏览历史为空，见 v3.0.1040）
  void createWindow(targetPath ? ['hoshinekofm', targetPath] : process.argv);
});
registerThemeHandlers();
registerPickerHandlers((config, parent) =>
  createWindow(process.argv, { picker: true, pickerConfig: config, parent }),
);
initJobHandlers();

/**
 * 解析单段 Range 请求头（`bytes=a-b` / `bytes=a-` / `bytes=-b`）。
 *
 * @param header - 原始 Range 头（如 `bytes=0-1023`）
 * @param size - 文件总大小（字节）
 * @returns 闭区间 [start, end]；无 Range 传 null 时返回 null；
 *          头存在但无法解析（多段 range、语法错误、区间越界）时返回 'invalid'
 */
function parseRangeHeader(header: string | null, size: number): { start: number; end: number } | 'invalid' | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return 'invalid';
  const first = m[1];
  const last = m[2];
  if (first === '' && last === '') return 'invalid';
  let start: number;
  let end: number;
  if (first === '') {
    // 后缀范围 bytes=-N：文件最后 N 字节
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

// 服务模式（--portal / --portal-service / --filemanager1）：不等 ready 就注册
// D-Bus 后端（dbus-next 不依赖 Electron ready）。
//
// **这不是解环方案**：实测（2026-10-28）Chromium 启动期的门户 Settings 查询
// 会阻塞主线程，连 dbus-next 的 socket 连接与 requestName 回包都被冻结——
// 冷激活时无论何时调用注册，25 秒内都挂不上名字。真正的解是让对外名字由
// `hoshineko-portal-bridge`（纯 Node，不启动 Chromium）持有，本进程只持
// 内部名字（见 portalBridge.ts / PORTAL_INTERNAL_BUS_NAME）。这里提前注册
// 只是让后端尽早可用。
if (SERVICE_ONLY_MODE) {
  void registerBackends().then(handleBackendsResult);
}

app.whenReady().then(() => {
  // CLI 子命令：执行体在模块顶层（runCliAction）——此处早退跳过菜单/
  // 协议/D-Bus 后端/窗口等全部启动流程，脚本执行期间 ready 到达也不会
  // 误开窗口；进程退出码由 runCliAction 的 app.exit(code) 决定。
  if (CLI_ACTION) return;
  // 移除应用菜单：屏蔽 Alt 唤出顶栏（frameless 窗口 + 自定义标题栏）
  Menu.setApplicationMenu(null);
  /**
   * media:// 缩略图占位图：1×1 透明 PNG（内存常量，零 IO）。
   * 用于两类回退：① 队列淘汰哨兵（缩略图未生成）——绝不回退原图，
   * 渲染进程并发解码几十张全尺寸大图（24MP ≈ 96MB/张位图）会 OOM
   * 崩溃；② 请求已被渲染侧取消（滚动中行卸载）——不再做任何 IO。
   * 条目滚回视野重新挂载时会重新请求（此时队列已空，正常生成）。
   */
  const THUMB_PLACEHOLDER_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64',
  );
  const thumbPlaceholderResponse = () =>
    new Response(THUMB_PLACEHOLDER_PNG, {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Content-Length': String(THUMB_PLACEHOLDER_PNG.length),
      },
    });
  protocol.handle('media', async (request) => {
    // URL 形态 `media://<绝对路径>[?v=<缩略图世代>&s=<目标尺寸>]`：
    // 世代由渲染侧在排序/目录变化时 +1（FileList thumbEpoch），仅作队列
    // 优先级；尺寸随文件区图标大小动态调整（Row 侧分桶 64–256）——
    // 缓存 key 含尺寸，纯路径部分用于缓存与去重
    const raw = request.url.slice('media://'.length);
    const qIdx = raw.indexOf('?');
    const decodedPath = decodeURIComponent(qIdx === -1 ? raw : raw.slice(0, qIdx));
    const params = qIdx === -1 ? new URLSearchParams() : new URLSearchParams(raw.slice(qIdx + 1));
    const epoch = Number(params.get('v')) || 0;
    const sizeRaw = Number(params.get('s')) || 256;
    const size = Math.min(512, Math.max(16, Math.round(sizeRaw)));

    const handlerAt = Date.now();
    const thumbPath = await getThumbnail(decodedPath, size, false, epoch, request.signal);
    const elapsed = Date.now() - handlerAt;
    // 渲染侧已取消（滚动中行卸载）：占位图即可，不做多余 IO
    if (request.signal.aborted) {
      dlog('media done', path.basename(decodedPath), `aborted=1`, `${elapsed}ms`);
      return thumbPlaceholderResponse();
    }
    // 队列淘汰哨兵：未生成 → 占位图（绝不回退原图，防 OOM 崩溃）
    if (thumbPath === THUMB_QUEUE_DROPPED) {
      dlog('media done', path.basename(decodedPath), `result=DROPPED`, `${elapsed}ms`);
      return thumbPlaceholderResponse();
    }
    if (thumbPath) {
      dlog('media done', path.basename(decodedPath), `result=thumb`, `${elapsed}ms`);
      return net.fetch(url.pathToFileURL(thumbPath).toString());
    }

    dlog('media done', path.basename(decodedPath), `result=ORIGINAL`, `${elapsed}ms`);
    return net.fetch(url.pathToFileURL(decodedPath).toString());
  });

  /**
   * preview:// 协议：以原图/原文件（非缩略图）服务本地文件，
   * 供文件预览面板加载图片/视频/音频/PDF。
   *
   * 与 media:// 的区别：media:// 对图片会优先返回 ≤256px 缩略图
   * （文件列表图标用），且不处理 Range——预览面板需要原图与
   * 视频 seek（206 分段响应），故独立协议。
   *
   * URL 形态为 `preview://localhost<绝对路径>`（scheme 注册为 standard，
   * 主机固定 localhost、真实路径在 pathname 里）——pdf.js 会经
   * `new URL()` 往返序列化 URL，`preview:///path` 的空主机形态会被
   * 序列化成 `preview://path`（首斜杠被主机吃掉），pathname 形态
   * 往返稳定。只允许绝对路径的普通文件；大文件以流式返回，不整体缓冲。
   */
  protocol.handle('preview', async (request) => {
    const filePath = decodeURIComponent(new URL(request.url).pathname);
    if (!path.isAbsolute(filePath)) {
      return new Response('invalid path', { status: 400 });
    }
    let stats: Awaited<ReturnType<typeof fs.stat>>;
    try {
      stats = await fs.stat(filePath);
    } catch {
      return new Response('not found', { status: 404 });
    }
    if (!stats.isFile()) {
      return new Response('not a regular file', { status: 400 });
    }

    const mime = await detectMime(filePath).catch(() => null);
    const baseHeaders: Record<string, string> = {
      'Accept-Ranges': 'bytes',
      'Content-Type': mime ?? 'application/octet-stream',
    };

    // Range 支持：视频元素 seek/拖进度条依赖 206 分段响应
    const rangeHeader = request.headers.get('Range');
    if (rangeHeader) {
      const parsed = parseRangeHeader(rangeHeader, stats.size);
      if (parsed === 'invalid' || parsed === null) {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${stats.size}` },
        });
      }
      const { start, end } = parsed;
      const stream = createReadStream(filePath, { start, end });
      return new Response(Readable.toWeb(stream) as unknown as BodyInit, {
        status: 206,
        headers: {
          ...baseHeaders,
          'Content-Length': String(end - start + 1),
          'Content-Range': `bytes ${start}-${end}/${stats.size}`,
        },
      });
    }

    // 无 Range：全量流式返回（图片/小文件直接消费）
    const stream = createReadStream(filePath);
    return new Response(Readable.toWeb(stream) as unknown as BodyInit, {
      status: 200,
      headers: { ...baseHeaders, 'Content-Length': String(stats.size) },
    });
  });

  // D-Bus 服务后端统一接线（portal FileChooser + FileManager1，经
  // backends.ts 共享模块——与 e2e harness 同一条代码路径）：
  // 注册失败原因已由各 setup 输出 console.error（含占名者 owner），
  // 返回值上浮到 handleBackendsResult 决定服务模式退出码。
  // 服务模式已在 app ready 之前完成注册（见上），此处只处理 GUI
  if (!SERVICE_ONLY_MODE) {
    void registerBackends().then(handleBackendsResult);
    createWindow();
  }
  // 跟随系统模式的实时更新源：监听系统明暗变化（gsettings monitor +
  // 定时兜底），广播到所有窗口——GUI 模式主窗口订阅；服务模式的
  // 选择器/保存器窗口注入 darkMode=null（跟随系统）时同样订阅
  // （见 FilePicker 的 onSystemSchemeChanged），故服务模式也须启动
  // （无窗口时广播为空转，无副作用）。
  startColorSchemeWatcher(getWindows);
  setupUdisks2Monitor(getWindows);
  setupGvfsMonitor(getWindows);
});

app.on('window-all-closed', () => {
  killAllPty();
  stopAllWatching();
  // 服务模式（--portal / --filemanager1）：启动时不创建主窗口——
  // 若在此立即退出，D-Bus 激活的后端会在注册后瞬间失联，外部应用的
  // 请求（尤其冷激活的首次请求）随机失败（前端收到的错误为
  // UnknownMethod）。服务模式保持常驻：选择器/保存器窗口关闭后
  // 进程留存（与 gtk/gnome 的 portal 后端同为常驻服务），
  // 由下一次激活复用或会话结束回收。注册失败的空转常驻已在
  // whenReady 内以 exit(1) 处理，不会走到这里。
  if (process.platform !== 'darwin' && !SERVICE_ONLY_MODE) {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

/**
 * 退出前强制落盘 localStorage（DOM Storage）：
 * Chromium 的 localStorage 提交是 ~5 秒一次的定时批量写——在提交
 * 间隙内关窗退出（用户改完设置/固定项立刻关闭很常见）会把未提交
 * 的写入丢弃，表现为「设置/固定项/最近文件重启后消失」。flushStorageData
 * 把未落盘的 DOM Storage 立即写盘后再真正退出（首次 before-quit
 * preventDefault + 重入守卫，避免死循环）。
 */
let storageFlushDone = false;
app.on('before-quit', (event) => {
  if (storageFlushDone) return;
  event.preventDefault();
  storageFlushDone = true;
  // 清理系统明暗监听子进程（gsettings monitor）与定时器
  stopColorSchemeWatcher();
  // 清理快照文件实时监听（服务模式）
  stopSnapshotWatcher();
  // 清理配置目录监听（服务模式，v0 步 6a）
  stopConfigWatcher();
  // review 25：显式终止特权助手（pkexec 常驻进程）——管道 EOF 自然退出
  // 的兜底之外的双保险，确保应用关闭后不残留 root 特权进程
  killAllPrivilegedHelpers();
  // 先把 200 ms 合并队列里未落盘的配置写掉（同步实现，能在这里跑完）；
  // 否则「改完设置立刻关窗」会丢掉最后一次改动
  try {
    flushConfigWrites();
  } catch (error) {
    console.error('[config] 退出前落盘失败：', error);
  }
  // flushStorageData 同步把未落盘的 DOM Storage 写盘（void API，无 Promise）
  for (const win of windows) {
    if (!win.isDestroyed()) win.webContents.session.flushStorageData();
  }
  app.quit();
});

/** review 25：will-quit 再杀一次特权助手（崩溃/异常退出路径的兜底） */
app.on('will-quit', () => {
  killAllPrivilegedHelpers();
});
