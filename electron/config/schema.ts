/**
 * 配置键注册表（主进程侧）。
 *
 * 这是「哪些键可以写进配置文件、各自默认值是什么、合法值长什么样」的唯一来源。
 * 渲染层目前仍用自己的 `useLocalStorage` 默认值（迁移分步进行，见
 * `docs/配置存储v0设计.md` §八），两边一旦漂移由 e2e
 * `scripts/e2e/120-config-store.test.cjs` 的「键集合一致性」用例报错。
 *
 * 设计约束：
 * - **不 import `src/`**：`electron/tsconfig.json` 的 `rootDir` 是 `electron/`，
 *   跨目录引用会把前端源码编进 `dist-electron` 并破坏输出布局。因此类型校验
 *   在这里按结构重写，不依赖渲染层类型。
 * - **默认值只在这里定义一次**，且 `CONFIG_DEFAULTS` 深冻结；对外只给深拷贝。
 * - 配置文件里只存「用户显式改过的键」，默认值不落盘（稀疏存储）。
 */

/** 配置文件拆分：设置类进 `config.json`，数据/系统状态进 `state.json` */
export type ConfigPart = 'settings' | 'state';

/** 单键元数据 */
export interface ConfigKeyMeta {
  /** 键缺省时的取值；只读，出口一律深拷贝 */
  default: unknown;
  /** 归属文件：settings → config.json，state → state.json */
  part: ConfigPart;
  /** 校验器：返回错误描述，`null` 表示通过 */
  validate: (value: unknown) => string | null;
}

/** 判断是否为普通对象（排除 null 与数组） */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 布尔校验器 */
function bool(value: unknown): string | null {
  return typeof value === 'boolean' ? null : '必须是布尔值';
}

/** 可空布尔校验器（null = 跟随系统/未选择） */
function nullableBool(value: unknown): string | null {
  return value === null || typeof value === 'boolean' ? null : '必须是布尔值或 null';
}

/** 有限数字校验器（排除 NaN / Infinity，它们是 JSON.stringify 的陷阱） */
function num(value: unknown): string | null {
  return typeof value === 'number' && Number.isFinite(value) ? null : '必须是有限数字';
}

/** 字符串校验器 */
function str(value: unknown): string | null {
  return typeof value === 'string' ? null : '必须是字符串';
}

/** 可空字符串校验器 */
function nullableStr(value: unknown): string | null {
  return value === null || typeof value === 'string' ? null : '必须是字符串或 null';
}

/** 字符串数组校验器 */
function strArray(value: unknown): string | null {
  if (!Array.isArray(value)) return '必须是字符串数组';
  return value.every((v) => typeof v === 'string') ? null : '数组元素必须是字符串';
}

/** 字面量联合校验器 */
function oneOf(allowed: readonly string[]): (value: unknown) => string | null {
  return (value) => (typeof value === 'string' && allowed.includes(value))
    ? null
    : `必须是 ${allowed.join(' / ')} 之一`;
}

/** 对象数组校验：要求每项是普通对象且 `path` 为字符串（固定项/最近文件的共同最小形状） */
function pathItemArray(value: unknown): string | null {
  if (!Array.isArray(value)) return '必须是数组';
  for (const item of value) {
    if (!isPlainObject(item)) return '数组元素必须是对象';
    if (typeof item.path !== 'string') return '数组元素的 path 必须是字符串';
  }
  return null;
}

/** 语言标识：`auto` 或 BCP-47 风格的短标签（不做精确白名单，避免与 i18n 语言表漂移） */
function locale(value: unknown): string | null {
  if (typeof value !== 'string') return '必须是字符串';
  if (value === 'auto') return null;
  return /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(value) ? null : `语言标识非法：${value}`;
}

/** `ThemeConfig` 的合法 `kind`（与 `src/types/theme.ts` 的 `ThemeKind` 对齐） */
const THEME_KINDS = ['preset', 'custom', 'wallpaper', 'matugen'] as const;
/** `ThemeConfig` 里的可选字符串字段 */
const THEME_STRING_FIELDS = ['seed', 'presetId', 'wallpaperPath', 'matugenPath', 'scheme'] as const;

