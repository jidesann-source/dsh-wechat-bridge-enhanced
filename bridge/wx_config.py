#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""DSH 微信桥配置/日志/状态容器与兼容同步层。"""

from collections import OrderedDict
import contextlib
import json
import os
import re
import sys
import tempfile
import threading
import time
import unicodedata
import urllib.error
import urllib.request

# 嵌入式 python312._pth 不会自动把脚本目录加入 sys.path，这里显式补上。
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wx_logger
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
# 有些嵌入式 Python 探测不到可写的临时目录（C 盘 TEMP 被安全软件拦住时会这样），
# 这里兜底指到桥目录下自己的 tmp/，否则 tempfile.gettempdir() 会直接抛 FileNotFoundError。
try:
    tempfile.gettempdir()
except Exception:
    _兜底临时 = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'tmp')
    try:
        os.makedirs(_兜底临时, exist_ok=True)
    except Exception:
        pass
    tempfile.tempdir = _兜底临时
    os.environ['TEMP'] = _兜底临时
    os.environ['TMP'] = _兜底临时

HERE = os.path.dirname(os.path.abspath(__file__))
LOG_PATH = os.path.join(HERE, "bridge.log")
# 日志滚动单写：优先写 ~/.dsh/logs/wechat-bridge.log（4MB × 3 份），避免双写两份重复大日志；
# 仅主日志目录不可写时才兜底落到 bridge.log。
LOG_HOME = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
LOG_HOME_PATH = wx_logger.LOG_HOME_PATH
LOG_MAX_BYTES = wx_logger.LOG_MAX_BYTES
LOG_BACKUP_COUNT = wx_logger.LOG_BACKUP_COUNT

# 可选的小补丁：同目录有 uia_compat.py 就加载（某些微信小版本需要）
UIA_COMPAT = True


def make_rotating_handler(path, max_bytes=LOG_MAX_BYTES, backup_count=LOG_BACKUP_COUNT):
    """建一个 UTF-8 滚动文件 handler；目录不存在就自动建。"""
    return wx_logger.make_rotating_handler(path, max_bytes=max_bytes, backup_count=backup_count)


def _get_logger():
    return wx_logger.get_text_logger(fallback_path=LOG_PATH)


def log(*a, **kw):
    """旧签名 log(*a) 100% 兼容，额外支持 level/mod/trace/event/exc 等关键字。"""
    to_stderr = bool(kw.pop("to_stderr", False))
    fallback_path = kw.pop("fallback_path", LOG_PATH)
    return wx_logger.emit(*a, to_stderr=to_stderr, fallback_path=fallback_path, **kw)


log_debug = wx_logger.log_debug
log_info = wx_logger.log_info
log_warn = wx_logger.log_warn
log_error = wx_logger.log_error
log_exc = wx_logger.log_exc
log_event = wx_logger.log_event
new_trace_id = wx_logger.new_trace_id
apply_log_policy = wx_logger.apply_log_policy


ARGS = None
DSH = ""
TOKEN = ""
ONLY_CHATS = []
SEND_ENABLED = True
SKIP_OLDER = 15.0
POLL_SEC = 2.0
# 群里只有被点名才转（正文里带这些词之一）。私聊不受这个限制。
# ALIASES = 设置页「点名触发词」+ CLI --aliases（refresh_config 时合并）。
ALIASES = []
CLI_ALIASES = []
DEFAULT_ALIASES = ""
# 这些群走「攒一小段再一次交给它」的批量模式。配置里的 "批量群" 优先，
# 没有这个键时用这里这份（设置页保存会把那个键抹掉，所以要有兜底）。
DEFAULT_批量群 = []

# 归一化一个人名/群名：去空白、全角转半角、小写。改名/空格导致的漏靠这个兜一半。
def _归一(s):
    s = unicodedata.normalize("NFKC", str(s or "")).strip().lower()
    return re.sub(r"\s+", "", s)


