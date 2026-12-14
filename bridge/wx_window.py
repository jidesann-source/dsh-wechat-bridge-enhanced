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
import threading
import time
import types
import unicodedata
from contextlib import nullcontext

from wx_batch import match_popout_window

__all__ = [
    "WECHAT_PROCESS_NAMES",
    "WECHAT_MAIN_TITLES",
    "is_wechat_process_name",
    "wechat_pids",
    "list_active_monitors",
    "is_virtual_display_monitor",
    "pick_parking_monitor",
    "pick_physical_monitor",
    "compute_park_rect",
    "normalize_popout_rect_for_dpi",
    "rect_in_monitor",
    "is_rect_on_virtual_display",
    "rect_within_virtual_desktop",
    "should_park_window",
    "sanitize_normal_position",
    "park_window_to_monitor",
    "park_popout_windows",
    "ensure_window_visible_on_desktop",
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
    "is_ime_candidate_window",
    "detect_ime_active",
    "has_typing_activity",
    "should_defer_fastpath",
    "should_defer_focus_action",
    "is_input_desktop_locked_state",
    "is_desktop_locked",
    "draft_has_content",
    "draft_has_content_ignoring_image",
    "classify_main_draft_gate",
    "describe_draft_value",
    "remember_popout_residue",
    "popout_self_residue",
    "forget_popout_residue",
    "foreground_is_popout",
    "popout_has_draft",
    "window_belongs_to_wechat",
    "post_enter_background",
    "pick_mention_candidate_index",
    "compose_mentions_fallback_text",
    "write_mentions_and_text_bg",
    "is_fullscreen_rect",
    "detect_fullscreen_app",
    "restrict_to_wechat_processes",
    "set_clipboard_text",
    "put_image_dib",
    "put_file_hdrop",
    "put_image_for_paste",
    "send_via_popout_window",
    "plan_missing_popouts",
    "is_session_item_match",
    "is_rect_visible_in_container",
    "pick_popout_menu_item",
    "compute_session_row_click_point",
    "popout_chat_window",
    "ensure_popout_windows",
]

WECHAT_PROCESS_NAMES = ("weixin.exe", "wechat.exe")
WECHAT_MAIN_TITLES = ("微信", "Weixin", "WeChat")

# 虚拟屏自动泊车：只复用「副屏常驻」开关，不新增任何配置 / UI。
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

# ---------------------------------------------------------------------------
# 输入法 / 打字活跃联合门禁常量
# ---------------------------------------------------------------------------
GUI_INCOMPOSITION = 0x0040
WM_IME_CONTROL = 0x0283
IMC_GETOPENSTATUS = 0x0005
GCS_COMPSTR = 0x0008
SMTO_ABORTIFHUNG = 0x0002
_IME_SEND_TIMEOUT_MS = 50

# 系统输入法宿主：只在类名命中且尺寸确实像候选/组字悬浮窗时才认
_IME_SYSTEM_PROCS = frozenset({"textinputhost.exe", "chsime.exe"})
_IME_SYSTEM_CLASSES = frozenset({
    "windows.ui.core.corewindow",
    "microsoft.ui.content.desktopchildsitebridge",
    "applicationframewindow",
})
# 专属输入法进程前缀（精确到输入法自身，避免误伤搜狗浏览器等）
_IME_DEDICATED_PROC_PREFIXES = (
    "sogoupy", "sogouinput", "sogoucloud", "sgtool",
    "wetype", "qqpy", "baiduime", "baidupinyin",
    "iflytek", "xunfei", "weasel",
)
# 专属输入法候选 / 组字窗类名（大小写不敏感前缀）
_IME_EXPLICIT_CLASS_PREFIXES = (
    "sopy_", "sogou_candidate", "sogoupy", "sogou_comp", "sogoucomp",
    "sogoucandidate", "wetype", "qqpy", "baiduime", "baidupinyin",
    "iflytek", "xunfei", "skime", "weasel",
)
# 输入法状态栏 / 设置 / 工具栏不是候选窗，绝不能因为常驻可见就永久误判
_IME_STATUS_HINTS = (
    "status", "toolbar", "tool_bar", "config", "setting", "menu",
    "skin", "update", "install", "floatbar", "statusbar",
)
# 微信输入框常见 placeholder：不算主人草稿
_DRAFT_PLACEHOLDERS = frozenset({
    "输入消息", "输入", "发消息", "发送消息", "按住鼠标 语音输入文字",
})
# 零宽 / 格式控制字符：既不算草稿正文，也要在脱敏摘要里单独计数
_DRAFT_ZERO_WIDTH_RE = re.compile(r"[\u200b-\u200f\ufeff\u2060]")
# 独立子窗只是停在前台、主人已停手多久后可以直接放行（不再死等 180 秒）
_POPOUT_FG_IDLE_MS = 2000.0
# 桥自己写进独立子窗、但没能确认发出的残留。跨调用记住它，下一轮才能
# 精确识别「这是自己的残字」并安全清掉，而不是当成主人草稿把队列锁死。
_SELF_RESIDUE_TTL = 600.0
_SELF_RESIDUE_MAX = 32
_SELF_RESIDUE = {}
_SELF_RESIDUE_LOCK = threading.Lock()
# 候选 / 组字悬浮窗的合理尺寸上限：普通应用窗口 / 全屏一律排除
_IME_MAX_WIDTH = 1200
_IME_MAX_HEIGHT = 800
_IME_MAX_AREA = 960000

# ---------------------------------------------------------------------------
# 模块私有 WinDLL 实例
# ---------------------------------------------------------------------------
# 绝不能在全局 ctypes.windll.user32 上设置 argtypes / restype：ctypes.windll
# 是进程级共享缓存，wechatauto 等调用方拿到的是同一批 _FuncPtr；我们一改
# EnumWindows.argtypes，对方再传它自己的 WINFUNCTYPE 就会炸
# ``ArgumentError: expected WinFunctionType``。私有 WinDLL 有独立函数对象，
# 只影响本模块。
_USER32_PRIV = None
_KERNEL32_PRIV = None
_IMM32_PRIV = None
_DWMAPI_PRIV = None
_WIN32_ENUM_LOCK = threading.Lock()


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
# 同一轮发送里 200ms 内复用检测结果，避免反复枚举全部顶层窗口
_IME_CACHE_TTL = 0.2
_IME_CACHE = {"ts": 0.0, "result": (False, "")}
DWMWA_CLOAKED = 14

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
        kernel32 = _priv_kernel32()
        kernel32.OpenProcess.argtypes = [wt.DWORD, wt.BOOL, wt.DWORD]
        kernel32.OpenProcess.restype = wt.HANDLE
        kernel32.QueryFullProcessImageNameW.argtypes = [
            wt.HANDLE, wt.DWORD, wt.LPWSTR, ctypes.POINTER(wt.DWORD),
        ]
        kernel32.QueryFullProcessImageNameW.restype = wt.BOOL
        kernel32.CloseHandle.argtypes = [wt.HANDLE]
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
        ctypes.windll.user32.GetWindowThreadProcessId(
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


# ---------------------------------------------------------------------------
# 输入法 / 打字活跃联合门禁
# ---------------------------------------------------------------------------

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
        import ctypes
        import ctypes.wintypes as wt

        user32 = _priv_user32()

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

        try:
            user32.GetForegroundWindow.restype = wt.HWND
            user32.GetWindowThreadProcessId.argtypes = [wt.HWND, ctypes.POINTER(wt.DWORD)]
            user32.GetWindowThreadProcessId.restype = wt.DWORD
            user32.GetGUIThreadInfo.argtypes = [wt.DWORD, ctypes.POINTER(GUITHREADINFO)]
            user32.GetGUIThreadInfo.restype = wt.BOOL
        except Exception:
            pass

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
                imm32.ImmGetDefaultIMEWnd.argtypes = [wt.HWND]
                imm32.ImmGetDefaultIMEWnd.restype = wt.HWND
                imm32.ImmGetContext.argtypes = [wt.HWND]
                imm32.ImmGetContext.restype = wt.HANDLE
                imm32.ImmGetCompositionStringW.argtypes = [
                    wt.HANDLE, wt.DWORD, ctypes.c_void_p, wt.DWORD,
                ]
                imm32.ImmGetCompositionStringW.restype = wt.LONG
                imm32.ImmReleaseContext.argtypes = [wt.HWND, wt.HANDLE]
                ime_wnd = int(imm32.ImmGetDefaultIMEWnd(focus) or 0)
                if ime_wnd:
                    user32.SendMessageTimeoutW.argtypes = [
                        wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM,
                        wt.UINT, wt.UINT, ctypes.POINTER(ctypes.c_size_t),
                    ]
                    user32.SendMessageTimeoutW.restype = ctypes.c_size_t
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
            with _WIN32_ENUM_LOCK:
                user32.EnumWindows.argtypes = [ctypes.WINFUNCTYPE(
                    wt.BOOL, wt.HWND, wt.LPARAM), wt.LPARAM]
                user32.IsWindowVisible.argtypes = [wt.HWND]
                user32.IsIconic.argtypes = [wt.HWND]
                user32.GetClassNameW.argtypes = [wt.HWND, wt.LPWSTR, ctypes.c_int]
                user32.GetWindowRect.argtypes = [wt.HWND, ctypes.POINTER(wt.RECT)]
                try:
                    dwmapi = _priv_dwmapi()
                    dwmapi.DwmGetWindowAttribute.argtypes = [
                        wt.HWND, wt.DWORD, ctypes.c_void_p, wt.DWORD,
                    ]
                    dwmapi.DwmGetWindowAttribute.restype = ctypes.c_long
                except Exception:
                    dwmapi = None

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

                callback = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)(_enum_proc)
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
        return _cached((False, ""))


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
         长期归零），则放行纯后台快通道一次，避免傻等 180 秒直接丢消息。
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
                if cap > 0.0 and elapsed >= cap:
                    return False, ""
            except (TypeError, ValueError):
                pass
        return True, "前台连续猛打字（idle %dms < %.0fms）" % (idle, fast)
    return False, ""


def should_defer_focus_action(ime_active, idle_ms, fg_is_target,
                              typing_threshold_ms=4000,
                              since_self_send_ms=None,
                              self_send_grace_ms=2500,
                              since_local_key_ms=None):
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
            import ctypes

            foreground = ctypes.windll.user32.GetForegroundWindow()
        return int(foreground or 0) == target
    except Exception:
        return False


def popout_has_draft(edit):
    """独立子窗输入框是否已有真实草稿；读不到值/placeholder/零宽字符均视为无。"""
    try:
        value = read_control_value(edit)
    except Exception:
        return False
    return draft_has_content(value)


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


