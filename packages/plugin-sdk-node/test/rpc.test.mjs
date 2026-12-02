/**
 * JSON-RPC 对端测试：双向请求、错误透传、字符串 id、非法响应、断线清理。
 */
import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { RPC_ERROR_CODES, RpcError, RpcPeer } from '../src/rpc.js';
import { encodeFrame } from '../src/framing.js';

/**
 * 建立一对已连接的 socket（TCP 回环，测试不需要 UDS）。
 *
 * @returns {Promise<{ a: net.Socket, b: net.Socket, close: () => void }>} 两端 socket。
 */
async function createSocketPair() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = /** @type {net.AddressInfo} */ (server.address()).port;
  const a = net.connect(port, '127.0.0.1');
  const b = await new Promise((resolve) => server.once('connection', resolve));
  await new Promise((resolve) => a.once('connect', resolve));
  return {
    a,
    b,
    close() {
      a.destroy();
      b.destroy();
      server.close();
    },
  };
}

test('双向请求与通知', async (t) => {
  const pair = await createSocketPair();
  t.after(() => pair.close());
  /** @type {string[]} 客户端收到的通知 */
  const notifications = [];
  const serverPeer = new RpcPeer(pair.b, (method, params) => ({ method, params }));
  const clientPeer = new RpcPeer(pair.a, (method, params) => {
    notifications.push(`${method}:${JSON.stringify(params)}`);
    return null;
  });
  const [fromServer, fromClient] = await Promise.all([
    clientPeer.request('a/b', { x: 1 }),
    serverPeer.request('b/a', null),
  ]);
  assert.deepEqual(fromServer, { method: 'a/b', params: { x: 1 } });
  // 客户端处理器返回 null，服务端应收到 JSON null
  assert.equal(fromClient, null);
  serverPeer.notify('event/ping', { ok: true });
  await delay(250);
  assert.deepEqual(notifications, ['b/a:null', 'event/ping:{"ok":true}']);
});

test('错误 code/data 原样透传', async (t) => {
  const pair = await createSocketPair();
  t.after(() => pair.close());
  new RpcPeer(pair.b, () => {
    throw new RpcError(RPC_ERROR_CODES.AUTH, 'token 无效', { reason: 'bad-token' });
  });
  const client = new RpcPeer(pair.a, () => null);
  await assert.rejects(
    () => client.request('plugin/initialize', {}),
    (error) => {
      assert.ok(error instanceof RpcError);
      assert.equal(error.code, -32000);
      assert.equal(error.message, 'token 无效');
      assert.deepEqual(error.data, { reason: 'bad-token' });
      return true;
    },
  );
});

test('普通异常归为 -32603', async (t) => {
  const pair = await createSocketPair();
  t.after(() => pair.close());
  new RpcPeer(pair.b, () => {
    throw new Error('炸了');
  });
  const client = new RpcPeer(pair.a, () => null);
  await assert.rejects(() => client.request('boom'), (error) => {
    assert.equal(error.code, RPC_ERROR_CODES.INTERNAL);
    assert.equal(error.message, '炸了');
    return true;
  });
});

test('接受字符串 id 的响应', async (t) => {
  const pair = await createSocketPair();
  t.after(() => pair.close());
  // 手工响应：把数字 id 转成字符串回传
  pair.b.on('data', (chunk) => {
    const length = chunk.readUInt32BE(0);
    const request = JSON.parse(chunk.subarray(4, 4 + length).toString('utf-8'));
    pair.b.write(encodeFrame({ jsonrpc: '2.0', id: String(request.id), result: 'ok' }));
  });
  const client = new RpcPeer(pair.a, () => null);
  assert.equal(await client.request('x'), 'ok');
});

test('同时含 result 与 error 的响应被拒绝', async (t) => {
  const pair = await createSocketPair();
  t.after(() => pair.close());
  pair.b.on('data', (chunk) => {
    const length = chunk.readUInt32BE(0);
    const request = JSON.parse(chunk.subarray(4, 4 + length).toString('utf-8'));
    pair.b.write(encodeFrame({ jsonrpc: '2.0', id: request.id, result: 1, error: { code: -1, message: 'x' } }));
  });
  const client = new RpcPeer(pair.a, () => null);
  await assert.rejects(() => client.request('x'), /同时包含 result 和 error/);
});

test('断线时 pending 全部拒绝', async (t) => {
  const pair = await createSocketPair();
  t.after(() => pair.close());
  new RpcPeer(pair.b, () => new Promise(() => { /* 永不返回 */ }));
  const client = new RpcPeer(pair.a, () => null);
  const pending = client.request('hang', undefined, { timeoutMs: 60_000 });
  await delay(30);
  pair.b.destroy();
  await assert.rejects(() => pending, /插件连接已关闭/);
});

test('请求超时错误码为 -32603', async (t) => {
  const pair = await createSocketPair();
  t.after(() => pair.close());
  new RpcPeer(pair.b, () => new Promise(() => { /* 永不返回 */ }));
  const client = new RpcPeer(pair.a, () => null);
  await assert.rejects(() => client.request('slow', undefined, { timeoutMs: 30 }), (error) => {
    assert.equal(error.code, RPC_ERROR_CODES.INTERNAL);
    assert.match(error.message, /请求超时：slow/);
    return true;
  });
});
