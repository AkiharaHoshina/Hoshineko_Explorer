/**
 * 插件 zip 的严格解析与解压（P0-C 底层）。
 *
 * 只做「把不可信归档变成可校验目录」这一件事，不读 manifest、不做兼容门控：
 *
 * 1. **先读元数据再写盘**：解析中央目录，校验路径/类型/大小/数量，任何一项不合格
 *    都在创建文件前失败（恶意包不会写出 staging）。
 * 2. **不信任 header**：解压时按真实写出的字节数计数（声明值可能撒谎），
 *    边写边算 SHA-256/CRC32，写完与中央目录声明比对。
 * 3. **只支持 store / deflate**：其它压缩方式（含 zip64、加密、符号链接、特殊文件）
 *    明确拒绝，错误信息面向用户。
 * 4. **可取消**：所有异步步骤接受 `AbortSignal`，`pipeline` 中断即停止读写；
 *    同时有总超时（`limits.timeoutMs`）。
 *
 * 设计文档：`docs/插件工具链设计.md` §7.3 / §7.4。
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createInflateRaw, inflateRawSync } from 'node:zlib';

/** 安装限额（工程值，见设计文档 §7.3） */
export interface ArchiveLimits {
  /** 压缩包本身大小上限 */
  archiveBytes: number;
  /** 解压后总量上限 */
  totalBytes: number;
  /** 单个文件上限 */
  fileBytes: number;
  /** 条目数上限（含目录条目） */
  fileCount: number;
  /** 路径深度上限 */
  pathDepth: number;
  /** manifest.json 大小上限 */
  manifestBytes: number;
  /** 解压后文件系统节点上限（文件 + 显式/隐式目录；防隐式目录放大） */
  nodeBudget: number;
  /** 整次安装的 wall time 上限（毫秒；0 = 不限） */
  timeoutMs: number;
}

/** 默认限额（50 MiB / 200 MiB / 100 MiB / 10000 / 32 / 256 KiB / 20000 节点 / 120s） */
export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = {
  archiveBytes: 50 * 1024 * 1024,
  totalBytes: 200 * 1024 * 1024,
  fileBytes: 100 * 1024 * 1024,
  fileCount: 10_000,
  pathDepth: 32,
  manifestBytes: 256 * 1024,
  nodeBudget: 20_000,
  timeoutMs: 120_000,
};

/** 归档校验/解压错误（message 直接展示给用户） */
export class ArchiveError extends Error {
  /** 机器可读的原因（`aborted` / `format` / `limit` / `unsafe-path` / `integrity`） */
  readonly code: InstallErrorCode;

  /**
   * @param message - 面向用户的中文错误。
   * @param code - 错误分类，供调用方判断是否可重试、以及渲染层做 i18n。
   */
  constructor(message: string, code: InstallErrorCode = 'format') {
    super(message);
    this.name = 'ArchiveError';
    this.code = code;
  }
}

/**
 * 插件安装错误分类（归档层与安装层共用）。
 *
 * 渲染层按 `code` 选择文案，`message` 仍保留具体细节（文件名/原因）用于诊断。
 * - `aborted` / `timeout`：用户取消 / 超时
 * - `incompatible`：版本门控失败
 * - `exists`：同 id 已安装
 * - `refresh`：已提交但刷新插件列表失败
 */
export type InstallErrorCode =
  | 'format'
  | 'limit'
  | 'unsafe-path'
  | 'unsupported'
  | 'integrity'
  | 'aborted'
  | 'timeout'
  | 'io'
  | 'manifest'
  | 'incompatible'
  | 'exists'
  | 'refresh'
  | 'invalid-argument'
  | 'not-found'
  | 'busy'
  | 'unknown';

/** @deprecated 兼容旧名字；新代码请用 `InstallErrorCode` */
export type ArchiveErrorCode = InstallErrorCode;

