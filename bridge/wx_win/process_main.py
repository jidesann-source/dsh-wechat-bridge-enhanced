# -*- coding: utf-8 -*-
"""微信窗口层：进程 / 主窗定位 / 固定窗口 / 快照 / 沉底 / 启动还原。

本模块是 `wx_win` 包的公共底座（常量、模块私有 WinDLL 懒加载辅助、
进程归属判断与主窗口操作）。所有 Win32 / UIA / psutil 调用均保持函数内
懒加载，顶层不导入任何系统 GUI 依赖。
"""

from __future__ import annotations

import os
import re
import threading
import time
import unicodedata

WECHAT_PROCESS_NAMES = ("weixin.exe", "wechat.exe")

WECHAT_MAIN_TITLES = ("微信", "Weixin", "WeChat")

_PARK_MARGIN = 12

_DEFAULT_DPI = 96

_POPOUT_MAX_WIDTH = 1060

_POPOUT_MAX_HEIGHT = 820

_VIRTUAL_DISPLAY_HINTS = (
    "virtual display driver",
    "virtual display adapter",
    "virtual display",
    "mttvdd",
    "parsec virtual",
    "iddsample",
    "indirect display",
    "indirect",
    "usbmmidd",
    "spacedesk",
)

GUI_INCOMPOSITION = 0x0040

WM_IME_CONTROL = 0x0283

IMC_GETOPENSTATUS = 0x0005

GCS_COMPSTR = 0x0008

SMTO_ABORTIFHUNG = 0x0002

WM_NULL = 0x0000

SMTO_BLOCK = 0x0001

SW_SHOWMINNOACTIVE = 7

_MAIN_READY_MIN_WIDTH = 300

_MAIN_READY_MIN_HEIGHT = 200

_IME_SEND_TIMEOUT_MS = 50

_IME_SYSTEM_PROCS = frozenset({"textinputhost.exe", "chsime.exe"})

_IME_SYSTEM_CLASSES = frozenset({
    "windows.ui.core.corewindow",
    "microsoft.ui.content.desktopchildsitebridge",
    "applicationframewindow",
})

_IME_DEDICATED_PROC_PREFIXES = (
    "sogoupy", "sogouinput", "sogoucloud", "sgtool",
    "wetype", "qqpy", "baiduime", "baidupinyin",
    "iflytek", "xunfei", "weasel",
)

_IME_EXPLICIT_CLASS_PREFIXES = (
    "sopy_", "sogou_candidate", "sogoupy", "sogou_comp", "sogoucomp",
    "sogoucandidate", "wetype", "qqpy", "baiduime", "baidupinyin",
    "iflytek", "xunfei", "skime", "weasel",
)

_IME_STATUS_HINTS = (
    "status", "toolbar", "tool_bar", "config", "setting", "menu",
    "skin", "update", "install", "floatbar", "statusbar",
)

_DRAFT_PLACEHOLDERS = frozenset({
    "输入消息", "输入", "发消息", "发送消息", "按住鼠标 语音输入文字",
})

_DRAFT_ZERO_WIDTH_RE = re.compile(r"[\u200b-\u200f\ufeff\u2060]")

_POPOUT_FG_IDLE_MS = 2000.0

_SELF_RESIDUE_TTL = 600.0

_SELF_RESIDUE_MAX = 32

_SELF_RESIDUE = {}

_SELF_RESIDUE_LOCK = threading.Lock()

_IME_MAX_WIDTH = 1200

_IME_MAX_HEIGHT = 800

_IME_MAX_AREA = 960000

_USER32_PRIV = None

_KERNEL32_PRIV = None

_IMM32_PRIV = None

_DWMAPI_PRIV = None

_WIN32_ENUM_LOCK = threading.Lock()

_PROCESS_PROTO_LOCK = threading.Lock()
_PROCESS_PROTO_STATE = {"user32": None, "kernel32": None}

_IME_CACHE_TTL = 0.2

_IME_CACHE = {"ts": 0.0, "result": (False, "")}

DWMWA_CLOAKED = 14

_PID_CACHE = {"ts": 0.0, "pids": None, "ttl": 5.0}

_PID_LOCK = threading.Lock()


def _mono_now():
    """单调时钟；单测替换 time 模块无 monotonic 时退回 time.time。"""
    try:
        return time.monotonic()
    except Exception:
        return time.time()

_FULLSCREEN_IGNORE_PROCS = frozenset({
    "explorer.exe",
    "shellexperiencehost.exe",
    "searchhost.exe",
    "startmenuexperiencehost.exe",
    "lockapp.exe",
    "dwm.exe",
    "weixin.exe",
    "wechat.exe",
})

_FULLSCREEN_IGNORE_CLASSES = frozenset({
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
})

_POPOUT_MENU_LABELS = (
    "独立窗口显示",
    "在独立窗口中打开",
    "独立窗口打开",
    "pop out",
    "open in new window",
)

_SESSION_TIME_TAIL_RE = re.compile(
    r"(?:\s+(?:\d{1,2}:\d{2}|昨天|前天|星期[一二三四五六日天]|周[一二三四五六日天]|"
    r"\d{2,4}[/-]\d{1,2}[/-]\d{1,2}|\d{1,2}月\d{1,2}日)(?:\s+.*)?)$"
)

def _priv_user32():
    global _USER32_PRIV
    if _USER32_PRIV is None:
        import ctypes

        _USER32_PRIV = ctypes.WinDLL("user32", use_last_error=True)
    return _USER32_PRIV


def _priv_kernel32():
    global _KERNEL32_PRIV
    if _KERNEL32_PRIV is None:
        import ctypes

        _KERNEL32_PRIV = ctypes.WinDLL("kernel32", use_last_error=True)
    return _KERNEL32_PRIV


