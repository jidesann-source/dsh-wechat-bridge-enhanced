# -*- coding: utf-8 -*-
"""W1-B 深度审计 Python 回归：DP-02/03/04/06/08/13/14/15(outbox)。"""

import io
import json
import os
import sys
import tempfile
import types
import time
import urllib.request
from unittest import mock

_HOME = tempfile.mkdtemp(prefix="wx-deep-audit-")
os.environ["DSH_HOME"] = _HOME
os.environ.setdefault("DSH_WECHAT_BRIDGE_LOG_FILE", "null")
os.environ.setdefault("DSH_WECHAT_BRIDGE_PY_EVENTS_FILE", "null")
os.environ.setdefault("PYTHONUTF8", "1")
os.environ.setdefault("PYTHONIOENCODING", "utf-8")

HERE = os.path.dirname(os.path.abspath(__file__))
BRIDGE = os.path.abspath(os.path.join(HERE, "..", "bridge"))
if BRIDGE not in sys.path:
    sys.path.insert(0, BRIDGE)

import wx_outbox  # noqa: E402
import wx_window  # noqa: E402
import wx_win.guards as guards  # noqa: E402
import wx_win.input_send as input_send  # noqa: E402
import wx_win.popout as popout  # noqa: E402
import wx_win.process_main as process_main  # noqa: E402
import wx_win.monitors as monitors  # noqa: E402


def _funcs():
    return wx_outbox.install_outbox(None)


def _set_cell(fn, name, value):
    for idx, free_name in enumerate(fn.__code__.co_freevars):
        if free_name == name:
            fn.__closure__[idx].cell_contents = value
            return True
    if hasattr(wx_outbox, name):
        setattr(wx_outbox, name, value)
        return True
    raise KeyError(name)


def test_dp02_safe_switch_checks_return_and_title():
    funcs = _funcs()
    fn = funcs["_安全切会话并核验"]
    old_aliases = getattr(wx_outbox, "_会话别名", None)
    wx_outbox._会话别名 = lambda _chat: []
    try:
        class _Gui:
            def __init__(self, mode):
                self.mode = mode
            def open_chat(self, _chat):
                if self.mode == "raise":
                    raise RuntimeError("open boom")
                return self.mode == "ok"

        res = fn(_Gui("raise"), "目标群")
        assert res["ok"] is False and res["wrong_chat"] is True
        res = fn(_Gui("false"), "目标群")
        assert res["ok"] is False and res["wrong_chat"] is True

        _set_cell(fn, "_取引擎", lambda: object())
        old_title = wx_outbox._读当前会话标题
        try:
            wx_outbox._读当前会话标题 = lambda _eng: ("另一个群", {})
            res = fn(_Gui("ok"), "目标群")
            assert res["ok"] is False and res["wrong_chat"] is True
            assert "核验失败" in res["说"]

            wx_outbox._读当前会话标题 = lambda _eng: ("目标群", {})
            res = fn(_Gui("ok"), "目标群")
            assert res["ok"] is True
        finally:
            wx_outbox._读当前会话标题 = old_title
    finally:
        if old_aliases is None:
            try:
                delattr(wx_outbox, "_会话别名")
            except Exception:
                pass
        else:
            wx_outbox._会话别名 = old_aliases

    src = open(os.path.join(BRIDGE, "wx_outbox.py"), encoding="utf-8").read()
    assert src.count("_安全切会话并核验(gui, chat)") >= 2
    assert "_安全切会话并核验(gui2, chat)" in src
    assert "继续试" not in src


def test_dp03_segment_cache_chat_isolated_and_ttl_120():
    funcs = _funcs()
    cache = funcs["_发过的段"]
    cache.clear()
    funcs["_记发过"]("好的", "群A")
    assert funcs["_段已发过"]("好的", "群A") is True
    assert funcs["_段已发过"]("好的", "群B") is False
    assert funcs["_段已发过"]("好的") is False
    assert ("群A", "好的") in cache
    key = ("群A", "好的")
    cache[key] = time.time() - 121
    assert funcs["_段已发过"]("好的", "群A") is False
    assert key not in cache
    import inspect
    assert inspect.signature(funcs["_段已发过"]).parameters["within"].default == 120