def _清洗会话名(name):
    """剥掉微信输入框 Name 里的「按住鼠标 语音输入文字」尾巴。

    优先用 wechatauto 自己的 _clean_chat_name（跟 current_chat 同一套规则）；
    拿不到时退回到同样的正则，避免两边判据不一致。
    """
    raw = str(name or "").strip()
    if not raw:
        return ""
    try:
        from wechatauto.uia_driver import _clean_chat_name
        return str(_clean_chat_name(raw) or "").strip()
    except Exception:
        cleaned = re.sub(r"(?:(?:长按|按住)鼠标\s*)?语音输入(?:文字)?$", "", raw).strip()
        return cleaned or raw


# 微信 4.2 主窗输入框 Name 只是占位词「输入」；真正的会话标题在
# ChatInfoView / ChatTitleBarMasterView 的 current_chat_name_label 上。
_CHAT_TITLE_AID = "current_chat_name_label"
_CHAT_TITLE_AID_PATH = (
    "top_content_h_view.top_spacing_v_view.top_left_info_v_view."
    "big_title_line_h_view." + _CHAT_TITLE_AID
)
_CHAT_TITLE_CONTAINER_CLASSES = ("mmui::ChatInfoView", "mmui::ChatTitleBarMasterView")


def _控件字段(ctrl, field):
    try:
        return str(getattr(ctrl, field, "") or "").strip()
    except Exception:
        return ""


def _遍历控件(root, max_depth=10, max_nodes=500):
    """只读 BFS；限深限量，避免微信 UIA 树异常时卡住发送线程。"""
    queue = [(root, 0)]
    seen = 0
    while queue and seen < max_nodes:
        current, depth = queue.pop(0)
        seen += 1
        yield current, depth
        if depth >= max_depth:
            continue
        try:
            children = current.GetChildren() or []
        except Exception:
            children = []
        for child in children:
            queue.append((child, depth + 1))


def _读当前会话标题(engine):
    """只读当前真实会话标题，区分「可信头部控件」与「兜底来源」。

    微信 4.2 的 ``chat_input_field.Name`` 是「输入」，不能当会话名；优先读
    ChatInfoView / ChatTitleBarMasterView 里的 ``current_chat_name_label``。
    来自可信聊天头部控件的标题不做占位词过滤（真实联系人/群名可能就叫
    「输入」「搜索」）；只有 ``current_chat()`` / 输入框 Name 兜底来源才过滤。

    返回 ``(title, diag)``；diag 含 source / title / automation_id / candidates，
    供「防发错群」拦截时打出可观测的现场。
    """
    diag = {"source": "", "title": "", "automation_id": "", "candidates": []}

    def _note(ctrl):
        if len(diag["candidates"]) >= 8:
            return
        name = _控件字段(ctrl, "Name")
        if not name:
            return
        diag["candidates"].append({
            "title": name[:80],
            "automation_id": _控件字段(ctrl, "AutomationId")[:120],
            "class": _控件字段(ctrl, "ClassName")[:80],
        })

    root = None
    try:
        root = getattr(engine, "_win", None)
    except Exception:
        root = None
    if root is None:
        try:
            import uiautomation as auto

            hwnd = find_main_window(log)
            if hwnd:
                root = auto.ControlFromHandle(hwnd)
        except Exception:
            root = None

    if root is not None:
        for cls in _CHAT_TITLE_CONTAINER_CLASSES:
            sub = None
            try:
                candidate = root.GroupControl(ClassName=cls)
                if candidate is not None and candidate.Exists(0.5, 0.1):
                    sub = candidate
            except Exception:
                sub = None
            if sub is None:
                continue
            # 先试已知精确路径，命中就省一次子树遍历。
            label = None
            try:
                exact = sub.TextControl(AutomationId=_CHAT_TITLE_AID_PATH)
                if exact is not None and exact.Exists(0.25, 0.05):
                    label = exact
            except Exception:
                label = None
            if label is None:
                for ctrl, _depth in _遍历控件(sub):
                    aid = _控件字段(ctrl, "AutomationId")
                    name = _控件字段(ctrl, "Name")
                    if name:
                        _note(ctrl)
                    if _CHAT_TITLE_AID in aid.lower() and bool(name):
                        label = ctrl
                        break
            if label is not None:
                title = _控件字段(label, "Name")
                # 可信聊天头部控件：不做占位词过滤，真实会话名可能就叫「输入」。
                if title:
                    diag.update(source=cls, title=title,
                                automation_id=_控件字段(label, "AutomationId"))
                    return title, diag
            # 部分小版本的容器自身 Name 就是会话标题（可信头部，不过滤占位词）。
            sub_name = _控件字段(sub, "Name")
            if sub_name:
                diag.update(source=cls + ".Name", title=sub_name,
                            automation_id=_控件字段(sub, "AutomationId"))
                return sub_name, diag

    # 旧版本 / 独立子窗：current_chat() 可能直接给真实标题。
    try:
        title = str(engine.current_chat() or "").strip()
    except Exception:
        title = ""
    if not is_placeholder_chat_title(title):
        diag.update(source="current_chat", title=title)
        return title, diag

    # 最后才退回输入框 Name（老版本这里就是会话名；4.2 的「输入」会被过滤）。
    edit = None
    try:
        edit = engine._chat_input()
        title = _控件字段(edit, "Name")
    except Exception:
        title = ""
    title = _清洗会话名(title)
    if not is_placeholder_chat_title(title):
        diag.update(source="chat_input.Name", title=title,
                    automation_id=_控件字段(edit, "AutomationId"))
        return title, diag

    diag["source"] = diag["source"] or "none"
    return "", diag


