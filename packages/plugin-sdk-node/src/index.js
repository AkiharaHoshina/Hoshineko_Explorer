/**
 * HoshinekoFM 插件 SDK（Node）：后端 transport、握手、心跳、宿主调用与 UI 直连。
 *
 * 用法：
 * ```js
 * import { createServer } from '@hoshineko/plugin-sdk-node';
 *
 * const server = createServer({
 *   methods: {
 *     echo: (params) => ({ echo: params?.value ?? null }),
 *   },
 *   async onActivate(ctx) {
 *     ctx.log(`已激活（locale=${ctx.locale}）`);
 *   },
 * });
 * server.start();
 * ```
 *
 * 协议来源：`contracts/protocol.json`、`contracts/methods.json`；
 * 宿主实现见 `electron/plugins/host.ts` 与 `electron/plugins/rpc.ts`。
 *
 * @module @hoshineko/plugin-sdk-node
 */
export { createServer } from './server.js';
export { RpcError, RpcPeer } from './rpc.js';
export { encodeFrame, FrameDecoder, MAX_FRAME_BYTES } from './framing.js';
export { PLUGIN_API_VERSION, PLUGIN_PROTOCOL_VERSION, SDK_VERSION } from './constants.js';
