/**
 * e2e 129：插件 v1（目录扫描 → 启用 → 后端握手 → 侧边栏/视图 → 后端调用）
 *
 * 覆盖：
 * - manifest 校验与插件列表；
 * - settings://plugins_legacy 隐藏页面（主页无卡片，旧 settings://plugins 回落根页）；
 * - 启用后拉起 JS 后端（ELECTRON_RUN_AS_NODE + UDS + JSON-RPC）并进入 running；
 * - 侧边栏 contributes.sidebar 入口 → plugin:// 视图；
 * - Shadow DOM 内插件 UI（宿主注入 React/ui/后端桥）；
 * - 插件配置读取（plugins.<id>.*）；
 * - commands 经 `plugin/command.execute` 调用。
 */
const fs = require('fs');
const path = require('path');
const h = require('./harness.cjs');

(async () => {
  const pluginRoot = fs.mkdtempSync(path.join(require('os').tmpdir(), 'hoshineko-e2e-plugins-'));
  const pluginDir = path.join(pluginRoot, 'dev.e2e.fake');
  fs.mkdirSync(pluginDir, { recursive: true });
  // 夹具在仓库内（scripts/e2e/fixtures/plugin-dev.e2e.fake）——此前这里硬编码
  // `/tmp/plugin-fixture`，干净环境没有该目录，用例直接 ENOENT 挂死
  fs.cpSync(path.join(__dirname, 'fixtures', 'plugin-dev.e2e.fake'), pluginDir, { recursive: true });
  process.env.HOSHINEKO_PLUGINS_DIR = pluginRoot;
  process.env.HOSHINEKO_PLUGIN_DATA_DIR = `${pluginRoot}-data`;

  await h.setupApp();

  await h.run('129 插件 v1：扫描/启用/后端/视图/配置/命令', async () => {
    const win = await h.createTestWindow({ argv: ['electron', require('os').homedir()] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    // ── 1) 扫描 + 设置页分类卡 ──
    const initial = (await h.js(win, `window.electron.pluginsList()`)).value;
    h.assert.strictEqual(initial.length, 1, `应扫描到 1 个插件（实际 ${initial.length}）`);
    h.assert.strictEqual(initial[0].enabled, false, '默认应未启用');
    h.assert.strictEqual(initial[0].manifest.id, 'dev.e2e.fake');

    // 安装/卸载（v1 目录安装）
    const src = fs.mkdtempSync(path.join(require('os').tmpdir(), 'hoshineko-plugin-src-'));
    fs.mkdirSync(path.join(src, 'ui'), { recursive: true });
    fs.writeFileSync(path.join(src, 'manifest.json'), JSON.stringify({
      id: 'dev.e2e.install', name: 'Install Me', version: '1.0.0', apiVersion: '^1.0.0',
      contributes: { views: [{ id: 'main', title: 'Installed', icon: 'extension', entry: 'ui/index.js' }] },
    }));
    fs.writeFileSync(path.join(src, 'ui/index.js'), 'export function mount() {}');
    const installed = (await h.js(win, `window.electron.pluginsInstall(${JSON.stringify(src)})`)).value;
    h.assert.ok(installed && installed.manifest && installed.manifest.id === 'dev.e2e.install', '目录安装应成功');
    h.assert.strictEqual((await h.js(win, `window.electron.pluginsList().then((l) => l.length)`)).value, 2);
    const uninstalled = (await h.js(win, `window.electron.pluginsUninstall('dev.e2e.install')`)).value;
    h.assert.ok(uninstalled && uninstalled.ok, '卸载应成功');
    await h.waitFor(win, `window.electron.pluginsList().then((l) => l.length === 1)`, { timeout: 5000 });
    h.assert.strictEqual(fs.existsSync(path.join(pluginRoot, 'dev.e2e.install')), false, '卸载应删除安装目录');

    await h.openSettingsPage(win);
    await h.waitFor(win, `!!document.querySelector('.settings-category-grid')`, { timeout: 8000 });
    const pluginCards = (await h.js(win, `document.querySelectorAll('[data-settings-cat="plugins"], [data-settings-cat="plugins_legacy"]').length`)).value;
    h.assert.strictEqual(pluginCards, 0, '设置主页不应再有插件设置卡片');

    /** 经地址栏进入设置路径 */
    const goto = async (target) => {
      await h.clickEl(win, '.omnibar-trigger');
      await h.waitFor(win, `!!document.querySelector('.omnibar.mode-edit .omnibar-input')`, { timeout: 8000 });
      await h.setReactInput(win, '.omnibar.mode-edit .omnibar-input', target);
      await h.key(win, 'Enter');
      await h.sleep(200);
    };

    // 旧地址已移除：settings://plugins 归一回落设置根页
    await goto('settings://plugins');
    await h.waitFor(win, `!!document.querySelector('.settings-category-grid')`, { timeout: 8000 });
    const oldRouteIsRoot = await h.js(win, `!document.querySelector('[data-plugin-id="dev.e2e.fake"]') && !!document.querySelector('.settings-category-grid')`);
    h.assert.strictEqual(oldRouteIsRoot.value, true, '旧地址 settings://plugins 应回落设置根页');

    // 新地址：仅经地址栏进入的隐藏插件设置页（面包屑与标题正常）
    await goto('settings://plugins_legacy');
    await h.waitFor(win, `!!document.querySelector('[data-plugin-id="dev.e2e.fake"]')`, { timeout: 8000 });
    const pageTitle = (await h.js(win, `document.querySelector('.settings-page .object-panel-title')?.textContent ?? ''`)).value;
    h.assert.ok(/插件|外掛|Plugins|プラグイン/.test(pageTitle), `应进入插件设置页（实际 ${pageTitle}）`);
    const crumb = (await h.js(win, `document.querySelector('.breadcrumb-item')?.textContent ?? ''`)).value;
    h.assert.ok(/插件|外掛|Plugins|プラグイン/.test(crumb), `插件设置页面包屑应正确（实际 ${crumb}）`);

    // ── 2) 启用 → 后端启动（握手/心跳） ──
    await h.js(win, `window.electron.pluginsSetEnabled('dev.e2e.fake', true)`, true);
    await h.waitFor(win, `window.electron.pluginsList().then((l) => l[0]?.enabled === true && l[0]?.status === 'running')`, { timeout: 15000 });

    // ── 3) 侧边栏入口出现，点击进入 plugin:// 视图 ──
    const sidebarSel = `.sidebar-item[data-sidebar-target="plugin://dev.e2e.fake/main"]`;
    await h.waitFor(win, `!!document.querySelector('${sidebarSel}')`, { timeout: 8000 });
    await h.clickEl(win, sidebarSel);
    await h.waitFor(win, `document.querySelector('.omnibar-trigger')?.closest('.omnibar') !== null`, { timeout: 5000 });
    await h.waitFor(win, `(() => {
      const host = document.querySelector('.plugin-view-host');
      return !!host?.shadowRoot?.querySelector('.fake-plugin-title');
    })()`, { timeout: 15000 });
    const title = (await h.js(win, `document.querySelector('.plugin-view-host')?.shadowRoot?.querySelector('.fake-plugin-title')?.textContent ?? ''`)).value;
    h.assert.strictEqual(title, 'Fake Plugin UI');

    // ── 4) 插件 UI 读配置 + 调用后端（Shadow DOM 内按钮） ──
    await h.js(win, `document.querySelector('.plugin-view-host').shadowRoot.querySelector('md-filled-button').click()`, true);
    await h.waitFor(win, `(() => {
      const host = document.querySelector('.plugin-view-host');
      return /echo/.test(host?.shadowRoot?.querySelector('.fake-plugin-result')?.textContent ?? '');
    })()`, { timeout: 8000 });
    const result = (await h.js(win, `document.querySelector('.plugin-view-host')?.shadowRoot?.querySelector('.fake-plugin-result')?.textContent ?? ''`)).value;
    h.assert.ok(/"echo":"ping"/.test(result), `后端调用应返回 echo（实际 ${result}）`);
    h.assert.ok(/"greeting":"hi"/.test(result), `插件设置默认值应经 config.get 传入（实际 ${result}）`);

    // ── 5) 配置写读（plugins.<id>.*） ──
    const setRes = (await h.js(win, `window.electron.pluginsConfigSet('dev.e2e.fake', 'greeting', 'hello')`)).value;
    h.assert.ok(setRes && setRes.ok, '写插件配置应成功');
    await h.waitForConfig('plugins.dev.e2e.fake.greeting', 'hello');
    const getRes = (await h.js(win, `window.electron.pluginsConfigGet('dev.e2e.fake', 'greeting')`)).value;
    h.assert.strictEqual(getRes.value, 'hello');

    // ── 6) 命令（后端 JSON-RPC） ──
    const cmd = (await h.js(win, `window.electron.pluginsCall('dev.e2e.fake', 'plugin/command.execute', { command: 'hello' })`)).value;
    h.assert.ok(cmd && cmd.ok && cmd.result && cmd.result.ok === true, `命令应执行成功（实际 ${JSON.stringify(cmd)}）`);
    h.assert.strictEqual(cmd.result.command, 'hello');

    // ── 6a) 插件侧 JSON-RPC 错误码必须原样透传到渲染层 ──
    // 后端对未实现的方法回 -32601（见 fixtures/…/backend.mjs）。IPC 层曾把
    // 所有失败折叠成安装错误分类（invalid-argument），渲染层无法区分
    // 「权限拒绝 -32001」/「方法不存在 -32601」/「插件内部错误 -32603」。
    const unknown = (await h.js(win, `window.electron.pluginsCall('dev.e2e.fake', 'dev/no-such-method')`)).value;
    h.assert.strictEqual(unknown?.ok, false, `未实现的方法应调用失败（实际 ${JSON.stringify(unknown)}）`);
    h.assert.strictEqual(unknown?.rpcCode, -32601,
      `应透传插件返回的 JSON-RPC 错误码（实际 ${JSON.stringify(unknown)}）`);

    // ── 6b) 崩溃退避：后端退出后自动重启回 running ──
    const crash = (await h.js(win, `window.electron.pluginsCall('dev.e2e.fake', 'crash')`)).value;
    h.assert.ok(crash && crash.ok, 'crash 调用应已送达');
    await h.waitFor(win, `window.electron.pluginsList().then((l) => l[0]?.status === 'crashed')`, { timeout: 8000 });
    await h.waitFor(win, `window.electron.pluginsList().then((l) => l[0]?.status === 'running')`, { timeout: 15000 });

    // ── 7) 停用：侧边栏入口消失、后端停止 ──
    await h.js(win, `window.electron.pluginsSetEnabled('dev.e2e.fake', false)`, true);
    await h.waitFor(win, `!document.querySelector('${sidebarSel}')`, { timeout: 8000 });
    await h.waitFor(win, `window.electron.pluginsList().then((l) => l[0]?.enabled === false && l[0]?.status === 'stopped')`, { timeout: 8000 });
  });

  h.finish();
})();