# 从 DSH 设置页拉的配置（每 30 秒刷一次）
CFG = {
    "群上下文条数": 6,
    "日记": True,
    "日记目录": "",
    "主人": [],
    "屏蔽系统号": True,
    "屏蔽规则": [],
    # 群里不带 @ 直接喊这些名字也算点名；默认空 = 只认微信 @ 与本机昵称/备注。
    "点名触发词": [],
    "人设点名映射": {"byChat": {}, "defaultWords": [], "masterSwitchWords": []},
    # 绑定名 / 活跃群 / 群聊基础节奏：refresh_config 拉到真值前先用安全缺省。
    "绑定名": [],
    "活跃群": [],
    "群回复间隔秒": 30.0,
    "群每小时上限": 6.0,
    "群过期秒": 90.0,
    # 批量群节奏（2026-11-30 改成可调）；真值由 refresh_config 从配置里拉
    "批量群": [],
    "批最短秒": 30,
    "批静默秒": 7,
    "批最长秒": 90,
    "批过期秒": 120,
    # 2026-11-30：批自适应（点名快通道 / 热聊 / 刷屏旁观 / [不回] 退避）。
    # 默认开；关掉时严格用上面四个基准值，等价于改造前的固定节奏。
    "批自适应": True,
    # AI 乒乓防线：默认开，真值由 refresh_config 从配置里拉。
    "AI乒乓防线": True,
    "AI乒乓账号": frozenset(),
    "AI乒乓上限": 2,
    "AI乒乓冷却秒": 300.0,
    # 2026-11-30：微信窗口与防抢鼠标。三项都默认开。
    "优先独立子窗": True,
    "启动自动弹子窗": True,
    "副屏常驻": True,
    "用户活跃避让": True,
    "全屏护航": True,
    "最小化自动弹子窗": True,
    "托盘隐藏自动弹子窗": True,
    "隐藏主窗弹子窗空闲毫秒": 8000,
    # 2026-11-30 第二波：长轮询 / 自动清理 / 异常桌面通知 / 语音转文字
    "长轮询秒": 20,
    "自动清理天数": 60,
    "异常桌面通知": True,
    "语音转文字": False,
    "语音接口": "local",
    "语音模型": "",
    "看图": True,
    "外人人物卡": True,
    "静态梗图可偷": True,
    "表情包转GIF发送": True,
    "表情包GIF双帧兼容": True,
    "日志级别": "INFO",
    "调试模式截止": 0,
    "日志结构化事件": True,
}
CFG_TS = 0.0

