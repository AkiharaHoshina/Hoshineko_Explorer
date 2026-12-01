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
  private readonly pending = new Map<number, {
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
    if (!message || typeof message !== 'object') return;
    const msg = message as Record<string, unknown>;
    // 对端请求
    if (typeof msg.method === 'string' && msg.id !== undefined) {
      try {
        const result = await this.handler(msg.method, msg.params);
        this.send({ jsonrpc: '2.0', id: msg.id as number | string, result });
      } catch (error) {
        this.send({
          jsonrpc: '2.0',
          id: msg.id as number | string,
          error: { code: -32000, message: (error as Error)?.message ?? String(error) },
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
    if (msg.id !== undefined) {
      const id = typeof msg.id === 'number' ? msg.id : Number(msg.id);
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      if (msg.error && typeof msg.error === 'object') {
        const e = msg.error as { message?: string };
        pending.reject(new Error(e.message ?? '插件请求失败'));
      } else {
        pending.resolve(msg.result);
      }
    }
  }

  /** 发送原始消息（编码失败/已关闭时忽略） */
  private send(value: RpcResponse | RpcRequest | RpcNotification): void {
    if (this.closed || this.socket.destroyed) return;
    try {
      this.socket.write(encodeFrame(value));
    } catch {
      /* 写失败由 close 事件收尾 */
    }
  }

  /** 发起请求并等待响应 */
  request(method: string, params?: unknown, timeoutMs = this.defaultTimeoutMs): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('插件连接已关闭'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`插件请求超时：${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ jsonrpc: '2.0', id, method, params });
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
