#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""DSH 微信桥入站侧：图片明细 / 媒体落盘 / 批量群攒批 / on_message / 预热与乒乓统计。"""

import contextlib
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
import hashlib
import html
import os
import random
import re
import sys
import shutil
import threading
import time
import traceback

# 嵌入式 python312._pth 不会自动把脚本目录加入 sys.path，这里显式补上。
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wx_wxgf
from wx_batch import (plan_packages, batch_text, hint_for, detect_account_mention,
                     strip_silence, image_paths_for,
                     clean_text, translate_at_names, parse_room_ext, build_name_map,
                     merge_room_names, prune_room_names, name_map_from_table, at_names,
                     resolve_takeover, batch_pacing, backoff_after, backoff_label,
                     backoff_active, pacing_summary, TIER_FIXED, TIER_MENTION,
                     BACKOFF_STREAK, BACKOFF_FACTOR, BACKOFF_IDLE_RESET_SEC, FLOOD_WINDOW_SEC,
                     HOT_WINDOW_SEC, COOLDOWN_RESET_SEC, JITTER_MAX,
                     AI_PINGPONG_LIMIT, AI_PINGPONG_COOL_SEC, AI_PINGPONG_MAX_KEEP_ALIVE,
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
    STICKER_MAX_BYTES, is_appmsg_type8_emoji,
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
# 重媒体（语音/视频/视频文件/文档）后台解析独立有界并发，绝不与 _http_bg_sem 共用。
_media_bg_sem = threading.Semaphore(3)


@contextlib.contextmanager
def _媒体后台解析槽():
    """只在真正解析/等待阶段占用重媒体并发槽；重投 on_message 前必须已释放。"""
    got = _media_bg_sem.acquire(blocking=False)
    if not got:
        try:
            log("媒体后台解析并发已满（上限 3），排队等待")
        except Exception:
            pass
        _media_bg_sem.acquire()
    try:
        yield
    finally:
        try:
            _media_bg_sem.release()
        except Exception:
            pass
import wx_config
from wx_config import (
    ARGS, DSH, TOKEN, ONLY_CHATS, SEND_ENABLED, SKIP_OLDER, POLL_SEC,
    ALIASES, CLI_ALIASES, DEFAULT_ALIASES, DEFAULT_批量群,
    CFG, CFG_TS, INBOUND_DIR, WX_TMP_DIR, CURSOR_PATH, HOST_VERSION,
    make_rotating_handler, _get_logger, _parse_version_tuple, _回读同文,
    _读磁盘配置, _浮点, refresh_config, http_json, log,
    log_debug, log_info, log_warn, log_error, log_exc, log_event,
    new_trace_id, apply_log_policy,
    _归一, _清洗会话名, _控件字段, _遍历控件, _读当前会话标题, UIA_COMPAT, _lazy_proxy,
)
from wx_db_reader import (
    展开B站短链, 引用正文, _提取引用文档, 找引用图, 记引用图, 图指纹列表,
    图指纹, 引用键列表, _设置引用图反查器, 反查并落盘引用图,
    _加载引用图缓存, _引用图缓存路径,
    _REFER_BLOCK, _RE_REFER_CONTENT, _解引用转义,
    _提取svrid, 查找图消息按svrid,
)


_媒体锁_tls = threading.local()
_待解码wxgf路径 = set()
_待解码wxgf锁 = threading.Lock()


def _原子写字节(path, data):
    """同目录 .tmp + os.replace 原子写，失败清理临时文件。"""
    p = str(path or "")
    if not p:
        return False
    folder = os.path.dirname(os.path.abspath(p))
    tmp = "%s.%d.%s.tmp" % (p, os.getpid(), os.urandom(4).hex())
    try:
        os.makedirs(folder, exist_ok=True)
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, p)
        return True
    except Exception:
        try:
            if os.path.exists(tmp):
                os.remove(tmp)
        except Exception:
            pass
        return False


def _锁外解码wxgf(path):
    """WXGF 解码移出媒体下载锁：读原始 .wxgf → 解码 → 原子写同目录图片。"""
    p = str(path or "")
    if not p or not os.path.isfile(p):
        return None
    try:
        with open(p, "rb") as f:
            raw = f.read()
        decoded = wx_wxgf.wxgf_to_image_bytes(raw)
    except Exception:
        return None
    if not decoded:
        return None
    try:
        img_bytes, ext = decoded
    except Exception:
        return None
    out = os.path.splitext(p)[0] + "." + str(ext or "jpg")
    if not _原子写字节(out, img_bytes):
        return None
    try:
        if os.path.abspath(out) != os.path.abspath(p):
            os.remove(p)
    except Exception:
        pass
    return out


def _提取引用内层XML(raw):
    """从 <refermsg><content> 解转义出被引用消息的内层 XML；没有则返回空串。"""
    try:
        m = _REFER_BLOCK.search(str(raw or ""))
        if not m:
            return ""
        cm = _RE_REFER_CONTENT.search(m.group(1))
        if not cm:
            return ""
        return _解引用转义(cm.group(1)).strip()
    except Exception:
        return ""

# ---------- 入站图片结构化明细（表情包 vs 普通图片精准分流） ----------
# 宿主按 wxKind 逐图决定提示词与引用表：原生表情包 sticker / 普通图片 image /
# 文档扫描页 doc_page / 视频关键帧拼图 video_grid / 视频封面 video_cover /
# 视频号封面 finder_cover / 卡片封面 card_cover。
WX_MEDIA_KINDS = (
    "sticker", "image", "doc_page", "video_grid",
    "video_cover", "finder_cover", "card_cover",
)


def wx_kind_for_image_type(img_type, is_sticker=False):
    """把微信/桥接的图片类型文案归一成宿主使用的 wxKind。"""
    if is_sticker:
        return "sticker"
    t = str(img_type or "").strip()
    if "表情" in t:
        return "sticker"
    if "文档" in t or "PDF" in t or "pdf" in t:
        return "doc_page"
    if "视频画面拼图" in t:
        return "video_grid"
    if "视频号封面" in t:
        return "finder_cover"
    if "卡片封面" in t:
        return "card_cover"
    if "视频封面" in t:
        return "video_cover"
    return "image"


def _文件md5(path):
    try:
        h = hashlib.md5()
        with open(path, "rb") as rf:
            for chunk in iter(lambda: rf.read(65536), b""):
                h.update(chunk)
        return h.hexdigest().lower()
    except Exception:
        return ""


_图片体检缓存 = {}
_图片体检缓存锁 = threading.Lock()


def _记图片体检(path, info):
    """缓存 _保存图片 已做过的单次 Pillow 体检元数据，供 build_image_detail 复用。"""
    p = str(path or "").strip()
    if not p or not isinstance(info, dict) or not info.get("ok"):
        return
    try:
        st = os.stat(p)
        stamp = (st.st_mtime_ns, st.st_size)
    except Exception:
        stamp = None
    meta = {
        "blank": bool(info.get("blank")),
        "width": max(0, int(info.get("width") or 0)),
        "height": max(0, int(info.get("height") or 0)),
        "stamp": stamp,
    }
    with _图片体检缓存锁:
        if len(_图片体检缓存) >= 1000 and p not in _图片体检缓存:
            for _old in list(_图片体检缓存.keys())[:-500]:
                _图片体检缓存.pop(_old, None)
        _图片体检缓存[p] = meta


def _查图片体检缓存(path):
    p = str(path or "").strip()
    if not p:
        return {}
    with _图片体检缓存锁:
        meta = _图片体检缓存.get(p)
    if not isinstance(meta, dict):
        return {}
    try:
        st = os.stat(p)
        if meta.get("stamp") != (st.st_mtime_ns, st.st_size):
            return {}
    except Exception:
        return {}
    return meta


def _单次图片体检元数据(path):
    """返回 blank/width/height：优先复用已缓存的体检结果，否则只调用一次 _图片体检。"""
    p = str(path or "").strip()
    if not p:
        return {}
    meta = _查图片体检缓存(p)
    if meta:
        return meta
    try:
        info = _图片体检(p)
    except Exception:
        info = {}
    if not isinstance(info, dict) or not info.get("ok"):
        return {}
    return {
        "blank": bool(info.get("blank")),
        "width": max(0, int(info.get("width") or 0)),
        "height": max(0, int(info.get("height") or 0)),
    }


def build_image_detail(path, wx_kind="image", sender="", ref=None, raw="", md5="", is_quote=False,
                       blank=None, width=0, height=0):
    """构造单张入站图片的「图片明细」项（纯函数，供批量/单条与单测共用）。"""
    p = str(path or "").strip()
    if not p:
        return {}
    try:
        w = max(0, int(width or 0))
    except Exception:
        w = 0
    try:
        h = max(0, int(height or 0))
    except Exception:
        h = 0
    # 未由调用方显式给齐体检元数据时，只做一次轻量体检并把结果透传给宿主。
    if blank is None or w <= 0 or h <= 0:
        meta = _单次图片体检元数据(p)
        if meta:
            if blank is None:
                blank = meta.get("blank")
            if w <= 0:
                w = int(meta.get("width") or 0)
            if h <= 0:
                h = int(meta.get("height") or 0)

    def _附体检元数据(item):
        if blank is not None:
            item["blank"] = bool(blank)
        if w > 0:
            item["width"] = w
        if h > 0:
            item["height"] = h
        return item

    kind = str(wx_kind or "image").strip()
    if kind not in WX_MEDIA_KINDS:
        kind = wx_kind_for_image_type(kind)
    r = ref if isinstance(ref, dict) else {}
    m = str(md5 if md5 else (r.get("md5") or "")).strip().lower()
    handle = str(r.get("handle") or "").strip()
    if kind == "sticker":
        if not m:
            try:
                m = str(parse_emoji_attrs(raw or "").get("md5") or "").strip().lower()
            except Exception:
                m = ""
        if not m:
            m = _文件md5(p)
        if not handle:
            try:
                handle = sticker_ref_id(m or p) or ""
            except Exception:
                handle = ""
        item = {
            "path": p,
            "wxKind": "sticker",
            "handle": handle,
            "md5": m,
            "sender": str(sender or ""),
            "staticMemeCandidate": False,
        }
        if is_quote:
            item["isQuote"] = True
        return _附体检元数据(item)
    static = False
    if kind == "image":
        if w > 0 and h > 0:
            try:
                size_ok = 0 < os.path.getsize(p) <= 2 * 1024 * 1024
            except Exception:
                size_ok = False
            ratio = float(w) / float(h) if h else 0.0
            static = bool(
                size_ok and 48 <= w <= 1280 and 48 <= h <= 1280
                and 0.4 <= ratio <= 2.5)
        else:
            try:
                static = bool(is_static_meme_candidate(p))
            except Exception:
                static = False
    item = {
        "path": p,
        "wxKind": kind,
        "handle": handle,
        "md5": m,
        "sender": str(sender or ""),
        "staticMemeCandidate": static,
    }
    if is_quote:
        item["isQuote"] = True
    return _附体检元数据(item)