# 微信里收到的图片 / 表情包落盘到这里，再把路径交给宿主去看图
INBOUND_DIR = os.path.join(
    os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh"),
    "wechat-inbound",
)
# 宿主管理的其它本地图片/媒体目录（自管表情库、画图/视频出站、旧版表情包目录），
# 供出站发送的白名单校验使用，避免误拦合法受管资源，同时不放行整个 ~/.dsh 根目录。
OUTBOUND_DIR = os.path.join(os.path.dirname(INBOUND_DIR), "wechat-outbound")
WECHAT_MEMES_DIR = os.path.join(os.path.dirname(INBOUND_DIR), "wechat-memes")
MEME_PACKS_DIR = os.path.join(os.path.dirname(INBOUND_DIR), "meme-packs")
# 宿主把解密/密钥临时文件也放在 $DSH_HOME/wx-tmp；自动清理一并扫。
WX_TMP_DIR = os.path.join(os.path.dirname(INBOUND_DIR), "wx-tmp")
# 桥接持久化游标：记录每个聊天与全局最后处理到的消息时间戳，供重启补拉使用。
CURSOR_PATH = os.path.join(os.path.dirname(INBOUND_DIR), "wechat-bridge-cursor.json")
HOST_VERSION = (1, 4, 0)
def _parse_version_tuple(value, default=(1, 1, 0)):
    """宽松解析宿主版本号：取前 3 段数字，``1.4.0-enhanced.2`` → ``(1, 4, 0)``。

    以前用 ``int(x) for x in v.split(".")[:3]``，遇到 ``enhanced`` 这段直接
    抛异常并回落 ``(1, 1, 0)``，导致宿主明明是新版却被当成老宿主重复看图。
    """
    try:
        nums = re.findall(r"\d+", str(value or ""))[:3]
        if not nums:
            return tuple(default)
        parts = [int(x) for x in nums]
        while len(parts) < 3:
            parts.append(0)
        return tuple(parts)
    except Exception:
        return tuple(default)


def _回读同文(sent_text, stored_text):
    """判断 SQLite 回读的正文是否就是刚发出去的那句（防短句误吞）。

    只认两种：
      1. 去空白后完全相等；
      2. 双方去空白后都 >= 12 字，且一方是另一方的前缀（长文落库折行/截断）。

    绝不无长度限制地双向 `in`：对方库里刚好有一条「好 / 嗯」，否则会把
    「好呀，我晚上八点到」这类回复误判成已发出并吞掉。
    """
    squash = re.sub(r"\s+", "", str(sent_text or ""))
    cs = re.sub(r"\s+", "", str(stored_text or ""))
    if not squash or not cs:
        return False
    if cs == squash:
        return True
    if min(len(cs), len(squash)) >= 12:
        return cs.startswith(squash) or squash.startswith(cs)
    return False


def _读磁盘配置():
    """单次读取本地 wechat-bridge-config.json 作为缺键兜底（宿主 /state 始终优先）。"""
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    path = os.path.join(home, "wechat-bridge-config.json")
    try:
        with open(path, encoding="utf-8-sig") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _浮点(value, default=0.0, cap=None):
    """配置里的数字：坏值退默认、负数归零、可选封顶。"""
    try:
        number = max(0.0, float(value))
    except Exception:
        return default
    return min(number, float(cap)) if cap is not None else number


def _整数(value=None, default=0, min_value=None, max_value=None, **kwargs):
    """配置里的整数：坏值退默认、可按上下限钳制；保留显式 0。"""
    if "值" in kwargs:
        value = kwargs.pop("值")
    if "默认值" in kwargs:
        default = kwargs.pop("默认值")
    if "最小值" in kwargs:
        min_value = kwargs.pop("最小值")
    if "最大值" in kwargs:
        max_value = kwargs.pop("最大值")
    try:
        if isinstance(value, bool):
            number = int(value)
        elif isinstance(value, str):
            text = value.strip()
            if not text:
                return default
            number = int(text)
        else:
            number = int(value)
    except Exception:
        try:
            if isinstance(value, str) and value.strip():
                number = int(float(value.strip()))
            else:
                return default
        except Exception:
            return default
    try:
        if min_value is not None:
            number = max(int(min_value), number)
        if max_value is not None:
            number = min(int(max_value), number)
    except Exception:
        return default
    return number


