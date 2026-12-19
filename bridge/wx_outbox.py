#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""DSH 微信桥发送侧：send_one / outbox_loop / 发送熔断 / 兜底通道 / ACK 上报 / 自动弹窗。"""

import contextlib
import json
import os
import random
import re
import sys
import tempfile
import shutil
import threading
import time
import traceback
import urllib.error
import urllib.request

# 嵌入式 python312._pth 不会自动把脚本目录加入 sys.path，这里显式补上。
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from wx_batch import (plan_packages, batch_text, hint_for, detect_account_mention,
                     strip_silence, image_paths_for,
                     clean_text, translate_at_names, parse_room_ext, build_name_map,
                     merge_room_names, prune_room_names, name_map_from_table, at_names,
                     resolve_takeover, batch_pacing, backoff_after, backoff_label,
                     backoff_active, pacing_summary, TIER_FIXED, TIER_MENTION,
                     BACKOFF_STREAK, BACKOFF_IDLE_RESET_SEC, FLOOD_WINDOW_SEC,
                     HOT_WINDOW_SEC, COOLDOWN_RESET_SEC, JITTER_MAX,
                     AI_PINGPONG_LIMIT, AI_PINGPONG_COOL_SEC,
                     normalize_ai_accounts, check_pingpong_gate, record_pingpong_reply,
                     chat_target_matches, is_placeholder_chat_title,
                     match_popout_window, resolve_mention_aliases, build_self_names,
                     is_master_persona_command, is_fast_command, normalize_chat_mention_map,
                     resolve_chat_mention_aliases, has_mention_alias,
                     load_bridge_cursor, save_bridge_cursor,
                     summarize_db_row_for_context, format_startup_gap_context,
                     diary_tail_has_entry)
from wx_media import (
    RecentMessageCache, parse_appmsg_xml, format_card_content,
    download_media_thumb, parse_video_meta, analyze_local_video,
    is_video_file_card, resolve_bili_short_url,
    parse_system_event, resolve_pat_sender_name, parse_voice_meta, parse_emoji_attrs,
    sticker_ref_id, append_sticker_ref, is_static_meme_candidate,
    fetch_sticker_bytes, transcribe_voice, prepare_image_for_paste,
    clipboard_text_guard, is_sent_image_message, is_video_path,
    is_sent_media_message, is_sent_video_message,
)
from wx_ops import (
    HealthTracker, PopoutAutoGuard, calc_typing_delay, calc_reply_pacing_delay, calc_defer_retry,
    cleanup_old_files, cleanup_temp_files, notify_windows, send_with_defer_retry,
    should_apply_pacing_delay, extract_heartbeat_commands,
    SYSTEM_BLOCK_CHATS, normalize_block_rules, evaluate_block_rule,
    is_master_rotate_command, resolve_fullscreen_media_action,
)
from wx_window import (
    _priv_user32,
    classify_main_draft_gate,
    compose_mentions_fallback_text,
    detect_fullscreen_app, detect_ime_active, draft_has_content,
    _reveal_hidden_main_window, ensure_gui_main_window, ensure_popout_windows, enum_popout_windows, find_main_window,
    find_popout_input, fix_window, get_idle_ms, get_keyboard_idle_ms,
    install_cursor_guard_click, is_desktop_locked, is_window_responsive, park_popout_windows,
    plan_missing_popouts, popout_display_names, read_control_value,
    resolve_hidden_main_popout_policy,
    put_image_dib, put_image_for_paste, restore_window, restrict_to_wechat_processes,
    sanitize_normal_position, send_via_popout_window, set_clipboard_text,
    should_defer_fastpath, should_skip_tray_main_prewarm, snapshot_window, strong_foreground, wait_for_user_idle,
    wait_for_user_idle_strict, watch_minimized, wechat_is_foreground,
    wechat_pids, window_belongs_to_wechat,
)
# 收图后做一次轻量「是否纯白/全透明」体检：微信 4.x 的 wxgf（HEVC）转 JPEG 时
# 偶尔只解到白色首帧/丢透明层，必须在这里发现并换缩略图档，否则视觉模型只能看到白图。
from wx_vision import image_info as _图片体检
from wx_doc import analyze_document, format_doc_summary, is_readable_doc_card
# 旧内联实现已删：发图前预处理 / 剪贴板纯文本保护统一由 wx_media 提供，
# 独立子窗写剪贴板由 wx_window 提供。保留短别名，调用点不用满文件改。
_prepare_image_for_paste = prepare_image_for_paste
_clipboard_text_guard = clipboard_text_guard
_设置剪贴板文本 = set_clipboard_text
import wx_config
from wx_config import (
    ARGS, DSH, TOKEN, ONLY_CHATS, SEND_ENABLED, SKIP_OLDER, POLL_SEC,
    ALIASES, CLI_ALIASES, DEFAULT_ALIASES, DEFAULT_批量群,
    CFG, CFG_TS, INBOUND_DIR, OUTBOUND_DIR, WECHAT_MEMES_DIR, MEME_PACKS_DIR,
    WX_TMP_DIR, CURSOR_PATH, HOST_VERSION,
    make_rotating_handler, _get_logger, _parse_version_tuple, _回读同文,
    _读磁盘配置, _浮点, refresh_config, http_json, log,
    log_debug, log_info, log_warn, log_error, log_exc, log_event,
    new_trace_id, apply_log_policy,
    _归一, _清洗会话名, _控件字段, _遍历控件, _读当前会话标题, UIA_COMPAT, _lazy_proxy,
)

# 兼容导入期可读的默认发送状态；main 初始化时会用 BridgeContext 中的同一对象覆盖。
gui_box = {"gui": None}
send_lock_box = [threading.Lock()]
send_guard = {"stuck_thread": None, "cooldown_until": 0.0}
LAST_CHAT = {"chat": os.environ.get('DSH_BRIDGE_DEFAULT_CHAT') or '', "ts": 0.0}
FALLBACK_STATE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fallback_state.json')
FALLBACK_OFF = os.environ.get('DSH_BRIDGE_NO_FALLBACK', '1') != '0'

if "_cache_lock" not in globals():
    _cache_lock = threading.RLock()


_OUTBOX_USER32_PROTO_LOCK = threading.Lock()
_OUTBOX_USER32_PROTO_READY = set()


def _ensure_outbox_user32_protos(user32):
    key = id(user32)
    if key in _OUTBOX_USER32_PROTO_READY:
        return user32
    with _OUTBOX_USER32_PROTO_LOCK:
        if key in _OUTBOX_USER32_PROTO_READY:
            return user32
        try:
            import ctypes
            import ctypes.wintypes as wt

            try:
                fn = user32.GetForegroundWindow
                fn.argtypes = []
                fn.restype = wt.HWND
            except Exception:
                pass
        except Exception:
            pass
        _OUTBOX_USER32_PROTO_READY.add(key)
    return user32


def _http_json_traced(path, payload=None, timeout=None, trace_id=""):
    """带 X-Trace-Id 头的 http_json，兼容单测里旧的 http_json 签名。"""
    if trace_id:
        try:
            return http_json(path, payload, timeout=timeout, trace_id=trace_id)
        except TypeError:
            pass
    if payload is None:
        return http_json(path, timeout=timeout)
    return http_json(path, payload, timeout=timeout)

