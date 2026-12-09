# @hoshineko/plugin-sdk-node

HoshinekoFM 插件**后端** SDK（Node）：把 UDS、4 字节大端长度帧、token 握手、心跳、
宿主调用与 UI 直连通道封起来，作者只写方法表与生命周期回调。

- 协议与数据模型：`contracts/protocol.json`、`contracts/methods.json`
- 宿主实现：`electron/plugins/host.ts`、`electron/plugins/rpc.ts`
- 包状态：**私有工作区包**（`private: true`），按源码消费；发布 npm 前再补 `.d.ts` 与版本策略

## 快速开始

```js
// backend/index.mjs
import { createServer, RpcError } from '@hoshineko/plugin-sdk-node';

const server = createServer({
  /** UI 经宿主 RPC 调用的业务方法；返回 JSON（undefined 会变成 null）。 */
  methods: {
    echo: (params) => ({ echo: params?.value ?? null }),
    fail: () => {
      throw new RpcError(-32603, '故意失败', { hint: 'demo' });
    },
  },
  /** UI 直连（v1.5）方法；键不带 `ui/` 前缀。 */
  uiMethods: {
    ping: () => 'pong',
  },
  async onActivate(ctx) {
    ctx.log('已激活');
    ctx.emit({ type: 'ready' });          // → 插件 UI 的 api.backend.onMessage
    await ctx.watch(ctx.dataDir);          // 需要 manifest permissions 含 fs.read
  },
  onFileChanged(event, ctx) {
    ctx.emit({ type: 'fileChanged', path: event.path, filename: event.filename });
  },
});

server.start().catch((error) => {
  console.error(error);
  process.exit(1);
});
```

manifest 示意：

```json
{
  "id": "dev.example.hello",
  "version": "0.1.0",
  "apiVersion": "^1.0.0",
  "engines": { "hoshineko": ">=5.2.0" },
  "backend": { "kind": "js", "entry": "backend/index.mjs" },
  "permissions": ["fs.read"]
}
```

> 后端入口必须是**自包含**的：安装包不会带 `node_modules`。用 CLI（P0-B 后续步骤）或
> esbuild 把 SDK 打进 `backend/index.mjs`；开发期也可 `pnpm link`。
> 后端进程由宿主用 `ELECTRON_RUN_AS_NODE=1` + 内置 Node 启动，因此只能依赖 Node 标准库。

## `createServer(options)`

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `methods` | `{}` | 业务方法表（宿主把 UI 调用转发到这里） |
| `uiMethods` | `{}` | UI 直连方法表（键不带 `ui/`，例如 `echo` 对应 `ui/echo`） |
| `onActivate(ctx)` | — | 收到 `plugin/activate` 后调用一次 |
| `onFileChanged(event, ctx)` | — | `event/fileChanged`（`host/fs.watch` 命中） |
| `onConfigChanged(event, ctx)` | — | `event/configChanged`（`{key,value}` 或 `{config}`） |
| `onShutdown()` | — | 收到 `plugin/shutdown` / SIGTERM / SIGINT 时调用 |
| `exitOnShutdown` | `true` | shutdown 处理完后 `process.exit(0)` |
| `exitOnHostClose` | `true` | 宿主连接断开后退出（宿主崩溃时避免孤儿进程） |
| `requestTimeoutMs` | `5000` | 调用宿主的单次超时 |
| `shutdownTimeoutMs` | `2000` | `onShutdown` 最长等待；超时仍继续清理并退出 |
| `uiAuthTimeoutMs` | `10000` | UI 直连未认证连接的期限 |
| `logger` | `stderr` | SDK 自身日志（插件日志请用 `ctx.log`，会带 `[plugin]` 前缀） |
| `env` / `socketPath` / `token` … | 环境变量 | 测试用覆盖 |

返回句柄：`start()`、`shutdown()`、`api`、`ready`（握手完成）、`closed`、`connected`、
`pluginId`、`socketPath`、`uiSocketPath`。