def refresh_config():
    """问宿主要一次配置。设置页改完不用重启桥接。"""
    r = http_json("/dsh-wechat-bridge/state?lite=1")
    c = (r or {}).get("配置") if isinstance(r, dict) else None
    if not isinstance(c, dict):
        return False
    try:
        # 宿主 /state 永远优先；仅在老宿主或手写高级键（如 活跃群）缺省时单次合并磁盘配置兜底。
        disk = _读磁盘配置()
        src = dict(disk)
        src.update(c)
        new_cfg = {
            "群上下文条数": _整数(src.get("群上下文条数"), 0, 0, 50),
            "日记": bool(src.get("日记", True)),
            "日记目录": str(src.get("日记目录") or "").strip(),
            "主人": [str(x).strip() for x in (src.get("主人") or []) if str(x).strip()],
            "屏蔽系统号": bool(src.get("屏蔽系统号", True)),
            "屏蔽规则": normalize_block_rules(
                src.get("屏蔽规则") if "屏蔽规则" in src else None,
                legacy_blocked=src.get("屏蔽"),
                legacy_blacklist=src.get("黑名单"),
            ),
            # 群里不带 @ 直接喊这些名字也算点名（支持 list 或逗号分隔字符串）。
            "点名触发词": resolve_mention_aliases(src.get("点名触发词")),
            # 宿主按聊天当前生效人设计算的专属点名映射（群友严格隔离，主人含切人设词）
            "人设点名映射": normalize_chat_mention_map(r.get("人设点名映射")),
            # 绑定过的聊天名：这几个永远放行「会话存在」检查，改名/查库抽风都不误丢
            "绑定名": [str(b.get("聊天") or "").strip() for b in (src.get("绑定") or [])
                    if str(b.get("聊天") or "").strip()],
            "活跃群": [str(x).strip() for x in (src.get("活跃群") or []) if str(x).strip()],
            "批量群": (
                [str(x).strip() for x in (src.get("批量群") or []) if str(x).strip()]
                if "批量群" in src else list(DEFAULT_批量群)
            ),
            "群回复间隔秒": _浮点(src.get("群回复间隔秒"), 0.0),
            "群每小时上限": _浮点(src.get("群每小时上限"), 0.0),
            # 群里消息被读到的时候已经过了多久，就算过期：宁可沉默也别补聊旧话题
            "群过期秒": _浮点(src.get("群过期秒"), 90.0),
            "批最短秒": _浮点(src.get("批最短秒"), 30.0),
            "批静默秒": _浮点(src.get("批静默秒"), 7.0),
            "批最长秒": _浮点(src.get("批最长秒"), 90.0),
            "批过期秒": _浮点(src.get("批过期秒"), 120.0),
            "批自适应": bool(src.get("批自适应", True)),
            "AI乒乓防线": bool(src.get("AI乒乓防线", True)),
            "AI乒乓账号": normalize_ai_accounts(src.get("AI乒乓账号")),
            "AI乒乓上限": _整数(src.get("AI乒乓上限"), AI_PINGPONG_LIMIT, 0, 20),
            "AI乒乓冷却秒": _浮点(src.get("AI乒乓冷却秒"), AI_PINGPONG_COOL_SEC, 3600.0),
            "优先独立子窗": bool(src.get("优先独立子窗", True)),
            "启动自动弹子窗": bool(src.get("启动自动弹子窗", True)),
            "副屏常驻": bool(src.get("副屏常驻", True)),
            "用户活跃避让": bool(src.get("用户活跃避让", True)),
            "全屏护航": bool(src.get("全屏护航", True)),
            "最小化自动弹子窗": bool(src.get("最小化自动弹子窗", True)),
            "托盘隐藏自动弹子窗": bool(src.get("托盘隐藏自动弹子窗", True)),
            "隐藏主窗弹子窗空闲毫秒": int(_浮点(
                src.get("隐藏主窗弹子窗空闲毫秒")
                if src.get("隐藏主窗弹子窗空闲毫秒") is not None else 8000, 8000)),
            "长轮询秒": int(_浮点(src.get("长轮询秒"), 20, 25)),
            "自动清理天数": _浮点(
                src.get("自动清理天数") if src.get("自动清理天数") is not None else 60, 60),
            "异常桌面通知": bool(src.get("异常桌面通知", True)),
            "语音转文字": bool(src.get("语音转文字", False)),
            "语音接口": str(src.get("语音接口") or "").strip() or "local",
            "语音模型": str(src.get("语音模型") or "").strip(),
            "看图": bool(src.get("看图", True)),
            "外人人物卡": bool(src.get("外人人物卡", True)),
            "静态梗图可偷": bool(src.get("静态梗图可偷", True)),
            "表情包转GIF发送": bool(src.get("表情包转GIF发送", True)),
            "表情包GIF双帧兼容": bool(src.get("表情包GIF双帧兼容", True)),
            "日志级别": wx_logger.normalize_level(src.get("日志级别"), "INFO"),
            "调试模式截止": max(0, int(_浮点(src.get("调试模式截止"), 0))),
            "日志结构化事件": bool(src.get("日志结构化事件", True)),
        }
        with _cfg_lock_ctx():
            _broadcast("CFG", new_cfg)
            # 设置页改完「点名触发词」立即合并进全局 ALIASES，无需重启桥接。
            _broadcast("ALIASES", resolve_mention_aliases(new_cfg.get("点名触发词"), CLI_ALIASES))
            _broadcast("CFG_TS", time.time())
            try:
                apply_log_policy(
                    level=new_cfg.get("日志级别"),
                    debug_until_ms=new_cfg.get("调试模式截止"),
                    events_enabled=new_cfg.get("日志结构化事件"),
                )
            except Exception:
                pass
        return True
    except Exception as e:
        log_warn("cfg", "解析配置失败", exc=e, event="config.refresh_error")
        return False

