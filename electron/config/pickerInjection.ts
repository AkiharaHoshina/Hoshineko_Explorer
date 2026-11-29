/**
 * 选择器注入字段的派生与校验（配置存储 v0 步 6c）。
 *
 * 服务模式（`--portal` / `--filemanager1`）的选择器/保存器窗口跑在常驻进程里，
 * userData 与 GUI 隔离、读不到 GUI 的 localStorage。历史做法是由 GUI 渲染进程
 * 上报 4 份快照 JSON（`sidebar-pinned` / `picker-prefs` / `picker-settings` /
 * `theme-snapshot`），常驻进程建窗时读取并注入 `pickerConfig.*`。
 *
 * 配置存储落地后，**权威源是 `config.json` / `state.json`**。本模块把
 * 「配置 → 选择器注入字段」的映射与 4 个 sanitize 集中在一处：
 *
 * - 有配置时用配置值；稀疏存储下缺键回落 schema 默认值（缺键 = 用户从未改过）；
 * - `fresh`（两份文件都不存在，例如尚未升级到配置存储的旧 GUI）时返回空字段
 *   并标记全部字段仍需回落快照——双读一期的过渡语义，步 6d 删掉快照后
 *   `fallback` 列表自然为空；
 * - `settings` 与 `state` 分文件存放，可能只存在一边（`settingsExists=false`
 *   但 `state.json` 已因最近访问列表建出来）：视图/主题/设置三项按
 *   `settingsExists` 判定是否可用，固定项按 `sidebar.pinned` 是否存在单独判定。
 *
 * 模块是**纯逻辑**：只依赖 schema 与类型，不 import electron、不碰 fs，
 * 因此可以在 e2e `120` 里直接用构建产物测试（与 `pickerAllowlist.ts` 同理）。
 *
 * @module electron/config/pickerInjection
 */

import { defaultFor, type ConfigKey } from './schema';
import type {
  PickerSettings,
  PickerThemeSnapshot,
  PickerViewPrefs,
  PinnedDirEntry,
} from '../handlers/picker';

/**
 * 配置读取接口（真实 `ConfigStore` 满足；测试替身也能用）。
 *
 * 只需要「读显式值」，不需要 `has`/`snapshot`：缺键 === `undefined`，
 * 由本模块统一回落 schema 默认值。
 */
export interface PickerInjectionSource {
  /**
   * 读取某个键的显式值。
   *
   * @param key - 配置键
   * @returns 显式值；未设置时 `undefined`
   */
  get<T = unknown>(key: string): T | undefined;
}

/**
 * 派生所需的配置快照最小形状（`ConfigSnapshot` 的结构子集）。
 *
 * - `status`：`fresh` = 两份配置文件都不存在；
 * - `settingsExists`：`config.json` 是否存在（`state.json` 先建出来不算）。
 */
export interface PickerInjectionSnapshot {
  /** 加载状态（`'ok' | 'repaired' | 'fresh'`） */
  status: 'ok' | 'repaired' | 'fresh';
  /** `settings` 文件是否存在（= 设置已迁移 / 写过） */
  settingsExists: boolean;
}

/** 选择器注入字段名（`pickerConfig` 的 4 个主进程注入字段） */
export type PickerInjectionField = 'pinnedDirs' | 'viewPrefs' | 'theme' | 'settings';

/** 从配置派生出的注入字段（只含配置能给的部分） */
export interface PickerInjectionFields {
  /** 侧边栏固定目录（已过滤虚拟路径）；显式空数组 = 用户确实没有固定项 */
  pinnedDirs?: PinnedDirEntry[];
  /** 显示偏好（视图/排序/图标等 10 项，缺键用 schema 默认值） */
  viewPrefs?: PickerViewPrefs;
  /** 主题（颜色配置 + 明暗；config 为 null 合法 = 走 matugen 传统加载） */
  theme?: PickerThemeSnapshot;
  /** 选择器设置（搜索分组 / 完整路径 / 语言，缺键用 schema 默认值） */
  settings?: PickerSettings;
}

