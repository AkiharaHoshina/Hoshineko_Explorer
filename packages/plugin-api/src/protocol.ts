/**
 * 插件 wire 协议类型（P0-A）。
 *
 * 数据模型见 `contracts/protocol.json`，方法表见 `contracts/methods.json`。
 * 帧格式：4 字节无符号大端长度 + UTF-8 JSON（JSON-RPC 2.0 子集）。
 */

/** 线协议版本；只有帧/握手不兼容时才提升。 */
export const PLUGIN_PROTOCOL_VERSION = 1;

/** 当前宿主实现的插件 API 版本。 */
export const PLUGIN_API_VERSION = '1.0.0';

/** 跨边界唯一允许的 JSON 值；不接受 undefined / Date / Map / BigInt。 */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** 稳定错误对象；`message` 只用于展示，不得作为程序判断依据。 */
export interface RpcError {
  /** 错误码：-32601 未知方法、-32603 内部错误、-32000 认证/权限。 */
  code: number;
  /** 人类可读描述。 */
  message: string;
  /** 可选结构化细节（必须是 JSON 值）。 */
  data?: Json;
}

/** 宿主 → 插件的首帧参数（`plugin/initialize`）。 */
export interface InitializeParams {
  /** 线协议整数。 */
  protocolVersion: number;
  /** 宿主实现的插件 API 版本。 */
  apiVersion: string;
  /** 握手 token；插件应校验与 `HOSHINEKO_PLUGIN_TOKEN` 一致。 */
  token: string;
  /** 插件 id。 */
  pluginId: string;
  /** 本次启动实例 id；重连/重订阅用它区分旧连接。 */
  instanceId: string;
  /** 宿主语言。 */
  locale: string;
  /** 插件配置快照（键为 `plugins.<id>.<setting>` 的设置项）。 */
  config: Record<string, Json>;
  /** 插件声明的权限。 */
  permissions: string[];
}

/** 插件对 `plugin/initialize` 的响应。 */
export interface InitializeResult {
  /** 插件暴露给 UI 的方法名；仅作能力发现，不是白名单。 */
  methods: string[];
}

/** `event/fileChanged` 参数（`host/fs.watch` 命中的变更）。 */
export interface FileChangedEvent {
  /** 被监听目录的绝对路径（realpath 归一）。 */
  path: string;
  /** 变更文件名；部分平台可能为空。 */
  filename: string | null;
  /** `fs.watch` 的 eventType（rename/change）。 */
  eventType?: string;
}

/** UI 直连首帧参数（`ui/initialize`）。 */
export interface UiInitializeParams {
  /** `HOSHINEKO_PLUGIN_UI_TOKEN`；错误 token 必须返回错误。 */
  token: string;
  /** 插件 id。 */
  pluginId: string;
}

/** `plugin/ui.message` 的载荷结构约定（插件自定义 `type`）。 */
export interface UiMessage {
  /** 事件名，如 ready / fileChanged。 */
  type: string;
  /** 可选 ISO 8601 时间。 */
  at?: string;
  /** 其余字段必须是 JSON 值。 */
  [key: string]: Json | undefined;
}

/** 宿主 → 插件的方法名。 */
export type HostToPluginMethod =
  | 'plugin/initialize'
  | 'plugin/activate'
  | 'plugin/ping'
  | 'plugin/shutdown'
  | 'event/fileChanged';

/** 插件 → 宿主的方法名。 */
export type PluginToHostMethod =
  | 'host/log'
  | 'host/config.get'
  | 'host/config.set'
  | 'host/notification.show'
  | 'host/fs.watch'
  | 'host/fs.unwatch'
  | 'plugin/ui.message';
