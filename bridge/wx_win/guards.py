# -*- coding: utf-8 -*-
"""微信窗口层：输入法 / 打字活跃 / 草稿门禁 / 光标 / 用户活跃 / 全屏守卫。

所有 Win32 / UIA / psutil 调用均保持函数内懒加载，顶层不导入系统 GUI 依赖。
"""

from __future__ import annotations

import os
import sys
import threading
import time
import types
import unicodedata
import ctypes
import ctypes.wintypes as wt

from .process_main import (
    DWMWA_CLOAKED, GCS_COMPSTR, GUI_INCOMPOSITION, IMC_GETOPENSTATUS,
    SMTO_ABORTIFHUNG, WECHAT_MAIN_TITLES, WECHAT_PROCESS_NAMES, WM_IME_CONTROL,
    _DEFAULT_DPI, _DRAFT_PLACEHOLDERS, _DRAFT_ZERO_WIDTH_RE, _DWMAPI_PRIV,
    _FULLSCREEN_IGNORE_CLASSES, _FULLSCREEN_IGNORE_PROCS, _IME_CACHE, _IME_CACHE_TTL,
    _IME_DEDICATED_PROC_PREFIXES, _IME_EXPLICIT_CLASS_PREFIXES, _IME_MAX_AREA, _IME_MAX_HEIGHT,
    _IME_MAX_WIDTH, _IME_SEND_TIMEOUT_MS, _IME_STATUS_HINTS, _IME_SYSTEM_CLASSES,
    _IME_SYSTEM_PROCS, _IMM32_PRIV, _KERNEL32_PRIV, _PARK_MARGIN,
    _PID_CACHE, _POPOUT_FG_IDLE_MS, _POPOUT_MAX_HEIGHT, _POPOUT_MAX_WIDTH,
    _POPOUT_MENU_LABELS, _SELF_RESIDUE, _SELF_RESIDUE_LOCK, _SELF_RESIDUE_MAX,
    _SELF_RESIDUE_TTL, _SESSION_TIME_TAIL_RE, _USER32_PRIV, _VIRTUAL_DISPLAY_HINTS,
    _WIN32_ENUM_LOCK, _dsh_home, _hwnd_belongs_to_wechat, _intersect_area,
    _noop, _norm, _pid_of, _placement_type,
    _priv_dwmapi, _priv_imm32, _priv_kernel32, _priv_user32,
    _process_name_of_pid, _rect_fully_within, _rect_height, _rect_ints,
    _rect_width, _reveal_hidden_main_window, _snapshot_restore_foreground, _window_area,
    _window_pid, ensure_gui_main_window, find_main_window, fix_window,
    fixed_window_target, is_wechat_process_name, parse_fixed_window, restore_foreground_safely,
    restore_window, should_skip_tray_main_prewarm, sink_window, snapshot_window,
    strong_foreground, watch_minimized, wechat_is_foreground, wechat_pids,
    window_belongs_to_wechat,
)


class GUITHREADINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wt.DWORD),
        ("flags", wt.DWORD),
        ("hwndActive", wt.HWND),
        ("hwndFocus", wt.HWND),
        ("hwndCapture", wt.HWND),
        ("hwndMenuOwner", wt.HWND),
        ("hwndMoveSize", wt.HWND),
        ("hwndCaret", wt.HWND),
        ("rcCaret", wt.RECT),
    ]


class _LASTINPUTINFO(ctypes.Structure):
    _fields_ = [("cbSize", wt.UINT), ("dwTime", wt.DWORD)]


class _MONITORINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wt.DWORD),
        ("rcMonitor", wt.RECT),
        ("rcWork", wt.RECT),
        ("dwFlags", wt.DWORD),
    ]


_ENUM_WINDOWS_PROC = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
_GUARDS_PROTO_LOCK = threading.Lock()
_GUARDS_PROTO_STATE = {"user32": None, "imm32": None, "dwmapi": None}


def _set_win32_proto(owner, name, argtypes=None, restype=None):
    """单个 Win32 函数原型设置失败不影响其余函数（兼容测试替身）。"""
    try:
        fn = getattr(owner, name)
    except Exception:
        return
    if argtypes is not None:
        try:
            fn.argtypes = argtypes
        except Exception:
            pass
    if restype is not None:
        try:
            fn.restype = restype
        except Exception:
            pass


def _ensure_guards_user32_protos(user32):
    """加锁的一次性懒初始化 guards 用到的 user32 函数原型。"""
    with _GUARDS_PROTO_LOCK:
        if _GUARDS_PROTO_STATE.get("user32") is user32:
            return
        _set_win32_proto(user32, "GetForegroundWindow", restype=wt.HWND)
        _set_win32_proto(
            user32, "GetWindowThreadProcessId",
            [wt.HWND, ctypes.POINTER(wt.DWORD)], wt.DWORD,
        )
        _set_win32_proto(
            user32, "GetGUIThreadInfo",
            [wt.DWORD, ctypes.POINTER(GUITHREADINFO)], wt.BOOL,
        )
        _set_win32_proto(
            user32, "SendMessageTimeoutW",
            [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM,
             wt.UINT, wt.UINT, ctypes.POINTER(ctypes.c_size_t)],
            ctypes.c_size_t,
        )
        _set_win32_proto(
            user32, "EnumWindows",
            [_ENUM_WINDOWS_PROC, wt.LPARAM], wt.BOOL,
        )
        _set_win32_proto(user32, "IsWindowVisible", [wt.HWND], wt.BOOL)
        _set_win32_proto(user32, "IsIconic", [wt.HWND], wt.BOOL)
        _set_win32_proto(user32, "GetClassNameW", [wt.HWND, wt.LPWSTR, ctypes.c_int], ctypes.c_int)
        _set_win32_proto(user32, "GetWindowRect", [wt.HWND, ctypes.POINTER(wt.RECT)], wt.BOOL)
        _set_win32_proto(user32, "GetProcessWindowStation", restype=wt.HANDLE)
        _set_win32_proto(
            user32, "GetUserObjectInformationW",
            [wt.HANDLE, ctypes.c_int, ctypes.c_void_p, wt.DWORD,
             ctypes.POINTER(wt.DWORD)],
            wt.BOOL,
        )
        _set_win32_proto(
            user32, "OpenInputDesktop", [wt.DWORD, wt.BOOL, wt.DWORD], wt.HANDLE,
        )
        _set_win32_proto(user32, "CloseDesktop", [wt.HANDLE], wt.BOOL)
        _set_win32_proto(
            user32, "GetLastInputInfo",
            [ctypes.POINTER(_LASTINPUTINFO)], wt.BOOL,
        )
        _set_win32_proto(
            user32, "MonitorFromWindow",
            [wt.HWND, wt.DWORD],
            getattr(wt, "HMONITOR", wt.HANDLE),
        )
        _set_win32_proto(
            user32, "GetMonitorInfoW",
            [getattr(wt, "HMONITOR", wt.HANDLE), ctypes.POINTER(_MONITORINFO)],
            wt.BOOL,
        )
        _GUARDS_PROTO_STATE["user32"] = user32