def build_batch_image_details(rows, limit=3):
    """按 image_paths_for 的同序规则从批量 rows 生成最多 limit 条图片明细。"""
    out = []
    seen = set()
    for r in rows or []:
        row_details = {}
        for d in (r.get("图明细") or []):
            if isinstance(d, dict) and d.get("path"):
                row_details[str(d.get("path"))] = d
        refs_by_path = {}
        for ref in (r.get("表情引用") or []):
            if isinstance(ref, dict) and ref.get("path"):
                refs_by_path[str(ref.get("path"))] = ref
        for p in (r.get("图") or []):
            if not p or p in seen:
                continue
            if len(out) >= max(0, int(limit or 0)):
                return out
            seen.add(p)
            d = row_details.get(str(p))
            if isinstance(d, dict):
                # F1-12：已是合法明细时直接浅拷贝复用，仅补缺失字段，绝不重跑 Pillow/MD5。
                item = dict(d)
                if not item.get("path"):
                    item["path"] = p
                if not str(item.get("sender") or "").strip():
                    item["sender"] = r.get("谁") or ""
                ref = refs_by_path.get(str(p)) or {}
                if not str(item.get("handle") or "").strip():
                    h = str((ref or {}).get("handle") or "").strip()
                    if not h:
                        m = str(item.get("md5") or (ref or {}).get("md5") or "").strip().lower()
                        if m or item.get("wxKind") == "sticker":
                            try:
                                h = sticker_ref_id(m or str(item.get("path") or p)) or ""
                            except Exception:
                                h = ""
                    if h:
                        item["handle"] = h
                if not str(item.get("md5") or "").strip():
                    m = str((ref or {}).get("md5") or "").strip().lower()
                    if m:
                        item["md5"] = m
            else:
                ref = refs_by_path.get(str(p))
                kind = wx_kind_for_image_type(r.get("图型") or "图片")
                if isinstance(ref, dict) and ref.get("kind") == "sticker":
                    kind = "sticker"
                item = build_image_detail(
                    p, kind, sender=r.get("谁") or "", ref=ref,
                )
            if item:
                out.append(item)
    return out


def _预热应跳过(chat, at_me, now, 批退避, 批乒乓态):
    """退避中或处于 AI 乒乓停火冷却的群，未点名时跳过看图预热，避免白耗视觉额度。"""
    if at_me:
        return False
    if backoff_active(int(批退避.get(chat) or 0)):
        return True
    if CFG.get("AI乒乓防线", True) and float((批乒乓态.get(chat) or {}).get("muted_until") or 0) > now:
        return True
    return False


def _挂载wxgf解码适配层(dl):
    """不改 site-packages 源码，在桥接侧接管 wxgf 落盘解码（免疫 runtime 升级）。"""
    orig = getattr(dl, "_write_decrypted", None)
    if not callable(orig) or getattr(dl, "_dsh_wxgf_patched", False):
        return dl

    def _patched_write_decrypted(data: bytes, stem: str, save_dir=None) -> str:
        if isinstance(data, (bytes, bytearray)) and data[:4] == b"wxgf":
            # 在媒体下载锁内只快速落原始 .wxgf，把耗时的 WXGF 解码留到锁外完成。
            if getattr(_媒体锁_tls, "defer_wxgf_decode", False):
                out = dl._out(save_dir, f"{stem}.wxgf")
                if _原子写字节(out, bytes(data)):
                    with _待解码wxgf锁:
                        _待解码wxgf路径.add(os.path.abspath(out))
                    return out
            try:
                decoded = wx_wxgf.wxgf_to_image_bytes(bytes(data))
            except Exception as exc:
                decoded = None
                try:
                    log_warn("inbound", "wxgf 落盘解码异常，降级原始 .wxgf",
                             event="wxgf.save", exc=exc, stem=stem,
                             errType=type(exc).__name__, err=str(exc)[:160])
                except Exception:
                    pass
            if decoded is not None:
                img_bytes, ext = decoded
                out = dl._out(save_dir, f"{stem}.{ext}")
                if _原子写字节(out, img_bytes):
                    return out
            # 解码失败时直接落原始 .wxgf，避免旧逻辑产出伪纯白 .jpg
            try:
                log_warn("inbound", "wxgf 落盘解码硬失败，先落原始 .wxgf 等待缩略图/重解兜底",
                         event="wxgf.save", reason="decode_failed", stem=stem)
            except Exception:
                pass
            out = dl._out(save_dir, f"{stem}.wxgf")
            if _原子写字节(out, bytes(data)):
                return out
            return ""
        return orig(data, stem, save_dir)

    dl._write_decrypted = _patched_write_decrypted
    dl._dsh_wxgf_patched = True
    return dl


def _尝试桥接重解wxgf(dl, username: str, local_id: int, save_dir: str, shard=None):
    """当 wechatauto 未来重构导致主防线失效时，从本地 .dat 解密并用 wx_wxgf 现场抢救高清图。"""
    try:
        row = dl.db.get_message_row(username, local_id, local_type=3, shard=shard)
        md5 = dl._img_md5(row) if row else None
        files = dl._image_files(username, md5) if md5 else {}
        hit = files.get("original") or files.get("mid")
        if not hit:
            return None
        raw = dl.decrypt_image(hit[0])
        if not raw or raw[:4] != b"wxgf":
            return None
        decoded = wx_wxgf.wxgf_to_image_bytes(raw)
        if not decoded:
            return None
        img_bytes, ext = decoded
        out = os.path.join(save_dir, f"{username}_{local_id}_rescued.{ext}")
        if _原子写字节(out, img_bytes):
            return out
        return None
    except Exception as exc:
        try:
            log_warn("inbound", "桥接重解 wxgf 异常，降级缩略图/原图",
                     event="wxgf.rescue", exc=exc,
                     chat=username, localId=local_id,
                     errType=type(exc).__name__, err=str(exc)[:160])
        except Exception:
            pass
        return None


def _http_json_traced(path, payload, timeout=None, trace_id=""):
    """带 X-Trace-Id 头的 http_json，兼容单测里旧的 http_json(path,payload,timeout)。"""
    if trace_id:
        try:
            return http_json(path, payload, timeout=timeout, trace_id=trace_id)
        except TypeError:
            pass
    return http_json(path, payload, timeout=timeout)


