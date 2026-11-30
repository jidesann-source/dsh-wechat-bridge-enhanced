# -*- coding: utf-8 -*-
"""微信桥窗口 / 鼠标 / 独立聊天子窗 / 沉底工具。

从 `wechat_bridge.py` 抽出来的「会碰 Windows 窗口和 UIA 的那一层」：
  - 微信进程 PID 集合、主窗口定位、固定窗口、快照 / 还原、沉底常驻
  - 独立聊天子窗（``mmui::ChatSingleWindow``）枚举与输入框定位
  - 光标记忆 / 归位、无鼠标点击补丁
  - 用户活跃检测与避让
  - 独立子窗直发（ValuePattern.SetValue 优先 + 剪贴板保护兜底）

设计约定：
  * 模块导入期间**不 import** pywin32 / uiautomation / psutil / PIL，
    所有系统调用都在函数里懒加载 —— 这样单测和嵌入式 Python 都能安全 import。
  * 不绑定主程序闭包，`log` / `cfg` 全部由调用方注入。
  * **绝不调用微信 4.2 会同步死锁的 UIA**
    ``InvokePattern.Invoke()`` / ``SelectionItemPattern.Select()``；
    退回真实点击时只做「点前记光标、点后毫秒级归位」。
"""

from __future__ import annotations

import os
import re
import time
import types
import unicodedata
from contextlib import nullcontext

from wx_batch import match_popout_window, should_defer_for_user

__all__ = [
    "WECHAT_PROCESS_NAMES",
    "WECHAT_MAIN_TITLES",
    "is_wechat_process_name",
    "wechat_pids",
    "parse_fixed_window",
    "fixed_window_target",
    "find_main_window",
    "fix_window",
    "snapshot_window",
    "restore_window",
    "sink_window",
    "watch_minimized",
    "wechat_is_foreground",
    "strong_foreground",
    "find_popout_input",
    "enum_popout_windows",
    "popout_display_names",
    "read_control_value",
    "clear_popout_input",
    "remember_cursor",
    "restore_cursor",
    "install_cursor_guard_click",
    "get_idle_ms",
    "wait_for_user_idle",
    "wait_for_user_idle_strict",
    "post_enter_background",
    "restrict_to_wechat_processes",
    "set_clipboard_text",
    "put_image_dib",
    "send_via_popout_window",
]

WECHAT_PROCESS_NAMES = ("weixin.exe", "wechat.exe")
WECHAT_MAIN_TITLES = ("微信", "Weixin", "WeChat")

_PID_CACHE = {"ts": 0.0, "pids": set(), "ttl": 5.0}


# ---------------------------------------------------------------------------
# 小工具
# ---------------------------------------------------------------------------

def _noop(*_a, **_k):
    return None


def _dsh_home():
    return os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")


def _norm(value):
    text = unicodedata.normalize("NFKC", str(value or "")).strip().lower()
    return re.sub(r"\s+", "", text)


def is_wechat_process_name(name):
    """进程名是不是微信（4.x 是 Weixin.exe，旧版是 WeChat.exe）。"""
    return str(name or "").strip().lower() in WECHAT_PROCESS_NAMES


def wechat_pids(ttl=5.0, force=False):
    """当前微信进程 PID 集合；psutil 不可用 / 查询失败时返回空集合。"""
    now = time.time()
    try:
        cached_ttl = float(ttl)
    except Exception:
        cached_ttl = 5.0
    cached = _PID_CACHE.get("pids") or set()
    if not force and now - float(_PID_CACHE.get("ts") or 0) < cached_ttl:
        return set(cached)
    out = set()
    try:
        import psutil
    except Exception:
        return out
    try:
        for proc in psutil.process_iter(["pid", "name"]):
            try:
                info = proc.info or {}
                if is_wechat_process_name(info.get("name")):
                    out.add(int(info.get("pid")))
            except Exception:
                continue
    except Exception:
        pass
    _PID_CACHE["ts"] = now
    _PID_CACHE["pids"] = set(out)
    _PID_CACHE["ttl"] = cached_ttl
    return set(out)


def _pid_of(hwnd):
    try:
        import win32process

        return int(win32process.GetWindowThreadProcessId(hwnd)[1])
    except Exception:
        return None


def _hwnd_belongs_to_wechat(hwnd, pids):
    if not pids:
        return True
    pid = _pid_of(hwnd)
    if pid is None:
        # 查不到就放行：宁可多认一个窗口，也别把真微信挡在外面
        return True
    return pid in pids


def _window_area(hwnd):
    try:
        import win32gui

        left, top, right, bottom = win32gui.GetWindowRect(hwnd)
        return max(0, right - left) * max(0, bottom - top)
    except Exception:
        return 0


# ---------------------------------------------------------------------------
# 主窗口定位 / 固定窗口 / 快照 / 还原 / 沉底
# ---------------------------------------------------------------------------

