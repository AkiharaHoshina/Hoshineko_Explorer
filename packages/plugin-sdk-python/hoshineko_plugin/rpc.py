"""JSON-RPC 2.0 子集（双向请求 + 通知 + 错误），跑在 UDS 上。

只实现插件协议需要的部分：

- 请求：``id`` + ``method`` + ``params`` → 一条 ``result`` 或 ``error``；
- 通知：没有 ``id``，不回复，按到达顺序交给单独的通知线程；
- 数字 id 与字符串 id 严格区分（布尔值不是合法 id）；
- 非阻塞 socket + ``select``：发送/接收都有明确截止时间，背压不会把调用线程永久挂住；
- 业务请求在独立线程处理（默认最多 64 个），避免「处理函数里再请求宿主」时死锁。
"""
from __future__ import annotations

import queue
import select
import socket
import threading
import time
from typing import Any, Callable

from .framing import FrameError, decode_frame, encode_frame

#: 标准 JSON-RPC 错误码（与 Node SDK 的 RPC_ERROR_CODES 对齐）。
PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603

#: 同时处理的业务请求上限（防止对端一次灌入大量请求耗尽线程）。
MAX_CONCURRENT_REQUESTS = 64
#: 待处理通知队列上限（超出时丢弃并让生命周期事件仍能写入）。
MAX_PENDING_NOTIFICATIONS = 1024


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
    """id 的严格匹配键：``True`` 表示字符串 id；布尔值不是合法 id。"""
    return (isinstance(value, str), value)


def _valid_id(value: Any) -> bool:
    """只接受字符串或非布尔整数 id。"""
    if isinstance(value, bool):
        return False
    return isinstance(value, (str, int))


