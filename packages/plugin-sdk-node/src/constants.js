/**
 * SDK 与契约共享的版本常量。
 *
 * 这些值必须与 `contracts/methods.json` 的 `protocolVersion`、宿主
 * `electron/plugins/host.ts` 的 `PLUGIN_API_VERSION` 保持一致；
 * `test/contract.test.mjs` 会读取契约文件做漂移检查。
 */

/** 线协议版本；只有帧/握手不兼容时才提升。 */
export const PLUGIN_PROTOCOL_VERSION = 1;

/** 当前宿主实现的插件 API 版本（与宿主 `PLUGIN_API_VERSION` 相同）。 */
export const PLUGIN_API_VERSION = '1.0.0';

/** SDK 自身版本（诊断用，随 npm 包版本走）。 */
export const SDK_VERSION = '0.1.0';
