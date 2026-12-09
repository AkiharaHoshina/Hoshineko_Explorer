"""RPC 对端：超时、pending 清理、通知顺序。"""
from __future__ import annotations

import socket
import threading
import unittest

from hoshineko_plugin import RpcError, RpcPeer


class RpcPeerTest(unittest.TestCase):
    def test_request_timeout_and_pending_cleanup(self) -> None:
        left, right = socket.socketpair()
        peer = RpcPeer(left, lambda method, params: None, lambda method, params: None)
        peer.start()
        try:
            with self.assertRaises(RpcError) as error:
                peer.request("slow", timeout=0.05)
            self.assertIn("超时", str(error.exception))
            self.assertEqual(peer._pending, {}, "超时后不应残留 pending")
        finally:
            peer.close()
            right.close()

    def test_unserializable_request_raises_and_cleans_pending(self) -> None:
        left, right = socket.socketpair()
        peer = RpcPeer(left, lambda method, params: None, lambda method, params: None)
        peer.start()
        try:
            with self.assertRaises(RpcError):
                peer.request("bad", {"value": object()}, timeout=0.2)
            self.assertEqual(peer._pending, {})
        finally:
            peer.close()
            right.close()

    def test_notifications_are_fifo(self) -> None:
        left, right = socket.socketpair()
        seen: list[int] = []
        done = threading.Event()

        def on_notification(method, params):
            seen.append(params["n"])
            if len(seen) == 3:
                done.set()

        host = RpcPeer(left, lambda method, params: None, lambda method, params: None)
        plugin = RpcPeer(right, lambda method, params: None, on_notification)
        host.start()
        plugin.start()
        try:
            for index in range(3):
                host.notify("evt", {"n": index})
            self.assertTrue(done.wait(3), "通知应在 3 秒内按顺序处理")
            self.assertEqual(seen, [0, 1, 2])
        finally:
            host.close()
            plugin.close()


if __name__ == "__main__":
    unittest.main()
