"""在独立隐藏桌面（CreateDesktopW）内执行一次 `agy usage`，彻底消除弹窗与抢焦点。

背景与演进：
1. Node 的 spawn(windowsHide: true) 等价于 CREATE_NO_WINDOW —— agy 自己无控制台时，
   内部的 `--bg-updater` 子进程会新建可见控制台，在主屏闪黑框。
2. 改用 CREATE_NEW_CONSOLE + SW_HIDE 并挂 SetWinEventHook 见窗即藏后，黑框压缩到
   ~3ms，但 Windows 会在 SHOW 前 ~9ms 先切一次前台焦点，仍可能造成游戏/打字失焦。
3. 现在（彻底根治）：通过 CreateDesktopW 建立独立不可见桌面，并用 CreateProcessW
   的 STARTUPINFOW.lpDesktop 将 `agy usage` 及其全部派生子进程物理隔离到该桌面中；
   主桌面 0 闪窗、0 抢焦点。仅当 CreateDesktopW 失败时才优雅降级到隐窗+钩子兜底。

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

IS_WIN = sys.platform == "win32"

CONSOLE_CLASS = "ConsoleWindowClass"
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
SW_HIDE = 0
EVENT_OBJECT_SHOW = 0x8002
WINEVENT_OUTOFCONTEXT = 0x0000
WINEVENT_SKIPOWNPROCESS = 0x0002
OBJID_WINDOW = 0
CREATE_NEW_CONSOLE = 0x00000010
STARTF_USESHOWWINDOW = 0x00000001
STARTF_USESTDHANDLES = 0x00000100
GENERIC_ALL = 0x10000000
WAIT_TIMEOUT = 0x00000102
DEBUG_LOG = os.path.join(tempfile.gettempdir(), "agy-usage-hide.log")
DEBUG_LOG_MAX_BYTES = 512 * 1024

_STATS = {"hid": 0}
_STATS_LOCK = threading.Lock()
_DBG_LOCK = threading.Lock()

if IS_WIN:
    import msvcrt
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    class STARTUPINFOW(ctypes.Structure):
        _fields_ = [
            ("cb", wintypes.DWORD),
            ("lpReserved", wintypes.LPWSTR),
            ("lpDesktop", wintypes.LPWSTR),
            ("lpTitle", wintypes.LPWSTR),
            ("dwX", wintypes.DWORD),
            ("dwY", wintypes.DWORD),
            ("dwXSize", wintypes.DWORD),
            ("dwYSize", wintypes.DWORD),
            ("dwXCountChars", wintypes.DWORD),
            ("dwYCountChars", wintypes.DWORD),
            ("dwFillAttribute", wintypes.DWORD),
            ("dwFlags", wintypes.DWORD),
            ("wShowWindow", wintypes.WORD),
            ("cbReserved2", wintypes.WORD),
            ("lpReserved2", ctypes.POINTER(ctypes.c_byte)),
            ("hStdInput", wintypes.HANDLE),
            ("hStdOutput", wintypes.HANDLE),
            ("hStdError", wintypes.HANDLE),
        ]

    class PROCESS_INFORMATION(ctypes.Structure):
        _fields_ = [
            ("hProcess", wintypes.HANDLE),
            ("hThread", wintypes.HANDLE),
            ("dwProcessId", wintypes.DWORD),
            ("dwThreadId", wintypes.DWORD),
        ]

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

    user32.CreateDesktopW.restype = wintypes.HANDLE
    user32.CreateDesktopW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.LPCWSTR,
        ctypes.c_void_p,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.c_void_p,
    ]
    user32.CloseDesktop.restype = wintypes.BOOL
    user32.CloseDesktop.argtypes = [wintypes.HANDLE]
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
    user32.GetForegroundWindow.restype = wintypes.HWND
    user32.GetForegroundWindow.argtypes = []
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
    kernel32.CreateProcessW.restype = wintypes.BOOL
    kernel32.CreateProcessW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.LPWSTR,
        ctypes.c_void_p,
        ctypes.c_void_p,
        wintypes.BOOL,
        wintypes.DWORD,
        ctypes.c_void_p,
        wintypes.LPCWSTR,
        ctypes.POINTER(STARTUPINFOW),
        ctypes.POINTER(PROCESS_INFORMATION),
    ]
    kernel32.WaitForSingleObject.restype = wintypes.DWORD
    kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel32.GetExitCodeProcess.restype = wintypes.BOOL
    kernel32.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
    kernel32.TerminateProcess.restype = wintypes.BOOL
    kernel32.TerminateProcess.argtypes = [wintypes.HANDLE, wintypes.UINT]
    kernel32.CloseHandle.restype = wintypes.BOOL
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
else:  # pragma: no cover - 仅 Windows 使用桌面/隐窗逻辑
    msvcrt = None
    wintypes = None
    user32 = None
    kernel32 = None
    STARTUPINFOW = None
    PROCESS_INFORMATION = None
    EnumWindowsProc = None
    WinEventProc = None


def _dbg(msg):
    try:
        line = "%s %s\n" % (time.strftime("%H:%M:%S"), msg)
        with _DBG_LOCK:
            try:
                if os.path.isfile(DEBUG_LOG) and os.path.getsize(DEBUG_LOG) >= DEBUG_LOG_MAX_BYTES:
                    with open(DEBUG_LOG, "w", encoding="utf-8"):
                        pass
            except OSError:
                pass
            with open(DEBUG_LOG, "a", encoding="utf-8") as f:
                f.write(line)
    except Exception:  # noqa: BLE001
        pass


def _drain_fd(fd, chunks):
    try:
        while True:
            data = os.read(fd, 8192)
            if not data:
                break
            chunks.append(data)
    except OSError:
        pass
    finally:
        try:
            os.close(fd)
        except OSError:
            pass


def _safe_close_fd(fd):
    if fd is not None:
        try:
            os.close(fd)
        except OSError:
            pass


def _run_in_isolated_desktop(argv, timeout_ms=25000):
    """创建独立不可见桌面并在其中以 CreateProcessW 启动目标进程。

    返回 (rc, out_bytes, err_bytes, desk_name)；若创建桌面或进程失败则返回 None，由调用方回退。
    """
    desk_name = "dsh_agy_usage_%d" % os.getpid()
    hdesk = user32.CreateDesktopW(desk_name, None, None, 0, GENERIC_ALL, None)
    if not hdesk:
        _dbg("CreateDesktopW failed err=%s" % ctypes.get_last_error())
        return None

    out_r = out_w = err_r = err_w = nul_fd = None
    try:
        out_r, out_w = os.pipe()
        err_r, err_w = os.pipe()
        nul_fd = os.open(os.devnull, os.O_RDONLY)

        os.set_inheritable(out_r, False)
        os.set_inheritable(err_r, False)
        os.set_inheritable(out_w, True)
        os.set_inheritable(err_w, True)
        os.set_inheritable(nul_fd, True)

        si = STARTUPINFOW()
        si.cb = ctypes.sizeof(STARTUPINFOW)
        si.lpDesktop = desk_name
        si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW
        si.wShowWindow = SW_HIDE
        si.hStdInput = wintypes.HANDLE(msvcrt.get_osfhandle(nul_fd))
        si.hStdOutput = wintypes.HANDLE(msvcrt.get_osfhandle(out_w))
        si.hStdError = wintypes.HANDLE(msvcrt.get_osfhandle(err_w))

        pi = PROCESS_INFORMATION()
        cmd_line = subprocess.list2cmdline([str(x) for x in argv])
        ok = kernel32.CreateProcessW(
            None,
            ctypes.create_unicode_buffer(cmd_line),
            None,
            None,
            True,
            CREATE_NEW_CONSOLE,
            None,
            None,
            ctypes.byref(si),
            ctypes.byref(pi),
        )
        # 父进程必须先关掉写端，管道读取线程才能在子进程退出时收到 EOF
        _safe_close_fd(out_w); out_w = None
        _safe_close_fd(err_w); err_w = None
        _safe_close_fd(nul_fd); nul_fd = None

        if not ok:
            _dbg("CreateProcessW failed err=%s" % ctypes.get_last_error())
            _safe_close_fd(out_r); out_r = None
            _safe_close_fd(err_r); err_r = None
            return None

        out_chunks, err_chunks = [], []
        t_out = threading.Thread(target=_drain_fd, args=(out_r, out_chunks), daemon=True)
        t_err = threading.Thread(target=_drain_fd, args=(err_r, err_chunks), daemon=True)
        out_r = err_r = None
        t_out.start()
        t_err.start()

        timed_out = False
        try:
            wait_rc = kernel32.WaitForSingleObject(pi.hProcess, int(timeout_ms))
            if wait_rc == WAIT_TIMEOUT:
                timed_out = True
                kernel32.TerminateProcess(pi.hProcess, 1)
                kernel32.WaitForSingleObject(pi.hProcess, 2000)
                rc = 1
            else:
                code = wintypes.DWORD()
                kernel32.GetExitCodeProcess(pi.hProcess, ctypes.byref(code))
                rc = int(code.value)
        finally:
            kernel32.CloseHandle(pi.hThread)
            kernel32.CloseHandle(pi.hProcess)

        t_out.join(timeout=2.0)
        t_err.join(timeout=2.0)
        err_bytes = b"".join(err_chunks)
        if timed_out:
            err_bytes += b"agy usage isolated desktop wait timeout\n"
        return rc, b"".join(out_chunks), err_bytes, desk_name
    finally:
        _safe_close_fd(out_w)
        _safe_close_fd(err_w)
        _safe_close_fd(nul_fd)
        _safe_close_fd(out_r)
        _safe_close_fd(err_r)
        try:
            user32.CloseDesktop(hdesk)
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


def _is_agy_console(hwnd):
    try:
        h = int(hwnd or 0)
        if not h or not user32.IsWindowVisible(h):
            return False
        cls = ctypes.create_unicode_buffer(64)
        user32.GetClassNameW(h, cls, 64)
        if cls.value != CONSOLE_CLASS:
            return False
        title = _window_title(h).lower()
        return "agy.exe" in title or _exe_name(_window_pid(h)) == "agy.exe"
    except Exception:  # noqa: BLE001
        return False


def _hide_one(hwnd):
    try:
        h = int(hwnd or 0)
        if not h:
            return
        user32.ShowWindow(h, SW_HIDE)
        with _STATS_LOCK:
            _STATS["hid"] += 1
        _dbg("fallback hid hwnd=%s pid=%s" % (h, _window_pid(h)))
    except Exception:  # noqa: BLE001
        pass


def _sweep_once():
    def _cb(hwnd, _lparam):
        if _is_agy_console(hwnd):
            _hide_one(hwnd)
        return True

    user32.EnumWindows(EnumWindowsProc(_cb), 0)


def _start_hook():
    def _cb(hook, event, hwnd, id_object, id_child, id_thread, ms_event_time):
        try:
            if int(id_object) != OBJID_WINDOW or int(id_child) != 0:
                return
            if int(event) == EVENT_OBJECT_SHOW and _is_agy_console(hwnd):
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
            _dbg("fallback hook installed=%s" % bool(hook))
            msg = wintypes.MSG()
            while user32.GetMessageW(ctypes.byref(msg), 0, 0, 0) > 0:
                user32.TranslateMessage(ctypes.byref(msg))
                user32.DispatchMessageW(ctypes.byref(msg))
        except Exception as exc:  # noqa: BLE001
            _dbg("fallback hook error %r" % (exc,))

    t = threading.Thread(target=_run, name="agy-console-hook", daemon=True)
    t.start()
    return t, callback


def _run_fallback_hidden(argv):
    """CreateDesktopW 不可用时的兜底：隐藏新控制台 + WinEvent 钩子。"""
    with _STATS_LOCK:
        _STATS["hid"] = 0
    si = subprocess.STARTUPINFO()
    si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    si.wShowWindow = SW_HIDE
    _hook_thread, _hook_callback = _start_hook()
    try:
        proc = subprocess.Popen(
            argv,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            startupinfo=si,
            creationflags=CREATE_NEW_CONSOLE,
        )
    except Exception as exc:  # noqa: BLE001
        _dbg("fallback spawn failed %r" % (exc,))
        return 1, b"", ("agy usage 启动失败：%r\n" % (exc,)).encode("utf-8")

    try:
        while proc.poll() is None:
            _sweep_once()
            time.sleep(0.02)
    finally:
        _sweep_once()

    out, err = proc.communicate(timeout=60)
    with _STATS_LOCK:
        hid = _STATS["hid"]
    _dbg("fallback done rc=%s hid=%d" % (proc.returncode, hid))
    return int(proc.returncode or 0), out or b"", err or b""


def main(argv=None):
    args = sys.argv[1:] if argv is None else list(argv)
    if not args or not str(args[0] or "").strip():
        sys.stderr.write("usage: wx_agy_usage.py <agy.exe>\n")
        return 2
    agy = str(args[0]).strip()
    target_argv = [agy, "usage"]

    _dbg("start agy=%s" % agy)
    if IS_WIN:
        iso = _run_in_isolated_desktop(target_argv)
        if iso is not None:
            rc, out, err, desk_name = iso
            _dbg("done mode=isolated_desktop desktop=%s rc=%s out=%d" % (desk_name, rc, len(out)))
        else:
            _dbg("isolated_desktop unavailable, using fallback")
            rc, out, err = _run_fallback_hidden(target_argv)
    else:
        completed = subprocess.run(target_argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
        rc, out, err = int(completed.returncode or 0), completed.stdout or b"", completed.stderr or b""
        _dbg("done mode=posix rc=%s" % rc)

    if out:
        sys.stdout.buffer.write(out)
        sys.stdout.buffer.flush()
    if err:
        sys.stderr.buffer.write(err)
        sys.stderr.buffer.flush()
    return int(rc or 0)


if __name__ == "__main__":
    sys.exit(main())