def list_active_monitors():
    """列出所有已挂载启用、宽高有效的物理 / 虚拟显示器。

    用 ``EnumDisplayDevicesW`` 获取适配器 / 监视器名称与设备 ID，用
    ``EnumDisplayMonitors`` + ``GetMonitorInfoW`` 获取真实桌面矩形和主屏标记。
    返回项均为 dict，矩形统一为 ``(left, top, right, bottom)``。
    """
    monitors = []
    try:
        import ctypes
        import ctypes.wintypes as wt

        DISPLAY_DEVICE_ATTACHED_TO_DESKTOP = 0x1
        MONITORINFOF_PRIMARY = 0x1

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

        user32 = _priv_user32()
        user32.EnumDisplayDevicesW.argtypes = [
            wt.LPCWSTR, wt.DWORD, ctypes.POINTER(DISPLAY_DEVICEW), wt.DWORD,
        ]
        user32.EnumDisplayDevicesW.restype = wt.BOOL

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
            callback_type = ctypes.WINFUNCTYPE(
                wt.BOOL, ctypes.c_void_p, ctypes.c_void_p,
                ctypes.POINTER(wt.RECT), wt.LPARAM)
            user32.GetMonitorInfoW.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
            user32.GetMonitorInfoW.restype = wt.BOOL
            user32.EnumDisplayMonitors.argtypes = [
                ctypes.c_void_p, ctypes.c_void_p, callback_type, wt.LPARAM,
            ]
            user32.EnumDisplayMonitors.restype = wt.BOOL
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
        import ctypes
        import ctypes.wintypes as wt

        user32 = _priv_user32()
        user32.GetDpiForWindow.argtypes = [wt.HWND]
        user32.GetDpiForWindow.restype = ctypes.c_uint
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
        import ctypes
        import ctypes.wintypes as wt

        class _PT(ctypes.Structure):
            _fields_ = [("x", wt.LONG), ("y", wt.LONG)]

        cx = (mon_rect[0] + mon_rect[2]) // 2
        cy = (mon_rect[1] + mon_rect[3]) // 2
        user32 = _priv_user32()
        user32.MonitorFromPoint.argtypes = [_PT, wt.DWORD]
        user32.MonitorFromPoint.restype = ctypes.c_void_p
        hmon = user32.MonitorFromPoint(_PT(cx, cy), 2)
        if not hmon:
            return _DEFAULT_DPI
        shcore = ctypes.WinDLL("shcore")
        shcore.GetDpiForMonitor.argtypes = [
            ctypes.c_void_p, ctypes.c_int,
            ctypes.POINTER(ctypes.c_uint), ctypes.POINTER(ctypes.c_uint),
        ]
        shcore.GetDpiForMonitor.restype = ctypes.c_long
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
        import ctypes
        import ctypes.wintypes as wt

        placement = _placement_type()()
        placement.length = ctypes.sizeof(placement)
        user32 = _priv_user32()
        user32.GetWindowPlacement.argtypes = [wt.HWND, ctypes.POINTER(type(placement))]
        user32.GetWindowPlacement.restype = wt.BOOL
        user32.SetWindowPlacement.argtypes = [wt.HWND, ctypes.POINTER(type(placement))]
        user32.SetWindowPlacement.restype = wt.BOOL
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
        import ctypes
        import ctypes.wintypes as wt

        placement = _placement_type()()
        placement.length = ctypes.sizeof(placement)
        user32 = _priv_user32()
        user32.GetWindowPlacement.argtypes = [wt.HWND, ctypes.POINTER(type(placement))]
        user32.GetWindowPlacement.restype = wt.BOOL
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
    try:
        import win32con
        import win32gui

        if win32gui.IsIconic(hwnd):
            win32gui.ShowWindow(hwnd, win32con.SW_SHOWNOACTIVATE)
            time.sleep(0.15)
            return True
    except Exception as exc:
        (log or _noop)("窗口无激活显示失败：", repr(exc))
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
                           is_main=False, fg_hwnd=None, log=None):
    """把窗口无激活泊到指定非主屏；没有副屏时退化为原地沉底。"""
    log = log or _noop
    cfg = cfg if isinstance(cfg, dict) else {}
    if not cfg.get("副屏常驻", True):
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
                return False
        except Exception:
            pass
    if monitor is None:
        monitor = pick_parking_monitor(list_active_monitors())
    if not isinstance(monitor, dict):
        sink_window(handle, log)
        return False
    work = _rect_ints(monitor.get("work_rect")) \
        or _rect_ints(monitor.get("monitor_rect"))
    if not work:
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
            sink_window(handle, log)
            return True
        if not should_park_window(handle, fg_hwnd):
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
        _update_normal_position(handle, x, y, width, height, log)
        log("🪟 虚拟屏优先泊车：hwnd=%s → (%d,%d %dx%d)%s" % (
            handle, x, y, width, height,
            "（主窗）" if is_main else "（独立子窗 #%d）" % int(slot_index or 0)))
        return True
    except Exception as exc:
        log("窗口泊车失败（不影响发送）：", repr(exc))
        return False


def park_popout_windows(cfg=None, log=None, exclude_hwnd=None):
    """把滞留在物理屏的独立聊天子窗无焦点归位到泊车屏；无副屏时防掉出桌面。"""
    log = log or _noop
    cfg = cfg if isinstance(cfg, dict) else {}
    use_parking = bool(cfg.get("副屏常驻", True))
    try:
        import ctypes
        import win32gui

        monitors = list_active_monitors()
        park_mon = pick_parking_monitor(monitors) if use_parking else None
        try:
            exclude = int(exclude_hwnd or 0)
        except Exception:
            exclude = 0
        fg = int(ctypes.windll.user32.GetForegroundWindow() or 0)
        slot = 0
        parked = 0
        for window in enum_popout_windows(log):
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
                        is_main=False, fg_hwnd=fg, log=log):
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
        return parked
    except Exception:
        return 0


def _snapshot_restore_foreground(snap):
    """只有当前前台仍属于微信时才还焦点，避免把主人正在别处的输入拽走。"""
    try:
        import ctypes

        fg = snap.get("foreground")
        current = ctypes.windll.user32.GetForegroundWindow()
        if fg and fg != current and ctypes.windll.user32.IsWindow(fg) \
                and window_belongs_to_wechat(current):
            ctypes.windll.user32.SetForegroundWindow(fg)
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
                if int(ctypes.windll.user32.GetForegroundWindow() or 0) == int(hwnd):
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
            _reveal_hidden_main_window(hwnd, log)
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
        snap["foreground"] = ctypes.windll.user32.GetForegroundWindow() or None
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
            # 原本最小化的微信：沉底后继续保持最小化，绝不因 sink 露出脸
            if snap.get("iconic"):
                try:
                    win32gui.ShowWindow(hwnd, 6)      # SW_MINIMIZE
                except Exception:
                    pass
            _snapshot_restore_foreground(snap)
            return
        if not snap.get("visible", True):
            win32gui.ShowWindow(hwnd, 0)          # SW_HIDE
            return
        if snap.get("iconic"):
            win32gui.ShowWindow(hwnd, 6)          # SW_MINIMIZE
            return
        _snapshot_restore_foreground(snap)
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
        import ctypes
        import ctypes.wintypes as wt

        user32 = _priv_user32()
        uoi_name = 2
        desktop_readobjects = 0x0001

        user32.GetProcessWindowStation.restype = wt.HANDLE
        user32.GetUserObjectInformationW.argtypes = [
            wt.HANDLE, ctypes.c_int, ctypes.c_void_p, wt.DWORD,
            ctypes.POINTER(wt.DWORD),
        ]
        user32.GetUserObjectInformationW.restype = wt.BOOL
        user32.OpenInputDesktop.argtypes = [wt.DWORD, wt.BOOL, wt.DWORD]
        user32.OpenInputDesktop.restype = wt.HANDLE
        user32.CloseDesktop.argtypes = [wt.HANDLE]
        user32.CloseDesktop.restype = wt.BOOL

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

        user32 = ctypes.windll.user32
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
        kernel32 = ctypes.windll.kernel32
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
            # Value=None 表示 UIA 读不到，必须原样返回 None；伪装成 "" 会让
            # 子窗发送误判「空框 = 微信已吃字发出去」，也会绕过草稿保护。
            return None if value is None else str(value)
    except Exception:
        pass
    return None


def clear_popout_input(edit, allow_keyboard=True, guard=None):
    """把独立子窗输入框清空；读不到值/清不干净返回 False（宁可放弃也不发重）。

    读不到内容时绝不 Ctrl+A/Delete 硬清 —— 无法区分主人草稿和残留，
    直接放弃这一条更安全。``allow_keyboard=False`` 时只允许 ValuePattern
    清空，绝不 SetFocus / SendKeys（纯后台门禁专用）。

    ``guard`` 只在需要键盘清空时调用：它必须返回 True 才允许 ``SetFocus``/
    ``SendKeys``。抢焦点前再查一次 IME / idle，避免门禁通过后主人刚好开始
    打字时又被键盘清空动作抢走焦点。
    """
    value = read_control_value(edit)
    if value is None:
        return False
    if not draft_has_content(value):
        return True
    try:
        pattern = edit.GetValuePattern()
        if pattern is not None:
            pattern.SetValue("")
    except Exception:
        pass
    time.sleep(0.05)
    value = read_control_value(edit)
    if value is None:
        return False
    if not draft_has_content(value):
        return True
    if not allow_keyboard:
        return False
    if guard is not None:
        try:
            if not guard():
                return False
        except Exception:
            return False
    keyboard_cleared = False
    try:
        edit.SetFocus()
        # SetFocus 之后、真正敲键之前再确认一次：这中间主人可能刚开始打字。
        if guard is not None:
            try:
                if not guard():
                    return False
            except Exception:
                return False
        edit.SendKeys("{Ctrl}a{Delete}", waitTime=0.05)
        keyboard_cleared = True
    except Exception:
        pass
    if not keyboard_cleared:
        return False
    time.sleep(0.1)
    value = read_control_value(edit)
    return value is not None and not draft_has_content(value)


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
                       threshold_ms=1500, max_wait_sec=5.0, ime_fn=None):
    """用户正在用电脑时先避让，默认最多等 5 秒再动微信窗口。返回实际等待秒数。"""
    waited, _ = wait_for_user_idle_strict(
        cfg=cfg, log=log, idle_ms_fn=idle_ms_fn, sleep_fn=sleep_fn,
        threshold_ms=threshold_ms, max_wait_sec=max_wait_sec, ime_fn=ime_fn,
    )
    return waited


def wait_for_user_idle_strict(cfg=None, log=None, idle_ms_fn=None, sleep_fn=None,
                              threshold_ms=4000, max_wait_sec=30.0, ime_fn=None):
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
    waited = 0.0
    reported = False
    while True:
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
            return waited, True
        if waited >= float(max_wait_sec):
            return waited, False
        if not reported:
            if ime_active:
                log("⏸ 输入法正在组合/选词（%s），先避让等停手再发（最多 %.0f 秒）" % (
                    ime_reason or "IME", float(max_wait_sec)))
            else:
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
        import ctypes
        import ctypes.wintypes as wt
        import win32gui
        import win32process

        user32 = ctypes.windll.user32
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

        class _MONITORINFO(ctypes.Structure):
            _fields_ = [
                ("cbSize", wt.DWORD),
                ("rcMonitor", wt.RECT),
                ("rcWork", wt.RECT),
                ("dwFlags", wt.DWORD),
            ]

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


def _open_clipboard_retry(user32, retries=3, delay=0.03):
    for i in range(max(1, int(retries))):
        if user32.OpenClipboard(None):
            return True
        if i + 1 < retries:
            time.sleep(delay)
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
        with Image.open(path) as raw_im:
            if getattr(raw_im, "is_animated", False):
                raw_im.seek(0)
            image = raw_im.convert("RGB")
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

    user32 = _priv_user32()
    kernel32 = _priv_kernel32()
    kernel32.GlobalAlloc.restype = ctypes.c_void_p
    kernel32.GlobalAlloc.argtypes = [ctypes.c_uint, ctypes.c_size_t]
    kernel32.GlobalLock.restype = ctypes.c_void_p
    kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
    kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
    kernel32.GlobalFree.restype = ctypes.c_void_p
    kernel32.GlobalFree.argtypes = [ctypes.c_void_p]
    user32.SetClipboardData.restype = ctypes.c_void_p
    user32.SetClipboardData.argtypes = [ctypes.c_uint, ctypes.c_void_p]
    user32.OpenClipboard.argtypes = [ctypes.c_void_p]
    try:
        if not _open_clipboard_retry(user32):
            log("⚠ 剪贴板打不开")
            return False
        try:
            user32.EmptyClipboard()
            handle = kernel32.GlobalAlloc(0x0002 | 0x0040, len(dib))
            if not handle:
                log("⚠ GlobalAlloc 分配图片剪贴板内存失败")
                return False
            pointer = kernel32.GlobalLock(handle)
            if not pointer:
                kernel32.GlobalFree(handle)
                log("⚠ GlobalLock 锁定图片剪贴板内存失败")
                return False
            ctypes.memmove(pointer, dib, len(dib))
            kernel32.GlobalUnlock(handle)
            if not user32.SetClipboardData(8, handle):
                kernel32.GlobalFree(handle)
                log("⚠ 写剪贴板失败")
                return False
        finally:
            user32.CloseClipboard()
    except Exception as exc:
        log("⚠ 剪贴板异常：", repr(exc))
        return False
    return True


