/**
 * 插件后端传输：4 字节大端长度 + UTF-8 JSON（LSP 风格），JSON-RPC 2.0。
 *
 * 设计见 `docs/插件体系可行性报告.md` §四。本模块不依赖 Electron，便于
 * 单独测试帧编解码与请求生命周期。
 */
import type { Socket } from 'node:net';

/** 单帧上限（防止恶意/损坏长度头把进程内存打爆） */
export const MAX_FRAME_BYTES = 4 * 1024 * 1024;

/** 帧解码器：把字节流切成 JSON 值 */
export class FrameDecoder {
  private buf: Buffer = Buffer.alloc(0);

  /** 喂入新数据，返回本次可解析的完整消息（坏帧抛错） */
  push(chunk: Buffer): unknown[] {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    const out: unknown[] = [];
    while (this.buf.length >= 4) {
      const len = this.buf.readUInt32BE(0);
      if (len === 0 || len > MAX_FRAME_BYTES) throw new Error(`非法帧长度：${len}`);
      if (this.buf.length < 4 + len) break;
      const payload = this.buf.subarray(4, 4 + len).toString('utf-8');
      this.buf = this.buf.subarray(4 + len);
      try {
        out.push(JSON.parse(payload));
      } catch {
        throw new Error('插件消息不是合法 JSON');
      }
    }
    return out;
  }
}

/** 编码一帧 */
export function encodeFrame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value), 'utf-8');
  if (body.length > MAX_FRAME_BYTES) throw new Error('插件消息超过帧上限');
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length, 0);
  return Buffer.concat([head, body]);
}

/** JSON-RPC 请求/通知 */
export interface RpcRequest {
  jsonrpc: '2.0';
  id: number | string;
  method: string;
  params?: unknown;
}

export interface RpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
}

export interface RpcResponse {
  jsonrpc: '2.0';
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}


/** 带稳定错误码的 RPC 错误；可跨 JSON-RPC 边界保留 code/data。 */
export class RpcError extends Error {
  /** 稳定 JSON-RPC 错误码 */
  readonly code: number;
  /** 可选结构化细节（必须是 JSON 值；不可序列化时发送前丢弃） */
  readonly data?: unknown;

  /**
   * @param code - 稳定错误码。
   * @param message - 人类可读描述。
   * @param data - 可选结构化细节。
   */
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
    this.data = data;
  }
}

/** 把任意异常转成 JSON-RPC error 对象。 */
function toRpcErrorObject(error: unknown): { code: number; message: string; data?: unknown } {
  let result: { code: number; message: string; data?: unknown };
  if (error instanceof RpcError) {
    result = error.data === undefined
      ? { code: error.code, message: error.message }
      : { code: error.code, message: error.message, data: error.data };
  } else if (error instanceof Error) {
    result = { code: -32603, message: error.message };
  } else {
    result = { code: -32603, message: String(error) };
  }
  if (result.data !== undefined) {
    try {
      JSON.stringify(result.data);
    } catch {
      delete result.data;
    }
  }
  return result;
}

/** JSON-RPC 请求/响应 id 的合法类型（不允许布尔/对象/数组）。 */
function isValidId(id: unknown): id is number | string {
  return typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));
}

/** pending 的键（严格区分数字 id 与字符串 id：`1` ≠ `"1"`）。 */
function idKey(id: number | string): string {
  return `${typeof id === 'number' ? 'n' : 's'}:${String(id)}`;
}

/** 方法处理器：收到对端请求时调用 */
export type RpcHandler = (method: string, params: unknown) => Promise<unknown> | unknown;

/**
 * 一条已连接的 JSON-RPC 对端。
 *
 * 双方都可以发起请求；`handle` 处理对端请求。超时/断线时 pending 请求
 * 全部以错误结束，避免调用方永久挂起。
 */