/** 中央目录里的一条记录（已通过路径/类型/大小校验） */
export interface ArchiveEntry {
  /** 原始条目名（未剥离 legacy 顶层目录） */
  rawName: string;
  /** 规范化后的相对路径（已剥离 legacy 顶层目录） */
  path: string;
  method: 0 | 8;
  flags: number;
  /** 声明的 CRC32（与解压结果比对） */
  crc32: number;
  compressedSize: number;
  size: number;
  /** 解压后应设置的文件模式（普通文件 0o644；目录 0o755；native 入口后续提权） */
  mode: number;
  directory: boolean;
  /** 本地文件头的偏移（解压时再次校验，防中央目录与数据不一致） */
  localOffset: number;
  /** 压缩数据在文件内的偏移（解析本地头后填充） */
  dataOffset: number;
}

/** 归档解析结果 */
export interface ArchiveInspection {
  /** 非空表示归档把插件放在唯一顶层目录里（legacy 布局） */
  prefix: string;
  legacyLayout: boolean;
  entries: ArchiveEntry[];
  /** 解压后总量（中央目录声明值） */
  totalBytes: number;
  /** 根目录下的 manifest 条目 */
  manifestEntry: ArchiveEntry;
  /** 中央目录起始偏移（数据区必须在此之前） */
  centralDirOffset: number;
  /** 面向用户的提示（例如 legacy 布局、缺失 integrity.json 由上层追加） */
  warnings: string[];
}

/** 解压出来的文件（按相对路径索引） */
export interface ExtractedFile {
  path: string;
  size: number;
  /** 实际写出内容的 SHA-256（十六进制） */
  sha256: string;
  mode: number;
}

/** 解压结果 */
export interface ExtractResult {
  files: ExtractedFile[];
  /** 实际写出总量（与 `inspection.totalBytes` 比对） */
  totalBytes: number;
}

/** 单个条目名上限 */
const MAX_NAME_BYTES = 4096;
/** 空文件的 SHA-256 */
const EMPTY_SHA256 = createHash('sha256').digest('hex');
/** 中央目录本身的大小上限（10k 条目的目录约 1 MiB） */
const MAX_CENTRAL_DIR_BYTES = 8 * 1024 * 1024;
/** EOCD 固定长度 + 最长注释 */
const EOCD_SCAN_BYTES = 22 + 0xffff;

/** 抛出面向用户的归档错误 */
function fail(message: string, code: ArchiveErrorCode = 'format'): never {
  throw new ArchiveError(message, code);
}

/** 读文件片段（越界按截断处理） */
async function readRange(file: string, start: number, length: number): Promise<Buffer> {
  const handle = await fsp.open(file, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    if (bytesRead !== length) fail('zip 文件在读取过程中被截断');
    return buffer;
  } finally {
    await handle.close();
  }
}

/** 把 Node 的 AbortError 映射成用户可读消息 */
function abortError(signal: AbortSignal | undefined, timeoutMs: number): ArchiveError {
  const reason = signal?.reason as { name?: string } | undefined;
  if (reason?.name === 'TimeoutError') {
    return new ArchiveError(`安装超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`, 'timeout');
  }
  return new ArchiveError('安装已取消', 'aborted');
}

/** 检查取消状态 */
function assertNotAborted(signal: AbortSignal | undefined, timeoutMs: number): void {
  if (signal?.aborted) throw abortError(signal, timeoutMs);
}

/**
 * 组合调用方 signal 与超时 signal。
 *
 * @param signal - 调用方传入的取消信号。
 * @param timeoutMs - 超时毫秒数（0 表示不限）。
 * @returns 实际用于 `pipeline` 的 signal（可能为 undefined）。
 */
