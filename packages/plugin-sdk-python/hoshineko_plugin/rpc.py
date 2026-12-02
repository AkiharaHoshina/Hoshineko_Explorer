"""JSON-RPC 2.0 子集（双向请求 + 通知 + 错误），跑在 UDS 上。

只实现插件协议需要的部分：

- 请求：``id`` + ``method`` + ``params`` → 一条 ``result`` 或 ``error``；
- 通知：没有 ``id``，不回复；
- 数字 id 与字符串 id 严格区分（与 Node SDK 一致）；
- 读线程负责解帧，请求处理放到独立线程，避免「处理函数里再请求宿主」时死锁。
"""
from __future__ import annotations

import socket
import threading
from typing import Any, Callable

from .framing import FrameError, decode_frame, encode_frame

#: 标准 JSON-RPC 错误码（与 Node SDK 的 RPC_ERROR_CODES 对齐）。
PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603


class RpcError(Exception):
    """JSON-RPC 错误（可作为业务异常抛出，或由宿主返回）。"""

    def __init__(self, code: int, message: str, data: Any = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.data = data

    def to_error_object(self) -> dict[str, Any]:
        """转成 JSON-RPC 的 ``error`` 对象（``data`` 不可序列化时丢弃）。"""
        payload: dict[str, Any] = {"code": self.code, "message": self.message}
        if self.data is not None:
            try:
                encode_frame(self.data)
            except FrameError:
                pass
            else:
                payload["data"] = self.data
        return payload


class _Pending:
    """等待中的请求。"""

    def __init__(self) -> None:
        self.event = threading.Event()
        self.result: Any = None
        self.error: RpcError | None = None


def _id_key(value: Any) -> tuple[bool, Any]:
    """id 的严格匹配键：``True`` 表示字符串 id。"""
    return (isinstance(value, str), value)


class RpcPeer:
    """一个 UDS 连接上的 JSON-RPC 对端。

    Args:
        sock: 已连接的 socket。
        on_request: 处理对端请求，返回 result 或抛 :class:`RpcError`。
        on_notification: 处理对端通知（在独立线程中调用）。
        on_close: 连接断开时调用一次。
    """

    def __init__(
        self,
        sock: socket.socket,
        on_request: Callable[[str, Any], Any],
        on_notification: Callable[[str, Any], None],
        on_close: Callable[[], None] | None = None,
    ) -> None:
        self._sock = sock
        self._on_request = on_request
        self._on_notification = on_notification
        self._on_close = on_close
        self._write_lock = threading.Lock()
        self._pending: dict[tuple[bool, Any], _Pending] = {}
        self._pending_lock = threading.Lock()
        self._next_id = 1
        self._closed = threading.Event()
        self._reader = threading.Thread(target=self._read_loop, name="hoshineko-rpc", daemon=True)

    @property
    def closed(self) -> bool:
        """连接是否已断开。"""
        return self._closed.is_set()

    def start(self) -> None:
        """启动读线程。"""
        self._reader.start()

    def wait(self, timeout: float | None = None) -> bool:
        """等待连接断开（``timeout`` 秒）。"""
        return self._closed.wait(timeout)

    def request(self, method: str, params: Any = None, timeout: float = 5.0) -> Any:
        """向对端发起请求并等待响应。

        Args:
            method: 方法名。
            params: 参数（``None`` 时不带该字段）。
            timeout: 等待秒数。

        Returns:
            result。

        Raises:
            RpcError: 对端返回错误、连接断开或超时。
        """
        request_id = self._next_id
        self._next_id += 1
        pending = _Pending()
        with self._pending_lock:
            self._pending[_id_key(request_id)] = pending
        message: dict[str, Any] = {"jsonrpc": "2.0", "id": request_id, "method": method}
        if params is not None:
            message["params"] = params
        self._send(message)
        if not pending.event.wait(timeout):
            with self._pending_lock:
                self._pending.pop(_id_key(request_id), None)
            raise RpcError(INTERNAL_ERROR, f"请求超时：{method}")
        if pending.error is not None:
            raise pending.error
        return pending.result

    def notify(self, method: str, params: Any = None) -> None:
        """发送通知（无 id、无响应）。"""
        message: dict[str, Any] = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            message["params"] = params
        self._send(message)

    def close(self) -> None:
        """关闭连接（幂等）。"""
        if self._closed.is_set():
            return
        try:
            self._sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        try:
            self._sock.close()
        except OSError:
            pass
        self._mark_closed()

    def _send(self, message: dict[str, Any]) -> None:
        frame = encode_frame(message)
        with self._write_lock:
            if self._closed.is_set():
                raise RpcError(INTERNAL_ERROR, "连接已关闭")
            try:
                self._sock.sendall(frame)
            except OSError as error:
                self._mark_closed()
                raise RpcError(INTERNAL_ERROR, f"发送失败：{error}") from error

    def _mark_closed(self) -> None:
        if self._closed.is_set():
            return
        self._closed.set()
        with self._pending_lock:
            pending_items = list(self._pending.values())
            self._pending.clear()
        for pending in pending_items:
            pending.error = RpcError(INTERNAL_ERROR, "连接已关闭")
            pending.event.set()
        if self._on_close is not None:
            try:
                self._on_close()
            except Exception:  # noqa: BLE001 - 回调异常不应影响关闭流程
                pass

    def _read_loop(self) -> None:
        buffer = b""
        try:
            while not self._closed.is_set():
                chunk = self._sock.recv(65536)
                if not chunk:
                    break
                buffer += chunk
                while True:
                    try:
                        decoded = decode_frame(buffer)
                    except FrameError:
                        # 帧损坏：直接断开，交给宿主重启
                        return
                    if decoded is None:
                        break
                    message, buffer = decoded
                    self._dispatch(message)
        except OSError:
            pass
        finally:
            try:
                self._sock.close()
            except OSError:
                pass
            self._mark_closed()

    def _dispatch(self, message: Any) -> None:
        if not isinstance(message, dict):
            return
        if "id" in message and ("result" in message or "error" in message):
            key = _id_key(message["id"])
            with self._pending_lock:
                pending = self._pending.pop(key, None)
            if pending is None:
                return
            if "error" in message:
                error = message["error"] if isinstance(message["error"], dict) else {}
                pending.error = RpcError(
                    int(error.get("code", INTERNAL_ERROR)),
                    str(error.get("message", "")),
                    error.get("data"),
                )
            else:
                pending.result = message.get("result")
            pending.event.set()
            return
        method = message.get("method")
        if not isinstance(method, str) or not method:
            return
        params = message.get("params")
        if "id" in message:
            threading.Thread(
                target=self._handle_request,
                args=(message["id"], method, params),
                daemon=True,
            ).start()
        else:
            threading.Thread(
                target=self._handle_notification,
                args=(method, params),
                daemon=True,
            ).start()

    def _handle_request(self, request_id: Any, method: str, params: Any) -> None:
        try:
            result = self._on_request(method, params)
            response: dict[str, Any] = {"jsonrpc": "2.0", "id": request_id, "result": result}
        except RpcError as error:
            response = {"jsonrpc": "2.0", "id": request_id, "error": error.to_error_object()}
        except Exception as error:  # noqa: BLE001 - 业务异常统一转内部错误
            response = {
                "jsonrpc": "2.0",
                "id": request_id,
                "error": RpcError(INTERNAL_ERROR, str(error)).to_error_object(),
            }
        try:
            self._send(response)
        except RpcError:
            pass

    def _handle_notification(self, method: str, params: Any) -> None:
        try:
            self._on_notification(method, params)
        except Exception:  # noqa: BLE001 - 通知处理失败不应拖垮连接
            pass
