/**
 * e2e 139：dev 注册表 + generation 热重载（UI + 后端）
 *
 * 模拟 CLI `link` 写入 plugins-dev.json 后宿主加载 dev 插件；修改 UI 文件并
 * 递增 generation，宿主应广播新 PluginInfo，PluginView 用新 URL（?dev=N）
 * 绕过 import 缓存并重新挂载；后端应随 generation 重启。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const h = require('./harness.cjs');

function writePlugin(root, id) {
  const dir = path.join(root, 'dist');
  fs.mkdirSync(path.join(dir, 'ui'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    id,
    name: 'Dev Reload',
    version: '1.0.0',
    apiVersion: '^1.0.0',
    backend: { kind: 'js', entry: 'backend.mjs' },
    contributes: {
      views: [{ id: 'main', title: 'Dev', icon: 'extension', entry: 'ui/index.js' }],
      commands: [],
      sidebar: [{ view: 'main', title: 'Dev', icon: 'extension' }],
      settings: [],
    },
    permissions: [],
  }, null, 2));
  fs.writeFileSync(path.join(dir, 'ui/index.js'), `
export function mount(container) {
  container.textContent = 'DEV_UI_V1';
  return () => {};
}
`);
  fs.writeFileSync(path.join(dir, 'backend.mjs'), backendSource('B1'));
  return dir;
}

/** 最小 handshake 后端：version 返回当前代码版本，验证重启是否生效。 */
function backendSource(value) {
  return `
import net from 'node:net';
const sock = net.connect(process.env.HOSHINEKO_PLUGIN_SOCKET);
let buf = Buffer.alloc(0);
const send = (obj) => {
  const body = Buffer.from(JSON.stringify(obj));
  const head = Buffer.alloc(4); head.writeUInt32BE(body.length, 0);
  sock.write(Buffer.concat([head, body]));
};
sock.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 4) {
    const len = buf.readUInt32BE(0);
    if (buf.length < 4 + len) break;
    const msg = JSON.parse(buf.subarray(4, 4 + len).toString());
    buf = buf.subarray(4 + len);
    if (msg.method === 'plugin/initialize') send({ jsonrpc: '2.0', id: msg.id, result: { methods: ['version'] } });
    else if (msg.method === 'plugin/ping') send({ jsonrpc: '2.0', id: msg.id, result: 'pong' });
    else if (msg.method === 'version') send({ jsonrpc: '2.0', id: msg.id, result: { v: '${value}' } });
    else if (msg.method === 'plugin/shutdown') process.exit(0);
    else if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, result: null });
  }
});
sock.on('error', () => process.exit(1));
`;
}

(async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-dev-e2e-'));
  const devOut = writePlugin(sandbox, 'dev.e2e.reload');
  const registryFile = path.join(sandbox, 'plugins-dev.json');
  fs.writeFileSync(registryFile, JSON.stringify({
    version: 1,
    plugins: { 'dev.e2e.reload': { out: devOut, generation: 1 } },
  }));
  process.env.HOSHINEKO_PLUGINS_DIR = path.join(sandbox, 'installed');
  process.env.HOSHINEKO_PLUGIN_DATA_DIR = path.join(sandbox, 'data');
  process.env.HOSHINEKO_DEV_REGISTRY = registryFile;

  await h.setupApp();

  await h.run('139 dev 注册表：generation 变化后 UI + 后端热重载', async () => {
    const win = await h.createTestWindow({ argv: ['electron', os.homedir()] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    const listed = (await h.js(win, `window.electron.pluginsList()`)).value;
    const dev = listed.find((p) => p.manifest.id === 'dev.e2e.reload');
    h.assert.ok(dev?.dev === true && dev?.devGeneration === 1, `应识别 dev 插件（实际 ${JSON.stringify(dev)}）`);

    await h.js(win, `window.electron.pluginsSetEnabled('dev.e2e.reload', true)`, true);
    await h.waitFor(win, `window.electron.pluginsList().then((l) => l.some((p) => p.manifest.id === 'dev.e2e.reload' && p.enabled && p.status === 'running'))`, { timeout: 15000 });

    const sidebar = '.sidebar-item[data-sidebar-target="plugin://dev.e2e.reload/main"]';
    await h.waitFor(win, `!!document.querySelector('${sidebar}')`, { timeout: 8000 });
    await h.clickEl(win, sidebar);
    await h.waitFor(win, `document.querySelector('.plugin-view-host')?.shadowRoot?.textContent?.includes('DEV_UI_V1')`, { timeout: 8000 });

    // 模拟 CLI dev 重建：更新文件 + generation
    fs.writeFileSync(path.join(devOut, 'ui/index.js'), `
export function mount(container) {
  container.textContent = 'DEV_UI_V2';
  return () => {};
}
`);
    fs.writeFileSync(path.join(devOut, 'backend.mjs'), backendSource('B2'));
    fs.writeFileSync(registryFile, JSON.stringify({
      version: 1,
      plugins: { 'dev.e2e.reload': { out: devOut, generation: 2 } },
    }));

    await h.waitFor(win, `document.querySelector('.plugin-view-host')?.shadowRoot?.textContent?.includes('DEV_UI_V2')`, { timeout: 10000 });
    const updated = (await h.js(win, `window.electron.pluginsList().then((l) => l.find((p) => p.manifest.id === 'dev.e2e.reload'))`)).value;
    h.assert.strictEqual(updated.devGeneration, 2, `generation 应更新（实际 ${updated.devGeneration}）`);

    // 后端随 generation 重启：新进程应返回 B2 而不是旧进程的 B1
    let backendVersion = null;
    const until = Date.now() + 10000;
    while (Date.now() < until) {
      const res = (await h.js(win, `window.electron.pluginsCall('dev.e2e.reload', 'version')`)).value;
      backendVersion = res && res.ok ? res.result?.v : null;
      if (backendVersion === 'B2') break;
      await h.sleep(200);
    }
    h.assert.strictEqual(backendVersion, 'B2', `generation 变化后后端应重启（实际 ${backendVersion}）`);

    fs.rmSync(registryFile, { force: true });
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  h.finish();
})();
