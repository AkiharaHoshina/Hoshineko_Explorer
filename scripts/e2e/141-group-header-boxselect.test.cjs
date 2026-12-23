/**
 * e2e 141：从分类标题发起框选。
 *
 * 开启文件分类后，主窗口允许在 `.file-group-header` 上按下并拖拽出选框
 * （此前 mousedown 把标题和条目一起排除，导致从标题按下无法框选）；
 * 单击分类标题（不拖拽）应与点击空白处一致，清空当前选中集。
 */
const fs = require('fs');
const path = require('path');
const h = require('./harness.cjs');

(async () => {
  await h.setupApp();

  await h.run('141 分类标题区域可发起框选且单击标题清空选中', async () => {
    const dir = h.tempDir('hoshineko-e2e-group-box-');
    fs.mkdirSync(path.join(dir, 'subfolder'), { recursive: true });
    h.makeFileTree(dir, {
      'a.txt': 'a',
      'b.txt': 'b',
      'c.txt': 'c',
      'd.txt': 'd',
    });

    h.setConfig({
      'settings.viewMode': 'list',
      'settings.groupingEnabled': true,
      'settings.sortBy': 'name',
      'settings.sortOrder': 'asc',
    });

    const win = await h.createTestWindow({ argv: ['electron', dir] });
    await h.waitFor(win, `!!document.querySelector('.file-group-header')`, { timeout: 15000 });
    await h.waitFor(win, `!!document.querySelector('.file-list-item[data-path="${dir}/a.txt"]')`, { timeout: 15000 });
    await h.sleep(500);

    // 先选中 a.txt，验证单击（不拖拽）标题与点击空白处一致：清空选中集
    await h.clickEl(win, `.file-list-item[data-path="${dir}/a.txt"]`);
    await h.waitFor(
      win,
      `document.querySelector('.file-list-item.selected')?.dataset.path === ${JSON.stringify(`${dir}/a.txt`)}`,
      { timeout: 5000 },
    );
    const header = await h.js(win, `(() => {
      const el = document.querySelector('.file-group-header');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    })()`);
    h.assert.ok(header.value, '应存在分类标题');
    const hx = header.value.x + 24;
    const hy = header.value.y + header.value.h / 2;
    await h.clickAt(win, hx, hy);
    await h.waitFor(
      win,
      `document.querySelectorAll('.file-list-item.selected').length === 0`,
      { timeout: 5000 },
    );
    const selectedAfterHeaderClick = await h.js(
      win,
      `[...document.querySelectorAll('.file-list-item.selected')].map((el) => el.dataset.path)`,
    );
    h.assert.deepStrictEqual(
      selectedAfterHeaderClick.value,
      [],
      '单击分类标题应清空选中集',
    );

    // 从标题按下并向下拖到第一个条目：应出现选框并选中条目
    const target = await h.js(win, `(() => {
      const header = document.querySelector('.file-group-header');
      const item = document.querySelector('.file-list-item[data-path="${dir}/a.txt"]');
      if (!header || !item) return null;
      const hr = header.getBoundingClientRect();
      const ir = item.getBoundingClientRect();
      return {
        startX: hr.x + 24,
        startY: hr.y + hr.height / 2,
        endX: Math.min(hr.x + 24, ir.right - 4),
        endY: ir.y + ir.height / 2,
      };
    })()`);
    h.assert.ok(target.value, '应存在分类标题和目标条目');
    const { startX, startY, endX, endY } = target.value;

    const zf = win.webContents.getZoomFactor();
    const send = (type, x, y) =>
      win.webContents.sendInputEvent({
        type,
        x: Math.round(x * zf),
        y: Math.round(y * zf),
        button: 'left',
        clickCount: 1,
      });

    await send('mouseDown', startX, startY);
    await send('mouseMove', (startX + endX) / 2, (startY + endY) / 2);
    await h.sleep(120);
    const boxVisible = await h.js(win, `!!document.querySelector('.selection-box')`);
    h.assert.strictEqual(boxVisible.value, true, '从分类标题拖动应出现选框');
    await send('mouseMove', endX, endY);
    await h.sleep(120);
    await send('mouseUp', endX, endY);
    await h.sleep(250);

    const selectedAfterDrag = await h.js(
      win,
      `[...document.querySelectorAll('.file-list-item.selected')].map((el) => el.dataset.path)`,
    );
    h.assert.ok(
      Array.isArray(selectedAfterDrag.value) && selectedAfterDrag.value.includes(`${dir}/a.txt`),
      `从分类标题框选应选中拖过的条目（实际 ${JSON.stringify(selectedAfterDrag.value)}）`,
    );
  });

  h.finish();
})();
