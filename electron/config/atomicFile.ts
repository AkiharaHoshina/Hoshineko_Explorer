/**
 * 配置文件的安全读写原语。
 *
 * 写入路径（**永不原地写**）：
 *
 * ```
 * 写临时文件 → fchmod 0600 → fsync(文件) → 轮转备份 → rename → fsync(目录)
 * ```
 *
 * 这样任何时刻被 kill / 断电，磁盘上要么是旧的完整文件、要么是新的完整文件，
 * 不会出现半截 JSON。备份轮转让「主文件损坏」有一条比旧 localStorage 更新的
 * 恢复路径（见 `docs/配置存储v0设计.md` §二）。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

/** 原子写选项 */
export interface AtomicWriteOptions {
  /**
   * 保留几代备份：`0` = 不轮转（修复回写用），`1` = 只留 `.bak`，
   * `2` = `.bak` + `.bak2`（默认）。
   */
  backups?: 0 | 1 | 2;
}

/** 读文件结果（判别联合，避免 callers 用异常分支） */
export type ReadJsonResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: 'missing' | 'parse' | 'io' };

/**
 * 创建私有目录（不存在则递归创建），并显式设 `0700`。
 *
 * 显式 `chmod` 是必要的：`mkdir` 的 `mode` 会被进程 `umask` 削减。
 *
 * @param dir - 目标目录
 */
export function ensurePrivateDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // 目录属于其他用户（如只读挂载）时忽略——由后续写入失败暴露问题
  }
}

/**
 * 读取并解析 JSON 文件。
 *
 * @param file - 文件绝对路径
 * @returns 成功时 `value` 为解析结果；失败时 `reason` 区分缺失/解析/IO
 */
export function readJsonFile(file: string): ReadJsonResult {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { ok: false, reason: code === 'ENOENT' ? 'missing' : 'io' };
  }
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false, reason: 'parse' };
  }
}

/**
 * 原子写入 JSON（2 空格缩进 + 结尾换行，便于人工阅读与 diff）。
 *
 * @param file - 目标文件
 * @param value - 待写入的值（必须可 `JSON.stringify`）
 * @param options - 备份代数，默认 2
 */
export function writeJsonAtomic(file: string, value: unknown, options: AtomicWriteOptions = {}): void {
  const backups = options.backups ?? 2;
  const dir = path.dirname(file);
  const data = `${JSON.stringify(value, null, 2)}\n`;
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;

  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeFileSync(fd, data);
    // 再设一次：open 的 mode 同样会被 umask 削减
    fs.fchmodSync(fd, 0o600);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }

  if (backups > 0 && fs.existsSync(file)) {
    if (backups >= 2 && fs.existsSync(`${file}.bak`)) {
      fs.copyFileSync(`${file}.bak`, `${file}.bak2`);
      fsyncFile(`${file}.bak2`);
    }
    fs.copyFileSync(file, `${file}.bak`);
    fsyncFile(`${file}.bak`);
  }

  fs.renameSync(tmp, file);
  fsyncDir(dir);
}

/**
 * 清理上次崩溃残留的临时文件。
 *
 * 只删「同目录、匹配本模块临时文件名格式」的文件，避免误删用户文件。
 *
 * @param dir - 配置目录
 * @returns 删除的文件名列表（用于诊断）
 */
export function cleanupTempFiles(dir: string): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const name of names) {
    if (!/\.tmp-\d+-\d+$/.test(name)) continue;
    try {
      fs.rmSync(path.join(dir, name));
      removed.push(name);
    } catch {
      // 删不掉就留着，下次启动再试
    }
  }
  return removed;
}

/**
 * 对单个文件 `fsync`（用于备份文件落盘）。
 *
 * @param file - 文件路径
 */
function fsyncFile(file: string): void {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    fs.fsyncSync(fd);
  } catch {
    // 某些文件系统（如部分网络挂载）不支持对只读句柄 fsync——忽略
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * 对目录 `fsync`，确保 `rename` 本身落盘。
 *
 * Linux 上不带这一步时，掉电可能「新文件内容在、名字还指向旧的」。
 *
 * @param dir - 目录路径
 */
function fsyncDir(dir: string): void {
  let fd: number | undefined;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch {
    // 同上：不支持就算了，不能因为 fsync 失败让整个写入回滚
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
