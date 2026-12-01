/**
 * e2e 126：服务模式的配置快照只下发选择器白名单子集（配置存储 v0 步 6b）。
 *
 * 背景：服务模式（`--portal` / `--filemanager1`）的选择器窗口跑在常驻进程里，
 * 与 GUI 共用 `config.json`，但只该看到「画界面需要的那几项」。快照带
 * `restricted: true`，`values` 由 `buildPickerConfigValues()` 按 16 键白名单
 * 构造；渲染层 `syncGet()` 对命中白名单的键用配置值、其余仍读自己的存储。
 *
 * 本用例用 `h.setRestrictedConfigSnapshot(true)` 让 harness 按 main.ts 的
 * 服务模式分支返回快照（须在创建选择器窗口之前打开这个开关）。
 *
 * 覆盖：
 * - 快照 `restricted: true`，且只含白名单键（`settings.previewWidth` 等不出现）；
 * - allowlist 内的键以配置为准（旧存储里的相反值不得赢）；
 * - 选择器实际按配置渲染（网格 + 隐藏文件不可见）。
 */
const h = require('./harness.cjs');
const path = require('path');

(async () => {
  await h.setupApp();

  const repoRoot = path.resolve(__dirname, '../..');
  const { PICKER_ALLOWLIST } = require(path.join(repoRoot, 'dist-electron/config/pickerAllowlist.js'));

  await h.run('126 服务模式 picker 只拿白名单子集', async () => {
    const dir = h.tempDir();
    h.makeFileTree(dir, {
      'a.txt': 'x',
      'b.txt': 'y',
      '.hidden.txt': 'h',
    });

    // 配置：视图网格 + 不显示隐藏文件；另放三个**非白名单**键，证明不外泄
    // （应用托管数据键要在建窗之前种，避免被首启/导航覆盖——见坑点手册）
    h.setConfig({
      'settings.viewMode': 'grid',
      'settings.showHiddenFiles': false,
      'settings.previewWidth': 55,
      'settings.calculateDirSize': false,
      'settings.newTabPath': '/tmp',
    });

    const win = await h.createTestWindow({ argv: ['electron', dir] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    // 旧存储放相反值：服务模式 picker 必须让配置赢（不能回落到它）
    await h.js(win, `localStorage.setItem('settings.viewMode', JSON.stringify('list')); localStorage.setItem('settings.showHiddenFiles', JSON.stringify(true)); true`);

    h.setRestrictedConfigSnapshot(true);
    try {
      await h.js(win, `window.__pickerResult = window.electron.openPicker({ mode: 'items', initialPath: ${JSON.stringify(dir)} }).then((p) => { window.__pickerResult = p; return p; }); true`);
      let picker = null;
      {
        const start = Date.now();
        while (Date.now() - start < 10000) {
          const wins = h.getWindows().filter((w) => w !== win);
          if (wins.length > 0) { picker = wins[0]; break; }
          await h.sleep(100);
        }
      }
      h.assert.ok(picker, '应创建选择器窗口');
      await h.waitFor(picker, `!!document.querySelector('.picker-topbar')`);
      await h.waitFor(picker, `document.querySelectorAll('.file-list-item').length >= 2`);

      // 1) 快照形态：restricted + 只含白名单键
      const snap = await h.js(picker, `window.electron.configSnapshot`);
      h.assert.strictEqual(snap.value.restricted, true, '服务模式快照应标记 restricted');
      const keys = Object.keys(snap.value.values);
      const leaked = keys.filter((k) => !PICKER_ALLOWLIST.includes(k));
      h.assert.deepStrictEqual(leaked, [], `不允许下发白名单外的键：${leaked.join(', ')}`);
      h.assert.strictEqual(snap.value.values['settings.viewMode'], 'grid', '白名单键应带配置值');
      h.assert.strictEqual(snap.value.values['settings.showHiddenFiles'], false);

      // 2) 渲染：配置赢过旧存储（网格而非列表）+ 隐藏文件不可见
      await h.waitFor(picker, `!!document.querySelector('.file-list-item')?.classList.contains('file-grid-item')`);
      const names = await h.js(picker, `[...document.querySelectorAll('.file-list-item')].map((e) => e.textContent ?? '').join('|')`);
      h.assert.ok(!names.value.includes('.hidden.txt'), `隐藏文件不应出现：${names.value}`);
      h.assert.ok(names.value.includes('a.txt') && names.value.includes('b.txt'), `普通文件应可见：${names.value}`);

      await h.js(picker, `window.electron.resolvePicker(null); true`);
    } finally {
      h.setRestrictedConfigSnapshot(false);
    }
  });

  h.finish();
})();
