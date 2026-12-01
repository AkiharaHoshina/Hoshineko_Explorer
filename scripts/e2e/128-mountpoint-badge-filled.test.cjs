/**
 * e2e 128：文件区挂载点角标跟随「实心图标」并做边缘适配（v4.0.1002）。
 *
 * - 挂载点目录（isMountpoint 且 mountSource 以 /dev/ 开头）右下角渲染
 *   hard_drive 角标；开启实心图标后角标也必须 filled；
 * - 角标偏移/字号按 iconSize 等比缩放并收在图标盒内（此前固定
 *   -1px/-2px，大图标下会被 grid item 的 overflow:hidden 裁切）；
 * - 角标带 surface 色描边（paint-order: stroke fill），与实心父图标
 *   重叠处仍有清晰边界。
 *
 * 用根目录 `/` 的真实挂载点（本机 /boot、/home 等）作为 fixture。
 */
const h = require('./harness.cjs');

(async () => {
  await h.setupApp();

  await h.run('128 挂载点角标实心化与边缘适配', async () => {
    const win = await h.createTestWindow({ argv: ['electron', '/'] });
    await h.waitFor(win, `!!document.querySelector('.mountpoint-badge')`, { timeout: 15000 });
    await h.sleep(400);

    const setFilled = async (filled) => {
      h.setConfig({ 'settings.filledIcons': filled });
      await h.waitFor(win, `document.querySelector('.mountpoint-badge')?.hasAttribute('filled') === ${filled}`, { timeout: 8000 });
      await h.sleep(200);
    };

    const badgeState = async () => (await h.js(win, `(() => {
      const badge = document.querySelector('.mountpoint-badge');
      const icon = badge?.previousElementSibling;
      const cs = badge ? getComputedStyle(badge) : null;
      return {
        exists: !!badge,
        badgeFilled: badge ? badge.hasAttribute('filled') : null,
        iconFilled: icon ? icon.hasAttribute('filled') : null,
        bottom: badge?.style.bottom ?? '',
        right: badge?.style.right ?? '',
        fontSize: parseFloat(badge?.style.fontSize ?? '0'),
        stroke: cs ? parseFloat(cs.webkitTextStrokeWidth) : 0,
      };
    })()`)).value;

    // ── 1) 开启实心：父图标与角标都实心，描边可用 ──
    await setFilled(true);
    const on = await badgeState();
    h.assert.ok(on.exists, '根目录应有挂载点角标');
    h.assert.strictEqual(on.iconFilled, true, '开启实心后父目录图标应实心');
    h.assert.strictEqual(on.badgeFilled, true, '开启实心后角标也应实心');
    h.assert.ok(on.stroke >= 1, `角标应有 surface 色描边（实际 ${on.stroke}px）`);

    // ── 2) 边缘适配：偏移为正值（收在图标盒内），字号按比例 ──
    const bottomPx = parseFloat(on.bottom);
    const rightPx = parseFloat(on.right);
    h.assert.ok(bottomPx >= 0 && rightPx >= 0, `角标偏移应为非负（bottom=${on.bottom}, right=${on.right}）`);
    h.assert.ok(on.fontSize >= 10, `角标字号应有下限（实际 ${on.fontSize}px）`);

    // ── 3) 关闭实心：角标恢复描边 ──
    await setFilled(false);
    const off = await badgeState();
    h.assert.strictEqual(off.iconFilled, false, '关闭实心后父图标应为描边');
    h.assert.strictEqual(off.badgeFilled, false, '关闭实心后角标应为描边');
  });

  h.finish();
})();