def _priv_imm32():
    global _IMM32_PRIV
    if _IMM32_PRIV is None:
        import ctypes

        _IMM32_PRIV = ctypes.WinDLL("imm32")
    return _IMM32_PRIV


def _priv_dwmapi():
    global _DWMAPI_PRIV
    if _DWMAPI_PRIV is None:
        import ctypes

        _DWMAPI_PRIV = ctypes.WinDLL("dwmapi")
    return _DWMAPI_PRIV


def _set_proc_proto(owner, name, argtypes=None, restype=None):
    """安全设置单个 Win32 原型；测试替身缺函数/只读属性时静默跳过。"""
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


def _ensure_process_user32_protos(user32):
    """一次性为 process_main 使用的 user32 API 声明完整原型。"""
    with _PROCESS_PROTO_LOCK:
        if _PROCESS_PROTO_STATE.get("user32") is user32:
            return user32
        try:
            import ctypes
            import ctypes.wintypes as wt

            _set_proc_proto(user32, "GetForegroundWindow", [], wt.HWND)
            _set_proc_proto(user32, "IsWindow", [wt.HWND], wt.BOOL)
            _set_proc_proto(user32, "SetForegroundWindow", [wt.HWND], wt.BOOL)
            _set_proc_proto(
                user32, "GetWindowThreadProcessId",
                [wt.HWND, ctypes.POINTER(wt.DWORD)], wt.DWORD,
            )
            _set_proc_proto(
                user32, "AttachThreadInput", [wt.DWORD, wt.DWORD, wt.BOOL], wt.BOOL,
            )
            _set_proc_proto(user32, "BringWindowToTop", [wt.HWND], wt.BOOL)
            _set_proc_proto(user32, "IsHungAppWindow", [wt.HWND], wt.BOOL)
            _set_proc_proto(
                user32, "SendMessageTimeoutW",
                [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM,
                 wt.UINT, wt.UINT, ctypes.POINTER(ctypes.c_size_t)],
                ctypes.c_size_t,
            )
        except Exception:
            pass
        _PROCESS_PROTO_STATE["user32"] = user32
        return user32


def _ensure_process_kernel32_protos(kernel32):
    """一次性为 process_main 使用的 kernel32 API 声明完整原型。"""
    with _PROCESS_PROTO_LOCK:
        if _PROCESS_PROTO_STATE.get("kernel32") is kernel32:
            return kernel32
        try:
            import ctypes
            import ctypes.wintypes as wt

            _set_proc_proto(kernel32, "GetCurrentThreadId", [], wt.DWORD)
            _set_proc_proto(
                kernel32, "OpenProcess", [wt.DWORD, wt.BOOL, wt.DWORD], wt.HANDLE,
            )
            _set_proc_proto(
                kernel32, "QueryFullProcessImageNameW",
                [wt.HANDLE, wt.DWORD, wt.LPWSTR, ctypes.POINTER(wt.DWORD)],
                wt.BOOL,
            )
            _set_proc_proto(kernel32, "CloseHandle", [wt.HANDLE], wt.BOOL)
        except Exception:
            pass
        _PROCESS_PROTO_STATE["kernel32"] = kernel32
        return kernel32


def _compat_user32(ctypes_mod=None):
    """真实环境返回带原型的私有 user32；单测注入的假 ctypes 走其 windll。"""
    try:
        if ctypes_mod is None:
            import ctypes as ctypes_mod
        if getattr(ctypes_mod, "WinDLL", None) is not None:
            return _ensure_process_user32_protos(_priv_user32())
        windll = getattr(ctypes_mod, "windll", None)
        u32 = getattr(windll, "user32", None) if windll is not None else None
        if u32 is not None:
            return u32
    except Exception:
        pass
    try:
        return _ensure_process_user32_protos(_priv_user32())
    except Exception:
        return None


def _compat_kernel32(ctypes_mod=None):
    """真实环境返回带原型的私有 kernel32；单测假 ctypes 有 kernel32 时兼容之。"""
    try:
        if ctypes_mod is None:
            import ctypes as ctypes_mod
        if getattr(ctypes_mod, "WinDLL", None) is not None:
            return _ensure_process_kernel32_protos(_priv_kernel32())
        windll = getattr(ctypes_mod, "windll", None)
        k32 = getattr(windll, "kernel32", None) if windll is not None else None
        if k32 is not None:
            return k32
    except Exception:
        pass
    try:
        return _ensure_process_kernel32_protos(_priv_kernel32())
    except Exception:
        return None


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
    """当前微信进程 PID 集合；psutil 不可用 / 查询失败返回 None（不写缓存）。

    枚举成功但没有微信进程时返回空 ``set()``，与「枚举失败」严格区分：
    后者不能污染缓存，前者在窗口归属判断里表示当前没有任何微信窗口。
    """
    now = _mono_now()
    try:
        cached_ttl = float(ttl)
    except Exception:
        cached_ttl = 5.0
    with _PID_LOCK:
        cached = _PID_CACHE.get("pids")
        try:
            cached_ts = float(_PID_CACHE.get("ts") or 0.0)
        except Exception:
            cached_ts = 0.0
        if (not force and cached is not None
                and 0.0 <= now - cached_ts < cached_ttl):
            return set(cached)
    try:
        import psutil
    except Exception:
        return None
    try:
        out = set()
        for proc in psutil.process_iter(["pid", "name"]):
            try:
                info = proc.info or {}
                if is_wechat_process_name(info.get("name")):
                    out.add(int(info.get("pid")))
            except Exception:
                continue
    except Exception:
        return None
    with _PID_LOCK:
        _PID_CACHE["ts"] = _mono_now()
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
    # pids is None：psutil 不可用 / 枚举异常 → 兜底放行；
    # pids 为空集合：枚举成功但当前没有微信进程 → 不再放行任何同标题窗口。
    if pids is None:
        return True
    try:
        pids = set(pids)
    except Exception:
        return True
    if not pids:
        return False
    pid = _pid_of(hwnd)
    if pid is None:
        # 查不到就放行：宁可多认一个窗口，也别把真微信挡在外面
        return True
    return pid in pids


