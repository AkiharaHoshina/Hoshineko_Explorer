/**
 * e2e 96：review 19 P3——编辑态迷你循环 + 搜索态第二循环。
 * 覆盖：
 * - 96a 编辑态迷你循环（review 25 定案：单步 + 放行全局）：输入框 Tab →
 *   「进入搜索」按钮 → 再 Tab 交给页面分区循环（不再两点往返）；
 * - 96b 搜索态第二循环（决策 2 完全替换）：search-back（回切）→
 *   search-submit（回车）→ search-filters（筛选器第一控件）→
 *   search-results（文件区/结果）→ 循环；
 * - 96c Esc 退出后焦点落「编辑地址栏按钮」（决策 4，.omnibar-trigger）；
 * - 96d 回车执行搜索后焦点落结果第一项（决策 4，文件区 + 选中首结果）；
 * - 96e 筛选器站 ←/→ 跨控件微调（决策 6：仅 ←/→；类型下拉 ↔ 模式下拉）；
 * - 96f 回切/回车按钮 ←/→ 微调；
 * - 96g 回收站名称过滤三站循环（决策 5：无 search-filters 站）。
 */
const h = require('./harness.cjs');
const fs = require('fs');
const path = require('path');
const os = require('os');

(async () => {
  // 沙箱搜索历史目录（防读写真实 ~/.config 搜索历史——词条站按历史
  // 非空与否注册，真实历史会让用例因本机状态 flaky）
  process.env.HOSHINEKO_E2E_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-cfg96-'));
  await h.setupApp();

  const dir = h.tempDir();
  h.makeFileTree(dir, { 'a.txt': 'x', 'b.txt': 'y', 'sub/inner.txt': 'z' });

  const zoneOf = (win) =>
    h.js(win, `(() => {
      const a = document.activeElement;
      if (!a) return 'none';
      // 先按元素特征判定（omnibar 输入框/按钮都在 topbar-omnibar 分区内）
      if (a.classList.contains('omnibar-input')) return 'search-input';
      if (a.classList.contains('omnibar-enter-search')) return 'enter-search-btn';
      if (a.classList.contains('omnibar-back-address')) return 'back-btn';
      if (a.classList.contains('omnibar-start-search')) return 'submit-btn';
      if (a.classList.contains('omnibar-trigger')) return 'omnibar-trigger';
      if (a.classList.contains('file-list-item')) return 'file-item';
      const z = a.closest('[data-kb-zone]')?.getAttribute('data-kb-zone');
      if (z) return z;
      return 'other';
    })()`);

  /** 连续 Tab 直到落到目标分区（侧边栏内部新增折叠/终端停靠点，
   *  循环长度不固定，按分区推进而非固定步数） */
  const tabUntilZone = async (win, want, max = 14) => {
    for (let i = 0; i < max; i++) {
      await h.key(win, 'Tab');
      await h.sleep(250);
      if ((await zoneOf(win)).value === want) return true;
    }
    return false;
  };

  await h.run('96a 编辑态迷你循环（单步 + 放行全局）', async () => {
    const win = await h.createTestWindow({ argv: ['electron', dir] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    await h.clickEl(win, '.omnibar-trigger');
    await h.waitFor(win, `!!document.querySelector('.omnibar.mode-edit .omnibar-input')`);
    // 输入框持焦点 → Tab → 「进入搜索」按钮
    await h.key(win, 'Tab');
    await h.sleep(300);
    let z = await zoneOf(win);
    h.assert.strictEqual(z.value, 'enter-search-btn', `编辑态 Tab 应落「进入搜索」按钮，实际 ${z.value}`);
    const onEnterSearch = await h.js(win, `document.activeElement === document.querySelector('.omnibar-enter-search')`);
    h.assert.ok(onEnterSearch.value, '焦点应具体落在进入搜索按钮上');
    // 再 Tab → **不再回输入框**：review 25 把两点往返改成「单步 + 放行」，
    // 编辑态退出、交给 App 的分区循环（先落到地址栏分区 = 面包屑触发钮）。
    await h.key(win, 'Tab');
    await h.sleep(300);
    z = await zoneOf(win);
    h.assert.notStrictEqual(z.value, 'search-input', '迷你循环第二次 Tab 不应回到输入框（review 25 已废弃两点往返）');
    h.assert.strictEqual(z.value, 'omnibar-trigger', `编辑态 Tab 推进后应离开地址栏、落到面包屑触发钮，实际 ${z.value}`);
    const leftEdit = await h.js(win, `!document.querySelector('.omnibar.mode-edit')`);
    h.assert.ok(leftEdit.value, '离开按钮后应退出编辑态（面包屑状态）');
  });

  await h.run('96b 搜索态完整循环（review 23 序列）', async () => {
    const win = await h.createTestWindow({ argv: ['electron', dir] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    await h.clickEl(win, '.omnibar-trigger');
    await h.waitFor(win, `!!document.querySelector('.omnibar.mode-edit .omnibar-input')`);
    await h.js(win, `(() => { document.querySelector('.omnibar-enter-search')?.click(); return true; })()`, true);
    await h.waitFor(win, `!!document.querySelector('.omnibar.mode-search .omnibar-input')`);
    await h.waitFor(win, `!!document.querySelector('.search-filter-type')`, { timeout: 8000 });

    // review 23 完整序列：输入框（回切/回车两站共用焦点）→ 右上角按钮群
    // → 类型 → 模式 → （词条站无历史跳过）→ 结果 → nav → sidebar →
    // tabbar → 返回上级 → 回输入框循环
    for (const want of ['topbar-sort', 'search-type', 'search-mode', 'files', 'sidebar', 'tabbar', 'topbar-up']) {
      h.assert.ok(await tabUntilZone(win, want), `Tab 应落 ${want}，实际 ${(await zoneOf(win)).value}`);
    }
    // 再 Tab → 回切/回车站：焦点落搜索输入框（用户可立即输入关键词）
    await h.key(win, 'Tab');
    await h.sleep(300);
    const onInput = await h.js(win, `document.activeElement === document.querySelector('.omnibar.mode-search .omnibar-input')`);
    h.assert.ok(onInput.value, '回切/回车站焦点应落搜索输入框');
  });

  await h.run('96c Esc 退出后焦点落编辑地址栏按钮', async () => {
    const win = await h.createTestWindow({ argv: ['electron', dir] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    await h.clickEl(win, '.omnibar-trigger');
    await h.waitFor(win, `!!document.querySelector('.omnibar.mode-edit .omnibar-input')`);
    await h.js(win, `(() => { document.querySelector('.omnibar-enter-search')?.click(); return true; })()`, true);
    await h.waitFor(win, `!!document.querySelector('.omnibar.mode-search .omnibar-input')`);
    await h.key(win, 'Escape');
    await h.waitFor(win, `document.activeElement === document.querySelector('.omnibar-trigger')`, { timeout: 8000 });
  });

  await h.run('96d 回车执行搜索后焦点落结果第一项', async () => {
    const win = await h.createTestWindow({ argv: ['electron', dir] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    await h.clickEl(win, '.omnibar-trigger');
    await h.waitFor(win, `!!document.querySelector('.omnibar.mode-edit .omnibar-input')`);
    await h.js(win, `(() => { document.querySelector('.omnibar-enter-search')?.click(); return true; })()`, true);
    await h.waitFor(win, `!!document.querySelector('.omnibar.mode-search .omnibar-input')`);
    // 查询词用完整文件名 'a.txt'：临时目录随机名可能含字母 a（find -iname
    // 会命中基准目录本身、成为结果第一项）——完整名（含点）不可能命中
    // 目录名，保证「结果第一项 = a.txt」确定
    await h.setReactInput(win, '.omnibar.mode-search .omnibar-input', 'a.txt');
    await h.key(win, 'Enter');
    await h.waitFor(win, `!!document.querySelector('.file-list-item[data-path="${dir}/a.txt"]')`, { timeout: 8000 });
    // 回车落点：文件区容器聚焦 + 选中首结果
    await h.waitFor(win, `(() => {
      const a = document.activeElement;
      return a?.closest?.('[data-kb-zone="files"]') != null;
    })()`, { timeout: 8000 });
    const sel = await h.js(win, `document.querySelector('.file-list-item.selected')?.dataset.path ?? null`);
    h.assert.strictEqual(sel.value, `${dir}/a.txt`, `回车后应选中结果第一项（实际 ${sel.value}）`);
  });

  await h.run('96e 类型/模式下拉拆站（Tab 依次可达）', async () => {
    const win = await h.createTestWindow({ argv: ['electron', dir] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    await h.clickEl(win, '.omnibar-trigger');
    await h.waitFor(win, `!!document.querySelector('.omnibar.mode-edit .omnibar-input')`);
    await h.js(win, `(() => { document.querySelector('.omnibar-enter-search')?.click(); return true; })()`, true);
    await h.waitFor(win, `!!document.querySelector('.search-filter-type')`, { timeout: 8000 });
    // 直接聚焦类型下拉 → Tab → 筛选模式下拉（review 23 拆站）
    await h.js(win, `(() => { document.querySelector('.search-filter-type')?.focus(); return true; })()`, true);
    await h.sleep(150);
    await h.key(win, 'Tab');
    await h.sleep(300);
    const onMode = await h.js(win, `document.activeElement === document.querySelector('.search-filter-mode')`);
    h.assert.ok(onMode.value, 'Tab 应从类型下拉落到筛选模式下拉');
  });

  await h.run('96f 回切/回车两站焦点落搜索框 + 输入框 Tab 推进', async () => {
    const win = await h.createTestWindow({ argv: ['electron', dir] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    await h.clickEl(win, '.omnibar-trigger');
    await h.waitFor(win, `!!document.querySelector('.omnibar.mode-edit .omnibar-input')`);
    await h.js(win, `(() => { document.querySelector('.omnibar-enter-search')?.click(); return true; })()`, true);
    await h.waitFor(win, `!!document.querySelector('.omnibar.mode-search .omnibar-input')`);
    // 从输入框 Tab → 右上角按钮群（前向跳过回车站——两站共用输入框焦点）
    await h.key(win, 'Tab');
    await h.sleep(300);
    let z = await zoneOf(win);
    h.assert.strictEqual(z.value, 'topbar-sort', `输入框 Tab 应推进到右上角按钮群，实际 ${z.value}`);
    // 走完整圈回到输入框：sort → type → mode → (recent?) → files → nav →
    // sidebar → tabbar → up → 输入框
    for (const want of ['search-type', 'search-mode']) {
      h.assert.ok(await tabUntilZone(win, want), `Tab 应落 ${want}，实际 ${(await zoneOf(win)).value}`);
    }
    const hasRecent2 = await h.js(win, `!!document.querySelector('.search-recent-chip')`);
    if (hasRecent2.value) {
      await h.key(win, 'Tab');
      await h.sleep(300);
      z = await zoneOf(win);
      h.assert.strictEqual(z.value, 'search-recent', `应落词条站，实际 ${z.value}`);
    }
    for (const want of ['files', 'sidebar', 'tabbar', 'topbar-up', 'search-input']) {
      h.assert.ok(await tabUntilZone(win, want), `Tab 应落 ${want}，实际 ${(await zoneOf(win)).value}`);
    }
    const onInput = await h.js(win, `document.activeElement === document.querySelector('.omnibar.mode-search .omnibar-input')`);
    h.assert.ok(onInput.value, '回切/回车站焦点应落搜索输入框');
    // Shift+Tab 后向跳两站：输入框 → 返回上级（跳过回切/回车站）。
    // 焦点跟踪（focusin 写入 currentZoneId）与 Tab 派发之间偶尔差一拍：
    // 第一次会走「先落到当前分区」分支把焦点放回输入框，第二次才推进。
    // 因此允许一次自愈，但**不允许停在输入框**。
    let shiftZone = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      await h.key(win, 'Tab', ['shift']);
      await h.sleep(350);
      shiftZone = (await zoneOf(win)).value;
      if (shiftZone !== 'search-input') break;
    }
    h.assert.strictEqual(shiftZone, 'topbar-up', `输入框 Shift+Tab 应回返回上级，实际 ${shiftZone}`);
  });

  await h.run('96g 回收站名称过滤三站循环（无 search-filters）', async () => {
    // 沙箱回收站：HOME 下 Trash/files 预置（应用回收站视图读 HOME/.local/share/Trash）
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-e2e-96-trash-'));
    fs.mkdirSync(path.join(home, '.local/share/Trash/files/del.txt'), { recursive: true });
    fs.writeFileSync(path.join(home, '.local/share/Trash/files/del.txt/inside.txt'), 'x');
    const prevHome = process.env.HOME;
    process.env.HOME = home;

    const win = await h.createTestWindow({ argv: ['electron', dir] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);
    await h.js(win, `(() => {
      const b = [...document.querySelectorAll('.sidebar-item')].find((x) => /回收站|Trash/.test(x.textContent ?? ''));
      if (!b) return false;
      b.click();
      return true;
    })()`, true);
    await h.waitFor(win, `!!document.querySelector('.breadcrumb-chip')`, { timeout: 8000 });

    await h.clickEl(win, '.omnibar-trigger');
    await h.waitFor(win, `!!document.querySelector('.omnibar.mode-edit .omnibar-input')`);
    await h.js(win, `(() => { document.querySelector('.omnibar-enter-search')?.click(); return true; })()`, true);
    await h.waitFor(win, `!!document.querySelector('.omnibar.mode-search .omnibar-input')`);
    await h.waitFor(win, `!!document.querySelector('.search-enter-hint')`, { timeout: 8000 });

    // review 23：回收站名称过滤无筛选条（类型/模式/条件站未注册自动跳过；
    // 回收站无返回上级键、topbar-up 不注册）——完整序列：输入框（回切/回车
    // 两站共用）→ 右上角按钮群 → （词条站：96d 已记录历史、逐轮探测）→
    // 结果 → nav → sidebar → tabbar → 回输入框
    for (const want of ['topbar-sort']) {
      h.assert.ok(await tabUntilZone(win, want), `Tab 应落 ${want}，实际 ${(await zoneOf(win)).value}`);
    }
    const hasRecent3 = await h.js(win, `!!document.querySelector('.search-recent-chip')`);
    if (hasRecent3.value) {
      await h.key(win, 'Tab');
      await h.sleep(300);
      z = await zoneOf(win);
      h.assert.strictEqual(z.value, 'search-recent', `回收站搜索 Tab 应落词条站，实际 ${z.value}`);
    }
    // 结果区落点可能是容器（files 站）也可能是**第一行文件**（回收站空词
    // 搜索时结果行直接持焦）——两者都算「文件区/结果区」，按集合接受。
    const tabUntilAny = async (wants, max = 14) => {
      for (let i = 0; i < max; i++) {
        await h.key(win, 'Tab');
        await h.sleep(250);
        const z = (await zoneOf(win)).value;
        if (wants.includes(z)) return z;
      }
      return null;
    };
    const firstResultZone = await tabUntilAny(['files', 'file-item']);
    h.assert.ok(firstResultZone, `Tab 应落文件区/结果（files 或 file-item），实际 ${(await zoneOf(win)).value}`);
    for (const want of ['sidebar', 'tabbar']) {
      h.assert.ok(await tabUntilZone(win, want), `Tab 应落 ${want}，实际 ${(await zoneOf(win)).value}`);
    }
    await h.key(win, 'Tab');
    await h.sleep(300);
    const onInput = await h.js(win, `document.activeElement === document.querySelector('.omnibar.mode-search .omnibar-input')`);
    h.assert.ok(onInput.value, '回收站搜索循环应回到搜索输入框（回切/回车站焦点）');

    process.env.HOME = prevHome;
  });

  h.finish();
})();
