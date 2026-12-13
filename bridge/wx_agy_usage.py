"""用「隐藏的新控制台 + 事件钩子兜底」跑一次 `agy usage`。

背景（2026-12-12）：
1. Node 的 spawn(windowsHide: true) 在 Windows 上等价于 CREATE_NO_WINDOW —— agy
   自己没有控制台，内部的 `--bg-updater` 子进程会新建一个**可见**控制台，表现为主屏
   左上角闪一个四分之一屏的黑框（约 0.1 秒）。
2. 改用 CREATE_NEW_CONSOLE + SW_HIDE 后，agy 主进程有了隐藏控制台，但
   `--bg-updater` 仍会自己开新控制台。
3. 现在：SetWinEventHook 监听 EVENT_OBJECT_SHOW，窗口出现的瞬间就 SW_HIDE；
   另留 20ms 轮询兜底。不做前台判断：agy 的子控制台创建即抢前台，立刻藏掉才能把焦点最快还回去。

stdout / stderr / 退出码原样透传；调试信息写到 %TEMP%\\agy-usage-hide.log。

用法：
    python wx_agy_usage.py <agy.exe 路径>
"""

import ctypes
import os
import subprocess
import sys
import tempfile
import threading
import time
from ctypes import wintypes

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

EnumWindowsProc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
WinEventProc = ctypes.WINFUNCTYPE(
    None,
    wintypes.HANDLE,
    wintypes.DWORD,
    wintypes.HWND,
    wintypes.LONG,
    wintypes.LONG,
    wintypes.DWORD,
    wintypes.DWORD,
)

CONSOLE_CLASS = "ConsoleWindowClass"
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
SW_HIDE = 0
EVENT_OBJECT_SHOW = 0x8002
WINEVENT_OUTOFCONTEXT = 0x0000
WINEVENT_SKIPOWNPROCESS = 0x0002
OBJID_WINDOW = 0
DEBUG_LOG = os.path.join(tempfile.gettempdir(), "agy-usage-hide.log")

_STATS = {"hid": 0, "skipped_foreground": 0}
_STATS_LOCK = threading.Lock()


def _dbg(msg):
    try:
        with open(DEBUG_LOG, "a", encoding="utf-8") as f:
            f.write("%s %s\n" % (time.strftime("%H:%M:%S"), msg))
    except Exception:  # noqa: BLE001
        pass


def _window_pid(hwnd):
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    return int(pid.value or 0)


def _window_title(hwnd):
    buf = ctypes.create_unicode_buffer(512)
    user32.GetWindowTextW(hwnd, buf, 512)
    return buf.value or ""


def _exe_name(pid):
    if not pid:
        return ""
    handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
    if not handle:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(1024)
        size = wintypes.DWORD(1024)
        if kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
            return os.path.basename(buf.value).lower()
        return ""
    except Exception:  # noqa: BLE001
        return ""
    finally:
        try:
            kernel32.CloseHandle(handle)
        except Exception:  # noqa: BLE001
            pass


def _is_agy_window(hwnd):
    title = _window_title(hwnd).lower()
    if "agy.exe" in title:
        return True
    return _exe_name(_window_pid(hwnd)) == "agy.exe"


def _hide_one(hwnd):
    """把单个 agy 控制台窗口藏掉。

    2026-12-13 复盘：曾经加过「目标若是前台就跳过」的焦点保护，结果反而让黑框
    完整留了 0.12s（00:42 / 03:30 / 03:51 三次都是 skipped_foreground）。agy 的
    子控制台在创建那一刻就会抢前台，我们来不及阻止；真正能让它最短存在、把焦点
    尽快还回去的做法就是立刻藏掉。所以这里不再做前台判断，也绝不调用
    SetForegroundWindow。
    """
    try:
        h = int(hwnd or 0)
        if not h:
            return
        user32.ShowWindow(h, SW_HIDE)
        with _STATS_LOCK:
            _STATS["hid"] += 1
        _dbg("hid hwnd=%s pid=%s foreground=%s title=%r" % (
            h, _window_pid(h), int(user32.GetForegroundWindow() or 0) == h, _window_title(h)))
    except Exception:  # noqa: BLE001
        pass