def _process_name_of_pid(pid):
    """按 PID 查进程名；psutil 不可用时用 QueryFullProcessImageNameW 兜底。"""
    try:
        import psutil

        return str(psutil.Process(int(pid)).name() or "")
    except Exception:
        pass
    try:
        import ctypes
        import ctypes.wintypes as wt

        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        kernel32 = _ensure_process_kernel32_protos(_priv_kernel32())
        handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
        if not handle:
            return ""
        try:
            buf = ctypes.create_unicode_buffer(1024)
            size = wt.DWORD(len(buf))
            if kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
                return os.path.basename(buf.value or "")
        finally:
            kernel32.CloseHandle(handle)
    except Exception:
        pass
    return ""


def _window_pid(hwnd):
    """取窗口 PID；取不到返回 0。"""
    try:
        import win32process

        return int(win32process.GetWindowThreadProcessId(hwnd)[1] or 0)
    except Exception:
        pass
    try:
        import ctypes
        import ctypes.wintypes as wt

        pid = wt.DWORD()
        user32 = _compat_user32(ctypes)
        if user32 is None:
            return 0
        user32.GetWindowThreadProcessId(
            wt.HWND(int(hwnd)), ctypes.byref(pid))
        return int(pid.value or 0)
    except Exception:
        return 0


def window_belongs_to_wechat(hwnd):
    """严格判断窗口是否属于 Weixin.exe / WeChat.exe。

    与 ``_hwnd_belongs_to_wechat`` 不同：查不到进程名时返回 False，
    绝不因为「未知」就误认成微信 —— 还焦点前必须确认当前前台真是微信。
    """
    try:
        handle = int(hwnd or 0)
        if not handle:
            return False
        pid = _window_pid(handle)
        if not pid:
            return False
        return is_wechat_process_name(_process_name_of_pid(pid))
    except Exception:
        return False


def _window_area(hwnd):
    try:
        import win32gui

        left, top, right, bottom = win32gui.GetWindowRect(hwnd)
        return max(0, right - left) * max(0, bottom - top)
    except Exception:
        return 0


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
    if pids is not None:
        try:
            pids = set(int(x) for x in pids)
        except Exception:
            pids = None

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


def _rect_ints(value):
    """把矩形规整成 ``(left, top, right, bottom)``；无效返回 None。"""
    try:
        left, top, right, bottom = (int(v) for v in value)
    except Exception:
        return None
    if right <= left or bottom <= top:
        return None
    return (left, top, right, bottom)


def _rect_width(rect):
    return max(0, int(rect[2]) - int(rect[0]))


def _rect_height(rect):
    return max(0, int(rect[3]) - int(rect[1]))


def _intersect_area(a, b):
    try:
        left = max(int(a[0]), int(b[0]))
        top = max(int(a[1]), int(b[1]))
        right = min(int(a[2]), int(b[2]))
        bottom = min(int(a[3]), int(b[3]))
    except Exception:
        return 0
    if right <= left or bottom <= top:
        return 0
    return (right - left) * (bottom - top)


def _rect_fully_within(inner, outer, tolerance=2):
    """窗口矩形是否完全在 work_rect 内（允许少量系统边框误差）。"""
    if not inner or not outer:
        return False
    try:
        tol = max(0, int(tolerance))
    except Exception:
        tol = 0
    return (
        int(inner[0]) >= int(outer[0]) - tol
        and int(inner[1]) >= int(outer[1]) - tol
        and int(inner[2]) <= int(outer[2]) + tol
        and int(inner[3]) <= int(outer[3]) + tol
    )


