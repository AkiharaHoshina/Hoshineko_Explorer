/**
 * 测试工具：不启动 Electron 的假宿主（fake host）。
 *
 * 按宿主真实行为驱动插件后端：创建 UDS、注入环境变量、token 握手、
 * `plugin/activate`、RPC、心跳（可选）、`host/fs.watch` → `event/fileChanged`、
 * UI 直连（含错误 token 拒绝）与 `plugin/shutdown`。
 *
 * 用法：
 * ```js
 * import { createTestHost } from '@hoshineko/plugin-sdk-node/testing';
 *
 * const host = await createTestHost({ entry: 'backend/index.mjs', pluginId: 'dev.example' });
 * await host.waitForEvent((payload) => payload.type === 'ready');
 * console.log(await host.request('echo', { value: 1 }));
 * await host.stop();
 * ```
 *
 * 注意：假宿主只证明「协议能跑通」，不等于宿主兼容认证；真实宿主回归仍要跑 e2e。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PLUGIN_API_VERSION, PLUGIN_PROTOCOL_VERSION } from './constants.js';
import { RPC_ERROR_CODES, RpcError, RpcPeer } from './rpc.js';

/**
 * @typedef {import('./server.js').FileChangedEvent} FileChangedEvent
 *
 * 假宿主返回的 UI 直连客户端。
 * @typedef {Object} TestUiClient
 * @property {(method: string, params?: unknown) => Promise<unknown>} request - 发起请求。
 * @property {(method: string, params?: unknown) => void} notify - 发送通知。
 * @property {(listener: (method: string, params: unknown) => void) => void} onEvent - 订阅推送。
 * @property {() => void} close - 断开连接。
 *
 * 假宿主接口。
 * @typedef {Object} TestHost
 * @property {Promise<{ methods: string[], [key: string]: unknown }>} ready - 握手结果。
 * @property {Promise<{ code: number | null, signal: string | null }>} exited - 后端退出结果。
 * @property {string} dataDir - 临时数据目录（可直接读写触发 watch）。
 * @property {string} uiSocketPath - UI 直连 socket 路径（测试认证/广播用）。
 * @property {string} pluginId - 插件 id。
 * @property {unknown[]} events - 收到的 `plugin/ui.message` 载荷。
 * @property {string[]} logs - 收到的 `host/log` 消息。
 * @property {Array<{ title?: string, message: string }>} notifications - `host/notification.show` 记录。
 * @property {Record<string, unknown>} config - 假宿主的配置存储（短键）。
 * @property {(method: string, params?: unknown, options?: { timeoutMs?: number }) => Promise<unknown>} request - 调用插件方法。
 * @property {(method: string, params?: unknown) => void} notify - 向插件发通知。
 * @property {(predicate: (payload: any) => boolean, options?: { timeoutMs?: number }) => Promise<any>} waitForEvent - 等待 UI 消息。
 * @property {(options?: { token?: string, timeoutMs?: number }) => Promise<TestUiClient>} connectUi - 连接 UI 直连 socket。
 * @property {(options?: { timeoutMs?: number }) => Promise<{ code: number | null, signal: string | null }>} stop - 发 shutdown 并等待退出。
 * @property {(options?: { timeoutMs?: number }) => Promise<{ code: number | null, signal: string | null }>} dropConnection - 只断开 UDS（模拟宿主崩溃），等待后端退出。
 * @property {() => void} kill - 强制结束并清理。
 */

/**
 * 启动假宿主并 spawn 一个插件后端。
 *
 * @param {{
 *   entry: string,
 *   cwd?: string,
 *   pluginId: string,
 *   config?: Record<string, unknown>,
 *   permissions?: string[],
 *   locale?: string,
 *   env?: NodeJS.ProcessEnv,
 *   heartbeatMs?: number,
 *   timeoutMs?: number,
 * }} options - 入口路径、工作目录与握手表。
 * @returns {Promise<TestHost>} 假宿主句柄。
 */