def test_dp03_local_sender_filter_for_text_and_images():
    funcs = _funcs()
    now = time.time()

    class _DB:
        rows = []
        def group_name_to_id(self, _chat):
            return ""
        def username_by_nickname(self, _chat):
            return "chat_user"
        def get_messages(self, _u, limit=12):
            return list(self.rows)[:limit]

    old_db = getattr(wx_outbox, "db", None)
    old_me = getattr(wx_outbox, "me", None)
    wx_outbox.db = _DB()
    wx_outbox.me = "wxid_self"
    try:
        _DB.rows = [{
            "create_time": now, "content": "好的", "type": "文本",
            "is_send": 0, "sender_username": "wxid_other",
        }]
        assert funcs["_already_sent"]("好的", "群A", within=60) is False
        _DB.rows = [{
            "create_time": now, "content": "好的", "type": "文本",
            "is_send": 0,
        }]
        assert funcs["_already_sent"]("好的", "群A", within=60) is False
        _DB.rows = [{
            "create_time": now, "content": "好的", "type": "文本",
            "is_send": 1, "sender_username": "wxid_other",
        }]
        assert funcs["_already_sent"]("好的", "群A", within=60) is True
        _DB.rows = [{
            "create_time": now, "content": "好的", "type": "文本",
            "sender_username": "wxid_self",
        }]
        assert funcs["_already_sent"]("好的", "群A", within=60) is True
        _DB.rows = [{
            "create_time": now, "content": "好的", "type": "文本",
        }]
        assert funcs["_already_sent"]("好的", "群A", within=60) is True

        _DB.rows = [{
            "create_time": now, "type": "图片", "is_send": 0,
            "sender_username": "wxid_other",
        }]
        assert funcs["_last_image_ts"]("群A") == 0.0
        assert funcs["_image_sent_recently"]("群A", now - 5) is False
        assert funcs["_近期新图数"]("群A", now - 5) == 0
        _DB.rows = [{
            "create_time": now, "type": "图片", "is_send": 1,
            "sender_username": "wxid_self",
        }]
        assert funcs["_last_image_ts"]("群A") == now
        assert funcs["_image_sent_recently"]("群A", now - 5) is True
        assert funcs["_近期新图数"]("群A", now - 5) == 1
    finally:
        if old_db is None:
            try:
                delattr(wx_outbox, "db")
            except Exception:
                pass
        else:
            wx_outbox.db = old_db
        if old_me is None:
            try:
                delattr(wx_outbox, "me")
            except Exception:
                pass
        else:
            wx_outbox.me = old_me

    src = open(os.path.join(BRIDGE, "wx_win", "input_send.py"), encoding="utf-8").read()
    assert "_call_segment_fn(segment_sent, segment)" in src
    assert "_call_segment_fn(mark_sent, segment)" in src


def test_dp04_wait_idle_cancel_and_source_contracts():
    waited, is_idle = guards.wait_for_user_idle_strict(
        {"用户活跃避让": True},
        idle_ms_fn=lambda: 0,
        sleep_fn=lambda _s: None,
        ime_fn=lambda: (False, ""),
        max_wait_sec=30.0,
        cancel_check=lambda: True,
    )
    assert is_idle is False and waited == 0.0

    sleeps = []
    state = {"n": 0}
    def _cancel():
        state["n"] += 1
        return state["n"] >= 2
    waited, is_idle = guards.wait_for_user_idle_strict(
        {"用户活跃避让": True},
        idle_ms_fn=lambda: 0,
        sleep_fn=lambda s: sleeps.append(s),
        ime_fn=lambda: (False, ""),
        max_wait_sec=30.0,
        cancel_check=_cancel,
    )
    assert is_idle is False and waited == 0.5 and len(sleeps) == 1

    out_src = open(os.path.join(BRIDGE, "wx_outbox.py"), encoding="utf-8").read()
    guard_src = open(os.path.join(BRIDGE, "wx_win", "guards.py"), encoding="utf-8").read()
    assert "time.monotonic()" in guard_src
    assert "cancel_check=None" in guard_src
    assert "cancel_check=cancel_check" in out_src
    assert "cancel_check=_cancelled" in out_src
    fin = out_src.index("def _send_one_body")
    seg = out_src[fin:]
    finally_pos = seg.index("无论是否超时取消")
    block = seg[finally_pos:finally_pos + 900]
    assert block.index("_取消置顶()") < block.index("if not _cancelled():")
    assert "else:" in block and "_还原窗口(窗口快照)" in block


