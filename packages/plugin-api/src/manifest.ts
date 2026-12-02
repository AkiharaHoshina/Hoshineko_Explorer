/**
 * 插件 manifest 的公开类型（P0-A）。
 *
 * 与 `electron/plugins/manifest.ts` 的校验结果一一对应；宿主侧应使用
 * `satisfies` / 类型断言与之对齐，避免两边各写一份后漂移。
 * JSON Schema 见 `contracts/manifest.schema.json`。
 */

/** 插件 id 规则：字母数字开头，允许 `. _ -`，1–64 字符。 */
export const PLUGIN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** 贡献点子项 id 规则（视图/命令/设置）。 */
export const PLUGIN_ITEM_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** 图标名规则：Material Symbols 连字名；是否在子集内由宿主安装期校验。 */
export const PLUGIN_ICON_PATTERN = /^[a-z0-9_]+$/;

/** 后端类型：`js` 由宿主 Node 运行；`native` 直接 spawn。 */
export type PluginBackendKind = 'js' | 'native';

/** 插件设置项（`contributes.settings`）。 */
export interface PluginSettingContribution {
  /** 设置项 id；配置键为 `plugins.<pluginId>.<id>`。 */
  id: string;
  /** 控件类型。 */
  type: 'boolean' | 'string' | 'number';
  /** 缺省值；也是宿主配置快照里的默认。 */
  default: boolean | string | number;
  /** 设置页展示标题。 */
  title: string;
  /** 可选说明。 */
  description?: string;
}

/** 插件视图（`contributes.views`）。 */
export interface PluginViewContribution {
  /** 视图 id；URL 为 `plugin://<pluginId>/<id>`。 */
  id: string;
  /** 标签页/侧边栏标题。 */
  title: string;
  /** Material Symbols 连字名。 */
  icon: string;
  /** 相对插件根的 ESM 入口。 */
  entry: string;
}

/** 插件命令（`contributes.commands`）。 */
export interface PluginCommandContribution {
  /** 命令 id。 */
  id: string;
  /** 展示标题。 */
  title: string;
  /** 可选图标。 */
  icon?: string;
}

/** 侧边栏入口（`contributes.sidebar`）。 */
export interface PluginSidebarContribution {
  /** 引用 `contributes.views` 中已存在的视图 id。 */
  view: string;
  /** 侧边栏标题。 */
  title: string;
  /** 图标。 */
  icon: string;
  /** 排序权重；越大越靠后。 */
  order?: number;
}

/** 插件后端声明。 */
export interface PluginBackendContribution {
  /** 运行方式。 */
  kind: PluginBackendKind;
  /** 相对插件根的入口；禁止绝对路径/反斜杠/`..`。 */
  entry: string;
  /** 崩溃后是否自动重启；缺省 true。 */
  autoRestart?: boolean;
}

/** 贡献点集合（四类）。 */
export interface PluginContributions {
  /** 可打开的插件视图。 */
  views: PluginViewContribution[];
  /** 命令贡献。 */
  commands: PluginCommandContribution[];
  /** 侧边栏入口。 */
  sidebar: PluginSidebarContribution[];
  /** 设置项。 */
  settings: PluginSettingContribution[];
}

/** 校验后的插件 manifest（未知字段已被宿主丢弃）。 */
export interface PluginManifest {
  /** 全局唯一 id。 */
  id: string;
  /** 展示名。 */
  name: string;
  /** 插件自身版本（semver）。 */
  version: string;
  /** 所需宿主插件 API 范围（semver range）。 */
  apiVersion: string;
  /** 宿主应用版本要求（可选）。 */
  engines?: { hoshineko?: string };
  /** 后端声明；UI-only 插件可省略。 */
  backend?: PluginBackendContribution;
  /** 四类贡献点。 */
  contributes: PluginContributions;
  /** 权限声明（fs.read 等）。 */
  permissions: string[];
}

/** manifest 解析结果。 */
export type ManifestResult =
  | { ok: true; manifest: PluginManifest }
  | { ok: false; error: string };