function withTimeout(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal | undefined {
  if (!timeoutMs) return signal;
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  return AbortSignal.any([signal, timeout]);
}

/**
 * 校验并规范化 zip 条目名。
 *
 * 拒绝：绝对路径、盘符、反斜杠、NUL/控制字符、`..`/`.` 段、空段、
 * 尾随空格、超长段、超深层级。返回去掉结尾 `/` 的路径。
 *
 * @param raw - 原始条目名（已按 UTF-8 解码）。
 * @param limits - 限额。
 * @returns `{ path, directory }`。
 */
export function normalizeArchivePath(
  raw: string,
  limits: Pick<ArchiveLimits, 'pathDepth'> = DEFAULT_ARCHIVE_LIMITS,
): { path: string; directory: boolean } {
  if (!raw) fail('zip 包含空条目名');
  if (raw.includes('\0')) fail('zip 条目名包含 NUL 字符', 'unsafe-path');
  if (raw.includes('\\')) fail(`zip 条目名包含反斜杠（路径歧义）：${raw}`, 'unsafe-path');
  if (raw.startsWith('/')) fail(`zip 包含绝对路径：${raw}`, 'unsafe-path');
  if (/^[A-Za-z]:/.test(raw)) fail(`zip 条目名包含盘符：${raw}`, 'unsafe-path');
  for (const char of raw) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) {
      fail(`zip 条目名包含控制字符：${JSON.stringify(raw)}`, 'unsafe-path');
    }
  }
  if (Buffer.byteLength(raw, 'utf-8') > MAX_NAME_BYTES) fail('zip 条目名过长', 'limit');

  const directory = raw.endsWith('/');
  const body = directory ? raw.slice(0, -1) : raw;
  if (!body) fail('zip 包含空条目名', 'unsafe-path');
  const segments = body.split('/');
  if (segments.length > limits.pathDepth) {
    fail(`zip 路径层级超过 ${limits.pathDepth} 层：${raw}`, 'limit');
  }
  for (const segment of segments) {
    if (!segment) fail(`zip 条目名包含空路径段：${raw}`, 'unsafe-path');
    if (segment === '.' || segment === '..') fail(`zip 条目名包含越界路径段：${raw}`, 'unsafe-path');
    if (segment.endsWith(' ') || segment.endsWith('.')) {
      fail(`zip 条目名包含有歧义的结尾字符：${raw}`, 'unsafe-path');
    }
    if (Buffer.byteLength(segment, 'utf-8') > 255) fail(`zip 路径段过长：${raw}`, 'limit');
  }
  return { path: body, directory };
}

/** 扫描 extra 字段里是否声明了 zip64（id = 0x0001） */
function hasZip64Extra(buffer: Buffer, start: number, length: number): boolean {
  let offset = start;
  const end = start + length;
  while (offset + 4 <= end) {
    const id = buffer.readUInt16LE(offset);
    const size = buffer.readUInt16LE(offset + 2);
    if (offset + 4 + size > end) return false;
    if (id === 0x0001) return true;
    offset += 4 + size;
  }
  return false;
}

/** 从 `externalAttributes` 取 unix 模式（非 unix 生成时为 0） */
function unixModeOf(externalAttributes: number): number {
  return (externalAttributes >>> 16) & 0xffff;
}

/**
 * 解析 zip 中央目录并做全部「写盘前」校验。
 *
 * @param zipPath - 归档路径。
 * @param limits - 限额覆盖。
 * @returns 通过校验的条目与 legacy 顶层目录信息。
 * @throws {ArchiveError} 归档损坏、超限或不安全。
 */