def _ensure_guards_kernel32_protos(kernel32):
    """加锁的一次性懒初始化 guards 用到的 kernel32 函数原型。"""
    with _GUARDS_PROTO_LOCK:
        if _GUARDS_PROTO_STATE.get("kernel32") is kernel32:
            return
        _set_win32_proto(kernel32, "GetTickCount", [], wt.DWORD)
        _GUARDS_PROTO_STATE["kernel32"] = kernel32


def _ensure_guards_imm32_protos(imm32):
    """加锁的一次性懒初始化 imm32 函数原型。"""
    with _GUARDS_PROTO_LOCK:
        if _GUARDS_PROTO_STATE.get("imm32") is imm32:
            return
        _set_win32_proto(imm32, "ImmGetDefaultIMEWnd", [wt.HWND], wt.HWND)
        _set_win32_proto(imm32, "ImmGetContext", [wt.HWND], wt.HANDLE)
        _set_win32_proto(
            imm32, "ImmGetCompositionStringW",
            [wt.HANDLE, wt.DWORD, ctypes.c_void_p, wt.DWORD], wt.LONG,
        )
        _set_win32_proto(imm32, "ImmReleaseContext", [wt.HWND, wt.HANDLE], wt.BOOL)
        _GUARDS_PROTO_STATE["imm32"] = imm32


def _ensure_guards_dwmapi_protos(dwmapi):
    """加锁的一次性懒初始化 dwmapi 函数原型。"""
    with _GUARDS_PROTO_LOCK:
        if _GUARDS_PROTO_STATE.get("dwmapi") is dwmapi:
            return
        _set_win32_proto(
            dwmapi, "DwmGetWindowAttribute",
            [wt.HWND, wt.DWORD, ctypes.c_void_p, wt.DWORD], ctypes.c_long,
        )
        _GUARDS_PROTO_STATE["dwmapi"] = dwmapi


def _ime_rect_plausible(rect):
    """候选 / 组字悬浮窗尺寸是否合理（普通应用大窗、全屏、屏外一律不认）。"""
    try:
        left, top, right, bottom = (int(v) for v in rect)
    except Exception:
        return False
    width = right - left
    height = bottom - top
    if left <= -10000 or top <= -10000:
        return False
    if width <= 0 or height <= 0:
        return False
    if width > _IME_MAX_WIDTH or height > _IME_MAX_HEIGHT:
        return False
    return width * height <= _IME_MAX_AREA


def is_ime_candidate_window(class_name, process_name, rect=None, visible=True,
                            cloaked=False):
    """纯函数：判断一个窗口是不是输入法候选 / 组字窗。

    规则：
      * 不可见 / 被 DWM cloak 的窗口永远不算；
      * 给了 rect 就必须符合候选悬浮窗的尺寸特征（排除普通大窗 / 全屏 / 屏外）；
      * 搜狗 / 微信输入法 / QQ 拼音 / 百度 / 讯飞 / 小狼毫的专属类名或进程名直接命中；
      * ``TextInputHost.exe`` / ``ChsIME.exe`` 这类系统宿主必须同时命中
        Windows 输入法宿主类名，且 rect 必须真实存在并足够小；
      * 不再对任意进程的 ``"IME"`` / ``"MSCTFIME UI"`` 放行，避免 TSF 隐式窗口误判。
    """
    if not visible or cloaked:
        return False
    cls = str(class_name or "").strip()
    cls_low = cls.casefold()
    proc_low = os.path.basename(str(process_name or "").strip()).casefold()
    if not cls_low and not proc_low:
        return False
    rect_ok = None
    if rect is not None:
        rect_ok = _ime_rect_plausible(rect)
        if not rect_ok:
            return False

    explicit_proc = any(proc_low.startswith(p) for p in _IME_DEDICATED_PROC_PREFIXES)
    explicit_class = any(cls_low.startswith(p) for p in _IME_EXPLICIT_CLASS_PREFIXES)
    if any(hint in cls_low for hint in _IME_STATUS_HINTS):
        # 状态栏 / 设置 / 皮肤 / 更新窗口常年可见，不能当成正在输入
        return False
    if explicit_class or explicit_proc:
        return True

    if proc_low in _IME_SYSTEM_PROCS:
        # 系统宿主的类名很通用，必须同时命中 Windows 输入法宿主类名 + 小窗矩形
        return rect_ok is True and cls_low in _IME_SYSTEM_CLASSES
    return False


def _ime_composition_length(imm32, focus_hwnd):
    """只读查询当前输入法组合串长度；异常/无组合返回 0。"""
    try:
        _ensure_guards_imm32_protos(imm32)
        hwnd = int(focus_hwnd or 0)
        if not hwnd:
            return 0
        h_imc = imm32.ImmGetContext(hwnd)
        if not h_imc:
            return 0
        try:
            length = int(imm32.ImmGetCompositionStringW(h_imc, GCS_COMPSTR, None, 0))
        finally:
            try:
                imm32.ImmReleaseContext(hwnd, h_imc)
            except Exception:
                pass
        return max(0, length)
    except Exception:
        return 0