def install_outbox(ctx):
    # ---------- 发：从 DSH 取队列，用 UIA 发出去 ----------

    class _SendLockBusy(Exception):
        pass

    # 发送线程超时后的熔断状态：旧线程仍存活时绝不替换发送锁并发抢窗，
    # 必须等旧线程退出且冷却到期后才允许下一条发送。

    def _send_guard_wait_seconds(now=None):
        now = time.time() if now is None else float(now)
        stuck = send_guard.get("stuck_thread")
        if stuck is not None:
            try:
                if stuck.is_alive():
                    return max(1.0, float(send_guard.get("cooldown_until") or 0.0) - now)
            except Exception:
                pass
            send_guard["stuck_thread"] = None
        return max(0.0, float(send_guard.get("cooldown_until") or 0.0) - now)

    def _清空gui缓存():
        try:
            if isinstance(gui_box, dict):
                gui_box["gui"] = None
        except Exception:
            pass

    def _读gui缓存():
        try:
            if isinstance(gui_box, dict):
                return gui_box.get("gui")
        except Exception:
            pass
        return None

    def _acquire_send_lock(timeout=4.0):
        lock = send_lock_box[0]
        try:
            ok = lock.acquire(timeout=float(timeout)) if timeout is not None else lock.acquire()
        except Exception:
            return None
        return lock if ok else None


    @contextlib.contextmanager
    def _send_lock_ctx(timeout=4.0):
        lock = _acquire_send_lock(timeout=timeout)
        if lock is None:
            raise _SendLockBusy()
        try:
            yield
        finally:
            try:
                lock.release()
            except Exception:
                pass
    # 2026-11-30 第二波：发送 / 拦截 / UIA / 子窗 / 清理统一进健康快照
    health = HealthTracker()
    # 刚发出去的消息：同一个微信号，自己发的都会进库 ——
    # 靠这个列表把「我们发的」跟「主人自己在手机上打的」区分开，不然会自问自答。
    recently_sent = []
    # 上一次往外发的时间。文件传输助手发完立刻会被读回来，几秒内一律不看（防回环的兜底）
    STATE = {"last_send": 0.0}
    # 桥自身最近一次真正发出内容的单调时钟。只用于识别「快通道 idle 被自己
    # 发送重置」的假活跃；IME 活跃或主人在别的窗口持续打字时仍照常保护。
    _最近自发时间 = [0.0]

    def _标记自发():
        _最近自发时间[0] = time.monotonic()

    _自发本地 = threading.local()

    @contextlib.contextmanager
    def _自发尝试():
        box = {"活跃": False}
        _自发本地.box = box
        try:
            yield box
        finally:
            if box.get("活跃"):
                _标记自发()

    def 静音窗口操作(gui):
        """把 gui 上「会主动把微信拉到前台」的方法换成空操作。

        wechatauto 发送前习惯先 ensure_visible()（最小化遮挡窗口 + 置顶 +
        ShowWindow(SW_RESTORE)），这是窗口在后台发送时自己冒头的最大来源。
        UIA 写控件不需要窗口在前台，所以这里直接让它「当作已经可见」。
        图片发送走的是另一条显式前台路径（_ensure_wechat_ready(前台=True)），
        不受这里影响。
        """
        try:
            if getattr(gui, "_quiet_gui", False):
                return
            gui.ensure_visible = lambda *a, **k: True
            gui.bring_to_front = lambda *a, **k: True
            gui._minimize_blockers = lambda *a, **k: 0
            gui._quiet_gui = True
        except Exception as e:
            log("静音窗口操作失败（不影响发送）：", repr(e))

    def _微信主窗():
        # 统一走 wx_window：认「微信 / Weixin / WeChat」+ mmui::MainWindow，
        # 并用微信进程 PID 集合排除标题撞车的别的窗口。
        return find_main_window(log)

    def _固定窗口(强制=False):
        return fix_window(CFG, log, 强制)

    def get_gui():
        return ensure_gui_main_window(
            gui_box=gui_box,
            gui_cls=WeChatGUI,
            cfg=CFG,
            log=log,
            fix_fn=lambda cfg, lg, force: _固定窗口(强制=force),
            find_main_fn=lambda lg: find_main_window(lg),
            quiet_fn=静音窗口操作,
            park_fn=park_popout_windows,
        )

    def _强设前台(hwnd):
        return strong_foreground(hwnd, log)

    def _取消置顶():
        h = STATE.pop("wx_hwnd", None)
        if not h:
            return
        try:
            import win32con
            import win32gui as wg

            wg.SetWindowPos(h, win32con.HWND_NOTOPMOST, 0, 0, 0, 0,
                            win32con.SWP_NOMOVE | win32con.SWP_NOSIZE)
        except Exception:
            pass

    # ---------- 后台发送（学 whale-girl）：不抢前台、发完还原 ----------
    # 起因：wechatauto 的 WeChatUIA.ensure_window() 每次发送都会调 _activate() →
    #       把微信恢复并顶到最前面。实测微信最小化/被遮挡时其实照样能发，这步纯属
    #       多余，代价是主人用电脑时会被反复打断。这里学 whale-girl 的做法：
    #       文字走后台（UIA 直接写控件，不需要焦点），失败才抢前台重试；
    #       发完把窗口状态照原样还回去。

    def _微信窗口():
        return find_main_window(log)

    def _微信在前台():
        return wechat_is_foreground(log)

    def _快照窗口():
        return snapshot_window(log)

    def _还原窗口(snap):
        return restore_window(snap, CFG, log)

    def _守护最小化(hwnd):
        return watch_minimized(hwnd, log)

    # UIA 起不来时的熔断。
    # wechatauto 的 UIA 一失败就退化成「按固定坐标盲点」：每秒两三次扫屏、枚举窗口、
    # 顺手最小化挡着的窗口 —— 主人看到的就是电脑卡成幻灯片，桌面还自己动。
    # 所以连着起不来几次就先停手，别让它一直空转。
    uia_坏 = {"连败": 0, "到": 0.0}

    def _记UIA失败(原因=""):
        uia_坏["连败"] += 1
        try:
            health.set_uia_state(False)
        except Exception:
            pass
        文本 = str(原因)
        缺 = ""
        if "No module named 'numpy'" in 文本 or "No module named \"numpy\"" in 文本:
            缺 = "（缺 numpy —— 设置 → 通到微信，点一次「装依赖」，装完重启桥接）"
        elif "No module named" in 文本:
            缺 = "（缺 Python 包 —— 设置 → 通到微信，点一次「装依赖」）"
        if uia_坏["连败"] >= 3 and time.time() >= uia_坏["到"]:
            uia_坏["到"] = time.time() + 300
            log(
                "UIA 连着 %d 次起不来，先停 5 分钟不再碰微信窗口（省得它盲点坐标乱点）%s"
                % (uia_坏["连败"], 缺)
            )

    def _uia熔断中():
        return time.time() < uia_坏["到"]

    def _取idle_ms():
        return get_idle_ms()

    def _取键盘idle_ms():
        """只反映真实物理键盘按键的空闲毫秒；鼠标移动不重置（见 guards 键盘钩子）。"""
        return get_keyboard_idle_ms()

    def _打字保护阈值():
        """非快通道路径的停手阈值，默认 4000ms（选词/思考停顿不再误判）。"""
        try:
            return max(0, int(CFG.get("打字保护毫秒", 4000)))
        except Exception:
            return 4000

    def _快通道打字阈值():
        """纯后台快通道门禁阈值，默认 4000ms。"""
        try:
            return max(0, int(CFG.get("快通道打字保护毫秒", _打字保护阈值())))
        except Exception:
            return 4000

    def _快通道非微信打字阈值():
        """前台不是微信时的停手阈值，默认 2500ms。

        只在非微信前台读取键盘专属 idle（见 _取键盘idle_ms）：晃鼠标/滚网页
        不归零，停手约 2.5s 即恢复快通道；前台是微信时仍走 4000ms 的
        _快通道打字阈值。可用「快通道非微信打字毫秒」覆盖。
        """
        try:
            return max(0, int(CFG.get("快通道非微信打字毫秒", 2500)))
        except Exception:
            return 2500

    def _ime状态():
        try:
            active, why = detect_ime_active(log)
            return bool(active), str(why or "")
        except Exception as e:
            log("IME 检测异常（按未激活放行）：", repr(e))
            return False, ""

    def _前台窗口():
        try:
            user32 = _ensure_outbox_user32_protos(_priv_user32())
            return int(user32.GetForegroundWindow() or 0)
        except Exception:
            return 0

    def _前台是微信():
        """严格校验当前前台窗口属于微信进程（主窗/独立子窗都算）。"""
        try:
            h = _前台窗口()
            return bool(h) and bool(window_belongs_to_wechat(h))
        except Exception:
            return False

    def _发送遥测(阶段, fg_before=0):
        """发送前后记录 fg / ime / idle；前台被快通道切到微信时明确告警。"""
        try:
            fg_now = _前台窗口()
            ime_now, ime_why = _ime状态()
            log("🔍 %s：fg=%s ime=%s idle=%sms%s" % (
                阶段, fg_now, ime_now, _取idle_ms(),
                ("（%s）" % ime_why) if ime_why else ""))
            if fg_before and fg_now != fg_before and window_belongs_to_wechat(fg_now):
                log("⚠ 纯后台快通道触发了前台变化：fg_before=%s → fg_after=%s（微信窗口）" % (
                    fg_before, fg_now))
            return fg_now
        except Exception:
            return 0

    def _等用户停手(threshold_ms=None, max_wait_sec=30.0, cancel_check=None):
        return wait_for_user_idle_strict(
            CFG, log,
            threshold_ms=_打字保护阈值() if threshold_ms is None else threshold_ms,
            max_wait_sec=max_wait_sec,
            ime_fn=detect_ime_active,
            cancel_check=cancel_check,
        )

    def _安全切会话并核验(gui, chat):
        """统一切会话动作：open_chat 返回值 + 真实标题双重核验，失败立即中止。

        返回 ``{"ok": True, ...}`` 或 ``{"ok": False, "wrong_chat": True, "说": ...}``。
        任何 open_chat 异常/失败、读标题失败或标题不匹配都绝不吞错继续发送。
        """
        try:
            aliases = _会话别名(chat)
        except Exception:
            aliases = []
        try:
            r = gui.open_chat(chat)
        except Exception as e:
            log("⛔ 切会话异常，立即中止：%s（%r）" % (chat, e))
            return {"ok": False, "wrong_chat": True,
                    "说": "切换会话异常，已中止：%r" % (e,)}
        if not r:
            log("⛔ 切会话失败（open_chat 返回 %r），立即中止：%s" % (r, chat))
            return {"ok": False, "wrong_chat": True,
                    "说": "切换会话失败（open_chat 返回 %r），已中止" % (r,)}
        eng = _取引擎()
        if eng is None:
            return {"ok": False, "wrong_chat": True,
                    "说": "切换会话后 UIA 不可用，无法核验当前会话"}
        try:
            title, _diag = _读当前会话标题(eng)
        except Exception as e:
            log("⛔ 切会话后读取当前会话标题异常：", repr(e))
            return {"ok": False, "wrong_chat": True,
                    "说": "切换会话后读取当前会话标题失败：%r" % (e,)}
        actual = _清洗会话名(title)
        ok_match, why = chat_target_matches(actual, chat, aliases)
        if ok_match is not True:
            log("⛔ 切会话后标题核验失败：%s｜实际=%r｜目标=%s" % (
                why, actual, chat))
            return {"ok": False, "wrong_chat": True,
                    "说": "切换会话后标题核验失败：%s（实际=%r，目标=%s）" % (
                        why, actual, chat)}
        return {"ok": True, "actual": actual}

    def _用户已停手():
        """IME 未组合且键鼠 idle 达到打字保护阈值；用于任何要抢焦点的动作前复检。"""
        if not CFG.get("用户活跃避让", True):
            return True
        active, _why = _ime状态()
        if active:
            return False
        return _取idle_ms() >= _打字保护阈值()

    def _可动键盘(允许自身=False):
        """全局键盘动作前的硬门禁：前台必须是微信，且主人已停手。

        ``允许自身``：本次 send_one 已经动过窗口/按键，idle 可能被自己重置；
        只有在这种「桥自发尝试进行中 / 刚结束 3 秒内」才给自身宽限，且仍要求
        前台属于微信。主人在别的窗口时绝不按全局回车。
        """
        if not _微信在前台():
            return False
        if _用户已停手():
            return True
        if not (允许自身 or bool((getattr(_自发本地, "box", None) or {}).get("活跃"))):
            return False
        try:
            since = time.monotonic() - float(_最近自发时间[0] or 0)
        except Exception:
            since = 10 ** 9
        return 0.0 <= since <= 3.0

    def _取引擎():
        """每次发送都问一次最新的 UIA 引擎。

        微信跑久了会把 accessibility gate 那个字节归零，缓存的引擎会「假死」：
        还能收消息，但一条也发不出去，只能重启桥接 —— 每次重取能避开这个坑。

        注意：这里**不打 quiet 补丁**（不静音 _activate / _force_foreground）。后台静默那条路
        会让窗口没真正激活、后面的点击和粘贴落空，切会话时直接把发送卡死。
        只挂 install_cursor_guard_click：绝不碰会死锁的 Invoke/Select，
        退回原生点击时点前记光标、点后毫秒级归位。
        """
        if _uia熔断中():
            return None
        try:
            gui = get_gui()
            u = gui._get_uia()
            if u is None:
                _记UIA失败("引擎给回 None")
                return None
            if not getattr(u, "_only_weixin_pids", False):
                restrict_to_wechat_processes(u, log)
            if not getattr(u, "_quiet_click", False):
                install_cursor_guard_click(u, log)
            uia_坏["连败"] = 0
            uia_坏["到"] = 0.0
            try:
                health.set_uia_state(True)
            except Exception:
                pass
            return u
        except Exception as e:
            log("取 UIA 引擎失败：", repr(e))
            _记UIA失败(e)
            return None

    def _recover_uia(原因=""):
        """强制重新热激活 UIA（refresh=True），成功返回 True。"""
        if _uia熔断中():
            return False
        try:
            gui = get_gui()
            u = gui._get_uia(refresh=True)
            if u is not None:
                if not getattr(u, "_only_weixin_pids", False):
                    restrict_to_wechat_processes(u, log)
                if not getattr(u, "_quiet_click", False):
                    install_cursor_guard_click(u, log)
                uia_坏["连败"] = 0
                uia_坏["到"] = 0.0
                try:
                    health.set_uia_state(True)
                except Exception:
                    pass
                log("UIA 已重新热激活" + (("（" + 原因 + "）") if 原因 else ""))
                return True
            _记UIA失败("热激活给回 None")
        except Exception as e:
            log("UIA 重新热激活异常：", repr(e))
            _记UIA失败(e)
        return False

    def _press_enter(次=2, ctrl=False, guard=None):
        """底层按键补回车。

        UIA 的 SendKeys 有时根本不触发发送（字符进了框、回车没生效），
        这里用 keybd_event 硬按几次；ctrl=True 兼容微信里「Ctrl+Enter 发送」的设置。

        ``guard`` 每次按键前调用；返回 False 立即停手（键盘通道用来保证
        前台不是微信时绝不把回车打进主人的窗口）。Ctrl 用 try/finally
        释放，哪怕回车键抛异常也不会把 Ctrl 卡在按下状态。
        """
        try:
            import win32api
            import win32con

            for _ in range(次):
                if guard is not None and not guard():
                    return False
                ctrl_down = False
                try:
                    if ctrl:
                        win32api.keybd_event(0x11, 0, 0, 0)
                        ctrl_down = True
                    win32api.keybd_event(0x0D, 0, 0, 0)
                    win32api.keybd_event(0x0D, 0, win32con.KEYEVENTF_KEYUP, 0)
                finally:
                    if ctrl_down:
                        win32api.keybd_event(
                            0x11, 0, win32con.KEYEVENTF_KEYUP, 0)
                time.sleep(0.12)
            return True
        except Exception as e:
            log("补回车失败：", repr(e))
            return False

    def _keyboard_send(文字, chat):
        """完全不依赖 UIA 的发送通道：Ctrl+F 搜会话 → 粘贴 → 回车 → 查库确认。

        UIA 假死时的第二条命。代价是要抢一下前台（键盘输入必须有焦点），
        所以只在 UIA 真的发不出去时用。

        安全硬门禁：每次按 Ctrl+F / Ctrl+V / Enter 前都重新确认当前前台窗口
        真属于微信进程；只要不是微信就立刻放弃，绝不把按键打进主人正在用的
        窗口（切窗口/输入法弹窗/锁屏都可能让焦点瞬间跑掉）。
        """
        if not 文字:
            return False

        _键盘状态 = {"已开始": False}

        def _按键前确认():
            if not _前台是微信():
                log("⚠ 当前前台不是微信，放弃键盘通道（绝不把按键打进用户窗口）")
                return False
            # 第一次真正敲键前再查一次 IME/idle：抢前台之后、敲键之前主人可能
            # 刚开始打字。自己一旦开始敲键，后续按键不再用 idle 判断（会自激）。
            if not _键盘状态["已开始"]:
                if not _用户已停手():
                    log("⚠ 键盘通道敲键前主人仍在打字/输入法组合，放弃")
                    return False
                _键盘状态["已开始"] = True
            return True

        try:
            import win32con
            import win32gui

            h = _微信窗口()
            if not h:
                return False
            # 键盘通道必须先抢微信前台；抢之前再确认一次主人已停手/输入法未组合，
            # 避免门禁通过后的竞态把 Ctrl+F/Ctrl+V/回车打进主人正在用的窗口。
            if not _用户已停手():
                log("⏸ 键盘通道前主人仍在打字/输入法组合，放弃抢前台")
                return False
            win32gui.ShowWindow(h, 9)
            _强设前台(h)
            time.sleep(0.5)
            import win32api

            if not _按键前确认():
                return False

            def _粘贴(s):
                if not _按键前确认():
                    return False
                import win32clipboard

                _last_err = None
                for _try in range(4):
                    try:
                        win32clipboard.OpenClipboard()
                        try:
                            win32clipboard.EmptyClipboard()
                            win32clipboard.SetClipboardData(win32con.CF_UNICODETEXT, s)
                        finally:
                            win32clipboard.CloseClipboard()
                        _last_err = None
                        break
                    except Exception as _ce:
                        _last_err = _ce
                        time.sleep(0.05 * (_try + 1))
                if _last_err is not None:
                    log("⚠ 键盘通道写剪贴板失败（重试后仍失败）：%r" % (_last_err,))
                    return False
                time.sleep(0.1)
                if not _按键前确认():
                    return False
                try:
                    win32api.keybd_event(0x11, 0, 0, 0)      # Ctrl
                    win32api.keybd_event(0x56, 0, 0, 0)      # V
                finally:
                    win32api.keybd_event(0x56, 0, win32con.KEYEVENTF_KEYUP, 0)
                    win32api.keybd_event(0x11, 0, win32con.KEYEVENTF_KEYUP, 0)
                time.sleep(0.4)
                return True

            def _核验已切到目标会话():
                try:
                    eng = _取引擎()
                    if eng is None:
                        return False
                    title, _diag = _读当前会话标题(eng)
                    actual = _清洗会话名(title)
                    ok_m, why_m = chat_target_matches(actual, chat, _会话别名(chat))
                    if ok_m is not True:
                        log("⚠ 键盘通道 Ctrl+F 切会话核验失败：%s（实际=%r，目标=%s）" % (
                            why_m, actual, chat))
                        return False
                    return True
                except Exception as _ve:
                    log("⚠ 键盘通道切会话核验异常：%r" % (_ve,))
                    return False

            # Ctrl+F 打开搜索 → 输会话名 → 回车进会话
            try:
                win32api.keybd_event(0x11, 0, 0, 0)
                win32api.keybd_event(0x46, 0, 0, 0)
            finally:
                win32api.keybd_event(0x46, 0, win32con.KEYEVENTF_KEYUP, 0)
                win32api.keybd_event(0x11, 0, win32con.KEYEVENTF_KEYUP, 0)
            time.sleep(0.6)
            if not _粘贴(chat):
                return False
            if not _按键前确认():
                return False
            _press_enter(1, guard=_按键前确认)
            time.sleep(0.8)
            if not _核验已切到目标会话():
                log("⚠ 键盘通道未能确认目标会话，放弃粘贴发送（防发错会话）")
                return False
            if not _粘贴(文字):
                return False
            if not _按键前确认():
                return False
            _press_enter(2, guard=_按键前确认)
            if not _按键前确认():
                return False
            _press_enter(2, ctrl=True, guard=_按键前确认)
            time.sleep(1.2)
            if _already_sent(文字, chat, within=40):
                return True
            if not _按键前确认():
                return False
            _press_enter(2, guard=_按键前确认)
            time.sleep(1.2)
            return _already_sent(文字, chat, within=40)
        except Exception as e:
            log("键盘通道失败：", repr(e))
            return False

    def _ensure_wechat_ready(重试=2, 前台=False):
        """确认微信窗口能操作。

        默认只确认窗口在、不抢前台（文字用 UIA 直接写控件，不需要焦点）；
        需要粘贴图片、或文字发送失败重试时才传 前台=True 把窗口顶上来。
        """
        h = _微信窗口()
        if not 前台:
            if h:
                try:
                    _reveal_hidden_main_window(h, log)
                except Exception:
                    pass
            return h is not None
        for 第 in range(重试 + 1):
            try:
                import win32gui

                h = _微信主窗()
                if h:
                    sanitize_normal_position(h, log=log)
                    win32gui.ShowWindow(h, 9)          # SW_RESTORE
                    _固定窗口(强制=True)
                    if not _强设前台(h):
                        # 退路：先最小化再恢复，有时也能把焦点拿回来
                        try:
                            win32gui.ShowWindow(h, 6)
                            time.sleep(0.12)
                            win32gui.ShowWindow(h, 9)
                            time.sleep(0.15)
                            win32gui.SetForegroundWindow(h)
                        except Exception:
                            pass
                    # 发送期间把微信置顶：DSH 窗口（我自己）一刷新就会盖上来，
                    # 这是「字卡在输入框」最主要的来源
                    try:
                        import win32con

                        win32gui.SetWindowPos(h, win32con.HWND_TOPMOST, 0, 0, 0, 0,
                                              win32con.SWP_NOMOVE | win32con.SWP_NOSIZE)
                        STATE["wx_hwnd"] = h
                    except Exception:
                        pass
                    time.sleep(0.4)
                    return True
            except Exception as e:
                log("微信窗口准备失败：", repr(e))
            time.sleep(0.4)
        return False

    def 拆条(text: str, 上限: int = 0):
        """把一段话拆成几条短消息：先按换行分段，长段再按句子拆。

        退役键「拆条上限」不再读取；默认 0 = 不拆，一段话整条发出去（2026-11-28 加）。
        """
        上限 = int(上限 or 0)
        if 上限 <= 0:
            整 = str(text or "").strip()
            return [整] if 整 else []
        out = []
        for 段 in re.split(r"\n+", str(text or "")):
            段 = 段.strip()
            if not 段:
                continue
            if len(段) <= 上限:
                out.append(段)
                continue
            句们 = re.split(r"(?<=[。！？!?…])", 段)
            cur = ""
            for 句 in 句们:
                if not 句:
                    continue
                if len(cur) + len(句) <= 上限:
                    cur += 句
                else:
                    if cur.strip():
                        out.append(cur.strip())
                    cur = 句
            if cur.strip():
                out.append(cur.strip())
        return out or [str(text or "").strip()]


    def _chat_username(chat):
        """聊天名 → 数据库里的 username。群必须走 group_name_to_id（nickname 查不到群）。"""
        try:
            g = db.group_name_to_id(chat)
            if g:
                return g
        except Exception:
            pass
        try:
            return db.username_by_nickname(chat) or chat
        except Exception:
            return chat


    def _本机wxid():
        try:
            cur = globals().get("me")
            if cur:
                return str(cur).strip()
        except Exception:
            pass
        try:
            return str(getattr(db, "wxid", "") or "").strip()
        except Exception:
            return ""

    def _是本机发出(m):
        """判断库消息是否本机账号发出；兼容不含 is_send/sender_username 的旧 mock。"""
        if not isinstance(m, dict):
            return True
        try:
            is_send_raw = m.get("is_send", None) if "is_send" in m else None
            sender = str(m.get("sender_username") or "").strip()
            has_field = (("is_send" in m and is_send_raw is not None)
                         or bool(sender))
            if not has_field:
                return True
            if "is_send" in m and is_send_raw is not None:
                try:
                    if int(is_send_raw) == 1:
                        return True
                except Exception:
                    pass
            me_val = _本机wxid()
            if sender and me_val and sender == me_val:
                return True
            # 字段存在但既非 is_send==1 也非 sender_username==me：明确是他人消息
            return False
        except Exception:
            return True

    def _already_sent(text, chat, within=60):
        """库里最近已经有这句话 → 其实发出去了，别再点一次（点了就是重复消息）。

        长消息（尤其模型用 ``\\n\\n`` 分段）写入 SQLite 后常被折叠成单行、
        甚至被截断，逐字比对会漏。这里交给 ``_回读同文`` 做去空白后的精确/
        严格前缀比对；短句只认完全相等，绝不因库里一条「好」就吞掉整段回复。
        """
        try:
            u = _chat_username(chat)
            rows = db.get_messages(u, limit=12)
            raw_text = str(text or "")
            if not raw_text:
                return False
            now = time.time()
            for m in rows or []:
                if not _是本机发出(m):
                    continue
                ts = float(m.get("create_time") or 0)
                if not ts or abs(now - ts) > within:
                    continue
                c = clean_text(m.get("content") or "")
                if not c:
                    continue
                if _回读同文(raw_text, c):
                    return True
        except Exception:
            pass
        return False

    # 进程内「这句我已经发出去过」的记录。数据库查询有 25/120 秒的时间窗，
    # 兜底通道晚几秒醒来、或者拆条后隔了几十秒再补发，窗口一过就会重复发一遍
    # （就是「老是发两次一模一样」）。这里用不过期的内存记录兜住。
    _发过的段 = {}

    _段缓存TTL = 120.0

    def _段缓存键(text, chat=""):
        return (str(chat or "").strip(), clean_text(text))

    def _记发过(text, chat=""):
        try:
            k = _段缓存键(text, chat)
            if k[1]:
                now = time.time()
                with _cache_lock:
                    _发过的段[k] = now
                    if len(_发过的段) > 1000:
                        expired = [dk for dk, dt in _发过的段.items()
                                   if now - dt > _段缓存TTL]
                        for dk in expired:
                            _发过的段.pop(dk, None)
                        while len(_发过的段) > 1000:
                            _发过的段.pop(next(iter(_发过的段)), None)
        except Exception:
            pass

    def _段已发过(text, chat="", within=_段缓存TTL):
        try:
            k = _段缓存键(text, chat)
            if not k[1]:
                return False
            with _cache_lock:
                t = _发过的段.get(k)
                if not t:
                    return False
                if (time.time() - t) > within:
                    _发过的段.pop(k, None)
                    return False
                return True
        except Exception:
            return False


    _LOCAL_IMAGE_MAX_BYTES = 25 * 1024 * 1024
    _LOOPBACK_HOSTS = ("127.0.0.1", "localhost", "::1")

    class _LoopbackRedirectHandler(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            try:
                from urllib.parse import urlparse as _up

                host = (_up(newurl).hostname or "").lower()
            except Exception:
                host = ""
            if host not in _LOOPBACK_HOSTS:
                raise urllib.error.URLError(
                    "blocked non-loopback redirect: %s" % (newurl,))
            return super().redirect_request(req, fp, code, msg, headers, newurl)

    def _localize_image(p):
        """正文 markdown 里的本机 HTTP 图（表情包服务等）先落成本地文件，再交给微信发。"""
        raw_p = str(p or "")
        if not re.match(r"^https?://", raw_p, re.I):
            try:
                if not raw_p or not os.path.isfile(raw_p):
                    return None
                real_p = os.path.realpath(os.path.abspath(raw_p))
                plugin_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
                bridge_tmp = os.path.join(plugin_root, "tmp")
                dsh_root = os.path.dirname(INBOUND_DIR) if INBOUND_DIR else ""
                plugin_parent = os.path.dirname(plugin_root)
                host_nm = (
                    plugin_parent
                    if os.path.basename(plugin_parent) == "node_modules"
                    else (os.path.join(dsh_root, "profiles", "desktop", "node_modules") if dsh_root else "")
                )
                legacy_meme_roots = (
                    os.path.join(host_nm, "dsh-meme", "memes"),
                    os.path.join(host_nm, "dsh-meme-user"),
                ) if host_nm else ()
                allowed_roots = []
                for base in (
                    INBOUND_DIR,
                    OUTBOUND_DIR,
                    WECHAT_MEMES_DIR,
                    MEME_PACKS_DIR,
                    WX_TMP_DIR,
                    tempfile.gettempdir(),
                    bridge_tmp,
                    *legacy_meme_roots,
                ):
                    if not base:
                        continue
                    try:
                        allowed_roots.append(os.path.realpath(os.path.abspath(base)))
                    except Exception:
                        pass

                def _within(path, root):
                    try:
                        return os.path.commonpath([path, root]) == root
                    except Exception:
                        return False

                if not any(_within(real_p, root) for root in allowed_roots):
                    log("⚠ 本地图片路径不在受管目录/临时目录内，跳过：", raw_p)
                    return None
            except Exception:
                return None
            return raw_p
        from urllib.parse import urlparse

        u = urlparse(raw_p)
        if (u.hostname or "").lower() not in _LOOPBACK_HOSTS:
            log("⚠ 不是本机的图，跳过：", raw_p)
            return None
        ext = os.path.splitext(u.path)[1].lower()
        if ext not in (".gif", ".png", ".jpg", ".jpeg", ".webp"):
            ext = ".png"
        tmp = None
        try:
            fd, tmp = tempfile.mkstemp(suffix=ext, prefix="wxbridge_")
            os.close(fd)
            opener = urllib.request.build_opener(_LoopbackRedirectHandler())
            with opener.open(raw_p, timeout=15) as r:
                final_host = (urlparse(r.geturl() or raw_p).hostname or "").lower()
                if final_host not in _LOOPBACK_HOSTS:
                    raise ValueError("redirect left loopback: %s" % final_host)
                total = 0
                with open(tmp, "wb") as f:
                    while True:
                        chunk = r.read(64 * 1024)
                        if not chunk:
                            break
                        total += len(chunk)
                        if total > _LOCAL_IMAGE_MAX_BYTES:
                            raise ValueError("local image exceeds 25MB limit")
                        f.write(chunk)
            return tmp
        except Exception as e:
            log("⚠ 图下载失败：", raw_p, repr(e))
            try:
                if tmp:
                    os.unlink(tmp)
            except Exception:
                pass
            return None

    _sticker_gif_cache_dir = os.path.join(WX_TMP_DIR, "gif-stickers")

    def _put_image_dib(path, allow_static_gif=False):
        return put_image_for_paste(path, log, allow_static_gif=allow_static_gif)

    def _send_image_dib(gui, path, chat, allow_static_gif=False):
        """发图：动图 GIF / 表情包 GIF 走 CF_HDROP 发原生动画表情，其它图转 CF_DIB 位图 → Ctrl+V → 回车。

        微信 4.2 实测：
        - 含完整 ``DROPFILES`` + ``Preferred DropEffect`` 的 ``.gif`` 文件粘贴后会直接
          以原生 ``动画表情`` 发出，保留全部动画帧与透明背景；
        - 静态图片与超限 GIF 仍走 ``CF_DIB`` 位图防白板通道，并在 ``CF_HDROP`` 异常时
          自动降级回退。
        """
        if not _put_image_dib(path, allow_static_gif=allow_static_gif):
            return False

        box = None
        for 第 in range(3):
            if 第 > 0:
                # 外层刚发完文字、窗口多半是好的；只有真探测不到时才重新摆窗口
                _ime_active, _ime_why = detect_ime_active(log)
                if _ime_active:
                    log("⏸ 发图重试前输入法仍活跃（%s），放弃抢前台" % (_ime_why or "IME"))
                    return False
                try:
                    _ensure_wechat_ready(前台=True)
                except Exception:
                    pass
            try:
                box = gui.get_input_box()
            except Exception as e:
                log("⚠ 探测输入框异常：", repr(e))
                box = None
            if box:
                break
            log("⚠ 发图探测不到输入框，第 %d 次重试" % (第 + 1))
            time.sleep(0.5)
        if not box:
            log("⚠ 发图时找不到输入框")
            return False
        # 聚焦/粘贴前最后复检：IME 在组合时一律放弃；
        # 若刚由本桥自己切到微信/发完文字（idle 被自身操作重置，前台仍在微信且 ≤3s），
        # 通过 _可动键盘(允许自身=True) 放行，避免主窗发图自己把自己锁死。
        _ime_now, _ = _ime状态()
        if _ime_now or not (_用户已停手() or _可动键盘(允许自身=True)):
            log("⏸ 发图聚焦前主人仍在打字/输入法组合，放弃抢前台")
            return False
        _标记自发()
        try:
            gui.focus_input(box)
        except Exception as e:
            log("⚠ 聚焦输入框失败：", repr(e))
            return False
        time.sleep(0.2)
        gui._input.key(0x56, ctrl=True)   # VK_V
        time.sleep(0.8)
        gui._input.key(0x0D)              # VK_RETURN
        time.sleep(0.7)
        return True

    _SENT_IMAGE_TYPES = ("图片", "动画表情")

    def _last_image_ts(chat, include_video=False):
        """聊天里最新一张图片/动画表情消息的时间戳；没有就是 0。用来判断“刚才那张到底发出去没有”。

        ``include_video=True`` 时把视频/大视频文件消息也视为已发媒体（发视频轮专用）。
        """
        try:
            u = _chat_username(chat)
            for m in db.get_messages(u, limit=8) or []:
                if not _是本机发出(m):
                    continue
                if (is_sent_media_message(m) if include_video
                        else is_sent_image_message(m)):
                    return float(m.get("create_time") or 0)
        except Exception:
            pass
        return 0.0

    def _image_sent_recently(chat, since, include_video=False):
        """发完去库里确认一下：真出现图片或动画表情消息才算发成了。"""
        try:
            u = _chat_username(chat)
            for m in db.get_messages(u, limit=4) or []:
                if not _是本机发出(m):
                    continue
                if ((is_sent_media_message(m) if include_video
                     else is_sent_image_message(m))
                        and float(m.get("create_time") or 0) >= since - 2):
                    return True
        except Exception:
            pass
        return False

    def _近期新图数(chat, since, include_video=False):
        """基线之后库里新增了几张图/动画表情（独立子窗失败回退时防重发）。"""
        try:
            u = _chat_username(chat)
            n = 0
            for m in db.get_messages(u, limit=12) or []:
                if not _是本机发出(m):
                    continue
                if ((is_sent_media_message(m) if include_video
                     else is_sent_image_message(m))
                        and float(m.get("create_time") or 0) > float(since) + 0.5):
                    n += 1
            return n
        except Exception:
            return 0

    def _有新图(chat, since, include_video=False):
        """基线之后是否真出现了新图片（不能用 _image_sent_recently，它容差 2 秒会误判旧图）。"""
        return _近期新图数(chat, since, include_video=include_video) > 0

    # ---------- 独立聊天子窗（mmui::ChatSingleWindow）直发 ----------
    # 2026-11-30：微信 4.x 的私聊/群聊可以拆成独立窗。独立窗自带 chat_input_field，
    # 不用回主窗搜索、切会话，也就少掉了最大一块「抢前台 + 点搜索框 + 鼠标乱飞」。
    # 全部操作只碰 UIA 和剪贴板；窗口用 SW_SHOWNOACTIVATE 就绪，绝不 SetForegroundWindow。

    def _枚举微信独立子窗():
        windows = enum_popout_windows(log)
        try:
            health.set_popouts(popout_display_names(windows))
        except Exception:
            pass
        return windows

    def _等文字落库(text, chat, 秒=5.0):
        """发完在库里等这句话出现（独立子窗发送的确认）。"""
        deadline = time.time() + max(0.0, float(秒))
        while True:
            try:
                if _already_sent(text, chat, within=60) or _段已发过(text, chat):
                    return True
            except Exception:
                pass
            if time.time() >= deadline:
                return False
            time.sleep(0.4)

    def _独立子窗有草稿(win_info):
        """只读检查独立子窗输入框是否有真草稿；读不到按有草稿处理（保守）。"""
        try:
            import uiautomation as auto

            hwnd = int((win_info or {}).get("hwnd") or 0)
            if not hwnd:
                return True
            root = auto.ControlFromHandle(hwnd)
            edit = find_popout_input(root)
            if edit is None:
                return True
            value = read_control_value(edit)
            if value is None:
                return True
            return bool(draft_has_content(value))
        except Exception:
            return True

    def _独立子窗发送(win_info, text, images, chat, chat_id, allow_focus_fallback=True,
                  since_self_send_ms=None, mentions=None, as_sticker=False,
                  defer_elapsed_sec=0.0, max_non_wechat_defer_sec=None,
                  cancel_check=None, keyboard_idle_ms_fn=None):
        """给 wx_window.send_via_popout_window 注入本程序的查库/剪贴板回调。"""
        _dual = bool(CFG.get("表情包GIF双帧兼容", True))

        def _prep_img(p):
            return _prepare_image_for_paste(
                p, as_sticker=bool(as_sticker), dual_frame=_dual, cache_dir=_sticker_gif_cache_dir,
            )

        def _put_img(p):
            return _put_image_dib(p, allow_static_gif=bool(as_sticker))
        def _已发(seg, within=60):
            return _already_sent(seg, chat, within=within)

        def _等落库(seg, timeout):
            return _等文字落库(seg, chat, timeout)

        _含视频 = any(is_video_path(x) for x in (images or []))

        def _图时():
            return _last_image_ts(chat, include_video=_含视频)

        def _新图(since):
            return _有新图(chat, since, include_video=_含视频)

        def _文字已发(seg):
            recently_sent.append((clean_text(seg), time.time()))
            _记发过(seg, chat)
            STATE["last_send"] = time.time()
            _标记自发()
            if len(recently_sent) > 100:
                del recently_sent[:-100]

        def _图已发(_path):
            STATE["last_send"] = time.time()
            _标记自发()

        return send_via_popout_window(
            win_info, text, images, chat, chat_id,
            log=log, cfg=CFG, aliases=_会话别名(chat),
            split_text=拆条, wait_text_landed=_等落库,
            already_sent=_已发, segment_sent=_段已发过, mark_sent=_记发过,
            on_text_sent=_文字已发, on_image_sent=_图已发,
            localize_image=_localize_image, prepare_image=_prep_img,
            last_image_ts=_图时, has_new_image=_新图,
            clipboard_guard=_clipboard_text_guard,
            set_clipboard=_设置剪贴板文本,
            put_image_dib_fn=_put_img,
            allow_focus_fallback=allow_focus_fallback,
            since_self_send_ms=since_self_send_ms,
            mentions=mentions,
            defer_elapsed_sec=defer_elapsed_sec,
            max_non_wechat_defer_sec=max_non_wechat_defer_sec,
            cancel_check=cancel_check,
            keyboard_idle_ms_fn=keyboard_idle_ms_fn,
        )

    def _uia_保活线程():
        """每 30 秒轻量归位滞留物理屏的非前台独立子窗，每 60 秒探一次主窗 UIA 是否假死。"""
        if _stop_event.wait(15):
            return
        tick = 0
        while not _stop_event.is_set():
            try:
                tick += 1
                if CFG.get("副屏常驻", True) and not _uia熔断中() and _取idle_ms() >= 1500:
                    _klock = send_lock_box[0]
                    if _klock.acquire(blocking=False):
                        try:
                            # 独立子窗泊车不依赖微信主窗是否可见（主窗缩到托盘时同样归位非前台子窗）
                            try:
                                park_popout_windows(CFG, log)
                            except Exception:
                                pass
                            if tick % 2 == 1:
                                h = _微信窗口()
                                可见 = False
                                if h:
                                    try:
                                        import win32gui

                                        可见 = bool(win32gui.IsWindowVisible(h))
                                    except Exception:
                                        可见 = False
                                if 可见:
                                    gui = _读gui缓存()
                                    if gui is not None:
                                        # 只读缓存引擎，不在保活线程里新建/激活窗口
                                        u = getattr(gui, "_uia", None)
                                        if u is None:
                                            _recover_uia("保活")
                                        else:
                                            win = None
                                            try:
                                                win = u._find_main()
                                            except Exception:
                                                win = None
                                            if win is None:
                                                _recover_uia("保活")
                        finally:
                            _klock.release()
            except Exception as e:
                log("UIA 保活异常：", repr(e))
            if _stop_event.wait(30):
                break

    def _框里的字():
        """用 UIA 读输入框里的文字。读不到返回 None（表示"不知道"，不是"空"）。

        像素判据会把光标、占位提示、发送按钮都算成"有字"，据此重试会一直空转，
        所以优先问 UIA 要真实文本，读不到才退回像素判断。
        """
        try:
            gui = get_gui()
            uia = _取引擎()
            if uia is None:
                return None
            ctrl = uia._chat_input()
            if ctrl is None:
                return None
            r = uia._read_edit_value(ctrl) if hasattr(uia, "_read_edit_value") else None
            return None if r is None else str(r)
        except Exception:
            return None

    def _清空输入框():
        """发送前把输入框里可能残留的上一条清掉。

        发失败时文字会留在输入框（wechatauto 只校验粘贴、不校验回车），
        下一次任意回车会把这段残渣一起发出去 —— 表现就是同一条发了两遍。
        """
        try:
            框 = _框里的字()
            if 框 is not None and not draft_has_content(框):
                return True
            gui = get_gui()
            uia = _取引擎()
            if uia is None:
                return False
            ctrl = uia._chat_input()
            if ctrl is None:
                return False
            try:
                vp = ctrl.GetValuePattern()
                if vp is not None and str(vp.Value or ""):
                    vp.SetValue("")
                    log("发送前清掉了输入框里的残留")
                    return True
            except Exception:
                pass
            try:
                import win32api
                import win32con as _w32con

                ctrl.SetFocus()
                time.sleep(0.05)
                if not _可动键盘(允许自身=True):
                    log("⏸ 清空输入框前微信未获前台或主人仍在打字，改由延后重排")
                    return False
                try:
                    win32api.keybd_event(0x11, 0, 0, 0)                        # Ctrl down
                    win32api.keybd_event(0x41, 0, 0, 0)                        # A down
                finally:
                    win32api.keybd_event(0x41, 0, _w32con.KEYEVENTF_KEYUP, 0)
                    win32api.keybd_event(0x11, 0, _w32con.KEYEVENTF_KEYUP, 0)  # Ctrl up
                win32api.keybd_event(0x08, 0, 0, 0)                            # Backspace
                win32api.keybd_event(0x08, 0, _w32con.KEYEVENTF_KEYUP, 0)
                log("发送前用键盘清空了输入框残留")
                return True
            except Exception:
                return False
        except Exception:
            return False

    def _主窗草稿门禁(chat, text):
        """主窗输入框是否可能是主人草稿；返回 ``(有草稿, defer_kind, 原因)``。

        只有精确等于本次待发段、或内存确认已发送过的残留才允许清掉；
        读不到输入框（``uia_unready``）与真实草稿（``typing``）严格区分。
        """
        try:
            框 = _框里的字()
        except Exception:
            框 = None
        pending = set()
        try:
            if text:
                pending.update(拆条(text))
                pending.add(str(text))
        except Exception:
            pass
        return classify_main_draft_gate(
            框, pending_texts=pending,
            is_sent_fn=lambda _v: _段已发过(_v, chat),
        )

    def _主窗有主人草稿(chat, text):
        """兼容包装：返回 ``(有草稿, 原因)``。"""
        有草稿, _kind, 原因 = _主窗草稿门禁(chat, text)
        return 有草稿, 原因

    def _kick_enter(最多=3):
        """把卡在输入框里的话踹出去，返回 True 表示框已空。

        根因：wechatauto 的 UIA 发送只校验「文字有没有粘进输入框」，不校验回车
        之后输入框有没有清空。窗口被抢焦点时回车落空，字就留在输入框里，
        而接口已经报了「已操作发送」—— 表现就是「消息卡在输入框没发出去」。

        以前只补一次回车，落空一次就又堵在那里；现在按「框里还有字就继续踹」
        来判：回车三次还清不掉，就回退到 guia 的 click_send（它会 OCR 找到
        「发送」按钮去点，并且每次点完都校验输入框清空）。
        """
        try:
            gui = get_gui()
            for _ in range(最多):
                框 = _框里的字()
                if 框 is not None:
                    if not 框.strip():
                        return True
                else:
                    try:
                        if not gui._input_box_has_text():
                            return True
                    except Exception:
                        break
                # 全局回车会按进当前前台窗口：微信不在前台 / 主人刚开始打字时
                # 绝不按，改走下面的 UIA 定向回车（它只 SetFocus 微信输入框）。
                if not _可动键盘(允许自身=True):
                    log("⏸ 输入框还堵着，但微信不在前台或主人仍在打字，不按全局回车")
                    break
                try:
                    gui._input.key(0x0D)          # VK_RETURN
                except Exception:
                    uia = _取引擎()
                    if uia is None:
                        break
                    e = uia._chat_input()
                    if e is None:
                        break
                    e.SendKeys("{Enter}", waitTime=0.05)
                time.sleep(1.0)
            框 = _框里的字()
            if 框 is not None and not 框.strip():
                return True
            if 框 is None:
                try:
                    if not gui._input_box_has_text():
                        return True
                except Exception:
                    pass
            # 不再点「发送」按钮：那条路要真实移动鼠标（OCR 定位 + 点击），
            # 发消息时鼠标会乱飞，很吓人。改成纯键盘再踹一轮。
            log("输入框还堵着，再踹一轮回车（不碰鼠标）")
            try:
                # 优先用 UIA 元素定向发回车（后台也能用，不挑前台）；
                # 全局回车只在前台窗口是微信时才按，否则会按到主人正在用的窗口上
                uia = _取引擎()
                输入框 = uia._chat_input() if uia is not None else None
                if 输入框 is not None and _可动键盘(允许自身=True):
                    输入框.SendKeys("{Enter}", waitTime=0.05)
                elif 输入框 is not None:
                    log("⏸ 微信不在前台或主人仍在打字，跳过输入框定向回车")
                elif _可动键盘(允许自身=True):
                    _press_enter(2)
                    _press_enter(1, ctrl=True)
                else:
                    log("微信不在前台，跳过全局回车（免得按到别的窗口）")
            except Exception as e:
                log("踹回车失败：%r" % (e,))
            time.sleep(1.2)
            框 = _框里的字()
            if 框 is not None and not 框.strip():
                return True
            log("输入框还是堵着，这条先放弃")
            return False
        except Exception as e:
            log("补回车失败：%r" % (e,))
            return False

    def send_one(item, defer_elapsed_sec=0.0, cancel_event=None):
        try:
            return _send_one_body(item, defer_elapsed_sec=defer_elapsed_sec, cancel_event=cancel_event)
        except _SendLockBusy:
            return {
                "ok": False, "defer": True, "defer_kind": "busy",
                "sendMode": "main_win",
                "说": "上一条发送正在等待 UIA 释放，本条稍后重试",
            }

    def _send_one_body(item, defer_elapsed_sec=0.0, cancel_event=None):
        def _cancelled():
            return bool(cancel_event is not None and cancel_event.is_set())

        if _cancelled():
            return {"ok": False, "cancelled": True, "说": "发送超时取消"}
        text = str(item.get("text") or "").strip()
        chat = str(item.get("chat") or "").strip()
        chat_id = str(item.get("chatId") or "").strip()
        _trace = str(item.get("traceId") or "")
        _outbox_id = str(item.get("id") or "")
        _group_id = str(item.get("groupId") or "")
        images = [str(p) for p in (item.get("images") or []) if p]
        as_sticker = bool(item.get("asSticker")) and bool(CFG.get("表情包转GIF发送", True))
        dual_frame = bool(CFG.get("表情包GIF双帧兼容", True))
        raw_mentions = item.get("mentions") or []
        if isinstance(raw_mentions, str):
            raw_mentions = [raw_mentions]
        raw_mentions = [str(m or "").strip() for m in raw_mentions if str(m or "").strip()][:3]
        # 把每个 @ 目标扩展为 [群名片, 备注/昵称] 候选别名组，提高微信 @ 选人框命中率
        mention_specs = []
        if raw_mentions and (item.get("isGroup") or str(chat_id).endswith("@chatroom")):
            room_key = chat_id if str(chat_id).endswith("@chatroom") else chat
            card_map = 群名片映射(room_key) or {}
            rev_cards = {}
            for card_name, nick in card_map.items():
                if nick and card_name:
                    rev_cards.setdefault(str(nick).strip(), []).append(str(card_name).strip())
            # 直接补扫 _名片表，确保无论传昵称还是传群名片都能双向扩充 [群名片, 昵称]
            if str(room_key).endswith("@chatroom"):
                with _名片锁:
                    room_entries = dict(_名片表.get(room_key) or {})
            else:
                room_entries = {}
            for m_name in raw_mentions:
                cands = []
                for cn in rev_cards.get(m_name, []):
                    if cn not in cands:
                        cands.append(cn)
                for _ent in room_entries.values():
                    if not isinstance(_ent, dict):
                        continue
                    _cn = str(_ent.get("群名片") or "").strip()
                    _nk = str(_ent.get("昵称") or "").strip()
                    if m_name in (_cn, _nk):
                        if _cn and _cn not in cands:
                            cands.insert(0, _cn)
                        if _nk and _nk not in cands:
                            cands.append(_nk)
                if m_name not in cands:
                    cands.append(m_name)
                mention_specs.append(cands)

        # 宿主已统一处理 [表情: 描述] 并下发 images 时，桥接不再二次匹配，
        # 只清掉可能漏剥的标记，避免重复配图或把字面量发进微信。
        # 宿主没给图时，才用桥接本地表情库兜底（未命中仍保留原标记）。
        has_sticker_attach = bool(item.get("asSticker"))
        if images:
            _清后 = re.sub(r"\[表情:\s*[^\]]+\]", "", text).strip()
            if _清后 != text:
                log("宿主已带表情图，桥接清理残留 [表情: ...] 标记")
            text = _清后
        else:
            表情图 = []

            def _repl(m):
                p = find_meme(m.group(1))
                if p:
                    表情图.append(p)
                    return ""
                return m.group(0)

            text = re.sub(r"\[表情:\s*([^\]]+)\]", _repl, text).strip()
            if 表情图:
                has_sticker_attach = True
            images = 表情图 + images

        def _ime_defer(阶段):
            """非快速路径执行抢焦点动作前再确认输入法；命中返回 defer 结果。"""
            if item.get("urgent") or not CFG.get("用户活跃避让", True):
                return None
            active, why = _ime状态()
            if not active:
                return None
            log("⏸ %s前输入法仍活跃（%s），延后：%s" % (阶段, why or "IME", chat))
            log_warn("outbox", "输入法活跃暂缓发送", trace=_trace, event="uia.defer",
                     outboxId=_outbox_id, groupId=_group_id, chat=chat,
                     deferReason="ime", err=str(why or "IME")[:160], ok=False)
            return {
                "ok": False, "defer": True, "defer_kind": "ime",
                "sendMode": "main_win",
                "说": "输入法仍在组合/选词（%s），延后%s" % (why or "IME", 阶段),
            }

        # 兜底：DSH 那边没摘干净的 markdown 图片（只认本机地址），这里再摘一次，
        # 免得微信里收到一串 "![xxx](http://127.0.0.1:...)" 的文字。
        def _摘图(m):
            u = m.group(1)
            if re.match(r"^https?://(127\.0\.0\.1|localhost|\[::1\])(:\d+)?/", u, re.I):
                images.append(u)
                return ""
            return m.group(0)

        text = re.sub(r"!\[[^\]]*\]\((https?://[^)\s]+)\)", _摘图, text).strip()

        # 2026-11-29：「不想接就只回 [不回]」是给模型的沉默信号，不是要发出去的内容。
        # 以前两处判据不一致：宿主「正文含标记就整条丢」（有用的话被吞），这里
        # 「整条正好等于不回才不发」（字面 [不回] 漏进群，04:57:41 就漏过一条）。
        # 现在统一：摘掉标记，剩下照发；摘完是空（或只剩标点）就不发；还带图就只发图。
        if text:
            原text = text
            text, 沉默 = strip_silence(text)
            if 沉默:
                log("这条是 [不回] 的沉默信号，不发送")
                text = ""
                if not images:
                    return {"ok": True, "skipped_silence": True, "说": "跳过（[不回]）"}
            elif text != 原text:
                log("[不回] 摘掉了，剩下的照发：%s" % text[:30])

        if not text and not images:
            return {"ok": False, "说": "空消息"}
        if not chat:
            return {"ok": False, "说": "没指定发给谁（chat 空着）"}
        # 2026-11-29：目标会话不存在就直接丢，别去搜索框里反复搜（刷满屏幕还发不出去）。
        # 返回 ok=False：让宿主日志记成「微信发送失败（原因）」，不再假装成功；
        # 也不会推进兜底游标（真发不出去就该是红的）。
        if not _会话存在(chat):
            log("目标会话不存在，已丢弃：%s" % chat)
            try:
                health.record_block(chat, "目标会话不存在")
            except Exception:
                pass
            return {"ok": False, "说": "目标会话不存在，已丢弃（没去搜索框里瞎搜）"}
        with _send_lock_ctx(4.0), _自发尝试() as _尝试:
            if _cancelled():
                return {"ok": False, "cancelled": True, "说": "发送超时取消"}
            # UIA 坏着的时候整条发送路都不许走：下面 _ensure_wechat_ready / open_chat /
            # 读输入框都会进 wechatauto 的窗口操作，它一失败就退化成坐标盲点、
            # 顺手最小化挡着的窗口 —— 队列里积着几条消息就是每秒两三次的空转。
            if _uia熔断中():
                try:
                    health.record_block(chat, "UIA 熔断中")
                except Exception:
                    pass
                return {"ok": False, "说": "UIA 起不来，先不发（5 分钟内不再试，免得它乱点桌面）"}
            def _尝试独立子窗纯文字快通道():
                """优先走独立子窗 ValuePattern + PostMessage 纯后台发文字（零抢焦点）。"""
                nonlocal text, mention_specs
                if not (CFG.get("优先独立子窗", True) and text):
                    return None
                try:
                    _快子窗们 = _枚举微信独立子窗()
                except Exception:
                    _快子窗们 = []
                _快窗, _快原因 = match_popout_window(
                    _快子窗们, chat, chat_id, _会话别名(chat))
                if _快窗 is not None:
                    _快fg前 = _前台窗口()
                    _快fg是微信 = False
                    try:
                        _快fg是微信 = bool(window_belongs_to_wechat(_快fg前))
                    except Exception:
                        _快fg是微信 = False
                    # 自身发送宽限只对「目标子窗正好在前台」生效：主人在微信主窗
                    # 或别的窗口打字时 idle 是真实用户活动，绝不能被自己刚发完吞掉。
                    _快fg是目标 = False
                    try:
                        _快fg是目标 = bool(
                            _快fg前 and int(_快窗.get("hwnd") or 0) == int(_快fg前))
                    except Exception:
                        _快fg是目标 = False
                    _自发距今 = None
                    try:
                        if _最近自发时间[0] > 0:
                            _自发距今 = max(
                                0.0, (time.monotonic() - _最近自发时间[0]) * 1000.0)
                    except Exception:
                        _自发距今 = None
                    _快草稿 = False
                    if _自发距今 is not None and _自发距今 < 2500:
                        _快草稿 = _独立子窗有草稿(_快窗)
                    # 快通道门禁：前台是微信仍用键鼠 idle（4000ms）；非微信前台只看
                    # 键盘专属 idle（默认 2500ms），晃鼠标不重置，持续按键最多兜底避让 15s。
                    _非微上限 = (
                        max(0.0, float(CFG.get("快通道非微信避让上限秒", 15.0)))
                        if (CFG.get("用户活跃避让", True) and not item.get("urgent"))
                        else None
                    )
                    if CFG.get("用户活跃避让", True) and not item.get("urgent"):
                        _快ime, _快ime原因 = _ime状态()
                        _快idle = _取idle_ms() if _快fg是微信 else _取键盘idle_ms()
                        _在打字, _打字原因 = should_defer_fastpath(
                            _快ime, _快idle, _快fg是微信,
                            fast_idle_ms=_快通道非微信打字阈值(),
                            wechat_idle_ms=_快通道打字阈值(),
                            since_self_send_ms=_自发距今,
                            self_send_grace_ms=2500,
                            draft_active=_快草稿,
                            fg_is_target=_快fg是目标,
                            defer_elapsed_sec=defer_elapsed_sec,
                            max_non_wechat_defer_sec=_非微上限,
                        )
                        if _在打字:
                            log("⏸ 快通道门禁命中（%s｜ime=%s idle=%sms｜fg是微信=%s），"
                                "本条延后，绝不 SetValue/PostMessage：%s" % (
                                    _打字原因, _快ime, _快idle, _快fg是微信, chat))
                            return {
                                "ok": False, "defer": True, "defer_kind": "typing",
                                "说": "主人正在打字/输入法组合（%s），延后发送（零抢焦点）" % _打字原因,
                            }
                        if (not _快fg是微信 and not _快ime
                                and _快idle < _快通道非微信打字阈值()
                                and _非微上限 is not None
                                and float(defer_elapsed_sec or 0.0) >= _非微上限):
                            if _非微上限 <= 0.0:
                                log("⚡ 快通道免避让直发（非微信前台无 IME｜idle=%sms）：%s" % (
                                    _快idle, chat))
                            else:
                                log("⚡ 快通道长时避让保护放行（非微信前台无 IME，已避让 %.0fs ≥ %.0fs｜idle=%sms）：%s" % (
                                    float(defer_elapsed_sec or 0.0), _非微上限, _快idle, chat))
                        if (_自发距今 is not None and _自发距今 < 2500
                                and _快fg是微信 and _快fg是目标
                                and not _快ime and not _快草稿):
                            log("⚡ 快通道自身发送宽限：距上次桥自发 %.0fms，"
                                "idle=%sms 视为自身重置，不误判主人打字：%s" % (
                                    _自发距今, _快idle, chat))
                    _发送遥测("快通道遥测 前", _快fg前)
                    _快结果 = _独立子窗发送(
                        _快窗, text, [], chat, chat_id, allow_focus_fallback=False,
                        since_self_send_ms=_自发距今,
                        mentions=mention_specs,
                        defer_elapsed_sec=defer_elapsed_sec,
                        max_non_wechat_defer_sec=_非微上限,
                        cancel_check=_cancelled,
                        keyboard_idle_ms_fn=_取键盘idle_ms,
                    )
                    if not (_快结果 or {}).get("defer") and (
                        (_快结果 or {}).get("ok") or not (_快结果 or {}).get("need_focus")
                    ):
                        _尝试["活跃"] = True
                    _发送遥测("快通道遥测 后", _快fg前)
                    if _cancelled() or (_快结果 or {}).get("cancelled"):
                        return {"ok": False, "cancelled": True, "说": "发送超时取消"}
                    if (_快结果 or {}).get("defer"):
                        log("⏸ 纯后台快通道写入门禁延后，不落回抢焦点路径：%s" % chat)
                        if isinstance(_快结果, dict):
                            _快结果.setdefault("sendMode", "popout_bg")
                        return _快结果
                    if (_快结果 or {}).get("ok"):
                        log("✅ 独立子窗纯后台已发（免避让｜%s｜%s）：%s" % (
                            chat, _快原因, text[:40]))
                        try:
                            health.record_sent(chat, "popout")
                        except Exception:
                            pass
                        return {"ok": True, "sendMode": "popout_bg"}
                    try:
                        _快段 = 拆条(text) if text else []
                        _快未发 = [
                            s for s in _快段
                            if not (_already_sent(s, chat, within=60) or _段已发过(s, chat))
                        ]
                        if _快段 and not _快未发:
                            log("纯后台快通道文字经查库已发出，跳过后续主流程：%s" % chat)
                            return {"ok": True, "sendMode": "popout_bg"}
                        if _快段 and len(_快未发) < len(_快段):
                            text = "\n".join(_快未发)
                            mention_specs = []
                    except Exception:
                        pass
                    log("ℹ 纯后台快通道未直接吃下（%s），转常规停手避让流程：%s" % (
                        (_快结果 or {}).get("说") or "需焦点", chat))
                return None

            # 方向 0（零抢焦点免避让通道）：纯文字 + 命中独立聊天子窗时，先直接走
            # ValuePattern + 纯后台 PostMessage 回车（不碰焦点/鼠标/剪贴板），主人边打字/打游戏也不受打扰；
            # 先匹配目标独立子窗：无匹配子窗时不跑快通道门禁与虚假放行日志，直接进常规路径。
            if CFG.get("优先独立子窗", True) and text and not images:
                _快兜底 = _尝试独立子窗纯文字快通道()
                if _快兜底 is not None:
                    return _快兜底

            if _cancelled():
                return {"ok": False, "cancelled": True, "说": "发送超时取消"}

            # 全屏游戏/应用自动护航：独立子窗纯后台文字已先放行；走到这里代表需要焦点（发图/主窗/按键），
            # 若前台是全屏游戏或全屏应用，绝不切屏打断；若带图且有独立子窗，先纯后台保底发出文字。
            if not item.get("urgent") and CFG.get("全屏护航", True):
                _is_fs, _fs_app = detect_fullscreen_app(log)
                if _is_fs:
                    if CFG.get("优先独立子窗", True) and text and images:
                        _全屏快文字 = _尝试独立子窗纯文字快通道()
                        if _全屏快文字 is not None:
                            if isinstance(_全屏快文字, dict):
                                _全屏快文字.setdefault("sendMode", "popout_bg")
                            if not _全屏快文字.get("ok"):
                                return _全屏快文字
                            _fs_act = resolve_fullscreen_media_action(
                                text_sent=True,
                                has_images=True,
                                is_sticker=has_sticker_attach,
                                fs_app=_fs_app or "",
                            )
                            if _fs_act.get("ok"):
                                log("🎮 全屏应用运行中（%s），已纯后台发出文字并跳过需焦点的表情图：%s" % (
                                    _fs_app or "全屏窗口", chat))
                                log_warn("outbox", "全屏护航仅发文字", trace=_trace,
                                         event="uia.guard", outboxId=_outbox_id,
                                         groupId=_group_id, chat=chat,
                                         deferReason="fullscreen", ok=True)
                                _fs_act.setdefault("sendMode", "popout_bg")
                                return _fs_act
                            log("🎮 全屏应用运行中（%s），已纯后台发出文字，仅暂缓需焦点的图片：%s" % (
                                _fs_app or "全屏窗口", chat))
                            _fs_act.setdefault("sendMode", "popout_bg")
                            return _fs_act
                    log("🎮 检测到全屏应用（%s），暂缓需要焦点的发送（独立子窗纯文字不受影响）：%s" % (
                        _fs_app or "全屏窗口", chat))
                    log_warn("outbox", "全屏护航暂缓发送", trace=_trace,
                             event="uia.guard", outboxId=_outbox_id, groupId=_group_id,
                             chat=chat, deferReason="fullscreen", ok=False)
                    return {"ok": False, "defer": True, "defer_kind": "fullscreen",
                            "sendMode": "main_win",
                            "说": "全屏应用运行中（%s），暂缓抢焦点发送" % (_fs_app or "全屏")}

            # 锁屏 / 安全桌面护航：主窗切会话与焦点发送在锁屏下必然失效并空转 8 秒 open_chat，
            # 毫秒级识别后直接温和延后，不唤醒主窗也不误标为 typing。
            if not item.get("urgent") and is_desktop_locked(log):
                log("🔒 当前处于锁屏/安全桌面，暂缓主窗发送（跳过 open_chat）：%s" % chat)
                return {"ok": False, "defer": True, "defer_kind": "locked",
                        "说": "桌面已锁定或处于安全桌面，暂缓主窗发送"}

            # 方向 3：主人刚在用键鼠 / 输入法还在组合就先避让等停手（默认 4 秒，最多等 30 秒）；
            # 等满 30 秒仍不满足则延后重排，绝不硬抢焦点打断输入。
            if not item.get("urgent"):
                _, _主人已停手 = _等用户停手(
                    max_wait_sec=30.0, cancel_check=lambda: _cancelled())
                if _cancelled():
                    return {"ok": False, "cancelled": True, "说": "发送超时取消"}
                if not _主人已停手:
                    return {"ok": False, "defer": True, "defer_kind": "typing",
                            "说": "主人仍在持续打字/输入法组合，延后发送（不抢焦点）"}
            # 主窗回退 / 未开独立子窗前，再确认一次输入法不活跃；命中直接 defer，不抢焦点
            if not item.get("urgent") and CFG.get("用户活跃避让", True):
                _主ime, _主ime原因 = _ime状态()
                if _主ime:
                    log("⏸ 主窗路径前输入法仍活跃（%s），延后：%s" % (_主ime原因 or "IME", chat))
                    return {"ok": False, "defer": True, "defer_kind": "ime",
                            "说": "输入法仍在组合/选词，延后切主窗发送"}
            # 方向 1：优先独立子窗直发 —— 不碰主窗、不切会话、不点搜索框
            if CFG.get("优先独立子窗", True):
                try:
                    子窗们 = _枚举微信独立子窗()
                except Exception as e:
                    子窗们 = []
                    log("枚举独立子窗失败（回退主窗）：", repr(e))
                窗, 子窗原因 = match_popout_window(子窗们, chat, chat_id, _会话别名(chat))
                if 窗 is not None:
                    if _cancelled():
                        return {"ok": False, "cancelled": True, "说": "发送超时取消"}
                    log("⚡ 独立子窗直发（跳过主窗切会话）：%s (%s)" % (chat, 子窗原因))
                    _独立含视频 = any(is_video_path(x) for x in (images or []))
                    独立前图时 = _last_image_ts(chat, include_video=_独立含视频)
                    独立结果 = _独立子窗发送(
                        窗, text, images, chat, chat_id,
                        mentions=mention_specs, as_sticker=as_sticker,
                        cancel_check=_cancelled,
                    )
                    if not (独立结果 or {}).get("defer"):
                        _尝试["活跃"] = True
                    _sent_imgs = list((独立结果 or {}).get("sent_images") or [])
                    if _sent_imgs:
                        _登记已发图片(chat, _sent_imgs, 独立前图时)
                    if _cancelled() or (独立结果 or {}).get("cancelled"):
                        return {"ok": False, "cancelled": True, "说": "发送超时取消"}
                    if (独立结果 or {}).get("defer"):
                        log("⏸ 独立子窗写入门禁延后，不落回主窗：%s（%s）" % (
                            chat, (独立结果 or {}).get("说") or "打字/草稿/输入法"))
                        if isinstance(独立结果, dict):
                            独立结果.setdefault("sendMode", "popout_fg")
                        return 独立结果
                    if (独立结果 or {}).get("ok"):
                        log("✅ 独立子窗已发（%s）：%s" % (chat, (text or "（图）")[:40]))
                        # 上面已按 sent_images 登记过一次；这里只补登记尚未登记过的剩余图，
                        # 避免同一张图打印两遍完全相同的「已发图登记引用缓存」日志。
                        _剩余图 = [p for p in (images or []) if p not in _sent_imgs]
                        if _剩余图:
                            _登记已发图片(chat, _剩余图, 独立前图时)
                        try:
                            health.record_sent(chat, "popout")
                        except Exception:
                            pass
                        return {"ok": True, "sendMode": "popout_fg"}
                    _独立原因 = str((独立结果 or {}).get("说") or "")
                    if _独立原因 == "图片全部不可用" and not text:
                        log("⚠ 独立子窗图片全部不可用（纯图消息），不再回退主窗：%s" % chat)
                        return {"ok": False, "sendMode": "popout_fg", "说": "图片全部不可用"}
                    log("⚠ 独立子窗直发失败，回退主窗：%s（%s）" % (
                        _独立原因 or "未知原因", chat))
                    # 已确认发出去的部分不再重发：文字按库逐段核对，图按新增图数裁剪
                    try:
                        段们 = 拆条(text) if text else []
                        未发段 = [
                            s for s in 段们
                            if not (_already_sent(s, chat, within=60) or _段已发过(s, chat))
                        ]
                        文字已全发 = bool(段们) and not 未发段
                    except Exception:
                        段们 = []
                        未发段 = []
                        文字已全发 = False
                    if 文字已全发:
                        text = ""
                    elif 段们 and len(未发段) < len(段们):
                        text = "\n".join(未发段)
                        mention_specs = []
                    图已发 = int((独立结果 or {}).get("图已发") or 0)
                    if 独立前图时 > 0:
                        try:
                            图已发 = max(图已发, min(len(images), _近期新图数(
                                chat, 独立前图时, include_video=_独立含视频)))
                        except Exception:
                            pass
                    if 图已发 > 0:
                        _sent_sub = list((独立结果 or {}).get("sent_images") or [])
                        if _sent_sub:
                            _登记已发图片(chat, _sent_sub, 独立前图时)
                            _rem_sub = list(images)
                            for _sp in _sent_sub:
                                if _sp in _rem_sub:
                                    _rem_sub.remove(_sp)
                            images = _rem_sub
                        else:
                            _登记已发图片(chat, images[:图已发], 独立前图时)
                            images = images[图已发:]
                    if not text and not images:
                        log("独立子窗已发部分经查库确认，不重复发：%s" % chat)
                        try:
                            health.record_sent(chat, "popout-partial")
                        except Exception:
                            pass
                        return {"ok": True, "sendMode": "popout_fg"}
                    if _独立原因 == "图片全部不可用" and not text:
                        log("⚠ 独立子窗文字已发但图片全部不可用，不再回退主窗：%s" % chat)
                        return {"ok": False, "sendMode": "popout_fg", "说": "图片全部不可用", "text_sent": True}
            _主fg前 = _前台窗口()
            if _cancelled():
                return {"ok": False, "cancelled": True, "说": "发送超时取消"}
            # 回退主窗时无法走纯后台真 @：优雅补齐喊名前缀
            if mention_specs and text:
                text = compose_mentions_fallback_text(mention_specs, text)
            _发送遥测("主窗遥测 前", 0)
            _尝试["活跃"] = True
            _固定窗口()          # 每次发之前校验一下：窗口被挪走/改大小就摆回来（差 2px 以内不动）
            窗口快照 = _快照窗口()
            守护 = _守护最小化(窗口快照.get("hwnd")) if 窗口快照.get("iconic") else None
            try:
                # 先不抢前台：同一条会话里连发时，UIA 直接写控件就够了，
                # 把窗口顶上来只会让主人看见它闪。只有要切会话时才摆正窗口。
                _ensure_wechat_ready(前台=False)
                gui = get_gui()
                # 每次发送前重取一次引擎：微信跑久了 accessibility 会假死，
                # 缓存的引擎能收消息却一条也发不出去
                _引擎 = _取引擎()
                # 熔断硬停：UIA 不可用时绝不进 wechatauto 的坐标盲点路径
                if _引擎 is None or _uia熔断中():
                    log("⛔ UIA 不可用/熔断中，中止发送（绝不退化坐标盲点）")
                    try:
                        health.record_block(chat, "UIA 不可用")
                    except Exception:
                        pass
                    return {"ok": False, "说": "UIA 不可用，已中止发送以防乱点鼠标"}
                # 输入框清空已移到目标会话确认 + 草稿门禁之后（M4），绝不误清主人草稿。
                # 已经在目标会话里就别再搜一次 —— open_chat 要点搜索框、输入名字，
                # 这些动作会把最小化的微信拉到前面来（主人就看见窗口突然蹦出来）
                当前会话 = None
                _cur_ok = False
                try:
                    if _引擎 is not None:
                        _hdr_title, _ = _读当前会话标题(_引擎)
                        当前会话 = _清洗会话名(_hdr_title or _引擎.current_chat() or "")
                        _cur_ok, _ = chat_target_matches(当前会话, chat, _会话别名(chat))
                except Exception:
                    当前会话 = None
                    _cur_ok = False
                open_err = None
                切了会话 = (_cur_ok is not True)
                if 切了会话:
                    # 切会话这一下躲不掉：得让窗口在前，open_chat 才点得到搜索框
                    _defer = _ime_defer("切主窗")
                    if _defer:
                        return _defer
                    _ensure_wechat_ready(前台=True)
                    if not item.get("urgent") and is_desktop_locked(log):
                        log("🔒 切主窗前检测到锁屏/安全桌面，跳过 open_chat：%s" % chat)
                        return {"ok": False, "defer": True, "defer_kind": "locked",
                                "说": "桌面已锁定或处于安全桌面，暂缓切主窗"}
                    try:
                        import win32gui as _wg_chk

                        _h_chk = _微信主窗()
                        if _h_chk and (_wg_chk.IsIconic(_h_chk) or not _wg_chk.IsWindowVisible(_h_chk)):
                            log("⏸ 微信主窗未能拉起（仍最小化/隐藏），跳过盲跑 open_chat：%s" % chat)
                            return {"ok": False, "defer": True, "defer_kind": "uia_unready",
                                    "说": "微信主窗未能恢复到桌面，暂缓 open_chat"}
                    except Exception:
                        pass
                    gui = get_gui()
                    _引擎 = _取引擎()
                    if _引擎 is None or _uia熔断中():
                        log("⛔ UIA 不可用/熔断中，中止发送（绝不退化坐标盲点）")
                        return {"ok": False, "说": "UIA 不可用，已中止发送以防乱点鼠标"}
                    try:
                        _open_box = {}

                        def _do_open():
                            try:
                                _open_box["r"] = gui.open_chat(chat)
                            except Exception as _oe:
                                _open_box["e"] = _oe

                        _ot = threading.Thread(target=_do_open, daemon=True)
                        _ot.start()
                        _ot.join(15)
                        if _cancelled():
                            return {"ok": False, "cancelled": True, "说": "发送超时取消"}
                        if _ot.is_alive():
                            open_err = "open_chat 超时(15s)"
                            log("打开会话超时(15s)：%s" % chat)
                        elif "e" in _open_box:
                            open_err = repr(_open_box["e"])
                            log("打开会话失败（待标题复核）：", open_err)
                        elif not _open_box.get("r"):
                            open_err = "open_chat 返回 %r" % (_open_box.get("r"),)
                    except Exception as e:
                        open_err = repr(e)
                        log("打开会话失败（待标题复核）：", repr(e))
                # 防发错群：微信 4.2 主窗输入框 Name 只是占位词「输入」，不能当会话名。
                # 优先读 ChatInfoView / ChatTitleBarMasterView 的真实会话标题控件；
                # 读不到才退回 current_chat() / 输入框 Name（仍过滤占位词）。
                try:
                    e = _引擎._chat_input() if _引擎 is not None else None
                except Exception as exc:
                    e = None
                    log("读取当前会话输入框失败：", repr(exc))
                actual = ""
                _标题诊断 = {
                    "source": "none", "title": "", "automation_id": "",
                    "candidates": [],
                }
                if _引擎 is not None:
                    try:
                        actual, _标题诊断 = _读当前会话标题(_引擎)
                    except Exception as exc:
                        _标题诊断 = {
                            "source": "exception", "title": "",
                            "automation_id": "", "candidates": [],
                            "error": repr(exc),
                        }
                        log("读取当前会话标题异常（按读不到处理）：", repr(exc))
                actual = _清洗会话名(actual)
                # 切会话这一下微信会把自己拉起来（Invoke 会话项时应用自己的行为），
                # 这时候如果立刻按回最小化，新会话的输入框就丢焦点了，字会发不出去。
                # 所以这里让它先露着，等这条发完在 finally 里统一收回去。
                # 窗口最小化时输入框可能丢焦点，这里顺手把焦点还给控件。
                if 切了会话 and e is not None:
                    try:
                        e.SetFocus()
                    except Exception as exc:
                        log("还焦点给输入框失败：", repr(exc))
                ok_target, why_target = chat_target_matches(actual, chat, _会话别名(chat))
                if ok_target is False or (ok_target is None and open_err is not None):
                    log("⛔ 防发错群拦截：%s｜实际=%r｜目标=%s｜open_err=%s" % (
                        why_target, actual, chat, open_err))
                    log_warn("outbox", "防发错群拦截", trace=_trace, event="uia.guard",
                             outboxId=_outbox_id, groupId=_group_id, chat=chat,
                             deferReason="wrong_chat", err=str(why_target)[:160], ok=False)
                    log("   标题诊断：source=%s｜title=%r｜automation_id=%r｜候选=%r" % (
                        _标题诊断.get("source"),
                        _标题诊断.get("title"),
                        _标题诊断.get("automation_id"),
                        _标题诊断.get("candidates")))
                    try:
                        health.record_block(chat, "防发错群：" + why_target)
                    except Exception:
                        pass
                    return {"ok": False, "说": "防发错群拦截：" + why_target}
                if ok_target is None:
                    # UIA 偶发读不到名字，不能因此全线罢工；open_chat 也没报错就告警放行。
                    log("⚠ 防发错群：读不到当前会话名，open_chat 没报错，先放行（目标：%s）" % chat)
                # M4：真正写入前最后一步才清框；先读框，主人真草稿/读不到都延后，
                # 只有空框、placeholder、自身待发残留或库里确认已发残留才允许清。
                _defer = _ime_defer("主窗发送")
                if _defer:
                    return _defer
                _有草稿, _草稿门禁类型, _草稿原因 = _主窗草稿门禁(chat, text)
                if _有草稿 and _草稿门禁类型 == "uia_unready":
                    # 刚切会话/唤醒主窗时 UIA 树可能慢半拍，给 1 次短暂复读缓冲，避免空转重排
                    time.sleep(0.45)
                    _引擎 = _取引擎()
                    _有草稿, _草稿门禁类型, _草稿原因 = _主窗草稿门禁(chat, text)
                if _有草稿:
                    log("⏸ 主窗写入门禁：%s，延后（%s）：%s" % (
                        _草稿原因, _草稿门禁类型 or "typing", chat))
                    return {"ok": False, "defer": True,
                            "defer_kind": _草稿门禁类型 or "typing",
                            "说": "微信主窗 UIA 未就绪，无法确认输入框状态"
                            if _草稿门禁类型 == "uia_unready"
                            else "主窗输入框有非空草稿/无法确认，延后发送"}
                try:
                    _框已清 = _清空输入框()
                except Exception:
                    _框已清 = False
                if not _框已清:
                    log("⏸ 主窗输入框清不空，延后以免发重：%s" % chat)
                    return {"ok": False, "defer": True, "defer_kind": "typing",
                            "说": "主窗输入框清不空，延后发送"}
                发了 = False

                def 带超时(动作, 超时=25):
                    """send_msg 偶尔会卡在 UIA 里不出来，给个上限，别把整条队列堵死。"""
                    盒 = {}

                    def 跑():
                        try:
                            盒["r"] = 动作()
                        except Exception as e:
                            盒["e"] = e

                    t = threading.Thread(target=跑, daemon=True)
                    t.start()
                    t.join(超时)
                    if t.is_alive():
                        return TimeoutError("发送超时")
                    return 盒.get("e") or 盒.get("r")

                def 试(动作, 名字, 重试前=1, 原文=""):
                    """发一次；返回失败（不是抛异常）也要当成失败 —— 窗口没接住时就是这样。"""
                    for 第 in range(重试前 + 1):
                        if _cancelled():
                            return False
                        try:
                            r = 带超时(lambda: 动作(gui))
                        except Exception as e:
                            r = e
                        _ok_res = (
                            r is True
                            or r is None
                            or (isinstance(r, dict) and r.get("ok") is True)
                        )
                        if not isinstance(r, Exception) and _ok_res:
                            return True
                        原因 = ""
                        try:
                            原因 = str(r.get("message") or "") if hasattr(r, "get") else str(r)
                        except Exception:
                            原因 = str(r)
                        # 2026-11-29：不管报什么错，先看库再决定 —— 「操作超时」「库里没确认」
                        # 常常是假警报（微信落库比确认窗口慢），字其实已经到了。
                        # 查到就直接算成功，不再白等重试、也不再补回车（补回车可能发第二遍）。
                        try:
                            已落库 = bool(原文 and _already_sent(原文, chat, within=40))
                        except Exception:
                            已落库 = False
                        if 已落库:
                            log("报错但库里查到了 —— 算发成功：" + 原因[:50])
                            return True
                        # 已经发出去了、只是数据库还没落库 —— 再发一遍就成了两条重复消息
                        if "未确认" in 原因 or "已操作发送" in 原因:
                            # 但字也可能压根没发出去，就卡在输入框里 —— 补一次回车再确认
                            if _kick_enter():
                                time.sleep(1.2)
                                log("已操作发送但库里没确认，补了一次回车：" + 原因[:50])
                            else:
                                log("发出去但库里没确认，不再重发：" + 原因[:50])
                            return True
                        log("第 %d 次%s没成：%s" % (第 + 1, 名字, 原因[:80]))
                        if 第 < 重试前:
                            # 先原地重试；还是不行就重新热激活 UIA（引擎假死时只能这样救），
                            # 最后才把微信拉到前台 —— 平时不抢主人正在用的窗口
                            if 第 == 0:
                                _recover_uia("发送失败")
                            else:
                                _ime_active, _ime_why = detect_ime_active(log)
                                if not _ime_active:
                                    _ensure_wechat_ready(前台=True)
                                else:
                                    log("⏸ 发送重试前输入法仍活跃（%s），不抢前台" % (
                                        _ime_why or "IME"))
                            if not _cancelled():
                                time.sleep(0.6)
                    return False

                if text:
                    # 长内容拆成几条短消息发（一个大气泡读着累）—— 每段不超过 60 字
                    for 一 in 拆条(text):
                        if _cancelled():
                            return {"ok": False, "cancelled": True, "说": "发送超时取消"}
                        # 重试前先看库里：这句话刚发过就不再点第二遍
                        if _段已发过(一, chat):
                            log("这句我发过（内存记录），跳过：%s" % 一[:30])
                            continue
                        if _already_sent(一, chat, within=25):
                            log("这句刚发过，跳过：%s" % 一[:30])
                            _记发过(一, chat)
                            recently_sent.append((clean_text(一), time.time()))
                            continue
                        ok = 试(lambda g, t=一: g.send_msg(t, chat, True), "发文字", 原文=一)
                        if _cancelled():
                            return {"ok": False, "cancelled": True, "说": "发送超时取消"}
                        if not ok and _already_sent(一, chat, within=25):
                            log("接口说失败，但库里查到了 —— 算发成功：%s" % 一[:30])
                            ok = True
                        if not ok:
                            if _cancelled():
                                return {"ok": False, "cancelled": True, "说": "发送超时取消"}
                            # 最后再补一脚：字常常只是卡在输入框里没回车出去
                            if _kick_enter():
                                time.sleep(1.2)
                                if _cancelled():
                                    return {"ok": False, "cancelled": True, "说": "发送超时取消"}
                                if _already_sent(一, chat, within=25):
                                    log("补回车后库里查到了 —— 算发成功：%s" % 一[:30])
                                    ok = True
                        if not ok:
                            if _cancelled():
                                return {"ok": False, "cancelled": True, "说": "发送超时取消"}
                            # UIA 彻底没发出去：先走键盘通道（Ctrl+F 搜会话→粘贴→回车→查库）。
                            # 这条通道也用剪贴板，发完把主人的纯文本剪贴板还回去。
                            _defer = _ime_defer("键盘通道")
                            if _defer:
                                return _defer
                            try:
                                with _clipboard_text_guard():
                                    kb_ok = _keyboard_send(一, chat)
                            except Exception:
                                kb_ok = False
                            if _cancelled():
                                return {"ok": False, "cancelled": True, "说": "发送超时取消"}
                            if kb_ok:
                                log("键盘通道补发成功：%s" % 一[:30])
                                ok = True
                        if not ok:
                            if _cancelled():
                                return {"ok": False, "cancelled": True, "说": "发送超时取消"}
                            # 最后再抢一次前台重试
                            _defer = _ime_defer("前台重试")
                            if _defer:
                                return _defer
                            try:
                                _ensure_wechat_ready(前台=True)
                                time.sleep(0.5)
                            except Exception as e:
                                log("⛔ 前台重试准备窗口失败，立即中止：", repr(e))
                                return {"ok": False, "wrong_chat": True,
                                        "说": "前台重试准备窗口失败，已中止：%r" % (e,)}
                            if _cancelled():
                                return {"ok": False, "cancelled": True, "说": "发送超时取消"}
                            _切核 = _安全切会话并核验(gui, chat)
                            if not _切核.get("ok"):
                                return _切核
                            if 试(lambda g, t=一: g.send_msg(t, chat, True), "发文字（前台重试）", 原文=一):
                                ok = True
                        if _cancelled():
                            return {"ok": False, "cancelled": True, "说": "发送超时取消"}
                        if not ok:
                            _清空gui缓存()             # 下次重建
                            return {"ok": False, "说": "文字没发出去（微信窗口没接住）"}
                        # 发成功也要补回车：wechatauto 只认「粘贴成功」，
                        # 回车落空它照样报成功，字会留在框里。多按几次，
                        # 并兼容微信里「Ctrl+Enter 发送」的设置。
                        # 全局回车只在前台窗口是微信时才按，否则会按到主人正在用的窗口上
                        _框后 = _框里的字()
                        _确认清空 = False
                        if _框后 is not None and not _框后.strip():
                            _确认清空 = True
                        elif _框后 is None:
                            try:
                                if not gui._input_box_has_text():
                                    _确认清空 = True
                            except Exception:
                                _确认清空 = False
                        if _确认清空:
                            log("输入框已确认清空，跳过盲敲全局回车")
                        else:
                            if _可动键盘(允许自身=True):
                                _press_enter(2)
                                _press_enter(1, ctrl=True)
                            else:
                                log("⏸ 发送后微信不在前台/主人仍在打字，跳过全局补回车")
                            _kick_enter()
                        # 拆开发出去的每一条都记账 —— 不然文件传输助手里会被当成主人说的话读回来
                        recently_sent.append((clean_text(一), time.time()))
                        _记发过(一, chat)
                        time.sleep(0.35)
                    recently_sent.append((clean_text(text), time.time()))
                    _记发过(text, chat)
                    STATE["last_send"] = time.time()
                    _标记自发()
                    if len(recently_sent) > 100:
                        del recently_sent[:-100]
                    log("✅ 已发到微信（%s）：%s" % (chat, text[:40]))
                    发了 = True

                临时图 = []
                预处理图 = []
                已发图路径 = []
                已发原图路径 = []
                发图基线时 = _last_image_ts(
                    chat, include_video=any(is_video_path(x) for x in (images or []))
                ) if images else 0

                def 取图(p):
                    q = _localize_image(p)
                    if q and q != p:
                        临时图.append(q)
                    return q

                try:
                    for orig_p in images:
                        if _cancelled():
                            return {"ok": False, "cancelled": True, "说": "发图超时取消"}
                        _defer = _ime_defer("发图")
                        if _defer:
                            if 已发图路径:
                                _登记已发图片(chat, 已发图路径, 发图基线时)
                            if 已发原图路径:
                                _defer["sent_images"] = list(已发原图路径)
                            if text and 发了:
                                _defer["text_sent"] = True
                            return _defer
                        p = 取图(orig_p)
                        if not p:
                            log("⚠ 图拿不到，跳过")
                            continue
                        p, 预处理 = _prepare_image_for_paste(
                            p, as_sticker=as_sticker, dual_frame=dual_frame, cache_dir=_sticker_gif_cache_dir,
                        )
                        if not p:
                            continue
                        if 预处理:
                            预处理图.append(预处理)
                        # 发完文字窗口可能被挡/失焦 —— 发图前把会话和窗口都摆正。
                        # 但刚才要是已经发过文字，窗口和会话都还在这条上，再走全套恢复会白顿一秒多。
                        try:
                            if text:
                                time.sleep(0.25)
                            else:
                                _ensure_wechat_ready(前台=True)
                                time.sleep(0.2)
                        except Exception as e:
                            log("⛔ 发图前准备窗口失败，立即中止：", repr(e))
                            return {"ok": False, "wrong_chat": True,
                                    "说": "发图前准备窗口失败，已中止：%r" % (e,)}
                        _切核 = _安全切会话并核验(gui, chat)
                        if not _切核.get("ok"):
                            return _切核
                        try:
                            if not text:
                                time.sleep(0.4)
                            _标记自发()
                        except Exception:
                            pass
                        _是视频 = is_video_path(orig_p) or is_video_path(p)
                        前图时 = _last_image_ts(chat, include_video=_是视频)
                        if _cancelled():
                            return {"ok": False, "cancelled": True, "说": "发图超时取消"}
                        try:
                            # 发图走剪贴板：只备份纯文本，发完 0.15 秒还回去。
                            with _clipboard_text_guard():
                                ok_img = _send_image_dib(gui, p, chat, allow_static_gif=as_sticker)
                        except Exception as e:
                            log("✗ 发图异常：", repr(e))
                            ok_img = False
                        # 接口返回不可靠（点击被挡掉时它说失败，其实剪贴板粘贴已经发出去了）——
                        # 一律以数据库里有没有新图片为准。前两秒快速查，别让确认本身拖慢下一条。
                        真发了 = False
                        for 第 in range(14):
                            if _cancelled():
                                break
                            if _last_image_ts(chat, include_video=_是视频) > 前图时 + 0.5:
                                真发了 = True
                                break
                            time.sleep(0.35 if 第 < 6 else 1.5)
                        if _cancelled():
                            return {"ok": False, "cancelled": True, "说": "发图等待取消"}
                        if 真发了:
                            if _是视频:
                                if ok_img:
                                    log("🎬 已发视频（%s）：%s" % (chat, os.path.basename(p)))
                                else:
                                    log("🎬 已发视频（%s，接口说失败但库里查到了）：%s" % (
                                        chat, os.path.basename(p)))
                            elif ok_img:
                                log("🖼 已发图（%s）：%s" % (chat, os.path.basename(p)))
                            else:
                                log("🖼 已发图（%s，接口说失败但库里查到了）：%s" % (chat, os.path.basename(p)))
                            已发图路径.append(p)
                            已发原图路径.append(orig_p)
                            发了 = True
                            _标记自发()
                            time.sleep(0.4)
                        else:
                            if _cancelled():
                                return {"ok": False, "cancelled": True, "说": "重试发图超时取消"}
                            # 第一次多半是窗口被抢/被挡 —— 重建窗口再来一次，别直接把图丢掉
                            log("✗ 发图失败，重建窗口重试一次：%s" % p)
                            _清空gui缓存()
                            if _cancelled():
                                return {"ok": False, "cancelled": True, "说": "重试发图超时取消"}
                            _defer = _ime_defer("重试发图")
                            if _defer:
                                if 已发图路径:
                                    _登记已发图片(chat, 已发图路径, 发图基线时)
                                if 已发原图路径:
                                    _defer["sent_images"] = list(已发原图路径)
                                if text and 发了:
                                    _defer["text_sent"] = True
                                return _defer
                            try:
                                _ensure_wechat_ready(前台=True)
                                time.sleep(0.5)
                                gui2 = get_gui()
                            except Exception as e:
                                log("⛔ 重试发图准备窗口失败，立即中止：", repr(e))
                                return {"ok": False, "wrong_chat": True,
                                        "说": "重试发图准备窗口失败，已中止：%r" % (e,)}
                            _切核2 = _安全切会话并核验(gui2, chat)
                            if not _切核2.get("ok"):
                                return _切核2
                            try:
                                time.sleep(0.5)
                                _标记自发()
                                前图时2 = _last_image_ts(chat, include_video=_是视频)
                                with _clipboard_text_guard():
                                    _send_image_dib(gui2, p, chat, allow_static_gif=as_sticker)
                                for 第 in range(12):
                                    if _cancelled():
                                        break
                                    if _last_image_ts(chat, include_video=_是视频) > 前图时2 + 0.5:
                                        真发了 = True
                                        break
                                    time.sleep(1.0)
                            except Exception as e:
                                log("重试发图异常：", repr(e))
                            if _cancelled():
                                return {"ok": False, "cancelled": True, "说": "重试发图等待取消"}
                            if 真发了:
                                if _是视频:
                                    log("🎬 重试后已发视频（%s）：%s" % (chat, os.path.basename(p)))
                                else:
                                    log("🖼 重试后已发图（%s）：%s" % (chat, os.path.basename(p)))
                                已发图路径.append(p)
                                已发原图路径.append(orig_p)
                                发了 = True
                                _标记自发()
                                time.sleep(0.4)
                            else:
                                log("✗ 发图彻底失败（库里还是没有新图）：%s" % p)
                    # 必须在下面 finally 删除临时图之前复制并登记。
                    if 已发图路径:
                        _登记已发图片(chat, 已发图路径, 发图基线时)
                finally:
                    for t in 临时图 + 预处理图:
                        try:
                            os.unlink(t)
                        except Exception:
                            pass

                if not 发了:
                    return {"ok": False, "说": "字和图都没发出去"}
                try:
                    health.record_sent(chat, "main")
                except Exception:
                    pass
                return {"ok": True, "sendMode": "main_win"}
            except Exception as e:
                log("✗ 发送失败（%s）：%s: %r" % (chat, type(e).__name__, e))
                log("  关键栈帧：\n%s" % traceback.format_exc(limit=3).rstrip())
                if not _cancelled():
                    _清空gui缓存()           # 下次重建
                return {"ok": False, "sendMode": "main_win", "说": repr(e)}
            finally:
                if 守护 is not None:
                    守护.set()
                # 无论是否超时取消，必须无条件取消置顶，防主窗永久 HWND_TOPMOST 盖屏
                _取消置顶()
                if not _cancelled():
                    # 后台发送的收尾：原来最小化的继续最小化，前台还给主人原来那个窗口
                    _还原窗口(窗口快照)
                    _主fg后 = _发送遥测("主窗遥测 后", 0)
                    if _主fg前 and _主fg后 != _主fg前 and window_belongs_to_wechat(_主fg后):
                        log("⚠ 常规发送后前台变成微信（%s → %s），请检查是否抢了焦点" % (
                            _主fg前, _主fg后))
                else:
                    # 已取消时也温和还原窗口（restore_window 自身只在安全条件下还焦点）
                    try:
                        _还原窗口(窗口快照)
                    except Exception:
                        pass
    # ---------- 兜底：DSH 那边的会话事件没送到时，直接读会话文件把回复捞出来 ----------
    # 起因：2026-10-27 晚，DSH 重启后 host.js 的 session/event 不再触发，
    #       回复全部卡在 DSH 里发不出去。这里作为独立于事件的一层保险。

    LAST_CHAT = {"chat": os.environ.get('DSH_BRIDGE_DEFAULT_CHAT') or '', "ts": 0.0}
    FALLBACK_STATE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fallback_state.json')
    # 会话目录按「最近改动过的那个」自动找，不写死具体会话名
    def _找会话根() -> str:
        home = os.environ.get('DSH_HOME') or os.path.join(os.path.expanduser('~'), '.dsh')
        base = os.path.join(home, 'sessions')
        try:
            dirs = [os.path.join(base, d) for d in os.listdir(base)]
            dirs = [d for d in dirs if os.path.isdir(d)]
            if dirs:
                return max(dirs, key=lambda p: os.path.getmtime(p))
        except Exception:
            pass
        return base

    SESS_ROOT = _找会话根()
    # 兜底通道：2026-10-28 起默认关闭。它读会话文件猜「这句回复该发给谁」，
    # 猜错就会把私聊内容发进群、或者把同一句重发两遍（当天出了两次事故）。
    # 想要它回来：设环境变量 DSH_BRIDGE_NO_FALLBACK=0。
    FALLBACK_OFF = os.environ.get('DSH_BRIDGE_NO_FALLBACK', '1') != '0'

    def _读兜底游标():
        try:
            with open(FALLBACK_STATE, 'r', encoding='utf-8') as f:
                return int((json.load(f) or {}).get('seq') or 0)
        except Exception:
            return 0

    def _写兜底游标(n):
        tmp = FALLBACK_STATE + ".tmp"
        try:
            with open(tmp, 'w', encoding='utf-8') as f:
                json.dump({'seq': int(n)}, f)
                f.flush()
                try:
                    os.fsync(f.fileno())
                except Exception:
                    pass
            os.replace(tmp, FALLBACK_STATE)
        except Exception:
            try:
                if os.path.exists(tmp):
                    os.unlink(tmp)
            except Exception:
                pass

    def _最新会话文件():
        best, best_t = None, 0.0
        root = _找会话根()
        try:
            for d in os.listdir(root):
                p = os.path.join(root, d, 'session.v4.jsonl.zstd')
                if os.path.exists(p):
                    t = os.path.getmtime(p)
                    if t >= best_t:
                        best_t, best = t, p
        except Exception:
            pass
        return best

    _FB_CACHE = {'key': None, 'res': None}

    def 兜底捞回复():
        p = _最新会话文件()
        if not p:
            return None
        try:
            mt = os.path.getmtime(p)
        except Exception:
            return None
        key = (p, mt, _读兜底游标())
        if _FB_CACHE['key'] == key:
            return _FB_CACHE['res']
        res = _解析兜底(p)
        _FB_CACHE['key'] = key
        _FB_CACHE['res'] = res
        return res

    def _提取兜底聊天名(o):
        """从微信来源的会话事件里提取目标聊天名；提取不到返回空串（绝不盲猜）。"""
        try:
            data = (o or {}).get('data') or {}
            src = data.get('source') or {}
            keys = (
                'chat', 'chatName', 'chat_name', 'chatTitle', 'chat_title',
                'displayName', 'display_name', 'name', 'title', 'username',
                'chatId', 'chat_id', 'target', 'from',
            )
            subkeys = ('chat', 'chatName', 'chat_name', 'name', 'title',
                       'displayName', 'display_name', 'username')
            for container in (src, data):
                if not isinstance(container, dict):
                    continue
                for key in keys:
                    val = container.get(key)
                    if isinstance(val, str) and val.strip():
                        return val.strip()
                    if isinstance(val, dict):
                        for sk in subkeys:
                            sv = val.get(sk)
                            if isinstance(sv, str) and sv.strip():
                                return sv.strip()
        except Exception:
            pass
        return ""

    def _解析兜底(p):
        """找最后一条「来自微信」的用户消息之后的那句回复。本地聊的不算。"""
        try:
            import zstandard
        except Exception:
            return None
        _MAX_FB_BYTES = 16 * 1024 * 1024
        try:
            with open(p, 'rb') as f:
                reader = zstandard.ZstdDecompressor().stream_reader(f)
                chunks = []
                total = 0
                while True:
                    chunk = reader.read(256 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > _MAX_FB_BYTES:
                        return None
                    chunks.append(chunk)
                raw = b''.join(chunks)
        except Exception:
            return None
        last_user = None
        last_chat = ""
        last_asst = None
        for line in raw.decode('utf-8', 'replace').splitlines():
            if len(line) < 24 or '"type"' not in line:
                continue
            try:
                o = json.loads(line)
            except Exception:
                continue
            t = o.get('type')
            if t == 'user/message':
                src = (o.get('data') or {}).get('source') or {}
                k = src.get('kind')
                if k == 'wechat':
                    last_user = o
                    last_chat = _提取兜底聊天名(o)
                    last_asst = None          # 只看这条微信消息之后的回复
                elif k == 'user':
                    last_user = None          # 有人在本机聊天，那一轮的风头过了
                    last_chat = ""
                    last_asst = None
            elif t == 'assistant/message' and last_user is not None:
                d = o.get('data') or {}
                body = (d.get('message') or {}).get('content') or []
                txt = ''.join(x.get('text') or '' for x in body if x.get('type') == 'text').strip()
                if txt:
                    last_asst = (o.get('seq') or 0, txt)
        if not last_user or not last_asst:
            return None
        if not last_chat:
            log("兜底：无法从微信来源事件提取目标聊天名，跳过不盲猜发送")
            return None
        seq_u = last_user.get('seq') or 0
        seq_a, txt_a = last_asst
        if seq_a <= seq_u or seq_a <= _读兜底游标():
            return None
        return {'seq': seq_a, 'text': txt_a, 'chat': last_chat}

    def outbox_loop():
        _长轮询 = int(CFG.get("长轮询秒", 20) or 0)
        if _长轮询 > 0:
            log("出站轮询已启动（长轮询 %d 秒，宿主上限 25 秒）" % _长轮询)
        else:
            log("出站轮询已启动（每 %.0f 秒）" % POLL_SEC)

        # 预热：第一次 get_gui()/取 UIA 引擎会把微信窗口短暂恢复一下（要建控件树），
        # 放在这里提前建好，免得真发消息时才闪那一下。
        def _预热():
            try:
                mh = _微信窗口()
                main_visible = True
                main_iconic = False
                if mh:
                    try:
                        import win32gui
                        main_visible = bool(win32gui.IsWindowVisible(mh))
                        main_iconic = bool(win32gui.IsIconic(mh))
                    except Exception:
                        main_visible = True
                        main_iconic = False
                if mh and should_skip_tray_main_prewarm(CFG, main_visible, main_iconic):
                    log_info("bridge", "微信主窗当前%s，启动 UIA 预热跳过强拉主窗（独立子窗模式下按需唤醒）" % (
                        "最小化在任务栏" if main_visible else "收在托盘中"
                    ))
                    return
                with _send_lock_ctx(15.0):
                    _取引擎()
                log("UIA 引擎预热完成")
            except Exception as e:
                log("UIA 预热失败：", repr(e))

        threading.Thread(target=_预热, daemon=True).start()

        def _确认(item, ok, 说, group_id="", drop=False, send_mode="",
                  send_cost_ms=0.0, defer_count=0, defer_reason=""):
            """ack 带上 id / groupId，宿主才能取消同批剩余拆条并决定私聊重试。

            ``drop=True`` 用于「同组头条已放弃」的尾巴：用 ok=True + dropped=True
            标记为已处理，避免宿主把它当成私聊失败再重试，发出残句。
            """
            _trace = str((item or {}).get("traceId") or "")
            payload = {
                "id": item.get("id") or "",
                "ok": bool(ok),
                "chat": item.get("chat"),
                "batchId": item.get("batchId") or "",
                "groupId": group_id or item.get("groupId") or "",
                "说": 说 or "",
                "traceId": _trace,
                "sendMode": str(send_mode or ""),
                "sendCostMs": round(float(send_cost_ms or 0.0), 1),
                "deferCount": int(defer_count or 0),
                "deferReason": str(defer_reason or ""),
            }
            if drop:
                payload.update({
                    "ok": True, "dropped": True, "chat": "", "batchId": "",
                })
            _ack_t0 = time.time()
            try:
                _http_json_traced("/dsh-wechat-bridge/outbox/ack", payload,
                                  trace_id=_trace)
                log_debug("outbox", "ACK 上报完成", trace=_trace, event="outbox.ack_post",
                          outboxId=payload.get("id"), groupId=payload.get("groupId"),
                          ok=bool(ok), costMs=round((time.time() - _ack_t0) * 1000.0, 1))
            except Exception as _exc:
                log_warn("outbox", "ACK 上报失败", trace=_trace, event="outbox.ack_post",
                         exc=_exc, outboxId=payload.get("id"),
                         groupId=payload.get("groupId"), ok=False,
                         costMs=round((time.time() - _ack_t0) * 1000.0, 1))

        延迟待发 = []  # [{"item": item, "retries": n, "first_defer_at": ts, "until": ts}]
        # 头条延后超限后被整组放弃的 groupId（跨轮记忆，避免后续尾巴残句漏发）
        已放弃组 = {}

        while not _stop_event.is_set():
            # 已放弃组只记 10 分钟，防止 groupId 复用后误伤
            _now_gc = time.time()
            for _gid in list(已放弃组.keys()):
                if _now_gc - float(已放弃组.get(_gid) or 0) > 600:
                    已放弃组.pop(_gid, None)
            if not SEND_ENABLED:
                if _stop_event.wait(POLL_SEC):
                    break
                continue

            # 每轮重新读配置：设置页把长轮询改成 0 时 30 秒内退回短轮询；
            # 若有因为主人打字暂缓的消息，短轮询尽快复查，不等满 20 秒长轮询。
            wait = 0 if 延迟待发 else int(CFG.get("长轮询秒", 20) or 0)
            if wait > 0:
                path = "/dsh-wechat-bridge/outbox?wait=%d" % wait
                timeout = wait + 10
            else:
                path = "/dsh-wechat-bridge/outbox"
                timeout = 20
            request_started = time.time()
            r = {}
            try:
                r = http_json(path, timeout=timeout)
                _poll_cost = round((time.time() - request_started) * 1000.0, 1)
                if not r.get("ok"):
                    # 网络/宿主失败才退避；长轮询成功但空结果要立刻发起下一轮
                    log_warn("outbox", "出站轮询失败", event="outbox.poll",
                             count=0, waitSec=wait, costMs=_poll_cost,
                             err=str(r.get("说") or "无应答")[:200])
                    log("出站轮询失败：%s" % (r.get("说") or "无应答"))
                    time.sleep(2.0 if wait > 0 else POLL_SEC)
                    continue
                log_debug("outbox", "出站轮询完成", event="outbox.poll",
                          count=len(r.get("消息") or []), waitSec=wait,
                          costMs=_poll_cost)

                # 2026-11-30：宿主把「[不回] / 实际发言」反馈挂在 /outbox 响应里带回。
                # 老宿主没有这个字段 → 空列表，行为跟改造前一样。
                try:
                    _应用桥接反馈(r.get("反馈") or [])
                except Exception:
                    log("处理批反馈出错：", traceback.format_exc(limit=2))

                now_loop = time.time()
                到期延后 = []
                剩余延后 = []
                for entry in 延迟待发:
                    if now_loop >= float(entry.get("until") or 0):
                        到期延后.append(entry)
                    else:
                        剩余延后.append(entry)
                延迟待发 = 剩余延后

                # 仍在延后的 groupId / chat：新拉到的同组拆条或同聊天非紧急消息必须排在原消息后面，防止乱序插队
                组等待 = {}
                聊天等待 = {}
                for e in 剩余延后:
                    _eitem = e.get("item") or {}
                    _gid = str(_eitem.get("groupId") or "").strip()
                    _uchat = str(_eitem.get("chat") or "").strip()
                    _until = float(e.get("until") or 0)
                    if _gid and _gid not in 已放弃组:
                        _info = 组等待.setdefault(_gid, {"until": _until})
                        _info["until"] = max(float(_info.get("until") or 0), _until)
                    if _uchat and not _eitem.get("urgent"):
                        聊天等待[_uchat] = max(float(聊天等待.get(_uchat) or 0), _until)

                本轮队列 = [
                    (e["item"], int(e.get("retries") or 0),
                     float(e.get("first_defer_at") or 0.0),
                     str(e.get("defer_reason") or ""))
                    for e in 到期延后
                ]
                for it in (r.get("消息") or []):
                    _gid = str(it.get("groupId") or "").strip()
                    _ichat = str(it.get("chat") or "").strip()
                    if _gid and _gid in 已放弃组:
                        log("⏸ 同组头条延后超时已放弃，跳过剩余（groupId=%s）：%s" % (
                            _gid, str(it.get("text") or "")[:30]))
                        _确认(it, False, "同组头条延后超时，放弃剩余", _gid,
                              drop=True)
                        continue
                    if _gid and _gid in 组等待:
                        _until = float(组等待[_gid].get("until") or 0)
                        延迟待发.append({
                            "item": it, "retries": 0,
                            "first_defer_at": 0.0, "until": _until,
                            "defer_reason": "group_order",
                        })
                        log("⏸ 同组前条仍在延后，按原顺序排队（groupId=%s）：%s" % (
                            _gid, str(it.get("text") or "")[:30]))
                        continue
                    if _ichat and not it.get("urgent") and _ichat in 聊天等待:
                        _until = float(聊天等待[_ichat] or 0)
                        延迟待发.append({
                            "item": it, "retries": 0,
                            "first_defer_at": 0.0, "until": _until,
                            "defer_reason": "chat_order",
                        })
                        log("⏸ 同聊天前条仍在延后，按序排队防插队（%s）：%s" % (
                            _ichat, str(it.get("text") or "")[:30]))
                        continue
                    本轮队列.append((it, 0, 0.0, ""))

                这一批发过了 = False
                失败组 = set()       # groupId -> 已有一条失败，剩余拆条不再发
                本轮延后组 = {}      # groupId -> 头条本轮延后的下一次 until
                本轮延后聊天 = {}    # chat -> 同聊天本轮延后的下一次 until（防后条插队）
                组内序号 = {}        # 老宿主没给 groupIndex 时按本轮出现顺序补
                for item, 延后次数, 首次延后, 上次延后原因 in 本轮队列:
                    gid = str(item.get("groupId") or "").strip()
                    item_chat = str(item.get("chat") or "").strip()
                    _trace = str(item.get("traceId") or "")
                    _outbox_id = str(item.get("id") or "")

                    # 同组头条已延后超限放弃：后续拆条一并 ack 失败，绝不发残句
                    if gid and gid in 已放弃组:
                        log("⏸ 同组头条已放弃，跳过剩余拆条（groupId=%s）：%s" % (
                            gid, str(item.get("text") or "")[:30]))
                        _确认(item, False, "同组头条延后超时，放弃剩余", gid,
                              drop=True)
                        continue

                    # 同组头条本轮仍在延后：后续拆条绝不抢跑，按序追加回延迟队列
                    if gid and gid in 本轮延后组:
                        _until = float(本轮延后组[gid].get("until") or 0)
                        延迟待发.append({
                            "item": item, "retries": 0,
                            "first_defer_at": 0.0, "until": _until,
                            "defer_reason": "group_order",
                        })
                        log("⏸ 同组头条仍在延后，后续拆条按序等待（groupId=%s）：%s" % (
                            gid, str(item.get("text") or "")[:30]))
                        continue

                    # 同聊天已有前一条在本轮延后：非紧急后续消息同样按序排队防乱序
                    if item_chat and not item.get("urgent") and item_chat in 本轮延后聊天:
                        _until = float(本轮延后聊天[item_chat] or 0)
                        延迟待发.append({
                            "item": item, "retries": 0,
                            "first_defer_at": 0.0, "until": _until,
                            "defer_reason": "chat_order",
                        })
                        log("⏸ 同聊天前条本轮延后，后续消息按序等待（%s）：%s" % (
                            item_chat, str(item.get("text") or "")[:30]))
                        continue

                    # 同一批拆条：前一条失败 → 跳过剩余半截话，逐条上报失败
                    if gid and gid in 失败组:
                        log("同批拆条上一条失败，跳过剩余（groupId=%s）：%s" % (
                            gid, str(item.get("text") or "")[:30]))
                        _确认(item, False, "同批前一条发送失败，跳过剩余拆条", gid)
                        continue

                    # 第 2 条及以后模拟真人打字停顿：优先宿主给的 typingDelayMs，
                    # 没有或为 0 时用 wx_ops.calc_typing_delay 兜底。
                    try:
                        raw_index = item.get("groupIndex")
                        index = int(raw_index) if raw_index is not None \
                            else int(组内序号.get(gid, 0))
                    except Exception:
                        index = int(组内序号.get(gid, 0))
                    try:
                        raw_delay = max(0.0, float(item.get("typingDelayMs") or 0)) / 1000.0
                    except Exception:
                        raw_delay = 0.0
                    # 宿主明确给了正停顿就是拆条后继，别因为没带 groupIndex 漏掉
                    if index <= 0 and raw_delay > 0:
                        index = 1
                    if gid:
                        组内序号[gid] = max(int(组内序号.get(gid, 0)), index + 1)
                    if should_apply_pacing_delay(延后次数, item.get("urgent")):
                        if index > 0:
                            delay = raw_delay if raw_delay > 0 \
                                else calc_typing_delay(item.get("text") or "")
                            if delay > 0:
                                log("拟人停顿 %.1f 秒（拆条第 %d 条）" % (delay, index + 1))
                                if _stop_event.wait(delay):
                                    break
                        elif index == 0:
                            # 群聊首条也加轻量阅读+打字拟人停顿（带随机抖动），避免模型回完 1 秒准点秒弹
                            if str(item.get("chat") or "") in (CFG.get("批量群") or []):
                                first_delay = calc_reply_pacing_delay(
                                    item.get("text") or "",
                                    jitter=random.uniform(-0.25, 0.25),
                                )
                                if first_delay > 0:
                                    log("拟人停顿 %.1f 秒（群聊首条打字）" % first_delay)
                                    if _stop_event.wait(first_delay):
                                        break

                    # ⭐ 发送放进子线程带超时：微信窗口被最小化/被抢焦点时，UIA 有可能一直等下去，
                    #    以前就这么把整条出站循环堵死了 —— 后面的消息全卡在这儿不发。
                    _guard_wait = _send_guard_wait_seconds()
                    if _guard_wait > 0:
                        _now_guard = time.time()
                        _guard_attempt = int(延后次数 or 0) + 1
                        _guard_first = 首次延后 or _now_guard
                        _guard_elapsed = max(0.0, _now_guard - _guard_first)
                        if _guard_elapsed >= 180.0 or _guard_attempt > 30:
                            log_warn("outbox", "发送熔断延后超时，放弃本条并 ACK 失败", trace=_trace,
                                     event="uia.defer", outboxId=_outbox_id,
                                     groupId=gid, chat=item_chat, ok=False,
                                     deferCount=_guard_attempt,
                                     deferReason="send_guard", costMs=0.0)
                            log("⚠ 发送熔断冷却累计超限（累计 %.0fs，第 %d 次），放弃本条并清理同组尾巴：%s" % (
                                _guard_elapsed, _guard_attempt, str(item.get("chat") or "")))
                            _确认(item, False,
                                  "发送熔断冷却延后超时（累计 %.0fs，%d 次）：%s" % (
                                      _guard_elapsed, _guard_attempt, str(item.get("说") or "")),
                                  gid, send_mode="", send_cost_ms=0.0,
                                  defer_count=_guard_attempt,
                                  defer_reason="send_guard")
                            if gid:
                                已放弃组[gid] = _now_guard
                                _keep = []
                                for _e in 延迟待发:
                                    _egid = str((_e.get("item") or {}).get("groupId") or "").strip()
                                    if _egid == gid:
                                        _确认(_e["item"], False,
                                              "同组头条延后超时，放弃剩余", gid,
                                              drop=True)
                                    else:
                                        _keep.append(_e)
                                延迟待发 = _keep
                                失败组.add(gid)
                            continue
                        _until = _now_guard + min(30.0, max(2.0, _guard_wait))
                        延迟待发.append({
                            "item": item,
                            "retries": _guard_attempt,
                            "first_defer_at": _guard_first,
                            "until": _until,
                            "defer_reason": "send_guard",
                        })
                        log_warn("outbox", "发送熔断冷却暂缓", trace=_trace,
                                 event="uia.defer", outboxId=_outbox_id,
                                 groupId=gid, chat=item_chat, ok=False,
                                 deferCount=int(延后次数 or 0),
                                 deferReason="send_guard", costMs=0.0)
                        if gid:
                            本轮延后组[gid] = {"until": _until}
                        if item_chat and not item.get("urgent"):
                            本轮延后聊天[item_chat] = max(
                                float(本轮延后聊天.get(item_chat) or 0), _until)
                        log("⏸ 发送熔断冷却中（还需 %.1fs），本条暂缓、绝不并发抢窗前条：%s" % (
                            _guard_wait, str(item.get("chat") or "")))
                        continue
                    结果盒 = {}
                    _cancel_ev = threading.Event()
                    _累计延后秒 = max(0.0, time.time() - 首次延后) if 首次延后 else 0.0
                    _send_t0 = time.time()

                    def 干(条=item, 延后秒=_累计延后秒, 取消=_cancel_ev):
                        try:
                            结果盒["r"] = send_one(条, defer_elapsed_sec=延后秒, cancel_event=取消)
                        except Exception as e:  # noqa: BLE001
                            结果盒["e"] = e

                    线 = threading.Thread(target=干, daemon=True)
                    线.start()
                    _send_timeout = min(180, 75 + 25 * len((item or {}).get("images") or []))
                    线.join(timeout=_send_timeout)
                    if 线.is_alive():
                        _cancel_ev.set()
                        try:
                            gui_box["gui"] = None
                        except Exception:
                            pass
                        send_guard["stuck_thread"] = 线
                        send_guard["cooldown_until"] = time.time() + 30.0
                        log("⚠ 健康告警：发送超时（>%ds，微信窗口多半卡住了），已取消并熔断冷却 30s；"
                            "绝不换锁并发抢窗，等待旧线程退出" % _send_timeout)
                        try:
                            线.join(timeout=1.0)
                        except Exception:
                            pass
                        if not 线.is_alive():
                            send_guard["stuck_thread"] = None
                        res = {"ok": False, "说": "发送超时（窗口卡住，已熔断冷却）"}
                    elif "r" in 结果盒:
                        res = 结果盒["r"]
                    else:
                        res = {"ok": False, "说": str(结果盒.get("e"))}
                    _uia_cost_ms = round((time.time() - _send_t0) * 1000.0, 1)
                    _send_mode = str((res or {}).get("sendMode") or "main_win")
                    _res_defer_reason = str((res or {}).get("defer_kind") or "")
                    if res.get("defer"):
                        log_warn("outbox", "UIA 发送延后", trace=_trace, event="uia.defer",
                                 outboxId=_outbox_id, groupId=gid, chat=item_chat,
                                 sendMode=_send_mode, sendCostMs=_uia_cost_ms,
                                 deferCount=int(延后次数 or 0) + 1,
                                 deferReason=_res_defer_reason or "typing",
                                 err=str(res.get("说") or "")[:200], ok=False)
                    elif res.get("ok"):
                        log_info("outbox", "UIA 发送成功", trace=_trace, event="uia.send",
                                 outboxId=_outbox_id, groupId=gid, chat=item_chat,
                                 sendMode=_send_mode, sendCostMs=_uia_cost_ms,
                                 deferCount=int(延后次数 or 0),
                                 deferReason=str(上次延后原因 or ""), ok=True)
                    else:
                        log_error("outbox", "UIA 发送失败", trace=_trace, event="uia.send",
                                  outboxId=_outbox_id, groupId=gid, chat=item_chat,
                                  sendMode=_send_mode, sendCostMs=_uia_cost_ms,
                                  deferCount=int(延后次数 or 0),
                                  deferReason=str(上次延后原因 or _res_defer_reason),
                                  err=str(res.get("说") or "")[:200], ok=False, exc=False)

                    if res.get("defer"):
                        _sent_imgs = res.get("sent_images") or []
                        if _sent_imgs and isinstance(item, dict) and isinstance(item.get("images"), list):
                            _rem_imgs = list(item["images"])
                            for _si in _sent_imgs:
                                if _si in _rem_imgs:
                                    _rem_imgs.remove(_si)
                            item = dict(item, images=_rem_imgs)
                        if res.get("text_sent") and isinstance(item, dict):
                            item = dict(item, text="", mentions=[])
                        # 渐进退避防丢：3s → 4s → 5s → 6s → 8s 封顶，
                        # 默认最多等 180 秒 / 30 次；绝不再 3 次 ×3 秒就丢消息。
                        _now = time.time()
                        _first = 首次延后 or _now
                        _plan = calc_defer_retry(
                            延后次数 + 1, _now - _first,
                            str(res.get("defer_kind") or "typing"),
                        )
                        if _plan["retry"]:
                            _new = 延后次数 + 1
                            _until = _now + float(_plan["delay"])
                            延迟待发.append({
                                "item": item, "retries": _new,
                                "first_defer_at": _first,
                                "until": _until,
                                "defer_reason": _res_defer_reason or "typing",
                            })
                            if gid:
                                # 同组后续拆条统一等这个时间点，绝不抢跑
                                本轮延后组[gid] = {"until": _until}
                            if item_chat and not item.get("urgent"):
                                本轮延后聊天[item_chat] = max(float(本轮延后聊天.get(item_chat) or 0), _until)
                            log("⏸ 本条暂缓发送（第 %d 次延后｜累计 %.0fs｜%.0fs 后重试｜%s）：%s" % (
                                _new, _now - _first, float(_plan["delay"]),
                                res.get("defer_kind") or "typing",
                                str(item.get("chat") or "")))
                            continue
                        log("⚠ 延后已超上限，放弃本条并告警（累计 %.0fs/%d 次｜%s）：%s" % (
                            _now - _first, 延后次数 + 1,
                            res.get("说") or res.get("defer_kind") or "延后",
                            str(item.get("chat") or "")))
                        _确认(item, False,
                              "延后超时（累计 %.0fs，%d 次）：%s" % (
                                  _now - _first, 延后次数 + 1,
                                  res.get("说") or "打字/输入法/全屏护航"),
                              gid, send_mode=_send_mode, send_cost_ms=_uia_cost_ms,
                              defer_count=延后次数 + 1,
                              defer_reason=_res_defer_reason or "typing")
                        if gid:
                            # 整组放弃：清掉已排队的尾巴，并跨轮记住，避免残句
                            已放弃组[gid] = _now
                            _keep = []
                            for _e in 延迟待发:
                                _egid = str((_e.get("item") or {}).get("groupId") or "").strip()
                                if _egid == gid:
                                    _确认(_e["item"], False,
                                          "同组头条延后超时，放弃剩余", gid,
                                          drop=True)
                                else:
                                    _keep.append(_e)
                            延迟待发 = _keep
                            失败组.add(gid)
                        continue

                    _确认(item, res.get("ok"), res.get("说", ""), gid,
                          send_mode=_send_mode, send_cost_ms=_uia_cost_ms,
                          defer_count=延后次数,
                          defer_reason=(_res_defer_reason or str(上次延后原因 or "")))
                    if res.get("ok") and not res.get("skipped_silence"):
                        这一批发过了 = True
                        # 真发出去才算「小鲸鱼实际发言」：热聊窗口开始计时，[不回] 退避归零
                        try:
                            _记发言(str(item.get("chat") or ""), str(item.get("batchId") or ""), continue_chat=bool(item.get("continueChat")))
                        except Exception:
                            log("记实际发言出错：", traceback.format_exc(limit=2))
                    elif not res.get("ok") and gid:
                        失败组.add(gid)

                # 主通道真发出去的那条，把兜底游标一起推过去 —— 否则库里的时间窗一过，
                # 兜底会把同一句再捞出来重复发一遍（就是「发图就重复」的老毛病）
                if 这一批发过了 and 本轮队列:
                    try:
                        捞2 = 兜底捞回复()
                        if 捞2:
                            待比2 = re.sub(r"\[表情:\s*[^\]]+\]", "", 捞2["text"]).strip()
                            if 待比2 and _already_sent(
                                    待比2, 捞2.get("chat") or LAST_CHAT.get("chat") or "", within=180):
                                _写兜底游标(捞2["seq"])
                                log("兜底游标跟主通道同步：seq=%s" % 捞2["seq"])
                    except Exception:
                        pass
                if (not FALLBACK_OFF and not r.get("消息") and not 延迟待发
                        and _send_guard_wait_seconds() <= 0):
                    try:
                        捞 = 兜底捞回复()
                    except Exception:
                        捞 = None
                    if 捞:
                        聊天 = str(捞.get("chat") or "").strip()
                        if not 聊天:
                            log("兜底：无法提取目标聊天名，跳过不盲猜发送")
                        # ⭐ 串台防护：只有「刚刚」来过微信消息，兜底才认这句回复是给它的。
                        # 之前是永远拿 LAST_CHAT，结果主人在 Web 里跟我聊、我回的私聊内容
                        # 被兜底当成「对群里那条老消息的回复」，整段发进了群（2026-10-28 16:19）。
                        过期 = (time.time() - float(LAST_CHAT.get("ts") or 0)) > 90
                        if 聊天 and 过期:
                            log("兜底：最后一条微信消息在 90 秒前，这句回复不归它，跳过（防串台）")
                            聊天 = ""
                        if 聊天:
                            log("兜底：会话事件没送到，直接捞到一句回复（seq=%s）" % 捞["seq"])
                            # 兜底只补「主通道真没送到」的：已经发过的绝不能再发一遍（会重复两遍文字+图）
                            待比 = re.sub(r"\[表情:\s*[^\]]+\]", "", 捞["text"]).strip()
                            已发过 = False
                            try:
                                if 待比:
                                    已发过 = _already_sent(待比, 聊天, within=120)
                                else:
                                    已发过 = _image_sent_recently(聊天, time.time() - 120)
                            except Exception:
                                已发过 = False
                            if 已发过:
                                log("兜底：这句微信里已经发过了，不重复发，只推进游标")
                                _写兜底游标(捞["seq"])
                            else:
                                兜底结果 = {"ok": False, "说": "未发"}
                                try:
                                    兜底结果 = send_one({"chat": 聊天, "text": 捞["text"], "images": []})
                                except Exception as e:  # noqa: BLE001
                                    log("兜底发送失败：%r" % (e,))
                                if 兜底结果.get("ok"):
                                    _写兜底游标(捞["seq"])
                                    time.sleep(0.5)
                # 收窗口交给 send_one 的 _还原窗口：原来最小化的继续最小化，
                # 主人本来就开着微信的就不再动它 —— 不再一刀切按最小化
            except Exception:
                log_exc("outbox", "出站轮询出错", event="outbox.poll", level="ERROR")

            # 短轮询保持原来的 2 秒节奏；长轮询拿到结果（含空结果）立刻下一轮。
            # 唯一的例外：老宿主不认 ?wait，会立刻回空 —— 这时补 2 秒退避，别打成忙等。
            if wait <= 0:
                if _stop_event.wait(POLL_SEC):
                    break
            elif not (r.get("消息") or []) and (time.time() - request_started) < 1.0:
                if _stop_event.wait(2.0):
                    break

    _自动弹子窗守卫 = PopoutAutoGuard(cooldown_sec=120.0)
    _自动弹子窗停止 = threading.Event()

    def _取微信身份():
        """返回 (main_pid, pids)：供自动弹子窗区分首次启动与微信主进程真重启。"""
        pids = wechat_pids(force=True)
        main_pid = None
        try:
            mh = find_main_window(None, pids=pids)
            if mh:
                import win32process as _wp

                main_pid = int(_wp.GetWindowThreadProcessId(mh)[1] or 0) or None
        except Exception:
            main_pid = None
        return main_pid, pids

    def _收集自动弹子窗目标():
        """默认弹出配置.绑定里的全部聊天，附带 chatId 与别名并过滤已屏蔽聊天。"""
        raw_names = list(CFG.get("绑定名") or [])
        targets = []
        for raw in raw_names:
            name = str(raw or "").strip()
            if not name:
                continue
            cid = ""
            try:
                u = _chat_username(name)
                if u and (str(u).endswith("@chatroom") or str(u).startswith(("wxid_", "gh_"))):
                    cid = str(u)
            except Exception:
                cid = ""
            aliases = _会话别名(name)
            if cid and cid not in aliases and cid != name:
                aliases.append(cid)
            targets.append({"chat": name, "chat_id": cid, "aliases": aliases})
        return targets

    def _子窗目标是否屏蔽(chat, chat_id=""):
        try:
            mode = evaluate_block_rule(
                CFG.get("屏蔽规则") or [],
                block_system=bool(CFG.get("屏蔽系统号", True)),
                chat=chat,
                chat_id=chat_id,
                is_group=str(chat_id or "").endswith("@chatroom"),
            )
            return mode == "block"
        except Exception:
            return False

    def _触发自动弹子窗(reason="startup", manual=False, delay_sec=0.0):
        """在独立守护线程里检查并弹出缺失的绑定子窗（全程防打断 + 泊进副屏）。"""
        if not SEND_ENABLED:
            return False
        if not CFG.get("优先独立子窗", True):
            return False
        if (not manual) and (not CFG.get("启动自动弹子窗", True)):
            return False
        if _uia熔断中():
            return False

        main_pid, pids = _取微信身份()
        allowed, trigger_tag = _自动弹子窗守卫.try_begin(
            main_pid=main_pid, pids=pids, manual=manual
        )
        if not allowed:
            return False

        def _worker():
            final_ok = False
            com_ctx = None
            try:
                try:
                    import uiautomation as _auto_mod
                    _init_cls = getattr(_auto_mod, "UIAutomationInitializerInThread", None)
                    if _init_cls is not None:
                        com_ctx = _init_cls()
                        com_ctx.__enter__()
                except Exception:
                    com_ctx = None
                if delay_sec > 0 and _自动弹子窗停止.wait(float(delay_sec)):
                    return
                if not CFG.get("优先独立子窗", True):
                    final_ok = True
                    return
                if (not manual) and (not CFG.get("启动自动弹子窗", True)):
                    final_ok = True
                    return
                targets = _收集自动弹子窗目标()
                if not targets:
                    final_ok = True
                    return

                def _检查主窗弹窗策略():
                    mh = _微信窗口()
                    if not mh:
                        return {
                            "action": "proceed", "state": "unknown",
                            "need_strict_idle": False, "reason": "no_hwnd",
                        }, None
                    main_visible = True
                    main_iconic = False
                    try:
                        import win32gui
                        main_visible = bool(win32gui.IsWindowVisible(mh))
                        main_iconic = bool(win32gui.IsIconic(mh))
                    except Exception:
                        main_visible = True
                        main_iconic = False
                    policy = resolve_hidden_main_popout_policy(
                        CFG, main_visible, main_iconic, manual=manual
                    )
                    return policy, mh

                def _run_once():
                    # 锁外预检：全齐时直接结束，不占 send_lock
                    pre_windows = enum_popout_windows(log)
                    try:
                        health.set_popouts(popout_display_names(pre_windows))
                    except Exception:
                        pass
                    pre_plan = plan_missing_popouts(
                        targets, pre_windows, blocked_fn=_子窗目标是否屏蔽
                    )
                    if not pre_plan["missing"]:
                        return {
                            "ok": True, "skipped": True, "opened": [],
                            "already": pre_plan["already"], "failed": [], "defer": False,
                        }

                    policy, mh = _检查主窗弹窗策略()
                    if policy["action"] == "defer_hidden":
                        return {
                            "ok": False, "defer": True, "defer_kind": "main_hidden",
                            "说": "微信主窗当前%s且配置禁止后台唤起，延后等待主窗出现再补弹" % (
                                "最小化在任务栏" if policy["state"] == "minimized" else "收在托盘中"
                            ),
                        }

                    # 锁屏门禁：锁屏状态下严禁唤起主窗或模拟右键点击
                    try:
                        if is_desktop_locked(log):
                            return {
                                "ok": False, "defer": True, "defer_kind": "locked",
                                "说": "桌面当前已锁屏，延后自动弹出子窗",
                            }
                    except Exception:
                        pass

                    if CFG.get("全屏护航", True):
                        try:
                            is_fs, fs_info = detect_fullscreen_app(log)
                        except Exception:
                            is_fs, fs_info = False, ""
                        if is_fs:
                            return {
                                "ok": False, "defer": True, "defer_kind": "fullscreen",
                                "说": "检测到前台全屏应用（%s），延后自动弹出子窗" % (fs_info or "fullscreen"),
                            }

                    # 隐藏/最小化主窗时使用更严格的空闲门槛（默认 8 秒），把视觉打扰压到最低
                    strict_idle_ms = None
                    if policy["need_strict_idle"]:
                        try:
                            base_ms = int(CFG.get("打字保护毫秒", 4000))
                            strict_idle_ms = max(
                                base_ms, int(CFG.get("隐藏主窗弹子窗空闲毫秒", 8000)))
                        except Exception:
                            strict_idle_ms = 8000

                    if CFG.get("用户活跃避让", True):
                        if strict_idle_ms is not None:
                            _w, ok_idle = wait_for_user_idle_strict(
                                cfg=CFG, log=log, threshold_ms=strict_idle_ms, max_wait_sec=10.0
                            )
                        else:
                            _w, ok_idle = _等用户停手(max_wait_sec=10.0)
                        if not ok_idle:
                            return {
                                "ok": False, "defer": True, "defer_kind": "typing",
                                "说": "主人正在打字/操作电脑，延后自动弹出子窗",
                            }

                    # 锁外轻量探活：若隐藏/最小化主窗已挂起，绝不占锁也不强拉
                    if policy["action"] == "reveal_safe" and mh and not is_window_responsive(
                            mh, timeout_ms=400):
                        return {
                            "ok": False, "defer": True, "defer_kind": "main_unresponsive",
                            "说": "微信主窗当前无响应，延后自动弹出子窗以防僵死",
                        }

                    try:
                        with _send_lock_ctx(1.0), _自发尝试() as _尝试:
                            policy2, _mh2 = _检查主窗弹窗策略()
                            if policy2["action"] == "defer_hidden":
                                return {
                                    "ok": False, "defer": True, "defer_kind": "main_hidden",
                                    "说": "微信主窗已隐藏且配置禁止后台唤起，延后补弹",
                                }
                            pre_snap = _快照窗口()
                            # 关键：gui_factory / uia_factory 延迟到 ensure_popout_windows 的 try...finally 内执行，
                            # 保证安全唤起失败或任意异常时 100% 还原主窗与光标！
                            res = ensure_popout_windows(
                                targets,
                                cfg=CFG,
                                gui_factory=get_gui,
                                uia_factory=_取引擎,
                                log=log,
                                check_idle=True,
                                idle_max_wait_sec=0.0,
                                strict_idle_ms=strict_idle_ms,
                                park=bool(CFG.get("副屏常驻", True)),
                                blocked_fn=_子窗目标是否屏蔽,
                                sleep=_自动弹子窗停止.wait,
                                snapshot_fn=lambda _l=None: pre_snap,
                                verify_reveal=True,
                            )
                            if not res.get("skipped") and not res.get("defer"):
                                _尝试["活跃"] = True
                            try:
                                health.set_popouts(popout_display_names(enum_popout_windows(log)))
                            except Exception:
                                pass
                            return res
                    except _SendLockBusy:
                        return {
                            "ok": False, "defer": True, "defer_kind": "busy",
                            "说": "发送通道正忙，延后自动弹出子窗",
                        }

                def _on_defer(attempt, plan, orig):
                    log("⏸ 自动弹子窗（%s）遇到防打断，第 %d 次延后，%.0f 秒后重试（%s）" % (
                        trigger_tag, attempt, float(plan.get("delay") or 0.0),
                        (orig or {}).get("defer_kind") or "typing"))

                res = send_with_defer_retry(
                    _run_once,
                    sleep_fn=_自动弹子窗停止.wait,
                    now_fn=time.time,
                    reason="typing",
                    max_wait_sec=300.0,
                    max_retries=25,
                    should_stop=_自动弹子窗停止.is_set,
                    on_defer=_on_defer,
                ) or {}
                if res.get("stopped"):
                    return
                # 无论部分失败与否，只要本轮不是被停机打断，都标记本微信 PID 已处理，
                # 避免后台死循环骚扰用户（主人可随时在设置页点「弹出缺失子窗」重跑）。
                final_ok = not bool(res.get("give_up")) and not bool(res.get("defer"))
                if str(res.get("defer_kind") or "") in (
                        "main_hidden", "main_unready", "main_unresponsive"):
                    final_ok = False
                opened = res.get("opened") or []
                already = res.get("already") or []
                failed = res.get("failed") or []
                if opened or failed or manual:
                    log("🪟 自动弹子窗完成（%s）：新弹 %d｜已有 %d｜未命中 %d%s" % (
                        trigger_tag, len(opened), len(already), len(failed),
                        ("（%s）" % "、".join(x.get("chat", "?") for x in opened)) if opened else "",
                    ))
            except Exception:
                log("自动弹子窗异常（不影响主监听）：", traceback.format_exc(limit=2))
            finally:
                if com_ctx is not None:
                    try:
                        com_ctx.__exit__(None, None, None)
                    except Exception:
                        pass
                cur_main_pid, cur_pids = _取微信身份()
                _自动弹子窗守卫.finish(
                    main_pid=cur_main_pid or main_pid,
                    pids=cur_pids or pids,
                    succeeded=final_ok,
                )

        threading.Thread(target=_worker, daemon=True).start()
        return True

    return {
        "_SendLockBusy": _SendLockBusy,
        "_send_guard_wait_seconds": _send_guard_wait_seconds,
        "_acquire_send_lock": _acquire_send_lock,
        "_send_lock_ctx": _send_lock_ctx,
        "_标记自发": _标记自发,
        "_自发尝试": _自发尝试,
        "静音窗口操作": 静音窗口操作,
        "_微信主窗": _微信主窗,
        "_固定窗口": _固定窗口,
        "get_gui": get_gui,
        "_强设前台": _强设前台,
        "_取消置顶": _取消置顶,
        "_微信窗口": _微信窗口,
        "_微信在前台": _微信在前台,
        "_快照窗口": _快照窗口,
        "_还原窗口": _还原窗口,
        "_守护最小化": _守护最小化,
        "_记UIA失败": _记UIA失败,
        "_uia熔断中": _uia熔断中,
        "_取idle_ms": _取idle_ms,
        "_取键盘idle_ms": _取键盘idle_ms,
        "_打字保护阈值": _打字保护阈值,
        "_快通道打字阈值": _快通道打字阈值,
        "_快通道非微信打字阈值": _快通道非微信打字阈值,
        "_ime状态": _ime状态,
        "_前台窗口": _前台窗口,
        "_前台是微信": _前台是微信,
        "_安全切会话并核验": _安全切会话并核验,
        "_发送遥测": _发送遥测,
        "_等用户停手": _等用户停手,
        "_用户已停手": _用户已停手,
        "_可动键盘": _可动键盘,
        "_取引擎": _取引擎,
        "_recover_uia": _recover_uia,
        "_press_enter": _press_enter,
        "_keyboard_send": _keyboard_send,
        "_ensure_wechat_ready": _ensure_wechat_ready,
        "拆条": 拆条,
        "_chat_username": _chat_username,
        "_本机wxid": _本机wxid,
        "_是本机发出": _是本机发出,
        "_already_sent": _already_sent,
        "_记发过": _记发过,
        "_段已发过": _段已发过,
        "_localize_image": _localize_image,
        "_put_image_dib": _put_image_dib,
        "_send_image_dib": _send_image_dib,
        "_last_image_ts": _last_image_ts,
        "_image_sent_recently": _image_sent_recently,
        "_近期新图数": _近期新图数,
        "_有新图": _有新图,
        "_枚举微信独立子窗": _枚举微信独立子窗,
        "_等文字落库": _等文字落库,
        "_独立子窗有草稿": _独立子窗有草稿,
        "_独立子窗发送": _独立子窗发送,
        "_uia_保活线程": _uia_保活线程,
        "_框里的字": _框里的字,
        "_清空输入框": _清空输入框,
        "_主窗草稿门禁": _主窗草稿门禁,
        "_主窗有主人草稿": _主窗有主人草稿,
        "_kick_enter": _kick_enter,
        "send_one": send_one,
        "_send_one_body": _send_one_body,
        "_找会话根": _找会话根,
        "_读兜底游标": _读兜底游标,
        "_写兜底游标": _写兜底游标,
        "_最新会话文件": _最新会话文件,
        "兜底捞回复": 兜底捞回复,
        "_解析兜底": _解析兜底,
        "outbox_loop": outbox_loop,
        "_取微信身份": _取微信身份,
        "_收集自动弹子窗目标": _收集自动弹子窗目标,
        "_子窗目标是否屏蔽": _子窗目标是否屏蔽,
        "_触发自动弹子窗": _触发自动弹子窗,
        "health": health,
        "recently_sent": recently_sent,
        "STATE": STATE,
        "_最近自发时间": _最近自发时间,
        "_自发本地": _自发本地,
        "_发过的段": _发过的段,
        "_sticker_gif_cache_dir": _sticker_gif_cache_dir,
        "_SENT_IMAGE_TYPES": _SENT_IMAGE_TYPES,
        "uia_坏": uia_坏,
        "LAST_CHAT": LAST_CHAT,
        "FALLBACK_STATE": FALLBACK_STATE,
        "SESS_ROOT": SESS_ROOT,
        "FALLBACK_OFF": FALLBACK_OFF,
        "_FB_CACHE": _FB_CACHE,
        "_自动弹子窗守卫": _自动弹子窗守卫,
        "_自动弹子窗停止": _自动弹子窗停止,
    }


if "_send_guard_wait_seconds" not in globals():
    _send_guard_wait_seconds = _lazy_proxy("_send_guard_wait_seconds")
if "_acquire_send_lock" not in globals():
    _acquire_send_lock = _lazy_proxy("_acquire_send_lock")
if "_send_lock_ctx" not in globals():
    _send_lock_ctx = _lazy_proxy("_send_lock_ctx")
if "_标记自发" not in globals():
    _标记自发 = _lazy_proxy("_标记自发")
if "_自发尝试" not in globals():
    _自发尝试 = _lazy_proxy("_自发尝试")
if "静音窗口操作" not in globals():
    静音窗口操作 = _lazy_proxy("静音窗口操作")
if "_微信主窗" not in globals():
    _微信主窗 = _lazy_proxy("_微信主窗")
if "_固定窗口" not in globals():
    _固定窗口 = _lazy_proxy("_固定窗口")
if "get_gui" not in globals():
    get_gui = _lazy_proxy("get_gui")
if "_强设前台" not in globals():
    _强设前台 = _lazy_proxy("_强设前台")
if "_取消置顶" not in globals():
    _取消置顶 = _lazy_proxy("_取消置顶")
if "_微信窗口" not in globals():
    _微信窗口 = _lazy_proxy("_微信窗口")
if "_微信在前台" not in globals():
    _微信在前台 = _lazy_proxy("_微信在前台")
if "_快照窗口" not in globals():
    _快照窗口 = _lazy_proxy("_快照窗口")
if "_还原窗口" not in globals():
    _还原窗口 = _lazy_proxy("_还原窗口")
if "_守护最小化" not in globals():
    _守护最小化 = _lazy_proxy("_守护最小化")
if "_记UIA失败" not in globals():
    _记UIA失败 = _lazy_proxy("_记UIA失败")
if "_uia熔断中" not in globals():
    _uia熔断中 = _lazy_proxy("_uia熔断中")
if "_取idle_ms" not in globals():
    _取idle_ms = _lazy_proxy("_取idle_ms")
if "_取键盘idle_ms" not in globals():
    _取键盘idle_ms = _lazy_proxy("_取键盘idle_ms")
if "_打字保护阈值" not in globals():
    _打字保护阈值 = _lazy_proxy("_打字保护阈值")
if "_快通道打字阈值" not in globals():
    _快通道打字阈值 = _lazy_proxy("_快通道打字阈值")
if "_快通道非微信打字阈值" not in globals():
    _快通道非微信打字阈值 = _lazy_proxy("_快通道非微信打字阈值")
if "_ime状态" not in globals():
    _ime状态 = _lazy_proxy("_ime状态")
if "_前台窗口" not in globals():
    _前台窗口 = _lazy_proxy("_前台窗口")
if "_前台是微信" not in globals():
    _前台是微信 = _lazy_proxy("_前台是微信")
if "_发送遥测" not in globals():
    _发送遥测 = _lazy_proxy("_发送遥测")
if "_等用户停手" not in globals():
    _等用户停手 = _lazy_proxy("_等用户停手")
if "_用户已停手" not in globals():
    _用户已停手 = _lazy_proxy("_用户已停手")
if "_可动键盘" not in globals():
    _可动键盘 = _lazy_proxy("_可动键盘")
if "_取引擎" not in globals():
    _取引擎 = _lazy_proxy("_取引擎")
if "_recover_uia" not in globals():
    _recover_uia = _lazy_proxy("_recover_uia")
if "_press_enter" not in globals():
    _press_enter = _lazy_proxy("_press_enter")
if "_keyboard_send" not in globals():
    _keyboard_send = _lazy_proxy("_keyboard_send")
if "_ensure_wechat_ready" not in globals():
    _ensure_wechat_ready = _lazy_proxy("_ensure_wechat_ready")
if "拆条" not in globals():
    拆条 = _lazy_proxy("拆条")
if "_chat_username" not in globals():
    _chat_username = _lazy_proxy("_chat_username")
if "_already_sent" not in globals():
    _already_sent = _lazy_proxy("_already_sent")
if "_记发过" not in globals():
    _记发过 = _lazy_proxy("_记发过")
if "_段已发过" not in globals():
    _段已发过 = _lazy_proxy("_段已发过")
if "_localize_image" not in globals():
    _localize_image = _lazy_proxy("_localize_image")
if "_put_image_dib" not in globals():
    _put_image_dib = _lazy_proxy("_put_image_dib")
if "_send_image_dib" not in globals():
    _send_image_dib = _lazy_proxy("_send_image_dib")
if "_last_image_ts" not in globals():
    _last_image_ts = _lazy_proxy("_last_image_ts")
if "_image_sent_recently" not in globals():
    _image_sent_recently = _lazy_proxy("_image_sent_recently")
if "_近期新图数" not in globals():
    _近期新图数 = _lazy_proxy("_近期新图数")
if "_有新图" not in globals():
    _有新图 = _lazy_proxy("_有新图")
if "_枚举微信独立子窗" not in globals():
    _枚举微信独立子窗 = _lazy_proxy("_枚举微信独立子窗")
if "_等文字落库" not in globals():
    _等文字落库 = _lazy_proxy("_等文字落库")
if "_独立子窗有草稿" not in globals():
    _独立子窗有草稿 = _lazy_proxy("_独立子窗有草稿")
if "_独立子窗发送" not in globals():
    _独立子窗发送 = _lazy_proxy("_独立子窗发送")
if "_uia_保活线程" not in globals():
    _uia_保活线程 = _lazy_proxy("_uia_保活线程")
if "_框里的字" not in globals():
    _框里的字 = _lazy_proxy("_框里的字")
if "_清空输入框" not in globals():
    _清空输入框 = _lazy_proxy("_清空输入框")
if "_主窗草稿门禁" not in globals():
    _主窗草稿门禁 = _lazy_proxy("_主窗草稿门禁")
if "_主窗有主人草稿" not in globals():
    _主窗有主人草稿 = _lazy_proxy("_主窗有主人草稿")
if "_kick_enter" not in globals():
    _kick_enter = _lazy_proxy("_kick_enter")
if "send_one" not in globals():
    send_one = _lazy_proxy("send_one")
if "_send_one_body" not in globals():
    _send_one_body = _lazy_proxy("_send_one_body")
if "_找会话根" not in globals():
    _找会话根 = _lazy_proxy("_找会话根")
if "_读兜底游标" not in globals():
    _读兜底游标 = _lazy_proxy("_读兜底游标")
if "_写兜底游标" not in globals():
    _写兜底游标 = _lazy_proxy("_写兜底游标")
if "_最新会话文件" not in globals():
    _最新会话文件 = _lazy_proxy("_最新会话文件")
if "兜底捞回复" not in globals():
    兜底捞回复 = _lazy_proxy("兜底捞回复")
if "_解析兜底" not in globals():
    _解析兜底 = _lazy_proxy("_解析兜底")
if "outbox_loop" not in globals():
    outbox_loop = _lazy_proxy("outbox_loop")
if "_取微信身份" not in globals():
    _取微信身份 = _lazy_proxy("_取微信身份")
if "_收集自动弹子窗目标" not in globals():
    _收集自动弹子窗目标 = _lazy_proxy("_收集自动弹子窗目标")
if "_子窗目标是否屏蔽" not in globals():
    _子窗目标是否屏蔽 = _lazy_proxy("_子窗目标是否屏蔽")
if "_触发自动弹子窗" not in globals():
    _触发自动弹子窗 = _lazy_proxy("_触发自动弹子窗")

wx_config.register_sync_module(sys.modules[__name__])
