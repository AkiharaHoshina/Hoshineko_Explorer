/**
 * e2e 42：搜索分类（settings.searchGroupByDir）应用/确定时生效 + 搜索态强制分组按钮。
 * - 设置项名称为「搜索结果按所在目录分类」（中英文双匹配定位）；
 * - 设置对话框内切换开关只改预览（搜索结果分组不变），点「确定」
 *  （应用并关闭）才生效；
 * - 生效且搜索页面打开时：右上角分类按钮强制高亮（filled 变体）且点击
 *   无效（配置里的分组开关不变）；退出搜索后恢复可点。
 */
const h = require('./harness.cjs');

(async () => {
  await h.setupApp();

  await h.run('42 搜索分类确定时生效 + 搜索态强制分组按钮', async () => {
    const dir = h.tempDir();
    h.makeFileTree(dir, { 'root.txt': 'x', 'sub/a.txt': 'y', 'sub/b.txt': 'z' });

    const win = await h.createTestWindow({ argv: ['electron', dir] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    const groupBtnTag = `(() => {
      const zone = document.querySelector('[data-kb-zone="topbar-sort"]');
      const btn = zone?.querySelector('md-filled-icon-button, md-icon-button, md-tonal-icon-button, md-outlined-icon-button');
      return btn ? btn.tagName.toLowerCase() : null;
    })()`;
    const dirHeaders = `[...document.querySelectorAll('.file-group-header')].some(h => (h.textContent ?? '').trim().startsWith('/'))`;

    // 先把分组开关（语义分组）关掉：用于区分「强制高亮」与「开关自身高亮」
    await h.clickEl(win, '[data-kb-zone="topbar-sort"] md-filled-icon-button, [data-kb-zone="topbar-sort"] md-icon-button');
    await h.waitForConfig('settings.groupingEnabled', false);

    // 搜索 'a'（默认 settings.searchGroupByDir=true）→ 结果按目录分组
    await h.searchViaOmnibar(win, 'a');
    await h.waitFor(win, `!!document.querySelector('.file-list-item[data-path="${dir}/sub/a.txt"]')`, { timeout: 8000 });
    await h.waitFor(win, dirHeaders, 8000);

    // 搜索态 + 搜索分类开启：分组按钮强制高亮（groupingEnabled=false 仍 filled）
    const forcedTag = await h.js(win, groupBtnTag);
    h.assert.strictEqual(forcedTag.value, 'md-filled-icon-button', '搜索态分组按钮应强制高亮（filled 变体）');

    // 强制态点击无效：分组开关不变
    await h.clickEl(win, '[data-kb-zone="topbar-sort"] md-filled-icon-button, [data-kb-zone="topbar-sort"] md-icon-button');
    await h.sleep(400);
    const gStill = h.getConfig('settings.groupingEnabled');
    h.assert.strictEqual(gStill, false, '强制态点击分组按钮不应改变分组开关');

    // ── review 26 设置页化：立即生效 ──
    const toggleSearchGroupSwitch = async (expect) => {
      await h.openSettingsPage(win, `/搜索|Search/`);
      await h.waitFor(win, `!!document.querySelector('.settings-row')`, { timeout: 8000 });
      await h.js(
        win,
        `(() => {
          const rows = [...document.querySelectorAll('.settings-row')];
          const row = rows.find((r) => /搜索结果按所在目录分类|Group search results by directory/.test(r.textContent ?? ''));
          const sw = row ? row.querySelector('md-switch') : null;
          if (!sw) return false;
          sw.click();
          return true;
        })()`,
        true,
      );
      // 立即生效：配置即刻变化
      await h.waitForConfig('settings.searchGroupByDir', expect, 8000);
    };

    // 切到设置页关掉搜索分类（立即生效——标签页离开搜索视图后须重新发起
    // 搜索验证结果形态）
    await toggleSearchGroupSwitch(false);
    // 回文件页重新搜索：不再按目录分组（设置页上搜索被 toast 拒绝，
    // 须先导航回目录——地址栏编辑态输入目录路径）
    await h.clickEl(win, '.omnibar-trigger');
    await h.waitFor(win, `!!document.querySelector('.omnibar.mode-edit .omnibar-input')`);
    await h.setReactInput(win, '.omnibar.mode-edit .omnibar-input', dir);
    await h.key(win, 'Enter');
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`, 8000);
    await h.searchViaOmnibar(win, 'a');
    await h.waitFor(win, `!!document.querySelector('.file-list-item[data-path="${dir}/sub/a.txt"]')`, { timeout: 8000 });
    await h.waitFor(win, `!(${dirHeaders})`, 8000);
    const ungroupedTag = await h.js(win, groupBtnTag);
    h.assert.strictEqual(ungroupedTag.value, 'md-icon-button', '关闭搜索分类后分组按钮应恢复 standard 变体');

    // 再切回开启 → 重新搜索：结果按目录分组且按钮再次强制高亮
    await toggleSearchGroupSwitch(true);
    await h.clickEl(win, '.omnibar-trigger');
    await h.waitFor(win, `!!document.querySelector('.omnibar.mode-edit .omnibar-input')`);
    await h.setReactInput(win, '.omnibar.mode-edit .omnibar-input', dir);
    await h.key(win, 'Enter');
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`, 8000);
    await h.searchViaOmnibar(win, 'a');
    await h.waitFor(win, `!!document.querySelector('.file-list-item[data-path="${dir}/sub/a.txt"]')`, { timeout: 8000 });
    await h.waitFor(win, dirHeaders, 8000);
    const forcedTag2 = await h.js(win, groupBtnTag);
    h.assert.strictEqual(forcedTag2.value, 'md-filled-icon-button', '重新开启后搜索态分组按钮应再次强制高亮');

    // 退出搜索（清除按钮）→ 分组按钮恢复可点（groupingEnabled=false → standard）
    await h.clickEl(win, '[title="清除搜索"], [title="Clear Search"]');
    await h.waitFor(win, `!document.querySelector('.search-filter-type')`, 8000);
    const restoredTag = await h.js(win, groupBtnTag);
    h.assert.strictEqual(restoredTag.value, 'md-icon-button', '退出搜索后分组按钮应恢复 standard 变体');
    await h.clickEl(win, '[data-kb-zone="topbar-sort"] md-filled-icon-button, [data-kb-zone="topbar-sort"] md-icon-button');
    await h.waitForConfig('settings.groupingEnabled', true);
  });

  h.finish();
})();
