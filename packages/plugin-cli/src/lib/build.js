/**
 * 构建编排：源工程 → 可直接安装的 `dist/` 目录。
 *
 * 安全约束：
 * - 输出目录不能是项目根/祖先；覆盖已存在目录时，要求目录为空或带本 CLI 的 marker，
 *   否则拒绝（避免 `--out .` 之类误操作删掉工程）。
 * - 先构建到同文件系统的唯一临时目录；成功后把旧产物改名为备份、换上新产物，
 *   失败时回滚（不是 POSIX 意义上的绝对原子，但不会在编译失败时丢旧产物）。
 * - 产物里不允许符号链接/特殊文件；额外复制项不能覆盖生成的 `ui/`、`backend/`、`manifest.json`。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildBackend, copyNativeBackend } from './build-backend.js';
import { buildUi } from './build-ui.js';
import { loadManifest, rewriteManifest, safeRelativeEntry } from './manifest.js';
import { DEFAULT_EXTRA_FILES } from '../config.js';

/** 产物目录 marker：只有带它的目录才允许被 build 覆盖。 */
export const BUILD_MARKER = '.hoshineko-build.json';
/** CLI 标识（写进 marker）。 */
const TOOL_ID = '@hoshineko/plugin-cli';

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
 * 校验输出目录：不能是项目根或祖先目录。
 *
 * @param {string} root - 项目根目录。
 * @param {string} outDir - 已 resolve 的输出目录。
 * @throws {Error} 输出目录危险。
 */
function assertSafeOutDir(root, outDir) {
  if (outDir === root) throw new Error(`拒绝把输出目录设为项目根：${outDir}`);
  const rel = path.relative(outDir, root);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    throw new Error(`拒绝把输出目录设为项目根/祖先目录：${outDir}`);
  }
}

/**
 * 判断现有输出目录是否可覆盖（空目录或带本 CLI marker）。
 *
 * @param {string} outDir - 输出目录。
 * @returns {boolean} 是否可覆盖。
 */
function canOverwrite(outDir) {
  let stat;
  try {
    stat = fs.lstatSync(outDir);
  } catch (error) {
    // 只有「不存在」可以创建；ENOTDIR 等异常不能当成可覆盖，
    // 否则 --out 指向普通文件时会被 rename/删除后替换成目录。
    return error?.code === 'ENOENT';
  }
  if (!stat.isDirectory()) return false;
  let entries;
  try {
    entries = fs.readdirSync(outDir);
  } catch {
    return false;
  }
  if (entries.length === 0) return true;
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(outDir, BUILD_MARKER), 'utf-8'));
    return marker?.tool === TOOL_ID;
  } catch {
    return false;
  }
}

/**
 * 检查目录树里没有符号链接/特殊文件（宿主安装器会拒绝链接）。
 *
 * @param {string} dir - 目录。
 * @throws {Error} 发现链接或特殊文件。
 */
function assertNoLinks(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    const stat = fs.lstatSync(abs);
    if (stat.isSymbolicLink()) throw new Error(`产物包含符号链接（宿主会拒绝安装）：${abs}`);
    if (stat.isDirectory()) {
      assertNoLinks(abs);
      continue;
    }
    if (!stat.isFile()) throw new Error(`产物包含特殊文件：${abs}`);
  }
}

/**
 * 额外复制项是否与生成文件冲突。
 *
 * @param {string} rel - 额外项的相对路径。
 * @returns {boolean} 是否冲突。
 */
function conflictsWithGenerated(rel) {
  return ['manifest.json', 'ui', 'backend', BUILD_MARKER].some(
    (generated) => rel === generated || rel.startsWith(`${generated}/`) || generated.startsWith(`${rel}/`),
  );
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
  assertSafeOutDir(root, outDir);
  if (!canOverwrite(outDir)) {
    throw new Error(
      `输出目录非空且不是 ${TOOL_ID} 的产物，拒绝覆盖：${outDir}\n`
      + `（清空该目录或换 --out；不会删除无法识别的目录）`,
    );
  }

  const { config } = await loadConfig(root);
  const manifestRel = typeof config.manifest === 'string' ? config.manifest : 'manifest.json';
  const { raw, errors, warnings: manifestWarnings } = loadManifest(root, manifestRel);
  if (errors.length) throw new Error(`manifest 校验失败：\n- ${errors.join('\n- ')}`);

  /** @type {string[]} */
  const warnings = [...manifestWarnings];
  const staging = fs.mkdtempSync(path.join(path.dirname(outDir), `${path.basename(outDir)}.tmp-`));

  try {
    // 1) UI：按 view 逐个构建（每个 view 一个目录 + 共享 chunk）
    const views = raw.contributes?.views ?? [];
    /** @type {Record<string, string>} */
    const uiTargets = {};
    const uiSources = config.ui ?? {};
    for (const view of views) {
      const source = uiSources[view.id] ?? view.entry;
      const targetDir = path.join(staging, 'ui', view.id);
      const entry = await buildUi({
        root,
        viewId: view.id,
        source,
        outDir: targetDir,
        minify: config.minify ?? false,
        sourcemap: config.sourcemap ?? false,
      });
      uiTargets[view.id] = `ui/${view.id}/${entry}`;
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
      if (conflictsWithGenerated(rel)) {
        throw new Error(`files 里的 ${rel} 会覆盖生成的 manifest/ui/backend，请改名`);
      }
      const source = path.join(root, rel);
      if (!fs.existsSync(source)) continue;
      fs.cpSync(source, path.join(staging, rel), { recursive: true, dereference: false });
      log(`✓ 复制 ${rel}`);
    }

    // 4) 安装用 manifest
    const manifest = rewriteManifest(raw, { ui: uiTargets, backend: backendTarget });
    fs.writeFileSync(path.join(staging, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    fs.writeFileSync(
      path.join(staging, BUILD_MARKER),
      `${JSON.stringify({ tool: TOOL_ID, pluginId: manifest.id, version: manifest.version }, null, 2)}\n`,
    );

    // 5) 产物自检：入口存在、没有链接/特殊文件
    const referenced = [];
    if (manifest.backend) referenced.push(manifest.backend.entry);
    for (const view of manifest.contributes?.views ?? []) referenced.push(view.entry);
    for (const rel of referenced) {
      const file = path.join(staging, rel);
      if (!fs.existsSync(file) || !fs.lstatSync(file).isFile()) {
        throw new Error(`构建产物缺少入口：${rel}`);
      }
    }
    assertNoLinks(staging);

    // 6) 备份 → 提升（失败回滚旧产物）
    const backup = `${outDir}.old-${process.pid}`;
    const hadOld = fs.existsSync(outDir);
    if (hadOld) fs.renameSync(outDir, backup);
    try {
      fs.renameSync(staging, outDir);
    } catch (error) {
      if (hadOld && !fs.existsSync(outDir)) fs.renameSync(backup, outDir);
      throw error;
    }
    if (hadOld) {
      try {
        fs.rmSync(backup, { recursive: true, force: true });
      } catch (error) {
        warnings.push(`旧产物备份未能删除：${backup}（${error.message}）`);
      }
    }
    return { root, outDir, manifest, files: listFiles(outDir), warnings };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