export async function inspectArchive(
  zipPath: string,
  limits: Partial<ArchiveLimits> = {},
): Promise<ArchiveInspection> {
  const cfg: ArchiveLimits = { ...DEFAULT_ARCHIVE_LIMITS, ...limits };
  let stat;
  try {
    stat = await fsp.lstat(zipPath);
  } catch {
    fail('插件包不存在或无法访问', 'not-found');
  }
  if (stat.isSymbolicLink()) fail('插件包不能是符号链接', 'unsafe-path');
  if (!stat.isFile()) fail('插件包不是普通文件');
  if (stat.size > cfg.archiveBytes) {
    fail(`插件包超过 ${Math.round(cfg.archiveBytes / 1024 / 1024)} MiB 上限`, 'limit');
  }
  if (stat.size < 22) fail('不是有效的 zip（文件过小）');
  const fileSize = stat.size;

  const tailLength = Math.min(stat.size, EOCD_SCAN_BYTES);
  const tailStart = stat.size - tailLength;
  const tail = await readRange(zipPath, tailStart, tailLength);

  // 从尾部向前找 EOCD。注释里也可能出现同样的签名，所以「commentLength 自洽」只是候选，
  // 还要用中央目录的边界/签名做二次确认；失败时继续找更早的候选（合法包不能被伪签名遮蔽）。
  const candidates: number[] = [];
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) !== 0x06054b50) continue;
    if (i + 22 + tail.readUInt16LE(i + 20) === tail.length) candidates.push(i);
  }
  if (candidates.length === 0) fail('不是有效的 zip（找不到目录结束记录）');

  let eocd = -1;
  let eocdOffset = -1;
  let entriesTotal = 0;
  let cdSize = 0;
  let cdOffset = 0;
  let sawZip64 = false;
  let sawMultiDisk = false;
  for (const index of candidates) {
    const offset = tailStart + index;
    const diskNumber = tail.readUInt16LE(index + 4);
    const cdDisk = tail.readUInt16LE(index + 6);
    const entriesOnDisk = tail.readUInt16LE(index + 8);
    const total = tail.readUInt16LE(index + 10);
    const size = tail.readUInt32LE(index + 12);
    const start = tail.readUInt32LE(index + 16);
    if (diskNumber !== 0 || cdDisk !== 0 || entriesOnDisk !== total) {
      sawMultiDisk = true;
      continue;
    }
    if (total === 0xffff || size === 0xffffffff || start === 0xffffffff) {
      sawZip64 = true;
      continue;
    }
    if (start + size > offset) continue;
    // 空归档的中央目录必须紧贴 EOCD；注释里的伪候选往往两个值都是 0
    if (total === 0 && start !== offset) continue;
    if (total > 0) {
      if (size < 4) continue;
      const signature = await readRange(zipPath, start, 4);
      if (signature.readUInt32LE(0) !== 0x02014b50) continue;
    }
    eocd = index;
    eocdOffset = offset;
    entriesTotal = total;
    cdSize = size;
    cdOffset = start;
    break;
  }
  if (eocd < 0) {
    if (sawZip64) fail('暂不支持 zip64 归档', 'unsupported');
    if (sawMultiDisk) fail('不支持分卷 zip', 'unsupported');
    fail('不是有效的 zip（目录结束记录损坏）');
  }
  if (entriesTotal === 0) fail('zip 里没有任何文件');
  if (entriesTotal > cfg.fileCount) {
    fail(`zip 条目数超过 ${cfg.fileCount} 个上限`, 'limit');
  }
  if (cdSize > MAX_CENTRAL_DIR_BYTES) fail('zip 中央目录过大', 'limit');
  if (cdOffset + cdSize > eocdOffset) fail('zip 中央目录越界');

  const cd = await readRange(zipPath, cdOffset, cdSize);
  const decoder = new TextDecoder('utf-8', { fatal: true });

  /** 规范化路径 → 是否目录 */
  const seen = new Map<string, boolean>();
  const entries: ArchiveEntry[] = [];
  let totalBytes = 0;
  let offset = 0;

  for (let index = 0; index < entriesTotal; index += 1) {
    if (offset + 46 > cd.length) fail('zip 中央目录损坏（条目被截断）');
    if (cd.readUInt32LE(offset) !== 0x02014b50) fail('zip 中央目录损坏（条目签名错误）');
    const flags = cd.readUInt16LE(offset + 8);
    const method = cd.readUInt16LE(offset + 10);
    const crc = cd.readUInt32LE(offset + 16);
    const compressedSize = cd.readUInt32LE(offset + 20);
    const size = cd.readUInt32LE(offset + 24);
    const nameLength = cd.readUInt16LE(offset + 28);
    const extraLength = cd.readUInt16LE(offset + 30);
    const commentLength = cd.readUInt16LE(offset + 32);
    const diskStart = cd.readUInt16LE(offset + 34);
    const externalAttributes = cd.readUInt32LE(offset + 38);
    const localOffset = cd.readUInt32LE(offset + 42);
    const nameStart = offset + 46;
    const next = nameStart + nameLength + extraLength + commentLength;
    if (next > cd.length) fail('zip 中央目录损坏（条目长度越界）');

    if (flags & 0x0001) fail('zip 包含加密条目，安装器不支持', 'unsupported');
    if (flags & 0x0040) fail('zip 包含强加密条目，安装器不支持', 'unsupported');
    if (flags & 0x2000) fail('zip 包含加密的中央目录，安装器不支持', 'unsupported');
    if (method !== 0 && method !== 8) {
      fail(`zip 使用了不支持的压缩方式（${method}），仅支持 store/deflate`, 'unsupported');
    }
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
      fail('暂不支持 zip64 归档', 'unsupported');
    }
    if (diskStart !== 0) fail('不支持分卷 zip', 'unsupported');
    if (hasZip64Extra(cd, nameStart + nameLength, extraLength)) {
      fail('暂不支持 zip64 归档', 'unsupported');
    }

    let rawName: string;
    try {
      rawName = decoder.decode(cd.subarray(nameStart, nameStart + nameLength));
    } catch {
      fail('zip 条目名不是合法 UTF-8', 'unsafe-path');
    }
    const { path: entryPath, directory } = normalizeArchivePath(rawName, cfg);
    if (localOffset + 30 > cdOffset) fail(`zip 条目偏移越界：${rawName}`);

    const unixMode = unixModeOf(externalAttributes);
    const fileType = unixMode & 0o170000;
    if (fileType === 0o120000) fail(`zip 包含符号链接：${rawName}`, 'unsafe-path');
    if (fileType !== 0 && fileType !== 0o100000 && fileType !== 0o040000) {
      fail(`zip 包含特殊文件：${rawName}`, 'unsafe-path');
    }
    if (unixMode & 0o7000) fail(`zip 条目带 setuid/setgid/sticky 位：${rawName}`, 'unsafe-path');
    if (directory && fileType === 0o100000) {
      fail(`zip 条目类型与名称不一致（目录名却是普通文件）：${rawName}`, 'unsafe-path');
    }
    if (!directory && fileType === 0o040000) {
      fail(`zip 条目类型与名称不一致（普通文件名却是目录）：${rawName}`, 'unsafe-path');
    }
    if (directory && (size !== 0 || compressedSize !== 0)) {
      fail(`zip 目录条目带有数据：${rawName}`, 'unsafe-path');
    }
    // 没有压缩数据却声明有内容（或 CRC 非 0）的结构不一致，写盘前就拒绝
    if (!directory && compressedSize === 0 && size !== 0) {
      fail(`zip 条目缺少压缩数据：${rawName}`, 'integrity');
    }
    if (!directory && compressedSize === 0 && size === 0 && crc !== 0) {
      fail(`zip 空条目的 CRC 应为 0：${rawName}`, 'integrity');
    }
    if (!directory && size > cfg.fileBytes) {
      fail(`zip 内单个文件超过 ${Math.round(cfg.fileBytes / 1024 / 1024)} MiB 上限：${rawName}`, 'limit');
    }
    if (compressedSize > fileSize) fail('zip 条目声明的压缩长度超过文件大小');
    totalBytes += size;
    if (totalBytes > cfg.totalBytes) {
      fail(`zip 解压后总量超过 ${Math.round(cfg.totalBytes / 1024 / 1024)} MiB 上限`, 'limit');
    }
    if (seen.has(entryPath)) {
      fail(`zip 包含重复条目（规范化后同名）：${rawName}`, 'unsafe-path');
    }
    seen.set(entryPath, directory);

    entries.push({
      rawName,
      path: entryPath,
      method,
      flags,
      crc32: crc,
      compressedSize,
      size,
      mode: directory ? 0o755 : 0o644,
      directory,
      localOffset,
      dataOffset: -1,
    });
    offset = next;
  }
  if (offset !== cd.length) fail('zip 中央目录长度与条目数不一致');

  // 文件与目录不能互相占位：`a`（文件）与 `a/b` 同时存在会写到文件下面。
  // 逐级检查祖先（相邻排序会被 `a-` 这类名字隔开，不能只用相邻比较）。
  for (const [p] of seen) {
    let slash = p.lastIndexOf('/');
    while (slash > 0) {
      const parent = p.slice(0, slash);
      if (seen.get(parent) === false) {
        fail(`zip 条目冲突（文件与目录同名）：${parent}`, 'unsafe-path');
      }
      slash = parent.lastIndexOf('/');
    }
  }

  // 隐式目录也占文件系统节点：限制文件 + 显式/隐式目录的总数
  const directories = new Set<string>();
  for (const [p, isDirectory] of seen) {
    if (isDirectory) directories.add(p);
    let slash = p.lastIndexOf('/');
    while (slash > 0) {
      const parent = p.slice(0, slash);
      directories.add(parent);
      slash = parent.lastIndexOf('/');
    }
  }
  if (seen.size + directories.size > cfg.nodeBudget) {
    fail(`解压后文件系统节点超过 ${cfg.nodeBudget} 个上限`, 'limit');
  }

  // legacy 布局：manifest 不在根、但唯一顶层目录里有
  let prefix = '';
  if (!entries.some((e) => !e.directory && e.path === 'manifest.json')) {
    const tops = new Set<string>();
    for (const [p] of seen) tops.add(p.split('/')[0]);
    // 恰好一个顶层目录里有 manifest 就按 legacy 布局处理；目录之外的条目由下面的
    // `outside` 检查报具体名字（比笼统的「缺少 manifest」更好定位）
    const candidates = [...tops].filter((top) => seen.get(`${top}/manifest.json`) === false);
    if (candidates.length === 1) {
      prefix = `${candidates[0]}/`;
    } else {
      fail('插件包根目录缺少 manifest.json', 'manifest');
    }
  }

  const warnings: string[] = [];
  let manifestEntry: ArchiveEntry | undefined;
  if (prefix) {
    const topPath = prefix.slice(0, -1);
    const outside = entries.filter((e) => e.path !== topPath && !e.path.startsWith(prefix));
    if (outside.length > 0) {
      fail(`插件包包含顶层目录之外的条目：${outside[0].rawName}`, 'unsafe-path');
    }
    for (const entry of entries) entry.path = entry.path.slice(prefix.length);
    warnings.push(`插件包使用旧布局（内容在顶层目录 ${prefix} 内），已自动规范化`);
  }
  // 剥离 legacy 前缀后，顶层目录条目本身的路径变成空串——它已经由前缀代表，丢弃即可
  const remaining = prefix ? entries.filter((e) => e.path.length > 0) : entries;
  if (remaining.length === 0) fail('插件包是空的', 'format');
  for (const entry of remaining) {
    if (entry.path === 'manifest.json') {
      if (entry.directory) fail('manifest.json 必须是文件', 'manifest');
      if (entry.size > cfg.manifestBytes) fail('manifest.json 超过 256 KiB 上限', 'limit');
      manifestEntry = entry;
    }
  }
  if (!manifestEntry) fail('插件包根目录缺少 manifest.json（顶层目录布局下也找不到）', 'manifest');

  return {
    prefix,
    legacyLayout: prefix !== '',
    entries: remaining,
    totalBytes,
    manifestEntry,
    centralDirOffset: cdOffset,
    warnings,
  };
}

