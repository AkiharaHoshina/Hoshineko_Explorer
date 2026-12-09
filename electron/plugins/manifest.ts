/**
 * 插件 manifest 的类型与校验（主进程侧唯一来源）。
 *
 * manifest 是插件目录里的 `manifest.json`，安装/扫描时校验；渲染层通过
 * IPC 拿到的是**校验并裁剪后**的副本，未知字段一律丢弃。
 *
 * 设计文档：`docs/插件体系可行性报告.md` §三。
 */
import * as path from 'node:path';
import { KNOWN_ICONS } from './iconAllowlist';

/** 插件设置项（`contributes.settings`） */
export interface PluginSettingContribution {
  id: string;
  /** 控件类型；v1 支持 boolean / string / number */
  type: 'boolean' | 'string' | 'number';
  default: boolean | string | number;
  title: string;
  /** 可选说明 */
  description?: string;
}

/** 插件视图（`contributes.views`） */
export interface PluginViewContribution {
  id: string;
  title: string;
  icon: string;
  /** 相对插件根目录的 ESM 入口（`ui/index.js`） */
  entry: string;
}

/** 插件命令（`contributes.commands`） */
export interface PluginCommandContribution {
  id: string;
  title: string;
  icon?: string;
}

/** 侧边栏入口（`contributes.sidebar`） */
export interface PluginSidebarContribution {
  view: string;
  title: string;
  icon: string;
  order?: number;
}

/** 插件后端声明 */
export interface PluginBackendContribution {
  kind: 'js' | 'native';
  entry: string;
  autoRestart?: boolean;
}

/** 校验后的 manifest */
export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  apiVersion: string;
  engines?: { hoshineko?: string };
  backend?: PluginBackendContribution;
  contributes: {
    views: PluginViewContribution[];
    commands: PluginCommandContribution[];
    sidebar: PluginSidebarContribution[];
    settings: PluginSettingContribution[];
  };
  permissions: string[];
  /** manifest 是否显式提供 permissions 字段（legacy 兼容策略用） */
  permissionsDeclared?: boolean;
}

/** 校验结果 */
export type ManifestResult =
  | { ok: true; manifest: PluginManifest }
  | { ok: false; error: string };

