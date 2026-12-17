"""以「隐藏的新控制台 + WinEvent 钩子兜底」常驻包装 `agy acp --stdio`。

背景（沿用 wx_agy_usage.py 的实测结论）：
1. Node 的 spawn(windowsHide: true) 在 Windows 上等价于 CREATE_NO_WINDOW；agy
   自己没有控制台时，内部的 `--bg-updater` 子进程会新建一个**可见**控制台，
   表现为屏幕左上角闪一个四分之一屏的黑框。
2. 改用 CREATE_NEW_CONSOLE + SW_HIDE 后，agy 主进程有了隐藏控制台，但
   `--bg-updater` 仍可能自己开新控制台。
3. 因此这里再挂 SetWinEventHook(EVENT_OBJECT_SHOW)：只要是 ConsoleWindowClass
   且属于 agy.exe 的窗口，出现瞬间立刻 ShowWindow(SW_HIDE)。不做前台判断，也
   绝不调用 SetForegroundWindow。

与 wx_agy_usage.py 的关键区别：
- 这是**常驻全双工**包装：stdin / stdout / stderr 直接交给 Popen，Python 本身
  不读不写不缓存，ACP JSON-RPC 按行通信零延迟。
- 主循环前 5 秒每 50ms 兜底扫一次窗口，之后每 300ms 一次，降低常驻 CPU。
- 捕获 SIGTERM / SIGINT 以及父进程关闭，用 `taskkill /PID <pid> /T /F`
  彻底清理子进程树，绝不留孤儿 agy.exe。

用法：
    python wx_agy_hidden.py <agy.exe> [arg1 arg2 ...]

示例：
    python wx_agy_hidden.py C:\\path\\agy.exe acp --stdio --sandbox
"""

import ctypes
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time

IS_WIN = sys.platform == "win32"

SW_HIDE = 0
EVENT_OBJECT_SHOW = 0x8002
WINEVENT_OUTOFCONTEXT = 0x0000
WINEVENT_SKIPOWNPROCESS = 0x0002
OBJID_WINDOW = 0
CONSOLE_CLASS = "ConsoleWindowClass"
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
PROCESS_SYNCHRONIZE = 0x00100000
WAIT_OBJECT_0 = 0
INFINITE = 0xFFFFFFFF
CREATE_NO_WINDOW = 0x08000000
DEBUG_LOG = os.path.join(tempfile.gettempdir(), "agy-hidden.log")
DEBUG_LOG_MAX_BYTES = 512 * 1024

_STOP = threading.Event()
_KILL_LOCK = threading.Lock()
_DBG_LOCK = threading.Lock()
_HOOK_CALLBACKS = []
_STATS = {"hid": 0}
_STATS_LOCK = threading.Lock()
_PROC = None

if IS_WIN:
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
    # 64 位下 HANDLE/HWND/LPARAM 必须显式声明，默认 c_int 会截断高 32 位。
    user32.SetWinEventHook.restype = wintypes.HANDLE
    user32.SetWinEventHook.argtypes = [
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.HMODULE,
        WinEventProc,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.DWORD,
    ]
    user32.GetWindowThreadProcessId.restype = wintypes.DWORD
    user32.GetWindowThreadProcessId.argtypes = [
        wintypes.HWND,
        ctypes.POINTER(wintypes.DWORD),
    ]
    user32.GetWindowTextW.restype = ctypes.c_int
    user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetClassNameW.restype = ctypes.c_int
    user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.ShowWindow.restype = wintypes.BOOL
    user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.IsWindowVisible.restype = wintypes.BOOL
    user32.IsWindowVisible.argtypes = [wintypes.HWND]
    user32.EnumWindows.restype = wintypes.BOOL
    user32.EnumWindows.argtypes = [EnumWindowsProc, wintypes.LPARAM]
    user32.GetMessageW.restype = wintypes.BOOL
    user32.GetMessageW.argtypes = [
        ctypes.POINTER(wintypes.MSG),
        wintypes.HWND,
        wintypes.UINT,
        wintypes.UINT,
    ]
    user32.TranslateMessage.restype = wintypes.BOOL
    user32.TranslateMessage.argtypes = [ctypes.POINTER(wintypes.MSG)]
    user32.DispatchMessageW.restype = wintypes.LPARAM
    user32.DispatchMessageW.argtypes = [ctypes.POINTER(wintypes.MSG)]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
    kernel32.QueryFullProcessImageNameW.argtypes = [
        wintypes.HANDLE,
        wintypes.DWORD,
        wintypes.LPWSTR,
        ctypes.POINTER(wintypes.DWORD),
    ]
    kernel32.CloseHandle.restype = wintypes.BOOL
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.WaitForSingleObject.restype = wintypes.DWORD
    kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
