# -*- coding: utf-8 -*-
"""Trace 透传与媒体日志单测：inbound trace 头、HTTP 500 截断、outbox ack 回传、media WARN。"""

import io
import json
import os
import sys
import tempfile
import threading
import time
import types
import urllib.error
from unittest import mock

_TEST_HOME = tempfile.mkdtemp(prefix="wx-trace-test-")
os.environ["DSH_HOME"] = _TEST_HOME
os.environ["DSH_WECHAT_BRIDGE_LOG_FILE"] = os.path.join(_TEST_HOME, "bridge.log")
os.environ["DSH_WECHAT_BRIDGE_PY_EVENTS_FILE"] = os.path.join(_TEST_HOME, "events.jsonl")

HERE = os.path.dirname(os.path.abspath(__file__))
BRIDGE = os.path.abspath(os.path.join(HERE, "..", "bridge"))
if BRIDGE not in sys.path:
    sys.path.insert(0, BRIDGE)

import wx_config  # noqa: E402
import wx_inbound  # noqa: E402
import wx_logger  # noqa: E402
import wx_media  # noqa: E402
import wx_outbox  # noqa: E402
import wx_db_reader  # noqa: E402


class _FakeDB:
    def get_nickname(self, wxid):
        return "测试用户"

    def get_message_row(self, *a, **k):
        return None


def _setup_inbound_env():
    tmp = tempfile.mkdtemp(prefix="wx-inbound-trace-")
    wx_config.DSH = "http://127.0.0.1:18080"
    wx_config.TOKEN = "test-token"
    wx_db_reader._引用图缓存.clear()
    wx_db_reader._引用图缓存已加载 = True
    wx_db_reader._引用图反查器 = None
    wx_inbound.INBOUND_DIR = tmp
    wx_inbound.CFG = {"日记": False, "批量群": [], "群过期秒": 90, "AI乒乓防线": False}
    wx_inbound.ONLY_CHATS = []
    wx_inbound.ALIASES = {}
    wx_inbound.START_TS = 0
    wx_inbound.SKIP_OLDER = 0
    wx_inbound.me = ""
    wx_inbound.db = _FakeDB()
    wx_inbound.log = lambda *a, **k: None
    wx_inbound.http_json = wx_config.http_json
    wx_inbound._cache_lock = threading.RLock()
    wx_inbound._http_bg_sem = threading.Semaphore(4)
    wx_inbound.seen = set()
    from collections import deque
    wx_inbound.seen_order = deque(maxlen=2000)
    wx_inbound.LAST_CHAT = {"chat": "", "ts": 0.0}
    wx_inbound.recent_cache = wx_media.RecentMessageCache(max_size=120)
    wx_inbound._update_cursor = lambda *a, **k: None
    wx_inbound.display_name = lambda username: "测试好友"
    wx_inbound.check_block_action = lambda *a, **k: "allow"
    wx_inbound._本机账号信息 = lambda: ("", [])
    wx_inbound.当前本机自称 = lambda: []
    wx_inbound.detect_account_mention = lambda *a, **k: False
    wx_inbound._gap_context_for_receive = lambda *a, **k: ""
    wx_inbound.名片按需 = lambda *a, **k: None
    wx_inbound.群名片映射 = lambda *a, **k: {}
    wx_inbound.translate_at_names = lambda content, mapping: content
    wx_inbound.频率允许 = lambda chat: True
    wx_inbound.group_context = lambda *a, **k: ""
    wx_inbound._上报群友样本 = lambda *a, **k: None
    wx_inbound.diary_append = lambda *a, **k: None
    wx_inbound.is_master = lambda *a, **k: False
    wx_inbound.is_fast_command = lambda *a, **k: False
    wx_inbound.resolve_chat_mention_aliases = lambda *a, **k: []
    wx_inbound.has_mention_alias = lambda *a, **k: False
    ctx = mock.Mock()
    ctx.adopt = lambda mapping: mapping
    return tmp, wx_inbound.install_inbound(ctx)


def test_inbound_generates_trace_id_and_sends_header_and_body():
    tmp, funcs = _setup_inbound_env()
    captured = []

    class _FakeResp:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def read(self):
            return b'{"ok": true}'

    def fake_urlopen(req, timeout=None):
        body = req.data.decode("utf-8") if req.data else ""
        headers = {str(k).lower(): str(v) for k, v in req.header_items()}
        captured.append({
            "url": req.full_url,
            "headers": headers,
            "payload": json.loads(body) if body else None,
            "timeout": timeout,
        })
        return _FakeResp()

    msg = {
        "username": "wxid_trace_user",
        "type": "文本",
        "local_id": 887766,
        "sender_username": "wxid_trace_user",
        "create_time": time.time(),
        "content": "你好，测试 trace",
    }
    old_urlopen = wx_config.urllib.request.urlopen
    wx_config.urllib.request.urlopen = fake_urlopen
    try:
        funcs["on_message"](msg, listener=None)
    finally:
        wx_config.urllib.request.urlopen = old_urlopen

    assert len(captured) == 1, captured
    req = captured[0]
    assert req["url"].endswith("/dsh-wechat-bridge/receive")
    payload = req["payload"]
    trace_id = payload.get("traceId")
    assert trace_id and trace_id.startswith("tr_"), payload
    assert req["headers"].get("x-trace-id") == trace_id
    assert payload.get("msgId") == "887766"
    assert isinstance(payload.get("receivedAtMs"), int)