/** 插件 id：字母数字开头，允许 `. _ -`，1–64 字符 */
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** 子项 id（视图/设置/命令） */
const ITEM_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** 图标名：Material Symbols 连字名（子集校验留给 `icons:subset` 流程） */
const ICON_RE = /^[a-z0-9_]+$/;
/** 相对入口：禁止绝对路径与 `..` 段 */
function safeRelativeEntry(value: string): string | null {
  if (!value || value.startsWith('/') || value.includes('\\')) return null;
  const normalized = path.posix.normalize(value);
  if (normalized.startsWith('../') || normalized === '..' || normalized.includes('/../')) return null;
  return normalized;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function asItems(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/**
 * 校验 manifest 原始 JSON。
 *
 * 任何结构性问题返回 `{ ok: false }`；数组里的坏条目直接丢弃（不影响
 * 其余合法贡献点），与配置的逐键容错策略一致。
 */
export function parsePluginManifest(raw: unknown): ManifestResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'manifest 必须是对象' };
  const m = raw as Record<string, unknown>;
  const id = asString(m.id);
  const name = asString(m.name);
  const version = asString(m.version);
  const apiVersion = asString(m.apiVersion);
  if (!id || !ID_RE.test(id)) return { ok: false, error: 'manifest.id 非法' };
  if (!name) return { ok: false, error: 'manifest.name 缺失' };
  if (!version) return { ok: false, error: 'manifest.version 缺失' };
  if (!apiVersion) return { ok: false, error: 'manifest.apiVersion 缺失' };

  const backendRaw = m.backend;
  let backend: PluginBackendContribution | undefined;
  if (backendRaw && typeof backendRaw === 'object' && !Array.isArray(backendRaw)) {
    const b = backendRaw as Record<string, unknown>;
    const entry = typeof b.entry === 'string' ? safeRelativeEntry(b.entry) : null;
    if ((b.kind === 'js' || b.kind === 'native') && entry) {
      backend = { kind: b.kind, entry, autoRestart: b.autoRestart !== false };
    } else if (b.kind !== undefined) {
      return { ok: false, error: 'manifest.backend 仅支持 kind=js|native 且 entry 合法' };
    }
  }

  const contributesRaw = (m.contributes && typeof m.contributes === 'object' && !Array.isArray(m.contributes))
    ? m.contributes as Record<string, unknown>
    : {};

  const views: PluginViewContribution[] = [];
  for (const item of asItems(contributesRaw.views)) {
    if (!item || typeof item !== 'object') continue;
    const v = item as Record<string, unknown>;
    const vid = asString(v.id);
    const title = asString(v.title);
    const icon = asString(v.icon);
    const entry = typeof v.entry === 'string' ? safeRelativeEntry(v.entry) : null;
    if (!vid || !ITEM_ID_RE.test(vid) || !title || !entry) continue;
    views.push({ id: vid, title, icon: icon && ICON_RE.test(icon) ? icon : 'extension', entry });
  }

  const commands: PluginCommandContribution[] = [];
  for (const item of asItems(contributesRaw.commands)) {
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    const cid = asString(c.id);
    const title = asString(c.title);
    if (!cid || !ITEM_ID_RE.test(cid) || !title) continue;
    commands.push({ id: cid, title, icon: asString(c.icon) ?? undefined });
  }

  const sidebar: PluginSidebarContribution[] = [];
  for (const item of asItems(contributesRaw.sidebar)) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    const view = asString(s.view);
    const title = asString(s.title);
    if (!view || !views.some((v) => v.id === view) || !title) continue;
    const icon = asString(s.icon);
    const order = typeof s.order === 'number' && Number.isFinite(s.order) ? s.order : 100;
    sidebar.push({ view, title, icon: icon && ICON_RE.test(icon) ? icon : 'extension', order });
  }
  sidebar.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));

  const settings: PluginSettingContribution[] = [];
  for (const item of asItems(contributesRaw.settings)) {
    if (!item || typeof item !== 'object') continue;
    const st = item as Record<string, unknown>;
    const sid = asString(st.id);
    const title = asString(st.title);
    const type = st.type;
    if (!sid || !ITEM_ID_RE.test(sid) || !title) continue;
    if (type !== 'boolean' && type !== 'string' && type !== 'number') continue;
    const def = st.default;
    const defaultOk = type === 'boolean' ? typeof def === 'boolean'
      : type === 'number' ? (typeof def === 'number' && Number.isFinite(def))
        : typeof def === 'string';
    if (!defaultOk) continue;
    settings.push({ id: sid, type, default: def as string | number | boolean, title, description: asString(st.description) ?? undefined });
  }

  const permissions = Array.isArray(m.permissions)
    ? m.permissions.filter((p): p is string => typeof p === 'string').slice(0, 64)
    : [];

  const enginesRaw = m.engines;
  const engines = enginesRaw && typeof enginesRaw === 'object' && !Array.isArray(enginesRaw)
    ? { hoshineko: asString((enginesRaw as Record<string, unknown>).hoshineko) ?? undefined }
    : undefined;

  return {
    ok: true,
    manifest: {
      id, name, version, apiVersion,
      ...(engines ? { engines } : {}),
      ...(backend ? { backend } : {}),
      contributes: { views, commands, sidebar, settings },
      permissions,
      permissionsDeclared: m.permissions !== undefined,
    },
  };
}

/**
 * 安装期严格校验（P0-C）：坏贡献点**不再静默丢弃**。
 *
 * `parsePluginManifest` 为了让目录扫描/旧插件继续可用，会丢弃数组里的坏条目；
 * 安装（目录或 zip）则要求整份 manifest 结构完整：贡献点 id 唯一、图标/入口格式合法、
 * 侧边栏引用的视图存在。返回空数组表示通过，否则是面向用户的错误列表。
 *
 * @param raw - 原始 manifest JSON（未裁剪）。
 * @returns 错误列表（可能为空）。
 */
