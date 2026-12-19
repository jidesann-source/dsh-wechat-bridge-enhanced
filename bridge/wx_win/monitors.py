# -*- coding: utf-8 -*-
"""微信窗口层：多显示器 / 虚拟屏 / DPI / 泊车与可见性修复。

所有 Win32 / psutil 调用均保持函数内懒加载，顶层不导入系统 GUI 依赖。
"""

from __future__ import annotations

import sys
import threading
import time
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


class DISPLAY_DEVICEW(ctypes.Structure):
    _fields_ = [
        ("cb", wt.DWORD),
        ("DeviceName", ctypes.c_wchar * 32),
        ("DeviceString", ctypes.c_wchar * 128),
        ("StateFlags", wt.DWORD),
        ("DeviceID", ctypes.c_wchar * 128),
        ("DeviceKey", ctypes.c_wchar * 128),
    ]


class MONITORINFOEXW(ctypes.Structure):
    _fields_ = [
        ("cbSize", wt.DWORD),
        ("rcMonitor", wt.RECT),
        ("rcWork", wt.RECT),
        ("dwFlags", wt.DWORD),
        ("szDevice", ctypes.c_wchar * 32),
    ]


class _MONITOR_POINT(ctypes.Structure):
    _fields_ = [("x", wt.LONG), ("y", wt.LONG)]


_MONITORS_PROTO_LOCK = threading.Lock()
_MONITORS_PROTO_STATE = {"user32": None, "callback_type": None}
_DPI_AWARENESS_LOCK = threading.Lock()
_DPI_AWARENESS_STATE = {"done": False, "ok": False}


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


def _ensure_monitor_user32_protos(user32):
    """加锁的一次性懒初始化 monitors 用到的 user32 函数原型，返回 Enum 回调类型。"""
    with _MONITORS_PROTO_LOCK:
        if _MONITORS_PROTO_STATE.get("user32") is user32 \
                and _MONITORS_PROTO_STATE.get("callback_type") is not None:
            return _MONITORS_PROTO_STATE["callback_type"]
        _set_win32_proto(
            user32, "EnumDisplayDevicesW",
            [wt.LPCWSTR, wt.DWORD, ctypes.POINTER(DISPLAY_DEVICEW), wt.DWORD],
            wt.BOOL,
        )
        _set_win32_proto(
            user32, "GetMonitorInfoW",
            [ctypes.c_void_p, ctypes.c_void_p],
            wt.BOOL,
        )
        callback_type = ctypes.WINFUNCTYPE(
            wt.BOOL, ctypes.c_void_p, ctypes.c_void_p,
            ctypes.POINTER(wt.RECT), wt.LPARAM)
        _set_win32_proto(
            user32, "EnumDisplayMonitors",
            [ctypes.c_void_p, ctypes.c_void_p, callback_type, wt.LPARAM],
            wt.BOOL,
        )
        _set_win32_proto(user32, "GetDpiForWindow", [wt.HWND], ctypes.c_uint)
        _set_win32_proto(user32, "GetForegroundWindow", [], wt.HWND)
        _set_win32_proto(
            user32, "MonitorFromPoint",
            [_MONITOR_POINT, wt.DWORD],
            ctypes.c_void_p,
        )
        try:
            wp_type = _placement_type()
            _set_win32_proto(
                user32, "GetWindowPlacement",
                [wt.HWND, ctypes.POINTER(wp_type)],
                wt.BOOL,
            )
            _set_win32_proto(
                user32, "SetWindowPlacement",
                [wt.HWND, ctypes.POINTER(wp_type)],
                wt.BOOL,
            )
        except Exception:
            pass
        _MONITORS_PROTO_STATE["user32"] = user32
        _MONITORS_PROTO_STATE["callback_type"] = callback_type
        return callback_type


