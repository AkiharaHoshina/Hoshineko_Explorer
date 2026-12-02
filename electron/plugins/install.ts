/**
 * 插件安装的「准备阶段」（P0-C）：把不可信来源变成**通过校验、可原子提升**的目录。
 *
 * 两条入口共用同一套收尾校验：
 * - zip：`inspectArchive`（写盘前校验路径/限额/类型）→ 读 manifest 并做门控 →
 *   解压到 staging → 入口/哈希/权限校验；
 * - 目录：扫描源目录（拒绝符号链接/特殊文件、套用同一组限额）→ 复制到 staging →
 *   同样的收尾校验。
 *
 * 校验失败时 staging 由调用方删除；提升（rename 到插件目录）由 `PluginHost` 负责。
 * 设计文档：`docs/插件工具链设计.md` §7.3 / §7.4。
 */
import { createHash } from 'node:crypto';
import { constants as fsConstants, createReadStream, createWriteStream } from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  ArchiveError,
  DEFAULT_ARCHIVE_LIMITS,
  archiveFileSet,
  extractArchive,
  inspectArchive,
  normalizeArchivePath,
  readArchiveEntry,
  type ArchiveLimits,
  type ExtractedFile,
  type InstallErrorCode,
} from './archive';
import {
  parsePluginManifest,
  unknownManifestIcons,
  unknownManifestPermissions,
  validateManifestStrict,
  type PluginManifest,
} from './manifest';

/** 已落盘文件的统计（目录扫描与 zip 解压共用） */
export interface TreeFile {
  /** 相对插件根目录的 posix 路径 */
  path: string;
  size: number;
  /** 内容 SHA-256（十六进制） */
  sha256: string;
  /** 归一化后的权限（普通文件 0o644；native 入口 0o755） */
  mode: number;
}

/** 安装准备结果 */
export interface PreparedPlugin {
  manifest: PluginManifest;
  /** 面向用户的提示（旧布局、缺失 integrity、未知图标等） */
  warnings: string[];
}

/** 兼容性检查回调（由 `PluginHost` 注入，避免 install 依赖宿主版本来源） */
export type CompatibilityCheck = (manifest: PluginManifest) => { ok: boolean; message?: string };

/** integrity.json 的单条记录 */
interface IntegrityRecord {
  path: string;
  size: number;
  mode: number;
  sha256: string;
}

/** 归档私有快照目录前缀（os.tmpdir 下，安装结束即删） */
const SNAPSHOT_PREFIX = 'hoshineko-plugin-snapshot-';

/**
 * integrity.json 体积上限。
 *
 * 10,000 条记录（路径 + 大小 + 权限 + 64 位十六进制哈希）约 1.2 MiB，
 * 1 MiB 会拒绝 CLI 自己产出的极限包；留 4 MiB 余量。
 */
const INTEGRITY_MAX_BYTES = 4 * 1024 * 1024;

/** 抛出面向用户的安装错误 */
function fail(message: string, code: InstallErrorCode = 'format'): never {
  throw new ArchiveError(message, code);
}

/** 把取消/超时信号映射成带分类的安装错误 */
function signalError(signal: AbortSignal | undefined): ArchiveError {
  const reason = signal?.reason as { name?: string } | undefined;
  if (reason?.name === 'TimeoutError') return new ArchiveError('安装超时', 'timeout');
  return new ArchiveError('安装已取消', 'aborted');
}

/**
 * 读取有大小上限的 UTF-8 文本文件（拒绝符号链接/非普通文件）。
 *
 * @param file - 绝对路径。
 * @param maxBytes - 大小上限。
 * @param label - 错误信息里的名字。
 * @returns 文件内容。
 */
async function readTextLimited(
  file: string,
  maxBytes: number,
  label: string,
  missingCode: InstallErrorCode = 'manifest',
): Promise<string> {
  let stat;
  try {
    stat = await fsp.lstat(file);
  } catch {
    fail(`${label} 不存在`, missingCode);
  }
  if (stat.isSymbolicLink()) fail(`${label} 不能是符号链接`, 'unsafe-path');
  if (!stat.isFile()) fail(`${label} 不是普通文件`, missingCode);
  if (stat.size > maxBytes) fail(`${label} 超过 ${Math.round(maxBytes / 1024)} KiB 上限`, 'limit');
  return fsp.readFile(file, 'utf-8');
}

