/**
 * 打包：干净构建 → 规范权限/时间戳/顺序 → zip + SHA-256 旁车。
 *
 * 可复现范围（明确边界）：
 * - 同一工具链、同一平台内可复现：文件排序、固定 mtime、固定权限、`zip -X`、
 *   受控环境变量（PATH/TZ/LANG）；不承诺不同 `zip` 版本之间字节一致。
 *
 * 这不是安装器校验的替代品（用户可以手工造 zip）：路径安全检查只保证 CLI 自身
 * 不产出越界条目；宿主侧严格解压与限额属 P0-C。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BUILD_MARKER, buildPlugin, listFiles } from './build.js';

/** 可复现归档使用的固定时间戳（2000-01-01T00:00:00Z）。 */
const FIXED_TIME = new Date('2000-01-01T00:00:00Z');

/** 调用 `zip`/`unzip` 时只保留必要环境，避免外部选项干扰。 */
const ZIP_ENV = {
  PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
  TZ: 'UTC',
  LANG: 'C',
  LC_ALL: 'C',
};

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
 * 统一归档文件权限：普通文件 0644；native 后端入口 0755。
 *
 * @param {string} dir - 产物目录。
 * @param {string[]} files - 文件相对路径。
 * @param {string | null} executable - 需要可执行位的相对路径。
 */
function normalizeModes(dir, files, executable) {
  for (const rel of files) {
    const mode = rel === executable ? 0o755 : 0o644;
    fs.chmodSync(path.join(dir, rel), mode);
  }
}

/**
 * 校验 zip 条目：必须相对、无 `..`、无反斜杠/首尾空格，且根目录有 manifest.json。
 *
 * @param {string} zipPath - zip 文件。
 * @returns {string[]} 条目列表（保持原始名称）。
 * @throws {Error} 条目不安全或缺少根 manifest。
 */
export function verifyZipEntries(zipPath) {
  const raw = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf-8', env: ZIP_ENV });
  const listed = raw.split('\n');
  if (listed.at(-1) === '') listed.pop();
  for (const entry of listed) {
    if (!entry || entry !== entry.trim()) throw new Error(`产物包含非法文件名：${JSON.stringify(entry)}`);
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
  fs.mkdirSync(tempRoot, { recursive: true });
  const staging = fs.mkdtempSync(path.join(tempRoot, 'pack-'));

  try {
    const result = await buildPlugin({ root, out: staging, log });
    const executable = result.manifest.backend?.kind === 'native'
      ? result.manifest.backend.entry
      : null;
    const files = listFiles(staging).filter(
      (rel) => rel !== 'integrity.json' && rel !== BUILD_MARKER,
    );
    normalizeModes(staging, files, executable);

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
    execFileSync('zip', ['-q', '-X', zipPath, ...entries], { cwd: staging, env: ZIP_ENV });

    const listed = verifyZipEntries(zipPath);
    const expected = [...entries].sort();
    if (listed.length !== expected.length || listed.some((entry, index) => entry !== expected[index])) {
      throw new Error(
        `归档条目与预期不一致：\n预期 ${JSON.stringify(expected)}\n实际 ${JSON.stringify(listed)}`,
      );
    }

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