def detect_ime_active(log=None):
    """多信号只读检测输入法是否正在组合 / 选词，返回 ``(active, reason)``。

    全程只读：绝不调用 SetForegroundWindow / AttachThreadInput / ShowWindow /
    keybd_event 等会抢焦点或影响前台窗口的 API。异常保守返回 ``(False, "")``。

    信号：
      1. 前台线程 ``GetGUIThreadInfo`` 的 ``GUI_INCOMPOSITION``；
      2. ``ImmGetDefaultIMEWnd`` + 50ms 超时的 ``SendMessageTimeoutW``
         查 IME 开启状态，开启时再看组合串是否非空；
      3. 枚举可见顶层窗口，命中 ``is_ime_candidate_window``。

    注意：信号 2 里「输入法开着」本身不算活跃 —— 中文用户常年开着，
    只有组合串非空才算正在打字，否则会造成永久误判。
    """
    log = log or _noop

    def _cached(value):
        try:
            _IME_CACHE["ts"] = time.time()
            _IME_CACHE["result"] = value
        except Exception:
            pass
        return value

    try:
        if time.time() - float(_IME_CACHE.get("ts") or 0) < _IME_CACHE_TTL:
            return _IME_CACHE.get("result") or (False, "")
    except Exception:
        pass

    try:
        user32 = _priv_user32()
        _ensure_guards_user32_protos(user32)

        fg = int(user32.GetForegroundWindow() or 0)
        if not fg:
            return _cached((False, ""))
        focus = 0

        # 信号 1：前台 GUI 线程正在 IME 组合
        try:
            pid = wt.DWORD()
            tid = int(user32.GetWindowThreadProcessId(fg, ctypes.byref(pid)) or 0)
            if tid:
                info = GUITHREADINFO()
                info.cbSize = ctypes.sizeof(info)
                if user32.GetGUIThreadInfo(tid, ctypes.byref(info)):
                    focus = int(info.hwndFocus or 0)
                    if int(info.flags or 0) & GUI_INCOMPOSITION:
                        return _cached((True, "输入法组合中（GUI_INCOMPOSITION）"))
        except Exception:
            focus = 0

        # 信号 2：ImmGetDefaultIMEWnd + 安全超时；只有组合串非空才判活跃
        if focus:
            try:
                imm32 = _priv_imm32()
                _ensure_guards_imm32_protos(imm32)
                ime_wnd = int(imm32.ImmGetDefaultIMEWnd(focus) or 0)
                if ime_wnd:
                    opened = ctypes.c_size_t(0)
                    sent = user32.SendMessageTimeoutW(
                        ime_wnd, WM_IME_CONTROL, IMC_GETOPENSTATUS, 0,
                        SMTO_ABORTIFHUNG, _IME_SEND_TIMEOUT_MS,
                        ctypes.byref(opened))
                    if sent and int(opened.value or 0):
                        if _ime_composition_length(imm32, focus) > 0:
                            return _cached((
                                True, "输入法组合串非空（ImmGetCompositionString）"))
            except Exception:
                pass

        # 信号 3：枚举可见顶层窗，找候选 / 组字悬浮窗
        try:
            hits = []
            proc_cache = {}
            try:
                dwmapi = _priv_dwmapi()
                _ensure_guards_dwmapi_protos(dwmapi)
            except Exception:
                dwmapi = None
            with _WIN32_ENUM_LOCK:
                def _enum_proc(hwnd, _lparam):
                    try:
                        if not user32.IsWindowVisible(hwnd):
                            return True
                        # 最小化窗口不可能是正在显示的候选窗
                        try:
                            if user32.IsIconic(hwnd):
                                return True
                        except Exception:
                            pass
                        # Win11 的 TextInputHost 会留下 cloak 的隐身 CoreWindow
                        if dwmapi is not None:
                            try:
                                cloaked = ctypes.c_int(0)
                                ret = dwmapi.DwmGetWindowAttribute(
                                    hwnd, DWMWA_CLOAKED, ctypes.byref(cloaked),
                                    ctypes.sizeof(cloaked))
                                if ret == 0 and int(cloaked.value or 0) != 0:
                                    return True
                            except Exception:
                                pass
                        rect = wt.RECT()
                        user32.GetWindowRect(hwnd, ctypes.byref(rect))
                        width = int(rect.right) - int(rect.left)
                        height = int(rect.bottom) - int(rect.top)
                        # 屏外 / 坐标异常 / 退化矩形直接跳过
                        if int(rect.left) <= -10000 or int(rect.top) <= -10000:
                            return True
                        if width <= 0 or height <= 0:
                            return True
                        cls_buf = ctypes.create_unicode_buffer(256)
                        user32.GetClassNameW(hwnd, cls_buf, 256)
                        pid = _window_pid(hwnd)
                        if pid not in proc_cache:
                            proc_cache[pid] = _process_name_of_pid(pid) if pid else ""
                        proc_name = proc_cache.get(pid, "")
                        if is_ime_candidate_window(
                                cls_buf.value, proc_name,
                                (rect.left, rect.top, rect.right, rect.bottom), True):
                            hits.append("%s/%s" % (proc_name or "?", cls_buf.value or "?"))
                            return False
                    except Exception:
                        return True
                    return True

                callback = _ENUM_WINDOWS_PROC(_enum_proc)
                user32.EnumWindows(callback, 0)
            if hits:
                return _cached((True, "IME 候选/组字窗：" + hits[0]))
        except Exception:
            pass
        return _cached((False, ""))
    except Exception as exc:
        try:
            log("IME 检测异常（按未激活放行）：", repr(exc))
        except Exception:
            pass
        return False, ""


def has_typing_activity(idle_ms, ime_active, threshold_ms=4000):
    """纯函数：输入法活跃或离上次键鼠输入不足 threshold_ms → 正在打字。"""
    if ime_active:
        return True, "输入法正在组合/选词"
    try:
        idle = int(idle_ms)
    except Exception:
        return False, ""
    try:
        threshold = max(0.0, float(threshold_ms))
    except Exception:
        threshold = 4000.0
    if idle < threshold:
        return True, "键鼠仍在活动（idle %dms < %.0fms）" % (idle, threshold)
    return False, ""


def should_defer_fastpath(ime_active, idle_ms, fg_is_wechat,
                          fast_idle_ms=1500, wechat_idle_ms=4000,
                          since_self_send_ms=None, self_send_grace_ms=2500,
                          draft_active=False, fg_is_target=None,
                          defer_elapsed_sec=0.0, max_non_wechat_defer_sec=None):
    """纯函数：快通道是否应让路（H1）。

    规则：
      1. IME 正在组合/选词 → 立刻延后；
      2. 前台是微信且 idle < 4000ms → 延后（主人正在微信里活动）；
         但若距桥自己上一次真正发出内容 < 2500ms、目标子窗无草稿且 IME
         未激活，则 idle 很可能是桥自己发送时被重置的，不当作主人在打字。
         ``fg_is_target`` 显式给 False（主人在微信主窗、目标子窗在后台）时
         不享受这个宽限 —— 否则主人在主窗慢慢打字会被误当成自身 idle。
      3. 前台是其他程序且 idle < fast_idle_ms → 延后。bridge 默认把
         fast_idle_ms 设成 4000ms：中文输入/思考时 2~3 秒的停顿很常见，
         旧的 1500ms 会在主人打字中途放行并抢走焦点。这一条不受自身发送
         宽限影响：主人在别的窗口持续打字仍要保护。
      4. 若提供 ``max_non_wechat_defer_sec`` 且当前非微信前台、IME 未激活、
         且该条已经累计礼貌避让超过该秒数（如玩游戏/持续外设输入导致 idle
         长期归零），则放行纯后台快通道一次，避免傻等 180 秒直接丢消息；
         当 ``max_non_wechat_defer_sec == 0`` 时表示非微信前台无 IME 直接
         免避让 0 秒放行。
    """
    if ime_active:
        return True, "输入法正在组合/选词"
    try:
        idle = float(idle_ms)
    except Exception:
        return False, ""
    try:
        fast = max(0.0, float(fast_idle_ms))
    except Exception:
        fast = 1500.0
    try:
        wechat = max(fast, float(wechat_idle_ms))
    except Exception:
        wechat = 4000.0
    if fg_is_wechat and idle < wechat:
        in_grace = False
        if (since_self_send_ms is not None and not draft_active
                and fg_is_target is not False):
            try:
                since = float(since_self_send_ms)
                grace_ms = max(0.0, float(self_send_grace_ms))
            except (TypeError, ValueError):
                since, grace_ms = -1.0, 0.0
            in_grace = 0.0 <= since < grace_ms
        if in_grace:
            return False, ""
        return True, "用户正在微信中活动（idle %dms < %.0fms）" % (idle, wechat)
    if not fg_is_wechat and idle < fast:
        if max_non_wechat_defer_sec is not None:
            try:
                elapsed = max(0.0, float(defer_elapsed_sec or 0.0))
                cap = max(0.0, float(max_non_wechat_defer_sec))
                if elapsed >= cap:
                    return False, ""
            except (TypeError, ValueError):
                pass
        return True, "前台连续猛打字（idle %dms < %.0fms）" % (idle, fast)
    return False, ""