/**
 * 解析 manifest 文本。
 *
 * @param text - manifest.json 内容。
 * @returns 原始 JSON（未裁剪）。
 */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    fail('manifest.json 不是合法 JSON', 'manifest');
  }
}

/** 计算文件 SHA-256（流式，避免一次性读入大文件） */
async function hashFile(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/**
 * 扫描目录树：拒绝符号链接/特殊文件，套用限额，并计算每个文件的 SHA-256。
 *
 * @param root - 目录绝对路径。
 * @param limits - 限额覆盖。
 * @returns 文件列表（不含目录）。
 */
export async function scanPluginTree(
  root: string,
  limits: Partial<ArchiveLimits> = {},
): Promise<TreeFile[]> {
  const cfg: ArchiveLimits = { ...DEFAULT_ARCHIVE_LIMITS, ...limits };
  const files: TreeFile[] = [];
  let totalBytes = 0;
  let entries = 0;

  const walk = async (dir: string, depth: number): Promise<void> => {
    const items = await fsp.readdir(dir, { withFileTypes: true });
    for (const item of items) {
      entries += 1;
      if (entries > cfg.fileCount) fail(`插件目录条目数超过 ${cfg.fileCount} 个上限`, 'limit');
      const abs = path.join(dir, item.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (depth + 1 > cfg.pathDepth) fail(`插件目录层级超过 ${cfg.pathDepth} 层：${rel}`, 'limit');
      let stat;
      try {
        stat = await fsp.lstat(abs);
      } catch {
        fail(`无法访问插件文件：${rel}`, 'io');
      }
      if (stat.isSymbolicLink()) fail(`插件目录包含符号链接：${rel}`, 'unsafe-path');
      if (stat.isDirectory()) {
        await walk(abs, depth + 1);
        continue;
      }
      if (!stat.isFile()) fail(`插件目录包含特殊文件：${rel}`, 'unsafe-path');
      if (stat.size > cfg.fileBytes) {
        fail(`插件内单个文件超过 ${Math.round(cfg.fileBytes / 1024 / 1024)} MiB 上限：${rel}`, 'limit');
      }
      totalBytes += stat.size;
      if (totalBytes > cfg.totalBytes) {
        fail(`插件目录总量超过 ${Math.round(cfg.totalBytes / 1024 / 1024)} MiB 上限`, 'limit');
      }
      files.push({ path: rel, size: stat.size, sha256: await hashFile(abs), mode: stat.mode & 0o777 });
    }
  };

  let stat;
  try {
    stat = await fsp.lstat(root);
  } catch {
    fail('插件目录不存在');
  }
  if (stat.isSymbolicLink()) fail('插件目录不能是符号链接', 'unsafe-path');
  if (!stat.isDirectory()) fail('插件目录不是目录');
  await walk(root, 0);
  return files;
}

/**
 * 受控复制目录到 staging（目录安装路径）。
 *
 * 与 `scanPluginTree` 的区别：这里在**真正读写数据的过程中**统计字节并响应取消，
 * 而不是先扫描再 `cpSync`——否则「扫描后文件变大」可以绕过限额、复制期间也无法取消。
 * 复制完成后直接返回每个文件的哈希，不需要再扫一遍。
 *
 * @param sourceDir - 源目录。
 * @param destDir - 目标 staging（必须已存在且为空）。
 * @param options - 限额与取消信号。
 * @returns 已复制文件的统计（哈希在复制时计算）。
 */
export async function copyPluginTree(
  sourceDir: string,
  destDir: string,
  options: { limits?: Partial<ArchiveLimits>; signal?: AbortSignal } = {},
): Promise<TreeFile[]> {
  const cfg: ArchiveLimits = { ...DEFAULT_ARCHIVE_LIMITS, ...options.limits };
  const signal = options.signal;
  const files: TreeFile[] = [];
  const directories = new Set<string>();
  let totalBytes = 0;
  let entries = 0;

  const check = (): void => {
    if (signal?.aborted) throw signalError(signal);
  };

  const walk = async (relDir: string): Promise<void> => {
    check();
    const sourceDirPath = path.join(sourceDir, ...relDir.split('/').filter(Boolean));
    const items = await fsp.readdir(sourceDirPath, { withFileTypes: true });
    for (const item of items) {
      check();
      entries += 1;
      if (entries > cfg.fileCount) fail(`插件目录条目数超过 ${cfg.fileCount} 个上限`, 'limit');
      const rel = relDir ? `${relDir}/${item.name}` : item.name;
      const sourcePath = path.join(sourceDirPath, item.name);
      let stat;
      try {
        stat = await fsp.lstat(sourcePath);
      } catch {
        fail(`无法访问插件文件：${rel}`, 'io');
      }
      if (stat.isSymbolicLink()) fail(`插件目录包含符号链接：${rel}`, 'unsafe-path');
      if (stat.isDirectory()) {
        if (rel.split('/').length > cfg.pathDepth) fail(`插件目录层级超过 ${cfg.pathDepth} 层：${rel}`, 'limit');
        directories.add(rel);
        await fsp.mkdir(path.join(destDir, ...rel.split('/')), { recursive: true, mode: 0o755 });
        await walk(rel);
        continue;
      }
      if (!stat.isFile()) fail(`插件目录包含特殊文件：${rel}`, 'unsafe-path');
      if (stat.size > cfg.fileBytes) {
        fail(`插件内单个文件超过 ${Math.round(cfg.fileBytes / 1024 / 1024)} MiB 上限：${rel}`, 'limit');
      }
      const target = path.join(destDir, ...rel.split('/'));
      await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
      const hash = createHash('sha256');
      let written = 0;
      const meter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          written += chunk.length;
          if (written > cfg.fileBytes) {
            callback(new ArchiveError(`复制时单个文件超过上限：${rel}`, 'limit'));
            return;
          }
          totalBytes += chunk.length;
          if (totalBytes > cfg.totalBytes) {
            callback(new ArchiveError(`插件目录总量超过 ${Math.round(cfg.totalBytes / 1024 / 1024)} MiB 上限`, 'limit'));
            return;
          }
          hash.update(chunk);
          callback(null, chunk);
        },
      });
      try {
        await pipeline(createReadStream(sourcePath), meter, createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal });
      } catch (error) {
        if (error instanceof ArchiveError) throw error;
        if (signal?.aborted) throw signalError(signal);
        fail(`复制失败：${rel}（${(error as Error).message}）`, 'io');
      }
      // 复制期间文件被改写（变长/变短）时拒绝，避免「扫描大小」与「实际内容」脱节
      if (written !== stat.size) fail(`复制期间文件大小发生变化：${rel}`, 'io');
      files.push({ path: rel, size: written, sha256: hash.digest('hex'), mode: 0o644 });
    }
  };

  await walk('');
  if (files.length + directories.size > cfg.nodeBudget) {
    fail(`插件目录文件系统节点超过 ${cfg.nodeBudget} 个上限`, 'limit');
  }
  return files;
}