def find_main_window(log=None, pids=None):
    """按类名/标题找微信主窗口，并用微信进程 PID 集合排除同标题的别的程序。

    标题可能是「微信」「Weixin」「WeChat」（4.2 登录后变英文），类名是
    ``Qt51514QWindowIcon``（4.x 自绘）或 ``mmui::MainWindow``（热激活后）。
    """
    log = log or _noop
    try:
        import win32gui
    except Exception:
        return None
    if pids is None:
        pids = wechat_pids()
    try:
        pids = set(int(x) for x in (pids or ()))
    except Exception:
        pids = set()

    hits = []

    def _cb(hwnd, _):
        try:
            cls = win32gui.GetClassName(hwnd) or ""
            title = win32gui.GetWindowText(hwnd) or ""
            hit = ((cls.startswith("Qt51514") and title in WECHAT_MAIN_TITLES)
                   or cls == "mmui::MainWindow")
            if hit and _hwnd_belongs_to_wechat(hwnd, pids):
                hits.append(hwnd)
        except Exception:
            pass
        return True

    try:
        win32gui.EnumWindows(_cb, None)
    except Exception:
        return None

    # 机器上可能同时留着两个标题叫 WeChat 的窗口：真正的主窗是那个大的，
    # 另一个是旧进程残留的小窗。按面积筛掉小的，再优先可见的。
    big = [h for h in hits if _window_area(h) > 400 * 300]
    pool = big or hits
    try:
        visible = [h for h in pool if win32gui.IsWindowVisible(h)]
    except Exception:
        visible = []
    candidates = visible or pool
    candidates.sort(key=_window_area, reverse=True)
    return candidates[0] if candidates else None


def parse_fixed_window(value):
    """``{宽, 高, 左, 上}`` → ``(左, 上, 宽, 高)``；无效返回 None。"""
    if not value or not isinstance(value, dict):
        return None
    try:
        width = int(value.get("宽") or 0)
        height = int(value.get("高") or 0)
        left = int(value.get("左"))
        top = int(value.get("上"))
    except Exception:
        return None
    if width <= 0 or height <= 0:
        return None
    return (left, top, width, height)


def fixed_window_target(cfg=None):
    """读配置里的「固定窗口」；宿主还没重载时退回读磁盘 json。"""
    value = None
    if isinstance(cfg, dict):
        value = cfg.get("固定窗口")
    if not value:
        try:
            import json

            path = os.path.join(_dsh_home(), "wechat-bridge-config.json")
            with open(path, encoding="utf-8-sig") as f:
                value = (json.load(f) or {}).get("固定窗口")
        except Exception:
            value = None
    return parse_fixed_window(value)


def _placement_type():
    import ctypes

    if not hasattr(_placement_type, "_WP"):
        class _POINT(ctypes.Structure):
            _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]

        class _RECT(ctypes.Structure):
            _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long),
                        ("right", ctypes.c_long), ("bottom", ctypes.c_long)]

        class _WINDOWPLACEMENT(ctypes.Structure):
            _fields_ = [("length", ctypes.c_uint), ("flags", ctypes.c_uint),
                        ("showCmd", ctypes.c_uint), ("ptMinPosition", _POINT),
                        ("ptMaxPosition", _POINT), ("rcNormalPosition", _RECT)]

        _placement_type._WP = _WINDOWPLACEMENT
    return _placement_type._WP


def fix_window(cfg=None, log=None, force=False):
    """把微信主窗口摆成固定尺寸/位置（不激活、不置顶）。

    坐标偏移是「点偏、鼠标乱飞」的根。启动时强制设一次，发送前只校验，
    差超过 2px 才再设。
    """
    log = log or _noop
    target = fixed_window_target(cfg)
    if not target:
        return False
    hwnd = find_main_window(log)
    if not hwnd:
        return False
    try:
        import ctypes
        import win32con
        import win32gui

        if not win32gui.IsWindowVisible(hwnd):
            # 窗口被收进托盘/隐藏时：wechatauto 找不到它会去抓别的窗口，
            # 所以发送前先无激活地亮出来；UIA 树物化要 0.8 秒。
            win32gui.ShowWindow(hwnd, win32con.SW_SHOWNOACTIVATE)
            time.sleep(0.8)
            log("窗口被藏着，先显示出来")
        left, top, right, bottom = win32gui.GetWindowRect(hwnd)
        if (not force) and abs(left - target[0]) <= 2 and abs(top - target[1]) <= 2 \
                and abs((right - left) - target[2]) <= 2 \
                and abs((bottom - top) - target[3]) <= 2:
            return True
        win32gui.SetWindowPos(hwnd, 0, target[0], target[1], target[2], target[3],
                              win32con.SWP_NOZORDER | win32con.SWP_NOACTIVATE)
        # 只 SetWindowPos 不够：SW_RESTORE / 最小化后再恢复会按系统记的
        # 「正常位置」摆回去（常是 600×541 的窄窗口，UIA 树里没有搜索框）。
        try:
            placement = _placement_type()()
            placement.length = ctypes.sizeof(placement)
            user32 = ctypes.windll.user32
            if user32.GetWindowPlacement(hwnd, ctypes.byref(placement)):
                placement.rcNormalPosition.left = target[0]
                placement.rcNormalPosition.top = target[1]
                placement.rcNormalPosition.right = target[0] + target[2]
                placement.rcNormalPosition.bottom = target[1] + target[3]
                placement.showCmd = 1          # SW_SHOWNORMAL
                user32.SetWindowPlacement(hwnd, ctypes.byref(placement))
        except Exception as exc:
            log("窗口正常位置没改写成功：", repr(exc))
        log("窗口定位：%dx%d @ (%d,%d)%s" % (
            target[2], target[3], target[0], target[1],
            "（启动设一次）" if force else ""))
        return True
    except Exception as exc:
        log("窗口定位失败：", repr(exc))
        return False