/**
 * 解析并校验单个条目的本地文件头，返回数据偏移。
 *
 * @param zipPath - 归档路径。
 * @param entry - 中央目录条目。
 * @returns 压缩数据起始偏移。
 */
async function resolveDataOffset(zipPath: string, entry: ArchiveEntry): Promise<number> {
  const header = await readRange(zipPath, entry.localOffset, 30);
  if (header.readUInt32LE(0) !== 0x04034b50) fail(`zip 本地文件头损坏：${entry.rawName}`);
  const localFlags = header.readUInt16LE(6);
  const localMethod = header.readUInt16LE(8);
  const nameLength = header.readUInt16LE(26);
  const extraLength = header.readUInt16LE(28);
  if (localFlags !== entry.flags || localMethod !== entry.method) {
    fail(`zip 本地文件头与中央目录不一致：${entry.rawName}`);
  }
  // 本地头在数据描述符标志未置位时，CRC/大小必须与中央目录一致
  if (!(entry.flags & 0x0008)) {
    const localCrc = header.readUInt32LE(14);
    const localCompressedSize = header.readUInt32LE(18);
    const localSize = header.readUInt32LE(22);
    if (localCrc !== entry.crc32 || localCompressedSize !== entry.compressedSize || localSize !== entry.size) {
      fail(`zip 本地文件头的 CRC/大小与中央目录不一致：${entry.rawName}`);
    }
  }
  if (extraLength > 0) {
    const extra = await readRange(zipPath, entry.localOffset + 30 + nameLength, extraLength);
    if (hasZip64Extra(extra, 0, extraLength)) fail('暂不支持 zip64 归档', 'unsupported');
  }
  const nameBytes = await readRange(zipPath, entry.localOffset + 30, nameLength);
  let localName: string;
  try {
    localName = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
  } catch {
    fail(`zip 本地文件头名称不是合法 UTF-8：${entry.rawName}`);
  }
  if (localName !== entry.rawName) fail(`zip 本地文件头名称与中央目录不一致：${entry.rawName}`);
  return entry.localOffset + 30 + nameLength + extraLength;
}

