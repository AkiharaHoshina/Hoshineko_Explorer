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
import { createReadStream } from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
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
} from './archive';
import {
  parsePluginManifest,
  unknownManifestIcons,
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

/** integrity.json 体积上限 */
const INTEGRITY_MAX_BYTES = 1024 * 1024;

/** 抛出面向用户的安装错误 */
function fail(message: string, code: 'format' | 'limit' | 'unsafe-path' | 'integrity' | 'io' | 'aborted' = 'format'): never {
  throw new ArchiveError(message, code);
}

/**
 * 读取有大小上限的 UTF-8 文本文件（拒绝符号链接/非普通文件）。
 *
 * @param file - 绝对路径。
 * @param maxBytes - 大小上限。
 * @param label - 错误信息里的名字。
 * @returns 文件内容。
 */
async function readTextLimited(file: string, maxBytes: number, label: string): Promise<string> {
  let stat;
  try {
    stat = await fsp.lstat(file);
  } catch {
    fail(`${label} 不存在`);
  }
  if (stat.isSymbolicLink()) fail(`${label} 不能是符号链接`, 'unsafe-path');
  if (!stat.isFile()) fail(`${label} 不是普通文件`);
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
    fail('manifest.json 不是合法 JSON');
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
  if (!parsed.ok) fail(parsed.error);
  const strictErrors = validateManifestStrict(raw);
  if (strictErrors.length > 0) fail(`manifest 校验失败：${strictErrors.join('；')}`);
  const manifest = parsed.manifest;
  const compat = checkCompatibility(manifest);
  if (!compat.ok) fail(`不兼容：${compat.message ?? '版本范围不满足'}`);

  const warnings: string[] = [];
  const unknown = unknownManifestIcons(manifest);
  if (unknown.length > 0) {
    warnings.push(`图标不在当前宿主图标子集内（会显示为文字）：${unknown.join('、')}`);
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
): Promise<string[]> {
  const warnings: string[] = [];
  const entryErrors = validateEntryFiles(manifest, files);
  if (entryErrors.length > 0) fail(entryErrors.join('；'));

  // 权限归一：普通文件 0644；只给声明过的 native 后端入口执行位
  const nativeEntry = manifest.backend?.kind === 'native' ? manifest.backend.entry : null;
  for (const file of files) {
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
 * 把 zip 校验并解压到 staging，返回已通过门控的 manifest 与提示。
 *
 * @param options - zip 路径、staging 目录、取消信号与兼容性检查。
 * @returns manifest 与提示。
 */
export async function prepareArchiveToStage(options: {
  zipPath: string;
  stageDir: string;
  signal?: AbortSignal;
  limits?: Partial<ArchiveLimits>;
  checkCompatibility: CompatibilityCheck;
}): Promise<PreparedPlugin> {
  const inspection = await inspectArchive(options.zipPath, options.limits);
  const manifestText = (await readArchiveEntry(options.zipPath, inspection.manifestEntry)).toString('utf-8');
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
  if (entryErrors.length > 0) fail(entryErrors.join('；'));

  const extracted = await extractArchive(options.zipPath, inspection, options.stageDir, {
    limits: options.limits,
    signal: options.signal,
  });
  const files: TreeFile[] = extracted.files.map((file: ExtractedFile) => ({ ...file }));
  const warnings = [...inspection.warnings, ...manifestWarnings];
  warnings.push(...(await finalizeStagedTree(options.stageDir, manifest, files)));
  return { manifest, warnings };
}