def snapshot_window(log=None):
    """记下发送前窗口长什么样：句柄、是否最小化、当时的前台窗口。"""
    snap = {"hwnd": None, "iconic": False, "foreground": None, "visible": True}
    try:
        import ctypes
        import win32gui

        hwnd = find_main_window(log)
        if not hwnd:
            return snap
        snap["hwnd"] = hwnd
        snap["iconic"] = bool(win32gui.IsIconic(hwnd))
        snap["visible"] = bool(win32gui.IsWindowVisible(hwnd))
        snap["foreground"] = ctypes.windll.user32.GetForegroundWindow() or None
    except Exception:
        pass
    return snap


def sink_window(hwnd, log=None):
    """把窗口沉到 Z 序底部常驻：不激活、不动位置、不挡主屏、UIA 树保持活跃。"""
    log = log or _noop
    if not hwnd:
        return False
    try:
        import win32con
        import win32gui

        if not win32gui.IsWindow(hwnd):
            return False
        if win32gui.IsIconic(hwnd):
            # 最小化状态直接 SetWindowPos 不会还原，先无激活地显示出来
            win32gui.ShowWindow(hwnd, win32con.SW_SHOWNOACTIVATE)
            time.sleep(0.15)
        win32gui.SetWindowPos(
            hwnd, win32con.HWND_BOTTOM, 0, 0, 0, 0,
            win32con.SWP_NOMOVE | win32con.SWP_NOSIZE | win32con.SWP_NOACTIVATE)
        return True
    except Exception as exc:
        log("窗口沉底失败（不影响发送）：", repr(exc))
        return False


def restore_window(snap, cfg=None, log=None):
    """把窗口状态还回去；副屏常驻开着时沉底常驻而不是收回托盘。"""
    log = log or _noop
    if not snap:
        return
    cfg = cfg if isinstance(cfg, dict) else {}
    try:
        import ctypes
        import win32gui

        hwnd = snap.get("hwnd")
        if not hwnd:
            return
        if cfg.get("副屏常驻", True):
            sink_window(hwnd, log)
            fg = snap.get("foreground")
            try:
                current = ctypes.windll.user32.GetForegroundWindow()
                if fg and fg != current and ctypes.windll.user32.IsWindow(fg):
                    ctypes.windll.user32.SetForegroundWindow(fg)
            except Exception:
                pass
            return
        if not snap.get("visible", True):
            win32gui.ShowWindow(hwnd, 0)          # SW_HIDE
            return
        if snap.get("iconic"):
            win32gui.ShowWindow(hwnd, 6)          # SW_MINIMIZE
            return
        fg = snap.get("foreground")
        current = ctypes.windll.user32.GetForegroundWindow()
        if fg and fg != current and ctypes.windll.user32.IsWindow(fg):
            try:
                ctypes.windll.user32.SetForegroundWindow(fg)
            except Exception:
                pass
    except Exception:
        pass


def watch_minimized(hwnd, log=None):
    """发送期间盯着窗口有没有被拉起来（只记录，不动手），返回停止 Event。"""
    import threading

    log = log or _noop
    stopped = threading.Event()

    def _run():
        reported = False
        while not stopped.is_set():
            try:
                import win32gui

                if hwnd and win32gui.IsWindow(hwnd) and not win32gui.IsIconic(hwnd):
                    if not reported:
                        log("窗口被拉起来了（发送过程中）")
                        reported = True
            except Exception:
                pass
            time.sleep(0.25)

    threading.Thread(target=_run, daemon=True).start()
    return stopped


def wechat_is_foreground(log=None):
    """微信此刻是不是前台窗口；全局回车只在前台时才敢按。"""
    try:
        import ctypes

        hwnd = find_main_window(log)
        return bool(hwnd) and ctypes.windll.user32.GetForegroundWindow() == hwnd
    except Exception:
        return False


def strong_foreground(hwnd, log=None):
    """把窗口真正顶到前台（AttachThreadInput 绕过前台锁定）。"""
    log = log or _noop
    try:
        import ctypes

        user32 = ctypes.windll.user32
        fg = user32.GetForegroundWindow()
        tid_fg = user32.GetWindowThreadProcessId(fg, None)
        tid_me = user32.GetWindowThreadProcessId(hwnd, None)
        attached = False
        if tid_fg and tid_me and tid_fg != tid_me:
            attached = bool(user32.AttachThreadInput(tid_me, tid_fg, True))
        try:
            user32.SetForegroundWindow(hwnd)
            user32.BringWindowToTop(hwnd)
        finally:
            if attached:
                user32.AttachThreadInput(tid_me, tid_fg, False)
        return True
    except Exception as exc:
        log("强设前台失败：", repr(exc))
        return False


# ---------------------------------------------------------------------------
# 独立聊天子窗
# ---------------------------------------------------------------------------