def should_defer_focus_action(ime_active, idle_ms, fg_is_target,
                              typing_threshold_ms=4000,
                              since_self_send_ms=None,
                              self_send_grace_ms=2500,
                              since_local_key_ms=None,
                              self_action_windows=None):
    """纯函数：任何会 ``SetFocus`` / ``SendKeys`` / 置前窗口的动作是否该停手。

    这是抢焦点前的最后一道复检，独立于“写值门禁”。规则：
      1. 输入法正在组合/选词 → 延后；
      2. idle 未达到 typing_threshold_ms → 延后。中文输入/思考停顿很容易
         超过 1.5~2 秒，只有目标子窗在前台且确认是桥自己刚操作重置的 idle
         （``since_self_send_ms`` 在宽限内）才放行；
      3. 宽限只对「目标子窗在前台」生效：主人在主窗或别的程序里打字时，
         idle 是真实用户活动，绝不能被自身发送宽限吞掉。
      4. ``since_local_key_ms`` 是本次调用内**桥自己刚按下的键**（毫秒）。
         独立子窗常驻后台时 ``SendKeys`` 也会重置系统 idle；此时 fg_is_target
         为假，不能套用第 3 条的宽限，否则每次发图都会把自己的 Ctrl+V 误判成
         「主人 875ms 内仍在打字」无限延后。这里只在 idle 与按键时刻基本重合
         （差 <= 150ms，说明最后一次键鼠输入就是这次按键）且按键仍在宽限内时
         豁免；主人在按键之后又敲了键会让 idle 明显小于 since_local_key_ms，
         仍然严格延后；idle 明显大于按键时刻（说明按键没重置 idle）也不豁免。
      5. ``self_action_windows`` 可选（默认 None，行为与旧调用完全一致），元素为
         ``(age_start_ms, age_end_ms)``：桥自身一次会重置 idle 的操作区间
         （t0→t1）相对当前时刻的毫秒年龄（起始更旧、数值更大）。某个窗口仍在本轮
         宽限内，且 idle 与窗口时间基本重合
         （``age_end - 150 <= idle <= age_start + 300``）时，说明 idle 是桥自己
         这次操作重置的，放行；主人在桥操作之后又敲了键时，新的 idle 会小于
         ``age_end - 150``，仍严格判定为真人打字并延后。
    """
    if ime_active:
        return True, "输入法正在组合/选词"
    try:
        idle = float(idle_ms)
    except Exception:
        return True, "读不到键鼠空闲时间，按仍在打字处理"
    try:
        threshold = max(0.0, float(typing_threshold_ms))
    except (TypeError, ValueError):
        threshold = 4000.0
    if idle >= threshold:
        return False, ""
    try:
        grace_ms = max(0.0, float(self_send_grace_ms))
    except (TypeError, ValueError):
        grace_ms = 2500.0
    in_grace = False
    if fg_is_target and since_self_send_ms is not None:
        try:
            since = float(since_self_send_ms)
        except (TypeError, ValueError):
            since = -1.0
        in_grace = 0.0 <= since < grace_ms
    if not in_grace and since_local_key_ms is not None:
        try:
            since_key = float(since_local_key_ms)
        except (TypeError, ValueError):
            since_key = -1.0
        if 0.0 <= since_key < grace_ms \
                and (since_key - 150.0) <= idle <= (since_key + 300.0):
            in_grace = True
    if not in_grace and self_action_windows:
        try:
            窗口们 = list(self_action_windows)
        except TypeError:
            窗口们 = []
        for 窗口 in 窗口们:
            try:
                w_start = float(窗口[0])
                w_end = float(窗口[1])
            except (TypeError, ValueError, IndexError):
                continue
            if not (0.0 <= w_end <= w_start < grace_ms):
                continue
            if (w_end - 150.0) <= idle <= (w_start + 300.0):
                in_grace = True
                break
    if in_grace:
        return False, ""
    if fg_is_target:
        return True, "目标子窗在前台，且主人 %dms 内仍有键鼠活动" % int(idle)
    return True, "主人 %dms 内仍在键鼠活动，绝不抢焦点" % int(idle)


def draft_has_content(value):
    """纯函数：输入框值是否算「真实草稿」。

    剥离零宽控制字符、空白，并忽略微信常见 placeholder 与「读不到」（None）。
    """
    if value is None:
        return False
    try:
        text = _DRAFT_ZERO_WIDTH_RE.sub("", str(value)).strip()
    except Exception:
        return False
    if not text:
        return False
    return text not in _DRAFT_PLACEHOLDERS


def classify_main_draft_gate(box_value, pending_texts=None, is_sent_fn=None):
    """纯函数：分类主窗草稿门禁结果，返回 ``(blocked, defer_kind, reason)``。

    区分「UIA 读不到输入框（uia_unready）」与「输入框真有主人草稿（typing）」：
      - ``box_value is None``：UIA 树未就绪/桌面不可交互，标 ``uia_unready``，
        绝不伪装成主人在打字；
      - 空值 / 占位词 / 自身待发或内存确认已发残留：放行清框；
      - 其余可见文本：标 ``typing`` 延后，严守草稿绝不误清。
    """
    if box_value is None:
        return True, "uia_unready", "读不到输入框内容，无法确认是否主人草稿"
    if not draft_has_content(box_value):
        return False, "", ""
    pending = set(pending_texts or ())
    if box_value in pending:
        return False, "", "自身待发残留"
    if is_sent_fn is not None:
        try:
            if is_sent_fn(box_value):
                return False, "", "已发残留"
        except Exception:
            pass
    return True, "typing", "输入框有非空草稿"


