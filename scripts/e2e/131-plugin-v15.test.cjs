/**
 * e2e 131：插件 v1.5
 *
 * - 原生二进制后端（kind=native，同一 UDS/JSON-RPC 协议）
 * - host/fs.watch → event/fileChanged → plugin/ui.message → 插件 UI
 * - zip 安装（防 zip-slip；解压临时目录后走目录安装）
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const h = require('./harness.cjs');

const FRAME_HEADER = 4;

/** 生成一个最小插件后端源码（Client 侧） */
function backendSource({ watch = false, native = false } = {}) {
  const importLine = native
    ? "const net = require('node:net');\n"
    : "import net from 'node:net';\n";
  return `${native ? '#!/usr/bin/env node\n' : ''}${importLine}
// UI 直连 socket：插件自行监听，preload 直接连入（v1.5）
if (process.env.HOSHINEKO_PLUGIN_UI_SOCKET) {
  const uiServer = net.createServer((conn) => {
    let ub = Buffer.alloc(0);
    const usend = (obj) => {
      const body = Buffer.from(JSON.stringify(obj));
      const head = Buffer.alloc(4); head.writeUInt32BE(body.length, 0);
      conn.write(Buffer.concat([head, body]));
    };
    conn.on('data', (chunk) => {
      ub = Buffer.concat([ub, chunk]);
      while (ub.length >= 4) {
        const len = ub.readUInt32BE(0);
        if (ub.length < 4 + len) break;
        const msg = JSON.parse(ub.subarray(4, 4 + len).toString());
        ub = ub.subarray(4 + len);
        if (msg.method === 'ui/initialize') {
          const ok = msg.params && msg.params.token === process.env.HOSHINEKO_PLUGIN_UI_TOKEN;
          usend({ jsonrpc: '2.0', id: msg.id, result: ok ? { ok: true } : null, ...(ok ? {} : { error: { message: 'token 无效' } }) });
        } else if (msg.method === 'ui/echo') {
          usend({ jsonrpc: '2.0', id: msg.id, result: { direct: msg.params && msg.params.value } });
        } else if (msg.method === 'ui/subscribe') {
          setTimeout(() => usend({ jsonrpc: '2.0', method: 'ui/event', params: { streamed: true } }), 30);
        } else if (msg.id !== undefined) {
          usend({ jsonrpc: '2.0', id: msg.id, result: null });
        }
      }
    });
    conn.on('error', () => {});
  });
  uiServer.listen(process.env.HOSHINEKO_PLUGIN_UI_SOCKET);
}
const socket = net.connect(process.env.HOSHINEKO_PLUGIN_SOCKET);
let buf = Buffer.alloc(0);
let nextId = 1;
const send = (obj) => {
  const body = Buffer.from(JSON.stringify(obj));
  const head = Buffer.alloc(4); head.writeUInt32BE(body.length, 0);
  socket.write(Buffer.concat([head, body]));
};
const request = (method, params) => send({ jsonrpc: '2.0', id: nextId++, method, params });
const notify = (method, params) => send({ jsonrpc: '2.0', method, params });
socket.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 4) {
    const len = buf.readUInt32BE(0);
    if (buf.length < 4 + len) break;
    const msg = JSON.parse(buf.subarray(4, 4 + len).toString());
    buf = buf.subarray(4 + len);
    if (msg.method === 'plugin/initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { methods: ['echo'] } });
    } else if (msg.method === 'plugin/activate') {
      ${watch ? "request('host/fs.watch', { path: process.env.HOSHINEKO_PLUGIN_DATA_DIR });" : ''}
    } else if (msg.method === 'plugin/ping') {
      send({ jsonrpc: '2.0', id: msg.id, result: 'pong' });
    } else if (msg.method === 'event/fileChanged') {
      notify('plugin/ui.message', { type: 'fileChanged', filename: msg.params && msg.params.filename });
    } else if (msg.method === 'echo') {
      send({ jsonrpc: '2.0', id: msg.id, result: { echo: msg.params && msg.params.value } });
    } else if (msg.method === 'plugin/shutdown') {
      process.exit(0);
    } else if (msg.id !== undefined) {
      send({ jsonrpc: '2.0', id: msg.id, result: null });
    }
  }
});
socket.on('error', () => process.exit(1));
`;
}

function writePlugin(root, id, { native = false, watch = false, ui = false } = {}) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = {
    id, name: id, version: '1.0.0', apiVersion: '^1.0.0',
    backend: { kind: native ? 'native' : 'js', entry: native ? 'backend' : 'backend.mjs' },
    contributes: {
      views: ui ? [{ id: 'main', title: 'Watch View', icon: 'extension', entry: 'ui/index.js' }] : [],
      sidebar: ui ? [{ view: 'main', title: 'Watch', icon: 'extension' }] : [],
    },
    permissions: watch ? ['fs.read'] : [],
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const file = native ? 'backend' : 'backend.mjs';
  fs.writeFileSync(path.join(dir, file), backendSource({ watch, native }));
  if (native) fs.chmodSync(path.join(dir, file), 0o755);
  if (ui) {
    fs.mkdirSync(path.join(dir, 'ui'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'ui/index.js'), `export function mount(container, api) {
  const root = api.createRoot(container);
  const el = api.React.createElement;
  function Watch() {
    const [text, setText] = api.React.useState('waiting');
    api.React.useEffect(() => api.backend.onMessage((payload) => setText(JSON.stringify(payload))), []);
    return el('div', { className: 'watch-root' }, el('div', { className: 'watch-result' }, text));
  }
  root.render(el(Watch));
  return () => root.unmount();
}
`);
  }
  return dir;
}

