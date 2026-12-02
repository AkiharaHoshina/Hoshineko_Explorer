# contracts/

插件与宿主之间的**公开契约草案**（P0-A）。当前状态：schema / 方法表 / fixtures 已落地，
宿主门控与类型接线已完成（e2e 132）。**本文不是稳定承诺**；与现有实现的差异逐条列在
§差异，两边不一致时按该表决策，不得单方面以任一方为准。实现细节见
`electron/plugins/*`、`packages/plugin-sdk-node` 与 `docs/插件体系可行性报告.md`。

| 文件 | 内容 |
| --- | --- |
| `manifest.schema.json` | `manifest.json` 的 JSON Schema（id/入口/贡献点/权限） |
| `protocol.json` | wire 数据模型（initialize、事件、UI 直连、错误、JSON 值约束） |
| `methods.json` | 方法表：方向、params/result、since、permission、status |
| `fixtures/` | 规范性的消息样本（已解帧；长度头由测试自行计算） |

## 帧与传输

- UDS（`$XDG_RUNTIME_DIR/hoshineko/<hostpid>/...`）上传输。
- 每帧：**4 字节无符号大端长度**（UTF-8 字节数，不含头）+ JSON 体；单帧上限 4 MiB。
- 消息体是 JSON-RPC 2.0 子集：支持 request / notification / success / error；
  信封定义在 `protocol.json` 的 `request` / `notification` / `successResponse` / `errorResponse`；
  不支持 batch；`result` 与 `error` 互斥。
- 连接关闭时所有 pending 立即拒绝；请求超时 ≠ 进程死亡（liveness 只看 `plugin/ping`）。

## fixtures 约定

- 每个 `.json` 是**一条已解帧的完整消息**，用于跨语言一致性测试：
  测试端对文件内容 `JSON.stringify` 后加长度头写入 socket，对端应能按协议处理。
- 涉及时间的字段（`at`）只作示意，测试断言不得依赖具体值。
- `ui-initialize-error.json` 表示错误 token 必须得到的响应；
  `ui-initialize.json` 的 token 只是示意串。
- 边界样本（半包、粘包、超长、非法 JSON、错误 token、双向并发）由
  `packages/plugin-sdk-node` 的 `testing`（假宿主）与单元测试以代码形式覆盖；
  跨语言验收（P0-D）再统一抽成「已解帧 JSON + 原始帧字节（.bin，含长度头）」两层。

## 差异（契约 vs 现有实现）

门控与严格校验落地前，以下差异保持「实现宽松、契约仅供构建期使用」：

| 项 | 契约 | 现有实现 | 决策 |
| --- | --- | --- | --- |
| `contributes` | 可选（缺省视为空集合） | 缺失时按空集合处理 | 保持一致；门控阶段再评估是否必填 |
| 视图/侧边栏 `icon` | 可选，`default: extension` | 缺失或非法时回退 `extension` | 保持一致 |
| `sidebar.view` 引用存在性 | JSON Schema 无法表达，仅文字约束 | 引用不存在时整条丢弃 | 安装期校验补「引用有效」 |
| 设置项 `default` 类型 | 由 `if/then` 绑定到 `type` | 类型不符时整项丢弃（不报错） | 契约更严；门控阶段改为报错需公告 |
| `name`/`version`/`apiVersion` 空白串 | 拒绝（`pattern: \\S`） | `asString` 已拒绝纯空白 | 一致 |
| 未知字段 | `additionalProperties: true` | 静默忽略 | 一致 |
| 入口路径 | 禁止绝对路径/`..`/反斜杠 | 同左（`safeRelativeEntry`） | 一致 |
| 设置默认值来源 | manifest `default` | 宿主 `configStore` 按 schema 回填 | 一致（值相同） |
| 信封 | 新增 `request`/`notification`/`success`/`error` 定义 | JSON-RPC 子集，无 batch | 契约补齐，无实现变更 |
| 命令 `icon` | 仅 `^[a-z0-9_]+$` | 不校验、原样保留（视图/侧边栏才回退） | 契约更严；门控阶段统一 |
| `permissions` 非字符串项 | 拒绝 | 过滤后保留其余，最多 64 条 | 同上 |
| `backend.autoRestart` 非布尔 | 拒绝 | `!== false` 即视为 true | 同上 |
| `contributes` 非对象 | 拒绝 | 视为空集合 | 同上 |
| `settings` 单项非法 | 拒绝整个 manifest | 单项丢弃、其余保留 | 同上 |
| JSON-RPC 信封 | 校验 `jsonrpc` / id 类型 / `result` 与 `error` 互斥 | 未校验；响应 id 被 `Number()` 强转后匹配 | **实现待修**（见 §已知实现缺陷） |
| `host/config.set` 返回值 | boolean `true` | 返回 `true` | 已对齐（本轮修契约） |
| `host/notification.show` 返回值 | boolean `true` | 返回 `true` | 已对齐（本轮修契约） |
| `plugin/ping` 结果 | 建议 `"pong"` | 只要求有响应，不校验值 | 实现不校验；SDK 建议回 pong |
| `event/configChanged` | 通知，`{ key, value }` 或 `{ config }` | 两种形态都发（单键 + 激活后快照） | P0-B 补入契约（此前漏记） |

## 已知实现缺陷（与契约无关，待单独修）

| # | 位置 | 问题 | 影响 |
| --- | --- | --- | --- |
| 1 | `electron/plugins/rpc.ts` dispatch 的 catch | 处理异常一律转成 `-32000` | 插件无法区分「方法不存在 / 权限拒绝 / 内部错误」 |
| 2 | `electron/plugins/rpc.ts` 响应分支 | 只取 `error.message`，丢失 `code` / `data` | 调用方只能读字符串，错误不可编程判断 |
| 3 | `electron/plugins/rpc.ts` `send()` | 编码/写入失败被吞掉，不主动 close | 请求只能等到超时；pending 泄漏到超时 |
| 4 | `electron/plugins/rpc.ts` 响应分支 | `Number(msg.id)` 强转字符串 id；不校验信封 | 与字符串 id 对端不兼容；非法消息可能被误当响应 |

这 4 条属 v1/v1.5 既有实现，P0-A 不修；修时需要补 e2e（错误码跨语言、超时与关闭竞态）。

## 版本

| 名称 | 当前值 | 含义 |
| --- | --- | --- |
| `protocolVersion` | `1` | 线协议（帧/握手）整数；不兼容才提升 |
| `apiVersion` | `1.0.0` | 插件 API；插件用 semver range 声明所需范围 |
| manifest `version` | 插件自身 | 作者发行版本 |

宿主门控（`electron/plugins/compat.ts`，e2e 132）：

- 安装：`apiVersion` / `engines.hoshineko` 不满足 → 直接拒绝（错误含「不兼容」与所需范围）。
- 启用/启动：不满足 → `status: 'incompatible'` + `error`，不 spawn 后端。
- `engines.hoshineko` 缺失：放行，仅记录警告（旧 manifest 兼容策略）。
- 范围解析失败：按不兼容处理（宁可拒绝也不放行未知格式）。
- 预发布/构建后缀不参与比较；宿主 4 段版本按数字逐段比较。

## 后续（按设计稿）

1. 生成器：从本目录产出 TS/Python DTO 与方法包装（生成物有 diff 即 CI 失败）。
2. fixtures 接入 e2e 与 Python 参考实现（P0-D）。
3. 图标/token/组件稳定清单（`ui-contract.json`），与 `scripts/subset-icons.py` 同源。