def test_dp14_ime_exception_not_cached_and_private_protos():
    old_ts = guards._IME_CACHE.get("ts")
    old_res = guards._IME_CACHE.get("result")
    guards._IME_CACHE["ts"] = 0.0
    guards._IME_CACHE["result"] = (True, "old")
    orig = guards._priv_user32
    try:
        guards._priv_user32 = lambda: (_ for _ in ()).throw(RuntimeError("boom"))
        assert guards.detect_ime_active(log=lambda *_a: None) == (False, "")
        assert guards._IME_CACHE.get("ts") == 0.0
        assert guards._IME_CACHE.get("result") == (True, "old")
    finally:
        guards._priv_user32 = orig
        guards._IME_CACHE["ts"] = old_ts
        guards._IME_CACHE["result"] = old_res

    class _Fn:
        argtypes = None
        restype = None
        def __call__(self, *_a, **_k):
            return 1

    fake = types.SimpleNamespace(**{
        n: _Fn() for n in (
            "GetLastInputInfo", "MonitorFromWindow", "GetMonitorInfoW",
            "GetForegroundWindow",
        )
    })
    guards._ensure_guards_user32_protos(fake)
    assert fake.GetLastInputInfo.argtypes is not None
    assert fake.MonitorFromWindow.argtypes is not None
    assert fake.MonitorFromWindow.restype is not None
    assert fake.GetMonitorInfoW.argtypes is not None

    for rel in ("wx_outbox.py", "wx_win/guards.py", "wx_win/popout.py",
                "wx_win/monitors.py", "wx_win/process_main.py"):
        src = open(os.path.join(BRIDGE, rel), encoding="utf-8").read()
        assert "ctypes.windll" not in src, rel


def test_dp06_popout_no_blind_accept_row_drift_and_idx0_recheck():
    src = open(os.path.join(BRIDGE, "wx_win", "popout.py"), encoding="utf-8").read()
    assert "if len(newly) == 1:" not in src
    assert "row_rect_drifted" in src
    assert "if check_idle and idx == 0:" in src

    class _Ctrl:
        def __init__(self, rect):
            self.BoundingRectangle = types.SimpleNamespace(
                left=rect[0], top=rect[1], right=rect[2], bottom=rect[3])
            self.AutomationId = "session_item_target"
            self.Name = "目标群"

    cell = _Ctrl((0, 0, 200, 60))
    menu = _Ctrl((300, 300, 420, 340))

    class _Uia:
        def ensure_window(self, **_k):
            return True
        def _find_main(self):
            return types.SimpleNamespace(NativeWindowHandle=9001)
        def back_to_chat_tab(self, **_k):
            return True
        def _click_at(self, *_a, **_k):
            return True

    calls = {"click": 0, "enum": 0}
    def _enum(_log=None):
        calls["enum"] += 1
        if calls["enum"] <= 2:
            return []
        return [{
            "hwnd": 9999, "class_name": "mmui::ChatSingleWindow",
            "title": "完全无关的群", "automation_id": "ChatSingleWindow_other",
            "input_name": "完全无关的群",
        }]

    old = {
        "strengthen": popout.strong_foreground,
        "find_item": popout._find_session_item_control,
        "find_menu": popout._find_popout_menu_item_ctrl,
        "popups": popout._find_wechat_context_popups,
        "click": popout._click_point_transparent_safe,
        "cursor": popout.remember_cursor,
        "restore": popout.restore_cursor,
        "pids": popout.wechat_pids,
        "find_main": popout.find_main_window,
        "ready": popout.is_main_window_ready_for_uia,
    }
    try:
        popout.strong_foreground = lambda *_a, **_k: True
        popout._find_session_item_control = lambda *_a, **_k: (cell, (0, 0, 200, 400))
        popout._find_popout_menu_item_ctrl = lambda *_a, **_k: (menu, [7777])
        popout._find_wechat_context_popups = lambda *_a, **_k: []
        popout._click_point_transparent_safe = lambda *_a, **_k: calls.__setitem__("click", calls["click"] + 1) or True
        popout.remember_cursor = lambda: (1, 1)
        popout.restore_cursor = lambda *_a: None
        popout.wechat_pids = lambda: set()
        popout.find_main_window = lambda *_a, **_k: 9001
        popout.is_main_window_ready_for_uia = lambda *_a, **_k: True

        res = popout.popout_chat_window(
            "目标群", uia=_Uia(), log=lambda *_a: None,
            timeout=0.15, sleep=lambda _s: None, enum_fn=_enum)
        assert res["ok"] is False and res["reason"] == "popout_timeout"

        # 抢前台后行矩形漂移：必须在右键前中止
        def _shift(_h, _log=None):
            cell.BoundingRectangle = types.SimpleNamespace(
                left=0, top=200, right=200, bottom=260)
            return True
        popout.strong_foreground = _shift
        before_click = calls["click"]
        res2 = popout.popout_chat_window(
            "目标群", uia=_Uia(), log=lambda *_a: None,
            timeout=0.15, sleep=lambda _s: None, enum_fn=_enum)
        assert res2["ok"] is False and res2["reason"] == "row_rect_drifted"
        assert calls["click"] == before_click
    finally:
        popout.strong_foreground = old["strengthen"]
        popout._find_session_item_control = old["find_item"]
        popout._find_popout_menu_item_ctrl = old["find_menu"]
        popout._find_wechat_context_popups = old["popups"]
        popout._click_point_transparent_safe = old["click"]
        popout.remember_cursor = old["cursor"]
        popout.restore_cursor = old["restore"]
        popout.wechat_pids = old["pids"]
        popout.find_main_window = old["find_main"]
        popout.is_main_window_ready_for_uia = old["ready"]

    calls_one = []
    res3 = popout.ensure_popout_windows(
        [{"chat": "群1", "chat_id": "1@chatroom"}],
        cfg={"优先独立子窗": True, "副屏常驻": False},
        enum_fn=lambda _l=None: [],
        snapshot_fn=lambda _l=None: {"hwnd": 9001, "visible": True, "iconic": False, "foreground": 5},
        locked_fn=lambda _l=None: False,
        user_resumed_fn=lambda: (True, "input_event"),
        popout_one_fn=lambda chat, **_k: calls_one.append(chat) or {"ok": True, "hwnd": 1},
        restore_fn=lambda *_a, **_k: None,
        sleep=lambda _s: None,
    )
    assert calls_one == []
    assert res3["ok"] is False and res3["defer"] is True


