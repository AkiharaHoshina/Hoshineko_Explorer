/**
 * e2e 129：选择器的「初始目录加载」不得覆盖用户导航（迟到覆盖回归）。
 *
 * 背景（真实缺陷，用户环境报 e2e 32 偶发失败）：
 * 选择器打开时会异步发起一次默认目录加载（`getPickerConfig` → `getHomePath`
 * → `stat` → `listDir`）。导航（点击侧边栏固定项 / 地址栏进入目录 / 搜索）
 * 与它并发时，**先发起的加载可能后返回**，把用户刚导航到的目录顶回去——
 * 表现为「点了没反应 / 点完又自己弹回原来的目录」。
 *
 * 复现手法：把初始目录换成一个需要十几万次 stat 的慢目录（4 万个条目），
 * 让它必然晚于点击返回；点击固定项后持续观察 3 秒，文件区不得出现初始
 * 目录的条目（即导航结果不得被迟到的初始加载覆盖）。
 *
 * 修复：`FilePicker.loadPath` 加目录加载序号守卫（`loadSeqRef`），并且
 * 初始默认加载在用户已经发起过加载时整体让位（`userLoadStartedRef`）。
 */
const h = require('./harness.cjs');
const fs = require('fs');
const path = require('path');

/** 慢目录条目数：4 万条目测列目录 ≥1s，足以让初始加载晚于点击 */
const SLOW_ENTRIES = 40000;

(async () => {
  await h.setupApp();

  await h.run('129 选择器初始目录加载不得覆盖用户导航（慢目录）', async () => {
    const dir = h.tempDir();
    const pinDir = path.join(dir, 'PinTarget');
    h.makeFileTree(dir, { 'PinTarget/x.txt': 'x', 'PinTarget/y.txt': 'y' });

    // 慢目录先建好再开窗口：文件创建是同步的，别让它挡住被测窗口的首帧
    const slowDir = path.join(dir, 'SlowHome');
    fs.mkdirSync(slowDir, { recursive: true });
    for (let i = 0; i < SLOW_ENTRIES; i += 1) {
      fs.writeFileSync(path.join(slowDir, `f${i}`), '');
    }

    const win = await h.createTestWindow({ argv: ['electron', dir] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);
    h.setConfig({
      'sidebar.pinned': [{ name: 'PinTarget', path: pinDir, isDir: true }],
    });

    // 初始目录 = 慢目录：模拟慢盘/大目录下「默认加载迟到」
    await h.js(win, `window.electron.openPicker({ mode: 'items', initialPath: ${JSON.stringify(slowDir)} }); true`);
    let picker = null;
    {
      const start = Date.now();
      while (Date.now() - start < 10000) {
        const wins = h.getWindows().filter((w) => w !== win);
        if (wins.length > 0) { picker = wins[0]; break; }
        await h.sleep(50);
      }
    }
    h.assert.ok(picker, '应创建选择器窗口');
    await h.waitFor(picker, `!!document.querySelector('.picker-topbar')`);
    await h.waitFor(picker, `document.querySelectorAll('.sidebar-pin-label').length === 1`);

    // 固定项可能落在第 2 页（Places 分页），坐标点击前先切页
    const pinItem = `.sidebar-item[data-sidebar-target="place:${pinDir}"]`;
    const pageIndex = await h.js(picker, `(() => [...document.querySelectorAll('.sidebar-page')].findIndex((p) => p.querySelector(${JSON.stringify(pinItem)})))()`);
    h.assert.ok(pageIndex.value >= 0, '固定项应渲染在某个 Places 页里');
    const activeIndex = await h.js(picker, `(() => [...document.querySelectorAll('.sidebar-page')].findIndex((p) => p.hasAttribute('data-active')))()`);
    if (activeIndex.value !== pageIndex.value) {
      const switched = await h.js(picker, `(() => {
        const dot = document.querySelectorAll('.sidebar-dot')[${pageIndex.value}];
        if (!dot) return false;
        dot.click();
        return true;
      })()`, true);
      h.assert.ok(switched.value, '应能切换到固定项所在的 Places 页');
      await h.waitFor(picker, `[...document.querySelectorAll('.sidebar-page')].findIndex((p) => p.hasAttribute('data-active')) === ${pageIndex.value}`);
    }
    // 切页有 180ms 滑入动画：点坐标前等条目确有尺寸（动画中 rect 也在变）
    await h.waitFor(picker, `(() => {
      const el = document.querySelector(${JSON.stringify(pinItem)});
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    })()`);

    // 用户导航：点固定项 → 进入 PinTarget
    await h.clickEl(picker, pinItem);
    await h.waitFor(picker, `!!document.querySelector('.file-list-item[data-path="${pinDir}/x.txt"]')`);

    // 迟到覆盖检测：初始（慢）目录的列表若在之后落地，文件区会出现它的条目
    const slowPrefix = `${slowDir}/`;
    let sawSlow = false;
    let lastCount = 0;
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const r = await h.js(picker, `(() => {
        const items = [...document.querySelectorAll('.file-list-item[data-path]')];
        return {
          slow: items.filter((el) => (el.dataset.path || '').startsWith(${JSON.stringify(slowPrefix)})).length,
          total: items.length,
        };
      })()`);
      if (r.ok && r.value) {
        lastCount = r.value.total;
        if (r.value.slow > 0) { sawSlow = true; break; }
      }
      await h.sleep(100);
    }
    h.assert.strictEqual(
      sawSlow,
      false,
      `导航结果被初始目录的迟到列表覆盖（3 秒内文件区出现了 ${slowPrefix} 下的条目）`,
    );
    // 导航结果仍在：迟到结果既没覆盖、也没把视图清空
    const stillThere = await h.js(picker, `!!document.querySelector('.file-list-item[data-path="${pinDir}/x.txt"]')`);
    h.assert.ok(stillThere.value, `3 秒后仍应停留在固定目录（当前文件条目数 ${lastCount}）`);

    await h.js(picker, `window.electron.resolvePicker(null); true`);
    const t0 = Date.now();
    while (Date.now() - t0 < 5000) {
      if (picker.isDestroyed()) break;
      await h.sleep(50);
    }
    h.assert.ok(picker.isDestroyed(), '选择器窗口应已关闭');
  });

  h.finish();
})();
