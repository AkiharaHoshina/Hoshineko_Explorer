/**
 * 打包：干净构建 → 固定时间戳与顺序 → zip + SHA-256 旁车。
 *
 * 这不是安装器校验的替代品（用户可以手工造 zip）：路径安全检查只保证 CLI
 * 自身不产出越界条目；P0-C 会在宿主侧做严格解压与限额校验。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildPlugin, listFiles } from './build.js';

/** 可复现归档使用的固定时间戳（2000-01-01T00:00:00Z）。 */
const FIXED_TIME = new Date('2000-01-01T00:00:00Z');

/**
 * 计算文件 SHA-256。
 *
 * @param {string} file - 文件路径。
 * @returns {string} 十六进制摘要。
 */
function hashFile(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/**
 * 校验 zip 条目：必须相对、无 `..`、无反斜杠，且根目录有 manifest.json。
 *
 * @param {string} zipPath - zip 文件。
 * @returns {string[]} 条目列表。
 * @throws {Error} 条目不安全或缺少根 manifest。
 */
export function verifyZipEntries(zipPath) {
  const listed = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf-8' })
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  for (const entry of listed) {
    if (entry.startsWith('/') || entry.includes('\\') || entry.split('/').includes('..')) {
      throw new Error(`产物包含不安全路径：${entry}`);
    }
  }
  if (!listed.includes('manifest.json')) throw new Error('产物根目录缺少 manifest.json');
  return listed;
}

/**
 * 打包插件。
 *
 * @param {{
 *   root?: string,
 *   outFile?: string,
 *   log?: (message: string) => void,
 * }} [options] - 项目根目录与输出 zip。
 * @returns {Promise<{
 *   zipPath: string,
 *   sha256: string,
 *   size: number,
 *   entries: string[],
 *   warnings: string[],
 * }>} 打包结果。
 */
export async function packPlugin(options = {}) {
  const root = path.resolve(options.root ?? process.cwd());
  const log = options.log ?? (() => {});
  const tempRoot = path.join(root, '.hoshineko');
  const staging = path.join(tempRoot, `pack-${process.pid}`);

  let result;
  try {
    result = await buildPlugin({ root, out: staging, log });
    const files = listFiles(staging).filter((rel) => rel !== 'integrity.json');
    const integrity = {
      generatedBy: '@hoshineko/plugin-cli',
      algorithm: 'sha256',
      files: files.map((rel) => {
        const stat = fs.statSync(path.join(staging, rel));
        return {
          path: rel,
          size: stat.size,
          mode: (stat.mode & 0o777).toString(8).padStart(4, '0'),
          sha256: hashFile(path.join(staging, rel)),
        };
      }),
    };
    fs.writeFileSync(path.join(staging, 'integrity.json'), `${JSON.stringify(integrity, null, 2)}\n`);

    const entries = [...files, 'integrity.json'].sort();
    for (const rel of entries) fs.utimesSync(path.join(staging, rel), FIXED_TIME, FIXED_TIME);

    const zipPath = path.resolve(
      root,
      options.outFile ?? `${result.manifest.id}-${result.manifest.version}.zip`,
    );
    fs.rmSync(zipPath, { force: true });
    execFileSync('zip', ['-q', '-X', zipPath, ...entries], {
      cwd: staging,
      env: { ...process.env, TZ: 'UTC' },
    });

    const listed = verifyZipEntries(zipPath);
    const sha256 = hashFile(zipPath);
    fs.writeFileSync(`${zipPath}.sha256`, `${sha256}  ${path.basename(zipPath)}\n`);
    return { zipPath, sha256, size: fs.statSync(zipPath).size, entries: listed, warnings: result.warnings };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
    try {
      fs.rmdirSync(tempRoot);
    } catch { /* 非空或不存在：保留 */ }
  }
}
