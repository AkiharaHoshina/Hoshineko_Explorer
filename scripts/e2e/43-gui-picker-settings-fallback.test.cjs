/**
 * e2e 43：GUI 模式选择器的设置回落（真实 main.ts 只在服务模式注入
 * `pickerConfig.*`；GUI 模式选择器与主窗口共享同一份配置与 session）。
 *
 * v0 步 6d 起没有快照/上报 IPC：GUI 模式的同步通道是
 * - 建窗读取（preload 快照里的 config）；
 * - `config:changed` 广播（同一进程内所有窗口）；
 * - 旧 `storage` 事件（影子副本，仅兼容旧窗口）。
 *
 * 覆盖：
 * - 关闭 pickerConfig 注入（h.setPickerConfigInjection(false)）模拟 GUI 模式：
 *   `getPickerConfig().settings` 为 null，页面靠配置/本地存储画界面；
 * - 打开时同步：配置 showFullPathTitle=true → 标题含完整目录；
 * - 主窗口改配置（h.setConfig）→ config:changed → 打开中的选择器实时跟随；
 * - 搜索分类默认 true（目录组头）→ 配置改 false → 组头实时消失。
 */
const h = require('./harness.cjs');

(async () => {
  h.setPickerConfigInjection(false);
  await h.setupApp();

  await h.run('43 GUI 模式选择器设置回落（打开时同步 + config:changed 实时跟随）', async () => {
    const dir = h.tempDir();
    h.makeFileTree(dir, { 'root.txt': 'x', 'sub/a.txt': 'y', 'sub/b.txt': 'z' });

    // 主窗口已确认的设置状态：完整路径开启（GUI 经 useLocalStorage → config:set）
    h.setConfig({ 'settings.showFullPathTitle': true });

    const win = await h.createTestWindow({ argv: ['electron', dir] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    await h.js(win, `window.electron.openPicker({ mode: 'items', initialPath: ${JSON.stringify(dir)} }); true`);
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

    // GUI 模式：无 pickerConfig 注入（settings/viewPrefs 都不存在）
    const cfg = await h.js(picker, `window.electron.getPickerConfig()`);
    h.assert.strictEqual(cfg.value.settings ?? null, null, 'GUI 模式选择器不应注入 settings');
    h.assert.strictEqual(cfg.value.viewPrefs ?? null, null, 'GUI 模式选择器不应注入 viewPrefs');

    // 打开时同步：标题 = 「选择项目：完整目录」（配置里 showFullPathTitle=true）
    await h.waitFor(picker, `document.title.includes(${JSON.stringify(dir)})`, 8000);

    // 主窗口改配置 → config:changed → 打开中的选择器标题回落
    h.setConfig({ 'settings.showFullPathTitle': false });
    await h.waitFor(picker, `!document.title.includes(${JSON.stringify(dir)})`, 8000);

    // 搜索分类：默认 true → 搜索结果按目录分组（组头以 '/' 开头）
    // （X8-A 三态状态机入口：编辑 → 进入搜索 → 输词）
    await h.clickEl(picker, '.omnibar-trigger');
    await h.waitFor(picker, `!!document.querySelector('.omnibar.mode-edit .omnibar-input')`);
    // js click（review 17 修复前按钮被 omnibar overflow:hidden 裁切、真实坐标点击
    // 落在被裁位置命中排序区——js click 确定性手法）
    await h.js(picker, `(() => { const b = document.querySelector('.omnibar-enter-search'); if (!b) return false; b.click(); return true; })()`, true);
    await h.waitFor(picker, `!!document.querySelector('.omnibar.mode-search .omnibar-input')`);
    await h.setReactInput(picker, '.omnibar.mode-search .omnibar-input', 'a');
    await h.key(picker, 'Enter');
    await h.waitFor(picker, `!!document.querySelector('.search-filter-type')`, 8000);
    await h.waitFor(picker, `[...document.querySelectorAll('.file-group-header')].some(h => (h.textContent ?? '').trim().startsWith('/'))`, 8000);

    // 主窗口关闭搜索分类（写配置）→ 组头不再为目录路径
    h.setConfig({ 'settings.searchGroupByDir': false });
    await h.waitFor(picker, `![...document.querySelectorAll('.file-group-header')].some(h => (h.textContent ?? '').trim().startsWith('/'))`, 8000);
  });

  h.finish();
})();
