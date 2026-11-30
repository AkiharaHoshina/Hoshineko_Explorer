/**
 * e2e 122：侧边栏「设置 / 对象」右键菜单（v4.0.1000）。
 *
 * 缺陷：设置与对象是虚拟根页，右键无反应。修复后菜单包含
 * 打开 / 在新标签页打开 / 在新窗口打开 / 固定到侧边栏 /
 * 固定到仪表盘 / 属性（虚拟路径无终端语义，不含两个终端条目）。
 * 另验证：
 * - 「在新标签页打开」以虚拟路径建新标签页并导航；
 * - 「在新窗口打开」把白名单虚拟根路径交给 window:new；
 * - 以虚拟路径作为启动参数的新窗口落到对应页面；
 * - 固定/取消固定侧边栏与仪表盘（名称/图标随条目写入）；
 * - 属性对话框可打开（虚拟路径无 stat，按占位信息展示）。
 */
const h = require('./harness.cjs');

(async () => {
  await h.setupApp();

  await h.run('122 侧边栏设置/对象右键菜单', async () => {
    const dir = h.tempDir();
    h.makeFileTree(dir, { 'a.txt': 'x' });
    const win = await h.createTestWindow({ argv: ['electron', dir] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);
    await h.sleep(300);

    // 多语言标签匹配
    const RE = {
      open: /^(打开|開啟|開く|Open)$/,
      newTab: /新标签页|新分頁|新しいタブ|New Tab/,
      newWindow: /新窗口|新視窗|新しいウィンドウ|New Window/,
      pinSidebar: /固定到侧边栏|固定到側邊欄|サイドバーにピン留め|Pin to Sidebar/,
      unpinSidebar: /取消.*侧边栏|从侧边栏取消|側邊欄.*取消|サイドバー.*解除|Unpin from Sidebar/,
      pinDashboard: /固定到仪表盘|固定到儀表板|ダッシュボードにピン留め|Pin to Dashboard/,
      properties: /属性|屬性|プロパティ|Properties/,
      terminal: /终端|終端|ターミナル|Terminal/,
    };

    const iconName = (name) => `(() => {
      const btn = [...document.querySelectorAll('.sidebar-item')]
        .find((el) => (el.querySelector('.sidebar-icon')?.textContent ?? '').trim() === ${JSON.stringify(name)});
      return btn ? { title: btn.title } : null;
    })()`;

    /** 合成 contextmenu 打开侧边栏图标为 icon 的条目菜单 */
    const openMenu = async (icon) => {
      const ok = await h.js(win, `(() => {
        const btn = [...document.querySelectorAll('.sidebar-item')]
          .find((el) => (el.querySelector('.sidebar-icon')?.textContent ?? '').trim() === ${JSON.stringify(icon)});
        if (!btn) return false;
        btn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 80 }));
        return true;
      })()`, true);
      h.assert.ok(ok.value, `应找到图标为 ${icon} 的侧边栏条目`);
      await h.waitFor(win, `!!document.querySelector('.context-menu md-list-item')`, { timeout: 8000 });
    };

    /** 最近一个 context-menu 的条目文本与分隔线数 */
    const menuState = async () => (await h.js(win, `(() => {
      const menus = document.querySelectorAll('.context-menu');
      const menu = menus[menus.length - 1];
      if (!menu) return null;
      return {
        labels: Array.from(menu.querySelectorAll('md-list-item')).map((li) => {
          const hl = li.querySelector('[slot="headline"]');
          return (hl ? hl.textContent : li.textContent || '').trim();
        }),
        dividers: menu.querySelectorAll('md-divider').length,
      };
    })()`)).value;

    /** 点击最近菜单中匹配 re 的条目 */
    const clickItem = async (re) => {
      const ok = await h.js(win, `(() => {
        const menus = document.querySelectorAll('.context-menu');
        const menu = menus[menus.length - 1];
        if (!menu) return false;
        const target = [...menu.querySelectorAll('md-list-item')].find((li) => {
          const hl = li.querySelector('[slot="headline"]');
          return new RegExp(${JSON.stringify(re.source)}, 'u').test((hl ? hl.textContent : li.textContent || '').trim());
        });
        if (!target) return false;
        target.click();
        return true;
      })()`, true);
      h.assert.ok(ok.value, `应点击到菜单项 ${re}`);
      await h.sleep(250);
    };

    /** 固定项（配置是权威源；v0 步 6e 起旧存储影子副本已退休） */
    const pinned = () => ({
      value: {
        sidebar: h.getConfig('sidebar.pinned') ?? [],
        dashboard: h.getConfig('dashboard.pinned') ?? [],
      },
    });

    // ── 1) 设置菜单结构：6 项 + 1 分隔线，无终端条目 ──
    await openMenu('settings');
    const settingsMenu = await menuState();
    const labels = settingsMenu.labels;
    h.assert.strictEqual(labels.length, 6, `设置菜单应为 6 项（实际 ${JSON.stringify(labels)}）`);
    h.assert.ok(RE.open.test(labels[0]), `第 1 项应为打开（实际 ${labels[0]}）`);
    h.assert.ok(RE.newTab.test(labels[1]), `第 2 项应为在新标签页打开（实际 ${labels[1]}）`);
    h.assert.ok(RE.newWindow.test(labels[2]), `第 3 项应为在新窗口打开（实际 ${labels[2]}）`);
    h.assert.ok(RE.pinSidebar.test(labels[3]), `第 4 项应为固定到侧边栏（实际 ${labels[3]}）`);
    h.assert.ok(RE.pinDashboard.test(labels[4]), `第 5 项应为固定到仪表盘（实际 ${labels[4]}）`);
    h.assert.ok(RE.properties.test(labels[5]), `第 6 项应为属性（实际 ${labels[5]}）`);
    h.assert.ok(!labels.some((l) => RE.terminal.test(l)), '虚拟位置不应出现终端条目');
    h.assert.strictEqual(settingsMenu.dividers, 1, '属性前应有 1 条分隔线');
    await h.key(win, 'Escape');
    await h.sleep(300);

    // ── 2) 对象菜单结构一致 ──
    await openMenu('widgets');
    const objectsMenu = await menuState();
    h.assert.strictEqual(objectsMenu.labels.length, 6, `对象菜单应为 6 项（实际 ${JSON.stringify(objectsMenu.labels)}）`);
    h.assert.ok(RE.pinSidebar.test(objectsMenu.labels[3]) && RE.properties.test(objectsMenu.labels[5]),
      '对象菜单与设置菜单结构一致');
    await h.key(win, 'Escape');
    await h.sleep(300);

    // ── 3) 在新窗口打开：虚拟根路径交给 window:new ──
    await openMenu('widgets');
    await clickItem(RE.newWindow);
    h.assert.strictEqual(h.newWindowCalls.at(-1), 'objects://', '新窗口应携带 objects:// 启动路径');

    let pins;
    // ── 4) 固定到仪表盘（先于侧边栏固定：新增固定条目会改变侧边栏分页，对象入口可能被移出已挂载页）──
    await openMenu('widgets');
    await clickItem(RE.pinDashboard);
    await h.sleep(300);
    pins = (await pinned()).value;
    const dashEntry = pins.dashboard.find((p) => p.path === 'objects://');
    h.assert.ok(dashEntry, '仪表盘固定项应出现 objects://');
    h.assert.strictEqual(dashEntry.icon, 'widgets', '仪表盘固定项应带对象面板图标');

    // ── 5) 固定到侧边栏 → 取消固定 ──
    await openMenu('settings');
    await clickItem(RE.pinSidebar);
    await h.sleep(300);
    pins = (await pinned()).value;
    const sideEntry = pins.sidebar.find((p) => p.path === 'settings://');
    h.assert.ok(sideEntry, '侧边栏固定区应出现 settings:// 条目');
    h.assert.ok(sideEntry.name && sideEntry.name !== 'settings:', `固定项应有可读名称（实际 ${sideEntry.name}）`);
    h.assert.strictEqual(sideEntry.icon, 'settings', '固定项应带设置图标');
    h.assert.ok(
      (await h.js(win, `[...document.querySelectorAll('.sidebar-pin-label')].some((el) => /设置|設定|Settings/i.test(el.textContent || ''))`)).value,
      '固定区应渲染设置条目名称',
    );
    await openMenu('settings');
    const afterPin = await menuState();
    h.assert.ok(RE.unpinSidebar.test(afterPin.labels[3]), `已固定后第 4 项应为取消固定（实际 ${afterPin.labels[3]}）`);
    await clickItem(RE.unpinSidebar);
    await h.sleep(300);
    pins = (await pinned()).value;
    h.assert.ok(!pins.sidebar.some((p) => p.path === 'settings://'), '取消固定后应从侧边栏移除');

    // ── 6) 在新标签页打开（放在最后：新标签栏会压缩侧边栏高度，后面的分页断言依赖原布局）：新标签页以 settings:// 为路径并显示设置页 ──
    await openMenu('settings');
    await clickItem(RE.newTab);
    await h.waitFor(win, `document.querySelectorAll('.tab-item').length === 2`, { timeout: 8000 });
    await h.waitFor(win, `!!document.querySelector('.settings-page')`, { timeout: 8000 });
    const tabInfo = (await h.js(win, `(() => {
      const tabs = [...document.querySelectorAll('.tab-item')];
      return {
        count: tabs.length,
        active: tabs.findIndex((t) => t.classList.contains('active')),
        title: tabs[tabs.length - 1]?.querySelector('.tab-title')?.textContent ?? '',
      };
    })()`)).value;
    h.assert.strictEqual(tabInfo.count, 2, '应新增 1 个标签页');
    h.assert.strictEqual(tabInfo.active, 1, '新标签页应处于激活状态');
    h.assert.ok(/设置|設定|Settings/i.test(tabInfo.title), `标签标题应为设置（实际 ${tabInfo.title}）`);

    // ── 7) 属性：虚拟路径无 stat，也应弹出属性对话框 ──
    await openMenu('settings');
    await clickItem(RE.properties);
    await h.waitFor(win, `Array.from(document.querySelectorAll('md-dialog')).some((d) => d.open === true && d.querySelector('.properties-grid'))`, { timeout: 8000 });
    const prop = (await h.js(win, `(() => {
      const d = [...document.querySelectorAll('md-dialog')].find((x) => x.open === true && x.querySelector('.properties-grid'));
      const labels = [...(d?.querySelectorAll('.properties-grid-label') ?? [])].map((e) => (e.textContent || '').trim());
      const values = [...(d?.querySelectorAll('.properties-grid-value') ?? [])].map((e) => (e.textContent || '').trim());
      return { text: d?.textContent ?? '', labels, values };
    })()`)).value;
    h.assert.ok(prop.text.length > 0, '属性对话框应有内容');
    // 虚拟根页精简模式：只有位置与类型，类型恒为文件夹
    h.assert.strictEqual(prop.labels.length, 2, `精简属性应只有 2 行（实际 ${JSON.stringify(prop.labels)}）`);
    h.assert.ok(/位置|位置|場所|Location/i.test(prop.labels[0]), `第 1 行应为位置（实际 ${prop.labels[0]}）`);
    h.assert.ok(/类型|類型|タイプ|Type/i.test(prop.labels[1]), `第 2 行应为类型（实际 ${prop.labels[1]}）`);
    h.assert.strictEqual(prop.values[0], 'settings://', '位置应为 settings://');
    h.assert.ok(/文件夹|資料夾|フォルダー|Folder/i.test(prop.values[1]), `类型应显示文件夹（实际 ${prop.values[1]}）`);
    h.assert.ok(!/大小|修改时间|权限|所有者|Size|Modified|Permissions|Owner/i.test(prop.text),
      '精简属性不应出现大小/修改时间/权限/所有者');
    await h.key(win, 'Escape');
    await h.sleep(300);

    // ── 8) 真实位置属性：权限与所有者应经 fs:stat 补全（不再显示 '-'）──
    await openMenu('home');
    await clickItem(RE.properties);
    await h.waitFor(win, `Array.from(document.querySelectorAll('md-dialog')).some((d) => d.open === true && d.querySelector('.properties-grid'))`, { timeout: 8000 });
    const realProp = (await h.js(win, `(() => {
      const d = [...document.querySelectorAll('md-dialog')].find((x) => x.open === true && x.querySelector('.properties-grid'));
      const labels = [...(d?.querySelectorAll('.properties-grid-label') ?? [])].map((e) => (e.textContent || '').trim());
      const values = [...(d?.querySelectorAll('.properties-grid-value') ?? [])].map((e) => (e.textContent || '').trim());
      return { labels, values };
    })()`)).value;
    const permIdx = realProp.labels.findIndex((l) => /权限|權限|パーミッション|Permissions/i.test(l));
    const ownerIdx = realProp.labels.findIndex((l) => /所有者|擁有者|所有者|Owner/i.test(l));
    h.assert.ok(permIdx >= 0 && ownerIdx >= 0, `真实目录属性应含权限/所有者行（实际 ${JSON.stringify(realProp.labels)}）`);
    // 权限值可能被编辑按钮包裹，取该标签之后最近的 value 文本
    const permVal = realProp.values.find((v) => /^[dl-][rwx-]{9}$/.test(v)) ?? '';
    h.assert.ok(/^d[rwx-]{9}$/.test(permVal), `权限应显示为 d 开头的权限串（实际 ${JSON.stringify(realProp.values)}）`);
    const ownerVal = realProp.values.find((v) => /^[^:]+\s*:\s*[^:]+$/.test(v) && v !== '-') ?? '';
    h.assert.notStrictEqual(ownerVal, '', '所有者应显示用户名 : 组名，而非 -');
    await h.key(win, 'Escape');
    await h.sleep(300);

    // ── 9) 启动参数为虚拟根页：新窗口落到对应页面 ──
    const winVirtual = await h.createTestWindow({ argv: ['electron', 'settings://'] });
    await h.waitFor(winVirtual, `!!document.querySelector('.settings-page')`, { timeout: 15000 });
    const title = (await h.js(winVirtual, `document.querySelector('.settings-page .settings-hero-title, .settings-page .object-panel-title, .settings-page h1')?.textContent ?? ''`)).value;
    h.assert.ok(/设置|設定|Settings/i.test(title), `虚拟路径启动应落到设置页（实际标题 ${title}）`);
    winVirtual.destroy();
  });

  h.finish();
})();
