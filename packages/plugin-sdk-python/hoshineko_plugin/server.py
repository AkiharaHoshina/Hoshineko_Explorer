"""插件后端服务器（Python 参考实现）。

与 Node SDK 的 ``createServer`` 语义对齐：连接宿主 UDS → 首帧 ``plugin/initialize``
校验 token → 应答 ``plugin/ping`` → 分派业务方法与事件；``plugin/shutdown``、
宿主断连、SIGTERM 共用一条有界停机路径。

当前参考实现**不包含** UI 直连（``HOSHINEKO_PLUGIN_UI_SOCKET``）与原生线程模型，
这两项在 Node SDK 中实现；Python 作者可用 ``ctx.emit`` 经宿主转发 UI 消息。
"""
from __future__ import annotations

import hmac
import json
import os
import signal
import socket
import sys
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Callable

from .constants import PLUGIN_API_VERSION, PLUGIN_PROTOCOL_VERSION, SDK_VERSION
from .rpc import INVALID_PARAMS, INVALID_REQUEST, INTERNAL_ERROR, METHOD_NOT_FOUND, RpcError, RpcPeer

#: 业务方法处理器：``(params, ctx) -> result``。
MethodHandler = Callable[[Any, "PluginContext"], Any]
#: 事件处理器。
FileChangedHandler = Callable[[dict[str, Any], "PluginContext"], None]
ConfigChangedHandler = Callable[[dict[str, Any], "PluginContext"], None]
ActivateHandler = Callable[["PluginContext"], None]
ShutdownHandler = Callable[[], None]

#: 未认证错误的 JSON-RPC code（与宿主/Node SDK 约定一致）。
UNAUTHORIZED = -32000


def _default_logger(message: str) -> None:
    print(f"[hoshineko-plugin] {message}", file=sys.stderr)


@dataclass
class PluginContext:
    """传给业务方法与生命周期回调的上下文。

    Attributes:
        plugin_id: 插件 id。
        instance_id: 本次启动实例 id（握手注入）。
        api_version: 宿主插件 API 版本。
        locale: 宿主语言。
        data_dir: 插件私有数据目录。
        permissions: manifest 声明的权限。
        config: 握手时的配置快照（只读副本）。
    """

    plugin_id: str
    data_dir: str
    api_version: str = PLUGIN_API_VERSION
    locale: str = "en-US"
    permissions: list[str] = field(default_factory=list)
    config: dict[str, Any] = field(default_factory=dict)
    instance_id: str | None = None
    _peer: RpcPeer | None = None
    _timeout: float = 5.0
    _logger: Callable[[str], None] = _default_logger

    def log(self, message: str) -> None:
        """写宿主日志（``host/log``）；失败只写本地 stderr。"""
        try:
            self._require_peer().request("host/log", {"message": str(message)}, self._timeout)
        except RpcError:
            self._logger(str(message))

    def notify(self, message: str, title: str | None = None) -> bool:
        """显示宿主通知（``host/notification.show``）。"""
        params: dict[str, Any] = {"message": message}
        if title:
            params["title"] = title
        return bool(self._require_peer().request("host/notification.show", params, self._timeout))

    def emit(self, payload: Any) -> None:
        """向插件 UI 推送消息（``plugin/ui.message``，宿主转发）。"""
        self._require_peer().notify("plugin/ui.message", payload)

    def get_config(self, key: str) -> Any:
        """读取本插件配置（``host/config.get``）。"""
        return self._require_peer().request("host/config.get", {"key": key}, self._timeout)

    def set_config(self, key: str, value: Any) -> bool:
        """写入本插件配置（``host/config.set``）。"""
        return bool(
            self._require_peer().request("host/config.set", {"key": key, "value": value}, self._timeout)
        )

    def watch(self, path: str) -> bool:
        """监听目录（``host/fs.watch``，需要 ``fs.read``）。"""
        return bool(self._require_peer().request("host/fs.watch", {"path": path}, self._timeout))

    def unwatch(self, path: str) -> bool:
        """取消监听（``host/fs.unwatch``）。"""
        return bool(self._require_peer().request("host/fs.unwatch", {"path": path}, self._timeout))

    def call(self, method: str, params: Any = None) -> Any:
        """直接调用宿主方法（白名单仍由宿主决定）。"""
        return self._require_peer().request(method, params, self._timeout)

    def _require_peer(self) -> RpcPeer:
        if self._peer is None:
            raise RpcError(INTERNAL_ERROR, "尚未连接宿主")
        return self._peer