/**
 * 读取单个条目到内存（用于读取 manifest.json）。
 *
 * @param zipPath - 归档路径。
 * @param entry - 已校验条目（必须是普通文件）。
 * @returns 解压后的内容（长度已与声明比对，CRC 已校验）。
 */
export async function readArchiveEntry(zipPath: string, entry: ArchiveEntry): Promise<Buffer> {
  if (entry.directory) fail(`zip 条目是目录，不能读取：${entry.rawName}`);
  const dataOffset = await resolveDataOffset(zipPath, entry);
  const compressed = entry.compressedSize === 0
    ? Buffer.alloc(0)
    : await readRange(zipPath, dataOffset, entry.compressedSize);
  let content: Buffer;
  if (entry.method === 0) {
    content = compressed;
  } else {
    try {
      content = inflateRawSync(compressed, { maxOutputLength: Math.max(1, entry.size) });
    } catch {
      fail(`zip 条目解压失败或声明大小不符：${entry.rawName}`, 'integrity');
    }
  }
  if (content.length !== entry.size) fail(`zip 条目实际大小与声明不符：${entry.rawName}`, 'integrity');
  if (crc32(content) !== entry.crc32) fail(`zip 条目 CRC 校验失败：${entry.rawName}`, 'integrity');
  return content;
}