def put_file_hdrop(path, log=None):
    """把本地文件路径以 CF_HDROP + Preferred DropEffect 放入剪贴板。

    微信 4.2 粘贴含 ``.gif`` 文件的 ``CF_HDROP`` 时，会直接作为原生
    「动画表情」（保留全部帧与透明通道）发送，避免 ``CF_DIB`` 拍成静态图。
    """
    log = log or _noop
    import ctypes
    import struct

    if not path or not os.path.isfile(str(path)):
        log("⚠ CF_HDROP 文件不存在：%r" % (path,))
        return False
    abs_path = os.path.abspath(str(path))
    # DROPFILES (20 bytes: pFiles=20, pt=(0,0), fNC=0, fWide=1) + UTF-16LE 双 NUL 终止
    hdrop_bytes = struct.pack("<IiiII", 20, 0, 0, 0, 1) + abs_path.encode("utf-16le") + b"\x00\x00\x00\x00"
    effect_bytes = struct.pack("<I", 1)  # DROPEFFECT_COPY

    user32 = _priv_user32()
    kernel32 = _priv_kernel32()
    kernel32.GlobalAlloc.restype = ctypes.c_void_p
    kernel32.GlobalAlloc.argtypes = [ctypes.c_uint, ctypes.c_size_t]
    kernel32.GlobalLock.restype = ctypes.c_void_p
    kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
    kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
    kernel32.GlobalFree.restype = ctypes.c_void_p
    kernel32.GlobalFree.argtypes = [ctypes.c_void_p]
    user32.OpenClipboard.argtypes = [ctypes.c_void_p]
    user32.SetClipboardData.restype = ctypes.c_void_p
    user32.SetClipboardData.argtypes = [ctypes.c_uint, ctypes.c_void_p]
    user32.RegisterClipboardFormatW.restype = ctypes.c_uint
    user32.RegisterClipboardFormatW.argtypes = [ctypes.c_wchar_p]

    def _alloc_global(data):
        handle = kernel32.GlobalAlloc(0x0002 | 0x0040, len(data))
        if not handle:
            return None
        ptr = kernel32.GlobalLock(handle)
        if not ptr:
            kernel32.GlobalFree(handle)
            return None
        try:
            ctypes.memmove(ptr, data, len(data))
        finally:
            kernel32.GlobalUnlock(handle)
        return handle

    cf_drop_effect = 0
    try:
        cf_drop_effect = int(user32.RegisterClipboardFormatW("Preferred DropEffect") or 0)
    except Exception:
        cf_drop_effect = 0

    try:
        if not _open_clipboard_retry(user32):
            log("⚠ CF_HDROP 剪贴板打不开")
            return False
        try:
            user32.EmptyClipboard()
            h_drop = _alloc_global(hdrop_bytes)
            if not h_drop:
                log("⚠ CF_HDROP 分配剪贴板内存失败")
                return False
            if not user32.SetClipboardData(15, h_drop):  # CF_HDROP = 15
                kernel32.GlobalFree(h_drop)
                log("⚠ 写 CF_HDROP 剪贴板失败")
                return False
            if cf_drop_effect:
                h_eff = _alloc_global(effect_bytes)
                if h_eff and not user32.SetClipboardData(cf_drop_effect, h_eff):
                    kernel32.GlobalFree(h_eff)
        finally:
            user32.CloseClipboard()
    except Exception as exc:
        log("⚠ CF_HDROP 剪贴板异常：", repr(exc))
        return False
    return True


def put_image_for_paste(path, log=None, allow_static_gif=False):
    """按图片类型自动选择最佳剪贴板通道：动画 GIF / 表情包 GIF 走 CF_HDROP，其余走 CF_DIB。"""
    log = log or _noop
    if path and os.path.splitext(str(path))[1].lower() == ".gif":
        use_hdrop = False
        try:
            from wx_media import ANIMATED_GIF_MAX_BYTES, is_animated_gif

            if is_animated_gif(path):
                use_hdrop = True
            elif allow_static_gif and os.path.isfile(path) and 0 < os.path.getsize(path) <= ANIMATED_GIF_MAX_BYTES:
                use_hdrop = True
        except Exception:
            use_hdrop = False
        if use_hdrop:
            if put_file_hdrop(path, log=log):
                return True
            log("⚠ GIF 写 CF_HDROP 失败，自动回退 CF_DIB 发第 1 帧：%s" % os.path.basename(str(path)))
    return put_image_dib(path, log=log)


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


def _norm_mention_candidates(mentions):
    """把 mentions 规整为 [(主名, [候选别名...]), ...]，最多保留 3 人。"""
    if not mentions:
        return []
    if isinstance(mentions, str):
        mentions = [mentions]
    out = []
    seen = set()
    for raw in mentions:
        cands = []
        if isinstance(raw, (list, tuple)):
            for x in raw:
                s = re.sub(r"[\r\n\t\x00-\x1f]+", "", str(x or "")).strip()
                if s and s not in cands:
                    cands.append(s[:24])
        else:
            s = re.sub(r"[\r\n\t\x00-\x1f]+", "", str(raw or "")).strip()
            if s:
                cands.append(s[:24])
        if not cands:
            continue
        key = cands[0].lower()
        if key in seen:
            continue
        seen.add(key)
        out.append((cands[0], cands))
        if len(out) >= 3:
            break
    return out


def pick_mention_candidate_index(items, candidates):
    """纯函数：在微信 @ 选人浮层的 ListItemControl 名称列表中精准挑选匹配项。

    优先级：
      1. 严格精确匹配（item == cand）
      2. 忽略大小写与前后空白的精确匹配
      3. 包含匹配（仅当列表中恰好只有 1 项命中时才放行，防重名误选）
    未命中返回 -1。
    """
    if not items or not candidates:
        return -1
    clean_items = [str(x or "").strip() for x in items]
    cand_list = [str(candidates).strip()] if isinstance(candidates, str) else [
        str(c or "").strip() for c in candidates if str(c or "").strip()
    ]
    if not cand_list:
        return -1

    for cand in cand_list:
        for idx, item in enumerate(clean_items):
            if item == cand:
                return idx
    for cand in cand_list:
        cl = cand.lower()
        for idx, item in enumerate(clean_items):
            if item.lower() == cl:
                return idx
    for cand in cand_list:
        cl = cand.lower()
        hits = [idx for idx, item in enumerate(clean_items) if cl and cl in item.lower()]
        if len(hits) == 1:
            return hits[0]
    return -1


def compose_mentions_fallback_text(mentions, text):
    """真 @ 降级或走主窗回退时的自然喊名文案（正文开头已含该名字则不重复拼）。"""
    norm = _norm_mention_candidates(mentions)
    body = str(text or "")
    if not norm:
        return body
    names = [primary for primary, _ in norm]
    stripped = body.lstrip()
    if stripped and any(stripped.startswith(n) or stripped.startswith("@" + n) for n in names):
        return body
    prefix = "、".join(names) + "，"
    return prefix + body if body else prefix.rstrip("，")


def _find_at_popup_hwnds():
    """枚举当前可见的微信 4.2 @ 选人浮层窗口句柄（Qt51514QWindowToolSaveBits）。"""
    out = []
    try:
        import win32gui

        def _cb(h, _):
            try:
                if win32gui.IsWindowVisible(h) and win32gui.GetClassName(h) == "Qt51514QWindowToolSaveBits":
                    out.append(int(h))
            except Exception:
                pass
            return True

        win32gui.EnumWindows(_cb, None)
    except Exception:
        pass
    return out


def _read_at_popup_items(popup_hwnd):
    """读取微信 4.2 @ 选人浮层中的 ListItemControl 候选人名称列表。"""
    names = []
    try:
        import uiautomation as auto

        ctrl = auto.ControlFromHandle(int(popup_hwnd))
        if ctrl is None:
            return names
        for node, _ in auto.WalkControl(ctrl, maxDepth=6):
            if getattr(node, "ControlTypeName", "") == "ListItemControl":
                n = str(getattr(node, "Name", "") or "").strip()
                if n:
                    names.append(n)
                if len(names) >= 12:
                    break
    except Exception:
        pass
    return names


def _close_at_popups_safely(popup_hwnds, sleep=time.sleep):
    """只对确实存活的 @ 选人浮层句柄投递 Esc，绝不对 ChatSingleWindow 裸发 Esc（会关闭独立子窗！）。"""
    alive = [int(h) for h in (popup_hwnds or []) if h]
    if not alive:
        return
    try:
        import ctypes

        u32 = ctypes.windll.user32
        for ph in alive:
            if u32.IsWindow(ph) and u32.IsWindowVisible(ph):
                u32.PostMessageW(ph, 0x0100, 0x1B, 0x00010001)
                u32.PostMessageW(ph, 0x0101, 0x1B, 0xC0010001)
        sleep(0.06)
    except Exception:
        pass


def _bg_clear_edit_box(hwnd, edit_ctrl, sleep=time.sleep, popup_hwnds=None):
    """纯后台安全清空输入框：只关存活的选人浮层，绝不向独立子窗发 Esc（防关闭子窗）。"""
    _close_at_popups_safely(popup_hwnds, sleep=sleep)
    val = read_control_value(edit_ctrl)
    if not val:
        return True
    try:
        vp = edit_ctrl.GetValuePattern()
        if vp is not None:
            vp.SetValue("")
            sleep(0.06)
            if not (read_control_value(edit_ctrl) or ""):
                return True
    except Exception:
        pass
    try:
        import ctypes

        u32 = ctypes.windll.user32
        for _ in range(min(40, len(val) + 6)):
            if not (read_control_value(edit_ctrl) or ""):
                return True
            u32.PostMessageW(int(hwnd), 0x0100, 0x08, 0x000E0001)
            u32.PostMessageW(int(hwnd), 0x0101, 0x08, 0xC00E0001)
            sleep(0.015)
    except Exception:
        pass
    return not (read_control_value(edit_ctrl) or "")