def _snapshot_restore_foreground(snap):
    """只有当前前台仍属于微信时才还焦点，避免把主人正在别处的输入拽走。"""
    try:
        import ctypes

        fg = snap.get("foreground")
        user32 = _compat_user32(ctypes)
        if user32 is None:
            return
        current = user32.GetForegroundWindow()
        if not fg or fg == current or not user32.IsWindow(fg):
            return
        if not window_belongs_to_wechat(current):
            return
        # 优先走 AttachThreadInput 温和还焦点；但旧单测的极简 FakeUser32
        # 只有 GetForegroundWindow/IsWindow/SetForegroundWindow，缺少线程
        # 输入 API 时优雅回退直接 SetForegroundWindow。
        if (hasattr(user32, "AttachThreadInput")
                and hasattr(user32, "GetWindowThreadProcessId")):
            restore_foreground_safely(fg, log=None, current_hwnd=current)
        else:
            user32.SetForegroundWindow(fg)
    except Exception:
        pass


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
    """把微信主窗口摆成固定位置；未配固定窗口时保持主人摆放位置不动。

    独立聊天子窗继续由 ``park_popout_windows`` 泊到虚拟 / 副屏，主窗绝不主动
    送进虚拟屏；仅当主窗当前可见且误留在虚拟屏（或掉出所有屏幕）时，无激活
    接回物理主屏。
    """
    from . import monitors as _m
    _repair_offscreen_target = _m._repair_offscreen_target
    _update_normal_position = _m._update_normal_position
    compute_park_rect = _m.compute_park_rect
    is_rect_on_virtual_display = _m.is_rect_on_virtual_display
    list_active_monitors = _m.list_active_monitors
    pick_physical_monitor = _m.pick_physical_monitor
    rect_within_virtual_desktop = _m.rect_within_virtual_desktop
    sanitize_normal_position = _m.sanitize_normal_position
    log = log or _noop
    cfg = cfg if isinstance(cfg, dict) else {}
    target = fixed_window_target(cfg)
    hwnd = find_main_window(log)
    if not hwnd:
        return False
    try:
        import win32con
        import win32gui

        if not target:
            if not win32gui.IsWindowVisible(hwnd) or win32gui.IsIconic(hwnd):
                if win32gui.IsIconic(hwnd):
                    sanitize_normal_position(hwnd, list_active_monitors(), log)
                return True
            monitors = list_active_monitors()
            current = _rect_ints(win32gui.GetWindowRect(hwnd))
            if not current or not monitors:
                return True
            on_virtual = is_rect_on_virtual_display(current, monitors)
            within_desktop = rect_within_virtual_desktop(current, monitors)
            if within_desktop and not on_virtual:
                return True
            try:
                import ctypes
                user32 = _compat_user32(ctypes)
                if user32 is not None and int(user32.GetForegroundWindow() or 0) == int(hwnd):
                    return True
            except Exception:
                pass
            phys = pick_physical_monitor(monitors) or monitors[0]
            phys_work = _rect_ints(phys.get("work_rect")) \
                or _rect_ints(phys.get("monitor_rect"))
            if not phys_work:
                return False
            rx, ry, rw, rh = compute_park_rect(
                phys_work, current_rect=current, is_main=True)
            if rw <= 0 or rh <= 0:
                return False
            win32gui.SetWindowPos(
                hwnd, 0, rx, ry, rw, rh,
                win32con.SWP_NOACTIVATE | win32con.SWP_NOZORDER)
            _update_normal_position(hwnd, rx, ry, rw, rh, log)
            log("窗口定位：%dx%d @ (%d,%d)（主窗已无激活接回物理屏）" % (
                rw, rh, rx, ry))
            return True

        if not win32gui.IsWindowVisible(hwnd) or win32gui.IsIconic(hwnd):
            # 窗口被收进托盘/隐藏或处于最小化僵尸态时，走安全还原：
            # SW_RESTORE + 修正正常坐标 + 沉底 + 还焦点，避免制造半吊子僵尸窗。
            # 固定窗口还原最小化主窗前必须尊重 IME / 打字检测：主人正在输入
            # 时不抢窗口、不搅乱输入焦点。
            try:
                from . import guards as _guards

                _ime_on, _ime_why = _guards.detect_ime_active(log)
                _idle_ms = _guards.get_idle_ms()
                _typing, _typing_why = _guards.has_typing_activity(
                    _idle_ms, _ime_on)
                if _typing:
                    log("窗口固定：检测到输入活动（%s），暂不还原最小化主窗" % (
                        _typing_why or _ime_why or "typing"))
                    return False
            except Exception:
                pass
            if not _reveal_hidden_main_window(hwnd, log):
                log("窗口固定：主窗安全还原失败，跳过 SetWindowPos")
                return False
            try:
                if win32gui.IsIconic(hwnd):
                    log("窗口固定：主窗仍处于最小化，跳过 SetWindowPos")
                    return False
            except Exception:
                return False
        left, top, right, bottom = win32gui.GetWindowRect(hwnd)
        target = _repair_offscreen_target(target, list_active_monitors())
        if (not force) and abs(left - target[0]) <= 2 \
                and abs(top - target[1]) <= 2 \
                and abs((right - left) - target[2]) <= 2 \
                and abs((bottom - top) - target[3]) <= 2:
            return True
        win32gui.SetWindowPos(
            hwnd, 0, target[0], target[1], target[2], target[3],
            win32con.SWP_NOACTIVATE | win32con.SWP_NOZORDER)
        # 只 SetWindowPos 不够：SW_RESTORE / 最小化后再恢复会按系统记的
        # 「正常位置」摆回去（常是 600×541 的窄窗口，UIA 树里没有搜索框）。
        _update_normal_position(
            hwnd, target[0], target[1], target[2], target[3], log)
        log("窗口定位：%dx%d @ (%d,%d)%s" % (
            target[2], target[3], target[0], target[1],
            "（启动设一次）" if force else ""))
        return True
    except Exception as exc:
        log("窗口定位失败：", repr(exc))
        return False


def snapshot_window(log=None):
    """记下发送前窗口长什么样：句柄、最小化、前台、矩形与是否在泊车屏。"""
    from . import monitors as _m
    list_active_monitors = _m.list_active_monitors
    pick_parking_monitor = _m.pick_parking_monitor
    rect_in_monitor = _m.rect_in_monitor
    snap = {
        "hwnd": None, "iconic": False, "foreground": None, "visible": True,
        "rect": None, "was_on_parking": False, "was_on_physical_open": False,
    }
    try:
        import ctypes
        import win32gui

        hwnd = find_main_window(log)
        if not hwnd:
            return snap
        snap["hwnd"] = hwnd
        snap["iconic"] = bool(win32gui.IsIconic(hwnd))
        snap["visible"] = bool(win32gui.IsWindowVisible(hwnd))
        user32 = _compat_user32(ctypes)
        snap["foreground"] = (user32.GetForegroundWindow() or None) if user32 is not None else None
        rect = _rect_ints(win32gui.GetWindowRect(hwnd))
        snap["rect"] = rect
        park_mon = pick_parking_monitor(list_active_monitors())
        if rect and park_mon is not None:
            on_parking = rect_in_monitor(rect, park_mon.get("monitor_rect"))
            snap["was_on_parking"] = bool(on_parking)
            snap["was_on_physical_open"] = bool(
                not snap["iconic"] and snap["visible"]
                and not on_parking)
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
        # 严禁对最小化窗口单独调 SW_SHOWNOACTIVATE：会制造
        # vis=1, iconic=1, (-25600,-25600) 的僵尸态。最小化时仅沉底即可。
        win32gui.SetWindowPos(
            hwnd, win32con.HWND_BOTTOM, 0, 0, 0, 0,
            win32con.SWP_NOMOVE | win32con.SWP_NOSIZE | win32con.SWP_NOACTIVATE)
        return True
    except Exception as exc:
        log("窗口沉底失败（不影响发送）：", repr(exc))
        return False


