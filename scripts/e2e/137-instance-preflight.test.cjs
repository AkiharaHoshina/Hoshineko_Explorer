/**
 * e2e 137：新实例启动前的单实例版本预检
 *
 * 用一个最小旧应用（package version 5.2.1014）持有 userData 单实例锁，
 * 再启动真实主进程（当前版本）。预检应在 requestSingleInstanceLock 之前
 * 读 /proc 旧版本并用系统对话框询问（无头用 env 强制回答）：
 * - kill：结束旧进程，新主进程继续启动；
 * - cancel：新主进程退出，旧实例保留。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const h = require('./harness.cjs');

const ROOT = path.resolve(__dirname, '../..');

function findLock(root) {
  try {
    for (const entry of fs.readdirSync(root, { recursive: true })) {
      if (path.basename(String(entry)) === 'SingletonLock') return path.dirname(path.join(root, String(entry)));
    }
  } catch { /* ignore */ }
  return null;
}

async function waitLock(root, timeout = 15000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const dir = findLock(root);
    if (dir) return dir;
    await h.sleep(100);
  }
  return null;
}

function lockPid(dir) {
  try {
    const target = fs.readlinkSync(path.join(dir, 'SingletonLock'));
    return Number(/-(\d+)$/.exec(target)?.[1]);
  } catch {
    return null;
  }
}

function waitExit(child, timeout = 10000) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) { resolve(true); return; }
    const timer = setTimeout(() => resolve(false), timeout);
    child.once('exit', () => { clearTimeout(timer); resolve(true); });
  });
}

function isAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

(async () => {
  await h.run('137 单实例预检：旧版本差异 / 杀死或取消', async () => {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-preflight-e2e-'));
    const configHome = path.join(sandbox, 'config');
    const userData = path.join(configHome, 'hoshineko-fm');
    const oldApp = path.join(sandbox, 'old-app');
    fs.mkdirSync(oldApp, { recursive: true });
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(path.join(oldApp, 'package.json'), JSON.stringify({
      name: 'hoshineko-fm',
      version: '5.2.1014',
      main: 'main.js',
    }));
    fs.writeFileSync(path.join(oldApp, 'main.js'), `
const { app } = require('electron');
app.setPath('userData', process.env.TEST_USER_DATA);
if (!app.requestSingleInstanceLock()) app.quit();
setInterval(() => {}, 1000);
`);

    const commonEnv = {
      ...process.env,
      XDG_CONFIG_HOME: configHome,
      HOSHINEKO_PORTALS_DIR: path.join(sandbox, 'portals'),
      WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY ?? 'hoshineko-e2e',
      DISPLAY: '',
    };
    delete commonEnv.HOSHINEKO_E2E_INSTANCE_DIALOG_RESPONSE;

    let old = null;
    let next = null;
    const cleanup = async () => {
      for (const pid of [lockPid(userData), old?.pid, next?.pid]) {
        if (isAlive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ } }
      }
      if (old && !await waitExit(old, 2000)) old.kill('SIGKILL');
      if (next && !await waitExit(next, 2000)) next.kill('SIGKILL');
      fs.rmSync(sandbox, { recursive: true, force: true });
    };

    try {
      // ── kill：旧 5.2.1014 被结束，新主进程继续启动 ──
      old = spawn(process.execPath, [oldApp], {
        cwd: oldApp,
        env: { ...commonEnv, TEST_USER_DATA: userData },
        stdio: 'ignore',
      });
      h.assert.ok(await waitLock(configHome), '旧应用应持有单实例锁');
      const oldPid = lockPid(userData);
      next = spawn(process.execPath, ['.'], {
        cwd: ROOT,
        env: { ...commonEnv, HOSHINEKO_E2E_INSTANCE_DIALOG_RESPONSE: 'kill' },
        stdio: 'ignore',
      });
      await waitExit(old, 10000);
      h.assert.strictEqual(isAlive(oldPid), false, '选择杀死后旧进程应退出');
      await h.sleep(3000);
      h.assert.ok(isAlive(next.pid), '新主进程应在结束旧实例后继续启动');
      h.assert.notStrictEqual(lockPid(userData), oldPid, '单实例锁应转移到新主进程');

      // 清掉新主进程，准备 cancel 分支
      await cleanupNew();
      old = null;
      next = null;

      // ── cancel：旧实例保留，新主进程退出 ──
      old = spawn(process.execPath, [oldApp], {
        cwd: oldApp,
        env: { ...commonEnv, TEST_USER_DATA: userData },
        stdio: 'ignore',
      });
      h.assert.ok(await waitLock(configHome), '第二个旧应用应持有单实例锁');
      const cancelOldPid = lockPid(userData);
      const cancelled = spawn(process.execPath, ['.'], {
        cwd: ROOT,
        env: { ...commonEnv, HOSHINEKO_E2E_INSTANCE_DIALOG_RESPONSE: 'cancel' },
        stdio: 'ignore',
      });
      h.assert.strictEqual(await waitExit(cancelled, 10000), true, '选择取消后新主进程应退出');
      h.assert.strictEqual(isAlive(cancelOldPid), true, '取消后旧实例应保留');

      async function cleanupNew() {
        const pid = lockPid(userData);
        if (isAlive(pid)) {
          try { process.kill(pid, 'SIGTERM'); } catch { /* ignore */ }
          for (let i = 0; i < 50 && isAlive(pid); i += 1) await h.sleep(100);
          if (isAlive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ } }
        }
        if (next) await waitExit(next, 5000);
        // 等 Chromium 清理旧锁，避免 cancel 分支把新进程的残锁当成旧实例。
        for (let i = 0; i < 50; i += 1) {
          if (!isAlive(lockPid(userData))) break;
          await h.sleep(100);
        }
      }
    } finally {
      await cleanup();
    }
  });

  h.finish();
})();
