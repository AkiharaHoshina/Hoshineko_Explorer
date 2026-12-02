"""Python SDK 集成测试：真实 UDS + 假宿主 + fixtures 后端。"""
from __future__ import annotations

import os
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
        # 先触发一次请求，让假宿主读取并应答插件发来的 host/log
        self.host.request("plugin/ping")
        logs = [request for request in self.host.host_requests if request.get("method") == "host/log"]
        self.assertTrue(logs, "on_activate 应通过 host/log 写日志")
        message = self.host.wait_notification(
            lambda item: item.get("method") == "plugin/ui.message" and item["params"].get("type") == "activated",
        )
        self.assertEqual(message["params"]["pluginId"], "dev.test.python")

    def test_config_get_and_changed_event(self) -> None:
        self.assertEqual(self.host.request("readGreeting"), {"greeting": "hi"})
        self.host.notify("event/configChanged", {"key": "greeting", "value": "hello"})
        message = self.host.wait_notification(
            lambda item: item.get("method") == "plugin/ui.message" and item["params"].get("type") == "configChanged",
        )
        self.assertEqual(message["params"]["value"], "hello")

    def test_shutdown_runs_callback_and_exits_zero(self) -> None:
        code = self.host.close()
        self.assertEqual(code, 0)
        self.assertEqual(Path(self.marker).read_text(encoding="utf-8"), "shutdown")

    def test_host_disconnect_also_runs_shutdown(self) -> None:
        code = self.host.disconnect()
        self.assertEqual(code, 0)
        self.assertEqual(Path(self.marker).read_text(encoding="utf-8"), "shutdown")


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
