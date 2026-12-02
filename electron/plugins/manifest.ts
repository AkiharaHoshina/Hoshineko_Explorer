/**
 * 插件 manifest 的类型与校验（主进程侧唯一来源）。
 *
 * manifest 是插件目录里的 `manifest.json`，安装/扫描时校验；渲染层通过
 * IPC 拿到的是**校验并裁剪后**的副本，未知字段一律丢弃。
 *
 * 设计文档：`docs/插件体系可行性报告.md` §三。
 */
import * as path from 'node:path';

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
    },
  };
}