/**
 * `ThemeConfig` 结构校验（null 合法 = 未选择主题）。
 * 只校验形状不校验取值合法性（颜色格式、路径存在性由主题解析层负责）。
 */
function themeConfig(value: unknown): string | null {
  if (value === null) return null;
  if (!isPlainObject(value)) return '必须是对象或 null';
  const kind = value.kind;
  if (typeof kind !== 'string' || !THEME_KINDS.includes(kind as (typeof THEME_KINDS)[number])) {
    return `kind 必须是 ${THEME_KINDS.join(' / ')} 之一`;
  }
  for (const field of THEME_STRING_FIELDS) {
    if (value[field] !== undefined && typeof value[field] !== 'string') return `${field} 必须是字符串`;
  }
  const source = value.wallpaperSource;
  if (source !== undefined && source !== 'auto' && source !== 'pick') {
    return 'wallpaperSource 必须是 auto / pick';
  }
  if (value.contrast !== undefined && (typeof value.contrast !== 'number' || !Number.isFinite(value.contrast))) {
    return 'contrast 必须是有限数字';
  }
  return null;
}

/**
 * 全部 43 个配置键。
 *
 * 键名与默认值以 `docs/配置与主题存储现状.md` §2.2 为契约；`part` 决定落哪个文件。
 * 默认值必须与渲染层 `useLocalStorage` 的实参一致（一致性由 e2e 守护）。
 */