def test_dp08_kick_enter_none_and_keyboard_localize_guards():
    funcs = _funcs()
    _set_cell(funcs["_kick_enter"], "_框里的字", lambda: None)
    class _Gui:
        def _input_box_has_text(self):
            return True
    _set_cell(funcs["_kick_enter"], "get_gui", lambda: _Gui())
    _set_cell(funcs["_kick_enter"], "_可动键盘", lambda **_k: False)
    _set_cell(funcs["_kick_enter"], "_取引擎", lambda: None)
    with mock.patch.object(wx_outbox.time, "sleep", lambda *_a: None):
        assert funcs["_kick_enter"](最多=1) is False

    src = open(os.path.join(BRIDGE, "wx_outbox.py"), encoding="utf-8").read()
    assert "输入框已确认清空，跳过盲敲全局回车" in src
    assert src.count("win32clipboard.OpenClipboard()") >= 1
    assert "_核验已切到目标会话" in src
    assert src.index("_核验已切到目标会话()") < src.index("_粘贴(文字)")

    # 本地路径：受管/临时目录内的文件允许，越界或非文件拒绝
    td = tempfile.mkdtemp(prefix="wx-deep-img-")
    p_ok = os.path.join(td, "ok.png")
    with open(p_ok, "wb") as f:
        f.write(b"x")
    try:
        assert funcs["_localize_image"](p_ok) == p_ok
        assert funcs["_localize_image"](os.path.join(td, "none.png")) is None
        assert funcs["_localize_image"](td) is None
        with mock.patch.object(wx_outbox.tempfile, "gettempdir", lambda: os.path.join(td, "not-allowed")):
            assert funcs["_localize_image"](p_ok) is None
    finally:
        try:
            os.unlink(p_ok)
            os.rmdir(td)
        except Exception:
            pass

    # URL 流式限长（上限下调到 64 字节触发）
    _set_cell(funcs["_localize_image"], "_LOCAL_IMAGE_MAX_BYTES", 64)
    class _Resp:
        def __enter__(self):
            return self
        def __exit__(self, *_a):
            return False
        def geturl(self):
            return "http://127.0.0.1/x.png"
        def read(self, _n):
            if hasattr(self, "_done"):
                return b""
            self._done = True
            return b"x" * 100
    class _Opener:
        def open(self, *_a, **_k):
            return _Resp()
    with mock.patch.object(wx_outbox.urllib.request, "build_opener", lambda *_a, **_k: _Opener()):
        assert funcs["_localize_image"]("http://127.0.0.1/x.png") is None
    assert "_LoopbackRedirectHandler" in src
    assert "25 * 1024 * 1024" in src


