/**
 * e2e 123：属性对话框「作为程序执行」开关（v4.0.1000）。
 *
 * - 普通文件：开关按 mode 的 x 位初始化；打开 = chmod +x（三类用户），
 *   关闭 = 清除三类 x 位；成功后权限行与文件系统同步；
 * - 目录不显示该行；只读预览视图（canEditPermissions=false）也不显示。
 */
const h = require('./harness.cjs');
const { execFileSync } = require('child_process');

(async () => {
  await h.setupApp();

  await h.run('123 属性「作为程序执行」开关', async () => {
    const dir = h.tempDir();
    h.makeFileTree(dir, { 'run.sh': '#!/bin/sh\necho hi\n', 'sub/.keep': '' });
    execFileSync('chmod', ['644', `${dir}/run.sh`]);
    const win = await h.createTestWindow({ argv: ['electron', dir] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);
    await h.sleep(300);

    const RE = { properties: /属性|屬性|プロパティ|Properties/ };

    /** 右键文件/目录行并点击「属性」 */
    const openProperties = async (name) => {
      const ok = await h.js(win, `(() => {
        const row = [...document.querySelectorAll('.file-list-item')]
          .find((el) => (el.textContent || '').includes(${JSON.stringify(name)}));
        if (!row) return false;
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
        return true;
      })()`, true);
      h.assert.ok(ok.value, `应找到文件行 ${name}`);
      await h.waitFor(win, `!!document.querySelector('.context-menu md-list-item')`, { timeout: 8000 });
      const clicked = await h.js(win, `(() => {
        const menu = [...document.querySelectorAll('.context-menu')].pop();
        const target = [...menu.querySelectorAll('md-list-item')].find((li) => {
          const hl = li.querySelector('[slot="headline"]');
          return new RegExp(${JSON.stringify(RE.properties.source)}, 'u').test((hl ? hl.textContent : li.textContent || '').trim());
        });
        if (!target) return false;
        target.click();
        return true;
      })()`, true);
      h.assert.ok(clicked.value, '应点击属性菜单项');
      await h.waitFor(win, `Array.from(document.querySelectorAll('md-dialog')).some((d) => d.open === true && d.querySelector('.properties-grid'))`, { timeout: 8000 });
      await h.sleep(300);
    };

    const dialogState = async () => (await h.js(win, `(() => {
      const d = [...document.querySelectorAll('md-dialog')].find((x) => x.open === true && x.querySelector('.properties-grid'));
      const labels = [...(d?.querySelectorAll('.properties-grid-label') ?? [])].map((e) => (e.textContent || '').trim());
      const sw = d?.querySelector('.properties-exec-switch') ?? null;
      return { labels, hasSwitch: !!sw, checked: sw ? sw.getAttribute('aria-checked') : null };
    })()`)).value;

    /** 文件系统 x 位（0o111） */
    const execBits = async () => (await h.js(win, `window.electron.stat(${JSON.stringify(`${dir}/run.sh`)}).then((s) => s ? (s.mode & 0o111) : -1)`)).value;

    const clickSwitch = async () => {
      const ok = await h.js(win, `(() => {
        const d = [...document.querySelectorAll('md-dialog')].find((x) => x.open === true && x.querySelector('.properties-grid'));
        const sw = d?.querySelector('.properties-exec-switch');
        if (!sw) return false;
        sw.click();
        return true;
      })()`, true);
      h.assert.ok(ok.value, '应点击执行开关');
    };

    // ── 1) 初始 644：开关关闭，文件无 x 位 ──
    h.assert.strictEqual(await execBits(), 0, '初始文件不应有执行位');
    await openProperties('run.sh');
    let st = await dialogState();
    h.assert.ok(st.hasSwitch, '普通文件属性应显示「作为程序执行」开关');
    h.assert.ok(st.labels.some((l) => /作为程序执行|作為程式執行|Execute as program|プログラムとして実行/i.test(l)),
      `应有执行开关标签（实际 ${JSON.stringify(st.labels)}）`);
    h.assert.strictEqual(st.checked, 'false', '初始开关应为关闭');

    // ── 2) 打开 → chmod +x（三类用户）──
    await clickSwitch();
    await h.waitFor(win, `window.electron.stat(${JSON.stringify(`${dir}/run.sh`)}).then((s) => !!s && (s.mode & 0o111) === 0o111)`, { timeout: 8000 });
    h.assert.strictEqual(await execBits(), 0o111, '打开后三类 x 位都应置位');
    await h.waitFor(win, `(() => {
      const d = [...document.querySelectorAll('md-dialog')].find((x) => x.open === true && x.querySelector('.properties-grid'));
      return d?.querySelector('.properties-exec-switch')?.getAttribute('aria-checked') === 'true';
    })()`, { timeout: 5000 });
    const permText = (await h.js(win, `(() => {
      const d = [...document.querySelectorAll('md-dialog')].find((x) => x.open === true && x.querySelector('.properties-grid'));
      return [...(d?.querySelectorAll('.properties-grid-value') ?? [])].map((e) => (e.textContent || '').trim());
    })()`)).value;
    h.assert.ok(permText.includes('-rwxr-xr-x'), `权限行应显示 -rwxr-xr-x（实际 ${JSON.stringify(permText)}）`);

    // ── 3) 关闭 → 撤销 x 位 ──
    await clickSwitch();
    await h.waitFor(win, `window.electron.stat(${JSON.stringify(`${dir}/run.sh`)}).then((s) => !!s && (s.mode & 0o111) === 0)`, { timeout: 8000 });
    h.assert.strictEqual(await execBits(), 0, '关闭后三类 x 位都应清除');
    await h.waitFor(win, `(() => {
      const d = [...document.querySelectorAll('md-dialog')].find((x) => x.open === true && x.querySelector('.properties-grid'));
      return d?.querySelector('.properties-exec-switch')?.getAttribute('aria-checked') === 'false';
    })()`, { timeout: 5000 });
    await h.key(win, 'Escape');
    await h.sleep(300);

    // ── 4) 已有 x 位的文件：重新打开时开关为开 ──
    execFileSync('chmod', ['755', `${dir}/run.sh`]);
    await openProperties('run.sh');
    st = await dialogState();
    h.assert.strictEqual(st.checked, 'true', '已有执行位的文件重新打开时开关应为开（实际 ' + JSON.stringify(st) + '）');
    await h.key(win, 'Escape');
    await h.sleep(300);

    // ── 5) 目录属性不显示该开关 ──
    await openProperties('sub');
    st = await dialogState();
    h.assert.strictEqual(st.hasSwitch, false, '目录属性不应显示「作为程序执行」开关');
    await h.key(win, 'Escape');
    await h.sleep(300);
  });

  h.finish();
})();
