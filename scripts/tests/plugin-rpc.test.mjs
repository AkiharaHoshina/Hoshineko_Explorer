/**
 * 宿主 RpcPeer 协议回归：错误 code/data、严格 id、非法响应、undefined result。
 *
 * 使用 TCP 回环 socket 对，避免依赖 Electron/UDS。
 */
import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { FrameDecoder, RpcError, RpcPeer, encodeFrame } from '../../dist-electron/plugins/rpc.js';

/**
 * 建立一对已连接的 TCP socket。
 *
 * @returns {Promise<{ a: net.Socket, b: net.Socket, close: () => void }>}
 */
async function createSocketPair() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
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

/** 在原始 socket 上读一帧请求 */
function readFrame(socket) {
  return new Promise((resolve) => {
    const decoder = new FrameDecoder();
    const onData = (chunk) => {
      try {
        const [message] = decoder.push(chunk);
        if (message) {
          socket.off('data', onData);
          resolve(message);
        }
      } catch {
        socket.off('data', onData);
        resolve(null);
      }
    };
    socket.on('data', onData);
  });
}

test('错误 code/data 原样透传，普通异常归 -32603', async (t) => {
  const pair = await createSocketPair();
  t.after(() => pair.close());
  new RpcPeer(pair.b, (method) => {
    if (method === 'rpc') throw new RpcError(-32601, '方法不存在', { hint: 'x' });
    throw new Error('普通异常');
  });
  const client = new RpcPeer(pair.a, () => null);
  await assert.rejects(() => client.request('rpc'), (error) => {
    assert.ok(error instanceof RpcError);
    assert.equal(error.code, -32601);
    assert.deepEqual(error.data, { hint: 'x' });
    return true;
  });
  await assert.rejects(() => client.request('boom'), (error) => {
    assert.equal(error.code, -32603);
    assert.equal(error.message, '普通异常');
    return true;
  });
});

test('undefined result 编码为 null，不产生非法响应', async (t) => {
  const pair = await createSocketPair();
  t.after(() => pair.close());
  new RpcPeer(pair.b, () => undefined);
  const client = new RpcPeer(pair.a, () => null);
  assert.equal(await client.request('void'), null);
});

test('数字 id 与字符串 id 严格区分', async (t) => {
  const pair = await createSocketPair();
  t.after(() => pair.close());
  const request = readFrame(pair.b);
  const client = new RpcPeer(pair.a, () => null);
  const pending = client.request('x', undefined, 100);
  const message = await request;
  pair.b.write(encodeFrame({ jsonrpc: '2.0', id: String(message.id), result: 'wrong' }));
  await assert.rejects(() => pending, /请求超时/);
});

test('同时含 result 和 error 的响应被拒绝', async (t) => {
  const pair = await createSocketPair();
  t.after(() => pair.close());
  const request = readFrame(pair.b);
  const client = new RpcPeer(pair.a, () => null);
  const pending = client.request('x');
  const message = await request;
  pair.b.write(encodeFrame({
    jsonrpc: '2.0',
    id: message.id,
    result: 1,
    error: { code: -1, message: 'x' },
  }));
  await assert.rejects(() => pending, /同时包含 result 和 error/);
});

test('断线时 pending 全部拒绝', async (t) => {
  const pair = await createSocketPair();
  t.after(() => pair.close());
  new RpcPeer(pair.b, () => new Promise(() => { /* 永不返回 */ }));
  const client = new RpcPeer(pair.a, () => null);
  const pending = client.request('hang', undefined, 60_000);
  await delay(30);
  pair.b.destroy();
  await assert.rejects(() => pending, /插件连接已关闭/);
});