export function validateManifestStrict(raw: unknown): string[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['manifest 必须是对象'];
  const errors: string[] = [];
  const m = raw as Record<string, unknown>;

  // 基础字段仍由 parsePluginManifest 校验；这里再报一次便于定位
  for (const key of ['id', 'name', 'version', 'apiVersion'] as const) {
    if (!asString(m[key])) errors.push(`manifest.${key} 缺失或不是非空字符串`);
  }

  const backendRaw = m.backend;
  if (backendRaw !== undefined) {
    if (!backendRaw || typeof backendRaw !== 'object' || Array.isArray(backendRaw)) {
      errors.push('manifest.backend 必须是对象');
    } else {
      const b = backendRaw as Record<string, unknown>;
      if (b.kind !== 'js' && b.kind !== 'native') errors.push('manifest.backend.kind 只支持 js / native');
      if (typeof b.entry !== 'string' || !safeRelativeEntry(b.entry)) {
        errors.push('manifest.backend.entry 必须是插件目录内的相对路径');
      }
      if (b.autoRestart !== undefined && typeof b.autoRestart !== 'boolean') {
        errors.push('manifest.backend.autoRestart 必须是布尔值');
      }
    }
  }

  const supportsRaw = m.contributes;
  if (supportsRaw !== undefined && (!supportsRaw || typeof supportsRaw !== 'object' || Array.isArray(supportsRaw))) {
    return [...errors, 'manifest.contributes 必须是对象'];
  }
  const c = (supportsRaw ?? {}) as Record<string, unknown>;

  /** 读取数组字段；不是数组时记一条错误并返回空数组 */
  const readArray = (key: string): unknown[] => {
    const value = c[key];
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
      errors.push(`contributes.${key} 必须是数组`);
      return [];
    }
    return value;
  };

  const views = readArray('views');
  const viewIds: string[] = [];
  views.forEach((item, index) => {
    const where = `contributes.views[${index}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`${where} 必须是对象`);
      return;
    }
    const v = item as Record<string, unknown>;
    const id = asString(v.id);
    if (!id || !ITEM_ID_RE.test(id)) errors.push(`${where}.id 非法`);
    else {
      if (viewIds.includes(id)) errors.push(`${where}.id 重复：${id}`);
      viewIds.push(id);
    }
    if (!asString(v.title)) errors.push(`${where}.title 缺失`);
    if (typeof v.entry !== 'string' || !safeRelativeEntry(v.entry)) {
      errors.push(`${where}.entry 必须是插件目录内的相对路径`);
    }
    if (v.icon !== undefined && (typeof v.icon !== 'string' || !ICON_RE.test(v.icon))) {
      errors.push(`${where}.icon 不是合法图标名`);
    }
  });

  const commands = readArray('commands');
  const commandIds: string[] = [];
  commands.forEach((item, index) => {
    const where = `contributes.commands[${index}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`${where} 必须是对象`);
      return;
    }
    const cmd = item as Record<string, unknown>;
    const id = asString(cmd.id);
    if (!id || !ITEM_ID_RE.test(id)) errors.push(`${where}.id 非法`);
    else {
      if (commandIds.includes(id)) errors.push(`${where}.id 重复：${id}`);
      commandIds.push(id);
    }
    if (!asString(cmd.title)) errors.push(`${where}.title 缺失`);
    if (cmd.icon !== undefined && (typeof cmd.icon !== 'string' || !ICON_RE.test(cmd.icon))) {
      errors.push(`${where}.icon 不是合法图标名`);
    }
  });

  const sidebar = readArray('sidebar');
  sidebar.forEach((item, index) => {
    const where = `contributes.sidebar[${index}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`${where} 必须是对象`);
      return;
    }
    const s = item as Record<string, unknown>;
    const view = asString(s.view);
    if (!view || !viewIds.includes(view)) errors.push(`${where}.view 必须引用已声明的视图`);
    if (!asString(s.title)) errors.push(`${where}.title 缺失`);
    if (s.icon !== undefined && (typeof s.icon !== 'string' || !ICON_RE.test(s.icon))) {
      errors.push(`${where}.icon 不是合法图标名`);
    }
    if (s.order !== undefined && (typeof s.order !== 'number' || !Number.isFinite(s.order))) {
      errors.push(`${where}.order 必须是有限数字`);
    }
  });

  const settings = readArray('settings');
  const settingIds: string[] = [];
  settings.forEach((item, index) => {
    const where = `contributes.settings[${index}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`${where} 必须是对象`);
      return;
    }
    const st = item as Record<string, unknown>;
    const id = asString(st.id);
    if (!id || !ITEM_ID_RE.test(id)) errors.push(`${where}.id 非法`);
    else {
      if (settingIds.includes(id)) errors.push(`${where}.id 重复：${id}`);
      settingIds.push(id);
    }
    if (!asString(st.title)) errors.push(`${where}.title 缺失`);
    const type = st.type;
    if (type !== 'boolean' && type !== 'string' && type !== 'number') {
      errors.push(`${where}.type 只支持 boolean / string / number`);
      return;
    }
    const def = st.default;
    const defaultOk = type === 'boolean' ? typeof def === 'boolean'
      : type === 'number' ? (typeof def === 'number' && Number.isFinite(def))
        : typeof def === 'string';
    if (!defaultOk) errors.push(`${where}.default 与 type 不匹配`);
    if (st.description !== undefined && typeof st.description !== 'string') {
      errors.push(`${where}.description 必须是字符串`);
    }
  });

  if (m.permissions !== undefined) {
    if (!Array.isArray(m.permissions)) {
      errors.push('manifest.permissions 必须是数组');
    } else if (m.permissions.length > 64) {
      // parser 会截断到 64 条；安装期必须拒绝，不能静默裁剪
      errors.push('manifest.permissions 最多 64 项');
    } else {
      const seen = new Set<string>();
      for (const [index, permission] of m.permissions.entries()) {
        if (typeof permission !== 'string' || !permission.trim()) {
          errors.push(`manifest.permissions[${index}] 必须是非空字符串`);
          continue;
        }
        if (seen.has(permission)) errors.push(`manifest.permissions 重复：${permission}`);
        seen.add(permission);
      }
    }
  }

  if (m.engines !== undefined) {
    if (!m.engines || typeof m.engines !== 'object' || Array.isArray(m.engines)) {
      errors.push('manifest.engines 必须是对象');
    } else {
      const engines = m.engines as Record<string, unknown>;
      if (engines.hoshineko !== undefined && !asString(engines.hoshineko)) {
        errors.push('manifest.engines.hoshineko 必须是非空字符串');
      }
    }
  }

  return errors;
}

