#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""DSH 微信桥本地数据库只读侧：寻址/解密/引用正文/游标补拉/媒体登记/旁路补采。"""

from collections import deque
import copy
import html
import json
import os
import re
import sys
import threading
import time
import traceback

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
    is_appmsg_type8_emoji, sticker_ref_id, append_sticker_ref, is_static_meme_candidate,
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
import wx_config
from wx_config import (
    ARGS, DSH, TOKEN, ONLY_CHATS, SEND_ENABLED, SKIP_OLDER, POLL_SEC,
    ALIASES, CLI_ALIASES, DEFAULT_ALIASES, DEFAULT_批量群,
    CFG, CFG_TS, INBOUND_DIR, WX_TMP_DIR, CURSOR_PATH, HOST_VERSION,
    make_rotating_handler, _get_logger, _parse_version_tuple, _回读同文,
    _读磁盘配置, _浮点, refresh_config, http_json, log,
    log_debug, log_info, log_warn, log_error, log_exc, log_event,
    new_trace_id, apply_log_policy,
    _归一, _清洗会话名, _控件字段, _遍历控件, _读当前会话标题, UIA_COMPAT,
)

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
_RE_REFER_DISPLAYNAME = re.compile(r"<displayname\b[^>]*>(.*?)</displayname\s*>", re.S | re.I)
_RE_REFER_CHATUSR = re.compile(r"<chatusr\b[^>]*>(.*?)</chatusr\s*>", re.S | re.I)
_RE_IMG_MD5 = re.compile(
    r'(?:md5\s*=\s*["\']([0-9a-fA-F]{32})["\']'
    r'|<emoticonmd5\b[^>]*>(?:<!\[CDATA\[)?\s*([0-9a-fA-F]{32})\s*(?:\]\]>)?</emoticonmd5\s*>)',
    re.I,
)
_RE_ATTACHID_MD5 = re.compile(
    r'<attachid\b[^>]*>(?:<!\[CDATA\[)?\s*(?:[^:<]*:)*([0-9a-fA-F]{32})\s*(?:\]\]>)?</attachid\s*>',
    re.I,
)
_RE_EMOJI_TAG = re.compile(r"<emoji(?:\s|>|/)", re.I)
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

    兼容传统 <img>/<emoji> 与 AppMsg type=8（<emoticonmd5>/<attachid>/<emojiinfo> PB field 1）。
    """
    s = _解引用转义(text)
    out = []
    for pattern in (_RE_IMG_MD5, _RE_ATTACHID_MD5):
        for m in pattern.finditer(s):
            key = next((g for g in m.groups() if g), "").lower()
            if key and key not in out:
                out.append(key)
    # 若仅含 <emojiinfo> Base64 Protobuf（无明文 <emoticonmd5>），从中补提 field 1 md5
    if "<emojiinfo" in s.lower():
        try:
            pb_md5 = str(parse_emoji_attrs(s).get("md5") or "").strip().lower()
            if pb_md5 and pb_md5 not in out:
                out.append(pb_md5)
        except Exception:
            pass
    for m in _RE_IMG_AES.finditer(s):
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
                    "content": _消息行字段(r, "content", ""),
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
                    "content": r.get("content", ""),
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
    if local_type == 49:
        # AppMsg type=8 表情包原消息：这里不做图片解密，交给入站侧按 type=8 XML
        # 走 _保存表情包（本地 md5 缓存 / cdnurl 下载），因此不当作「非图片」丢弃或告警。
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


# 当前本机账号身份快照（wxid + 昵称/备注/触发词），供模块级 引用正文 判断「引用你」。
_本机身份缓存 = {"wxid": "", "names": []}
_本机身份锁 = threading.RLock()
_listener_lock = threading.Lock()


def _记录本机身份(wxid="", names=None, replace=False, reset=False):
    """更新本机身份快照，供模块级引用解析判断被引用者是不是自己。

    默认只累加昵称/备注；传 ``replace=True`` 或 ``reset=True`` 时按本次
    传入值整体替换/重置快照，避免换号或重连后残留旧账号身份。
    """
    try:
        with _本机身份锁:
            cur = str(wxid or "").strip()
            full_replace = bool(replace or reset)
            if full_replace:
                _本机身份缓存["wxid"] = cur
            elif cur:
                _本机身份缓存["wxid"] = cur
            merged = []
            base_names = [] if full_replace else list(_本机身份缓存.get("names") or [])
            for name in base_names + list(names or []):
                s = str(name or "").strip()
                if s and s not in merged:
                    merged.append(s)
            _本机身份缓存["names"] = merged
    except Exception:
        pass


def _取引用字段(block, pattern):
    """从 <refermsg> 块里抽 displayname / chatusr（支持 CDATA 与 HTML 实体）。"""
    try:
        m = pattern.search(str(block or ""))
        if not m:
            return ""
        return clean_text(html.unescape(_解引用转义(_去CDATA(m.group(1)))))
    except Exception:
        return ""


def _引用指向本机(chatusr, displayname):
    """被引用消息的发送者是否就是当前本机账号。"""
    cs = str(chatusr or "").strip()
    dn = str(displayname or "").strip()
    with _本机身份锁:
        wxid = str(_本机身份缓存.get("wxid") or "").strip()
        names = [str(x or "").strip() for x in (_本机身份缓存.get("names") or []) if str(x or "").strip()]
    if wxid and cs and cs == wxid:
        return True
    if dn and dn in names:
        return True
    if cs and cs in names:
        return True
    return False


def 引用正文(raw):
    """把「引用消息」里被引用的那段翻成人话。

    返回 (文字, 引用键列表)：
    - 引用的是图片：文字「引用了一张图片」，md5/aeskey/svrid 用来去缓存或回查原图；
    - 引用的是表情包：「引用了一个表情包」，同样带全量引用键；
    - 引用的是视频（type=43 / videomsg / null:秒:0 占位）：给人类可读时长；
    - 引用的是文字：清洗后的原话；
    - 没有 refermsg：(None, [])。
    """
    blocks = _REFER_BLOCK.findall(str(raw or ""))
    if not blocks:
        return None, []
    # 与 _提取引用文档 统一：嵌套 <refermsg> 时固定取第一个（最外层）引用块。
    block = blocks[0]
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
        if (_RE_EMOJI_TAG.search(code_low)
                or is_appmsg_type8_emoji(code)
                or "<emoticonmd5" in code_low):
            return "引用了一个表情包", _补引用svrid(图指纹列表(code), block, code)
        title = _引用卡片标题(code)
        ref_link = ""
        try:
            ref_card = parse_appmsg_xml(code)
            if ref_card and ref_card.get("kind") != "quote":
                formatted = format_card_content(ref_card)
                if " 链接：" in formatted:
                    # 入站监听/过滤路径绝不在这里同步展开 B 站短链（网络调用会阻塞）。
                    # 保留原始链接，异步/宿主侧再按需展开。
                    ref_link = formatted.split(" 链接：", 1)[1].strip()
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
    plain = clean_text(inner)
    refer_name = _取引用字段(block, _RE_REFER_DISPLAYNAME)
    refer_chatusr = _取引用字段(block, _RE_REFER_CHATUSR)
    if refer_name or refer_chatusr:
        if _引用指向本机(refer_chatusr, refer_name):
            return ("引用你：" + plain) if plain else "引用你", []
        label = refer_name or refer_chatusr
        if label:
            return (f"引用 {label}：" + plain) if plain else f"引用 {label}", []
    return plain, []


def _展开引用卡片链接旧同步路径(formatted):
    """保留旧同步展开实现以便兼容既有源码契约；入站路径不得调用。"""
    ref_link = 展开B站短链(formatted.split(" 链接：", 1)[1].strip())
    return ref_link


def _提取引用文档(raw):
    """若 <refermsg> 引用的是一份可读文档（PDF/Word/Excel/PPT/TXT 等），返回 {card, svrid}；否则 None。"""
    if not raw or "<refermsg" not in str(raw).lower():
        return None
    blocks = _REFER_BLOCK.findall(str(raw))
    if not blocks:
        return None
    # 统一取第一个引用块，和 引用正文 完全一致。
    block = blocks[0]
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


def _执行宿主日志策略指令(payload):
    """执行宿主心跳下发的 set_log_level 指令并记录生效策略。"""
    _cmd_payload = payload if isinstance(payload, dict) else {}
    _pol = wx_config.apply_log_policy(
        level=_cmd_payload.get("level"),
        debug_until_ms=_cmd_payload.get("debugUntilMs",
                                       _cmd_payload.get("debug_until_ms")),
        events_enabled=_cmd_payload.get("eventsEnabled",
                                        _cmd_payload.get("events_enabled")),
    )
    log_info("cfg", "已执行宿主指令：更新日志级别策略", event="log.policy",
             configuredLevel=_pol.get("configuredLevel"),
             effectiveLevel=_pol.get("effectiveLevel"),
             debugUntilMs=_pol.get("debugUntilMs"))
    return _pol


def install_db_reader(ctx):
    _cache_lock = threading.RLock()
    name_cache = {}

    def _db_call(fn_name, fn, *args, **kwargs):
        """只读 DB 调用统一计时：慢查询 >500ms 打 WARN，异常打 WARN(db.error)。"""
        _t0 = time.time()
        try:
            result = fn(*args, **kwargs)
        except Exception as exc:
            _cost = round((time.time() - _t0) * 1000.0, 1)
            log_warn("db", "数据库读取失败", event="db.error", fn=fn_name,
                     costMs=_cost, errType=type(exc).__name__, err=str(exc)[:200])
            raise
        _cost = round((time.time() - _t0) * 1000.0, 1)
        if _cost > 500.0:
            log_warn("db", "数据库慢查询", event="db.poll", fn=fn_name,
                     costMs=_cost, newRows=len(result) if isinstance(result, (list, tuple)) else 0)
        else:
            log_debug("db", "数据库读取完成", event="db.poll", fn=fn_name, costMs=_cost)
        return result

    def display_name(username):
        with _cache_lock:
            if username in name_cache:
                return name_cache[username]
        name = ""
        try:
            if str(username).endswith("@chatroom"):
                name = _db_call("group_id_to_name", db.group_id_to_name, username) or ""
            else:
                name = _db_call("get_nickname", db.get_nickname, username) or ""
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
        with _名片锁:
            try:
                if os.path.exists(名片文件):
                    with open(名片文件, "r", encoding="utf-8") as f:
                        data = json.load(f) or {}
                    if isinstance(data, dict):
                        _新名片表 = {str(k): dict(v) for k, v in data.items() if isinstance(v, dict)}
                        _名片表.clear()
                        _名片表.update(_新名片表)
            except Exception as e:
                log("名片表读失败（当空的用）：%r" % (e,))
                _名片表.clear()

    def _存名片表():
        tmp = None
        try:
            with _名片锁:
                snap = copy.deepcopy(_名片表)
            os.makedirs(os.path.dirname(名片文件), exist_ok=True)
            tmp = "%s.%d.%d.tmp" % (名片文件, os.getpid(), time.time_ns() & 0xFFFFFFFF)
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(snap, f, ensure_ascii=False, indent=1)
            os.replace(tmp, 名片文件)
            tmp = None
        except Exception as e:
            log("名片表存失败：%r" % (e,))
        finally:
            if tmp:
                try:
                    if os.path.exists(tmp):
                        os.remove(tmp)
                except Exception:
                    pass

    def _刷名片(chat):
        """读一次微信缓存，并进持久表（按 wxid 合并、改名覆盖、过期删）。"""
        chat = str(chat or "")
        if not chat.endswith("@chatroom"):
            return
        pairs = []
        ok = False
        try:
            buf = None
            db_err = None
            try:
                conn = db._contact_conn()
                try:
                    row = conn.execute(
                        "SELECT ext_buffer FROM chat_room WHERE username=? LIMIT 1", (chat,)).fetchone()
                    if row:
                        buf = row["ext_buffer"]
                finally:
                    conn.close()
            except Exception as exc:
                buf = None
                db_err = exc
            if db_err is not None:
                # DB 查询异常不记冷却，下一轮（或按需）还能立即重试。
                log("名片刷新读库失败（不记冷却）：%r" % (db_err,))
                return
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
            ok = True
        except Exception as e:
            log("名片刷新出错（不影响发消息）：%r" % (e,))
        finally:
            if ok:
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
    _资料卡缓存锁 = threading.RLock()

    def _读资料卡名(wxid):
        """从宿主缓存的 wechat-profiles.json 兜底查显示名；读不到静默返回空。"""
        try:
            p = os.path.join(os.path.expanduser("~"), ".dsh", "wechat-profiles.json")
            if not os.path.isfile(p):
                return ""
            mt = os.path.getmtime(p)
            with _资料卡缓存锁:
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
        raw_chat = str(chat or "")
        safe = re.sub(r'[\\/:*?"<>|\s]+', "_", raw_chat).strip(" ._")[:60] or "群"
        # Windows 保留设备名（CON/PRN/AUX/NUL/COM1-9/LPT1-9）即使带扩展名也非法。
        if re.match(r"^(?i:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)", safe):
            safe = "_" + safe
        safe = safe.rstrip(" .")[:60] or "群"
        # 不同群名清洗后可能撞名：追加原始群名短哈希，避免共用同一本日记。
        try:
            import hashlib as _hashlib
            digest = _hashlib.md5(raw_chat.encode("utf-8", "ignore")).hexdigest()[:8]
        except Exception:
            digest = "%08x" % (abs(hash(raw_chat)) & 0xFFFFFFFF)
        safe = "%s_%s" % (safe, digest)
        return os.path.join(base, day, safe + ".md")

    _日记锁 = threading.Lock()

    def diary_append(chat, ts, who, content):
        p = diary_path(chat)
        try:
            safe_content = re.sub(r"[\r\n]+", " ", str(content if content is not None else "")).strip()
            with _日记锁:
                os.makedirs(os.path.dirname(p), exist_ok=True)
                new = not os.path.exists(p)
                with open(p, "a", encoding="utf-8") as f:
                    if new:
                        f.write("# %s · %s\n\n" % (chat, time.strftime("%Y-%m-%d")))
                    t = time.strftime("%H:%M", time.localtime(ts or time.time()))
                    f.write("- %s %s：%s\n" % (t, who or "某人", safe_content))
        except Exception as e:
            log("写日记失败：", repr(e))

    def group_context(username, chat, limit):
        """那群最近在聊什么 —— 拼成一段给模型看。"""
        if limit <= 0:
            return ""
        try:
            rows = _db_call("get_messages", db.get_messages, username, limit=limit + 2)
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
            if str(username).endswith("@chatroom"):
                if (m.get("type") or "") == "文本":
                    名片按需(username, txt)
                    txt = translate_at_names(txt, 群名片映射(username))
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
        from contextlib import closing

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
            pack_real = os.path.realpath(pack)
            _t_db = time.time()
            try:
                with closing(sqlite3.connect(dbp)) as con:
                    for path, cap, kw, fn in con.execute("select path, caption, keywords, file_name from memes"):
                        raw_rel = str(path or "").replace("/", os.sep)
                        absp = os.path.realpath(os.path.join(pack, raw_rel))
                        try:
                            if os.path.commonpath([os.path.normcase(pack_real), os.path.normcase(absp)]) != os.path.normcase(pack_real):
                                continue
                        except ValueError:
                            continue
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
                log_debug("db", "表情库打开完成", event="db.open", ok=True,
                          dbFile=dbp, costMs=round((time.time() - _t_db) * 1000.0, 1))
            except Exception as e:
                log_warn("db", "读表情库失败", event="db.open", ok=False,
                         dbFile=dbp, errType=type(e).__name__, err=str(e)[:160],
                         costMs=round((time.time() - _t_db) * 1000.0, 1))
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
                    _PAGE = 30
                    _MAX_TOTAL = 200
                    rows = []
                    offset = 0
                    hit_cap = False
                    _offset_supported = True
                    while len(rows) < _MAX_TOTAL:
                        try:
                            if _offset_supported:
                                try:
                                    page = _db_call(
                                        "get_messages", db.get_messages, username,
                                        limit=_PAGE, offset=offset) or []
                                except TypeError:
                                    _offset_supported = False
                                    page = _db_call(
                                        "get_messages", db.get_messages, username,
                                        limit=_PAGE) or []
                            else:
                                page = _db_call(
                                    "get_messages", db.get_messages, username,
                                    limit=_PAGE) or []
                        except Exception as e:
                            log("停机补拉读取失败（%s）：%r" % (chat, e))
                            page = []
                            break
                        if not page:
                            break
                        rows.extend(page)
                        page_ts = []
                        for _m in page:
                            try:
                                _ct = float(_m.get("create_time") or 0)
                            except Exception:
                                _ct = 0.0
                            if _ct > 0:
                                page_ts.append(_ct)
                        if page_ts and min(page_ts) < gap_start:
                            break
                        if len(rows) >= _MAX_TOTAL:
                            rows = rows[:_MAX_TOTAL]
                            hit_cap = True
                            break
                        if len(page) < _PAGE or not _offset_supported:
                            break
                        offset += len(page)
                    if hit_cap:
                        log("⚠ 停机补拉命中单会话总上限 %d 条，可能仍有更早消息未拉取：%s" % (
                            _MAX_TOTAL, chat))
                        try:
                            log_warn("db", "停机补拉命中单会话总上限，可能遗漏更早消息",
                                     event="db.catchup", chat=chat,
                                     limit=_MAX_TOTAL)
                        except Exception:
                            pass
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
                    rows = _db_call("get_messages", db.get_messages, uname, limit=12) or []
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
        _记录本机身份(me, account_names + list(ALIASES or []))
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
    _自称锁 = threading.Lock()

    def 当前本机自称():
        with _自称锁:
            if _自称缓存["cfg_ts"] == CFG_TS:
                return list(SELF_NAMES)
        _新自称 = 本机自称()
        with _自称锁:
            if _自称缓存["cfg_ts"] != CFG_TS:
                SELF_NAMES[:] = list(_新自称)
                _自称缓存["names"] = list(_新自称)
                _自称缓存["cfg_ts"] = CFG_TS
            return list(SELF_NAMES)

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
        _t0 = time.time()
        try:
            cur_pids = frozenset(wechat_pids(force=True) or [])
            if not cur_pids:
                _上次在线pids["saw_empty"] = True
                log_debug("db", "微信离线（无进程）", event="db.poll", costMs=round((time.time() - _t0) * 1000.0, 1))
                return False, False
            if _上次在线pids["saw_empty"] or (
                _上次在线pids["pids"] and not (_上次在线pids["pids"] & cur_pids)
            ):
                _上次在线pids["saw_empty"] = True
                return False, True
            _db_call("get_self_info", db.get_self_info)
            _上次在线pids["pids"] = cur_pids
            return True, False
        except Exception as exc:
            log_warn("db", "微信探活失败", event="db.error", errType=type(exc).__name__,
                     err=str(exc)[:160], costMs=round((time.time() - _t0) * 1000.0, 1))
            return False, True

    def _重建数据库连接():
        _t0 = time.time()
        with _listener_lock:
            try:
                from wechatauto import WeChatDB as _WeChatDB
                new_db = _WeChatDB()
            except Exception as _dbe:
                log_error("db", "微信库打开失败", event="db.open", ok=False,
                          errType=type(_dbe).__name__, err=str(_dbe)[:200],
                          costMs=round((time.time() - _t0) * 1000.0, 1))
                return False
            try:
                _old_listener = ctx.shared.get("listener")
                if _old_listener is not None:
                    _old_listener.stop()
            except Exception:
                pass
            try:
                _old_db = ctx.shared.get("db")
                if _old_db is not None and _old_db is not new_db:
                    close_fn = getattr(_old_db, "close", None)
                    if callable(close_fn):
                        close_fn()
            except Exception:
                pass
            new_me = getattr(new_db, "wxid", "")
            ctx.publish({"db": new_db, "me": new_me})
            try:
                ctx.shared["gui_box"]["gui"] = None
            except Exception:
                pass
            _上次在线pids["pids"] = frozenset(wechat_pids(force=True) or [])
            _上次在线pids["saw_empty"] = False
            with 媒体下载锁:
                媒体["下载器"] = None
            with _cache_lock:
                name_cache.clear()
                _别名缓存.clear()
                with _自称锁:
                    _自称缓存["cfg_ts"] = None
            try:
                from wechatauto.db import Listener as _Listener
            except Exception:
                _Listener = ctx.shared.get("Listener")
            new_listener = _Listener(new_db, interval=0.4)
            new_listener.add_all(ctx.shared.get("on_message"))
            new_listener.start()
            ctx.publish({"listener": new_listener})
            try:
                _new_info = new_db.get_self_info() or {}
                _记录本机身份(
                    new_me or getattr(new_db, "wxid", ""),
                    [_new_info.get("nick_name"), _new_info.get("remark")],
                    replace=True,
                )
            except Exception:
                try:
                    _记录本机身份(new_me, [], replace=True)
                except Exception:
                    pass
            log_info("db", "微信数据库与监听已重连", event="db.open", ok=True,
                     dbFile=str(getattr(new_db, "db_dir", "") or getattr(new_db, "db_file", "") or ""),
                     costMs=round((time.time() - _t0) * 1000.0, 1), wxid=new_me or "?")
            return True

    def _运维线程():
        """每 30 秒心跳 & 微信在线探活；异常弹一次通知；启动 5 分钟后每 6 小时清理旧文件。"""
        next_cleanup = time.time() + 300.0
        _offline_streak = 0
        while not _stop_event.is_set():
            _hb_t0 = time.time()
            _hb_ok = True
            _hb_status = 0
            _hb_snap = {}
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
                _hb_snap = hb_payload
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
                try:
                    _hb_status = int((hb_resp or {}).get("httpStatus") or (200 if isinstance(hb_resp, dict) and hb_resp.get("ok") is not False else 0))
                except Exception:
                    _hb_status = 0
                _hb_ok = isinstance(hb_resp, dict) and hb_resp.get("ok") is not False
                for _cmd in extract_heartbeat_commands(hb_resp):
                    _act = _cmd.get("action")
                    _cmd_payload = _cmd.get("payload") if isinstance(_cmd.get("payload"), dict) else {}
                    if _act == "set_log_level":
                        try:
                            _执行宿主日志策略指令(_cmd_payload)
                        except Exception as _le:
                            log_warn("cfg", "执行 set_log_level 指令失败", event="log.policy",
                                     errType=type(_le).__name__, err=str(_le)[:160])
                    elif _act == "repark_popouts":
                        try:
                            _parked = park_popout_windows(CFG, log, verbose=True)
                            log("已执行宿主指令：重新泊车所有独立子窗到副屏（处理 %d 个）" % int(_parked or 0))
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
            except Exception as _hbe:
                _hb_ok = False
                log_warn("cfg", "心跳上报异常", event="bridge.heartbeat",
                         errType=type(_hbe).__name__, err=str(_hbe)[:160],
                         costMs=round((time.time() - _hb_t0) * 1000.0, 1))
            try:
                _wx_on = bool((_hb_snap or {}).get("wechat_online"))
                _uia_on = bool((_hb_snap or {}).get("uia_healthy"))
                _degraded = (not _hb_ok) or (not _wx_on) or (not _uia_on)
                if _degraded:
                    log_warn("bridge", "心跳上报状态劣化", event="bridge.heartbeat",
                             wechatOnline=_wx_on, uiaAlive=_uia_on,
                             circuitSec=float((_hb_snap or {}).get("uia_broken_sec") or 0),
                             costMs=round((time.time() - _hb_t0) * 1000.0, 1),
                             httpStatus=_hb_status, ok=_hb_ok)
                else:
                    log_debug("bridge", "心跳上报完成", event="bridge.heartbeat",
                              wechatOnline=_wx_on, uiaAlive=_uia_on, circuitSec=0,
                              costMs=round((time.time() - _hb_t0) * 1000.0, 1),
                              httpStatus=_hb_status, ok=_hb_ok)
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
                        max_age_days=CFG.get("自动清理天数", 60),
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

    def _预热图片密钥():
        """启动后只读预热一次本地图片密钥缓存；没缓存静默跳过，绝不扫内存。"""
        _t0 = time.time()
        try:
            dl = _取媒体下载器()
            with 媒体下载锁:
                ready = _加载已缓存图片密钥(db, dl)
            if ready:
                log_info("db", "图片密钥本地缓存预热完成", event="db.open", ok=True,
                         costMs=round((time.time() - _t0) * 1000.0, 1))
        except Exception as _ke:
            log_warn("db", "图片密钥本地缓存预热失败", event="db.open", ok=False,
                     errType=type(_ke).__name__, err=str(_ke)[:160],
                     costMs=round((time.time() - _t0) * 1000.0, 1))

    return {
        "display_name": display_name,
        "_会话别名": _会话别名,
        "频率允许": 频率允许,
        "check_block_action": check_block_action,
        "_会话存在": _会话存在,
        "is_master": is_master,
        "_读名片表": _读名片表,
        "_存名片表": _存名片表,
        "_刷名片": _刷名片,
        "群名片映射": 群名片映射,
        "_读资料卡名": _读资料卡名,
        "拍一拍查名": 拍一拍查名,
        "名片按需": 名片按需,
        "_名片线程": _名片线程,
        "diary_path": diary_path,
        "diary_append": diary_append,
        "group_context": group_context,
        "_fold_caption": _fold_caption,
        "_loose_caption": _loose_caption,
        "_split_desc_tokens": _split_desc_tokens,
        "load_memes": load_memes,
        "find_meme": find_meme,
        "flush_cursor": flush_cursor,
        "_update_cursor": _update_cursor,
        "catchup_on_startup": catchup_on_startup,
        "_gap_context_for_receive": _gap_context_for_receive,
        "_本机账号信息": _本机账号信息,
        "本机自称": 本机自称,
        "当前本机自称": 当前本机自称,
        "本机wxids": 本机wxids,
        "_上报群友样本": _上报群友样本,
        "_探活微信状态": _探活微信状态,
        "_重建数据库连接": _重建数据库连接,
        "_运维线程": _运维线程,
        "_预热图片密钥": _预热图片密钥,
        "_cache_lock": _cache_lock,
        "name_cache": name_cache,
        "_别名缓存": _别名缓存,
        "chat_hits": chat_hits,
        "名片文件": 名片文件,
        "_名片锁": _名片锁,
        "_名片表": _名片表,
        "_名片刷过": _名片刷过,
        "_名片待改": _名片待改,
        "_名片见过群": _名片见过群,
        "名片按需闸": 名片按需闸,
        "名片兜底秒": 名片兜底秒,
        "_资料卡缓存": _资料卡缓存,
        "MEME": MEME,
        "SELF_NAMES": SELF_NAMES,
        "_自称缓存": _自称缓存,
        "START_TS": START_TS,
        "seen": seen,
        "seen_order": seen_order,
        "recent_cache": recent_cache,
        "_cursor_lock": _cursor_lock,
        "_cursor": _cursor,
        "_cursor_state": _cursor_state,
        "_pending_gap_context": _pending_gap_context,
        "_primed_receive_chats": _primed_receive_chats,
        "_gap_lock": _gap_lock,
        "_上次在线pids": _上次在线pids,
    }


wx_config.register_sync_module(sys.modules[__name__])
