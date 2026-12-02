/**
 * 帧编解码：4 字节无符号大端长度（UTF-8 字节数，不含头）+ JSON 载荷。
 *
 * 与宿主 `electron/plugins/rpc.ts` 行为一致：
 * - 单帧上限 4 MiB；
 * - 零长帧、超限帧视为协议错误（抛错，由调用方关闭连接）；
 * - 载荷不是合法 JSON 也视为协议错误；
 * - 内部长度帧**不是** LSP framing，不要用 `Content-Length` 解析器读它。
 */

/** 单帧上限（字节）；与宿主一致。 */
export const MAX_FRAME_BYTES = 4 * 1024 * 1024;

/**
 * 把一条 JSON-RPC 消息编码成一帧。
 *
 * @param {unknown} value - 可 JSON 序列化的消息。
 * @returns {Buffer} 4 字节头 + UTF-8 JSON。
 * @throws {Error} 序列化失败或超过单帧上限。
 */
export function encodeFrame(value) {
  const body = Buffer.from(JSON.stringify(value), 'utf-8');
  if (body.length > MAX_FRAME_BYTES) throw new Error('插件消息超过帧上限');
  const head = Buffer.allocUnsafe(4);
  head.writeUInt32BE(body.length, 0);
  return Buffer.concat([head, body]);
}

/**
 * 增量解帧器：把字节流切成完整消息，处理半包/粘包/多帧。
 */
export class FrameDecoder {
  /**
   * @param {{ maxFrameBytes?: number }} [options] - 可选上限覆盖（只给测试用）。
   */
  constructor(options = {}) {
    /** @type {Buffer} 尚未凑成完整帧的剩余字节 */
    this.buffer = Buffer.alloc(0);
    /** @type {number} 单帧上限 */
    this.maxFrameBytes = options.maxFrameBytes ?? MAX_FRAME_BYTES;
  }

  /**
   * 喂入新数据，返回本次可解析的完整消息。
   *
   * @param {Buffer} chunk - socket 收到的字节。
   * @returns {unknown[]} 完整消息（可能为空数组）。
   * @throws {Error} 帧长度非法或 JSON 损坏。
   */
  push(chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    /** @type {unknown[]} */
    const out = [];
    while (this.buffer.length >= 4) {
      const length = this.buffer.readUInt32BE(0);
      if (length === 0 || length > this.maxFrameBytes) throw new Error(`非法帧长度：${length}`);
      if (this.buffer.length < 4 + length) break;
      const payload = this.buffer.subarray(4, 4 + length).toString('utf-8');
      this.buffer = this.buffer.subarray(4 + length);
      try {
        out.push(JSON.parse(payload));
      } catch {
        throw new Error('插件消息不是合法 JSON');
      }
    }
    return out;
  }
}