export const CONFIG_KEYS = {
  // ── 数据 / 系统状态（state.json，恢复默认不清） ──────────────────────────

  /** 侧边栏固定项（可拖放排序） */
  'sidebar.pinned': { default: [], part: 'state', validate: pathItemArray },
  /** 侧边栏是否收起到图标轨道 */
  'sidebar.collapsed': { default: false, part: 'state', validate: bool },
  /** 仪表板固定项 */
  'dashboard.pinned': { default: [], part: 'state', validate: pathItemArray },
  /** 仪表板最近访问（IFile 子集，只要求 path） */
  'dashboard.recent': { default: [], part: 'state', validate: pathItemArray },
  /** 系统默认文件管理器标记（机器相关状态，不属于个性化设置） */
  'settings.prevDefaultFileManager': { default: null, part: 'state', validate: nullableStr },

  // ── 视图 / 排序（立即同步组，选择器也读） ────────────────────────────────

  /** 文件区视图模式 */
  'settings.viewMode': { default: 'list', part: 'settings', validate: oneOf(['grid', 'list']) },
  /** 网格图标尺寸（px） */
  'settings.iconSize': { default: 48, part: 'settings', validate: num },
  /** 是否显示隐藏文件 */
  'settings.showHiddenFiles': { default: true, part: 'settings', validate: bool },
  /** 是否使用实心 Material Symbols */
  'settings.filledIcons': { default: false, part: 'settings', validate: bool },
  /** 长文件名跑马灯 */
  'settings.marqueeEnabled': { default: false, part: 'settings', validate: bool },
  /** 排序字段 */
  'settings.sortBy': { default: 'name', part: 'settings', validate: oneOf(['name', 'size', 'date']) },
  /** 排序方向 */
  'settings.sortOrder': { default: 'asc', part: 'settings', validate: oneOf(['asc', 'desc']) },
  /** 是否按语义分组显示 */
  'settings.groupingEnabled': { default: true, part: 'settings', validate: bool },
  /** 排序控件组是否折叠 */
  'settings.sortControlsCollapsed': { default: false, part: 'settings', validate: bool },
  /** 排序控件组是否按窗口宽度自动收缩 */
  'settings.sortControlsAutoCollapse': { default: false, part: 'settings', validate: bool },

  // ── 搜索 / 语言（变更即同步组） ──────────────────────────────────────────

  /** 搜索结果是否按目录分组 */
  'settings.searchGroupByDir': { default: true, part: 'settings', validate: bool },
  /** 窗口标题是否显示完整路径 */
  'settings.showFullPathTitle': { default: false, part: 'settings', validate: bool },
  /** 界面语言；`auto` = 跟随系统 */
  'settings.locale': { default: 'auto', part: 'settings', validate: locale },

  // ── 主题 ─────────────────────────────────────────────────────────────────

  /** 主题配置；null = 未选择（回落传统 matugen 加载） */
  'settings.theme': { default: null, part: 'settings', validate: themeConfig },
  /** 明暗；null = 跟随系统 */
  'settings.darkMode': { default: null, part: 'settings', validate: nullableBool },

  // ── 导航 / 行为 ──────────────────────────────────────────────────────────

  /** 顶栏返回按钮集合 */
  'settings.backButtons': { default: ['up'], part: 'settings', validate: oneOfArray(['up', 'undo']) },
  /** 每个标签页的返回历史上限（仅内存生效，落盘作下次默认） */
  'settings.backHistoryLimit': { default: 10, part: 'settings', validate: num },
  /** 是否在属性面板统计目录占用 */
  'settings.calculateDirSize': { default: true, part: 'settings', validate: bool },
  /** 拖拽文件到另一窗口/目录时的动作 */
  'settings.dragFileAction': { default: 'ask', part: 'settings', validate: oneOf(['ask', 'copy', 'move']) },
  /** 是否显示右侧预览面板 */
  'settings.filePreview': { default: false, part: 'settings', validate: bool },
  /** 新标签页起始路径 */
  'settings.newTabPath': { default: '/', part: 'settings', validate: str },

  // ── 对象面板 ─────────────────────────────────────────────────────────────

  /** 磁盘占用告警阈值（%） */
  'settings.objectAlertDiskPct': { default: 90, part: 'settings', validate: num },
  /** 温度告警阈值（°C） */
  'settings.objectAlertTempC': { default: 85, part: 'settings', validate: num },
  /** 对象分类排序（分类 id 列表） */
  'settings.objectClassOrder': { default: [], part: 'settings', validate: strArray },

  // ── 预览 / 外观 ──────────────────────────────────────────────────────────

  /** 预览面板是否折叠 */
  'settings.previewCollapsed': { default: false, part: 'settings', validate: bool },
  /** 预览面板宽度（占内容区百分比） */
  'settings.previewWidth': { default: 35, part: 'settings', validate: num },
  /** 骄傲主题强调色（null = 关闭） */
  'settings.prideAccent': { default: null, part: 'settings', validate: nullableStr },
  /** 侧边栏滚轮灵敏度 */
  'settings.sidebarWheelSensitivity': { default: 100, part: 'settings', validate: num },
  /** Sparkline 统计窗口（秒） */
  'settings.sparklineWindowSeconds': { default: 60, part: 'settings', validate: num },
  /** 标题栏显示策略；null = 自动 */
  'settings.titleBar': { default: null, part: 'settings', validate: nullableBool },
  /** 界面缩放（%） */
  'settings.uiScale': { default: 100, part: 'settings', validate: num },

  // ── 搜索默认值 ───────────────────────────────────────────────────────────

  /** 搜索默认结果上限（**原始输入字符串**，空/非法 = 无限制） */
  'settings.searchLimit': { default: '200', part: 'settings', validate: str },
  /** 最近搜索条数 */
  'settings.searchRecentCount': { default: 5, part: 'settings', validate: num },
  /** 搜索默认超时秒数（**原始输入字符串**，空/非法 = 不限时） */
  'settings.searchTimeout': { default: '30', part: 'settings', validate: str },

  // ── 主页 / Places 可见性 ─────────────────────────────────────────────────

  /** 是否显示仪表板 */
  'settings.showDashboard': { default: true, part: 'settings', validate: bool },
  /** 是否在侧边栏显示 home 占用 */
  'settings.showHomeStorageUsage': { default: false, part: 'settings', validate: bool },
  /** 是否显示对象（硬件）面板 */
  'settings.showObjects': { default: true, part: 'settings', validate: bool },
  /** 是否显示「终端」Places */
  'settings.showTerminalPlace': { default: true, part: 'settings', validate: bool },
} as const satisfies Record<string, ConfigKeyMeta>;

/** 配置键名联合类型（由 `CONFIG_KEYS` 的键推导） */
export type ConfigKey = keyof typeof CONFIG_KEYS;

/**
 * 字面量数组校验器（用于 `string[]` 型的枚举集合，如 `backButtons`）。
 *
 * @param allowed - 允许的字符串取值
 * @returns 校验函数
 */
