/**
 * e2e 129 假插件的 JS 后端（插件 v1 协议 Client 侧）。
 *
 * 宿主（`electron/plugins/host.ts`）是 UDS server，插件进程是 client：
 * 4 字节大端长度 + UTF-8 JSON（JSON-RPC 2.0），与 `electron/plugins/rpc.ts`
 * 的帧编码一致。宿主连上后第一条消息是 `plugin/initialize`（带 token），
 * 插件必须回 result 才进入 running。
 *
 * 支持的方法（e2e 129 断言用）：
 * - `plugin/initialize`：校验 token → `{ methods, capabilities }`
 * - `plugin/ping`：心跳
 * - `echo`：回 `{ echo: params.value }`（UI 按钮点击时调）
 * - `plugin/command.execute`：回 `{ ok: true, command }`
 * - `crash`：先回包再退出（验证崩溃退避 + 自动重启）
 */
import net from 'node:net';

/** 单帧上限（与宿主一致） */
const MAX_FRAME_BYTES = 4 * 1024 * 1024;

const socketPath = process.env.HOSHINEKO_PLUGIN_SOCKET;
const expectedToken = process.env.HOSHINEKO_PLUGIN_TOKEN;
if (!socketPath) {
  console.error('missing HOSHINEKO_PLUGIN_SOCKET');
  process.exit(2);
}

/**
 * 编码一帧：4 字节大端长度 + JSON 正文。
 * @param {unknown} value - 要发送的 JSON 值
 * @returns {Buffer} 可直接写入 socket 的字节
 */
function encodeFrame(value) {
  const body = Buffer.from(JSON.stringify(value), 'utf-8');
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length, 0);
  return Buffer.concat([head, body]);
}

const socket = net.createConnection(socketPath);
let buffer = Buffer.alloc(0);

/** 回一个 JSON-RPC result */
function replyOk(id, result) {
  if (id === undefined || id === null) return;
  socket.write(encodeFrame({ jsonrpc: '2.0', id, result }));
}

/** 回一个 JSON-RPC error */
function replyError(id, message) {
  if (id === undefined || id === null) return;
  socket.write(encodeFrame({ jsonrpc: '2.0', id, error: { code: -32601, message } }));
}

/**
 * 处理一条消息（请求回包 / 通知只处理 shutdown）。
 * @param {{id?: number|string, method?: string, params?: unknown}} message - 解码后的消息
 */
function handle(message) {
  const { id, method, params } = message ?? {};
  const p = (params ?? {});
  switch (method) {
  case 'plugin/initialize':
    if (expectedToken && p.token !== expectedToken) {
      replyError(id, 'token 不匹配');
      return;
    }
    replyOk(id, { methods: ['echo', 'crash', 'plugin/command.execute'], capabilities: [] });
    return;
  case 'plugin/ping':
    replyOk(id, null);
    return;
  case 'echo':
    replyOk(id, { echo: p.value ?? null });
    return;
  case 'plugin/command.execute':
    replyOk(id, { ok: true, command: p.command ?? null });
    return;
  case 'crash':
    replyOk(id, null);
    // 先让回包出栈再退出：宿主据此把状态置 crashed → 1s 后自动重启
    setTimeout(() => process.exit(1), 10);
    return;
  case 'plugin/shutdown':
    process.exit(0);
    return;
  default:
    replyError(id, `未知方法：${String(method)}`);
  }
}

socket.on('data', (chunk) => {
  buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
  while (buffer.length >= 4) {
    const length = buffer.readUInt32BE(0);
    if (length === 0 || length > MAX_FRAME_BYTES) {
      console.error(`非法帧长度 ${length}`);
      process.exit(3);
    }
    if (buffer.length < 4 + length) break;
    const payload = buffer.subarray(4, 4 + length).toString('utf-8');
    buffer = buffer.subarray(4 + length);
    try {
      handle(JSON.parse(payload));
    } catch (error) {
      console.error('消息处理失败', error);
    }
  }
});

socket.on('error', (error) => {
  console.error('socket error', error && error.message);
  process.exit(4);
});
