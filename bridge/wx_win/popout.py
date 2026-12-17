# -*- coding: utf-8 -*-
"""微信窗口层：独立聊天子窗枚举 / 定位 / 弹出会话菜单与批量补弹。

所有 Win32 / UIA / psutil 调用均保持函数内懒加载，顶层不导入系统 GUI 依赖。
"""

from __future__ import annotations

import time
import threading

from wx_batch import match_popout_window

from .process_main import (
    DWMWA_CLOAKED, GCS_COMPSTR, GUI_INCOMPOSITION, IMC_GETOPENSTATUS,
    SMTO_ABORTIFHUNG, SW_SHOWMINNOACTIVE, WECHAT_MAIN_TITLES, WECHAT_PROCESS_NAMES, WM_IME_CONTROL,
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
    is_main_window_ready_for_uia, is_window_responsive, restore_window,
    should_skip_tray_main_prewarm, sink_window, snapshot_window,
    strong_foreground, watch_minimized, wechat_is_foreground, wechat_pids,
    wait_main_window_ready_for_uia, window_belongs_to_wechat,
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


_POPOUT_PROTO_LOCK = threading.Lock()
_POPOUT_PROTO_READY = set()


def _ensure_popout_user32_protos(user32):
    """为 popout 直接使用的 user32 API 一次性声明完整原型。"""
    key = id(user32)
    if key in _POPOUT_PROTO_READY:
        return user32
    with _POPOUT_PROTO_LOCK:
        if key in _POPOUT_PROTO_READY:
            return user32
        try:
            import ctypes
            import ctypes.wintypes as wt

            def _set(name, argtypes=None, restype=None):
                try:
                    fn = getattr(user32, name)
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

            _set("GetForegroundWindow", [], wt.HWND)
            _set("SetCursorPos", [wt.INT, wt.INT], wt.BOOL)
            _set(
                "mouse_event",
                [wt.DWORD, wt.DWORD, wt.DWORD, wt.DWORD, ctypes.c_size_t],
                None,
            )
            _set(
                "GetLastInputInfo",
                [ctypes.c_void_p], wt.BOOL,
            )
        except Exception:
            pass
        _POPOUT_PROTO_READY.add(key)
    return user32


def _popout_user32(ctypes_mod=None):
    """真实环境走带原型的 _priv_user32；单测假 ctypes 走其 windll.user32。"""
    try:
        if ctypes_mod is None:
            import ctypes as ctypes_mod
        if getattr(ctypes_mod, "WinDLL", None) is not None:
            return _ensure_popout_user32_protos(_priv_user32())
        windll = getattr(ctypes_mod, "windll", None)
        u32 = getattr(windll, "user32", None) if windll is not None else None
        if u32 is not None:
            return u32
    except Exception:
        pass
    try:
        return _ensure_popout_user32_protos(_priv_user32())
    except Exception:
        return None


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

    init_cls = getattr(auto, "UIAutomationInitializerInThread", None)
    try:
        if init_cls is not None:
            with init_cls():
                win32gui.EnumWindows(_cb, None)
        else:
            win32gui.EnumWindows(_cb, None)
    except Exception:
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

        u32 = _popout_user32(ctypes)
        if u32 is None:
            return False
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


def _last_input_tick():
    """读取 Win32 LASTINPUTINFO.dwTime；失败返回 None。"""
    try:
        import ctypes
        import ctypes.wintypes as wt

        class _LASTINPUTINFO(ctypes.Structure):
            _fields_ = [("cbSize", wt.UINT), ("dwTime", wt.DWORD)]

        info = _LASTINPUTINFO()
        info.cbSize = ctypes.sizeof(_LASTINPUTINFO)
        u32 = _popout_user32(ctypes)
        if u32 is not None and u32.GetLastInputInfo(ctypes.byref(info)):
            return int(info.dwTime)
    except Exception:
        pass
    return None


def _capture_input_baseline(sleep=time.sleep):
    """在脚本自身鼠标操作与光标归位完毕后采样基线，避免误把脚本点击当用户操作。"""
    try:
        sleep(0.03)
    except Exception:
        pass
    return {
        "tick": _last_input_tick(),
        "cursor": remember_cursor(),
    }


def _detect_user_resumed(baseline, snap_fg, *, cfg=None, log=None,
                         locked_fn=None, fullscreen_fn=None, ime_fn=None):
    """检测多子窗循环间隙用户是否已回来操作电脑；返回 (resumed: bool, kind: str)。"""
    cfg = cfg if isinstance(cfg, dict) else {}
    lock_check = locked_fn or is_desktop_locked
    try:
        if lock_check(log):
            return True, "locked"
    except Exception:
        pass
    if cfg.get("全屏护航", True):
        fs_check = fullscreen_fn or detect_fullscreen_app
        try:
            is_fs, _ = fs_check(log)
            if is_fs:
                return True, "fullscreen"
        except Exception:
            pass
    ime_check = ime_fn or detect_ime_active
    try:
        ime_on, _ = ime_check(log)
        if ime_on:
            return True, "ime"
    except Exception:
        pass

    base_tick = (baseline or {}).get("tick")
    cur_tick = _last_input_tick()
    if base_tick is not None and cur_tick is not None and cur_tick != base_tick:
        return True, "input_event"

    base_cur = (baseline or {}).get("cursor")
    cur_pos = remember_cursor()
    if base_cur and cur_pos:
        if abs(cur_pos[0] - base_cur[0]) + abs(cur_pos[1] - base_cur[1]) > 12:
            return True, "cursor_moved"

    try:
        import ctypes
        u32 = _popout_user32(ctypes)
        cur_fg = int(u32.GetForegroundWindow() or 0) if u32 is not None else 0
        if cur_fg and cur_fg != int(snap_fg or 0) and not window_belongs_to_wechat(cur_fg):
            return True, "foreground_switched"
    except Exception:
        pass
    return False, ""


def _restore_main_window_after_popout(snap, cfg=None, log=None, *, user_interrupted=False):
    """批量弹完独立子窗后无痕还原主窗：先温和还焦点，再按原态隐藏/最小化。"""
    log = log or _noop
    if not snap:
        return
    try:
        import ctypes
        import win32gui

        hwnd = snap.get("hwnd")
        if not hwnd:
            return
        # 若用户中途主动切回微信主窗看消息，绝不强行把它藏回去
        if user_interrupted:
            try:
                u32 = _popout_user32(ctypes)
                cur_fg = int(u32.GetForegroundWindow() or 0) if u32 is not None else 0
                if cur_fg == int(hwnd):
                    log("ℹ 检测到用户已切回微信主窗，保留主窗可见不强制收起")
                    return
            except Exception:
                pass

        fg_target = snap.get("foreground")
        if (not snap.get("visible", True)) or snap.get("iconic"):
            try:
                sink_window(hwnd, log)
            except Exception:
                pass
            if fg_target and not window_belongs_to_wechat(fg_target):
                restore_foreground_safely(fg_target, log)
            try:
                if not snap.get("visible", True):
                    win32gui.ShowWindow(hwnd, 0)                  # SW_HIDE 收回托盘
                else:
                    win32gui.ShowWindow(hwnd, SW_SHOWMINNOACTIVE) # 7: 无激活最小化
            except Exception:
                pass
            if fg_target and not window_belongs_to_wechat(fg_target):
                restore_foreground_safely(fg_target, log)
            else:
                _snapshot_restore_foreground(snap)
            return

        restore_window(snap, cfg=cfg, log=log)
    except Exception as exc:
        log("自动弹子窗后还原主窗失败（不影响子窗）：", repr(exc))


def popout_chat_window(chat, *, chat_id="", aliases=None, gui=None, uia=None,
                       log=None, timeout=6.0, sleep=time.sleep, enum_fn=None,
                       ready_fn=None):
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
    pre_hwnd = int(find_main_window(log) or 0)
    if pre_hwnd and ready_fn is not None:
        if not ready_fn(pre_hwnd):
            log("⚠ 自动弹子窗：主窗尚未进入健康就绪态，中止对「%s」的 UIA 访问" % (target_chat or target_id))
            return {"ok": False, "chat": target_chat or target_id, "reason": "main_window_not_ready"}
    elif pre_hwnd and not is_main_window_ready_for_uia(pre_hwnd):
        log("⚠ 自动弹子窗：主窗未可见或无响应，中止对「%s」的 UIA 访问" % (target_chat or target_id))
        return {"ok": False, "chat": target_chat or target_id, "reason": "main_window_not_ready"}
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
        # 抢前台后会话列表可能滚动/布局漂移：物理右键前重新读行矩形，确认原落点仍在行内
        after_rect = _rect_from_ctrl(cell)
        if not after_rect:
            return {"ok": False, "chat": target_chat or target_id, "reason": "invalid_row_rect"}
        if not (after_rect[0] <= pt[0] <= after_rect[2]
                and after_rect[1] <= pt[1] <= after_rect[3]):
            log("⚠ 自动弹子窗：抢前台后会话行矩形漂移，放弃右键（%s）" % (target_chat or target_id))
            return {"ok": False, "chat": target_chat or target_id, "reason": "row_rect_drifted"}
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
            if newly:
                # 新出现但未通过标题/别名/UIA 标题栏核验的子窗绝不盲认，
                # 继续轮询等待权威字段补齐或匹配命中。
                log("⚠ 自动弹子窗：发现未核验的新子窗（%r），继续等待身份确认（%s）" % (
                    [int(w.get("hwnd") or 0) for w in newly],
                    target_chat or target_id))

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
    gui_factory=None,
    uia_factory=None,
    log=None,
    check_idle=True,
    idle_max_wait_sec=12.0,
    strict_idle_ms=None,
    park=True,
    blocked_fn=None,
    sleep=time.sleep,
    enum_fn=None,
    locked_fn=None,
    fullscreen_fn=None,
    idle_wait_fn=None,
    popout_one_fn=None,
    park_one_fn=None,
    park_all_fn=None,
    snapshot_fn=None,
    restore_fn=None,
    reveal_fn=None,
    find_main_fn=None,
    ready_fn=None,
    responsive_fn=None,
    user_resumed_fn=None,
    verify_reveal=True,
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
        lock_check = locked_fn or is_desktop_locked
        try:
            if lock_check(log):
                return {
                    "ok": False, "defer": True, "defer_kind": "locked",
                    "说": "桌面当前已锁屏，延后自动弹出子窗",
                    "opened": [], "already": plan["already"], "failed": [], "blocked": plan["blocked"],
                }
        except Exception:
            pass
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
            if strict_idle_ms is not None:
                threshold = max(threshold, int(strict_idle_ms))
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
    user_interrupted = False
    defer_kind = ""
    defer_msg = ""
    consecutive_fail = 0
    baseline = None

    try:
        main_hwnd = (snap or {}).get("hwnd") or find_main(log)
        need_reveal = bool(main_hwnd) and (
            (not (snap or {}).get("visible", True)) or bool((snap or {}).get("iconic"))
        )
        if need_reveal:
            # 1) 唤起前先探活（若已挂起绝不强拉）
            if verify_reveal:
                probe = responsive_fn or is_window_responsive
                if not probe(main_hwnd, timeout_ms=400):
                    defer_kind = "main_unresponsive"
                    defer_msg = "微信主窗当前无响应，延后自动弹出子窗以防僵死"
                    return {
                        "ok": False, "defer": True, "defer_kind": defer_kind, "说": defer_msg,
                        "opened": [], "already": plan["already"], "failed": [], "blocked": plan["blocked"],
                    }
            # 2) 安全唤起（对注入的自定义 reveal_fn 兼容两参调用）
            if reveal_fn is None and verify_reveal:
                revealed_ok = rev_fn(main_hwnd, log, verify_ready=True, responsive_fn=responsive_fn)
            else:
                revealed_ok = rev_fn(main_hwnd, log)
            # 3) 唤起后再次核验就绪态
            if verify_reveal:
                check_ready = ready_fn or (
                    lambda h: wait_main_window_ready_for_uia(
                        h, timeout=1.2, interval=0.2, sleep=sleep, responsive_fn=responsive_fn
                    )
                )
                if (revealed_ok is False) or (not check_ready(main_hwnd)):
                    defer_kind = "main_unready"
                    defer_msg = "微信主窗唤起后未进入可交互就绪态，已安全中止防僵死"
                    return {
                        "ok": False, "defer": True, "defer_kind": defer_kind, "说": defer_msg,
                        "opened": [], "already": plan["already"], "failed": [], "blocked": plan["blocked"],
                    }

        # 4) 主窗已安全就绪，再在 try...finally 保护内懒加载 gui / uia
        if gui is None and gui_factory is not None:
            gui = gui_factory()
        if uia is None and uia_factory is not None:
            uia = uia_factory()

        if check_idle:
            try:
                baseline = _capture_input_baseline(sleep=sleep)
            except Exception:
                baseline = None

        for idx, item in enumerate(plan["missing"]):
            if check_idle and idx == 0:
                # 首个目标在懒加载/唤起后、真正抢前台右键前也做一次复检：
                # 锁屏 / 全屏永远复检；用户活跃避让开启时再做活跃/IME 复检。
                recheck = (
                    user_resumed_fn
                    if cfg.get("用户活跃避让", True)
                    else None
                )
                if recheck is None:
                    if cfg.get("用户活跃避让", True):
                        recheck = lambda: _detect_user_resumed(
                            baseline, (snap or {}).get("foreground"),
                            cfg=cfg, log=log, locked_fn=locked_fn, fullscreen_fn=fullscreen_fn,
                        )
                    else:
                        def recheck():
                            try:
                                if (locked_fn or is_desktop_locked)(log):
                                    return True, "locked"
                            except Exception:
                                pass
                            if cfg.get("全屏护航", True):
                                try:
                                    is_fs, _ = (fullscreen_fn or detect_fullscreen_app)(log)
                                    if is_fs:
                                        return True, "fullscreen"
                                except Exception:
                                    pass
                            try:
                                ime_on, _ime_why = detect_ime_active(log)
                                if ime_on:
                                    return True, "ime"
                            except Exception:
                                pass
                            return False, ""
                if recheck is not None:
                    resumed, r_kind = recheck()
                    if resumed:
                        user_interrupted = True
                        defer_kind = "user_resumed"
                        defer_msg = "检测到主人恢复操作（%s），暂停自动弹子窗" % (r_kind or "activity")
                        log("⏸ " + defer_msg)
                        break
            elif idx > 0 and check_idle:
                resumed_check = user_resumed_fn or (
                    lambda: _detect_user_resumed(
                        baseline, (snap or {}).get("foreground"),
                        cfg=cfg, log=log, locked_fn=locked_fn, fullscreen_fn=fullscreen_fn,
                    )
                )
                resumed, r_kind = resumed_check()
                if resumed:
                    user_interrupted = True
                    defer_kind = "user_resumed"
                    defer_msg = "检测到主人恢复操作（%s），暂停剩余自动弹子窗" % (r_kind or "activity")
                    log("⏸ " + defer_msg)
                    break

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
                consecutive_fail = 0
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
                reason = str(res.get("reason") or "unknown")
                failed.append({
                    "chat": item["chat"],
                    "chat_id": item["chat_id"],
                    "reason": reason,
                })
                consecutive_fail += 1
                # 防僵死止损：主窗异常或连续失败 2 次立即收手
                if reason in ("main_window_not_ready", "main_window_unresponsive", "uia_unavailable") \
                        or consecutive_fail >= 2:
                    log("⚠ 自动弹子窗触发防僵死止损（reason=%s，连败=%d），提前结束本轮" % (
                        reason, consecutive_fail))
                    break

            restore_cursor(old_cursor)
            if check_idle:
                baseline = _capture_input_baseline(sleep=sleep)

        if park and opened and cfg.get("副屏常驻", True):
            try:
                do_park_all(cfg, log)
            except Exception:
                pass
    finally:
        try:
            if restore_fn is None:
                rest_fn(snap, cfg=cfg, log=log, user_interrupted=user_interrupted)
            else:
                rest_fn(snap, cfg=cfg, log=log)
        except Exception:
            pass
        restore_cursor(old_cursor)

    if user_interrupted:
        return {
            "ok": False,
            "skipped": False,
            "defer": True,
            "defer_kind": defer_kind or "user_resumed",
            "说": defer_msg or "用户恢复操作，延后补弹剩余子窗",
            "opened": opened,
            "already": plan["already"],
            "failed": failed,
            "blocked": plan["blocked"],
        }

    return {
        "ok": len(failed) == 0 or len(opened) > 0,
        "skipped": False,
        "opened": opened,
        "already": plan["already"],
        "failed": failed,
        "blocked": plan["blocked"],
        "defer": False,
    }
