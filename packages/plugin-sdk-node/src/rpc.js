/**
 * JSON-RPC 2.0 子集对端：双向请求 / 通知 / 响应，带超时与断线清理。
 *
 * 与宿主 `electron/plugins/rpc.ts` 的差异（有意为之）：
 * - 保留错误 `code` / `data`（宿主侧当前统一 -32000，见 `contracts/README.md` 已知缺陷）；
 * - 响应 id 同时接受安全整数与字符串，不做 `Number()` 强转；
 * - 校验响应信封（result 与 error 必须恰好有一个），非法响应按协议错误拒绝；
 * - 发送失败不静默吞掉：调用方会看到连接已关闭的错误。
 */
import { FrameDecoder, encodeFrame } from './framing.js';

/** 稳定错误码（与契约一致）。 */
export const RPC_ERROR_CODES = Object.freeze({
  /** 未知方法。 */
  METHOD_NOT_FOUND: -32601,
  /** 内部错误（方法抛错、超时、非法响应）。 */
  INTERNAL: -32603,
  /** 认证 / 权限（token、协议版本、未握手）。 */
  AUTH: -32000,
});

/**
 * 带稳定错误码的 RPC 错误；可跨 JSON-RPC 边界原样传递。
 */
export class RpcError extends Error {
  /**
   * @param {number} code - 稳定错误码。
   * @param {string} message - 人类可读描述（不得用于程序判断）。
   * @param {unknown} [data] - 可选结构化细节（必须是 JSON 值）。
   */
  constructor(code, message, data) {
    super(message);
    this.name = 'RpcError';
    /** @type {number} 稳定错误码 */
    this.code = code;
    /** @type {unknown} 结构化细节 */
    this.data = data;
  }
}

/**
 * 把任意异常转成 JSON-RPC error 对象。
 *
 * @param {unknown} error - 抛出的异常。
 * @returns {{ code: number, message: string, data?: unknown }} 错误对象。
 */
function toRpcErrorObject(error) {
  /** @type {{ code: number, message: string, data?: unknown }} */
  let result;
  if (error instanceof RpcError) {
    result = error.data === undefined
      ? { code: error.code, message: error.message }
      : { code: error.code, message: error.message, data: error.data };
  } else if (error instanceof Error) {
    result = { code: RPC_ERROR_CODES.INTERNAL, message: error.message };
  } else {
    result = { code: RPC_ERROR_CODES.INTERNAL, message: String(error) };
  }
  // data 可能含 BigInt / 循环引用；不能让「编码错误响应」本身再抛错
  if (result.data !== undefined) {
    try {
      JSON.stringify(result.data);
    } catch {
      delete result.data;
    }
  }
  return result;
}

/**
 * pending 的键：严格区分数字 id 与字符串 id（`1` ≠ `"1"`）。
 *
 * @param {unknown} id - JSON-RPC id。
 * @returns {string} Map 键。
 */
function idKey(id) {
  return `${typeof id === 'number' ? 'n' : 's'}:${String(id)}`;
}

/**
 * 一条已连接的 JSON-RPC 对端；双方都可以发起请求。
 */