def draft_has_content_ignoring_image(value):
    """纯函数：剔除图片粘贴占位符 U+FFFC 后，输入框是否仍有「真实草稿」。

    微信收到 Ctrl+V 图片后，会在 ValuePattern 里写入 U+FFFC（对象替换符）
    代表这张待发图片。它既不是主人补的字，也不是文字草稿 —— 纯 U+FFFC
    （含零宽/空白）必须放行回车，否则「图已粘进聊天框却永远发不出去」。
    一旦用户在图片后面补了真实文字（如 ``哈\uFFFC``），剔除占位符后仍有
    可见文字，依然按草稿拦截，绝不把主人的字连图一起发出去。
    """
    if value is None:
        return False
    try:
        text = str(value).replace("\uFFFC", "")
    except Exception:
        return False
    return draft_has_content(text)


def _安全码点(ch):
    """把单个字符转成 ``U+XXXX``；绝不回显字符本身。"""
    try:
        return "U+%04X" % ord(ch)
    except Exception:
        return "U+????"


def describe_draft_value(value):
    """纯函数：输入框值的脱敏摘要，绝不输出任何正文字符。

    只报告总长度、非空白字符数、零宽字符数、首尾 Unicode 码点，以及
    ``empty / blank / invisible / control / punct / text`` 粗分类，
    供日志区分「真草稿」与隐藏字符 / 异常占位符。None 与异常都安全。
    """
    if value is None:
        return "len=0, nonblank=0, zw=0, head=-, tail=-, kind=none"
    try:
        text = str(value)
    except Exception:
        return "len=?, nonblank=?, zw=?, head=-, tail=-, kind=unknown"
    total = len(text)
    zero_width = len(_DRAFT_ZERO_WIDTH_RE.findall(text))
    visible = _DRAFT_ZERO_WIDTH_RE.sub("", text)
    chars = [ch for ch in visible if not ch.isspace()]
    nonblank = len(chars)
    head = _安全码点(text[0]) if text else "-"
    tail = _安全码点(text[-1]) if text else "-"
    if not text:
        kind = "empty"
    elif not chars:
        # 只剩空白 / 零宽字符：区分正常空框与异常隐藏占位符
        kind = "blank" if not text.strip() else "invisible"
    elif all(unicodedata.category(ch)[0] == "C" for ch in chars):
        kind = "control"
    elif all(unicodedata.category(ch)[0] in ("P", "S", "Z") for ch in chars):
        kind = "punct"
    else:
        kind = "text"
    return "len=%d, nonblank=%d, zw=%d, head=%s, tail=%s, kind=%s" % (
        total, nonblank, zero_width, head, tail, kind)


def remember_popout_residue(hwnd, text, now=None):
    """记住「桥自己写进这个子窗、但尚不能确认发出」的原文。

    只记精确原文，且带 TTL / 条数上限。下一轮 ``send_via_popout_window``
    只有在输入框内容与它**逐字相等**时才允许清掉；一旦主人又补了字，
    内容不再相等，就按主人草稿处理，绝不误清。
    """
    try:
        key = int(hwnd or 0)
    except Exception:
        key = 0
    try:
        value = str(text or "")
    except Exception:
        value = ""
    if not key or not value.strip():
        if key:
            forget_popout_residue(key)
        return False
    ts = time.time() if now is None else float(now)
    with _SELF_RESIDUE_LOCK:
        _SELF_RESIDUE[key] = {"text": value, "ts": ts}
        # 只保留最近的若干条，避免长期运行内存里堆残留。
        if len(_SELF_RESIDUE) > _SELF_RESIDUE_MAX:
            for old_key, _ in sorted(
                    _SELF_RESIDUE.items(),
                    key=lambda kv: float((kv[1] or {}).get("ts") or 0))[
                        :len(_SELF_RESIDUE) - _SELF_RESIDUE_MAX]:
                _SELF_RESIDUE.pop(old_key, None)
    return True


def popout_self_residue(hwnd, now=None):
    """取回本桥写在该子窗的残留原文；过期 / 没有 / 参数坏都返回 ""。"""
    try:
        key = int(hwnd or 0)
    except Exception:
        return ""
    if not key:
        return ""
    ts = time.time() if now is None else float(now)
    with _SELF_RESIDUE_LOCK:
        entry = _SELF_RESIDUE.get(key)
        if not entry:
            return ""
        try:
            age = ts - float(entry.get("ts") or 0)
        except Exception:
            age = _SELF_RESIDUE_TTL + 1
        if age < 0 or age > _SELF_RESIDUE_TTL:
            _SELF_RESIDUE.pop(key, None)
            return ""
        try:
            return str(entry.get("text") or "")
        except Exception:
            return ""


def forget_popout_residue(hwnd):
    """清掉某个子窗的自身残留记录（已发出去 / 已清空 / 已确认不是自己的）。"""
    try:
        key = int(hwnd or 0)
    except Exception:
        return False
    if not key:
        return False
    with _SELF_RESIDUE_LOCK:
        return _SELF_RESIDUE.pop(key, None) is not None


def foreground_is_popout(hwnd, foreground=None):
    """当前前台是否正好是目标独立子窗；foreground 可注入便于单测。"""
    try:
        target = int(hwnd or 0)
        if not target:
            return False
        if foreground is None:
            user32 = _priv_user32()
            _ensure_guards_user32_protos(user32)
            foreground = user32.GetForegroundWindow()
        return int(foreground or 0) == target
    except Exception:
        return False


def is_input_desktop_locked_state(winsta_name, desk_opened, desk_name="", last_error=0):
    """纯函数：判断当前会话是否处于锁屏 / UAC 安全桌面。

    只有在交互窗口站（``WinSta0``）内才生效（测试/无头进程直接放行，0 误杀）：
      - ``OpenInputDesktop`` 成功打开但桌面名不是 ``Default``（如 ``Winlogon`` /
        ``Screen-saver`` / ``Disconnect``）→ 已锁屏；
      - ``OpenInputDesktop`` 失败且错误码为 ``5``（``ERROR_ACCESS_DENIED``，安全桌面
        拒绝普通/管理员读取）→ 已锁屏。
    """
    ws = str(winsta_name or "").strip().lower()
    if ws != "winsta0":
        return False
    if desk_opened:
        dn = str(desk_name or "").strip().lower()
        return bool(dn) and dn != "default"
    try:
        err = int(last_error or 0)
    except (TypeError, ValueError):
        err = 0
    return err == 5