def write_mentions_and_text_bg(hwnd, edit_ctrl, mentions, text, *,
                               log=None, sleep=time.sleep):
    """微信 4.2 独立子窗纯后台写入「真 @（U+FFFC 实体）+ 正文」，零抢前台焦点。

    流程：
      1. 纯后台向输入框中心投 WM_LBUTTONDOWN/UP 唤醒 Qt 内部逻辑焦点（绝不调 SetForegroundWindow）；
      2. 对每个目标成员：WM_CHAR('@') → 等待选人浮层 → 逐字 WM_CHAR 筛选 → UIA 精确核对
         ListItemControl（多条时投 VK_DOWN）→ 1 次 VK_RETURN 选中 → 确认浮层关闭且 U+FFFC +1；
      3. 将正文换行转空格后逐字纯后台 WM_CHAR 追加（绝不调用 SetValue 覆盖 U+FFFC）；
      4. 任何步骤未命中均立刻 Esc + 清空输入框并返回 False，供上层降级纯文本直发。
    """
    log = log or _noop
    norm = _norm_mention_candidates(mentions)
    if not norm or not hwnd or edit_ctrl is None:
        return False

    try:
        import ctypes
        import ctypes.wintypes as wt

        u32 = ctypes.windll.user32
        target_hwnd = int(hwnd)
        rect = edit_ctrl.BoundingRectangle
        pt = wt.POINT(0, 0)
        u32.ClientToScreen(target_hwnd, ctypes.byref(pt))
        cx = int((rect.left + rect.right) // 2 - pt.x)
        cy = int((rect.top + rect.bottom) // 2 - pt.y)
        if cx < 0 or cy < 0:
            return False
        lparam = ((cy & 0xFFFF) << 16) | (cx & 0xFFFF)

        # 1) 纯后台点击输入框中心，把 Qt 内部焦点放回 chat_input_field（不抢前台）
        u32.PostMessageW(target_hwnd, 0x0201, 0x0001, lparam)
        sleep(0.03)
        u32.PostMessageW(target_hwnd, 0x0202, 0x0000, lparam)
        sleep(0.15)

        inserted = 0
        for primary, cand_names in norm:
            picked = False
            last_seen_items = []
            for query in cand_names:
                before_popups = set(_find_at_popup_hwnds())
                before_val = read_control_value(edit_ctrl) or ""
                before_objs = before_val.count("\ufffc")

                u32.PostMessageW(target_hwnd, 0x0102, ord("@"), 1)
                popup_hwnd = 0
                for _ in range(10):
                    sleep(0.05)
                    new_ps = [h for h in _find_at_popup_hwnds() if h not in before_popups]
                    if new_ps:
                        popup_hwnd = new_ps[0]
                        break
                if not popup_hwnd:
                    _bg_clear_edit_box(target_hwnd, edit_ctrl, sleep=sleep)
                    return False

                for ch in query:
                    u32.PostMessageW(target_hwnd, 0x0102, ord(ch), 1)
                    sleep(0.025)

                items = []
                idx = -1
                for _ in range(8):
                    sleep(0.06)
                    alive = [h for h in _find_at_popup_hwnds() if h not in before_popups]
                    if not alive:
                        break
                    popup_hwnd = alive[0]
                    items = _read_at_popup_items(popup_hwnd)
                    if items:
                        last_seen_items = list(items)
                    idx = pick_mention_candidate_index(items, cand_names)
                    if idx >= 0:
                        break

                if idx < 0:
                    # 本别名未命中：仅向仍存活的选人浮层发 Esc（绝不向子窗发 Esc 防误关窗），
                    # 再退删刚输入的 '@'+query，尝试下一个别名。
                    still_alive = [h for h in _find_at_popup_hwnds() if h not in before_popups]
                    _close_at_popups_safely(still_alive, sleep=sleep)
                    for _ in range(len(query) + 1):
                        u32.PostMessageW(target_hwnd, 0x0100, 0x08, 0x000E0001)
                        u32.PostMessageW(target_hwnd, 0x0101, 0x08, 0xC00E0001)
                        sleep(0.012)
                    continue

                for _ in range(idx):
                    u32.PostMessageW(target_hwnd, 0x0100, 0x28, 0x01500001)
                    u32.PostMessageW(target_hwnd, 0x0101, 0x28, 0xC1500001)
                    sleep(0.03)
                u32.PostMessageW(target_hwnd, 0x0100, 0x0D, 0x001C0001)
                u32.PostMessageW(target_hwnd, 0x0101, 0x0D, 0xC01C0001)

                ok_obj = False
                for _ in range(10):
                    sleep(0.05)
                    alive = [h for h in _find_at_popup_hwnds() if h not in before_popups]
                    cur_v = read_control_value(edit_ctrl) or ""
                    if not alive and cur_v.count("\ufffc") > before_objs:
                        ok_obj = True
                        break
                if ok_obj:
                    picked = True
                    inserted += 1
                    break
                # 异常未闭合则安全关浮层并清框，防止发残且绝不误关独立子窗
                still_alive = [h for h in _find_at_popup_hwnds() if h not in before_popups]
                _bg_clear_edit_box(target_hwnd, edit_ctrl, sleep=sleep, popup_hwnds=still_alive)
                return False

            if not picked:
                log(
                    "ℹ 纯后台真 @ 未匹配到群成员「%s」（尝试别名=%r，选人框实见=%r），降级为自然喊名直发"
                    % (primary, cand_names, last_seen_items[:6])
                )
                _bg_clear_edit_box(target_hwnd, edit_ctrl, sleep=sleep)
                return False

        if inserted <= 0:
            _bg_clear_edit_box(target_hwnd, edit_ctrl, sleep=sleep)
            return False

        # 3) 逐字纯后台投递正文（将换行转空格，严防 WM_CHAR 提前触发发送）
        clean_body = re.sub(r"[\r\n]+", " ", str(text or "")).strip()
        for ch in clean_body:
            if ord(ch) < 0x20:
                continue
            u32.PostMessageW(target_hwnd, 0x0102, ord(ch), 1)
            sleep(0.008)
        sleep(0.12)
        final_val = read_control_value(edit_ctrl) or ""
        if final_val.count("\ufffc") < inserted:
            _bg_clear_edit_box(target_hwnd, edit_ctrl, sleep=sleep)
            return False
        if clean_body and clean_body[-4:] not in final_val:
            _bg_clear_edit_box(target_hwnd, edit_ctrl, sleep=sleep)
            return False
        return True
    except Exception as exc:
        log("ℹ 纯后台真 @ 写入异常（将降级自然喊名）：%r" % (exc,))
        _bg_clear_edit_box(hwnd, edit_ctrl, sleep=sleep)
        return False


def send_via_popout_window(win_info, text, images, chat, chat_id, *,
                           log=None, cfg=None, aliases=None,
                           split_text=None, wait_text_landed=None,
                           already_sent=None, segment_sent=None,
                           mark_sent=None, on_text_sent=None, on_image_sent=None,
                           localize_image=None, prepare_image=None,
                           last_image_ts=None, has_new_image=None,
                           clipboard_guard=None, set_clipboard=None,
                           put_image_dib_fn=None, sleep=None,
                           post_enter_fn=None, allow_focus_fallback=True,
                           ime_active_fn=None, idle_ms_fn=None,
                           typing_threshold_ms=None, foreground_fn=None,
                           draft_fn=None, since_self_send_ms=None,
                           self_send_grace_ms=2500, mentions=None,
                           write_mentions_fn=None,
                           defer_elapsed_sec=0.0,
                           max_non_wechat_defer_sec=None,
                           fg_wechat_fn=None,
                           cancel_check=None):
    """直接给独立聊天子窗发文字/图，不切主窗会话。

    返回 ``{"ok", "说", "文字已发", "图已发"}``。文字走
    ``ValuePattern.SetValue`` 回读确认 → 回车；不可用才退回剪贴板保护粘贴。
    确认以调用方注入的查库回调为准。

    纯后台模式（``allow_focus_fallback=False``）下，每次 SetValue 前都会检查
    「目标子窗在前台 / 输入框已有草稿 / 输入法正在组合」，命中任一立即返回
    ``{"ok": False, "defer": True, ...}``，绝不覆盖写入、绝不落回抢焦点路径。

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
      - ``ime_active_fn() -> (bool, str)`` / ``idle_ms_fn() -> int``
      - ``foreground_fn(hwnd) -> bool`` / ``draft_fn(edit) -> bool``
    """
    log = log or _noop
    cfg = cfg if isinstance(cfg, dict) else {}
    sleep = sleep or time.sleep

    def _cancelled():
        if cancel_check is None:
            return False
        try:
            return bool(cancel_check())
        except Exception:
            return False
    ime_check = ime_active_fn or detect_ime_active
    idle_check = idle_ms_fn or get_idle_ms
    fg_check = foreground_fn or foreground_is_popout
    draft_check = draft_fn or popout_has_draft
    write_mentions_fn = write_mentions_fn or write_mentions_and_text_bg
    mention_specs = _norm_mention_candidates(mentions)
    try:
        _since_self = (float(since_self_send_ms)
                       if since_self_send_ms is not None else None)
        _self_grace = max(0.0, float(self_send_grace_ms))
    except (TypeError, ValueError):
        _since_self, _self_grace = None, 0.0
    try:
        _defer_elapsed = max(0.0, float(defer_elapsed_sec or 0.0))
    except (TypeError, ValueError):
        _defer_elapsed = 0.0
    try:
        _max_non_wechat_defer = (
            max(0.0, float(max_non_wechat_defer_sec))
            if max_non_wechat_defer_sec is not None else None
        )
    except (TypeError, ValueError):
        _max_non_wechat_defer = None
    try:
        typing_threshold = float(
            typing_threshold_ms if typing_threshold_ms is not None
            else cfg.get("快通道打字保护毫秒", 4000))
    except Exception:
        typing_threshold = 4000.0
    log = log or _noop
    cfg = cfg if isinstance(cfg, dict) else {}
    sleep = sleep or time.sleep

    def _cancelled():
        if cancel_check is None:
            return False
        try:
            return bool(cancel_check())
        except Exception:
            return False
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
        put_image_dib_fn = lambda path: put_image_for_paste(path, log)
    if post_enter_fn is None:
        post_enter_fn = post_enter_background

    result = {"ok": False, "说": "", "文字已发": 0, "图已发": 0, "sent_images": [], "need_focus": False}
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

    def _ime_now():
        try:
            value = ime_check()
            if isinstance(value, tuple):
                return bool(value[0]), str(value[1] or "")
            return bool(value), ""
        except Exception:
            return False, ""

    def _fg_now():
        try:
            import ctypes

            return int(ctypes.windll.user32.GetForegroundWindow() or 0)
        except Exception:
            return 0

    def _idle_now():
        try:
            return int(idle_check())
        except Exception:
            return 10 ** 9

    def _fg_wechat_now():
        try:
            if fg_wechat_fn is not None:
                return bool(fg_wechat_fn())
            return bool(window_belongs_to_wechat(_fg_now()))
        except Exception:
            return False

    fg_before = _fg_now()
    ime_before, ime_before_reason = _ime_now()
    idle_before = _idle_now()
    log("🔍 独立子窗遥测 前：fg=%s ime=%s idle=%sms%s" % (
        fg_before, ime_before, idle_before,
        ("（%s）" % ime_before_reason) if ime_before_reason else ""))

    previous_foreground = fg_before or None

    def _restore_foreground_now():
        """按完发送键后立刻把焦点还给主人原来的窗口，不等查库落库完。"""
        try:
            import ctypes

            current = ctypes.windll.user32.GetForegroundWindow()
            # 只有当前前台仍属于微信时才还焦点；主人已切去别的窗口就绝不拽回
            if previous_foreground and current != previous_foreground \
                    and ctypes.windll.user32.IsWindow(previous_foreground) \
                    and window_belongs_to_wechat(current):
                ctypes.windll.user32.SetForegroundWindow(previous_foreground)
        except Exception:
            pass

    text_completed = False

    def _cancel_result():
        out = {
            "ok": False,
            "cancelled": True,
            "说": "发送超时取消",
            "文字已发": int(result.get("文字已发") or 0),
            "图已发": int(result.get("图已发") or 0),
            "sent_images": list(result.get("sent_images") or []),
        }
        if text_completed:
            out["text_sent"] = True
        return out

    def _set_defer(kind, why):
        result["ok"] = False
        result["defer"] = True
        result["defer_kind"] = kind
        result["说"] = why
        if text_completed:
            result["text_sent"] = True
        log("⏸ 独立子窗写入门禁命中（%s）：%s" % (kind, why))

    # 本次调用里已经写入输入框的待发段原文（精确比对，绝不删空白误判）。
    # 初始值先接上「上一次调用失败留下的自身残留」：跨调用也要认得自己的字，
    # 否则下一轮会把它当主人草稿，导致队列 180 秒反复延后甚至整组丢弃。
    try:
        _written = {"seg": popout_self_residue(hwnd)}
    except Exception:
        _written = {"seg": ""}
    # 本次调用自己刚刚按过键/切过焦点的时刻（单调时钟）。用于第二次回车等
    # 后续动作：idle 会被自己的按键重置，不能因此误判「主人又开始打字」。
    _local_self_action = {"at": None}

    def _mark_local_action():
        _local_self_action["at"] = time.monotonic()

    def _send_keys_local(edit_ctrl, keys, wait_time=0.05):
        """桥自己敲键，并在**按键完成后**记录时刻。

        时刻必须贴近按键本身：``should_defer_focus_action`` 用「idle 与按键
        时刻是否重合」来区分「自己按键造成的 idle 重置」和「主人随后的新
        输入」，提前记录会把这段误差算成主人活动。
        """
        edit_ctrl.SendKeys(keys, waitTime=wait_time)
        _mark_local_action()

    def _since_self_now():
        """外部传入的「距上次桥自发」与本次调用内自发动作取更近者（毫秒）。"""
        candidates = []
        if _since_self is not None:
            candidates.append(float(_since_self))
        if _local_self_action["at"] is not None:
            candidates.append(
                max(0.0, (time.monotonic() - _local_self_action["at"]) * 1000.0))
        return min(candidates) if candidates else None

    def _forget_own_residue():
        _written["seg"] = ""
        try:
            forget_popout_residue(hwnd)
        except Exception:
            pass

    def _forget_own_residue_if_clean(edit_ctrl):
        """只有在输入框确实空了/只剩 placeholder 时才忘掉自身残留。

        查库确认发送成功时，UI 可能还来不及清空；此时保留 ``_written``，
        下一段/下一轮才能把这段「已发但没清掉」的字安全清掉，而不是把它
        误判成主人草稿。
        """
        try:
            current = read_control_value(edit_ctrl)
        except Exception:
            return
        if current is not None and not draft_has_content(current):
            _forget_own_residue()

    def _sync_own_residue(edit_ctrl):
        """把「仍精确等于我们写入原文」的输入框内容登记为跨调用残留。

        主人补过字（内容不再逐字相等）时绝不登记，避免下一轮误清主人草稿。
        """
        expected = _written["seg"]
        if not expected:
            return
        try:
            current = read_control_value(edit_ctrl)
        except Exception:
            current = None
        if current is None:
            return
        if draft_has_content(current) and _norm(current) == _norm(expected):
            # 存「输入框里实际读到的原文」，而不是写入前的 seg：微信可能把
            # 换行/空白归一化，下一轮要用实际内容才能逐字认出来。
            remember_popout_residue(hwnd, current)
        elif not draft_has_content(current):
            _forget_own_residue()

    def _box_still_ours(edit_ctrl):
        """输入框是否仍精确等于本次写入的原文（空框也算已发出）。"""
        expected = _written["seg"]
        if not expected:
            return True
        try:
            current = read_control_value(edit_ctrl)
        except Exception:
            return False
        if current is None:
            return False
        if not draft_has_content(current):
            return True
        return _norm(current) == _norm(expected)

    def _try_clear_own_residue(edit_ctrl, background):
        """只清「逐字等于自身残留」的内容；清不掉就登记，绝不碰主人草稿。"""
        expected = _written["seg"]
        if not expected:
            return False
        try:
            current = read_control_value(edit_ctrl)
        except Exception:
            current = None
        if current is None or _norm(current) != _norm(expected):
            return False
        try:
            cleared = clear_popout_input(
                edit_ctrl, allow_keyboard=not background,
                guard=None if background else (lambda: _focus_guard("清自身残留")))
        except Exception:
            cleared = False
        finally:
            # 键盘清空可能已经把焦点抢进子窗；无论清成没清成，立刻还回去。
            if not background:
                _restore_foreground_now()
        if cleared:
            _forget_own_residue()
        else:
            remember_popout_residue(hwnd, expected)
        return bool(cleared)

    def _focus_decision():
        """抢焦点 / 置前 / 键盘动作前的联合复检，返回 ``(defer, kind, why)``。

        独立子窗不是主人日常输入的地方；这里只守「IME / idle」这条源头门禁。
        不再因为输入框里有字、主人补过字或读不到值而阻塞 —— 那些内容按残留
        处理，门禁通过后由调用方安全清框/覆盖，避免队列被死草稿锁死。
        """
        active, ime_why = _ime_now()
        if active:
            return True, "ime", "输入法正在组合/选词（%s）" % (ime_why or "IME")
        try:
            fg_is_target = bool(fg_check(hwnd))
        except Exception:
            fg_is_target = False
        idle = _idle_now()
        threshold = max(_POPOUT_FG_IDLE_MS, float(typing_threshold or 0))
        # 本次调用内桥自己刚按下的键（毫秒）；独立子窗在后台时 fg_is_target
        # 为假，只能靠这个时刻证明「idle 是自己按键重置的」，不是主人在打字。
        local_at = _local_self_action["at"]
        since_local_key = None
        if local_at is not None:
            since_local_key = max(
                0.0, (time.monotonic() - local_at) * 1000.0)
        defer, why = should_defer_focus_action(
            active, idle, fg_is_target,
            typing_threshold_ms=threshold,
            since_self_send_ms=_since_self_now(),
            self_send_grace_ms=_self_grace,
            since_local_key_ms=since_local_key,
        )
        if defer:
            return True, "typing", why
        return False, "", ""

    def _focus_guard(label):
        defer, kind, why = _focus_decision()
        if not defer:
            return True
        _set_defer(kind, "%s前复检未通过：%s，延后发送" % (label, why))
        return False

    # `_focus_decision` 需要拿到当前 edit；在找到控件前保持空引用。
    edit_ctrl_ref = [None]

    def _clear_popout_residue_for_send(edit_ctrl, background):
        """门禁已通过后清独立子窗残留；清不干净也不阻塞，交给 SetValue 覆盖。

        独立子窗不是主人日常输入区，框里的字通常就是之前抢焦点/写入失败留下的。
        纯后台只允许 ValuePattern；非纯后台才允许键盘清空，但键盘清空前仍过
        ``_focus_guard``（IME/idle），因此不会在主人打字时抢焦点。
        """
        current = read_control_value(edit_ctrl)
        if current is not None and not draft_has_content(current):
            _forget_own_residue()
            return True
        cleared = False
        try:
            cleared = clear_popout_input(
                edit_ctrl, allow_keyboard=not background,
                guard=None if background else (lambda: _focus_guard("清子窗残留")))
        except Exception:
            cleared = False
        finally:
            if not background:
                _restore_foreground_now()
        if not cleared:
            # 读不到 Value 时 clear_popout_input 会直接返回 False；这里再试一次
            # 纯 ValuePattern 清空，仍失败也不 defer，后续 SetValue 会覆盖。
            try:
                pattern = edit_ctrl.GetValuePattern()
                if pattern is not None:
                    pattern.SetValue("")
            except Exception:
                pass
            try:
                now = read_control_value(edit_ctrl)
                if now is not None and not draft_has_content(now):
                    cleared = True
            except Exception:
                pass
        if cleared:
            _forget_own_residue()
            log("🧹 独立子窗残留已清空，继续发送")
        else:
            log("ℹ 独立子窗有读不到/清不掉的残留，已过 IME/idle 门禁，继续写入覆盖")
        return bool(cleared)

    def _background_guard(edit_ctrl, background):
        """写入前检查；命中返回 (kind, 说明)，否则 None。

        独立子窗只保留「输入法组合 / 键鼠 idle」这条源头门禁：
          * 主人正在打字/选词 → 延后，绝不抢焦点；
          * 门禁通过后，框里有字（自身残留、残留+补字、甚至读不到值）都按
            残留处理，安全清框或直接覆盖，不再把队列卡在「主人草稿」上；
          * 主窗的草稿保护不在这里，仍由 ``wechat_bridge._主窗有主人草稿`` 负责。
        """
        try:
            fg_is_target = bool(fg_check(hwnd))
        except Exception:
            fg_is_target = False
        active, why = _ime_now()
        if active:
            return "ime", "输入法正在组合/选词（%s），绝不写入，延后发送" % (why or "IME")
        idle = _idle_now()
        threshold = max(_POPOUT_FG_IDLE_MS, float(typing_threshold or 0))
        defer, why2 = should_defer_focus_action(
            active, idle, fg_is_target,
            typing_threshold_ms=threshold,
            since_self_send_ms=_since_self_now(),
            self_send_grace_ms=_self_grace,
        )
        if defer:
            if (background and not active and not fg_is_target
                    and _max_non_wechat_defer is not None
                    and _defer_elapsed >= _max_non_wechat_defer
                    and not _fg_wechat_now()):
                log("⚡ 独立子窗纯后台长时避让放行（非微信前台无 IME，已避让 %.0fs ≥ %.0fs｜idle=%sms）"
                    % (_defer_elapsed, _max_non_wechat_defer, idle))
            else:
                return "typing", "%s，延后发送" % why2
        # 门禁已过：输入框里有字/读不到值都不再是阻塞条件，清掉或覆盖后继续。
        current = read_control_value(edit_ctrl)
        if current is None:
            log("ℹ 独立子窗读不到输入框内容，已过 IME/idle 门禁，尝试清框/继续写入")
            _clear_popout_residue_for_send(edit_ctrl, background)
        elif draft_has_content(current):
            log("🧹 独立子窗发现残留（%s），已过 IME/idle 门禁，安全清框后继续"
                % describe_draft_value(current))
            _clear_popout_residue_for_send(edit_ctrl, background)
        else:
            _forget_own_residue()
        # 非纯后台路径若需要键盘清框，清框前的 _focus_guard 可能刚发现主人
        # 又开始打字；这种情况下必须立刻停手，不能因为“不想卡队列”就硬写。
        if result.get("defer"):
            return (str(result.get("defer_kind") or "typing"),
                    str(result.get("说") or "焦点复检未通过"))
        if fg_is_target and idle < threshold:
            log("▶ 目标独立子窗在前台，idle=%dms 在自身发送宽限内且无 IME，直接放行"
                % idle)
        return None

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
        edit_ctrl_ref[0] = edit
        if _cancelled():
            return _cancel_result()
        # 上一轮登记过自身残留、但输入框现在已经空了（主人清掉 / 微信吃掉）：
        # 这条记录就不再有效，免得下一轮误伤。
        try:
            _cur0 = read_control_value(edit)
            if _cur0 is not None and not draft_has_content(_cur0):
                _forget_own_residue()
        except Exception:
            pass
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

        def _send_segment(seg, seg_mentions=None):
            if _cancelled():
                return False
            def _confirm_after_enter(timeout, text_was_in_box=True):
                """回车后确认：查库命中，或输入框已被微信吃掉（清空）都算发成功。

                独立子窗发出去后 SQLite 回读偶尔慢半拍/漏读，但输入框一定已经
                被微信清空。此时若判失败再补一次回车，就会把同一条消息发第 2、
                第 3 遍。空框（含零宽/placeholder）且不是 None → 直接按已发处理。

                ``text_was_in_box`` 必须为真（写入后回读确认过）才允许走空框
                捷径；剪贴板粘贴失败时输入框本来就是空的，不能误判成已发。
                """
                try:
                    if wait_text_landed(seg, timeout):
                        # 查库命中只说明消息已落库，输入框可能还没清空；
                        # 只有真的空了才忘掉自身残留，否则留给下一段安全清掉。
                        _forget_own_residue_if_clean(edit)
                        return True
                except Exception:
                    pass
                if not text_was_in_box:
                    return False
                try:
                    cur_after = read_control_value(edit)
                except Exception:
                    cur_after = None
                if cur_after is not None and not draft_has_content(cur_after):
                    log("ℹ 输入框已清空，按微信已发出处理（跳过回退防重发）")
                    _forget_own_residue()
                    return True
                return False

            # 0) 写入前最后一次联合门禁：命中直接 defer=True，
            #    绝不 SetValue / PostMessage，也绝不落回抢焦点失败路径。
            guarded = _background_guard(edit, not allow_focus_fallback)
            if guarded:
                _set_defer(*guarded)
                return False

            # 0.5) 若本条带群聊真 @ 目标：先走纯后台 U+FFFC 真 @ + WM_CHAR 正文写入 + 纯后台回车；
            #      未命中/失败时自动清框并降级为自然喊名直发，绝不抢焦点、绝不发残句。
            if seg_mentions:
                at_ok = False
                try:
                    at_ok = bool(write_mentions_fn(hwnd, edit, seg_mentions, seg, log=log, sleep=sleep))
                except Exception as exc:
                    log("独立子窗纯后台真 @ 失败（降级普通发送）：%r" % (exc,))
                    at_ok = False
                if at_ok:
                    bg_at_sent = False
                    try:
                        if post_enter_fn(hwnd, edit):
                            _mark_local_action()
                            sleep(0.25)
                            _restore_foreground_now()
                            if _confirm_after_enter(1.8, text_was_in_box=True):
                                log("✨ 独立子窗纯后台真 @ 已发（零抢焦点）")
                                bg_at_sent = True
                    except Exception:
                        bg_at_sent = False
                    finally:
                        if not allow_focus_fallback:
                            _restore_foreground_now()
                    if bg_at_sent:
                        return True
                    _bg_clear_edit_box(hwnd, edit, sleep=sleep)
                    if already_sent(seg, 15) or segment_sent(seg):
                        log("✨ 独立子窗纯后台真 @ 查库已确认（免降级双发）")
                        return True
                # 降级：先复检门禁（防耗时窗口内主人刚切回微信/拉起输入法），再保留提醒人名字走 ValuePattern
                guarded_fallback = _background_guard(edit, not allow_focus_fallback)
                if guarded_fallback:
                    _set_defer(*guarded_fallback)
                    return False
                seg = compose_mentions_fallback_text(seg_mentions, seg)

            # 1) UIA ValuePattern：不碰剪贴板、不动鼠标
            value_ok = False
            unreadable_written = False
            try:
                pattern = edit.GetValuePattern()
                if pattern is not None:
                    pattern.SetValue(seg)
                    sleep(0.12)
                    # 微信收到 SetValue 后可能自己把子窗顶到前台：立刻把焦点
                    # 还给主人原窗口，后续 PostMessage 回车不依赖前台。
                    _restore_foreground_now()
                    value = read_control_value(edit)
                    if value is None:
                        # 读不到回读不等于没写进去。已过 IME/idle 门禁且不阻塞，
                        # 按「已写入」尝试后台回车；仍以查库结果为准。
                        unreadable_written = True
                        _written["seg"] = seg
                        log("ℹ 独立子窗读不到回读值，按已写入尝试后台回车（不因此 defer）")
                    elif _norm(value) == _norm(seg):
                        value_ok = True
                        _written["seg"] = seg
            except Exception as exc:
                log("独立子窗 ValuePattern 不可用（转粘贴）：%r" % (exc,))
            if value_ok or unreadable_written:
                if value_ok and not _box_still_ours(edit):
                    _sync_own_residue(edit)
                    _set_defer("typing", "写入后输入框内容已变化，先清残留再重试")
                    return False
                # 1a) 先试纯后台 PostMessage 回车（完全不抢焦点）：必须输入框明确清空且库里确认才算成
                bg_sent = False
                try:
                    if post_enter_fn(hwnd, edit):
                        _mark_local_action()
                        sleep(0.25)
                        # SetValue/PostMessage 可能让微信自己把子窗顶到前台：
                        # 立刻还焦点，不等查库确认（最长 1.5 秒，主人会在这段时间里被抢字）。
                        _restore_foreground_now()
                        if _confirm_after_enter(1.5, text_was_in_box=value_ok):
                            log("✨ 独立子窗纯后台回车已发（零抢焦点）")
                            bg_sent = True
                except Exception:
                    bg_sent = False
                finally:
                    if not allow_focus_fallback:
                        _restore_foreground_now()
                if bg_sent:
                    return True
                if not allow_focus_fallback:
                    # 纯后台模式下绝不触碰 SetFocus / SendKeys / 剪贴板。
                    # 清残留只允许 ValuePattern；清不掉就登记为自身残留，下一轮再认。
                    if not _try_clear_own_residue(edit, background=True):
                        _sync_own_residue(edit)
                    result["need_focus"] = True
                    return False
                # 1b) 后台消息未被 Qt 吃下：改走 SendKeys 回车，并在 80ms 后极速归还前台焦点。
                #     按键前必须重新过 IME/idle/内容复检：门禁通过后主人可能刚开始打字。
                if not _focus_guard("SendKeys 回车"):
                    _try_clear_own_residue(edit, background=True)
                    return False
                try:
                    _send_keys_local(edit, "{Enter}")
                    sleep(0.08)
                except Exception as exc:
                    log("独立子窗回车失败：%r" % (exc,))
                finally:
                    _restore_foreground_now()
                if _confirm_after_enter(5.0, text_was_in_box=value_ok):
                    return True
                if already_sent(seg, 60) or segment_sent(seg):
                    _forget_own_residue_if_clean(edit)
                    return True
                # 补第二次回车前确认框里仍是我们的原文：主人补过字就绝不按回车，
                # 否则会把主人的字跟这条一起发出去。
                if not _box_still_ours(edit):
                    _sync_own_residue(edit)
                    _set_defer("typing", "补回车前输入框内容已变化（主人补字），延后发送")
                    return False
                if not _focus_guard("补回车"):
                    _try_clear_own_residue(edit, background=True)
                    return False
                try:
                    _send_keys_local(edit, "{Enter}")
                    sleep(0.08)
                except Exception:
                    pass
                finally:
                    _restore_foreground_now()
                if _confirm_after_enter(3.0, text_was_in_box=value_ok):
                    return True
            if not allow_focus_fallback:
                result["need_focus"] = True
                return False
            # 2) 剪贴板保护粘贴兜底
            #    真正清框前再查一次：防止守卫通过后主人刚好开始输入/贴草稿
            guarded = _background_guard(edit, not allow_focus_fallback)
            if guarded:
                _set_defer(*guarded)
                return False
            if not clear_popout_input(
                    edit, guard=lambda: _focus_guard("清框粘贴")):
                if not result.get("defer"):
                    log("⚠ 独立子窗输入框清不空，放弃这条以免发重")
                return False
            try:
                with clipboard_guard():
                    if not set_clipboard(seg):
                        log("⚠ 独立子窗写剪贴板失败")
                        return False
                    sleep(0.1)
                    _written["seg"] = seg
                    # 先单独粘贴并回读：确认非空 seg 真的进了输入框，回车后
                    # 的空框才算「微信吃掉了」，避免粘贴失败被误判为已发送。
                    if not _focus_guard("粘贴"):
                        _sync_own_residue(edit)
                        return False
                    _send_keys_local(edit, "{Ctrl}v")
                    # 等微信读完剪贴板再恢复主人的文本，免得粘成空
                    sleep(0.3)
                    _restore_foreground_now()
                    try:
                        pasted = read_control_value(edit)
                    except Exception:
                        pasted = None
                    text_was_in_box = (
                        pasted is not None and _norm(pasted) == _norm(seg))
                    if not _focus_guard("粘贴后回车"):
                        _sync_own_residue(edit)
                        return False
                    _send_keys_local(edit, "{Enter}")
                    sleep(0.35)
            except Exception as exc:
                log("✗ 独立子窗粘贴发送异常：%r" % (exc,))
                _sync_own_residue(edit)
                return False
            finally:
                _restore_foreground_now()
            if _confirm_after_enter(6.0, text_was_in_box):
                _forget_own_residue_if_clean(edit)
                return True
            if not _box_still_ours(edit):
                _sync_own_residue(edit)
                _set_defer("typing", "补回车前输入框内容已变化（主人补字），延后发送")
                return False
            if not _focus_guard("粘贴后补回车"):
                _try_clear_own_residue(edit, background=True)
                return False
            try:
                _send_keys_local(edit, "{Enter}")
                sleep(0.08)
            except Exception:
                pass
            finally:
                _restore_foreground_now()
            if _confirm_after_enter(3.0, text_was_in_box):
                _forget_own_residue_if_clean(edit)
                return True
            _sync_own_residue(edit)
            return False

        if text:
            pending_mentions = mention_specs
            for segment in split_text(text):
                if _cancelled():
                    return _cancel_result()
                if not segment:
                    continue
                if segment_sent(segment) or already_sent(segment, 25):
                    log("独立子窗：这句刚发过，跳过：%s" % segment[:30])
                    mark_sent(segment)
                    result["文字已发"] += 1
                    pending_mentions = []
                    continue
                if not _send_segment(segment, seg_mentions=pending_mentions):
                    if _cancelled():
                        return _cancel_result()
                    if not result.get("defer"):
                        result["说"] = "文字没发出去"
                    return result
                pending_mentions = []
                mark_sent(segment)
                on_text_sent(segment)
                result["文字已发"] += 1
                if _cancelled():
                    text_completed = True
                    return _cancel_result()
                sleep(0.25)
            text_completed = True

        attempted_images = 0
        for path in images:
            if _cancelled():
                return _cancel_result()
            attempted_images += 1
            local = localize_image(path)
            if _cancelled():
                return _cancel_result()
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
            if _cancelled():
                return _cancel_result()
            # 每张图粘贴前都过写入门禁：主人草稿/输入法组合时绝不把草稿和图片一起发出去；
            # 仅纯后台模式（allow_focus_fallback=False）额外拦截“目标窗在前台”
            guarded = _background_guard(edit, not allow_focus_fallback)
            if guarded:
                _set_defer(*guarded)
                return result
            before = last_image_ts()
            try:
                with clipboard_guard():
                    if _cancelled():
                        return _cancel_result()
                    if not put_image_dib_fn(local):
                        result["说"] = "图放剪贴板失败"
                        return result
                    sleep(0.1)
                    if _cancelled():
                        return _cancel_result()
                    # 发图必须真实聚焦子窗：聚焦前重新过 IME/idle 联合门禁，
                    # 主人刚开始打字就延后，绝不把焦点抢进子窗。
                    if not _focus_guard("发图聚焦"):
                        return result
                    if _cancelled():
                        return _cancel_result()
                    try:
                        edit.SetFocus()
                    except Exception:
                        pass
                    _send_keys_local(edit, "{Ctrl}v")
                    sleep(0.8)
                    _restore_foreground_now()
                    if _cancelled():
                        return _cancel_result()
                    try:
                        _cur_img = read_control_value(edit)
                    except Exception:
                        _cur_img = None
                    # 粘贴图片后微信用 U+FFFC 占位；只有剔除该占位符后仍有
                    # 真实文字，才说明主人刚补了草稿，此时绝不能按回车把主人
                    # 的字和图片一起发出去（纯占位符不算草稿，必须放行发送）。
                    if _cur_img is not None and draft_has_content_ignoring_image(_cur_img):
                        _set_defer("typing", "发图后输入框出现文字（可能主人补字），延后发送")
                        return result
                    if _cancelled():
                        return _cancel_result()
                    if not _focus_guard("发图回车"):
                        return result
                    _send_keys_local(edit, "{Enter}")
                    sleep(0.08)
            except Exception as exc:
                log("✗ 独立子窗发图异常：%r" % (exc,))
                result["说"] = "图发送异常"
                return result
            finally:
                if not _cancelled():
                    _restore_foreground_now()
            landed = False
            for _ in range(16):
                if _cancelled():
                    return _cancel_result()
                if has_new_image(before):
                    landed = True
                    break
                sleep(0.5)
            if not landed:
                result["说"] = "图没落库"
                return result
            result["图已发"] += 1
            result["sent_images"].append(path)
            log("🖼 独立子窗已发图：%s" % os.path.basename(local))
            on_image_sent(local)
            sleep(0.25)

        if images and attempted_images > 0 and int(result.get("图已发") or 0) == 0:
            result["ok"] = False
            result["说"] = "图片全部不可用"
            return result

        result["ok"] = True
        result["说"] = "独立子窗已发（查库确认）"
        return result
    except Exception as exc:
        log("✗ 独立子窗发送异常：%r" % (exc,))
        result["说"] = repr(exc)
        return result
    finally:
        # 失败/中断路径统一登记「仍精确等于自身写入原文」的残留，下一轮才认得出，
        # 不会把它当主人草稿把队列锁死。主人补过字的内容绝不登记。
        try:
            if edit_ctrl_ref[0] is not None:
                _sync_own_residue(edit_ctrl_ref[0])
        except Exception:
            pass
        for path in temp_images + prepared_images:
            try:
                os.unlink(path)
            except Exception:
                pass
        if cfg.get("副屏常驻", True) and allow_focus_fallback:
            # 发送前子窗本来不在前台，且当前没有 IME 组合：温和泊回虚拟屏 /
            # 副屏并沉底；单屏环境由 park_window_to_monitor 内部退化为 sink。
            if fg_before != hwnd and not ime_before:
                park_window_to_monitor(
                    hwnd, cfg=cfg, is_main=False, fg_hwnd=None, log=log)
            else:
                sink_window(hwnd, log)
        elif cfg.get("副屏常驻", True) and fg_before != hwnd and not ime_before:
            # 纯后台快通道同样顺手把滞留在物理屏的非前台子窗无焦点挪去泊车屏
            park_window_to_monitor(
                hwnd, cfg=cfg, is_main=False, fg_hwnd=_fg_now(), log=log)
        # 纯后台模式未碰过任何焦点，不做额外前台切换；否则兜底再还一次给主人原来的窗口
        if allow_focus_fallback:
            _restore_foreground_now()
        # 发送后遥测：纯后台快通道若把微信顶到前台，必须留下明确现场
        try:
            fg_after = _fg_now()
            ime_after, ime_after_reason = _ime_now()
            idle_after = _idle_now()
            log("🔍 独立子窗遥测 后：fg=%s ime=%s idle=%sms%s" % (
                fg_after, ime_after, idle_after,
                ("（%s）" % ime_after_reason) if ime_after_reason else ""))
            if not allow_focus_fallback and fg_after != fg_before:
                if fg_after == hwnd or window_belongs_to_wechat(fg_after):
                    log("⚠ 纯后台快通道触发了前台变化：fg_before=%s → fg_after=%s（微信窗口）" % (
                        fg_before, fg_after))
                    # 微信 4.2 收到 SetValue/PostMessage 后会自己把独立子窗顶到前台。
                    # 只有「原前台不是微信」才需要回收；原前台本来就是微信时不动。
                    fg_before_is_wechat = False
                    try:
                        fg_before_is_wechat = bool(window_belongs_to_wechat(fg_before))
                    except Exception:
                        fg_before_is_wechat = False
                    if fg_before and not fg_before_is_wechat:
                        if ime_after:
                            log("⏸ 微信把独立子窗顶到前台，但输入法仍活跃（%s），"
                                "先不沉底/还焦点" % (ime_after_reason or "IME"))
                        else:
                            if cfg.get("副屏常驻", True):
                                if park_window_to_monitor(
                                        hwnd, cfg=cfg, is_main=False,
                                        fg_hwnd=None, log=log):
                                    log("🪟 副屏常驻：已把被微信自己顶起的独立子窗"
                                        "温和泊回非主屏并沉底")
                            # 当前前台仍等于刚被顶起的独立子窗时才还焦点；
                            # 用户已主动切到微信主窗或其他窗口时绝不拽回。
                            restore_foreground_safely(
                                fg_before, log, only_if_fg_hwnd=hwnd)
                    else:
                        log("ℹ 前台变成微信，但原前台本来就是微信窗口或为空，不做额外回收")
        except Exception:
            pass


def should_skip_tray_main_prewarm(cfg, main_visible, main_iconic=False):
    """优先独立子窗模式且主窗藏在托盘或处于最小化时，启动预热应跳过强拉主窗。"""
    return bool((cfg or {}).get("优先独立子窗", True)) and (
        (not bool(main_visible)) or bool(main_iconic)
    )


def _reveal_hidden_main_window(hwnd, log=None):
    """主窗被收进托盘/最小化僵尸态时安全还原并沉底，防止 WeChatGUI 抓错独立子窗。"""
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
            fg_before = int(ctypes.windll.user32.GetForegroundWindow() or 0)
        except Exception:
            fg_before = 0

        if was_iconic:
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
                ctypes.windll.user32.SendMessageTimeoutW(
                    int(hwnd), 0x0112, 0xF120, 0, 0x0002, 500, None)
            except Exception:
                pass

        try:
            time.sleep(0.35)
        except Exception:
            pass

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
    park_fn = park_fn if park_fn is not None else park_popout_windows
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
        reveal_fn(main_hwnd, log)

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


# ---------------------------------------------------------------------------
# 启动 / 微信重启自动弹出独立聊天子窗（右键会话行「独立窗口显示」+ 虚拟屏泊车）
# ---------------------------------------------------------------------------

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


def plan_missing_popouts(targets, existing_windows, *, blocked_fn=None):
    """纯函数：根据目标聊天列表与现有独立子窗，算出缺失/已有/屏蔽三组。

    ``targets`` 元素可为聊天名字符串，或 ``{"chat": ..., "chat_id": ..., "aliases": [...]}``。
    复用 ``match_popout_window`` 做 chatId/标题/别名精确去重，已打开的子窗直接跳过。
    """
    existing = list(existing_windows or [])
    missing = []
    already = []
    blocked = []
    seen = set()

    for raw in targets or []:
        if isinstance(raw, dict):
            chat = str(raw.get("chat") or raw.get("name") or raw.get("聊天") or "").strip()
            chat_id = str(raw.get("chat_id") or raw.get("chatId") or "").strip()
            raw_aliases = raw.get("aliases") or []
        else:
            chat = str(raw or "").strip()
            chat_id = ""
            raw_aliases = []
        if not chat and not chat_id:
            continue
        aliases = []
        for a in raw_aliases:
            s = str(a or "").strip()
            if s and s != chat and s not in aliases:
                aliases.append(s)
        dedup_key = _norm(chat_id) if chat_id else _norm(chat)
        if not dedup_key or dedup_key in seen:
            continue
        seen.add(dedup_key)

        item = {"chat": chat or chat_id, "chat_id": chat_id, "aliases": aliases}
        if blocked_fn is not None:
            try:
                if blocked_fn(item["chat"], item["chat_id"]):
                    blocked.append(item)
                    continue
            except Exception:
                pass
        matched, _reason = match_popout_window(
            existing, item["chat"], target_chat_id=item["chat_id"], aliases=item["aliases"]
        )
        if matched is not None:
            already.append({
                **item,
                "hwnd": int(matched.get("hwnd") or 0),
                "title": str(matched.get("title") or ""),
            })
        else:
            missing.append(item)

    return {"missing": missing, "already": already, "blocked": blocked}


def is_session_item_match(item_aid, item_name, target_chat, aliases=None):
    """纯函数：判断主窗 session_list 里的一行是否精确对应目标聊天。"""
    cands = []
    for raw in [target_chat] + list(aliases or []):
        s = str(raw or "").strip()
        n = _norm(s)
        if n and n not in cands:
            cands.append(n)
    if not cands:
        return False
    cand_set = set(cands)

    aid = str(item_aid or "").strip()
    if aid:
        last_seg = aid.rsplit(".", 1)[-1]
        if last_seg.lower().startswith("session_item_"):
            suffix = last_seg[len("session_item_"):].strip()
            if _norm(suffix) in cand_set:
                return True

    raw_name = str(item_name or "").strip()
    if not raw_name:
        return False
    first_line = raw_name.splitlines()[0].strip()
    if _norm(first_line) in cand_set:
        return True
    stripped_tail = _SESSION_TIME_TAIL_RE.sub("", first_line).strip()
    if stripped_tail and _norm(stripped_tail) in cand_set:
        return True
    return False


def is_rect_visible_in_container(item_rect, container_rect, min_ratio=0.5):
    """纯函数：校验会话行矩形是否足够落在 session_list 可视区内。"""
    item = _rect_ints(item_rect)
    cont = _rect_ints(container_rect)
    if not item or not cont:
        return False
    area = _rect_width(item) * _rect_height(item)
    if area <= 0:
        return False
    left = max(item[0], cont[0])
    top = max(item[1], cont[1])
    right = min(item[2], cont[2])
    bottom = min(item[3], cont[3])
    if right <= left or (bottom - top) < 12:
        return False
    overlap = (right - left) * (bottom - top)
    try:
        ratio = max(0.0, min(1.0, float(min_ratio)))
    except Exception:
        ratio = 0.5
    return overlap >= area * ratio


def compute_session_row_click_point(row_rect, container_rect=None):
    """纯函数：计算会话列表行右键落点（消息预览区 x≈60%，避开左侧头像）。"""
    row = _rect_ints(row_rect)
    if not row:
        return None
    left, top, right, bottom = row
    if container_rect is not None:
        cont = _rect_ints(container_rect)
        if not cont:
            return None
        left = max(left, cont[0])
        top = max(top, cont[1])
        right = min(right, cont[2])
        bottom = min(bottom, cont[3])
        if right - left < 20 or bottom - top < 12:
            return None
    cx = int(left + (right - left) * 0.6)
    cy = int((top + bottom) // 2)
    cx = max(left + 2, min(right - 2, cx))
    cy = max(top + 2, min(bottom - 2, cy))
    return (cx, cy)


def pick_popout_menu_item(items):
    """纯函数：从右键菜单项列表里挑出「独立窗口显示」索引；未命中返回 -1。"""
    if not items:
        return -1
    labels = [_norm(x) for x in _POPOUT_MENU_LABELS]
    texts = []
    for item in items:
        if isinstance(item, dict):
            raw = item.get("name") or item.get("text") or ""
        elif isinstance(item, str):
            raw = item
        else:
            raw = getattr(item, "Name", "") or ""
        texts.append(_norm(raw))

    for idx, text in enumerate(texts):
        if text and text in labels:
            return idx
    for idx, text in enumerate(texts):
        if text and "独立窗口" in text and "关闭" not in text and "取消" not in text:
            return idx
    return -1


def _rect_from_ctrl(ctrl):
    try:
        r = ctrl.BoundingRectangle
        return _rect_ints((r.left, r.top, r.right, r.bottom))
    except Exception:
        return None


def _find_session_list_control(root):
    """在主窗 UIA 树里找左侧会话列表（session_list）。"""
    if root is None:
        return None
    queue = [(root, 0)]
    seen = 0
    while queue and seen < 900:
        cur, depth = queue.pop(0)
        seen += 1
        try:
            aid = str(getattr(cur, "AutomationId", "") or "").strip().lower()
        except Exception:
            aid = ""
        if aid == "session_list" or aid.endswith(".session_list"):
            return cur
        if depth >= 20:
            continue
        try:
            children = cur.GetChildren() or []
        except Exception:
            children = []
        for ch in children:
            queue.append((ch, depth + 1))
    return None


def _find_session_item_control(root, target_chat, aliases=None):
    """在主窗 session_list 可视子项中找匹配目标聊天的行控件，返回 (cell, list_rect)。"""
    lst = _find_session_list_control(root)
    if lst is None:
        return None, None
    list_rect = _rect_from_ctrl(lst)
    try:
        children = lst.GetChildren() or []
    except Exception:
        children = []
    for ch in children:
        try:
            aid = str(getattr(ch, "AutomationId", "") or "")
            name = str(getattr(ch, "Name", "") or "")
        except Exception:
            continue
        if not is_session_item_match(aid, name, target_chat, aliases=aliases):
            continue
        cell_rect = _rect_from_ctrl(ch)
        if not cell_rect:
            continue
        if list_rect and not is_rect_visible_in_container(cell_rect, list_rect):
            continue
        return ch, list_rect
    return None, list_rect


def _find_wechat_context_popups(main_hwnd, pids=None):
    """枚举当前可见的微信右键菜单弹窗句柄（排除主窗与独立聊天子窗）。"""
    out = []
    try:
        import win32gui

        if pids is None:
            pids = wechat_pids()
        main_h = int(main_hwnd or 0)

        def _cb(hwnd, _):
            try:
                h = int(hwnd)
                if not h or h == main_h or not win32gui.IsWindowVisible(h):
                    return True
                if not _hwnd_belongs_to_wechat(h, pids):
                    return True
                cls = str(win32gui.GetClassName(h) or "")
                if cls in ("mmui::MainWindow", "mmui::ChatSingleWindow"):
                    return True
                rect = _rect_ints(win32gui.GetWindowRect(h))
                if not rect:
                    return True
                w, hh = _rect_width(rect), _rect_height(rect)
                if w > 520 or hh > 900 or w < 40 or hh < 20:
                    return True
                if any(k in cls for k in ("Popup", "Menu", "Tool", "Shadow", "XMenu")):
                    out.append(h)
            except Exception:
                pass
            return True

        win32gui.EnumWindows(_cb, None)
    except Exception:
        pass
    return out


def _find_popout_menu_item_ctrl(main_root, main_hwnd, pids=None):
    """在微信弹窗与主窗 UIA 树里查找「独立窗口显示」菜单项，返回 (ctrl, popup_hwnds)。"""
    popups = _find_wechat_context_popups(main_hwnd, pids=pids)
    try:
        import uiautomation as auto
    except Exception:
        return None, popups

    def _scan_root(root_ctrl, max_depth, max_nodes):
        cands = []
        queue = [(root_ctrl, 0)]
        seen = 0
        while queue and seen < max_nodes:
            cur, depth = queue.pop(0)
            seen += 1
            try:
                cls = str(getattr(cur, "ClassName", "") or "")
                ctype = str(getattr(cur, "ControlTypeName", "") or "")
                name = str(getattr(cur, "Name", "") or "").strip()
            except Exception:
                cls = ctype = name = ""
            if name and (
                cls in ("mmui::XMenuView", "mmui::XMenuItem")
                or ctype == "MenuItemControl"
            ):
                cands.append((cur, name))
            if depth >= max_depth:
                continue
            try:
                children = cur.GetChildren() or []
            except Exception:
                children = []
            for ch in children:
                queue.append((ch, depth + 1))
        if not cands:
            return None
        idx = pick_popout_menu_item([n for _, n in cands])
        return cands[idx][0] if idx >= 0 else None

    for ph in popups:
        try:
            p_root = auto.ControlFromHandle(ph)
            if p_root is not None:
                hit = _scan_root(p_root, max_depth=8, max_nodes=250)
                if hit is not None:
                    return hit, popups
        except Exception:
            continue

    if main_root is not None:
        hit = _scan_root(main_root, max_depth=18, max_nodes=800)
        if hit is not None:
            return hit, popups
    return None, popups


def _click_point_transparent_safe(uia, x, y, *, right=False):
    """带透明渲染层摘除/恢复的点击，优先复用 wechatauto._click_at。"""
    ix, iy = int(x), int(y)
    if uia is not None and hasattr(uia, "_click_at"):
        try:
            uia._click_at(ix, iy, right=bool(right))
            return True
        except Exception:
            pass
    try:
        import ctypes

        u32 = ctypes.windll.user32
        u32.SetCursorPos(ix, iy)
        time.sleep(0.08)
        if right:
            u32.mouse_event(0x0008, 0, 0, 0, 0)
            time.sleep(0.05)
            u32.mouse_event(0x0010, 0, 0, 0, 0)
        else:
            u32.mouse_event(0x0002, 0, 0, 0, 0)
            time.sleep(0.05)
            u32.mouse_event(0x0004, 0, 0, 0, 0)
        time.sleep(0.15)
        return True
    except Exception:
        return False


def _restore_main_window_after_popout(snap, cfg=None, log=None):
    """批量弹完独立子窗后无痕还原主窗：原本隐藏在托盘就 SW_HIDE 收回，绝不滞留桌面。"""
    log = log or _noop
    if not snap:
        return
    try:
        import win32gui

        hwnd = snap.get("hwnd")
        if not hwnd:
            return
        if not snap.get("visible", True):
            try:
                win32gui.ShowWindow(hwnd, 0)  # SW_HIDE 收回托盘
            except Exception:
                pass
            _snapshot_restore_foreground(snap)
            return
        if snap.get("iconic"):
            try:
                win32gui.ShowWindow(hwnd, 6)  # SW_MINIMIZE
            except Exception:
                pass
            _snapshot_restore_foreground(snap)
            return
        restore_window(snap, cfg=cfg, log=log)
    except Exception as exc:
        log("自动弹子窗后还原主窗失败（不影响子窗）：", repr(exc))


def popout_chat_window(chat, *, chat_id="", aliases=None, gui=None, uia=None,
                       log=None, timeout=6.0, sleep=time.sleep, enum_fn=None):
    """通过主窗 session_list 右键「独立窗口显示」把单个聊天弹为独立子窗。

    绝不调用微信 4.2 会同步死锁的 UIA Invoke/Select，也不对主窗或独立子窗发裸 Esc。
    """
    log = log or _noop
    enum_windows = enum_fn or enum_popout_windows
    target_chat = str(chat or "").strip()
    target_id = str(chat_id or "").strip()
    alias_list = [str(a).strip() for a in (aliases or []) if str(a or "").strip()]
    if not target_chat and not target_id:
        return {"ok": False, "chat": target_chat, "reason": "empty_target"}

    # 1) 已开着同名/同 chatId 独立子窗直接复用
    existing = enum_windows(log)
    matched, _reason = match_popout_window(
        existing, target_chat or target_id, target_chat_id=target_id, aliases=alias_list
    )
    if matched is not None:
        return {
            "ok": True,
            "already": True,
            "chat": target_chat or target_id,
            "chat_id": target_id,
            "hwnd": int(matched.get("hwnd") or 0),
        }

    # 2) 确保 UIA 引擎和主窗已物化
    if uia is None and gui is not None and hasattr(gui, "_get_uia"):
        try:
            uia = gui._get_uia()
        except Exception:
            uia = None
    if uia is None:
        return {"ok": False, "chat": target_chat, "reason": "uia_unavailable"}

    try:
        if hasattr(uia, "ensure_window"):
            if not uia.ensure_window(wake=False, timeout=5.0):
                uia.ensure_materialized(timeout=4.0)
    except Exception:
        pass

    main_root = None
    try:
        main_root = uia._find_main()
    except Exception:
        main_root = None
    if main_root is None:
        return {"ok": False, "chat": target_chat, "reason": "main_window_not_ready"}

    main_hwnd = 0
    try:
        main_hwnd = int(getattr(main_root, "NativeWindowHandle", 0) or 0)
    except Exception:
        main_hwnd = 0
    if not main_hwnd:
        main_hwnd = int(find_main_window(log) or 0)

    old_cursor = remember_cursor()
    try:
        # 3) 确保主窗在聊天页且 session_list 可见
        if hasattr(uia, "back_to_chat_tab"):
            try:
                uia.back_to_chat_tab(require_list=True)
            except Exception:
                pass
            try:
                main_root = uia._find_main() or main_root
            except Exception:
                pass

        # 4) 先在 session_list 可视区直接找；找不到再用 gui.open_chat 翻到列表里
        cell, list_rect = _find_session_item_control(
            main_root, target_chat or target_id, aliases=alias_list
        )
        if cell is None and gui is not None and hasattr(gui, "open_chat"):
            try:
                opened = gui.open_chat(target_chat or target_id)
                if opened:
                    sleep(0.55)
                    if hasattr(uia, "back_to_chat_tab"):
                        try:
                            uia.back_to_chat_tab(require_list=True)
                        except Exception:
                            pass
                    main_root = (uia._find_main() if hasattr(uia, "_find_main") else None) or main_root
                    cell, list_rect = _find_session_item_control(
                        main_root, target_chat or target_id, aliases=alias_list
                    )
            except Exception as exc:
                log("自动弹子窗：open_chat 翻找「%s」异常：%r" % (target_chat, exc))

        if cell is None:
            log("⚠ 自动弹子窗：会话列表未找到「%s」（可能未在最近会话或主窗过窄）" % (target_chat or target_id))
            return {"ok": False, "chat": target_chat or target_id, "reason": "session_item_not_found"}

        cell_rect = _rect_from_ctrl(cell)
        pt = compute_session_row_click_point(cell_rect, list_rect)
        if not pt:
            return {"ok": False, "chat": target_chat or target_id, "reason": "invalid_row_rect"}

        before_hwnds = {int(w.get("hwnd") or 0) for w in enum_windows(log) if w.get("hwnd")}
        pids = wechat_pids()
        before_popups = set(_find_wechat_context_popups(main_hwnd, pids=pids))

        # 5) 右键会话行消息预览区，等待菜单出现「独立窗口显示」
        if main_hwnd:
            strong_foreground(main_hwnd, log)
            sleep(0.12)
        if not _click_point_transparent_safe(uia, pt[0], pt[1], right=True):
            return {"ok": False, "chat": target_chat or target_id, "reason": "right_click_failed"}

        menu_item = None
        new_popups = []
        deadline_menu = time.time() + 1.8
        while time.time() < deadline_menu:
            sleep(0.18)
            menu_item, cur_popups = _find_popout_menu_item_ctrl(main_root, main_hwnd, pids=pids)
            new_popups = [h for h in cur_popups if h not in before_popups]
            if menu_item is not None:
                break

        if menu_item is None:
            # 仅对新增存活的右键菜单弹窗发 Esc，绝不向主窗或独立子窗发裸 Esc
            _close_at_popups_safely(new_popups, sleep=sleep)
            log("⚠ 自动弹子窗：右键菜单未找到「独立窗口显示」（%s）" % (target_chat or target_id))
            return {"ok": False, "chat": target_chat or target_id, "reason": "menu_item_not_found"}

        m_rect = _rect_from_ctrl(menu_item)
        if not m_rect:
            _close_at_popups_safely(new_popups, sleep=sleep)
            return {"ok": False, "chat": target_chat or target_id, "reason": "invalid_menu_rect"}
        mx = int((m_rect[0] + m_rect[2]) // 2)
        my = int((m_rect[1] + m_rect[3]) // 2)
        _click_point_transparent_safe(uia, mx, my, right=False)

        # 6) 轮询等待新独立子窗出现并精确校验
        deadline_win = time.time() + max(1.0, float(timeout or 6.0))
        while time.time() < deadline_win:
            sleep(0.25)
            cur_windows = enum_windows(log)
            hit, _reason = match_popout_window(
                cur_windows, target_chat or target_id, target_chat_id=target_id, aliases=alias_list
            )
            if hit is not None:
                return {
                    "ok": True,
                    "already": False,
                    "chat": target_chat or target_id,
                    "chat_id": target_id,
                    "hwnd": int(hit.get("hwnd") or 0),
                }
            newly = [
                w for w in cur_windows
                if int(w.get("hwnd") or 0) and int(w.get("hwnd") or 0) not in before_hwnds
            ]
            if len(newly) == 1:
                return {
                    "ok": True,
                    "already": False,
                    "chat": target_chat or target_id,
                    "chat_id": target_id,
                    "hwnd": int(newly[0].get("hwnd") or 0),
                }

        log("⚠ 自动弹子窗：点击「独立窗口显示」后 %.1fs 内未检测到新子窗（%s）" % (
            float(timeout or 6.0), target_chat or target_id))
        return {"ok": False, "chat": target_chat or target_id, "reason": "popout_timeout"}
    finally:
        restore_cursor(old_cursor)


def ensure_popout_windows(
    targets,
    *,
    cfg=None,
    gui=None,
    uia=None,
    log=None,
    check_idle=True,
    idle_max_wait_sec=12.0,
    park=True,
    blocked_fn=None,
    sleep=time.sleep,
    enum_fn=None,
    fullscreen_fn=None,
    idle_wait_fn=None,
    popout_one_fn=None,
    park_one_fn=None,
    park_all_fn=None,
    snapshot_fn=None,
    restore_fn=None,
    reveal_fn=None,
    find_main_fn=None,
):
    """批量检查并弹出缺失的独立聊天子窗，全程防打断、弹完泊车副屏并无痕还原主窗。"""
    log = log or _noop
    cfg = cfg if isinstance(cfg, dict) else {}
    if not cfg.get("优先独立子窗", True):
        return {
            "ok": True, "skipped": True, "reason": "popout_disabled",
            "opened": [], "already": [], "failed": [], "blocked": [], "defer": False,
        }

    enum_windows = enum_fn or enum_popout_windows
    existing = enum_windows(log)
    plan = plan_missing_popouts(targets, existing, blocked_fn=blocked_fn)
    if not plan["missing"]:
        return {
            "ok": True, "skipped": True, "reason": "all_ready",
            "opened": [], "already": plan["already"], "failed": [],
            "blocked": plan["blocked"], "defer": False,
        }

    if check_idle:
        if cfg.get("全屏护航", True):
            fs_check = fullscreen_fn or detect_fullscreen_app
            try:
                is_fs, fs_info = fs_check(log)
            except Exception:
                is_fs, fs_info = False, ""
            if is_fs:
                return {
                    "ok": False, "defer": True, "defer_kind": "fullscreen",
                    "说": "检测到前台全屏应用（%s），延后自动弹出子窗" % (fs_info or "fullscreen"),
                    "opened": [], "already": plan["already"], "failed": [], "blocked": plan["blocked"],
                }
        if cfg.get("用户活跃避让", True):
            idle_wait = idle_wait_fn or wait_for_user_idle_strict
            try:
                threshold = max(0, int(cfg.get("打字保护毫秒", 4000)))
            except Exception:
                threshold = 4000
            _waited, is_idle = idle_wait(
                cfg=cfg, log=log, threshold_ms=threshold,
                max_wait_sec=max(0.0, float(idle_max_wait_sec or 0.0)),
            )
            if not is_idle:
                return {
                    "ok": False, "defer": True, "defer_kind": "typing",
                    "说": "主人正在打字/操作电脑，延后自动弹出子窗",
                    "opened": [], "already": plan["already"], "failed": [], "blocked": plan["blocked"],
                }

    snap_fn = snapshot_fn or snapshot_window
    rest_fn = restore_fn or _restore_main_window_after_popout
    rev_fn = reveal_fn or _reveal_hidden_main_window
    find_main = find_main_fn or find_main_window
    do_one = popout_one_fn or popout_chat_window
    do_park_one = park_one_fn or park_window_to_monitor
    do_park_all = park_all_fn or park_popout_windows

    snap = snap_fn(log)
    old_cursor = remember_cursor()
    opened = []
    failed = []

    try:
        main_hwnd = (snap or {}).get("hwnd") or find_main(log)
        if main_hwnd:
            if not (snap or {}).get("visible", True):
                rev_fn(main_hwnd, log)
            elif (snap or {}).get("iconic"):
                _show_no_activate(main_hwnd, log)

        for item in plan["missing"]:
            res = do_one(
                item["chat"],
                chat_id=item["chat_id"],
                aliases=item["aliases"],
                gui=gui,
                uia=uia,
                log=log,
                sleep=sleep,
                enum_fn=enum_windows,
            ) or {}
            if res.get("ok"):
                entry = {
                    "chat": item["chat"],
                    "chat_id": item["chat_id"],
                    "hwnd": int(res.get("hwnd") or 0),
                    "already": bool(res.get("already")),
                }
                opened.append(entry)
                if park and entry["hwnd"] and cfg.get("副屏常驻", True):
                    # 刚弹出的子窗可能暂时处在前台，传 fg_hwnd=None 立即无焦点泊去虚拟/副屏
                    try:
                        do_park_one(
                            entry["hwnd"],
                            cfg=cfg,
                            slot_index=len(plan["already"]) + len(opened) - 1,
                            is_main=False,
                            fg_hwnd=None,
                            log=log,
                        )
                    except Exception:
                        pass
            else:
                failed.append({
                    "chat": item["chat"],
                    "chat_id": item["chat_id"],
                    "reason": str(res.get("reason") or "unknown"),
                })

        if park and opened and cfg.get("副屏常驻", True):
            try:
                do_park_all(cfg, log)
            except Exception:
                pass
    finally:
        try:
            rest_fn(snap, cfg=cfg, log=log)
        except Exception:
            pass
        restore_cursor(old_cursor)

    return {
        "ok": len(failed) == 0 or len(opened) > 0,
        "skipped": False,
        "opened": opened,
        "already": plan["already"],
        "failed": failed,
        "blocked": plan["blocked"],
        "defer": False,
    }
