# -*- coding: utf-8 -*-
"""微信窗口层：独立子窗输入框读写 / 剪贴板 / 位图 / @ 提及 / 后台直发。

所有 Win32 / UIA / psutil 调用均保持函数内懒加载，顶层不导入系统 GUI 依赖。
"""

from __future__ import annotations

import os
import re
import threading
import time
from contextlib import nullcontext

from wx_batch import match_popout_window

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

from .monitors import (
    _get_normal_position, _monitor_dpi, _repair_offscreen_target, _show_no_activate,
    _update_normal_position, _window_dpi, compute_park_rect, ensure_window_visible_on_desktop,
    is_rect_on_virtual_display, is_virtual_display_monitor, list_active_monitors, normalize_popout_rect_for_dpi,
    park_popout_windows, park_window_to_monitor, pick_parking_monitor, pick_physical_monitor,
    rect_in_monitor, rect_within_virtual_desktop, sanitize_normal_position, should_park_window,
)

from .guards import (
    _ime_composition_length, _ime_rect_plausible, _win32api, _安全码点,
    classify_main_draft_gate, describe_draft_value, detect_fullscreen_app, detect_ime_active,
    draft_has_content, draft_has_content_ignoring_image, foreground_is_popout, forget_popout_residue,
    get_idle_ms, has_typing_activity, install_cursor_guard_click, is_desktop_locked,
    is_fullscreen_rect, is_ime_candidate_window, is_input_desktop_locked_state, popout_self_residue,
    remember_cursor, remember_popout_residue, restore_cursor, restrict_to_wechat_processes,
    should_defer_fastpath, should_defer_focus_action, wait_for_user_idle, wait_for_user_idle_strict,
)

from .popout import (
    _click_point_transparent_safe, _find_popout_menu_item_ctrl, _find_session_item_control, _find_session_list_control,
    _find_wechat_context_popups, _rect_from_ctrl, _restore_main_window_after_popout, compute_session_row_click_point,
    ensure_popout_windows, enum_popout_windows, find_popout_input, is_rect_visible_in_container,
    is_session_item_match, pick_popout_menu_item, plan_missing_popouts, popout_chat_window,
    popout_display_names,
)

def popout_has_draft(edit):
    """独立子窗输入框是否已有真实草稿；读不到值/placeholder/零宽字符均视为无。"""
    try:
        value = read_control_value(edit)
    except Exception:
        return False
    return draft_has_content(value)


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


_BG_USER32_PROTO_LOCK = threading.Lock()
_BG_USER32_PROTO_READY = set()
_CLIPBOARD_PROTO_LOCK = threading.Lock()
_CLIPBOARD_PROTO_READY = set()


def _ensure_bg_user32_protos(user32):
    """按句柄对象一次性声明后台消息/窗口 API 原型（防 64 位 HANDLE 被截断）。"""
    key = id(user32)
    if key in _BG_USER32_PROTO_READY:
        return user32
    with _BG_USER32_PROTO_LOCK:
        if key in _BG_USER32_PROTO_READY:
            return user32
        try:
            import ctypes as _ct
            from ctypes import wintypes as _wt

            user32.IsWindow.argtypes = [_wt.HWND]
            user32.IsWindow.restype = _wt.BOOL
            user32.IsWindowVisible.argtypes = [_wt.HWND]
            user32.IsWindowVisible.restype = _wt.BOOL
            user32.PostMessageW.argtypes = [
                _wt.HWND, _wt.UINT, _wt.WPARAM, _wt.LPARAM,
            ]
            user32.PostMessageW.restype = _wt.BOOL
            user32.ClientToScreen.argtypes = [_wt.HWND, _ct.POINTER(_wt.POINT)]
            user32.ClientToScreen.restype = _wt.BOOL
            user32.GetForegroundWindow.argtypes = []
            user32.GetForegroundWindow.restype = _wt.HWND
        except Exception:
            pass
        _BG_USER32_PROTO_READY.add(key)
    return user32


