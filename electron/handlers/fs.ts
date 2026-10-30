import { ipcMain, app, shell } from 'electron';
import path from 'path';
import { promises as fs } from 'fs';
import { promisify } from 'util';
import { exec, execFile, spawn, type ChildProcess } from 'child_process';
import { detectMimeBatch, detectMime } from '../fsUtils';
import { getMountMap, resolveAccessibleParent, getExecError } from '../shared';
import { readOpenRule } from '../openRules';
import { launchWithApp } from '../openLaunch';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

/** 文本预览大小上限（512 KiB）：超过此大小的文件不在预览面板渲染文本 */
const PREVIEW_TEXT_MAX_BYTES = 512 * 1024;

/** 归档内容列表条目数上限：超过则截断并标记 truncated */
const ARCHIVE_LIST_MAX_ENTRIES = 5000;

/** 目录大小计算（du -sb）超时：超过即杀掉并返回 TIMEOUT */
const DU_TIMEOUT_MS = 10_000;

/**
 * 当前活跃的 du 子进程（全局同一时刻只允许一个）。
 * requestId 为渲染进程可选的请求标识（团体属性对话框生成，用于
 * 关闭对话框时定向取消统计——避免误杀其他窗口刚发起的 du）。
 * targetPath 为 du 实际统计的目标路径（设备卸载前按挂载点前缀
 * 取消统计用）；finish 为该请求的落定函数——cancelDirectorySizeUnder
 * 杀进程后立即以 KILLED 落定，不等待可能延迟到位的 close 事件
 * （慢速盘上 du 处于 D 状态时 SIGKILL 被内核挂起、close 迟迟不来）。
 */
let activeDu: {
  child: ChildProcess;
  targetPath: string;
  requestId?: string;
  finish: (r: DirSizeResult) => void;
} | null = null;

/**
 * 所有曾 spawn 的 du 进程（pid → 目标路径）：含已超时/切换被杀但仍
 * 存活于进程表的残留进程（D 状态 SIGKILL 挂起期间 close 未触发、
 * activeDu 已清空——此类进程的文件 fd 仍会 pin 挂载点导致 umount
 * EBUSY）。设备卸载前 cancelDirectorySizeUnder 按前缀逐个追杀；
 * 进程真正退出时由 close 事件移除条目。
 */
const duProcesses = new Map<number, string>();

/**
 * 取消目标路径位于挂载点 prefix 下的全部目录大小统计（设备卸载/弹出
 * 前由 main.ts releaseDevicePins 调用）：du 打开的目录 fd 会 pin 挂载
 * 点，不杀则 umount 报 target is busy——用户反馈：属性对话框发起的
 * du 卡在慢速 U 盘上导致设备无法卸载（du 处于 D 状态时 10s 超时的
 * SIGKILL 被内核挂起、进程残留数分钟持续占用设备）。
 *
 * - activeDu：杀进程并立即以 KILLED 落定请求（不等待可能延迟的
 *   close 事件，防渲染层 promise 悬挂）；
 * - duProcesses：按 pid 追杀已超时/切换清出 activeDu 的残留进程
 *   （D 状态 SIGKILL 挂起期间 close 未触发，只能凭登记表按 pid 补杀）。
 * 幂等：重复调用、进程已退出均静默。
 *
 * @param prefix - 挂载点路径（匹配该路径本身与其下任意深度子路径）
 */
export function cancelDirectorySizeUnder(prefix: string): void {
  const isUnder = (p: string): boolean => {
    if (p === prefix) return true;
    const base = prefix.endsWith(path.sep) ? prefix : prefix + path.sep;
    return p.startsWith(base);
  };
  if (activeDu && isUnder(activeDu.targetPath)) {
    try {
      activeDu.child.kill('SIGKILL');
    } catch {
      // 子进程已退出
    }
    activeDu.finish({ success: false, code: 'KILLED' });
  }
  for (const [pid, target] of duProcesses) {
    if (pid > 0 && isUnder(target)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // 进程已退出
      }
    }
  }
}

/** system:get-directory-size 的返回结构 */
type DirSizeResult =
  | { success: true; size: number }
  | { success: false; code: 'TIMEOUT' | 'KILLED' | 'FAILED' };

/** 归档内容列表单次超时：超过即杀进程组并返回 TIMEOUT */
const ARCHIVE_LIST_TIMEOUT_MS = 30_000;

/**
 * 当前活跃的归档列表子进程（全局同一时刻只允许一个）。
 * pgid 为进程组 id（spawn 时 detached:true → 子进程 pid 即组长），
 * requestId 为渲染进程生成的请求标识（切文件取消时定向匹配）。
 */
let activeArchiveList: { requestId: string | null; pgid: number } | null = null;

/**
 * SIGKILL 杀掉归档列表进程组：detached spawn 使列表工具成为组长，
 * 组内一并包含 tar/unzip 派生的 xz/gzip/bzip2 等解压孙进程——
 * 只杀父进程会遗留孤儿解压进程继续消耗 CPU。
 *
 * @param pgid - 进程组 id
 */
function killArchiveGroup(pgid: number): void {
  if (!pgid) return;
  try {
    process.kill(-pgid, 'SIGKILL');
  } catch {
    // 进程组已退出
  }
}

/** fs:list-archive 的返回结构（KILLED = 切换文件/取消时被终止） */
type ArchiveListResult =
  | { success: true; entries: string[]; truncated: boolean; total: number | null }
  | { success: false; code: 'INVALID_PATH' | 'NOT_FILE' | 'UNSUPPORTED' | 'NO_TOOL' | 'READ_FAILED' | 'TIMEOUT' | 'KILLED'; error?: string };

/**
 * 以 spawn 运行归档列表工具并流式收集条目（fs:list-archive 的执行体）。
 *
 * 资源控制：
 * - detached:true 建立独立进程组，终止时 SIGKILL 整组（解压孙进程
 *   一并杀掉，不留孤儿进程）；
 * - 收集满 ARCHIVE_LIST_MAX_ENTRIES + 1 条立即杀组返回 truncated
 *   （预览只需要这么多条目，无需继续解压整个归档；此时 total 为 null）；
 * - 超时（默认 30s）杀组返回 TIMEOUT；
 * - 被外部杀组（新请求接管 / fs:cancel-archive-list）时返回 KILLED。
 *
 * 测试缝隙（环境变量，缺省完全无影响）：
 * - HOSHINEKO_ARCHIVE_TIMEOUT_MS：覆盖超时阈值（e2e 用短超时确定性
 *   测 TIMEOUT 路径）；
 * - HOSHINEKO_ARCHIVE_STALL_MS：列表命令前先 sleep——真实小归档瞬间
 *   完成，无法确定性制造「仍在运行」状态来测杀死/早停路径。
 *
 * @param command - 列表工具命令
 * @param args - 命令参数（最后一个为归档路径）
 * @param parse - 行 → 条目名解析器（返回 null 跳过该行）
 * @param requestId - 渲染进程请求 id（取消时定向匹配；null 不参与匹配）
 * @returns 永不 reject——spawn 失败经 'error' 事件落定为 READ_FAILED
 */
