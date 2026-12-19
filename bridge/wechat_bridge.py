#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
DSH · 微信桥接（不注入、不修改微信）

本文件为薄入口：CLI 参数解析、信号处理、main() 装配 BridgeContext 与启动工作线程；
具体功能拆分在同目录 wx_config / wx_db_reader / wx_outbox / wx_inbound 中。
"""

import argparse
import os
import signal
import sys
import threading
import traceback


# 嵌入式 python312._pth 不会自动把脚本目录加入 sys.path。
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
# DPI 感知必须在本进程首次创建窗口 / 读取 UIA 坐标前声明，放最前面；失败不阻塞启动。
try:
    from wx_win.monitors import enable_per_monitor_dpi_awareness as _enable_dpi
    _enable_dpi()
except Exception:
    pass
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
    classify_main_draft_gate,
    compose_mentions_fallback_text,
    detect_fullscreen_app, detect_ime_active, draft_has_content,
    _reveal_hidden_main_window, ensure_gui_main_window, ensure_popout_windows, enum_popout_windows, find_main_window,
    find_popout_input, fix_window, get_idle_ms,
    install_cursor_guard_click, is_desktop_locked, park_popout_windows, plan_missing_popouts, popout_display_names, read_control_value,
    put_image_dib, put_image_for_paste, restore_window, restrict_to_wechat_processes,
    sanitize_normal_position, send_via_popout_window, set_clipboard_text,
    should_defer_fastpath, should_skip_tray_main_prewarm, snapshot_window, strong_foreground, wait_for_user_idle,
    wait_for_user_idle_strict, watch_minimized, wechat_is_foreground,
    start_keyboard_activity_monitor, stop_keyboard_activity_monitor,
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

import types
import wx_config
import wx_logger
import wx_db_reader
import wx_inbound
import wx_outbox
from wx_config import (
    ARGS, DSH, TOKEN, ONLY_CHATS, SEND_ENABLED, SKIP_OLDER, POLL_SEC,
    ALIASES, CLI_ALIASES, DEFAULT_ALIASES, DEFAULT_批量群,
    CFG, CFG_TS, INBOUND_DIR, OUTBOUND_DIR, WECHAT_MEMES_DIR, MEME_PACKS_DIR,
    WX_TMP_DIR, CURSOR_PATH, HOST_VERSION,
    make_rotating_handler, _get_logger, _parse_version_tuple, _回读同文,
    _读磁盘配置, _浮点, refresh_config, http_json, log,
    log_debug, log_info, log_warn, log_error, log_exc, log_event,
    new_trace_id, apply_log_policy,
    _归一, _清洗会话名, _控件字段, _遍历控件, _读当前会话标题, UIA_COMPAT,
)

_EXPORT_MODULES = (
    wx_config, wx_logger, wx_db_reader, wx_inbound, wx_outbox,
)


_SHARED_HISTORY = {}


class _BridgeCompatModule(types.ModuleType):
    """兼容重导出门面：读取实时落到子模块，monkeypatch 写回同步到所有子模块。"""

    def __getattr__(self, name):
        for _mod in _EXPORT_MODULES:
            try:
                if name in vars(_mod):
                    return vars(_mod)[name]
            except Exception:
                pass
        raise AttributeError(name)

    def __setattr__(self, name, value):
        if not name.startswith("__"):
            _was_local = name in self.__dict__
            _shared = _was_local
            if not _shared:
                for _mod in _EXPORT_MODULES:
                    try:
                        if name in vars(_mod):
                            _shared = True
                            break
                    except Exception:
                        pass
            if _shared:
                _prev = {}
                for _mod in _EXPORT_MODULES:
                    try:
                        if name in vars(_mod):
                            _prev[id(_mod)] = vars(_mod)[name]
                    except Exception:
                        pass
                _SHARED_HISTORY.setdefault(name, []).append(_prev)
                if _was_local:
                    self.__dict__[name] = value
                # 只写入原本就拥有该符号的子模块；不再把属性空降到其余模块，避免删回时留下脏属性。
                for _mod in _EXPORT_MODULES:
                    try:
                        if name in vars(_mod):
                            vars(_mod)[name] = value
                    except Exception:
                        pass
                return
        super().__setattr__(name, value)

    def __delattr__(self, name):
        _had_local = name in self.__dict__
        if _had_local:
            del self.__dict__[name]
        _hist = _SHARED_HISTORY.get(name)
        if _hist:
            _prev = _hist.pop()
            for _mod in _EXPORT_MODULES:
                try:
                    if id(_mod) in _prev:
                        vars(_mod)[name] = _prev[id(_mod)]
                except Exception:
                    pass
            return
        if _had_local:
            return
        raise AttributeError(name)

    def __dir__(self):
        names = set(super().__dir__())
        for _mod in _EXPORT_MODULES:
            names.update(n for n in vars(_mod) if not n.startswith("__"))
        return sorted(names)


sys.modules[__name__].__class__ = _BridgeCompatModule


def parse_args():
    """解析 CLI 参数并同步到 wx_config 共享全局。"""
    import wx_batch as _wbatch
    p = argparse.ArgumentParser(description="DSH WeChat bridge")
    p.add_argument("--dsh", default=os.environ.get("DSH_ORIGIN", "http://127.0.0.1:3080"))
    p.add_argument("--token", default=os.environ.get("DSH_BRIDGE_TOKEN", ""))
    p.add_argument("--only", default="", help="只转这些聊天，逗号分隔（留空 = 全部）")
    p.add_argument("--aliases", default=wx_config.DEFAULT_ALIASES,
                   help="群里叫这些名字才算在跟我说话")
    p.add_argument("--no-send", action="store_true", help="只收不发")
    p.add_argument("--skip-older", type=float, default=15.0)
    p.add_argument("--poll", type=float, default=2.0)
    a = p.parse_args()
    wx_config._broadcast("DSH", str(a.dsh).rstrip("/"))
    wx_config._broadcast("TOKEN", str(a.token or ""))
    wx_config._broadcast("ONLY_CHATS", [x.strip() for x in str(a.only or "").split(",") if x.strip()])
    wx_config._broadcast("CLI_ALIASES", _wbatch.resolve_mention_aliases(a.aliases))
    wx_config._broadcast("SEND_ENABLED", not a.no_send)
    wx_config._broadcast("SKIP_OLDER", float(a.skip_older or 15.0))
    wx_config._broadcast("POLL_SEC", float(a.poll or 2.0))
    return a


def main():
    import wx_config as wc
    import wx_db_reader as wd
    import wx_outbox as wo
    import wx_inbound as wi

    log = wc.log
    _ARGS = parse_args()
    wc._broadcast("ARGS", _ARGS)
    log("========== bridge start ==========")
    log("DSH 地址：", wc.DSH, "｜只收不发：", not wc.SEND_ENABLED)

    log("import wechatauto …（第一次会慢）")
    try:
        from wechatauto import WeChatDB, WeChatGUI
        from wechatauto.db import Listener

        # 拟人节流：默认 natural 档是「120 秒最多 6 次写」，撞上就冷却 60 秒左右。
        # 我这边一次回复要发好几段，很容易撞线 —— 撞线时消息发不出去，
        # 上层会以为失败再重试，重试又撞线，就出现了「卡住」「重复」。
        # 调到 fast 档（120 秒 20 次），保留节奏，但不会把正常聊天卡死。
        try:
            from wechatauto import rhythm as _rhythm

            _rhythm.set_profile('fast')
            _rhythm.configure(burst=30)   # 120 秒内 30 次，别再把正常回复卡住
            _p = _rhythm.profile()
            log("发送节流档位：", _p.name, "（%d 秒内 %d 次）" % (int(_p.window), _p.burst))
        except Exception as _e:
            log("节流档位调整失败（不影响用）：", repr(_e))

        # 2026-11-29：发完等库确认的窗口。8 秒太久（字停在输入框里干等），
        # 3 秒又太短（微信写库常超过 3 秒，日志狂报「发送超时」，其实早就发出去了）。
        # 现在是 2 秒：反正发送那边会先查库再决定要不要补回车（见 send_one 的 试()），
        # 确认窗口只当快速探测用，误报由查库兜底。
        try:
            from wechatauto.param import WxParam

            WxParam.DB_VERIFY_TIMEOUT = 2.0
            log("发送确认窗口：%s 秒（每 %s 秒读一次库）" % (WxParam.DB_VERIFY_TIMEOUT, WxParam.DB_VERIFY_INTERVAL))
        except Exception as _e:
            log("发送确认窗口没调成（用默认 8 秒）：", repr(_e))

        # 2026-11-29：只让 UIA 引擎挑「进程名是 Weixin.exe / WeChat.exe」的窗口。
        # 机器上有个标题带 "WeChat" 的 DSH 窗口（主人和我聊天那个），wechatauto 抓着它
        # 的句柄去激活 accessibility，日志一直刷「PID xxx 未找到 Weixin.dll」，
        # UIA 全线不可用、切会话全失败。这里在类上加一道进程名校验，标题撞车也没事。
        # 2026-11-29：微信 4.2 登录后主窗口标题变成英文 "WeChat"，而 wechatauto 只认
        # 「微信 / Weixin」，于是报「未找到微信主窗口」、UIA 全线不可用（交接文档第 8 条
        # 记过这件事，但 1.3.0.2 覆盖运行时后那条改动就没了）。这里在运行时补上，
        # 写在插件自己的补丁里，重装运行时也不会丢。
        try:
            from wechatauto import uia_driver as _ud

            for _n in ("WeChat",):
                if _n not in getattr(_ud, "MAIN_NAMES", ()):
                    _ud.MAIN_NAMES = tuple(getattr(_ud, "MAIN_NAMES", ())) + (_n,)
                if _n not in getattr(_ud, "MAIN_NAME_HINTS", ()):
                    _ud.MAIN_NAME_HINTS = tuple(getattr(_ud, "MAIN_NAME_HINTS", ())) + (_n,)
            log("UIA 标题兼容：%s" % ("/".join(getattr(_ud, "MAIN_NAMES", ())),))
        except Exception as _e:
            log("UIA 标题兼容没打上：", repr(_e))

        try:
            from wechatauto import uia_driver as _ud

            _cls = getattr(_ud, "WeChatUIA", None)
            if _cls is not None and not getattr(_cls, "_only_weixin_pids", False):
                _orig_hwnds = _cls._wechat_hwnds

                def _only_weixin_hwnds(self, diag=None):
                    try:
                        hs = _orig_hwnds(self, diag) if diag is not None else _orig_hwnds(self)
                    except Exception:
                        hs = []
                    out = []
                    for h in hs:
                        try:
                            import psutil
                            import win32process

                            _, pid = win32process.GetWindowThreadProcessId(h)
                            try:
                                nm = psutil.Process(pid).name().lower()
                            except Exception:
                                nm = ""
                            if nm in ("weixin.exe", "wechat.exe"):
                                out.append(h)
                            else:
                                log("跳过非微信窗口：%s（%s）" % (pid, nm or "?"))
                        except Exception:
                            out.append(h)
                    return out

                _cls._wechat_hwnds = _only_weixin_hwnds
                _cls._only_weixin_pids = True
                log("UIA 只认微信进程（防窗口标题撞车）")
        except Exception as _e:
            log("UIA 进程过滤没打上：", repr(_e))
    except Exception as e:
        log("✗ import wechatauto 失败：", repr(e))
        log("  依赖没装好 —— 回 DSH 设置页点「装依赖」")
        return 2

    if wc.UIA_COMPAT:
        try:
            import uia_compat  # noqa: F401

            log("uia_compat.apply() =", uia_compat.apply())
        except ImportError:
            pass
        except Exception as e:
            log("⚠ uia_compat 出错（继续跑）：", repr(e))

    log("连接微信数据库（只读）…")
    try:
        db = WeChatDB()
    except Exception as e:
        log("✗ 连不上微信数据库：", repr(e))
        log("  检查：微信登录了吗？微信 → 设置 → 文件管理 → 默认保存位置")
        return 2
    me = getattr(db, "wxid", "")
    log("当前账号 wxid：", me)
    try:
        info = db.get_self_info() or {}
        log("昵称：", info.get("nick_name") or info.get("remark") or "?")
        wd._记录本机身份(me, [info.get("nick_name"), info.get("remark")])
    except Exception:
        pass

    ctx = wc.BridgeContext()
    ctx.send_guard = wo.send_guard
    ctx.send_lock_box = wo.send_lock_box
    ctx.gui_box = wo.gui_box
    for _m in (wc, wd, wo, wi):
        ctx.attach(_m)
    ctx.publish({
        "db": db,
        "me": me,
        "listener": None,
        "WeChatDB": WeChatDB,
        "WeChatGUI": WeChatGUI,
        "Listener": Listener,
        "gui_box": ctx.gui_box,
        "send_lock_box": ctx.send_lock_box,
        "send_guard": ctx.send_guard,
        "_stop_event": ctx._stop_event,
        "_http_bg_sem": ctx._http_bg_sem,
    })
    ctx.adopt(wd.install_db_reader(ctx))
    ctx.adopt(wo.install_outbox(ctx))
    ctx.adopt(wi.install_inbound(ctx))
    ctx.bind_module_symbols((wc, wd, wo, wi))
    ctx.CFG = wc.CFG

    # 启动监听前先同步配置、表情库与引用图缓存，避免首轮消息按空默认配置放行。
    wd.load_memes()
    wd._加载引用图缓存()
    wc.refresh_config()
    try:
        wd.catchup_on_startup()
    except Exception:
        log("停机补拉异常（不阻塞启动）：", traceback.format_exc(limit=2))

    listener = Listener(db, interval=0.4)
    listener.add_all(wi.on_message)
    listener.start()
    ctx.publish({"listener": listener})
    log("监听已启动（0.4 秒一轮）")

    # 键盘专属空闲监测必须先于 outbox 就绪：只读 WH_KEYBOARD_LL，忽略鼠标与注入键。
    start_keyboard_activity_monitor(log)
    threading.Thread(target=wd._预热图片密钥, daemon=True).start()
    threading.Thread(target=wo.outbox_loop, daemon=True).start()
    threading.Thread(target=wi._批线程, daemon=True).start()
    threading.Thread(target=wd._名片线程, daemon=True).start()
    threading.Thread(target=wo._uia_保活线程, daemon=True).start()
    threading.Thread(target=wd._运维线程, daemon=True).start()

    _规则数 = len(wc.CFG.get("屏蔽规则") or [])
    log("配置：群上下文 %d 条｜日记 %s｜主人 %s｜屏蔽规则 %d 条（系统号 %s）" % (
        wc.CFG["群上下文条数"], "开" if wc.CFG["日记"] else "关",
        "/".join(wc.CFG["主人"]) or "（没设）", _规则数,
        "开" if wc.CFG.get("屏蔽系统号", True) else "关"))
    log("点名触发词：%s" % (
        "、".join(wc.ALIASES) if wc.ALIASES
        else "（空，仅认微信 @ 和当前微信昵称）"))
    log("批量群：%s｜最短 %d 秒｜安静 %d 秒｜最长 %d 秒｜过期 %d 秒｜自适应 %s" % (
        "、".join(wc.CFG.get("批量群") or []) or "（无）",
        wc.CFG["批最短秒"], wc.CFG["批静默秒"], wc.CFG["批最长秒"], wc.CFG["批过期秒"],
        "开" if wc.CFG.get("批自适应", True) else "关"))
    if wc.CFG.get("批自适应", True):
        log("批量自适应：点名→静默 5 秒即发｜热聊 55 秒内最短 14 秒（连聊 2 轮自动降温）｜慢聊 22 秒｜±25% 拟人抖动｜刷屏→静默 12 秒/最长 150 秒｜[不回] 连续 2 批最短×1.5(≤90 秒)")
    else:
        log("批量自适应关：严格使用配置的 最短/静默/最长，不做点名快通道、热聊、刷屏与 [不回] 退避")
    log("窗口与防抢鼠标：独立子窗直发 %s｜启动自动弹子窗 %s｜副屏沉底常驻 %s｜用户活跃避让 %s" % (
        "开" if wc.CFG.get("优先独立子窗", True) else "关",
        "开" if wc.CFG.get("启动自动弹子窗", True) else "关",
        "开" if wc.CFG.get("副屏常驻", True) else "关",
        "开" if wc.CFG.get("用户活跃避让", True) else "关"))
    # 启动 6 秒后（待 UIA 预热完成）趁空闲把缺失的已绑定子窗自动弹出并泊进副屏
    wo._触发自动弹子窗(reason="startup", manual=False, delay_sec=6.0)
    wc.log_info("bridge", "运维：长轮询 %d 秒｜自动清理 %.0f 天｜异常通知 %s｜语音转文字 %s" % (
        int(wc.CFG.get("长轮询秒", 20) or 0), float(wc.CFG.get("自动清理天数", 60) or 0),
        "开" if wc.CFG.get("异常桌面通知", True) else "关",
        "开" if wc.CFG.get("语音转文字", False) else "关"))

    def config_loop():
        while not ctx._stop_event.wait(30):
            wc.refresh_config()

    threading.Thread(target=config_loop, daemon=True).start()

    st = wc.http_json("/dsh-wechat-bridge/state")
    if st.get("ok"):
        try:
            _hv = wc._parse_version_tuple(st.get("版本"), (1, 1, 0))
        except Exception:
            _hv = (1, 1, 0)
        wc._broadcast("HOST_VERSION", _hv)
        log("DSH 在线，绑定 %s 条｜宿主 v%s" % (
            len(st.get("绑定情况") or []), ".".join(str(x) for x in _hv)))
    else:
        log("⚠ DSH 没应答：%s" % st.get("说"))

    _自动弹子窗停止 = wo._自动弹子窗停止

    def _on_stop_signal(signum, _frame):
        log("收到停止信号（%s），优雅退出" % signum)
        ctx._stop_event.set()
        _自动弹子窗停止.set()

    for _sig_name in ("SIGTERM", "SIGINT", "SIGBREAK"):
        _sig = getattr(signal, _sig_name, None)
        if _sig is not None:
            try:
                signal.signal(_sig, _on_stop_signal)
            except Exception:
                pass

    log("桥接已就绪。Ctrl+C 停。")

    try:
        while not ctx._stop_event.wait(30):
            with wd._listener_lock:
                listener = ctx.shared.get("listener")
                th = getattr(listener, "_thread", None)
                if th is not None and not th.is_alive():
                    log("监听线程掉了，重新拉起")
                    try:
                        listener.start()
                    except Exception:
                        log("拉不起来：", traceback.format_exc(limit=2))
    except KeyboardInterrupt:
        log("收到 Ctrl+C，退出")
    finally:
        ctx._stop_event.set()
        _自动弹子窗停止.set()
        try:
            _listener = ctx.shared.get("listener")
            if _listener is not None:
                _listener.stop()
        except Exception:
            pass
        try:
            wd.flush_cursor(True)
        except Exception:
            pass
        try:
            stop_keyboard_activity_monitor()
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
