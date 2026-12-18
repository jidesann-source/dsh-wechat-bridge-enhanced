# -*- coding: utf-8 -*-
"""Deep audit R4.5 Wave A2 回归：input_send / process_main 边界修复。"""

import os
import sys
import time
import types
from contextlib import nullcontext
from unittest import mock

os.environ.setdefault("PYTHONUTF8", "1")
os.environ.setdefault("PYTHONIOENCODING", "utf-8")

HERE = os.path.dirname(os.path.abspath(__file__))
BRIDGE = os.path.abspath(os.path.join(HERE, "..", "bridge"))
if BRIDGE not in sys.path:
    sys.path.insert(0, BRIDGE)

import wx_window  # noqa: E402
from wx_win import guards  # noqa: E402
from wx_win import input_send  # noqa: E402
from wx_win import monitors as wx_monitors  # noqa: E402
from wx_win import process_main  # noqa: E402


class FakeVP:
    def __init__(self, value=""):
        self.Value = value
        self.set_values = []

    def SetValue(self, value):
        self.set_values.append(value)
        self.Value = value


class FakeEdit:
    Name = "示例测试群"

    def __init__(self, value=""):
        self.pattern = FakeVP(value)
        self.keys = []
        self.focus_calls = []

    def GetValuePattern(self):
        return self.pattern

    def SendKeys(self, keys, waitTime=0.05):
        self.keys.append(keys)

    def SetFocus(self):
        self.focus_calls.append(1)

    def Exists(self, *_a, **_k):
        return True


class FakeRoot:
    ClassName = "mmui::ChatSingleWindow"
    AutomationId = "ChatSingleWindow-1"
    Name = "示例测试群"

    def __init__(self, edit):
        self._edit = edit

    def EditControl(self, AutomationId=None):
        return self._edit if AutomationId == "chat_input_field" else None

    def GetChildren(self):
        return []


class FakeSendUser32:
    def __init__(self, fg=999):
        self.fg = fg

    def GetForegroundWindow(self):
        return self.fg

    def IsWindow(self, _hwnd):
        return True

    def SetForegroundWindow(self, hwnd):
        self.fg = hwnd


def _run_send(*, text="", images=(), allow_focus_fallback=True,
              cfg=None, edit=None, user32=None, win_state=None,
              paste_placeholder=False, **call_kwargs):
    edit = edit or FakeEdit()
    user32 = user32 or FakeSendUser32()
    win_state = win_state or {"visible": True, "iconic": False}
    logs = []

    orig_sendkeys = edit.SendKeys

    def _sendkeys(keys, waitTime=0.05):
        orig_sendkeys(keys, waitTime=waitTime)
        if keys == "{Ctrl}v" and paste_placeholder:
            edit.pattern.Value = "\uFFFC"
        elif keys == "{Enter}":
            edit.pattern.Value = ""

    edit.SendKeys = _sendkeys
    root = FakeRoot(edit)
    fake_auto = types.SimpleNamespace(ControlFromHandle=lambda _h: root)
    fake_win32con = types.SimpleNamespace(SW_SHOWNOACTIVATE=4)
    fake_win32gui = types.SimpleNamespace(
        IsWindow=lambda _h: True,
        IsIconic=lambda _h: win_state["iconic"],
        IsWindowVisible=lambda _h: win_state["visible"],
        GetWindowText=lambda _h: "示例测试群",
        ShowWindow=lambda *_a: None,
    )
    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=user32))
    kwargs = dict(
        log=lambda *a: logs.append(" ".join(str(x) for x in a)),
        cfg=cfg if cfg is not None else {"副屏常驻": False},
        sleep=lambda _s: None,
        split_text=lambda _t: [s for s in str(_t or "").split("\n") if s],
        wait_text_landed=lambda _seg, _timeout: True,
        ime_active_fn=lambda: (False, ""),
        idle_ms_fn=lambda: 10000,
        foreground_fn=lambda _h: False,
        draft_fn=lambda _e: False,
        clipboard_guard=lambda: nullcontext(),
    )
    kwargs.update(call_kwargs)
    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
        "ctypes": fake_ctypes,
    }), mock.patch.object(input_send, "window_belongs_to_wechat", lambda _h: False):
        res = input_send.send_via_popout_window(
            {"hwnd": 777, "title": "示例测试群",
             "class_name": "mmui::ChatSingleWindow"},
            text, list(images), "示例测试群", "", **kwargs
        )
    return res, edit, logs, user32