export class RpcPeer {
  private nextId = 1;
  private readonly pending = new Map<string, {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();

  private decoder = new FrameDecoder();
  private closed = false;

  constructor(
    private readonly socket: Socket,
    private readonly handler: RpcHandler,
    private readonly defaultTimeoutMs = 5000,
  ) {
    socket.on('data', (chunk: Buffer) => this.onData(chunk));
    socket.on('error', (error) => this.close(error));
    socket.on('close', () => this.close(new Error('插件连接已关闭')));
  }

  private onData(chunk: Buffer): void {
    let messages: unknown[];
    try {
      messages = this.decoder.push(chunk);
    } catch (error) {
      this.close(error as Error);
      return;
    }
    for (const message of messages) {
      void this.dispatch(message);
    }
  }

  private async dispatch(message: unknown): Promise<void> {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    const msg = message as Record<string, unknown>;
    // 对端请求
    if (typeof msg.method === 'string' && msg.id !== undefined) {
      if (!isValidId(msg.id)) return;
      try {
        const result = await this.handler(msg.method, msg.params);
        // JSON.stringify 会丢掉 undefined 的 result，导致对端收到非法响应。
        this.send({ jsonrpc: '2.0', id: msg.id, result: result === undefined ? null : result });
      } catch (error) {
        this.send({
          jsonrpc: '2.0',
          id: msg.id,
          error: toRpcErrorObject(error),
        });
      }
      return;
    }
    // 对端通知
    if (typeof msg.method === 'string') {
      try {
        await this.handler(msg.method, msg.params);
      } catch {
        /* 通知无回包；错误由宿主日志记录 */
      }
      return;
    }
    // 对端响应
    if (msg.id === undefined || !isValidId(msg.id)) return;
    const key = idKey(msg.id);
    const pending = this.pending.get(key);
    if (!pending) return;
    const hasError = msg.error !== undefined && msg.error !== null;
    const hasResult = Object.prototype.hasOwnProperty.call(msg, 'result');
    this.pending.delete(key);
    clearTimeout(pending.timer);
    if (hasError && hasResult) {
      pending.reject(new RpcError(-32603, '响应同时包含 result 和 error'));
      return;
    }
    if (!hasError && !hasResult) {
      pending.reject(new RpcError(-32603, '响应缺少 result/error'));
      return;
    }
    if (hasError) {
      const error = msg.error as { code?: unknown; message?: unknown; data?: unknown };
      const code = typeof error?.code === 'number' ? error.code : -32603;
      pending.reject(new RpcError(code, String(error?.message ?? '插件请求失败'), error?.data));
      return;
    }
    pending.resolve(msg.result);
  }

  /**
   * 发送原始消息；编码/写入失败时关闭连接并拒绝 pending。
   *
   * @returns 是否写入成功。
   */
  private send(value: RpcResponse | RpcRequest | RpcNotification): boolean {
    if (this.closed || this.socket.destroyed) return false;
    try {
      this.socket.write(encodeFrame(value));
      return true;
    } catch (error) {
      this.close(error as Error);
      return false;
    }
  }

  /** 发起请求并等待响应 */
  request(method: string, params?: unknown, timeoutMs = this.defaultTimeoutMs): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('插件连接已关闭'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const key = idKey(id);
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(new RpcError(-32603, `插件请求超时：${method}`));
      }, timeoutMs);
      this.pending.set(key, { resolve, reject, timer });
      if (!this.send({ jsonrpc: '2.0', id, method, params })) {
        clearTimeout(timer);
        this.pending.delete(key);
        reject(new Error('插件连接已关闭'));
      }
    });
  }

  /** 发送通知（不等回包） */
  notify(method: string, params?: unknown): void {
    this.send({ jsonrpc: '2.0', method, params });
  }

  /** 主动关闭连接 */
  close(error?: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error ?? new Error('插件连接已关闭'));
    }
    this.pending.clear();
    if (!this.socket.destroyed) this.socket.destroy();
  }

  get isClosed(): boolean {
    return this.closed;
  }
}
