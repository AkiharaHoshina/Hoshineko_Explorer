# @hoshineko/plugin-sdk-python（参考实现）

Hoshineko 插件后端的 **Python 标准库参考实现**。不是正式发行包，目的是证明
`contracts/` 的线协议可以用不同语言实现，并给 Python 作者一个可运行的起点。

- 传输：UDS + 4 字节大端长度 + UTF-8 JSON（与 Node SDK / 宿主一致）
- 握手：`plugin/initialize` 校验 token，返回支持的方法表
- 生命周期：`plugin/ping`、`plugin/activate`、`plugin/shutdown`、宿主断连
- 事件：`event/fileChanged`、`event/configChanged`
- 调用宿主：`host/log`、`host/config.get/set`、`host/notification.show`、`host/fs.watch/unwatch`、`plugin/ui.message`
- 不包含：UI 直连（`HOSHINEKO_PLUGIN_UI_SOCKET`）、原生后端线程模型、CLI 打包

协议契约以 `contracts/protocol.json` 与 `contracts/methods.json` 为准；行为差异会先在
`docs/插件工具链设计.md` 记录。

## 快速开始

```python
from hoshineko_plugin import create_server
import sys

def echo(params, ctx):
    return {"echo": params.get("value")}

def on_activate(ctx):
    ctx.log(f"activated {ctx.plugin_id}")

server = create_server({"echo": echo}, on_activate=on_activate)
sys.exit(server.start())
```

宿主会自动注入环境变量，插件不需要自己设置：

| 变量 | 含义 |
| --- | --- |
| `HOSHINEKO_PLUGIN_SOCKET` | 宿主监听的 UDS（必填） |
| `HOSHINEKO_PLUGIN_TOKEN` | 握手 token |
| `HOSHINEKO_PLUGIN_ID` | 插件 id |
| `HOSHINEKO_PLUGIN_DATA_DIR` | 插件私有数据目录 |

## API

`create_server(methods, **options)` 返回 `Server`：

| 参数 | 说明 |
| --- | --- |
| `methods` | `{name: (params, ctx) -> result}`，供 UI/宿主经 RPC 调用 |
| `on_activate(ctx)` | 收到 `plugin/activate` |
| `on_file_changed(event, ctx)` | `event/fileChanged` |
| `on_config_changed(event, ctx)` | `event/configChanged` |
| `on_shutdown()` | `plugin/shutdown`、宿主断连、`stop()` 共用的有界停机回调 |
| `request_timeout_ms` | 调用宿主的默认超时（默认 5000） |
| `shutdown_timeout_ms` | `on_shutdown` 最长等待（默认 2000） |
| `socket_path` / `token` / `plugin_id` / `data_dir` | 覆盖环境变量（测试用） |

`PluginContext` 提供：`plugin_id`、`instance_id`、`api_version`、`locale`、`data_dir`、
`permissions`、`config`，以及 `log()`、`notify()`、`emit()`、`get_config()`、
`set_config()`、`watch()`、`unwatch()`、`call()`。

## 测试

```bash
PYTHONPATH=packages/plugin-sdk-python \
  python3 -m unittest discover -s packages/plugin-sdk-python/tests -v
```

测试包含两部分：

- `test_fixtures.py`：与 Node SDK 读取同一批 `contracts/fixtures/*.json`，验证帧编解码、
  协议版本与方法表；
- `test_server.py`：真实 UDS + `tests/fake_host.py` 假宿主，覆盖握手、心跳、业务方法、
  错误透传、事件、`host/*` 调用、正常停机、宿主断连、错误 token。

根目录 `pnpm run test:plugins` 会同时跑 Node 与 Python 测试（需要系统 `python3`）。

## 限制

- 单帧 4 MiB；大文件不要整体塞进 JSON。
- 编码使用 `allow_nan=False`：`NaN`/`Infinity` 会以 `FrameError` 拒绝（不是标准 JSON）。
- 业务返回值里的 `datetime` 等不可序列化对象会经 `json.dumps(default=str)` 转成字符串；参数/通知没有这层兜底。
- 业务请求最多 64 个并发线程；通知在单一 FIFO 线程处理（慢回调会阻塞后续事件，但不会阻塞读响应）。
- 认证状态机：`initialize` 之前只接受 `plugin/shutdown` 与初始化本身；`token`/`pluginId`/协议版本不符会拒绝并关闭连接。
- 参考实现仍不包含 UI 直连；需要 `api.backend.openDirect()` 的插件请用 Node SDK。