def is_desktop_locked(log=None):
    """检测当前 Windows 桌面是否已锁屏或处于安全桌面（<1ms 只读系统调用）。"""
    log = log or _noop
    try:
        user32 = _priv_user32()
        _ensure_guards_user32_protos(user32)
        uoi_name = 2
        desktop_readobjects = 0x0001

        ws = user32.GetProcessWindowStation()
        if not ws:
            return False
        ws_buf = ctypes.create_unicode_buffer(128)
        need = wt.DWORD(0)
        if not user32.GetUserObjectInformationW(
                ws, uoi_name, ws_buf, ctypes.sizeof(ws_buf), ctypes.byref(need)):
            return False

        ctypes.set_last_error(0)
        h_desk = user32.OpenInputDesktop(0, False, desktop_readobjects)
        err = ctypes.get_last_error()
        if not h_desk:
            return is_input_desktop_locked_state(ws_buf.value, False, "", err)
        try:
            d_buf = ctypes.create_unicode_buffer(128)
            d_name = ""
            if user32.GetUserObjectInformationW(
                    h_desk, uoi_name, d_buf, ctypes.sizeof(d_buf), ctypes.byref(need)):
                d_name = d_buf.value
            return is_input_desktop_locked_state(ws_buf.value, True, d_name, 0)
        finally:
            try:
                user32.CloseDesktop(h_desk)
            except Exception:
                pass
    except Exception as exc:
        log("锁屏检测异常（按未锁放行）：", repr(exc))
        return False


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


# ---------------------------------------------------------------------------
# 键盘专属活动时间戳：只读 WH_KEYBOARD_LL，不拦键、不读键值、不监听鼠标
# ---------------------------------------------------------------------------

_WH_KEYBOARD_LL = 13
_WM_KEYDOWN = 0x0100
_WM_SYSKEYDOWN = 0x0104
_WM_QUIT = 0x0012
_LLKHF_INJECTED = 0x00000010
_KB_HOOK_READY_TIMEOUT = 1.5


