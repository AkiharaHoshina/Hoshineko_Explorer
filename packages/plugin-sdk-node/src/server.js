/**
 * 插件后端服务器：连接宿主 UDS、完成 token 握手、应答心跳、分派业务方法与 UI 直连。
 *
 * 覆盖 `contracts/methods.json` 的宿主 → 插件方法：
 * `plugin/initialize`、`plugin/activate`、`plugin/ping`、`plugin/shutdown`、
 * `event/fileChanged`（另加宿主实际会发的 `event/configChanged`）。
 *
 * 环境变量（宿主注入，不可假设插件自己设置）：
 * | 变量 | 含义 |
 * | --- | --- |
 * | `HOSHINEKO_PLUGIN_SOCKET` | 宿主监听的 UDS 路径（必填） |
 * | `HOSHINEKO_PLUGIN_TOKEN` | 握手 token，用于校验首帧 |
 * | `HOSHINEKO_PLUGIN_ID` | 插件 id，用于校验首帧 |
 * | `HOSHINEKO_PLUGIN_DATA_DIR` | 插件私有数据目录（宿主已创建） |
 * | `HOSHINEKO_PLUGIN_UI_SOCKET` | UI 直连 socket（可选，未设置则不监听） |
 * | `HOSHINEKO_PLUGIN_UI_TOKEN` | UI 直连 token（与上一项成对出现） |
 */
import fs from 'node:fs';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { PLUGIN_API_VERSION, PLUGIN_PROTOCOL_VERSION, SDK_VERSION } from './constants.js';
import { RPC_ERROR_CODES, RpcError, RpcPeer } from './rpc.js';

/**
 * @typedef {import('./rpc.js').RpcPeer} RpcPeerType
 *
 * 业务方法处理器：返回 JSON 值（`undefined` 会被转成 `null`）。
 * @typedef {(params: any, ctx: PluginContext) => unknown | Promise<unknown>} MethodHandler
 *
 * 文件变更事件（`event/fileChanged`）。
 * @typedef {{ path: string, filename: string | null, eventType?: string }} FileChangedEvent
 *
 * 配置变更（`event/configChanged`）。
 * @typedef {{ key?: string, value?: unknown, config: Record<string, unknown> }} ConfigChangedEvent
 *
 * 插件上下文：传给每个处理器，也是 `server.api`。
 * @typedef {Object} PluginContext
 * @property {string} pluginId - 插件 id（来自 manifest / 环境变量）。
 * @property {string | null} instanceId - 本次启动实例 id（握手后可用）。
 * @property {string} apiVersion - 宿主插件 API 版本（`1.0.0`）。
 * @property {string} locale - 宿主语言（握手注入）。
 * @property {string} dataDir - 插件私有数据目录。
 * @property {string[]} permissions - 插件声明的权限（manifest）。
 * @property {Record<string, unknown>} config - 握手时的配置快照（只读副本）。
 * @property {(message: string) => void} log - 写宿主日志（`host/log`）。
 * @property {(message: { title?: string, message: string }) => Promise<boolean>} notify - 宿主通知。
 * @property {(payload: object) => void} emit - 推送 `plugin/ui.message` 给插件 UI。
 * @property {(method: string, params?: unknown) => number} emitDirect - 推送直连 UI 事件，返回连接数。
 * @property {(path: string) => Promise<boolean>} watch - 监听目录（需 `fs.read`）。
 * @property {(path: string) => Promise<boolean>} unwatch - 取消监听。
 * @property {(key: string) => Promise<unknown>} getConfig - 读本插件配置。
 * @property {(key: string, value: unknown) => Promise<boolean>} setConfig - 写本插件配置。
 *
 * 服务器选项。
 * @typedef {Object} ServerOptions
 * @property {Record<string, MethodHandler>} [methods] - 业务方法（UI 经宿主 RPC 调用）。
 * @property {Record<string, MethodHandler>} [uiMethods] - UI 直连方法（键不带 `ui/` 前缀）。
 * @property {(ctx: PluginContext) => unknown} [onActivate] - 收到 `plugin/activate` 后调用。
 * @property {(event: FileChangedEvent, ctx: PluginContext) => void} [onFileChanged] - 文件变更。
 * @property {(event: ConfigChangedEvent, ctx: PluginContext) => void} [onConfigChanged] - 配置变更。
 * @property {() => unknown} [onShutdown] - 收到 `plugin/shutdown` 或信号时调用。
 * @property {boolean} [exitOnShutdown] - shutdown 后退出进程（默认 true）。
 * @property {boolean} [exitOnHostClose] - 宿主连接断开后退出进程（默认 true）。
 * @property {number} [requestTimeoutMs] - 请求宿主默认超时（默认 5000）。
 * @property {number} [shutdownTimeoutMs] - `onShutdown` 最长等待（默认 2000；超时后仍清理退出）。
 * @property {number} [uiAuthTimeoutMs] - UI 直连未认证连接的期限（默认 10000）。
 * @property {(message: string) => void} [logger] - SDK 自身日志（默认写 stderr）。
 * @property {NodeJS.ProcessEnv} [env] - 环境变量覆盖（测试用）。
 * @property {string} [socketPath] - 覆盖 `HOSHINEKO_PLUGIN_SOCKET`。
 * @property {string} [uiSocketPath] - 覆盖 `HOSHINEKO_PLUGIN_UI_SOCKET`。
 * @property {string} [token] - 覆盖 `HOSHINEKO_PLUGIN_TOKEN`。
 * @property {string} [uiToken] - 覆盖 `HOSHINEKO_PLUGIN_UI_TOKEN`。
 * @property {string} [pluginId] - 覆盖 `HOSHINEKO_PLUGIN_ID`。
 * @property {string} [dataDir] - 覆盖 `HOSHINEKO_PLUGIN_DATA_DIR`。
 */