## `ctx`（= `server.api`）

| 成员 | 说明 |
| --- | --- |
| `pluginId` / `instanceId` / `apiVersion` / `locale` / `dataDir` | 运行时信息（握手注入） |
| `permissions` | manifest 声明的权限（副本） |
| `config` | 握手时的配置快照（只读副本） |
| `log(message)` | 写宿主日志（`host/log`，宿主终端显示） |
| `notify({ title?, message })` | 宿主通知 |
| `emit(payload)` | 推送 `plugin/ui.message` → 插件 UI `api.backend.onMessage` |
| `emitDirect(method, params)` | 推送给所有**已认证**的 UI 直连客户端，返回连接数（未认证连接收不到） |
| `watch(path)` / `unwatch(path)` | 目录监听（需 `fs.read`；非递归；绝对路径） |
| `getConfig(key)` / `setConfig(key, value)` | 读写本插件命名空间（`plugins.<id>.*`） |

错误用 `RpcError(code, message, data?)`：

| code | 含义 |
| --- | --- |
| `-32601` | 未知方法 |
| `-32603` | 内部错误（未捕获异常 / 超时） |
| `-32000` | 认证或权限（token、协议版本、未握手） |

## 环境变量（宿主注入）

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `HOSHINEKO_PLUGIN_SOCKET` | 是 | 宿主监听的 UDS 路径 |
| `HOSHINEKO_PLUGIN_TOKEN` | 是 | 握手 token；SDK 校验首帧 |
| `HOSHINEKO_PLUGIN_ID` | 是 | 插件 id；SDK 校验首帧 |
| `HOSHINEKO_PLUGIN_DATA_DIR` | 否 | 插件私有数据目录 |
| `HOSHINEKO_PLUGIN_UI_SOCKET` / `HOSHINEKO_PLUGIN_UI_TOKEN` | 否 | UI 直连；成对出现时 SDK 才监听 |

## 测试

```js
import { createTestHost } from '@hoshineko/plugin-sdk-node/testing';

const host = await createTestHost({ entry: 'backend/index.mjs', pluginId: 'dev.example.hello' });
await host.waitForEvent((payload) => payload.type === 'ready');
console.log(await host.request('echo', { value: 1 }));
const ui = await host.connectUi();          // 自动带正确 token
await ui.request('ui/ping');
await host.stop();                          // 发 shutdown 并等待退出
```

假宿主覆盖：token 握手、`plugin/activate`、RPC、`host/log` / 配置 / 通知 /
`fs.watch` → `event/fileChanged`、UI 直连（错误 token 拒绝）与停机。
它**不等于**真实宿主兼容认证——发布前仍要跑真实宿主 e2e。

本包自带测试：`pnpm --filter @hoshineko/plugin-sdk-node test`（`node --test`）。

## 停机语义

`plugin/shutdown`、SIGTERM/SIGINT、宿主连接断开**共用同一条有界停机路径**：调用一次
`onShutdown`（最多 `shutdownTimeoutMs`），关闭 UI 直连与 UDS，结算 `closed`，再按
`exitOnShutdown` / `exitOnHostClose` 退出。`start()` 失败会同时 reject `ready` 并 resolve
`closed`；实例不可重启（再次 `start()` 返回同一个失败结果）。

## 已知限制

- 只实现 Node 后端；Python/Go/Rust 见 P0-D。
- 握手仍是「宿主先发 token」，SDK 只做校验；协议 v2 的 `transport/hello` 未实现
  （见 `docs/插件工具链设计.md` §4.2）。
- 不自动重连；宿主断开即走停机路径并退出（由宿主重启后端）。
- 大文件不整体 base64 塞 JSON；4 MiB 帧上限硬约束。
- 发送前只做 `JSON.stringify` 检查：`Date`/`Map`/非有限数字会被静默转换或丢字段，
  SDK 不强制校验「严格 Json」；跨语言实现需要自行约束。
