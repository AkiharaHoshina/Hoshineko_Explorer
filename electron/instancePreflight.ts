/**
 * 单实例版本预检（在请求单实例锁之前执行）。
 *
 * 新实例自己读 userData 的 `SingletonLock` → 旧 PID → `/proc/<pid>/exe`
 * 旁的 `resources/app.asar/package.json`（Electron 的 fs 能直接读 asar），
 * 比较版本。不同则用 zenity/kdialog/yad 弹**系统对话框**，全程不初始化
 * 窗口或后端。
 *
 * 这样不依赖旧实例带新代码：升级后旧版继续运行时，新版本也能先拦截，
 * 不会让旧实例收到 `second-instance` 后直接开窗口。
 */
import { app } from 'electron';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  formatInstanceMismatchMessage,
  instanceMismatchStrings,
  resolveSystemLocale,
} from './instancePreflightText';

/** 预检结果：继续正常启动，或退出（用户取消/无法杀死旧实例）。 */
export type InstancePreflightResult = 'continue' | 'exit';

/** 发送 SIGTERM 后的等待时间。 */
const SIGTERM_WAIT_MS = 5000;
/** SIGTERM 无效后再等 SIGKILL 的时间。 */
const SIGKILL_WAIT_MS = 2000;

/**
 * 主线程同步睡眠（预检在 Electron ready 之前，只能用同步等待）。
 *
 * @param ms - 毫秒。
 */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * 进程是否仍存在（含僵尸；后续 exe 读取会再校验）。
 *
 * @param pid - 进程号。
 * @returns 是否存在。
 */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * 从 SingletonLock 读取旧实例 PID。
 *
 * Chromium 在 Linux 上把它做成指向 `<hostname>-<pid>` 的符号链接。
 *
 * @returns PID；不可读/格式不符返回 null。
 */
function readLockPid(): number | null {
  try {
    const lock = path.join(app.getPath('userData'), 'SingletonLock');
    const target = fs.readlinkSync(lock);
    const match = /-(\d+)$/.exec(target);
    if (!match) return null;
    const pid = Number(match[1]);
    return Number.isInteger(pid) && pid > 1 ? pid : null;
  } catch {
    return null;
  }
}

/**
 * 读取旧实例的 package.json（app.asar / 解包目录 / 开发目录）。
 *
 * @param pid - 旧进程 PID。
 * @param exe - `/proc/<pid>/exe` 指向的可执行文件。
 * @returns 版本与包名；读不到返回 null。
 */
function readProcessPackage(
  pid: number,
  exe: string,
): { name: string | null; version: string | null } | null {
  const cleanExe = exe.replace(/ \(deleted\)$/, '');
  const exeDir = path.dirname(cleanExe);
  const candidates = [
    path.join(exeDir, 'resources', 'app.asar', 'package.json'),
    path.join(exeDir, 'resources', 'app', 'package.json'),
  ];
  try {
    const cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
    candidates.push(path.join(cwd, 'package.json'));
  } catch { /* cwd 不可读 */ }
  for (const candidate of candidates) {
    try {
      const raw = JSON.parse(fs.readFileSync(candidate, 'utf-8')) as Record<string, unknown>;
      const version = typeof raw.version === 'string' ? raw.version.trim() : null;
      const name = typeof raw.name === 'string' ? raw.name : null;
      if (version) return { name, version };
    } catch { /* 继续尝试下一个位置 */ }
  }
  return null;
}

/**
 * AppImage 文件名兜底解析版本（包内 package.json 不可读时）。
 *
 * @param pid - 旧进程 PID。
 * @returns 版本号或 null。
 */
function readAppImageVersion(pid: number): string | null {
  try {
    const environ = fs.readFileSync(`/proc/${pid}/environ`, 'utf-8');
    const appImage = environ
      .split('\0')
      .find((entry) => entry.startsWith('APPIMAGE='))
      ?.slice('APPIMAGE='.length);
    if (!appImage) return null;
    return /(\d+\.\d+\.\d+(?:\.\d+)?)/.exec(path.basename(appImage))?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * 读取旧实例信息并校验它确实是 Hoshineko。
 *
 * @param pid - 旧进程 PID。
 * @returns 版本；非 Hoshineko/不可读返回 null。
 */
function readOldVersion(pid: number): string | null {
  let exe: string;
  try {
    exe = fs.readlinkSync(`/proc/${pid}/exe`);
  } catch {
    return null;
  }
  const pkg = readProcessPackage(pid, exe);
  const base = path.basename(exe).toLowerCase();
  const isHoshineko = pkg?.name === 'hoshineko-fm' || base.includes('hoshineko');
  if (!isHoshineko) return null;
  if (pkg?.version) return pkg.version;
  return readAppImageVersion(pid);
}

/**
 * 读取用户配置里的语言（预检发生在 configStore 初始化之前）。
 *
 * @returns locale 字符串；auto/缺失回落系统。
 */
function readConfiguredLocale(): string {
  const base = process.env.XDG_CONFIG_HOME && path.isAbsolute(process.env.XDG_CONFIG_HOME)
    ? process.env.XDG_CONFIG_HOME
    : path.join(os.homedir(), '.config');
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.join(base, 'HoshinekoFM', 'config.json'), 'utf-8'),
    ) as { values?: Record<string, unknown> };
    const locale = raw.values?.['settings.locale'];
    if (typeof locale === 'string' && locale !== 'auto') return locale;
  } catch { /* 回落系统语言 */ }
  // app.getLocale() 在 ready 之前可能只返回 en-US；先看 LANGUAGE/LC_ALL/LANG。
  const systemLocale = resolveSystemLocale(process.env);
  return systemLocale || app.getLocale();
}

