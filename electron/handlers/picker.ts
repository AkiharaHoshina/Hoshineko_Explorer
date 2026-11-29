import { ipcMain, BrowserWindow } from 'electron';
import path from 'path';
import { EXT_TO_MIME } from '../mimeMap';
import { stripMnemonicLabel } from '../shared';

/**
 * 文件选择器模式：第三方程序接入时以此声明可选条目类型。
 * - `file`：仅文件可选
 * - `folder`：仅文件夹可选
 * - `files`：仅文件可选（多选语义别名，与 file 行为一致）
 * - `items`：全部可选——文件与文件夹皆可选
 * - `save`：保存模式——显示全部文件与目录，底部为文件名输入框 +
 *   确定/取消，确定返回「当前目录 + 文件名」的完整路径
 * 四种选择模式均支持多选（框选），调用方按需取结果。
 */
export interface PickerFilter {
  /** 过滤器标识（defaultFilterId 引用；同一请求内须唯一） */
  id: string;
  /** 显示名（缺省时前端由描述体系生成 i18n 名） */
  label?: string;
  /** 扩展名列表（`.ext` 形态） */
  extensions: string[];
  /** MIME 类型列表（支持 `type/*` 通配；与 extensions 或关系） */
  mimes?: string[];
  /** 文件名正则源列表（portal 后端 glob 过滤器转来，大小写不敏感） */
  patterns?: string[];
  /** 主进程解析出的首扩展名 MIME（仅用于缺省 label 生成，不做匹配依据） */
  resolvedMime?: string;
}

/** 侧边栏固定目录条目（与 src/types/picker.ts 的 PinnedDirEntry 同源） */
export interface PinnedDirEntry {
  /** 显示名（路径最后一段） */
  name: string;
  /** 目录绝对路径 */
  path: string;
  /** 是否为目录（当前固定功能仅允许目录） */
  isDir: boolean;
}

/**
 * 选择器窗口的显示偏好（与 src/types/picker.ts 的 PickerViewPrefs 同源）。
 * 立即同步组：视图模式、图标大小、隐藏文件、实心图标、跑马灯、分类、
 * 排序——GUI 变化即经快照+广播同步到服务模式选择器/保存器
 * （同步规则见 docs/选择器同步规则.md）。
 */
export interface PickerViewPrefs {
  /** 视图模式（网格/列表） */
  viewMode: 'grid' | 'list';
  /** 网格图标大小（像素） */
  iconSize: number;
  /** 显示隐藏文件 */
  showHiddenFiles: boolean;
  /** 实心图标 */
  filledIcons: boolean;
  /** 跑马灯标题滚动 */
  marqueeEnabled: boolean;
  /** 排序字段（名称/大小/日期） */
  sortBy: 'name' | 'size' | 'date';
  /** 排序方向（升序/降序） */
  sortOrder: 'asc' | 'desc';
  /** 语义分组（文件夹/媒体/文档等分类显示） */
  groupingEnabled: boolean;
  /**
   * 右上角排序/分组控件组是否折叠（仅「更多」按钮 + 溢出菜单）——
   * 随主窗口立即同步，选择器/保存器经快照注入继承（本地切换为
   * 会话覆盖，下一次主窗口变化即清除，见 FilePicker）
   */
  sortControlsCollapsed: boolean;
  /**
   * 地址栏按钮自动收缩（设置 → 外观，默认关闭）——开启时隐藏控件组
   * 手动切换入口，窗口过窄自动折叠菜单、宽度正常自动展开。选择器/
   * 保存器经快照注入只读继承（无本地写入口，无会话覆盖）。
   */
  sortControlsAutoCollapse: boolean;
}

/**
 * 选择器设置快照（与 src/types/picker.ts 的 PickerSettings 同源）。
 * 变更即同步组（原「确认时同步组」）：搜索分类、标题栏完整路径、语言
 * ——设置页面化后无「确定/取消」，主窗口一变即上报
 * （同步规则见 docs/选择器同步规则.md）。
 */
export interface PickerSettings {
  /** 搜索结果按所在目录分组 */
  searchGroupByDir: boolean;
  /** 标题栏显示完整路径（开启时选择器标题为「选择文件夹：完整目录」等） */
  showFullPathTitle: boolean;
  /** 语言（可选，'auto' = 跟随系统）：服务模式选择器经快照跟随 GUI 语言 */
  locale?: string;
}

/**
 * 主题快照（与 src/types/picker.ts 的 PickerThemeSnapshot 同源）：
 * GUI 的 settings.theme（颜色配置）+ settings.darkMode（明暗）——
 * 服务模式常驻进程的选择器/保存器 userData 隔离读不到 GUI 的
 * localStorage，经快照注入才能跟随主窗口主题（否则永远默认主题）。
 * config 为 sanitize 后的最小结构（main.ts 校验字段类型）。
 */
export interface PickerThemeSnapshot {
  config: {
    kind: 'preset' | 'custom' | 'wallpaper' | 'matugen';
    seed?: string;
    presetId?: string;
    wallpaperPath?: string;
    /** 壁纸来源动作（'auto' 自动探测 / 'pick' 手动选图；缺省视为 auto） */
    wallpaperSource?: 'auto' | 'pick';
    /** Matugen 主题实际使用的配置文件路径 */
    matugenPath?: string;
    scheme?: string;
    contrast?: number;
  } | null;
  darkMode: boolean | null;
}