else:  # pragma: no cover - 仅 Windows 使用隐窗逻辑
    user32 = None
    kernel32 = None
    wintypes = None
    EnumWindowsProc = None
    WinEventProc = None


def _dbg(msg):
    """调试信息只落临时文件，绝不污染 ACP 的 stdout / stderr。"""
    try:
        line = "%s %s\n" % (time.strftime("%H:%M:%S"), msg)
        with _DBG_LOCK:
            try:
                if os.path.isfile(DEBUG_LOG) and os.path.getsize(DEBUG_LOG) >= DEBUG_LOG_MAX_BYTES:
                    # 常驻进程日志自限大小：直接原地截断，避免改名与正在写的句柄冲突。
                    with open(DEBUG_LOG, "w", encoding="utf-8"):
                        pass
            except OSError:
                pass
            with open(DEBUG_LOG, "a", encoding="utf-8") as f:
                f.write(line)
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
    """立即隐藏一个 agy 控制台窗口，绝不做前台跳过判断。"""
    try:
        h = int(hwnd or 0)
        if not h:
            return
        user32.ShowWindow(h, SW_HIDE)
        with _STATS_LOCK:
            _STATS["hid"] += 1
        _dbg("hid hwnd=%s pid=%s title=%r" % (h, _window_pid(h), _window_title(h)))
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
    if not IS_WIN:
        return

    def _cb(hwnd, _lparam):
        if _is_agy_console(hwnd):
            _hide_one(hwnd)
        return True

    callback = EnumWindowsProc(_cb)
    try:
        user32.EnumWindows(callback, 0)
    except Exception as exc:  # noqa: BLE001
        _dbg("sweep error %r" % (exc,))