class Server:
    """插件后端服务器实例（构造后调用 :meth:`start`）。"""

    def __init__(
        self,
        methods: dict[str, MethodHandler] | None = None,
        *,
        on_activate: ActivateHandler | None = None,
        on_file_changed: FileChangedHandler | None = None,
        on_config_changed: ConfigChangedHandler | None = None,
        on_shutdown: ShutdownHandler | None = None,
        socket_path: str | None = None,
        token: str | None = None,
        plugin_id: str | None = None,
        data_dir: str | None = None,
        request_timeout_ms: int = 5000,
        shutdown_timeout_ms: int = 2000,
        connect_retries: int = 5,
        connect_retry_delay_ms: int = 100,
        env: dict[str, str] | None = None,
        logger: Callable[[str], None] | None = None,
    ) -> None:
        environment = dict(os.environ if env is None else env)
        self.methods = dict(methods or {})
        self.on_activate = on_activate
        self.on_file_changed = on_file_changed
        self.on_config_changed = on_config_changed
        self.on_shutdown = on_shutdown
        self.socket_path = socket_path or environment.get("HOSHINEKO_PLUGIN_SOCKET", "")
        self.token = token or environment.get("HOSHINEKO_PLUGIN_TOKEN", "")
        self.plugin_id = plugin_id or environment.get("HOSHINEKO_PLUGIN_ID", "")
        self.data_dir = data_dir or environment.get("HOSHINEKO_PLUGIN_DATA_DIR", "")
        self.request_timeout = request_timeout_ms / 1000
        self.shutdown_timeout = shutdown_timeout_ms / 1000
        self.connect_retries = connect_retries
        self.connect_retry_delay = connect_retry_delay_ms / 1000
        self.logger = logger or _default_logger
        self.context = PluginContext(
            plugin_id=self.plugin_id,
            data_dir=self.data_dir,
            _timeout=self.request_timeout,
            _logger=self.logger,
        )
        self._peer: RpcPeer | None = None
        self._done = threading.Event()
        self._shutdown_lock = threading.Lock()
        self._shutdown_done = False
        self._unauthorized = False
        self._initialized = False
        self._signals_installed = False
        #: 信号自管道：信号处理器只写 1 字节，等待线程负责停机。
        #: 不能在信号处理器里直接 `Event.set()`——主线程若正阻塞在
        #: `_done.wait()`，Python 会持有该 Event 的条件锁，重入 set 自死锁。
        self._signal_pipe: tuple[int, int] | None = None

    def start(self) -> int:
        """连接宿主并阻塞到停机。

        Returns:
            进程退出码（0 正常；无法连接时抛异常）。

        Raises:
            RuntimeError: 缺少 socket 配置或多次重试仍无法连接。
        """
        if not self.socket_path:
            raise RuntimeError("缺少 HOSHINEKO_PLUGIN_SOCKET")
        self._install_signal_handlers()
        sock = self._connect()
        self._peer = RpcPeer(
            sock,
            self._handle_request,
            self._handle_notification,
            on_close=lambda: self._shutdown("host-close"),
        )
        self.context._peer = self._peer
        self._peer.start()
        if self._signal_pipe is not None:
            threading.Thread(
                target=self._watch_signal_pipe,
                name="hoshineko-signal",
                daemon=True,
            ).start()
        try:
            self._done.wait()
        finally:
            self._close_signal_pipe()
        return 0

    def stop(self) -> None:
        """主动停机（幂等；可从信号处理器调用）。"""
        self._shutdown("manual")

    def _connect(self) -> socket.socket:
        last_error: OSError | None = None
        for attempt in range(self.connect_retries):
            sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            try:
                sock.connect(self.socket_path)
                return sock
            except OSError as error:
                last_error = error
                sock.close()
                if attempt + 1 < self.connect_retries:
                    time.sleep(self.connect_retry_delay)
        raise RuntimeError(f"无法连接宿主 {self.socket_path}：{last_error}")

    def _install_signal_handlers(self) -> None:
        """SIGTERM/SIGINT 走与 plugin/shutdown 相同的停机路径。"""
        if self._signals_installed:
            return
        self._signals_installed = True
        read_fd = write_fd = -1
        try:
            read_fd, write_fd = os.pipe()
            os.set_blocking(write_fd, False)
        except OSError:
            # 拿不到管道时退回宿主断连 / 显式 stop() 的兜底路径
            for fd in (read_fd, write_fd):
                if fd >= 0:
                    try:
                        os.close(fd)
                    except OSError:
                        pass
            return
        self._signal_pipe = (read_fd, write_fd)

        def handler(_signum: int, _frame: Any) -> None:
            # 信号处理器只做 async-signal-safe 的 write；停机逻辑交给
            # `_watch_signal_pipe` 线程，避免在主线程的 Event.wait 上重入。
            try:
                os.write(write_fd, b"\0")
            except OSError:
                pass

        installed = False
        for sig in (signal.SIGTERM, signal.SIGINT):
            try:
                signal.signal(sig, handler)
                installed = True
            except (ValueError, OSError):
                # 非主线程 / 受限环境：由宿主断连或显式 stop() 兜底
                pass
        if not installed:
            self._close_signal_pipe()

    def _watch_signal_pipe(self) -> None:
        """等待信号管道可读，然后执行唯一一次停机。"""
        pipe = self._signal_pipe
        if pipe is None:
            return
        read_fd = pipe[0]
        while True:
            try:
                chunk = os.read(read_fd, 1)
            except OSError:
                return
            if not chunk:
                return
            self._shutdown("signal")
            return

    def _close_signal_pipe(self) -> None:
        """关闭信号管道（幂等）。"""
        pipe = self._signal_pipe
        self._signal_pipe = None
        if pipe is None:
            return
        for fd in pipe:
            try:
                os.close(fd)
            except OSError:
                pass

    def _handle_request(self, method: str, params: Any) -> Any:
        if method == "plugin/initialize":
            return self._initialize(params)
        if self._unauthorized:
            raise RpcError(UNAUTHORIZED, "认证失败")
        if not self._initialized:
            raise RpcError(UNAUTHORIZED, "尚未完成初始化")
        if method == "plugin/ping":
            return "pong"
        handler = self.methods.get(method)
        if handler is None:
            raise RpcError(METHOD_NOT_FOUND, f"未知方法：{method}")
        return _normalize(handler(params if params is not None else {}, self.context))

    def _initialize(self, params: Any) -> dict[str, Any]:
        if self._initialized:
            raise RpcError(INVALID_REQUEST, "重复初始化")
        if self._unauthorized:
            raise RpcError(UNAUTHORIZED, "认证失败")
        if not isinstance(params, dict):
            raise RpcError(INVALID_PARAMS, "initialize 参数必须是对象")
        protocol_version = params.get("protocolVersion")
        if protocol_version != PLUGIN_PROTOCOL_VERSION:
            self._reject_authorization()
            raise RpcError(UNAUTHORIZED, f"协议版本不兼容：{protocol_version}")
        token = params.get("token")
        if not self.token or not isinstance(token, str) or not hmac.compare_digest(token, self.token):
            self._reject_authorization()
            raise RpcError(UNAUTHORIZED, "token 无效")
        requested_plugin_id = params.get("pluginId")
        if self.plugin_id and requested_plugin_id != self.plugin_id:
            self._reject_authorization()
            raise RpcError(UNAUTHORIZED, "pluginId 不匹配")
        self.plugin_id = requested_plugin_id or self.plugin_id
        self.context.plugin_id = self.plugin_id
        self.context.instance_id = params.get("instanceId")
        self.context.api_version = params.get("apiVersion") or PLUGIN_API_VERSION
        self.context.locale = params.get("locale") or self.context.locale
        config = params.get("config")
        self.context.config = dict(config) if isinstance(config, dict) else {}
        permissions = params.get("permissions")
        if isinstance(permissions, list):
            self.context.permissions = [str(item) for item in permissions if isinstance(item, str)]
        self._initialized = True
        return {
            "methods": sorted(self.methods.keys()),
            "protocolVersion": PLUGIN_PROTOCOL_VERSION,
            "sdk": f"python/{SDK_VERSION}",
        }

    def _reject_authorization(self) -> None:
        self._unauthorized = True
        threading.Timer(0.1, self._close_after_unauthorized).start()

    def _handle_notification(self, method: str, params: Any) -> None:
        if method == "plugin/shutdown":
            self._shutdown("plugin/shutdown")
            return
        if self._unauthorized or not self._initialized:
            return
        if method == "plugin/activate":
            if self.on_activate is not None:
                self.on_activate(self.context)
            return
        if method == "event/fileChanged":
            if self.on_file_changed is not None:
                self.on_file_changed(params if isinstance(params, dict) else {}, self.context)
            return
        if method == "event/configChanged":
            event = params if isinstance(params, dict) else {}
            config = event.get("config")
            if isinstance(config, dict):
                self.context.config = dict(config)
            else:
                key = event.get("key")
                if isinstance(key, str):
                    self.context.config[key] = event.get("value")
            if self.on_config_changed is not None:
                self.on_config_changed(event, self.context)

    def _shutdown(self, reason: str) -> None:
        with self._shutdown_lock:
            if self._shutdown_done:
                return
            self._shutdown_done = True
        self.logger(f"停机：{reason}")
        if self.on_shutdown is not None:
            thread = threading.Thread(target=self._run_shutdown, daemon=True)
            thread.start()
            thread.join(self.shutdown_timeout)
        if self._peer is not None:
            self._peer.close()
        self._done.set()

    def _run_shutdown(self) -> None:
        try:
            self.on_shutdown()  # type: ignore[misc]
        except Exception as error:  # noqa: BLE001 - 停机回调失败不阻塞退出
            self.logger(f"on_shutdown 失败：{error}")

    def _close_after_unauthorized(self) -> None:
        if self._peer is not None:
            self._peer.close()


def _normalize(value: Any) -> Any:
    """把不可序列化的返回值（如 datetime）转成 JSON 值；``None`` 原样返回。"""
    if value is None:
        return None
    try:
        json.dumps(value)
        return value
    except (TypeError, ValueError):
        return json.loads(json.dumps(value, default=str))


def create_server(
    methods: dict[str, MethodHandler] | None = None,
    **options: Any,
) -> Server:
    """创建插件后端服务器。

    Args:
        methods: 业务方法表（UI / 宿主经 RPC 调用）。
        **options: 其余参数见 :class:`Server`。

    Returns:
        :class:`Server` 实例（尚未连接）。
    """
    return Server(methods, **options)