/**
 * 选择器配置（picker:open 的声明 / picker:get-config 的返回）。
 * 字段与 `src/types/picker.ts` 的 PickerConfig 一一对应——前端类型
 * 文档同源，修改时须同步。
 */
export interface PickerConfig {
  /** 选择模式（可选条目类型声明；'save' 为保存模式） */
  mode: 'file' | 'folder' | 'files' | 'items' | 'save';
  /** 类型过滤器；缺失/空数组 = 仅「所有文件」（保存模式忽略） */
  filters?: PickerFilter[];
  /** 初始目录（绝对路径；缺省从家目录开始浏览） */
  initialPath?: string;
  /** 默认选中的过滤器 id（缺省 = 「所有文件」） */
  defaultFilterId?: string;
  /** 保存模式默认文件名（portal current_name / current_file；纯文件名，
   *  不含路径分隔符，见 sanitizeOptions 校验） */
  defaultFileName?: string;
  /** 保存模式确定按钮文案覆盖（portal accept_label；缺省用 i18n 确定） */
  acceptLabel?: string;
  /**
   * 侧边栏固定目录列表。**仅主进程注入**（服务模式：配置优先，配置不可用时
   * 回落 `sidebar-pinned.json` 快照）：sanitizeOptions 白名单忽略调用方传入的
   * 该字段，第三方无法伪造固定项。
   */
  pinnedDirs?: PinnedDirEntry[];
  /**
   * 选择器显示偏好。**仅主进程注入**——服务模式常驻进程 userData 隔离，
   * 读不到 GUI 的 localStorage：配置存储 v0 步 6c 起从 `config.json` 派生
   * （缺键回 schema 默认值），配置不可用时回落 `picker-prefs.json` 快照
   * （双读一期）。调用方传入该字段一律丢弃（白名单不包含）。
   */
  viewPrefs?: PickerViewPrefs;
  /**
   * 主题快照（颜色配置 + 明暗）。**仅主进程注入**——服务模式常驻进程
   * userData 隔离，读不到 GUI 的 `settings.theme` / `settings.darkMode`：
   * 步 6c 起从配置派生，配置不可用时回落 `theme-snapshot.json` 快照
   * （双读一期）。调用方传入该字段一律丢弃（白名单不包含）。
   */
  theme?: PickerThemeSnapshot;
  /**
   * 选择器设置快照（变更即同步组，如搜索分类）。**仅主进程注入**——
   * 步 6c 起从配置派生，配置不可用时回落 `picker-settings.json` 快照
   * （双读一期）。调用方传入该字段一律丢弃（白名单不包含）。
   */
  settings?: PickerSettings;
}

/** 合法的选择模式白名单（防止任意值进入配置） */
const VALID_MODES = new Set<string>(['file', 'folder', 'files', 'items', 'save']);

/** 单个请求的过滤器/扩展名数量上限（防滥用） */
const MAX_FILTERS = 20;
const MAX_EXTENSIONS_PER_FILTER = 30;
const MAX_MIMES_PER_FILTER = 30;

/** 等待结果的选择器窗口：picker 窗口 webContents.id → resolver */
interface PendingPicker {
  resolve: (paths: string[] | null) => void;
  /** 选择器窗口实例（portal 后端的 Request.Close 需按窗口关闭） */
  win: BrowserWindow;
}
/** 按窗口隔离的待决请求——多个选择器窗口并发打开时互不影响 */
const pendingPickers = new Map<number, PendingPicker>();

/**
 * 创建选择器窗口并登记待决请求（picker:open 与 portal 后端共用）。
 * 返回的 Promise 在选择器回传时 resolve；取消/直接关窗 resolve(null)。
 *
 * @param onWindow - 可选：窗口创建成功的回调（portal 后端用于
 *   Request.Close 时关闭对应选择器窗口）
 */
export function openPickerWindow(
  config: PickerConfig,
  parent: BrowserWindow | undefined,
  createPicker: (config: PickerConfig, parent: BrowserWindow | undefined) => Promise<BrowserWindow>,
  onWindow?: (win: BrowserWindow) => void,
): Promise<string[] | null> {
  return new Promise<string[] | null>((resolve) => {
    createPicker(config, parent)
      .then((win) => {
        const wcId = win.webContents.id;
        pendingPickers.set(wcId, { resolve, win });
        onWindow?.(win);
        // 用户直接关闭窗口（未点选择/取消）：视为取消
        win.once('closed', () => {
          const pending = pendingPickers.get(wcId);
          if (pending) {
            pendingPickers.delete(wcId);
            pending.resolve(null);
          }
        });
      })
      .catch(() => resolve(null));
  });
}

