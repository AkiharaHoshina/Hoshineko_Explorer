/**
 * `doctor`：只读诊断（不自动改系统）。
 *
 * 检查项：Node 版本、esbuild、manifest、源入口、构建配置、zip 工具、
 * 既有 dist 的入口一致性、版本声明形状。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../lib/build.js';
import { loadManifest, safeRelativeEntry } from '../lib/manifest.js';

/**
 * 检测命令是否存在。
 *
 * @param {string} command - 命令名。
 * @returns {boolean} 是否存在。
 */
function hasCommand(command) {
  try {
    execFileSync('sh', ['-c', `command -v ${command}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * 运行诊断。
 *
 * @param {{ root?: string }} [options] - 项目根目录。
 * @returns {Promise<{
 *   ok: boolean,
 *   info: Record<string, string>,
 *   errors: string[],
 *   warnings: string[],
 * }>} 诊断结果；`ok` 为 false 表示有阻断问题。
 */
export async function doctor(options = {}) {
  const root = path.resolve(options.root ?? process.cwd());
  /** @type {Record<string, string>} */
  const info = {};
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const warnings = [];

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  info.node = process.versions.node;
  if (Number.isNaN(nodeMajor) || nodeMajor < 20) errors.push(`Node 版本过低（${process.versions.node}），需要 >= 20`);

  try {
    const version = (await import('esbuild')).version;
    info.esbuild = version;
  } catch (error) {
    errors.push(`无法加载 esbuild：${error.message}`);
  }

  const { config, path: configPath } = await loadConfig(root);
  info.config = configPath ?? '（未找到 hoshineko.config.mjs，使用默认约定）';

  const manifestRel = typeof config.manifest === 'string' ? config.manifest : 'manifest.json';
  const { raw, errors: manifestErrors, warnings: manifestWarnings } = loadManifest(root, manifestRel);
  errors.push(...manifestErrors);
  warnings.push(...manifestWarnings);
  if (raw.id) info.plugin = `${raw.id}@${raw.version ?? '?'}`;
  if (raw.apiVersion) {
    info.apiVersion = raw.apiVersion;
    if (!/^(\^?1(\.|$|\b)|~1(\.|$)|>=?\s*1|1\.x|\*)/.test(String(raw.apiVersion).trim())) {
      warnings.push(`apiVersion=${raw.apiVersion} 看起来不是 1.x 范围；宿主只承诺 API 1`);
    }
  }

  // 源入口存在性
  const views = raw.contributes?.views ?? [];
  for (const view of views) {
    const source = config.ui?.[view.id] ?? view.entry;
    if (!safeRelativeEntry(source) || !fs.existsSync(path.join(root, source))) {
      errors.push(`UI 源入口不存在：${source}（view ${view.id}）`);
    }
  }
  if (raw.backend) {
    const source = config.backend === null ? null : (config.backend ?? raw.backend.entry);
    if (source && (!safeRelativeEntry(source) || !fs.existsSync(path.join(root, source)))) {
      errors.push(`后端源入口不存在：${source}`);
    }
  }
  for (const entry of ['zip', 'unzip']) {
    if (!hasCommand(entry)) warnings.push(`缺少系统命令 ${entry}：pack 会失败`);
  }

  // 既有 dist 的一致性
  const dist = path.join(root, 'dist');
  if (fs.existsSync(path.join(dist, 'manifest.json'))) {
    info.dist = 'dist/';
    try {
      const built = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.json'), 'utf-8'));
      const entries = [];
      if (built.backend) entries.push(built.backend.entry);
      for (const view of built.contributes?.views ?? []) entries.push(view.entry);
      for (const rel of entries) {
        if (!fs.existsSync(path.join(dist, rel))) warnings.push(`dist 缺少入口：${rel}（重新 build）`);
      }
    } catch (error) {
      warnings.push(`dist/manifest.json 解析失败：${error.message}`);
    }
  } else {
    info.dist = '（未构建）';
  }

  return { ok: errors.length === 0, info, errors, warnings };
}
