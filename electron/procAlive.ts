import * as fs from 'node:fs';

/**
 * 进程存活判定（**僵尸按已死亡处理**）。
 *
 * `process.kill(pid, 0)` 对僵尸进程同样成功——父进程尚未 `wait()` 收割时，
 * 进程已在退出但目录项还在。只看 `kill(pid, 0)` 会把僵尸当成「仍在运行」：
 * - 单实例启动前预检会白等 SIGTERM 5s + SIGKILL 2s，然后判定「无法终止旧实例」
 *   直接退出（用户看到「新版本起不来」，其实旧进程早死透）；
 * - portal 常驻清理会把已死的僵尸报成「未能结束」。
 *
 * 因此先 `kill(pid, 0)` 快速排除不存在，再读 `/proc/<pid>/status` 判 `State: Z`。
 * 读不到 status（非 Linux / proc 未挂载 / 权限不足）按「活」处理——保守方向，
 * 避免把真正在跑的进程误判为已死。
 *
 * @param pid - 进程号。
 * @param procRoot - `/proc` 挂载点（测试注入伪造目录）。
 * @returns 是否仍存活（僵尸返回 false）。
 */
export function isProcessAlive(pid: number, procRoot = '/proc'): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const status = fs.readFileSync(`${procRoot}/${pid}/status`, 'utf-8');
    return !/^State:\s*Z\s/m.test(status);
  } catch {
    return true;
  }
}
