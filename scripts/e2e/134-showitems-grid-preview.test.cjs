/**
 * e2e 134：FileManager1 `ShowItems`（外部程序「在文件管理器中显示」）
 * 在**网格视图 + 文件预览开启**时的定位正确性（issue #31）。
 *
 * 两个独立缺陷，都在「选中条目 → 预览面板出现 → 文件区变窄」这条链上：
 *
 * 1. **崩溃**：揭示的滚动用的是「按 DOM 宽度重算的列数」换算行号，而
 *    react-window 的 `rowCount` 来自上一帧渲染（AutoSizer 经 ResizeObserver
 *    晚一帧才拿到窄宽度）。窄宽度算出的行号更大，越界 → react-window 抛
 *    `RangeError: Invalid index specified: N` → 整个窗口被错误边界接管
 *    （用户看到「出了点问题。」）。
 * 2. **停在错误位置**：即使不抛错，列数变化后目标行号变了，滚动停在旧
 *    位置，目标不在视口内——「预览区挤压文件区，导致切换到了错误的位置」。
 *
 * 修复后：行号一律取自**渲染期布局快照**（与 rowCount 同源，必定在界内），
 * 并在容器尺寸变化后按最新快照补一次滚动（`align: 'smart'`）。
 *
 * 用例价值已实测：只保留「行号同源」、把 ResizeObserver 补滚注释掉时，
 * 窗口不再崩但目标**完全不在视口内**（条目没渲染，`selected` 也为 0）——
 * 说明本用例同时锁住了第 2 条缺陷，不是只测崩溃。
 *
 * 无会话总线时跳过（与 e2e 17 同约定）。
 */
const h = require('./harness.cjs');

const BUS_NAME = h.E2E_FM1_BUS_NAME;
const FM1_PATH = '/org/freedesktop/FileManager1';
const FM1_IFACE = 'org.freedesktop.FileManager1';