/** 派生结果 */
export interface PickerInjectionDerivation {
  /** 配置能提供的字段（已 sanitize；非法值不会出现在这里） */
  fields: PickerInjectionFields;
  /** 双读一期仍需从快照文件补齐的字段（`fresh` 时是全部 4 项） */
  fallback: PickerInjectionField[];
}

/** 注入字段的固定顺序（供 fallback 列表稳定输出） */
const ALL_FIELDS: readonly PickerInjectionField[] = ['pinnedDirs', 'viewPrefs', 'theme', 'settings'];

/**
 * `PickerViewPrefs` 的 10 个字段与配置键的对应关系。
 *
 * 顺序与 `PickerViewPrefs` 声明一致；类型标注保证键名拼错时编译失败。
 */
const VIEW_PREF_KEYS: ReadonlyArray<{
  /** `PickerViewPrefs` 字段名 */
  field: keyof PickerViewPrefs;
  /** 对应的配置键 */
  key: ConfigKey;
}> = [
  { field: 'viewMode', key: 'settings.viewMode' },
  { field: 'iconSize', key: 'settings.iconSize' },
  { field: 'showHiddenFiles', key: 'settings.showHiddenFiles' },
  { field: 'filledIcons', key: 'settings.filledIcons' },
  { field: 'marqueeEnabled', key: 'settings.marqueeEnabled' },
  { field: 'sortBy', key: 'settings.sortBy' },
  { field: 'sortOrder', key: 'settings.sortOrder' },
  { field: 'groupingEnabled', key: 'settings.groupingEnabled' },
  { field: 'sortControlsCollapsed', key: 'settings.sortControlsCollapsed' },
  { field: 'sortControlsAutoCollapse', key: 'settings.sortControlsAutoCollapse' },
];

/**
 * 校验选择器设置（来源可能是快照文件或配置，可能被手改/损坏）：
 * 任一字段非法则整体丢弃（返回 null，不注入）。`locale` 可选（老版本
 * 快照无该字段仍可用）：`auto` 或 `xx-XX` 形态。
 *
 * @param input - 待校验的原始值
 * @returns 合法设置；非法时 `null`
 */