def restore_window(snap, cfg=None, log=None):
    """把主窗状态还回去；主窗只原地沉底 / 维持最小化，不再挪去虚拟屏。"""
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
        # 原本藏在托盘的微信：无激活隐藏回去；原本最小化：用无激活最小化
        # SW_SHOWMINNOACTIVE(7)，绝不制造抢焦点僵尸窗。隐藏/最小化后仍还焦点。
        if not snap.get("visible", True):
            try:
                win32gui.ShowWindow(hwnd, 0)          # SW_HIDE
            except Exception:
                pass
            _snapshot_restore_foreground(snap)
            return
        if snap.get("iconic"):
            try:
                win32gui.ShowWindow(hwnd, SW_SHOWMINNOACTIVE)  # 7
            except Exception:
                pass
            _snapshot_restore_foreground(snap)
            return
        _snapshot_restore_foreground(snap)
    except Exception:
        pass


def watch_minimized(hwnd, log=None, max_sec=120.0):
    """发送期间盯着窗口有没有被拉起来（只记录，不动手），返回停止 Event。

    用 ``stopped.wait(0.25)`` 可被调用方立即唤醒退出，并限制最大存活时长
    （默认 120 秒），防止异常路径漏停时留下永久孤儿线程。
    """
    import threading

    log = log or _noop
    stopped = threading.Event()
    try:
        max_life = max(0.0, float(max_sec))
    except Exception:
        max_life = 120.0

    def _run():
        reported = False
        started = _mono_now()
        while not stopped.is_set():
            if _mono_now() - started >= max_life:
                stopped.set()
                break
            try:
                import win32gui

                if hwnd and win32gui.IsWindow(hwnd) and not win32gui.IsIconic(hwnd):
                    if not reported:
                        log("窗口被拉起来了（发送过程中）")
                        reported = True
            except Exception:
                pass
            if stopped.wait(0.25):
                break

    threading.Thread(target=_run, daemon=True).start()
    return stopped


def wechat_is_foreground(log=None):
    """微信此刻是不是前台窗口；全局回车只在前台时才敢按。"""
    try:
        import ctypes

        hwnd = find_main_window(log)
        user32 = _compat_user32(ctypes)
        return bool(hwnd) and user32 is not None and user32.GetForegroundWindow() == hwnd
    except Exception:
        return False


def strong_foreground(hwnd, log=None):
    """把窗口真正顶到前台（AttachThreadInput 绕过前台锁定）。"""
    log = log or _noop
    try:
        import ctypes

        user32 = _compat_user32(ctypes)
        if user32 is None:
            return False
        try:
            target = int(hwnd or 0)
        except Exception:
            return False
        if not target:
            return False
        is_win_fn = getattr(user32, "IsWindow", None)
        if is_win_fn is not None:
            try:
                if not bool(is_win_fn(target)):
                    log("强设前台失败：目标窗口不存在 %s" % target)
                    return False
            except Exception:
                pass
        fg = user32.GetForegroundWindow()
        hung_fn = getattr(user32, "IsHungAppWindow", None)
        if fg and hung_fn is not None:
            try:
                if bool(hung_fn(fg)):
                    log("强设前台跳过：当前前台窗口消息泵无响应 %s" % fg)
                    return False
            except Exception:
                pass
        kernel32 = _compat_kernel32(ctypes)
        tid_me = 0
        if kernel32 is not None:
            try:
                tid_me = int(kernel32.GetCurrentThreadId() or 0)
            except Exception:
                tid_me = 0
        tid_fg = 0
        try:
            if fg:
                tid_fg = int(user32.GetWindowThreadProcessId(fg, None) or 0)
        except Exception:
            tid_fg = 0
        attached = False
        if tid_me and tid_fg and tid_fg != tid_me:
            try:
                attached = bool(user32.AttachThreadInput(tid_me, tid_fg, True))
            except Exception:
                attached = False
        ok = False
        try:
            try:
                ok = bool(user32.SetForegroundWindow(target))
            except Exception:
                ok = False
            try:
                user32.BringWindowToTop(target)
            except Exception:
                pass
        finally:
            if attached:
                try:
                    user32.AttachThreadInput(tid_me, tid_fg, False)
                except Exception:
                    pass
        return bool(ok)
    except Exception as exc:
        log("强设前台失败：", repr(exc))
        return False