/**
 * 校验 manifest 文本并做兼容性门控（两条安装路径共用）。
 *
 * @param text - manifest.json 内容。
 * @param checkCompatibility - 宿主兼容性检查。
 * @returns 校验后的 manifest 与提示。
 */
export function validateManifestText(
  text: string,
  checkCompatibility: CompatibilityCheck,
): { manifest: PluginManifest; warnings: string[] } {
  const raw = parseJson(text);
  const parsed = parsePluginManifest(raw);
  if (!parsed.ok) fail(parsed.error, 'manifest');
  const strictErrors = validateManifestStrict(raw);
  if (strictErrors.length > 0) fail(`manifest 校验失败：${strictErrors.join('；')}`, 'manifest');
  const manifest = parsed.manifest;
  const compat = checkCompatibility(manifest);
  if (!compat.ok) fail(`不兼容：${compat.message ?? '版本范围不满足'}`, 'incompatible');

  const warnings: string[] = [];
  const unknown = unknownManifestIcons(manifest);
  if (unknown.length > 0) {
    warnings.push(`图标不在当前宿主图标子集内（会显示为文字）：${unknown.join('、')}`);
  }
  const unknownPermissions = unknownManifestPermissions(manifest);
  if (unknownPermissions.length > 0) {
    warnings.push(`权限未在宿主已知表内（仅审计记录）：${unknownPermissions.join('、')}`);
  }
  return { manifest, warnings };
}

