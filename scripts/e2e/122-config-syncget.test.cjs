/**
 * e2e 122：配置存储 v0 步 3 —— 同步读取出口（`src/config/bootstrap.ts`）。
 *
 * 覆盖 122a：配置里显式设置 `settings.locale` 时，**首帧语言就来自配置**，
 * 且此时旧 localStorage 里并没有写这个键（证明读的不是 localStorage）。
 * 其它读取点（`uiScale` / `calculateDirSize`）走的是同一个 `syncGet`，
 * 语义由本用例代表；`uiScale` 另有 hook 在挂载后校正，无法用单帧断言。
 *
 * 沙箱：`HOSHINEKO_E2E_CONFIG_DIR` + 沙箱 `HOME`。
 */
const h = require('./harness.cjs');
const fs = require('fs');
const path = require('path');
const os = require('os');

(async () => {
  process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-122-home-'));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-122-config-'));
  process.env.HOSHINEKO_E2E_CONFIG_DIR = configDir;

  await h.setupApp();

  // 配置文件先于窗口创建：preload 的快照 + bootstrap 的同步读都基于它
  const { createConfigStore } = require(path.join(__dirname, '../../dist-electron/configStore.js'));
  createConfigStore({ dir: configDir }).set({ 'settings.locale': 'en-US' });

  await h.run('122a 首帧语言来自配置（旧 localStorage 无该键）', async () => {
    const win = await h.createTestWindow();
    await h.waitFor(win, `!!document.querySelector('.sidebar-item')`, { timeout: 8000 });

    const snapshot = await h.js(win, 'window.electron.configSnapshot?.status ?? null');
    h.assert.strictEqual(snapshot.value, 'ok', '快照应已接管');

    const legacy = await h.js(win, `localStorage.getItem('settings.locale')`);
    h.assert.strictEqual(legacy.value, null, '本用例不应有旧存储值');

    const labels = await h.js(
      win,
      `[...document.querySelectorAll('.sidebar-item')].map((e) => e.textContent.trim()).join('|')`,
    );
    h.assert.ok(labels.ok, `读取侧栏失败：${labels.error ?? ''}`);
    h.assert.ok(/Home/.test(labels.value), `侧栏应为英文（实际：${labels.value.slice(0, 120)}）`);
    h.assert.ok(!/主页/.test(labels.value), '不得出现中文文案（说明没走配置）');
  });

  // 注：App 的 `useLocalStorage('settings.locale')` 自 v0 步 4 起也走同一个
  // `syncGet`，所以 122a 同时覆盖「首帧」与「挂载后」——两侧读的是同一份配置，
  // 不会出现「首帧英文、挂载后跳回中文」的两套真相。

  h.finish();
})();