/**
 * 校验并归一化 picker:open 的选项：
 * - mode 白名单；
 * - initialPath 为绝对路径字符串；
 * - filters ≤ 20，每项 id 非空、extensions 为合法 `.ext` 形态（≤ 30）、
 *   mimes 为合法 mime 形态（≤ 30）、label 为可选字符串；
 * - 对缺省 label 的 filter 解析首扩展名 mime（resolvedMime，供前端
 *   生成 i18n 显示名）。
 * 未知字段一律忽略（向前兼容）；已知字段非法时忽略该字段（mode 非法抛错）。
 * pinnedDirs 不在此白名单内：固定项只允许主进程注入，调用方传入一律丢弃。
 */
function sanitizeOptions(options: unknown): PickerConfig {
  const raw = (options ?? {}) as Record<string, unknown>;
  const mode = raw.mode;
  if (typeof mode !== 'string' || !VALID_MODES.has(mode)) {
    throw new Error('Invalid picker mode');
  }
  const config: PickerConfig = { mode: mode as PickerConfig['mode'] };

  if (typeof raw.initialPath === 'string' && raw.initialPath.startsWith('/')) {
    config.initialPath = raw.initialPath;
  }
  if (typeof raw.defaultFilterId === 'string' && raw.defaultFilterId) {
    config.defaultFilterId = raw.defaultFilterId;
  }

  // 保存模式：默认文件名（basename 形态，防路径逃逸）与确定按钮文案
  if (typeof raw.defaultFileName === 'string' && raw.defaultFileName) {
    // 剔除控制字符（C0 与 DEL）后取 basename 限长——防路径逃逸
    const name = Array.from(path.basename(raw.defaultFileName))
      .filter((ch) => {
        const c = ch.codePointAt(0) ?? 0;
        return c > 31 && c !== 127;
      })
      .join('')
      .slice(0, 255);
    if (name && name !== '.' && name !== '..') config.defaultFileName = name;
  }
  if (typeof raw.acceptLabel === 'string' && raw.acceptLabel) {
    config.acceptLabel = stripMnemonicLabel(raw.acceptLabel).slice(0, 64);
  }

  if (Array.isArray(raw.filters)) {
    const filters: PickerFilter[] = [];
    for (const item of raw.filters.slice(0, MAX_FILTERS)) {
      const f = (item ?? {}) as Record<string, unknown>;
      if (typeof f.id !== 'string' || !f.id) continue;
      const filter: PickerFilter = { id: f.id, extensions: [] };
      if (typeof f.label === 'string' && f.label) filter.label = f.label;
      if (Array.isArray(f.extensions)) {
        for (const ext of f.extensions.slice(0, MAX_EXTENSIONS_PER_FILTER)) {
          if (typeof ext === 'string' && /^\.[A-Za-z0-9_+-]+$/.test(ext)) {
            filter.extensions.push(ext.toLowerCase());
          }
        }
      }
      if (Array.isArray(f.mimes)) {
        const mimes: string[] = [];
        for (const m of f.mimes.slice(0, MAX_MIMES_PER_FILTER)) {
          if (typeof m === 'string' && /^[A-Za-z0-9.+-]+\/(\*|[A-Za-z0-9.+-]+)$/.test(m)) {
            mimes.push(m);
          }
        }
        if (mimes.length > 0) filter.mimes = mimes;
      }
      if (filter.extensions.length === 0 && !filter.mimes) continue;
      // 缺省 label：解析首扩展名 mime，供前端生成 i18n 显示名
      if (!filter.label && filter.extensions.length > 0) {
        const mime = EXT_TO_MIME[filter.extensions[0]];
        if (mime) filter.resolvedMime = mime;
      }
      filters.push(filter);
    }
    if (filters.length > 0) config.filters = filters;
  }

  return config;
}

/**
 * 注册文件选择器 IPC：
 * - `picker:open`：请求方（任意窗口）发起，主进程创建选择器窗口并
 *   返回 Promise——选择器回传路径数组时 resolve，取消/直接关窗时
 *   resolve(null)。**并发语义**：每次调用创建独立窗口并登记独立
 *   待决项（按窗口 webContents.id 隔离），多个选择器互不影响；
 * - `picker:resolve`：选择器窗口回传选中路径（null = 取消），
 *   主进程把结果交给对应请求方并关闭该选择器窗口。
 *
 * @param createPicker - 创建选择器窗口的工厂（由 main.ts 注入，
 *   复用 createWindow 的窗口集合/加载/清理逻辑）
 */
export function registerPickerHandlers(
  createPicker: (config: PickerConfig, parent: BrowserWindow | undefined) => Promise<BrowserWindow>,
) {
  ipcMain.handle('picker:open', (event, options: unknown) => {
    const config = sanitizeOptions(options);
    const requester = BrowserWindow.fromWebContents(event.sender);

    return openPickerWindow(config, requester ?? undefined, createPicker);
  });

  ipcMain.handle('picker:resolve', (event, paths: unknown) => {
    const wcId = event.sender.id;
    const pending = pendingPickers.get(wcId);
    if (!pending) return;
    pendingPickers.delete(wcId);

    const result = Array.isArray(paths)
      ? (paths as unknown[]).filter((p): p is string => typeof p === 'string')
      : null;
    pending.resolve(result);

    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) {
      win.close();
    }
  });
}