# ---------------------------------------------------------------------------
# R5-08：多段发送取消不得假报全文本已发完
# ---------------------------------------------------------------------------

def test_r5_08_cancel_after_first_segment_does_not_claim_text_sent():
    cancelled = {"v": False}

    def _post_enter(_h, ed):
        ed.pattern.Value = ""
        return True

    def _on_text_sent(seg):
        if seg == "第一段":
            cancelled["v"] = True

    res, edit, _logs, _u32 = _run_send(
        text="第一段\n第二段",
        allow_focus_fallback=False,
        post_enter_fn=_post_enter,
        on_text_sent=_on_text_sent,
        cancel_check=lambda: cancelled["v"],
    )
    assert res.get("cancelled") is True
    assert not res.get("text_sent")
    assert res["文字已发"] == 1
    assert "第二段" not in edit.pattern.set_values


def test_r5_08_cancel_after_last_segment_marks_text_completed():
    cancelled = {"v": False}

    def _post_enter(_h, ed):
        ed.pattern.Value = ""
        return True

    def _on_text_sent(seg):
        if seg == "第二段":
            cancelled["v"] = True

    res, _edit, _logs, _u32 = _run_send(
        text="第一段\n第二段",
        allow_focus_fallback=False,
        post_enter_fn=_post_enter,
        on_text_sent=_on_text_sent,
        cancel_check=lambda: cancelled["v"],
    )
    assert res.get("cancelled") is True
    assert res.get("text_sent") is True


# ---------------------------------------------------------------------------
# R5-09：_background_guard 透传 since_local_key_ms
# ---------------------------------------------------------------------------

def test_r5_09_background_guard_passes_since_local_key():
    state = {"sent_first": False}

    def _idle():
        return 200 if state["sent_first"] else 10000

    def _post_enter(_h, ed):
        ed.pattern.Value = ""
        state["sent_first"] = True
        return True

    res, _edit, _logs, _u32 = _run_send(
        text="第一段\n第二段",
        allow_focus_fallback=False,
        idle_ms_fn=_idle,
        post_enter_fn=_post_enter,
    )
    assert res["ok"] is True
    assert res["文字已发"] == 2
    assert not res.get("defer")


# ---------------------------------------------------------------------------
# R5-10：隐藏/最小化恢复前过 focus_guard；_send_segment 阶段边界取消
# ---------------------------------------------------------------------------

def test_r5_10_hidden_popout_checks_focus_guard_before_reveal():
    reveal_calls = []

    with mock.patch.object(input_send, "_reveal_hidden_main_window",
                           lambda *a, **k: reveal_calls.append(a) or True):
        res, _edit, _logs, _u32 = _run_send(
            text="不应发出",
            allow_focus_fallback=True,
            win_state={"visible": True, "iconic": True},
            idle_ms_fn=lambda: 0,
        )
    assert res.get("defer") is True
    assert reveal_calls == []
    assert res["文字已发"] == 0


def test_r5_10_send_segment_cancels_before_setvalue():
    state = {"cancel": False}

    def _fg(_h):
        state["cancel"] = True
        return False

    res, edit, _logs, _u32 = _run_send(
        text="不应写入",
        allow_focus_fallback=False,
        foreground_fn=_fg,
        cancel_check=lambda: state["cancel"],
    )
    assert res.get("cancelled") is True
    assert edit.pattern.set_values == []


def test_r5_10_send_segment_cancels_before_sendkeys_enter():
    state = {"cancel": False}

    def _post_enter(_h, _ed):
        state["cancel"] = True
        return False

    res, edit, _logs, _u32 = _run_send(
        text="不应回车",
        allow_focus_fallback=True,
        post_enter_fn=_post_enter,
        wait_text_landed=lambda _s, _t: False,
        cancel_check=lambda: state["cancel"],
    )
    assert res.get("cancelled") is True
    assert "{Enter}" not in edit.keys


# ---------------------------------------------------------------------------
# R5-14：finally 实时采样 IME / 实际 fg_hwnd / defer 不泊车 / text_sent / partial
# ---------------------------------------------------------------------------

