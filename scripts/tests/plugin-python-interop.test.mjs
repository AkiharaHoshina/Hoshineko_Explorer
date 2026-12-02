/**
 * 跨语言互操作：真实 Node RPC（`electron/plugins/rpc.ts` 编译产物）作为宿主，
 * 连接 **Python 参考实现**（`packages/plugin-sdk-python/tests/fixtures/backend.py`）。
 *
 * 与 Python 自己的假宿主互补：这里验证的是「TS ↔ Python」真实线上字节，
 * 避免两边各自编码/解码自洽但协议不一致。
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { RpcPeer } = require('../../dist-electron/plugins/rpc.js');

const ROOT = path.resolve(import.meta.dirname, '../..');
const PYTHON = process.env.PYTHON ?? 'python3';
const HAS_PYTHON = spawnSync(PYTHON, ['--version'], { stdio: 'ignore' }).status === 0;

/** 等待条件成立（10ms 轮询） */
async function waitFor(predicate, timeoutMs = 5000, label = '条件') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`等待${label}超时`);
}

test('Node RpcPeer ↔ Python 后端互操作', { skip: HAS_PYTHON ? false : 'python3 不可用', timeout: 30000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-py-interop-'));
  const socketPath = path.join(root, 'host.sock');
  const dataDir = path.join(root, 'data');
  const marker = path.join(root, 'shutdown.txt');
  fs.mkdirSync(dataDir, { recursive: true });

  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });

  const child = spawn(PYTHON, [path.join(ROOT, 'packages/plugin-sdk-python/tests/fixtures/backend.py')], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOSHINEKO_PLUGIN_SOCKET: socketPath,
      HOSHINEKO_PLUGIN_TOKEN: 'interop-token',
      HOSHINEKO_PLUGIN_ID: 'dev.test.interop',
      HOSHINEKO_PLUGIN_DATA_DIR: dataDir,
      HOSHINEKO_TEST_SHUTDOWN_MARKER: marker,
      PYTHONPATH: path.join(ROOT, 'packages/plugin-sdk-python'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  /** 收集 Python 的 stderr，失败时便于排查 */
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

  const cleanup = () => {
    try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  };
  t.after(cleanup);

  const connection = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Python 后端未连接')), 10000);
    server.once('connection', (socket) => {
      clearTimeout(timer);
      resolve(socket);
    });
  });

  const logs = [];
  const notifications = [];
  const config = { greeting: 'hi' };
  const handler = (method, params) => {
    switch (method) {
      case 'host/log':
        logs.push(params);
        return null;
      case 'host/config.get':
        return config[params?.key] ?? null;
      case 'host/config.set':
        config[params?.key] = params?.value;
        return true;
      case 'host/notification.show':
        return true;
      case 'host/fs.watch':
      case 'host/fs.unwatch':
        return true;
      case 'plugin/ui.message':
        notifications.push(params);
        return null;
      default:
        throw new Error(`未预期的插件请求：${method}`);
    }
  };
  const peer = new RpcPeer(connection, handler);

  try {
    const init = await peer.request('plugin/initialize', {
      protocolVersion: 1,
      apiVersion: '1.0.0',
      token: 'interop-token',
      pluginId: 'dev.test.interop',
      instanceId: 'interop-instance',
      locale: 'zh-CN',
      config,
      permissions: ['fs.read'],
    });
    assert.ok(init && Array.isArray(init.methods) && init.methods.includes('echo'), `initialize 结果异常：${JSON.stringify(init)}`);

    peer.notify('plugin/activate');
    await waitFor(() => logs.some((entry) => entry?.message === 'activated'), 5000, 'host/log');
    await waitFor(() => notifications.some((entry) => entry?.type === 'activated'), 5000, '激活通知');

    assert.deepEqual(await peer.request('echo', { value: 'from-ts' }), { echo: 'from-ts' });
    assert.deepEqual(await peer.request('readGreeting'), { greeting: 'hi' });

    peer.notify('event/configChanged', { key: 'greeting', value: 'hello' });
    // 单键变更必须同步进 Python 的 ctx.config
    await waitFor(
      async () => (await peer.request('configValue')).greeting === 'hello',
      5000,
      '配置同步',
    );

    peer.notify('plugin/shutdown');
    const exit = await new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
    assert.equal(exit.code, 0, `Python 后端应正常退出（实际 ${JSON.stringify(exit)}，stderr=${stderr.slice(-500)}）`);
    assert.equal(fs.readFileSync(marker, 'utf-8'), 'shutdown');
  } finally {
    peer.close();
  }
});