/** 解压时统计写出字节、CRC 与 SHA-256 */
class EntryMeter extends Transform {
  private bytes = 0;
  private runningCrc = 0;
  private readonly hash = createHash('sha256');
  private readonly entry: ArchiveEntry;

  /**
   * @param entry - 当前条目。
   */
  constructor(entry: ArchiveEntry) {
    super();
    this.entry = entry;
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null, data?: Buffer) => void): void {
    this.bytes += chunk.length;
    if (this.bytes > this.entry.size) {
      callback(new ArchiveError(`zip 条目实际解压大小超过声明：${this.entry.rawName}`, 'integrity'));
      return;
    }
    this.runningCrc = crc32(chunk, this.runningCrc);
    this.hash.update(chunk);
    callback(null, chunk);
  }

  /** 写出完毕后的统计值 */
  result(): { bytes: number; crc: number; sha256: string } {
    return { bytes: this.bytes, crc: this.runningCrc, sha256: this.hash.digest('hex') };
  }
}

/**
 * 把已校验的归档解压到 `destDir`（调用方负责创建与清理该目录）。
 *
 * @param zipPath - 归档路径。
 * @param inspection - `inspectArchive` 的结果。
 * @param destDir - 目标目录（必须已存在且为空）。
 * @param options - 取消信号与限额覆盖。
 * @returns 实际写出的文件（含 SHA-256）。
 */