def test_r5_14_finally_samples_ime_after_before_parking():
    state = {"after": False, "fg": 111}

    def _ime():
        return (state["after"], "late-ime")

    def _post_enter(_h, ed):
        ed.pattern.Value = ""
        return True

    def _on_text_sent(_seg):
        state["after"] = True
        state["fg"] = 222

    parks = []
    sinks = []
    user32 = FakeSendUser32(fg=111)
    with mock.patch.object(input_send, "park_window_to_monitor",
                           lambda *a, **k: parks.append((a, k)) or True), \
            mock.patch.object(input_send, "sink_window",
                              lambda *a, **k: sinks.append((a, k)) or True):
        res, _edit, _logs, _u32 = _run_send(
            text="一段",
            allow_focus_fallback=True,
            cfg={"副屏常驻": True},
            user32=user32,
            post_enter_fn=_post_enter,
            on_text_sent=_on_text_sent,
            ime_active_fn=_ime,
        )
    assert res["ok"] is True
    # 发送后 IME 已活跃：绝不能因为发送前 ime_before=False 就强行泊车
    assert parks == []
    assert len(sinks) == 1


def test_r5_14_parking_receives_actual_fg_hwnd():
    state = {"fg": 111}

    def _post_enter(_h, ed):
        ed.pattern.Value = ""
        return True

    def _on_text_sent(_seg):
        state["fg"] = 222
        user32.fg = 222

    parks = []
    user32 = FakeSendUser32(fg=111)
    with mock.patch.object(input_send, "park_window_to_monitor",
                           lambda *a, **k: parks.append((a, k)) or True), \
            mock.patch.object(input_send, "sink_window",
                              lambda *a, **k: True):
        res, _edit, _logs, _u32 = _run_send(
            text="一段",
            allow_focus_fallback=True,
            cfg={"副屏常驻": True},
            user32=user32,
            post_enter_fn=_post_enter,
            on_text_sent=_on_text_sent,
            ime_active_fn=lambda: (False, ""),
        )
    assert res["ok"] is True
    assert len(parks) == 1
    assert parks[0][1].get("fg_hwnd") == 222


def test_r5_14_defer_result_does_not_force_park():
    parks = []
    sinks = []
    with mock.patch.object(input_send, "park_window_to_monitor",
                           lambda *a, **k: parks.append((a, k)) or True), \
            mock.patch.object(input_send, "sink_window",
                              lambda *a, **k: sinks.append((a, k)) or True):
        res, _edit, _logs, _u32 = _run_send(
            text="一段",
            allow_focus_fallback=True,
            cfg={"副屏常驻": True},
            idle_ms_fn=lambda: 0,
            foreground_fn=lambda _h: False,
        )
    assert res.get("defer") is True
    assert parks == [] and sinks == []


def test_r5_14_text_sent_preserved_when_image_fails():
    res, _edit, _logs, _u32 = _run_send(
        text="文字先发",
        images=["a.png"],
        allow_focus_fallback=True,
        post_enter_fn=lambda _h, ed: (
            setattr(ed.pattern, "Value", "") or True),
        localize_image=lambda p: p,
        prepare_image=lambda p: (p, None),
        put_image_dib_fn=lambda _p: False,
    )
    assert res["文字已发"] == 1
    assert res["图已发"] == 0
    assert res["text_sent"] is True


def test_r5_14_skipped_images_marks_partial_and_lists():
    sent_images = []
    res, edit, _logs, _u32 = _run_send(
        text="",
        images=["bad.png", "good.png"],
        allow_focus_fallback=True,
        paste_placeholder=True,
        localize_image=lambda p: None if p == "bad.png" else p,
        prepare_image=lambda p: (p, None),
        put_image_dib_fn=lambda _p: True,
        has_new_image=lambda _since: True,
        on_image_sent=lambda p: sent_images.append(p),
    )
    assert res["ok"] is True
    assert res["图已发"] == 1
    assert res.get("partial") is True
    assert res.get("skipped_images") == ["bad.png"]
    assert res.get("skipped_images_count") == 1
    assert sent_images == ["good.png"]