function oneOfArray(allowed: readonly string[]): (value: unknown) => string | null {
  return (value) => {
    if (!Array.isArray(value)) return '必须是数组';
    for (const item of value) {
      if (typeof item !== 'string' || !allowed.includes(item)) {
        return `数组元素必须是 ${allowed.join(' / ')} 之一`;
      }
    }
    return null;
  };
}

/**
 * 判断字符串是否为已知配置键。
 *
 * @param key - 待判断的键名
 * @returns 是否为注册表里的键
 */

/**
 * 插件配置键（v5.x 插件 v1）：`plugins.<pluginId>.<settingId>`。
 *
 * 插件设置由 manifest 声明，键集合是动态的，无法进静态 `CONFIG_KEYS`；
 * 这里只做**形状**校验，具体键是否属于该插件由主进程插件管理器按
 * `plugins.<id>.` 前缀再校验。值必须是可 JSON 序列化的标量/数组/对象。
 */
export function isPluginConfigKey(key: string): boolean {
  if (!key.startsWith('plugins.')) return false;
  const rest = key.slice('plugins.'.length);
  if (!rest || rest.includes(' ') || rest.includes('\0')) return false;
  // 至少两段：<pluginId>.<settingId>；pluginId 允许点（com.example.x）
  const dot = rest.lastIndexOf('.');
  return dot > 0 && dot < rest.length - 1;
}

/** 是否为可写入配置的键（静态 43 键或插件动态键） */
export function isAllowedConfigKey(key: string): boolean {
  return isConfigKey(key) || isPluginConfigKey(key);
}

/** 插件配置值的通用 JSON 校验（拒绝函数/undefined/循环引用等） */
export function validatePluginValue(value: unknown): string | null {
  if (value === null) return null;
  const t = typeof value;
  if (t === 'string' || t === 'boolean') return null;
  if (t === 'number') return Number.isFinite(value as number) ? null : '必须是有限数字';
  if (t !== 'object') return '插件配置值必须是 JSON 标量/数组/对象';
  try {
    JSON.stringify(value);
    return null;
  } catch {
    return '插件配置值必须可 JSON 序列化';
  }
}

/** 键归属的配置文件；插件键统一进 settings（恢复默认不会碰它们） */
export function configPartOf(key: string): ConfigPart {
  if (isPluginConfigKey(key)) return 'settings';
  return CONFIG_KEYS[key as ConfigKey].part;
}

/** 按键类型校验值 */
export function validateAllowedValue(key: string, value: unknown): string | null {
  return isPluginConfigKey(key) ? validatePluginValue(value) : validateValue(key, value);
}

export function isConfigKey(key: string): key is ConfigKey {
  return Object.prototype.hasOwnProperty.call(CONFIG_KEYS, key);
}

/**
 * 校验一个键的取值。
 *
 * @param key - 配置键（未知键返回错误描述，不抛）
 * @param value - 待校验的值
 * @returns 错误描述；`null` 表示通过
 */
export function validateValue(key: string, value: unknown): string | null {
  if (!isConfigKey(key)) return `未知配置键：${key}`;
  return CONFIG_KEYS[key].validate(value);
}

/**
 * 全部键的默认值（深冻结）。
 *
 * 注意：这只用于「缺省时的取值」，**绝不**在加载/迁移时写进配置文件——
 * 「键不存在 = 用户从未修改过」的语义（语言跟随系统靠它区分）依赖稀疏存储。
 */
export const CONFIG_DEFAULTS: Readonly<Record<ConfigKey, unknown>> = (() => {
  const out: Record<string, unknown> = {};
  for (const [key, meta] of Object.entries(CONFIG_KEYS)) out[key] = meta.default;
  return deepFreeze(out) as Readonly<Record<ConfigKey, unknown>>;
})();

/**
 * 取某个键的默认值副本。
 *
 * @param key - 配置键
 * @returns 深拷贝后的默认值（调用方可以随意修改）
 */
export function defaultFor(key: ConfigKey): unknown {
  return structuredClone(CONFIG_DEFAULTS[key]);
}

/**
 * 递归冻结对象/数组（默认值表防篡改）。
 *
 * @param value - 待冻结的值
 * @returns 同一引用（已冻结）
 */
function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