export async function createTestHost(options) {
  const cwd = options.cwd ?? process.cwd();
  const pluginId = options.pluginId;
  const timeoutMs = options.timeoutMs ?? 5000;
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-plugin-test-'));
  const socketPath = path.join(tempRoot, 'host.sock');
  const uiSocketPath = path.join(tempRoot, 'ui.sock');
  const dataDir = path.join(tempRoot, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const token = `host-${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
  const uiToken = `ui-${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
  /** @type {Record<string, unknown>} */
  const config = { ...(options.config ?? {}) };
  /** @type {unknown[]} */
  const events = [];
  /** @type {string[]} */
  const logs = [];
  /** @type {Array<{ title?: string, message: string }>} */
  const notifications = [];
  /** @type {Map<string, fs.FSWatcher>} */
  const watchers = new Map();
  /** @type {Array<{ predicate: (payload: any) => boolean, resolve: (payload: any) => void }>} */
  const eventWaiters = [];

  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });

  const child = spawn(process.execPath, [path.resolve(cwd, options.entry)], {
    cwd,
    env: {
      ...process.env,
      ...options.env,
      HOSHINEKO_PLUGIN_SOCKET: socketPath,
      HOSHINEKO_PLUGIN_TOKEN: token,
      HOSHINEKO_PLUGIN_ID: pluginId,
      HOSHINEKO_PLUGIN_DATA_DIR: dataDir,
      HOSHINEKO_PLUGIN_UI_SOCKET: uiSocketPath,
      HOSHINEKO_PLUGIN_UI_TOKEN: uiToken,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  /** @type {string} */
  let stderr = '';
  child.stdout?.on('data', (chunk) => { stderr += chunk.toString('utf-8'); });
  child.stderr?.on('data', (chunk) => { stderr += chunk.toString('utf-8'); });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));

  /** 连接前崩溃/超时必须立刻失败，不能永久等待（否则测试挂死）。 */
  const connection = new Promise((resolve, reject) => {
    let settled = false;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    timer = setTimeout(() => {
      finish(reject, new Error(`后端在 ${timeoutMs}ms 内未连接宿主`));
    }, timeoutMs);
    timer.unref?.();
    server.once('connection', (value) => finish(resolve, value));
    child.once('exit', (code, signal) => {
      finish(reject, new Error(`后端在连接前退出（code=${code ?? '-'}, signal=${signal ?? '-'}）`));
    });
    child.once('error', (error) => finish(reject, error));
  });

  /** @type {import('node:net').Socket} */
  let socket;
  try {
    socket = await connection;
  } catch (error) {
    try { child.kill('SIGKILL'); } catch { /* 忽略 */ }
    try {
      server.closeAllConnections?.();
      server.close();
    } catch { /* 忽略 */ }
    fs.rmSync(tempRoot, { recursive: true, force: true });
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message}\n--- 后端输出 ---\n${stderr}`);
  }
  const peer = new RpcPeer(socket, async (method, params) => {
    const p = /** @type {Record<string, any>} */ (params && typeof params === 'object' ? params : {});
    switch (method) {
    case 'host/log':
      logs.push(String(p.message ?? ''));
      return null;
    case 'host/config.get': {
      const key = String(p.key ?? '');
      return key in config ? config[key] : null;
    }
    case 'host/config.set': {
      const key = String(p.key ?? '');
      if (!key || key.includes('..')) throw new RpcError(RPC_ERROR_CODES.AUTH, '非法键');
      config[key] = p.value;
      peer.notify('event/configChanged', { key, value: p.value });
      return true;
    }
    case 'host/notification.show':
      notifications.push({
        ...(typeof p.title === 'string' ? { title: p.title } : {}),
        message: String(p.message ?? ''),
      });
      return true;
    case 'host/fs.watch': {
      const target = fs.realpathSync(String(p.path ?? ''));
      if (watchers.has(target)) return true;
      const watcher = fs.watch(target, { persistent: false }, (eventType, filename) => {
        peer.notify('event/fileChanged', {
          path: target,
          filename: filename ? String(filename) : null,
          eventType,
        });
      });
      watcher.on('error', () => watchers.delete(target));
      watchers.set(target, watcher);
      return true;
    }
    case 'host/fs.unwatch': {
      const target = fs.realpathSync(String(p.path ?? ''));
      watchers.get(target)?.close();
      watchers.delete(target);
      return true;
    }
    case 'plugin/ui.message':
      events.push(params);
      for (const waiter of [...eventWaiters]) {
        if (!waiter.predicate(params)) continue;
        eventWaiters.splice(eventWaiters.indexOf(waiter), 1);
        waiter.resolve(params);
      }
      return null;
    default:
      throw new RpcError(RPC_ERROR_CODES.METHOD_NOT_FOUND, `宿主方法不存在：${method}`);
    }
  }, { defaultTimeoutMs: timeoutMs });

  /** 握手（宿主先说话）。 */
  const ready = peer.request('plugin/initialize', {
    protocolVersion: PLUGIN_PROTOCOL_VERSION,
    apiVersion: PLUGIN_API_VERSION,
    token,
    pluginId,
    instanceId: `test-${Date.now().toString(16)}`,
    locale: options.locale ?? 'zh-CN',
    config,
    permissions: options.permissions ?? [],
  }, { timeoutMs }).then((result) => {
    peer.notify('plugin/activate');
    return /** @type {{ methods: string[] }} */ (result);
  });

  /** @type {ReturnType<typeof setInterval> | null} 可选心跳 */
  let heartbeat = null;
  if (options.heartbeatMs && options.heartbeatMs > 0) {
    heartbeat = setInterval(() => {
      void peer.request('plugin/ping', undefined, { timeoutMs }).catch(() => { /* 由退出流程处理 */ });
    }, options.heartbeatMs);
  }

  let cleaned = false;

  /**
   * 清理 socket / watcher / 临时目录；不等待子进程。
   */
  function cleanup() {
    if (cleaned) return;
    cleaned = true;
    if (heartbeat) clearInterval(heartbeat);
    for (const watcher of watchers.values()) {
      try { watcher.close(); } catch { /* 忽略 */ }
    }
    watchers.clear();
    peer.close();
    try {
      server.closeAllConnections?.();
      server.close();
    } catch { /* 忽略 */ }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }

  return {
    ready,
    exited,
    dataDir,
    pluginId,
    uiSocketPath,
    events,
    logs,
    notifications,
    config,
    request(method, params, requestOptions = {}) {
      return peer.request(method, params, { timeoutMs: requestOptions.timeoutMs ?? timeoutMs });
    },
    notify(method, params) {
      peer.notify(method, params);
    },
    waitForEvent(predicate, waitOptions = {}) {
      const hit = events.find(predicate);
      if (hit !== undefined) return Promise.resolve(hit);
      const waitMs = waitOptions.timeoutMs ?? timeoutMs;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const index = eventWaiters.findIndex((waiter) => waiter.resolve === onResolve);
          if (index >= 0) eventWaiters.splice(index, 1);
          reject(new Error(`等待事件超时：${waitMs}ms；已收到 ${JSON.stringify(events)}`));
        }, waitMs);
        const onResolve = (payload) => {
          clearTimeout(timer);
          resolve(payload);
        };
        eventWaiters.push({ predicate, resolve: onResolve });
      });
    },
    async connectUi(uiOptions = {}) {
      return connectUi(uiSocketPath, uiOptions.token ?? uiToken, uiOptions.timeoutMs ?? timeoutMs);
    },
    async dropConnection(dropOptions = {}) {
      if (cleaned) return { code: null, signal: null };
      try {
        peer.close(new Error('test disconnect'));
      } catch { /* 已断开 */ }
      const waitMs = dropOptions.timeoutMs ?? 3000;
      const result = await Promise.race([exited, delay(waitMs).then(() => null)]);
      const exit = result ?? { code: null, signal: 'TIMEOUT' };
      if (!result) child.kill('SIGKILL');
      cleanup();
      return exit;
    },
    async stop(stopOptions = {}) {
      if (!cleaned) {
        try {
          peer.notify('plugin/shutdown');
        } catch { /* 已断开 */ }
      }
      const waitMs = stopOptions.timeoutMs ?? 3000;
      const result = await Promise.race([exited, delay(waitMs).then(() => null)]);
      const exit = result ?? { code: null, signal: 'TIMEOUT' };
      if (!result) {
        child.kill('SIGKILL');
        await exited;
      }
      cleanup();
      child.removeAllListeners();
      return exit;
    },
    kill() {
      try { child.kill('SIGKILL'); } catch { /* 忽略 */ }
      cleanup();
    },
    /** 子进程 stderr/stdout 汇总（断言失败时打印）。 */
    get output() { return stderr; },
  };
}

/**
 * 连接 UI 直连 socket。
 *
 * @param {string} socketPath - 插件监听的 UDS 路径。
 * @param {string} token - UI token。
 * @param {number} timeoutMs - 连接与单次请求超时。
 * @returns {Promise<TestUiClient>} 客户端。
 */
async function connectUi(socketPath, token, timeoutMs) {
  /** @type {import('node:net').Socket | null} */
  let socket = null;
  /** @type {unknown} */
  let lastError;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      socket = await new Promise((resolve, reject) => {
        const candidate = net.connect(socketPath);
        const fail = (error) => {
          candidate.destroy();
          reject(error);
        };
        candidate.once('error', fail);
        candidate.once('connect', () => {
          candidate.off('error', fail);
          resolve(candidate);
        });
      });
      break;
    } catch (error) {
      lastError = error;
      await delay(50);
    }
  }
  if (!socket) {
    throw new Error(`无法连接 UI 直连 socket：${socketPath}（${lastError instanceof Error ? lastError.message : String(lastError)}）`);
  }
  /** @type {Set<(method: string, params: unknown) => void>} */
  const listeners = new Set();
  const peer = new RpcPeer(socket, async (method, params) => {
    for (const listener of listeners) listener(method, params);
    return null;
  }, { defaultTimeoutMs: timeoutMs });

  // 首帧认证；失败时关闭连接后抛出
  try {
    await peer.request('ui/initialize', { token, pluginId: '' }, { timeoutMs });
  } catch (error) {
    peer.close();
    throw error;
  }

  return {
    request(method, params) {
      return peer.request(method, params, { timeoutMs });
    },
    notify(method, params) {
      peer.notify(method, params);
    },
    onEvent(listener) {
      listeners.add(listener);
    },
    close() {
      peer.close();
    },
  };
}