export function sanitizePickerSettings(input: unknown): PickerSettings | null {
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
 * 校验主题注入（来源可能是快照文件或配置）：任一字段非法则整体丢弃
 * （返回 null，不注入）——快照由本应用 GUI 写入，损坏意味着不该信任。
 * `config` 为 null（GUI 未选主题，走 matugen 传统加载）合法。
 *
 * @param input - 待校验的原始值
 * @returns 合法主题快照；非法时 `null`
 */
export function sanitizeThemeSnapshot(input: unknown): PickerThemeSnapshot | null {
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
 * 校验选择器显示偏好（来源可能是快照文件或配置）：任一字段非法则整体
 * 丢弃（返回 null，不注入）。`iconSize` 钳制到 [16, 128] 并取整。
 * 立即同步组：视图模式/图标大小/隐藏文件/实心图标/跑马灯 +
 * 分类/排序（文件区个性化，随主窗口立即同步，见 docs/选择器同步规则.md）。
 *
 * @param input - 待校验的原始值
 * @returns 合法显示偏好；非法时 `null`
 */
export function sanitizePickerViewPrefs(input: unknown): PickerViewPrefs | null {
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
 * 校验固定项数组（来源可能是 localStorage 快照 / 配置文件，可能被手改/损坏）：
 * 只保留 name/path/isDir 合法且 path 为绝对路径的条目，超长截断。
 *
 * @param input - 待校验的原始值
 * @returns 过滤后的固定项（非法时为空数组）
 */
export function sanitizePinnedDirs(input: unknown): PinnedDirEntry[] {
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
 * 按配置键 + schema 默认值构造显示偏好原始对象（未 sanitize）。
 *
 * @param source - 配置读取器
 * @returns 含 `PickerViewPrefs` 全部 10 个字段的普通对象
 */
function readViewPrefs(source: PickerInjectionSource): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const { field, key } of VIEW_PREF_KEYS) {
    const value = source.get(key);
    out[field] = value === undefined ? defaultFor(key) : value;
  }
  return out;
}

/**
 * 按配置键 + schema 默认值构造选择器设置原始对象（未 sanitize）。
 *
 * @param source - 配置读取器
 * @returns 含 `searchGroupByDir` / `showFullPathTitle` / `locale` 的对象
 */
function readPickerSettings(source: PickerInjectionSource): Record<string, unknown> {
  const read = (key: ConfigKey): unknown => {
    const value = source.get(key);
    return value === undefined ? defaultFor(key) : value;
  };
  return {
    searchGroupByDir: read('settings.searchGroupByDir'),
    showFullPathTitle: read('settings.showFullPathTitle'),
    locale: read('settings.locale'),
  };
}

/**
 * 按配置键 + schema 默认值构造主题注入原始对象（未 sanitize）。
 *
 * @param source - 配置读取器
 * @returns `{ config, darkMode }`（config 缺省为 null）
 */
function readThemeSnapshot(source: PickerInjectionSource): Record<string, unknown> {
  const read = (key: ConfigKey): unknown => {
    const value = source.get(key);
    return value === undefined ? defaultFor(key) : value;
  };
  return { config: read('settings.theme'), darkMode: read('settings.darkMode') };
}

/**
 * 从配置派生选择器注入字段（双读一期的「配置优先」半边）。
 *
 * 判定规则：
 * - `fresh`：两份配置文件都不存在 → 不给任何字段，4 项全部标记 `fallback`
 *   （旧 GUI 还没写过配置，快照仍是唯一数据源）；
 * - 视图/主题/设置：`settingsExists` 为真才从配置派生（缺键回默认值）；
 *   否则标记 `fallback`，避免把「设置尚未迁移」误判成「用户全用默认值」；
 * - 固定项：`sidebar.pinned` 有显式值就用（含显式空数组 = 用户确实没有
 *   固定项）；没有显式值则标记 `fallback`（`state.json` 可能还没写过）。
 *
 * sanitize 失败（正常不会：配置加载/写入都校验过）时同样标记 `fallback`，
 * 让调用方用快照兜底，绝不把半份数据注入选择器。
 *
 * @param snapshot - 配置快照的结构子集（`status` / `settingsExists`）
 * @param source - 配置读取器
 * @returns 配置能提供的字段 + 仍需回落快照的字段列表
 */
export function derivePickerInjection(
  snapshot: PickerInjectionSnapshot,
  source: PickerInjectionSource,
): PickerInjectionDerivation {
  const fields: PickerInjectionFields = {};
  if (snapshot.status === 'fresh') {
    return { fields, fallback: [...ALL_FIELDS] };
  }

  const fallback: PickerInjectionField[] = [];

  // ── 固定项：state 与 settings 分文件，单独判定 ──────────────────────────
  const pinnedRaw = source.get('sidebar.pinned');
  if (pinnedRaw === undefined) {
    fallback.push('pinnedDirs');
  } else {
    fields.pinnedDirs = sanitizePinnedDirs(pinnedRaw);
  }

  // ── 视图 / 主题 / 设置：共用 settings 文件的存在性 ───────────────────────
  if (!snapshot.settingsExists) {
    fallback.push('viewPrefs', 'theme', 'settings');
    return { fields, fallback: orderFallback(fallback) };
  }

  const viewPrefs = sanitizePickerViewPrefs(readViewPrefs(source));
  if (viewPrefs) fields.viewPrefs = viewPrefs;
  else fallback.push('viewPrefs');

  const theme = sanitizeThemeSnapshot(readThemeSnapshot(source));
  if (theme) fields.theme = theme;
  else fallback.push('theme');

  const settings = sanitizePickerSettings(readPickerSettings(source));
  if (settings) fields.settings = settings;
  else fallback.push('settings');

  return { fields, fallback: orderFallback(fallback) };
}

/**
 * 按固定顺序排列 fallback 字段（输出稳定，便于断言与日志）。
 *
 * @param fields - 已标记的字段
 * @returns 按 `ALL_FIELDS` 顺序去重后的列表
 */
function orderFallback(fields: PickerInjectionField[]): PickerInjectionField[] {
  return ALL_FIELDS.filter((field) => fields.includes(field));
}