def _resolve_bg_user32(ctypes_mod):
    """真实 ctypes 走带原型的私有 user32；单测假 ctypes 直接返回其 windll.user32。"""
    if getattr(ctypes_mod, "WinDLL", None) is not None:
        return _ensure_bg_user32_protos(_priv_user32())
    return ctypes_mod.windll.user32


def _ensure_clipboard_protos(ctypes_mod, user32, kernel32):
    """锁内一次性声明剪贴板/全局内存 API 原型，避免反复无锁覆写函数对象。"""
    key = (id(user32), id(kernel32))
    if key in _CLIPBOARD_PROTO_READY:
        return
    with _CLIPBOARD_PROTO_LOCK:
        if key in _CLIPBOARD_PROTO_READY:
            return
        try:
            kernel32.GlobalAlloc.restype = ctypes_mod.c_void_p
            kernel32.GlobalAlloc.argtypes = [ctypes_mod.c_uint, ctypes_mod.c_size_t]
            kernel32.GlobalLock.restype = ctypes_mod.c_void_p
            kernel32.GlobalLock.argtypes = [ctypes_mod.c_void_p]
            kernel32.GlobalUnlock.argtypes = [ctypes_mod.c_void_p]
            kernel32.GlobalUnlock.restype = ctypes_mod.c_int
            kernel32.GlobalFree.restype = ctypes_mod.c_void_p
            kernel32.GlobalFree.argtypes = [ctypes_mod.c_void_p]
            user32.SetClipboardData.restype = ctypes_mod.c_void_p
            user32.SetClipboardData.argtypes = [ctypes_mod.c_uint, ctypes_mod.c_void_p]
            user32.OpenClipboard.argtypes = [ctypes_mod.c_void_p]
            user32.OpenClipboard.restype = ctypes_mod.c_int
            user32.EmptyClipboard.restype = ctypes_mod.c_int
            user32.CloseClipboard.restype = ctypes_mod.c_int
            user32.RegisterClipboardFormatW.restype = ctypes_mod.c_uint
            user32.RegisterClipboardFormatW.argtypes = [ctypes_mod.c_wchar_p]
        except Exception:
            pass
        _CLIPBOARD_PROTO_READY.add(key)