def find_popout_input(root):
    """从独立窗根控件找 chat_input_field；新版点分 AutomationId 用 BFS 兜底。"""
    if root is None:
        return None
    try:
        edit = root.EditControl(AutomationId="chat_input_field")
        if edit is not None and edit.Exists(0.3, 0.1):
            return edit
    except Exception:
        pass
    try:
        queue = [(root, 0)]
        seen = 0
        while queue and seen < 500:
            current, depth = queue.pop(0)
            if depth >= 32:
                continue
            try:
                children = current.GetChildren() or []
            except Exception:
                children = []
            for child in children:
                seen += 1
                try:
                    automation_id = str(getattr(child, "AutomationId", "") or "")
                except Exception:
                    automation_id = ""
                if "chat_input_field" in automation_id:
                    return child
                queue.append((child, depth + 1))
    except Exception:
        pass
    return None


def enum_popout_windows(log=None):
    """枚举 Weixin.exe / WeChat.exe 的顶层独立聊天子窗（只读，不抢前台）。"""
    log = log or _noop
    out = []
    try:
        import psutil
        import uiautomation as auto
        import win32gui
        import win32process
    except Exception:
        return out

    def _cb(hwnd, _):
        try:
            if not win32gui.IsWindowVisible(hwnd):
                return True
            class_hint = win32gui.GetClassName(hwnd) or ""
            if class_hint == "mmui::MainWindow":
                return True
            _, pid = win32process.GetWindowThreadProcessId(hwnd)
            try:
                process_name = psutil.Process(pid).name().lower()
            except Exception:
                return True
            if not is_wechat_process_name(process_name):
                return True
            root = auto.ControlFromHandle(hwnd)
            if root is None:
                return True
            try:
                class_name = str(getattr(root, "ClassName", "") or "") or class_hint
            except Exception:
                class_name = class_hint
            if class_name == "mmui::MainWindow":
                return True
            try:
                automation_id = str(getattr(root, "AutomationId", "") or "")
            except Exception:
                automation_id = ""
            if class_name != "mmui::ChatSingleWindow" \
                    and not automation_id.startswith("ChatSingleWindow"):
                return True
            edit = find_popout_input(root)
            try:
                title = str(win32gui.GetWindowText(hwnd) or "")
            except Exception:
                title = ""
            if not title:
                try:
                    title = str(getattr(root, "Name", "") or "")
                except Exception:
                    title = ""
            input_name = ""
            if edit is not None:
                try:
                    input_name = str(getattr(edit, "Name", "") or "")
                except Exception:
                    input_name = ""
            out.append({
                "hwnd": int(hwnd),
                "class_name": class_name,
                "title": title,
                "automation_id": automation_id,
                "input_name": input_name,
            })
        except Exception:
            pass
        return True

    try:
        win32gui.EnumWindows(_cb, None)
    except Exception:
        pass
    deduped = {}
    for window in out:
        deduped[window.get("hwnd")] = window
    return list(deduped.values())


def popout_display_names(windows):
    """给健康快照用的子窗名字列表（窗口标题优先，其次输入框名/句柄）。"""
    out = []
    for window in windows or []:
        if not isinstance(window, dict):
            continue
        name = str(window.get("title") or window.get("input_name")
                   or window.get("automation_id") or "").strip()
        if not name and window.get("hwnd"):
            name = "hwnd:%s" % window.get("hwnd")
        if name and name not in out:
            out.append(name)
    return out


def read_control_value(edit):
    """读输入框当前文本；读不到返回 None（表示不知道，不是空）。"""
    try:
        pattern = edit.GetValuePattern()
        if pattern is not None:
            value = pattern.Value
            return "" if value is None else str(value)
    except Exception:
        pass
    return None


def clear_popout_input(edit):
    """把独立子窗输入框清空；清不干净返回 False（宁可放弃也不发重）。"""
    try:
        pattern = edit.GetValuePattern()
        if pattern is not None:
            pattern.SetValue("")
    except Exception:
        pass
    time.sleep(0.05)
    value = read_control_value(edit)
    if value is not None and not value.strip():
        return True
    keyboard_cleared = False
    try:
        edit.SetFocus()
        edit.SendKeys("{Ctrl}a{Delete}", waitTime=0.05)
        keyboard_cleared = True
    except Exception:
        pass
    if value is None:
        # 读不到值就没法验证；键盘清空成功就继续，失败就宁可放弃
        return keyboard_cleared
    time.sleep(0.1)
    value = read_control_value(edit)
    return value is None or not value.strip()


# ---------------------------------------------------------------------------
# 光标 / 用户活跃
# ---------------------------------------------------------------------------

def _win32api():
    try:
        import win32api

        return win32api
    except Exception:
        return None


def remember_cursor(api=None):
    """记住当前光标位置；取不到返回 None。"""
    api = api or _win32api()
    if api is None:
        return None
    try:
        return api.GetCursorPos()
    except Exception:
        return None


def restore_cursor(pos, api=None):
    """把光标挪回去；pos 为空 / 失败都静默。"""
    if not pos:
        return False
    api = api or _win32api()
    if api is None:
        return False
    try:
        api.SetCursorPos(int(pos[0]), int(pos[1]))
        return True
    except Exception:
        return False


