/**
 * e2e 138：系统集成「杀死当前实例并退出」按钮与确认框。
 *
 * 只验证 UI/确认流程，不点击确认（确认会结束当前测试实例）。
 * 进程终止逻辑由 scripts/tests/portal-processes.test.mjs 覆盖。
 */
const h = require('./harness.cjs');

(async () => {
  await h.setupApp();

  await h.run('138 系统集成：杀死当前实例按钮 + 确认框', async () => {
    const win = await h.createTestWindow({ argv: ['electron', require('os').homedir()] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    await h.openSettingsPage(win, /系统集成|System integration|系統整合|Portal/);
    const row = '[data-settings-row="portal-kill-instance"]';
    await h.waitFor(win, `!!document.querySelector('${row}')`, { timeout: 8000 });
    const label = (await h.js(win, `document.querySelector('${row}')?.textContent ?? ''`)).value;
    h.assert.ok(/杀死|Kill|終了|종료|Завершить|Завершити|殺死|結束/.test(label),
      `按钮行应包含本地化标题（实际 ${label}）`);

    await h.js(win, `(() => {
      const row = document.querySelector('${row}');
      row?.scrollIntoView({ block: 'center' });
      row?.querySelector('md-outlined-button')?.click();
      return true;
    })()`, true);
    await h.waitFor(win, `!!document.querySelector('md-dialog[open]')`, { timeout: 5000 });
    const dialogText = (await h.js(win, `document.querySelector('md-dialog[open]')?.textContent ?? ''`)).value;
    h.assert.ok(/确定|Continue|続行|계속|Продолжить|繼續/.test(dialogText),
      `确认框应包含确认文案（实际 ${dialogText}）`);

    // 取消：不触发结束当前实例
    await h.js(win, `document.querySelectorAll('md-dialog[open] md-text-button')[0]?.click(); true`, true);
    await h.waitFor(win, `!document.querySelector('md-dialog[open]')`, { timeout: 5000 });
  });

  h.finish();
})();