def test_r5_14_image_enter_defer_cleans_placeholder_without_focus():
    calls = {"n": 0}

    def _idle():
        calls["n"] += 1
        # 1: 发送前遥测, 2: _background_guard, 3: 发图聚焦,
        # 4: 发图回车 → 第 4 次触发 defer
        # idle=500 明显大于刚按 Ctrl+V 的 since_local_key，不会被自身按键豁免
        return 500 if calls["n"] >= 4 else 10000

    res, edit, logs, _u32 = _run_send(
        text="",
        images=["one.png"],
        allow_focus_fallback=True,
        paste_placeholder=True,
        idle_ms_fn=_idle,
        localize_image=lambda p: p,
        prepare_image=lambda p: (p, None),
        put_image_dib_fn=lambda _p: True,
        has_new_image=lambda _since: True,
    )
    assert res.get("defer") is True
    assert edit.pattern.Value == ""
    assert "{Enter}" not in edit.keys
    assert any("清理贴图占位符" in line for line in logs)


# ---------------------------------------------------------------------------
# R5-11 / R5-15 / R5-20：process_main
# ---------------------------------------------------------------------------

class _StrongUser32:
    def __init__(self, *, is_win=True, hung=False, set_ok=True):
        self.is_win = is_win
        self.hung = hung
        self.set_ok = set_ok
        self.attached = []
        self.set_fg_calls = []
        self.bring_calls = []
        self.tid_queries = []

    def IsWindow(self, hwnd):
        return self.is_win

    def GetForegroundWindow(self):
        return 888

    def IsHungAppWindow(self, hwnd):
        return self.hung if hwnd == 888 else False

    def GetWindowThreadProcessId(self, hwnd, _pid):
        self.tid_queries.append(hwnd)
        if hwnd == 777:
            raise AssertionError("不得取目标窗口线程当调用线程")
        return 42

    def AttachThreadInput(self, me, fg, attach):
        self.attached.append((me, fg, attach))
        return 1

    def SetForegroundWindow(self, hwnd):
        self.set_fg_calls.append(hwnd)
        return 1 if self.set_ok else 0

    def BringWindowToTop(self, hwnd):
        self.bring_calls.append(hwnd)
        return 1


class _StrongKernel32:
    def __init__(self):
        self.tid = 7

    def GetCurrentThreadId(self):
        return self.tid


def test_r5_11_strong_foreground_uses_current_thread_and_returns_bool():
    u32 = _StrongUser32()
    k32 = _StrongKernel32()
    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=u32, kernel32=k32))
    with mock.patch.dict(sys.modules, {"ctypes": fake_ctypes}):
        ok = process_main.strong_foreground(777, log=lambda *_a: None)
    assert ok is True
    assert u32.attached == [(7, 42, True), (7, 42, False)]
    assert u32.set_fg_calls == [777]
    assert 777 not in u32.tid_queries

    # SetForegroundWindow 失败必须真实返回 False
    u32_fail = _StrongUser32(set_ok=False)
    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=u32_fail, kernel32=_StrongKernel32()))
    with mock.patch.dict(sys.modules, {"ctypes": fake_ctypes}):
        assert process_main.strong_foreground(
            777, log=lambda *_a: None) is False

    # 当前前台挂起 / 目标窗口不存在：直接安全失败，不调 SetForegroundWindow
    u32_hung = _StrongUser32(hung=True)
    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=u32_hung, kernel32=_StrongKernel32()))
    with mock.patch.dict(sys.modules, {"ctypes": fake_ctypes}):
        assert process_main.strong_foreground(
            777, log=lambda *_a: None) is False
    assert u32_hung.set_fg_calls == []

    u32_missing = _StrongUser32(is_win=False)
    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=u32_missing, kernel32=_StrongKernel32()))
    with mock.patch.dict(sys.modules, {"ctypes": fake_ctypes}):
        assert process_main.strong_foreground(
            777, log=lambda *_a: None) is False
    assert u32_missing.set_fg_calls == []


