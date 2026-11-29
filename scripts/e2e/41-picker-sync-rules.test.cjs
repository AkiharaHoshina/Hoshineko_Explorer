/**
 * e2e 41：选择器/保存器同步规则（立即同步组 + 变更即同步组）。
 * - 立即同步组：`app:set-picker-view-prefs`（viewMode/iconSize/隐藏文件/
 *   实心图标/跑马灯/分类/排序/控件组折叠…）——选择器创建时注入、
 *   打开中经广播实时跟随；
 * - 变更即同步组：`app:set-picker-settings`（searchGroupByDir /
 *   showFullPathTitle / locale）——选择器创建时注入 config.settings，
 *   打开中经广播实时跟随，搜索结果按目录分组渲染（groupByDir 组头）。
 *   原「确认时同步组」：设置页面化（v4.0.1000）后无确定/取消，
 *   主窗口一动就上报。
 * 规则文档见 docs/选择器同步规则.md。
 */
const h = require('./harness.cjs');

(async () => {
  await h.setupApp();

  await h.run('41 选择器同步规则（立即组 + 变更组）', async () => {
    const dir = h.tempDir();
    h.makeFileTree(dir, { 'sub/a.txt': 'x', 'sub/b.txt': 'y' });

    const win = await h.createTestWindow({ argv: ['electron', dir] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    // ── 立即同步组：分类/排序随主窗口立即同步 ──
    await h.js(win, `window.electron.setPickerViewPrefs({
      viewMode: 'grid', iconSize: 64, showHiddenFiles: true,
      filledIcons: false, marqueeEnabled: true,
      sortBy: 'size', sortOrder: 'desc', groupingEnabled: false,
    })`);

    await h.js(win, `window.electron.openPicker({ mode: 'items' }); true`);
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

    const cfg = await h.js(picker, `window.electron.getPickerConfig()`);
    h.assert.ok(cfg.value.viewPrefs, '选择器配置应注入 viewPrefs');
    h.assert.strictEqual(cfg.value.viewPrefs.sortBy, 'size', '注入的排序字段应为 size');
    h.assert.strictEqual(cfg.value.viewPrefs.sortOrder, 'desc', '注入的排序方向应为 desc');
    h.assert.strictEqual(cfg.value.viewPrefs.groupingEnabled, false, '注入的分类开关应为 false');

    // 立即组实时广播：主窗口开分类 → 打开中的选择器立即出现分组头
    await h.js(win, `window.electron.setPickerViewPrefs({
      viewMode: 'grid', iconSize: 64, showHiddenFiles: true,
      filledIcons: false, marqueeEnabled: true,
      sortBy: 'size', sortOrder: 'desc', groupingEnabled: true,
    })`);
    await h.waitFor(picker, `document.querySelectorAll('.file-group-header').length > 0`, 8000);

    // ── 变更即同步组：搜索分类 + 标题栏完整路径 ──
    await h.js(win, `window.electron.setPickerSettings({ searchGroupByDir: true, showFullPathTitle: true })`);
    // 第二个选择器：创建时注入 config.settings（initialPath 定位到沙箱目录）
    await h.js(win, `window.electron.openPicker({ mode: 'items', initialPath: ${JSON.stringify(dir)} }); true`);
    let picker2 = null;
    {
      const start = Date.now();
      while (Date.now() - start < 10000) {
        const wins = h.getWindows().filter((w) => w !== win && w !== picker);
        if (wins.length > 0) { picker2 = wins[0]; break; }
        await h.sleep(100);
      }
    }
    h.assert.ok(picker2, '应创建第二个选择器窗口');
    await h.waitFor(picker2, `!!document.querySelector('.picker-topbar')`);
    const cfg2 = await h.js(picker2, `window.electron.getPickerConfig()`);
    h.assert.ok(cfg2.value.settings, '选择器配置应注入 settings 快照');
    h.assert.strictEqual(cfg2.value.settings.searchGroupByDir, true, '注入的搜索分类应为 true');
    h.assert.strictEqual(cfg2.value.settings.showFullPathTitle, true, '注入的标题栏完整路径应为 true');

    // 标题栏完整路径：开启时标题 = 模式标题 + 完整目录
    await h.waitFor(picker2, `document.title.includes(${JSON.stringify(dir)})`, 8000);

    // 实时广播（确认时组）：主窗口确认关闭完整路径 → 打开中的选择器
    // 标题回落为仅模式标题（不含目录路径）
    await h.js(win, `window.electron.setPickerSettings({ searchGroupByDir: true, showFullPathTitle: false })`);
    {
      const start = Date.now();
      let reverted = false;
      while (Date.now() - start < 8000) {
        const t = await h.js(picker2, `document.title`);
        if (t.ok && !t.value.includes(dir)) { reverted = true; break; }
        await h.sleep(100);
      }
      h.assert.ok(reverted, '关闭完整路径后打开中的选择器标题应回落为仅模式标题');
    }

    // 确认时组实时广播：打开中的选择器收到广播后，搜索结果按目录分组
    // （选择器内 omnibar 搜索 'a'，结果含 sub/a.txt 与根目录文件 → 出现
    // 目录组头）。先搜索拿到原始结果，再开广播验证分组头出现
    const sr = await h.js(picker2, `window.electron.search(${JSON.stringify(dir)}, 'a')`);
    h.assert.ok(sr.ok && sr.value.results.length > 0, '搜索应返回结果');
    // 搜索前把分组开关注入 false：搜索态下分组按钮仍强制高亮（证明
    // 高亮来自搜索分类强制而非继承分组开关）
    await h.js(win, `window.electron.setPickerViewPrefs({
      viewMode: 'grid', iconSize: 64, showHiddenFiles: true,
      filledIcons: false, marqueeEnabled: true,
      sortBy: 'size', sortOrder: 'desc', groupingEnabled: false,
    })`);
    // X8-A 选择器三态状态机（review 16 #2 定案）：面包屑 → 编辑 →
    // 进入搜索 → 搜索态输词（88 号手法；搜索态无 .omnibar-trigger）
    await h.clickEl(picker2, '.omnibar-trigger');
    await h.waitFor(picker2, `!!document.querySelector('.omnibar.mode-edit .omnibar-input')`);
    // js click（review 17 修复前按钮被 omnibar overflow:hidden 裁切、真实坐标点击
    // 落在被裁位置命中排序区——js click 确定性手法）
    await h.js(picker2, `(() => { const b = document.querySelector('.omnibar-enter-search'); if (!b) return false; b.click(); return true; })()`, true);
    await h.waitFor(picker2, `!!document.querySelector('.omnibar.mode-search .omnibar-input')`);
    await h.setReactInput(picker2, '.omnibar.mode-search .omnibar-input', 'a');
    await h.key(picker2, 'Enter');
    // 搜索筛选器与主窗口同款：结果行 + 类型/大小过滤
    await h.waitFor(picker2, `!!document.querySelector('.search-filter-type')`, 8000);
    // 搜索结果按目录分组（组头 = 目录路径）
    await h.waitFor(picker2, `document.querySelectorAll('.file-group-header').length > 0`, 8000);

    // 搜索分类开启 + 搜索态：分组按钮强制高亮（groupingEnabled=false 仍 filled）
    const forcedTag = await h.js(picker2, `(() => {
      const zone = document.querySelector('[data-kb-zone="topbar-sort"]');
      const btn = zone?.querySelector('md-filled-icon-button, md-icon-button, md-tonal-icon-button, md-outlined-icon-button');
      return btn ? btn.tagName.toLowerCase() : null;
    })()`);
    h.assert.strictEqual(forcedTag.value, 'md-filled-icon-button', '搜索态分组按钮应强制高亮（filled 变体）');

    // 强制态点击无效：分组开关 localStorage 不变
    const gBefore = await h.js(picker2, `localStorage.getItem('settings.groupingEnabled')`);
    await h.clickEl(picker2, '[data-kb-zone="topbar-sort"] md-filled-icon-button, [data-kb-zone="topbar-sort"] md-icon-button');
    await h.sleep(400);
    const gAfter = await h.js(picker2, `localStorage.getItem('settings.groupingEnabled')`);
    h.assert.strictEqual(gAfter.value, gBefore.value, '强制态点击分组按钮不应改变分组开关');

    // 退出搜索（清除按钮）→ 分组按钮恢复可点（groupingEnabled=false → standard）
    await h.clickEl(picker2, '[title="清除搜索"], [title="Clear Search"]');
    await h.waitFor(picker2, `!document.querySelector('.search-filter-type')`, 8000);
    const restoredTag = await h.js(picker2, `(() => {
      const zone = document.querySelector('[data-kb-zone="topbar-sort"]');
      const btn = zone?.querySelector('md-filled-icon-button, md-icon-button, md-tonal-icon-button, md-outlined-icon-button');
      return btn ? btn.tagName.toLowerCase() : null;
    })()`);
    h.assert.strictEqual(restoredTag.value, 'md-icon-button', '退出搜索后分组按钮应恢复 standard 变体');
    // 恢复后可点：先把本地开关置 false（须由主窗口写入——storage 事件
    // 只在其他窗口派发，选择器自写不更新自身状态；注入值优先于本地，
    // 本地为默认 true 时点击 true→true 不产生写入），再点击 → 本地翻转 true
    await h.js(win, `localStorage.setItem('settings.groupingEnabled', 'false'); true`);
    await h.sleep(300);
    await h.clickEl(picker2, '[data-kb-zone="topbar-sort"] md-filled-icon-button, [data-kb-zone="topbar-sort"] md-icon-button');
    await h.waitFor(picker2, `localStorage.getItem('settings.groupingEnabled') === 'true'`, 5000);
  });

  h.finish();
})();
