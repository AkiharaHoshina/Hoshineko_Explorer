"""4 字节大端长度 + UTF-8 JSON 帧。

与宿主 `electron/plugins/rpc.ts` 及 Node SDK 的 `framing.js` 完全一致：
长度是正文字节数（不含 4 字节头），单帧上限 4 MiB。
"""
from __future__ import annotations

import json
from typing import Any

#: 单帧正文上限（与宿主一致）。
MAX_FRAME_BYTES = 4 * 1024 * 1024


class FrameError(Exception):
    """帧非法（超长、JSON 解析失败、长度不足）。"""


def _reject_constant(value: str) -> None:
    """拒绝 NaN/Infinity（不是标准 JSON）。"""
    raise ValueError(f"不接受非标准 JSON 常量：{value}")


def encode_frame(value: Any) -> bytes:
    """把任意 JSON 值编码成一帧。

    Args:
        value: 可被 ``json.dumps`` 序列化的值。

    Returns:
        4 字节大端长度 + UTF-8 正文。

    Raises:
        FrameError: 序列化失败或超过单帧上限。
    """
    try:
        body = json.dumps(
            value,
            ensure_ascii=False,
            separators=(",", ":"),
            allow_nan=False,
        ).encode("utf-8")
    except (TypeError, ValueError) as error:  # 不可序列化的值
        raise FrameError(f"无法序列化帧内容：{error}") from error
    if len(body) > MAX_FRAME_BYTES:
        raise FrameError(f"帧超过 {MAX_FRAME_BYTES} 字节上限")
    return len(body).to_bytes(4, "big") + body


def decode_frame(buffer: bytes) -> tuple[Any, bytes] | None:
    """从缓冲区解出一帧。

    Args:
        buffer: 已累积的字节。

    Returns:
        ``(value, rest)``；数据还不完整时返回 ``None``。

    Raises:
        FrameError: 声明长度超过上限或正文不是合法 JSON。
    """
    if len(buffer) < 4:
        return None
    length = int.from_bytes(buffer[:4], "big")
    if length > MAX_FRAME_BYTES:
        raise FrameError(f"帧声明长度 {length} 超过上限")
    if len(buffer) < 4 + length:
        return None
    body = buffer[4 : 4 + length]
    try:
        return json.loads(
            body.decode("utf-8"),
            parse_constant=_reject_constant,
        ), buffer[4 + length :]
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise FrameError(f"帧正文不是合法 UTF-8 JSON：{error}") from error
