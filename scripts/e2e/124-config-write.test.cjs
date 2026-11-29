/**
 * e2e 124：配置存储 v0 步 5 —— 写入路径（迁移闸门 / 200 ms 合并 / 恢复默认删键）。
 *
 * 覆盖：
 * - 124a **迁移先于写**：启动时旧存储为空（没有 config.json），会话中途补种
 *   旧值后再触发一次真实写入——第一次写之前必须把旧存储整体接管，否则先建
 *   `config.json` 会让其余设置在重启后回默认值（迁移被 `ALREADY_MIGRATED` 拒）。
 * - 124b **写入合并**：同一键连续两次写入在 200 ms 窗口内只落盘一次
 *   （revision 只 +1），最终值是后写者。
 * - 124c **恢复默认删键**：settings 键从 `config.json` 里消失、`state.json`
 *   的数据键保留，且广播带 `removed`（不是写入默认值）。
 *
 * 沙箱：`HOSHINEKO_E2E_CONFIG_DIR` + 沙箱 `HOME`，绝不碰真实 `~/.config`。
 */
const h = require('./harness.cjs');
const fs = require('fs');
const path = require('path');
const os = require('os');

(async () => {
  process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-124-home-'));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-124-config-'));
  process.env.HOSHINEKO_E2E_CONFIG_DIR = configDir;

  await h.setupApp();

  const settingsFile = path.join(configDir, 'config.json');
  const stateFile = path.join(configDir, 'state.json');

  /** 读某个配置文件里的 values（不存在返回 null） */
  const readValues = (file) => {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8')).values;
  };

  /**
   * 轮询等待 Node 侧条件成立（落盘发生在主进程，窗口表达式看不到）。
   *
   * @param predicate - 条件
   * @param label - 失败信息
   */
  const waitForDisk = async (predicate, label) => {
    const start = Date.now();
    while (Date.now() - start < 10000) {
      try {
        if (predicate()) return;
      } catch {
        // 文件正在被原子替换：重试
      }
      await h.sleep(100);
    }
    throw new Error(`等待落盘超时：${label}`);
  };

  /** 点击右上角视图模式切换按钮（图标 ligature 定位，locale 无关） */
  const clickViewToggle = async (win) => {
    const ok = await h.js(win, `(() => {
      const btns = Array.from(document.querySelectorAll(
        '[data-kb-zone="topbar-sort"] md-icon-button, [data-kb-zone="topbar-sort"] md-filled-icon-button',
      ));
      const b = btns.find((x) => ['grid_view', 'view_list'].includes((x.textContent || '').trim()));
      if (!b) return false;
      b.click();
      return true;
    })()`);
    if (!ok.ok || !ok.value) throw new Error('视图切换按钮未找到');
  };

  await h.run('124a 首次写入前把旧存储整体接管（迁移先于写）', async () => {
    const dir = h.tempDir();
    h.makeFileTree(dir, { 'a.txt': 'x', 'b.txt': 'y' });
    const win = await h.createTestWindow({ argv: ['electron', dir] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    // 窗口启动时旧存储是空的（迁移被跳过）；现在补种，模拟「本会话之前就有旧值」
    await h.js(win, `(() => {
      localStorage.setItem('settings.iconSize', '96');
      localStorage.setItem('sidebar.collapsed', 'true');
      return true;
    })()`);

    // 真实写入：视图切换 → settings.viewMode
    await clickViewToggle(win);
    await h.waitFor(win, `localStorage.getItem('settings.viewMode') === '"grid"'`, { timeout: 8000 });

    await waitForDisk(
      () => (readValues(settingsFile) ?? {})['settings.viewMode'] === 'grid',
      'config.json 应写入 viewMode',
    );
    const settings = readValues(settingsFile);
    h.assert.strictEqual(
      settings['settings.iconSize'],
      96,
      `旧存储里的 iconSize 必须先被迁移：${JSON.stringify(settings)}`,
    );
    const state = readValues(stateFile);
    h.assert.strictEqual(state?.['sidebar.collapsed'], true, `数据键应进 state.json：${JSON.stringify(state)}`);
    // 影子副本仍在（回滚与既有断言依赖）
    const mirror = await h.js(win, `localStorage.getItem('settings.viewMode')`);
    h.assert.strictEqual(mirror.value, '"grid"', '旧存储影子副本应同步写入');
  });

  await h.run('124b 200 ms 合并：同键连续写入只落盘一次', async () => {
    const win = await h.createTestWindow();
    const before = await h.js(win, `window.electron.configDiagnostics()`);
    h.assert.ok(before.ok, `诊断失败：${before.error ?? ''}`);

    await h.js(win, `(async () => {
      // 不 await：两次写入落在同一个合并窗口里
      window.electron.configSet({ 'settings.iconSize': 56 });
      window.electron.configSet({ 'settings.iconSize': 64 });
      return true;
    })()`);

    await waitForDisk(
      () => (readValues(settingsFile) ?? {})['settings.iconSize'] === 64,
      'config.json 应写入后写的 iconSize=64',
    );
    const after = await h.js(win, `window.electron.configDiagnostics()`);
    h.assert.ok(after.ok, `诊断失败：${after.error ?? ''}`);
    h.assert.strictEqual(
      after.value.revision - before.value.revision,
      1,
      `合并窗口内两次写入应只产生一个 revision（before=${before.value.revision} after=${after.value.revision}）`,
    );
  });

  await h.run('124c 恢复默认：删键而不是写默认值，数据键保留', async () => {
    const win = await h.createTestWindow();
    await h.js(win, `window.electron.configSet({
      'settings.iconSize': 88,
      'settings.sortBy': 'size',
      'sidebar.collapsed': true,
    })`);

    const recorded = await h.js(win, `(async () => {
      window.__removedKeys = [];
      window.electron.configOnChanged((change) => {
        if (change.removed) window.__removedKeys.push(change.key);
      });
      const result = await window.electron.configResetSettings();
      return { result, removed: window.__removedKeys.length ? window.__removedKeys : [] };
    })()`);
    h.assert.ok(recorded.ok, `恢复默认调用失败：${recorded.error ?? ''}`);
    h.assert.strictEqual(recorded.value.result.ok, true, `恢复默认应成功：${JSON.stringify(recorded.value.result)}`);

    await waitForDisk(
      () => {
        const values = readValues(settingsFile);
        return values !== null && Object.keys(values).length === 0;
      },
      '恢复默认后所有 settings 键都应从 config.json 消失',
    );
    h.assert.ok(
      readValues(stateFile)?.['sidebar.collapsed'] === true,
      '数据键（state）不得被恢复默认清掉',
    );
    h.assert.strictEqual(fs.existsSync(settingsFile), true, '配置文件必须保留（否则状态退回 fresh）');

    // 广播必须是 removed（而不是 value=默认值），否则订阅方会把它当显式设置写回
    const removed = await h.js(win, `window.__removedKeys.slice()`);
    h.assert.ok(removed.ok, `读取 removed 记录失败：${removed.error ?? ''}`);
    h.assert.ok(
      removed.value.includes('settings.iconSize') && removed.value.includes('settings.sortBy'),
      `广播应含 removed 键：${JSON.stringify(removed.value)}`,
    );
  });

  h.finish();
})();
