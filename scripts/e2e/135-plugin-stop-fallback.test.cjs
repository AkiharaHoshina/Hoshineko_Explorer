/**
 * e2e 135：插件停用 SIGKILL 兜底
 *
 * 场景：后端忽略 `plugin/shutdown` 与 SIGTERM（模拟脚本卡死/信号处理死锁）。
 * 宿主应在 3s 宽限后 SIGKILL，使插件能被重新启用；否则会遗留子进程，
 * `startPlugin` 因 `runtime.child` 非空拒绝重启。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const h = require('./harness.cjs');

/** 生成忽略停机的后端（仍完成握手，便于进入 running） */
function backendSource() {
  return `
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

process.on('SIGTERM', () => {});
const socket = net.connect(process.env.HOSHINEKO_PLUGIN_SOCKET);
let buf = Buffer.alloc(0);
const send = (obj) => {
  const body = Buffer.from(JSON.stringify(obj));
  const head = Buffer.alloc(4); head.writeUInt32BE(body.length, 0);
  socket.write(Buffer.concat([head, body]));
};
socket.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 4) {
    const len = buf.readUInt32BE(0);
    if (buf.length < 4 + len) break;
    const msg = JSON.parse(buf.subarray(4, 4 + len).toString());
    buf = buf.subarray(4 + len);
    if (msg.method === 'plugin/initialize') {
      fs.mkdirSync(process.env.HOSHINEKO_PLUGIN_DATA_DIR, { recursive: true });
      fs.writeFileSync(path.join(process.env.HOSHINEKO_PLUGIN_DATA_DIR, 'pid'), String(process.pid));
      send({ jsonrpc: '2.0', id: msg.id, result: { methods: ['echo'] } });
    } else if (msg.method === 'plugin/ping') {
      send({ jsonrpc: '2.0', id: msg.id, result: 'pong' });
    } else if (msg.method === 'plugin/shutdown') {
      // 故意不退出：验证宿主 SIGKILL 兜底
    } else if (msg.id !== undefined) {
      send({ jsonrpc: '2.0', id: msg.id, result: null });
    }
  }
});
socket.on('error', () => process.exit(1));
`;
}

(async () => {
  const pluginRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-stop-'));
  const dataRoot = `${pluginRoot}-data`;
  const dir = path.join(pluginRoot, 'dev.e2e.stubborn');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    id: 'dev.e2e.stubborn', name: 'Stubborn', version: '1.0.0', apiVersion: '^1.0.0',
    backend: { kind: 'js', entry: 'backend.mjs' },
    contributes: { views: [], commands: [], sidebar: [], settings: [] },
    permissions: [],
  }, null, 2));
  fs.writeFileSync(path.join(dir, 'backend.mjs'), backendSource());
  process.env.HOSHINEKO_PLUGINS_DIR = pluginRoot;
  process.env.HOSHINEKO_PLUGIN_DATA_DIR = dataRoot;

  await h.setupApp();

  await h.run('135 插件停用：忽略 SIGTERM 时 SIGKILL 兜底并可重启', async () => {
    const win = await h.createTestWindow({ argv: ['electron', os.homedir()] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    await h.js(win, `window.electron.pluginsSetEnabled('dev.e2e.stubborn', true)`, true);
    await h.waitFor(win, `window.electron.pluginsList().then((l) => l[0]?.status === 'running')`, { timeout: 15000 });
    const pidFile = path.join(dataRoot, 'dev.e2e.stubborn', 'pid');
    await h.sleep(100); // 让后端写完 pid
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(pidFile) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    h.assert.ok(fs.existsSync(pidFile), '后端应写出 pid 文件');
    const pid = Number(fs.readFileSync(pidFile, 'utf-8'));

    await h.js(win, `window.electron.pluginsSetEnabled('dev.e2e.stubborn', false)`, true);
    // stopPlugin 立即置 stopped；等待实际进程被 SIGKILL 回收
    await h.waitFor(win, `window.electron.pluginsList().then((l) => l[0]?.status === 'stopped')`, { timeout: 5000 });
    const procGone = await (async () => {
      const until = Date.now() + 8000;
      while (Date.now() < until) {
        if (!fs.existsSync(`/proc/${pid}`)) return true;
        await new Promise((r) => setTimeout(r, 150));
      }
      return false;
    })();
    h.assert.ok(procGone, `忽略 SIGTERM 的插件进程应在宽限后被强制终止（pid=${pid}）`);

    // 重启证明 runtime.child 已清空
    await h.js(win, `window.electron.pluginsSetEnabled('dev.e2e.stubborn', true)`, true);
    await h.waitFor(win, `window.electron.pluginsList().then((l) => l[0]?.status === 'running')`, { timeout: 15000 });
  });

  h.finish();
})();
