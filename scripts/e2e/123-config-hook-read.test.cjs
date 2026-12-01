/**
 * e2e 123：配置存储 v0 步 4 —— 偏好 hook 的读路径 + `config:changed` 广播。
 *
 * 覆盖：
 * - 123a `useLocalStorage` 的初值来自配置（`settings.viewMode = grid`），
 *   即使旧 localStorage 里是相反的值；**缺键的键用 schema 默认值**，旧存储
 *   里被显式改过的值不许复活（`settings.showHiddenFiles`：旧存储 false、
 *   配置缺键 → 默认 true → 隐藏文件可见）。
 * - 123b `config:set` 写入成功后会向**所有窗口**（含发起窗口自己）广播
 *   `config:changed`，hook 收到后立即切换视图。这里刻意在**同一个窗口**里
 *   调用 `configSet`：同窗口写 localStorage 不触发 `storage` 事件（见 e2e 07），
 *   所以视图切换只可能来自广播通道。
 * - 123c 写入已落盘（`config.json` 里 `settings.viewMode` 变为 `list`），
 *   且未知键被拒绝（`INVALID_KEY`，不改文件）。
 *
 * 沙箱：`HOSHINEKO_E2E_CONFIG_DIR` + 沙箱 `HOME`，绝不碰真实 `~/.config`。
 */
const h = require('./harness.cjs');
const fs = require('fs');
const path = require('path');
const os = require('os');

(async () => {
  process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-123-home-'));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-123-config-'));
  process.env.HOSHINEKO_E2E_CONFIG_DIR = configDir;

  await h.setupApp();

  // 预置配置：只有 viewMode；showHiddenFiles 故意缺键（验证稀疏语义）
  const { createConfigStore } = require(path.join(__dirname, '../../dist-electron/configStore.js'));
  createConfigStore({ dir: configDir }).set({ 'settings.viewMode': 'grid' });

  const dir = h.tempDir();
  h.makeFileTree(dir, { 'a.txt': 'x', '.hidden.txt': 'y' });

  await h.run('123a hook 读配置优先，缺键用默认值（旧存储不复活）', async () => {
    // 旧存储用另一个窗口写入（同分区共享）——模拟「用老版本改过设置的用户」
    const seed = await h.createTestWindow();
    await h.waitFor(seed, `!!document.querySelector('.sidebar-item')`);
    await h.js(seed, `(() => {
      localStorage.setItem('settings.viewMode', JSON.stringify('list'));
      localStorage.setItem('settings.showHiddenFiles', JSON.stringify(false));
      return true;
    })()`);

    const win = await h.createTestWindow({ argv: ['electron', dir] });
    // 网格视图 = 配置里的 grid（旧存储是 list，若读旧存储会渲染成列表）
    await h.waitFor(win, `document.querySelectorAll('.file-grid-item').length >= 1`, { timeout: 15000 });
    const legacy = await h.js(win, `localStorage.getItem('settings.viewMode')`);
    h.assert.strictEqual(legacy.value, '"list"', '旧存储应仍是 list（证明配置赢了）');

    // 稀疏语义：配置里没有 showHiddenFiles → 用默认值 true，隐藏文件可见
    await h.waitFor(
      win,
      `!!document.querySelector('.file-list-item[data-path="${dir}/.hidden.txt"], .file-grid-item[data-path="${dir}/.hidden.txt"]')`,
      { timeout: 8000 },
    );

    // ── 广播：同窗口调 configSet（同窗口无 storage 事件，只可能是 config:changed）──
    const written = await h.js(win, `window.electron.configSet({ 'settings.viewMode': 'list' })`);
    h.assert.ok(written.ok, `configSet 调用失败：${written.error ?? ''}`);
    h.assert.strictEqual(written.value.ok, true, `写入应成功：${JSON.stringify(written.value)}`);
    await h.waitFor(
      win,
      `!document.querySelector('.file-grid-item') && !!document.querySelector('.file-list-item[data-path="${dir}/a.txt"]')`,
      { timeout: 8000 },
    );
  });

  await h.run('123b 写入已落盘 + 未知键被拒绝', async () => {
    const onDisk = JSON.parse(fs.readFileSync(path.join(configDir, 'config.json'), 'utf8'));
    h.assert.strictEqual(onDisk.values['settings.viewMode'], 'list', 'config.json 应已更新');
    h.assert.strictEqual(onDisk.values['settings.showHiddenFiles'], undefined, '缺键不得被默认值填充');

    const win = await h.createTestWindow();
    const before = fs.readFileSync(path.join(configDir, 'config.json'), 'utf8');
    const bad = await h.js(win, `window.electron.configSet({ 'settings.bogusKey': 1 })`);
    h.assert.ok(bad.ok, `configSet 调用失败：${bad.error ?? ''}`);
    h.assert.strictEqual(bad.value.ok, false);
    h.assert.strictEqual(bad.value.code, 'INVALID_KEY');
    h.assert.strictEqual(
      fs.readFileSync(path.join(configDir, 'config.json'), 'utf8'),
      before,
      '被拒绝的写入不得改动文件',
    );
  });

  h.finish();
})();
