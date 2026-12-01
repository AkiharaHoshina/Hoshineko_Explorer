/**
 * e2e 47：固定目录顺序的实时同步与选择器只读（v0 步 6d：配置链路）。
 * - 主窗口间实时同步：另一主窗口完成拖拽排序 = 写 `sidebar.pinned` 到
 *   配置 → 主进程 `config:changed` 广播 → 主窗口 A 侧边栏实时变序；
 * - 配置变化后主进程广播 `picker:pinned-dirs-changed`（服务模式语义，
 *   harness 与 main.ts 共用 `derivePickerInjection`）→ 打开中的选择器
 *   实时跟随；
 * - 选择器/保存器固定条目不可拖拽（顺序只读），主窗口条目可拖拽。
 */
const h = require('./harness.cjs');
const path = require('path');

(async () => {
  await h.setupApp();

  await h.run('47 固定目录顺序实时同步', async () => {
    const dir = h.tempDir();
    const pinA = path.join(dir, 'pin-A');
    const pinB = path.join(dir, 'pin-B');
    const pinC = path.join(dir, 'pin-C');
    h.makeFileTree(dir, { 'pin-A/a.txt': 'x', 'pin-B/b.txt': 'y', 'pin-C/c.txt': 'z' });

    const pin = (p) => ({ name: path.basename(p), path: p, isDir: true });
    const json = (v) => JSON.stringify(JSON.stringify(v));
    /** 侧边栏固定条目按 DOM 顺序的 data-sidebar-target 列表（JSON） */
    const pinsOrderExpr = () =>
      `JSON.stringify([...document.querySelectorAll('.sidebar-pin-label')].map(e => e.closest('.sidebar-item')?.dataset.sidebarTarget))`;
    const order = (paths) => json(paths.map((p) => `place:${p}`));

    // 主窗口 A（当前路径为测试目录）
    const win = await h.createTestWindow({ argv: ['electron', dir] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    // 第二个主窗口 B：验证配置广播会同步到所有窗口
    const writer = await h.createTestWindow();
    await h.waitFor(writer, `!!document.querySelector('.sidebar')`);

    // 初始顺序 A, B, C（等价于某主窗口完成一次拖拽排序，写入配置）
    h.setConfig({ 'sidebar.pinned': [pin(pinA), pin(pinB), pin(pinC)] });

    // 主窗口 A/B 都实时收到 config:changed 并按新顺序渲染
    await h.waitFor(win, `${pinsOrderExpr()} === ${order([pinA, pinB, pinC])}`);
    await h.waitFor(writer, `${pinsOrderExpr()} === ${order([pinA, pinB, pinC])}`);
    h.assert.strictEqual(
      (await h.js(win, `!!document.querySelector('.sidebar-item[data-sidebar-target="place:${pinA}"]')?.draggable`)).value,
      true,
      '主窗口固定条目应可拖拽（可排序）',
    );
    // 打开选择器：注入当前配置顺序
    await h.js(win, `window.__pickerResult = window.electron.openPicker({ mode: 'items' }).then((p) => { window.__pickerResult = p; return p; }); true`);
    let picker = null;
    {
      const start = Date.now();
      while (Date.now() - start < 10000) {
        const wins = h.getWindows().filter((w) => w !== win && w !== writer);
        if (wins.length > 0) { picker = wins[0]; break; }
        await h.sleep(100);
      }
    }
    h.assert.ok(picker, '应创建选择器窗口');
    await h.waitFor(picker, `!!document.querySelector('.picker-topbar')`);
    await h.waitFor(picker, `${pinsOrderExpr()} === ${order([pinA, pinB, pinC])}`);
    h.assert.strictEqual(
      (await h.js(picker, `!!document.querySelector('.sidebar-item[data-sidebar-target="place:${pinA}"]')?.draggable`)).value,
      false,
      '选择器固定条目不应可拖拽（顺序只读）',
    );

    // 主窗口完成一次排序（等价于拖拽落定）：C, A, B
    // → 写配置 → 广播 → 打开中的选择器实时跟随
    h.setConfig({ 'sidebar.pinned': [pin(pinC), pin(pinA), pin(pinB)] });
    await h.waitFor(win, `${pinsOrderExpr()} === ${order([pinC, pinA, pinB])}`);
    await h.waitFor(picker, `${pinsOrderExpr()} === ${order([pinC, pinA, pinB])}`);

    // 连续再排序：B, A, C —— 连续变更同样实时跟随
    h.setConfig({ 'sidebar.pinned': [pin(pinB), pin(pinA), pin(pinC)] });
    await h.waitFor(win, `${pinsOrderExpr()} === ${order([pinB, pinA, pinC])}`);
    await h.waitFor(picker, `${pinsOrderExpr()} === ${order([pinB, pinA, pinC])}`);

    await h.js(picker, `window.electron.resolvePicker(null); true`);
  });

  h.finish();
})();