def restore_foreground_safely(target_hwnd, log=None, current_hwnd=None,
                              only_if_fg_hwnd=None):
    """只在前台仍属于微信时，把焦点温和还给 target；尝试一次，绝不阻塞。

    纯后台发送可能被微信自己把子窗顶到前台。这里用 ``AttachThreadInput``
    临时打通线程输入队列后调一次 ``SetForegroundWindow``，无论成败都在
    ``finally`` 里解绑，绝不循环等待，也绝不把主人已经切走的窗口拽回来。

    ``only_if_fg_hwnd`` 用于更严格的场景：只有当前前台仍等于指定句柄
    （例如刚被微信顶起的独立子窗）时才还焦点；用户主动切到微信主窗或
    其他窗口时绝不拽回。
    """
    log = log or _noop
    try:
        import ctypes

        user32 = _compat_user32(ctypes)
        if user32 is None:
            return False
        target = int(target_hwnd or 0)
        if not target:
            return False
        current = (int(current_hwnd or 0) if current_hwnd is not None
                   else int(user32.GetForegroundWindow() or 0))
        if not current:
            return False
        if only_if_fg_hwnd is not None:
            try:
                required = int(only_if_fg_hwnd or 0)
            except (TypeError, ValueError):
                required = 0
            if not required or current != required:
                log("ℹ 还焦点跳过：当前前台 %s 已不是刚被顶起的子窗 %s"
                    % (current, required or only_if_fg_hwnd))
                return False
        if current == target:
            return True
        if not bool(user32.IsWindow(target)):
            log("⚠ 还焦点跳过：目标窗口已不存在 %s" % target)
            return False
        # 只有当前前台仍是微信时才允许还焦点；主人已切去别的窗口就绝不拽回
        if not window_belongs_to_wechat(current):
            log("ℹ 还焦点跳过：当前前台已不是微信 %s" % current)
            return False
        kernel32 = _compat_kernel32(ctypes)
        if kernel32 is None:
            return False
        tid_me = int(kernel32.GetCurrentThreadId() or 0)
        tid_cur = int(user32.GetWindowThreadProcessId(current, None) or 0)
        tid_tgt = int(user32.GetWindowThreadProcessId(target, None) or 0)
        attached_cur = False
        attached_tgt = False
        ok = False
        try:
            if tid_me and tid_cur and tid_me != tid_cur:
                attached_cur = bool(user32.AttachThreadInput(tid_me, tid_cur, True))
            if tid_me and tid_tgt and tid_me != tid_tgt and tid_tgt != tid_cur:
                attached_tgt = bool(user32.AttachThreadInput(tid_me, tid_tgt, True))
            ok = bool(user32.SetForegroundWindow(target))
        finally:
            if attached_tgt:
                try:
                    user32.AttachThreadInput(tid_me, tid_tgt, False)
                except Exception:
                    pass
            if attached_cur:
                try:
                    user32.AttachThreadInput(tid_me, tid_cur, False)
                except Exception:
                    pass
        if ok:
            log("↩ 纯后台发送后已把焦点还给原前台窗口：%s" % target)
        else:
            log("⚠ 纯后台发送后还焦点失败（不阻塞，继续）：%s" % target)
        return ok
    except Exception as exc:
        try:
            log("⚠ 纯后台发送后还焦点异常（不阻塞）：", repr(exc))
        except Exception:
            pass
        return False


def should_skip_tray_main_prewarm(cfg, main_visible, main_iconic=False):
    """优先独立子窗模式且主窗藏在托盘或处于最小化时，启动预热应跳过强拉主窗。"""
    return bool((cfg or {}).get("优先独立子窗", True)) and (
        (not bool(main_visible)) or bool(main_iconic)
    )


def is_window_responsive(hwnd, timeout_ms=400):
    """非阻塞探测窗口消息泵是否存活：先判 IsHungAppWindow，再发 WM_NULL 超时探测。"""
    try:
        handle = int(hwnd or 0)
        if not handle:
            return False
        import ctypes
        import ctypes.wintypes as wt

        user32 = _priv_user32()
        _ensure_process_user32_protos(user32)
        if not bool(user32.IsWindow(wt.HWND(handle))):
            return False
        try:
            if bool(user32.IsHungAppWindow(wt.HWND(handle))):
                return False
        except Exception:
            pass
        result = ctypes.c_size_t(0)
        ok = user32.SendMessageTimeoutW(
            wt.HWND(handle),
            WM_NULL,
            0,
            0,
            SMTO_ABORTIFHUNG | SMTO_BLOCK,
            max(50, int(timeout_ms or 400)),
            ctypes.byref(result),
        )
        return bool(ok)
    except Exception:
        return False


def is_main_window_ready_for_uia(hwnd, *, responsive_fn=None, timeout_ms=400):
    """严格判断微信主窗是否已处于可安全执行 UIA 与右键弹窗的健康可见态。"""
    try:
        handle = int(hwnd or 0)
        if not handle:
            return False
        import win32gui

        if not win32gui.IsWindow(handle):
            return False
        if not win32gui.IsWindowVisible(handle):
            return False
        if win32gui.IsIconic(handle):
            return False
        if _is_window_cloaked(handle):
            return False
        rect = _rect_ints(win32gui.GetWindowRect(handle))
        if not rect:
            return False
        if rect[0] <= -10000 or rect[1] <= -10000:
            return False
        if _rect_width(rect) < _MAIN_READY_MIN_WIDTH or _rect_height(rect) < _MAIN_READY_MIN_HEIGHT:
            return False
        probe = responsive_fn or is_window_responsive
        return bool(probe(handle, timeout_ms=timeout_ms))
    except Exception:
        return False


def _is_window_cloaked(hwnd):
    """检查窗口是否被 DWM cloak（Win11 托盘/隐藏窗口仍可能 IsWindowVisible）。"""
    try:
        import ctypes
        import ctypes.wintypes as wt

        dwmapi = _priv_dwmapi()
        if dwmapi is None:
            return False
        with _PROCESS_PROTO_LOCK:
            if _PROCESS_PROTO_STATE.get("dwmapi") is not dwmapi:
                _set_proc_proto(
                    dwmapi, "DwmGetWindowAttribute",
                    [wt.HWND, wt.DWORD, ctypes.c_void_p, wt.DWORD],
                    ctypes.c_long,
                )
                _PROCESS_PROTO_STATE["dwmapi"] = dwmapi
        cloaked = ctypes.c_int(0)
        ret = dwmapi.DwmGetWindowAttribute(
            int(hwnd), DWMWA_CLOAKED, ctypes.byref(cloaked),
            ctypes.sizeof(cloaked))
        return int(ret) == 0 and int(cloaked.value or 0) != 0
    except Exception:
        return False