def enable_per_monitor_dpi_awareness():
    """尽早声明 Per-Monitor V2 DPI 感知，避免跨 DPI 屏移动子窗时坐标被虚拟化换算。

    必须在导入任何会创建窗口或枚举 UIA 控件的模块之前调用；进程只能设置一次
    DPI 感知，后续重复调用直接返回首次结果。非 Windows / 系统不支持时静默降级。
    """
    with _DPI_AWARENESS_LOCK:
        if _DPI_AWARENESS_STATE.get("done"):
            return bool(_DPI_AWARENESS_STATE.get("ok"))
        ok = False
        if sys.platform == "win32":
            try:
                import ctypes as _ct
                user32 = _ct.WinDLL("user32", use_last_error=True)
                # DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (HANDLE)-4
                fn = getattr(user32, "SetProcessDpiAwarenessContext", None)
                if fn is not None:
                    fn.argtypes = [_ct.c_void_p]
                    fn.restype = wt.BOOL
                    if fn(_ct.c_void_p(-4)):
                        ok = True
            except Exception:
                ok = False
            if not ok:
                try:
                    import ctypes as _ct
                    shcore = _ct.WinDLL("shcore", use_last_error=True)
                    # PROCESS_PER_MONITOR_DPI_AWARE = 2
                    fn2 = getattr(shcore, "SetProcessDpiAwareness", None)
                    if fn2 is not None:
                        fn2.argtypes = [_ct.c_int]
                        fn2.restype = _ct.c_long
                        hr = int(fn2(2))
                        # S_OK 或 E_ACCESSDENIED（进程早已声明过 DPI 感知）
                        ok = hr in (0, -2147024891)
                except Exception:
                    ok = False
        _DPI_AWARENESS_STATE["done"] = True
        _DPI_AWARENESS_STATE["ok"] = bool(ok)
        return bool(ok)


def list_active_monitors():
    """列出所有已挂载启用、宽高有效的物理 / 虚拟显示器。

    用 ``EnumDisplayDevicesW`` 获取适配器 / 监视器名称与设备 ID，用
    ``EnumDisplayMonitors`` + ``GetMonitorInfoW`` 获取真实桌面矩形和主屏标记。
    返回项均为 dict，矩形统一为 ``(left, top, right, bottom)``。
    """
    monitors = []
    try:
        DISPLAY_DEVICE_ATTACHED_TO_DESKTOP = 0x1
        MONITORINFOF_PRIMARY = 0x1

        user32 = _priv_user32()
        callback_type = _ensure_monitor_user32_protos(user32)

        adapters = {}
        index = 0
        while True:
            display = DISPLAY_DEVICEW()
            display.cb = ctypes.sizeof(DISPLAY_DEVICEW)
            if not user32.EnumDisplayDevicesW(
                    None, index, ctypes.byref(display), 0):
                break
            index += 1
            if not (int(display.StateFlags) & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP):
                continue
            device_name = str(display.DeviceName or "")
            monitor_name = ""
            device_id = ""
            try:
                monitor_dev = DISPLAY_DEVICEW()
                monitor_dev.cb = ctypes.sizeof(DISPLAY_DEVICEW)
                if user32.EnumDisplayDevicesW(
                        device_name, 0, ctypes.byref(monitor_dev), 0):
                    monitor_name = str(monitor_dev.DeviceString or "")
                    device_id = str(monitor_dev.DeviceID or "")
            except Exception:
                pass
            adapters[device_name.casefold()] = {
                "device_name": device_name,
                "adapter_name": str(display.DeviceString or ""),
                "monitor_name": monitor_name,
                "device_id": device_id,
            }

        def _enum_proc(hmonitor, _hdc, _lprect, _lparam):
            try:
                info = MONITORINFOEXW()
                info.cbSize = ctypes.sizeof(MONITORINFOEXW)
                if user32.GetMonitorInfoW(hmonitor, ctypes.byref(info)):
                    monitor_rect = (
                        int(info.rcMonitor.left), int(info.rcMonitor.top),
                        int(info.rcMonitor.right), int(info.rcMonitor.bottom),
                    )
                    if _rect_width(monitor_rect) <= 0 or _rect_height(monitor_rect) <= 0:
                        return True
                    work_rect = (
                        int(info.rcWork.left), int(info.rcWork.top),
                        int(info.rcWork.right), int(info.rcWork.bottom),
                    )
                    if _rect_width(work_rect) <= 0 or _rect_height(work_rect) <= 0:
                        work_rect = monitor_rect
                    device_name = str(info.szDevice or "")
                    device = adapters.get(device_name.casefold()) or {}
                    monitors.append({
                        "device_name": device_name or str(device.get("device_name") or ""),
                        "adapter_name": str(device.get("adapter_name") or ""),
                        "monitor_name": str(device.get("monitor_name") or ""),
                        "device_id": str(device.get("device_id") or ""),
                        "is_primary": bool(int(info.dwFlags) & MONITORINFOF_PRIMARY),
                        "monitor_rect": monitor_rect,
                        "work_rect": work_rect,
                    })
            except Exception:
                pass
            return True

        with _WIN32_ENUM_LOCK:
            user32.EnumDisplayMonitors(
                None, None, callback_type(_enum_proc), 0)
    except Exception:
        return monitors
    monitors.sort(key=lambda m: (
        int((m.get("monitor_rect") or (0, 0, 0, 0))[0]),
        int((m.get("monitor_rect") or (0, 0, 0, 0))[1]),
        str(m.get("device_name") or "").casefold(),
    ))
    return monitors