def test_meme_outbox_localize_managed_roots_and_reject_dsh_root():
    funcs = _funcs()
    with tempfile.TemporaryDirectory(prefix="wx-outbox-whitelist-") as dsh_home:
        roots = {
            "WECHAT_MEMES_DIR": os.path.join(dsh_home, "wechat-memes"),
            "OUTBOUND_DIR": os.path.join(dsh_home, "wechat-outbound"),
            "MEME_PACKS_DIR": os.path.join(dsh_home, "meme-packs"),
        }
        files = {
            "WECHAT_MEMES_DIR": os.path.join(
                roots["WECHAT_MEMES_DIR"], "pack-x", "memes", "shy", "a.gif"),
            "OUTBOUND_DIR": os.path.join(
                roots["OUTBOUND_DIR"], "draw", "b.png"),
            "MEME_PACKS_DIR": os.path.join(
                roots["MEME_PACKS_DIR"], "p1", "c.png"),
        }
        for p in files.values():
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "wb") as f:
                f.write(b"x")
        blocked = os.path.join(dsh_home, "wechat-bridge-config.json")
        with open(blocked, "w", encoding="utf-8") as f:
            f.write("{}")
        disabled = {
            name: os.path.join(dsh_home, "_disabled_" + name.lower())
            for name in roots
        }
        not_temp = os.path.join(dsh_home, "_not_os_temp")
        with mock.patch.object(
                wx_outbox, "INBOUND_DIR",
                os.path.join(dsh_home, "wechat-inbound")), \
                mock.patch.object(
                    wx_outbox, "WX_TMP_DIR",
                    os.path.join(dsh_home, "wx-tmp")), \
                mock.patch.object(
                    wx_outbox.tempfile, "gettempdir", lambda: not_temp):
            for name in roots:
                patched = {
                    key: (roots[key] if key == name else disabled[key])
                    for key in roots
                }
                with mock.patch.multiple(wx_outbox, **patched):
                    assert funcs["_localize_image"](files[name]) == files[name], name
                    assert funcs["_localize_image"](blocked) is None, name


def test_image_unavailable_popout_does_not_fallback_to_main_window():
    funcs = _funcs()
    body = funcs["_send_one_body"]
    main_calls = []
    popout_calls = []

    def _sentinel(name, value):
        def _fn(*_a, **_k):
            main_calls.append(name)
            return value
        return _fn

    for name, value in (
        ("_前台窗口", 0),
        ("_发送遥测", 0),
        ("_固定窗口", None),
        ("_快照窗口", {}),
        ("_守护最小化", None),
        ("_ensure_wechat_ready", True),
        ("get_gui", None),
        ("_取引擎", None),
        ("_取消置顶", None),
        ("_还原窗口", None),
        ("_清空gui缓存", None),
    ):
        _set_cell(body, name, _sentinel(name, value))

    def _fake_popout(win_info, text, images, chat, chat_id, **kwargs):
        popout_calls.append((win_info, text, list(images), chat, chat_id))
        return {"ok": False, "说": "图片全部不可用", "图已发": 0}

    _set_cell(body, "_枚举微信独立子窗", lambda: [{"hwnd": 7001}])
    _set_cell(body, "_last_image_ts", lambda *_a, **_k: 0.0)
    _set_cell(body, "_独立子窗发送", _fake_popout)

    cfg = {
        "优先独立子窗": True,
        "用户活跃避让": True,
        "全屏护航": True,
        "表情包转GIF发送": True,
        "表情包GIF双帧兼容": True,
    }
    with mock.patch.object(wx_outbox, "CFG", cfg), \
            mock.patch.object(
                wx_outbox, "match_popout_window",
                lambda *_a, **_k: ({"hwnd": 7001}, "测试独立子窗")), \
            mock.patch.object(
                wx_outbox, "_会话别名", lambda _chat: [], create=True), \
            mock.patch.object(
                wx_outbox, "_会话存在", lambda _chat: True, create=True):
        res = body({
            "chat": "测试群", "chatId": "123@chatroom",
            "text": "", "images": ["C:/wxbridge-test/a.png"],
            "asSticker": True, "urgent": True,
        })
    assert res == {
        "ok": False, "sendMode": "popout_fg", "说": "图片全部不可用",
    }, res
    assert len(popout_calls) == 1, popout_calls
    assert popout_calls[0][1] == ""
    assert main_calls == [], main_calls