def http_json(path, payload=None, method=None, timeout=20, trace_id=None):
    url = DSH + path
    data = None
    headers = {"content-type": "application/json"}
    if TOKEN:
        headers["x-bridge-token"] = TOKEN
    _tid = str(trace_id or "").strip()
    if not _tid and isinstance(payload, dict):
        _tid = str(payload.get("traceId") or "").strip()
    if _tid:
        headers["X-Trace-Id"] = _tid[:40]
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        method = method or "POST"
    req = urllib.request.Request(url, data=data, headers=headers, method=method or "GET")
    _t0 = time.time()
    _method = method or ("POST" if payload is not None else "GET")
    try:
        # 长轮询会给 wait+10 秒；普通请求仍用 20 秒
        with urllib.request.urlopen(req, timeout=float(timeout or 20)) as r:
            res = json.loads(r.read().decode("utf-8") or "{}")
            _cost = round((time.time() - _t0) * 1000.0, 1)
            try:
                log_debug("cfg", "HTTP 请求完成", trace=_tid, event="http.req",
                          path=path, method=_method, costMs=_cost, ok=True)
            except Exception:
                pass
            return res
    except urllib.error.HTTPError as e:
        _body = ""
        try:
            raw = e.read(240)
            _body = bytes(raw[:240]).decode("utf-8", "replace").strip()
        except Exception:
            _body = ""
        _cost = round((time.time() - _t0) * 1000.0, 1)
        _msg = "HTTP %s" % e.code
        if _body:
            _msg += ": " + _body
        try:
            log_warn("cfg", "HTTP 请求失败", trace=_tid, event="http.error",
                     path=path, method=_method, status=e.code, httpStatus=e.code,
                     costMs=_cost, err=_msg[:300])
        except Exception:
            pass
        return {
            "ok": False, "说": _msg, "httpStatus": int(getattr(e, "code", 0) or 0),
            "errBody": _body, "costMs": _cost,
        }
    except Exception as e:
        _cost = round((time.time() - _t0) * 1000.0, 1)
        try:
            log_warn("cfg", "HTTP 请求异常", trace=_tid, event="http.error",
                     path=path, method=_method, costMs=_cost,
                     errType=type(e).__name__, err=str(e)[:200])
        except Exception:
            pass
        return {"ok": False, "说": str(e), "costMs": _cost}


