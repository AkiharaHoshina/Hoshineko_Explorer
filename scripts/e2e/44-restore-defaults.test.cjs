/**
 * e2e 44：默认配置与设置确认时生效。
 * - 恢复默认设置：设置底部「默认配置」区域（关于分界线上方）按钮 →
 *   带遮罩 ConfirmDialog（确认/取消）→ 取消不变、确认全部重置为
 *   首次使用默认值（语言跟随系统/隐藏文件开/列表/图标 48/UI 100%/
 *   实心图标关/主题与明暗跟随系统/标题栏跟随系统/完整路径关/滚动
 *   文本关/搜索分类开/home 占用关/文件预览关/目录大小计算开），且
 *   确定（点底部确定按钮退出）不会把旧的对话框内预览盖回去；
 * - 滚动文本/文件预览开关确认时生效（对话框内切换只改预览）；
 * - 选择器语言同步：pickerSettings.locale 注入 + 广播，标题实时切换
 *   语言（渲染期派生，不再停留在挂载时语言）。
 */
const h = require('./harness.cjs');

(async () => {
  await h.setupApp();

  await h.run('44 默认配置 + 滚动文本/文件预览确认生效 + 选择器语言同步', async () => {
    const dir = h.tempDir();
    h.makeFileTree(dir, { 'a.txt': 'x' });

    // ── 主窗口：预置一批非默认设置（模拟老用户）──
    const win = await h.createTestWindow({ argv: ['electron', dir] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);
    await h.js(win, `(() => {
      const set = (k, v) => localStorage.setItem(k, JSON.stringify(v));
      set('settings.showHiddenFiles', false);
      set('settings.viewMode', 'grid');
      set('settings.iconSize', 128);
      set('settings.filledIcons', true);
      set('settings.darkMode', true);
      set('settings.titleBar', true);
      set('settings.showFullPathTitle', true);
      set('settings.marqueeEnabled', true);
      set('settings.searchGroupByDir', false);
      set('settings.showHomeStorageUsage', true);
      set('settings.filePreview', true);
      set('settings.calculateDirSize', false);
      set('settings.uiScale', 150);
      set('settings.locale', 'en-US');
      set('settings.newTabPath', ${JSON.stringify(dir)});
      set('settings.showDashboard', false);
      set('settings.showObjects', false);
      set('settings.showTerminalPlace', false);
      // 排序/分组与预览宽度：恢复默认也应重置（曾漏项，见现状文档 §2.4）
      set('settings.sortBy', 'size');
      set('settings.sortOrder', 'desc');
      set('settings.groupingEnabled', false);
      set('settings.previewWidth', 50);
      // 数据键（state）：恢复默认**不得**清空
      set('dashboard.recent', [{ path: '/tmp/keep-me', name: 'keep-me', isDirectory: true }]);
      return true;
    })(); true`);
    win.webContents.reload();
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    const BUTTONS = 'md-filled-button, md-outlined-button, md-text-button, md-filled-tonal-button';
    /** 设置页内按文案找行并点击行内开关（review 26 页面化：立即生效） */
    const toggleRowSwitch = async (re) => {
      await h.js(
        win,
        `(() => {
          const rows = [...document.querySelectorAll('.settings-row')];
          const row = rows.find((r) => ${re}.test(r.textContent ?? ''));
          const sw = row ? row.querySelector('md-switch') : null;
          if (!sw) return false;
          sw.click();
          return true;
        })()`,
        true,
      );
    };

    // ── 滚动文本开关立即生效 ──
    // 预置 marquee=true → 标题栏标题为跑马灯容器（.marquee-container）
    await h.waitFor(win, `!!document.querySelector('.title-bar-title .marquee-container')`, 8000);
    await h.openSettingsPage(win, `/文件|Files/`);
    await h.waitFor(win, `!!document.querySelector('.settings-row')`, { timeout: 8000 });
    await toggleRowSwitch(`/滚动文本|Marquee text/`);
    // 立即生效：跑马灯容器消失（enabled=false 分支无该类）
    await h.waitFor(win, `!document.querySelector('.title-bar-title .marquee-container')`, 8000);

    // ── 文件预览开关立即生效 ──
    // 预置 filePreview=true：先在文件视图断言预览面板常驻（未选中时显示
    // 目录属性），再进设置页关闭（立即生效——localStorage 即刻变化），
    // 回文件视图断言面板消失（设置页独占内容区、面板不渲染）
    await h.clickPlace(win, 'home');
    // 必须等真正的文件视图：设置页不渲染预览面板，旧信号
    // `!file-preview-panel` 在设置页上恒为真（v4.0.1000 设置页面化后踩中），
    // 会让下一次「进设置」在旧页面上空转、卡片等不到。
    await h.waitFor(win, `!!document.querySelector('[data-kb-zone="files"]') && !document.querySelector('.settings-page')`, 8000);
    await h.waitFor(win, `!!document.querySelector('.file-preview-panel')`, 8000);
    await h.openSettingsPage(win, `/文件|Files/`);
    await h.waitFor(win, `!!document.querySelector('.settings-row')`, { timeout: 8000 });
    await toggleRowSwitch(`/文件预览|File preview/`);
    await h.waitFor(win, `localStorage.getItem('settings.filePreview') === 'false'`, 8000);
    await h.clickPlace(win, 'home');
    await h.waitFor(win, `!!document.querySelector('[data-kb-zone="files"]') && !document.querySelector('.settings-page')`, 8000);
    await h.waitFor(win, `!document.querySelector('.file-preview-panel')`, 8000);

    // ── 恢复默认设置：取消不变 / 确认生效 ──
    await h.openSettingsPage(win, `/默认设置|Defaults/`);
    await h.waitFor(win, `!!document.querySelector('.settings-row')`, { timeout: 8000 });
    const clickRestoreBtn = async () => {
      const ok = await h.js(
        win,
        `(() => {
          const rows = [...document.querySelectorAll('.settings-row')];
          const row = rows.find((r) => /恢复默认设置|Restore Default Settings/.test(r.textContent ?? ''));
          const b = row ? Array.from(row.querySelectorAll(${JSON.stringify(BUTTONS)})).find((x) => /恢复默认设置|Restore Default Settings/.test(x.textContent ?? '')) : null;
          if (!b) return false;
          b.click();
          return true;
        })()`,
        true,
      );
      h.assert.ok(ok.value, '应找到恢复默认设置按钮');
    };
    const confirmDialogOpen = `Array.from(document.querySelectorAll('md-dialog')).filter((d) => d.open === true).length === 1`;

    // 第一次：取消 → 设置不变
    await clickRestoreBtn();
    await h.waitFor(win, confirmDialogOpen);
    await h.js(
      win,
      `(() => {
        const dialogs = Array.from(document.querySelectorAll('md-dialog')).filter((d) => d.open === true);
        const dlg = dialogs[dialogs.length - 1];
        const b = Array.from(dlg.querySelectorAll(${JSON.stringify(BUTTONS)})).find((x) => /取消|Cancel/.test(x.textContent ?? ''));
        if (!b) return false;
        b.click();
        return true;
      })()`,
      true,
    );
    await h.waitFor(win, `Array.from(document.querySelectorAll('md-dialog')).filter((d) => d.open === true).length === 0`);
    const vmAfterCancel = await h.js(win, `localStorage.getItem('settings.viewMode')`);
    h.assert.strictEqual(vmAfterCancel.value, '"grid"', '取消恢复后视图模式应保持 grid');

    // 第二次：确认 → 全部重置为默认值（立即生效）
    await clickRestoreBtn();
    await h.waitFor(win, confirmDialogOpen);
    await h.js(
      win,
      `(() => {
        const dialogs = Array.from(document.querySelectorAll('md-dialog')).filter((d) => d.open === true);
        const dlg = dialogs[dialogs.length - 1];
        const b = Array.from(dlg.querySelectorAll(${JSON.stringify(BUTTONS)})).find((x) => /确认|OK/.test(x.textContent ?? ''));
        if (!b) return false;
        b.click();
        return true;
      })()`,
      true,
    );
    // 恢复默认由主进程执行并逐键广播，各 hook 收到后才写影子副本——必须等
    // **最终态**，不能点完就读（v0 步 5 起写入是异步的）。
    const snapshotExpr = `(() => {
      const g = (k) => localStorage.getItem(k);
      return {
        hidden: g('settings.showHiddenFiles'),
        view: g('settings.viewMode'),
        icon: g('settings.iconSize'),
        filled: g('settings.filledIcons'),
        dark: g('settings.darkMode'),
        titleBar: g('settings.titleBar'),
        fullPath: g('settings.showFullPathTitle'),
        marquee: g('settings.marqueeEnabled'),
        searchGroup: g('settings.searchGroupByDir'),
        homeUsage: g('settings.showHomeStorageUsage'),
        preview: g('settings.filePreview'),
        dirSize: g('settings.calculateDirSize'),
        uiScale: g('settings.uiScale'),
        locale: g('settings.locale'),
        newTab: g('settings.newTabPath'),
        showDashboard: g('settings.showDashboard'),
        showObjects: g('settings.showObjects'),
        showTerminalPlace: g('settings.showTerminalPlace'),
        sortBy: g('settings.sortBy'),
        sortOrder: g('settings.sortOrder'),
        grouping: g('settings.groupingEnabled'),
        previewWidth: g('settings.previewWidth'),
      };
    })()`;
    const expected = {
      hidden: 'true',
      view: '"list"',
      icon: '48',
      filled: 'false',
      dark: 'null',
      titleBar: 'null',
      fullPath: 'false',
      marquee: 'false',
      searchGroup: 'true',
      homeUsage: 'false',
      preview: 'false',
      dirSize: 'true',
      uiScale: '100',
      locale: '"auto"',
      newTab: '"/"',
      showDashboard: 'true',
      showObjects: 'true',
      showTerminalPlace: 'true',
      sortBy: '"name"',
      sortOrder: '"asc"',
      grouping: 'true',
      previewWidth: '35',
    };
    await h.waitFor(
      win,
      `(() => {
        const s = ${snapshotExpr};
        return Object.entries(${JSON.stringify(expected)}).every(([k, v]) => s[k] === v);
      })()`,
      { timeout: 10000 },
    );
    const ls = await h.js(win, `JSON.stringify(${snapshotExpr})`);
    h.assert.deepStrictEqual(JSON.parse(ls.value), expected, `恢复后设置应为默认值：${ls.value}`);
    // 数据键不属于设置：最近访问列表不得被清空（运行期还会追加条目，只断言保留）
    const recent = await h.js(win, `localStorage.getItem('dashboard.recent')`);
    h.assert.ok(
      JSON.parse(recent.value).some((x) => x.path === '/tmp/keep-me'),
      `恢复默认不得清空最近访问：${recent.value}`,
    );

    // ── 选择器语言同步（pickerSettings.locale 注入 + 广播）──
    await h.js(win, `window.electron.setPickerSettings({ searchGroupByDir: true, showFullPathTitle: false, locale: 'en-US' })`);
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
    // 注入语言 en-US：标题为英文（渲染期派生，服务模式快照注入）
    await h.waitFor(picker, `document.title === 'Select Items'`, 8000);
    // 广播切换 zh-CN：打开中的选择器标题实时切换语言
    await h.js(win, `window.electron.setPickerSettings({ searchGroupByDir: true, showFullPathTitle: false, locale: 'zh-CN' })`);
    await h.waitFor(picker, `document.title === '选择项目'`, 8000);
  });

  h.finish();
})();
