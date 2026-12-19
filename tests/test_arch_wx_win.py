# -*- coding: utf-8 -*-
"""架构守卫：wx_window.py 拆分为 wx_win 子包后的兼容性与安全导入约束。"""

import ast
import os
os.environ.setdefault("PYTHONUTF8", "1")
os.environ.setdefault("PYTHONIOENCODING", "utf-8")
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
BRIDGE = os.path.abspath(os.path.join(HERE, "..", "bridge"))
if BRIDGE not in sys.path:
    sys.path.insert(0, BRIDGE)

import wx_window  # noqa: E402


EXPECTED_ALL = (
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
)

SUBMODULES = ("process_main", "monitors", "guards", "popout", "input_send")
FORBIDDEN_PREFIXES = ("win32", "uiautomation", "psutil", "PIL")


def _module_top_level_imports(path):
    """收集模块顶层（含顶层 try/if/with，不含函数体内）导入的模块名。"""
    with open(path, "r", encoding="utf-8") as f:
        tree = ast.parse(f.read(), filename=path)
    found = []

    def visit_stmts(stmts):
        for node in stmts:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                continue
            if isinstance(node, ast.Import):
                found.extend(alias.name for alias in node.names)
            elif isinstance(node, ast.ImportFrom):
                if node.module:
                    found.append(node.module)
                found.extend(alias.name for alias in node.names)
            elif isinstance(node, ast.Try):
                visit_stmts(node.body)
                visit_stmts(node.orelse)
                visit_stmts(node.finalbody)
                for handler in node.handlers:
                    visit_stmts(handler.body)
            elif isinstance(node, ast.If):
                visit_stmts(node.body)
                visit_stmts(node.orelse)
            elif isinstance(node, ast.With):
                visit_stmts(node.body)

    visit_stmts(tree.body)
    return found


def test_wx_window_exports_all_79_and_internal_compat():
    assert len(EXPECTED_ALL) == 79
    assert len(wx_window.__all__) == 79
    assert list(wx_window.__all__) == list(EXPECTED_ALL)
    for name in EXPECTED_ALL:
        assert hasattr(wx_window, name), name
        value = getattr(wx_window, name)
        if name in ("WECHAT_PROCESS_NAMES", "WECHAT_MAIN_TITLES"):
            assert isinstance(value, tuple)
        else:
            assert callable(value), name
    # 主程序与单测依赖的内部符号必须继续从 Barrel 显式重导出
    for name in (
        "_reveal_hidden_main_window",
        "_priv_user32",
        "_priv_kernel32",
        "_show_no_activate",
        "_update_normal_position",
        "_get_normal_position",
        "_bg_clear_edit_box",
        "_find_at_popup_hwnds",
        "_read_at_popup_items",
        "_USER32_PRIV",
        "_DWMAPI_PRIV",
        "_IME_CACHE",
    ):
        assert hasattr(wx_window, name), name
    assert wx_window.WECHAT_PROCESS_NAMES == ("weixin.exe", "wechat.exe")
    assert wx_window.is_wechat_process_name("Weixin.exe") is True
    assert wx_window.is_wechat_process_name("other.exe") is False


def test_wx_win_barrel_values_match_submodules():
    import wx_win.process_main as process_main
    import wx_win.monitors as monitors
    import wx_win.guards as guards
    import wx_win.popout as popout
    import wx_win.input_send as input_send

    owners = (process_main, monitors, guards, popout, input_send)
    for name in EXPECTED_ALL:
        barrel_value = getattr(wx_window, name)
        matches = [getattr(mod, name) for mod in owners if hasattr(mod, name)]
        assert matches, name
        assert any(m is barrel_value or m == barrel_value for m in matches), name


def test_wx_win_top_level_imports_are_safe():
    pkg_dir = os.path.join(BRIDGE, "wx_win")
    files = sorted(
        os.path.join(pkg_dir, name)
        for name in os.listdir(pkg_dir)
        if name.endswith(".py")
    )
    assert files
    for path in files:
        for imported in _module_top_level_imports(path):
            top = imported.split(".")[0]
            assert not top.startswith(FORBIDDEN_PREFIXES), (
                "%s 顶层导入了禁止模块 %s" % (os.path.basename(path), imported)
            )

    probe = r"""
import sys
bridge = sys.argv[1]
sys.path.insert(0, bridge)
for name in ("wx_win", "wx_win.process_main", "wx_win.monitors",
             "wx_win.guards", "wx_win.popout", "wx_win.input_send",
             "wx_window"):
    __import__(name)
bad = [m for m in ("win32gui", "win32api", "win32con", "uiautomation",
                   "psutil", "PIL") if m in sys.modules]
if bad:
    raise SystemExit("forbidden modules loaded: %s" % bad)
import wx_window
assert len(wx_window.__all__) == 79
print("SAFE_IMPORT_OK")
"""
    proc = subprocess.run(
        [sys.executable, "-c", probe, BRIDGE],
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=60,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert "SAFE_IMPORT_OK" in proc.stdout


if __name__ == "__main__":
    import traceback

    fails = 0
    passed = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                passed += 1
                print("PASS", name)
            except Exception:
                fails += 1
                print("FAIL", name)
                traceback.print_exc()
    print("---- %d passed, %d failed" % (passed, fails))
    sys.exit(1 if fails else 0)