def test_image_unavailable_after_popout_text_sent_skips_main_window():
    funcs = _funcs()
    body = funcs["_send_one_body"]
    main_calls = []
    popout_calls = []

    def _sentinel(name, value):
        def _fn(*_a, **_k):
            main_calls.append(name)
            return value
        return _fn

    for name, value in (
        ("_前台窗口", 0),
        ("_发送遥测", 0),
        ("_固定窗口", None),
        ("_快照窗口", {}),
        ("_守护最小化", None),
        ("_ensure_wechat_ready", True),
        ("get_gui", None),
        ("_取引擎", None),
        ("_取消置顶", None),
        ("_还原窗口", None),
        ("_清空gui缓存", None),
    ):
        _set_cell(body, name, _sentinel(name, value))

    def _fake_popout(win_info, text, images, chat, chat_id, **kwargs):
        popout_calls.append((win_info, text, list(images), chat, chat_id))
        return {"ok": False, "说": "图片全部不可用", "图已发": 0}

    _set_cell(body, "_枚举微信独立子窗", lambda: [{"hwnd": 7002}])
    _set_cell(body, "_last_image_ts", lambda *_a, **_k: 0.0)
    _set_cell(body, "_独立子窗发送", _fake_popout)
    _set_cell(body, "拆条", lambda _text: ["已经发出的文字"])
    _set_cell(body, "_already_sent", lambda *_a, **_k: True)
    _set_cell(body, "_段已发过", lambda *_a, **_k: True)

    cfg = {
        "优先独立子窗": True,
        "用户活跃避让": True,
        "全屏护航": True,
        "表情包转GIF发送": True,
        "表情包GIF双帧兼容": True,
    }
    with mock.patch.object(wx_outbox, "CFG", cfg), \
            mock.patch.object(
                wx_outbox, "match_popout_window",
                lambda *_a, **_k: ({"hwnd": 7002}, "测试独立子窗")), \
            mock.patch.object(
                wx_outbox, "_会话别名", lambda _chat: [], create=True), \
            mock.patch.object(
                wx_outbox, "_会话存在", lambda _chat: True, create=True):
        res = body({
            "chat": "测试群", "chatId": "123@chatroom",
            "text": "已经发出的文字", "images": ["C:/wxbridge-test/a.png"],
            "urgent": True,
        })
    assert res == {
        "ok": False, "sendMode": "popout_fg",
        "说": "图片全部不可用", "text_sent": True,
    }, res
    assert len(popout_calls) == 1, popout_calls
    assert popout_calls[0][1] == "已经发出的文字"
    assert main_calls == [], main_calls


def test_dp13_at_popup_wechat_only_and_utf16_units():
    fake_gui = types.SimpleNamespace(
        IsWindowVisible=lambda _h: True,
        GetClassName=lambda _h: "Qt51514QWindowToolSaveBits",
        EnumWindows=lambda cb, _l: (cb(11, None), cb(22, None)),
    )
    with mock.patch.dict(sys.modules, {"win32gui": fake_gui}), \
            mock.patch.object(input_send, "window_belongs_to_wechat", lambda h: int(h) == 22):
        assert input_send._find_at_popup_hwnds() == [22]

    posted = []
    state = {"value": "", "popup": False}

    class FakeUser32:
        def ClientToScreen(self, hwnd, pt_ref):
            return 1
        def PostMessageW(self, hwnd, msg, wp, lp):
            posted.append((hwnd, msg, wp, lp))
            if msg == 0x0102 and wp == 0x40:
                state["popup"] = True
            elif msg == 0x0100 and wp == 0x0D:
                state["popup"] = False
                state["value"] = "\ufffc"
            elif (msg == 0x0102 and state["value"].startswith("\ufffc")
                    and not state.get("body_filled")):
                state["body_filled"] = True
                state["value"] += "正文😂"
            return 1

    fake_ctypes = types.ModuleType("ctypes")
    fake_ctypes.windll = types.SimpleNamespace(user32=FakeUser32())
    fake_ctypes.byref = lambda obj: obj
    fake_wt = types.ModuleType("ctypes.wintypes")
    fake_wt.POINT = lambda x, y: types.SimpleNamespace(x=x, y=y)
    fake_ctypes.wintypes = fake_wt

    class FakeRect:
        left, top, right, bottom = 10, 10, 110, 40
    class FakeEdit:
        BoundingRectangle = FakeRect()

    seq = {"popup_on": False, "popups": []}
    def _find_popups():
        if state["popup"]:
            return [8888]
        return []

    with mock.patch.dict(sys.modules, {"ctypes": fake_ctypes, "ctypes.wintypes": fake_wt}), \
            mock.patch.object(input_send, "_find_at_popup_hwnds", _find_popups), \
            mock.patch.object(input_send, "_read_at_popup_items", lambda _h: ["😀群友"]), \
            mock.patch.object(input_send, "pick_mention_candidate_index", lambda *_a: 0), \
            mock.patch.object(input_send, "read_control_value", lambda _e: state["value"]):
        ok = input_send.write_mentions_and_text_bg(
            777, FakeEdit(), ["😀群友"], "正文😂",
            log=lambda *_a: None, sleep=lambda _s: None,
            foreground_fn=lambda _h: False,
        )
    assert ok is True
    char_posts = [wp for (h, msg, wp, _lp) in posted if h == 777 and msg == 0x0102]
    assert 0xD83D in char_posts and 0xDE00 in char_posts  # 😀 in @ 筛选
    assert 0xD83D in char_posts and 0xDE02 in char_posts  # 😂 in 正文

    # 非 BMP 别名未命中时按 UTF-16 单元数退格
    posted.clear()
    state["value"] = ""
    state["popup"] = False
    state["body_filled"] = False
    state["cancel"] = False
    with mock.patch.dict(sys.modules, {"ctypes": fake_ctypes, "ctypes.wintypes": fake_wt}), \
            mock.patch.object(input_send, "_find_at_popup_hwnds", _find_popups), \
            mock.patch.object(input_send, "_read_at_popup_items", lambda _h: []), \
            mock.patch.object(input_send, "read_control_value", lambda _e: state["value"]):
        ok2 = input_send.write_mentions_and_text_bg(
            777, FakeEdit(), ["😀"], "hello",
            log=lambda *_a: None, sleep=lambda _s: None,
            foreground_fn=lambda _h: False,
        )
    assert ok2 is False
    back_target = [1 for (h, msg, wp, _lp) in posted
                   if h == 777 and msg == 0x0100 and wp == 0x08]
    assert len(back_target) == 3  # '@' + UTF-16 代理对两个单元

    # 正文写入被取消/用户抢入前台时中止且不调用清框（无退格/Esc）
    posted.clear()
    state["value"] = ""
    state["popup"] = False
    state["body_filled"] = False
    state["cancel"] = False
    def _cancel_after_mention():
        return state["value"].count("\ufffc") > 0
    with mock.patch.dict(sys.modules, {"ctypes": fake_ctypes, "ctypes.wintypes": fake_wt}), \
            mock.patch.object(input_send, "_find_at_popup_hwnds", _find_popups), \
            mock.patch.object(input_send, "_read_at_popup_items", lambda _h: ["😀群友"]), \
            mock.patch.object(input_send, "pick_mention_candidate_index", lambda *_a: 0), \
            mock.patch.object(input_send, "read_control_value", lambda _e: state["value"]):
        ok3 = input_send.write_mentions_and_text_bg(
            777, FakeEdit(), ["😀群友"], "正文很长",
            log=lambda *_a: None, sleep=lambda _s: None,
            cancel_check=_cancel_after_mention,
            foreground_fn=lambda _h: False,
        )
    assert ok3 is False
    assert not any(msg == 0x0100 and wp == 0x08 for (h, msg, wp, _lp) in posted if h == 777)