(async () => {
  const pluginRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-v15-'));
  const dataRoot = `${pluginRoot}-data`;
  writePlugin(pluginRoot, 'dev.e2e.watch', { watch: true, ui: true });
  writePlugin(pluginRoot, 'dev.e2e.native', { native: true });
  process.env.HOSHINEKO_PLUGINS_DIR = pluginRoot;
  process.env.HOSHINEKO_PLUGIN_DATA_DIR = dataRoot;

  await h.setupApp();

  await h.run('131 插件 v1.5：原生后端 / fileChanged / UI 直连 / zip 安装', async () => {
    const win = await h.createTestWindow({ argv: ['electron', os.homedir()] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    // ── 1) 原生后端：同一 UDS 协议 ──
    await h.js(win, `window.electron.pluginsSetEnabled('dev.e2e.native', true)`, true);
    await h.waitFor(win, `window.electron.pluginsList().then((l) => l.some((p) => p.manifest.id === 'dev.e2e.native' && p.status === 'running'))`, { timeout: 15000 });
    const echo = (await h.js(win, `window.electron.pluginsCall('dev.e2e.native', 'echo', { value: 'native' })`)).value;
    h.assert.ok(echo && echo.ok && echo.result && echo.result.echo === 'native', `原生后端应能走 JSON-RPC（实际 ${JSON.stringify(echo)}）`);

    // ── 2) fileChanged → plugin/ui.message → 插件 UI ──
    await h.js(win, `window.electron.pluginsSetEnabled('dev.e2e.watch', true)`, true);
    await h.waitFor(win, `window.electron.pluginsList().then((l) => l.some((p) => p.manifest.id === 'dev.e2e.watch' && p.status === 'running'))`, { timeout: 15000 });
    const sel = '.sidebar-item[data-sidebar-target="plugin://dev.e2e.watch/main"]';
    await h.waitFor(win, `!!document.querySelector('${sel}')`, { timeout: 8000 });
    await h.clickEl(win, sel);
    await h.waitFor(win, `!!document.querySelector('.plugin-view-host')?.shadowRoot?.querySelector('.watch-result')`, { timeout: 15000 });

    const dataDir = path.join(dataRoot, 'dev.e2e.watch');
    // 等 activate → host/fs.watch 请求落定
    await h.sleep(500);
    fs.writeFileSync(path.join(dataDir, 'trigger.txt'), 'changed');
    await h.waitFor(win, `(() => {
      const host = document.querySelector('.plugin-view-host');
      const text = host?.shadowRoot?.querySelector('.watch-result')?.textContent ?? '';
      return /fileChanged/.test(text) && /trigger/.test(text);
    })()`, { timeout: 10000 });
    const msg = (await h.js(win, `document.querySelector('.plugin-view-host')?.shadowRoot?.querySelector('.watch-result')?.textContent ?? ''`)).value;
    h.assert.ok(/"filename":"trigger.txt"/.test(msg), `UI 应收到 fileChanged 消息（实际 ${msg}）`);

    // ── 2.5) UI↔后端 UDS 直连（preload 不经过主进程 RPC）──
    const direct = (await h.js(win, `(async () => {
      const ch = await window.electron.pluginsOpenDirect('dev.e2e.watch');
      try {
        const event = new Promise((resolve) => {
          const off = ch.onMessage((method, params) => {
            if (method === 'ui/event') { off(); resolve(params); }
          });
        });
        const echo = await ch.call('ui/echo', { value: 'direct' });
        ch.notify('ui/subscribe');
        const streamed = await Promise.race([event, new Promise((r) => setTimeout(() => r(null), 3000))]);
        return { echo, streamed };
      } finally { ch.close(); }
    })()`)).value;
    h.assert.ok(direct?.echo?.direct === 'direct', `直连调用应成功（实际 ${JSON.stringify(direct)}）`);
    h.assert.ok(direct?.streamed?.streamed === true, `直连推送应到达（实际 ${JSON.stringify(direct)}）`);

    // ── 3) zip 安装（含单一顶层目录 + zip-slip 拒绝）──
    const srcRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-zip-'));
    writePlugin(srcRoot, 'dev.e2e.zipme');
    const zipPath = path.join(srcRoot, 'plugin.zip');
    execFileSync('zip', ['-qr', zipPath, 'dev.e2e.zipme'], { cwd: srcRoot });
    const installed = (await h.js(win, `window.electron.pluginsInstallZip(${JSON.stringify(zipPath)})`)).value;
    h.assert.ok(installed && installed.manifest && installed.manifest.id === 'dev.e2e.zipme', `zip 安装应成功（实际 ${JSON.stringify(installed)}）`);
    h.assert.strictEqual((await h.js(win, `window.electron.pluginsList().then((l) => l.some((p) => p.manifest.id === 'dev.e2e.zipme'))`)).value, true);

    // zip-slip：含 ../ 的条目必须拒绝（用 Python zipfile 生成确定性条目）
    const badZip = path.join(srcRoot, 'evil.zip');
    execFileSync('python3', ['-c', `import zipfile; z=zipfile.ZipFile(${JSON.stringify(badZip)}, 'w'); z.writestr('../evil.txt', 'x'); z.close()`]);
    const bad = (await h.js(win, `window.electron.pluginsInstallZip(${JSON.stringify(badZip)})`)).value;
    h.assert.ok(bad && bad.ok === false && /不安全路径|越界路径段/.test(bad.error ?? ''), `zip-slip 应被拒绝（实际 ${JSON.stringify(bad)}）`);
  });

  h.finish();
})();
