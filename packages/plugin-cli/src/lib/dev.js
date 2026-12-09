/**
 * 开发插件注册表与 dev/link 命令共用逻辑。
 *
 * 注册表文件默认 `$XDG_CONFIG_HOME/HoshinekoFM/plugins-dev.json`，宿主只读；
 * CLI 原子写入。条目只记录构建产物绝对路径与 generation，不复制源码、不建
 * 符号链接到正式插件目录。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPlugin } from './build.js';

/** 默认注册表路径（XDG_CONFIG_HOME 规则与宿主一致）。 */
export function defaultRegistryPath() {
  const base = process.env.XDG_CONFIG_HOME && path.isAbsolute(process.env.XDG_CONFIG_HOME)
    ? process.env.XDG_CONFIG_HOME
    : path.join(os.homedir(), '.config');
  return process.env.HOSHINEKO_DEV_REGISTRY || path.join(base, 'HoshinekoFM', 'plugins-dev.json');
}

/**
 * 读取注册表；不存在/损坏返回空表（不自动修复用户文件）。
 *
 * @param {string} file - 注册表路径。
 * @returns {{ version: number, plugins: Record<string, { out: string, generation: number }> }}
 */
export function readRegistry(file = defaultRegistryPath()) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
    const plugins = raw && typeof raw === 'object' && raw.plugins && typeof raw.plugins === 'object'
      ? raw.plugins
      : {};
    return { version: 1, plugins };
  } catch {
    return { version: 1, plugins: {} };
  }
}

/** 原子写入注册表（tmp + rename）。 */
export function writeRegistry(registry, file = defaultRegistryPath()) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, plugins: registry.plugins }, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** 读取构建产物 manifest；用于 link 时确定 id。 */
function readBuiltManifest(out) {
  const file = path.join(out, 'manifest.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
  if (!raw || typeof raw.id !== 'string' || !raw.id) throw new Error(`构建产物缺少合法 id：${file}`);
  return raw;
}

/**
 * 构建并登记 dev 插件。
 *
 * @param {{ root: string, out?: string, registryFile?: string, log?: (m:string)=>void }} options
 * @returns {Promise<{ id: string, out: string, generation: number, registryFile: string }>}
 */
export async function linkProject(options) {
  const root = path.resolve(options.root);
  const registryFile = options.registryFile ?? defaultRegistryPath();
  const result = await buildPlugin({
    root,
    out: options.out,
    log: options.log,
  });
  const manifest = readBuiltManifest(result.outDir);
  const registry = readRegistry(registryFile);
  const previous = registry.plugins[manifest.id];
  const generation = (previous?.generation ?? 0) + 1;
  registry.plugins[manifest.id] = { out: path.resolve(result.outDir), generation };
  writeRegistry(registry, registryFile);
  return { id: manifest.id, out: path.resolve(result.outDir), generation, registryFile };
}

/**
 * 取消登记；未登记也成功。
 *
 * @param {{ id?: string, root?: string, registryFile?: string }} options
 * @returns {{ removed: boolean, id: string | null, registryFile: string }}
 */
export function unlinkProject(options) {
  const registryFile = options.registryFile ?? defaultRegistryPath();
  const registry = readRegistry(registryFile);
  let id = options.id ?? null;
  if (!id && options.root) {
    // 优先读构建产物确定 id；没有 dist 时按 manifest 源文件读取
    try {
      const out = path.join(path.resolve(options.root), 'dist');
      id = readBuiltManifest(out).id;
    } catch {
      try {
        id = JSON.parse(fs.readFileSync(path.join(path.resolve(options.root), 'manifest.json'), 'utf-8')).id ?? null;
      } catch { /* 无法确定 */ }
    }
  }
  if (!id || !registry.plugins[id]) return { removed: false, id, registryFile };
  delete registry.plugins[id];
  writeRegistry(registry, registryFile);
  return { removed: true, id, registryFile };
}

/**
 * dev：初始构建 + link，然后监听项目源码并重建/递增 generation。
 *
 * @param {{ root: string, out?: string, registryFile?: string, log?: (m:string)=>void }} options
 * @returns {Promise<{ stop: () => void }>} 运行句柄
 */
export async function devProject(options) {
  const root = path.resolve(options.root);
  const out = options.out ? path.resolve(options.out) : path.join(root, 'dist');
  const registryFile = options.registryFile ?? defaultRegistryPath();
  const log = options.log ?? (() => {});
  const linked = await linkProject({ root, out, registryFile, log });
  log(`✓ dev 已登记 ${linked.id}（generation ${linked.generation}）`);
  log(`  注册表：${registryFile}`);
  log(`  修改源码后自动重建；Ctrl+C 结束并移除登记`);

  let timer = null;
  let building = false;
  let pending = false;
  let stopped = false;
  const outRel = path.relative(root, out);
  const watcher = fs.watch(root, { recursive: true }, (_event, filename) => {
    if (stopped) return;
    const rel = filename ? String(filename) : '';
    if (outRel && (rel === outRel || rel.startsWith(outRel + path.sep))) return;
    if (rel.startsWith('dist') || rel.includes('/dist/') || rel.startsWith('.git') || rel.includes('/.git/')
      || rel.startsWith('node_modules') || rel.includes('/node_modules/')) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void rebuild(), 200);
  });

  async function rebuild() {
    if (stopped) return;
    if (building) { pending = true; return; }
    building = true;
    try {
      const result = await buildPlugin({ root, out, log });
      const manifest = readBuiltManifest(result.outDir);
      const registry = readRegistry(registryFile);
      const generation = (registry.plugins[manifest.id]?.generation ?? linked.generation) + 1;
      registry.plugins[manifest.id] = { out: path.resolve(result.outDir), generation };
      writeRegistry(registry, registryFile);
      log(`✓ 已重建 ${manifest.id}（generation ${generation}）`);
    } catch (error) {
      log(`✗ 构建失败，保留上一次产物：${error.message}`);
    } finally {
      building = false;
      if (pending) { pending = false; void rebuild(); }
    }
  }

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer) clearTimeout(timer);
      watcher.close();
      try { unlinkProject({ id: linked.id, registryFile }); } catch { /* ignore */ }
    },
  };
}