/**
 * 创建插件后端服务器（尚未连接宿主；调用 `start()` 才开始）。
 *
 * @param {ServerOptions} [options] - 方法表与生命周期回调。
 * @returns {{
 *   start: () => Promise<PluginContext>,
 *   shutdown: (reason?: string) => Promise<void>,
 *   api: PluginContext,
 *   ready: Promise<PluginContext>,
 *   closed: Promise<void>,
 *   readonly connected: boolean,
 *   readonly pluginId: string,
 *   socketPath: string,
 *   uiSocketPath: string,
 * }} 服务器句柄。
 */
export function createServer(options = {}) {
  const env = options.env ?? process.env;
  const methods = options.methods ?? {};
  const uiMethods = options.uiMethods ?? {};
  const pluginId = options.pluginId ?? env.HOSHINEKO_PLUGIN_ID ?? '';
  const hostToken = options.token ?? env.HOSHINEKO_PLUGIN_TOKEN ?? '';
  const socketPath = options.socketPath ?? env.HOSHINEKO_PLUGIN_SOCKET ?? '';
  const uiSocketPath = options.uiSocketPath ?? env.HOSHINEKO_PLUGIN_UI_SOCKET ?? '';
  const uiToken = options.uiToken ?? env.HOSHINEKO_PLUGIN_UI_TOKEN ?? '';
  const dataDir = options.dataDir ?? env.HOSHINEKO_PLUGIN_DATA_DIR ?? process.cwd();
  const exitOnShutdown = options.exitOnShutdown ?? true;
  const exitOnHostClose = options.exitOnHostClose ?? true;
  const requestTimeoutMs = options.requestTimeoutMs ?? 5000;
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? 2000;
  const uiAuthTimeoutMs = options.uiAuthTimeoutMs ?? 10_000;
  const logger = options.logger ?? ((message) => console.error(`[plugin-sdk] ${message}`));

  /** @type {RpcPeerType | null} 与宿主的连接 */
  let peer = null;
  /** @type {import('node:net').Server | null} UI 直连监听 */
  let uiServer = null;
  /** @type {Set<RpcPeerType>} 所有 UI 直连客户端（含未认证） */
  const uiClients = new Set();
  /** @type {Set<RpcPeerType>} 已认证的 UI 直连客户端（广播只发这里） */
  const authedPeers = new Set();
  /** @type {null | { instanceId: string, apiVersion: string }} 握手结果 */
  let handshake = null;
  /** @type {string} 宿主语言 */
  let locale = 'en';
  /** @type {Record<string, unknown>} 配置快照 */
  let configSnapshot = {};
  /** @type {string[]} 插件权限 */
  let permissions = [];
  let activated = false;
  let stopping = false;

  const ready = deferred();
  const closed = deferred();
  let started = false;
  /** @type {Promise<PluginContext> | null} */
  let startPromise = null;

  /**
   * 记录 SDK 内部错误；不吞掉，也不打断主流程。
   *
   * @param {unknown} error - 异常。
   * @param {string} where - 出错位置。
   */
  function report(error, where) {
    const message = error instanceof Error ? error.message : String(error);
    logger(`${where}：${message}`);
  }

  /**
   * 确保已连接宿主。
   *
   * @returns {RpcPeerType} 连接。
   * @throws {RpcError} 未连接。
   */
  function requirePeer() {
    if (!peer || peer.closed) throw new RpcError(RPC_ERROR_CODES.AUTH, '尚未连接宿主');
    return peer;
  }

  /**
   * 写宿主日志（`host/log`）；未连接时退回 logger。
   *
   * @param {string} message - 日志内容。
   */
  function log(message) {
    const text = String(message);
    if (!peer || peer.closed) {
      logger(text);
      return;
    }
    void peer.request('host/log', { message: text }).catch(() => { /* 日志失败不影响业务 */ });
  }

  /**
   * 请求宿主；失败原样抛出（含 code/data）。
   *
   * @param {string} method - 宿主方法名。
   * @param {unknown} params - 参数。
   * @returns {Promise<unknown>} 宿主 result。
   */
  async function callHost(method, params) {
    return requirePeer().request(method, params);
  }

  /** @type {PluginContext} */
  const api = {
    get pluginId() { return pluginId; },
    get instanceId() { return handshake?.instanceId ?? null; },
    get apiVersion() { return handshake?.apiVersion ?? PLUGIN_API_VERSION; },
    get locale() { return locale; },
    get dataDir() { return dataDir; },
    get permissions() { return [...permissions]; },
    get config() { return { ...configSnapshot }; },
    log,
    async notify(message) {
      const payload = {
        ...(message?.title ? { title: String(message.title) } : {}),
        message: String(message?.message ?? ''),
      };
      return Boolean(await callHost('host/notification.show', payload));
    },
    emit(payload) {
      requirePeer().notify('plugin/ui.message', payload);
    },
    emitDirect(method, params) {
      let sent = 0;
      for (const client of [...authedPeers]) {
        if (client.closed) {
          authedPeers.delete(client);
          continue;
        }
        try {
          client.notify(method, params);
          sent += 1;
        } catch (error) {
          report(error, 'emitDirect');
        }
      }
      return sent;
    },
    async watch(path) {
      return Boolean(await callHost('host/fs.watch', { path }));
    },
    async unwatch(path) {
      return Boolean(await callHost('host/fs.unwatch', { path }));
    },
    getConfig(key) {
      return callHost('host/config.get', { key });
    },
    setConfig(key, value) {
      return callHost('host/config.set', { key, value }).then(() => true);
    },
  };

  /**
   * 完成 `plugin/initialize`：校验 token / 插件 id / 协议版本。
   *
   * @param {unknown} params - 宿主发来的首帧参数。
   * @returns {{ methods: string[], protocolVersion: number, apiVersion: string, sdkVersion: string }} 握手响应。
   */
  function handleInitialize(params) {
    if (handshake) throw new RpcError(RPC_ERROR_CODES.AUTH, '重复初始化');
    if (!params || typeof params !== 'object') throw new RpcError(RPC_ERROR_CODES.AUTH, '初始化参数缺失');
    const p = /** @type {Record<string, unknown>} */ (params);
    if (hostToken && p.token !== hostToken) throw new RpcError(RPC_ERROR_CODES.AUTH, 'token 无效');
    if (pluginId && typeof p.pluginId === 'string' && p.pluginId !== pluginId) {
      throw new RpcError(RPC_ERROR_CODES.AUTH, `插件 id 不一致：${p.pluginId}`);
    }
    const protocolVersion = Number(p.protocolVersion);
    if (protocolVersion !== PLUGIN_PROTOCOL_VERSION) {
      throw new RpcError(
        RPC_ERROR_CODES.AUTH,
        `协议版本不兼容：宿主 ${String(p.protocolVersion)}，SDK ${PLUGIN_PROTOCOL_VERSION}`,
      );
    }
    handshake = {
      instanceId: typeof p.instanceId === 'string' ? p.instanceId : '',
      apiVersion: typeof p.apiVersion === 'string' ? p.apiVersion : PLUGIN_API_VERSION,
    };
    locale = typeof p.locale === 'string' && p.locale ? p.locale : 'en';
    configSnapshot = isPlainObject(p.config) ? { ...p.config } : {};
    permissions = Array.isArray(p.permissions) ? p.permissions.filter((item) => typeof item === 'string') : [];
    ready.resolve(api);
    return {
      methods: Object.keys(methods),
      protocolVersion: PLUGIN_PROTOCOL_VERSION,
      apiVersion: PLUGIN_API_VERSION,
      sdkVersion: SDK_VERSION,
    };
  }

  /** 执行 `onActivate`（只跑一次）。 */
  function runActivate() {
    if (activated) return;
    activated = true;
    Promise.resolve()
      .then(() => options.onActivate?.(api))
      .catch((error) => report(error, 'onActivate'));
  }

  /**
   * 分派宿主消息：生命周期方法优先，其余交给业务方法表。
   *
   * @param {string} method - 方法名。
   * @param {unknown} params - 参数。
   * @returns {Promise<unknown>} 结果。
   */
  async function handleHostMessage(method, params) {
    if (method === 'plugin/initialize') return handleInitialize(params);
    if (!handshake) throw new RpcError(RPC_ERROR_CODES.AUTH, '未完成握手');
    switch (method) {
    case 'plugin/ping':
      return 'pong';
    case 'plugin/activate':
      runActivate();
      return null;
    case 'plugin/shutdown':
      void shutdown('host-shutdown');
      return null;
    case 'event/fileChanged': {
      const p = /** @type {Record<string, unknown>} */ (isPlainObject(params) ? params : {});
      const event = {
        path: typeof p.path === 'string' ? p.path : '',
        filename: typeof p.filename === 'string' ? p.filename : null,
        ...(typeof p.eventType === 'string' ? { eventType: p.eventType } : {}),
      };
      try {
        await options.onFileChanged?.(event, api);
      } catch (error) {
        report(error, 'onFileChanged');
      }
      return null;
    }
    case 'event/configChanged': {
      const p = /** @type {Record<string, unknown>} */ (isPlainObject(params) ? params : {});
      if (isPlainObject(p.config)) configSnapshot = { ...p.config };
      else if (typeof p.key === 'string') configSnapshot = { ...configSnapshot, [p.key]: p.value };
      try {
        await options.onConfigChanged?.({
          ...(typeof p.key === 'string' ? { key: p.key, value: p.value } : {}),
          config: { ...configSnapshot },
        }, api);
      } catch (error) {
        report(error, 'onConfigChanged');
      }
      return null;
    }
    default: {
      const handler = methods[method];
      if (typeof handler !== 'function') throw new RpcError(RPC_ERROR_CODES.METHOD_NOT_FOUND, `未知方法：${method}`);
      const result = await handler(params, api);
      return result === undefined ? null : result;
    }
    }
  }

  /**
   * 处理 UI 直连请求（首帧 `ui/initialize` 校验 token）。
   *
   * @param {{ authed: boolean }} state - 当前连接状态（由调用方闭包维护）。
   * @param {string} method - 方法名。
   * @param {unknown} params - 参数。
   * @returns {Promise<unknown>} 结果。
   */
  async function handleUiMessage(state, method, params) {
    if (method === 'ui/initialize') {
      const token = isPlainObject(params) ? params.token : undefined;
      if (token !== uiToken) throw new RpcError(RPC_ERROR_CODES.AUTH, 'token 无效');
      state.authed = true;
      return { ok: true, pluginId };
    }
    if (!state.authed) throw new RpcError(RPC_ERROR_CODES.AUTH, '未认证');
    const name = method.startsWith('ui/') ? method.slice(3) : method;
    const handler = uiMethods[name];
    if (typeof handler !== 'function') throw new RpcError(RPC_ERROR_CODES.METHOD_NOT_FOUND, `未知方法：${method}`);
    const result = await handler(params, api);
    return result === undefined ? null : result;
  }

  /** 启动 UI 直连监听（未设置 socket 时跳过）。 */
  function startUiServer() {
    if (!uiSocketPath || !uiToken) return;
    uiServer = net.createServer((socket) => {
      const state = { authed: false };
      const client = new RpcPeer(
        socket,
        async (method, params) => {
          const result = await handleUiMessage(state, method, params);
          if (method === 'ui/initialize' && state.authed) authedPeers.add(client);
          return result;
        },
        {
          defaultTimeoutMs: requestTimeoutMs,
          onError: (error) => logger(`UI 直连：${error.message}`),
        },
      );
      uiClients.add(client);
      // 未认证连接不参与广播，且必须有期限（避免空连接长期占用）
      const authTimer = setTimeout(() => {
        if (!state.authed) client.close(new Error('UI 直连认证超时'));
      }, uiAuthTimeoutMs);
      authTimer.unref?.();
      socket.on('close', () => {
        clearTimeout(authTimer);
        authedPeers.delete(client);
        uiClients.delete(client);
      });
    });
    uiServer.on('error', (error) => logger(`UI 直连监听失败：${error.message}`));
    uiServer.listen(uiSocketPath);
  }

  /** 关闭 UI 直连监听与客户端，删除 socket 文件。 */
  function closeUiServer() {
    for (const client of [...uiClients]) client.close();
    uiClients.clear();
    authedPeers.clear();
    if (!uiServer) return;
    const server = uiServer;
    uiServer = null;
    try {
      server.close();
    } catch { /* 已关闭 */ }
    try {
      fs.rmSync(uiSocketPath, { force: true });
    } catch { /* 忽略 */ }
  }

  /**
   * 优雅停机；重复调用无副作用。
   *
   * @param {string} reason - 停机原因（只用于日志）。
   * @returns {Promise<void>} 完成。
   */
  async function shutdown(reason = 'manual', shutdownOptions = {}) {
    if (stopping) return closed.promise;
    stopping = true;
    const shouldExit = shutdownOptions.exit ?? exitOnShutdown;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        logger(`onShutdown 超时（${shutdownTimeoutMs}ms），继续清理`);
        resolve(undefined);
      }, shutdownTimeoutMs);
      timer.unref?.();
    });
    try {
      await Promise.race([
        Promise.resolve().then(() => options.onShutdown?.()),
        timeout,
      ]);
    } catch (error) {
      report(error, 'onShutdown');
    } finally {
      clearTimeout(timer);
    }
    closeUiServer();
    peer?.close(new Error(`插件已停止（${reason}）`));
    peer = null;
    ready.reject(new Error(`插件已停止（${reason}）`));
    closed.resolve();
    if (shouldExit) setImmediate(() => process.exit(0));
    return closed.promise;
  }

  /** 宿主连接断开的处理（与通知/信号共用同一条有界停机路径）。 */
  function handlePeerClose() {
    peer = null;
    if (stopping) return;
    ready.reject(new Error('宿主连接已关闭'));
    void shutdown('host-close', { exit: exitOnHostClose });
  }

  /** 注册信号处理（只在启动成功后）。 */
  function installSignalHandlers() {
    if (!exitOnShutdown) return;
    const stop = () => { void shutdown('signal'); };
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  }

  /**
   * 连接宿主并完成握手。
   *
   * @returns {Promise<PluginContext>} 握手完成后的上下文。
   */
  async function start() {
    if (startPromise) return startPromise;
    started = true;
    startPromise = (async () => {
      try {
        if (!socketPath) throw new Error('缺少 HOSHINEKO_PLUGIN_SOCKET：后端必须由宿主启动');
        if (!hostToken) logger('未提供 HOSHINEKO_PLUGIN_TOKEN，跳过 token 校验（仅限本地调试）');
        startUiServer();
        const socket = await connectWithRetry(
          socketPath,
          options.connectRetries ?? 20,
          options.connectRetryDelayMs ?? 50,
          () => stopping,
        );
        if (stopping) {
          socket.destroy();
          throw new Error('服务器已停止');
        }
        peer = new RpcPeer(socket, handleHostMessage, {
          defaultTimeoutMs: requestTimeoutMs,
          onError: (error) => logger(`RPC：${error.message}`),
          onClose: handlePeerClose,
        });
        installSignalHandlers();
        return await ready.promise;
      } catch (error) {
        closeUiServer();
        ready.reject(error instanceof Error ? error : new Error(String(error)));
        closed.resolve();
        throw error;
      }
    })();
    return startPromise;
  }

  return {
    start,
    shutdown,
    api,
    ready: ready.promise,
    closed: closed.promise,
    get connected() { return Boolean(peer && !peer.closed); },
    get pluginId() { return pluginId; },
    socketPath,
    uiSocketPath,
  };
}

