"""Python SDK 集成测试：真实 UDS + 假宿主 + fixtures 后端。"""
from __future__ import annotations

import os
import shutil
import signal
import tempfile
import unittest
from pathlib import Path

from hoshineko_plugin import RpcError

from fake_host import FakeHost

BACKEND = str(Path(__file__).resolve().parent / "fixtures" / "backend.py")


class ServerTest(unittest.TestCase):
    def setUp(self) -> None:
        self.marker_dir = tempfile.mkdtemp(prefix="hoshineko-py-marker-")
        self.marker = os.path.join(self.marker_dir, "shutdown.txt")
        os.environ["HOSHINEKO_TEST_SHUTDOWN_MARKER"] = self.marker
        self.host = FakeHost(BACKEND, config={"greeting": "hi"})
        self.init_result = self.host.start()

    def tearDown(self) -> None:
        self.host.close()
        shutil.rmtree(self.marker_dir, ignore_errors=True)
        os.environ.pop("HOSHINEKO_TEST_SHUTDOWN_MARKER", None)

    def test_handshake_lists_methods_and_ping(self) -> None:
        self.assertIn("echo", self.init_result["methods"])
        self.assertEqual(self.host.request("plugin/ping"), "pong")

    def test_business_method_and_error(self) -> None:
        self.assertEqual(self.host.request("echo", {"value": "from-ui"}), {"echo": "from-ui"})
        with self.assertRaises(RpcError) as unknown:
            self.host.request("nope")
        self.assertEqual(unknown.exception.code, -32601)
        with self.assertRaises(RpcError) as failure:
            self.host.request("fail")
        self.assertEqual(failure.exception.code, -32000)

    def test_activation_logs_and_emits(self) -> None:
        # 通知按队列异步派发：轮询等待 host/log 出现（期间继续应答）
        self.assertTrue(
            self.host.wait_for(
                lambda: any(request.get("method") == "host/log" for request in self.host.host_requests)
            ),
            "on_activate 应通过 host/log 写日志",
        )
        message = self.host.wait_notification(
            lambda item: item.get("method") == "plugin/ui.message" and item["params"].get("type") == "activated",
        )
        self.assertEqual(message["params"]["pluginId"], "dev.test.python")

    def test_sigterm_runs_shutdown_and_exits_zero(self) -> None:
        os.kill(self.host.proc.pid, signal.SIGTERM)
        code = self.host.wait_exit()
        self.assertEqual(code, 0)
        self.assertEqual(Path(self.marker).read_text(encoding="utf-8"), "shutdown")

    def test_sigterm_repeated_no_signal_wait_deadlock(self) -> None:
        # 回归：信号处理器曾在主线程 Event.wait 上重入 set() 导致偶发死锁。
        for _ in range(10):
            host = FakeHost(BACKEND, config={"greeting": "hi"})
            try:
                host.start()
                os.kill(host.proc.pid, signal.SIGTERM)
                self.assertEqual(host.wait_exit(), 0)
            finally:
                host.close()

    def test_notifications_are_processed_in_order(self) -> None:
        self.host.notify("event/configChanged", {"key": "greeting", "value": "a"})
        self.host.notify("event/configChanged", {"key": "greeting", "value": "b"})
        values = []
        for _ in range(2):
            message = self.host.wait_notification(
                lambda item: item.get("method") == "plugin/ui.message"
                and item["params"].get("type") == "configChanged"
            )
            values.append(message["params"]["value"])
        self.assertEqual(values, ["a", "b"])

    def test_config_get_and_changed_event(self) -> None:
        self.assertEqual(self.host.request("readGreeting"), {"greeting": "hi"})
        self.host.notify("event/configChanged", {"key": "greeting", "value": "hello"})
        message = self.host.wait_notification(
            lambda item: item.get("method") == "plugin/ui.message" and item["params"].get("type") == "configChanged",
        )
        self.assertEqual(message["params"]["value"], "hello")
        # 单键变更必须同步进 ctx.config（回调与后续业务读取都用新值）
        self.assertEqual(self.host.request("configValue"), {"greeting": "hello"})

    def test_shutdown_runs_callback_and_exits_zero(self) -> None:
        code = self.host.close()
        self.assertEqual(code, 0)
        self.assertEqual(Path(self.marker).read_text(encoding="utf-8"), "shutdown")

    def test_host_disconnect_also_runs_shutdown(self) -> None:
        code = self.host.disconnect()
        self.assertEqual(code, 0)
        self.assertEqual(Path(self.marker).read_text(encoding="utf-8"), "shutdown")


class AuthGateTest(unittest.TestCase):
    def test_business_before_initialize_is_rejected(self) -> None:
        host = FakeHost(BACKEND)
        try:
            with self.assertRaises(RpcError) as error:
                host.request("echo", {"value": 1})
            self.assertEqual(error.exception.code, -32000)
            # 之后正常初始化仍可成功
            self.assertIn("echo", host.start()["methods"])
        finally:
            host.close()

    def test_duplicate_initialize_is_rejected(self) -> None:
        host = FakeHost(BACKEND)
        try:
            host.start()
            with self.assertRaises(RpcError) as error:
                host.request(
                    "plugin/initialize",
                    {
                        "protocolVersion": 1,
                        "apiVersion": "1.0.0",
                        "token": "test-token",
                        "pluginId": "dev.test.python",
                        "locale": "zh-CN",
                        "config": {},
                        "permissions": [],
                    },
                )
            self.assertEqual(error.exception.code, -32600)
        finally:
            host.close()


class HandshakeFailureTest(unittest.TestCase):
    def test_wrong_token_is_rejected(self) -> None:
        host = FakeHost(BACKEND, handshake_token="wrong-token")
        try:
            with self.assertRaises(RpcError) as error:
                host.start()
            self.assertEqual(error.exception.code, -32000)
            self.assertIn("token", error.exception.message)
        finally:
            host.abort()


if __name__ == "__main__":
    unittest.main()