def test_http_json_http_error_returns_truncated_body_and_trace_header():
    captured = []
    old_dsh = wx_config.DSH
    old_token = wx_config.TOKEN
    wx_config.DSH = "http://127.0.0.1:18080"
    wx_config.TOKEN = ""

    class _FakeResp:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def read(self):
            return b'{"ok": true}'

    def ok_urlopen(req, timeout=None):
        captured.append({str(k).lower(): str(v) for k, v in req.header_items()})
        return _FakeResp()

    old_urlopen = wx_config.urllib.request.urlopen
    wx_config.urllib.request.urlopen = ok_urlopen
    try:
        res = wx_config.http_json("/demo", {"a": 1}, trace_id="tr_header1234")
    finally:
        wx_config.urllib.request.urlopen = old_urlopen
    assert res.get("ok") is True
    assert captured and captured[0].get("x-trace-id") == "tr_header1234"

    req = wx_config.urllib.request.Request("http://127.0.0.1/x", method="GET")

    def err_urlopen(_req, timeout=None):
        raise urllib.error.HTTPError(
            req.full_url, 500, "Server Error", {}, io.BytesIO(b"E" * 800),
        )

    old_urlopen = wx_config.urllib.request.urlopen
    wx_config.urllib.request.urlopen = err_urlopen
    try:
        res2 = wx_config.http_json("/boom")
    finally:
        wx_config.urllib.request.urlopen = old_urlopen
        wx_config.DSH = old_dsh
        wx_config.TOKEN = old_token
    assert res2.get("ok") is False
    assert "HTTP 500" in res2.get("说", "")
    assert "E" * 20 in res2.get("说", "")
    assert len(res2.get("errBody", "")) <= 240
    assert res2.get("httpStatus") == 500


def test_outbox_ack_carries_trace_id_send_cost_and_mode():
    wx_logger.reset_loggers()
    acks = []
    polls = {"n": 0}
    stop = threading.Event()

    def fake_http_json(path, payload=None, timeout=None, trace_id=None):
        if path == "/dsh-wechat-bridge/outbox" or path.startswith("/dsh-wechat-bridge/outbox?"):
            polls["n"] += 1
            if polls["n"] == 1:
                return {"ok": True, "消息": [{
                    "id": "ob_trace_1",
                    "traceId": "tr_outbox1234",
                    "groupId": "og_trace_1",
                    "chat": "",
                    "text": "hi",
                    "images": [],
                }]}
            return {"ok": True, "消息": []}
        if path == "/dsh-wechat-bridge/outbox/ack":
            acks.append(dict(payload or {}))
            stop.set()
            return {"ok": True}
        return {"ok": True}

    old_http = wx_outbox.http_json
    old_stop = getattr(wx_outbox, "_stop_event", None)
    old_cfg = wx_outbox.CFG
    old_send = wx_outbox.SEND_ENABLED
    old_poll = wx_outbox.POLL_SEC
    old_fb = wx_outbox.FALLBACK_OFF
    old_dsh = wx_outbox.DSH
    old_token = wx_outbox.TOKEN
    old_feedback = getattr(wx_outbox, "_应用桥接反馈", None)
    wx_outbox.http_json = fake_http_json
    wx_outbox._应用桥接反馈 = lambda events: None
    wx_outbox._stop_event = stop
    wx_outbox.CFG = {"长轮询秒": 0, "批量群": [], "用户活跃避让": True, "全屏护航": True}
    wx_outbox.SEND_ENABLED = True
    wx_outbox.POLL_SEC = 0.05
    wx_outbox.FALLBACK_OFF = True
    wx_outbox.DSH = "http://127.0.0.1:18080"
    wx_outbox.TOKEN = ""
    try:
        funcs = wx_outbox.install_outbox(None)
        funcs["outbox_loop"]()
    finally:
        wx_outbox.http_json = old_http
        wx_outbox._stop_event = old_stop
        wx_outbox.CFG = old_cfg
        wx_outbox.SEND_ENABLED = old_send
        wx_outbox.POLL_SEC = old_poll
        wx_outbox.FALLBACK_OFF = old_fb
        wx_outbox.DSH = old_dsh
        wx_outbox.TOKEN = old_token
        if old_feedback is not None:
            wx_outbox._应用桥接反馈 = old_feedback

    assert acks, "outbox_loop 未上报 ack"
    ack = acks[0]
    assert ack.get("id") == "ob_trace_1"
    assert ack.get("traceId") == "tr_outbox1234"
    assert ack.get("groupId") == "og_trace_1"
    assert float(ack.get("sendCostMs")) >= 0.0
    assert ack.get("sendMode") in ("main_win", "popout_bg", "popout_fg")
    assert "deferCount" in ack and "deferReason" in ack


def test_media_fetch_and_decode_failures_log_warn():
    calls = []
    old_emit = wx_logger.emit

    def capture_emit(*args, **kwargs):
        calls.append((args, kwargs))
        return old_emit(*args, **kwargs)

    wx_logger.emit = capture_emit
    try:
        data, reason = wx_media.fetch_sticker_bytes("http://127.0.0.1/not-allowed.png")
        assert data is None and reason
        out = wx_media.download_media_thumb("http://127.0.0.1/not-allowed.jpg", _TEST_HOME)
        assert out is None
        text, status = wx_media.transcribe_voice(
            os.path.join(_TEST_HOME, "none.wav"),
            {"语音转文字": True, "语音接口": "http://x"},
        )
        assert text is None and status
    finally:
        wx_logger.emit = old_emit

    warns = [
        kw for _args, kw in calls
        if kw.get("level") == "WARN" and kw.get("mod") == "media"
    ]
    assert warns, "媒体失败必须写入 WARN 日志"
    events = {kw.get("event") for kw in warns}
    assert "media.fetch" in events


def _main():
    fails = 0
    passed = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                passed += 1
                print("PASS", name)
            except Exception:
                fails += 1
                print("FAIL", name)
                import traceback
                traceback.print_exc()
    print("---- %d passed, %d failed" % (passed, fails))
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(_main())
