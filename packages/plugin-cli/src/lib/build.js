/**
 * 构建编排：源工程 → 可直接安装的 `dist/` 目录。
 *
 * 全成功才提升：先构建到同级临时目录，失败时保留上一份 `dist/`。
 * manifest 的 UI / 后端入口会被改写成产物路径（安装器只认构建产物）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildBackend, copyNativeBackend } from './build-backend.js';
import { buildUi } from './build-ui.js';
import { loadManifest, rewriteManifest, safeRelativeEntry } from './manifest.js';
import { DEFAULT_EXTRA_FILES } from '../config.js';

/**
 * 递归列出目录下的文件（相对路径，正斜杠）。
 *
 * @param {string} dir - 目录。
 * @param {string} [prefix] - 相对前缀。
 * @returns {string[]} 文件相对路径，已排序。
 */
export function listFiles(dir, prefix = '') {
  /** @type {string[]} */
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFiles(path.join(dir, entry.name), rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out.sort();
}

/**
 * 读取 `hoshineko.config.mjs`（不存在时返回空配置）。
 *
 * @param {string} root - 项目根目录。
 * @returns {Promise<{ config: Record<string, any>, path: string | null }>} 配置与路径。
 */
export async function loadConfig(root) {
  const file = path.join(root, 'hoshineko.config.mjs');
  if (!fs.existsSync(file)) return { config: {}, path: null };
  const url = `${pathToFileURL(file).href}?t=${Date.now()}`;
  let mod;
  try {
    mod = await import(url);
  } catch (error) {
    throw new Error(`加载构建配置失败：${file}\n${error.message}`);
  }
  return { config: mod.default ?? {}, path: file };
}

/**
 * 构建插件到 `dist/`。
 *
 * @param {{
 *   root?: string,
 *   out?: string,
 *   log?: (message: string) => void,
 * }} [options] - 项目根目录与产物目录。
 * @returns {Promise<{
 *   root: string,
 *   outDir: string,
 *   manifest: Record<string, any>,
 *   files: string[],
 *   warnings: string[],
 * }>} 构建结果。
 * @throws {Error} manifest / 入口 / 构建错误。
 */
export async function buildPlugin(options = {}) {
  const root = path.resolve(options.root ?? process.cwd());
  const outDir = path.resolve(root, options.out ?? 'dist');
  const log = options.log ?? (() => {});
  const { config } = await loadConfig(root);
  const manifestRel = typeof config.manifest === 'string' ? config.manifest : 'manifest.json';
  const { raw, errors, warnings: manifestWarnings } = loadManifest(root, manifestRel);
  if (errors.length) throw new Error(`manifest 校验失败：\n- ${errors.join('\n- ')}`);

  /** @type {string[]} */
  const warnings = [...manifestWarnings];
  const staging = `${outDir}.tmp-${process.pid}`;
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });

  try {
    // 1) UI：按 view 逐个构建
    const views = raw.contributes?.views ?? [];
    /** @type {Record<string, string>} */
    const uiTargets = {};
    const uiSources = config.ui ?? {};
    for (const view of views) {
      const source = uiSources[view.id] ?? view.entry;
      const target = `ui/${view.id}.js`;
      await buildUi({
        root,
        viewId: view.id,
        source,
        outfile: path.join(staging, target),
        minify: config.minify ?? false,
        sourcemap: config.sourcemap ?? false,
      });
      uiTargets[view.id] = target;
      log(`✓ UI ${view.id} ← ${source}`);
    }
    for (const viewId of Object.keys(uiSources)) {
      if (!views.some((view) => view.id === viewId)) {
        warnings.push(`配置里的 ui.${viewId} 没有对应的 manifest view，已忽略`);
      }
    }

    // 2) 后端
    let backendTarget = null;
    if (raw.backend) {
      const source = config.backend === null ? null : (config.backend ?? raw.backend.entry);
      if (!source) {
        warnings.push('构建配置关闭了后端，安装包将移除 manifest.backend');
      } else if (raw.backend.kind === 'native') {
        const name = path.basename(source);
        backendTarget = `backend/${name}`;
        copyNativeBackend({ root, source, outfile: path.join(staging, backendTarget) });
        log(`✓ 后端（native）← ${source}`);
      } else {
        backendTarget = 'backend/index.mjs';
        await buildBackend({
          root,
          source,
          outfile: path.join(staging, backendTarget),
          minify: config.minify ?? false,
          sourcemap: config.sourcemap ?? false,
        });
        log(`✓ 后端（js）← ${source}`);
      }
    }

    // 3) 额外运行时文件（默认只复制存在的项）
    const extras = config.files ?? DEFAULT_EXTRA_FILES;
    for (const entry of extras) {
      const rel = safeRelativeEntry(entry);
      if (!rel) {
        warnings.push(`files 里的路径非法，已跳过：${entry}`);
        continue;
      }
      const source = path.join(root, rel);
      if (!fs.existsSync(source)) continue;
      fs.cpSync(source, path.join(staging, rel), { recursive: true });
      log(`✓ 复制 ${rel}`);
    }

    // 4) 安装用 manifest
    const manifest = rewriteManifest(raw, { ui: uiTargets, backend: backendTarget });
    fs.mkdirSync(staging, { recursive: true });
    fs.writeFileSync(path.join(staging, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

    // 5) 产物自检：引用的入口必须存在且是文件
    const referenced = [];
    if (manifest.backend) referenced.push(manifest.backend.entry);
    for (const view of manifest.contributes?.views ?? []) referenced.push(view.entry);
    for (const rel of referenced) {
      const file = path.join(staging, rel);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
        throw new Error(`构建产物缺少入口：${rel}`);
      }
    }

    // 6) 原子提升
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.renameSync(staging, outDir);
    return { root, outDir, manifest, files: listFiles(outDir), warnings };
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}