def test_dp13_clipboard_alloc_before_open_and_unlock_finally():
    from PIL import Image
    td = tempfile.mkdtemp(prefix="wx-deep-clip-")
    png = os.path.join(td, "a.png")
    Image.new("RGB", (4, 4), (1, 2, 3)).save(png, format="PNG")
    try:
        for func, arg in ((input_send.put_image_dib, png),):
            events = []
            class _Fn:
                def __init__(self, name, ret):
                    self.name = name
                    self.ret = ret
                    self.argtypes = None
                    self.restype = None
                def __call__(self, *a):
                    events.append((self.name, a))
                    return self.ret(*a) if callable(self.ret) else self.ret
            class U32:
                OpenClipboard = _Fn("open", 1)
                EmptyClipboard = _Fn("empty", 1)
                SetClipboardData = _Fn("set", 1)
                CloseClipboard = _Fn("close", 1)
                RegisterClipboardFormatW = _Fn("reg", 0)
            class K32:
                GlobalAlloc = _Fn("alloc", 1234)
                GlobalLock = _Fn("lock", 5678)
                GlobalUnlock = _Fn("unlock", 1)
                GlobalFree = _Fn("free", 0)
            import ctypes as real_ctypes
            with mock.patch.object(input_send, "_priv_user32", lambda: U32()), \
                    mock.patch.object(input_send, "_priv_kernel32", lambda: K32()), \
                    mock.patch.object(real_ctypes, "memmove", lambda *_a: None):
                assert func(png, log=lambda *_a: None) is True
            names = [e[0] for e in events]
            assert names.index("alloc") < names.index("open")
            assert names.index("lock") < names.index("unlock") < names.index("open")

        events = []
        class _Fn2:
            def __init__(self, name, ret):
                self.name = name
                self.ret = ret
                self.argtypes = None
                self.restype = None
            def __call__(self, *a):
                events.append((self.name, a))
                return self.ret(*a) if callable(self.ret) else self.ret
        class U32B:
            OpenClipboard = _Fn2("open", 1)
            EmptyClipboard = _Fn2("empty", 1)
            SetClipboardData = _Fn2("set", 1)
            CloseClipboard = _Fn2("close", 1)
            RegisterClipboardFormatW = _Fn2("reg", 99)
        class K32B:
            GlobalAlloc = _Fn2("alloc", lambda *_a: 1234)
            GlobalLock = _Fn2("lock", lambda *_a: 5678)
            GlobalUnlock = _Fn2("unlock", 1)
            GlobalFree = _Fn2("free", 0)
        gif = os.path.join(td, "a.gif")
        with open(gif, "wb") as f:
            f.write(b"GIF89a")
        import ctypes as real_ctypes
        with mock.patch.object(input_send, "_priv_user32", lambda: U32B()), \
                mock.patch.object(input_send, "_priv_kernel32", lambda: K32B()), \
                mock.patch.object(real_ctypes, "memmove", lambda *_a: None):
            assert input_send.put_file_hdrop(gif, log=lambda *_a: None) is True
        names = [e[0] for e in events]
        assert names.index("alloc") < names.index("open")
        assert names.index("unlock") < names.index("open")
    finally:
        for p in (png, os.path.join(td, "a.gif")):
            try:
                os.unlink(p)
            except OSError:
                pass
        try:
            os.rmdir(td)
        except OSError:
            pass


