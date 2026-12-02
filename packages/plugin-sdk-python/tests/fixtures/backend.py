"""测试用 Python 后端：握手 / 心跳 / 业务方法 / 事件 / 停机。"""
from __future__ import annotations

import os
import sys

from hoshineko_plugin import RpcError, create_server


def echo(params, ctx):
    """业务方法：回显 ``params.value``。"""
    return {"echo": (params or {}).get("value")}


def read_greeting(params, ctx):
    """业务方法：读取插件配置（触发 host/config.get）。"""
    return {"greeting": ctx.get_config("greeting")}


def config_value(params, ctx):
    """业务方法：读上下文里的配置快照（验证单键更新）。"""
    return {"greeting": ctx.config.get("greeting")}


def fail(params, ctx):
    """业务方法：抛业务错误（验证错误透传）。"""
    raise RpcError(-32000, "boom")


def on_activate(ctx):
    """激活：写日志 + 向 UI 推送消息。"""
    ctx.log("activated")
    ctx.emit({"type": "activated", "pluginId": ctx.plugin_id})


def on_config_changed(event, ctx):
    """配置变更：转发给 UI。"""
    ctx.emit({"type": "configChanged", "key": event.get("key"), "value": event.get("value")})


def on_shutdown():
    """停机：写 marker 供测试断言（宿主断连路径也会执行）。"""
    marker = os.environ.get("HOSHINEKO_TEST_SHUTDOWN_MARKER")
    if marker:
        with open(marker, "w", encoding="utf-8") as handle:
            handle.write("shutdown")


server = create_server(
    {"echo": echo, "readGreeting": read_greeting, "configValue": config_value, "fail": fail},
    on_activate=on_activate,
    on_config_changed=on_config_changed,
    on_shutdown=on_shutdown,
)

if __name__ == "__main__":
    sys.exit(server.start())