/**
 * 创建可手动 resolve/reject 的 Promise。
 *
 * @template T
 * @returns {{ promise: Promise<T>, resolve: (value: T) => void, reject: (error: Error) => void }} 控制器。
 */
function deferred() {
  /** @type {(value: any) => void} */
  let resolve = () => {};
  /** @type {(error: Error) => void} */
  let reject = () => {};
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // 未 await 的 rejection（宿主断开）不应触发 unhandledRejection
  promise.catch(() => {});
  return { promise, resolve, reject };
}

/**
 * 判断是否为普通对象（排除 null 与数组）。
 *
 * @param {unknown} value - 待检查值。
 * @returns {value is Record<string, any>} 是否普通对象。
 */
function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 连接 UDS，失败时按固定间隔重试。
 *
 * @param {string} path - socket 路径。
 * @param {number} attempts - 最大尝试次数。
 * @param {number} delayMs - 重试间隔。
 * @returns {Promise<import('node:net').Socket>} 已连接的 socket。
 */
async function connectWithRetry(path, attempts, delayMs, shouldStop = () => false) {
  /** @type {unknown} */
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (shouldStop()) break;
    try {
      return await connectOnce(path);
    } catch (error) {
      lastError = error;
      await delay(delayMs);
    }
  }
  const reason = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`无法连接宿主：${path}（${reason}）`);
}

/**
 * 连接一次 UDS。
 *
 * @param {string} path - socket 路径。
 * @returns {Promise<import('node:net').Socket>} 已连接的 socket。
 */
function connectOnce(path) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(path);
    const onError = (error) => {
      socket.destroy();
      reject(error);
    };
    socket.once('error', onError);
    socket.once('connect', () => {
      socket.off('error', onError);
      resolve(socket);
    });
  });
}