/**
 * 读取 staging 目录里的 manifest 并校验（目录安装路径用）。
 *
 * @param stageDir - 已落盘插件目录。
 * @param checkCompatibility - 宿主兼容性检查。
 * @returns 校验后的 manifest 与提示。
 */
export async function loadStagedManifest(
  stageDir: string,
  checkCompatibility: CompatibilityCheck,
): Promise<{ manifest: PluginManifest; warnings: string[] }> {
  const text = await readTextLimited(
    path.join(stageDir, 'manifest.json'),
    DEFAULT_ARCHIVE_LIMITS.manifestBytes,
    'manifest.json',
  );
  return validateManifestText(text, checkCompatibility);
}

/**
 * 校验 manifest 引用的入口文件都存在（且是普通文件）。
 *
 * @param manifest - 已校验 manifest。
 * @param files - 已落盘文件列表。
 * @returns 错误列表（空表示通过）。
 */
export function validateEntryFiles(manifest: PluginManifest, files: TreeFile[]): string[] {
  const present = new Set(files.map((file) => file.path));
  const errors: string[] = [];
  if (!present.has('manifest.json')) errors.push('缺少 manifest.json');
  if (manifest.backend && !present.has(manifest.backend.entry)) {
    errors.push(`后端入口不存在：${manifest.backend.entry}`);
  }
  for (const view of manifest.contributes.views) {
    if (!present.has(view.entry)) errors.push(`视图 ${view.id} 的入口不存在：${view.entry}`);
  }
  return errors;
}

/**
 * 解析并校验 integrity.json（缺失时返回 null）。
 *
 * @param stageDir - 插件目录。
 * @returns 记录列表；文件不存在时为 null。
 */
async function readIntegrity(stageDir: string): Promise<IntegrityRecord[] | null> {
  const file = path.join(stageDir, 'integrity.json');
  let stat;
  try {
    stat = await fsp.lstat(file);
  } catch {
    return null;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) fail('integrity.json 必须是普通文件', 'unsafe-path');
  if (stat.size > INTEGRITY_MAX_BYTES) fail('integrity.json 过大', 'limit');
  const text = await fsp.readFile(file, 'utf-8');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    fail('integrity.json 不是合法 JSON', 'integrity');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('integrity.json 必须是对象', 'integrity');
  const value = raw as Record<string, unknown>;
  if (value.algorithm !== 'sha256') fail('integrity.json 的 algorithm 必须是 sha256', 'integrity');
  if (!Array.isArray(value.files)) fail('integrity.json 缺少 files 数组', 'integrity');
  const records: IntegrityRecord[] = [];
  const seen = new Set<string>();
  for (const [index, item] of value.files.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      fail(`integrity.json files[${index}] 必须是对象`, 'integrity');
    }
    const record = item as Record<string, unknown>;
    if (typeof record.path !== 'string' || !record.path) {
      fail(`integrity.json files[${index}].path 非法`, 'integrity');
    }
    if (record.path.endsWith('/')) {
      fail(`integrity.json 只能记录文件：${record.path}`, 'integrity');
    }
    let normalized: string;
    try {
      normalized = normalizeArchivePath(record.path).path;
    } catch {
      fail(`integrity.json 包含不安全路径：${record.path}`, 'integrity');
    }
    if (normalized === 'integrity.json') fail('integrity.json 不能记录自身', 'integrity');
    if (seen.has(normalized)) fail(`integrity.json 包含重复路径：${normalized}`, 'integrity');
    seen.add(normalized);
    if (typeof record.size !== 'number' || !Number.isInteger(record.size) || record.size < 0) {
      fail(`integrity.json 的 size 非法：${normalized}`, 'integrity');
    }
    if (typeof record.mode !== 'string' || !/^[0-7]{3,4}$/.test(record.mode)) {
      fail(`integrity.json 的 mode 非法：${normalized}`, 'integrity');
    }
    if (typeof record.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(record.sha256)) {
      fail(`integrity.json 的 sha256 非法：${normalized}`, 'integrity');
    }
    records.push({
      path: normalized,
      size: record.size,
      mode: parseInt(record.mode, 8),
      sha256: record.sha256.toLowerCase(),
    });
  }
  return records;
}