def install_cursor_guard_click(u, log=None):
    """给 UIA 引擎装「无鼠标点击」：点前记光标，点后毫秒级归位。

    ⚠️ 微信 4.2 的 Qt 控件上调 ``InvokePattern.Invoke()`` / ``Select()``
    会同步阻塞甚至卡死切会话线程，所以这里**绝不**走这两个 Pattern，
    只包住原生 ``_click_ctrl``，用光标记忆/归位把鼠标「看起来没动过」。
    """
    log = log or _noop
    try:
        if u is None or getattr(u, "_quiet_click", False):
            return False
        original_click = getattr(u, "_click_ctrl", None)
        if original_click is None:
            return False

        def _quiet_click(self, ctrl, right=False, _orig=original_click):
            old = remember_cursor()
            try:
                return _orig(ctrl, right=right)
            finally:
                restore_cursor(old)

        u._click_ctrl = types.MethodType(_quiet_click, u)
        u._quiet_click = True
        return True
    except Exception as exc:
        log("无鼠标点击没挂上（不影响发送）：", repr(exc))
        return False


def get_idle_ms():
    """用户离上一次键鼠输入过了多少毫秒；取不到返回一个很大的值（当作没人）。"""
    try:
        import ctypes

        class _LASTINPUTINFO(ctypes.Structure):
            _fields_ = [("cbSize", ctypes.c_uint), ("dwTime", ctypes.c_uint)]

        info = _LASTINPUTINFO()
        info.cbSize = ctypes.sizeof(info)
        if not ctypes.windll.user32.GetLastInputInfo(ctypes.byref(info)):
            return 10 ** 9
        tick = ctypes.windll.kernel32.GetTickCount() & 0xFFFFFFFF
        return int((tick - int(info.dwTime)) & 0xFFFFFFFF)
    except Exception:
        return 10 ** 9


def wait_for_user_idle(cfg=None, log=None, idle_ms_fn=None, sleep_fn=None,
                       threshold_ms=1500, max_wait_sec=5.0):
    """用户正在用电脑时先避让，默认最多等 5 秒再动微信窗口。返回实际等待秒数。"""
    waited, _ = wait_for_user_idle_strict(
        cfg=cfg, log=log, idle_ms_fn=idle_ms_fn, sleep_fn=sleep_fn,
        threshold_ms=threshold_ms, max_wait_sec=max_wait_sec,
    )
    return waited


def wait_for_user_idle_strict(cfg=None, log=None, idle_ms_fn=None, sleep_fn=None,
                              threshold_ms=2000, max_wait_sec=30.0):
    """严格避让：等用户停手 threshold_ms 毫秒，最多等 max_wait_sec 秒。

    返回 ``(waited_sec, is_idle)``：
      - ``is_idle=True``：用户已停手（或未开启避让），可以安全发消息；
      - ``is_idle=False``：等满上限用户仍在持续打字/操作，调用方可选择延后重排而不硬抢焦点。
    """
    log = log or _noop
    cfg = cfg if isinstance(cfg, dict) else {}
    if not cfg.get("用户活跃避让", True):
        return 0.0, True
    idle_fn = idle_ms_fn or get_idle_ms
    sleeper = sleep_fn or time.sleep
    waited = 0.0
    reported = False
    while True:
        try:
            idle = int(idle_fn())
        except Exception:
            idle = 10 ** 9
        if idle >= float(threshold_ms):
            return waited, True
        if not should_defer_for_user(idle, waited, threshold_ms=threshold_ms, max_wait_sec=max_wait_sec):
            return waited, False
        if not reported:
            log("⏸ 主人正在打字/用电脑，先避让等停手再发（最多 %.0f 秒）" % float(max_wait_sec))
            reported = True
        sleeper(0.5)
        waited += 0.5


def post_enter_background(hwnd, edit=None):
    """尝试纯后台向独立子窗投递回车消息（PostMessageW），不抢前台、不设焦点。

    只做异步 PostMessage（绝不调 UIA Invoke/Select，避免微信 4.2 死锁）。
    返回 True 仅表示消息投递成功，调用方仍须以输入框清空 + 数据库落库为准。
    """
    try:
        import ctypes

        user32 = ctypes.windll.user32
        target = 0
        if edit is not None:
            try:
                eh = int(getattr(edit, "NativeWindowHandle", 0) or 0)
                if eh and user32.IsWindow(eh):
                    target = eh
            except Exception:
                target = 0
        if not target:
            h = int(hwnd or 0)
            if h and user32.IsWindow(h):
                target = h
        if not target:
            return False
        WM_KEYDOWN = 0x0100
        WM_KEYUP = 0x0101
        VK_RETURN = 0x0D
        ok1 = bool(user32.PostMessageW(target, WM_KEYDOWN, VK_RETURN, 0x001C0001))
        ok2 = bool(user32.PostMessageW(target, WM_KEYUP, VK_RETURN, 0xC01C0001))
        return ok1 and ok2
    except Exception:
        return False


