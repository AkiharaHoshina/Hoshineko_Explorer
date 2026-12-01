/**
 * e2e 127：服务模式**真实建窗注入**（配置存储 v0 步 6c/6d，无需 root）。
 *
 * 为什么单独起一个真实进程：`createWindow` 的 `SERVICE_ONLY_MODE` 分支只在
 * 真实 `--portal` / `--filemanager1` 常驻进程里跑，harness 是 main.ts 的手工
 * 副本、不经过这条分支。本用例用**沙箱 XDG_CONFIG_HOME** 起一个真实的
 * `electron . --portal`，直接调用 impl 后端的 FileChooser（不经
 * xdg-desktop-portal 前端、不写系统文件、不需要 pkexec/root），再用
 * Chrome DevTools Protocol 检查选择器窗口的实际渲染与实时跟随。
 *
 * 覆盖：
 * - 127a 建窗注入以 config 为准（viewPrefs / theme / settings / pinnedDirs）；
 * - 127b 配置热更新 → 打开中的选择器经 `picker:*-changed` 实时跟随
 *   （步 6d 删掉快照广播链后，唯一实时通道是配置监听）。
 *
 * 前提：
 * - 已 `pnpm run build`（需要 `dist/` + `dist-electron/`）；
 * - 有 Wayland 显示（无头环境先起 mutter，见 AGENTS.md）；
 * - `gdbus`（glib2）可用；
 * - 会话总线上 `org.freedesktop.impl.portal.desktop.hoshineko` 未被占用
 *   （真实常驻/GUI 正在持有则跳过——绝不杀别人的进程）。
 *
 * 跑法：`pnpm exec electron scripts/e2e/127-service-picker-injection.test.cjs`
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');
const DIST = path.join(ROOT, 'dist');
const DIST_ELECTRON = path.join(ROOT, 'dist-electron');

/** 被测后端注册的总线名（与 electron/portalNames.ts 的 PORTAL_BUS_NAME 一致） */
const PORTAL_BUS_NAME = 'org.freedesktop.impl.portal.desktop.hoshineko';
/** impl 后端对象路径（与 PORTAL_OBJECT_PATH 一致） */
const PORTAL_OBJECT_PATH = '/org/freedesktop/portal/desktop';

/** 等待某条件成立（轮询），超时抛错 */
async function waitFor(label, fn, timeoutMs = 30000, intervalMs = 200) {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`等待超时（${timeoutMs}ms）：${label}${lastError ? `；最后错误：${lastError.message}` : ''}`);
}

/** 会话总线上该名字是否已被占用（busctl 对无主名字返回非零） */
function busNameOwned(name) {
  const r = spawnSync('busctl', ['--user', 'status', name], { encoding: 'utf-8' });
  return r.status === 0;
}

/** 取 Electron 可执行文件（测试自身可能跑在 Electron 里，也可能是纯 node） */
function electronBinary() {
  return process.versions.electron ? process.execPath : require('electron');
}

/**
 * 连接 CDP 页面并返回 evaluate 函数。
 *
 * @param {string} wsUrl - webSocketDebuggerUrl
 * @returns {Promise<{ evaluate: (expression: string) => Promise<unknown>, close: () => void }>}
 */
async function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  /** 请求 id → resolver */
  const pending = new Map();
  let nextId = 0;
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    const resolve = msg.id && pending.get(msg.id);
    if (resolve) {
      pending.delete(msg.id);
      resolve(msg);
    }
  };
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('CDP WebSocket 连接失败'));
  });
  /**
   * 在页面里求值（returnByValue + awaitPromise）。
   *
   * @param {string} expression - 页面上下文表达式
   * @returns {Promise<unknown>} 求值结果
   */
  const evaluate = async (expression) => {
    const id = ++nextId;
    const reply = await new Promise((resolve) => {
      pending.set(id, resolve);
      ws.send(JSON.stringify({
        id,
        method: 'Runtime.evaluate',
        params: { expression, returnByValue: true, awaitPromise: true },
      }));
    });
    if (reply.result?.exceptionDetails) {
      throw new Error(`页面求值异常：${reply.result.exceptionDetails.text}`);
    }
    return reply.result?.result?.value;
  };
  return { evaluate, close: () => ws.close() };
}

/** 首屏配置：视图网格 / 96px / 深色 / 不分组 / zh-CN + 固定项标记 */
const INITIAL_CONFIG = {
  'settings.viewMode': 'grid',
  'settings.iconSize': 96,
  'settings.darkMode': true,
  'settings.theme': null,
  'settings.searchGroupByDir': false,
  'settings.locale': 'zh-CN',
};

/**
 * 起一个真实 `--portal` 进程、触发选择器，并把可操作的句柄交给用例。
 *
 * @param {(api: {
 *   cfg: () => Promise<any>,
 *   evaluate: (expression: string) => Promise<unknown>,
 *   updateConfig: (patch: Record<string, unknown>) => void,
 * }) => Promise<void>} fn - 用例体（app 已就绪、选择器已打开）
 */