# ---------- 兼容同步与运行状态容器 ----------
_SYNC_MODULES = []
_ACTIVE_CTX = None


def register_sync_module(mod):
    if mod is not None and mod not in _SYNC_MODULES:
        _SYNC_MODULES.append(mod)


def _cfg_lock_ctx():
    """使用 BridgeContext.cfg_lock 串行化配置广播；独立单测无上下文时退化为空上下文。"""
    ctx = _ACTIVE_CTX
    lock = getattr(ctx, "cfg_lock", None) if ctx is not None else None
    return lock if lock is not None else contextlib.nullcontext()


def _broadcast(name, value):
    """同步更新配置/全局开关，兼容测试里对 wechat_bridge.CFG / ALIASES 等的 monkeypatch。"""
    with _cfg_lock_ctx():
        globals()[name] = value
        for _m in list(_SYNC_MODULES):
            if _m is sys.modules.get(__name__):
                continue
            try:
                setattr(_m, name, value)
            except Exception:
                pass
        _bm = sys.modules.get("wechat_bridge")
        if _bm is not None and name in vars(_bm):
            try:
                vars(_bm)[name] = value
            except Exception:
                pass
        if _ACTIVE_CTX is not None:
            try:
                setattr(_ACTIVE_CTX, name, value)
                _ACTIVE_CTX.shared[name] = value
            except Exception:
                pass


class BridgeContext:
    """桥接层共享状态容器：配置、锁、发送熔断、有序去重与跨模块调用表。"""

    def __init__(self):
        global _ACTIVE_CTX
        self.modules = []
        self.fn = {}
        self.shared = {}
        self.cfg_lock = threading.RLock()
        self.send_guard = {"stuck_thread": None, "cooldown_until": 0.0}
        self.send_lock_box = [threading.Lock()]
        self.gui_box = {"gui": None}
        self.ordered_dedupe = OrderedDict()
        self._stop_event = threading.Event()
        self._http_bg_sem = threading.Semaphore(4)
        self.CFG = CFG
        self.db = None
        self.me = ""
        self.listener = None
        _ACTIVE_CTX = self

    def attach(self, module):
        if module is not None and module not in self.modules:
            self.modules.append(module)
        for k, v in list(self.shared.items()):
            try:
                setattr(module, k, v)
            except Exception:
                pass
        return self

    def publish(self, mapping):
        for k, v in dict(mapping or {}).items():
            self.shared[k] = v
            try:
                setattr(self, k, v)
            except Exception:
                pass
            for m in list(self.modules):
                try:
                    setattr(m, k, v)
                except Exception:
                    pass
            if callable(v):
                self.fn[k] = v
        return self

    def adopt(self, mapping):
        return self.publish(mapping)

    def bind_module_symbols(self, modules):
        """把各模块定义的函数符号注入其余模块全局，供原 main 内联调用无缝互调。"""
        for src in modules:
            src_name = getattr(src, "__name__", "")
            try:
                items = list(vars(src).items())
            except Exception:
                continue
            for name, val in items:
                if name.startswith("__"):
                    continue
                if getattr(val, "__module__", None) == src_name:
                    for dst in modules:
                        if not hasattr(dst, name):
                            try:
                                setattr(dst, name, val)
                            except Exception:
                                pass
        return self


def _lazy_proxy(name):
    def _fn(*args, **kwargs):
        active = _ACTIVE_CTX
        if active is not None and name in active.fn:
            return active.fn[name](*args, **kwargs)
        raise RuntimeError("wechat bridge runtime not initialized: %s" % name)
    _fn.__name__ = name
    _fn.__qualname__ = name
    return _fn

wx_config = sys.modules[__name__]
register_sync_module(wx_config)