def restrict_to_wechat_processes(u, log=None):
    """只让 UIA 引擎挑「进程名是 Weixin.exe/WeChat.exe」的窗口。"""
    log = log or _noop
    original = getattr(u, "_wechat_hwnds", None)
    if original is None:
        return False

    def _only_weixin(self, diag=None):
        try:
            handles = original(diag) if diag is not None else original()
        except Exception:
            handles = []
        out = []
        for hwnd in handles:
            try:
                import win32process

                _, pid = win32process.GetWindowThreadProcessId(hwnd)
                try:
                    import psutil

                    name = psutil.Process(pid).name().lower()
                except Exception:
                    name = ""
                if is_wechat_process_name(name):
                    out.append(hwnd)
                else:
                    log("跳过非微信窗口：%s（%s）" % (pid, name or "?"))
            except Exception:
                out.append(hwnd)
        return out

    try:
        u._wechat_hwnds = types.MethodType(_only_weixin, u)
        u._only_weixin_pids = True
        return True
    except Exception as exc:
        log("窗口进程过滤没打上：", repr(exc))
        return False


# ---------------------------------------------------------------------------
# 剪贴板 / 位图（独立子窗发图用）
# ---------------------------------------------------------------------------

def set_clipboard_text(text):
    """把一段纯文本写进剪贴板，失败返回 False。"""
    try:
        import win32clipboard
        import win32con
    except Exception:
        return False
    for _ in range(3):
        try:
            win32clipboard.OpenClipboard()
            try:
                win32clipboard.EmptyClipboard()
                win32clipboard.SetClipboardData(win32con.CF_UNICODETEXT, str(text))
            finally:
                win32clipboard.CloseClipboard()
            return True
        except Exception:
            time.sleep(0.03)
    return False


def put_image_dib(path, log=None):
    """把图片转成 CF_DIB 位图放进剪贴板（主窗/独立子窗共用）。"""
    log = log or _noop
    import ctypes
    import io

    try:
        from PIL import Image
    except Exception as exc:
        log("⚠ 没有 Pillow，发不了图：", repr(exc))
        return False
    try:
        image = Image.open(path)
        if getattr(image, "is_animated", False):
            image.seek(0)
        image = image.convert("RGB")
        image.thumbnail((1280, 1280))
    except Exception as exc:
        log("⚠ 图片打不开：", repr(exc))
        return False
    buf = io.BytesIO()
    try:
        image.save(buf, format="BMP")
        dib = buf.getvalue()[14:]   # 去掉 BMP 文件头，剩下的就是 DIB
    except Exception as exc:
        log("⚠ 图片转位图失败：", repr(exc))
        return False

    user32 = ctypes.windll.user32
    kernel32 = ctypes.windll.kernel32
    kernel32.GlobalAlloc.restype = ctypes.c_void_p
    kernel32.GlobalAlloc.argtypes = [ctypes.c_uint, ctypes.c_size_t]
    kernel32.GlobalLock.restype = ctypes.c_void_p
    kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
    kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
    user32.SetClipboardData.restype = ctypes.c_void_p
    user32.SetClipboardData.argtypes = [ctypes.c_uint, ctypes.c_void_p]
    user32.OpenClipboard.argtypes = [ctypes.c_void_p]
    try:
        if not user32.OpenClipboard(None):
            log("⚠ 剪贴板打不开")
            return False
        try:
            user32.EmptyClipboard()
            handle = kernel32.GlobalAlloc(0x0002 | 0x0040, len(dib))
            pointer = kernel32.GlobalLock(handle)
            ctypes.memmove(pointer, dib, len(dib))
            kernel32.GlobalUnlock(handle)
            if not user32.SetClipboardData(8, handle):
                log("⚠ 写剪贴板失败")
                return False
        finally:
            user32.CloseClipboard()
    except Exception as exc:
        log("⚠ 剪贴板异常：", repr(exc))
        return False
    return True


# ---------------------------------------------------------------------------
# 独立子窗直发
# ---------------------------------------------------------------------------

def _default_localize_image(path):
    return path if path and os.path.isfile(path) else None


def _default_prepare_image(path):
    try:
        from wx_media import prepare_image_for_paste

        return prepare_image_for_paste(path)
    except Exception:
        return (path, None)


def _default_clipboard_guard():
    try:
        from wx_media import clipboard_text_guard

        return clipboard_text_guard()
    except Exception:
        return nullcontext()