def test_r5_11_snapshot_restore_foreground_mock_fallback_and_safe_path():
    calls = []

    class MinimalUser32:
        current = 2002

        def GetForegroundWindow(self):
            return self.current

        def IsWindow(self, _hwnd):
            return True

        def SetForegroundWindow(self, hwnd):
            calls.append(hwnd)

    user32 = MinimalUser32()
    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=user32))
    snap = {"hwnd": 555, "foreground": 321, "visible": True, "iconic": False}
    with mock.patch.dict(sys.modules, {"ctypes": fake_ctypes}), \
            mock.patch.object(process_main, "window_belongs_to_wechat",
                              lambda h: h == 1001):
        user32.current = 2002
        process_main._snapshot_restore_foreground(snap)
        assert calls == []
        user32.current = 1001
        process_main._snapshot_restore_foreground(snap)
    assert calls == [321]

    # 完整 mock：优先走 restore_foreground_safely，不一上来直接 SetForegroundWindow
    calls.clear()
    rich_calls = []

    class RichUser32(MinimalUser32):
        current = 1001

        def GetWindowThreadProcessId(self, _h, _p):
            return 1

        def AttachThreadInput(self, *_a):
            return 1

        def SetForegroundWindow(self, hwnd):
            rich_calls.append(("direct", hwnd))

    rich = RichUser32()
    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=rich))
    with mock.patch.dict(sys.modules, {"ctypes": fake_ctypes}), \
            mock.patch.object(process_main, "window_belongs_to_wechat",
                              lambda h: h == 1001), \
            mock.patch.object(process_main, "restore_foreground_safely",
                              lambda fg, **k: rich_calls.append(("safe", fg)) or True):
        process_main._snapshot_restore_foreground(snap)
    assert rich_calls == [("safe", 321)]


def test_r5_11_restore_window_hidden_and_iconic_uses_showminnoactive():
    shown = []
    restore_calls = []
    sink_calls = []

    class FakeWin32Gui:
        @staticmethod
        def ShowWindow(hwnd, cmd):
            shown.append((hwnd, cmd))

    with mock.patch.dict(sys.modules, {"win32gui": FakeWin32Gui}), \
            mock.patch.object(process_main, "sink_window",
                              lambda h, *_a: sink_calls.append(h) or True), \
            mock.patch.object(process_main, "_snapshot_restore_foreground",
                              lambda snap: restore_calls.append(snap) or True):
        # 隐藏态：ShowWindow(0) 还原为隐藏，同时仍尝试还焦点
        process_main.restore_window(
            {"hwnd": 555, "foreground": 321, "visible": False, "iconic": False},
            {"副屏常驻": False})
        assert shown == [(555, 0)]
        assert len(restore_calls) == 1

        # 最小化态：SW_SHOWMINNOACTIVE(7)，绝不是 6
        shown.clear()
        restore_calls.clear()
        process_main.restore_window(
            {"hwnd": 555, "foreground": 321, "visible": True, "iconic": True},
            {"副屏常驻": False})
        assert shown == [(555, 7)]
        assert len(restore_calls) == 1

        shown.clear()
        restore_calls.clear()
        sink_calls.clear()
        process_main.restore_window(
            {"hwnd": 555, "foreground": 321, "visible": True, "iconic": True},
            {"副屏常驻": True})
        assert shown == [(555, 7)]
        assert sink_calls == [555]
        assert len(restore_calls) == 1