def _is_agy_console(hwnd):
    try:
        h = int(hwnd or 0)
        if not h or not user32.IsWindowVisible(h):
            return False
        cls = ctypes.create_unicode_buffer(64)
        user32.GetClassNameW(h, cls, 64)
        if cls.value != CONSOLE_CLASS:
            return False
        return _is_agy_window(h)
    except Exception:  # noqa: BLE001
        return False


def _sweep_once():
    """轮询兜底：扫一遍当前可见的 agy 控制台窗口。"""
    def _cb(hwnd, _lparam):
        if _is_agy_console(hwnd):
            _hide_one(hwnd)
        return True

    callback = EnumWindowsProc(_cb)
    user32.EnumWindows(callback, 0)


def _start_hook():
    """起一条带消息循环的线程装事件钩子；进程退出即随之消失。"""
    def _cb(hook, event, hwnd, id_object, id_child, id_thread, ms_event_time):
        try:
            if int(id_object) != OBJID_WINDOW or int(id_child) != 0:
                return
            if int(event) != EVENT_OBJECT_SHOW:
                return
            if _is_agy_console(hwnd):
                _hide_one(hwnd)
        except Exception:  # noqa: BLE001
            pass

    callback = WinEventProc(_cb)

    def _run():
        try:
            hook = user32.SetWinEventHook(
                EVENT_OBJECT_SHOW, EVENT_OBJECT_SHOW, 0, callback,
                0, 0, WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
            )
            _dbg("hook installed=%s" % bool(hook))
            msg = wintypes.MSG()
            while user32.GetMessageW(ctypes.byref(msg), 0, 0, 0) > 0:
                user32.TranslateMessage(ctypes.byref(msg))
                user32.DispatchMessageW(ctypes.byref(msg))
        except Exception as exc:  # noqa: BLE001
            _dbg("hook thread error %r" % (exc,))

    t = threading.Thread(target=_run, name="agy-console-hook", daemon=True)
    t.start()
    return t, callback


def main():
    if len(sys.argv) < 2:
        sys.stderr.write("usage: wx_agy_usage.py <agy.exe>\n")
        return 2
    agy = str(sys.argv[1] or "").strip()
    if not agy:
        sys.stderr.write("usage: wx_agy_usage.py <agy.exe>\n")
        return 2

    kwargs = {}
    if sys.platform == "win32":
        si = subprocess.STARTUPINFO()
        si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        si.wShowWindow = SW_HIDE
        kwargs["startupinfo"] = si
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NEW_CONSOLE", 0x00000010)

    _dbg("start agy=%s" % agy)
    hook_thread = None
    hook_callback = None
    if sys.platform == "win32":
        hook_thread, hook_callback = _start_hook()

    try:
        proc = subprocess.Popen(
            [agy, "usage"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            **kwargs
        )
    except Exception as exc:  # noqa: BLE001
        _dbg("spawn failed %r" % (exc,))
        sys.stderr.write("agy usage 启动失败：%r\n" % (exc,))
        return 1

    try:
        while proc.poll() is None:
            if sys.platform == "win32":
                _sweep_once()
            time.sleep(0.02)
    except Exception as exc:  # noqa: BLE001
        _dbg("watch loop error %r" % (exc,))
    finally:
        if sys.platform == "win32":
            _sweep_once()

    out, err = proc.communicate(timeout=60)
    with _STATS_LOCK:
        hid = _STATS["hid"]
        skipped = _STATS["skipped_foreground"]
    _dbg("done rc=%s hid=%d skipped_foreground=%d" % (proc.returncode, hid, skipped))
    if hid:
        err = (err or b"") + (
            "[agy-usage] hid %d console window(s)\n" % hid
        ).encode("utf-8")
    if out:
        sys.stdout.buffer.write(out)
        sys.stdout.buffer.flush()
    if err:
        sys.stderr.buffer.write(err)
        sys.stderr.buffer.flush()
    return int(proc.returncode or 0)


if __name__ == "__main__":
    sys.exit(main())
