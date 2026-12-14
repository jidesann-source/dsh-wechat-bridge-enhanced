#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
DSH · 微信桥接（不注入、不修改微信）

原理：
  - 收：读微信 4.x 本地 SQLite 数据库（只读，要求微信处于登录状态）
  - 发：Windows UI 自动化 + 剪贴板，驱动微信窗口真的去打字发送
  - 中间：把消息推给 DSH 插件（POST /dsh-wechat-bridge/receive），
          再把待发的取回来（GET /dsh-wechat-bridge/outbox）

一般不用手跑 —— DSH 设置页里点「启动桥接」，插件会用自己建的 venv 起它。

手跑：
  <venv>\\Scripts\\python.exe bridge\\wechat_bridge.py --dsh http://127.0.0.1:3080
"""

import argparse
import base64
from collections import deque
import contextlib
import hashlib
import html
import json
import logging
from logging.handlers import RotatingFileHandler
import os
import random
import re
import signal
import sys
import tempfile
import shutil
import threading
import time
import traceback
import unicodedata
import urllib.error
import urllib.request

# 2026-11-29：群批量的分组逻辑抽到同目录 wx_batch.py（纯函数，能单独测）。
# 注意：桥接用的自带的 Python 是嵌入式发行版（python312._pth），解释器不会把脚本目录
# 放进 sys.path —— 不自己加的话 `import wx_batch` 会 ModuleNotFoundError（14:27 踩过，
# 桥接起来一秒就退 code=1）。
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from wx_batch import (plan_packages, batch_text, hint_for, detect_account_mention,
                     strip_silence, image_paths_for,
                     clean_text, translate_at_names, parse_room_ext, build_name_map,
                     merge_room_names, prune_room_names, name_map_from_table, at_names,
                     resolve_takeover, batch_pacing, backoff_after, backoff_label,
                     backoff_active, pacing_summary, TIER_FIXED, TIER_MENTION,
                     BACKOFF_STREAK, BACKOFF_IDLE_RESET_SEC, FLOOD_WINDOW_SEC,
                     HOT_WINDOW_SEC, COOLDOWN_RESET_SEC, JITTER_MAX,
                     AI_PINGPONG_LIMIT, SOLO_PINGPONG_LIMIT, AI_PINGPONG_COOL_SEC,
                     normalize_ai_accounts, check_pingpong_gate, record_pingpong_reply,
                     chat_target_matches, is_placeholder_chat_title,
                     match_popout_window, resolve_mention_aliases, build_self_names,
                     is_master_persona_command, normalize_chat_mention_map,
                     resolve_chat_mention_aliases,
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
    clipboard_text_guard, is_sent_image_message,
)
from wx_ops import (
    HealthTracker, PopoutAutoGuard, calc_typing_delay, calc_reply_pacing_delay, calc_defer_retry,
    cleanup_old_files, cleanup_temp_files, notify_windows, send_with_defer_retry,
    should_apply_pacing_delay, extract_heartbeat_commands,
    SYSTEM_BLOCK_CHATS, normalize_block_rules, evaluate_block_rule,
    is_master_rotate_command,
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
# 日志滚动单写：优先写 ~/.dsh/logs/wechat-bridge.log（2MB × 3 份），避免双写两份重复大日志；
# 仅主日志目录不可写时才兜底落到 bridge.log。
LOG_HOME = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
LOG_HOME_PATH = os.path.join(LOG_HOME, "logs", "wechat-bridge.log")
LOG_MAX_BYTES = 2 * 1024 * 1024
LOG_BACKUP_COUNT = 3
_LOG = None
_LOG_LOCK = threading.Lock()

# 可选的小补丁：同目录有 uia_compat.py 就加载（某些微信小版本需要）
UIA_COMPAT = True


class _SafeRotatingFileHandler(RotatingFileHandler):
    """Windows 下若旧进程或外部工具占用日志文件，滚动重命名遇 PermissionError 时静默跳过。"""

    def doRollover(self):
        try:
            super().doRollover()
        except PermissionError:
            if self.stream is None and not self.delay:
                try:
                    self.stream = self._open()
                except Exception:
                    pass


def make_rotating_handler(path, max_bytes=LOG_MAX_BYTES, backup_count=LOG_BACKUP_COUNT):
    """建一个 UTF-8 滚动文件 handler；目录不存在就自动建。"""
    folder = os.path.dirname(os.path.abspath(path))
    if folder:
        os.makedirs(folder, exist_ok=True)
    h = _SafeRotatingFileHandler(path, maxBytes=int(max_bytes),
                                 backupCount=int(backup_count), encoding="utf-8")
    h.setFormatter(logging.Formatter("%(message)s"))
    return h


def _get_logger():
    global _LOG
    if _LOG is not None:
        return _LOG
    with _LOG_LOCK:
        if _LOG is not None:
            return _LOG
        logger = logging.getLogger("dsh_wechat_bridge")
        logger.setLevel(logging.INFO)
        logger.propagate = False
        for old in list(logger.handlers):
            logger.removeHandler(old)
            try:
                old.close()
            except Exception:
                pass
        added = False
        env_log = str(os.environ.get("DSH_WECHAT_BRIDGE_LOG_FILE") or "").strip()
        if env_log.lower() in ("null", "none", "off", "nul"):
            logger.addHandler(logging.NullHandler())
            _LOG = logger
            return logger
        cand_paths = ([env_log] if env_log else []) + [LOG_HOME_PATH, LOG_PATH]
        for path in cand_paths:
            try:
                logger.addHandler(make_rotating_handler(path))
                added = True
                break
            except Exception:
                pass
        if not added:
            logger.addHandler(logging.NullHandler())
        _LOG = logger
        return logger


def log(*a):
    line = "%s %s" % (time.strftime("%Y-%m-%d %H:%M:%S"), " ".join(str(x) for x in a))
    try:
        print(line, flush=True)
    except Exception:
        pass
    try:
        _get_logger().info(line)
    except Exception:
        pass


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
    # 批量群节奏（2026-11-30 改成可调）；真值由 refresh_config 从配置里拉
    "批量群": [],
    "批最短秒": 30,
    "批静默秒": 7,
    "批最长秒": 90,
    "批过期秒": 120,
    # 2026-11-30：批自适应（点名快通道 / 热聊 / 刷屏旁观 / [不回] 退避）。
    # 默认开；关掉时严格用上面四个基准值，等价于改造前的固定节奏。
    "批自适应": True,
    # 2026-11-30：微信窗口与防抢鼠标。三项都默认开。
    "优先独立子窗": True,
    "启动自动弹子窗": True,
    "副屏常驻": True,
    "用户活跃避让": True,
    "全屏护航": True,
    # 2026-11-30 第二波：长轮询 / 自动清理 / 异常桌面通知 / 语音转文字
    "长轮询秒": 20,
    "自动清理天数": 7,
    "异常桌面通知": True,
    "语音转文字": False,
    "语音接口": "local",
    "语音模型": "",
}
CFG_TS = 0.0

# 微信里收到的图片 / 表情包落盘到这里，再把路径交给宿主去看图
INBOUND_DIR = os.path.join(
    os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh"),
    "wechat-inbound",
)
# 宿主把解密/密钥临时文件也放在 $DSH_HOME/wx-tmp；自动清理一并扫。
WX_TMP_DIR = os.path.join(os.path.dirname(INBOUND_DIR), "wx-tmp")
# 桥接持久化游标：记录每个聊天与全局最后处理到的消息时间戳，供重启补拉使用。
CURSOR_PATH = os.path.join(os.path.expanduser("~"), ".dsh", "wechat-bridge-cursor.json")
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


def refresh_config():
    """问宿主要一次配置。设置页改完不用重启桥接。"""
    global CFG, CFG_TS, ALIASES
    r = http_json("/dsh-wechat-bridge/state")
    c = (r or {}).get("配置") if isinstance(r, dict) else None
    if not isinstance(c, dict):
        return False
    try:
        # 宿主 /state 永远优先；仅在老宿主或手写高级键（如 活跃群）缺省时单次合并磁盘配置兜底。
        disk = _读磁盘配置()
        src = dict(disk)
        src.update(c)
        CFG = {
            "群上下文条数": max(0, min(50, int(src.get("群上下文条数") or 0))),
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
            "群回复间隔秒": max(0.0, float(src.get("群回复间隔秒") or 0)),
            "群每小时上限": max(0.0, float(src.get("群每小时上限") or 0)),
            # 出去的一条话超过这么多字就拆成几条发；0 = 不拆，整条发（配合单轮多句气泡默认 0）
            "拆条上限": max(0, min(2000, int(src.get("拆条上限") if src.get("拆条上限") is not None else 0))),
            # 群里消息被读到的时候已经过了多久，就算过期：宁可沉默也别补聊旧话题
            "群过期秒": max(0.0, float(src.get("群过期秒") or 90)),
            "批最短秒": max(0.0, float(src.get("批最短秒") or 30)),
            "批静默秒": max(0.0, float(src.get("批静默秒") or 7)),
            "批最长秒": max(0.0, float(src.get("批最长秒") or 90)),
            "批过期秒": max(0.0, float(src.get("批过期秒") or 120)),
            "批自适应": bool(src.get("批自适应", True)),
            "AI乒乓账号": normalize_ai_accounts(src.get("AI乒乓账号")),
            "AI乒乓上限": max(0, min(20, int(
                src.get("AI乒乓上限") if src.get("AI乒乓上限") is not None else AI_PINGPONG_LIMIT))),
            "AI乒乓冷却秒": max(0.0, min(3600.0, float(
                src.get("AI乒乓冷却秒") if src.get("AI乒乓冷却秒") is not None else AI_PINGPONG_COOL_SEC))),
            "优先独立子窗": bool(src.get("优先独立子窗", True)),
            "启动自动弹子窗": bool(src.get("启动自动弹子窗", True)),
            "副屏常驻": bool(src.get("副屏常驻", True)),
            "用户活跃避让": bool(src.get("用户活跃避让", True)),
            "全屏护航": bool(src.get("全屏护航", True)),
            "长轮询秒": int(_浮点(src.get("长轮询秒"), 20, 120)),
            "自动清理天数": _浮点(
                src.get("自动清理天数") if src.get("自动清理天数") is not None else 7, 7),
            "异常桌面通知": bool(src.get("异常桌面通知", True)),
            "语音转文字": bool(src.get("语音转文字", False)),
            "语音接口": str(src.get("语音接口") or "").strip() or "local",
            "语音模型": str(src.get("语音模型") or "").strip(),
        }
        # 设置页改完「点名触发词」立即合并进全局 ALIASES，无需重启桥接。
        ALIASES = resolve_mention_aliases(CFG.get("点名触发词"), CLI_ALIASES)
        CFG_TS = time.time()
        return True
    except Exception as e:
        log("解析配置失败：", repr(e))
        return False


def parse_args():
    global DSH, TOKEN, ONLY_CHATS, SEND_ENABLED, SKIP_OLDER, POLL_SEC, CLI_ALIASES

    p = argparse.ArgumentParser(description="DSH WeChat bridge")
    p.add_argument("--dsh", default=os.environ.get("DSH_ORIGIN", "http://127.0.0.1:3080"))
    p.add_argument("--token", default=os.environ.get("DSH_BRIDGE_TOKEN", ""))
    p.add_argument("--only", default="", help="只转这些聊天，逗号分隔（留空 = 全部）")
    p.add_argument("--aliases", default=DEFAULT_ALIASES, help="群里叫这些名字才算在跟我说话")
    p.add_argument("--no-send", action="store_true", help="只收不发")
    p.add_argument("--skip-older", type=float, default=15.0)
    p.add_argument("--poll", type=float, default=2.0)
    a = p.parse_args()

    DSH = str(a.dsh).rstrip("/")
    TOKEN = str(a.token or "")
    ONLY_CHATS = [x.strip() for x in str(a.only or "").split(",") if x.strip()]
    CLI_ALIASES = resolve_mention_aliases(a.aliases)
    SEND_ENABLED = not a.no_send
    SKIP_OLDER = float(a.skip_older or 15.0)
    POLL_SEC = float(a.poll or 2.0)
    return a


# 正文清洗挪到 wx_batch.clean_text()（2026-11-29：以前这里把 @名字 全删了，
# 她看不见 @ 的是谁；只发一句「@某人」的消息还会被当空消息丢掉）。见文件顶部 import。


# ---------- B 站短链自动展开 ----------
# 微信卡片 / 普通文本里常是 b23.tv 短链，而 bili_humanism_read 只认完整
# bilibili.com/video/BV... 或裸 BV 号。接手时先展开，模型拿到的就是规范地址。
_BILI_SHORT_IN_TEXT_RE = re.compile(
    r"(?<![0-9A-Za-z_])((?:https?://)?(?:b23\.tv|bili2233\.cn)/"
    r"[^\s\"'<>）)，。；、！？：\]}]+)",
    re.I,
)


def 展开B站短链(text, limit=2):
    """把正文中的 b23.tv / bili2233.cn 短链展开成规范 B 站视频/图文地址；失败原样保留。"""
    if not text or not isinstance(text, str):
        return text
    used = [0]

    def _替换(match):
        if used[0] >= limit:
            return match.group(0)
        raw = match.group(1)
        trimmed = raw.rstrip(".,;，。；、")
        suffix = raw[len(trimmed):]
        target = trimmed
        if not re.match(r"(?i)^https?://", target):
            target = "https://" + target
        used[0] += 1
        try:
            resolved = resolve_bili_short_url(target, timeout=1.8)
        except Exception:
            return match.group(0)
        if resolved and resolved != target and any(
            seg in resolved for seg in (
                "bilibili.com/video/",
                "bilibili.com/opus/",
                "bilibili.com/read/cv",
            )
        ):
            return resolved + suffix
        return match.group(0)

    try:
        return _BILI_SHORT_IN_TEXT_RE.sub(_替换, text)
    except Exception:
        return text


# ---------- 引用消息（含「引用了一张图片」） ----------
# 2026-11-28：以前引用一张图，桥接会把被引用那张图的原始 XML
# （`<?xml ... <img aeskey=...>`）当文字塞进她的上下文，她看到的是一串源码。
# 现在只给一句「引用了一张图片」；如果那张图刚发过、本地还留着，就把图一起交给
# 宿主去看图（宿主会描述成「对方发来一张图片：…」），不用重新下载。

_REFER_BLOCK = re.compile(r"<refermsg\b[^>]*>(.*?)</refermsg\s*>", re.S | re.I)
_RE_REFER_CONTENT = re.compile(r"<content\b[^>]*>(.*?)</content\s*>", re.S | re.I)
_RE_REFER_TYPE = re.compile(r"<type>\s*(\d+)\s*</type>", re.I)
_RE_CDATA = re.compile(r"<!\[CDATA\[(.*?)\]\]>", re.S)
_RE_VIDEO_PLACEHOLDER = re.compile(r"^\s*null\s*:\s*(\d+)\s*:\s*(\d+)\s*$", re.I)
_RE_VIDEO_LENGTH = re.compile(
    r"\b(?:playlength|videoplaylength|duration)\s*[=:]\s*[\"']?(\d+)", re.I)
_RE_REFER_SVRID = re.compile(r"<svrid\b[^>]*>(.*?)</svrid\s*>", re.I | re.S)
# 兼容旧变量名（视频引用曾单独用这个名字）。
_RE_VIDEO_SVRID = _RE_REFER_SVRID
# 微信 4.2 引用表情包的正文不是 XML，而是 "时间戳:0:<32位md5>"。
_RE_REFER_EMOJI_MD5 = re.compile(
    r"^\s*\d+:\d+:([0-9a-fA-F]{32})(?:[:\s]|$)")
_RE_REFER_HEX32 = re.compile(
    r"(?<![0-9a-fA-F])([0-9a-fA-F]{32})(?![0-9a-fA-F])")
_RE_REFER_TITLE = re.compile(r"<title\b[^>]*>(.*?)</title\s*>", re.S | re.I)
_RE_IMG_MD5 = re.compile(r'(?:md5="([0-9a-fA-F]{32})"|<emoticonmd5>\s*([0-9a-fA-F]{32})\s*</emoticonmd5>)', re.I)
_RE_IMG_AES = re.compile(r'aeskey="([0-9a-fA-F]{16,64})"')

# 图片引用键（md5 / aeskey / svrid / 会话内 local_id）→ 本地路径。上限 500，
# 持久化到 $DSH_HOME/wechat-refimg-cache.json，桥重启后仍能找回被引用的原图。
_引用图缓存 = {}
_引用图缓存上限 = 500
_引用图缓存已加载 = False
_引用图缓存锁 = threading.Lock()

# 缓存未命中时，由主程序注入的「按 svrid 反查原消息并落盘」回调。
# 回调签名：fn(keys, chat="") -> 本地图片路径或 ""。
_引用图反查器 = None
_引用图反查锁 = threading.Lock()
_引用图反查超时 = 3.0
_引用图反查失败 = {}
_引用图反查失败秒 = 30.0


def _引用图缓存路径():
    """动态按 DSH_HOME 拼缓存路径，绝不写死本机目录。"""
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    return os.path.join(home, "wechat-refimg-cache.json")


def _加载引用图缓存(force=False):
    global _引用图缓存已加载
    with _引用图缓存锁:
        if _引用图缓存已加载 and not force:
            return
        _引用图缓存已加载 = True
    path = _引用图缓存路径()
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return
    items = data.get("items") if isinstance(data, dict) else None
    if not isinstance(items, dict):
        items = data if isinstance(data, dict) else {}
    with _引用图缓存锁:
        for key, value in items.items():
            if not key or not value:
                continue
            _引用图缓存[str(key)] = str(value)
        while len(_引用图缓存) > _引用图缓存上限:
            try:
                _引用图缓存.pop(next(iter(_引用图缓存)))
            except Exception:
                break


def _写引用图缓存():
    """原子写：先写同目录临时文件再 os.replace，避免半截 JSON 把缓存读坏。"""
    path = _引用图缓存路径()
    with _引用图缓存锁:
        items = dict(_引用图缓存)
    tmp = "%s.tmp.%d.%d" % (path, os.getpid(), time.time_ns())
    try:
        folder = os.path.dirname(os.path.abspath(path))
        if folder:
            os.makedirs(folder, exist_ok=True)
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"items": items}, f, ensure_ascii=False)
            f.flush()
            try:
                os.fsync(f.fileno())
            except Exception:
                pass
        os.replace(tmp, path)
    except Exception:
        try:
            if os.path.exists(tmp):
                os.unlink(tmp)
        except Exception:
            pass


def _规范引用键(value):
    """归一化引用键：32 位 md5 / 16~64 位 aeskey 统一小写，svrid 保持数字。"""
    key = str(value or "").strip()
    if not key:
        return ""
    if re.fullmatch(r"[0-9a-fA-F]{32}", key):
        return key.lower()
    if re.fullmatch(r"[0-9a-fA-F]{16,64}", key) and not key.isdigit():
        return key.lower()
    return key


def _指纹键(指纹):
    """把单个指纹 / 指纹列表归一成去重的字符串列表。"""
    if not 指纹:
        return []
    if isinstance(指纹, str):
        raw = [指纹]
    else:
        try:
            raw = list(指纹)
        except Exception:
            raw = [指纹]
    out = []
    for value in raw:
        key = _规范引用键(value)
        if key and key not in out:
            out.append(key)
    return out


def _解引用转义(text):
    """引用正文可能被 CDATA + HTML 实体套了不止一层，逐层解到稳定为止。"""
    s = str(text or "")
    for _ in range(3):
        try:
            unescaped = html.unescape(s)
        except Exception:
            break
        if unescaped == s:
            break
        s = unescaped
    return s


def 图指纹列表(text):
    """从图片/表情包 XML 同时提取 md5 和 aeskey（有哪个返回哪个）。

    原图那条消息常带 md5、引用 XML 里却只带 aeskey；单指纹匹配会漏。
    引用内容偶尔会被 HTML 实体再套一层，这里统一解开后再提。
    """
    s = _解引用转义(text)
    out = []
    for pattern in (_RE_IMG_MD5, _RE_IMG_AES):
        for m in pattern.finditer(s):
            key = next((g for g in m.groups() if g), "").lower()
            if key and key not in out:
                out.append(key)
    return out


def 引用键列表(text):
    """提取 md5 / aeskey / svrid 全量引用键（顺序稳定、去重）。

    ``svrid`` 是微信消息唯一 ID：即使图片是桥自己发的、本地临时文件已删、
    或缓存建立之前的历史图，也能拿它回查原消息并重新解密。
    """
    s = _解引用转义(text)
    out = 图指纹列表(s)
    for m in _RE_REFER_SVRID.finditer(s):
        svrid = html.unescape(m.group(1)).strip()
        if svrid.isdigit() and len(svrid) >= 8 and svrid not in out:
            out.append(svrid)
    return out


def 图指纹(text):
    """兼容旧调用：返回主指纹（md5 优先，其次 aeskey）。"""
    keys = 图指纹列表(text)
    return keys[0] if keys else ""


def _提取svrid(keys):
    """从引用键里挑出数字 svrid（兼容 ``svrid:`` 前缀）。"""
    for key in keys or []:
        raw = str(key or "").strip()
        if raw.lower().startswith("svrid:"):
            raw = raw.split(":", 1)[1].strip()
        if raw.isdigit() and len(raw) >= 8:
            return raw
    return ""


def _设置引用图反查器(fn):
    """主程序注入「按 svrid 反查原消息并落盘」的回调；传 None 可注销。"""
    global _引用图反查器
    _引用图反查器 = fn if callable(fn) else None


def _引用图本地键(chat, local_id):
    try:
        lid = int(local_id)
    except Exception:
        return ""
    chat = str(chat or "").strip()
    if not chat or lid <= 0 or "/" in chat or "\\" in chat:
        return ""
    return "local:%s:%d" % (chat, lid)


def _复用本地图片(chat, local_id, inbound_dir=None):
    """复用 ``wechat-inbound/images/<chat>_<local_id>.*`` 已落盘图。

    优先 ``_h`` 原图，其次普通档，最后缩略图；只接受非空、可识别扩展名。
    """
    chat = str(chat or "").strip()
    try:
        lid = int(local_id)
    except Exception:
        return ""
    if not chat or lid <= 0 or "/" in chat or "\\" in chat:
        return ""
    folder = os.path.join(str(inbound_dir or INBOUND_DIR), "images")
    prefix = "%s_%d" % (chat, lid)
    best = ""
    best_score = -1
    try:
        names = os.listdir(folder)
    except Exception:
        return ""
    for name in names:
        if not name.startswith(prefix):
            continue
        rest = name[len(prefix):]
        if rest.startswith("_thumb"):
            score, tail = 1, rest[len("_thumb"):]
        elif rest.startswith("_h"):
            score, tail = 3, rest[len("_h"):]
        elif rest.startswith("."):
            score, tail = 2, rest
        else:
            continue
        if not tail.startswith("."):
            continue
        if os.path.splitext(name)[1].lower() not in (".jpg", ".jpeg", ".png", ".gif", ".webp"):
            continue
        path = os.path.join(folder, name)
        try:
            if not os.path.isfile(path) or os.path.getsize(path) <= 0:
                continue
        except OSError:
            continue
        if score > best_score:
            best, best_score = path, score
    return best


def 记引用图(指纹, path, svrid="", local_id=None, chat=""):
    """登记图片引用键 → 本地路径；md5 / aeskey / svrid / local_id 多键持久化。

    兼容直接传原始 XML（``<img md5=... aeskey=...>`` / 含 ``<svrid>``）：
    内部先抽引用键。svrid 与 local_id 由调用方按需补充。
    """
    if isinstance(指纹, str) and (
            "md5=" in 指纹 or "aeskey=" in 指纹 or "<" in 指纹):
        指纹 = 引用键列表(指纹)
    keys = _指纹键(指纹)
    svrid = str(svrid or "").strip()
    if svrid.isdigit() and len(svrid) >= 8:
        for key in (svrid, "svrid:" + svrid):
            if key not in keys:
                keys.append(key)
    local_key = _引用图本地键(chat, local_id)
    if local_key and local_key not in keys:
        keys.append(local_key)
    if not keys or not path:
        return
    _加载引用图缓存()
    p = str(path)
    changed = False
    with _引用图缓存锁:
        for key in keys:
            if _引用图缓存.get(key) != p:
                _引用图缓存[key] = p
                changed = True
        while len(_引用图缓存) > _引用图缓存上限:
            try:
                _引用图缓存.pop(next(iter(_引用图缓存)))
            except Exception:
                break
    if changed:
        _写引用图缓存()


def _带超时调用(fn, timeout):
    """在线程里跑只读反查，超时立即返回；绝不让 DB 锁/密钥扫描卡住监听线程。"""
    box = {}

    def _run():
        try:
            box["value"] = fn()
        except Exception as exc:  # noqa: BLE001
            box["error"] = exc

    t = threading.Thread(target=_run, daemon=True)
    t.start()
    t.join(max(0.01, float(timeout)))
    if t.is_alive():
        raise TimeoutError("引用图反查超时")
    if "error" in box:
        raise box["error"]
    return box.get("value") or ""


def 找引用图(指纹, chat="", local_id=None, resolver=None, timeout=None):
    """按 md5 / aeskey / svrid / local_id 找原图。

    顺序：内存+持久化缓存 → stickers/<md5> 磁盘兜底 → 已落盘 images 复用 →
    svrid 回查原消息并解密。反查带硬超时，失败/DB 忙/非图片一律优雅降级。
    """
    keys = _指纹键(指纹)
    if not keys:
        return ""
    lookup = list(keys)
    svrid = _提取svrid(keys)
    if svrid:
        for key in (svrid, "svrid:" + svrid):
            if key not in lookup:
                lookup.append(key)
    local_key = _引用图本地键(chat, local_id)
    if local_key and local_key not in lookup:
        lookup.append(local_key)
    _加载引用图缓存()
    with _引用图缓存锁:
        cached = {key: _引用图缓存.get(key) or "" for key in lookup}
    for key in lookup:
        p = cached.get(key) or ""
        if p and os.path.isfile(p):
            return p
    # 表情包落盘名就是 md5：缓存被清/桥重启后仍能直接命中。
    for key in keys:
        if not re.fullmatch(r"[0-9a-fA-F]{32}", key):
            continue
        for name in (key, key.lower()):
            for ext in ("png", "jpg", "gif", "webp"):
                p = os.path.join(INBOUND_DIR, "stickers", name + "." + ext)
                try:
                    if os.path.isfile(p):
                        return p
                except Exception:
                    pass
    # 普通图片以前按 <chatId>_<localId>.jpg 落盘：知道 local_id 时先复用。
    p = _复用本地图片(chat, local_id)
    if p:
        return p

    fn = resolver if resolver is not None else _引用图反查器
    if not callable(fn):
        return ""
    now = time.time()
    if svrid:
        with _引用图反查锁:
            failed = _引用图反查失败.get(svrid)
        if failed and now - float(failed[0] or 0) < _引用图反查失败秒:
            return ""
    try:
        wait = _引用图反查超时 if timeout is None else float(timeout)
        p = _带超时调用(lambda: fn(keys, chat=chat), wait)
    except Exception:
        p = ""
    if p and os.path.isfile(str(p)):
        p = str(p)
        记引用图(keys, p, svrid=svrid, chat=chat)
        if svrid:
            with _引用图反查锁:
                _引用图反查失败.pop(svrid, None)
        return p
    if svrid:
        with _引用图反查锁:
            _引用图反查失败[svrid] = (time.time(), "miss")
            while len(_引用图反查失败) > 200:
                try:
                    _引用图反查失败.pop(next(iter(_引用图反查失败)))
                except Exception:
                    break
    return ""


def _消息行字段(row, name, default=None):
    try:
        return row[name]
    except Exception:
        pass
    try:
        return dict(row).get(name, default)
    except Exception:
        return default


def 查找图消息按svrid(db, chat, svrid):
    """只读按 svrid 反查原消息行；优先单条 SQL，失败再退近期图片行扫描。"""
    chat = str(chat or "").strip()
    sid = str(svrid or "").strip()
    if not chat or not sid.isdigit():
        return None
    run = getattr(db, "_run_msg_query", None)
    shard_rows = getattr(db, "_shard_rows", None)
    if callable(run) and callable(shard_rows):
        try:
            rows = run(
                chat,
                lambda tables: shard_rows(
                    tables, "WHERE server_id=?", (int(sid),)),
            ) or []
            if rows:
                rows.sort(key=lambda r: int(_消息行字段(r, "sort_seq", 0) or 0),
                          reverse=True)
                r = rows[0]
                return {
                    "local_id": _消息行字段(r, "local_id"),
                    "local_type": _消息行字段(r, "local_type", 0),
                    "server_id": _消息行字段(r, "server_id", sid),
                    "shard": _消息行字段(r, "shard", ""),
                    "create_time": _消息行字段(r, "create_time", 0),
                }
        except Exception:
            pass
    try:
        for r in db.get_image_rows(chat, limit=3000) or []:
            if str(r.get("server_id") or "") == sid:
                return {
                    "local_id": r.get("local_id"),
                    "local_type": 3,
                    "server_id": r.get("server_id"),
                    "shard": r.get("shard", ""),
                    "create_time": r.get("create_time", 0),
                }
    except Exception:
        pass
    return None


def _下载器已就绪图片密钥(db, downloader):
    """只取已就绪的图片 AES/XOR 密钥，绝不触发会长时间等待的内存扫描。"""
    raw = getattr(downloader, "_img_key", None)
    if isinstance(raw, (tuple, list)) and len(raw) >= 2 and raw[0]:
        try:
            return str(raw[0]), int(raw[1] or 0)
        except Exception:
            return str(raw[0]), 0
    single = getattr(downloader, "_image_key", None)
    if single:
        try:
            return str(single), int(getattr(downloader, "_xor_key", 0) or 0)
        except Exception:
            return str(single), 0
    digest = str(getattr(db, "image_digest", "") or "")
    if re.fullmatch(r"[0-9a-fA-F]{32}", digest):
        cfg = int(getattr(db, "cfg_dword", 0) or 0)
        return digest[:16], (cfg & 0xFF if cfg else 0)
    return None


# 进程内图片密钥缓存：account -> (aes_key, xor_key)。
# 启动预热和引用图反查共用，避免重启后首条引用图因为 downloader 还没解过图而失手。
_图片密钥本地缓存 = {}
_图片密钥本地缓存锁 = threading.Lock()


def _读图片密钥缓存文件(db, downloader=None):
    """只读 wechatauto 的 image_keys.json，取本账号已缓存的 AES 密钥。

    与 wechatauto.media.MediaDownloader._key_store() 保持同一路径语义：
    ``<db.workdir>/image_keys.json``，JSON 形如 ``{account: aes_key}``。
    只做一次本地文件读取 + 16 位 hex 校验，绝不做任何进程内存扫描。
    """
    paths = []
    store = getattr(downloader, "_key_store", None)
    if callable(store):
        try:
            p = str(store() or "")
            if p:
                paths.append(p)
        except Exception:
            pass
    workdir = str(getattr(db, "workdir", "") or "")
    if workdir:
        p = os.path.join(workdir, "image_keys.json")
        if p not in paths:
            paths.append(p)
    account = str(getattr(db, "account", "") or "")
    for path in paths:
        try:
            with open(path, "r", encoding="utf-8") as f:
                saved = json.load(f)
        except (OSError, ValueError, TypeError):
            continue
        if not isinstance(saved, dict):
            continue
        key = saved.get(account) if account else None
        if not key and not account:
            # 单账号缓存可能没有 account 键；多账号无法判定归属时宁可不猜。
            values = [v for v in saved.values() if isinstance(v, str)]
            key = values[0] if len(values) == 1 else None
        key = str(key or "").strip()
        if re.fullmatch(r"[0-9a-fA-F]{16}", key):
            return key
    return None


def _推导已缓存xor密钥(db, downloader=None):
    """只从本地已就绪信息推导 XOR 密钥：内存属性 -> cfg_dword -> 缩略图尾字节。"""
    for owner in (downloader, db):
        try:
            raw = getattr(owner, "_xor_key", None)
            if raw is not None:
                return int(raw) & 0xFF
        except Exception:
            pass
    try:
        cfg = int(getattr(db, "cfg_dword", 0) or 0)
    except Exception:
        cfg = 0
    if cfg:
        return cfg & 0xFF
    # 缩略图尾部 FF D9 统计：只读本地文件，最多十几个小文件，毫秒级。
    try:
        collect = getattr(downloader, "_collect_templates", None)
        get_xor = getattr(downloader, "_get_xor_key", None)
        if callable(collect) and callable(get_xor):
            derived = get_xor(collect())
            if derived is not None:
                return int(derived) & 0xFF
    except Exception:
        pass
    return 0x88


def _填入下载器图片密钥(downloader, aes_key, xor_key):
    """把本地缓存密钥填进 downloader 内存；失败不影响调用方。"""
    if downloader is None:
        return
    try:
        setattr(downloader, "_img_key", (str(aes_key), int(xor_key) & 0xFF))
    except Exception:
        pass
    try:
        setattr(downloader, "_xor_key", int(xor_key) & 0xFF)
    except Exception:
        pass


def _加载已缓存图片密钥(db, downloader=None):
    """毫秒级只读预热：加载本机已缓存的图片 AES/XOR 密钥，返回二元组或 None。

    绝不调用 ``detect_image_key()`` / ``_scan_aes_key()``，因此不会扫描微信
    进程内存，也不会出现「重启后首条引用图没收到新图就永远没密钥」的问题。
    读取顺序：downloaders 已就绪 -> 进程内缓存 -> image_keys.json -> 库内派生。
    """
    ready = _下载器已就绪图片密钥(db, downloader)
    if ready:
        return ready
    account = str(getattr(db, "account", "") or "")
    cache_key = account or ("db:%d" % id(db))
    with _图片密钥本地缓存锁:
        cached = _图片密钥本地缓存.get(cache_key)
    if cached:
        _填入下载器图片密钥(downloader, cached[0], cached[1])
        return cached

    aes_key = _读图片密钥缓存文件(db, downloader)
    if not aes_key and downloader is not None:
        # 兼容覆盖了 _key_store() 路径的 wechatauto 版本；该接口只读文件不扫内存。
        loader = getattr(downloader, "_load_persisted_key", None)
        if callable(loader):
            try:
                candidate = loader()
            except Exception:
                candidate = None
            candidate = str(candidate or "").strip()
            if re.fullmatch(r"[0-9a-fA-F]{16}", candidate):
                aes_key = candidate
    if not aes_key:
        return None

    result = (str(aes_key), _推导已缓存xor密钥(db, downloader))
    with _图片密钥本地缓存锁:
        _图片密钥本地缓存[cache_key] = result
    _填入下载器图片密钥(downloader, result[0], result[1])
    return result


def 反查并落盘引用图(db, downloader, chat, keys, inbound_dir=None):
    """按 svrid 反查原图片消息 → 复用/解密落盘 → 补记缓存。失败返回空串。"""
    svrid = _提取svrid(keys)
    if not svrid or not chat:
        return ""
    row = 查找图消息按svrid(db, chat, svrid)
    if not row:
        return ""
    try:
        local_type = int(row.get("local_type") or 0)
        local_id = int(row.get("local_id") or 0)
    except Exception:
        return ""
    if local_type != 3:
        log("引用图反查：svrid=%s 原消息类型=%s，非图片，降级纯文本" % (
            svrid, local_type or "未知"))
        return ""
    p = _复用本地图片(chat, local_id, inbound_dir=inbound_dir)
    if p:
        记引用图(keys, p, svrid=svrid, local_id=local_id, chat=chat)
        log("引用图反查命中已落盘图：local_id=%s" % local_id)
        return p
    fn = getattr(downloader, "download_image", None) if downloader is not None else None
    if not callable(fn):
        return ""
    ready = _下载器已就绪图片密钥(db, downloader)
    if not ready:
        # 刚重启、还没收到过新图时内存里没有密钥；先毫秒级读本地缓存，
        # 绝不在这里触发 detect_image_key() 的内存扫描。
        try:
            ready = _加载已缓存图片密钥(db, downloader)
        except Exception:  # noqa: BLE001
            # 不打印异常详情：OSError 可能带本机路径，这里只做脱敏降级。
            log("引用图反查：本地密钥缓存读取失败（降级纯文本）")
            ready = None
        if ready:
            log("引用图反查：内存密钥未就绪，已用本地缓存密钥（local_id=%s）" % local_id)
    if not ready:
        log("引用图反查：图片密钥尚未就绪，降级纯文本（local_id=%s）" % local_id)
        return ""
    folder = os.path.join(str(inbound_dir or INBOUND_DIR), "images")
    try:
        os.makedirs(folder, exist_ok=True)
        p = fn(
            chat, local_id, save_dir=folder, tier="best",
            shard=row.get("shard"), aes_key=ready[0], xor_key=ready[1],
        )
    except Exception as exc:  # noqa: BLE001
        log("引用图反查解密失败（降级纯文本）：local_id=%s｜%r" % (local_id, exc))
        return ""
    if not p:
        return ""
    try:
        if not os.path.isfile(str(p)) or os.path.getsize(str(p)) <= 0:
            return ""
    except OSError:
        return ""
    p = str(p)
    记引用图(keys, p, svrid=svrid, local_id=local_id, chat=chat)
    log("引用图反查落盘成功：local_id=%s（%d KB）" % (
        local_id, os.path.getsize(p) // 1024))
    return p


def _去CDATA(text):
    return _RE_CDATA.sub(lambda m: m.group(1), str(text or ""))


def _引用卡片标题(text):
    """从引用卡片的 XML 里抽 ``<title>``；没有则返回空串。

    微信 4.2 的 ``<refermsg><content>`` 可能是转义过的 ``<msg><appmsg>...``，
    这里逐层解实体兜底，标题里的实体也一并还原。
    """
    s = _解引用转义(text)
    m = _RE_REFER_TITLE.search(s)
    if not m:
        return ""
    try:
        return clean_text(html.unescape(_去CDATA(m.group(1))))
    except Exception:
        return ""


def _补引用svrid(fps, *texts):
    """把 ``<svrid>`` 补进引用键（图片/表情包/视频都需要它做历史兜底）。"""
    out = list(fps or [])
    for text in texts:
        for m in _RE_REFER_SVRID.finditer(str(text or "")):
            svrid = html.unescape(m.group(1)).strip()
            if svrid.isdigit() and len(svrid) >= 8 and svrid not in out:
                out.append(svrid)
    return out


def 引用正文(raw):
    """把「引用消息」里被引用的那段翻成人话。

    返回 (文字, 引用键列表)：
    - 引用的是图片：文字「引用了一张图片」，md5/aeskey/svrid 用来去缓存或回查原图；
    - 引用的是表情包：「引用了一个表情包」，同样带全量引用键；
    - 引用的是视频（type=43 / videomsg / null:秒:0 占位）：给人类可读时长；
    - 引用的是文字：清洗后的原话；
    - 没有 refermsg：(None, [])。
    """
    m = _REFER_BLOCK.search(str(raw or ""))
    if not m:
        return None, []
    block = m.group(1)
    cm = _RE_REFER_CONTENT.search(block)
    inner = _解引用转义(_去CDATA(cm.group(1))) if cm else ""
    code = inner.strip()
    code_low = code.lower()
    type_m = _RE_REFER_TYPE.search(block)
    try:
        refer_type = int(type_m.group(1)) if type_m else 0
    except Exception:
        refer_type = 0

    # 视频引用：type=43 / <videomsg> / 微信常见的 null:13:0 占位。
    placeholder = _RE_VIDEO_PLACEHOLDER.match(code)
    if refer_type == 43 or "<videomsg" in code_low or placeholder:
        seconds = 0
        if placeholder:
            seconds = int(placeholder.group(1))
        if not seconds:
            length_m = _RE_VIDEO_LENGTH.search(code) or _RE_VIDEO_LENGTH.search(block)
            if length_m:
                try:
                    seconds = int(length_m.group(1))
                except Exception:
                    seconds = 0
        fps = _补引用svrid(图指纹列表(code), block, code)
        if seconds > 0:
            return "引用了一个视频（%d秒）" % seconds, fps
        return "引用了一个视频", fps

    # 微信 4.2 引用表情包：<content>时间戳:0:<32位md5></content>。
    # 表情包落盘名就是 <md5>.png，拿这个 md5 就能直接命中 stickers/ 原图。
    emoji_md5 = _RE_REFER_EMOJI_MD5.match(code)
    if emoji_md5:
        return "引用了一个表情包", _补引用svrid([emoji_md5.group(1).lower()], block, code)
    if refer_type == 47 and not code_low.startswith(("<?xml", "<msg", "<appmsg")):
        hex_m = _RE_REFER_HEX32.search(code)
        fps = [hex_m.group(1).lower()] if hex_m else []
        return "引用了一个表情包", _补引用svrid(fps, block, code)

    if code_low.startswith(("<?xml", "<msg", "<appmsg")):
        if "<img" in code_low:
            return "引用了一张图片", _补引用svrid(图指纹列表(code), block, code)
        if "<emoji" in code_low:
            return "引用了一个表情包", _补引用svrid(图指纹列表(code), block, code)
        title = _引用卡片标题(code)
        ref_link = ""
        try:
            ref_card = parse_appmsg_xml(code)
            if ref_card and ref_card.get("kind") != "quote":
                formatted = format_card_content(ref_card)
                if " 链接：" in formatted:
                    ref_link = 展开B站短链(formatted.split(" 链接：", 1)[1].strip())
        except Exception:
            ref_link = ""
        if title:
            return (f"[卡片] {title} 链接：{ref_link}" if ref_link else "[卡片] " + title), []
        if ref_link:
            return f"[卡片] 链接：{ref_link}", []
        return "引用了一条消息", []

    # 微信 4.2 图片引用：type=3，content 可能为空/只有一串指纹，但 svrid 仍在。
    # 以前这里会落到 clean_text("")，正文只剩「（）这是什么」，宿主自然看不到图。
    if refer_type == 3:
        fps = _补引用svrid(引用键列表(block), block)
        hex_m = _RE_REFER_HEX32.search(code)
        if hex_m and hex_m.group(1).lower() not in fps:
            fps.append(hex_m.group(1).lower())
        return "引用了一张图片", fps
    return clean_text(inner), []


def _提取引用文档(raw):
    """若 <refermsg> 引用的是一份可读文档（PDF/Word/Excel/PPT/TXT 等），返回 {card, svrid}；否则 None。"""
    if not raw or "<refermsg" not in str(raw).lower():
        return None
    blocks = _REFER_BLOCK.findall(str(raw))
    if not blocks:
        return None
    block = blocks[-1]
    rm_content = _RE_REFER_CONTENT.search(block)
    if not rm_content:
        return None
    code = _解引用转义(_去CDATA(rm_content.group(1))).strip()
    if not code.lower().startswith(("<?xml", "<msg", "<appmsg")):
        return None
    ref_card = parse_appmsg_xml(code)
    if not is_readable_doc_card(ref_card):
        return None
    svrid = ""
    ms = _RE_REFER_SVRID.search(block)
    if ms:
        val = html.unescape(ms.group(1)).strip()
        if val.isdigit():
            svrid = val
    return {"card": ref_card, "svrid": svrid}


# ---------- HTTP ----------

def http_json(path, payload=None, method=None, timeout=20):
    url = DSH + path
    data = None
    headers = {"content-type": "application/json"}
    if TOKEN:
        headers["x-bridge-token"] = TOKEN
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        method = method or "POST"
    req = urllib.request.Request(url, data=data, headers=headers, method=method or "GET")
    try:
        # 长轮询会给 wait+10 秒；普通请求仍用 20 秒
        with urllib.request.urlopen(req, timeout=float(timeout or 20)) as r:
            return json.loads(r.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as e:
        return {"ok": False, "说": "HTTP %s" % e.code}
    except Exception as e:
        return {"ok": False, "说": str(e)}


def main():
    global HOST_VERSION, ARGS
    ARGS = parse_args()
    log("========== bridge start ==========")
    log("DSH 地址：", DSH, "｜只收不发：", not SEND_ENABLED)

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

    if UIA_COMPAT:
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
    except Exception:
        pass

    _cache_lock = threading.RLock()
    name_cache = {}

    def display_name(username):
        with _cache_lock:
            if username in name_cache:
                return name_cache[username]
        name = ""
        try:
            if str(username).endswith("@chatroom"):
                name = db.group_id_to_name(username) or ""
            else:
                name = db.get_nickname(username) or ""
        except Exception:
            name = ""
        if name:
            with _cache_lock:
                if len(name_cache) >= 2000:
                    name_cache.pop(next(iter(name_cache)), None)
                name_cache[username] = name
        return name

    # 防发错群：目标 chat 可能是 wxid / @chatroom / 群名 / 备注，读输入框只会给
    # 显示名，所以把同一会话的其它名字收集起来一起比。缓存 60 秒，改名也能跟上。
    _别名缓存 = {}

    def _会话别名(chat):
        chat = str(chat or "").strip()
        if not chat:
            return []
        now = time.time()
        with _cache_lock:
            hit = _别名缓存.get(chat)
            if hit and now - hit[0] < 60:
                return list(hit[1])
        out = []

        def add(x):
            x = str(x or "").strip()
            if x and x != chat and x not in out:
                out.append(x)

        try:
            if chat.endswith("@chatroom"):
                add(db.group_id_to_name(chat))
            elif chat.startswith("wxid_") or chat.startswith("gh_"):
                add(db.get_nickname(chat))
            else:
                u = db.username_by_nickname(chat)
                if u:
                    add(u)
                    if str(u).endswith("@chatroom"):
                        add(db.group_id_to_name(u))
                    else:
                        add(db.get_nickname(u))
            gid = db.group_name_to_id(chat)
            if gid:
                add(gid)
                add(db.group_id_to_name(gid))
        except Exception:
            pass
        with _cache_lock:
            if len(_别名缓存) >= 500:
                _别名缓存.pop(next(iter(_别名缓存)), None)
            _别名缓存[chat] = (now, list(out))
        return out

    # ---------- 群回复频率 ----------

    chat_hits = {}      # 群名 -> [时间戳]

    def 频率允许(chat):
        gap = CFG.get("群回复间隔秒") or 0
        per_hour = CFG.get("群每小时上限") or 0
        if not gap and not per_hour:
            return True
        now = time.time()
        with _cache_lock:
            hits = [t for t in chat_hits.get(chat, []) if now - t < 3600]
            if gap and hits and now - hits[-1] < gap:
                log("群频率：%s 刚回过，%.0f 秒内不再接" % (chat, gap))
                return False
            if per_hour and len(hits) >= per_hour:
                log("群频率：%s 这一小时已经接了 %d 次，够了" % (chat, len(hits)))
                return False
            hits.append(now)
            chat_hits[chat] = hits
            if len(chat_hits) > 200:
                for ck in [k for k, v in list(chat_hits.items()) if not any(now - t < 3600 for t in v)]:
                    chat_hits.pop(ck, None)
        return True

    # ---------- 统一屏蔽规则 / 主人 / 日记 / 群上下文 ----------

    def check_block_action(chat, cid="", nickname="", sender_id="", is_group=False):
        return evaluate_block_rule(
            CFG.get("屏蔽规则") or [],
            block_system=CFG.get("屏蔽系统号", True),
            chat=chat,
            chat_id=cid,
            sender_name=nickname,
            sender_id=sender_id,
            is_group=is_group,
        )

    def _会话存在(chat):
        """目标会话到底存不存在 —— 不存在就别去搜索框里反复搜（会让屏幕刷满搜索结果）。

        2026-11-29：11-28 那次「打转测试群」就是对着一个不存在的会话名狂搜。
        认：群 id（@chatroom）、wxid_/gh_/filehelper 这类码、配置里绑定过的聊天名，
        以及按昵称能查到的（群和人都认）。
        查库出错时按「存在」处理 —— 宁可多发一次，也别把真会话的消息丢掉。
        """
        s = str(chat or "").strip()
        if not s:
            return False
        if s.endswith("@chatroom") or s.startswith("wxid_") or s.startswith("gh_"):
            return True
        if s in ("filehelper", "filetransfer", "文件传输助手"):
            return True
        # 绑定过的聊天名永远放行：微信里改名、通讯录查询抽风都不该把这条消息吞掉。
        # 就算名字真的没了，也就是发送时搜一次搜不到、日志报失败，不会被这里静默丢掉。
        if s in (CFG.get("绑定名") or []):
            return True
        try:
            return bool(db.username_by_nickname(s))
        except Exception:
            return True

    def is_master(sender_id, nickname):
        # 认人看微信里显示的名字（昵称/备注），wxid 也认一份当补充 —— 规矩就这样。
        for m in CFG["主人"]:
            if m and (m == sender_id or (nickname and m == nickname)):
                return True
        return False

    # ---------- 群名片 → 个人昵称（只用来翻正文里的 @ 名字，署名不动） ----------
    # 2026-11-29：群里 @ 用群名片（@群名片乙），署名用备注（群友乙），同一个人两个名字。
    # 微信的 chat_room.ext_buffer 只是缓存（会自己重写、经常缺人），所以学到就存到
    # ~/.dsh/wechat-bridge-roomnames.json：按 wxid 存，改名就是覆盖同一个 wxid 的「群名片」。
    # 刷新节奏（主人 20:50 定的）：按需最多 5 分钟一次；后台兜底 30 分钟一次；7 天没见到才删。
    名片文件 = os.path.join(os.path.expanduser("~"), ".dsh", "wechat-bridge-roomnames.json")
    _名片锁 = threading.RLock()
    _名片表 = {}
    _名片刷过 = {}
    _名片待改 = {}
    _名片见过群 = set()
    名片按需闸 = 300.0
    名片兜底秒 = 1800.0

    def _读名片表():
        nonlocal _名片表
        with _名片锁:
            try:
                if os.path.exists(名片文件):
                    with open(名片文件, "r", encoding="utf-8") as f:
                        data = json.load(f) or {}
                    if isinstance(data, dict):
                        _名片表 = {str(k): dict(v) for k, v in data.items() if isinstance(v, dict)}
            except Exception as e:
                log("名片表读失败（当空的用）：%r" % (e,))
                _名片表 = {}

    def _存名片表():
        try:
            with _名片锁:
                snap = dict(_名片表)
            os.makedirs(os.path.dirname(名片文件), exist_ok=True)
            tmp = "%s.%d.%d.tmp" % (名片文件, os.getpid(), time.time_ns() & 0xFFFFFFFF)
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(snap, f, ensure_ascii=False, indent=1)
            os.replace(tmp, 名片文件)
        except Exception as e:
            log("名片表存失败：%r" % (e,))

    def _刷名片(chat):
        """读一次微信缓存，并进持久表（按 wxid 合并、改名覆盖、过期删）。"""
        chat = str(chat or "")
        if not chat.endswith("@chatroom"):
            return
        pairs = []
        try:
            buf = None
            try:
                conn = db._contact_conn()
                try:
                    row = conn.execute(
                        "SELECT ext_buffer FROM chat_room WHERE username=? LIMIT 1", (chat,)).fetchone()
                    if row:
                        buf = row["ext_buffer"]
                finally:
                    conn.close()
            except Exception:
                buf = None
            pairs = parse_room_ext(buf) if buf else []
            个人 = {}
            for wxid, _ in pairs:
                if wxid and wxid not in 个人:
                    个人[wxid] = db.get_nickname(wxid) or wxid
            now = time.time()
            changed = False
            with _名片锁:
                老 = _名片表.get(chat) or {}
                新 = merge_room_names(老, pairs, 个人, now)
                新 = prune_room_names(新, now)
                新, 待 = resolve_takeover(新, pairs, _名片待改.get(chat) or {}, now)
                if 待:
                    _名片待改[chat] = 待
                else:
                    _名片待改.pop(chat, None)
                if pairs or 新 != 老:
                    _名片表[chat] = 新
                    changed = True
                _名片见过群.add(chat)
            if changed:
                _存名片表()
            log("名片刷新：%s 学到 %d 人（缓存 %d 条）" % (chat, len(新), len(pairs)))
        except Exception as e:
            log("名片刷新出错（不影响发消息）：%r" % (e,))
        finally:
            with _名片锁:
                _名片刷过[chat] = time.time()

    def 群名片映射(chat):
        """{群名片: 个人昵称} —— 只查持久表，不碰微信库。"""
        chat = str(chat or "")
        if not chat.endswith("@chatroom"):
            return {}
        with _名片锁:
            return name_map_from_table(_名片表.get(chat) or {})

    _资料卡缓存 = {"mtime": -1.0, "map": {}}

    def _读资料卡名(wxid):
        """从宿主缓存的 wechat-profiles.json 兜底查显示名；读不到静默返回空。"""
        try:
            p = os.path.join(os.path.expanduser("~"), ".dsh", "wechat-profiles.json")
            if not os.path.isfile(p):
                return ""
            mt = os.path.getmtime(p)
            if mt != _资料卡缓存["mtime"]:
                try:
                    with open(p, "r", encoding="utf-8") as f:
                        data = json.load(f) or {}
                    _资料卡缓存["map"] = data if isinstance(data, dict) else {}
                except Exception:
                    # 损坏文件也只读一次：按 mtime 缓存空表，文件更新后才会再读
                    _资料卡缓存["map"] = {}
                finally:
                    _资料卡缓存["mtime"] = mt
            ent = _资料卡缓存["map"].get(wxid)
            if isinstance(ent, dict):
                return str(ent.get("name") or "").strip()
        except Exception:
            pass
        return ""

    def 拍一拍查名(chat):
        """wxid → 群里最好认的名字：群名片 > 备注/昵称 > 宿主人物卡。

        查不到就返回空串，调用方自行降级；任何异常都不往外抛。
        """
        chat = str(chat or "")

        def resolve(wxid):
            wxid = str(wxid or "").strip()
            if not wxid:
                return ""
            if chat.endswith("@chatroom"):
                try:
                    with _名片锁:
                        ent = dict((_名片表.get(chat) or {}).get(wxid) or {})
                    for key in ("群名片", "昵称"):
                        name = str(ent.get(key) or "").strip()
                        if name and name != wxid:
                            return name
                except Exception:
                    pass
            try:
                name = str(db.get_nickname(wxid) or "").strip()
                if name and name != wxid:
                    return name
            except Exception:
                pass
            name = _读资料卡名(wxid)
            return "" if name == wxid else name

        return resolve

    def 名片按需(chat, 正文):
        """正文里出现了表里没有的 @ 名字 → 去刷一次（5 分钟内最多一次）。"""
        chat = str(chat or "")
        if not chat.endswith("@chatroom"):
            return
        try:
            mp = 群名片映射(chat)
            缺 = [n for n in at_names(正文) if n not in mp]
            if not 缺:
                return
            with _名片锁:
                last_刷 = _名片刷过.get(chat) or 0
            if time.time() - last_刷 < 名片按需闸:
                return
            _刷名片(chat)
        except Exception as e:
            log("名片按需刷新出错（不影响发消息）：%r" % (e,))

    _读名片表()

    def _名片线程():
        # 兜底：每 30 分钟刷一遍见过的群，专门抓改名
        while not _stop_event.wait(名片兜底秒):
            try:
                with _名片锁:
                    chats_snap = list(_名片见过群)
                for chat in chats_snap:
                    if _stop_event.is_set():
                        break
                    _刷名片(chat)
            except Exception:
                log("名片兜底线程出错：", traceback.format_exc(limit=2))


    def diary_path(chat):
        base = CFG["日记目录"] or os.path.join(os.path.expanduser("~"), ".dsh", "wechat-diary")
        day = time.strftime("%Y-%m-%d")
        safe = re.sub(r'[\\/:*?"<>|\s]+', "_", chat).strip("_")[:60] or "群"
        return os.path.join(base, day, safe + ".md")

    def diary_append(chat, ts, who, content):
        p = diary_path(chat)
        try:
            os.makedirs(os.path.dirname(p), exist_ok=True)
            new = not os.path.exists(p)
            with open(p, "a", encoding="utf-8") as f:
                if new:
                    f.write("# %s · %s\n\n" % (chat, time.strftime("%Y-%m-%d")))
                t = time.strftime("%H:%M", time.localtime(ts or time.time()))
                f.write("- %s %s：%s\n" % (t, who or "某人", content))
        except Exception as e:
            log("写日记失败：", repr(e))

    def group_context(username, chat, limit):
        """那群最近在聊什么 —— 拼成一段给模型看。"""
        if limit <= 0:
            return ""
        try:
            rows = db.get_messages(username, limit=limit + 2)
        except Exception as e:
            log("取群上下文失败：", repr(e))
            return ""
        if not rows:
            return ""
        try:
            rows = sorted(rows, key=lambda m: float(m.get("create_time") or 0))
        except Exception:
            pass
        rows = rows[:-1][-limit:]      # 最后一条就是当前这句，去掉
        lines = []
        for m in rows:
            ts = float(m.get("create_time") or 0)
            t = time.strftime("%H:%M", time.localtime(ts)) if ts else "??:??"
            sid = m.get("sender_username") or ""
            名 = display_name(sid) or "某人"
            # 被屏蔽或只记不接的人不进群上下文 —— 主人触发时也不能把他们的话带进来
            if check_block_action(chat, username, 名, sid, is_group=True) != "allow":
                continue
            is_self = bool(me and sid and str(sid) == str(me))
            txt = summarize_db_row_for_context(m, sender_name=名, is_self=is_self)
            if not txt:
                continue
            if str(chat).endswith("@chatroom"):
                if (m.get("type") or "") == "文本":
                    名片按需(chat, txt)
                    txt = translate_at_names(txt, 群名片映射(chat))
            lines.append("[%s] %s：%s" % (t, "你" if is_self else 名, txt))
        if not lines:
            return ""
        return "（「%s」刚才在聊：\n%s\n）\n" % (chat, "\n".join(lines))

    # ---------- 表情包：正文里的 [表情: 描述] 变成真图片 ----------

    # 和前端配图器（dsh-meme client.js 的 matchDesc）同一套规则，不然同一条回复
    # 在 Web 里配到的图，和微信里发出去的会是两张。
    _RE_MEME = re

    def _fold_caption(s):
        s = str(s or "").strip()
        s = _RE_MEME.sub(r'[\u201c\u201d\u2018\u2019\u300c\u300d\u300e\u300f\u00ab\u00bb]', '"', s)
        return _RE_MEME.sub(r"\s+", " ", s)

    def _loose_caption(s):
        return _RE_MEME.sub(r'["\'\s]', "", _fold_caption(s))

    _TOKEN_SPLIT = _RE_MEME.compile(r'[\s,.!?;:\u3001\uff0c\u3002\uff01\uff1f\uff1b\uff1a"\u201c\u201d\'\u2018\u2019()\uff08\uff09\\[\\]\u3010\u3011\u300a\u300b\u2026\u00b7\uff5e~\\-]+')

    def _split_desc_tokens(s):
        parts = _TOKEN_SPLIT.split(_fold_caption(s))
        toks = [_RE_MEME.sub(r'["\']', "", p) for p in parts]
        toks = [t for t in toks if len(t) >= 2]
        toks.sort(key=len, reverse=True)
        return toks

    MEME = {"captions": {}, "keywords": {}, "rows": []}

    def load_memes():
        import glob
        import sqlite3

        dbs = []
        try:
            base = os.path.join(os.path.expanduser("~"), ".dsh", "profiles")
            dbs += glob.glob(os.path.join(base, "*", "node_modules", "dsh-meme", "memes", "*", "index.db"))
        except Exception:
            pass
        def 加键(表, key, path):
            raw = str(key or "").strip()
            if not raw:
                return
            for form in {raw, _fold_caption(raw), _loose_caption(raw)}:
                if form and form not in 表:
                    表[form] = path

        for dbp in dbs:
            pack = os.path.dirname(dbp)
            try:
                con = sqlite3.connect(dbp)
                for path, cap, kw, fn in con.execute("select path, caption, keywords, file_name from memes"):
                    absp = os.path.join(pack, str(path).replace("/", os.sep))
                    if not os.path.exists(absp):
                        continue
                    cap = str(cap or "").strip()
                    kw = str(kw or "")
                    fn = str(fn or "")
                    加键(MEME["captions"], cap, absp)
                    加键(MEME["captions"], fn, absp)
                    加键(MEME["captions"], cap[:80], absp)
                    加键(MEME["captions"], cap[:100], absp)
                    加键(MEME["keywords"], kw, absp)
                    for w in kw.split():
                        加键(MEME["keywords"], w, absp)
                    hay = []
                    parts = []
                    for s in (cap, kw, fn):
                        f = _fold_caption(s)
                        if not f:
                            continue
                        l = _loose_caption(s)
                        hay.append(f)
                        if l and l != f:
                            hay.append(l)
                        parts.append(s)
                    MEME["rows"].append({"hay": hay, "tokens": _split_desc_tokens(" ".join(parts)), "path": absp})
                con.close()
            except Exception as e:
                log("读表情库失败：", repr(e))
        if MEME["rows"]:
            log("表情库：%d 张（%s）" % (len(MEME["rows"]), "、".join(os.path.basename(os.path.dirname(d)) for d in dbs)))

    def find_meme(desc):
        """和前端 matchDesc 同一套优先级：caption 精确 > keyword 精确 > 分词最长命中。"""
        raw = str(desc or "").strip()
        if not raw:
            return ""
        forms = [raw, _fold_caption(raw), _loose_caption(raw)]
        for 表 in (MEME["captions"], MEME["keywords"]):
            for form in forms:
                hit = 表.get(form)
                if hit:
                    return hit
        needles = []
        for t in _split_desc_tokens(raw):
            l = _loose_caption(t)
            if l:
                needles.append(l)
        best, best_len, best_cnt = "", 0, 0
        for row in MEME["rows"]:
            longest = 0
            count = 0
            for needle in needles:
                length = len(needle) if any(needle in h for h in row["hay"]) else 0
                for tok in row["tokens"]:
                    t = _loose_caption(tok)
                    if t and (needle in t or t in needle):
                        length = max(length, min(len(needle), len(t)))
                if length:
                    longest = max(longest, length)
                    count += 1
            if longest > best_len or (longest == best_len and count > best_cnt):
                best, best_len, best_cnt = row["path"], longest, count
        return best

    # ---------- 发：从 DSH 取队列，用 UIA 发出去 ----------

    class _SendLockBusy(Exception):
        pass

    gui_box = {"gui": None}
    send_lock_box = [threading.Lock()]

    def _acquire_send_lock(timeout=4.0):
        lock = send_lock_box[0]
        try:
            ok = lock.acquire(timeout=float(timeout)) if timeout is not None else lock.acquire()
        except Exception:
            return None
        return lock if ok else None

    _stop_event = threading.Event()
    _http_bg_sem = threading.Semaphore(4)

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
        """前台不是微信时的停手阈值，默认 4000ms。

        旧默认 1500ms 只看“连续猛打字”的短间隙：中文输入/思考时 2~3 秒
        不按键很常见，快通道会在这个停顿里放行 SetValue/PostMessage，
        微信随后可能把独立子窗顶到前台，主人接着敲的字就落进子窗了。
        现在与常规路径的「打字保护毫秒」对齐（默认 4000ms）。
        """
        try:
            return max(0, int(CFG.get(
                "快通道非微信打字毫秒", CFG.get("打字保护毫秒", 4000))))
        except Exception:
            return 4000

    def _ime状态():
        try:
            active, why = detect_ime_active(log)
            return bool(active), str(why or "")
        except Exception as e:
            log("IME 检测异常（按未激活放行）：", repr(e))
            return False, ""

    def _前台窗口():
        try:
            import ctypes

            return int(ctypes.windll.user32.GetForegroundWindow() or 0)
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

    def _等用户停手(threshold_ms=None, max_wait_sec=30.0):
        return wait_for_user_idle_strict(
            CFG, log,
            threshold_ms=_打字保护阈值() if threshold_ms is None else threshold_ms,
            max_wait_sec=max_wait_sec,
            ime_fn=detect_ime_active,
        )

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

                win32clipboard.OpenClipboard()
                try:
                    win32clipboard.EmptyClipboard()
                    win32clipboard.SetClipboardData(win32con.CF_UNICODETEXT, s)
                finally:
                    win32clipboard.CloseClipboard()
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

        上限取配置「拆条上限」；0 = 不拆，一段话整条发出去（2026-11-28 加）。
        """
        上限 = int(上限 or 0) or int(CFG.get("拆条上限", 26) or 0)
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

    def _记发过(text):
        try:
            k = clean_text(text)
            if k:
                now = time.time()
                with _cache_lock:
                    _发过的段[k] = now
                    if len(_发过的段) > 1000:
                        expired = [dk for dk, dt in _发过的段.items() if now - dt > 3600]
                        for dk in expired:
                            _发过的段.pop(dk, None)
                        while len(_发过的段) > 1000:
                            _发过的段.pop(next(iter(_发过的段)), None)
        except Exception:
            pass

    def _段已发过(text, within=3600):
        try:
            k = clean_text(text)
            if not k:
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


    def _localize_image(p):
        """正文 markdown 里的本机 HTTP 图（表情包服务等）先落成本地文件，再交给微信发。"""
        if not re.match(r"^https?://", p, re.I):
            return p if os.path.exists(p) else None
        from urllib.parse import urlparse

        u = urlparse(p)
        if (u.hostname or "").lower() not in ("127.0.0.1", "localhost", "::1"):
            log("⚠ 不是本机的图，跳过：", p)
            return None
        ext = os.path.splitext(u.path)[1].lower()
        if ext not in (".gif", ".png", ".jpg", ".jpeg", ".webp"):
            ext = ".png"
        tmp = None
        try:
            fd, tmp = tempfile.mkstemp(suffix=ext, prefix="wxbridge_")
            os.close(fd)
            with urllib.request.urlopen(p, timeout=15) as r, open(tmp, "wb") as f:
                shutil.copyfileobj(r, f)
            return tmp
        except Exception as e:
            log("⚠ 图下载失败：", p, repr(e))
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

    def _last_image_ts(chat):
        """聊天里最新一张图片/动画表情消息的时间戳；没有就是 0。用来判断“刚才那张到底发出去没有”。"""
        try:
            u = _chat_username(chat)
            for m in db.get_messages(u, limit=8) or []:
                if is_sent_image_message(m):
                    return float(m.get("create_time") or 0)
        except Exception:
            pass
        return 0.0

    def _image_sent_recently(chat, since):
        """发完去库里确认一下：真出现图片或动画表情消息才算发成了。"""
        try:
            u = _chat_username(chat)
            for m in db.get_messages(u, limit=4) or []:
                if is_sent_image_message(m) and float(m.get("create_time") or 0) >= since - 2:
                    return True
        except Exception:
            pass
        return False

    def _近期新图数(chat, since):
        """基线之后库里新增了几张图/动画表情（独立子窗失败回退时防重发）。"""
        try:
            u = _chat_username(chat)
            n = 0
            for m in db.get_messages(u, limit=12) or []:
                if (is_sent_image_message(m)
                        and float(m.get("create_time") or 0) > float(since) + 0.5):
                    n += 1
            return n
        except Exception:
            return 0

    def _有新图(chat, since):
        """基线之后是否真出现了新图片（不能用 _image_sent_recently，它容差 2 秒会误判旧图）。"""
        return _近期新图数(chat, since) > 0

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
                if _already_sent(text, chat, within=60) or _段已发过(text):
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
                  cancel_check=None):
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

        def _图时():
            return _last_image_ts(chat)

        def _新图(since):
            return _有新图(chat, since)

        def _文字已发(seg):
            recently_sent.append((clean_text(seg), time.time()))
            _记发过(seg)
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
                                    gui = gui_box.get("gui")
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
        return classify_main_draft_gate(框, pending_texts=pending, is_sent_fn=_段已发过)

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
            if 框 is None or not 框.strip():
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
            images = 表情图 + images

        def _ime_defer(阶段):
            """非快速路径执行抢焦点动作前再确认输入法；命中返回 defer 结果。"""
            if item.get("urgent") or not CFG.get("用户活跃避让", True):
                return None
            active, why = _ime状态()
            if not active:
                return None
            log("⏸ %s前输入法仍活跃（%s），延后：%s" % (阶段, why or "IME", chat))
            return {
                "ok": False, "defer": True, "defer_kind": "ime",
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
            # 方向 0（零抢焦点免避让通道）：纯文字 + 命中独立聊天子窗时，先直接走
            # ValuePattern + 纯后台 PostMessage 回车（不碰焦点/鼠标/剪贴板），主人边打字/打游戏也不受打扰；
            # 先匹配目标独立子窗：无匹配子窗时不跑快通道门禁与虚假放行日志，直接进常规路径。
            if CFG.get("优先独立子窗", True) and text and not images:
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
                    # 快通道不再盲目免避让：进入纯后台写入前，先过「输入法 / 打字」联合门禁。
                    if CFG.get("用户活跃避让", True) and not item.get("urgent"):
                        _快ime, _快ime原因 = _ime状态()
                        _快idle = _取idle_ms()
                        _非微上限 = 20.0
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
                                and float(defer_elapsed_sec or 0.0) >= _非微上限):
                            log("⚡ 快通道长时避让保护放行（非微信前台无 IME，已避让 %.0fs ≥ %.0fs｜idle=%sms）：%s" % (
                                float(defer_elapsed_sec or 0.0), _非微上限, _快idle, chat))
                        if (_自发距今 is not None and _自发距今 < 2500
                                and _快fg是微信 and _快fg是目标
                                and not _快ime and not _快草稿):
                            log("⚡ 快通道自身发送宽限：距上次桥自发 %.0fms，"
                                "idle=%sms 视为自身重置，不误判主人打字：%s" % (
                                    _自发距今, _快idle, chat))
                    _非微上限 = 20.0 if (CFG.get("用户活跃避让", True) and not item.get("urgent")) else None
                    _发送遥测("快通道遥测 前", _快fg前)
                    _快结果 = _独立子窗发送(
                        _快窗, text, [], chat, chat_id, allow_focus_fallback=False,
                        since_self_send_ms=_自发距今,
                        mentions=mention_specs,
                        defer_elapsed_sec=defer_elapsed_sec,
                        max_non_wechat_defer_sec=_非微上限,
                        cancel_check=_cancelled,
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
                        return _快结果
                    if (_快结果 or {}).get("ok"):
                        log("✅ 独立子窗纯后台已发（免避让｜%s｜%s）：%s" % (
                            chat, _快原因, text[:40]))
                        try:
                            health.record_sent(chat, "popout")
                        except Exception:
                            pass
                        return {"ok": True}
                    try:
                        _快段 = 拆条(text) if text else []
                        _快未发 = [
                            s for s in _快段
                            if not (_already_sent(s, chat, within=60) or _段已发过(s))
                        ]
                        if _快段 and not _快未发:
                            log("纯后台快通道文字经查库已发出，跳过后续主流程：%s" % chat)
                            return {"ok": True}
                        if _快段 and len(_快未发) < len(_快段):
                            text = "\n".join(_快未发)
                            mention_specs = []
                    except Exception:
                        pass
                    log("ℹ 纯后台快通道未直接吃下（%s），转常规停手避让流程：%s" % (
                        (_快结果 or {}).get("说") or "需焦点", chat))

            if _cancelled():
                return {"ok": False, "cancelled": True, "说": "发送超时取消"}

            # 全屏游戏/应用自动护航：独立子窗纯后台文字已先放行；走到这里代表需要焦点（发图/主窗/按键），
            # 若前台是全屏游戏或全屏应用，绝不切屏打断，温柔延后。
            if not item.get("urgent") and CFG.get("全屏护航", True):
                _is_fs, _fs_app = detect_fullscreen_app(log)
                if _is_fs:
                    log("🎮 检测到全屏应用（%s），暂缓需要焦点的发送（独立子窗纯文字不受影响）：%s" % (
                        _fs_app or "全屏窗口", chat))
                    return {"ok": False, "defer": True, "defer_kind": "fullscreen",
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
                _, _主人已停手 = _等用户停手(max_wait_sec=30.0)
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
                    独立前图时 = _last_image_ts(chat)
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
                        return 独立结果
                    if (独立结果 or {}).get("ok"):
                        log("✅ 独立子窗已发（%s）：%s" % (chat, (text or "（图）")[:40]))
                        _登记已发图片(chat, images, 独立前图时)
                        try:
                            health.record_sent(chat, "popout")
                        except Exception:
                            pass
                        return {"ok": True}
                    log("⚠ 独立子窗直发失败，回退主窗：%s（%s）" % (
                        (独立结果 or {}).get("说") or "未知原因", chat))
                    # 已确认发出去的部分不再重发：文字按库逐段核对，图按新增图数裁剪
                    try:
                        段们 = 拆条(text) if text else []
                        未发段 = [
                            s for s in 段们
                            if not (_already_sent(s, chat, within=60) or _段已发过(s))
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
                            图已发 = max(图已发, min(len(images), _近期新图数(chat, 独立前图时)))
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
                        return {"ok": True}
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
                            log("打开会话失败（继续试）：", open_err)
                        elif not _open_box.get("r"):
                            open_err = "open_chat 返回 %r" % (_open_box.get("r"),)
                    except Exception as e:
                        open_err = repr(e)
                        log("打开会话失败（继续试）：", repr(e))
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
                        return "发送超时"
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
                        if not isinstance(r, Exception) and (r is None or r):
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
                        if _段已发过(一):
                            log("这句我发过（内存记录），跳过：%s" % 一[:30])
                            continue
                        if _already_sent(一, chat, within=25):
                            log("这句刚发过，跳过：%s" % 一[:30])
                            _记发过(一)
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
                                if _cancelled():
                                    return {"ok": False, "cancelled": True, "说": "发送超时取消"}
                                gui.open_chat(chat)
                                if 试(lambda g, t=一: g.send_msg(t, chat, True), "发文字（前台重试）", 原文=一):
                                    ok = True
                            except Exception as e:
                                log("前台重试异常：", repr(e))
                        if _cancelled():
                            return {"ok": False, "cancelled": True, "说": "发送超时取消"}
                        if not ok:
                            gui_box["gui"] = None      # 下次重建
                            return {"ok": False, "说": "文字没发出去（微信窗口没接住）"}
                        # 发成功也要补回车：wechatauto 只认「粘贴成功」，
                        # 回车落空它照样报成功，字会留在框里。多按几次，
                        # 并兼容微信里「Ctrl+Enter 发送」的设置。
                        # 全局回车只在前台窗口是微信时才按，否则会按到主人正在用的窗口上
                        if _可动键盘(允许自身=True):
                            _press_enter(2)
                            _press_enter(1, ctrl=True)
                        else:
                            log("⏸ 发送后微信不在前台/主人仍在打字，跳过全局补回车")
                        _kick_enter()
                        # 拆开发出去的每一条都记账 —— 不然文件传输助手里会被当成主人说的话读回来
                        recently_sent.append((clean_text(一), time.time()))
                        _记发过(一)
                        time.sleep(0.35)
                    recently_sent.append((clean_text(text), time.time()))
                    _记发过(text)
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
                发图基线时 = _last_image_ts(chat) if images else 0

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
                                gui.open_chat(chat)
                                time.sleep(0.4)
                            _标记自发()
                        except Exception as e:
                            log("⚠ 发图前准备窗口失败（继续试）：", repr(e))
                        前图时 = _last_image_ts(chat)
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
                            if _last_image_ts(chat) > 前图时 + 0.5:
                                真发了 = True
                                break
                            time.sleep(0.35 if 第 < 6 else 1.5)
                        if _cancelled():
                            return {"ok": False, "cancelled": True, "说": "发图等待取消"}
                        if 真发了:
                            if ok_img:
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
                            gui_box["gui"] = None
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
                                gui2.open_chat(chat)
                                time.sleep(0.5)
                                _标记自发()
                                前图时2 = _last_image_ts(chat)
                                with _clipboard_text_guard():
                                    _send_image_dib(gui2, p, chat, allow_static_gif=as_sticker)
                                for 第 in range(12):
                                    if _cancelled():
                                        break
                                    if _last_image_ts(chat) > 前图时2 + 0.5:
                                        真发了 = True
                                        break
                                    time.sleep(1.0)
                            except Exception as e:
                                log("重试发图异常：", repr(e))
                            if _cancelled():
                                return {"ok": False, "cancelled": True, "说": "重试发图等待取消"}
                            if 真发了:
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
                return {"ok": True}
            except Exception as e:
                log("✗ 发送失败（%s）：%s: %r" % (chat, type(e).__name__, e))
                log("  关键栈帧：\n%s" % traceback.format_exc(limit=3).rstrip())
                if not _cancelled():
                    gui_box["gui"] = None    # 下次重建
                return {"ok": False, "说": repr(e)}
            finally:
                if 守护 is not None:
                    守护.set()
                if not _cancelled():
                    # 发送期间把微信置顶了，发完要放下来，不然它一直压在别的窗口上面
                    _取消置顶()
                    # 后台发送的收尾：原来最小化的继续最小化，前台还给主人原来那个窗口
                    _还原窗口(窗口快照)
                    _主fg后 = _发送遥测("主窗遥测 后", 0)
                    if _主fg前 and _主fg后 != _主fg前 and window_belongs_to_wechat(_主fg后):
                        log("⚠ 常规发送后前台变成微信（%s → %s），请检查是否抢了焦点" % (
                            _主fg前, _主fg后))

    # ---------- 兜底：DSH 那边的会话事件没送到时，直接读会话文件把回复捞出来 ----------
    # 起因：2026-10-27 晚，DSH 重启后 host.js 的 session/event 不再触发，
    #       回复全部卡在 DSH 里发不出去。这里作为独立于事件的一层保险。

    LAST_CHAT = {"chat": os.environ.get('DSH_BRIDGE_DEFAULT_CHAT') or '', "ts": 0.0}
    FALLBACK_STATE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fallback_state.json')
    # 会话目录按「最近改动过的那个」自动找，不写死具体会话名
    def _找会话根() -> str:
        base = os.path.join(os.path.expanduser('~'), '.dsh', 'sessions')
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
        try:
            with open(FALLBACK_STATE, 'w', encoding='utf-8') as f:
                json.dump({'seq': int(n)}, f)
        except Exception:
            pass

    def _最新会话文件():
        best, best_t = None, 0.0
        try:
            for d in os.listdir(SESS_ROOT):
                p = os.path.join(SESS_ROOT, d, 'session.v4.jsonl.zstd')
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

    def _解析兜底(p):
        """找最后一条「来自微信」的用户消息之后的那句回复。本地聊的不算。"""
        try:
            import zstandard
        except Exception:
            return None
        try:
            with open(p, 'rb') as f:
                raw = zstandard.ZstdDecompressor().stream_reader(f).read()
        except Exception:
            return None
        last_user = None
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
                    last_asst = None          # 只看这条微信消息之后的回复
                elif k == 'user':
                    last_user = None          # 有人在本机聊天，那一轮的风头过了
                    last_asst = None
            elif t == 'assistant/message' and last_user is not None:
                d = o.get('data') or {}
                body = (d.get('message') or {}).get('content') or []
                txt = ''.join(x.get('text') or '' for x in body if x.get('type') == 'text').strip()
                if txt:
                    last_asst = (o.get('seq') or 0, txt)
        if not last_user or not last_asst:
            return None
        seq_u = last_user.get('seq') or 0
        seq_a, txt_a = last_asst
        if seq_a <= seq_u or seq_a <= _读兜底游标():
            return None
        return {'seq': seq_a, 'text': txt_a}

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
                    log("微信主窗当前%s，启动 UIA 预热跳过强拉主窗（独立子窗模式下按需唤醒）" % (
                        "最小化在任务栏" if main_visible else "收在托盘中"
                    ))
                    return
                with _send_lock_ctx(15.0):
                    _取引擎()
                log("UIA 引擎预热完成")
            except Exception as e:
                log("UIA 预热失败：", repr(e))

        threading.Thread(target=_预热, daemon=True).start()

        def _确认(item, ok, 说, group_id="", drop=False):
            """ack 带上 id / groupId，宿主才能取消同批剩余拆条并决定私聊重试。

            ``drop=True`` 用于「同组头条已放弃」的尾巴：用 ok=True + dropped=True
            标记为已处理，避免宿主把它当成私聊失败再重试，发出残句。
            """
            payload = {
                "id": item.get("id") or "",
                "ok": bool(ok),
                "chat": item.get("chat"),
                "batchId": item.get("batchId") or "",
                "groupId": group_id or item.get("groupId") or "",
                "说": 说 or "",
            }
            if drop:
                payload.update({
                    "ok": True, "dropped": True, "chat": "", "batchId": "",
                })
            try:
                http_json("/dsh-wechat-bridge/outbox/ack", payload)
            except Exception:
                log("ack 上报失败（不影响后续）：", traceback.format_exc(limit=1))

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
                if not r.get("ok"):
                    # 网络/宿主失败才退避；长轮询成功但空结果要立刻发起下一轮
                    log("出站轮询失败：%s" % (r.get("说") or "无应答"))
                    time.sleep(2.0 if wait > 0 else POLL_SEC)
                    continue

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
                    (e["item"], int(e.get("retries") or 0), float(e.get("first_defer_at") or 0.0))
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
                        })
                        log("⏸ 同组前条仍在延后，按原顺序排队（groupId=%s）：%s" % (
                            _gid, str(it.get("text") or "")[:30]))
                        continue
                    if _ichat and not it.get("urgent") and _ichat in 聊天等待:
                        _until = float(聊天等待[_ichat] or 0)
                        延迟待发.append({
                            "item": it, "retries": 0,
                            "first_defer_at": 0.0, "until": _until,
                        })
                        log("⏸ 同聊天前条仍在延后，按序排队防插队（%s）：%s" % (
                            _ichat, str(it.get("text") or "")[:30]))
                        continue
                    本轮队列.append((it, 0, 0.0))

                这一批发过了 = False
                失败组 = set()       # groupId -> 已有一条失败，剩余拆条不再发
                本轮延后组 = {}      # groupId -> 头条本轮延后的下一次 until
                本轮延后聊天 = {}    # chat -> 同聊天本轮延后的下一次 until（防后条插队）
                组内序号 = {}        # 老宿主没给 groupIndex 时按本轮出现顺序补
                for item, 延后次数, 首次延后 in 本轮队列:
                    gid = str(item.get("groupId") or "").strip()
                    item_chat = str(item.get("chat") or "").strip()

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
                                time.sleep(delay)
                        elif index == 0:
                            # 群聊首条也加轻量阅读+打字拟人停顿（带随机抖动），避免模型回完 1 秒准点秒弹
                            if str(item.get("chat") or "") in (CFG.get("批量群") or []):
                                first_delay = calc_reply_pacing_delay(
                                    item.get("text") or "",
                                    jitter=random.uniform(-0.25, 0.25),
                                )
                                if first_delay > 0:
                                    log("拟人停顿 %.1f 秒（群聊首条打字）" % first_delay)
                                    time.sleep(first_delay)

                    # ⭐ 发送放进子线程带超时：微信窗口被最小化/被抢焦点时，UIA 有可能一直等下去，
                    #    以前就这么把整条出站循环堵死了 —— 后面的消息全卡在这儿不发。
                    结果盒 = {}
                    _cancel_ev = threading.Event()
                    _累计延后秒 = max(0.0, time.time() - 首次延后) if 首次延后 else 0.0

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
                        log("⚠ 发送超时（>%ds，微信窗口多半卡住了），这条先跳过并更换发送锁，重建窗口" % _send_timeout)
                        gui_box["gui"] = None
                        send_lock_box[0] = threading.Lock()
                        res = {"ok": False, "说": "发送超时（窗口卡住）"}
                    elif "r" in 结果盒:
                        res = 结果盒["r"]
                    else:
                        res = {"ok": False, "说": str(结果盒.get("e"))}

                    if res.get("defer"):
                        _sent_imgs = res.get("sent_images") or []
                        if _sent_imgs and isinstance(item, dict) and isinstance(item.get("images"), list):
                            _rem_imgs = list(item["images"])
                            for _si in _sent_imgs:
                                if _si in _rem_imgs:
                                    _rem_imgs.remove(_si)
                            item = dict(item, images=_rem_imgs)
                        if res.get("text_sent") and isinstance(item, dict):
                            item = dict(item, text="")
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
                              gid)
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

                    _确认(item, res.get("ok"), res.get("说", ""), gid)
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
                            if 待比2 and _already_sent(待比2, LAST_CHAT.get("chat") or "", within=180):
                                _写兜底游标(捞2["seq"])
                                log("兜底游标跟主通道同步：seq=%s" % 捞2["seq"])
                    except Exception:
                        pass
                if not FALLBACK_OFF and not r.get("消息") and not 延迟待发:
                    try:
                        捞 = 兜底捞回复()
                    except Exception:
                        捞 = None
                    if 捞:
                        聊天 = LAST_CHAT.get("chat") or ""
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
                log("出站轮询出错：", traceback.format_exc(limit=2))

            # 短轮询保持原来的 2 秒节奏；长轮询拿到结果（含空结果）立刻下一轮。
            # 唯一的例外：老宿主不认 ?wait，会立刻回空 —— 这时补 2 秒退避，别打成忙等。
            if wait <= 0:
                if _stop_event.wait(POLL_SEC):
                    break
            elif not (r.get("消息") or []) and (time.time() - request_started) < 1.0:
                if _stop_event.wait(2.0):
                    break

    # ---------- 收：监听数据库新消息 ----------

    START_TS = time.time()
    seen = set()
    seen_order = deque(maxlen=2000)
    # 撤回原话缓存：按 (会话, msg id) 记最近 120 条纯文本
    recent_cache = RecentMessageCache(max_size=120)

    # ---------- 重启衔接：持久化游标 / 停机补拉 / 首轮前情兜底 ----------
    _cursor_lock = threading.RLock()
    _cursor = load_bridge_cursor(CURSOR_PATH)
    _cursor_state = {"dirty": False, "last_flush": 0.0}
    _pending_gap_context = {}
    _primed_receive_chats = set()
    _gap_lock = threading.RLock()

    def flush_cursor(force=False):
        try:
            with _cursor_lock:
                if not force and not _cursor_state["dirty"]:
                    return False
                snap = json.loads(json.dumps(_cursor, ensure_ascii=False))
                _cursor_state["dirty"] = False
                _cursor_state["last_flush"] = time.time()
            ok = save_bridge_cursor(CURSOR_PATH, snap)
            if not ok:
                with _cursor_lock:
                    _cursor_state["dirty"] = True
            return ok
        except Exception as e:
            log("游标落盘失败（不影响收发）：%r" % (e,))
            return False

    def _update_cursor(username, chat, ct):
        try:
            uname = str(username or "").strip()
            msg_ts = float(ct or 0)
            if not uname or msg_ts <= 0:
                return
            should_flush = False
            with _cursor_lock:
                chats = _cursor.setdefault("chats", {})
                prev = chats.get(uname) if isinstance(chats.get(uname), dict) else {}
                prev_ts = float(prev.get("last_ts") or 0.0)
                new_ts = max(prev_ts, msg_ts)
                chats[uname] = {
                    "chat": str(chat or prev.get("chat") or display_name(uname) or uname),
                    "last_ts": new_ts,
                }
                global_ts = float(_cursor.get("global_last_ts") or 0.0)
                if new_ts > global_ts:
                    _cursor["global_last_ts"] = new_ts
                _cursor["version"] = 1
                _cursor_state["dirty"] = True
                now = time.time()
                if now - float(_cursor_state.get("last_flush") or 0.0) >= 10.0:
                    _cursor_state["last_flush"] = now
                    should_flush = True
            if should_flush:
                flush_cursor(True)
        except Exception as e:
            log("游标更新失败（不影响收发）：%r" % (e,))

    def catchup_on_startup():
        """启动时按游标补拉停机窗口内的消息：只补上下文（及必要日记），绝不触发回复。"""
        try:
            with _cursor_lock:
                snap = json.loads(json.dumps(_cursor, ensure_ascii=False))
            chats_map = snap.get("chats") if isinstance(snap.get("chats"), dict) else {}
            global_last = float(snap.get("global_last_ts") or 0.0)
            usernames = {}
            for uname, ent in chats_map.items():
                if not uname:
                    continue
                chat_hint = ""
                if isinstance(ent, dict):
                    chat_hint = str(ent.get("chat") or "").strip()
                usernames[str(uname)] = chat_hint or display_name(str(uname)) or str(uname)
            configured = list(CFG.get("绑定名") or []) + list(CFG.get("批量群") or []) + list(ONLY_CHATS or [])
            for name in configured:
                try:
                    uname = _chat_username(name)
                except Exception:
                    uname = ""
                if uname:
                    usernames.setdefault(str(uname), str(name or ""))
            gap_end = START_TS - SKIP_OLDER
            total = 0
            for username, chat_hint in usernames.items():
                try:
                    is_group = str(username).endswith("@chatroom")
                    if is_group:
                        chat = display_name(username) or chat_hint or username
                    else:
                        chat = chat_hint or display_name(username) or username
                    if check_block_action(chat, username, "", "", is_group=is_group) == "block":
                        continue
                    ent = chats_map.get(username) if isinstance(chats_map.get(username), dict) else {}
                    prev_ts = float(ent.get("last_ts") or 0.0) or global_last
                    has_history = prev_ts > 0
                    if has_history:
                        gap_start = max(prev_ts + 0.001, START_TS - 1800)
                    else:
                        gap_start = START_TS - 1800
                    if gap_end <= gap_start:
                        continue
                    try:
                        rows = db.get_messages(username, limit=30) or []
                    except Exception as e:
                        log("停机补拉读取失败（%s）：%r" % (chat, e))
                        continue
                    try:
                        rows = sorted(rows, key=lambda m: float(m.get("create_time") or 0))
                    except Exception:
                        pass
                    items = []
                    for m in rows:
                        try:
                            ct = float(m.get("create_time") or 0)
                        except Exception:
                            continue
                        if not (gap_start <= ct < gap_end):
                            continue
                        sid = str(m.get("sender_username") or "")
                        is_self = bool(me and sid and sid == str(me))
                        who = "你" if is_self else (display_name(sid) or "某人")
                        action = check_block_action(
                            chat, username, "" if is_self else who, sid, is_group=is_group)
                        if action == "block":
                            continue
                        summary = summarize_db_row_for_context(m, sender_name=who, is_self=is_self)
                        if not summary:
                            continue
                        # 群日记补记：仅在有明确历史游标（非首次启用）且开启日记时补写，防重复
                        if is_group and CFG.get("日记") and has_history and not is_self:
                            try:
                                hhmm = time.strftime("%H:%M", time.localtime(ct))
                                dp = diary_path(chat)
                                if not diary_tail_has_entry(dp, hhmm, who, summary):
                                    diary_append(chat, ct, who, summary)
                            except Exception:
                                pass
                        if action == "diary_only":
                            continue
                        items.append({
                            "ts": ct,
                            "who": "你" if is_self else who,
                            "text": summary,
                            "self": is_self,
                        })
                    if items:
                        items = items[-15:]
                        with _gap_lock:
                            _pending_gap_context[username] = items[-15:]
                        total += len(items)
                        log("停机补拉（%s）：%d 条%s" % (
                            chat, len(items), "" if has_history else "｜首次启用游标，仅补内存上下文"))
                except Exception as e:
                    log("停机补拉单会话失败（%s）：%r" % (username, e))
            if total:
                log("停机补拉完成：共 %d 条已缓存待首轮衔接" % total)
        except Exception:
            log("停机补拉失败（不阻塞启动）：", traceback.format_exc(limit=2))

    def _gap_context_for_receive(username, chat, is_group, is_batch_group=False):
        """首轮发给宿主前取停机补拉；私聊 / 批量群无补拉时再兜底捞最近前情。"""
        try:
            uname = str(username or "").strip()
            with _gap_lock:
                gap_rows = _pending_gap_context.pop(uname, [])
                first = uname not in _primed_receive_chats
                _primed_receive_chats.add(uname)
            if first and not gap_rows and (not is_group or is_batch_group):
                try:
                    rows = db.get_messages(uname, limit=12) or []
                except Exception:
                    rows = []
                try:
                    rows = sorted(rows, key=lambda m: float(m.get("create_time") or 0))
                except Exception:
                    pass
                lo = START_TS - 86400
                hi = START_TS - SKIP_OLDER
                out = []
                for m in rows:
                    try:
                        ct = float(m.get("create_time") or 0)
                    except Exception:
                        continue
                    if not (lo <= ct < hi):
                        continue
                    sid = str(m.get("sender_username") or "")
                    is_self = bool(me and sid and sid == str(me))
                    who = "你" if is_self else (display_name(sid) or "某人")
                    action = check_block_action(
                        chat, uname, "" if is_self else who, sid, is_group=is_group)
                    if action != "allow":
                        continue
                    summary = summarize_db_row_for_context(m, sender_name=who, is_self=is_self)
                    if not summary:
                        continue
                    out.append({
                        "ts": ct,
                        "who": "你" if is_self else who,
                        "text": summary,
                        "self": is_self,
                    })
                gap_rows = out[-6:]
            if not gap_rows:
                return ""
            return format_startup_gap_context(
                gap_rows, chat_name=chat, is_group=is_group, max_items=15, max_chars=1400)
        except Exception as e:
            log("首轮前情兜底失败（不影响收取）：%r" % (e,))
            return ""
    def _本机账号信息():
        """返回 (本机微信昵称, 可用于判断 @ 的本机账号名列表)。"""
        try:
            info = db.get_self_info() or {}
        except Exception:
            info = {}
        self_nick = str(info.get("nick_name") or info.get("remark") or "").strip()
        account_names = [
            x for x in (info.get("nick_name"), info.get("remark"))
            if str(x or "").strip()
        ]
        return self_nick, account_names

    def 本机自称():
        """当前生效的触发词 + 本机微信资料里的昵称/备注，全部安全去重。"""
        info = {}
        try:
            info = db.get_self_info() or {}
        except Exception:
            info = {}
        return build_self_names(
            ALIASES, info.get("nick_name"), info.get("remark"))

    # 以 CFG_TS 为版本号缓存：refresh_config() 一完成，下一次解析就用新触发词。
    SELF_NAMES = []
    _自称缓存 = {"cfg_ts": None, "names": []}

    def 当前本机自称():
        nonlocal SELF_NAMES
        if _自称缓存["cfg_ts"] != CFG_TS:
            SELF_NAMES = 本机自称()
            _自称缓存["names"] = SELF_NAMES
            _自称缓存["cfg_ts"] = CFG_TS
        return SELF_NAMES

    SELF_NAMES = 当前本机自称()

    def 本机wxids():
        """实时取当前登录微信号；兼容账号延迟就绪 / 换号。"""
        cur = ""
        try:
            cur = str(getattr(db, "wxid", "") or "").strip()
        except Exception:
            cur = ""
        if not cur:
            cur = str(me or "").strip()
        return [cur] if cur else []

    # ---------- 收：图片 / 表情包落盘 ----------

    媒体 = {"下载器": None, "导入失败": False}
    媒体下载锁 = threading.Lock()

    def _取媒体下载器():
        with 媒体下载锁:
            if 媒体["下载器"] is None:
                from wechatauto.media import MediaDownloader

                媒体["下载器"] = MediaDownloader(db)
            return 媒体["下载器"]

    def _图片后缀(data):
        if len(data) >= 6 and data[:6] in (b"GIF87a", b"GIF89a"):
            return "gif"
        if len(data) >= 8 and data[:8] == b"\x89PNG\r\n\x1a\n":
            return "png"
        if len(data) >= 3 and data[:3] == b"\xff\xd8\xff":
            return "jpg"
        if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
            return "webp"
        return ""

    def _消息svrid(msg, username, local_type=None):
        """尽量取消息的 server_id；Listener 字典没有时按 local_id 只读回查一次。"""
        msg = msg or {}
        for key in ("server_id", "msg_svr_id", "newmsgid", "svrid"):
            value = str(msg.get(key) or "").strip()
            if value.isdigit() and len(value) >= 8:
                return value
        try:
            local_id = int(msg.get("local_id") or 0)
        except Exception:
            local_id = 0
        if not local_id or not username:
            return ""
        try:
            row = db.get_message_row(
                username, local_id, local_type=local_type,
                shard=msg.get("shard"),
            )
            value = str((row or {}).get("server_id") or "").strip()
            return value if value.isdigit() and len(value) >= 8 else ""
        except Exception:
            return ""

    def _表情引用条目(path, raw="", kind="sticker"):
        """把落盘路径变成宿主可校验的短引用元数据（handle/path/md5/kind）。

        handle 只取 8 位 hex，不含路径信息；宿主仍会用「是否在允许入站目录内」
        二次校验，模型即使把 handle 乱传也读不到任意文件。
        """
        p = str(path or "").strip()
        if not p:
            return {}
        try:
            md5 = str(parse_emoji_attrs(raw).get("md5") or "").strip().lower()
        except Exception:
            md5 = ""
        if not md5 and os.path.isfile(p):
            try:
                h = hashlib.md5()
                with open(p, "rb") as rf:
                    for chunk in iter(lambda: rf.read(65536), b""):
                        h.update(chunk)
                md5 = h.hexdigest().lower()
            except Exception:
                md5 = ""
        handle = sticker_ref_id(md5 or p)
        if not handle:
            return {}
        return {"handle": handle, "path": p, "md5": md5, "kind": str(kind or "sticker")}

    def _保存表情包(raw, msg=None, username=""):
        """表情包落盘：cdnurl/thumburl → 本地 md5 缓存 → MediaDownloader → 明确失败日志。"""
        attrs = parse_emoji_attrs(raw)
        md5 = attrs.get("md5") or ""
        urls = [u for u in (attrs.get("cdnurl"), attrs.get("thumburl")) if u]
        key = md5 or (hashlib.md5(urls[0].encode("utf-8")).hexdigest() if urls else "")
        folder = os.path.join(INBOUND_DIR, "stickers")
        try:
            os.makedirs(folder, exist_ok=True)
        except Exception:
            pass

        def _记(p):
            """表情包成功落盘后同步登记引用图缓存（md5/aeskey/svrid/local_id 多键）。"""
            try:
                记引用图(
                    图指纹列表(raw), p,
                    svrid=_消息svrid(msg, username, local_type=47),
                    local_id=(msg or {}).get("local_id"),
                    chat=username,
                )
            except Exception:
                pass
            return p

        def _已落盘(name):
            if not name:
                return None
            for ext in ("gif", "png", "jpg", "webp"):
                p = os.path.join(folder, name + "." + ext)
                try:
                    if os.path.isfile(p) and os.path.getsize(p) > 0:
                        return p
                except OSError:
                    pass
            # 也兼容以前用其它后缀落盘的同一 md5。
            try:
                for fn in os.listdir(folder):
                    base, _ext = os.path.splitext(fn)
                    p = os.path.join(folder, fn)
                    if base == name and os.path.isfile(p) and os.path.getsize(p) > 0:
                        return p
            except OSError:
                pass
            return None

        def _写入(data, name):
            ext = _图片后缀(data)
            if not ext or not data or len(data) > 8 * 1024 * 1024:
                return None
            try:
                p = os.path.join(folder, name + "." + ext)
                with open(p, "wb") as f:
                    f.write(data)
                log("表情包落盘：%s（%d KB）" % (os.path.basename(p), len(data) // 1024))
                return p
            except Exception as e:
                log("表情包写入失败：", repr(e))
                return None

        def _找本地表情缓存():
            """按 md5 走微信账户内固定快路径；只读，不做全盘遍历。"""
            if not md5:
                return None
            try:
                acc_dir = getattr(db, "account_dir", "") or ""
            except Exception:
                acc_dir = ""
            if not acc_dir:
                return None
            candidates = []
            base = os.path.join(acc_dir, "business", "emoticon")
            for sub in ("Persist", "Thumb", "PersistStore", "ThumbStore"):
                candidates.append(os.path.join(base, sub, md5[:2], md5))
            # 微信 4.x 另有一份按月缓存的 Emoticon 目录，只扫最近几层。
            cache_root = os.path.join(acc_dir, "cache")
            try:
                for month in os.listdir(cache_root)[:24]:
                    candidates.append(
                        os.path.join(cache_root, month, "Emoticon", md5[:2], md5))
            except OSError:
                pass
            warned_encrypted = False
            for src in candidates:
                try:
                    if not os.path.isfile(src) or os.path.getsize(src) <= 0:
                        continue
                    with open(src, "rb") as f:
                        data = f.read(8 * 1024 * 1024 + 1)
                    ext = _图片后缀(data)
                    if not ext:
                        if not warned_encrypted:
                            log("表情包命中本地缓存但非明文图片（可能加密），跳过：%s"
                                % os.path.basename(src))
                            warned_encrypted = True
                        continue
                    # 统一走 _写入：8MB 上限 + 图片魔数头校验，绝不绕过。
                    p = _写入(data, md5)
                    if p:
                        log("表情包命中本地 md5 缓存：%s" % os.path.basename(p))
                        return p
                    continue
                except Exception as e:
                    log("表情包读取本地缓存失败：", repr(e))
            return None

        def _尝试下载器():
            """MediaDownloader 若有对应方法就安全尝试一次；没有/失败都不抛。"""
            try:
                dl = _取媒体下载器()
            except Exception as e:
                log("表情包下载器不可用：", repr(e))
                return None
            local_id = 0
            try:
                local_id = int((msg or {}).get("local_id") or 0)
            except Exception:
                local_id = 0
            user = str(username or (msg or {}).get("username") or "").strip()
            for name in ("download_emoji", "download_sticker",
                         "download_emoticon"):
                fn = getattr(dl, name, None)
                if not callable(fn):
                    continue
                try:
                    with 媒体下载锁:
                        if local_id and user:
                            result = fn(user, local_id, save_dir=folder)
                        elif md5:
                            result = fn(md5, save_dir=folder)
                        else:
                            continue
                except TypeError:
                    try:
                        with 媒体下载锁:
                            result = fn(md5) if md5 else None
                    except Exception as e:
                        log("表情包下载器 %s 调用失败：%r" % (name, e))
                        return None
                except Exception as e:
                    log("表情包下载器 %s 调用失败：%r" % (name, e))
                    return None
                try:
                    if result and os.path.isfile(str(result)) and os.path.getsize(str(result)) > 0:
                        log("表情包下载器已落盘：%s" % os.path.basename(str(result)))
                        return str(result)
                except OSError:
                    pass
                return None
            return None

        # 1) 已有的 stickers 缓存（即使 XML 没有 URL，也要先按 md5 查）
        p = _已落盘(key)
        if p:
            log("表情包命中本地缓存：%s" % os.path.basename(p))
            return _记(p)

        # 2) cdnurl / thumburl 下载，逐个尝试（统一走白名单 + 重定向校验）
        last_err = ""
        for url in urls:
            label = "cdnurl" if url == attrs.get("cdnurl") else "thumburl"
            data, why = fetch_sticker_bytes(url)
            if data:
                p = _写入(data, key)
                if p:
                    return _记(p)
                last_err = "写入失败"
            else:
                last_err = why or "下载失败"
                log("表情包下载失败（%s）：%s" % (label, last_err))

        # 3) 微信账户目录本地表情缓存（只读、按 md5 快路径）
        p = _找本地表情缓存()
        if p:
            return _记(p)

        # 4) MediaDownloader 具备对应下载方法时，安全尝试一次
        p = _尝试下载器()
        if p:
            return _记(p)

        # 5) 明确失败日志，彻底消除静默 return None
        if not urls and not md5:
            log("表情包未能落盘（无 cdnurl/thumburl 且无可用 md5）")
        elif not urls:
            log("表情包未能落盘（无 cdnurl/thumburl 且本地无 md5 缓存：%s）" % md5)
        else:
            log("表情包未能落盘（下载失败且本地无 md5 缓存：%s｜%s）" % (
                md5 or "-", last_err or "未知"))
        return None

    def _保存图片(msg, username, wait_retry=True):
        """普通图片：本地 .dat 解密。wechatauto 的 MediaDownloader 会处理 wxgf。"""
        if 媒体["导入失败"]:
            return None
        try:
            dl = _取媒体下载器()
            folder = os.path.join(INBOUND_DIR, "images")
            os.makedirs(folder, exist_ok=True)
            local_id = int(msg.get("local_id") or 0)
            if not local_id:
                return None
            def _取一次(tier="best"):
                with 媒体下载锁:
                    return dl.download_image(
                        username, local_id, save_dir=folder, tier=tier, shard=msg.get("shard")
                    )

            p = _取一次()
            # 2026-11-29：微信是异步落盘的，消息刚到常常只写好 _t.dat（缩略图）、甚至还没写。
            # 以前看一眼就走，实测 13 张图里 9 张交给模型的是 4~17 KB 的缩略图。
            # 只在「没拿到」或「只拿到缩略图」时等 1.5 秒再问一次；只重试一次，
            # 免得拖住监听线程（每条图消息最坏多等 1.5 秒）。
            if wait_retry and (not p or "_thumb" in os.path.basename(p)):
                time.sleep(1.5)
                p2 = _取一次()
                if p2 and (not p or "_thumb" not in os.path.basename(p2)):
                    if "_thumb" not in os.path.basename(p2):
                        log("图片重试后拿到非缩略图档：%s" % os.path.basename(p2))
                    else:
                        log("图片重试后拿到缩略图档：%s" % os.path.basename(p2))
                    p = p2
                if not p:
                    time.sleep(1.5)
                    p3 = _取一次()
                    if p3:
                        log("图片二次重试落盘：%s" % os.path.basename(p3))
                        p = p3
            if p and os.path.isfile(p) and os.path.getsize(p) > 0:
                # 微信 4.x 普通图片很多是 wxgf（HEVC）容器，wechatauto 只解首帧。
                # 实测本机 99 张 ffmpeg 转出的 jpg 里 24 张是纯白（首帧/透明层丢失），
                # 视觉模型只能看到白图。这里发现纯白就换 _t.dat 缩略图档（通常是 JPEG）。
                try:
                    _体检 = _图片体检(p)
                except Exception:
                    _体检 = {}
                if _体检.get("blank"):
                    log("⚠ 图片解码后是纯白/全透明（wxgf 首帧或透明层丢失）：%s" % os.path.basename(p))
                    if "_thumb" not in os.path.basename(p):
                        try:
                            pt = _取一次("thumb")
                        except Exception as exc:  # noqa: BLE001
                            pt = None
                            log("缩略图档读取失败：", repr(exc))
                        if pt and os.path.isfile(pt) and os.path.getsize(pt) > 0:
                            try:
                                _缩略体检 = _图片体检(pt)
                            except Exception:
                                _缩略体检 = {}
                            if _缩略体检.get("ok") and not _缩略体检.get("blank"):
                                log("↳ 改用缩略图档（有可见内容）：%s" % os.path.basename(pt))
                                p = pt
                            else:
                                log("↳ 缩略图档也不可见，保留原图交给看图（会明确标白图）")
                        else:
                            log("↳ 本机没有可用的缩略图档，保留原图")
                log("图片落盘：%s" % p)
                # 多键登记：md5/aeskey 供引用 XML 直接命中，svrid/local_id 供历史图/
                # 桥重启后回查与复用，避免只记 md5 时引用 aeskey 或旧图落空。
                记引用图(
                    图指纹列表(msg.get("content")), p,
                    svrid=_消息svrid(msg, username, local_type=3),
                    local_id=msg.get("local_id"),
                    chat=username,
                )
                return p
            return None
        except Exception as e:
            log("图片落盘失败：", repr(e))
            return None

    def _反查引用图(keys, chat=""):
        """缓存未命中时按 svrid 回查原图；只复用已就绪密钥，失败绝不抛。"""
        try:
            dl = _取媒体下载器()
            with 媒体下载锁:
                return 反查并落盘引用图(db, dl, chat, keys)
        except Exception as exc:  # noqa: BLE001
            log("引用图反查异常（降级纯文本）：", repr(exc))
            return ""

    _设置引用图反查器(_反查引用图)

    def _持久化已发图片(src, svrid="", keys=None):
        """把出站图复制到可长期复用的 images/ref_*，避免临时文件发完即删。"""
        try:
            src = str(src or "")
            if not src or not os.path.isfile(src) or os.path.getsize(src) <= 0:
                return ""
            folder = os.path.join(INBOUND_DIR, "images")
            os.makedirs(folder, exist_ok=True)
            if os.path.dirname(os.path.abspath(src)) == os.path.abspath(folder):
                return src
            ext = os.path.splitext(src)[1].lower()
            if ext not in (".jpg", ".jpeg", ".png", ".gif", ".webp"):
                try:
                    with open(src, "rb") as f:
                        ext = "." + (_图片后缀(f.read(16)) or "jpg")
                except Exception:
                    ext = ".jpg"
            token = str(svrid or "").strip()
            if not token:
                for key in keys or []:
                    if re.fullmatch(r"[0-9a-fA-F]{32}", str(key or "")):
                        token = str(key).lower()
                        break
            if not token:
                token = str(time.time_ns())
            token = re.sub(r"[^0-9a-zA-Z_-]", "", token)[:40] or str(time.time_ns())
            dst = os.path.join(folder, "ref_%s%s" % (token, ext))
            if os.path.isfile(dst) and os.path.getsize(dst) > 0:
                return dst
            shutil.copy2(src, dst)
            return dst
        except Exception as exc:  # noqa: BLE001
            log("已发图片持久化失败（继续用原路径）：", repr(exc))
            return ""

    def _登记已发图片(chat, paths, since=0):
        """把刚发成功的图按 md5/aeskey/svrid/local_id 登记，供之后引用直接命中。"""
        paths = [str(p) for p in (paths or []) if p and os.path.isfile(str(p))]
        if not paths:
            return
        try:
            username = _chat_username(chat)
            if not username:
                return
            msgs = db.get_messages(username, limit=40) or []
            image_rows = db.get_image_rows(username, limit=40) or []
            by_local = {str(r.get("local_id")): r for r in image_rows}
            cutoff = float(since or 0)
            candidates = []
            for m in msgs:
                if not is_sent_image_message(m):
                    continue
                ct = float(m.get("create_time") or 0)
                if cutoff and ct < cutoff - 1.0:
                    continue
                sender = str(m.get("sender_username") or "")
                if sender and me and sender != me:
                    continue
                candidates.append(m)
            candidates.sort(key=lambda m: float(m.get("create_time") or 0))
            # 微信刚发完的图有时晚几百毫秒才出现在库里；只做一次轻量重试。
            if not candidates:
                time.sleep(0.4)
                msgs = db.get_messages(username, limit=40) or []
                image_rows = db.get_image_rows(username, limit=40) or []
                by_local = {str(r.get("local_id")): r for r in image_rows}
                for m in msgs:
                    if not is_sent_image_message(m):
                        continue
                    ct = float(m.get("create_time") or 0)
                    if cutoff and ct < cutoff - 1.0:
                        continue
                    sender = str(m.get("sender_username") or "")
                    if sender and me and sender != me:
                        continue
                    candidates.append(m)
                candidates.sort(key=lambda m: float(m.get("create_time") or 0))
            if not candidates:
                return
            # 只取最近与 paths 数量相同的几张，按时间正序与发送顺序对齐。
            for m, src in zip(candidates[-len(paths):], paths):
                keys = 图指纹列表(m.get("content"))
                row = by_local.get(str(m.get("local_id"))) or {}
                svrid = str(row.get("server_id") or "").strip()
                if svrid and svrid not in keys:
                    keys.append(svrid)
                durable = _持久化已发图片(src, svrid=svrid, keys=keys)
                if durable:
                    记引用图(
                        keys, durable, svrid=svrid,
                        local_id=m.get("local_id"), chat=username,
                    )
                    log("已发图登记引用缓存：local_id=%s｜svrid=%s" % (
                        m.get("local_id"), svrid or "-"))
        except Exception as exc:  # noqa: BLE001
            log("已发图片登记引用缓存失败（不影响发送）：", repr(exc))

    def _保存语音(msg, username):
        """语音：media_*.db VoiceInfo → .silk/.wav；拿不到返回 None，绝不抛。"""
        if 媒体["导入失败"]:
            return None
        try:
            dl = _取媒体下载器()
            folder = os.path.join(INBOUND_DIR, "voices")
            os.makedirs(folder, exist_ok=True)
            local_id = int(msg.get("local_id") or 0)
            if not local_id:
                return None
            with 媒体下载锁:
                return dl.download_voice(
                    username, local_id, save_dir=folder,
                    shard=msg.get("shard"), to_wav=True,
                )
        except Exception as e:
            log("语音落盘失败（降级为时长）：", repr(e))
            return None

    def _语音转写线程(msg, listener, meta):
        """后台下载 + 转写语音；失败用 [语音 X秒] 优雅降级，绝不阻塞监听。"""
        username = msg.get("username") or ""
        文 = ""
        try:
            path = _保存语音(msg, username)
            if path:
                # 语音接口留空时自动以 local 走本机离线 faster-whisper 听写；填了接口地址则走云端
                vcfg = dict(CFG)
                if not str(vcfg.get("语音接口") or "").strip():
                    vcfg["语音接口"] = "local"
                文, 原因 = transcribe_voice(path, vcfg)
                if 文:
                    log("语音转文字成功（%d 字，通道=%s）" % (len(文), vcfg.get("语音接口")))
                else:
                    log("语音转文字降级（%s）" % (原因 or "无结果"))
        except Exception:
            log("语音转写线程出错（降级为时长）：", traceback.format_exc(limit=2))
        try:
            m2 = dict(msg)
            m2["type"] = "文本"
            if 文:
                m2["content"] = "[语音 %d秒]：%s" % (
                    int(meta.get("duration_sec") or 1), 文)
            else:
                m2["content"] = str(meta.get("fallback_text") or "[语音]")
            on_message(m2, listener, _重投=True)
        except Exception:
            log("语音降级消息投递失败：", traceback.format_exc(limit=2))

    def _保存视频(msg, username):
        """普通微信视频（local_type=43）：尽量拿 msg/video/<YYYY-MM>/<id>.mp4，顺手拿缩略图兜底。"""
        if 媒体["导入失败"]:
            return None, None
        mp4_path = None
        thumb_path = None
        try:
            dl = _取媒体下载器()
            folder = os.path.join(INBOUND_DIR, "videos")
            os.makedirs(folder, exist_ok=True)
            local_id = int(msg.get("local_id") or 0)
            if not local_id:
                return None, None

            def _取一次():
                with 媒体下载锁:
                    return dl.download_video(
                        username, local_id, save_dir=folder, shard=msg.get("shard")
                    )

            mp4_path = _取一次()
            if not mp4_path:
                # 微信开启文件自动下载后，原片落盘通常需要 2~8 秒；每 2 秒轮询一次，最多等 10 秒，一落地立刻返回
                for _ in range(5):
                    time.sleep(2.0)
                    mp4_path = _取一次()
                    if mp4_path:
                        break

            # 顺手定位同 id 的缩略图（<vid>_thumb.jpg / <vid>.jpg）作为原片未下载时的降级封面
            if not mp4_path:
                try:
                    row = db.get_message_row(
                        username, local_id, local_type=43, shard=msg.get("shard")
                    )
                    vid = None
                    if row and isinstance(row.get("packed_info"), bytes):
                        m_vid = re.search(rb"([0-9a-fA-F]{32})", row["packed_info"])
                        if m_vid:
                            vid = m_vid.group(1).decode().lower()
                    if not vid:
                        vid = parse_video_meta(msg.get("content") or "").get("md5") or None
                    acc_dir = getattr(db, "account_dir", "") or ""
                    vbase = os.path.join(acc_dir, "msg", "video") if acc_dir else ""
                    if vid and vbase and os.path.isdir(vbase):
                        for vroot, _, vfiles in os.walk(vbase):
                            for cand in (vid + "_thumb.jpg", vid + ".jpg"):
                                if cand in vfiles:
                                    src = os.path.join(vroot, cand)
                                    dst = os.path.join(folder, f"vthumb_{local_id}_{cand}")
                                    shutil.copy2(src, dst)
                                    thumb_path = dst
                                    break
                            if thumb_path:
                                break
                except Exception:
                    pass
        except Exception as e:
            log("视频落盘失败（降级为时长）：", repr(e))
        return mp4_path, thumb_path

    def _视频解析线程(msg, listener, meta):
        """后台解析普通微信小视频：抽帧拼图 + 本机 faster-whisper 听写，失败优雅降级，绝不阻塞主循环。"""
        username = msg.get("username") or ""
        fallback = str((meta or {}).get("fallback_text") or "[视频]")
        attach_img = ""
        attach_type = ""
        content = fallback
        try:
            mp4_path, thumb_path = _保存视频(msg, username)
            if mp4_path and os.path.isfile(mp4_path):
                log("视频原片落盘：%s" % os.path.basename(mp4_path))
                folder = os.path.join(INBOUND_DIR, "videos")
                res = analyze_local_video(mp4_path, folder, enable_asr=True)
                sheet = res.get("sheet_path") or ""
                tr = str(res.get("transcript") or "").strip()
                dur = int(round(float(res.get("duration_sec") or (meta or {}).get("duration_sec") or 0)))
                head = f"[视频 {dur}秒]" if dur > 0 else fallback
                if sheet:
                    attach_img = sheet
                    attach_type = "视频画面拼图"
                    log("视频抽帧拼图成功：%s" % os.path.basename(sheet))
                if tr:
                    content = f"{head}（已抽取关键帧拼图）\n视频里说：{tr}" if sheet else f"{head}\n视频里说：{tr}"
                    log("视频本机听写成功（%d 字）" % len(tr))
                elif sheet:
                    note = str(res.get("note") or "").strip()
                    tail = f"，{note}" if note else ""
                    content = f"{head}（已抽取关键帧拼图{tail}）"
                elif thumb_path:
                    attach_img = thumb_path
                    attach_type = "视频封面"
                    content = f"{head}（抽帧未成，先看了视频封面）"
            elif thumb_path and os.path.isfile(thumb_path):
                attach_img = thumb_path
                attach_type = "视频封面"
                content = f"{fallback}（微信暂未下载原片，先看了封面缩略图）"
                log("视频原片未落地，降级使用封面缩略图：%s" % os.path.basename(thumb_path))
            else:
                log("视频原片与封面均未落地，降级为纯提示：%s" % fallback)
        except Exception:
            log("视频解析线程出错（降级为时长）：", traceback.format_exc(limit=2))
        try:
            m2 = dict(msg)
            m2["type"] = "文本"
            m2["content"] = content
            if attach_img:
                m2["_attach_image"] = attach_img
                m2["_attach_image_type"] = attach_type or "图片"
            on_message(m2, listener, _重投=True)
        except Exception:
            log("视频解析结果投递失败：", traceback.format_exc(limit=2))

    def _保存附件文件(msg, username, filename="", subdir="files", max_wait_rounds=8):
        """保存微信文件附件（type=6 的视频/文档等）：先走 MediaDownloader.download_file，再兜底扫 msg/file。"""
        if 媒体["导入失败"]:
            return None
        folder = os.path.join(INBOUND_DIR, subdir or "files")
        os.makedirs(folder, exist_ok=True)
        local_id = int(msg.get("local_id") or 0)
        fname = str(filename or "").strip()
        msg_ct = float(msg.get("create_time") or 0)
        min_mtime = (msg_ct - 300.0) if msg_ct > 0 else 0.0

        def _扫微信文件目录():
            if not fname:
                return None
            try:
                acc_dir = getattr(db, "account_dir", "") or ""
                fbase = os.path.join(acc_dir, "msg", "file") if acc_dir else ""
                if not fbase or not os.path.isdir(fbase):
                    return None
                stem, ext = os.path.splitext(fname)
                low_name = fname.lower()
                low_ext = ext.lower()
                cands = []
                for froot, _, ffiles in os.walk(fbase):
                    for fn in ffiles:
                        full_f = os.path.join(froot, fn)
                        if min_mtime:
                            try:
                                if os.path.getmtime(full_f) < min_mtime:
                                    continue
                            except OSError:
                                continue
                        if fn.lower() == low_name:
                            cands.append(full_f)
                            continue
                        s2, e2 = os.path.splitext(fn)
                        if low_ext and e2.lower() == low_ext:
                            if s2 == stem or re.sub(r"\s*[\(（]\d+[\)）]$", "", s2) == stem:
                                cands.append(full_f)
                if not cands:
                    return None
                cands.sort(key=os.path.getmtime, reverse=True)
                return cands[0]
            except Exception:
                return None

        def _取一次():
            try:
                dl = _取媒体下载器()
                if local_id and hasattr(dl, "download_file"):
                    with 媒体下载锁:
                        p = dl.download_file(
                            username, local_id, save_dir=folder, shard=msg.get("shard"),
                        )
                    if p and os.path.isdir(p):
                        subs = sorted(
                            [os.path.join(p, f) for f in os.listdir(p) if os.path.isfile(os.path.join(p, f))],
                            key=os.path.getmtime, reverse=True,
                        )
                        p = subs[0] if subs else None
                    if p and os.path.isfile(p) and os.path.getsize(p) > 0:
                        return p
            except Exception:
                pass
            return _扫微信文件目录()

        path = _取一次()
        if not path:
            for _ in range(max(1, int(max_wait_rounds or 5))):
                time.sleep(2.0)
                path = _取一次()
                if path:
                    break
        return path

    def _保存视频文件(msg, username, filename=""):
        """微信视频文件附件（type=6 的 .mp4/.mov/.mkv 等）。"""
        return _保存附件文件(msg, username, filename=filename, subdir="videos")

    def _视频文件解析线程(msg, listener, card):
        """后台解析微信视频文件附件（type=6 .mp4 等）：抽帧拼图 + 本机听写，失败退回普通文件卡片提示。"""
        username = msg.get("username") or ""
        fname = str((card or {}).get("title") or "视频文件").strip()
        fallback = format_card_content(card) if isinstance(card, dict) else f"[文件] {fname}"
        attach_img = ""
        attach_type = ""
        content = fallback
        try:
            vpath = _保存视频文件(msg, username, fname)
            if vpath and os.path.isfile(vpath):
                log("视频文件落盘：%s" % os.path.basename(vpath))
                folder = os.path.join(INBOUND_DIR, "videos")
                res = analyze_local_video(vpath, folder, enable_asr=True)
                sheet = res.get("sheet_path") or ""
                tr = str(res.get("transcript") or "").strip()
                dur = int(round(float(res.get("duration_sec") or 0)))
                head = f"[视频文件 {fname}（{dur}秒）]" if dur > 0 else f"[视频文件 {fname}]"
                if sheet:
                    attach_img = sheet
                    attach_type = "视频画面拼图"
                    log("视频文件抽帧拼图成功：%s" % os.path.basename(sheet))
                if tr:
                    content = f"{head}（已抽取关键帧拼图）\n视频里说：{tr}" if sheet else f"{head}\n视频里说：{tr}"
                    log("视频文件本机听写成功（%d 字）" % len(tr))
                elif sheet:
                    note = str(res.get("note") or "").strip()
                    tail = f"，{note}" if note else ""
                    content = f"{head}（已抽取关键帧拼图{tail}）"
            else:
                log("视频文件暂未落盘，降级普通文件提示：%s" % fname)
        except Exception:
            log("视频文件解析线程出错（降级普通文件）：", traceback.format_exc(limit=2))
        try:
            m2 = dict(msg)
            m2["type"] = "文本"
            m2["content"] = content
            if attach_img:
                m2["_attach_image"] = attach_img
                m2["_attach_image_type"] = attach_type or "图片"
            on_message(m2, listener, _重投=True)
        except Exception:
            log("视频文件解析结果投递失败：", traceback.format_exc(limit=2))

    def _文档解析线程(msg, listener, card, quote_ctx=None):
        """后台解析微信文档附件（含直接发送与引用历史文档），扫描版 PDF 自动渲染页图走视觉看图。"""
        username = msg.get("username") or ""
        fname = str((card or {}).get("title") or "文档").strip()
        fallback = format_card_content(card) if isinstance(card, dict) else f"[文件] {fname}"
        attach_imgs = []
        attach_type = ""
        doc_msg = msg
        if isinstance(quote_ctx, dict) and quote_ctx.get("svrid"):
            target_svrid = str(quote_ctx["svrid"]).strip()
            matched = None
            try:
                for row in db.get_messages(username, limit=80) or []:
                    if str(row.get("server_id") or "").strip() == target_svrid:
                        matched = row
                        break
            except Exception:
                matched = None
            doc_msg = matched if matched else {"username": username, "local_id": 0}
        content = fallback
        try:
            _wait_rounds = 8 if int(doc_msg.get("local_id") or 0) > 0 else 1
            fpath = _保存附件文件(doc_msg, username, fname, subdir="files", max_wait_rounds=_wait_rounds)
            if fpath and os.path.isfile(fpath):
                log("文档附件落盘：%s" % os.path.basename(fpath))
                docs_dir = os.path.join(INBOUND_DIR, "docs")
                res = analyze_document(fpath, out_dir=docs_dir, filename=fname)
                doc_text = format_doc_summary(res, fallback=fallback)
                imgs = [p for p in (res.get("image_paths") or []) if p and os.path.isfile(p)]
                if imgs:
                    if CFG.get("看图", True) is not False:
                        attach_imgs = imgs
                        attach_type = str(res.get("image_type") or "文档扫描页")
                        log("文档渲染页图（%d 张）：%s" % (len(imgs), ", ".join(os.path.basename(x) for x in imgs)))
                    else:
                        doc_text += "（看图开关未开启，暂未识别扫描页图像）"
                if isinstance(quote_ctx, dict):
                    qbody = str(quote_ctx.get("body") or "").strip()
                    content = f"（引用文档：{doc_text}）{qbody}".strip()
                else:
                    content = doc_text
                log("文档解析完成：%s（ok=%s，字数=%d，图=%d）" % (
                    fname, bool(res.get("ok")), len(res.get("text") or ""), len(attach_imgs)))
            else:
                tip = f"{fallback}（微信暂未下载原文件到本地，可提醒发件人或自己在电脑上点开接收）"
                if isinstance(quote_ctx, dict):
                    qbody = str(quote_ctx.get("body") or "").strip()
                    content = f"（引用：{tip}）{qbody}".strip()
                else:
                    content = tip
                log("文档暂未落盘，降级普通文件提示：%s" % fname)
        except Exception:
            log("文档解析线程出错（降级普通文件）：", traceback.format_exc(limit=2))
            if isinstance(quote_ctx, dict):
                qbody = str(quote_ctx.get("body") or "").strip()
                qlbl = str(quote_ctx.get("quote_label") or fallback).strip()
                content = f"（引用：{qlbl}）{qbody}".strip()
        try:
            m2 = dict(msg)
            m2["type"] = "文本"
            m2["content"] = content
            if attach_imgs:
                m2["_attach_images"] = attach_imgs
                m2["_attach_image"] = attach_imgs[0]
                m2["_attach_image_type"] = attach_type or "文档扫描页"
            on_message(m2, listener, _重投=True)
        except Exception:
            log("文档解析结果投递失败：", traceback.format_exc(limit=2))

    # ---------- 批量群：攒一小段再一次交给它 ----------
    # 不逐条转发。群里说话是连着的，等群安静下来再打包，
    # 一次给模型看这一小段，它只回一句 —— 不会一句一句追，也少花钱。
    批 = {}                 # chat -> {"rows": [...], "首": t, "末": t, "图": [...], "id": username}
    批锁 = threading.Lock()
    # 2026-11-30：方案 A + B 的运行时状态（都是内存态，重启即归零；不写用户配置）
    批近期 = {}             # chat -> [{"t": 消息时间, "sid": 发送人}] 最近 2 分钟
    批退避 = {}             # chat -> 连续 [不回] 的批数
    批连聊 = {}             # chat -> 未被点名连续自发接话的轮数（常态呼吸感放慢）
    批乒乓态 = {}           # chat -> AI 乒乓防线状态
    批乒乓标签 = {}         # batchId -> 本批发言人特征（供实际发言后记账）
    批上次发言 = {}         # chat -> 小鲸鱼上次实际发言的时间
    批上次消息 = {}         # chat -> 最后收到消息的时间（算 15 分钟静默复位）
    批点名 = set()          # batchId -> 本批有人 at_me
    批已发言 = set()        # batchId -> 已经有「发言」反馈（之后的 [不回] 不再记账）
    批已记 = set()          # batchId -> 已经记过一次 [不回]（混合批多包只记一次）
    预热锁 = threading.Lock()
    已预热图 = set()        # 进程内已通知宿主预热的本地路径（防短时重复发 HTTP）

    def _预热看图(paths, img_type="图片"):
        """群批落盘后后台通知宿主预热看图：不阻塞读库，等攒批结束时直接命中缓存。"""
        if not paths or CFG.get("看图", True) is False:
            return
        待发 = []
        with 预热锁:
            for p in paths:
                sp = str(p or "").strip()
                if not sp or sp in 已预热图:
                    continue
                if len(已预热图) >= 500:
                    已预热图.clear()
                已预热图.add(sp)
                待发.append(sp)
        if not 待发:
            return
        类型 = ("表情包" if ("表情" in str(img_type or ""))
              else ("文档扫描页" if ("文档" in str(img_type or "") or "PDF" in str(img_type or "")) else "图片"))

        def _worker():
            with _http_bg_sem:
                try:
                    http_json("/dsh-wechat-bridge/vision-prewarm", {
                        "图片": 待发[:3],
                        "类型": 类型,
                    }, timeout=5)
                except Exception:
                    pass

        threading.Thread(target=_worker, daemon=True).start()
    # 2026-11-30：这四个数改成读配置（wechat-bridge-config.json / 设置页可调），
    # 原来写死 7 / 15 / 60 / 120。这里的数字只是配置没给时的兜底。
    def _批参数():
        return (
            CFG.get("批静默秒") or 7,     # 群安静这么多秒才打包
            CFG.get("批最短秒") or 30,    # 从这批第一条算起，至少攒够这么久
            CFG.get("批最长秒") or 90,    # 一直有人说话，最多等这么久
            CFG.get("批过期秒") or 120,   # 攒了两分钟还没人接着说，丢掉别回
        )

    def _入批(chat, username, 谁, 谁id, 文, at_me, ct, 图片待下, msg, raw, 引用图="", 图片类型="", 引用图类型="", 额外图列表=None, account_at=False):
        图 = []
        表情引用 = []
        if 图片待下:
            try:
                p = _保存表情包(raw, msg, username) if 图片待下 == "表情包" else _保存图片(msg, username)
            except Exception:
                p = None
            缩略待升级 = None
            if p:
                图 = [p]
                if 图片待下 == "图片" and "_thumb" in os.path.basename(p):
                    缩略待升级 = {"msg": msg, "username": username, "thumb": p, "kind": 图片类型 or "图片"}
                if 图片待下 == "表情包":
                    ref = _表情引用条目(p, raw, kind="sticker")
                    if ref:
                        表情引用.append(ref)
                        文 = append_sticker_ref(文, ref["handle"])
                elif 图片待下 == "图片" and CFG.get("静态梗图可偷", True) and is_static_meme_candidate(p):
                    ref = _表情引用条目(p, raw, kind="image")
                    if ref:
                        表情引用.append(ref)
                        文 = append_sticker_ref(文, ref["handle"])
            elif 图片待下 == "图片":
                # 微信图片落盘慢于入库时，记下待补捞信息，攒批出池前再尝试捞一次原图/缩略图。
                缩略待升级 = {"msg": msg, "username": username, "thumb": "", "kind": 图片类型 or "图片"}
                log("图片入批时未就绪，已登记出池前补捞（%s）" % chat)
        for _ep in (额外图列表 or []):
            if _ep and _ep not in 图:
                图.append(_ep)
        if 引用图 and 引用图 not in 图:
            图.append(引用图)
            if 引用图类型 == "表情包":
                ref = _表情引用条目(引用图)
                if ref:
                    表情引用.append(ref)
                    文 = append_sticker_ref(文, ref["handle"])
        now = time.time()
        退避归零 = False
        with 批锁:
            b = 批.get(chat)
            if not b:
                b = {
                    "rows": [], "首": now, "末": now, "id": username,
                    "jitter": random.uniform(-JITTER_MAX, JITTER_MAX),
                }
                批[chat] = b
            # 2026-11-29：图挂在「发图的那一行」上，不再整批一份 ——
            # 混合批把整批的图塞进主人包，群友甲的表情包就被当成主人发的（20:03 踩到）。
            b["rows"].append({
                "t": ct or now, "谁": 谁, "文": 文, "at": at_me,
                "account_at": bool(account_at),
                "sid": 谁id, "图": 图, "图型": 图片类型 if 图 else "",
                "表情引用": 表情引用,
                **({"缩略待升级": 缩略待升级} if 图片待下 and 缩略待升级 else {}),
            })
            b["末"] = now
            # 2026-11-30：维护「近 60 秒活跃度」窗口，供刷屏分档用。多留一倍，
            # 方便边界（60 秒）附近的测试和日志，不会把老消息算进档位。
            近期 = 批近期.setdefault(chat, [])
            近期.append({"t": float(ct or now), "sid": 谁id})
            批近期[chat] = [x for x in 近期 if now - float(x.get("t") or 0) <= FLOOD_WINDOW_SEC * 2][-300:]
            # 群静默超过 15 分钟：旧账自动归零（少打扰，也别让退避跨天粘着）
            旧末 = float(批上次消息.get(chat) or 0)
            if 旧末 and now - 旧末 >= BACKOFF_IDLE_RESET_SEC and int(批退避.get(chat) or 0) > 0:
                批退避[chat] = 0
                退避归零 = True
            批上次消息[chat] = now
            # 点名：立刻把 [不回] 退避与连聊降温都归零
            if at_me:
                批连聊[chat] = 0
                if int(批退避.get(chat) or 0) > 0:
                    批退避[chat] = 0
                    退避归零 = True
        if 退避归零:
            log("批退避归零（%s）：群静默超过 15 分钟或有人点名" % chat)
        log("入批（%s）：%s ｜ %s" % (chat, 谁, (文 or "（图）")[:40]))
        # 群批落盘即后台预热前 3 张不重复图片：攒批等待期间提前跑完看图写缓存，
        # 批触发时毫秒级命中（超过宿主单批 3 张上限的不预热，省额度）。
        if 图 and CFG.get("看图", True) is not False:
            with 批锁:
                _cur_b = 批.get(chat)
                _batch_imgs = image_paths_for((_cur_b or {}).get("rows") or [])
            _前3 = set(_batch_imgs[:3])
            _跳过预热图 = {缩略待升级["thumb"]} if (图片待下 == "图片" and 缩略待升级) else set()
            _主图 = [p for p in 图 if p in _前3 and p != 引用图 and p not in _跳过预热图]
            _引图 = [p for p in 图 if p in _前3 and p == 引用图]
            if _主图:
                _预热看图(_主图, 图片类型 or 图片待下 or "图片")
            if _引图:
                _预热看图(_引图, 引用图类型 or "图片")

    def _记发言(chat, batchId="", continue_chat=False):
        """伙伴真的在这个群开口了：热聊窗口重新计时，[不回] 退避归零，累计连聊轮数。"""
        if not chat:
            return
        if chat not in (CFG.get("批量群") or []):
            return
        now = time.time()
        with 批锁:
            if batchId and batchId in 批已发言:
                批乒乓标签.pop(batchId, None)
                return                     # ack 已经记过一次；宿主的「发言」反馈只做兜底
            if batchId:
                批已发言.add(batchId)
                if len(批已发言) > 500:
                    批已发言.clear()
                    批已发言.add(batchId)
            旧发 = float(批上次发言.get(chat) or 0)
            批上次发言[chat] = now
            if batchId and batchId in 批点名:
                批连聊[chat] = 0
            elif 旧发 and (now - 旧发) <= COOLDOWN_RESET_SEC:
                批连聊[chat] = int(批连聊.get(chat) or 0) + 1
            else:
                批连聊[chat] = 1
            连聊 = int(批连聊.get(chat) or 0)
            旧 = int(批退避.get(chat) or 0)
            批退避[chat] = 0
            # AI 乒乓记账：仅统计真实发出回复的批；满轮立即挂停火冷却
            _pp_tag = 批乒乓标签.pop(batchId, None) if batchId else None
            _pp_after = None
            if _pp_tag is not None:
                _pp_lim = int(CFG.get("AI乒乓上限", AI_PINGPONG_LIMIT))
                _pp_cool = float(CFG.get("AI乒乓冷却秒", AI_PINGPONG_COOL_SEC))
                _pp_after = record_pingpong_reply(
                    批乒乓态.get(chat), _pp_tag, now,
                    ai_limit=_pp_lim, solo_limit=SOLO_PINGPONG_LIMIT,
                    cool_sec=_pp_cool, keep_alive=bool(continue_chat))
                批乒乓态[chat] = _pp_after
        if _pp_after and float(_pp_after.get("muted_until") or 0) > now:
            _kind_txt = ("标记 AI 号" if _pp_after.get("mute_kind") == "ai_list"
                         else "单一账号 1v1")
            log("AI 乒乓停火触发（%s）：已与%s连续互聊满轮 → 进入 %.0f 秒停火冷却（真人或主人发言即解冻）" % (
                chat, _kind_txt, float(_pp_after["muted_until"]) - now))
        elif continue_chat and _pp_after and (_pp_after.get("ai_streak") or _pp_after.get("solo_streak")):
            _cnt = int(_pp_after.get("ai_streak") or _pp_after.get("solo_streak") or 0)
            log("AI 乒乓续聊（%s）：模型附带 [继续聊]，本轮不熄火（已连聊 %d 轮）" % (chat, _cnt))
        if 旧:
            log("批反馈（%s）：实际发言（连聊第 %d 轮）→ 热聊窗口 %.0f 秒，退避归零（原连续 %d 批 [不回]）"
                % (chat, 连聊, HOT_WINDOW_SEC, 旧))
        else:
            log("批反馈（%s）：实际发言（连聊第 %d 轮）→ 热聊窗口 %.0f 秒"
                % (chat, 连聊, HOT_WINDOW_SEC))

    def _记不回(chat, batchId=""):
        """宿主判定这一轮是 [不回]：按批累计，连续 2 批开始退避，同时重置连聊计数。"""
        if not chat or chat not in (CFG.get("批量群") or []):
            return
        with 批锁:
            if batchId:
                批乒乓标签.pop(batchId, None)
            if batchId and batchId in 批已发言:
                return                     # 同一批已经开过口，后面的 [不回] 不算
            if batchId and batchId in 批已记:
                return                     # 混合批多包，只记一次
            if batchId and batchId in 批点名:
                if int(批退避.get(chat) or 0):
                    批退避[chat] = 0
                    log("批反馈（%s）：本批有人点名 → [不回] 退避归零" % chat)
                return
            if batchId:
                批已记.add(batchId)
                if len(批已记) > 500:
                    批已记.clear()
                    批已记.add(batchId)
            批连聊[chat] = 0
            批退避[chat] = backoff_after(int(批退避.get(chat) or 0), "不回")
            新 = int(批退避.get(chat) or 0)
        if backoff_active(新):
            log("批反馈（%s）：连续 %d 批 [不回] → 最短等待 ×1.5（上限 90 秒）" % (chat, 新))
        else:
            log("批反馈（%s）：连续 %d 批 [不回]（满 %d 批开始退避）" % (chat, 新, BACKOFF_STREAK))

    def _记续聊(chat, batchId=""):
        """宿主末尾收尾附带 [继续聊] 时，撤销刚挂上的乒乓停火冷却。"""
        if not chat or chat not in (CFG.get("批量群") or []):
            return
        with 批锁:
            st = 批乒乓态.get(chat)
            if isinstance(st, dict):
                st["keep_alive"] = True
                if float(st.get("muted_until") or 0) > time.time():
                    st["muted_until"] = 0.0
                    st["mute_kind"] = ""
                    log("AI 乒乓续聊（%s）：收到末尾 [继续聊]，撤销本轮停火冷却" % chat)

    def _应用桥接反馈(events):
        """消费宿主 /outbox 带回的反馈（向后兼容：老宿主没有这个字段就什么都不做）。"""
        for ev in events or []:
            if not isinstance(ev, dict):
                continue
            typ = str(ev.get("type") or ev.get("类型") or "")
            chat = str(ev.get("chat") or ev.get("聊天") or "")
            bid = str(ev.get("batchId") or ev.get("批") or "")
            if typ in ("发言", "speak"):
                _记发言(chat, bid, continue_chat=bool(ev.get("continueChat")))
            elif typ in ("不回", "silence"):
                _记不回(chat, bid)
            elif typ in ("续聊", "continue"):
                _记续聊(chat, bid)

    def _批线程():
        while not _stop_event.wait(2):
            try:
                now = time.time()
                基准静默, 基准最短, 基准最长, 过期秒 = _批参数()
                自适应 = bool(CFG.get("批自适应", True))
                for chat in list(批.keys()):
                    with 批锁:
                        b = 批.get(chat)
                        if b:
                            近期 = list(批近期.get(chat) or [])
                            上次发言 = float(批上次发言.get(chat) or 0)
                            退避 = int(批退避.get(chat) or 0)
                            连聊 = int(批连聊.get(chat) or 0)
                            上次消息 = float(批上次消息.get(chat) or 0)
                            抖动 = float(b.get("jitter") or 0.0)
                    if not b:
                        continue
                    闲 = now - b["末"]
                    长 = now - b["首"]
                    # 群静默超过 15 分钟：旧退避自动归零（即使这批还挂着）
                    if 退避 and 上次消息 and now - 上次消息 >= BACKOFF_IDLE_RESET_SEC:
                        with 批锁:
                            批退避[chat] = 0
                        退避 = 0
                        log("批退避归零（%s）：群静默超过 15 分钟" % chat)
                    if 连聊 and 上次发言 and (now - 上次发言) > COOLDOWN_RESET_SEC:
                        with 批锁:
                            批连聊[chat] = 0
                        连聊 = 0
                    节奏 = batch_pacing(
                        b["rows"], now, 基准最短, 基准静默, 基准最长,
                        recent=近期, idle=闲, last_spoke_at=上次发言,
                        backoff_streak=退避, adaptive=自适应,
                        consecutive_replies=连聊, jitter=抖动)
                    if 节奏.get("backoff_reset"):
                        with 批锁:
                            批连聊[chat] = 0
                            if 退避:
                                批退避[chat] = 0
                        if 退避:
                            log("批反馈（%s）：本批有人点名 → [不回] 退避归零" % chat)
                    最短秒 = float(节奏["min"])
                    静默秒 = float(节奏["silence"])
                    最长秒 = float(节奏["max"])
                    # 够「最短攒够」且安静下来，或者已经等太久，才打包
                    if not ((长 >= 最短秒 and 闲 >= 静默秒) or 长 >= 最长秒):
                        continue                  # 还在攒，接着等
                    if 闲 > 过期秒:
                        with 批锁:
                            expired_b = 批.pop(chat, None)
                        if expired_b and expired_b.get("rows"):
                            _上报群友样本(chat, expired_b.get("id") or "", expired_b["rows"])
                        log("批量过期（%.0f 秒没人说话）丢掉：%s" % (闲, chat))
                        continue
                    if not 频率允许(chat):
                        continue                  # 频率闸没过，接着攒
                    with 批锁:
                        b = 批.pop(chat, None)
                    if not b or not b["rows"]:
                        continue
                    rows = b["rows"][-20:]
                    # AI 乒乓防线：只拦与标记 AI 号（或单一未知号 1v1）的无真人插话连续互飙；
                    # 就算对方 @ 我也不解冻，但主人或任意真人插一句立刻解冻，不回放积压废话。
                    _pp_accounts = CFG.get("AI乒乓账号") or frozenset()
                    _pp_limit = int(CFG.get("AI乒乓上限", AI_PINGPONG_LIMIT))
                    _pp_cool = float(CFG.get("AI乒乓冷却秒", AI_PINGPONG_COOL_SEC))
                    with 批锁:
                        _pp_prev = 批乒乓态.get(chat)
                    pp_blocked, pp_reason, pp_rem, pp_next, pp_tag = check_pingpong_gate(
                        _pp_prev, rows, now,
                        ai_accounts=_pp_accounts,
                        is_master_fn=is_master,
                        ai_limit=_pp_limit,
                        solo_limit=SOLO_PINGPONG_LIMIT,
                        cool_sec=_pp_cool,
                        require_human_at_release=True)
                    with 批锁:
                        批乒乓态[chat] = pp_next
                    if pp_reason in ("expired", "master_release", "human_release", "other_release"):
                        _rel_map = {
                            "expired": "停火冷却已满",
                            "master_release": "主人发言解冻",
                            "human_release": "真人插话解冻",
                            "other_release": "其他群友插话解冻",
                        }
                        log("AI 乒乓停火解除（%s）：%s" % (chat, _rel_map.get(pp_reason, pp_reason)))
                    if pp_blocked:
                        _上报群友样本(chat, b.get("id") or "", rows)
                        _kind_txt = "标记 AI 号" if pp_reason == "ai_list" else "单一账号 1v1"
                        log("AI 乒乓停火（%s）：拦截与%s的连续互聊（剩余冷却 %.0f 秒；真人/主人说话即解冻）" % (
                            chat, _kind_txt, pp_rem))
                        continue
                    批点名本批 = any(bool(r.get("at")) for r in rows)
                    batchId = "b-" + hashlib.md5(
                        ("%s|%.3f|%.3f" % (chat, b["首"], now)).encode("utf-8")
                    ).hexdigest()[:12]
                    with 批锁:
                        批乒乓标签[batchId] = pp_tag
                        if len(批乒乓标签) > 500:
                            for _old_bid in list(批乒乓标签.keys())[:-250]:
                                批乒乓标签.pop(_old_bid, None)
                        if 批点名本批:
                            批点名.add(batchId)
                            if len(批点名) > 500:
                                批点名.clear()
                                批点名.add(batchId)
                    # 每批都打：命中档位、退避状态、生效的最短/静默/最长秒数
                    log("批量节奏（%s）：%s" % (chat, pacing_summary(节奏)))
                    # 出池前统一再捞一次入批时未就绪或只有缩略图的普通图片（放在 plan_packages / batch_text 之前）。
                    for _pr in rows:
                        _up = _pr.get("缩略待升级")
                        if not (isinstance(_up, dict) and _up.get("msg") and _up.get("username")):
                            continue
                        try:
                            _p_hd = _保存图片(_up["msg"], _up["username"], wait_retry=False)
                        except Exception:
                            _p_hd = None
                        if not _p_hd:
                            continue
                        _old_t = str(_up.get("thumb") or "")
                        _is_thumb = "_thumb" in os.path.basename(_p_hd)
                        if not _old_t:
                            _cur_imgs = list(_pr.get("图") or [])
                            if _p_hd not in _cur_imgs:
                                _cur_imgs.insert(0, _p_hd)
                            _pr["图"] = _cur_imgs
                            if not _pr.get("图型"):
                                _pr["图型"] = str(_up.get("kind") or "图片")
                            if CFG.get("静态梗图可偷", True) and is_static_meme_candidate(_p_hd):
                                ref = _表情引用条目(_p_hd, _up["msg"].get("content") or "", kind="image")
                                if ref:
                                    _refs = list(_pr.get("表情引用") or [])
                                    if not any(isinstance(_x, dict) and _x.get("handle") == ref["handle"] for _x in _refs):
                                        _refs.append(ref)
                                    _pr["表情引用"] = _refs
                                    _pr["文"] = append_sticker_ref(_pr.get("文") or "", ref["handle"])
                            if not _is_thumb:
                                _pr.pop("缩略待升级", None)
                                log("图片出池前补捞成功：%s" % os.path.basename(_p_hd))
                            else:
                                log("图片出池前补捞到缩略图：%s" % os.path.basename(_p_hd))
                        elif not _is_thumb:
                            _pr["图"] = [(_p_hd if _x == _old_t else _x) for _x in (_pr.get("图") or [])]
                            for _ref in (_pr.get("表情引用") or []):
                                if isinstance(_ref, dict) and _ref.get("path") == _old_t:
                                    _ref["path"] = _p_hd
                            _pr.pop("缩略待升级", None)
                            log("图片出池前已升级为高清图：%s" % os.path.basename(_p_hd))
                    pkgs = plan_packages(rows, is_master)
                    if not pkgs:
                        continue
                    mixed = len(pkgs) > 1 or (pkgs[0]["owner"] and len(pkgs[0]["rows"]) < len(rows))
                    ok_all = True
                    for i, pk in enumerate(pkgs):
                        if i > 0 and not ok_all:
                            log("主人包没送进去，外人那包也不发：%s" % chat)
                            break
                        pkg_rows = pk["rows"]
                        _hint = hint_for(pk, mixed, self_nick=_本机账号信息()[0])
                        if pp_tag.get("wrapup") and not pk.get("owner"):
                            _wrap_tip = "（已和群里 AI/同一人连续互聊多轮：觉得该收了就自然收尾或回 [不回]；正吵在兴头上还想接话，就在回复末尾附 [继续聊]（系统会自动剥离不发出），本轮不熄火。）"
                            _hint = (_hint + " " + _wrap_tip).strip() if _hint else _wrap_tip
                        正文 = batch_text(chat, pkg_rows, _hint)
                        最后 = pkg_rows[-1]
                        batch_senders = []
                        _seen_sid = set()
                        for _pr in pkg_rows:
                            _sid = str(_pr.get("sid") or "").strip()
                            _snm = str(_pr.get("谁") or "").strip()
                            if _sid and _snm and _sid not in _seen_sid:
                                _seen_sid.add(_sid)
                                batch_senders.append({"wxid": _sid, "name": _snm})
                        _图型列表 = [str(_pr.get("图型") or "").strip() for _pr in pkg_rows if _pr.get("图")]
                        _批图型 = "图片"
                        for _优先 in ("文档扫描页", "视频画面拼图", "视频号封面", "视频封面", "表情包"):
                            if any(_优先 in _t for _t in _图型列表):
                                _批图型 = _优先
                                break
                        _批表情引用 = []
                        for _pr in pkg_rows:
                            for _ref in (_pr.get("表情引用") or []):
                                if isinstance(_ref, dict) and _ref.get("handle") \
                                        and _ref.get("path") \
                                        and not any(_x.get("handle") == _ref["handle"]
                                                    for _x in _批表情引用):
                                    _批表情引用.append(_ref)
                        _包图片 = image_paths_for(pkg_rows)
                        r = http_json("/dsh-wechat-bridge/receive", {
                            "text": 正文,
                            "chat": chat,
                            "chatId": b.get("id") or "",
                            "chatType": "group",
                            "sender": 最后["谁"],
                            "senderId": 最后["sid"],
                            "batchSenders": batch_senders,
                            "atMe": pk["at_me"],
                            "selfNick": _本机账号信息()[0],
                            "startupGapContext": _gap_context_for_receive(
                                b.get("id") or "", chat, True, True),
                            # 2026-11-30：宿主用这个 id 把「[不回] / 实际发言」反馈回来，
                            # 桥接按批累计退避；老宿主不认识就忽略，不影响收发。
                            "batchId": batchId,
                            # 图跟发图的人走：主人包只带主人发的图，外人包只带外人发的
                            "图片": _包图片,
                            "图片类型": _批图型,
                            # 宿主凭这里的 handle/path 建立「本聊天可复发表情包」表；
                            # 正文里也带了 [表情包#xxxxxxxx] 供模型直接引用。
                            "表情引用": _批表情引用,
                        }, timeout=60 if _包图片 else 20)
                        ok_all = ok_all and bool(r.get("ok"))
                        if not ok_all:
                            log("⚠ 批量没送进去：%s ｜ %s" % (r.get("说"), chat))
                        elif i == 0:
                            log("批量转发（%d 条 / 跨 %.0f 秒）：%s" % (len(pkg_rows), b["末"] - b["首"], chat))
                        else:
                            log("外人点名：补一包（%d 条）：%s" % (len(pkg_rows), chat))
                    if mixed:
                        _sent_row_ids = set()
                        for _pk in pkgs:
                            for _sr in (_pk.get("rows") or []):
                                _sent_row_ids.add(id(_sr))
                        _skipped_rows = [r for r in rows if id(r) not in _sent_row_ids]
                        if _skipped_rows:
                            _上报群友样本(chat, b.get("id") or "", _skipped_rows)
                        log("混合批：主人 %d 行进 DSH，外人 %d 行只记日记（%s）" % (
                            len(pkgs[0]["rows"]), len(rows) - len(pkgs[0]["rows"]), chat))
            except Exception:
                log("批处理出错：", traceback.format_exc(limit=2))

    def on_message(msg, listener, _重投=False):
        try:
            username = msg.get("username") or ""
            if not username:
                return
            mtype = msg.get("type") or ""
            raw = msg.get("content") or ""
            图片待下 = ""
            图片类型 = ""
            引用图路径 = ""
            引用图类型 = ""
            附图列表 = []
            at_me_事件 = False
            _pat_from_id = ""
            _pat_from_name = ""
            语音待转写 = False
            语音meta = None
            视频待解析 = False
            视频meta = None
            视频文件待解析 = None
            文档待解析 = None
            文档引用上下文 = None
            if _重投:
                _a_list = msg.get("_attach_images")
                if isinstance(_a_list, (list, tuple)) and _a_list:
                    附图列表 = [str(x) for x in _a_list if x]
                    图片类型 = str(msg.get("_attach_image_type") or "图片")
                elif msg.get("_attach_image"):
                    引用图路径 = str(msg.get("_attach_image") or "")
                    图片类型 = str(msg.get("_attach_image_type") or "图片")

            # 撤回 / 拍一拍系统事件先于普通类型解析：命中后直接用自然文案。
            # 语音转写的重投消息不再走系统解析，避免正文里恰好带「拍了拍」被误判。
            系统事件 = None
            _mt_low = str(mtype or "").strip().lower()
            _raw_str = str(raw or "")
            _raw_low = _raw_str.lower()
            _像系统消息 = (
                "<sysmsg" in _raw_low
                or "<revokemsg" in _raw_low
                or bool(re.search(r"<patinfo\b|<pat(?:\s|>)", _raw_low))
                or _mt_low in ("系统", "系统消息", "10000", "10002", "revokemsg", "pat")
                or (_mt_low == "文本"
                    and bool(re.search(r"<(?:msg|appmsg|sysmsg)\b", _raw_str, re.I)))
            )
            if raw and not _重投 and _像系统消息:
                try:
                    with _cache_lock:
                        系统事件 = parse_system_event(
                            raw, mtype, recent_cache=recent_cache, self_names=当前本机自称(),
                            name_resolver=拍一拍查名(username), self_wxids=本机wxids())
                except Exception as exc:
                    log("系统事件解析失败（当普通消息）：", repr(exc))
                    系统事件 = None

            if 系统事件:
                content = str(系统事件.get("text") or "")
                if 系统事件.get("kind") == "pat":
                    at_me_事件 = bool(系统事件.get("at_me"))
                    _pat_from_id = str(系统事件.get("from_wxid") or "").strip()
                    _pat_from_name = str(系统事件.get("from_name") or "").strip()
            elif mtype == "图片":
                content = "（发来一张图片）"
                图片类型 = "图片"
                图片待下 = "图片"
            elif mtype == "动画表情":
                content = "（发来一个表情包）"
                图片类型 = "表情包"
                图片待下 = "表情包"
            elif mtype == "语音":
                语音meta = parse_voice_meta(raw)
                content = 语音meta["fallback_text"]
                # 先走完去重/屏蔽/启动时间这些过滤，再在后台下载+转写；
                # 主循环一秒都不等，且不会给自己发的/屏蔽的语音白跑转写。
                语音待转写 = not _重投 and bool(CFG.get("语音转文字", False))
            elif mtype == "视频":
                视频meta = parse_video_meta(raw)
                content = 视频meta["fallback_text"]
                # 同语音：先过屏蔽/黑名单/去重，再交后台线程抽帧拼图 + 本机听写
                视频待解析 = not _重投
            elif mtype in ("文本", "文件/链接/卡片"):
                content = clean_text(raw)
                if mtype == "文本":
                    # 用户直接发的 b23.tv 短链也先展开，模型才认得完整视频地址。
                    content = 展开B站短链(content)
                if mtype == "文件/链接/卡片":
                    # AppMsg 卡片（链接/公众号/B站/视频号/小程序/聊天记录/文件）转人话；
                    # type=57（引用）仍走原来的「引用正文」分支，不在这里抢。
                    卡片 = parse_appmsg_xml(raw)
                    引用, 引用指纹 = 引用正文(raw)
                    if 卡片 and 卡片.get("kind") != "quote":
                        content = format_card_content(卡片)
                        content = 展开B站短链(content)
                        if not _重投 and is_video_file_card(卡片):
                            视频文件待解析 = 卡片
                        elif not _重投 and is_readable_doc_card(卡片):
                            文档待解析 = 卡片
                        if 卡片.get("cover_url") and 卡片.get("kind") in ("finder", "link", "miniprogram"):
                            try:
                                _is_finder = 卡片.get("kind") == "finder"
                                _fdir = os.path.join(INBOUND_DIR, "finder" if _is_finder else "card_cover")
                                _fimg = download_media_thumb(卡片.get("cover_url"), _fdir)
                                if _fimg:
                                    引用图路径 = _fimg
                                    图片类型 = "视频号封面" if _is_finder else "卡片封面"
                                    log("%s落盘：%s" % (图片类型, os.path.basename(_fimg)))
                            except Exception as _fe:
                                log("卡片封面下载跳过：", repr(_fe))
                        if 引用 is not None:
                            if 引用 in ("引用了一张图片", "引用了一个表情包"):
                                引用图路径 = 找引用图(引用指纹, chat=username)
                                引用图类型 = (
                                    "表情包" if 引用 == "引用了一个表情包" else "图片")
                                content = f"（{引用}）{content}"
                            else:
                                content = f"（引用：{引用}）{content}".strip()
                    else:
                        mt = re.search(r"<title>(.*?)</title>", raw, re.S)
                        body = clean_text(html.unescape(mt.group(1))) if mt else ""
                        body = 展开B站短链(body)
                        if not _重投:
                            _ref_doc = _提取引用文档(raw)
                            if _ref_doc:
                                文档待解析 = _ref_doc["card"]
                                文档引用上下文 = {
                                    "body": body,
                                    "svrid": _ref_doc.get("svrid") or "",
                                    "quote_label": 引用 or "",
                                }
                        if 引用 is not None:
                            if 引用 in ("引用了一张图片", "引用了一个表情包"):
                                引用图路径 = 找引用图(引用指纹, chat=username)
                                引用图类型 = (
                                    "表情包" if 引用 == "引用了一个表情包" else "图片")
                                content = f"（{引用}）{body}"
                            else:
                                content = (f"（引用：{引用}）{body}" if 引用 else body).strip()
                        else:
                            content = body
            else:
                return
            if str(username).endswith("@chatroom"):
                名片按需(username, content)
                content = translate_at_names(content, 群名片映射(username))
            if not content or content.startswith("<"):
                return
            sender = msg.get("sender_username") or ""
            if _pat_from_id:
                # 微信 4.2 的拍一拍是 appmsg，sender_username 为空；
                # 用 patinfo 的 fromusername 回填，宿主才能认人 / 判主人。
                sender = _pat_from_id
            if _pat_from_id and _pat_from_id in 本机wxids():
                # 本机自己拍别人：别把自己的动作当成入站触发自言自语
                return
            if me and sender == me:
                # 自己发的：绝大多数是主人在电脑/手机上打字，不该回环。
                # 例外是「文件传输助手」—— 那是他给自己留的入口，可以当对话窗用；
                # 但我们自己刚发出去的那几条要跳过，否则会自问自答。
                if str(username) != "filehelper":
                    return
                now = time.time()
                # 兜底：刚往外发完的这十几秒，文件传输助手里冒出来的都不当输入
                if now - STATE["last_send"] < 12:
                    return
                if any(content == t and now - ts < 120 for (t, ts) in recently_sent):
                    return
            create_time = float(msg.get("create_time") or 0)
            if create_time and create_time < START_TS - SKIP_OLDER:
                return              # 启动之前的旧消息

            chat = display_name(username) or username
            if ONLY_CHATS and chat not in ONLY_CHATS:
                return

            # 2026-11-29：去重键要带消息自己的 local_id —— 以前只有
            # 发送人+秒级 create_time+正文，同一秒里连发两条一样的话，第二条会被当成
            # 重复吞掉（21:16 主人连发 5 个「1」，只进来 3 条）。
            消息id = msg.get("local_id")
            if 消息id is None:
                消息id = msg.get("sort_seq")
            key = "%s|%s|%s|%s|%s" % (username, sender, create_time, 消息id, (raw or content)[:60])
            if not _重投:
                with _cache_lock:
                    if key in seen:
                        return
                    if len(seen_order) >= 2000:
                        old_k = seen_order.popleft()
                        seen.discard(old_k)
                    seen.add(key)
                    seen_order.append(key)

            # 有效去重后推进内存游标，按 10 秒节流落盘（main finally 再强制 flush 一次）
            _update_cursor(username, display_name(username) or username, create_time)

            nickname = ""
            try:
                nickname = db.get_nickname(sender) or ""
            except Exception:
                pass
            # 拍一拍统一与普通消息保持「个人昵称/备注优先」，仅在 db_name 无效时再用拍一拍
            # 显示名（微信 title / 群名片）兜底，避免群名片与个人昵称来回覆盖误触改名检测。
            if _pat_from_id or _pat_from_name:
                nickname = resolve_pat_sender_name(
                    nickname, _pat_from_name, _pat_from_id or sender)
            is_group = str(username).endswith("@chatroom")

            # 统一屏蔽规则判定：block = 彻底不读不记；diary_only = 只写日记不进上下文不叫醒
            _block_action = check_block_action(
                chat, username, nickname, sender, is_group=is_group)
            if _block_action == "block":
                return

            # 最近消息缓存：撤回事件靠它还原原话（只收纯文本，不缓存图片/卡片壳）
            if not 系统事件 and not _重投 and mtype == "文本" and content:
                try:
                    _缓存参数 = dict(
                        ts=create_time or time.time(),
                        msg_svr_id=(msg.get("msg_svr_id") or msg.get("newmsgid")
                                    or msg.get("server_id")),
                        local_id=msg.get("local_id"),
                        msg_id=msg.get("msg_id") or msg.get("sort_seq"),
                    )
                    # Listener 的 msg 字典只有 local_id/sort_seq；撤回 XML 用
                    # newmsgid（server_id）找原话，缺它时补一次只读库查询。
                    if not _缓存参数.get("msg_svr_id") and msg.get("local_id"):
                        try:
                            _原行 = db.get_message_row(
                                username, int(msg.get("local_id")),
                                shard=msg.get("shard"))
                            if _原行:
                                _缓存参数["msg_svr_id"] = _原行.get("server_id")
                        except Exception:
                            pass
                    with _cache_lock:
                        for _会话键 in {str(username), str(chat)}:
                            if _会话键:
                                recent_cache.add(_会话键, nickname or sender, content,
                                                 **_缓存参数)
                except Exception as exc:
                    log("最近消息缓存写入失败（不影响收取）：", repr(exc))

            # 只记不接（支持整群/全局人/指定群人）：日记照写，但不转写、不入批、不进上下文、不叫醒
            if _block_action == "diary_only":
                if CFG["日记"]:
                    diary_append(chat, create_time, nickname or "某人", content)
                log("屏蔽规则(只记不接)：%s ｜ %s ｜ %s" % (chat, nickname or sender, (content or "（图）")[:40]))
                return

            # 语音转写：放后台线程，失败用 [语音 X秒] 兜底；转完用 _重投 再走一遍
            # 后面的日记 / 批 / 上下文 / 入站逻辑（此时已过屏蔽、黑名单、去重）。
            if 语音待转写:
                threading.Thread(
                    target=_语音转写线程,
                    args=(msg, listener, 语音meta or parse_voice_meta(raw)),
                    daemon=True,
                ).start()
                return

            if 视频待解析:
                threading.Thread(
                    target=_视频解析线程,
                    args=(msg, listener, 视频meta or parse_video_meta(raw)),
                    daemon=True,
                ).start()
                return

            if 视频文件待解析:
                threading.Thread(
                    target=_视频文件解析线程,
                    args=(msg, listener, 视频文件待解析),
                    daemon=True,
                ).start()
                return

            if 文档待解析:
                threading.Thread(
                    target=_文档解析线程,
                    args=(msg, listener, 文档待解析, 文档引用上下文),
                    daemon=True,
                ).start()
                return

            # 主人发的纯换房指令（/新会话 /换房）：在群聊里跳过群日记、批量攒窗、频率闸与上下文拼接，直接秒送宿主
            是主人换房令 = (
                is_group
                and (not 图片待下)
                and is_master(sender, nickname)
                and (is_master_rotate_command(content) or is_master_persona_command(content))
            )

            # 群聊记日记 —— 不管点没点名都记，这是「群里的记忆」
            if is_group and CFG["日记"] and not 是主人换房令:
                _diary_line = (
                    re.sub(r"\s+", " ", content)[:350].rstrip() + "…"
                    if (content.startswith("[文档 ") and len(content) > 350)
                    else content
                )
                diary_append(chat, create_time, nickname or "某人", _diary_line)

            # 群里：点名 / 主人说话 / 活跃群 才进 DSH（不然每个群都在刷屏）
            at_me = at_me_事件
            self_nick, account_names = _本机账号信息()
            account_at_me = bool(
                (系统事件 and 系统事件.get("kind") == "pat" and at_me_事件)
                or detect_account_mention(content, account_names)
                or detect_account_mention(raw, account_names)
            )
            if account_at_me and not 是主人换房令:
                at_me = True
            if is_group and not 是主人换房令:
                # 拍一拍以解析结果为准；自己拍别人时正文可能出现自称，不能再按别名二次命中
                if not (系统事件 and 系统事件.get("kind") == "pat"):
                    _chat_aliases = resolve_chat_mention_aliases(
                        ALIASES,
                        CFG.get("人设点名映射"),
                        chat=chat,
                        chat_id=username,
                        is_master_sender=is_master(sender, nickname),
                    )
                    at_me = at_me or any(a in raw for a in _chat_aliases)
                # 批量群：先攒着，等这段说完再一次交给它（见 _批线程）
                if chat in (CFG.get("批量群") or []):
                    _入批(chat, username, nickname or "群友", sender, content, at_me,
                          create_time, 图片待下, msg, raw, 引用图路径, 图片类型,
                          引用图类型, 额外图列表=附图列表, account_at=account_at_me)
                    return
                # 不再要求「点名 / 主人 / 活跃群」才进来：群里任何消息都进，
                # 由模型自己决定插不插话。下面频率闸兜着，不会每条都回。
                # 所有人（含主人、点名）一律吃频率闸。
                if not 频率允许(chat):
                    _上报群友样本(chat, username, [{"sid": sender, "谁": nickname or "", "文": content}])
                    return
                # 过期不接：读库常有一分钟以上的延迟，等读到的时候话题早翻页了。
                # 这种宁可沉默，也别把一分钟前的话再发一遍。
                if create_time:
                    龄 = time.time() - create_time
                    if 龄 > CFG.get("群过期秒", 90):
                        _上报群友样本(chat, username, [{"sid": sender, "谁": nickname or "", "文": content}])
                        log("群消息过期（%.0f 秒前的），不回：%s" % (龄, chat))
                        return
                prefix = group_context(username, chat, CFG["群上下文条数"])
                if at_me and account_at_me and self_nick:
                    hint = (
                        "（有人点你名了：对方直接 @了／拍了拍当前微信号「%s」，"
                        "是在叫此刻值班的你，必须回，别当成在喊别人。）" % self_nick
                    )
                elif at_me:
                    hint = "（这条点名了你，必须回。）"
                else:
                    hint = "（没点你名：想插话就自然接话，短说或连发几句都行，别写长篇大论；不想接就只回 [不回]。）"
                content = (prefix or "") + hint + content

            # 图片 / 表情包：统一落盘传路径交给宿主（vision.js + DSH 账号通道）看图
            图片路径 = []
            表情引用 = []
            if 图片待下:
                p = _保存表情包(raw, msg, username) if 图片待下 == "表情包" else _保存图片(msg, username)
                if p:
                    图片路径 = [p]
                    if 图片待下 == "表情包":
                        ref = _表情引用条目(p, raw, kind="sticker")
                        if ref:
                            表情引用.append(ref)
                            content = append_sticker_ref(content, ref["handle"])
                    elif 图片待下 == "图片" and CFG.get("静态梗图可偷", True) and is_static_meme_candidate(p):
                        ref = _表情引用条目(p, raw, kind="image")
                        if ref:
                            表情引用.append(ref)
                            content = append_sticker_ref(content, ref["handle"])
            # 引用的那张图或文档渲染图如果本地还留着，一起交给宿主去看图（不用重新下载）
            for _ap in 附图列表:
                if _ap and _ap not in 图片路径:
                    图片路径.append(_ap)
            if 引用图路径:
                if not 图片类型:
                    图片类型 = 引用图类型 or "图片"
                if 引用图路径 not in 图片路径:
                    图片路径.append(引用图路径)
                if (引用图类型 or "图片") == "表情包":
                    ref = _表情引用条目(引用图路径)
                    if ref and not any(x.get("handle") == ref["handle"] for x in 表情引用):
                        表情引用.append(ref)
                        content = append_sticker_ref(content, ref["handle"])

            LAST_CHAT["chat"] = chat
            LAST_CHAT["ts"] = time.time()
            r = http_json("/dsh-wechat-bridge/receive", {
                "text": content,
                "chat": chat,
                # 会话的底层 id（好友 wxid / xxx@chatroom）：绑定和屏蔽填这个名字也认，
                # 改备注、同名都不怕对不上
                "chatId": username,
                "chatType": "group" if is_group else "private",
                "sender": nickname or ("群里的人" if is_group else "对方"),
                "senderId": sender,
                "atMe": True if not is_group else at_me,
                "selfNick": _本机账号信息()[0],
                "startupGapContext": _gap_context_for_receive(
                    username, chat, is_group, chat in (CFG.get("批量群") or [])),
                "图片": 图片路径,
                "图片类型": 图片类型,
                # 表情包短引用元数据：宿主据此建立「本聊天可复发表情包」表，
                # 并校验 path 必须在 stickers 目录内（防模型拿短号越权读文件）。
                "表情引用": 表情引用,
            }, timeout=60 if 图片路径 else 20)
            if r.get("ok"):
                log("→ DSH（at=%s，图=%d）：%s ｜ %s ｜ raw=%s" % (
                    at_me, len(图片路径), chat, content[:40], raw[:80]))
            else:
                log("⚠ DSH 没收下：%s ｜ %s" % (r.get("说"), content[:40]))
        except Exception:
            log("处理消息出错：", traceback.format_exc(limit=2))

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
            try:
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

                def _run_once():
                    # 锁外预检：全齐或正在全屏/打字时不占 send_lock，免得阻塞独立子窗纯后台发送
                    pre_plan = plan_missing_popouts(
                        targets, enum_popout_windows(log), blocked_fn=_子窗目标是否屏蔽
                    )
                    if not pre_plan["missing"]:
                        return {
                            "ok": True, "skipped": True, "opened": [],
                            "already": pre_plan["already"], "failed": [], "defer": False,
                        }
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
                    if CFG.get("用户活跃避让", True):
                        _w, ok_idle = _等用户停手(max_wait_sec=10.0)
                        if not ok_idle:
                            return {
                                "ok": False, "defer": True, "defer_kind": "typing",
                                "说": "主人正在打字/操作电脑，延后自动弹出子窗",
                            }

                    try:
                        with _send_lock_ctx(1.0), _自发尝试() as _尝试:
                            gui = get_gui()
                            uia = _取引擎()
                            res = ensure_popout_windows(
                                targets,
                                cfg=CFG,
                                gui=gui,
                                uia=uia,
                                log=log,
                                check_idle=True,
                                idle_max_wait_sec=0.0,
                                park=bool(CFG.get("副屏常驻", True)),
                                blocked_fn=_子窗目标是否屏蔽,
                                sleep=_自动弹子窗停止.wait,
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
                final_ok = not bool(res.get("give_up"))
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
                cur_main_pid, cur_pids = _取微信身份()
                _自动弹子窗守卫.finish(
                    main_pid=cur_main_pid or main_pid,
                    pids=cur_pids or pids,
                    succeeded=final_ok,
                )

        threading.Thread(target=_worker, daemon=True).start()

    def _上报群友样本(chat, chat_id, rows):
        """旁路补采：把因混合批拆包/过期/频控/乒乓跳过而未送进 /receive 的真人发言静默喂给 L3 人物卡。"""
        if not rows or CFG.get("外人人物卡", True) is False:
            return
        _ai_set = CFG.get("AI乒乓账号") or frozenset()
        items = []
        for r in rows:
            if not isinstance(r, dict):
                continue
            sid = str(r.get("sid") or r.get("senderId") or "").strip()
            snm = str(r.get("谁") or r.get("sender") or "").strip()
            txt = str(r.get("文") or r.get("text") or "").strip()
            if not txt or (not sid and not snm):
                continue
            if is_master(sid, snm):
                continue
            if (sid and sid.lower() in _ai_set) or (snm and snm.lower() in _ai_set):
                continue
            items.append({"wxid": sid, "name": snm, "text": txt[:200]})
        if not items:
            return

        def _worker():
            with _http_bg_sem:
                try:
                    http_json("/dsh-wechat-bridge/profile-samples", {
                        "chat": chat,
                        "chatId": chat_id,
                        "items": items[:30],
                    }, timeout=4)
                except Exception:
                    pass

        threading.Thread(target=_worker, daemon=True).start()
        return True

    _上次在线pids = {"pids": frozenset(wechat_pids(force=True) or []), "saw_empty": False}

    def _探活微信状态():
        """检查微信进程是否存在且只读数据库可读；返回 (online, need_reconnect)。"""
        try:
            cur_pids = frozenset(wechat_pids(force=True) or [])
            if not cur_pids:
                _上次在线pids["saw_empty"] = True
                return False, False
            if _上次在线pids["saw_empty"] or (
                _上次在线pids["pids"] and not (_上次在线pids["pids"] & cur_pids)
            ):
                _上次在线pids["saw_empty"] = True
                return False, True
            db.get_self_info()
            _上次在线pids["pids"] = cur_pids
            return True, False
        except Exception:
            return False, True

    def _重建数据库连接():
        nonlocal db, listener, me
        try:
            new_db = WeChatDB()
        except Exception as _dbe:
            log("⚠ 微信库重连未成功：", repr(_dbe))
            return False
        try:
            listener.stop()
        except Exception:
            pass
        db = new_db
        me = getattr(db, "wxid", "")
        gui_box["gui"] = None
        _上次在线pids["pids"] = frozenset(wechat_pids(force=True) or [])
        _上次在线pids["saw_empty"] = False
        with 媒体下载锁:
            媒体["下载器"] = None
        with _cache_lock:
            name_cache.clear()
            _别名缓存.clear()
            _自称缓存["cfg_ts"] = None
        new_listener = Listener(db, interval=0.4)
        new_listener.add_all(on_message)
        new_listener.start()
        listener = new_listener
        log("✅ 微信数据库与监听已重连（wxid=%s）" % (me or "?"))
        return True

    def _运维线程():
        """每 30 秒心跳 & 微信在线探活；异常弹一次通知；启动 5 分钟后每 6 小时清理旧文件。"""
        next_cleanup = time.time() + 300.0
        _offline_streak = 0
        while not _stop_event.is_set():
            try:
                _wx_ok, _need_reconn = _探活微信状态()
                health.set_wechat_online(_wx_ok)
                if not _wx_ok:
                    _offline_streak += 1
                    _restart_detected = bool(_need_reconn and _上次在线pids["saw_empty"])
                    if _need_reconn and (_offline_streak >= 2 or _restart_detected):
                        if _重建数据库连接():
                            health.set_wechat_online(True)
                            _offline_streak = 0
                else:
                    _offline_streak = 0
            except Exception:
                pass
            # 心跳失败静默：老宿主没这个路由也正常，不能因此刷日志/掉线
            try:
                hb_payload = health.snapshot()
                try:
                    _mw = find_main_window(None)
                    if _mw:
                        import win32gui as _wg
                        if not _wg.IsIconic(_mw):
                            _l, _t, _r, _b = _wg.GetWindowRect(_mw)
                            if (_r - _l) >= 320 and (_b - _t) >= 240:
                                hb_payload["main_window_rect"] = {
                                    "左": int(_l), "上": int(_t),
                                    "宽": int(_r - _l), "高": int(_b - _t),
                                }
                except Exception:
                    pass
                hb_resp = http_json("/dsh-wechat-bridge/heartbeat", hb_payload)
                for _cmd in extract_heartbeat_commands(hb_resp):
                    _act = _cmd.get("action")
                    if _act == "repark_popouts":
                        try:
                            park_popout_windows(CFG, log)
                            log("已执行宿主指令：重新泊车所有独立子窗到副屏")
                        except Exception as _pe:
                            log("执行重新泊车副屏指令失败：", repr(_pe))
                    elif _act == "ensure_popouts":
                        try:
                            if _触发自动弹子窗(reason="manual", manual=True):
                                log("已接收宿主指令：后台弹出缺失独立子窗并泊进副屏")
                            else:
                                log("跳过宿主指令 ensure_popouts（已在执行或已关闭独立子窗）")
                        except Exception as _pe:
                            log("执行弹出缺失子窗指令失败：", repr(_pe))
            except Exception:
                pass

            # 微信主进程重启检测：仅在主进程 PID 变更（微信真重启）时自动补弹子窗；
            # 平时主人手动关子窗时 PID 没变，绝不强行重开。
            try:
                _触发自动弹子窗(reason="wechat_restart", manual=False, delay_sec=3.0)
            except Exception:
                pass

            try:
                if health.should_notify_anomaly(
                        enabled=bool(CFG.get("异常桌面通知", True))):
                    快照 = health.snapshot()
                    原因 = []
                    if not 快照.get("wechat_online"):
                        原因.append("微信离线 %d 秒" % int(快照.get("wechat_offline_sec") or 0))
                    if not 快照.get("uia_healthy"):
                        原因.append("UIA 异常 %d 秒" % int(快照.get("uia_broken_sec") or 0))
                    文案 = "；".join(原因) or "微信桥状态异常，请检查日志"
                    if notify_windows("微信桥异常提醒", 文案):
                        log("已弹异常桌面通知：%s" % 文案)
            except Exception:
                log("异常通知检查失败（继续跑）：", traceback.format_exc(limit=2))

            if time.time() >= next_cleanup:
                try:
                    统计 = cleanup_old_files(
                        [INBOUND_DIR, WX_TMP_DIR],
                        max_age_days=CFG.get("自动清理天数", 7),
                        skip_prefixes=("ref_",),
                        skip_dirs=("stickers", "gif-stickers"),
                    )
                    _tmp_stat = cleanup_temp_files()
                    health.mark_cleanup(统计)
                    log("自动清理：扫描 %d｜删除 %d｜释放 %d KB｜临时清理 %d｜错误 %d" % (
                        int(统计.get("scanned") or 0), int(统计.get("deleted") or 0),
                        int(统计.get("freed_bytes") or 0) // 1024,
                        int(_tmp_stat.get("deleted") or 0),
                        int(统计.get("errors") or 0)))
                except Exception:
                    log("自动清理失败（继续跑）：", traceback.format_exc(limit=2))
                next_cleanup = time.time() + 6 * 3600.0

            if _stop_event.wait(30):
                break

    # 启动监听前先同步配置、表情库与引用图缓存，避免首轮消息按空默认配置放行。
    load_memes()
    _加载引用图缓存()
    refresh_config()
    # 启动游标水合后的停机期间补拉（同步执行并异常保护，绝不阻塞监听启动）
    try:
        catchup_on_startup()
    except Exception:
        log("停机补拉异常（不阻塞启动）：", traceback.format_exc(limit=2))

    listener = Listener(db, interval=0.4)
    listener.add_all(on_message)
    listener.start()
    log("监听已启动（0.4 秒一轮）")

    def _预热图片密钥():
        """启动后只读预热一次本地图片密钥缓存；没缓存静默跳过，绝不扫内存。"""
        try:
            dl = _取媒体下载器()
            with 媒体下载锁:
                ready = _加载已缓存图片密钥(db, dl)
            if ready:
                log("图片密钥本地缓存预热完成（只读缓存，未扫描微信内存）")
        except Exception:
            pass

    threading.Thread(target=_预热图片密钥, daemon=True).start()

    threading.Thread(target=outbox_loop, daemon=True).start()
    threading.Thread(target=_批线程, daemon=True).start()
    threading.Thread(target=_名片线程, daemon=True).start()
    threading.Thread(target=_uia_保活线程, daemon=True).start()
    threading.Thread(target=_运维线程, daemon=True).start()
    _规则数 = len(CFG.get("屏蔽规则") or [])
    log("配置：群上下文 %d 条｜日记 %s｜主人 %s｜屏蔽规则 %d 条（系统号 %s）" % (
        CFG["群上下文条数"], "开" if CFG["日记"] else "关",
        "/".join(CFG["主人"]) or "（没设）", _规则数,
        "开" if CFG.get("屏蔽系统号", True) else "关"))
    log("点名触发词：%s" % (
        "、".join(ALIASES) if ALIASES
        else "（空，仅认微信 @ 和当前微信昵称）"))
    log("批量群：%s｜最短 %d 秒｜安静 %d 秒｜最长 %d 秒｜过期 %d 秒｜自适应 %s" % (
        "、".join(CFG.get("批量群") or []) or "（无）",
        CFG["批最短秒"], CFG["批静默秒"], CFG["批最长秒"], CFG["批过期秒"],
        "开" if CFG.get("批自适应", True) else "关"))
    if CFG.get("批自适应", True):
        log("批量自适应：点名→静默 5 秒即发｜热聊 55 秒内最短 14 秒（连聊 2 轮自动降温）｜慢聊 22 秒｜±25% 拟人抖动｜刷屏→静默 12 秒/最长 150 秒｜[不回] 连续 2 批最短×1.5(≤90 秒)")
    else:
        log("批量自适应关：严格使用配置的 最短/静默/最长，不做点名快通道、热聊、刷屏与 [不回] 退避")
    log("窗口与防抢鼠标：独立子窗直发 %s｜启动自动弹子窗 %s｜副屏沉底常驻 %s｜用户活跃避让 %s" % (
        "开" if CFG.get("优先独立子窗", True) else "关",
        "开" if CFG.get("启动自动弹子窗", True) else "关",
        "开" if CFG.get("副屏常驻", True) else "关",
        "开" if CFG.get("用户活跃避让", True) else "关"))
    # 启动 6 秒后（待 UIA 预热完成）趁空闲把缺失的已绑定子窗自动弹出并泊进副屏
    _触发自动弹子窗(reason="startup", manual=False, delay_sec=6.0)
    log("运维：长轮询 %d 秒｜自动清理 %.0f 天｜异常通知 %s｜语音转文字 %s" % (
        int(CFG.get("长轮询秒", 20) or 0), float(CFG.get("自动清理天数", 7) or 0),
        "开" if CFG.get("异常桌面通知", True) else "关",
        "开" if CFG.get("语音转文字", False) else "关"))

    def config_loop():
        while not _stop_event.wait(30):
            refresh_config()

    threading.Thread(target=config_loop, daemon=True).start()

    st = http_json("/dsh-wechat-bridge/state")
    if st.get("ok"):
        try:
            HOST_VERSION = _parse_version_tuple(st.get("版本"), (1, 1, 0))
        except Exception:
            HOST_VERSION = (1, 1, 0)
        log("DSH 在线，绑定 %s 条｜宿主 v%s" % (
            len(st.get("绑定情况") or []), ".".join(str(x) for x in HOST_VERSION)))
    else:
        log("⚠ DSH 没应答：%s" % st.get("说"))

    def _on_stop_signal(signum, _frame):
        log("收到停止信号（%s），优雅退出" % signum)
        _stop_event.set()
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
        while not _stop_event.wait(30):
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
        _stop_event.set()
        _自动弹子窗停止.set()
        try:
            listener.stop()
        except Exception:
            pass
        try:
            flush_cursor(True)
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main() or 0)