async function withServiceApp(fn) {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-portal-'));
  const configHome = path.join(sandbox, 'config');
  const configDir = path.join(configHome, 'HoshinekoFM');
  let app = null;
  let gdbusCall = null;
  let cdp = null;
  try {
    // 1) 沙箱配置（走真实 store：schema 校验 + checksum 封装）
    const { createConfigStore } = require(path.join(DIST_ELECTRON, 'configStore.js'));
    const store = createConfigStore({ dir: configDir });
    const settingsResult = store.set(INITIAL_CONFIG);
    assert.ok(settingsResult.ok, `写配置失败：${JSON.stringify(settingsResult)}`);
    const stateResult = store.set({
      'sidebar.pinned': [{ name: 'CONFIG_MARKER', path: '/tmp', isDir: true }],
    });
    assert.ok(stateResult.ok, `写状态失败：${JSON.stringify(stateResult)}`);

    // 2) 起真实服务模式进程（沙箱 XDG_CONFIG_HOME；--remote-debugging-port=0 自动选端口）
    const logFile = path.join(sandbox, 'app.log');
    const logStream = fs.createWriteStream(logFile, { flags: 'a' });
    /** DevTools 端口（从 stderr 的 "DevTools listening" 行解析） */
    let devtoolsPort = null;
    let stderrBuffer = '';
    const childEnv = { ...process.env, XDG_CONFIG_HOME: configHome };
    delete childEnv.ELECTRON_RUN_AS_NODE;
    app = spawn(electronBinary(), ['--remote-debugging-port=0', ROOT, '--portal'], {
      cwd: ROOT,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    app.stdout.pipe(logStream);
    app.stderr.on('data', (chunk) => {
      const text = String(chunk);
      stderrBuffer += text;
      const m = stderrBuffer.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) devtoolsPort = Number(m[1]);
      logStream.write(chunk);
    });
    let exited = null;
    app.on('exit', (code, signal) => { exited = { code, signal }; });

    // 3) 等后端持名 + DevTools 端口
    await waitFor('服务模式后端注册总线名', () => {
      if (exited) throw new Error(`服务模式进程提前退出：${JSON.stringify(exited)}（见 ${logFile}）`);
      return busNameOwned(PORTAL_BUS_NAME);
    });
    await waitFor('DevTools 端口', () => {
      if (exited) throw new Error(`服务模式进程提前退出：${JSON.stringify(exited)}（见 ${logFile}）`);
      return devtoolsPort;
    });

    // 4) 直接调用 impl 后端的 FileChooser（不经过 xdg-desktop-portal 前端）
    gdbusCall = spawn('gdbus', [
      'call', '--session',
      '--dest', PORTAL_BUS_NAME,
      '--object-path', PORTAL_OBJECT_PATH,
      '--method', 'org.freedesktop.impl.portal.FileChooser.OpenFile',
      '/org/freedesktop/portal/desktop/request/e2e/127',
      'e2e-127',
      '',
      'e2e picker injection',
      "{'multiple': <false>}",
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    gdbusCall.stdout.resume();
    gdbusCall.stderr.resume();

    // 5) 等选择器窗口出现并连上 CDP
    const page = await waitFor('选择器窗口 CDP 目标', async () => {
      if (exited) throw new Error(`服务模式进程提前退出：${JSON.stringify(exited)}（见 ${logFile}）`);
      const list = await (await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`)).json();
      return list.find((t) => t.type === 'page' && t.url.includes('mode=picker'));
    });
    cdp = await connectCdp(page.webSocketDebuggerUrl);
    await waitFor('选择器文件列表渲染', () => cdp.evaluate(
      "document.querySelectorAll('.file-list-item').length > 0",
    ));

    await fn({
      cfg: () => waitFor('pickerConfig 注入', () => cdp.evaluate(
        "window.electron.getPickerConfig().then((c) => c && c.viewPrefs ? c : null)",
      )),
      evaluate: (expression) => cdp.evaluate(expression),
      // 外部进程改配置：等效于 GUI 在另一个进程里写入（服务模式 watcher 跟随）
      updateConfig: (patch) => {
        const result = createConfigStore({ dir: configDir }).set(patch);
        assert.ok(result.ok, `更新配置失败：${JSON.stringify(result)}`);
      },
    });
  } finally {
    cdp?.close();
    gdbusCall?.kill('SIGKILL');
    if (app && app.exitCode === null) {
      app.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { app.kill('SIGKILL'); } catch { /* 已退出 */ }
          resolve();
        }, 3000);
        app.on('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    // 名字释放是异步的：不等到释放就开下一条用例，`canRun()` 会把「自己刚
    // 关掉的进程」误判成真实常驻而跳过（127a/127b 串行时实测）。
    await waitFor('总线名释放', () => !busNameOwned(PORTAL_BUS_NAME), 8000).catch(() => {});
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
}

/** 前置条件（缺任一条就整组跳过，避免在无显示的机器上假失败） */
function canRun() {
  if (!fs.existsSync(path.join(DIST, 'index.html')) || !fs.existsSync(path.join(DIST_ELECTRON, 'main.js'))) {
    console.log('    跳过：缺少构建产物，先跑 `pnpm run build`');
    return false;
  }
  if (!process.env.WAYLAND_DISPLAY) {
    console.log('    跳过：未设置 WAYLAND_DISPLAY（无头环境先起 mutter）');
    return false;
  }
  if (spawnSync('which', ['gdbus'], { encoding: 'utf-8' }).status !== 0) {
    console.log('    跳过：缺少 gdbus（需要 glib2）');
    return false;
  }
  if (busNameOwned(PORTAL_BUS_NAME)) {
    console.log(`    跳过：${PORTAL_BUS_NAME} 已被占用（真实常驻/GUI 正在运行）；本用例不杀别人的进程`);
    return false;
  }
  return true;
}

const cases = [];
/**
 * 注册一条用例（保持与 120 相同的轻量写法；本文件不依赖 harness）。
 *
 * @param {string} name - 用例名
 * @param {() => Promise<void>} fn - 用例体
 */
function test(name, fn) {
  cases.push([name, fn]);
}

test('127a 建窗注入以 config 为准（视图/主题/设置/固定项）', async () => {
  if (!canRun()) return;
  await withServiceApp(async (app) => {
    const cfg = await app.cfg();
    assert.strictEqual(cfg.viewPrefs.viewMode, 'grid', '视图模式应来自配置');
    assert.strictEqual(cfg.viewPrefs.iconSize, 96, '图标大小应来自配置');
    assert.deepStrictEqual(cfg.pinnedDirs, [{ name: 'CONFIG_MARKER', path: '/tmp', isDir: true }],
      '固定项应来自 state.json');
    assert.strictEqual(cfg.theme?.darkMode, true, '明暗应来自配置');
    assert.strictEqual(cfg.settings.searchGroupByDir, false, '搜索分组应来自配置');
    assert.strictEqual(cfg.settings.locale, 'zh-CN', '语言应来自配置');

    const grid = await app.evaluate(
      "!!document.querySelector('.file-list-item')?.classList.contains('file-grid-item')",
    );
    assert.strictEqual(grid, true, '选择器应按配置渲染为网格视图');
    const pins = await app.evaluate(
      "[...document.querySelectorAll('.sidebar-pin-label')].map((el) => el.textContent.trim())",
    );
    assert.deepStrictEqual(pins, ['CONFIG_MARKER'], `固定项标签应来自配置：${JSON.stringify(pins)}`);
  });
});

test('127b 配置热更新 → 打开中的选择器实时跟随（步 6d 唯一实时通道）', async () => {
  if (!canRun()) return;
  await withServiceApp(async (app) => {
    // 初始 grid（建窗注入）
    assert.strictEqual(await app.evaluate(
      "!!document.querySelector('.file-list-item')?.classList.contains('file-grid-item')",
    ), true);

    // 视图模式：配置改 list → 配置监听重载 → picker:view-prefs-changed
    app.updateConfig({ 'settings.viewMode': 'list' });
    await waitFor('选择器实时切到列表', async () => (await app.evaluate(
      "!!document.querySelector('.file-list-item') && !document.querySelector('.file-list-item').classList.contains('file-grid-item')",
    )) === true, 20000);

    // 固定项：配置换一个目录 → picker:pinned-dirs-changed
    app.updateConfig({
      'sidebar.pinned': [{ name: 'LIVE_MARKER', path: '/home', isDir: true }],
    });
    await waitFor('选择器实时更新固定项', async () => {
      const labels = await app.evaluate(
        "[...document.querySelectorAll('.sidebar-pin-label')].map((el) => el.textContent.trim())",
      );
      return JSON.stringify(labels) === JSON.stringify(['LIVE_MARKER']);
    }, 20000);

    // 语言：zh-CN → en-US（标题实时切换，证明 picker:settings-changed 到达）
    // FileChooser 未声明 directory/multiple → 默认 file 模式，英文标题为 Select File
    const zhTitle = await app.evaluate('document.title');
    assert.ok(zhTitle && !zhTitle.startsWith('Select'), `初始应为中文标题：${zhTitle}`);
    app.updateConfig({ 'settings.locale': 'en-US' });
    await waitFor('选择器标题实时切换语言', async () => (await app.evaluate('document.title')) === 'Select File', 20000);
  });
});

// ── 运行 ────────────────────────────────────────────────────────────────────
(async () => {
  let failed = 0;
  for (const [name, fn] of cases) {
    try {
      await fn();
      console.log(`  ✓ ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`  ✗ ${name}`);
      console.error(`    ${error && error.stack ? error.stack : String(error)}`);
    }
  }
  console.log(`\nservice-picker-injection: ${cases.length - failed}/${cases.length} 通过`);
  process.exit(failed === 0 ? 0 : 1);
})();
