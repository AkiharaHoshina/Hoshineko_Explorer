/**
 * 源 manifest 读取与轻量校验。
 *
 * 安装/启用时的权威校验在宿主（`electron/plugins/manifest.ts`）；这里只做
 * 构建期的「明显错误」拦截，错误文案尽量与宿主一致。CLI 也会把构建后的
 * manifest 原样交给宿主再校验一次。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 插件 id / 贡献点 id 允许的字符。 */
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** 视图/侧边栏图标名（Material Symbols 子集）。 */
const ICON_RE = /^[a-z0-9_]+$/;

/**
 * 校验相对入口路径：禁止绝对路径、反斜杠与 `..`。
 *
 * @param {unknown} value - manifest 中的路径。
 * @returns {string | null} 规范化后的相对路径；非法返回 null。
 */
export function safeRelativeEntry(value) {
  if (typeof value !== 'string' || !value || value.startsWith('/') || value.includes('\\')) return null;
  const normalized = path.posix.normalize(value);
  if (normalized === '..' || normalized.startsWith('../') || normalized.includes('/../')) return null;
  return normalized;
}

/**
 * 读取并轻量校验源 manifest。
 *
 * @param {string} root - 插件项目根目录。
 * @param {string} [relPath] - 相对 manifest 路径。
 * @returns {{
 *   raw: Record<string, any>,
 *   errors: string[],
 *   warnings: string[],
 * }} 结果；`errors` 非空即不可构建。
 */
export function loadManifest(root, relPath = 'manifest.json') {
  const file = path.join(root, safeRelativeEntry(relPath) ?? 'manifest.json');
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const warnings = [];
  if (!fs.existsSync(file)) {
    return { raw: {}, errors: [`缺少 manifest：${relPath}`], warnings };
  }
  /** @type {Record<string, any>} */
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (error) {
    return { raw: {}, errors: [`manifest 不是合法 JSON：${error.message}`], warnings };
  }

  if (!ID_RE.test(String(raw.id ?? ''))) errors.push('manifest.id 非法');
  for (const key of ['name', 'version', 'apiVersion']) {
    if (typeof raw[key] !== 'string' || !raw[key].trim()) errors.push(`manifest.${key} 缺失`);
  }
  if (raw.engines && raw.engines.hoshineko !== undefined && typeof raw.engines.hoshineko !== 'string') {
    errors.push('manifest.engines.hoshineko 必须是字符串');
  }
  if (!raw.engines?.hoshineko) warnings.push('manifest.engines.hoshineko 缺失：宿主升级时无法拦截不兼容版本');

  if (raw.backend !== undefined) {
    const backend = raw.backend;
    if (!backend || typeof backend !== 'object') errors.push('manifest.backend 必须是对象');
    else {
      if (backend.kind !== 'js' && backend.kind !== 'native') errors.push('manifest.backend.kind 必须是 js|native');
      if (!safeRelativeEntry(backend.entry)) errors.push('manifest.backend.entry 非法（需相对路径且不含 ..）');
    }
  }

  const contributes = raw.contributes;
  if (contributes !== undefined && (typeof contributes !== 'object' || Array.isArray(contributes))) {
    errors.push('manifest.contributes 必须是对象');
  } else if (contributes) {
    const views = Array.isArray(contributes.views) ? contributes.views : [];
    const viewIds = new Set();
    for (const view of views) {
      if (!view || !ID_RE.test(String(view.id ?? ''))) {
        errors.push(`view.id 非法：${JSON.stringify(view?.id)}`);
        continue;
      }
      if (typeof view.title !== 'string' || !view.title.trim()) errors.push(`view ${view.id} 缺少 title`);
      if (!ICON_RE.test(String(view.icon ?? ''))) warnings.push(`view ${view.id} 的 icon 非法，宿主会回退 extension`);
      if (!safeRelativeEntry(view.entry)) errors.push(`view ${view.id} 的 entry 非法`);
      viewIds.add(view.id);
    }
    for (const sidebar of Array.isArray(contributes.sidebar) ? contributes.sidebar : []) {
      if (!viewIds.has(String(sidebar?.view))) errors.push(`sidebar 引用了不存在的视图：${sidebar?.view}`);
      if (!ICON_RE.test(String(sidebar?.icon ?? ''))) warnings.push('sidebar.icon 非法，宿主会回退 extension');
    }
    for (const setting of Array.isArray(contributes.settings) ? contributes.settings : []) {
      if (!ID_RE.test(String(setting?.id ?? ''))) errors.push(`setting.id 非法：${JSON.stringify(setting?.id)}`);
      if (!['boolean', 'string', 'number'].includes(setting?.type)) {
        errors.push(`setting ${setting?.id} 的 type 必须是 boolean|string|number`);
      }
      if (typeof setting?.title !== 'string' || !setting.title.trim()) errors.push(`setting ${setting?.id} 缺少 title`);
    }
  }

  if (!Array.isArray(raw.permissions)) warnings.push('manifest.permissions 缺失，将按空数组处理');
  return { raw, errors, warnings };
}

/**
 * 生成安装用 manifest：把 UI / 后端入口改写成构建产物路径。
 *
 * @param {Record<string, any>} raw - 源 manifest。
 * @param {{
 *   ui: Record<string, string>,
 *   backend?: string | null,
 * }} targets - viewId → 产物相对路径；后端产物路径。
 * @returns {Record<string, any>} 新的 manifest 对象（不改动入参）。
 */
export function rewriteManifest(raw, targets) {
  const out = structuredClone(raw);
  if (out.contributes?.views) {
    for (const view of out.contributes.views) {
      const target = targets.ui[view.id];
      if (target) view.entry = target;
    }
  }
  if (out.backend) {
    if (targets.backend) out.backend.entry = targets.backend;
    else delete out.backend;
  }
  return out;
}