def install_inbound(ctx):
    # ---------- 收：图片 / 表情包落盘 ----------

    媒体 = {"下载器": None, "导入失败": False}
    # 保留 媒体下载锁 作为下载器初始化 / 共享状态短临界区锁；实际下载按媒体类型分锁，
    # 避免一个群的语音/视频长下载或超时拖死其他媒体与引用图反查。
    媒体下载锁 = threading.Lock()
    媒体类型锁 = {
        "图片": threading.Lock(),
        "表情包": threading.Lock(),
        "语音": threading.Lock(),
        "视频": threading.Lock(),
        "文件": threading.Lock(),
    }

    @contextlib.contextmanager
    def _媒体类型锁(kind="文件", defer_wxgf=False):
        lock = 媒体类型锁.get(str(kind or "文件")) or 媒体类型锁["文件"]
        with lock:
            prev = getattr(_媒体锁_tls, "defer_wxgf_decode", False)
            if defer_wxgf:
                _媒体锁_tls.defer_wxgf_decode = True
            try:
                yield
            finally:
                _媒体锁_tls.defer_wxgf_decode = prev

    def _取媒体下载器():
        with 媒体下载锁:
            if 媒体["下载器"] is None:
                from wechatauto.media import MediaDownloader

                媒体["下载器"] = _挂载wxgf解码适配层(MediaDownloader(db))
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
        if not md5:
            # 落盘文件名就是表情包 md5，引用路径回查时可据此稳定还原短引用。
            stem = os.path.splitext(os.path.basename(p))[0]
            if re.fullmatch(r"[0-9a-fA-F]{32}", stem):
                md5 = stem.lower()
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
                _raw_lt = (msg or {}).get("local_type")
                if _raw_lt is not None:
                    _ltype = _raw_lt
                elif (msg or {}).get("type") == "文件/链接/卡片" or is_appmsg_type8_emoji(raw):
                    _ltype = 49
                else:
                    _ltype = 47
                svrid = _消息svrid(msg, username, local_type=_ltype)
                if not svrid and _ltype is not None:
                    # 兼容部分场景 local_type 漂移，不限 local_type 兜底一次
                    svrid = _消息svrid(msg, username, local_type=None)
                记引用图(
                    图指纹列表(raw), p,
                    svrid=svrid,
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
            if not data:
                return None
            if len(data) > STICKER_MAX_BYTES:
                log("表情包超过大小上限（%.2f MB > %.0f MB），跳过落盘：%s" % (
                    len(data) / (1024 * 1024), STICKER_MAX_BYTES / (1024 * 1024), name or "-"))
                return None
            ext = _图片后缀(data)
            if not ext:
                return None
            p = os.path.join(folder, name + "." + ext)
            tmp = "%s.%d.%s.tmp" % (p, os.getpid(), os.urandom(4).hex())
            try:
                with open(tmp, "wb") as f:
                    f.write(data)
                os.replace(tmp, p)
                log("表情包落盘：%s（%d KB）" % (os.path.basename(p), len(data) // 1024))
                return p
            except Exception as e:
                try:
                    if os.path.exists(tmp):
                        os.remove(tmp)
                except Exception:
                    pass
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
                        data = f.read(STICKER_MAX_BYTES + 1)
                    ext = _图片后缀(data)
                    if not ext:
                        if not warned_encrypted:
                            log("表情包命中本地缓存但非明文图片（可能加密），跳过：%s"
                                % os.path.basename(src))
                            warned_encrypted = True
                        continue
                    # 统一走 _写入：15MB 上限 + 图片魔数头校验，绝不绕过。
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
                    with _媒体类型锁("表情包"):
                        if local_id and user:
                            result = fn(user, local_id, save_dir=folder)
                        elif md5:
                            result = fn(md5, save_dir=folder)
                        else:
                            continue
                except TypeError:
                    try:
                        with _媒体类型锁("表情包"):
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
                # 锁内只做下载/落盘；WXGF 重解码由适配层延迟到锁外进行。
                with _媒体类型锁("图片", defer_wxgf=True):
                    return dl.download_image(
                        username, local_id, save_dir=folder, tier=tier, shard=msg.get("shard")
                    )

            p = _取一次()
            # 不再在监听热路径同步 sleep 重试；批量群由出池前补捞兜底，单条立即返回现有档。
            if not p:
                log("图片暂未落盘（不阻塞监听，等待后续补捞）：%s" % username)
            if p:
                _deferred = False
                with _待解码wxgf锁:
                    _ap = os.path.abspath(str(p))
                    if _ap in _待解码wxgf路径:
                        _待解码wxgf路径.discard(_ap)
                        _deferred = True
                if _deferred:
                    _decoded = _锁外解码wxgf(p)
                    if _decoded:
                        log("WXGF 锁外解码成功：%s" % os.path.basename(_decoded))
                        p = _decoded
            if p and os.path.isfile(p) and os.path.getsize(p) > 0:
                # 微信 4.x 普通图片很多是 wxgf（HEVC）容器，wechatauto 只解首帧。
                # 实测本机 99 张 ffmpeg 转出的 jpg 里 24 张是纯白（首帧/透明层丢失），
                # 视觉模型只能看到白图。这里发现纯白就换 _t.dat 缩略图档（通常是 JPEG）。
                try:
                    _体检 = _图片体检(p)
                except Exception as exc:
                    _体检 = {}
                    log_warn("inbound", "图片体检异常，按失败走兜底", event="wxgf.fallback",
                             exc=exc, name=os.path.basename(str(p)))
                if _体检.get("blank"):
                    log("⚠ 图片解码后是纯白/全透明（wxgf 首帧或透明层丢失）：%s" % os.path.basename(p))
                    # 二次防线：降级缩略图之前，先用桥接侧 wx_wxgf 从本地 .dat 现场重解高清图。
                    rescued = _尝试桥接重解wxgf(
                        dl, username, local_id, folder, shard=msg.get("shard"),
                    )
                    if rescued:
                        try:
                            _抢救体检 = _图片体检(rescued)
                        except Exception as exc:
                            _抢救体检 = {}
                            log_warn("inbound", "重解图体检异常", event="wxgf.fallback",
                                     exc=exc, name=os.path.basename(str(rescued)))
                        if _抢救体检.get("ok") and not _抢救体检.get("blank"):
                            log("↳ 桥接重解 wxgf 成功（有可见内容）：%s" % os.path.basename(rescued))
                            p = rescued
                            _体检 = _抢救体检
                    if _体检.get("blank") and "_thumb" not in os.path.basename(p):
                        try:
                            pt = _取一次("thumb")
                        except Exception as exc:  # noqa: BLE001
                            pt = None
                            log("缩略图档读取失败：", repr(exc))
                            log_warn("inbound", "缩略图档读取失败", event="wxgf.fallback",
                                     exc=exc, name=os.path.basename(str(p)))
                        if pt and os.path.isfile(pt) and os.path.getsize(pt) > 0:
                            try:
                                _缩略体检 = _图片体检(pt)
                            except Exception as exc:
                                _缩略体检 = {}
                                log_warn("inbound", "缩略图体检异常", event="wxgf.fallback",
                                         exc=exc, name=os.path.basename(str(pt)))
                            if _缩略体检.get("ok") and not _缩略体检.get("blank"):
                                log("↳ 改用缩略图档（有可见内容）：%s" % os.path.basename(pt))
                                p = pt
                                _体检 = _缩略体检
                            else:
                                log("↳ 缩略图档也不可见，保留原图交给看图（会明确标白图）")
                        else:
                            log("↳ 本机没有可用的缩略图档，保留原图")
                # WXGF 硬失败（缺 ffmpeg/超时/非零退出/无帧）落下来的是原始 .wxgf，
                # 或者其它体检 ok=False 的坏图：同样走桥接重解 → 缩略图档兜底。
                _硬失败 = (
                    (not _体检.get("ok"))
                    or os.path.splitext(str(p))[1].lower() == ".wxgf"
                )
                if _硬失败:
                    log_warn("inbound", "图片体检失败或 WXGF 落盘为原始 .wxgf，启动重解与缩略图兜底",
                             event="wxgf.fallback", ok=False,
                             name=os.path.basename(str(p)),
                             reason="wxgf_raw" if str(p).lower().endswith(".wxgf") else "image_unreadable",
                             err=str(_体检.get("error") or "")[:120])
                    rescued = _尝试桥接重解wxgf(
                        dl, username, local_id, folder, shard=msg.get("shard"),
                    )
                    if rescued:
                        try:
                            _抢救体检 = _图片体检(rescued)
                        except Exception as exc:
                            _抢救体检 = {}
                            log_warn("inbound", "重解图体检异常", event="wxgf.fallback",
                                     exc=exc, name=os.path.basename(str(rescued)))
                        if _抢救体检.get("ok") and not _抢救体检.get("blank"):
                            log("↳ 桥接重解 wxgf 成功（有可见内容）：%s" % os.path.basename(rescued))
                            p = rescued
                            _体检 = _抢救体检
                    if (not _体检.get("ok")) and "_thumb" not in os.path.basename(str(p)):
                        try:
                            pt = _取一次("thumb")
                        except Exception as exc:  # noqa: BLE001
                            pt = None
                            log("缩略图档读取失败：", repr(exc))
                            log_warn("inbound", "缩略图档读取失败", event="wxgf.fallback",
                                     exc=exc, name=os.path.basename(str(p)))
                        if pt and os.path.isfile(pt) and os.path.getsize(pt) > 0:
                            try:
                                _缩略体检 = _图片体检(pt)
                            except Exception as exc:
                                _缩略体检 = {}
                                log_warn("inbound", "缩略图体检异常", event="wxgf.fallback",
                                         exc=exc, name=os.path.basename(str(pt)))
                            if _缩略体检.get("ok") and not _缩略体检.get("blank"):
                                log("↳ 改用缩略图档（有可见内容）：%s" % os.path.basename(pt))
                                p = pt
                                _体检 = _缩略体检
                            else:
                                log("↳ 缩略图档也不可见，保留原图交给看图（会明确标白图）")
                        else:
                            log("↳ 本机没有可用的缩略图档，保留原图")
                _记图片体检(p, _体检)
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
        """缓存未命中时按 svrid 回查原图；type=8 表情包原消息也允许反查，失败绝不抛。"""
        p = ""
        try:
            dl = _取媒体下载器()
            # 反查可能跑在 _带超时调用 的孤儿线程里：绝不长期持有媒体下载锁。
            p = 反查并落盘引用图(db, dl, chat, keys)
            if p:
                return p
        except Exception as exc:  # noqa: BLE001
            log("引用图反查异常（降级纯文本）：", repr(exc))
            try:
                log_warn("inbound", "引用图反查异常（降级纯文本）", event="inbound.quote.reverse",
                         exc=exc, chat=chat, errType=type(exc).__name__, err=str(exc)[:160])
            except Exception:
                pass
        # type=8 原消息反查：svrid → 原消息行 → type=8 XML → 走统一的 _保存表情包 落盘。
        try:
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
            if local_type != 49 or not local_id:
                return ""
            content = row.get("content") or ""
            if not content:
                try:
                    full = db.get_message_row(
                        chat, local_id, local_type=local_type, shard=row.get("shard"))
                except Exception:
                    full = None
                if isinstance(full, dict):
                    content = full.get("content") or full.get("message_content") or ""
            if isinstance(content, (bytes, bytearray)):
                content = bytes(content).decode("utf-8", "replace")
            content = str(content or "")
            if not content or not is_appmsg_type8_emoji(content):
                return ""
            meta = {
                "local_id": local_id,
                "local_type": local_type,
                "shard": row.get("shard") or "",
                "server_id": svrid,
                "type": "文件/链接/卡片",
            }
            p = _保存表情包(content, meta, chat) or ""
            if p:
                try:
                    记引用图(keys, p, svrid=svrid, local_id=local_id, chat=chat)
                except Exception:
                    pass
                log("↳ type=8 原消息反查成功：%s" % os.path.basename(str(p)))
                return p
        except Exception as exc:  # noqa: BLE001
            log("type=8 原消息反查异常（降级纯文本）：", repr(exc))
            try:
                log_warn("inbound", "type=8 原消息反查异常（降级纯文本）",
                         event="inbound.quote.reverse", exc=exc, chat=chat,
                         errType=type(exc).__name__, err=str(exc)[:160])
            except Exception:
                pass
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
        paths = [
            str(p) for p in (paths or [])
            if p and os.path.isfile(str(p)) and not is_video_path(p)
        ]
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
                        m.get("local_id"), svrid or "pending"))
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

            def _取一次():
                with _媒体类型锁("语音"):
                    return dl.download_voice(
                        username, local_id, save_dir=folder,
                        shard=msg.get("shard"), to_wav=True,
                    )

            # 微信 4.x 先写 message_*.db，media_*.db 的 VoiceInfo 常晚几百毫秒到几秒才可查。
            # 退避重试最多共 4 次（累计等待 2.7 秒）；sleep 必须在锁外，绝不持锁空等。
            path = _取一次()
            for 间隔 in (0.4, 0.8, 1.5):
                if path:
                    break
                time.sleep(间隔)
                path = _取一次()
            return path
        except Exception as e:
            log("语音落盘失败（降级为时长）：", repr(e))
            return None

    def _语音转写线程(msg, listener, meta):
        """后台下载 + 转写语音；失败用 [语音 X秒] 优雅降级，绝不阻塞监听。"""
        username = msg.get("username") or ""
        _voice_queued_ts = time.time()
        try:
            _voice_queued_ts = float(msg.get("_voice_queued_ts") or _voice_queued_ts)
        except (TypeError, ValueError, AttributeError):
            pass
        文 = ""
        try:
            with _媒体后台解析槽():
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
                else:
                    log_warn(
                        "inbound",
                        "语音落盘为空（降级为时长）",
                        event="media.voice_missing",
                        chat=username,
                        localId=msg.get("local_id"),
                    )
        except Exception:
            log("语音转写线程出错（降级为时长）：", traceback.format_exc(limit=2))
        try:
            m2 = dict(msg)
            m2["_voice_queued_ts"] = _voice_queued_ts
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
                with _媒体类型锁("视频"):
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
            with _媒体后台解析槽():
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

    _附件扫描缓存 = {}
    _附件扫描缓存锁 = threading.Lock()
    _附件扫描缓存TTL = 5.0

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

        expected_size = 0
        for _k in ("file_size", "filesize", "size", "total_len", "totallen", "file_len"):
            try:
                _v = int(msg.get(_k) or 0)
            except Exception:
                _v = 0
            if _v > 0:
                expected_size = _v
                break
        if expected_size <= 0:
            _raw = str(msg.get("content") or "")
            for _pat in (r"<totallen>\s*(\d+)\s*</totallen>",
                         r"<file_size>\s*(\d+)\s*</file_size>",
                         r"<filesize>\s*(\d+)\s*</filesize>"):
                _m = re.search(_pat, _raw, re.I)
                if _m:
                    try:
                        expected_size = int(_m.group(1))
                    except Exception:
                        expected_size = 0
                    if expected_size > 0:
                        break

        cache_key = (
            str(getattr(db, "account_dir", "") or ""),
            str(username or ""),
            local_id,
            fname.lower(),
            expected_size,
        )
        with _附件扫描缓存锁:
            _hit = _附件扫描缓存.get(cache_key)
            if _hit and _hit[0] > time.time():
                _cached = _hit[1]
                if _cached is None:
                    return None
                try:
                    if os.path.isfile(_cached) and os.path.getsize(_cached) > 0:
                        return _cached
                except OSError:
                    pass
            if _hit:
                _附件扫描缓存.pop(cache_key, None)

        def _月份目录(base, ref_ts):
            try:
                y, m = time.localtime(ref_ts)[:2]
            except Exception:
                y, m = time.localtime()[:2]
            out = []
            for _ in range(2):
                out.append("%04d-%02d" % (y, m))
                m -= 1
                if m <= 0:
                    m = 12
                    y -= 1
            return out

        def _文件名匹配(fn):
            if fn.lower() == fname.lower():
                return True
            stem, ext = os.path.splitext(fname)
            low_ext = ext.lower()
            s2, e2 = os.path.splitext(fn)
            if low_ext and e2.lower() == low_ext:
                return s2 == stem or re.sub(r"\s*[\(（]\d+[\)）]$", "", s2) == stem
            return False

        def _候选合格(full_f):
            try:
                if not os.path.isfile(full_f):
                    return False
                st = os.stat(full_f)
            except OSError:
                return False
            if st.st_size <= 0:
                return False
            if expected_size > 0 and int(st.st_size) != int(expected_size):
                return False
            if min_mtime and st.st_mtime < min_mtime:
                return False
            return True

        def _扫目录(root):
            found = []
            if not root or not os.path.isdir(root):
                return found
            for froot, _, ffiles in os.walk(root):
                for fn in ffiles:
                    if not _文件名匹配(fn):
                        continue
                    full_f = os.path.join(froot, fn)
                    if _候选合格(full_f):
                        found.append(full_f)
            return found

        def _扫微信文件目录():
            if not fname:
                return None
            try:
                acc_dir = getattr(db, "account_dir", "") or ""
                fbase = os.path.join(acc_dir, "msg", "file") if acc_dir else ""
                if not fbase or not os.path.isdir(fbase):
                    return None
                ref_ts = time.time()
                cands = []
                # 优先本月/上月 YYYY-MM 子目录，缩小同名文件跨群误配窗口。
                for _ym in _月份目录(fbase, ref_ts):
                    _mdir = os.path.join(fbase, _ym)
                    if os.path.isdir(_mdir):
                        cands.extend(_扫目录(_mdir))
                if not cands:
                    cands = _扫目录(fbase)
                if not cands:
                    return None
                if msg_ct > 0:
                    cands.sort(key=lambda p: (
                        abs(os.path.getmtime(p) - msg_ct),
                        -os.path.getmtime(p),
                    ))
                else:
                    cands.sort(key=os.path.getmtime, reverse=True)
                return cands[0]
            except Exception:
                return None

        def _带缓存扫描():
            res = _扫微信文件目录()
            with _附件扫描缓存锁:
                if res:
                    _附件扫描缓存[cache_key] = (time.time() + _附件扫描缓存TTL, res)
                else:
                    _附件扫描缓存.pop(cache_key, None)
                if len(_附件扫描缓存) > 200:
                    _now = time.time()
                    for _ck in [k for k, v in list(_附件扫描缓存.items()) if v[0] <= _now]:
                        _附件扫描缓存.pop(_ck, None)
                    while len(_附件扫描缓存) > 200:
                        _附件扫描缓存.pop(next(iter(_附件扫描缓存)), None)
            return res

        def _取一次():
            try:
                dl = _取媒体下载器()
                if local_id and hasattr(dl, "download_file"):
                    with _媒体类型锁("文件"):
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
                        if expected_size > 0 and int(os.path.getsize(p)) != int(expected_size):
                            log("附件落盘大小与消息声明不符，改走目录校验：%s" % os.path.basename(str(p)))
                        else:
                            return p
            except Exception:
                pass
            return _带缓存扫描()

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
            with _媒体后台解析槽():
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
            with _媒体后台解析槽():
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
    批点名 = {}             # batchId -> True（保序 dict，超 500 只淘汰旧项）
    批已发言 = {}           # batchId -> True（保序 dict，之后的 [不回] 不再记账）
    批已记 = {}             # batchId -> True（保序 dict，混合批多包只记一次）
    预热锁 = threading.Lock()
    已预热图 = OrderedDict()  # 保序记录已通知宿主预热的本地路径（防短时重复发 HTTP）

    def _预热看图(paths, img_type="图片", details=None, trace_id="", msg_id=""):
        """群批落盘后后台通知宿主预热看图：按每张图自身 wxKind 分组预热，避免混批串提示词。"""
        if not paths or CFG.get("看图", True) is False:
            return
        detail_by_path = {}
        for d in (details or []):
            if isinstance(d, dict) and d.get("path"):
                detail_by_path[str(d.get("path"))] = d
        待发 = []
        with 预热锁:
            for p in paths:
                sp = str(p or "").strip()
                if not sp or sp in 已预热图:
                    continue
                if len(已预热图) >= 500:
                    # 达到上限保序淘汰较旧一半，避免一次性全清导致短时重复预热风暴。
                    for _ in range(max(1, len(已预热图) // 2)):
                        try:
                            已预热图.popitem(last=False)
                        except Exception:
                            break
                已预热图[sp] = True
                待发.append(sp)
        if not 待发:
            return

        def _类型_for_detail(sp):
            d = detail_by_path.get(sp)
            kind = (d or {}).get("wxKind") if isinstance(d, dict) else ""
            if not kind:
                kind = wx_kind_for_image_type(img_type)
            if kind == "sticker":
                return "表情包"
            if kind == "doc_page":
                return "文档扫描页"
            return "图片"

        groups = {}
        for sp in 待发[:3]:
            t = _类型_for_detail(sp)
            groups.setdefault(t, []).append(sp)

        def _worker():
            with _http_bg_sem:
                for 类型, group in groups.items():
                    _t0 = time.time()
                    _ok = False
                    _err = ""
                    _status = 0
                    try:
                        payload = {
                            "图片": group,
                            "类型": 类型,
                        }
                        if trace_id:
                            payload["traceId"] = trace_id
                        if msg_id:
                            payload["msgId"] = msg_id
                        图片明细 = [
                            detail_by_path[p] for p in group if p in detail_by_path
                        ]
                        if 图片明细:
                            payload["图片明细"] = 图片明细
                        _r = _http_json_traced(
                            "/dsh-wechat-bridge/vision-prewarm", payload,
                            timeout=5, trace_id=trace_id)
                        _ok = bool((_r or {}).get("ok", True))
                        if isinstance(_r, dict):
                            _status = int(_r.get("httpStatus") or (200 if _r.get("ok", True) else 0))
                        if not _ok:
                            _err = str((_r or {}).get("说") or "prewarm_failed")[:160]
                    except Exception as _exc:
                        _err = str(_exc)[:160]
                    _cost = round((time.time() - _t0) * 1000.0, 1)
                    _fields = dict(trace=trace_id, event="vision.prewarm_req",
                                   msgId=msg_id, count=len(group), costMs=_cost,
                                   ok=_ok, httpStatus=_status, err=_err, kind=类型)
                    if _ok:
                        log_debug("inbound", "预热看图请求完成", **_fields)
                    else:
                        log_warn("inbound", "预热看图请求失败", **_fields)

        threading.Thread(target=_worker, daemon=True).start()
    # 2026-11-30：这四个数改成读配置（wechat-bridge-config.json / 设置页可调），
    # 原来写死 7 / 15 / 60 / 120。这里的数字只是配置没给时的兜底。
    def _批参数():
        return (
            CFG.get("批静默秒") if CFG.get("批静默秒") is not None else 7,     # 群安静这么多秒才打包
            CFG.get("批最短秒") if CFG.get("批最短秒") is not None else 30,    # 从这批第一条算起，至少攒够这么久
            CFG.get("批最长秒") if CFG.get("批最长秒") is not None else 90,    # 一直有人说话，最多等这么久
            CFG.get("批过期秒") if CFG.get("批过期秒") is not None else 120,   # 攒了两分钟还没人接着说，丢掉别回
        )

    def _入批(chat, username, 谁, 谁id, 文, at_me, ct, 图片待下, msg, raw, 引用图="", 图片类型="", 引用图类型="", 额外图列表=None, account_at=False, trace_id="", 封面图="", 封面图类型=""):
        图 = []
        图明细 = []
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
                    else:
                        ref = {}
                    图明细.append(build_image_detail(p, "sticker", sender=谁, ref=ref, raw=raw))
                else:
                    # 普通图片不再在 Python 侧盲升格为表情包，只记录尺寸候选特征，裁决权交给宿主 VLM。
                    _kind = wx_kind_for_image_type(图片类型 or 图片待下 or "图片")
                    图明细.append(build_image_detail(p, _kind, sender=谁))
            elif 图片待下 == "图片":
                # 微信图片落盘慢于入库时，记下待补捞信息，攒批出池前再尝试捞一次原图/缩略图。
                缩略待升级 = {"msg": msg, "username": username, "thumb": "", "kind": 图片类型 or "图片"}
                log("图片入批时未就绪，已登记出池前补捞（%s）" % chat)
        for _ep in (额外图列表 or []):
            if _ep and _ep not in 图:
                图.append(_ep)
                图明细.append(build_image_detail(
                    _ep, wx_kind_for_image_type(图片类型 or "图片"), sender=谁))
        # 卡片封面独立于「被引用图」：两者同时存在时都要保留，且各自按自己的类型出图明细。
        if 封面图 and 封面图 not in 图:
            图.append(封面图)
            图明细.append(build_image_detail(
                封面图, wx_kind_for_image_type(封面图类型 or "图片"), sender=谁))
        if 引用图 and 引用图 not in 图:
            图.append(引用图)
            if 引用图类型 == "表情包":
                ref = _表情引用条目(引用图)
                if ref:
                    表情引用.append(ref)
                    文 = append_sticker_ref(文, ref["handle"])
                else:
                    ref = {}
                图明细.append(build_image_detail(
                    引用图, "sticker", sender=谁, ref=ref, raw=raw, is_quote=True))
            else:
                图明细.append(build_image_detail(
                    引用图, wx_kind_for_image_type(引用图类型 or 图片类型 or "图片"),
                    sender=谁, is_quote=True))
        now = time.time()
        _msg_id = str((msg or {}).get("msg_id") or (msg or {}).get("local_id")
                      or (msg or {}).get("server_id") or "")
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
                "图明细": 图明细,
                "表情引用": 表情引用,
                "traceId": trace_id,
                "msgId": _msg_id,
                **({"缩略待升级": 缩略待升级} if 图片待下 and 缩略待升级 else {}),
            })
            if len(b["rows"]) > 100:
                b["rows"] = b["rows"][-100:]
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
        log_info("inbound", "入站受理入批", trace=trace_id, event="inbound.accept",
                 msgId=_msg_id, chat=chat, chatId=username, chatType="group",
                 sender=谁, mtype=str((msg or {}).get("type") or ""),
                 atMe=bool(at_me), imgCount=len(图))
        # 群批落盘即后台预热前 3 张不重复图片：攒批等待期间提前跑完看图写缓存，
        # 批触发时毫秒级命中（超过宿主单批 3 张上限的不预热，省额度）。
        with 批锁:
            _跳过预热 = _预热应跳过(chat, at_me, now, 批退避, 批乒乓态)
        if 图 and CFG.get("看图", True) is not False and not _跳过预热:
            with 批锁:
                _cur_b = 批.get(chat)
                _batch_imgs = image_paths_for((_cur_b or {}).get("rows") or [])
            _前3 = set(_batch_imgs[:3])
            _跳过预热图 = {缩略待升级["thumb"]} if (图片待下 == "图片" and 缩略待升级) else set()
            _主图 = [p for p in 图 if p in _前3 and p != 引用图 and p not in _跳过预热图]
            _引图 = [p for p in 图 if p in _前3 and p == 引用图]
            if _主图:
                _预热看图(
                    _主图, 图片类型 or 图片待下 or "图片",
                    details=[d for d in 图明细 if d.get("path") in _主图],
                    trace_id=trace_id, msg_id=_msg_id,
                )
            if _引图:
                _预热看图(
                    _引图, 引用图类型 or "图片",
                    details=[d for d in 图明细 if d.get("path") in _引图],
                    trace_id=trace_id, msg_id=_msg_id,
                )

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
                批已发言[batchId] = True
                if len(批已发言) > 500:
                    for _old_bid in list(批已发言.keys())[:-250]:
                        批已发言.pop(_old_bid, None)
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
            if _pp_tag is not None and CFG.get("AI乒乓防线", True):
                _pp_lim = int(CFG.get("AI乒乓上限", AI_PINGPONG_LIMIT))
                _pp_cool = float(CFG.get("AI乒乓冷却秒", AI_PINGPONG_COOL_SEC))
                _pp_after = record_pingpong_reply(
                    批乒乓态.get(chat), _pp_tag, now,
                    ai_limit=_pp_lim, cool_sec=_pp_cool,
                    keep_alive=bool(continue_chat))
                批乒乓态[chat] = _pp_after
        if _pp_after and float(_pp_after.get("muted_until") or 0) > now:
            _ka_max = max(0, int(AI_PINGPONG_MAX_KEEP_ALIVE))
            if continue_chat and not _pp_after.get("keep_alive") and int(_pp_after.get("keep_alive_used") or 0) >= _ka_max:
                log("AI 乒乓续聊拦截（%s）：已达续聊上限（%d/%d），强制停火 %.0f 秒" % (
                    chat, int(_pp_after.get("keep_alive_used") or 0), _ka_max,
                    float(_pp_after["muted_until"]) - now))
            else:
                log("AI 乒乓停火触发（%s）：已与标记 AI 号连续互聊满轮 → 进入 %.0f 秒停火冷却（主人发言或真人 @我 即解冻）" % (
                    chat, float(_pp_after["muted_until"]) - now))
        elif continue_chat and _pp_after and _pp_after.get("ai_streak"):
            _cnt = int(_pp_after.get("ai_streak") or 0)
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
                批已记[batchId] = True
                if len(批已记) > 500:
                    for _old_bid in list(批已记.keys())[:-250]:
                        批已记.pop(_old_bid, None)
            批连聊[chat] = 0
            批退避[chat] = backoff_after(int(批退避.get(chat) or 0), "不回")
            新 = int(批退避.get(chat) or 0)
        if backoff_active(新):
            _steps = min(20, max(1, 新 - BACKOFF_STREAK + 1))
            log("批反馈（%s）：连续 %d 批 [不回] → 最短等待 ×%.2f（上限 90 秒）"
                % (chat, 新, BACKOFF_FACTOR ** _steps))
        else:
            log("批反馈（%s）：连续 %d 批 [不回]（满 %d 批开始退避）" % (chat, 新, BACKOFF_STREAK))

    def _记续聊(chat, batchId=""):
        """宿主末尾收尾附带 [继续聊] 时，撤销刚挂上的乒乓停火冷却（受 AI_PINGPONG_MAX_KEEP_ALIVE 上限约束，不在此处双计计数）。"""
        if not chat or chat not in (CFG.get("批量群") or []):
            return
        with 批锁:
            st = 批乒乓态.get(chat)
            if isinstance(st, dict):
                used = int(st.get("keep_alive_used") or 0)
                max_ka = max(0, int(AI_PINGPONG_MAX_KEEP_ALIVE))
                if used < max_ka:
                    st["keep_alive"] = True
                    if float(st.get("muted_until") or 0) > time.time():
                        st["muted_until"] = 0.0
                        st["mute_kind"] = ""
                        st["keep_alive_used"] = used + 1
                        log("AI 乒乓续聊（%s）：收到末尾 [继续聊]，撤销本轮停火冷却（已连续续聊 %d/%d 次）" % (chat, used + 1, max_ka))
                else:
                    st["keep_alive"] = False
                    if float(st.get("muted_until") or 0) > time.time():
                        st["mute_kind"] = st.get("mute_kind") or "ai_list"
                    log("AI 乒乓续聊拦截（%s）：已达续聊上限（%d/%d），强制停火" % (chat, used, max_ka))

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

    _批执行器状态 = {"pool": None, "lock": threading.Lock()}

    def _取批执行器():
        with _批执行器状态["lock"]:
            if _批执行器状态["pool"] is None:
                _批执行器状态["pool"] = ThreadPoolExecutor(
                    max_workers=4, thread_name_prefix="wx-batch-send")
            return _批执行器状态["pool"]

    def _批结果可重试(r):
        if not isinstance(r, dict):
            return True
        if r.get("ok") is True:
            return False
        try:
            status = int(r.get("httpStatus") or r.get("status") or 0)
        except Exception:
            status = 0
        if status:
            return status >= 500 or status in (408, 425, 429)
        if (r.get("retryable") is False or r.get("retry") is False
                or r.get("重试") is False or r.get("可重试") is False
                or r.get("无需重传") or r.get("拒收") or r.get("永久失败")):
            return False
        return True

    def _批提交成功(chat, task, consumed_ids):
        with 批锁:
            if task.get("pp_clear"):
                批乒乓态.pop(chat, None)
            elif task.get("pp_next") is not None:
                批乒乓态[chat] = task.get("pp_next")
            batchId = str(task.get("batchId") or "")
            if batchId:
                批乒乓标签[batchId] = task.get("pp_tag") or {}
                if len(批乒乓标签) > 500:
                    for _old_bid in list(批乒乓标签.keys())[:-250]:
                        批乒乓标签.pop(_old_bid, None)
                if task.get("点名"):
                    批点名[batchId] = True
                    if len(批点名) > 500:
                        for _old_bid in list(批点名.keys())[:-250]:
                            批点名.pop(_old_bid, None)
            cur = 批.get(chat)
            if cur is not None:
                remain_rows = [
                    r for r in (cur.get("rows") or []) if id(r) not in consumed_ids
                ]
                if remain_rows:
                    cur["rows"] = remain_rows
                    cur["首"] = time.time()
                    cur["_在途"] = False
                    cur.pop("_在途开始", None)
                    cur["_频率已扣"] = False
                    cur["_重试"] = 0
                    cur["_下次重试"] = 0.0
                    cur.pop("_batchId", None)
                else:
                    批.pop(chat, None)

    def _批提交失败(chat, task, consumed_ids, retryable=True):
        now = time.time()
        max_retry = 3
        try:
            max_retry = max(0, int(CFG.get("批发送重试上限", 3)))
        except Exception:
            max_retry = 3
        scheduled = 0
        with 批锁:
            cur = 批.get(chat)
            if cur is None:
                return
            all_ids = {id(r) for r in (task.get("rows_all") or [])}
            fail_ids = all_ids - set(consumed_ids)
            attempt = int(cur.get("_重试") or 0) + 1
            if bool(retryable) and attempt <= max_retry:
                cur["rows"] = [
                    r for r in (cur.get("rows") or []) if id(r) not in consumed_ids
                ]
                cur["_在途"] = False
                cur.pop("_在途开始", None)
                cur["_重试"] = attempt
                cur["_下次重试"] = now + min(30.0, 2.0 ** attempt)
                cur["_频率已扣"] = True
                scheduled = attempt
            else:
                remaining = [
                    r for r in (cur.get("rows") or [])
                    if id(r) not in consumed_ids and id(r) not in fail_ids
                ]
                if remaining:
                    cur["rows"] = remaining
                    cur["首"] = now
                    cur["_在途"] = False
                    cur.pop("_在途开始", None)
                    cur["_频率已扣"] = False
                    cur["_重试"] = 0
                    cur["_下次重试"] = 0.0
                    cur.pop("_batchId", None)
                else:
                    批.pop(chat, None)
        if scheduled:
            log("⚠ 批量转发失败，保留批次等待重试（%s，第 %d/%d 次，%.0f 秒后）：%s" % (
                task.get("batchId") or "-", scheduled, max_retry,
                min(30.0, 2.0 ** scheduled), chat))
        elif bool(retryable):
            log("⚠ 批量转发重试达上限，丢弃旧批次（%s）：%s" % (
                task.get("batchId") or "-", chat))

    def _执行批发送(chat, task):
        trace = task.get("trace") or new_trace_id()
        rows = task.get("rows") or []
        rows_all = task.get("rows_all") or []
        consumed_ids = set()
        try:
            # 耗时图片补捞下沉到受控工作线程，不阻塞 _批线程 调度其它群。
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
                    _kind = wx_kind_for_image_type(_up.get("kind") or "图片")
                    _cur_details = list(_pr.get("图明细") or [])
                    if not any(isinstance(_d, dict) and _d.get("path") == _p_hd
                               for _d in _cur_details):
                        _cur_details.insert(0, build_image_detail(
                            _p_hd, _kind, sender=_pr.get("谁") or ""))
                    _pr["图明细"] = _cur_details
                    if not _pr.get("图型"):
                        _pr["图型"] = str(_up.get("kind") or "图片")
                    if not _is_thumb:
                        _pr.pop("缩略待升级", None)
                        log("图片出池前补捞成功：%s" % os.path.basename(_p_hd))
                    else:
                        log("图片出池前补捞到缩略图：%s" % os.path.basename(_p_hd))
                elif not _is_thumb:
                    _pr["图"] = [(_p_hd if _x == _old_t else _x) for _x in (_pr.get("图") or [])]
                    _upd_details = []
                    for _d in (_pr.get("图明细") or []):
                        if isinstance(_d, dict) and _d.get("path") == _old_t:
                            _nd = dict(_d)
                            _nd["path"] = _p_hd
                            if _nd.get("wxKind") == "image":
                                _nd["staticMemeCandidate"] = bool(
                                    is_static_meme_candidate(_p_hd))
                            _upd_details.append(_nd)
                        else:
                            _upd_details.append(_d)
                    _pr["图明细"] = _upd_details
                    for _ref in (_pr.get("表情引用") or []):
                        if isinstance(_ref, dict) and _ref.get("path") == _old_t:
                            _ref["path"] = _p_hd
                    _pr.pop("缩略待升级", None)
                    log("图片出池前已升级为高清图：%s" % os.path.basename(_p_hd))
            pkgs = plan_packages(rows, is_master)
            if not pkgs:
                _批提交成功(chat, task, {id(r) for r in rows_all})
                return
            mixed = len(pkgs) > 1 or (
                pkgs[0]["owner"] and len(pkgs[0]["rows"]) < len(rows))
            failed_retryable = False
            permanent_rejected = False
            for i, pk in enumerate(pkgs):
                pkg_rows = pk["rows"]
                _hint = hint_for(pk, mixed, self_nick=_本机账号信息()[0])
                if task.get("pp_tag") and task["pp_tag"].get("wrapup") and not pk.get("owner"):
                    _wrap_tip = "（已和群里标记 AI 号连续互聊多轮：觉得该收了就自然收尾或回 [不回]；正吵在兴头上还想接话，就在回复末尾附 [继续聊]（系统会自动剥离不发出），本轮不熄火。）"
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
                _包明细 = build_batch_image_details(pkg_rows, limit=3)
                _批_msg_ids = [
                    str(_pr.get("msgId") or "") for _pr in pkg_rows
                    if str(_pr.get("msgId") or "")
                ][:10]
                _批_msg_id = str((pkg_rows[-1] or {}).get("msgId") or "")
                _post_t0 = time.time()
                try:
                    r = _http_json_traced("/dsh-wechat-bridge/receive", {
                        "text": 正文,
                        "chat": chat,
                        "chatId": task.get("id") or "",
                        "chatType": "group",
                        "sender": 最后["谁"],
                        "senderId": 最后["sid"],
                        "batchSenders": batch_senders,
                        "atMe": pk["at_me"],
                        "selfNick": _本机账号信息()[0],
                        "startupGapContext": _gap_context_for_receive(
                            task.get("id") or "", chat, True, True),
                        "batchId": task.get("batchId") or "",
                        "图片": _包图片,
                        "图片类型": _批图型,
                        "图片明细": _包明细,
                        "表情引用": _批表情引用,
                        "traceId": trace,
                        "msgId": _批_msg_id,
                        "msgIds": _批_msg_ids,
                        "receivedAtMs": int(time.time() * 1000),
                    }, timeout=60 if _包图片 else 20, trace_id=trace)
                except Exception as exc:
                    r = {"ok": False, "说": "网络/异常: %s" % exc}
                if not isinstance(r, dict):
                    r = {"ok": False, "说": "not_dict"}
                ok = bool(r.get("ok"))
                _post_cost = round((time.time() - _post_t0) * 1000.0, 1)
                _post_err = "" if ok else str(r.get("说") or "not_ok")[:200]
                if ok:
                    log_info("inbound", "批量转发成功", trace=trace,
                             event="inbound.post", batchId=task.get("batchId") or "",
                             msgCount=len(pkg_rows), imgCount=len(_包图片),
                             costMs=_post_cost, ok=True, err="")
                else:
                    log_warn("inbound", "批量转发失败", trace=trace,
                             event="inbound.post", batchId=task.get("batchId") or "",
                             msgCount=len(pkg_rows), imgCount=len(_包图片),
                             costMs=_post_cost, ok=False, err=_post_err)
                if not ok:
                    if _批结果可重试(r):
                        failed_retryable = True
                        log("⚠ 批量没送进去（稍后重试）：%s ｜ %s" % (r.get("说"), chat))
                        break
                    permanent_rejected = True
                    consumed_ids.update(id(_sr) for _sr in pkg_rows)
                    log("⚠ 批量被宿主拒收（不重传）：%s ｜ %s" % (r.get("说"), chat))
                    break
                for _sr in pkg_rows:
                    consumed_ids.add(id(_sr))
                if i == 0:
                    log("批量转发（%d 条 / 跨 %.0f 秒）：%s" % (
                        len(pkg_rows), float(task.get("末") or 0) - float(task.get("首") or 0), chat))
                else:
                    log("外人点名：补一包（%d 条）：%s" % (len(pkg_rows), chat))
            if failed_retryable:
                _批提交失败(chat, task, consumed_ids, retryable=True)
                return
            _批提交成功(chat, task, {id(r) for r in rows_all})
            if mixed and not permanent_rejected:
                _skipped_rows = [r for r in rows if id(r) not in consumed_ids]
                if _skipped_rows:
                    _上报群友样本(chat, task.get("id") or "", _skipped_rows)
                log("混合批：主人 %d 行进 DSH，外人 %d 行只记日记（%s）" % (
                    len(pkgs[0]["rows"]), len(rows) - len(pkgs[0]["rows"]), chat))
        except Exception:
            log_exc("inbound", "批处理出错", trace=trace,
                    event="inbound.error", level="ERROR")
            try:
                _批提交失败(chat, task, consumed_ids, retryable=True)
            except Exception:
                pass

    def _批线程():
        _批trace = ""
        while not _stop_event.wait(2):
            try:
                now = time.time()
                基准静默, 基准最短, 基准最长, 过期秒 = _批参数()
                自适应 = bool(CFG.get("批自适应", True))
                for chat in list(批.keys()):
                    with 批锁:
                        b = 批.get(chat)
                        if not b:
                            continue
                        # 锁内拷贝快照，后续 pacing 不再读写可变 batch rows。
                        rows_snap = list(b["rows"])
                        近期 = list(批近期.get(chat) or [])
                        上次发言 = float(批上次发言.get(chat) or 0)
                        退避 = int(批退避.get(chat) or 0)
                        连聊 = int(批连聊.get(chat) or 0)
                        上次消息 = float(批上次消息.get(chat) or 0)
                        抖动 = float(b.get("jitter") or 0.0)
                        在途 = bool(b.get("_在途"))
                        重试次数 = int(b.get("_重试") or 0)
                        下次重试 = float(b.get("_下次重试") or 0.0)
                    if not b or 在途:
                        continue
                    闲 = now - float(b.get("末") or now)
                    长 = now - float(b.get("首") or now)
                    if 退避 and 上次消息 and now - 上次消息 >= BACKOFF_IDLE_RESET_SEC:
                        with 批锁:
                            批退避[chat] = 0
                        退避 = 0
                        log("批退避归零（%s）：群静默超过 15 分钟" % chat)
                    if 连聊 and 上次发言 and (now - 上次发言) > COOLDOWN_RESET_SEC:
                        with 批锁:
                            批连聊[chat] = 0
                        连聊 = 0
                    if 重试次数:
                        if now < 下次重试:
                            continue
                    else:
                        节奏 = batch_pacing(
                            rows_snap, now, 基准最短, 基准静默, 基准最长,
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
                        if not ((长 >= 最短秒 and 闲 >= 静默秒) or 长 >= 最长秒):
                            continue
                        if 闲 > 过期秒:
                            # 复检：锁间隙里如果又进了新消息，绝不能把新批误当过期丢掉。
                            with 批锁:
                                cur = 批.get(chat)
                                if (not cur or cur.get("_在途")
                                        or (now - float(cur.get("末") or 0)) <= 过期秒):
                                    expired_b = None
                                else:
                                    expired_b = 批.pop(chat, None)
                            if expired_b is None:
                                continue
                            if expired_b.get("rows"):
                                _上报群友样本(chat, expired_b.get("id") or "", expired_b["rows"])
                            log("批量过期（%.0f 秒没人说话）丢掉：%s" % (闲, chat))
                            continue
                    # 频率闸只在本批首次发送时扣一次，失败重试不重复扣减。
                    with 批锁:
                        _cur_b = 批.get(chat)
                        if not _cur_b or _cur_b.get("_在途"):
                            continue
                        _频率已扣 = bool(_cur_b.get("_频率已扣"))
                    if not _频率已扣:
                        if not 频率允许(chat):
                            continue
                        with 批锁:
                            _cur_b = 批.get(chat)
                            if not _cur_b or _cur_b.get("_在途"):
                                continue
                            _cur_b["_频率已扣"] = True
                    with 批锁:
                        b2 = 批.get(chat)
                        if not b2 or b2.get("_在途"):
                            continue
                        rows_all = list(b2.get("rows") or [])
                        if not rows_all:
                            continue
                        send_rows = rows_all[-20:]
                        b2["_在途"] = True
                        b2["_在途开始"] = time.time()
                        batchId = str(b2.get("_batchId") or "")
                        if not batchId:
                            batchId = "b-" + hashlib.md5(
                                ("%s|%.3f|%.3f" % (chat, b2["首"], now)).encode("utf-8")
                            ).hexdigest()[:12]
                            b2["_batchId"] = batchId
                        task = {
                            "rows_all": rows_all,
                            "rows": send_rows,
                            "首": b2.get("首") or now,
                            "末": b2.get("末") or now,
                            "id": b2.get("id") or "",
                            "now": now,
                            "trace": new_trace_id(),
                            "batchId": batchId,
                            "is_retry": 重试次数 > 0,
                        }
                    _批trace = task["trace"]
                    if not CFG.get("AI乒乓防线", True):
                        pp_blocked, pp_reason, pp_rem, pp_next, pp_tag = False, None, 0.0, None, {}
                        task["pp_clear"] = True
                        task["pp_next"] = None
                        task["pp_tag"] = {}
                    else:
                        _pp_accounts = CFG.get("AI乒乓账号") or frozenset()
                        _pp_limit = int(CFG.get("AI乒乓上限", AI_PINGPONG_LIMIT))
                        _pp_cool = float(CFG.get("AI乒乓冷却秒", AI_PINGPONG_COOL_SEC))
                        with 批锁:
                            _pp_prev = 批乒乓态.get(chat)
                        pp_blocked, pp_reason, pp_rem, pp_next, pp_tag = check_pingpong_gate(
                            _pp_prev, send_rows, now,
                            ai_accounts=_pp_accounts,
                            is_master_fn=is_master,
                            ai_limit=_pp_limit,
                            cool_sec=_pp_cool,
                            require_human_at_release=True)
                        task["pp_clear"] = False
                        task["pp_next"] = pp_next
                        task["pp_tag"] = pp_tag or {}
                        if pp_reason in ("expired", "master_release", "human_release"):
                            _rel_map = {
                                "expired": "停火冷却已满",
                                "master_release": "主人发言解冻",
                                "human_release": "真人插话解冻",
                            }
                            log("AI 乒乓停火解除（%s）：%s" % (
                                chat, _rel_map.get(pp_reason, pp_reason)))
                    if pp_blocked:
                        with 批锁:
                            if pp_next is not None:
                                批乒乓态[chat] = pp_next
                            cur = 批.get(chat)
                            if cur is not None:
                                all_ids = {id(r) for r in rows_all}
                                remain = [
                                    r for r in (cur.get("rows") or [])
                                    if id(r) not in all_ids
                                ]
                                if remain:
                                    cur["rows"] = remain
                                    cur["首"] = now
                                    cur["_在途"] = False
                                    cur.pop("_在途开始", None)
                                    cur["_频率已扣"] = False
                                    cur["_重试"] = 0
                                    cur["_下次重试"] = 0.0
                                    cur.pop("_batchId", None)
                                else:
                                    批.pop(chat, None)
                        if send_rows:
                            _上报群友样本(chat, task.get("id") or "", send_rows)
                        log("AI 乒乓停火（%s）：拦截与标记 AI 号的连续互聊（剩余冷却 %.0f 秒；主人发言或真人 @我 即解冻）" % (
                            chat, pp_rem))
                        continue
                    task["点名"] = any(bool(r.get("at")) for r in send_rows)
                    if 重试次数:
                        try:
                            _max_retry = max(0, int(CFG.get("批发送重试上限", 3)))
                        except Exception:
                            _max_retry = 3
                        log("批量重试（第 %d/%d 次）：%s" % (重试次数, _max_retry, chat))
                    try:
                        _取批执行器().submit(_执行批发送, chat, task)
                    except Exception:
                        _批提交失败(chat, task, set(), retryable=True)
                        log_exc("inbound", "批发送任务提交失败", trace=_批trace,
                                event="inbound.error", level="ERROR")
            except Exception:
                log_exc("inbound", "批处理出错", trace=_批trace,
                        event="inbound.error", level="ERROR")

    def _解析引用媒体(raw, username, 引用, 引用指纹, trace="", msg_id=""):
        """统一解析「引用了一张图片/一个表情包」：返回 (路径, 类型)。

        三个原分支（type8 表情包卡 / 普通卡 / 普通引用）共用同一实现；冷引用表情包命中
        本地缓存时直接复用；没有缓存时只要 refermsg 内层 XML 带 md5 或 URL 就尝试
        _保存表情包 补捞；彻底未命中时落带 trace/msgId 的 WARN，便于诊断冷引用链路。
        """
        if 引用 not in ("引用了一张图片", "引用了一个表情包"):
            return "", ""
        path = 找引用图(引用指纹, chat=username) or ""
        _内层特征 = {}
        if not path and 引用 == "引用了一个表情包":
            _ref_inner = _提取引用内层XML(raw)
            if _ref_inner:
                try:
                    _attrs = parse_emoji_attrs(_ref_inner)
                except Exception as exc:  # noqa: BLE001
                    _attrs = {}
                    try:
                        log_warn("inbound", "冷引用内层表情 XML 解析失败",
                                 trace=trace, event="inbound.quote.cold",
                                 exc=exc, msgId=msg_id, chat=username)
                    except Exception:
                        pass
                _内层特征 = {
                    "hasMd5": bool(_attrs.get("md5")),
                    "hasUrl": bool(_attrs.get("cdnurl") or _attrs.get("thumburl")),
                }
                if _内层特征["hasMd5"] or _内层特征["hasUrl"]:
                    _svrid = _提取svrid(引用指纹)
                    _meta = {"server_id": _svrid} if _svrid else None
                    path = _保存表情包(_ref_inner, _meta, username) or ""
                    if path:
                        try:
                            记引用图(引用指纹, path, svrid=_svrid, chat=username)
                        except Exception as exc:  # noqa: BLE001
                            try:
                                log_warn("inbound", "冷引用表情包补捞后登记引用缓存失败",
                                         trace=trace, event="inbound.quote.cold",
                                         exc=exc, msgId=msg_id, chat=username)
                            except Exception:
                                pass
                        try:
                            log_debug("inbound", "冷引用表情包补捞成功",
                                      trace=trace, event="inbound.quote.cold",
                                      msgId=msg_id, chat=username,
                                      path=os.path.basename(str(path)))
                        except Exception:
                            pass
        if not path and 引用 in ("引用了一张图片", "引用了一个表情包"):
            try:
                log_warn("inbound", "冷引用图片/表情包未命中本地缓存与反查",
                         trace=trace, event="inbound.quote.miss",
                         msgId=msg_id, chat=username, quote=引用,
                         keyCount=len(引用指纹 or []),
                         hasMd5=bool(_内层特征.get("hasMd5")),
                         hasUrl=bool(_内层特征.get("hasUrl")))
            except Exception:
                pass
        return path, ("表情包" if 引用 == "引用了一个表情包" else "图片")

    def on_message(msg, listener, _重投=False):
        _t0 = time.time()
        trace = new_trace_id()
        _msg0 = msg if isinstance(msg, dict) else {}
        _msg_id = str(_msg0.get("msg_id") or _msg0.get("local_id")
                      or _msg0.get("server_id") or "")

        def _skip(reason, **fields):
            try:
                log_debug("inbound", "入站跳过", trace=trace, event="inbound.skip",
                          msgId=_msg_id, skipReason=reason, **fields)
            except Exception:
                pass

        try:
            username = msg.get("username") or ""
            if not username:
                _skip("no_username")
                return
            mtype = msg.get("type") or ""
            raw = msg.get("content") or ""
            引用前缀 = ""
            图片待下 = ""
            图片类型 = ""
            引用图路径 = ""
            引用图类型 = ""
            封面图路径 = ""
            封面图类型 = ""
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
            # 耗时 I/O（短链展开 / 封面下载 / 引用媒体反查）延迟到纯内存过滤之后执行。
            _需展开短链 = False
            _待解析引用 = None
            _待下载封面 = None
            _引用值 = None
            _引用指纹 = []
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
                    _需展开短链 = True
                if mtype == "文件/链接/卡片":
                    # AppMsg 卡片（链接/公众号/B站/视频号/小程序/聊天记录/文件）转人话；
                    # type=57（引用）仍走原来的「引用正文」分支，不在这里抢。
                    卡片 = parse_appmsg_xml(raw)
                    引用, 引用指纹 = 引用正文(raw)
                    _引用值 = 引用
                    _引用指纹 = list(引用指纹 or [])
                    if 卡片 and 卡片.get("kind") == "emoji":
                        content = "（发来一个表情包）"
                        图片类型 = "表情包"
                        图片待下 = "表情包"
                        if _引用值 is not None:
                            _待解析引用 = (_引用值, _引用指纹)
                            引用前缀 = f"（{引用}）" if 引用 in ("引用了一张图片", "引用了一个表情包") else (f"（引用：{引用}）" if 引用 else "")
                    elif 卡片 and 卡片.get("kind") != "quote":
                        content = format_card_content(卡片)
                        _需展开短链 = True
                        if not _重投 and is_video_file_card(卡片):
                            视频文件待解析 = 卡片
                        elif not _重投 and is_readable_doc_card(卡片):
                            文档待解析 = 卡片
                        if 卡片.get("cover_url") and 卡片.get("kind") in ("finder", "link", "miniprogram"):
                            _待下载封面 = (卡片.get("cover_url"), 卡片.get("kind"))
                        if _引用值 is not None:
                            _待解析引用 = (_引用值, _引用指纹)
                            引用前缀 = f"（{引用}）" if 引用 in ("引用了一张图片", "引用了一个表情包") else (f"（引用：{引用}）" if 引用 else "")
                    else:
                        mt = re.search(r"<title>(.*?)</title>", raw, re.S)
                        body = clean_text(html.unescape(mt.group(1))) if mt else ""
                        _需展开短链 = True
                        if not _重投:
                            _ref_doc = _提取引用文档(raw)
                            if _ref_doc:
                                文档待解析 = _ref_doc["card"]
                                文档引用上下文 = {
                                    "body": body,
                                    "svrid": _ref_doc.get("svrid") or "",
                                    "quote_label": 引用 or "",
                                }
                        if _引用值 is not None:
                            _待解析引用 = (_引用值, _引用指纹)
                            content = body
                            引用前缀 = f"（{引用}）" if 引用 in ("引用了一张图片", "引用了一个表情包") else (f"（引用：{引用}）" if 引用 else "")
                        else:
                            content = body
            else:
                _skip("unsupported_type", mtype=str(mtype))
                return
            if not content or content.startswith("<"):
                _skip("empty_content", chat=username, mtype=str(mtype))
                return
            sender = msg.get("sender_username") or ""
            if _pat_from_id:
                # 微信 4.2 的拍一拍是 appmsg，sender_username 为空；
                # 用 patinfo 的 fromusername 回填，宿主才能认人 / 判主人。
                sender = _pat_from_id
            if _pat_from_id and _pat_from_id in 本机wxids():
                # 本机自己拍别人：别把自己的动作当成入站触发自言自语
                _skip("self_pat", chat=username)
                return
            if me and sender == me:
                # 自己发的：绝大多数是主人在电脑/手机上打字，不该回环。
                # 例外是「文件传输助手」—— 那是他给自己留的入口，可以当对话窗用；
                # 但我们自己刚发出去的那几条要跳过，否则会自问自答。
                if str(username) != "filehelper":
                    _skip("self_sent", chat=username)
                    return
                now = time.time()
                # 兜底：刚往外发完的这十几秒，文件传输助手里冒出来的都不当输入
                if now - STATE["last_send"] < 12:
                    _skip("self_recent_send", chat=username)
                    return
                if any(content == t and now - ts < 120 for (t, ts) in recently_sent):
                    _skip("self_recent_text", chat=username)
                    return
            create_time = float(msg.get("create_time") or 0)
            if create_time and create_time < START_TS - SKIP_OLDER:
                _skip("too_old", chat=username)
                return              # 启动之前的旧消息

            chat = display_name(username) or username
            if ONLY_CHATS and chat not in ONLY_CHATS:
                _skip("chat_filtered", chat=chat)
                return

            # 2026-11-29：去重键要带消息自己的 local_id —— 以前只有
            # 发送人+秒级 create_time+正文，同一秒里连发两条一样的话，第二条会被当成
            # 重复吞掉（21:16 主人连发 5 个「1」，只进来 3 条）。
            消息id = None
            for _id_key in ("local_id", "sort_seq", "msg_id", "server_id", "msg_svr_id"):
                _id_val = msg.get(_id_key)
                if _id_val is not None and str(_id_val).strip() != "":
                    消息id = _id_val
                    break
            # 长 raw 用完整原始报文（短链展开前）的短哈希，避免同秒多图/XML 前缀相同碰撞。
            _raw_for_key = str(raw or content or "")
            if len(_raw_for_key) > 60:
                _raw_tag = hashlib.md5(_raw_for_key.encode("utf-8", "replace")).hexdigest()[:12]
            else:
                _raw_tag = _raw_for_key
            key = "%s|%s|%s|%s|%s" % (username, sender, create_time, 消息id, _raw_tag)
            if not _重投:
                with _cache_lock:
                    if key in seen:
                        _skip("duplicate", chat=chat)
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
                _skip("blocked", chat=chat, chatType="group" if is_group else "private")
                return

            # 只记不接（支持整群/全局人/指定群人）：日记照写，但不转写、不入批、不进上下文、不叫醒
            if _block_action == "diary_only":
                if CFG["日记"]:
                    diary_append(chat, create_time, nickname or "某人", content)
                log("屏蔽规则(只记不接)：%s ｜ %s ｜ %s" % (chat, nickname or sender, (content or "（图）")[:40]))
                _skip("diary_only", chat=chat)
                return

            # 纯内存过滤全部通过后，才执行耗时 I/O：短链展开 / 封面下载 / 引用媒体 CDN+DB 反查。
            if str(username).endswith("@chatroom"):
                名片按需(username, content)
                content = translate_at_names(content, 群名片映射(username))
            if _需展开短链 and content:
                content = 展开B站短链(content)
            if _待下载封面 is not None:
                try:
                    _cover_url, _cover_kind = _待下载封面
                    _is_finder = _cover_kind == "finder"
                    _fdir = os.path.join(INBOUND_DIR, "finder" if _is_finder else "card_cover")
                    _fimg = download_media_thumb(_cover_url, _fdir)
                    if _fimg:
                        封面图路径 = _fimg
                        封面图类型 = "视频号封面" if _is_finder else "卡片封面"
                        图片类型 = 封面图类型
                        log("%s落盘：%s" % (封面图类型, os.path.basename(_fimg)))
                except Exception as _fe:
                    log("卡片封面下载跳过：", repr(_fe))
            if _待解析引用 is not None:
                引用图路径, 引用图类型 = _解析引用媒体(
                    raw, username, _待解析引用[0], _待解析引用[1],
                    trace=trace, msg_id=_msg_id)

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

            # 语音转写：放后台线程，失败用 [语音 X秒] 兜底；转完用 _重投 再走一遍
            # 后面的日记 / 批 / 上下文 / 入站逻辑（此时已过屏蔽、黑名单、去重）。
            if 语音待转写:
                _skip("background_voice", chat=chat)
                threading.Thread(
                    target=_语音转写线程,
                    args=(msg, listener, 语音meta or parse_voice_meta(raw)),
                    daemon=True,
                ).start()
                return

            if 视频待解析:
                _skip("background_video", chat=chat)
                threading.Thread(
                    target=_视频解析线程,
                    args=(msg, listener, 视频meta or parse_video_meta(raw)),
                    daemon=True,
                ).start()
                return

            if 视频文件待解析:
                _skip("background_video_file", chat=chat)
                threading.Thread(
                    target=_视频文件解析线程,
                    args=(msg, listener, 视频文件待解析),
                    daemon=True,
                ).start()
                return

            if 文档待解析:
                _skip("background_doc", chat=chat)
                threading.Thread(
                    target=_文档解析线程,
                    args=(msg, listener, 文档待解析, 文档引用上下文),
                    daemon=True,
                ).start()
                return

            # 群里的快捷命令（主人：/?、/状态、/静音、/新会话、/人设；群友/主人：用量）：
            # 跳过群日记、批量攒窗、频率闸与上下文拼接，直接秒送宿主（宿主侧再按身份锁与静音态处理）
            是快捷命令 = is_group and (not 图片待下) and is_fast_command(content, is_master=is_master(sender, nickname))

            # 群聊记日记 —— 不管点没点名都记，这是「群里的记忆」
            if is_group and CFG["日记"] and not 是快捷命令:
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
            )
            if account_at_me and not 是快捷命令:
                at_me = True
            if is_group and not 是快捷命令:
                # 拍一拍以解析结果为准；自己拍别人时正文可能出现自称，不能再按别名二次命中
                if not (系统事件 and 系统事件.get("kind") == "pat"):
                    _chat_aliases = resolve_chat_mention_aliases(
                        ALIASES,
                        CFG.get("人设点名映射"),
                        chat=chat,
                        chat_id=username,
                        is_master_sender=is_master(sender, nickname),
                    )
                    at_me = at_me or has_mention_alias(content, _chat_aliases)
                # 批量群：先攒着，等这段说完再一次交给它（见 _批线程）
                if chat in (CFG.get("批量群") or []):
                    _入批(chat, username, nickname or "群友", sender, (引用前缀 + content), at_me,
                          create_time, 图片待下, msg, raw, 引用图路径, 图片类型,
                          引用图类型, 额外图列表=附图列表, account_at=account_at_me,
                          trace_id=trace, 封面图=封面图路径, 封面图类型=封面图类型)
                    return
                # 不再要求「点名 / 主人 / 活跃群」才进来：群里任何消息都进，
                # 由模型自己决定插不插话。下面频率闸兜着，不会每条都回。
                # 所有人（含主人、点名）一律吃频率闸。
                if not 频率允许(chat):
                    _上报群友样本(chat, username, [{"sid": sender, "谁": nickname or "", "文": content}])
                    _skip("frequency", chat=chat)
                    return
                # 过期不接：读库常有一分钟以上的延迟，等读到的时候话题早翻页了。
                # 这种宁可沉默，也别把一分钟前的话再发一遍。
                if create_time:
                    龄 = time.time() - create_time
                    if _重投 and msg.get("_voice_queued_ts"):
                        try:
                            _voice_queued_ts = float(msg.get("_voice_queued_ts") or 0)
                        except (TypeError, ValueError):
                            _voice_queued_ts = 0.0
                        if _voice_queued_ts > 0:
                            # 重投语音按「进入后台转写前的原始延迟」判龄，正常的排队+听写
                            # 耗时不再把消息误判成过期；但极端滞后（>180 秒）仍按过期丢弃。
                            龄 = max(0.0, _voice_queued_ts - create_time)
                            if time.time() - _voice_queued_ts > 180:
                                龄 = time.time() - create_time
                    if 龄 > CFG.get("群过期秒", 90):
                        _上报群友样本(chat, username, [{"sid": sender, "谁": nickname or "", "文": content}])
                        log("群消息过期（%.0f 秒前的），不回：%s" % (龄, chat))
                        _skip("expired", chat=chat)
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
                # 新输入正文以「@非本机名」开头且没点到自己：明确提示别抢话，默认 [不回]。
                _at_other = re.match(r"^\s*[@＠]\s*([^\s\u2005]+)", str(content or ""))
                if not at_me and _at_other:
                    _at_name = str(_at_other.group(1) or "").strip()
                    _self_names = []
                    for _n in [self_nick] + list(account_names or []) + list(当前本机自称()):
                        _s = str(_n or "").strip()
                        if _s and _s not in _self_names:
                            _self_names.append(_s)
                    if _at_name and _at_name not in _self_names:
                        hint = hint[:-1] + "对方正在 @别人说话，没叫你默认回 [不回]。" + "）"
                if 引用前缀:
                    content = 引用前缀 + content
                content = (prefix or "") + hint + content
            elif 引用前缀:
                content = 引用前缀 + content

            # 图片 / 表情包：统一落盘传路径交给宿主（vision.js + DSH 账号通道）看图
            图片路径 = []
            图片明细 = []
            表情引用 = []
            _谁 = nickname or ("群里的人" if is_group else "对方")
            if 图片待下:
                p = _保存表情包(raw, msg, username) if 图片待下 == "表情包" else _保存图片(msg, username)
                if p:
                    图片路径 = [p]
                    if 图片待下 == "表情包":
                        ref = _表情引用条目(p, raw, kind="sticker")
                        if ref:
                            表情引用.append(ref)
                            content = append_sticker_ref(content, ref["handle"])
                        else:
                            ref = {}
                        图片明细.append(build_image_detail(
                            p, "sticker", sender=_谁, ref=ref, raw=raw))
                    else:
                        # 普通图片不再提前贴 [表情包#xxxxxxxx]；只记录尺寸候选特征交给宿主 VLM 裁决。
                        _kind = wx_kind_for_image_type(图片类型 or 图片待下 or "图片")
                        图片明细.append(build_image_detail(p, _kind, sender=_谁))
            # 引用的那张图或文档渲染图如果本地还留着，一起交给宿主去看图（不用重新下载）
            for _ap in 附图列表:
                if _ap and _ap not in 图片路径:
                    图片路径.append(_ap)
                    图片明细.append(build_image_detail(
                        _ap, wx_kind_for_image_type(图片类型 or "图片"), sender=_谁))
            # 卡片封面走独立变量，绝不与「被引用图」互踩（封面是卡片自己的，不是引用）。
            if 封面图路径 and 封面图路径 not in 图片路径:
                图片路径.append(封面图路径)
                图片明细.append(build_image_detail(
                    封面图路径, wx_kind_for_image_type(封面图类型 or "图片"), sender=_谁))
            if 引用图路径:
                if not 图片类型:
                    图片类型 = 引用图类型 or "图片"
                _引用是表情 = (引用图类型 == "表情包")
                _rref = None
                if _引用是表情:
                    for _x in 表情引用:
                        if isinstance(_x, dict) and _x.get("path") == 引用图路径:
                            _rref = _x
                            break
                    if not _rref:
                        _rref = _表情引用条目(引用图路径) or {}
                    if _rref and not any(
                            isinstance(x, dict) and x.get("handle") == _rref.get("handle")
                            for x in 表情引用):
                        表情引用.append(_rref)
                        content = append_sticker_ref(content, _rref["handle"])
                if 引用图路径 not in 图片路径:
                    图片路径.append(引用图路径)
                    if _引用是表情:
                        图片明细.append(build_image_detail(
                            引用图路径, "sticker", sender=_谁, ref=_rref or {},
                            raw=raw, is_quote=True))
                    else:
                        图片明细.append(build_image_detail(
                            引用图路径,
                            wx_kind_for_image_type(引用图类型 or 图片类型 or "图片"),
                            sender=_谁, is_quote=True))
                elif _引用是表情:
                    # 引用图已在本条图片路径里（例如就是本次消息的表情包）：校正已有明细。
                    _命中明细 = False
                    for _d in 图片明细:
                        if not (isinstance(_d, dict) and _d.get("path") == 引用图路径):
                            continue
                        _命中明细 = True
                        _d["wxKind"] = "sticker"
                        _d["isQuote"] = True
                        if not str(_d.get("handle") or "").strip() and _rref:
                            if _rref.get("handle"):
                                _d["handle"] = _rref["handle"]
                        if not str(_d.get("md5") or "").strip() and _rref:
                            if _rref.get("md5"):
                                _d["md5"] = _rref["md5"]
                    if not _命中明细:
                        图片明细.append(build_image_detail(
                            引用图路径, "sticker", sender=_谁, ref=_rref or {},
                            raw=raw, is_quote=True))

            log_info("inbound", "入站受理直发", trace=trace, event="inbound.accept",
                     msgId=_msg_id, chat=chat, chatId=username,
                     chatType="group" if is_group else "private",
                     mtype=str(mtype), imgCount=len(图片路径))
            LAST_CHAT["chat"] = chat
            LAST_CHAT["ts"] = time.time()
            _post_t0 = time.time()
            r = _http_json_traced("/dsh-wechat-bridge/receive", {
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
                "图片明细": 图片明细[:3],
                # 表情包短引用元数据：宿主据此建立「本聊天可复发表情包」表，
                # 并校验 path 必须在 stickers 目录内（防模型拿短号越权读文件）。
                "表情引用": 表情引用,
                "traceId": trace,
                "msgId": _msg_id,
                "receivedAtMs": int(time.time() * 1000),
            }, timeout=60 if 图片路径 else 20, trace_id=trace)
            if r.get("ok"):
                _post_cost = round((time.time() - _post_t0) * 1000.0, 1)
                log_info("inbound", "单条转发成功", trace=trace, event="inbound.post",
                         msgId=_msg_id, chat=chat, chatType="group" if is_group else "private",
                         msgCount=1, imgCount=len(图片路径), costMs=_post_cost, ok=True, err="")
                log("→ DSH（at=%s，图=%d）：%s ｜ %s ｜ raw=%s" % (
                    at_me, len(图片路径), chat, content[:40], raw[:80]))
            else:
                _post_cost = round((time.time() - _post_t0) * 1000.0, 1)
                log_warn("inbound", "单条转发失败", trace=trace, event="inbound.post",
                         msgId=_msg_id, chat=chat, chatType="group" if is_group else "private",
                         msgCount=1, imgCount=len(图片路径), costMs=_post_cost, ok=False,
                         err=str(r.get("说") or "not_ok")[:200])
                log("⚠ DSH 没收下：%s ｜ %s" % (r.get("说"), content[:40]))
        except Exception:
            log_exc("inbound", "处理消息出错", trace=trace, event="inbound.error",
                    level="ERROR")

    return {
        "_取媒体下载器": _取媒体下载器,
        "媒体类型锁": 媒体类型锁,
        "_媒体类型锁": _媒体类型锁,
        "_附件扫描缓存": _附件扫描缓存,
        "_图片后缀": _图片后缀,
        "_消息svrid": _消息svrid,
        "_表情引用条目": _表情引用条目,
        "_保存表情包": _保存表情包,
        "_保存图片": _保存图片,
        "_反查引用图": _反查引用图,
        "_持久化已发图片": _持久化已发图片,
        "_登记已发图片": _登记已发图片,
        "_保存语音": _保存语音,
        "_语音转写线程": _语音转写线程,
        "_保存视频": _保存视频,
        "_视频解析线程": _视频解析线程,
        "_保存附件文件": _保存附件文件,
        "_保存视频文件": _保存视频文件,
        "_视频文件解析线程": _视频文件解析线程,
        "_文档解析线程": _文档解析线程,
        "_预热看图": _预热看图,
        "_批参数": _批参数,
        "_入批": _入批,
        "_记发言": _记发言,
        "_记不回": _记不回,
        "_记续聊": _记续聊,
        "_应用桥接反馈": _应用桥接反馈,
        "_批线程": _批线程,
        "_执行批发送": _执行批发送,
        "_批提交成功": _批提交成功,
        "_批提交失败": _批提交失败,
        "_批结果可重试": _批结果可重试,
        "on_message": on_message,
        "媒体": 媒体,
        "媒体下载锁": 媒体下载锁,
        "批": 批,
        "批锁": 批锁,
        "批近期": 批近期,
        "批退避": 批退避,
        "批连聊": 批连聊,
        "批乒乓态": 批乒乓态,
        "批乒乓标签": 批乒乓标签,
        "批上次发言": 批上次发言,
        "批上次消息": 批上次消息,
        "批点名": 批点名,
        "批已发言": 批已发言,
        "批已记": 批已记,
        "预热锁": 预热锁,
        "已预热图": 已预热图,
    }


if "_取媒体下载器" not in globals():
    _取媒体下载器 = _lazy_proxy("_取媒体下载器")
if "_图片后缀" not in globals():
    _图片后缀 = _lazy_proxy("_图片后缀")
if "_消息svrid" not in globals():
    _消息svrid = _lazy_proxy("_消息svrid")
if "_表情引用条目" not in globals():
    _表情引用条目 = _lazy_proxy("_表情引用条目")
if "_保存表情包" not in globals():
    _保存表情包 = _lazy_proxy("_保存表情包")
if "_保存图片" not in globals():
    _保存图片 = _lazy_proxy("_保存图片")
if "_反查引用图" not in globals():
    _反查引用图 = _lazy_proxy("_反查引用图")
if "_持久化已发图片" not in globals():
    _持久化已发图片 = _lazy_proxy("_持久化已发图片")
if "_登记已发图片" not in globals():
    _登记已发图片 = _lazy_proxy("_登记已发图片")
if "_保存语音" not in globals():
    _保存语音 = _lazy_proxy("_保存语音")
if "_语音转写线程" not in globals():
    _语音转写线程 = _lazy_proxy("_语音转写线程")
if "_保存视频" not in globals():
    _保存视频 = _lazy_proxy("_保存视频")
if "_视频解析线程" not in globals():
    _视频解析线程 = _lazy_proxy("_视频解析线程")
if "_保存附件文件" not in globals():
    _保存附件文件 = _lazy_proxy("_保存附件文件")
if "_保存视频文件" not in globals():
    _保存视频文件 = _lazy_proxy("_保存视频文件")
if "_视频文件解析线程" not in globals():
    _视频文件解析线程 = _lazy_proxy("_视频文件解析线程")
if "_文档解析线程" not in globals():
    _文档解析线程 = _lazy_proxy("_文档解析线程")
if "_预热看图" not in globals():
    _预热看图 = _lazy_proxy("_预热看图")
if "_批参数" not in globals():
    _批参数 = _lazy_proxy("_批参数")
if "_入批" not in globals():
    _入批 = _lazy_proxy("_入批")
if "_记发言" not in globals():
    _记发言 = _lazy_proxy("_记发言")
if "_记不回" not in globals():
    _记不回 = _lazy_proxy("_记不回")
if "_记续聊" not in globals():
    _记续聊 = _lazy_proxy("_记续聊")
if "_应用桥接反馈" not in globals():
    _应用桥接反馈 = _lazy_proxy("_应用桥接反馈")
if "_批线程" not in globals():
    _批线程 = _lazy_proxy("_批线程")
if "on_message" not in globals():
    on_message = _lazy_proxy("on_message")

wx_config.register_sync_module(sys.modules[__name__])