/**
 * 收尾校验：入口存在、native 执行位、integrity 哈希与文件集合。
 *
 * 会就地调整 native 入口权限（0644 → 0755），并把 `files` 的 mode 更新为最终值。
 *
 * @param stageDir - 插件目录。
 * @param manifest - 已校验 manifest。
 * @param files - 已落盘文件列表（原地更新 mode）。
 * @returns 提示（缺失 integrity 等）。
 */
export async function finalizeStagedTree(
  stageDir: string,
  manifest: PluginManifest,
  files: TreeFile[],
  options: { signal?: AbortSignal } = {},
): Promise<string[]> {
  const checkAbort = (): void => {
    if (options.signal?.aborted) throw signalError(options.signal);
  };
  const warnings: string[] = [];
  const entryErrors = validateEntryFiles(manifest, files);
  if (entryErrors.length > 0) fail(entryErrors.join('；'), 'manifest');

  // 权限归一：普通文件 0644；只给声明过的 native 后端入口执行位
  const nativeEntry = manifest.backend?.kind === 'native' ? manifest.backend.entry : null;
  for (const file of files) {
    checkAbort();
    file.mode = file.path === nativeEntry ? 0o755 : 0o644;
    await fsp.chmod(path.join(stageDir, ...file.path.split('/')), file.mode);
  }

  const records = await readIntegrity(stageDir);
  if (!records) {
    warnings.push('插件包没有 integrity.json（旧包，未校验文件哈希）');
    return warnings;
  }

  // integrity.json 记录的是「除自己之外」的文件（CLI 同款约定）
  const contentFiles = files.filter((file) => file.path !== 'integrity.json');
  const byPath = new Map(contentFiles.map((file) => [file.path, file]));
  const listed = new Set(records.map((record) => record.path));
  const missing = records.filter((record) => !byPath.has(record.path));
  if (missing.length > 0) {
    fail(`integrity.json 列出的文件不存在：${missing.map((r) => r.path).join('、')}`, 'integrity');
  }
  const unlisted = contentFiles.filter((file) => !listed.has(file.path));
  if (unlisted.length > 0) {
    fail(`插件包含 integrity.json 未列出的文件：${unlisted.map((f) => f.path).join('、')}`, 'integrity');
  }
  for (const record of records) {
    checkAbort();
    const file = byPath.get(record.path);
    if (!file) continue; // 上面已处理
    if (record.size !== file.size) {
      fail(`文件大小与 integrity.json 不符：${record.path}`, 'integrity');
    }
    if (record.sha256 !== file.sha256) {
      fail(`文件哈希与 integrity.json 不符：${record.path}`, 'integrity');
    }
    if (record.mode !== file.mode) {
      fail(
        `文件权限与 integrity.json 不符：${record.path}（声明 ${record.mode.toString(8)}，安装约定 ${file.mode.toString(8)}）`,
        'integrity',
      );
    }
  }
  return warnings;
}

/**
 * 把归档复制成私有快照（0600，临时目录），后续所有读取都只碰快照。
 *
 * 安装器会多次按偏移重新打开 zip（中央目录、manifest、各条目数据）；如果用户
 * 或同步工具在安装期间替换源文件，「中央目录来自 A、数据来自 B」会得到无法解释的
 * 结果。快照把来源钉死，代价是一次 ≤50 MiB 的复制。
 *
 * @param zipPath - 用户选择的归档路径。
 * @param limits - 限额（先于复制做大小检查）。
 * @returns 快照路径与清理函数。
 */