def post_enter_background(hwnd, edit=None):
    """尝试纯后台向独立子窗投递回车消息（PostMessageW），不抢前台、不设焦点。

    只做异步 PostMessage（绝不调 UIA Invoke/Select，避免微信 4.2 死锁）。
    返回 True 仅表示消息投递成功，调用方仍须以输入框清空 + 数据库落库为准。
    """
    try:
        import ctypes

        user32 = _resolve_bg_user32(ctypes)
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
    _ensure_clipboard_protos(ctypes, user32, kernel32)
    handle = None
    try:
        handle = kernel32.GlobalAlloc(0x0002 | 0x0040, len(dib))
        if not handle:
            log("⚠ GlobalAlloc 分配图片剪贴板内存失败")
            return False
        pointer = kernel32.GlobalLock(handle)
        if not pointer:
            kernel32.GlobalFree(handle)
            handle = None
            log("⚠ GlobalLock 锁定图片剪贴板内存失败")
            return False
        try:
            ctypes.memmove(pointer, dib, len(dib))
        finally:
            try:
                kernel32.GlobalUnlock(handle)
            except Exception:
                pass
    except Exception as exc:
        if handle:
            try:
                kernel32.GlobalFree(handle)
            except Exception:
                pass
        log("⚠ 图片剪贴板内存准备异常：", repr(exc))
        return False
    try:
        if not _open_clipboard_retry(user32):
            kernel32.GlobalFree(handle)
            log("⚠ 剪贴板打不开")
            return False
        try:
            user32.EmptyClipboard()
            if not user32.SetClipboardData(8, handle):
                kernel32.GlobalFree(handle)
                log("⚠ 写剪贴板失败")
                return False
            handle = None
        finally:
            user32.CloseClipboard()
    except Exception as exc:
        if handle:
            try:
                kernel32.GlobalFree(handle)
            except Exception:
                pass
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
    _ensure_clipboard_protos(ctypes, user32, kernel32)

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
            try:
                kernel32.GlobalUnlock(handle)
            except Exception:
                pass
        return handle

    cf_drop_effect = 0
    try:
        cf_drop_effect = int(user32.RegisterClipboardFormatW("Preferred DropEffect") or 0)
    except Exception:
        cf_drop_effect = 0

    h_drop = _alloc_global(hdrop_bytes)
    if not h_drop:
        log("⚠ CF_HDROP 分配剪贴板内存失败")
        return False
    h_eff = _alloc_global(effect_bytes) if cf_drop_effect else None
    if cf_drop_effect and not h_eff:
        kernel32.GlobalFree(h_drop)
        log("⚠ CF_HDROP 分配 Preferred DropEffect 剪贴板内存失败")
        return False
    try:
        if not _open_clipboard_retry(user32):
            kernel32.GlobalFree(h_drop)
            if h_eff:
                kernel32.GlobalFree(h_eff)
            log("⚠ CF_HDROP 剪贴板打不开")
            return False
        try:
            user32.EmptyClipboard()
            if not user32.SetClipboardData(15, h_drop):  # CF_HDROP = 15
                kernel32.GlobalFree(h_drop)
                if h_eff:
                    kernel32.GlobalFree(h_eff)
                log("⚠ 写 CF_HDROP 剪贴板失败")
                return False
            h_drop = None
            if h_eff:
                if not user32.SetClipboardData(cf_drop_effect, h_eff):
                    kernel32.GlobalFree(h_eff)
                    h_eff = None
                else:
                    h_eff = None
        finally:
            user32.CloseClipboard()
    except Exception as exc:
        if h_drop:
            try:
                kernel32.GlobalFree(h_drop)
            except Exception:
                pass
        if h_eff:
            try:
                kernel32.GlobalFree(h_eff)
            except Exception:
                pass
        log("⚠ CF_HDROP 剪贴板异常：", repr(exc))
        return False
    return True