export async function extractArchive(
  zipPath: string,
  inspection: ArchiveInspection,
  destDir: string,
  options: { limits?: Partial<ArchiveLimits>; signal?: AbortSignal; onProgress?: (file: string) => void } = {},
): Promise<ExtractResult> {
  const cfg: ArchiveLimits = { ...DEFAULT_ARCHIVE_LIMITS, ...options.limits };
  const signal = withTimeout(options.signal, cfg.timeoutMs);
  const fileSize = (await fsp.stat(zipPath)).size;
  const files: ExtractedFile[] = [];
  const ranges: Array<[number, number]> = [];
  let totalBytes = 0;

  try {
    for (const entry of inspection.entries) {
      assertNotAborted(signal, cfg.timeoutMs);
      const target = path.join(destDir, ...entry.path.split('/'));
      if (!target.startsWith(`${destDir}${path.sep}`)) {
        fail(`zip 条目逃出解压目录：${entry.rawName}`, 'unsafe-path');
      }
      if (entry.directory) {
        await fsp.mkdir(target, { recursive: true, mode: 0o755 });
        continue;
      }
      await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
      const dataOffset = await resolveDataOffset(zipPath, entry);
      entry.dataOffset = dataOffset;
      const dataEnd = dataOffset + entry.compressedSize;
      if (dataEnd > fileSize) fail(`zip 条目数据越界：${entry.rawName}`);
      if (dataEnd > inspection.centralDirOffset) {
        fail(`zip 条目数据越过中央目录：${entry.rawName}`);
      }
      ranges.push([dataOffset, dataEnd]);
      options.onProgress?.(entry.path);

      if (entry.compressedSize === 0) {
        // 只有「真正的空 store 条目」可以走快捷路径；声明 size>0 / CRC 非 0 /
        // deflate 但无压缩数据的条目都必须走解码校验，否则等于信任 header
        if (entry.method !== 0 || entry.size !== 0 || entry.crc32 !== 0) {
          fail(`zip 条目缺少压缩数据：${entry.rawName}`, 'integrity');
        }
        await fsp.writeFile(target, Buffer.alloc(0), { flag: 'wx', mode: 0o600 });
        await fsp.chmod(target, entry.mode);
        files.push({ path: entry.path, size: 0, sha256: EMPTY_SHA256, mode: entry.mode });
        continue;
      }
      const meter = new EntryMeter(entry);
      const read = createReadStream(zipPath, { start: dataOffset, end: dataOffset + entry.compressedSize - 1 });
      const write = createWriteStream(target, { flags: 'wx', mode: 0o600 });
      try {
        if (entry.method === 8) {
          await pipeline(read, createInflateRaw(), meter, write, { signal });
        } else {
          await pipeline(read, meter, write, { signal });
        }
      } catch (error) {
        if (error instanceof ArchiveError) throw error;
        if (signal?.aborted) throw abortError(signal, cfg.timeoutMs);
        // zlib 错误属于内容/完整性问题，其余按 IO 处理
        const code = (error as NodeJS.ErrnoException)?.code ?? '';
        throw new ArchiveError(
          `解压失败：${entry.rawName}（${(error as Error).message}）`,
          code.startsWith('Z_') ? 'integrity' : 'io',
        );
      }
      const measured = meter.result();
      if (measured.bytes !== entry.size) {
        fail(`zip 条目实际大小与声明不符：${entry.rawName}`, 'integrity');
      }
      if (measured.crc !== entry.crc32) {
        fail(`zip 条目 CRC 校验失败：${entry.rawName}`, 'integrity');
      }
      totalBytes += measured.bytes;
      if (totalBytes > cfg.totalBytes) {
        fail(`解压后总量超过 ${Math.round(cfg.totalBytes / 1024 / 1024)} MiB 上限`, 'limit');
      }
      await fsp.chmod(target, entry.mode);
      files.push({ path: entry.path, size: entry.size, sha256: measured.sha256, mode: entry.mode });
    }
    // 压缩数据区域不能与其他条目重叠（畸形归档可能让内容互相借用）
    ranges.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < ranges.length; i += 1) {
      if (ranges[i][0] < ranges[i - 1][1]) fail('zip 条目数据区域重叠', 'integrity');
    }
  } finally {
    // 取消/失败时保持 destDir 由调用方清理；这里只确保已打开的写流已关闭（pipeline 负责）
  }

  return { files, totalBytes };
}

/**
 * 读取条目在归档内的文件集合（不含目录），供 manifest 引用校验使用。
 *
 * @param inspection - `inspectArchive` 的结果。
 * @returns 相对路径集合。
 */
export function archiveFileSet(inspection: ArchiveInspection): Set<string> {
  return new Set(inspection.entries.filter((e) => !e.directory).map((e) => e.path));
}