class RpcPeer:
    """一个 UDS 连接上的 JSON-RPC 对端。

    Args:
        sock: 已连接的 socket（会切换为非阻塞模式）。
        on_request: 处理对端请求，返回 result 或抛 :class:`RpcError`。
        on_notification: 处理对端通知（按到达顺序，在独立线程中调用）。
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
        self._sock.setblocking(False)
        self._on_request = on_request
        self._on_notification = on_notification
        self._on_close = on_close
        self._write_lock = threading.Lock()
        self._pending: dict[tuple[bool, Any], _Pending] = {}
        self._pending_lock = threading.Lock()
        self._next_id = 1
        self._next_id_lock = threading.Lock()
        self._closed = threading.Event()
        self._request_slots = threading.BoundedSemaphore(MAX_CONCURRENT_REQUESTS)
        self._notifications: queue.Queue[tuple[str, Any] | None] = queue.Queue(maxsize=MAX_PENDING_NOTIFICATIONS)
        self._reader = threading.Thread(target=self._read_loop, name="hoshineko-rpc-read", daemon=True)
        self._notifier = threading.Thread(target=self._notify_loop, name="hoshineko-rpc-notify", daemon=True)

    @property
    def closed(self) -> bool:
        """连接是否已断开。"""
        return self._closed.is_set()

    def start(self) -> None:
        """启动读线程与通知线程。"""
        self._reader.start()
        self._notifier.start()

    def wait(self, timeout: float | None = None) -> bool:
        """等待连接断开（``timeout`` 秒）。"""
        return self._closed.wait(timeout)

    def request(self, method: str, params: Any = None, timeout: float = 5.0) -> Any:
        """向对端发起请求并等待响应。

        超时覆盖「等写锁 + 发送 + 等响应」整个过程。

        Args:
            method: 方法名。
            params: 参数（``None`` 时不带该字段）。
            timeout: 总截止时间（秒）。

        Returns:
            result。

        Raises:
            RpcError: 对端返回错误、连接断开、发送失败或超时。
        """
        deadline = time.monotonic() + timeout
        with self._next_id_lock:
            request_id = self._next_id
            self._next_id += 1
        pending = _Pending()
        key = _id_key(request_id)
        with self._pending_lock:
            self._pending[key] = pending
        try:
            message: dict[str, Any] = {"jsonrpc": "2.0", "id": request_id, "method": method}
            if params is not None:
                message["params"] = params
            try:
                self._send(message, deadline)
            except FrameError as error:
                raise RpcError(INTERNAL_ERROR, f"请求无法序列化：{error}") from error
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not pending.event.wait(remaining):
                raise RpcError(INTERNAL_ERROR, f"请求超时：{method}")
            if pending.error is not None:
                raise pending.error
            return pending.result
        finally:
            with self._pending_lock:
                self._pending.pop(key, None)

    def notify(self, method: str, params: Any = None) -> None:
        """发送通知（无 id、无响应）。"""
        message: dict[str, Any] = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            message["params"] = params
        try:
            self._send(message, time.monotonic() + 5.0)
        except FrameError as error:
            raise RpcError(INTERNAL_ERROR, f"通知无法序列化：{error}") from error

    def close(self) -> None:
        """关闭连接（幂等）。"""
        if self._closed.is_set():
            return
        try:
            self._sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        # 不在调用线程 close()：另一个线程可能正阻塞在 select/recv 上
        # （Python 3.14 的 socket.close() 会等待该 socket 上的操作结束）。
        # 读线程收到 EOF 后会在自己的 finally 里关闭。
        if not self._reader.is_alive():
            try:
                self._sock.close()
            except OSError:
                pass
        self._mark_closed()

    def _send(self, message: dict[str, Any], deadline: float | None) -> None:
        frame = encode_frame(message)
        timeout = -1 if deadline is None else max(0.0, deadline - time.monotonic())
        if deadline is not None and timeout <= 0:
            raise RpcError(INTERNAL_ERROR, "发送超时（等待写锁）")
        if not self._write_lock.acquire(timeout=timeout):
            raise RpcError(INTERNAL_ERROR, "发送超时（等待写锁）")
        try:
            view = memoryview(frame)
            while view:
                if deadline is not None:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise RpcError(INTERNAL_ERROR, "发送超时")
                    _, writable, _ = select.select([], [self._sock], [], remaining)
                    if not writable:
                        raise RpcError(INTERNAL_ERROR, "发送超时")
                try:
                    sent = self._sock.send(view)
                except BlockingIOError:
                    continue
                except OSError as error:
                    self._mark_closed()
                    raise RpcError(INTERNAL_ERROR, f"发送失败：{error}") from error
                if sent <= 0:
                    raise RpcError(INTERNAL_ERROR, "发送失败：连接已关闭")
                view = view[sent:]
        finally:
            self._write_lock.release()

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
        try:
            self._notifications.put_nowait(None)
        except queue.Full:
            pass
        if self._on_close is not None:
            try:
                self._on_close()
            except Exception:  # noqa: BLE001 - 回调异常不应影响关闭流程
                pass

    def _read_loop(self) -> None:
        buffer = b""
        try:
            while not self._closed.is_set():
                try:
                    readable, _, _ = select.select([self._sock], [], [], 0.5)
                except (OSError, ValueError):
                    break
                if not readable:
                    continue
                try:
                    chunk = self._sock.recv(65536)
                except BlockingIOError:
                    continue
                except OSError:
                    break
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
            self._resolve(message)
            return
        method = message.get("method")
        if not isinstance(method, str) or not method:
            return
        params = message.get("params")
        if "id" in message:
            if not _valid_id(message["id"]):
                return
            if not self._request_slots.acquire(blocking=False):
                self._send_reject(message["id"], "并发请求过多")
                return
            threading.Thread(
                target=self._handle_request,
                args=(message["id"], method, params),
                daemon=True,
            ).start()
        else:
            try:
                self._notifications.put_nowait((method, params))
            except queue.Full:
                # 与 Node SDK 不同：参考实现选择丢弃而不是阻塞读线程
                pass

    def _resolve(self, message: dict[str, Any]) -> None:
        request_id = message["id"]
        if not _valid_id(request_id):
            return
        key = _id_key(request_id)
        with self._pending_lock:
            pending = self._pending.get(key)
        if pending is None:
            return
        if "error" in message:
            raw = message["error"]
            if isinstance(raw, dict):
                code = raw.get("code")
                if isinstance(code, bool) or not isinstance(code, int):
                    code = INTERNAL_ERROR
                message_text = raw.get("message")
                error = RpcError(code, message_text if isinstance(message_text, str) else "", raw.get("data"))
            else:
                error = RpcError(INTERNAL_ERROR, "非法错误响应")
            with self._pending_lock:
                self._pending.pop(key, None)
            pending.error = error
            pending.event.set()
            return
        with self._pending_lock:
            self._pending.pop(key, None)
        pending.result = message.get("result")
        pending.event.set()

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
            self._send(response, time.monotonic() + 5.0)
        except (RpcError, FrameError):
            # 响应本身编码失败时给对端一个可编码的错误，避免调用方等到超时
            try:
                self._send(
                    {
                        "jsonrpc": "2.0",
                        "id": request_id,
                        "error": {"code": INTERNAL_ERROR, "message": "响应无法序列化"},
                    },
                    time.monotonic() + 5.0,
                )
            except (RpcError, FrameError):
                pass
        finally:
            self._request_slots.release()

    def _send_reject(self, request_id: Any, message: str) -> None:
        try:
            self._send(
                {"jsonrpc": "2.0", "id": request_id, "error": {"code": INTERNAL_ERROR, "message": message}},
                time.monotonic() + 5.0,
            )
        except (RpcError, FrameError):
            pass

    def _notify_loop(self) -> None:
        while True:
            item = self._notifications.get()
            if item is None:
                return
            method, params = item
            try:
                self._on_notification(method, params)
            except Exception:  # noqa: BLE001 - 通知处理失败不应拖垮连接
                pass