def wait_main_window_ready_for_uia(
    hwnd, *, timeout=1.2, interval=0.2, sleep=time.sleep, responsive_fn=None, timeout_ms=400
):
    """轮询等待主窗完成恢复并响应消息泵；超时返回 False，绝不硬闯未就绪 UIA。"""
    deadline = _mono_now() + max(0.0, float(timeout or 0.0))
    while True:
        if is_main_window_ready_for_uia(
            hwnd, responsive_fn=responsive_fn, timeout_ms=timeout_ms
        ):
            return True
        if _mono_now() >= deadline:
            return False
        try:
            sleep(max(0.05, float(interval or 0.2)))
        except Exception:
            return False


def resolve_hidden_main_popout_policy(cfg, main_visible, main_iconic=False, manual=False):
    """纯函数：决策主窗在可见/最小化/托盘隐藏时的自动弹子窗策略。

    返回值:
      {
        "action": "proceed" | "reveal_safe" | "defer_hidden",
        "state": "visible" | "minimized" | "tray_hidden",
        "need_strict_idle": bool,
        "reason": str,
      }
    """
    cfg = cfg if isinstance(cfg, dict) else {}
    vis = bool(main_visible)
    ico = bool(main_iconic)
    if vis and not ico:
        return {
            "action": "proceed",
            "state": "visible",
            "need_strict_idle": False,
            "reason": "main_visible",
        }
    if not vis:
        allow_tray = bool(manual) or bool(cfg.get("托盘隐藏自动弹子窗", True))
        if allow_tray:
            return {
                "action": "reveal_safe",
                "state": "tray_hidden",
                "need_strict_idle": not bool(manual),
                "reason": "tray_hidden_reveal_safe",
            }
        return {
            "action": "defer_hidden",
            "state": "tray_hidden",
            "need_strict_idle": True,
            "reason": "tray_hidden_policy_disabled",
        }
    # vis=True, ico=True：最小化在任务栏
    allow_min = bool(manual) or bool(cfg.get("最小化自动弹子窗", True))
    if allow_min:
        return {
            "action": "reveal_safe",
            "state": "minimized",
            "need_strict_idle": not bool(manual),
            "reason": "minimized_reveal_safe",
        }
    return {
        "action": "defer_hidden",
        "state": "minimized",
        "need_strict_idle": True,
        "reason": "minimized_policy_disabled",
    }


def _reveal_hidden_main_window(hwnd, log=None, *, verify_ready=False, responsive_fn=None):
    """主窗被收进托盘/最小化僵尸态时安全还原并沉底，防止 WeChatGUI 抓错独立子窗。"""
    from . import monitors as _m
    list_active_monitors = _m.list_active_monitors
    sanitize_normal_position = _m.sanitize_normal_position
    if not hwnd:
        return False
    log = log or _noop
    try:
        import win32con
        import win32gui
    except Exception:
        return False
    try:
        is_win = getattr(win32gui, "IsWindow", None)
        if is_win is not None:
            try:
                if not is_win(hwnd):
                    return False
            except Exception:
                pass
        try:
            was_visible = bool(win32gui.IsWindowVisible(hwnd))
        except Exception:
            was_visible = True
        try:
            was_iconic = bool(win32gui.IsIconic(hwnd))
        except Exception:
            was_iconic = False
        if was_visible and not was_iconic:
            return False

        fg_before = 0
        try:
            import ctypes
            user32 = _compat_user32(ctypes)
            fg_before = int(user32.GetForegroundWindow() or 0) if user32 is not None else 0
        except Exception:
            fg_before = 0

        # 若启用 verify_ready，唤起前先探测消息泵是否已挂起，已挂起则绝不触碰
        if verify_ready:
            probe = responsive_fn or is_window_responsive
            if not probe(hwnd, timeout_ms=400):
                log("⚠ 微信主窗当前无响应（疑似挂起），取消安全唤起以防僵死")
                return False

        if was_iconic or (not was_visible):
            try:
                sanitize_normal_position(hwnd, list_active_monitors(), log)
            except Exception:
                pass

        # 严禁单独 SW_SHOWNOACTIVATE 硬拉托盘隐藏/最小化主窗，改用 SW_RESTORE。
        try:
            win32gui.ShowWindow(hwnd, getattr(win32con, "SW_RESTORE", 9))
        except Exception:
            pass

        try:
            time.sleep(0.25)
        except Exception:
            pass

        need_syscommand = False
        try:
            still_iconic = bool(win32gui.IsIconic(hwnd))
        except Exception:
            still_iconic = False
        try:
            rect = win32gui.GetWindowRect(hwnd)
            left_offscreen = bool(rect) and int(rect[0]) <= -10000
        except Exception:
            left_offscreen = False
        if still_iconic or left_offscreen:
            need_syscommand = True
        if need_syscommand:
            try:
                import ctypes
                # WM_SYSCOMMAND(0x0112) + SC_RESTORE(0xF120), SMTO_ABORTIFHUNG(0x0002)
                user32 = _compat_user32(ctypes)
                if user32 is not None:
                    user32.SendMessageTimeoutW(
                        int(hwnd), 0x0112, 0xF120, 0, 0x0002, 500, None)
            except Exception:
                pass

        try:
            time.sleep(0.35)
        except Exception:
            pass

        if verify_ready:
            ready = wait_main_window_ready_for_uia(
                hwnd, timeout=1.2, interval=0.2, responsive_fn=responsive_fn
            )
            if not ready:
                # 唤起未生效（如托盘深睡未响应）：立刻按原态收回并还焦点，严禁继续进 UIA
                try:
                    if not was_visible:
                        win32gui.ShowWindow(hwnd, 0)
                    elif was_iconic:
                        win32gui.ShowWindow(hwnd, getattr(win32con, "SW_SHOWMINNOACTIVE", SW_SHOWMINNOACTIVE))
                except Exception:
                    pass
                if fg_before and not window_belongs_to_wechat(fg_before):
                    try:
                        restore_foreground_safely(fg_before, log)
                    except Exception:
                        pass
                log("⚠ 微信主窗安全唤起后未进入可交互就绪态，已中止本次 UIA 操作并还原主窗")
                return False

        try:
            sink_window(hwnd, log)
        except Exception:
            pass

        if fg_before and not window_belongs_to_wechat(fg_before):
            try:
                restore_foreground_safely(
                    fg_before, log, only_if_fg_hwnd=hwnd)
            except Exception:
                pass

        log("窗口被藏在托盘/最小化，已安全还原并沉底（防僵死）")
        return True
    except Exception:
        return False