class KBDLLHOOKSTRUCT(ctypes.Structure):
    _fields_ = [
        ("vkCode", wt.DWORD),
        ("scanCode", wt.DWORD),
        ("flags", wt.DWORD),
        ("time", wt.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


_KB_HOOK_LOCK = threading.Lock()
_KB_HOOK_START_LOCK = threading.Lock()
_KB_HOOK_STATE = {
    "started": False,
    "ready": False,
    "last_ts": None,  # time.monotonic()，None 表示启动以来尚未收到真实物理按键
    "thread": None,
    "thread_id": 0,
    "hook": None,
    "callback": None,
}


def _kb_hook_record(nCode, wParam, flags, now=None):
    """记录真实物理按键的 DOWN；注入键、UP、鼠标和其它消息一概不刷新。"""
    try:
        if int(nCode) < 0 or int(wParam) not in (_WM_KEYDOWN, _WM_SYSKEYDOWN):
            return False
        if int(flags) & _LLKHF_INJECTED:
            return False
        ts = float(now) if now is not None else time.monotonic()
    except Exception:
        return False
    with _KB_HOOK_LOCK:
        if not _KB_HOOK_STATE.get("ready"):
            return False
        _KB_HOOK_STATE["last_ts"] = ts
    return True


def get_keyboard_idle_ms(fallback_idle_fn=None):
    """键盘专属空闲毫秒：只拦打字，晃动鼠标不会重置。

    钩子未就绪（非 Windows / 安装失败）时回退原键鼠 idle；钩子已就绪但
    启动以来还没收到真实物理键，视为键盘空闲，避免启动首条消息被鼠标挡住。
    """
    fallback = fallback_idle_fn or get_idle_ms
    try:
        with _KB_HOOK_LOCK:
            ready = bool(_KB_HOOK_STATE.get("ready"))
            last_ts = _KB_HOOK_STATE.get("last_ts")
        if not ready:
            return int(fallback())
        if last_ts is None:
            return 10 ** 9
        return int(max(0.0, (time.monotonic() - float(last_ts)) * 1000.0))
    except Exception:
        try:
            return int(fallback())
        except Exception:
            return 10 ** 9


def start_keyboard_activity_monitor(log=None):
    """幂等启动只读 WH_KEYBOARD_LL 键盘活动监测。

    仅在 Windows 生效；安装失败 / 非 Windows 静默降级返回 False，不阻塞桥接启动。
    回调只读取 flags 并更新时间戳，永不拦截按键，也从不监听鼠标事件。
    """
    log = log or _noop
    if sys.platform != "win32":
        return False
    with _KB_HOOK_START_LOCK:
        with _KB_HOOK_LOCK:
            old_thread = _KB_HOOK_STATE.get("thread")
            if (_KB_HOOK_STATE.get("ready") and old_thread is not None
                    and old_thread.is_alive()):
                return True
            _KB_HOOK_STATE.update({
                "started": False, "ready": False, "last_ts": None,
                "thread": None, "thread_id": 0, "hook": None, "callback": None,
            })
        ready_evt = threading.Event()
        try:
            user32 = _priv_user32()
            kernel32 = _priv_kernel32()
            _ensure_guards_user32_protos(user32)
            _ensure_guards_kernel32_protos(kernel32)
            hook_proc_type = ctypes.WINFUNCTYPE(
                ctypes.c_ssize_t, ctypes.c_int, wt.WPARAM, wt.LPARAM)
            hook_ref = [None]

            def _kb_hook_proc(nCode, wParam, lParam):
                try:
                    if int(nCode) >= 0 and lParam:
                        kb = ctypes.cast(
                            lParam, ctypes.POINTER(KBDLLHOOKSTRUCT)).contents
                        _kb_hook_record(nCode, wParam, kb.flags)
                except Exception:
                    pass
                try:
                    return user32.CallNextHookEx(
                        hook_ref[0], nCode, wParam, lParam)
                except Exception:
                    return 0

            callback = hook_proc_type(_kb_hook_proc)
            _set_win32_proto(
                user32, "SetWindowsHookExW",
                [ctypes.c_int, hook_proc_type, wt.HMODULE, wt.DWORD],
                getattr(wt, "HHOOK", ctypes.c_void_p),
            )
            _set_win32_proto(
                user32, "CallNextHookEx",
                [getattr(wt, "HHOOK", ctypes.c_void_p), ctypes.c_int,
                 wt.WPARAM, wt.LPARAM],
                ctypes.c_ssize_t,
            )
            _set_win32_proto(
                user32, "UnhookWindowsHookEx",
                [getattr(wt, "HHOOK", ctypes.c_void_p)], wt.BOOL,
            )
            _set_win32_proto(
                user32, "GetMessageW",
                [ctypes.POINTER(wt.MSG), wt.HWND, wt.UINT, wt.UINT],
                ctypes.c_int,
            )
            _set_win32_proto(
                user32, "PeekMessageW",
                [ctypes.POINTER(wt.MSG), wt.HWND, wt.UINT, wt.UINT, wt.UINT],
                wt.BOOL,
            )
            _set_win32_proto(
                user32, "TranslateMessage", [ctypes.POINTER(wt.MSG)], wt.BOOL)
            _set_win32_proto(
                user32, "DispatchMessageW",
                [ctypes.POINTER(wt.MSG)], ctypes.c_ssize_t,
            )
            _set_win32_proto(
                user32, "PostThreadMessageW",
                [wt.DWORD, wt.UINT, wt.WPARAM, wt.LPARAM], wt.BOOL,
            )
            _set_win32_proto(kernel32, "GetCurrentThreadId", [], wt.DWORD)
            _set_win32_proto(
                kernel32, "GetModuleHandleW", [wt.LPCWSTR], wt.HMODULE)
            try:
                hmod = kernel32.GetModuleHandleW(None)
            except Exception:
                hmod = None

            def _kb_thread():
                hook = None
                msg = wt.MSG()
                try:
                    tid = int(kernel32.GetCurrentThreadId())
                    with _KB_HOOK_LOCK:
                        _KB_HOOK_STATE["thread_id"] = tid
                    # 先建立线程消息队列，保证随后 PostThreadMessageW(WM_QUIT) 不丢。
                    user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, 0)
                    hook = user32.SetWindowsHookExW(
                        _WH_KEYBOARD_LL, callback, hmod, 0)
                    if not hook:
                        raise OSError(
                            "SetWindowsHookExW 失败：%s" % ctypes.get_last_error())
                    hook_ref[0] = hook
                    with _KB_HOOK_LOCK:
                        _KB_HOOK_STATE["hook"] = hook
                        _KB_HOOK_STATE["ready"] = True
                    ready_evt.set()
                    while True:
                        ret = user32.GetMessageW(ctypes.byref(msg), None, 0, 0)
                        if ret <= 0:
                            break
                        user32.TranslateMessage(ctypes.byref(msg))
                        user32.DispatchMessageW(ctypes.byref(msg))
                except Exception as exc:
                    try:
                        log("键盘活动监测线程异常（回退系统 idle）：%r" % (exc,))
                    except Exception:
                        pass
                finally:
                    if hook:
                        try:
                            user32.UnhookWindowsHookEx(hook)
                        except Exception:
                            pass
                    ready_evt.set()
                    with _KB_HOOK_LOCK:
                        if _KB_HOOK_STATE.get("thread") is t:
                            _KB_HOOK_STATE.update({
                                "started": False, "ready": False, "last_ts": None,
                                "thread": None, "thread_id": 0, "hook": None,
                                "callback": None,
                            })

            t = threading.Thread(
                target=_kb_thread, name="wx-keyboard-activity-hook", daemon=True)
            with _KB_HOOK_LOCK:
                _KB_HOOK_STATE["started"] = True
                _KB_HOOK_STATE["thread"] = t
                _KB_HOOK_STATE["callback"] = callback
            t.start()
            ready_evt.wait(_KB_HOOK_READY_TIMEOUT)
            with _KB_HOOK_LOCK:
                ok = bool(_KB_HOOK_STATE.get("ready"))
            if not ok:
                try:
                    t.join(timeout=0.5)
                except Exception:
                    pass
                with _KB_HOOK_LOCK:
                    if _KB_HOOK_STATE.get("thread") is t:
                        _KB_HOOK_STATE.update({
                            "started": False, "ready": False, "last_ts": None,
                            "thread": None, "thread_id": 0, "hook": None,
                            "callback": None,
                        })
                try:
                    log("键盘活动监测未就绪（回退系统 idle）")
                except Exception:
                    pass
            return ok
        except Exception as exc:
            with _KB_HOOK_LOCK:
                _KB_HOOK_STATE.update({
                    "started": False, "ready": False, "last_ts": None,
                    "thread": None, "thread_id": 0, "hook": None, "callback": None,
                })
            try:
                log("键盘活动监测启动失败（回退系统 idle）：%r" % (exc,))
            except Exception:
                pass
            return False


def stop_keyboard_activity_monitor():
    """退出时停止键盘活动监测；幂等，可再次 start。"""
    if sys.platform != "win32":
        return False
    with _KB_HOOK_LOCK:
        thread = _KB_HOOK_STATE.get("thread")
        tid = int(_KB_HOOK_STATE.get("thread_id") or 0)
        hook = _KB_HOOK_STATE.get("hook")
    if thread is None and hook is None:
        with _KB_HOOK_LOCK:
            _KB_HOOK_STATE.update({
                "started": False, "ready": False, "last_ts": None,
                "thread": None, "thread_id": 0, "hook": None, "callback": None,
            })
        return False
    if tid:
        try:
            user32 = _priv_user32()
            _set_win32_proto(
                user32, "PostThreadMessageW",
                [wt.DWORD, wt.UINT, wt.WPARAM, wt.LPARAM], wt.BOOL,
            )
            user32.PostThreadMessageW(tid, _WM_QUIT, 0, 0)
        except Exception:
            pass
    if thread is not None and thread is not threading.current_thread():
        try:
            thread.join(timeout=1.0)
        except Exception:
            pass
    still_alive = bool(thread is not None and thread.is_alive())
    if still_alive and hook:
        # 极端情况下线程未及时退出：立即摘钩，保证回调不再触发。
        try:
            user32 = _priv_user32()
            _set_win32_proto(
                user32, "UnhookWindowsHookEx",
                [getattr(wt, "HHOOK", ctypes.c_void_p)], wt.BOOL,
            )
            user32.UnhookWindowsHookEx(hook)
        except Exception:
            pass
    with _KB_HOOK_LOCK:
        _KB_HOOK_STATE.update({
            "started": False, "ready": False, "last_ts": None,
            "thread": None, "thread_id": 0, "hook": None, "callback": None,
        })
    return not still_alive


def get_idle_ms():
    """用户离上一次键鼠输入过了多少毫秒；取不到返回一个很大的值（当作没人）。"""
    try:
        info = _LASTINPUTINFO()
        info.cbSize = ctypes.sizeof(info)
        user32 = _priv_user32()
        kernel32 = _priv_kernel32()
        _ensure_guards_user32_protos(user32)
        _ensure_guards_kernel32_protos(kernel32)
        if not user32.GetLastInputInfo(ctypes.byref(info)):
            return 10 ** 9
        tick = kernel32.GetTickCount() & 0xFFFFFFFF
        return int((tick - int(info.dwTime)) & 0xFFFFFFFF)
    except Exception:
        return 10 ** 9


def wait_for_user_idle(cfg=None, log=None, idle_ms_fn=None, sleep_fn=None,
                       threshold_ms=1500, max_wait_sec=5.0, ime_fn=None):
    """用户正在用电脑时先避让，默认最多等 5 秒再动微信窗口。返回实际等待秒数。"""
    waited, _ = wait_for_user_idle_strict(
        cfg=cfg, log=log, idle_ms_fn=idle_ms_fn, sleep_fn=sleep_fn,
        threshold_ms=threshold_ms, max_wait_sec=max_wait_sec, ime_fn=ime_fn,
    )
    return waited


def wait_for_user_idle_strict(cfg=None, log=None, idle_ms_fn=None, sleep_fn=None,
                              threshold_ms=4000, max_wait_sec=30.0, ime_fn=None,
                              cancel_check=None):
    """严格避让：等用户停手 threshold_ms 毫秒，最多等 max_wait_sec 秒。

    ``ime_fn`` 默认接 ``detect_ime_active``：只要它返回 True，即使键鼠 idle
    已达标也绝不放行，继续等或由调用方延后重排。

    返回 ``(waited_sec, is_idle)``：
      - ``is_idle=True``：用户已停手且输入法不在组合（或未开启避让），可以安全发消息；
      - ``is_idle=False``：等满上限用户仍在持续打字/选词/操作，调用方应延后重排而不硬抢焦点。
    """
    log = log or _noop
    cfg = cfg if isinstance(cfg, dict) else {}
    if not cfg.get("用户活跃避让", True):
        return 0.0, True
    idle_fn = idle_ms_fn or get_idle_ms
    ime_check = ime_fn or detect_ime_active
    sleeper = sleep_fn or time.sleep
    try:
        max_wait = max(0.0, float(max_wait_sec))
    except (TypeError, ValueError):
        max_wait = 0.0

    def _cancelled():
        if cancel_check is None:
            return False
        try:
            return bool(cancel_check())
        except Exception:
            return False

    start = time.monotonic()
    logical_waited = 0.0

    def _elapsed():
        return max(0.0, time.monotonic() - start, logical_waited)

    reported = False
    while True:
        if _cancelled():
            return _elapsed(), False
        ime_active = False
        ime_reason = ""
        try:
            ime_result = ime_check()
            if isinstance(ime_result, tuple):
                ime_active = bool(ime_result[0])
                ime_reason = str(ime_result[1] or "")
            else:
                ime_active = bool(ime_result)
        except Exception:
            ime_active = False
        try:
                idle = int(idle_fn())
        except Exception:
            idle = 10 ** 9
        if not ime_active and idle >= float(threshold_ms):
            if _cancelled():
                return _elapsed(), False
            return _elapsed(), True
        waited = _elapsed()
        if waited >= max_wait:
            return waited, False
        if not reported:
            if ime_active:
                log("⏸ 输入法正在组合/选词（%s），先避让等停手再发（最多 %.0f 秒）" % (
                    ime_reason or "IME", max_wait))
            else:
                log("⏸ 主人正在打字/用电脑，先避让等停手再发（最多 %.0f 秒）" % max_wait)
            reported = True
        remaining = max_wait - _elapsed()
        if remaining <= 0:
            return _elapsed(), False
        step = min(0.5, remaining)
        before_sleep = time.monotonic()
        sleeper(step)
        if time.monotonic() <= before_sleep:
            # 注入的假 sleep（单测）不会推进真实时钟，按请求步长推进逻辑等待；
            # 生产环境用 monotonic 真实耗时计算。
            logical_waited += step
        if _cancelled():
            return _elapsed(), False


def is_fullscreen_rect(win_rect, mon_rect, process_name="", class_name="", tolerance=6):
    """纯函数：判断窗口矩形是否铺满所在显示器（排除桌面壳与微信自身）。

    win_rect / mon_rect 为 (left, top, right, bottom) 四元组。
    """
    proc = str(process_name or "").strip().lower()
    cls = str(class_name or "").strip()
    if proc in _FULLSCREEN_IGNORE_PROCS or cls in _FULLSCREEN_IGNORE_CLASSES:
        return False
    try:
        wl, wt, wr, wb = (int(v) for v in win_rect)
        ml, mt, mr, mb = (int(v) for v in mon_rect)
    except Exception:
        return False
    mw = mr - ml
    mh = mb - mt
    if mw <= 0 or mh <= 0:
        return False
    tol = max(0, int(tolerance))
    return (
        wl <= ml + tol
        and wt <= mt + tol
        and wr >= mr - tol
        and wb >= mb - tol
    )


def detect_fullscreen_app(log=None):
    """检测当前前台是否为全屏游戏或全屏应用。返回 ``(is_fullscreen, process_name)``。"""
    try:
        import win32gui
        import win32process

        user32 = _priv_user32()
        _ensure_guards_user32_protos(user32)
        hwnd = int(user32.GetForegroundWindow() or 0)
        if not hwnd or not win32gui.IsWindowVisible(hwnd) or win32gui.IsIconic(hwnd):
            return False, ""
        cls = str(win32gui.GetClassName(hwnd) or "")
        win_rect = win32gui.GetWindowRect(hwnd)

        _, pid = win32process.GetWindowThreadProcessId(hwnd)
        proc_name = ""
        try:
            import psutil

            proc_name = str(psutil.Process(int(pid)).name() or "")
        except Exception:
            proc_name = ""

        MONITOR_DEFAULTTONEAREST = 2
        hmon = user32.MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST)
        if not hmon:
            return False, ""
        mi = _MONITORINFO()
        mi.cbSize = ctypes.sizeof(_MONITORINFO)
        if not user32.GetMonitorInfoW(hmon, ctypes.byref(mi)):
            return False, ""
        mon_rect = (
            mi.rcMonitor.left,
            mi.rcMonitor.top,
            mi.rcMonitor.right,
            mi.rcMonitor.bottom,
        )
        is_fs = is_fullscreen_rect(win_rect, mon_rect, process_name=proc_name, class_name=cls)
        return is_fs, (proc_name if is_fs else "")
    except Exception as exc:
        if log:
            log("全屏检测异常（按非全屏放行）：", repr(exc))
        return False, ""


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
