"""Hoshineko 插件后端 SDK（Python 标准库参考实现）。

这不是与 Node SDK 完全同构的正式包，而是**协议参考实现**：用标准库演示
UDS + 4 字节大端长度帧 + JSON-RPC 2.0 子集的握手、心跳、方法分派与 `host/*`。
正式能力与边界以 `contracts/` 与 `docs/插件工具链设计.md` 为准。

用法：

    from hoshineko_plugin import create_server, RpcError

    server = create_server(
        methods={"echo": lambda params, ctx: {"echo": params.get("value")}},
        on_activate=lambda ctx: ctx.log("hello"),
    )
    server.start()  # 阻塞直到 shutdown / 宿主断连

环境变量与 Node SDK 相同：`HOSHINEKO_PLUGIN_SOCKET`、`HOSHINEKO_PLUGIN_TOKEN`、
`HOSHINEKO_PLUGIN_ID`、`HOSHINEKO_PLUGIN_DATA_DIR`。
"""
from .constants import PLUGIN_API_VERSION, PLUGIN_PROTOCOL_VERSION, SDK_VERSION
from .framing import MAX_FRAME_BYTES, FrameError, decode_frame, encode_frame
from .rpc import RpcError, RpcPeer
from .server import PluginContext, Server, create_server

__all__ = [
    "MAX_FRAME_BYTES",
    "PLUGIN_API_VERSION",
    "PLUGIN_PROTOCOL_VERSION",
    "SDK_VERSION",
    "FrameError",
    "PluginContext",
    "RpcError",
    "RpcPeer",
    "Server",
    "create_server",
    "decode_frame",
    "encode_frame",
]