/**
 * 弹系统原生是否对话框（同步）。
 *
 * @param message - 正文。
 * @param killLabel - 确认按钮文案。
 * @param cancelLabel - 取消按钮文案。
 * @returns true=确认，false=取消，null=没有可用的系统对话框工具。
 */
function askSystemQuestion(message: string, killLabel: string, cancelLabel: string): boolean | null {
  // e2e：无头环境无法点击原生对话框；生产环境不设置该变量。
  const forced = process.env.HOSHINEKO_E2E_INSTANCE_DIALOG_RESPONSE;
  if (forced === 'kill') return true;
  if (forced === 'cancel') return false;

  const desktop = (process.env.XDG_CURRENT_DESKTOP ?? '').toLowerCase();
  const order = desktop.includes('kde')
    ? ['kdialog', 'zenity', 'yad']
    : ['zenity', 'kdialog', 'yad'];
  for (const tool of order) {
    let args: string[];
    if (tool === 'zenity') {
      args = [
        '--question',
        '--title=HoshinekoFM',
        `--text=${message}`,
        `--ok-label=${killLabel}`,
        `--cancel-label=${cancelLabel}`,
        '--no-wrap',
        '--width=460',
      ];
    } else if (tool === 'kdialog') {
      args = [
        '--title', 'HoshinekoFM',
        '--yesno', message,
        '--yes-label', killLabel,
        '--no-label', cancelLabel,
      ];
    } else {
      args = [
        '--title=HoshinekoFM',
        `--text=${message}`,
        `--button=${killLabel}:0`,
        `--button=${cancelLabel}:1`,
        '--center',
        '--width=460',
      ];
    }
    const result = spawnSync(tool, args, { stdio: 'ignore' });
    if (result.error) {
      if ((result.error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error(`[instance] ${tool} 打开失败：`, result.error);
      }
      continue;
    }
    return result.status === 0;
  }
  return null;
}

/**
 * 终止旧实例：SIGTERM → 等待 → SIGKILL。
 *
 * @param pid - 旧进程 PID。
 * @returns 是否确认进程已退出。
 */
function terminateOldInstance(pid: number): boolean {
  try {
    process.kill(pid, 'SIGTERM');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;
    console.error('[instance] 发送 SIGTERM 失败：', error);
    return false;
  }
  for (let waited = 0; waited < SIGTERM_WAIT_MS; waited += 100) {
    if (!isAlive(pid)) return true;
    sleepSync(100);
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;
    console.error('[instance] 发送 SIGKILL 失败：', error);
    return false;
  }
  for (let waited = 0; waited < SIGKILL_WAIT_MS; waited += 100) {
    if (!isAlive(pid)) return true;
    sleepSync(100);
  }
  return !isAlive(pid);
}

/**
 * 启动前的版本预检。
 *
 * @returns `'continue'` 正常启动；`'exit'` 用户取消或旧实例无法终止。
 */
export function runInstancePreflight(): InstancePreflightResult {
  try {
    const oldPid = readLockPid();
    if (!oldPid || oldPid === process.pid || !isAlive(oldPid)) return 'continue';
    const oldVersion = readOldVersion(oldPid);
    if (!oldVersion) return 'continue';
    const newVersion = app.getVersion();
    if (oldVersion === newVersion) return 'continue';

    const strings = instanceMismatchStrings(readConfiguredLocale());
    const message = formatInstanceMismatchMessage(strings.message, newVersion, oldVersion);
    const kill = askSystemQuestion(message, strings.kill, strings.cancel);
    if (kill === null) {
      console.warn('[instance] 未找到 zenity/kdialog/yad，按原行为启动');
      return 'continue';
    }
    if (!kill) return 'exit';
    if (!terminateOldInstance(oldPid)) {
      console.error(`[instance] 无法终止旧实例（pid=${oldPid}）`);
      return 'exit';
    }
    return 'continue';
  } catch (error) {
    console.error('[instance] 版本预检失败，按原行为启动：', error);
    return 'continue';
  }
}