def test_r5_15_fix_window_checks_typing_reveal_and_iconic():
    setpos_calls = []
    reveal_calls = []
    state = {"visible": False, "iconic": True}

    class FakeWin32Gui:
        @staticmethod
        def IsWindowVisible(_h):
            return state["visible"]

        @staticmethod
        def IsIconic(_h):
            return state["iconic"]

        @staticmethod
        def GetWindowRect(_h):
            return (100, 100, 900, 700)

        @staticmethod
        def SetWindowPos(h, z, x, y, w, height, flags):
            setpos_calls.append((h, z, x, y, w, height, flags))

    fake_win32con = types.SimpleNamespace(
        SWP_NOACTIVATE=0x0010, SWP_NOZORDER=0x0004)

    def _reveal(hwnd, log=None):
        reveal_calls.append(hwnd)
        state["visible"] = True
        state["iconic"] = False
        return True

    with mock.patch.dict(sys.modules, {
        "win32gui": FakeWin32Gui,
        "win32con": fake_win32con,
    }), mock.patch.object(process_main, "find_main_window", lambda *_a: 777), \
            mock.patch.object(wx_monitors, "list_active_monitors", lambda: []), \
            mock.patch.object(wx_monitors, "_repair_offscreen_target",
                              lambda target, _m: target), \
            mock.patch.object(wx_monitors, "_update_normal_position",
                              lambda *_a: True), \
            mock.patch.object(process_main, "_reveal_hidden_main_window", _reveal):
        # 主人正在打字/组合：不还原、不动窗口
        with mock.patch.object(guards, "detect_ime_active",
                               lambda *_a: (False, "")), \
                mock.patch.object(guards, "get_idle_ms", lambda: 100), \
                mock.patch.object(guards, "has_typing_activity",
                                  lambda idle, ime: (True, "typing")):
            assert process_main.fix_window(
                {"固定窗口": {"左": 0, "上": 0, "宽": 800, "高": 600}},
                log=lambda *_a: None) is False
        assert reveal_calls == [] and setpos_calls == []

        # 打字检测通过，但安全还原失败：不得 SetWindowPos
        with mock.patch.object(guards, "detect_ime_active",
                               lambda *_a: (False, "")), \
                mock.patch.object(guards, "get_idle_ms", lambda: 10000), \
                mock.patch.object(guards, "has_typing_activity",
                                  lambda idle, ime: (False, "")), \
                mock.patch.object(process_main, "_reveal_hidden_main_window",
                                  lambda *_a: False):
            assert process_main.fix_window(
                {"固定窗口": {"左": 0, "上": 0, "宽": 800, "高": 600}},
                log=lambda *_a: None) is False
        assert setpos_calls == []

        # 还原后仍最小化：不得 SetWindowPos
        def _reveal_still_iconic(_hwnd, _log=None):
            state["visible"] = True
            state["iconic"] = True
            return True

        with mock.patch.object(guards, "detect_ime_active",
                               lambda *_a: (False, "")), \
                mock.patch.object(guards, "get_idle_ms", lambda: 10000), \
                mock.patch.object(guards, "has_typing_activity",
                                  lambda idle, ime: (False, "")), \
                mock.patch.object(process_main, "_reveal_hidden_main_window",
                                  _reveal_still_iconic):
            assert process_main.fix_window(
                {"固定窗口": {"左": 0, "上": 0, "宽": 800, "高": 600}},
                log=lambda *_a: None) is False
        assert setpos_calls == []

        # 正常还原后：SetWindowPos 一次
        state["visible"] = False
        state["iconic"] = True
        reveal_calls.clear()
        with mock.patch.object(guards, "detect_ime_active",
                               lambda *_a: (False, "")), \
                mock.patch.object(guards, "get_idle_ms", lambda: 10000), \
                mock.patch.object(guards, "has_typing_activity",
                                  lambda idle, ime: (False, "")), \
                mock.patch.object(process_main, "_reveal_hidden_main_window", _reveal):
            assert process_main.fix_window(
                {"固定窗口": {"左": 0, "上": 0, "宽": 800, "高": 600}},
                log=lambda *_a: None) is True
        assert reveal_calls == [777]
        assert len(setpos_calls) == 1


def test_r5_15_wechat_pids_distinguishes_failure_and_empty_set():
    old_cache = dict(process_main._PID_CACHE)
    try:
        process_main._PID_CACHE.update({"ts": 0.0, "pids": None, "ttl": 5.0})

        # psutil 不可用：返回 None 且不写入缓存
        with mock.patch.dict(sys.modules, {"psutil": None}):
            assert process_main.wechat_pids(force=True) is None
        assert process_main._PID_CACHE.get("pids") is None

        # 枚举异常：返回 None 且不写入缓存
        class _BoomPsutil:
            @staticmethod
            def process_iter(_attrs):
                raise RuntimeError("enum boom")

        with mock.patch.dict(sys.modules, {"psutil": _BoomPsutil}):
            assert process_main.wechat_pids(force=True) is None
        assert process_main._PID_CACHE.get("pids") is None

        # 枚举成功但无微信：缓存空集合并返回空集合
        class _EmptyPsutil:
            @staticmethod
            def process_iter(_attrs):
                return iter([types.SimpleNamespace(info={"pid": 1, "name": "x.exe"})])

        with mock.patch.dict(sys.modules, {"psutil": _EmptyPsutil}):
            assert process_main.wechat_pids(force=True) == set()
            assert process_main._PID_CACHE.get("pids") == set()
            # 缓存命中返回副本
            assert process_main.wechat_pids() == set()

        # 显式空集合：枚举成功但无微信 → 不放行
        assert process_main._hwnd_belongs_to_wechat(1234, set()) is False
        # None：枚举失败兜底放行
        assert process_main._hwnd_belongs_to_wechat(1234, None) is True
        with mock.patch.object(process_main, "_pid_of", lambda _h: 55):
            assert process_main._hwnd_belongs_to_wechat(1234, {55}) is True
            assert process_main._hwnd_belongs_to_wechat(1234, {66}) is False
    finally:
        process_main._PID_CACHE.clear()
        process_main._PID_CACHE.update(old_cache)