def send_via_popout_window(win_info, text, images, chat, chat_id, *,
                           log=None, cfg=None, aliases=None,
                           split_text=None, wait_text_landed=None,
                           already_sent=None, segment_sent=None,
                           mark_sent=None, on_text_sent=None, on_image_sent=None,
                           localize_image=None, prepare_image=None,
                           last_image_ts=None, has_new_image=None,
                           clipboard_guard=None, set_clipboard=None,
                           put_image_dib_fn=None, sleep=None,
                           post_enter_fn=None, allow_focus_fallback=True):
    """直接给独立聊天子窗发文字/图，不切主窗会话。

    返回 ``{"ok", "说", "文字已发", "图已发"}``。文字走
    ``ValuePattern.SetValue`` 回读确认 → 回车；不可用才退回剪贴板保护粘贴。
    确认以调用方注入的查库回调为准。

    注入回调约定（都只针对本会话，避免把 chat 参数传来传去）：
      - ``split_text(text) -> [段]``
      - ``wait_text_landed(seg, timeout) -> bool``
      - ``already_sent(seg, within) -> bool``
      - ``segment_sent(seg) -> bool`` / ``mark_sent(seg)``
      - ``on_text_sent(seg)`` / ``on_image_sent(path)``
      - ``localize_image(path) -> path|None``
      - ``prepare_image(path) -> (path, temp)|(None, None)``
      - ``last_image_ts() -> float`` / ``has_new_image(since) -> bool``
      - ``clipboard_guard() -> contextmanager`` / ``set_clipboard(text) -> bool``
      - ``put_image_dib_fn(path) -> bool``
    """
    log = log or _noop
    cfg = cfg if isinstance(cfg, dict) else {}
    sleep = sleep or time.sleep
    if split_text is None:
        split_text = lambda value: [str(value)] if str(value or "").strip() else []
    if wait_text_landed is None:
        wait_text_landed = lambda _seg, _timeout: True
    if already_sent is None:
        already_sent = lambda _seg, _within=60: False
    if segment_sent is None:
        segment_sent = lambda _seg: False
    if mark_sent is None:
        mark_sent = lambda _seg: None
    if on_text_sent is None:
        on_text_sent = lambda _seg: None
    if on_image_sent is None:
        on_image_sent = lambda _path: None
    if localize_image is None:
        localize_image = _default_localize_image
    if prepare_image is None:
        prepare_image = _default_prepare_image
    if last_image_ts is None:
        last_image_ts = lambda: 0.0
    if has_new_image is None:
        has_new_image = lambda _since: True
    if clipboard_guard is None:
        clipboard_guard = _default_clipboard_guard
    if set_clipboard is None:
        set_clipboard = set_clipboard_text
    if put_image_dib_fn is None:
        put_image_dib_fn = lambda path: put_image_dib(path, log)
    if post_enter_fn is None:
        post_enter_fn = post_enter_background

    result = {"ok": False, "说": "", "文字已发": 0, "图已发": 0, "need_focus": False}
    if not allow_focus_fallback and images:
        result["need_focus"] = True
        result["说"] = "含图片发送需要焦点，需等主人停手"
        return result
    try:
        import uiautomation as auto
        import win32con
        import win32gui
    except Exception as exc:
        result["说"] = "UIA/win32 不可用: %r" % (exc,)
        return result
    try:
        hwnd = int((win_info or {}).get("hwnd") or 0)
    except Exception:
        hwnd = 0
    if not hwnd:
        result["说"] = "独立子窗句柄为空"
        return result

    temp_images = []
    prepared_images = []
    previous_foreground = None
    try:
        import ctypes

        previous_foreground = ctypes.windll.user32.GetForegroundWindow() or None
    except Exception:
        previous_foreground = None

    def _restore_foreground_now():
        """按完发送键后立刻把焦点还给主人原来的窗口，不等查库落库完。"""
        try:
            import ctypes

            current = ctypes.windll.user32.GetForegroundWindow()
            if previous_foreground and current != previous_foreground \
                    and ctypes.windll.user32.IsWindow(previous_foreground):
                ctypes.windll.user32.SetForegroundWindow(previous_foreground)
        except Exception:
            pass

    try:
        if not win32gui.IsWindow(hwnd):
            result["说"] = "独立子窗已不存在"
            return result
        if win32gui.IsIconic(hwnd) or not win32gui.IsWindowVisible(hwnd):
            if not allow_focus_fallback:
                result["need_focus"] = True
                result["说"] = "独立子窗已最小化或隐藏，需等空闲再恢复"
                return result
            # 无激活显示：把窗口摆出来，但绝不抢前台
            win32gui.ShowWindow(hwnd, win32con.SW_SHOWNOACTIVATE)
            sleep(0.5)
        root = auto.ControlFromHandle(hwnd)
        if root is None:
            result["说"] = "读不到独立子窗控件树"
            return result
        try:
            class_name = str(getattr(root, "ClassName", "") or "")
        except Exception:
            class_name = ""
        try:
            automation_id = str(getattr(root, "AutomationId", "") or "")
        except Exception:
            automation_id = ""
        edit = find_popout_input(root)
        if edit is None:
            result["说"] = "找不到 chat_input_field"
            return result
        try:
            title = str(win32gui.GetWindowText(hwnd) or "")
        except Exception:
            title = ""
        if not title:
            try:
                title = str(getattr(root, "Name", "") or "")
            except Exception:
                title = ""
        try:
            input_name = str(getattr(edit, "Name", "") or "")
        except Exception:
            input_name = ""
        fresh = {
            "hwnd": hwnd,
            "class_name": class_name,
            "title": title,
            "automation_id": automation_id,
            "input_name": input_name,
        }
        hit, why = match_popout_window([fresh], chat, chat_id, aliases)
        if hit is None:
            log("⚠ 独立子窗身份核对失败：%s（%s）" % (why, title or automation_id))
            result["说"] = "身份核对失败：" + why
            return result

        def _send_segment(seg):
            # 1) UIA ValuePattern：不碰剪贴板、不动鼠标
            value_ok = False
            try:
                pattern = edit.GetValuePattern()
                if pattern is not None:
                    pattern.SetValue(seg)
                    sleep(0.12)
                    value = read_control_value(edit)
                    if value is not None and _norm(value) == _norm(seg):
                        value_ok = True
            except Exception as exc:
                log("独立子窗 ValuePattern 不可用（转粘贴）：%r" % (exc,))
            if value_ok:
                # 1a) 先试纯后台 PostMessage 回车（完全不抢焦点）：必须输入框明确清空且库里确认才算成
                bg_sent = False
                try:
                    if post_enter_fn(hwnd, edit):
                        sleep(0.25)
                        after_bg = read_control_value(edit)
                        if after_bg is not None and not after_bg.strip():
                            if wait_text_landed(seg, 1.5) or already_sent(seg, 60):
                                log("✨ 独立子窗纯后台回车已发（零抢焦点）")
                                bg_sent = True
                except Exception:
                    bg_sent = False
                if bg_sent:
                    return True
                if not allow_focus_fallback:
                    # 纯后台模式下绝不触碰 SetFocus / SendKeys / 剪贴板，尝试清掉残留并交回上层等空闲
                    try:
                        p_clr = edit.GetValuePattern()
                        if p_clr is not None:
                            p_clr.SetValue("")
                    except Exception:
                        pass
                    result["need_focus"] = True
                    return False
                # 1b) 后台消息未被 Qt 吃下：改走 SendKeys 回车，并在 80ms 后极速归还前台焦点
                try:
                    edit.SendKeys("{Enter}", waitTime=0.05)
                    sleep(0.08)
                except Exception as exc:
                    log("独立子窗回车失败：%r" % (exc,))
                finally:
                    _restore_foreground_now()
                if wait_text_landed(seg, 5.0):
                    return True
                if already_sent(seg, 60) or segment_sent(seg):
                    return True
                try:
                    edit.SendKeys("{Enter}", waitTime=0.05)
                    sleep(0.08)
                except Exception:
                    pass
                finally:
                    _restore_foreground_now()
                if wait_text_landed(seg, 3.0):
                    return True
            if not allow_focus_fallback:
                result["need_focus"] = True
                return False
            # 2) 剪贴板保护粘贴兜底
            if not clear_popout_input(edit):
                log("⚠ 独立子窗输入框清不空，放弃这条以免发重")
                return False
            try:
                with clipboard_guard():
                    if not set_clipboard(seg):
                        log("⚠ 独立子窗写剪贴板失败")
                        return False
                    sleep(0.1)
                    edit.SendKeys("{Ctrl}v{Enter}", waitTime=0.05)
                    # 等微信读完剪贴板再恢复主人的文本，免得粘成空
                    sleep(0.35)
            except Exception as exc:
                log("✗ 独立子窗粘贴发送异常：%r" % (exc,))
                return False
            finally:
                _restore_foreground_now()
            if wait_text_landed(seg, 6.0):
                return True
            try:
                edit.SendKeys("{Enter}", waitTime=0.05)
                sleep(0.08)
            except Exception:
                pass
            finally:
                _restore_foreground_now()
            return wait_text_landed(seg, 3.0)

        if text:
            for segment in split_text(text):
                if not segment:
                    continue
                if segment_sent(segment) or already_sent(segment, 25):
                    log("独立子窗：这句刚发过，跳过：%s" % segment[:30])
                    mark_sent(segment)
                    result["文字已发"] += 1
                    continue
                if not _send_segment(segment):
                    result["说"] = "文字没发出去"
                    return result
                mark_sent(segment)
                on_text_sent(segment)
                result["文字已发"] += 1
                sleep(0.25)

        for path in images:
            local = localize_image(path)
            if local and local != path:
                temp_images.append(local)
            if not local:
                log("⚠ 独立子窗：图拿不到，跳过")
                continue
            local, prepared = prepare_image(local)
            if not local:
                continue
            if prepared:
                prepared_images.append(prepared)
            before = last_image_ts()
            try:
                with clipboard_guard():
                    if not put_image_dib_fn(local):
                        result["说"] = "图放剪贴板失败"
                        return result
                    sleep(0.1)
                    try:
                        edit.SetFocus()
                    except Exception:
                        pass
                    edit.SendKeys("{Ctrl}v", waitTime=0.05)
                    sleep(0.8)
                    edit.SendKeys("{Enter}", waitTime=0.05)
                    sleep(0.08)
            except Exception as exc:
                log("✗ 独立子窗发图异常：%r" % (exc,))
                result["说"] = "图发送异常"
                return result
            finally:
                _restore_foreground_now()
            landed = False
            for _ in range(16):
                if has_new_image(before):
                    landed = True
                    break
                sleep(0.5)
            if not landed:
                result["说"] = "图没落库"
                return result
            result["图已发"] += 1
            on_image_sent(local)
            sleep(0.25)

        result["ok"] = True
        result["说"] = "独立子窗已发（查库确认）"
        return result
    except Exception as exc:
        log("✗ 独立子窗发送异常：%r" % (exc,))
        result["说"] = repr(exc)
        return result
    finally:
        for path in temp_images + prepared_images:
            try:
                os.unlink(path)
            except Exception:
                pass
        if cfg.get("副屏常驻", True) and allow_focus_fallback:
            sink_window(hwnd, log)
        # 纯后台模式未碰过任何焦点，不做额外前台切换；否则兜底再还一次给主人原来的窗口
        if allow_focus_fallback:
            _restore_foreground_now()