def is_virtual_display_monitor(mon):
    """纯函数：显示器是否由常见虚拟显示驱动提供。"""
    if not isinstance(mon, dict):
        return False
    text = " ".join(str(mon.get(key) or "") for key in (
        "adapter_name", "monitor_name", "device_id")).casefold()
    return any(hint in text for hint in _VIRTUAL_DISPLAY_HINTS)


def pick_parking_monitor(monitors):
    """纯函数：挑一个非主泊车屏；虚拟屏优先，没有则用第一块其它副屏。"""
    valid = []
    for mon in monitors or []:
        if not isinstance(mon, dict) or bool(mon.get("is_primary")):
            continue
        work = _rect_ints(mon.get("work_rect"))
        if not work:
            continue
        valid.append(mon)
    for mon in valid:
        if is_virtual_display_monitor(mon):
            return mon
    return valid[0] if valid else None


def pick_physical_monitor(monitors):
    """纯函数：挑一块物理屏接回主窗；优先主屏，其次第一块非虚拟屏。"""
    valid = []
    for mon in monitors or []:
        if not isinstance(mon, dict) or is_virtual_display_monitor(mon):
            continue
        work = _rect_ints(mon.get("work_rect")) \
            or _rect_ints(mon.get("monitor_rect"))
        if not work:
            continue
        valid.append(mon)
    for mon in valid:
        if bool(mon.get("is_primary")):
            return mon
    return valid[0] if valid else None