export class RpcPeer {
  /**
   * @param {import('node:net').Socket} socket - 已连接的 socket。
   * @param {(method: string, params: unknown) => unknown | Promise<unknown>} handler - 对端请求处理器。
   * @param {{
   *   defaultTimeoutMs?: number,
   *   onError?: (error: Error) => void,
   *   onClose?: (error?: Error) => void,
   * }} [options] - 传输选项。
   */
  constructor(socket, handler, options = {}) {
    /** @type {import('node:net').Socket} */
    this.socket = socket;
    /** @type {(method: string, params: unknown) => unknown | Promise<unknown>} */
    this.handler = handler;
    /** @type {number} 请求默认超时（毫秒） */
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 5000;
    /** @type {(error: Error) => void} 非请求上下文的错误（通知处理失败、坏帧） */
    this.onError = options.onError ?? (() => {});
    /** @type {(error?: Error) => void} 连接关闭回调 */
    this.onClose = options.onClose ?? (() => {});
    /** @type {FrameDecoder} */
    this.decoder = new FrameDecoder();
    /** @type {Map<string, { resolve: (value: unknown) => void, reject: (error: Error) => void, timer: ReturnType<typeof setTimeout> }>} */
    this.pending = new Map();
    /** @type {number} 我方请求 id（递增整数） */
    this.nextId = 1;
    /** @type {boolean} 是否已关闭 */
    this.closed = false;

    socket.on('data', (chunk) => this.#onData(chunk));
    socket.on('error', (error) => this.close(error));
    socket.on('close', () => this.close(new Error('插件连接已关闭')));
  }

  /**
   * 处理 socket 数据；坏帧直接关闭连接。
   *
   * @param {Buffer} chunk - 收到的字节。
   */
  #onData(chunk) {
    /** @type {unknown[]} */
    let messages;
    try {
      messages = this.decoder.push(chunk);
    } catch (error) {
      this.close(/** @type {Error} */ (error));
      return;
    }
    for (const message of messages) {
      void this.#dispatch(message).catch((error) => {
        this.onError(/** @type {Error} */ (error));
        this.close(/** @type {Error} */ (error));
      });
    }
  }

  /**
   * 分发一条完整消息：对端请求 / 对端通知 / 对端响应。
   *
   * @param {unknown} message - 解析后的 JSON 值。
   */
  async #dispatch(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    const msg = /** @type {Record<string, unknown>} */ (message);

    // 1) 对端请求（有 id + method）
    if (typeof msg.method === 'string' && msg.id !== undefined) {
      const id = msg.id;
      if (!isValidId(id)) {
        this.onError(new Error('收到非法请求 id'));
        return;
      }
      try {
        const result = await this.handler(msg.method, msg.params);
        this.#trySend({ jsonrpc: '2.0', id, result: result === undefined ? null : result });
      } catch (error) {
        if (!(error instanceof RpcError)) this.onError(/** @type {Error} */ (error));
        this.#trySend({ jsonrpc: '2.0', id, error: toRpcErrorObject(error) });
      }
      return;
    }

    // 2) 对端通知（只有 method）
    if (typeof msg.method === 'string') {
      try {
        await this.handler(msg.method, msg.params);
      } catch (error) {
        this.onError(/** @type {Error} */ (error));
      }
      return;
    }

    // 3) 对端响应（只有 id）
    if (msg.id === undefined) return;
    const entry = this.pending.get(idKey(msg.id));
    if (!entry) return;
    const hasError = msg.error !== undefined && msg.error !== null;
    const hasResult = Object.prototype.hasOwnProperty.call(msg, 'result');
    if (hasError && hasResult) {
      this.pending.delete(idKey(msg.id));
      clearTimeout(entry.timer);
      entry.reject(new RpcError(RPC_ERROR_CODES.INTERNAL, '响应同时包含 result 和 error'));
      return;
    }
    if (!hasError && !hasResult) {
      this.pending.delete(idKey(msg.id));
      clearTimeout(entry.timer);
      entry.reject(new RpcError(RPC_ERROR_CODES.INTERNAL, '响应缺少 result/error'));
      return;
    }
    this.pending.delete(idKey(msg.id));
    clearTimeout(entry.timer);
    if (hasError) {
      const error = /** @type {{ code?: unknown, message?: unknown, data?: unknown }} */ (msg.error);
      const code = typeof error.code === 'number' ? error.code : RPC_ERROR_CODES.INTERNAL;
      entry.reject(new RpcError(code, String(error.message ?? '插件请求失败'), error.data));
      return;
    }
    entry.resolve(msg.result);
  }

  /**
   * 发送原始消息；失败时关闭连接（不抛出，避免调用方产生未处理拒绝）。
   *
   * @param {Record<string, unknown>} value - JSON-RPC 消息。
   * @returns {boolean} 是否写入成功。
   */
  #trySend(value) {
    if (this.closed || this.socket.destroyed) return false;
    try {
      this.socket.write(encodeFrame(value));
      return true;
    } catch (error) {
      this.close(/** @type {Error} */ (error));
      return false;
    }
  }

  /**
   * 发起请求并等待响应。
   *
   * @param {string} method - 方法名。
   * @param {unknown} [params] - 参数。
   * @param {{ timeoutMs?: number }} [options] - 单次超时。
   * @returns {Promise<unknown>} 对端返回的 result。
   */
  request(method, params, options = {}) {
    if (this.closed) return Promise.reject(new Error('插件连接已关闭'));
    const id = this.nextId++;
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(idKey(id));
        reject(new RpcError(RPC_ERROR_CODES.INTERNAL, `请求超时：${method}`));
      }, timeoutMs);
      this.pending.set(idKey(id), { resolve, reject, timer });
      if (!this.#trySend({ jsonrpc: '2.0', id, method, params })) {
        clearTimeout(timer);
        this.pending.delete(idKey(id));
        reject(new Error('插件连接已关闭'));
      }
    });
  }

  /**
   * 发送单向通知（不等回包）。
   *
   * @param {string} method - 方法名。
   * @param {unknown} [params] - 参数。
   * @throws {Error} 连接已关闭或编码失败。
   */
  notify(method, params) {
    this.#trySend({ jsonrpc: '2.0', method, params });
  }

  /**
   * 主动关闭连接；pending 请求全部以错误结束。
   *
   * @param {Error} [error] - 关闭原因。
   */
  close(error) {
    if (this.closed) return;
    this.closed = true;
    const reason = error ?? new Error('插件连接已关闭');
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(reason);
    }
    this.pending.clear();
    if (!this.socket.destroyed) this.socket.destroy();
    this.onClose(error);
  }
}

/**
 * 判断 id 是否是合法 JSON-RPC id（字符串，或安全整数）。
 *
 * @param {unknown} id - 待检查值。
 * @returns {boolean} 是否合法。
 */
function isValidId(id) {
  if (typeof id === 'string') return id.length > 0;
  return typeof id === 'number' && Number.isSafeInteger(id);
}
