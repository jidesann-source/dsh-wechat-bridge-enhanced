# -*- coding: utf-8 -*-
"""2026-12-19 回归：虚拟屏泊车防拉回 + 非微信前台键盘专属避让。"""

import inspect
import os
import sys
import tempfile
import time
import types
from unittest import mock

_HOME = tempfile.mkdtemp(prefix="wx-park-typing-guard-")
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
import wx_win.monitors as monitors  # noqa: E402


def _virtual_monitor():
    return {
        "device_name": r"\\.\DISPLAY20",
        "adapter_name": "Virtual Display Driver",
        "monitor_name": "Generic PnP Monitor",
        "device_id": r"MONITOR\MTT1337",
        "is_primary": False,
        "monitor_rect": (5132, 1466, 6532, 2300),
        "work_rect": (5132, 1466, 6532, 2300),
        "dpi": 96,
    }


def _run_park(rect_after_setpos, *, is_main=False, iconic=False):
    """驱动 park_window_to_monitor；rect_after_setpos(call_no,x,y,w,h) 返回落位回读。"""
    monitor = _virtual_monitor()
    state = {
        "rect": (100, 100, 860, 780),
        "setpos_calls": [],
        "placement_calls": [],
        "sleeps": [],
        "logs": [],
    }

    class FakeWin32Gui:
        @staticmethod
        def IsWindow(_h):
            return True

        @staticmethod
        def IsIconic(_h):
            return bool(iconic)

        @staticmethod
        def IsWindowVisible(_h):
            return True

        @staticmethod
        def GetWindowRect(_h):
            return state["rect"]

        @staticmethod
        def SetWindowPos(h, z, x, y, w, height, flags):
            state["setpos_calls"].append((h, z, x, y, w, height, flags))
            state["rect"] = rect_after_setpos(
                len(state["setpos_calls"]), x, y, w, height)

    fake_win32con = types.SimpleNamespace(
        HWND_BOTTOM=1, SWP_NOACTIVATE=0x0010)
    fake_time = types.SimpleNamespace(
        sleep=lambda sec: state["sleeps"].append(sec),
        monotonic=time.monotonic,
    )

    def _spy_normal(h, x, y, width, height, log=None):
        state["placement_calls"].append((h, x, y, width, height))
        return True

    with mock.patch.dict(sys.modules, {
            "win32gui": FakeWin32Gui, "win32con": fake_win32con}), \
            mock.patch.object(monitors, "time", fake_time), \
            mock.patch.object(monitors, "_window_dpi", lambda _h: 96), \
            mock.patch.object(monitors, "_update_normal_position", _spy_normal):
        ok = wx_window.park_window_to_monitor(
            555, monitor, cfg={"副屏常驻": True}, slot_index=0,
            is_main=is_main, fg_hwnd=999,
            log=state["logs"].append, verbose=True)
    return ok, state


def test_visible_popout_park_skips_setwindowplacement():
    ok, state = _run_park(
        lambda _n, x, y, w, h: (x, y, x + w, y + h), is_main=False)
    assert ok is True
    assert len(state["setpos_calls"]) == 1
    assert state["placement_calls"] == [], "可见独立子窗绝不能调 SetWindowPlacement"
    assert state["sleeps"] == []
    assert any(s.startswith("🪟 虚拟屏优先泊车：") for s in state["logs"])
    assert not any("被拉回/偏离" in s for s in state["logs"])


def test_park_retries_once_after_dpi_reflow_and_succeeds():
    def _after(call_no, x, y, w, h):
        if call_no == 1:
            # 模拟 Qt 处理 WM_DPICHANGED 后把子窗拉回主屏
            return (100, 100, 860, 780)
        return (x, y, x + w, y + h)

    ok, state = _run_park(_after, is_main=False)
    assert ok is True
    assert len(state["setpos_calls"]) == 2
    assert state["placement_calls"] == []
    assert state["sleeps"] == [0.05]
    assert any(s.startswith("🪟 虚拟屏优先泊车：") for s in state["logs"])
    assert not any("被拉回/偏离" in s for s in state["logs"])