def put_image_for_paste(path, log=None, allow_static_gif=False):
    """按图片类型自动选择最佳剪贴板通道：动画 GIF / 表情包 GIF 走 CF_HDROP，其余走 CF_DIB。"""
    log = log or _noop
    is_video = False
    try:
        from wx_media import is_video_path

        is_video = bool(is_video_path(path))
    except Exception:
        is_video = os.path.splitext(str(path or ""))[1].lower() in {
            ".mp4", ".mov", ".webm", ".mkv", ".m4v",
        }
    if is_video:
        # 微信 4.2 视频出站：把本地视频路径以 CF_HDROP 写入剪贴板粘贴发送，
        # 绝不落回 CF_DIB 位图通道。
        return put_file_hdrop(path, log=log)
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
                if (win32gui.IsWindowVisible(h)
                        and win32gui.GetClassName(h) == "Qt51514QWindowToolSaveBits"
                        and window_belongs_to_wechat(h)):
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

        u32 = _resolve_bg_user32(ctypes)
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

        u32 = _resolve_bg_user32(ctypes)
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
                               log=None, sleep=time.sleep,
                               cancel_check=None, foreground_fn=None):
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

    def _cancelled():
        if cancel_check is None:
            return False
        try:
            return bool(cancel_check())
        except Exception:
            return False

    def _took_over():
        try:
            fg_check = foreground_fn or foreground_is_popout
            return bool(fg_check(int(hwnd)))
        except Exception:
            return False

    def _post_utf16_units(target, s, delay=0.0):
        """按 UTF-16 code unit 投递 WM_CHAR，支持非 BMP（Emoji 代理对）。"""
        for ch in str(s or ""):
            try:
                units = ch.encode("utf-16-le")
            except Exception:
                continue
            for off in range(0, len(units), 2):
                unit = int.from_bytes(units[off:off + 2], "little")
                u32.PostMessageW(target, 0x0102, unit, 1)
            if delay:
                sleep(delay)

    def _utf16_units_count(s):
        try:
            return len(str(s or "").encode("utf-16-le")) // 2
        except Exception:
            return len(str(s or ""))

    try:
        import ctypes
        import ctypes.wintypes as wt

        u32 = _resolve_bg_user32(ctypes)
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

                _post_utf16_units(target_hwnd, query, delay=0.025)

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
                    for _ in range(_utf16_units_count(query) + 1):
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
            if _cancelled():
                log("ℹ 纯后台正文写入被取消，中止且不清空输入框（防误清用户草稿）")
                return False
            if _took_over():
                log("ℹ 用户已抢入前台，中止纯后台正文写入且不清空输入框（防误清用户草稿）")
                return False
            if ord(ch) < 0x20:
                continue
            _post_utf16_units(target_hwnd, ch)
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
                           keyboard_idle_ms_fn=None,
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
        / ``keyboard_idle_ms_fn() -> int``（非微信前台纯后台写入只用键盘 idle）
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
    def _call_segment_fn(fn, seg):
        try:
            return fn(seg, chat)
        except TypeError:
            return fn(seg)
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
        segment_sent = lambda _seg, _chat="": False
    if mark_sent is None:
        mark_sent = lambda _seg, _chat="": None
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
    skipped_images = []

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

            return int(_resolve_bg_user32(ctypes).GetForegroundWindow() or 0)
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
            if not previous_foreground:
                return
            current = _fg_now()
            # 只有当前前台仍属于微信时才用 AttachThreadInput 温和还焦点；主人已切去别的窗口绝不拽回
            if current and current != previous_foreground and window_belongs_to_wechat(current):
                _t0_restore = time.monotonic()
                try:
                    restore_foreground_safely(
                        previous_foreground, log=log, current_hwnd=current)
                finally:
                    # 还焦点本身也可能重置系统 idle（微信在 SetValue/PostMessage 时抢过前台），
                    # 记成一个自身操作窗口，供随后的写入门禁识别。
                    _record_self_window(_t0_restore, time.monotonic())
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
    # 本次调用内桥自身所有会重置系统 idle 的操作窗口 (t0, t1)，最多保留最近 16 条。
    # SetValue / post_enter / 还焦点 / SetFocus 之间会互相覆盖标量时刻，只留最新
    # 一个会漏掉较早的重置点；用窗口列表让门禁能同时识别多次自身动作。
    _local_self_windows = []

    def _record_self_window(t0, t1=None):
        try:
            t1 = time.monotonic() if t1 is None else float(t1)
            _local_self_windows.append((float(t0), t1))
            if len(_local_self_windows) > 16:
                del _local_self_windows[:-16]
            _local_self_action["at"] = t1
        except Exception:
            pass

    def _mark_local_action():
        _record_self_window(time.monotonic())

    def _self_window_ages():
        """把自身操作窗口换算成相对当前时刻的毫秒年龄 [(age_start, age_end)]。"""
        if not _local_self_windows:
            return None
        now = time.monotonic()
        return [
            (max(0.0, (now - t0) * 1000.0), max(0.0, (now - t1) * 1000.0))
            for (t0, t1) in _local_self_windows
        ]

    def _send_keys_local(edit_ctrl, keys, wait_time=0.05):
        """桥自己敲键，并在**按键完成后**记录时刻。

        时刻必须贴近按键本身：``should_defer_focus_action`` 用「idle 与按键
        时刻是否重合」来区分「自己按键造成的 idle 重置」和「主人随后的新
        输入」，提前记录会把这段误差算成主人活动。
        """
        _t0 = time.monotonic()
        edit_ctrl.SendKeys(keys, waitTime=wait_time)
        _record_self_window(_t0, time.monotonic())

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
            self_action_windows=_self_window_ages(),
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
        fg_is_wechat = False
        use_keyboard_idle = False
        if background and not fg_is_target:
            fg_is_wechat = _fg_wechat_now()
            use_keyboard_idle = not fg_is_wechat
        idle = _idle_now()
        threshold = max(_POPOUT_FG_IDLE_MS, float(typing_threshold or 0))
        if use_keyboard_idle:
            # 与 outbox 快通道外层门禁同口径：非微信前台只看键盘，默认 2500ms；
            # 鼠标移动不归零，前台是微信时仍保持原 4000ms 键鼠阈值。
            try:
                threshold = max(0.0, float(cfg.get("快通道非微信打字毫秒", 2500)))
            except (TypeError, ValueError):
                threshold = 2500.0
            if keyboard_idle_ms_fn is not None:
                try:
                    idle = int(keyboard_idle_ms_fn())
                except Exception:
                    idle = _idle_now()
        local_at = _local_self_action["at"]
        since_local_key = None
        if local_at is not None:
            since_local_key = max(
                0.0, (time.monotonic() - local_at) * 1000.0)
        defer, why2 = should_defer_focus_action(
            active, idle, fg_is_target,
            typing_threshold_ms=threshold,
            since_self_send_ms=_since_self_now(),
            self_send_grace_ms=_self_grace,
            since_local_key_ms=since_local_key,
            self_action_windows=_self_window_ages(),
        )
        if defer:
            if (background and not active and not fg_is_target
                    and _max_non_wechat_defer is not None
                    and _defer_elapsed >= _max_non_wechat_defer
                    and not fg_is_wechat):
                if _max_non_wechat_defer <= 0.0:
                    log("⚡ 独立子窗纯后台免避让直发（非微信前台无 IME｜idle=%sms）" % (idle,))
                else:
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
            # 严禁调 SW_SHOWNOACTIVATE 制造最小化僵尸态；走安全还原并沉底还焦点
            if not _focus_guard("恢复独立子窗"):
                return result
            _reveal_hidden_main_window(hwnd, log)
            sleep(0.35)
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
                    try:
                        at_ok = bool(write_mentions_fn(
                            hwnd, edit, seg_mentions, seg, log=log, sleep=sleep,
                            cancel_check=_cancelled,
                            foreground_fn=lambda h: fg_check(h),
                        ))
                    except TypeError:
                        at_ok = bool(write_mentions_fn(
                            hwnd, edit, seg_mentions, seg, log=log, sleep=sleep))
                except Exception as exc:
                    log("独立子窗纯后台真 @ 失败（降级普通发送）：%r" % (exc,))
                    at_ok = False
                if at_ok:
                    bg_at_sent = False
                    try:
                        _t0_enter = time.monotonic()
                        _enter_ok = post_enter_fn(hwnd, edit)
                        _t1_enter = time.monotonic()
                        if _enter_ok:
                            _record_self_window(_t0_enter, _t1_enter)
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
                    if already_sent(seg, 15) or _call_segment_fn(segment_sent, seg):
                        log("✨ 独立子窗纯后台真 @ 查库已确认（免降级双发）")
                        return True
                # 降级：先复检门禁（防耗时窗口内主人刚切回微信/拉起输入法），再保留提醒人名字走 ValuePattern
                if _cancelled():
                    return False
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
                    if _cancelled():
                        return False
                    _t0_set = time.monotonic()
                    try:
                        pattern.SetValue(seg)
                    finally:
                        _record_self_window(_t0_set, time.monotonic())
                    sleep(0.12)
                    # 注意：绝不在 post_enter_fn 回车前把焦点硬拽走；若微信刚才把
                    # 子窗拉到了前台，提前拽走焦点会导致随后的 PostMessageW(VK_RETURN)
                    # 被 Qt 当成换行符 '\n' 而不触发发送。统一在回车后立即归还焦点。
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
                    _t0_enter = time.monotonic()
                    _enter_ok = post_enter_fn(hwnd, edit)
                    _t1_enter = time.monotonic()
                    if _enter_ok:
                        _record_self_window(_t0_enter, _t1_enter)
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
                if _cancelled():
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
                if already_sent(seg, 60) or _call_segment_fn(segment_sent, seg):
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
                if _cancelled():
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
            if _cancelled():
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
                    if _cancelled():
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
                    if _cancelled():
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
            if _cancelled():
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
            segments = [s for s in split_text(text) if s]
            for idx, segment in enumerate(segments):
                if _cancelled():
                    return _cancel_result()
                if _call_segment_fn(segment_sent, segment) or already_sent(segment, 25):
                    log("独立子窗：这句刚发过，跳过：%s" % segment[:30])
                    _call_segment_fn(mark_sent, segment)
                    result["文字已发"] += 1
                    pending_mentions = []
                    if _cancelled():
                        if idx == len(segments) - 1:
                            text_completed = True
                        return _cancel_result()
                    continue
                if not _send_segment(segment, seg_mentions=pending_mentions):
                    if _cancelled():
                        return _cancel_result()
                    if not result.get("defer"):
                        result["说"] = "文字没发出去"
                    return result
                pending_mentions = []
                _call_segment_fn(mark_sent, segment)
                on_text_sent(segment)
                result["文字已发"] += 1
                if _cancelled():
                    if idx == len(segments) - 1:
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
                skipped_images.append(path)
                continue
            local, prepared = prepare_image(local)
            if not local:
                skipped_images.append(path)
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
                        _t0_focus = time.monotonic()
                        edit.SetFocus()
                    except Exception:
                        pass
                    else:
                        _record_self_window(_t0_focus, time.monotonic())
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
                        # 发图回车门禁未过：非抢焦点尝试清掉刚贴入的 U+FFFC 占位符，
                        # 避免残留污染后续后台输入；清不掉则留下明确提示。
                        cleaned = False
                        try:
                            cur_img_now = read_control_value(edit)
                            if (cur_img_now is not None
                                    and not draft_has_content_ignoring_image(cur_img_now)):
                                pattern = edit.GetValuePattern()
                                if pattern is not None:
                                    pattern.SetValue("")
                                    cleaned = True
                        except Exception:
                            cleaned = False
                        if not cleaned:
                            try:
                                cleaned = bool(clear_popout_input(
                                    edit, allow_keyboard=False))
                            except Exception:
                                cleaned = False
                        try:
                            after_clean = read_control_value(edit)
                            if after_clean is not None and not draft_has_content(after_clean):
                                cleaned = True
                        except Exception:
                            pass
                        if cleaned:
                            log("🧹 发图回车门禁未过，已非抢焦点清理贴图占位符")
                        else:
                            log("⚠ 发图回车门禁未过，输入框可能残留贴图占位符 U+FFFC，后续按残留处理")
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
        if text_completed:
            result["text_sent"] = True
        if skipped_images:
            result["partial"] = True
            result["skipped_images"] = list(skipped_images)
            result["skipped_images_count"] = len(skipped_images)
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
        # 泊车前实时采样 IME，绝不再用发送前的过期 ime_before；命中 defer 时不强行泊车。
        try:
            fg_hwnd_now = _fg_now()
        except Exception:
            fg_hwnd_now = 0
        ime_after, ime_after_reason = _ime_now()
        try:
            if not result.get("defer") and cfg.get("副屏常驻", True):
                if allow_focus_fallback:
                    # 发送前子窗本来不在前台，且当前没有 IME 组合：温和泊回虚拟屏 /
                    # 副屏并沉底；单屏环境由 park_window_to_monitor 内部退化为 sink。
                    if fg_before != hwnd and not ime_after:
                        park_window_to_monitor(
                            hwnd, cfg=cfg, is_main=False,
                            fg_hwnd=fg_hwnd_now, log=log)
                    else:
                        sink_window(hwnd, log)
                elif fg_before != hwnd and not ime_after:
                    # 纯后台快通道同样顺手把滞留在物理屏的非前台子窗无焦点挪去泊车屏
                    park_window_to_monitor(
                        hwnd, cfg=cfg, is_main=False,
                        fg_hwnd=fg_hwnd_now, log=log)
        except Exception:
            pass
        # 纯后台模式未碰过任何焦点，不做额外前台切换；否则兜底再还一次给主人原来的窗口
        if allow_focus_fallback:
            _restore_foreground_now()
        # 发送后遥测：纯后台快通道若把微信顶到前台，必须留下明确现场
        try:
            fg_after = _fg_now()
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