def test_r5_15_is_main_window_ready_checks_dwm_cloak_and_wait_monotonic():
    class FakeWin32Gui:
        @staticmethod
        def IsWindow(_h):
            return True

        @staticmethod
        def IsWindowVisible(_h):
            return True

        @staticmethod
        def IsIconic(_h):
            return False

        @staticmethod
        def GetWindowRect(_h):
            return (100, 100, 1080, 800)

    with mock.patch.dict(sys.modules, {"win32gui": FakeWin32Gui}):
        with mock.patch.object(process_main, "_is_window_cloaked", lambda _h: True):
            assert process_main.is_main_window_ready_for_uia(
                123, responsive_fn=lambda *_a, **_k: True) is False
        with mock.patch.object(process_main, "_is_window_cloaked", lambda _h: False):
            assert process_main.is_main_window_ready_for_uia(
                123, responsive_fn=lambda *_a, **_k: True) is True

    # wait 使用单调时钟（时间被推进后能退出）
    clock = {"t": 0.0, "mono": 0}
    fake_time = types.SimpleNamespace(
        monotonic=lambda: clock.__setitem__("mono", clock["mono"] + 1) or clock["t"])

    def _sleep(sec):
        clock["t"] += sec

    with mock.patch.object(process_main, "time", fake_time), \
            mock.patch.object(process_main, "is_main_window_ready_for_uia",
                              lambda *_a, **_k: False):
        ok = process_main.wait_main_window_ready_for_uia(
            123, timeout=0.3, interval=0.1, sleep=_sleep)
    assert ok is False
    assert clock["mono"] > 0


def test_r5_20_watch_minimized_uses_wait_and_max_lifetime():
    logs = []
    stopped = process_main.watch_minimized(123, log=lambda *a: logs.append(a),
                                           max_sec=0.05)
    assert stopped.wait(1.5) is True

    # 调用方 set() 也能立即唤醒退出
    stopped2 = process_main.watch_minimized(123, log=lambda *a: None, max_sec=120.0)
    stopped2.set()
    assert stopped2.wait(0.5) is True


# ---------------------------------------------------------------------------
# 2026-12-19：图文混发时 SetValue/还焦点等自身动作重置 idle 的窗口豁免
# ---------------------------------------------------------------------------

def test_20261219_should_defer_focus_action_self_action_windows():
    # 默认不传 self_action_windows：旧行为完全不变
    assert guards.should_defer_focus_action(
        False, 1500, False, typing_threshold_ms=4000)[0] is True
    assert guards.should_defer_focus_action(
        False, 1500, False, typing_threshold_ms=4000,
        since_local_key_ms=1500)[0] is False
    # 传入覆盖 idle 重置时刻的自身操作窗口：桥自己 SetValue 造成的 idle 重置 → 放行
    assert guards.should_defer_focus_action(
        False, 1500, False, typing_threshold_ms=4000,
        self_action_windows=[(1550.0, 1500.0)])[0] is False
    # 主人在桥操作之后又敲了键：新 idle 明显小于窗口结束距今 → 必须仍延后
    assert guards.should_defer_focus_action(
        False, 200, False, typing_threshold_ms=4000,
        self_action_windows=[(1550.0, 1500.0)])[0] is True
    # 窗口已超过自身发送宽限（> 2500ms）→ 不豁免
    assert guards.should_defer_focus_action(
        False, 3000, False, typing_threshold_ms=4000,
        self_action_windows=[(3100.0, 3000.0)])[0] is True
    # idle 明显大于窗口起始距今：不是这次操作重置的 → 不豁免
    assert guards.should_defer_focus_action(
        False, 1500, False, typing_threshold_ms=4000,
        self_action_windows=[(1000.0, 950.0)])[0] is True
    # 脏窗口数据不得抛异常
    assert guards.should_defer_focus_action(
        False, 1500, False, typing_threshold_ms=4000,
        self_action_windows=[None, ("bad", 1), (1,)])[0] is True