def test_park_warns_and_fails_when_second_place_still_misplaced():
    ok, state = _run_park(
        lambda _n, _x, _y, _w, _h: (100, 100, 860, 780), is_main=False)
    assert ok is False
    assert len(state["setpos_calls"]) == 2
    assert state["placement_calls"] == []
    assert state["sleeps"] == [0.05]
    warns = [s for s in state["logs"] if "⚠ 虚拟屏泊车后窗口被拉回/偏离" in s]
    assert warns, state["logs"]
    assert "实际=" in warns[0] and "移前=" in warns[0]
    assert not any("虚拟屏优先泊车：" in s for s in state["logs"])


def test_iconic_or_main_window_still_updates_normal_position():
    # 正常可见的独立子窗跳过 SetWindowPlacement；最小化的子窗仍允许修正 rcNormalPosition。
    ok_iconic, st_iconic = _run_park(
        lambda _n, x, y, w, h: (x, y, x + w, y + h),
        is_main=False, iconic=True)
    assert ok_iconic is True and len(st_iconic["placement_calls"]) == 1
    ok_main, st_main = _run_park(
        lambda _n, x, y, w, h: (x, y, x + w, y + h), is_main=True)
    assert ok_main is True and len(st_main["placement_calls"]) == 1


def test_keyboard_idle_fallback_ready_no_keys_and_elapsed():
    old = dict(guards._KB_HOOK_STATE)
    try:
        guards._KB_HOOK_STATE.update(ready=False, last_ts=None)
        assert guards.get_keyboard_idle_ms(lambda: 4321) == 4321

        guards._KB_HOOK_STATE.update(ready=True, last_ts=None)
        assert guards.get_keyboard_idle_ms(lambda: 4321) == 10 ** 9

        guards._KB_HOOK_STATE["last_ts"] = 998.5
        with mock.patch.object(guards.time, "monotonic", lambda: 1000.0):
            assert guards.get_keyboard_idle_ms(lambda: 4321) == 1500
    finally:
        guards._KB_HOOK_STATE.clear()
        guards._KB_HOOK_STATE.update(old)


def test_keyboard_hook_ignores_injected_mouse_and_non_down():
    old = dict(guards._KB_HOOK_STATE)
    try:
        guards._KB_HOOK_STATE.update(ready=True, last_ts=None)
        # 注入按键绝不刷新（避免桥接自己 SendKeys 重置用户键盘 idle）
        assert guards._kb_hook_record(0, 0x0100, 0x00000010, now=10.0) is False
        assert guards._KB_HOOK_STATE["last_ts"] is None
        assert guards._kb_hook_record(0, 0x0104, 0x00000012, now=11.0) is False
        assert guards._KB_HOOK_STATE["last_ts"] is None
        # 鼠标移动（非 KEYDOWN/SYSKEYDOWN）不刷新
        assert guards._kb_hook_record(0, 0x0200, 0, now=12.0) is False
        assert guards._KB_HOOK_STATE["last_ts"] is None
        # 真实物理键 KEYDOWN / SYSKEYDOWN 刷新
        assert guards._kb_hook_record(0, 0x0100, 0, now=13.0) is True
        assert guards._KB_HOOK_STATE["last_ts"] == 13.0
        assert guards._kb_hook_record(0, 0x0104, 0, now=14.0) is True
        assert guards._KB_HOOK_STATE["last_ts"] == 14.0
        # 负数 nCode 必须原样传给 CallNextHookEx，不处理
        assert guards._kb_hook_record(-1, 0x0100, 0, now=15.0) is False
        assert guards._KB_HOOK_STATE["last_ts"] == 14.0
    finally:
        guards._KB_HOOK_STATE.clear()
        guards._KB_HOOK_STATE.update(old)


