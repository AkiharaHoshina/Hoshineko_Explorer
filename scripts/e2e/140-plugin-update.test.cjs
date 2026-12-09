/**
 * e2e 140：同 id 目录更新事务 + UI 缓存失效
 *
 * v1 安装/启用/打开 → v2 同 id 安装（版本变化 + revision 递增）→
 * UI 必须重新加载（URL 带 v/revision），旧目录被替换且不残留 .old-*。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const h = require('./harness.cjs');

function writePlugin(root, id, version, text) {
  const dir = path.join(root, version);
  fs.mkdirSync(path.join(dir, 'ui'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    id,
    name: 'Update Test',
    version,
    apiVersion: '^1.0.0',
    contributes: {
      views: [{ id: 'main', title: 'Update', icon: 'extension', entry: 'ui/index.js' }],
      commands: [],
      sidebar: [{ view: 'main', title: 'Update', icon: 'extension' }],
      settings: [],
    },
    permissions: [],
  }, null, 2));
  fs.writeFileSync(path.join(dir, 'ui/index.js'), `
export function mount(container) {
  container.textContent = '${text}';
  return () => {};
}
`);
  return dir;
}

(async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-update-e2e-'));
  const pluginRoot = path.join(sandbox, 'plugins');
  const v1 = writePlugin(sandbox, 'dev.e2e.update', '1.0.0', 'UPDATE_UI_V1');
  const v2 = writePlugin(sandbox, 'dev.e2e.update', '2.0.0', 'UPDATE_UI_V2');
  process.env.HOSHINEKO_PLUGINS_DIR = pluginRoot;
  process.env.HOSHINEKO_PLUGIN_DATA_DIR = path.join(sandbox, 'data');

  await h.setupApp();

  await h.run('140 同 id 更新：UI 缓存失效 + 旧目录替换', async () => {
    const win = await h.createTestWindow({ argv: ['electron', os.homedir()] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    const installed = (await h.js(win, `window.electron.pluginsInstall(${JSON.stringify(v1)})`)).value;
    h.assert.strictEqual(installed?.manifest?.id, 'dev.e2e.update');
    await h.js(win, `window.electron.pluginsSetEnabled('dev.e2e.update', true)`, true);
    await h.waitFor(win, `window.electron.pluginsList().then((l) => l.some((p) => p.manifest.id === 'dev.e2e.update' && p.enabled))`, { timeout: 5000 });

    const sidebar = '.sidebar-item[data-sidebar-target="plugin://dev.e2e.update/main"]';
    await h.waitFor(win, `!!document.querySelector('${sidebar}')`, { timeout: 8000 });
    await h.clickEl(win, sidebar);
    await h.waitFor(win, `document.querySelector('.plugin-view-host')?.shadowRoot?.textContent?.includes('UPDATE_UI_V1')`, { timeout: 8000 });

    const updated = (await h.js(win, `window.electron.pluginsInstall(${JSON.stringify(v2)})`)).value;
    h.assert.strictEqual(updated?.manifest?.version, '2.0.0');
    h.assert.strictEqual(updated?.revision, 1, `更新后 revision 应为 1（实际 ${updated?.revision}）`);
    await h.waitFor(win, `document.querySelector('.plugin-view-host')?.shadowRoot?.textContent?.includes('UPDATE_UI_V2')`, { timeout: 10000 });

    const dirs = fs.readdirSync(pluginRoot);
    h.assert.ok(dirs.includes('dev.e2e.update'), '正式目录应存在');
    h.assert.strictEqual(dirs.some((name) => name.startsWith('.old-')), false, '更新后不应残留 .old-* 备份');
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  h.finish();
})();
