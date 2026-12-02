/**
 * SDK ↔ 假宿主端到端测试：握手 / 激活 / RPC / 错误码 / 配置 / 通知 /
 * fs.watch / UI 直连 / 停机。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from '../src/index.js';
import { FrameDecoder } from '../src/framing.js';
import { createTestHost } from '../src/testing.js';

const FIXTURE = path.resolve(import.meta.dirname, 'fixtures/backend.mjs');

test('SDK 后端端到端', async (t) => {
  const host = await createTestHost({
    entry: FIXTURE,
    pluginId: 'dev.e2e.sdk',
    config: { greeting: 'hi' },
    permissions: ['fs.read'],
    locale: 'zh-CN',
    timeoutMs: 5000,
  });
  const init = await host.ready;

  await t.test('握手返回方法表', () => {
    assert.ok(Array.isArray(init.methods));
    assert.ok(init.methods.includes('echo'));
    assert.equal(init.methods.includes('plugin/ping'), false);
  });

  await t.test('激活事件与日志', async () => {
    const ready = await host.waitForEvent((payload) => payload?.type === 'ready');
    assert.equal(ready.locale, 'zh-CN');
    assert.equal(ready.uiDirect, true);
    assert.ok(host.logs.some((line) => line === 'activated:zh-CN'));
  });

  await t.test('业务 RPC 与上下文', async () => {
    const echo = await host.request('echo', { value: 'hello' });
    assert.equal(echo.echo, 'hello');
    assert.equal(echo.pluginId, 'dev.e2e.sdk');
    const info = await host.request('info');
    assert.equal(info.locale, 'zh-CN');
    assert.equal(info.dataDir, host.dataDir);
    assert.deepEqual(info.permissions, ['fs.read']);
    assert.deepEqual(info.config, { greeting: 'hi' });
    assert.equal(typeof info.instanceId, 'string');
    assert.ok(info.instanceId.length > 0);
    assert.equal(await host.request('nothing'), null);
    assert.equal(await host.request('plugin/ping'), 'pong');
  });

  await t.test('未知方法与业务错误码', async () => {
    await assert.rejects(() => host.request('nope'), (error) => {
      assert.equal(error.code, -32601);
      assert.match(error.message, /未知方法：nope/);
      return true;
    });
    await assert.rejects(() => host.request('boom'), (error) => {
      assert.equal(error.code, -32603);
      assert.equal(error.message, '故意失败');
      assert.deepEqual(error.data, { hint: 'test' });
      return true;
    });
  });

  await t.test('配置读写与 configChanged', async () => {
    assert.equal(await host.request('configGet', { key: 'greeting' }), 'hi');
    assert.equal(await host.request('configSet', { key: 'count', value: 3 }), true);
    assert.equal(host.config.count, 3);
    const changed = await host.waitForEvent((payload) => payload?.type === 'configChanged');
    assert.equal(changed.key, 'count');
    assert.equal(changed.value, 3);
    assert.equal(await host.request('configGet', { key: 'count' }), 3);
  });

  await t.test('宿主通知', async () => {
    assert.equal(await host.request('notify', { message: '你好' }), true);
    assert.deepEqual(host.notifications.at(-1), { title: 'T', message: '你好' });
  });

  await t.test('fs.watch → fileChanged', async () => {
    fs.writeFileSync(path.join(host.dataDir, 'trigger.txt'), 'x');
    const changed = await host.waitForEvent(
      (payload) => payload?.type === 'fileChanged' && String(payload.filename ?? '').includes('trigger'),
    );
    assert.equal(changed.path, host.dataDir);
  });

  await t.test('UI 直连：认证 / 方法 / 推送 / 错误 token', async () => {
    const ui = await host.connectUi();
    assert.deepEqual(await ui.request('ui/echo', { value: 'direct' }), { direct: 'direct' });
    /** @type {Promise<any>} */
    const streamed = new Promise((resolve) => {
      ui.onEvent((method, params) => {
        if (method === 'ui/event') resolve(params);
      });
    });
    assert.equal(await ui.request('ui/subscribe'), null);
    assert.equal((await streamed).streamed, true);
    await assert.rejects(() => ui.request('ui/nope'), (error) => {
      assert.equal(error.code, -32601);
      return true;
    });
    ui.close();

    await assert.rejects(() => host.connectUi({ token: 'wrong' }), (error) => {
      assert.equal(error.code, -32000);
      assert.match(error.message, /token 无效/);
      return true;
    });
  });

  await t.test('未认证 UI 连接收不到广播', async () => {
    const raw = net.connect(host.uiSocketPath);
    /** @type {unknown[]} */
    const received = [];
    const decoder = new FrameDecoder();
    raw.on('data', (chunk) => received.push(...decoder.push(chunk)));
    await new Promise((resolve) => raw.once('connect', resolve));

    await host.request('broadcast');
    await delay(200);
    assert.deepEqual(received, [], '未认证连接不应收到 ui/beat');

    const ui = await host.connectUi();
    /** @type {Promise<unknown>} */
    const beat = new Promise((resolve) => {
      ui.onEvent((method, params) => {
        if (method === 'ui/beat') resolve(params);
      });
    });
    await host.request('broadcast');
    assert.ok(await beat, '已认证连接应收到 ui/beat');
    ui.close();
    raw.destroy();
  });

  await t.test('shutdown 正常退出', async () => {
    const exit = await host.stop();
    assert.equal(exit.code, 0, `stderr/stdout：\n${host.output}`);
  });
  await delay(10);
});


test('宿主直接断开连接时仍执行 onShutdown（有界停机）', async () => {
  const marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-shutdown-')), 'marker.txt');
  const host = await createTestHost({
    entry: FIXTURE,
    pluginId: 'dev.e2e.sdk-close',
    timeoutMs: 5000,
    env: { SHUTDOWN_MARKER: marker },
  });
  await host.ready;
  const exit = await host.dropConnection();
  assert.equal(exit.code, 0);
  assert.equal(fs.readFileSync(marker, 'utf-8'), 'shutdown');
});

test('启动失败会结算 ready/closed，且不会永久挂起', async () => {
  const missing = path.join(os.tmpdir(), `hoshineko-missing-${Date.now()}`, 'host.sock');
  const server = createServer({
    socketPath: missing,
    pluginId: 'dev.e2e.no-host',
    token: 't',
    exitOnShutdown: false,
    exitOnHostClose: false,
    connectRetries: 2,
    connectRetryDelayMs: 10,
    logger: () => {},
  });
  await assert.rejects(() => server.start(), /无法连接宿主/);
  await server.closed;
  // 实例不可重启：第二次 start 立即以同一个错误失败，而不是永久等待握手
  await assert.rejects(() => server.start(), /无法连接宿主/);
});

test('假宿主：后端连接前崩溃时限时失败并带输出', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-bad-backend-'));
  const entry = path.join(dir, 'bad.mjs');
  fs.writeFileSync(entry, "console.error('boom-before-connect'); process.exit(3);\n");
  await assert.rejects(
    () => createTestHost({ entry, pluginId: 'dev.e2e.bad', timeoutMs: 1000 }),
    (error) => {
      assert.match(error.message, /连接前退出|未连接宿主/);
      assert.match(error.message, /boom-before-connect/);
      return true;
    },
  );
});
