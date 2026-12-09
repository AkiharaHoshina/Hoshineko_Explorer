/**
 * 帧编解码测试：半包/粘包/多帧/UTF-8/边界/坏帧。
 *
 * 运行：`pnpm --filter @hoshineko/plugin-sdk-node test`
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeFrame, FrameDecoder, MAX_FRAME_BYTES } from '../src/framing.js';

test('单帧往返', () => {
  const decoder = new FrameDecoder();
  const messages = decoder.push(encodeFrame({ jsonrpc: '2.0', id: 1, method: 'plugin/ping' }));
  assert.deepEqual(messages, [{ jsonrpc: '2.0', id: 1, method: 'plugin/ping' }]);
});

test('逐字节拆帧（半包）', () => {
  const decoder = new FrameDecoder();
  const frame = encodeFrame({ value: '你好，世界' });
  const out = [];
  for (const byte of frame) out.push(...decoder.push(Buffer.from([byte])));
  assert.deepEqual(out, [{ value: '你好，世界' }]);
});

test('多帧粘连 + 多字节 UTF-8 字节数', () => {
  const decoder = new FrameDecoder();
  const a = encodeFrame({ n: 1 });
  const b = encodeFrame({ text: '🙂🙂' });
  const out = decoder.push(Buffer.concat([a, b]));
  assert.deepEqual(out, [{ n: 1 }, { text: '🙂🙂' }]);
});

test('帧头按 UTF-8 字节数计算（不是字符数）', () => {
  const frame = encodeFrame({ text: '汉字' });
  assert.equal(frame.readUInt32BE(0), Buffer.byteLength(JSON.stringify({ text: '汉字' }), 'utf-8'));
});

test('零长帧视为协议错误', () => {
  const decoder = new FrameDecoder();
  const head = Buffer.alloc(4);
  head.writeUInt32BE(0, 0);
  assert.throws(() => decoder.push(head), /非法帧长度/);
});

test('超限帧视为协议错误', () => {
  const decoder = new FrameDecoder();
  const head = Buffer.alloc(4);
  head.writeUInt32BE(MAX_FRAME_BYTES + 1, 0);
  assert.throws(() => decoder.push(head), /非法帧长度/);
});

test('非法 JSON 视为协议错误', () => {
  const decoder = new FrameDecoder();
  const body = Buffer.from('{oops', 'utf-8');
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length, 0);
  assert.throws(() => decoder.push(Buffer.concat([head, body])), /不是合法 JSON/);
});

test('编码超过帧上限时抛错', () => {
  assert.throws(() => encodeFrame({ text: 'a'.repeat(MAX_FRAME_BYTES) }), /超过帧上限/);
});

test('空对象帧可往返（长度非零）', () => {
  const decoder = new FrameDecoder();
  assert.deepEqual(decoder.push(encodeFrame({})), [{}]);
});
