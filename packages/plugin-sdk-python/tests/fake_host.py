"""测试用假宿主：UDS server + 握手 + 心跳 + 最小 host/* 应答。

只用于 Python SDK 的集成测试，不随插件分发。
"""
from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from typing import Any, Callable

from hoshineko_plugin import RpcError, encode_frame, decode_frame


class FakeHost:
    """启动一个 Python 后端进程并扮演宿主。

    Args:
        backend_path: 后端入口文件。
        token: 期望的握手 token。
        plugin_id: 期望的插件 id。
        config: ``host/config.get`` 的返回值来源。
    """

    def __init__(
        self,
        backend_path: str,
        *,
        token: str = "test-token",
        plugin_id: str = "dev.test.python",
        config: dict[str, Any] | None = None,
        handshake_token: str | None = None,
    ) -> None:
        self.root = tempfile.mkdtemp(prefix="hoshineko-py-host-")
        self.socket_path = os.path.join(self.root, "host.sock")
        self.data_dir = os.path.join(self.root, "data")
        os.makedirs(self.data_dir, exist_ok=True)
        self.token = token
        #: 握手时实际发送的 token（默认与 ``token`` 相同；用于测试错误 token）
        self.handshake_token = token if handshake_token is None else handshake_token
        self.plugin_id = plugin_id
        self.config = dict(config or {})
        self.notifications: list[dict[str, Any]] = []
        self.host_requests: list[dict[str, Any]] = []
        self._next_id = 1
        self._buffer = b""
        self._cleaned = False
        self.proc: subprocess.Popen[bytes] | None = None

        self._server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self._server.bind(self.socket_path)
        self._server.listen(1)
        self._server.settimeout(10)

        try:
            self._spawn(backend_path)
        except Exception:
            self.abort()
            raise

    def _spawn(self, backend_path: str) -> None:
        env = os.environ.copy()
        env.update(
            {
                "HOSHINEKO_PLUGIN_SOCKET": self.socket_path,
                "HOSHINEKO_PLUGIN_TOKEN": self.token,
                "HOSHINEKO_PLUGIN_ID": self.plugin_id,
                "HOSHINEKO_PLUGIN_DATA_DIR": self.data_dir,
                "PYTHONPATH": os.pathsep.join(
                    [
                        os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                        env.get("PYTHONPATH", ""),
                    ]
                ).strip(os.pathsep),
            }
        )
        self.proc = subprocess.Popen(
            [sys.executable, backend_path],
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        self._conn, _ = self._server.accept()
        self._conn.settimeout(10)

    def start(self) -> dict[str, Any]:
        """完成握手并发送 ``plugin/activate``，返回 initialize 的 result。"""
        result = self.request(
            "plugin/initialize",
            {
                "protocolVersion": 1,
                "apiVersion": "1.0.0",
                "token": self.handshake_token,
                "pluginId": self.plugin_id,
                "instanceId": "test-instance",
                "locale": "zh-CN",
                "config": self.config,
                "permissions": ["fs.read"],
            },
        )
        self.notify("plugin/activate")
        return result

    def request(self, method: str, params: Any = None) -> Any:
        """向插件发请求并等待响应（期间自动应答插件的 host/* 请求）。"""
        request_id = self._next_id
        self._next_id += 1
        message: dict[str, Any] = {"jsonrpc": "2.0", "id": request_id, "method": method}
        if params is not None:
            message["params"] = params
        self._send(message)
        while True:
            response = self._read_message()
            if response.get("id") == request_id and ("result" in response or "error" in response):
                if "error" in response:
                    error = response["error"] if isinstance(response["error"], dict) else {}
                    raise RpcError(int(error.get("code", -32603)), str(error.get("message", "")))
                return response.get("result")
            self._handle_incoming(response)

    def notify(self, method: str, params: Any = None) -> None:
        """向插件发通知。"""
        message: dict[str, Any] = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            message["params"] = params
        self._send(message)

    def wait_for(self, predicate: Callable[[], bool], timeout: float = 5.0) -> bool:
        """轮询等待条件成立；期间继续读取并应答插件的 host/* 请求。"""
        deadline = time.time() + timeout
        while time.time() < deadline:
            if predicate():
                return True
            self._conn.settimeout(0.05)
            try:
                message = self._read_message()
            except (socket.timeout, TimeoutError):
                continue
            finally:
                self._conn.settimeout(10)
            self._handle_incoming(message)
        return predicate()

    def wait_notification(
        self,
        predicate: Callable[[dict[str, Any]], bool],
        timeout: float = 5.0,
    ) -> dict[str, Any]:
        """等待满足条件的通知；期间继续应答 host/* 请求。"""
        deadline = time.time() + timeout
        while time.time() < deadline:
            for message in list(self.notifications):
                if predicate(message):
                    self.notifications.remove(message)
                    return message
            remaining = max(0.1, deadline - time.time())
            self._conn.settimeout(min(0.5, remaining))
            try:
                message = self._read_message()
            except (socket.timeout, TimeoutError):
                continue
            finally:
                self._conn.settimeout(10)
            self._handle_incoming(message)
        raise AssertionError("等待通知超时")

    def close(self, *, send_shutdown: bool = True) -> int:
        """发送 shutdown 并等待子进程退出；返回退出码（可重复调用）。"""
        if self._cleaned:
            return self.proc.returncode if self.proc is not None and self.proc.returncode is not None else 0
        if send_shutdown and self.proc is not None and self.proc.poll() is None:
            try:
                self.notify("plugin/shutdown")
            except (OSError, RpcError):
                pass
        # 等待退出期间继续应答插件发来的 host/*（例如 activate 的 host/log），
        # 否则通知队列会被一个未应答的请求堵住，停机永远到不了
        deadline = time.time() + 5
        while self.proc is not None and self.proc.poll() is None and time.time() < deadline:
            self._conn.settimeout(0.05)
            try:
                message = self._read_message()
            except (socket.timeout, TimeoutError):
                continue
            except (ConnectionError, OSError):
                break
            finally:
                self._conn.settimeout(10)
            self._handle_incoming(message)
        if self.proc is not None:
            try:
                # 连接已断但进程可能还在做退出清理：先给一小段宽限再强杀
                code = self.proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                code = self.proc.wait(timeout=5)
        else:
            code = 0
        self._cleanup()
        return code

    def wait_exit(self, timeout: float = 5.0) -> int:
        """等待子进程自行退出（例如收到 SIGTERM），然后清理。"""
        if self.proc is None:
            return 0
        code = self.proc.wait(timeout=timeout)
        self._cleanup()
        return code

    def disconnect(self) -> int:
        """模拟宿主崩溃：直接关连接，等待后端自行停机。"""
        if self._cleaned:
            return self.proc.returncode if self.proc is not None and self.proc.returncode is not None else 0
        try:
            self._conn.close()
        except OSError:
            pass
        code = self.proc.wait(timeout=5)
        self._cleanup()
        return code

    def abort(self) -> None:
        """直接杀掉进程并清理（错误握手等场景）。"""
        if self._cleaned:
            return
        if self.proc is not None and self.proc.poll() is None:
            self.proc.kill()
            self.proc.wait(timeout=5)
        self._cleanup()

    def _cleanup(self) -> None:
        if self._cleaned:
            return
        self._cleaned = True
        for stream in (self.proc.stdout, self.proc.stderr) if self.proc is not None else ():
            if stream is not None:
                try:
                    stream.close()
                except OSError:
                    pass
        for closer in (self._conn, self._server):
            try:
                closer.close()
            except OSError:
                pass
        shutil.rmtree(self.root, ignore_errors=True)

    def _send(self, message: dict[str, Any]) -> None:
        self._conn.sendall(encode_frame(message))

    def _read_message(self) -> dict[str, Any]:
        while True:
            decoded = decode_frame(self._buffer)
            if decoded is not None:
                message, self._buffer = decoded
                return message
            chunk = self._conn.recv(65536)
            if not chunk:
                raise ConnectionError("插件进程已断开")
            self._buffer += chunk

    def _handle_incoming(self, message: dict[str, Any]) -> None:
        if "id" in message and "method" in message:
            method = message["method"]
            params = message.get("params")
            self.host_requests.append(message)
            result: Any = None
            if method == "host/config.get":
                key = params.get("key") if isinstance(params, dict) else None
                result = self.config.get(key)
            elif method == "host/config.set":
                if isinstance(params, dict):
                    self.config[params.get("key")] = params.get("value")
                result = True
            elif method in ("host/fs.watch", "host/fs.unwatch"):
                result = True
            elif method == "host/notification.show":
                result = True
            elif method != "host/log":
                # 与真实宿主一致：未知 host/* 以 JSON-RPC error 拒绝
                self._send(
                    {
                        "jsonrpc": "2.0",
                        "id": message["id"],
                        "error": {"code": -32601, "message": f"宿主不支持 {method}"},
                    }
                )
                return
            self._send({"jsonrpc": "2.0", "id": message["id"], "result": result})
            return
        if "method" in message:
            self.notifications.append(message)