def compute_park_rect(work_rect, current_rect=None, slot_index=0, is_main=False):
    """纯函数：在 work_rect 内算出安全泊车矩形 ``(x, y, w, h)``。

    主窗至少保留 640x520（工作区足够时取 1120x760），独立子窗优先保留
    当前尺寸并限制在 420 以上；多个子窗按 36/32 像素阶梯错开。任何路径都
    保证矩形完整落在工作区内，绝不把窗口送出屏幕。
    """
    work = _rect_ints(work_rect)
    if not work:
        return (0, 0, 0, 0)
    wl, wt, wr, wb = work
    work_w = wr - wl
    work_h = wb - wt
    margin = min(_PARK_MARGIN, max(0, work_w // 2), max(0, work_h // 2))
    inner_w = max(1, work_w - margin * 2)
    inner_h = max(1, work_h - margin * 2)

    if is_main:
        width = min(1120, max(640, work_w - margin * 2))
        height = min(760, max(520, work_h - margin * 2))
    else:
        current = _rect_ints(current_rect)
        width = _rect_width(current) if current else 760
        height = _rect_height(current) if current else 680
        if width <= 0:
            width = 760
        if height <= 0:
            height = 680
    width = max(1, min(int(width), inner_w))
    height = max(1, min(int(height), inner_h))
    if not is_main:
        width = max(min(420, inner_w), width)
        height = max(min(420, inner_h), height)
        width = min(width, inner_w)
        height = min(height, inner_h)

    x = wl + margin
    y = wt + margin
    if not is_main:
        try:
            slot = max(0, int(slot_index))
        except Exception:
            slot = 0
        x += (slot % 4) * 36
        y += (slot % 4) * 32
    max_x = wr - margin - width
    max_y = wb - margin - height
    x = min(max(wl + margin, x), max_x)
    y = min(max(wt + margin, y), max_y)
    return (int(x), int(y), int(width), int(height))


def normalize_popout_rect_for_dpi(
    rect,
    src_dpi=_DEFAULT_DPI,
    dst_dpi=_DEFAULT_DPI,
    max_width=_POPOUT_MAX_WIDTH,
    max_height=_POPOUT_MAX_HEIGHT,
):
    """纯函数：按源/目标 DPI 折算独立子窗尺寸并收敛到合理上限，防跨屏滚雪球放大。"""
    parsed = _rect_ints(rect)
    if not parsed:
        return None
    w = _rect_width(parsed)
    h = _rect_height(parsed)
    try:
        s_dpi = int(src_dpi or 0)
        d_dpi = int(dst_dpi or 0)
    except Exception:
        s_dpi, d_dpi = 0, 0
    if s_dpi > 0 and d_dpi > 0 and s_dpi != d_dpi:
        w = max(1, int(round(w * float(d_dpi) / float(s_dpi))))
        h = max(1, int(round(h * float(d_dpi) / float(s_dpi))))
    if max_width and max_width > 0:
        w = min(w, int(max_width))
    if max_height and max_height > 0:
        h = min(h, int(max_height))
    return (0, 0, int(w), int(h))


def _window_dpi(hwnd):
    """读取窗口当前有效 DPI；失败回落 96。"""
    try:
        user32 = _priv_user32()
        _ensure_monitor_user32_protos(user32)
        dpi = int(user32.GetDpiForWindow(int(hwnd)) or 0)
        if dpi > 0:
            return dpi
    except Exception:
        pass
    return _DEFAULT_DPI


def _monitor_dpi(monitor):
    """读取显示器有效 DPI；支持单测直接注入 monitor['dpi']，失败回落 96。"""
    if isinstance(monitor, dict) and monitor.get("dpi"):
        try:
            val = int(monitor.get("dpi") or 0)
            if val > 0:
                return val
        except Exception:
            pass
    mon_rect = _rect_ints((monitor or {}).get("monitor_rect")) \
        or _rect_ints((monitor or {}).get("work_rect")) if isinstance(monitor, dict) else None
    if not mon_rect:
        return _DEFAULT_DPI
    try:
        cx = (mon_rect[0] + mon_rect[2]) // 2
        cy = (mon_rect[1] + mon_rect[3]) // 2
        user32 = _priv_user32()
        _ensure_monitor_user32_protos(user32)
        hmon = user32.MonitorFromPoint(_MONITOR_POINT(cx, cy), 2)
        if not hmon:
            return _DEFAULT_DPI
        shcore = ctypes.WinDLL("shcore")
        with _MONITORS_PROTO_LOCK:
            _set_win32_proto(
                shcore, "GetDpiForMonitor",
                [ctypes.c_void_p, ctypes.c_int,
                 ctypes.POINTER(ctypes.c_uint), ctypes.POINTER(ctypes.c_uint)],
                ctypes.c_long,
            )
        dx = ctypes.c_uint(0)
        dy = ctypes.c_uint(0)
        if shcore.GetDpiForMonitor(hmon, 0, ctypes.byref(dx), ctypes.byref(dy)) == 0 and dx.value > 0:
            return int(dx.value)
    except Exception:
        pass
    return _DEFAULT_DPI


def rect_in_monitor(win_rect, mon_rect, min_overlap_ratio=0.5):
    """纯函数：窗口面积是否有足够比例落在指定显示器内。"""
    win = _rect_ints(win_rect)
    mon = _rect_ints(mon_rect)
    if not win or not mon:
        return False
    area = _rect_width(win) * _rect_height(win)
    if area <= 0:
        return False
    overlap = _intersect_area(win, mon)
    if overlap <= 0:
        return False
    try:
        ratio = float(min_overlap_ratio)
    except Exception:
        ratio = 0.5
    ratio = max(0.0, min(1.0, ratio))
    return overlap >= area * ratio


def is_rect_on_virtual_display(win_rect, monitors):
    """纯函数：窗口主要面积是否落在虚拟屏内（用于主窗防误入虚拟屏）。"""
    win = _rect_ints(win_rect)
    if not win:
        return False
    for mon in monitors or []:
        if not isinstance(mon, dict) or not is_virtual_display_monitor(mon):
            continue
        mon_rect = _rect_ints(mon.get("monitor_rect")) \
            or _rect_ints(mon.get("work_rect"))
        if mon_rect and rect_in_monitor(win, mon_rect, min_overlap_ratio=0.5):
            return True
    return False


def rect_within_virtual_desktop(win_rect, monitors):
    """纯函数：窗口是否还有任意部分落在激活屏幕组成的桌面内。"""
    win = _rect_ints(win_rect)
    if not win:
        return False
    for mon in monitors or []:
        if not isinstance(mon, dict):
            continue
        mon_rect = _rect_ints(mon.get("monitor_rect")) \
            or _rect_ints(mon.get("work_rect"))
        if mon_rect and _intersect_area(win, mon_rect) > 0:
            return True
    return False


def should_park_window(hwnd, fg_hwnd=None, *, on_physical_user_open=False):
    """纯函数：当前窗口是否值得无焦点挪到泊车屏。"""
    try:
        handle = int(hwnd or 0)
    except Exception:
        return False
    if not handle or on_physical_user_open:
        return False
    if fg_hwnd is None:
        return True
    try:
        return int(fg_hwnd or 0) != handle
    except Exception:
        return True


def _update_normal_position(hwnd, x, y, width, height, log=None):
    """更新窗口的正常位置但保留 showCmd，避免恢复时弹回旧屏。"""
    log = log or _noop
    try:
        placement = _placement_type()()
        placement.length = ctypes.sizeof(placement)
        user32 = _priv_user32()
        _ensure_monitor_user32_protos(user32)
        if not user32.GetWindowPlacement(int(hwnd), ctypes.byref(placement)):
            return False
        placement.rcNormalPosition.left = int(x)
        placement.rcNormalPosition.top = int(y)
        placement.rcNormalPosition.right = int(x) + int(width)
        placement.rcNormalPosition.bottom = int(y) + int(height)
        return bool(user32.SetWindowPlacement(int(hwnd), ctypes.byref(placement)))
    except Exception as exc:
        log("窗口正常位置没改写成功：", repr(exc))
        return False


def _get_normal_position(hwnd):
    """读取窗口 GetWindowPlacement().rcNormalPosition；失败返回 None。"""
    try:
        placement = _placement_type()()
        placement.length = ctypes.sizeof(placement)
        user32 = _priv_user32()
        _ensure_monitor_user32_protos(user32)
        if not user32.GetWindowPlacement(int(hwnd), ctypes.byref(placement)):
            return None
        r = placement.rcNormalPosition
        return _rect_ints((r.left, r.top, r.right, r.bottom))
    except Exception:
        return None


def sanitize_normal_position(hwnd, monitors=None, log=None):
    """最小化或 SW_RESTORE 前修正已离线或误入虚拟屏的 rcNormalPosition。"""
    log = log or _noop
    try:
        handle = int(hwnd or 0)
    except Exception:
        return False
    if not handle:
        return False
    if monitors is None:
        monitors = list_active_monitors()
    if not monitors:
        return False
    norm_rect = _get_normal_position(handle)
    if not norm_rect:
        return False
    if rect_within_virtual_desktop(norm_rect, monitors) \
            and not is_rect_on_virtual_display(norm_rect, monitors):
        return True
    phys = pick_physical_monitor(monitors) or monitors[0]
    phys_work = _rect_ints(phys.get("work_rect")) \
        or _rect_ints(phys.get("monitor_rect"))
    if not phys_work:
        return False
    rx, ry, rw, rh = compute_park_rect(
        phys_work, current_rect=norm_rect, is_main=True)
    if rw <= 0 or rh <= 0:
        return False
    ok = _update_normal_position(handle, rx, ry, rw, rh, log)
    if ok:
        log("窗口正常位置已预先修正：%s → (%d,%d %dx%d)（防恢复闪现旧屏/虚拟屏）" % (
            norm_rect, rx, ry, rw, rh))
    return ok


def _show_no_activate(hwnd, log=None):
    """严禁对最小化/隐藏窗口调 SW_SHOWNOACTIVATE（会制造僵尸态），统一走安全还原。"""
    try:
        import win32gui

        if win32gui.IsIconic(hwnd) or not win32gui.IsWindowVisible(hwnd):
            return bool(_reveal_hidden_main_window(hwnd, log))
    except Exception as exc:
        (log or _noop)("窗口无激活安全还原失败：", repr(exc))
    return False


def _repair_offscreen_target(target, monitors):
    """固定窗口目标完全掉出所有屏幕时，按主屏工作区回收。"""
    try:
        x, y, width, height = (int(v) for v in target)
    except Exception:
        return target
    if rect_within_virtual_desktop((x, y, x + width, y + height), monitors):
        return target
    primary = None
    for mon in monitors or []:
        if isinstance(mon, dict) and mon.get("is_primary"):
            primary = mon
            break
    if primary is None and monitors:
        primary = monitors[0]
    work = _rect_ints((primary or {}).get("work_rect")) if primary else None
    if not work:
        return target
    wl, wt, wr, wb = work
    margin = min(_PARK_MARGIN, max(0, (wr - wl) // 2), max(0, (wb - wt) // 2))
    width = max(1, min(width, max(1, wr - wl - margin * 2)))
    height = max(1, min(height, max(1, wb - wt - margin * 2)))
    x = min(max(wl + margin, x), wr - margin - width)
    y = min(max(wt + margin, y), wb - margin - height)
    return (int(x), int(y), int(width), int(height))


def ensure_window_visible_on_desktop(hwnd, monitors=None, log=None):
    """掉屏防飞出兜底：窗口完全脱离所有激活屏幕时移回主屏工作区。"""
    log = log or _noop
    try:
        import win32con
        import win32gui

        handle = int(hwnd or 0)
        if not handle or not win32gui.IsWindow(handle):
            return False
        if monitors is None:
            monitors = list_active_monitors()
        if not monitors:
            return False
        rect = _rect_ints(win32gui.GetWindowRect(handle))
        if not rect:
            return False
        if rect_within_virtual_desktop(rect, monitors):
            return True
        primary = None
        for mon in monitors:
            if isinstance(mon, dict) and mon.get("is_primary"):
                primary = mon
                break
        if primary is None:
            primary = monitors[0]
        work = _rect_ints((primary or {}).get("work_rect"))
        if not work:
            return False
        x, y, width, height = compute_park_rect(
            work,
            current_rect=normalize_popout_rect_for_dpi(rect),
            slot_index=0, is_main=False)
        rect_before = rect
        win32gui.SetWindowPos(
            handle, win32con.HWND_BOTTOM, x, y, width, height,
            win32con.SWP_NOACTIVATE)
        _update_normal_position(handle, x, y, width, height, log)
        log("窗口掉出所有屏幕，已无激活移回主屏：%s → (%d,%d %dx%d)" % (
            rect_before, x, y, width, height))
        return True
    except Exception as exc:
        log("窗口防飞出修正失败：", repr(exc))
        return False


def park_window_to_monitor(hwnd, monitor=None, *, cfg=None, slot_index=0,
                           is_main=False, fg_hwnd=None, log=None, verbose=False):
    """把窗口无激活泊到指定非主屏；没有副屏时退化为原地沉底。"""
    log = log or _noop
    cfg = cfg if isinstance(cfg, dict) else {}
    if not cfg.get("副屏常驻", True):
        if verbose:
            log("🪟 跳过泊车：配置「副屏常驻」已关闭（hwnd=%s）" % (hwnd,))
        return False
    try:
        handle = int(hwnd or 0)
    except Exception:
        return False
    if not handle:
        return False
    if fg_hwnd is not None:
        try:
            if int(fg_hwnd or 0) == handle:
                if verbose:
                    log("🪟 跳过泊车：hwnd=%s 当前为前台窗口" % (handle,))
                return False
        except Exception:
            pass
    if monitor is None:
        monitor = pick_parking_monitor(list_active_monitors())
    if not isinstance(monitor, dict):
        if verbose:
            log("🪟 未找到非主泊车屏，原地沉底（hwnd=%s）" % (handle,))
        sink_window(handle, log)
        return False
    work = _rect_ints(monitor.get("work_rect")) \
        or _rect_ints(monitor.get("monitor_rect"))
    if not work:
        if verbose:
            log("🪟 泊车屏 work_rect 无效，原地沉底（hwnd=%s，dev=%s）" % (
                handle, monitor.get("device_name") or "?"))
        sink_window(handle, log)
        return False
    try:
        import win32con
        import win32gui

        if not win32gui.IsWindow(handle):
            return False
        _show_no_activate(handle, log)
        current = _rect_ints(win32gui.GetWindowRect(handle))
        oversized_popout = (not is_main) and bool(current) and (
            _rect_width(current) > _POPOUT_MAX_WIDTH
            or _rect_height(current) > _POPOUT_MAX_HEIGHT
        )
        if current and _rect_fully_within(current, work, tolerance=2) and not oversized_popout:
            if verbose:
                log("🪟 跳过移动：hwnd=%s 已在目标屏 %s（current=%s，work=%s）" % (
                    handle, monitor.get("device_name") or "?", current, work))
            sink_window(handle, log)
            return True
        if not should_park_window(handle, fg_hwnd):
            if verbose:
                log("🪟 跳过泊车：should_park_window=False（hwnd=%s，fg=%s）" % (handle, fg_hwnd))
            return False
        sized_rect = current
        if not is_main and current:
            src_dpi = _DEFAULT_DPI if _rect_fully_within(current, work, tolerance=2) else _window_dpi(handle)
            dst_dpi = _monitor_dpi(monitor)
            sized_rect = normalize_popout_rect_for_dpi(
                current, src_dpi=src_dpi, dst_dpi=dst_dpi) or current
        x, y, width, height = compute_park_rect(
            work, current_rect=sized_rect, slot_index=slot_index, is_main=is_main)
        if width <= 0 or height <= 0:
            sink_window(handle, log)
            return False
        win32gui.SetWindowPos(
            handle, win32con.HWND_BOTTOM, x, y, width, height,
            win32con.SWP_NOACTIVATE)
        after = _rect_ints(win32gui.GetWindowRect(handle))
        if not _rect_fully_within(after, work, tolerance=8):
            # 跨 DPI 移动后 Qt 会在 WM_DPICHANGED 里重算几何；等它处理完再按同一目标补发一次。
            time.sleep(0.05)
            win32gui.SetWindowPos(
                handle, win32con.HWND_BOTTOM, x, y, width, height,
                win32con.SWP_NOACTIVATE)
            after2 = _rect_ints(win32gui.GetWindowRect(handle))
            if not _rect_fully_within(after2, work, tolerance=8):
                log("⚠ 虚拟屏泊车后窗口被拉回/偏离：hwnd=%s → %s 目标=(%d,%d %dx%d) 实际=%s（移前=%s）" % (
                    handle, str(monitor.get("device_name") or "?"), x, y, width, height,
                    after2, current))
                return False
            log("🪟 虚拟屏泊车首次回读偏离，跨 DPI 二次落位成功：hwnd=%s 实际=%s" % (
                handle, after2))
        # 可见的 SW_SHOWNORMAL 独立子窗只走 SetWindowPos。SetWindowPlacement 会按
        # 系统工作区 / DPI 规则重新校验 rcNormalPosition，把窗口直接 clamp 回主屏。
        if is_main or win32gui.IsIconic(handle):
            _update_normal_position(handle, x, y, width, height, log)
        dev_name = str(monitor.get("device_name") or "?")
        virt_tag = "虚拟屏" if is_virtual_display_monitor(monitor) else "物理副屏"
        log("🪟 虚拟屏优先泊车：hwnd=%s → %s (%d,%d %dx%d) [%s]%s" % (
            handle, dev_name, x, y, width, height, virt_tag,
            "（主窗）" if is_main else "（独立子窗 #%d）" % int(slot_index or 0)))
        return True
    except Exception as exc:
        log("窗口泊车失败（不影响发送）：", repr(exc))
        return False


def park_popout_windows(cfg=None, log=None, exclude_hwnd=None, verbose=False):
    """把滞留在物理屏的独立聊天子窗无焦点归位到泊车屏；无副屏时防掉出桌面。"""
    from . import popout as _p
    enum_popout_windows = _p.enum_popout_windows
    log = log or _noop
    cfg = cfg if isinstance(cfg, dict) else {}
    use_parking = bool(cfg.get("副屏常驻", True))
    try:
        import win32gui

        monitors = list_active_monitors()
        park_mon = pick_parking_monitor(monitors) if use_parking else None
        try:
            exclude = int(exclude_hwnd or 0)
        except Exception:
            exclude = 0
        user32 = _priv_user32()
        _ensure_monitor_user32_protos(user32)
        fg = int(user32.GetForegroundWindow() or 0)
        slot = 0
        parked = 0
        windows = enum_popout_windows(log) or []
        for window in windows:
            if not isinstance(window, dict):
                continue
            try:
                handle = int(window.get("hwnd") or 0)
            except Exception:
                continue
            if not handle or handle == fg or handle == exclude:
                continue
            if park_mon is not None:
                if park_window_to_monitor(
                        handle, park_mon, cfg=cfg, slot_index=slot,
                        is_main=False, fg_hwnd=fg, log=log, verbose=verbose):
                    parked += 1
                    slot += 1
                continue
            # 单屏退化或关闭副屏常驻时，仍兜底拉回掉出所有激活屏幕的子窗
            try:
                rect = _rect_ints(win32gui.GetWindowRect(handle))
            except Exception:
                rect = None
            if rect and monitors and not rect_within_virtual_desktop(rect, monitors):
                if ensure_window_visible_on_desktop(handle, monitors=monitors, log=log):
                    if use_parking:
                        sink_window(handle, log)
                    parked += 1
        if verbose or (windows and parked == 0):
            mon_name = str((park_mon or {}).get("device_name") or "None")
            is_virt = is_virtual_display_monitor(park_mon) if park_mon is not None else False
            log("🪟 泊车汇总：目标屏=%s（虚拟=%s）｜work=%s｜枚举子窗=%d｜处理=%d｜fg=%s｜副屏常驻=%s" % (
                mon_name, is_virt, (park_mon or {}).get("work_rect"), len(windows), parked, fg, use_parking))
        return parked
    except Exception:
        return 0