/** 当前已纳入审计/实现的权限名；`config.read:` / `config.write:` 为命名空间写法 */
const KNOWN_PERMISSION_PREFIXES = ['config.read:', 'config.write:'];
/** 精确匹配的已知权限 */
const KNOWN_PERMISSIONS = new Set(['fs.read', 'fs.watch', 'notifications', 'clipboard.read', 'clipboard.write', 'network']);

/**
 * 收集不在已知权限表里的声明（安装提示用；权限目前仍属审计约定）。
 *
 * @param manifest - 已校验的 manifest。
 * @returns 未知权限名。
 */
export function unknownManifestPermissions(manifest: PluginManifest): string[] {
  return manifest.permissions.filter((permission) => {
    if (KNOWN_PERMISSIONS.has(permission)) return false;
    return !KNOWN_PERMISSION_PREFIXES.some((prefix) => permission.startsWith(prefix) && permission.length > prefix.length);
  });
}

/**
 * 收集 manifest 里不在宿主图标子集候选表中的图标名（安装提示用）。
 *
 * @param manifest - 已校验的 manifest。
 * @returns 去重后的未知图标名。
 */
export function unknownManifestIcons(manifest: PluginManifest): string[] {
  const names = new Set<string>();
  for (const view of manifest.contributes.views) names.add(view.icon);
  for (const item of manifest.contributes.sidebar) names.add(item.icon);
  for (const command of manifest.contributes.commands) {
    if (command.icon) names.add(command.icon);
  }
  return [...names].filter((name) => !KNOWN_ICONS.has(name));
}