def ensure_gui_main_window(
    gui_box,
    gui_cls,
    cfg=None,
    log=None,
    fix_fn=None,
    find_main_fn=None,
    quiet_fn=None,
    park_fn=None,
    reveal_fn=None,
):
    """保证 WeChatGUI 始终绑定到微信主窗口，绝不误绑独立聊天子窗。"""
    log = log or _noop
    find_main_fn = find_main_fn or find_main_window
    fix_fn = fix_fn if fix_fn is not None else fix_window
    if park_fn is None:
        from . import monitors as _m
        park_fn = _m.park_popout_windows
    reveal_fn = reveal_fn or _reveal_hidden_main_window

    def _safe_main_hwnd():
        try:
            return find_main_fn(log)
        except Exception:
            return None

    def _cached_kind(gui):
        kind_info = getattr(gui, "_uia_window_kind", None)
        if isinstance(kind_info, (tuple, list)) and len(kind_info) >= 2:
            return kind_info[1]
        return None

    main_hwnd = _safe_main_hwnd()
    gui = gui_box.get("gui") if isinstance(gui_box, dict) else None
    if gui is not None:
        cur_hwnd = getattr(gui, "main_hwnd", None)
        kind = _cached_kind(gui)
        misbound = (bool(main_hwnd) and cur_hwnd != main_hwnd) or (
            kind in ("chat", "history"))
        if not misbound:
            return gui
        if main_hwnd and hasattr(gui, "use_window"):
            try:
                if gui.use_window(main_hwnd) and getattr(gui, "main_hwnd", None) == main_hwnd:
                    log("⚠ WeChatGUI 原绑窗口(%r, kind=%r)偏离主窗，已自动切回主窗(%r)" % (
                        cur_hwnd, kind, main_hwnd))
                    return gui
            except Exception as exc:
                log("⚠ WeChatGUI 切回主窗失败，准备重建：", repr(exc))
        if isinstance(gui_box, dict):
            gui_box["gui"] = None

    if fix_fn:
        try:
            fix_fn(cfg, log, True)
        except Exception:
            pass
    main_hwnd = _safe_main_hwnd() or main_hwnd
    if main_hwnd:
        # 安全还原：真实 reveal_fn 走 verify_ready=True（唤起前后两次探活/就绪等待）。
        # 旧单测/外部注入的 reveal_fn 可能只接受 (hwnd, log)，对不支持 keyword 的兼容调用。
        try:
            try:
                reveal_fn(main_hwnd, log, verify_ready=True)
            except TypeError as exc:
                if 'verify_ready' not in str(exc):
                    raise
                reveal_fn(main_hwnd, log)
        except Exception as exc:
            log("⚠ 微信主窗安全唤起异常，中止本次 UIA 绑定：", repr(exc))
            if isinstance(gui_box, dict):
                gui_box["gui"] = None
            raise RuntimeError("微信主窗尚未就绪，暂不绑定 UIA：%s" % (exc,))
        # 真实实现无法用返回值区分「原本就可见」与「唤起失败」，这里再做一次严格就绪探活；
        # 未就绪直接中止并抛错，让 PopoutAutoGuard.finish(succeeded=False) 进入冷却，绝不让 UIA 硬闯。
        if reveal_fn is _reveal_hidden_main_window:
            try:
                if not is_main_window_ready_for_uia(main_hwnd):
                    log("⚠ 微信主窗唤起后仍未进入可交互就绪态，中止本次 UIA 绑定并回落冷却")
                    if isinstance(gui_box, dict):
                        gui_box["gui"] = None
                    raise RuntimeError("微信主窗尚未就绪，暂不绑定 UIA")
            except RuntimeError:
                raise
            except Exception as exc:
                log("⚠ 主窗就绪探活异常，中止本次 UIA 绑定：", repr(exc))
                raise RuntimeError("微信主窗尚未就绪，暂不绑定 UIA")

    if main_hwnd:
        try:
            gui = gui_cls(hwnd=main_hwnd)
        except TypeError:
            gui = gui_cls()
    else:
        gui = gui_cls()

    if main_hwnd and getattr(gui, "main_hwnd", None) != main_hwnd and hasattr(gui, "use_window"):
        try:
            gui.use_window(main_hwnd)
        except Exception as exc:
            log("⚠ WeChatGUI 初始化后强制切回主窗失败：", repr(exc))

    if quiet_fn:
        quiet_fn(gui)
    if isinstance(gui_box, dict):
        gui_box["gui"] = gui
    log("WeChatGUI 已就绪（窗口操作已静音）")
    if park_fn:
        try:
            park_fn(cfg, log)
        except Exception:
            pass
    return gui