def test_20261219_text_then_image_self_window_prevents_typing_misjudge():
    """图文混发：文字阶段 SetValue 重置的 idle 在发图门禁时仍被自身窗口覆盖，
    不能因为 post_enter 的打点更晚而误判成主人在打字。"""
    clock = {"t": 1000.0}
    reset = {"t": None}
    sleep_log = []

    def fake_monotonic():
        return clock["t"]

    def fake_sleep(sec):
        s = float(sec)
        # 模拟 SetValue 后 UIA 读值耗时：让 post_enter 打点与早期 SetValue 间隔超过旧规则 300ms 范围
        if not sleep_log and abs(s - 0.12) < 1e-6:
            s += 1.0
        # 让发图回车前 idle 越过 4000ms 阈值，避免停在 2500~4000 的宽限边缘（真实重试也会等到这个区间外）
        if abs(s - 0.8) < 1e-6:
            s += 2.0
        sleep_log.append(s)
        clock["t"] += max(0.0, s)

    def idle_fn():
        if reset["t"] is None:
            return 10000
        return int(max(0.0, (clock["t"] - reset["t"]) * 1000.0))

    edit = FakeEdit()
    orig_set = edit.pattern.SetValue

    def recording_set(value):
        if reset["t"] is None:
            reset["t"] = clock["t"]
        orig_set(value)

    edit.pattern.SetValue = recording_set

    def post_enter(_h, ed):
        # 不重置 idle：模拟 PostMessageW 回车不是真实用户输入
        ed.pattern.Value = ""
        return True

    with mock.patch.object(input_send, "time", types.SimpleNamespace(
            monotonic=fake_monotonic, sleep=fake_sleep)):
        res, _edit, _logs, _u32 = _run_send(
            text="文字先发", images=["D:/fake/pic.png"],
            edit=edit, sleep=fake_sleep, post_enter_fn=post_enter,
            idle_ms_fn=idle_fn,
            localize_image=lambda p: p,
            prepare_image=lambda p: (p, None),
            put_image_dib_fn=lambda _p: True,
            clipboard_guard=lambda: nullcontext(),
            has_new_image=lambda _since: True,
            last_image_ts=lambda: 0.0,
            already_sent=lambda *_a, **_k: False,
            segment_sent=lambda *_a, **_k: False,
            wait_text_landed=lambda _seg, _t: True,
        )
    assert res.get("ok") is True, res
    assert res.get("文字已发") == 1 and res.get("图已发") == 1
    assert not res.get("defer")


# ---------------------------------------------------------------------------
# 2026-12-19：终审 4429f20 回归 — ValuePattern 为 None 时不得盲发后台回车
# ---------------------------------------------------------------------------

def test_20261219_value_pattern_none_does_not_trigger_post_enter():
    """GetValuePattern() 为 None 且 read_control_value() 读不到时，
    不得误置 unreadable_written 后触发 post_enter_fn 盲发回车。"""

    class _NoValuePatternEdit(FakeEdit):
        def GetValuePattern(self):
            return None

    posted = []

    def _post_enter(hwnd, _edit):
        posted.append(hwnd)
        return False

    with mock.patch.object(input_send, "read_control_value", lambda _edit: None):
        res, edit, _logs, _u32 = _run_send(
            text="不应盲发回车",
            edit=_NoValuePatternEdit(),
            post_enter_fn=_post_enter,
        )
    assert posted == []
    assert edit.pattern.set_values == []
    assert edit.keys == []
    assert res.get("ok") is False
    assert res.get("文字已发") == 0


def _main():
    tests = [
        (name, fn) for name, fn in sorted(globals().items())
        if name.startswith("test_") and callable(fn)
    ]
    failed = 0
    for name, fn in tests:
        try:
            fn()
            print("PASS", name)
        except Exception as exc:
            failed += 1
            import traceback
            print("FAIL", name)
            traceback.print_exc()
    print("\n%d passed, %d failed" % (len(tests) - failed, failed))
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(_main())
