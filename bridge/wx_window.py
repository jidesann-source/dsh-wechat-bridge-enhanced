# -*- coding: utf-8 -*-
"""微信桥窗口 / 鼠标 / 独立聊天子窗 / 沉底工具（兼容 Barrel 入口）。

实现已拆入 `wx_win` 子包：
  * `process_main`：进程 / 主窗定位 / 固定窗口 / 快照 / 沉底 / 还原
  * `monitors`：多显示器 / 虚拟屏 / DPI / 泊车
  * `guards`：输入法 / 打字活跃 / 草稿门禁 / 光标 / 全屏守卫
  * `popout`：独立聊天子窗枚举 / 会话菜单 / 批量补弹
  * `input_send`：输入框读写 / 剪贴板 / 位图 / @ 提及 / 后台直发

本文件只做重导出，保持原有 75 项 ``__all__`` 以及测试 / 主程序依赖的
内部符号完全兼容；并对测试里常见的 monkeypatch 赋值做子模块同步转发。
顶层不导入任何 Win32 / UIA / psutil / PIL 依赖。
"""

from __future__ import annotations

import sys
import time
import types

from wx_batch import match_popout_window

from wx_win import process_main as _process_main
from wx_win import monitors as _monitors
from wx_win import guards as _guards
from wx_win import popout as _popout
from wx_win import input_send as _input_send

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
    "enable_per_monitor_dpi_awareness",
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
    "get_keyboard_idle_ms",
    "start_keyboard_activity_monitor",
    "stop_keyboard_activity_monitor",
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

from wx_win.process_main import (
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
    window_belongs_to_wechat, is_window_responsive, is_main_window_ready_for_uia,
    wait_main_window_ready_for_uia, resolve_hidden_main_popout_policy,
)

from wx_win.monitors import (
    _get_normal_position, _monitor_dpi, _repair_offscreen_target, _show_no_activate,
    _update_normal_position, _window_dpi, compute_park_rect, enable_per_monitor_dpi_awareness,
    ensure_window_visible_on_desktop,
    is_rect_on_virtual_display, is_virtual_display_monitor, list_active_monitors, normalize_popout_rect_for_dpi,
    park_popout_windows, park_window_to_monitor, pick_parking_monitor, pick_physical_monitor,
    rect_in_monitor, rect_within_virtual_desktop, sanitize_normal_position, should_park_window,
)

from wx_win.guards import (
    _ime_composition_length, _ime_rect_plausible, _win32api, _安全码点,
    classify_main_draft_gate, describe_draft_value, detect_fullscreen_app, detect_ime_active,
    draft_has_content, draft_has_content_ignoring_image, foreground_is_popout, forget_popout_residue,
    get_idle_ms, get_keyboard_idle_ms, has_typing_activity, install_cursor_guard_click, is_desktop_locked,
    is_fullscreen_rect, is_ime_candidate_window, is_input_desktop_locked_state, popout_self_residue,
    remember_cursor, remember_popout_residue, restore_cursor, restrict_to_wechat_processes,
    should_defer_fastpath, should_defer_focus_action, start_keyboard_activity_monitor,
    stop_keyboard_activity_monitor, wait_for_user_idle, wait_for_user_idle_strict,
)

from wx_win.popout import (
    _click_point_transparent_safe, _find_popout_menu_item_ctrl, _find_session_item_control, _find_session_list_control,
    _find_wechat_context_popups, _rect_from_ctrl, _restore_main_window_after_popout, compute_session_row_click_point,
    ensure_popout_windows, enum_popout_windows, find_popout_input, is_rect_visible_in_container,
    is_session_item_match, pick_popout_menu_item, plan_missing_popouts, popout_chat_window,
    popout_display_names,
)

from wx_win.input_send import (
    _bg_clear_edit_box, _close_at_popups_safely, _default_clipboard_guard, _default_localize_image,
    _default_prepare_image, _find_at_popup_hwnds, _norm_mention_candidates, _open_clipboard_retry,
    _read_at_popup_items, clear_popout_input, compose_mentions_fallback_text, pick_mention_candidate_index,
    popout_has_draft, post_enter_background, put_file_hdrop, put_image_dib,
    put_image_for_paste, read_control_value, send_via_popout_window, set_clipboard_text,
    write_mentions_and_text_bg,
)


_WX_SUBMODULES = (_process_main, _monitors, _guards, _popout, _input_send)
_WX_SHARED_HISTORY = {}


class _WxWindowCompatModule(types.ModuleType):
    """兼容旧单文件模块的 monkeypatch：只同步到原本已有该符号的 wx_win 子模块，并可按历史恢复。"""

    def __setattr__(self, name, value):
        if name.startswith("__") or not getattr(self, "_wx_forward_enabled", False):
            types.ModuleType.__setattr__(self, name, value)
            return
        targets = []
        for sub in _WX_SUBMODULES:
            try:
                if name in vars(sub):
                    targets.append(sub)
            except Exception:
                pass
        if targets:
            _prev = {id(sub): vars(sub)[name] for sub in targets}
            _WX_SHARED_HISTORY.setdefault(name, []).append(_prev)
            types.ModuleType.__setattr__(self, name, value)
            for sub in targets:
                try:
                    types.ModuleType.__setattr__(sub, name, value)
                except Exception:
                    pass
            return
        types.ModuleType.__setattr__(self, name, value)

    def __delattr__(self, name):
        _had_local = name in vars(self)
        if _had_local:
            types.ModuleType.__delattr__(self, name)
        _hist = _WX_SHARED_HISTORY.get(name)
        if _hist:
            _prev = _hist.pop()
            for sub in _WX_SUBMODULES:
                try:
                    if id(sub) in _prev:
                        types.ModuleType.__setattr__(sub, name, _prev[id(sub)])
                except Exception:
                    pass
            return
        if _had_local:
            return
        raise AttributeError(name)


_self = sys.modules[__name__]
_self.__class__ = _WxWindowCompatModule
types.ModuleType.__setattr__(_self, "_wx_forward_enabled", True)