def _start_hook():
    """起一条带消息循环的线程装事件钩子；进程退出即随之消失。"""
    if not IS_WIN:
        return None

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
    _HOOK_CALLBACKS.append(callback)

    def _run():
        try:
            hook = user32.SetWinEventHook(
                EVENT_OBJECT_SHOW,
                EVENT_OBJECT_SHOW,
                0,
                callback,
                0,
                0,
                WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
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
    return t


def _kill_tree(proc):
    """彻底清理子进程树（Windows taskkill /T /F；其他平台 SIGTERM→SIGKILL）。"""
    if proc is None:
        return
    with _KILL_LOCK:
        try:
            if proc.poll() is not None:
                return
        except Exception:  # noqa: BLE001
            return

        pid = getattr(proc, "pid", 0)
        if IS_WIN and pid:
            try:
                subprocess.run(
                    ["taskkill", "/PID", str(pid), "/T", "/F"],
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=5,
                    creationflags=CREATE_NO_WINDOW,
                )
            except Exception as exc:  # noqa: BLE001
                _dbg("taskkill failed pid=%s err=%r" % (pid, exc))
        else:
            try:
                proc.terminate()
            except Exception:  # noqa: BLE001
                pass
            try:
                proc.wait(timeout=2)
                return
            except Exception:  # noqa: BLE001
                pass

        try:
            proc.wait(timeout=3)
            return
        except Exception:  # noqa: BLE001
            pass
        try:
            proc.kill()
        except Exception:  # noqa: BLE001
            pass
        try:
            proc.wait(timeout=2)
        except Exception:  # noqa: BLE001
            pass


def _watch_parent(proc):
    """父进程（Node）退出后清理 agy 进程树，避免留下孤儿常驻进程。"""
    if not IS_WIN:
        while proc.poll() is None:
            try:
                if os.getppid() == 1:
                    _kill_tree(proc)
                    os._exit(0)
            except Exception:  # noqa: BLE001
                pass
            time.sleep(1)
        return

    parent_pid = os.getppid()
    if not parent_pid:
        return
    handle = kernel32.OpenProcess(PROCESS_SYNCHRONIZE, False, int(parent_pid))
    if not handle:
        _dbg("parent handle open failed pid=%s" % parent_pid)
        return
    try:
        kernel32.WaitForSingleObject(handle, INFINITE)
        _dbg("parent exited pid=%s, killing child tree" % parent_pid)
        _kill_tree(proc)
    except Exception as exc:  # noqa: BLE001
        _dbg("parent watch error %r" % (exc,))
    finally:
        try:
            kernel32.CloseHandle(handle)
        except Exception:  # noqa: BLE001
            pass
        os._exit(0)


def _install_signal_handlers():
    def _on_signal(_signum, _frame):
        _STOP.set()

    for name in ("SIGTERM", "SIGINT", "SIGBREAK"):
        sig = getattr(signal, name, None)
        if sig is None:
            continue
        try:
            signal.signal(sig, _on_signal)
        except Exception:  # noqa: BLE001
            pass


def main(argv):
    global _PROC

    if len(argv) < 2:
        sys.stderr.write("usage: wx_agy_hidden.py <agy.exe> [arg1 arg2 ...]\n")
        return 2
    agy = str(argv[1] or "").strip()
    if not agy:
        sys.stderr.write("usage: wx_agy_hidden.py <agy.exe> [arg1 arg2 ...]\n")
        return 2
    child_args = [str(x) for x in argv[2:]]

    kwargs = {}
    if IS_WIN:
        si = subprocess.STARTUPINFO()
        si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        si.wShowWindow = SW_HIDE
        kwargs["startupinfo"] = si
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NEW_CONSOLE", 0x00000010)

    if IS_WIN:
        _start_hook()
    _install_signal_handlers()

    _dbg("start agy=%s args=%r" % (agy, child_args))
    try:
        # 关键：直接透传父进程的三根管道，Python 不读不写不缓存。
        proc = subprocess.Popen(
            [agy] + child_args,
            stdin=sys.stdin.buffer,
            stdout=sys.stdout.buffer,
            stderr=sys.stderr.buffer,
            bufsize=0,
            **kwargs
        )
    except Exception as exc:  # noqa: BLE001
        _dbg("spawn failed %r" % (exc,))
        sys.stderr.write("agy 启动失败：%r\n" % (exc,))
        return 1

    _PROC = proc
    if IS_WIN:
        threading.Thread(
            target=_watch_parent,
            args=(proc,),
            name="agy-parent-watch",
            daemon=True,
        ).start()

    started = time.monotonic()
    try:
        while True:
            if proc.poll() is not None:
                break
            if _STOP.is_set():
                break

            elapsed = time.monotonic() - started
            if IS_WIN:
                _sweep_once()
                time.sleep(0.05 if elapsed < 5.0 else 0.3)
            else:
                time.sleep(0.2)
    except Exception as exc:  # noqa: BLE001
        _dbg("watch loop error %r" % (exc,))
    finally:
        if proc.poll() is None:
            _kill_tree(proc)
        if IS_WIN:
            _sweep_once()

    rc = proc.poll()
    with _STATS_LOCK:
        hid = _STATS["hid"]
    _dbg("done rc=%r hid=%d" % (rc, hid))
    if rc is None:
        return 1
    try:
        return int(rc)
    except Exception:  # noqa: BLE001
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
