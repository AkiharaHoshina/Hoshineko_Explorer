/**
 * e2e 132：插件版本门控（P0-A）
 *
 * - apiVersion 不满足 → 列表标记 incompatible，启用后也不 spawn
 * - engines.hoshineko 不满足 → 同上
 * - 缺少 engines → 放行（只警告），后端可正常运行
 * - 安装不兼容包 → 直接拒绝（错误含「不兼容」）
 * - 兼容包安装 + 启用 → 正常运行并可 RPC
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const h = require('./harness.cjs');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-compat-'));
const INSTALL_SRC = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-compat-src-'));
process.env.HOSHINEKO_PLUGINS_DIR = ROOT;

/** 最小 JS 后端：initialize / ping / echo / shutdown。 */
const BACKEND = `
const net = require('node:net');
const socket = net.connect(process.env.HOSHINEKO_PLUGIN_SOCKET);
const encode = (obj) => {
  const body = Buffer.from(JSON.stringify(obj));
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length, 0);
  return Buffer.concat([head, body]);
};
let buf = Buffer.alloc(0);
socket.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 4) {
    const length = buf.readUInt32BE(0);
    if (buf.length < 4 + length) break;
    const msg = JSON.parse(buf.subarray(4, 4 + length).toString());
    buf = buf.subarray(4 + length);
    if (msg.method === 'plugin/initialize') {
      socket.write(encode({ jsonrpc: '2.0', id: msg.id, result: { methods: ['echo'] } }));
    } else if (msg.method === 'plugin/ping' && msg.id !== undefined) {
      socket.write(encode({ jsonrpc: '2.0', id: msg.id, result: 'pong' }));
    } else if (msg.method === 'plugin/shutdown') {
      process.exit(0);
    } else if (msg.id !== undefined) {
      socket.write(encode({ jsonrpc: '2.0', id: msg.id, result: { echo: msg.params } }));
    }
  }
});
socket.on('close', () => process.exit(0));
socket.on('error', () => process.exit(1));
`;

/**
 * 写一个插件目录。
 *
 * @param {string} root - 插件根目录。
 * @param {string} id - 插件 id。
 * @param {{ apiVersion?: string, engines?: string, backend?: boolean }} options - 声明项。
 * @returns {string} 插件目录。
 */
function writePlugin(root, id, { apiVersion = '^1.0.0', engines, backend = false } = {}) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = {
    id,
    name: id,
    version: '1.0.0',
    apiVersion,
    ...(engines ? { engines: { hoshineko: engines } } : {}),
    ...(backend ? { backend: { kind: 'js', entry: 'backend.cjs' } } : {}),
    contributes: { views: [], commands: [], sidebar: [], settings: [] },
    permissions: [],
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  if (backend) fs.writeFileSync(path.join(dir, 'backend.cjs'), BACKEND);
  return dir;
}

writePlugin(ROOT, 'dev.e2e.compat.api', { apiVersion: '^2.0.0' });
writePlugin(ROOT, 'dev.e2e.compat.engine', { engines: '>=99.0.0', backend: true });
writePlugin(ROOT, 'dev.e2e.compat.ok', { engines: '>=5.0.0', backend: true });
writePlugin(INSTALL_SRC, 'dev.e2e.compat.install-bad', { apiVersion: '^9.0.0' });
writePlugin(INSTALL_SRC, 'dev.e2e.compat.install-ok', { backend: true });

(async () => {
  await h.setupApp();

  await h.run('132 插件门控：apiVersion/engines/安装拒绝', async () => {
    const win = await h.createTestWindow({ argv: ['electron', os.homedir()] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    // 1) 列表直接标记不兼容（UI-only 与带后端各一）
    const list = (await h.js(win, `window.electron.pluginsList()`)).value;
    const byId = (id) => list.find((p) => p.manifest.id === id);
    h.assert.equal(byId('dev.e2e.compat.api')?.status, 'incompatible');
    h.assert.ok(/需要插件 API/.test(byId('dev.e2e.compat.api')?.error ?? ''), 'apiVersion 错误应可读');
    h.assert.equal(byId('dev.e2e.compat.engine')?.status, 'incompatible');
    h.assert.ok(/需要宿主版本/.test(byId('dev.e2e.compat.engine')?.error ?? ''), 'engines 错误应可读');
    h.assert.equal(byId('dev.e2e.compat.ok')?.status, 'stopped');

    // 2) 启用不兼容插件：不 spawn，状态保持 incompatible
    await h.js(win, `window.electron.pluginsSetEnabled('dev.e2e.compat.engine', true)`, true);
    await h.waitFor(win, `window.electron.pluginsList().then((l) => {
      const p = l.find((x) => x.manifest.id === 'dev.e2e.compat.engine');
      return !!p && p.enabled && p.status === 'incompatible';
    })`, { timeout: 10000 });

    // 3) 兼容插件：正常启动并可调用
    await h.js(win, `window.electron.pluginsSetEnabled('dev.e2e.compat.ok', true)`, true);
    await h.waitFor(win, `window.electron.pluginsList().then((l) => l.some((x) => x.manifest.id === 'dev.e2e.compat.ok' && x.status === 'running'))`, { timeout: 15000 });
    const echo = (await h.js(win, `window.electron.pluginsCall('dev.e2e.compat.ok', 'echo', { v: 1 })`)).value;
    h.assert.ok(echo && echo.ok, `兼容插件 RPC 应成功（实际 ${JSON.stringify(echo)}）`);

    // 4) 安装不兼容包 → 拒绝
    const badInstall = (await h.js(win, `window.electron.pluginsInstall(${JSON.stringify(path.join(INSTALL_SRC, 'dev.e2e.compat.install-bad'))})`)).value;
    h.assert.ok(badInstall && badInstall.ok === false && /不兼容/.test(badInstall.error ?? ''), `不兼容包应被拒绝（实际 ${JSON.stringify(badInstall)}）`);
    h.assert.equal((await h.js(win, `window.electron.pluginsList().then((l) => l.some((x) => x.manifest.id === 'dev.e2e.compat.install-bad'))`)).value, false);

    // 5) 安装缺少 engines 的兼容包 → 放行并可运行
    const okInstall = (await h.js(win, `window.electron.pluginsInstall(${JSON.stringify(path.join(INSTALL_SRC, 'dev.e2e.compat.install-ok'))})`)).value;
    h.assert.equal(okInstall?.manifest?.id, 'dev.e2e.compat.install-ok');
    await h.js(win, `window.electron.pluginsSetEnabled('dev.e2e.compat.install-ok', true)`, true);
    await h.waitFor(win, `window.electron.pluginsList().then((l) => l.some((x) => x.manifest.id === 'dev.e2e.compat.install-ok' && x.status === 'running'))`, { timeout: 15000 });

    // 6) 停用后清理
    await h.js(win, `window.electron.pluginsSetEnabled('dev.e2e.compat.ok', false)`, true);
    await h.js(win, `window.electron.pluginsSetEnabled('dev.e2e.compat.install-ok', false)`, true);
  });

  h.finish();
})();
