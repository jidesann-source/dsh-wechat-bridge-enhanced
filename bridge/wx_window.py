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
    "draft_has_content",
    "draft_has_content_ignoring_image",
    "describe_draft_value",
    "remember_popout_residue",
    "popout_self_residue",
    "forget_popout_residue",
    "foreground_is_popout",
    "popout_has_draft",
    "window_belongs_to_wechat",
    "post_enter_background",
    "is_fullscreen_rect",
    "detect_fullscreen_app",
    "restrict_to_wechat_processes",
    "set_clipboard_text",
    "put_image_dib",
    "send_via_popout_window",
]

WECHAT_PROCESS_NAMES = ("weixin.exe", "wechat.exe")
WECHAT_MAIN_TITLES = ("微信", "Weixin", "WeChat")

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
                          draft_active=False, fg_is_target=None):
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
            # 原本最小化的微信：沉底后继续保持最小化，绝不因 sink 露出脸
            if snap.get("iconic"):
                try:
                    win32gui.ShowWindow(hwnd, 6)      # SW_MINIMIZE
                except Exception:
                    pass
            fg = snap.get("foreground")
            try:
                current = ctypes.windll.user32.GetForegroundWindow()
                # 只有当前前台仍是微信时才还焦点；主人已经切去别的窗口打字就绝不拽回来
                if fg and fg != current and ctypes.windll.user32.IsWindow(fg) \
                        and window_belongs_to_wechat(current):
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
        if fg and fg != current and ctypes.windll.user32.IsWindow(fg) \
                and window_belongs_to_wechat(current):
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

    user32 = _priv_user32()
    kernel32 = _priv_kernel32()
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
                           post_enter_fn=None, allow_focus_fallback=True,
                           ime_active_fn=None, idle_ms_fn=None,
                           typing_threshold_ms=None, foreground_fn=None,
                           draft_fn=None, since_self_send_ms=None,
                           self_send_grace_ms=2500):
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
    ime_check = ime_active_fn or detect_ime_active
    idle_check = idle_ms_fn or get_idle_ms
    fg_check = foreground_fn or foreground_is_popout
    draft_check = draft_fn or popout_has_draft
    try:
        _since_self = (float(since_self_send_ms)
                       if since_self_send_ms is not None else None)
        _self_grace = max(0.0, float(self_send_grace_ms))
    except (TypeError, ValueError):
        _since_self, _self_grace = None, 0.0
    try:
        typing_threshold = float(
            typing_threshold_ms if typing_threshold_ms is not None
            else cfg.get("快通道打字保护毫秒", 4000))
    except Exception:
        typing_threshold = 4000.0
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

    def _set_defer(kind, why):
        result["ok"] = False
        result["defer"] = True
        result["defer_kind"] = kind
        result["说"] = why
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
        if current is None or current != expected:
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

        def _send_segment(seg):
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
            for segment in split_text(text):
                if not segment:
                    continue
                if segment_sent(segment) or already_sent(segment, 25):
                    log("独立子窗：这句刚发过，跳过：%s" % segment[:30])
                    mark_sent(segment)
                    result["文字已发"] += 1
                    continue
                if not _send_segment(segment):
                    if not result.get("defer"):
                        result["说"] = "文字没发出去"
                    return result
                mark_sent(segment)
                on_text_sent(segment)
                result["文字已发"] += 1
                sleep(0.25)

        attempted_images = 0
        for path in images:
            attempted_images += 1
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
            # 每张图粘贴前都过写入门禁：主人草稿/输入法组合时绝不把草稿和图片一起发出去；
            # 仅纯后台模式（allow_focus_fallback=False）额外拦截“目标窗在前台”
            guarded = _background_guard(edit, not allow_focus_fallback)
            if guarded:
                _set_defer(*guarded)
                return result
            before = last_image_ts()
            try:
                with clipboard_guard():
                    if not put_image_dib_fn(local):
                        result["说"] = "图放剪贴板失败"
                        return result
                    sleep(0.1)
                    # 发图必须真实聚焦子窗：聚焦前重新过 IME/idle 联合门禁，
                    # 主人刚开始打字就延后，绝不把焦点抢进子窗。
                    if not _focus_guard("发图聚焦"):
                        return result
                    try:
                        edit.SetFocus()
                    except Exception:
                        pass
                    _send_keys_local(edit, "{Ctrl}v")
                    sleep(0.8)
                    _restore_foreground_now()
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
                    if not _focus_guard("发图回车"):
                        return result
                    _send_keys_local(edit, "{Enter}")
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
            sink_window(hwnd, log)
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
                                if sink_window(hwnd, log):
                                    log("🪟 副屏常驻：已把被微信自己顶起的独立子窗温和沉底")
                            # 当前前台仍等于刚被顶起的独立子窗时才还焦点；
                            # 用户已主动切到微信主窗或其他窗口时绝不拽回。
                            restore_foreground_safely(
                                fg_before, log, only_if_fg_hwnd=hwnd)
                    else:
                        log("ℹ 前台变成微信，但原前台本来就是微信窗口或为空，不做额外回收")
        except Exception:
            pass