async function snapshotArchive(
  zipPath: string,
  limits: Partial<ArchiveLimits> = {},
  signal?: AbortSignal,
): Promise<{ path: string; dispose: () => Promise<void> }> {
  const cfg: ArchiveLimits = { ...DEFAULT_ARCHIVE_LIMITS, ...limits };
  const checkAbort = (): void => {
    if (signal?.aborted) throw signalError(signal);
  };
  checkAbort();

  // O_NOFOLLOW：拒绝「最后一段是符号链接」的源包；打开后所有读取都基于该句柄，
  // 复制期间即使路径被替换也不会读到另一个文件
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let source;
  try {
    source = await fsp.open(zipPath, flags);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') fail('插件包不存在或无法访问', 'not-found');
    if (code === 'ELOOP') fail('插件包不能是符号链接', 'unsafe-path');
    fail(`读取插件包失败：${(error as Error).message}`, 'io');
  }
  let dir: string | null = null;
  try {
    const stat = await source.stat();
    if (!stat.isFile()) fail('插件包不是普通文件');
    if (stat.size > cfg.archiveBytes) {
      fail(`插件包超过 ${Math.round(cfg.archiveBytes / 1024 / 1024)} MiB 上限`, 'limit');
    }
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), SNAPSHOT_PREFIX));
    const snapshot = path.join(dir, 'plugin.zip');
    let target;
    try {
      target = await fsp.open(snapshot, 'wx', 0o600);
    } catch (error) {
      fail(`创建安装快照失败：${(error as Error).message}`, 'io');
    }
    try {
      const chunk = Buffer.alloc(1024 * 1024);
      let copied = 0;
      let offset = 0;
      for (;;) {
        checkAbort();
        const { bytesRead } = await source.read(chunk, 0, chunk.length, offset);
        if (bytesRead === 0) break;
        copied += bytesRead;
        if (copied > cfg.archiveBytes) {
          fail(`插件包超过 ${Math.round(cfg.archiveBytes / 1024 / 1024)} MiB 上限`, 'limit');
        }
        await target.write(chunk.subarray(0, bytesRead));
        offset += bytesRead;
      }
      if (copied !== stat.size) {
        fail('插件包在复制期间发生变化（大小不一致）', 'io');
      }
    } finally {
      await target.close().catch(() => {});
    }
    return {
      path: snapshot,
      dispose: async () => {
        if (dir) await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      },
    };
  } catch (error) {
    if (dir) await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    throw error;
  } finally {
    await source.close().catch(() => {});
  }
}

/**
 * 把 zip 校验并解压到 staging，返回已通过门控的 manifest 与提示。
 *
 * @param options - zip 路径、staging 目录、取消信号、进度回调与兼容性检查。
 * @returns manifest 与提示。
 */
export async function prepareArchiveToStage(options: {
  zipPath: string;
  stageDir: string;
  signal?: AbortSignal;
  limits?: Partial<ArchiveLimits>;
  checkCompatibility: CompatibilityCheck;
  /** 解压进度（文件名；测试/诊断用） */
  onProgress?: (file: string) => void;
}): Promise<PreparedPlugin> {
  const snapshot = await snapshotArchive(options.zipPath, options.limits, options.signal);
  try {
    const inspection = await inspectArchive(snapshot.path, options.limits);
    const manifestText = (await readArchiveEntry(snapshot.path, inspection.manifestEntry)).toString('utf-8');
    const { manifest, warnings: manifestWarnings } = validateManifestText(manifestText, options.checkCompatibility);

    // 归档内的入口引用必须真实存在（写盘前就能判断）
    const archiveFiles = archiveFileSet(inspection);
    const archiveEntries: TreeFile[] = [...archiveFiles].map((file) => ({
      path: file,
      size: 0,
      sha256: '',
      mode: 0o644,
    }));
    const entryErrors = validateEntryFiles(manifest, archiveEntries);
    if (entryErrors.length > 0) fail(entryErrors.join('；'), 'manifest');

    const extracted = await extractArchive(snapshot.path, inspection, options.stageDir, {
      limits: options.limits,
      signal: options.signal,
      onProgress: options.onProgress,
    });
    const files: TreeFile[] = extracted.files.map((file: ExtractedFile) => ({ ...file }));
    // 解压后从 staging 重新读取 manifest 作为权威（防止快照之外的路径改写 manifest）
    const staged = await loadStagedManifest(options.stageDir, options.checkCompatibility);
    const warnings = [...new Set([
      ...inspection.warnings,
      ...manifestWarnings,
      ...staged.warnings,
      ...(await finalizeStagedTree(options.stageDir, staged.manifest, files, { signal: options.signal })),
    ])];
    return { manifest: staged.manifest, warnings };
  } finally {
    await snapshot.dispose();
  }
}
