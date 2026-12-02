"""跨语言契约 fixtures：与 Node SDK 读同一批 `contracts/fixtures/*.json`。"""
from __future__ import annotations

import json
import unittest
from pathlib import Path

from hoshineko_plugin import (
    MAX_FRAME_BYTES,
    PLUGIN_PROTOCOL_VERSION,
    FrameError,
    decode_frame,
    encode_frame,
)

ROOT = Path(__file__).resolve().parents[3]
FIXTURES = ROOT / "contracts" / "fixtures"
METHODS = ROOT / "contracts" / "methods.json"


class FrameFixtureTest(unittest.TestCase):
    def test_every_fixture_round_trips(self) -> None:
        files = sorted(FIXTURES.glob("*.json"))
        self.assertGreater(len(files), 0, "contracts/fixtures 不应为空")
        for file in files:
            with self.subTest(file=file.name):
                value = json.loads(file.read_text(encoding="utf-8"))
                frame = encode_frame(value)
                self.assertEqual(int.from_bytes(frame[:4], "big"), len(frame) - 4)
                decoded, rest = decode_frame(frame)  # type: ignore[misc]
                self.assertEqual(decoded, value)
                self.assertEqual(rest, b"")

    def test_partial_frame_returns_none(self) -> None:
        frame = encode_frame({"jsonrpc": "2.0", "method": "x"})
        self.assertIsNone(decode_frame(frame[:-1]))

    def test_oversized_frame_is_rejected(self) -> None:
        declared = (MAX_FRAME_BYTES + 1).to_bytes(4, "big")
        with self.assertRaises(FrameError):
            decode_frame(declared + b"x")

    def test_protocol_version_matches_contract(self) -> None:
        methods = json.loads(METHODS.read_text(encoding="utf-8"))
        self.assertEqual(PLUGIN_PROTOCOL_VERSION, methods["protocolVersion"])

    def test_required_methods_are_in_contract(self) -> None:
        methods = json.loads(METHODS.read_text(encoding="utf-8"))
        host_to_plugin = {entry["name"] for entry in methods["hostToPlugin"]}
        for name in (
            "plugin/initialize",
            "plugin/activate",
            "plugin/ping",
            "plugin/shutdown",
            "event/fileChanged",
            "event/configChanged",
        ):
            self.assertIn(name, host_to_plugin)

        plugin_to_host = {entry["name"] for entry in methods["pluginToHost"]}
        for name in (
            "host/log",
            "host/config.get",
            "host/config.set",
            "host/notification.show",
            "host/fs.watch",
            "host/fs.unwatch",
            "plugin/ui.message",
        ):
            self.assertIn(name, plugin_to_host)


if __name__ == "__main__":
    unittest.main()