function runArchiveListing(
  command: string,
  args: string[],
  parse: (line: string) => string | null,
  requestId: string | null,
): Promise<ArchiveListResult> {
  return new Promise<ArchiveListResult>((resolve) => {
    const timeoutMs = Number(process.env.HOSHINEKO_ARCHIVE_TIMEOUT_MS) || ARCHIVE_LIST_TIMEOUT_MS;
    const stallMs = Number(process.env.HOSHINEKO_ARCHIVE_STALL_MS) || 0;
    const child = stallMs > 0
      ? spawn('sh', ['-c', `sleep ${stallMs / 1000}; exec "$0" "$@"`, command, ...args], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
      : spawn(command, args, { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const pid = child.pid ?? 0;
    activeArchiveList = { requestId, pgid: pid };

    let buf = '';
    let settled = false;
    /** 本函数自身触发的杀组（超时/早停），与外部杀组（KILLED）区分 */
    let selfKilled = false;
    const entries: string[] = [];

    /** 防重入落定：清除定时器、解除活跃引用后只 resolve 一次 */
    const finish = (r: ArchiveListResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (activeArchiveList?.pgid === pid) activeArchiveList = null;
      resolve(r);
    };

    const timer = setTimeout(() => {
      selfKilled = true;
      killArchiveGroup(pid);
      finish({ success: false, code: 'TIMEOUT' });
    }, timeoutMs);

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      buf += chunk;
      let idx: number;
      while (!settled && (idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        const entry = parse(line.trim());
        if (entry !== null) entries.push(entry);
        if (entries.length > ARCHIVE_LIST_MAX_ENTRIES) {
          // 条目足够展示：立即杀组返回，不再解压整个归档
          selfKilled = true;
          killArchiveGroup(pid);
          finish({ success: true, entries: entries.slice(0, ARCHIVE_LIST_MAX_ENTRIES), truncated: true, total: null });
          return;
        }
      }
    });

    child.on('error', (err) => {
      finish({ success: false, code: 'READ_FAILED', error: err.message });
    });

    child.on('close', (code, signal) => {
      if (settled || selfKilled) return;
      if (signal !== null) {
        // 被外部（新请求接管或 cancel）杀组
        finish({ success: false, code: 'KILLED' });
        return;
      }
      if (code !== 0) {
        finish({ success: false, code: 'READ_FAILED', error: `exited with code ${code}` });
        return;
      }
      // 自然退出：收尾缓冲中最后一行（无换行符的尾部）
      if (buf.trim()) {
        const entry = parse(buf.trim());
        if (entry !== null) entries.push(entry);
      }
      const truncated = entries.length > ARCHIVE_LIST_MAX_ENTRIES;
      finish({
        success: true,
        entries: entries.slice(0, ARCHIVE_LIST_MAX_ENTRIES),
        truncated,
        total: truncated ? null : entries.length,
      });
    });
  });
}

/** zip 系 mime（unzip -Z1 可列） */
const ZIP_MIMES = new Set(['application/zip', 'application/x-zip-compressed', 'application/java-archive']);
/** tar/压缩流系 mime（tar -tf 可列） */
const TAR_MIMES = new Set(['application/x-tar', 'application/gzip', 'application/x-gzip', 'application/x-xz', 'application/x-bzip2']);

/** 检查命令是否可执行（`command -v`，POSIX 兼容） */
async function commandExists(cmd: string): Promise<boolean> {
  try {
    await execFileAsync('sh', ['-c', `command -v "${cmd}"`], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

/** Virtual filesystems where MIME detection via `file` command is wasteful */
const VIRTUAL_FS_TYPES = new Set([
  'proc', 'sysfs', 'devtmpfs', 'devpts',
  'debugfs', 'tracefs', 'securityfs', 'configfs',
  'cgroup', 'cgroup2', 'pstore', 'bpf',
  'hugetlbfs', 'mqueue', 'fusectl',
]);

/**
 * Find the filesystem type for a given path by longest mountpoint prefix match.
 * Returns null if no mountpoint covers the path.
 */
function resolveFstype(
  mountMap: Map<string, { source: string; fstype: string }>,
  targetPath: string,
): string | null {
  let best: string | null = null;
  let bestLen = 0;
  for (const [mp, info] of mountMap) {
    const mpLen = mp.length;
    if (mpLen > bestLen && (targetPath === mp || targetPath.startsWith(mp + '/'))) {
      best = info.fstype;
      bestLen = mpLen;
    }
  }
  return best;
}

/**
 * Build a Map from home directory path → `{ username, uid }` by parsing
 * `/etc/passwd`. Falls back to `getent passwd` if the file read fails
 * (e.g. in NIS/LDAP environments where not all users are in `/etc/passwd`).
 *
 * Entries with home directory `/` (root) are excluded to avoid treating
 * system accounts as "home directory" owners of the entire filesystem.
 *
 * Memoized at module level — the map does not change during the app
 * lifetime, so we read it once and reuse across all `listDirectoryContents`
 * calls.
 */
/**
 * Cached `/etc/passwd` derived maps:
 * - `homeMap`: home directory path → `{ username, uid }`
 * - `uidMap`: numeric UID → username
 */
let _passwdMaps: {
  homeMap: Map<string, { username: string; uid: number }>;
  uidMap: Map<number, string>;
} | undefined;

/**
 * Build the passwd-derived maps by parsing `/etc/passwd`. Falls back to
 * `getent passwd` if the file read fails (e.g. in NIS/LDAP environments
 * where not all users are in `/etc/passwd`).
 *
 * Entries with home directory `/` (root) are excluded from `homeMap` to
 * avoid treating system accounts as "home directory" owners of the entire
 * filesystem, but their UID→username mapping is kept in `uidMap`.
 *
 * Memoized at module level — the maps do not change during the app
 * lifetime, so we read once and reuse across all `listDirectoryContents`
 * calls.
 */
async function getPasswdMaps(): Promise<{
  homeMap: Map<string, { username: string; uid: number }>;
  uidMap: Map<number, string>;
}> {
  if (_passwdMaps) return _passwdMaps;

  const homeMap = new Map<string, { username: string; uid: number }>();
  const uidMap = new Map<number, string>();
  let content: string;

  try {
    content = await fs.readFile('/etc/passwd', 'utf-8');
  } catch {
    try {
      const { stdout } = await execAsync('getent passwd');
      content = stdout;
    } catch {
      _passwdMaps = { homeMap, uidMap };
      return _passwdMaps;
    }
  }

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const fields = trimmed.split(':');
    if (fields.length < 7) continue;
    const username = fields[0];
    const uid = parseInt(fields[2], 10);
    const home = fields[5];
    if (!username || isNaN(uid)) continue;
    uidMap.set(uid, username);
    if (!home || home === '/') continue;
    homeMap.set(home, { username, uid });
  }

  _passwdMaps = { homeMap, uidMap };
  return _passwdMaps;
}

async function getPasswdHomeMap(): Promise<Map<string, { username: string; uid: number }>> {
  return (await getPasswdMaps()).homeMap;
}

/** Cached GID → group name map parsed from `/etc/group` */
let _groupGidMap: Map<number, string> | undefined;

/**
 * Build a GID → group name map by parsing `/etc/group`. Falls back to
 * `getent group` if the file read fails. Memoized at module level.
 */
async function getGroupGidMap(): Promise<Map<number, string>> {
  if (_groupGidMap) return _groupGidMap;

  const map = new Map<number, string>();
  let content: string;

  try {
    content = await fs.readFile('/etc/group', 'utf-8');
  } catch {
    try {
      const { stdout } = await execAsync('getent group');
      content = stdout;
    } catch {
      _groupGidMap = map;
      return map;
    }
  }

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const fields = trimmed.split(':');
    if (fields.length < 3) continue;
    const name = fields[0];
    const gid = parseInt(fields[2], 10);
    if (!name || isNaN(gid)) continue;
    map.set(gid, name);
  }

  _groupGidMap = map;
  return map;
}

/**
 * Process items with a concurrency limit, preserving input order.
 *
 * Spawning thousands of parallel filesystem operations saturates the
 * UV thread pool and causes severe contention.  This worker-pool pattern
 * keeps at most `concurrency` operations in-flight simultaneously.
 *
 * @returns Results in the same order as `items` (nulls preserved).
 */
async function processWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  processor: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < items.length) {
      const i = nextIndex++;
      results[i] = await processor(items[i], i);
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    () => worker(),
  );
  await Promise.all(workers);
  return results;
}

/**
 * Lists all entries under `targetPath` with full metadata.
 *
 * **Phase 1 — readdir**: Enumerate directory entries via
 * `fs.readdir({ withFileTypes: true })`.
 *
 * **Phase 2 — Per-entry classification** (concurrency-limited, batch MIME):
 * - Processed with {@link processWithConcurrency} (limit 16) to avoid
 *   UV thread-pool saturation.
 * - Special files (block, char, fifo, socket) are classified with `inode/*`
 *   MIME types. Block devices additionally query `/sys/class/block/` for
 *   partition/DM status (→ `isMountable`, `canAutoMount`) and `/sys/block/`
 *   for removable status (→ `isExternal`, `parentDisk`).
 * - Symlinks are resolved with `fs.readlink`, then `fs.stat` on the resolved
 *   target to get the real target's metadata. Broken symlinks (`ENOENT`) are
 *   reported with `mime: "inode/symlink"`.
 * - Regular files/directories get size/mtime via `fs.stat`.
 * - MIME detection is deferred: all paths needing MIME are collected and
 *   resolved in a single batched `detectMimeBatch` call (which internally
 *   batches `file --mime-type` commands).
 *
 * **Phase 3 — Device ↔ mount map**: Parse `/proc/mounts` (via
 * `getMountMap`) and index by device source path. Device-path symlink
 * resolution (e.g. `/dev/disk/by-uuid/...` → `/dev/sda1`) happens in
 * parallel via `Promise.all`.
 *
 * **Phase 4 — Enrich entries with mount info** (second pass):
 * - Directories matching a mountpoint get `isMountpoint`, `mountSource`,
 *   `mountFstype`.
 * - Entries with a `devicePath` or `symlinkTarget` that match a device in the
 *   mount map get `mountFstype` and `mountedAt`.
 * - Block device symlinks in `/dev` get `isMountable`, `canAutoMount`, and
 *   `isExternal` computed from `/sys/class/block/<targetName>` and
 *   `/sys/block/<targetName>`.
 *
 * **Phase 5 — Enrich entries with home directory owner info** (third pass):
 * - Parse `/etc/passwd` (with `getent passwd` fallback for NIS/LDAP) into a
 *   Map keyed by home directory path.
 * - For each entry whose `path` matches a home directory, set `homeOwner`
 *   (username) and `homeOwnerUid` (numeric UID).
 *
 * @returns Filtered array (null entries removed) of file entry objects
 * matching the `IFile` shape.
 */
async function listDirectoryContents(targetPath: string): Promise<{
  name: string; path: string; isDirectory: boolean; size: number; mtime: Date; mime: string | null;
  symlinkTarget?: string; isMountpoint?: boolean; mountSource?: string; mountFstype?: string; devicePath?: string; isMountable?: boolean; parentDisk?: string; isExternal?: boolean; mountedAt?: string; canAutoMount?: boolean; homeOwner?: string; homeOwnerUid?: number; mode?: number; uid?: number; gid?: number; userName?: string; groupName?: string;
}[]> {
  const entries = await fs.readdir(targetPath, { withFileTypes: true });

  // Build mount map before processing entries so we can skip MIME detection
  // on virtual filesystems where `file --mime-type` would be wasteful
  const mountMap = await getMountMap();
  const targetFstype = resolveFstype(mountMap, targetPath);
  const skipMime = targetFstype !== null && VIRTUAL_FS_TYPES.has(targetFstype);

  // ── Phase 2: Classify entries with concurrency limit ──────────
  // MIME detection is deferred: we store the path that needs MIME
  // in `_mimePath` and resolve all of them at once in Phase 2b.

  interface ClassifiedEntry {
    name: string; path: string; isDirectory: boolean; size: number; mtime: Date; mime: string | null;
    symlinkTarget?: string; devicePath?: string; isMountable?: boolean;
    parentDisk?: string; isExternal?: boolean; canAutoMount?: boolean;
    /** Non-null when this entry needs batch MIME detection on this path */
    _mimePath?: string;
    /** Set in Phase 4 — mount enrichment */
    isMountpoint?: boolean; mountSource?: string; mountFstype?: string; mountedAt?: string;
    /** Set in Phase 5 — home directory owner enrichment */
    homeOwner?: string; homeOwnerUid?: number;
    /** Permissions bits (`mode & 0o777`) from `fs.stat` */
    mode?: number;
    /** Numeric owner UID from `fs.stat` */
    uid?: number;
    /** Numeric group GID from `fs.stat` */
    gid?: number;
    /** Owner username resolved from UID in Phase 6 */
    userName?: string;
    /** Group name resolved from GID in Phase 6 */
    groupName?: string;
  }

  const results = await processWithConcurrency(entries, 16, async (entry): Promise<ClassifiedEntry | null> => {
    try {
      const fullPath = path.join(targetPath, entry.name);
      const isSymlink = entry.isSymbolicLink();
      const isBlock = entry.isBlockDevice();
      const isChar = entry.isCharacterDevice();
      const isFIFO = entry.isFIFO();
      const isSock = entry.isSocket();
      const isSpecial = isBlock || isChar || isFIFO || isSock;

      if (isSpecial) {
        let mime: string;
        if (isBlock) mime = 'inode/blockdevice';
        else if (isChar) mime = 'inode/chardevice';
        else if (isFIFO) mime = 'inode/fifo';
        else mime = 'inode/socket';
        let isMountable: boolean | undefined;
        let parentDisk: string | undefined;
        let isExternal: boolean | undefined;
        let canAutoMount: boolean | undefined;
        if (isBlock) {
          const hasPartition = await fs.access(`/sys/class/block/${entry.name}/partition`).then(() => true).catch(() => false);
          const hasDm = await fs.access(`/sys/class/block/${entry.name}/dm/`).then(() => true).catch(() => false);
          isMountable = hasPartition || hasDm;
          canAutoMount = isMountable && !hasDm;

          let diskNameForExternal = entry.name;
          if (hasPartition) {
            try {
              const linkTarget = await fs.readlink(`/sys/class/block/${entry.name}`);
              const segments = linkTarget.split('/').filter(Boolean);
              if (segments.length >= 2) {
                const parentName = segments[segments.length - 2];
                if (parentName && parentName !== entry.name) {
                  parentDisk = `/dev/${parentName}`;
                  diskNameForExternal = parentName;
                }
              }
            } catch { /* continue */ }
          }

          try {
            const removable = await fs.readFile(`/sys/block/${diskNameForExternal}/removable`, 'utf-8');
            isExternal = removable.trim() === '1';
          } catch { /* continue */ }
          if (!isExternal) {
            try {
              const link = await fs.readlink(`/sys/block/${diskNameForExternal}`);
              isExternal = link.includes('usb');
            } catch { /* continue */ }
          }
        }
        return {
          name: entry.name,
          path: fullPath,
          isDirectory: false,
          size: 0,
          mtime: new Date(0),
          mime,
          devicePath: isBlock ? fullPath : undefined,
          isMountable,
          parentDisk,
          isExternal,
          canAutoMount,
        };
      }

      if (isSymlink) {
        let symlinkTarget: string | undefined;
        try {
          const rawTarget = await fs.readlink(fullPath);
          symlinkTarget = path.resolve(path.dirname(fullPath), rawTarget);
        } catch {
          return null;
        }

        if (symlinkTarget) {
          try {
            const stats = await fs.stat(fullPath);
            if (stats.isDirectory()) {
              return {
                name: entry.name, path: fullPath, isDirectory: true,
                size: stats.size, mtime: stats.mtime,
                mime: 'inode/directory', symlinkTarget,
                mode: stats.mode & 0o777, uid: stats.uid, gid: stats.gid,
              };
            }
            if (stats.isBlockDevice() || stats.isCharacterDevice() ||
                stats.isFIFO() || stats.isSocket()) {
              let mime: string | null;
              if (stats.isBlockDevice()) mime = 'inode/blockdevice';
              else if (stats.isCharacterDevice()) mime = 'inode/chardevice';
              else if (stats.isFIFO()) mime = 'inode/fifo';
              else mime = 'inode/socket';
              return {
                name: entry.name, path: fullPath, isDirectory: false,
                size: stats.size, mtime: stats.mtime,
                mime, symlinkTarget,
              };
            }
            // Regular file via symlink → defer MIME to batch
            return {
              name: entry.name, path: fullPath, isDirectory: false,
              size: stats.size, mtime: stats.mtime,
              mime: skipMime ? null : undefined as unknown as string | null,
              symlinkTarget,
              _mimePath: skipMime ? undefined : symlinkTarget,
              mode: stats.mode & 0o777, uid: stats.uid, gid: stats.gid,
            };
          } catch (err) {
            const code = (err as NodeJS.ErrnoException).code;
            if (code === 'ENOENT') {
              return {
                name: entry.name, path: fullPath, isDirectory: false,
                size: 0, mtime: new Date(0),
                mime: 'inode/symlink', symlinkTarget,
              };
            }
            return {
              name: entry.name, path: fullPath, isDirectory: false,
              size: 0, mtime: new Date(0),
              mime: null, symlinkTarget,
            };
          }
        }
        return null;
      }

      // Regular file or directory
      const stats = await fs.stat(fullPath);
      if (entry.isDirectory()) {
        return {
          name: entry.name, path: fullPath, isDirectory: true,
          size: stats.size, mtime: stats.mtime,
          mime: 'inode/directory',
          mode: stats.mode & 0o777, uid: stats.uid, gid: stats.gid,
        };
      }
      return {
        name: entry.name, path: fullPath, isDirectory: false,
        size: stats.size, mtime: stats.mtime,
        mime: skipMime ? null : undefined as unknown as string | null,
        _mimePath: skipMime ? undefined : fullPath,
        mode: stats.mode & 0o777, uid: stats.uid, gid: stats.gid,
      };
    } catch {
      return null;
    }
  });

  // ── Phase 2b: Batch MIME detection ────────────────────────────
  const filtered: ClassifiedEntry[] = [];
  const mimePathSet = new Set<string>();

  for (const r of results) {
    if (!r) continue;
    filtered.push(r);
    if (r._mimePath) {
      mimePathSet.add(r._mimePath);
    }
  }

  if (mimePathSet.size > 0) {
    const mimeMap = await detectMimeBatch([...mimePathSet]);
    for (const entry of filtered) {
      if (entry._mimePath) {
        entry.mime = mimeMap.get(entry._mimePath) ?? null;
      }
    }
  }

  // Ensure any entries with mime=undefined (skipped batch) are set to null
  for (const entry of filtered) {
    if (entry.mime === (undefined as unknown)) {
      entry.mime = null;
    }
  }

  // ── Phase 3: Device ↔ mount map (parallel symlink resolution) ─
  const deviceMountMap = new Map<string, { source: string; fstype: string; mountpoint: string }>();
  for (const [mp, info] of mountMap) {
    if (info.source && info.source !== 'none') {
      deviceMountMap.set(info.source, { ...info, mountpoint: mp });
    }
  }

  // Resolve device symlinks in parallel, then write results sequentially
  const symlinkResolutions = await Promise.all(
    [...deviceMountMap].map(async ([source, info]) => {
      try {
        const stat = await fs.lstat(source);
        if (stat.isSymbolicLink()) {
          const target = path.resolve(path.dirname(source), await fs.readlink(source));
          return { source, target, info } as const;
        }
      } catch { /* continue */ }
      return null;
    }),
  );
  for (const res of symlinkResolutions) {
    if (res && !deviceMountMap.has(res.target)) {
      deviceMountMap.set(res.target, res.info);
    }
  }

  // ── Phase 4: Enrich entries with mount info ───────────────────
  for (const entry of filtered) {
    if (entry.isDirectory) {
      const mount = mountMap.get(entry.path);
      if (mount) {
        entry.isMountpoint = true;
        entry.mountSource = mount.source;
        entry.mountFstype = mount.fstype;
      }
    }
    if (entry.devicePath) {
      const dm = deviceMountMap.get(entry.devicePath);
      if (dm) {
        entry.mountFstype = dm.fstype;
        entry.mountedAt = dm.mountpoint;
      }
    }
    if (entry.symlinkTarget) {
      const dm = deviceMountMap.get(entry.symlinkTarget);
      if (dm) {
        entry.mountFstype = dm.fstype;
        entry.mountedAt = dm.mountpoint;
      }
      if (entry.mime === 'inode/blockdevice') {
        const targetName = path.basename(entry.symlinkTarget);
        try {
          const hasPartition = await fs.access(`/sys/class/block/${targetName}/partition`).then(() => true).catch(() => false);
          const hasDm = await fs.access(`/sys/class/block/${targetName}/dm/`).then(() => true).catch(() => false);
          entry.isMountable = hasPartition || hasDm;
          entry.canAutoMount = entry.isMountable && !hasDm;
        } catch { /* continue */ }
        try {
          const removable = await fs.readFile(`/sys/block/${targetName}/removable`, 'utf-8');
          entry.isExternal = removable.trim() === '1';
        } catch { /* continue */ }
        if (!entry.isExternal) {
          try {
            const link = await fs.readlink(`/sys/block/${targetName}`);
            entry.isExternal = link.includes('usb');
          } catch { /* continue */ }
        }
      }
    }
  }

  // Phase 5 — Enrich entries with home directory owner info from /etc/passwd.
  const homeMap = await getPasswdHomeMap();
  for (const entry of filtered) {
    const owner = homeMap.get(entry.path);
    if (owner) {
      entry.homeOwner = owner.username;
      entry.homeOwnerUid = owner.uid;
    }
  }

  // Phase 6 — Resolve owner/group names from UID/GID for the properties dialog.
  const uidMap = (await getPasswdMaps()).uidMap;
  const gidMap = await getGroupGidMap();
  for (const entry of filtered) {
    if (entry.uid !== undefined && entry.userName === undefined) {
      entry.userName = uidMap.get(entry.uid);
    }
    if (entry.gid !== undefined && entry.groupName === undefined) {
      entry.groupName = gidMap.get(entry.gid);
    }
  }

  // Strip internal `_mimePath` field before returning
  for (const entry of filtered) {
    delete (entry as unknown as Record<string, unknown>)._mimePath;
  }
  return filtered as unknown as {
    name: string; path: string; isDirectory: boolean; size: number; mtime: Date; mime: string | null;
    symlinkTarget?: string; isMountpoint?: boolean; mountSource?: string; mountFstype?: string; devicePath?: string; isMountable?: boolean; parentDisk?: string; isExternal?: boolean; mountedAt?: string; canAutoMount?: boolean; homeOwner?: string; homeOwnerUid?: number; mode?: number; uid?: number; gid?: number; userName?: string; groupName?: string;
  }[];
}

/**
 * fs:open 的「无默认处理程序」哨兵：MIME 未注册默认应用时
 * xdg-open 会按 octet-stream 回退交给浏览器弹「是否保存」，
 * 渲染层收到该值应弹出「打开方式」对话框而非 toast。
 * 与 src/utils/fileOperations.ts 的 OPEN_NO_HANDLER 保持同值。
 */
export const OPEN_NO_HANDLER = 'NO_HANDLER';

export function registerFsHandlers() {
  // List directory contents. Falls back to nearest accessible parent on permission errors.
  ipcMain.handle('fs:list-dir', async (_, dirPath: string) => {
    const targetPath = dirPath || app.getPath('home');
    try {
      const data = await listDirectoryContents(targetPath);
      return { data, actualPath: targetPath };
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      console.error('Failed to list dir', targetPath, err);
      const resolvedPath = await resolveAccessibleParent(targetPath);
      if (resolvedPath) {
        console.warn(`[fs:list-dir] resolved "${targetPath}" → "${resolvedPath}"`);
        const data = await listDirectoryContents(resolvedPath);
        return {
          data,
          actualPath: resolvedPath,
          error: { code: err.code || 'UNKNOWN', originalPath: targetPath },
        };
      }
      throw error;
    }
  });

  // Standard user directory shortcuts for the sidebar (Home, Desktop, Documents, etc.).
  ipcMain.handle('fs:get-places', () => {
    const home = app.getPath('home');
    return [
      { name: 'Home', path: home, icon: '🏠' },
      { name: 'Desktop', path: app.getPath('desktop'), icon: '🖥️' },
      { name: 'Documents', path: app.getPath('documents'), icon: '📄' },
      { name: 'Downloads', path: app.getPath('downloads'), icon: '⬇️' },
      { name: 'Music', path: app.getPath('music'), icon: '🎵' },
      { name: 'Pictures', path: app.getPath('pictures'), icon: '🖼️' },
      { name: 'Videos', path: app.getPath('videos'), icon: '🎥' },
      { name: 'Trash', path: 'trash://', icon: '🗑️' },
    ];
  });

  /**
   * freedesktop 规范的回收站根目录（~/.local/share/Trash）。
   */
  function getTrashRoot(): string {
    return path.join(app.getPath('home'), '.local/share/Trash');
  }

  /**
   * trash:// 虚拟路径 → 真实回收站 files 目录路径。
   * 相对段剔除 `.`/`..`/空段防逃逸（与前端 utils/trashPath 同语义）；
   * 非 trash:// 输入原样返回（调用方自行保证合法）。
   */
  function trashVirtualToReal(p: string): string {
    if (!p.startsWith('trash://')) return p;
    const filesRoot = path.join(getTrashRoot(), 'files');
    const segments = p.slice('trash://'.length).split('/')
      .filter((s) => s !== '' && s !== '.' && s !== '..');
    return segments.length === 0
      ? filesRoot
      : path.join(filesRoot, ...segments);
  }

  /**
   * 返回回收站 files 目录的真实路径。前端在 trash:// 视图下监听该目录，
   * 外部应用改动回收站时可自动刷新。
   */
  ipcMain.handle('fs:get-trash-dir', () => {
    return path.join(getTrashRoot(), 'files');
  });

  /**
   * 列出回收站内容。每条目解析 `info/<name>.trashinfo` 中的 `Path=`
   * （原始绝对路径，percent-encoded）与 `DeletionDate=` 字段。
   */
  ipcMain.handle('fs:trash-list', async () => {
    const filesDir = path.join(getTrashRoot(), 'files');
    const infoDir = path.join(getTrashRoot(), 'info');

    let names: string[];
    try {
      names = await fs.readdir(filesDir);
    } catch {
      return [];
    }

    interface TrashListing {
      name: string; path: string; isDirectory: boolean; size: number;
      mtime: Date; mime: string | null;
      trashOriginalPath?: string; trashInfoPath?: string;
      _mimePath?: string;
    }

    const results = await processWithConcurrency(names, 16, async (name): Promise<TrashListing | null> => {
      try {
        const filePath = path.join(filesDir, name);
        const infoPath = path.join(infoDir, name + '.trashinfo');
        const stats = await fs.lstat(filePath);

        let trashOriginalPath: string | undefined;
        let deletionDate: Date | undefined;
        try {
          const content = await fs.readFile(infoPath, 'utf-8');
          const pathMatch = content.match(/^Path=(.*)$/m);
          if (pathMatch) {
            trashOriginalPath = decodeURIComponent(pathMatch[1].trim());
          }
          const dateMatch = content.match(/^DeletionDate=(.*)$/m);
          if (dateMatch) {
            deletionDate = new Date(dateMatch[1].trim());
          }
        } catch { /* no .trashinfo — keep original fields undefined */ }

        return {
          name,
          path: filePath,
          isDirectory: stats.isDirectory(),
          size: stats.size,
          mtime: deletionDate && !isNaN(deletionDate.getTime()) ? deletionDate : stats.mtime,
          mime: stats.isDirectory() ? 'inode/directory' : undefined as unknown as string | null,
          trashOriginalPath,
          trashInfoPath: infoPath,
          _mimePath: stats.isDirectory() ? undefined : filePath,
        };
      } catch {
        return null;
      }
    });

    const filtered = results.filter((r): r is TrashListing => r !== null);

    // 批量 MIME 检测（与普通目录列表一致，供图标与类型描述使用）
    const mimePaths = new Set<string>();
    for (const entry of filtered) {
      if (entry._mimePath) mimePaths.add(entry._mimePath);
    }
    if (mimePaths.size > 0) {
      const mimeMap = await detectMimeBatch([...mimePaths]);
      for (const entry of filtered) {
        if (entry._mimePath) {
          entry.mime = mimeMap.get(entry._mimePath) ?? null;
        }
      }
    }

    for (const entry of filtered) {
      delete entry._mimePath;
    }

    // 按删除时间倒序（最近删除的在前）
    filtered.sort((a, b) => b.mtime.getTime() - a.mtime.getTime());
    return filtered;
  });

  /**
   * 从回收站永久删除条目（同时清理对应的 .trashinfo）。
   * 只接受文件名（不含路径分隔符），防止路径逃逸。
   * @returns 成功删除的条目数
   */
  ipcMain.handle('fs:trash-remove', async (_, names: string[]) => {
    const filesDir = path.join(getTrashRoot(), 'files');
    const infoDir = path.join(getTrashRoot(), 'info');
    let success = 0;

    await Promise.all(names.map(async (name) => {
      if (typeof name !== 'string' || name.includes('/') || name.includes('\\') || name === '.' || name === '..' || !name) {
        return;
      }
      try {
        await fs.rm(path.join(filesDir, name), { recursive: true, force: true });
        await fs.rm(path.join(infoDir, name + '.trashinfo'), { force: true }).catch(() => { /* info 可能不存在 */ });
        success++;
      } catch { /* skip */ }
    }));

    return success;
  });

  /**
   * 仅删除回收站条目的 .trashinfo 元数据（条目本体已被移动出去时清理残留）。
   * 用于"拖出回收站 = 还原到目标位置"成功后清理孤儿 info 文件。
   * 只接受文件名（不含路径分隔符），防止路径逃逸。
   */
  ipcMain.handle('fs:trash-remove-info', async (_, names: string[]) => {
    const infoDir = path.join(getTrashRoot(), 'info');

    await Promise.all(names.map(async (name) => {
      if (typeof name !== 'string' || name.includes('/') || name.includes('\\') || !name || name === '.' || name === '..') {
        return;
      }
      await fs.rm(path.join(infoDir, name + '.trashinfo'), { force: true }).catch(() => { /* info 可能不存在 */ });
    }));
  });

  /**
   * 清空回收站（删除 files/ 与 info/ 下全部条目）。
   * @returns 被删除的条目数
   */
  ipcMain.handle('fs:trash-empty', async () => {
    const filesDir = path.join(getTrashRoot(), 'files');
    const infoDir = path.join(getTrashRoot(), 'info');

    let names: string[];
    try {
      names = await fs.readdir(filesDir);
    } catch {
      return 0;
    }

    await Promise.all(names.map(async (name) => {
      await fs.rm(path.join(filesDir, name), { recursive: true, force: true }).catch(() => { /* skip */ });
      await fs.rm(path.join(infoDir, name + '.trashinfo'), { force: true }).catch(() => { /* skip */ });
    }));

    return names.length;
  });

  // Copy source to dest recursively. Does not overwrite existing files.
  ipcMain.handle('fs:copy', async (_, source: string, dest: string) => {
    await fs.cp(source, dest, { recursive: true, force: false });
    return true;
  });

  // Move/rename source to dest.
  ipcMain.handle('fs:move', async (_, source: string, dest: string) => {
    await fs.rename(source, dest);
    return true;
  });

  /**
   * 修改文件/目录权限（chmod）。
   *
   * - 只接受绝对路径与 3 位八进制模式（rwxrwxrwx，如 '755'）——
   *   不接受符号模式与 4 位特殊位（setuid/setgid/sticky），
   *   从输入源头杜绝意外设置特权位。
   * - 返回结构化结果：success / code（INVALID_PATH、INVALID_MODE）
   *   / error（chmod 系统错误消息），由前端翻译提示。
   */
  ipcMain.handle('fs:chmod', async (_, filePath: string, modeStr: string) => {
    if (typeof filePath !== 'string' || !filePath.startsWith('/')) {
      return { success: false, code: 'INVALID_PATH' };
    }
    if (typeof modeStr !== 'string' || !/^[0-7]{3}$/.test(modeStr)) {
      return { success: false, code: 'INVALID_MODE' };
    }
    try {
      await fs.chmod(filePath, parseInt(modeStr, 8));
      return { success: true };
    } catch (e) {
      console.error('chmod failed', e);
      return { success: false, error: (e as NodeJS.ErrnoException).message };
    }
  });

  // Move a single file/directory to the system trash.
  ipcMain.handle('fs:trash', async (_, filePath: string) => {
    await shell.trashItem(filePath);
    return true;
  });

  // Rename oldPath to newPath.
  ipcMain.handle('fs:rename', async (_, oldPath: string, newPath: string) => {
    await fs.rename(oldPath, newPath);
    return true;
  });

  // Create a directory recursively.
  ipcMain.handle('fs:mkdir', async (_, dirPath: string) => {
    await fs.mkdir(dirPath, { recursive: true });
    return true;
  });

  // Create an empty file at filePath.
  ipcMain.handle('fs:create-file', async (_, filePath: string) => {
    await fs.writeFile(filePath, '', 'utf-8');
    return true;
  });

  /**
   * 查询 MIME 的默认处理程序桌面文件（xdg-mime query default）。
   * @returns 桌面文件名（有默认）/ null（确认未注册默认程序）/
   *   undefined（查询工具缺失或执行失败，结果不可知——按「有默认」
   *   fail-open 处理，保持旧行为）。
   */
  async function queryDefaultHandler(mime: string): Promise<string | null | undefined> {
    try {
      const { stdout } = await execFileAsync('xdg-mime', ['query', 'default', mime], { timeout: 3000 });
      return stdout.trim() || null;
    } catch {
      return undefined;
    }
  }

  /**
   * Open a file/directory with the system default handler. Returns error string if failed.
   *
   * 不用 shell.openPath：它在 Linux/Wayland 上会为 xdg-activation 令牌
   * 跑嵌套消息循环（focus_launched_process），合成器未及时应答（例如
   * 打开文件后立刻切换目录、焦点变化）时 promise 永不落定，导致
   * ipcMain.handle 的回复通道被 GC 后以「reply was never sent」拒绝。
   * 这里直接 spawn xdg-open，spawn/error 事件必然落定 promise。
   *
   * 可执行文件直接执行：任何带 X_OK 位的普通文件（不论扩展名，
   * .sh/.AppImage/.bin 等均适用）都按「作为程序执行」语义 spawn——
   * xdg-open 对这类文件常按 MIME 交给编辑器/浏览器，不是执行；
   * 需要编辑或指定程序时走右键「打开方式」。内核拒绝执行（ENOEXEC，
   * 无 shebang 的文本等）时回退 xdg-open。
   *
    * 无默认处理程序检测：MIME 未注册默认应用（xdg-mime query default
    * 为空）时返回 OPEN_NO_HANDLER，渲染层改弹「打开方式」对话框——
    * 避免 xdg-open 按 octet-stream 交给浏览器弹「是否保存」。检测失败
    * /工具缺失时按原行为直接 spawn xdg-open（fail-open）。
    *
    * 手动默认规则（DefaultOpenRule）优先级最高：用户曾在「打开方式」
    * 对话框勾选「以此应用作为默认打开方式」时，直接经 launchWithApp
    * 启动规则应用——覆盖系统默认（含「无系统默认」的情形：有规则则
    * 不返回 NO_HANDLER）。
    */
  ipcMain.handle('fs:open', async (_, filePath: string) => {
    if (typeof filePath !== 'string' || !filePath) return 'Invalid path';

    const openWithXdg = () =>
      new Promise<string>((resolve) => {
        try {
          const child = spawn('xdg-open', [filePath], {
            detached: true,
            stdio: 'ignore',
            env: { ...process.env, MM_NOTTTY: '1' },
          });
          child.on('error', (err: Error) => resolve(err.message));
          child.on('spawn', () => {
            child.unref();
            resolve('');
          });
        } catch (e) {
          resolve(getExecError(e).message);
        }
      });

    /**
     * 带默认规则/无 handler 检测的 xdg-open：普通文件优先走手动默认
     * 规则（DefaultOpenRule）；无规则且 MIME 未注册默认程序时返回
     * OPEN_NO_HANDLER（渲染层弹「打开方式」对话框）；目录不做检测
     * （inode/directory 恒有默认）。stat/detectMime 失败时按原行为
     * 直接 spawn xdg-open。
     */
    const openWithXdgChecked = async (): Promise<string> => {
      try {
        const stats2 = await fs.stat(filePath);
        if (stats2.isFile()) {
          const mime = await detectMime(filePath).catch(() => null);
          if (mime) {
            // 用户手动默认优先于系统默认（无系统默认时也不弹对话框）
            const rule = await readOpenRule(mime);
            if (rule) {
              const res = await launchWithApp(rule.exec, filePath, rule.desktopFile);
              return res === true ? '' : res;
            }
            if ((await queryDefaultHandler(mime)) === null) {
              return OPEN_NO_HANDLER;
            }
          }
        }
      } catch {
        // 检测失败：按原行为交给 xdg-open
      }
      return openWithXdg();
    };

    try {
      const stats = await fs.stat(filePath);
      if (stats.isFile() && (stats.mode & 0o111) !== 0) {
        // 有执行位即执行（v4.0.1000 起不再看扩展名/MIME）：属性里打开
        // 「作为程序执行」或外部 chmod +x 后，双击/右键打开都直接运行；
        // 编辑或指定程序走右键「打开方式」
        return new Promise<string>((resolve) => {
          let child: ChildProcess;
          try {
            // cwd = 文件所在目录（可执行程序通常依赖自身目录）
            child = spawn(filePath, [], {
              detached: true,
              stdio: 'ignore',
              cwd: path.dirname(filePath),
            });
          } catch (e) {
            resolve(getExecError(e).message);
            return;
          }
          child.on('error', (err: Error) => {
            // 无 shebang 的文本等被内核拒绝执行：回退默认打开
            if ((err as NodeJS.ErrnoException).code === 'ENOEXEC') {
              resolve(openWithXdgChecked());
            } else {
              resolve(err.message);
            }
          });
          child.on('spawn', () => {
            child.unref();
            resolve('');
          });
        });
      }
    } catch { /* stat 失败（路径不存在等）：交给 xdg-open 报错 */ }

    return openWithXdgChecked();
  });

  // Extract archives: .zip via unzip, .tar/.gz/.xz via tar. Extracts to archive's parent dir.
  ipcMain.handle('fs:extract', async (_, filePath: string) => {
    try {
      const dir = path.dirname(filePath);
      const ext = path.extname(filePath).toLowerCase();
      if (ext === '.zip') {
        await execAsync(`unzip "${filePath}" -d "${dir}"`);
      } else if (ext === '.tar' || ext === '.gz' || ext === '.xz') {
        await execAsync(`tar -xf "${filePath}" -C "${dir}"`);
      } else {
        return false;
      }
      return true;
    } catch (e) {
      console.error('Extract failed', e);
      return false;
    }
  });

  /**
   * 把一组文件/目录压缩为 zip 或 tar.gz 归档。
   *
   * - zip 走系统 `zip -r`，tar.gz 走 `tar -czf`；两者都以 argv 数组
   *   spawn（路径含空格/引号安全），cwd 设为归档所在目录、条目用
   *   basename 传入——归档内不包含源路径的目录层级。
   * - 源路径必须为绝对路径（防止相对路径逃逸）；条目名取自 basename，
   *   因此源条目必须位于同一目录（由前端保证，归档语义如此）。
   * - 压缩工具缺失（zip 不是所有发行版预装）时返回结构化错误码
   *   `NO_TOOL`，由前端翻译提示安装。
   *
   * @param paths - 待压缩的绝对路径数组（同目录下的文件/目录）
   * @param destPath - 归档文件完整路径（含 .zip / .tar.gz 后缀）
   * @param format - 归档格式：'zip' | 'tar.gz'
   * @returns success 表示压缩完成；失败时携带错误码与消息
   */
  ipcMain.handle('fs:compress', async (_, params: { paths: string[]; destPath: string; format: 'zip' | 'tar.gz' }) => {
    const { paths: sourcePaths, destPath, format } = params || ({} as { paths?: string[]; destPath?: string; format?: string });
    if (
      !Array.isArray(sourcePaths) || sourcePaths.length === 0 ||
      typeof destPath !== 'string' || !destPath ||
      (format !== 'zip' && format !== 'tar.gz')
    ) {
      return { success: false, code: 'INVALID_ARGS', error: 'invalid arguments' };
    }
    // 只允许绝对路径，防相对路径解析到工作目录之外
    if (!destPath.startsWith('/') || sourcePaths.some((p) => typeof p !== 'string' || !p.startsWith('/'))) {
      return { success: false, code: 'INVALID_ARGS', error: 'paths must be absolute' };
    }
    try {
      // 归档文件已存在时直接失败，绝不静默覆盖（zip/tar 默认都会覆盖）
      const destExists = await fs.access(destPath).then(() => true).catch(() => false);
      if (destExists) {
        return { success: false, code: 'EXISTS', error: destPath };
      }
      const destDir = path.dirname(destPath);
      const names = sourcePaths.map((p) => path.basename(p));

      await new Promise<void>((resolve, reject) => {
        let child: ChildProcess;
        if (format === 'zip') {
          child = spawn('zip', ['-r', destPath, ...names], { cwd: destDir });
        } else {
          child = spawn('tar', ['-czf', destPath, ...names], { cwd: destDir });
        }
        let stderr = '';
        child.stderr?.on('data', (d: Buffer) => { stderr += String(d); });
        child.on('error', (err: Error) => reject(err));
        child.on('close', (code: number | null) => {
          if (code === 0) resolve();
          else reject(new Error(stderr.trim() || `compress exited with code ${code}`));
        });
      });
      return { success: true };
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      console.error('Compress failed', e);
      if (err.code === 'ENOENT') {
        // zip 未安装（tar 为 coreutils，基本必有）
        return { success: false, code: 'NO_TOOL', error: format === 'zip' ? 'zip' : 'tar' };
      }
      return { success: false, error: err.message };
    }
  });

  // Check if a single path exists via fs.access.
  ipcMain.handle('fs:exists', async (_, filePath: string) => {
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  });

  // Check existence of multiple paths in parallel. Returns Record<string, boolean>.
  ipcMain.handle('fs:exists-batch', async (_, paths: string[]) => {
    const results: Record<string, boolean> = {};
    await Promise.all(paths.map(async (p) => {
      try {
        await fs.access(p);
        results[p] = true;
      } catch {
        results[p] = false;
      }
    }));
    return results;
  });

  // Return parent directory path of the given dirPath.
  ipcMain.handle('fs:get-parent', (_, dirPath: string) => {
    return path.dirname(dirPath);
  });

  // Return the user's home directory path.
  ipcMain.handle('fs:get-home', () => {
    return app.getPath('home');
  });

  // Return the full passwd home directory map for breadcrumbs multi-user home detection.
  ipcMain.handle('fs:get-home-map', async () => {
    const passwdMap = await getPasswdHomeMap();
    const result: Record<string, { username: string; uid: number }> = {};
    for (const [home, info] of passwdMap) {
      result[home] = info;
    }
    return result;
  });

  // Resolve a symlink target. Returns { isSymlink, target?, targetExists? }.
  ipcMain.handle('fs:get-symlink-target', async (_event, filePath: string) => {
    try {
      const lstat = await fs.lstat(filePath);
      if (!lstat.isSymbolicLink()) return { isSymlink: false };
      const rawTarget = await fs.readlink(filePath);
      const target = path.resolve(path.dirname(filePath), rawTarget);
      let targetExists = false;
      try { await fs.access(target); targetExists = true; } catch { /* continue */ }
      return { isSymlink: true, target, targetExists };
    } catch {
      return { isSymlink: false };
    }
  });

  // Batch symlink resolution for multiple paths. Returns array of { path, isSymlink, target? }.
  ipcMain.handle('fs:check-symlinks', async (_event, paths: string[]) => {
    const results: { path: string; isSymlink: boolean; target?: string }[] = [];
    for (const p of paths) {
      try {
        const lstat = await fs.lstat(p);
        if (lstat.isSymbolicLink()) {
          const rawTarget = await fs.readlink(p);
          const target = path.resolve(path.dirname(p), rawTarget);
          results.push({ path: p, isSymlink: true, target });
        } else {
          results.push({ path: p, isSymlink: false });
        }
      } catch {
        results.push({ path: p, isSymlink: false });
      }
    }
    return results;
  });

  // Read a file's contents as UTF-8 text. Returns null on failure.
  ipcMain.handle('fs:read-file', async (_, filePath: string) => {
    try {
      return await fs.readFile(filePath, 'utf-8');
    } catch {
      return null;
    }
  });

  /**
   * 读取文本预览内容（文件预览面板用）。
   *
   * 与 fs:read-file 的区别：先 stat 校验「普通文件 + 大小上限」
   * （512 KiB，防止数百 MB 的日志/JSON 拖垮渲染进程），超限返回
   * 结构化错误码 TOO_LARGE（附带实际大小），由前端翻译提示。
   *
   * @returns success + content；失败时 success=false 携带
   *          INVALID_PATH / NOT_FILE / TOO_LARGE / READ_FAILED 错误码
   */
  ipcMain.handle('fs:read-preview-text', async (_, filePath: string) => {
    if (typeof filePath !== 'string' || !filePath.startsWith('/')) {
      return { success: false, code: 'INVALID_PATH' };
    }
    try {
      const stats = await fs.stat(filePath);
      if (!stats.isFile()) {
        return { success: false, code: 'NOT_FILE' };
      }
      if (stats.size > PREVIEW_TEXT_MAX_BYTES) {
        return { success: false, code: 'TOO_LARGE', size: stats.size };
      }
      const content = await fs.readFile(filePath, 'utf-8');
      return { success: true, content };
    } catch {
      return { success: false, code: 'READ_FAILED' };
    }
  });

  /**
   * 读取目录的属性信息（文件预览面板「未选中条目」时的目录属性视图用）。
   *
   * **轻量**：只做 stat + 属主富化（passwd/group 解析 + getent 回退），
   * 不含 `du -sb`——目录大小由前端复用 `system:get-directory-size`
   * （与右键属性对话框同一条路径，仅大小行异步「计算中」，其余字段
   * 秒回，避免整个面板陪跑最慢的大小计算）。
   *
   * `trash://` 虚拟路径映射到真实回收站 files 目录，并把解析后的
   * 真实路径随 `path` 返回（前端用它对真实目录算大小）；回收站子目录
   * 虚拟路径（`trash://文件夹名`，前端混合路径模型的显示形态）同样
   * 映射到 files 目录下的真实子目录——相对段剔除 `.`/`..`/空段防逃逸
   * （与前端 utils/trashPath 同语义）。
   *
   * @returns success + 各字段 + path（真实路径）；失败时携带
   *          INVALID_PATH / NOT_DIR / READ_FAILED
   */
  ipcMain.handle('fs:get-dir-info', async (_, dirPath: string) => {
    // trash:// 虚拟目录（含子目录）放行（随后映射到真实回收站 files
    // 目录）——它不以 '/' 开头，若与普通路径同条件校验会被
    // INVALID_PATH 拦下，使下面的 trash 映射成为死代码（预览面板切到
    // 回收站时显示「无法预览」）。
    if (typeof dirPath !== 'string' || (dirPath !== 'trash://' && !dirPath.startsWith('trash://') && !dirPath.startsWith('/'))) {
      return { success: false, code: 'INVALID_PATH' };
    }
    const realPath = trashVirtualToReal(dirPath);
    try {
      const stats = await fs.stat(realPath);
      if (!stats.isDirectory()) return { success: false, code: 'NOT_DIR' };
      const [{ uidMap }, gidMap] = await Promise.all([getPasswdMaps(), getGroupGidMap()]);
      return {
        success: true,
        path: realPath,
        mtime: stats.mtime.toISOString(),
        mode: stats.mode,
        uid: stats.uid,
        gid: stats.gid,
        userName: uidMap.get(stats.uid),
        groupName: gidMap.get(stats.gid),
      };
    } catch {
      return { success: false, code: 'READ_FAILED' };
    }
  });

  /**
   * 列出归档文件的内容条目（文件预览面板的归档视图用）。
   *
   * 工具选择（扩展名优先，mime 兜底）：
   * - zip 系（.zip/.jar/.apk）→ `unzip -Z1`（每行一个条目名，目录带尾斜杠）；
   * - tar/压缩流系（.tar/.tgz/.tar.gz/.gz/.xz/.bz2 等）→ `tar -tf`；
   * - .7z → 优先 `bsdtar -tf`（libarchive），无 bsdtar 时 `7z l -slt`
   *   解析 `Path = ` 行（对含空格文件名稳健）。
   *
   * 并发/资源控制（见 runArchiveListing）：
   * - 同一时刻只允许一个列表进程；新请求到达（切文件）时 SIGKILL 杀掉
   *   旧进程组（含 tar 的 xz/gzip 等解压孙进程，不遗留孤儿进程）；
   * - 收集满 ARCHIVE_LIST_MAX_ENTRIES+1 条立即杀组返回（足够展示，
   *   无需继续解压整个归档——提前终止时 total 为 null）；
   * - 单次超过 ARCHIVE_LIST_TIMEOUT_MS 杀组并返回 TIMEOUT；
   * - 渲染进程可经 fs:cancel-archive-list 定向取消（requestId 匹配）。
   *
   * @returns success + entries + truncated；失败时携带
   *          INVALID_PATH / NOT_FILE / UNSUPPORTED（无法识别归档类型）/
   *          NO_TOOL（7z 文件但 bsdtar 与 7z 均不可用）/ READ_FAILED /
   *          TIMEOUT / KILLED（切换文件或取消时被终止）
   */
  ipcMain.handle('fs:list-archive', async (_, filePath: string, requestId?: string) => {
    if (typeof filePath !== 'string' || !filePath.startsWith('/')) {
      return { success: false, code: 'INVALID_PATH' };
    }
    try {
      const stats = await fs.stat(filePath);
      if (!stats.isFile()) return { success: false, code: 'NOT_FILE' };
    } catch {
      return { success: false, code: 'READ_FAILED' };
    }

    // 切文件/新请求：先杀上一单仍在跑的列表进程组（旧结果已无意义），
    // 避免快速浏览大归档时 unzip/tar 堆积占用 CPU 与内存
    if (activeArchiveList) {
      killArchiveGroup(activeArchiveList.pgid);
      activeArchiveList = null;
    }

    const reqId = typeof requestId === 'string' ? requestId : null;

    const lower = filePath.toLowerCase();
    const ext = lower.slice(lower.lastIndexOf('.') < 0 ? lower.length : lower.lastIndexOf('.'));
    // zip 系（含 .tar.gz 这类双后缀，取最后一段）
    const isZipExt = ['.zip', '.jar', '.apk'].includes(ext);
    const is7zExt = ext === '.7z';
    const isTarExt = ['.tar', '.tgz', '.gz', '.xz', '.bz2', '.zst'].includes(ext);

    let mime: string | null = null;
    if (!isZipExt && !is7zExt && !isTarExt) {
      mime = await detectMime(filePath).catch(() => null);
    }

    const useZip = isZipExt || (mime !== null && ZIP_MIMES.has(mime));
    const use7z = is7zExt || mime === 'application/x-7z-compressed';
    const useTar = !useZip && !use7z && (isTarExt || (mime !== null && TAR_MIMES.has(mime)));

    try {
      if (useZip) {
        return await runArchiveListing('unzip', ['-Z1', filePath], (l) => (l === '' ? null : l), reqId);
      }

      if (use7z) {
        const bsdtar = await commandExists('bsdtar');
        if (bsdtar) {
          return await runArchiveListing('bsdtar', ['-tf', filePath], (l) => (l === '' ? null : l), reqId);
        }
        const has7z = await commandExists('7z');
        if (has7z) {
          return await runArchiveListing('7z', ['l', '-slt', filePath], (l) => {
            if (!l.startsWith('Path = ')) return null;
            const p = l.slice('Path = '.length).trim();
            return p && p !== path.basename(filePath) ? p : null;
          }, reqId);
        }
        return { success: false, code: 'NO_TOOL' };
      }

      if (useTar) {
        return await runArchiveListing('tar', ['-tf', filePath], (l) => (l === '' ? null : l), reqId);
      }

      return { success: false, code: 'UNSUPPORTED' };
    } catch (e) {
      const { message } = getExecError(e);
      console.error('list archive failed', e);
      return { success: false, code: 'READ_FAILED', error: message };
    }
  });

  /**
   * 取消归档列表：渲染进程切换文件（预览面板 effect cleanup）时调用。
   * 仅当活跃列表的 requestId 匹配时才杀进程组——避免误杀其他窗口
   * 正在进行的列表。
   */
  ipcMain.on('fs:cancel-archive-list', (_event, requestId: unknown) => {
    if (!activeArchiveList) return;
    if (requestId != null && activeArchiveList.requestId !== requestId) return;
    killArchiveGroup(activeArchiveList.pgid);
    activeArchiveList = null;
  });

  // Resolve a path to its canonical absolute path, following all symlinks.
  // Uses fs.realpath — throws ENOENT if the path does not exist.
  ipcMain.handle('fs:realpath', async (_, p: string) => {
    return fs.realpath(p);
  });

  // Return basic file info for a single path (used by dashboard pins).
  // 属性对话框补全元数据：除大小/时间外返回权限位与属主（用户名/组名
  // 经 passwd/group 缓存解析）——侧边栏位置等构造的最小 IFile 只有
  // 路径/名称，不补全时权限行与所有者行会显示 '-'
  ipcMain.handle('fs:stat', async (_, p: string) => {
    try {
      const stats = await fs.stat(p);
      const [{ uidMap }, gidMap] = await Promise.all([getPasswdMaps(), getGroupGidMap()]);
      return {
        isDirectory: stats.isDirectory(),
        size: stats.size,
        mtime: stats.mtime,
        mode: stats.mode,
        uid: stats.uid,
        gid: stats.gid,
        userName: uidMap.get(stats.uid),
        groupName: gidMap.get(stats.gid),
      };
    } catch {
      return null;
    }
  });

  // Compute directory size in bytes using du -sb.
  // Returns { success: true, size } on success;
  // { success: false, code } on failure ('TIMEOUT' | 'KILLED' | 'FAILED').
  //
  // 并发策略：同一时刻只允许一个 du——新请求到达（目录已切换）时杀掉
  // 仍在跑的旧 du，旧请求以 KILLED 失败返回；单次超过 10 秒也杀掉并
  // 以 TIMEOUT 返回。避免反复进出大目录（如家目录/根目录）时 du 堆积
  // 占用 CPU 与磁盘 IO。
  // 测试缝隙（环境变量，缺省完全无影响）：
  // - HOSHINEKO_DU_TIMEOUT_MS：覆盖超时阈值（e2e 用短超时确定性测
  //   TIMEOUT 路径，也可手动调低验证 10s 杀进程行为）；
  // - HOSHINEKO_DU_STALL_MS：du 命令前先 sleep——快速磁盘上真实 du
  //   几十毫秒就完成，无法确定性制造「仍在运行」状态来测超时/切换
  //   杀死路径（e2e 22 使用）。sleep 后 exec du（sh 被 SIGKILL 时若已
  //   exec 则杀到的是 du 本身，未 exec 则 du 不会启动，均无孤儿进程）。
  ipcMain.handle('system:get-directory-size', async (_, dirPath: string, requestId?: string) => {
    // trash:// 虚拟目录映射到真实回收站 files 目录（与 fs:get-dir-info
    // 同源映射）——位置区回收站「属性」的大小行经此路径计算
    const targetPath = trashVirtualToReal(dirPath);

    // 目录切换：先杀掉上一个仍在跑的 du（旧结果已无意义）
    if (activeDu) {
      try {
        activeDu.child.kill('SIGKILL');
      } catch {
        // 子进程已退出
      }
      activeDu = null;
    }

    const timeoutMs = Number(process.env.HOSHINEKO_DU_TIMEOUT_MS) || DU_TIMEOUT_MS;
    const stallMs = Number(process.env.HOSHINEKO_DU_STALL_MS) || 0;

    const result = await new Promise<DirSizeResult>((resolve) => {
      const child = stallMs > 0
        ? spawn('sh', ['-c', `sleep ${stallMs / 1000}; exec du -sb "$1"`, 'sh', targetPath], { stdio: ['ignore', 'pipe', 'ignore'] })
        : spawn('du', ['-sb', targetPath], { stdio: ['ignore', 'pipe', 'ignore'] });

      let out = '';
      let settled = false;
      /** 防重入的落定函数：只在首次调用时生效并解除 activeDu 引用 */
      const finish = (r: DirSizeResult) => {
        if (settled) return;
        settled = true;
        if (activeDu?.child === child) activeDu = null;
        resolve(r);
      };
      activeDu = { child, targetPath, requestId, finish };
      duProcesses.set(child.pid ?? 0, targetPath);

      // 超时 10s（可经环境变量覆盖）：杀掉 du，返回 TIMEOUT
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // 子进程已退出
        }
        finish({ success: false, code: 'TIMEOUT' });
      }, timeoutMs);

      child.stdout?.on('data', (d: Buffer) => {
        out += d.toString('utf8');
      });
      child.on('error', () => {
        clearTimeout(timer);
        finish({ success: false, code: 'FAILED' });
      });
      child.on('close', (code, signal) => {
        duProcesses.delete(child.pid ?? 0);
        clearTimeout(timer);
        if (signal !== null || code !== 0) {
          // 被信号杀掉（本 handler 的超时/切换，或外部）或 du 自身失败
          finish({ success: false, code: signal === 'SIGKILL' ? 'KILLED' : 'FAILED' });
          return;
        }
        const match = out.match(/^(\d+)/);
        finish({ success: true, size: match ? parseInt(match[1], 10) : 0 });
      });
    });

    return result;
  });

  /**
   * 取消目录大小统计：团体属性对话框关闭时调用，杀掉其仍在跑的 du
   * （残留统计进程）。仅当活跃 du 的 requestId 匹配时才杀——调用方
   * 未携带 requestId 时无条件杀（兼容语义，供无标识的全局清理使用），
   * 避免误杀其他窗口刚发起、requestId 不同的 du。
   */
  ipcMain.on('system:cancel-directory-size', (_event, requestId: unknown) => {
    if (!activeDu) return;
    if (requestId != null && activeDu.requestId !== requestId) return;
    try {
      activeDu.child.kill('SIGKILL');
    } catch {
      // 子进程已退出
    }
    activeDu = null;
  });
}