def test_dp15_fallback_dynamic_root_atomic_cursor_chat_extract_and_limit():
    funcs = _funcs()
    assert funcs["FALLBACK_OFF"] is True
    old_home = os.environ.get("DSH_HOME")
    try:
        root1 = tempfile.mkdtemp(prefix="wx-fb1-")
        root2 = tempfile.mkdtemp(prefix="wx-fb2-")
        for root, wname, sname in ((root1, "w1", "s1"), (root2, "w2", "s2")):
            ws = os.path.join(root, "sessions", wname)
            os.makedirs(os.path.join(ws, sname), exist_ok=True)
            with open(os.path.join(ws, sname, "session.v4.jsonl.zstd"), "wb") as f:
                f.write(b"x")
        os.environ["DSH_HOME"] = root1
        p1 = funcs["_最新会话文件"]()
        assert p1 and p1.startswith(root1)
        os.environ["DSH_HOME"] = root2
        p2 = funcs["_最新会话文件"]()
        assert p2 and p2.startswith(root2)
    finally:
        if old_home is not None:
            os.environ["DSH_HOME"] = old_home

    tmp_state = os.path.join(tempfile.mkdtemp(prefix="wx-fbstate-"), "fallback_state.json")
    _set_cell(funcs["_写兜底游标"], "FALLBACK_STATE", tmp_state)
    funcs["_写兜底游标"](42)
    assert json.load(open(tmp_state, encoding="utf-8"))["seq"] == 42
    assert not os.path.exists(tmp_state + ".tmp")
    funcs["_写兜底游标"](0)

    raw_lines = [
        json.dumps({"type": "user/message", "seq": 1, "data": {
            "source": {"kind": "wechat", "chat_name": "目标聊天"},
            "message": {"content": [{"type": "text", "text": "你好"}]},
        }}, ensure_ascii=False),
        json.dumps({"type": "assistant/message", "seq": 2, "data": {
            "message": {"content": [{"type": "text", "text": "回复正文"}]},
        }}, ensure_ascii=False),
    ]
    raw = ("\n".join(raw_lines) + "\n").encode("utf-8")
    class _Reader:
        def __init__(self, data):
            self.bio = io.BytesIO(data)
        def read(self, n=-1):
            return self.bio.read(n)
    fake_zstd = types.ModuleType("zstandard")
    fake_zstd.ZstdDecompressor = lambda: types.SimpleNamespace(
        stream_reader=lambda _f: _Reader(raw))
    dummy_path = os.path.join(os.path.dirname(tmp_state), "session.v4.jsonl.zstd")
    with open(dummy_path, "wb") as f:
        f.write(b"x")
    with mock.patch.dict(sys.modules, {"zstandard": fake_zstd}):
        res = funcs["_解析兜底"](dummy_path)
        assert res and res["seq"] == 2 and res["chat"] == "目标聊天"

        # 无聊天名：跳过不盲猜
        no_chat = json.dumps({"type": "user/message", "seq": 1, "data": {
            "source": {"kind": "wechat"},
        }}, ensure_ascii=False)
        raw2 = (no_chat + "\n" + raw_lines[1] + "\n").encode("utf-8")
        fake_zstd.ZstdDecompressor = lambda: types.SimpleNamespace(
            stream_reader=lambda _f: _Reader(raw2))
        assert funcs["_解析兜底"](dummy_path) is None

        # 解压流超 16MB 上限：直接拒绝
        class _Flood:
            def __init__(self):
                self.n = 0
            def read(self, _n):
                self.n += 1
                return b"a" * (1024 * 1024) if self.n <= 18 else b""
        fake_zstd.ZstdDecompressor = lambda: types.SimpleNamespace(
            stream_reader=lambda _f: _Flood())
        assert funcs["_解析兜底"](dummy_path) is None


if __name__ == "__main__":
    import traceback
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
                traceback.print_exc()
    print("---- %d passed, %d failed" % (passed, fails))
    sys.exit(1 if fails else 0)
