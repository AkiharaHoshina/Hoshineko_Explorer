import * as fs from 'node:fs';

/**
 * Hoshineko portal 常驻进程发现/终止。
 *
 * 设置页「杀死当前实例并退出」只清理 **Hoshineko 自己** 的 portal 服务，
 * 不动系统共享的 xdg-desktop-portal / gnome / gtk 后端：
 * - 对外名字桥：`portal-bridge.cjs` / 旧 `portal-bridge.js`
 * - 选择器服务：`--portal-service`（新）、`--portal`（旧）
 * - 独立 FileManager1 常驻：`--filemanager1`
 *
 * 通过 `/proc/<pid>/cmdline` + 同 UID + 进程 PID 过滤，避免误杀其他用户
 * 或当前 GUI 进程。
 */

/** 本模块发现的 portal 常驻进程。 */
export interface PortalProcess {
  pid: number;
  /** 从 cmdline 推断出的角色（诊断/测试用） */
  role: 'bridge' | 'picker' | 'filemanager1';
}

/** 终止结果。 */
export interface PortalKillResult {
  /** 已发送信号并确认退出的 PID */
  killed: number[];
  /** 仍未退出的 PID（通常为权限/僵尸异常） */
  failed: number[];
}

/**
 * 进程是否仍存在（僵尸按已死亡处理）。
 *
 * @param pid - 进程号。
 * @returns 是否存活。
 */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf-8');
    return !/^State:\s*Z\s/m.test(status);
  } catch {
    return true;
  }
}

/**
 * 读取进程命令行的文本形式。
 *
 * @param pid - 进程号。
 * @returns 命令行字符串；读不到返回 null。
 */
function readCmdline(pid: number, procRoot = '/proc'): string | null {
  try {
    const raw = fs.readFileSync(`${procRoot}/${pid}/cmdline`);
    return raw.toString('utf-8').split('\0').filter(Boolean).join(' ');
  } catch {
    return null;
  }
}

/**
 * 读取进程 UID（/proc/<pid>/status 的 Uid 行第一项）。
 *
 * @param pid - 进程号。
 * @returns UID 或 null。
 */
function readUid(pid: number, procRoot = '/proc'): number | null {
  try {
    const status = fs.readFileSync(`${procRoot}/${pid}/status`, 'utf-8');
    const match = /^Uid:\s+(\d+)/m.exec(status);
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

/**
 * 发现本用户的 Hoshineko portal 常驻进程（排除当前进程）。
 *
 * @returns 进程列表（按 PID 升序）。
 */
export function findPortalProcesses(options: { procRoot?: string; uid?: number } = {}): PortalProcess[] {
  const procRoot = options.procRoot ?? '/proc';
  const uid = options.uid ?? process.getuid?.();
  const self = process.pid;
  const out: PortalProcess[] = [];
  let entries: string[];
  try {
    entries = fs.readdirSync(procRoot);
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    if (pid === self || pid <= 1) continue;
    if (uid !== undefined && readUid(pid, procRoot) !== uid) continue;
    const cmdline = readCmdline(pid, procRoot);
    if (!cmdline || !/hoshineko/i.test(cmdline)) continue;
    let role: PortalProcess['role'] | null = null;
    if (/portal-bridge\.c?js\b/i.test(cmdline)) role = 'bridge';
    else {
      const args = cmdline.split(/\s+/);
      if (args.includes('--portal-service') || args.includes('--portal')) role = 'picker';
      else if (args.includes('--filemanager1')) role = 'filemanager1';
    }
    if (role) out.push({ pid, role });
  }
  out.sort((a, b) => a.pid - b.pid);
  return out;
}

/**
 * 终止发现的 portal 常驻：SIGTERM → 等待 → SIGKILL。
 *
 * @param graceMs - SIGTERM 后的宽限毫秒数（默认 2000）。
 * @returns 终止结果。
 */
export async function killPortalProcesses(graceMs = 2000): Promise<PortalKillResult> {
  const procs = findPortalProcesses();
  const killed: number[] = [];
  const failed: number[] = [];
  for (const { pid } of procs) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      continue;
    }
  }
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    if (procs.every(({ pid }) => !isAlive(pid))) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  for (const { pid } of procs) {
    if (isAlive(pid)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch { /* 已退出 */ }
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
  for (const { pid } of procs) {
    if (isAlive(pid)) failed.push(pid);
    else killed.push(pid);
  }
  return { killed, failed };
}