def test_fastpath_non_wechat_defer_cap_15_seconds():
    assert wx_window.should_defer_fastpath(
        False, 100, False, fast_idle_ms=2500, wechat_idle_ms=4000,
        defer_elapsed_sec=0.0, max_non_wechat_defer_sec=15.0,
    )[0] is True
    assert wx_window.should_defer_fastpath(
        False, 100, False, fast_idle_ms=2500, wechat_idle_ms=4000,
        defer_elapsed_sec=14.9, max_non_wechat_defer_sec=15.0,
    )[0] is True
    assert wx_window.should_defer_fastpath(
        False, 100, False, fast_idle_ms=2500, wechat_idle_ms=4000,
        defer_elapsed_sec=15.0, max_non_wechat_defer_sec=15.0,
    ) == (False, "")
    # 微信前台 / IME 激活时不享受 15s 兜底
    assert wx_window.should_defer_fastpath(
        False, 100, True, fast_idle_ms=2500, wechat_idle_ms=4000,
        defer_elapsed_sec=15.0, max_non_wechat_defer_sec=15.0,
    )[0] is True
    assert wx_window.should_defer_fastpath(
        True, 100, False, fast_idle_ms=2500, wechat_idle_ms=4000,
        defer_elapsed_sec=15.0, max_non_wechat_defer_sec=15.0,
    )[0] is True


def test_outbox_non_wechat_threshold_default_and_override():
    funcs = wx_outbox.install_outbox(None)
    old_cfg = wx_outbox.CFG
    try:
        wx_outbox.CFG = {"用户活跃避让": True}
        assert funcs["_快通道非微信打字阈值"]() == 2500
        wx_outbox.CFG = {"用户活跃避让": True, "快通道非微信打字毫秒": 1800}
        assert funcs["_快通道非微信打字阈值"]() == 1800
        wx_outbox.CFG = {"用户活跃避让": True, "快通道非微信打字毫秒": "坏值"}
        assert funcs["_快通道非微信打字阈值"]() == 2500
    finally:
        wx_outbox.CFG = old_cfg


def test_outbox_fastpath_keyboard_source_and_15s_cap_wiring():
    with open(os.path.join(BRIDGE, "wx_outbox.py"), encoding="utf-8") as f:
        src = f.read()
    assert "get_keyboard_idle_ms" in src
    assert "_快idle = _取idle_ms() if _快fg是微信 else _取键盘idle_ms()" in src
    assert 'CFG.get("快通道非微信避让上限秒", 15.0)' in src
    assert "keyboard_idle_ms_fn=_取键盘idle_ms" in src
    # 既有的全屏护航顺序不变：先独立子窗纯文字快通道，再 detect_fullscreen_app。
    assert src.index("_尝试独立子窗纯文字快通道()") < src.index("detect_fullscreen_app(log)")


def test_wechat_bridge_dpi_early_and_keyboard_monitor_lifecycle():
    with open(os.path.join(BRIDGE, "wechat_bridge.py"), encoding="utf-8") as f:
        src = f.read()
    idx_dpi = src.index("_enable_dpi()")
    assert idx_dpi < src.index("from wx_batch import")
    assert idx_dpi < src.index("from wx_window import")
    assert "from wx_win.monitors import enable_per_monitor_dpi_awareness" in src
    idx_start = src.index("start_keyboard_activity_monitor(log)")
    assert idx_start < src.index("threading.Thread(target=wo.outbox_loop")
    assert "stop_keyboard_activity_monitor()" in src
    assert src.index("stop_keyboard_activity_monitor()") > idx_start


def test_send_via_popout_window_keyboard_idle_optional_param_default_none():
    sig = inspect.signature(wx_window.send_via_popout_window)
    assert "keyboard_idle_ms_fn" in sig.parameters
    assert sig.parameters["keyboard_idle_ms_fn"].default is None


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