(async () => {
  await h.setupApp();

  let dbus = null;
  try {
    dbus = require('dbus-next');
    dbus.sessionBus();
  } catch {
    console.log('  - 134 跳过（无会话总线）');
    h.finish();
    return;
  }

  await h.run('134 ShowItems 网格视图 + 预览（issue #31）', async () => {
    const reg = await h.getBackendRegistration();
    h.assert.strictEqual(reg.fileManager1, true, '本进程 FileManager1 后端注册应成功');

    // 网格 + 预览开启：条目选中会让预览面板出现，文件区宽度收窄、
    // 列数变化——正是 issue #31 的两个症状共同触发条件
    h.setConfig({
      'settings.viewMode': 'grid',
      'settings.iconSize': 48,
      'settings.filePreview': true,
      'settings.showDashboard': false,
    });

    const dir = h.tempDir();
    for (let i = 0; i < 300; i++) {
      h.makeFileTree(dir, { [`file${String(i).padStart(3, '0')}.txt`]: 'x' });
    }
    const targetPath = `${dir}/file250.txt`;

    const bus = dbus.sessionBus();
    const proxy = await bus.getProxyObject(BUS_NAME, FM1_PATH);
    const iface = proxy.getInterface(FM1_IFACE);

    await iface.ShowItems([`file://${targetPath}`], 'issue31-startup-id');

    let win = null;
    {
      const t0 = Date.now();
      while (Date.now() - t0 < 15000) {
        const wins = h.getWindows();
        if (wins.length > 0) { win = wins[wins.length - 1]; break; }
        await h.sleep(100);
      }
    }
    h.assert.ok(win, 'ShowItems 应打开目标所在目录的窗口');

    // 直接挂在 webContents 上收集渲染进程报错（错误边界会把 UI 整体替换，
    // 只看 DOM 只能拿到「没有列表」，看不出是被 RangeError 打掉的）
    const rendererErrors = [];
    win.webContents.on('console-message', (_e, level, message) => {
      if (level >= 2) rendererErrors.push(String(message));
    });

    // 选中落定（崩溃路径下 waitFor 会超时，再由下面的边界断言给出可读结论）
    const selectedOk = await h.waitFor(
      win,
      `document.querySelector('.file-list-item[data-path="${targetPath}"]')?.className.includes('selected')`,
      20000,
    ).then(() => true).catch(() => false);
    h.assert.strictEqual(selectedOk, true, 'ShowItems 后目标条目应处于选中态');

    // 1) 不得被错误边界接管（崩溃路径的直接症状）
    const health = await h.js(win, `(() => {
      const h1 = document.querySelector('h1');
      const boundary = h1 && /出了点问题|something went wrong/i.test(h1.textContent || '');
      return {
        boundary: !!boundary,
        boundaryText: boundary ? (h1.textContent || '') : null,
        hasList: !!document.querySelector('.file-list-container'),
      };
    })()`);
    h.assert.strictEqual(health.value?.boundary, false,
      `窗口不应被错误边界接管（实际：${health.value?.boundaryText ?? '无'}）`);
    h.assert.strictEqual(health.value?.hasList, true, '文件列表应正常渲染');
    h.assert.ok(
      !rendererErrors.some((e) => /Invalid index specified/.test(e)),
      `渲染进程不得出现 react-window 越界报错（实际：${rendererErrors.slice(0, 3).join(' | ')}）`,
    );

    // 2) 预览面板挂载（lazy chunk）→ 文件区变窄；等目标重新落到视口内。
    //    两者都用确定条件等待，不盲 sleep：面板是 lazy 加载、宽度变化后
    //    的补滚在两次 rAF 后生效。
    const previewShown = await h.waitFor(
      win,
      `!!document.querySelector('.file-preview-panel')`,
      10000,
    ).then(() => true).catch(() => false);
    h.assert.strictEqual(previewShown, true,
      '预览面板应处于展开状态（用例前提：预览挤压文件区）');

    const viewProbe = `(() => {
      const cont = document.querySelector('.file-list-container');
      const panel = document.querySelector('.file-preview-panel');
      const el = cont?.querySelector('.file-list-item[data-path="${targetPath}"]');
      const squeezed = !!cont && !!panel && cont.getBoundingClientRect().width
        + panel.getBoundingClientRect().width <= window.innerWidth;
      if (!cont || !el) return { inView: false, squeezed, reason: '条目未渲染' };
      const cr = cont.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return {
        inView: r.top >= cr.top - 1 && r.bottom <= cr.bottom + 1,
        squeezed,
        contW: Math.round(cr.width),
        panelW: Math.round(panel ? panel.getBoundingClientRect().width : 0),
        top: Math.round(r.top), bottom: Math.round(r.bottom),
        contTop: Math.round(cr.top), contBottom: Math.round(cr.bottom),
      };
    })()`;
    const inViewOk = await h.waitFor(win, `${viewProbe}.inView`, 10000)
      .then(() => true).catch(() => false);
    const inView = await h.js(win, viewProbe);
    h.assert.strictEqual(inViewOk, true,
      `目标条目应滚动到文件区视口内（实际：${JSON.stringify(inView.value)}）`);
    // 用例前提自证：预览确实挤压了文件区（否则这条用例退化成「没什么可挤」）
    // ——面板宽度与文件区宽度之和不超过窗口宽度，且面板确实占了可观宽度。
    h.assert.strictEqual(inView.value?.squeezed, true,
      `预览面板应实际挤压文件区（实际：${JSON.stringify(inView.value)}）`);
    h.assert.ok((inView.value?.panelW ?? 0) > 100,
      `预览面板应占据可观宽度（实际：${inView.value?.panelW}px）`);

    // 3) 用户键盘接管后，尺寸变化不得把视图拉回旧揭示目标。
    //    keydown 焦点在 [data-kb-zone="files"]（列表容器的祖先），
    //    清除监听必须挂 window，不能挂列表容器。
    const targetVisibleProbe = `(() => {
      const cont = document.querySelector('.file-list-container');
      const el = cont?.querySelector('.file-list-item[data-path="${targetPath}"]');
      if (!cont || !el) return false;
      const cr = cont.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return r.top >= cr.top - 1 && r.bottom <= cr.bottom + 1;
    })()`;
    await h.js(win, `document.querySelector('[data-kb-zone="files"]')?.focus(); true`);
    await h.key(win, 'Home');
    // 等 Home 的滚动真的落定（条件等待，不盲等固定毫秒）
    const targetGoneAfterHome = await h
      .waitFor(win, `!(${targetVisibleProbe})`, { timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    h.assert.strictEqual(targetGoneAfterHome, true, 'Home 跳到首项后，旧目标不应仍在视口内');

    // 改窗口尺寸：先等布局真的换了宽度（证明 AutoSizer/ResizeObserver 已触发），
    // 再在一个覆盖「揭示重试窗口（≤4 帧）」的观察期里连续采样——负向断言
    // 无法用单次条件等待表达，只能用采样确认「始终没有跳回」。
    const beforeResize = (await h.js(
      win,
      `document.querySelector('.file-list-container').getBoundingClientRect().width`,
    )).value;
    const [width, height] = win.getContentSize();
    win.setContentSize(Math.max(500, width - 160), height);
    await h.waitFor(
      win,
      `Math.abs(document.querySelector('.file-list-container').getBoundingClientRect().width - ${beforeResize}) > 40`,
      { timeout: 8000 },
    );
    let cameBack = false;
    for (let i = 0; i < 10; i += 1) {
      if ((await h.js(win, targetVisibleProbe)).value) cameBack = true;
      await h.sleep(80);
    }
    h.assert.strictEqual(cameBack, false,
      '键盘接管后再改窗口尺寸，列表不应自动跳回旧揭示目标');
    win.setContentSize(width, height);
    await h.waitFor(
      win,
      `Math.abs(document.querySelector('.file-list-container').getBoundingClientRect().width - ${beforeResize}) < 4`,
      { timeout: 8000 },
    ).catch(() => null);

    bus.disconnect();
  });

  h.finish();
})();
