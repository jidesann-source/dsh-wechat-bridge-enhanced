# -*- coding: utf-8 -*-
"""微信富媒体解析 / 语音 / 系统事件 / 发图前保护（纯逻辑，可单测）。

这个模块刻意不 import 桥接主程序，也不做任何网络/剪贴板操作以外的事：
  - AppMsg（链接、小程序、聊天记录、文件、引用、普通卡片）解析
  - 撤回 / 拍一拍等系统消息还原
  - 语音时长解析 + 可插拔 STT（HTTP 注入，超时 12 秒，失败优雅降级）
  - 发图前「防白板」白底 RGB PNG 规范化
  - 发图期间的剪贴板纯文本保护

桥接主程序可以按需从这里 import，便于单独测试。所有失败路径都尽量返回
可降级的结果，绝不因为一张图、一条语音或一次通知把主循环拖死。
"""

from __future__ import annotations

import base64
import hashlib
import html
import ipaddress
import json
import os
import re
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import uuid
import wave
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections import deque
from contextlib import contextmanager
import wx_logger


def _mlog(level, msg, *, trace_id="", event="", **fields):
    """统一媒体日志出口：仅写 stderr 与日志文件，不污染 stdout。"""
    try:
        return wx_logger.emit(
            msg, level=level, mod="media", trace=trace_id, event=event,
            to_stderr=True, **fields,
        )
    except Exception:
        return ""

__all__ = [
    "parse_appmsg_xml",
    "clean_card_url",
    "bili_url_from_card",
    "tieba_url_from_card",
    "heybox_url_from_card",
    "resolve_bili_short_url",
    "format_card_content",
    "download_media_thumb",
    "parse_video_meta",
    "probe_video_duration",
    "extract_video_contact_sheet",
    "transcribe_local_video_audio",
    "clean_asr_hallucination",
    "analyze_local_video",
    "RecentMessageCache",
    "parse_system_event",
    "parse_voice_meta",
    "parse_emoji_attrs",
    "parse_emojiinfo_pb",
    "is_appmsg_type8_emoji",
    "STICKER_MAX_BYTES",
    "sticker_ref_id",
    "sticker_ref_marker",
    "append_sticker_ref",
    "is_allowed_sticker_url",
    "fetch_sticker_bytes",
    "transcribe_voice",
    "ANIMATED_GIF_MAX_BYTES",
    "VIDEO_EXTS",
    "MAX_OUTBOUND_VIDEO_BYTES",
    "is_video_path",
    "is_animated_gif",
    "is_animated_webp",
    "is_static_meme_candidate",
    "convert_to_wechat_sticker_gif",
    "prepare_image_for_paste",
    "clipboard_text_guard",
    "is_sent_image_message",
    "is_sent_video_message",
    "is_sent_media_message",
]

# 微信正文前经常带 wxid_xxx: 前缀，偶尔还带昵称/gh_ 前缀
_PREFIX_RE = re.compile(
    r"^\s*(?:wxid_[0-9A-Za-z_\-]+|gh_[0-9A-Za-z_\-]+|@[0-9A-Za-z_\-]+)\s*[:：]\s*",
    re.I,
)
_XML_START_RE = re.compile(r"<(?:msg|appmsg|sysmsg)\b", re.I)
_CDATA_RE = re.compile(r"<!\[CDATA\[(.*?)\]\]>", re.S)
_TAG_RE = re.compile(r"<[^>]*>")
_WS_RE = re.compile(r"\s+")
_BAD_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")

_VOICE_EXTS = {".wav", ".mp3", ".m4a", ".ogg", ".flac"}
_VOICE_MIME = {
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".ogg": "audio/ogg",
    ".flac": "audio/flac",
}
_STT_TIMEOUT = 12.0
_FFMPEG_TIMEOUT = 20.0
_STT_MAX_AUDIO_BYTES = 25 * 1024 * 1024
_STT_MAX_RESPONSE_BYTES = 1024 * 1024
_ORIG_URLOPEN = urllib.request.urlopen


# ---------------------------------------------------------------------------
# 文本 / XML 小工具
# ---------------------------------------------------------------------------

def _as_text(raw) -> str:
    """bytes / None / 任意对象 → 字符串；不抛异常。"""
    if raw is None:
        return ""
    if isinstance(raw, bytes):
        for enc in ("utf-8", "utf-8-sig", "gb18030"):
            try:
                return raw.decode(enc)
            except UnicodeDecodeError:
                continue
        return raw.decode("utf-8", "replace")
    return str(raw)


def _normalize_xml(raw) -> str:
    """去掉 BOM、wxid_xxx: 前缀，并尽量从第一个 XML 根标签开始。"""
    text = _as_text(raw).lstrip("\ufeff")
    if not text:
        return ""
    text = text.lstrip()
    # 前缀只可能出现在 XML 之前；不要误删正文里后面的 wxid_:
    m = _PREFIX_RE.match(text)
    if m:
        text = text[m.end():].lstrip()
    m = _XML_START_RE.search(text)
    if m and m.start() > 0:
        text = text[m.start():]
    return text


def _strip_cdata(text: str) -> str:
    return _CDATA_RE.sub(lambda m: m.group(1), text or "")


def _clean_fragment(value, max_len=None) -> str:
    """剥 CDATA / XML 标签 / HTML 实体，压空白。用于 title/des/template。"""
    s = _as_text(value)
    if not s:
        return ""
    s = _strip_cdata(s)
    s = re.sub(r"(?i)<br\s*/?>", " ", s)
    s = _TAG_RE.sub(" ", s)
    s = html.unescape(s)
    s = s.replace("\u2005", " ").replace("\xa0", " ")
    s = _BAD_CTRL_RE.sub("", s)
    s = _WS_RE.sub(" ", s).strip()
    if max_len is not None:
        s = s[:max(0, int(max_len))]
    return s


def _local_tag(el) -> str:
    tag = getattr(el, "tag", "")
    if not isinstance(tag, str):
        return ""
    return tag.rsplit("}", 1)[-1].lower()


def _find_tag_text(text: str, tag: str) -> str:
    """正则提取 <tag>...</tag> 的文本，容忍属性、大小写和换行。"""
    if not text:
        return ""
    pat = re.compile(
        r"<%s\b[^>]*>(.*?)</%s\s*>" % (re.escape(tag), re.escape(tag)),
        re.I | re.S,
    )
    m = pat.search(text)
    if not m:
        return ""
    return _clean_fragment(m.group(1))


def _find_all_tag_text(text: str, tag: str):
    if not text:
        return []
    pat = re.compile(
        r"<%s\b[^>]*>(.*?)</%s\s*>" % (re.escape(tag), re.escape(tag)),
        re.I | re.S,
    )
    return [_clean_fragment(m.group(1)) for m in pat.finditer(text)]


def _element_text(el) -> str:
    try:
        return _clean_fragment("".join(el.itertext()))
    except Exception:
        return ""


def _first_in_scope(scope, names) -> str:
    wanted = {n.lower() for n in names}
    # 先看 appmsg 直接子节点，避免被 refermsg / appinfo 里的同名标签抢走；
    # 找不到再退化为整棵子树搜索（appname 常在 appinfo 里）。
    try:
        for el in list(scope):
            if _local_tag(el) in wanted:
                txt = _element_text(el)
                if txt:
                    return txt
    except Exception:
        pass
    try:
        for el in scope.iter():
            if el is scope:
                continue
            if _local_tag(el) in wanted:
                txt = _element_text(el)
                if txt:
                    return txt
    except Exception:
        pass
    return ""


def _fields_by_et(text: str) -> dict:
    """ElementTree 正常解析；失败或字段缺失返回 {} / 部分字段。"""
    try:
        root = ET.fromstring(text)
    except Exception:
        return {}
    scope = root
    try:
        for el in root.iter():
            if _local_tag(el) == "appmsg":
                scope = el
                break
    except Exception:
        scope = root
    fields = {
        "type": _first_in_scope(scope, ("type",)),
        "title": _first_in_scope(scope, ("title",)),
        "des": _first_in_scope(scope, ("des", "description")),
        "url": _first_in_scope(scope, ("url",)),
        "sourcedisplayname": _first_in_scope(scope, ("sourcedisplayname",)),
        "appname": _first_in_scope(scope, ("appname",)),
        # 小程序 / B 站 / 贴吧 / 小黑盒分享卡片的跳转参数
        "pagepath": _first_in_scope(scope, ("pagepath",)),
        "appid": _first_in_scope(scope, ("appid",)),
        "thumburl": _first_in_scope(scope, ("thumburl",)),
        "fileext": _first_in_scope(scope, ("fileext",)),
    }
    return {k: v for k, v in fields.items() if v}


def _fields_by_regex(text: str) -> dict:
    """ET 失败时的稳健兜底：只看 appmsg 块（没有就全文）。"""
    scope = text
    m = re.search(r"<appmsg\b[^>]*>(.*?)</appmsg\s*>", text, re.I | re.S)
    if m:
        scope = m.group(1)
    return {
        "type": _find_tag_text(scope, "type"),
        "title": _find_tag_text(scope, "title"),
        "des": _find_tag_text(scope, "des") or _find_tag_text(scope, "description"),
        "url": _find_tag_text(scope, "url"),
        "sourcedisplayname": _find_tag_text(scope, "sourcedisplayname"),
        "appname": _find_tag_text(scope, "appname"),
        "pagepath": _find_tag_text(scope, "pagepath"),
        "appid": _find_tag_text(scope, "appid"),
        "thumburl": _find_tag_text(scope, "thumburl"),
        "fileext": _find_tag_text(scope, "fileext"),
    }


# ---------------------------------------------------------------------------
# AppMsg 解析
# ---------------------------------------------------------------------------

def _as_int(value, default=0) -> int:
    try:
        text = _as_text(value).strip()
        if not text:
            return default
        # 兼容 "<type>5</type>" 已清洗，以及偶发的 "5.0"
        return int(float(text))
    except Exception:
        return default


def _source_of(fields: dict) -> str:
    return fields.get("sourcedisplayname") or fields.get("appname") or ""


_MP_KEEP_PARAMS = {"__biz", "mid", "idx", "sn", "chksm"}
_BV_IN_URL_RE = re.compile(r"\b(BV[0-9A-Za-z]{10})\b")


def clean_card_url(raw_url) -> str:
    """清理微信卡片里的 URL：只留 http/https，精简公众号与 B 站追踪参数。"""
    u = _clean_fragment(raw_url)
    if not u:
        return ""
    try:
        parsed = urllib.parse.urlsplit(u)
    except Exception:
        return ""
    scheme = (parsed.scheme or "").lower()
    host = (parsed.hostname or "").lower()
    if scheme not in ("http", "https") or not host:
        return ""

    # 微信公众号文章：短链 /s/xxx 去掉全部追踪参数；长链 /s?... 保留定位与校验所需的 5 个核心参数（含 chksm）
    if host == "mp.weixin.qq.com":
        path = parsed.path or "/"
        if path.startswith("/s/") and len(path) > 3:
            return f"https://mp.weixin.qq.com{path}"
        qs = urllib.parse.parse_qsl(parsed.query, keep_blank_values=False)
        kept = [(k, v) for k, v in qs if k in _MP_KEEP_PARAMS]
        query = urllib.parse.urlencode(kept, safe="=")
        return urllib.parse.urlunsplit(("https", "mp.weixin.qq.com", path, query, ""))

    # B 站链接：视频归一成 /video/BV...，图文动态/专栏归一成 /opus/<id> 或 /read/cv<id>；短链去追踪参数
    if host in ("b23.tv", "bili2233.cn"):
        path = parsed.path or ""
        return urllib.parse.urlunsplit(("https", host, path, "", "")) if path and path != "/" else ""
    if host == "bilibili.com" or host.endswith(".bilibili.com"):
        bili_canon = _bili_canonical_from(u)
        if bili_canon:
            return bili_canon

    # 百度贴吧链接：归一成 https://tieba.baidu.com/p/<tid>
    tieba_canon = _tieba_canonical_from(u)
    if tieba_canon:
        return tieba_canon

    # 小黑盒链接：精简追踪参数，归一成 https://www.xiaoheihe.cn/app/bbs/link/<id>
    heybox_canon = _heybox_canonical_from(u)
    if heybox_canon:
        return heybox_canon

    # 其他 http/https 链接：去 fragment，过长则去掉 query 再截断
    clean = urllib.parse.urlunsplit((scheme, parsed.netloc, parsed.path, parsed.query, ""))
    if len(clean) > 260:
        no_q = urllib.parse.urlunsplit((scheme, parsed.netloc, parsed.path, "", ""))
        clean = no_q[:260]
    return clean


def format_card_content(card) -> str:
    """把 parse_appmsg_xml 的结果拼成发给模型的文本；链接/小程序卡片自动附带精简 URL。"""
    if not isinstance(card, dict):
        return ""
    summary = str(card.get("summary") or "").strip()
    if not summary:
        return ""
    kind = str(card.get("kind") or "").strip()
    if kind in ("link", "miniprogram", "card"):
        # 分享卡片的真实目标地址常藏在 weappinfo.pagepath 或带追踪参数的 url 里；
        # 优先归一 B 站 / 贴吧 / 小黑盒标准链接，便于宿主 buildMediaToolHint 精准命中。
        links = []
        for fn in (bili_url_from_card, tieba_url_from_card, heybox_url_from_card):
            picked = fn(card)
            if picked and picked not in links:
                links.append(picked)
        url = clean_card_url(card.get("url"))
        if url and url not in links:
            links.append(url)
        for link in links:
            if link and link not in summary:
                return f"{summary} 链接：{link}"
    return summary


_BILI_BV_RE = re.compile(r"(?<![0-9A-Za-z])BV[0-9A-Za-z]{10}(?![0-9A-Za-z])")
_BILI_AID_RE = re.compile(
    r"(?:^|[?&])(?:aid|avid)=(\d+)(?=$|[^0-9])", re.I)
_BILI_SHORT_RE = re.compile(
    r"(?:https?://)?((?:b23\.tv|bili2233\.cn)/[^\s\"'<>）)]+)", re.I)
_BILI_LONG_RE = re.compile(
    r"(?:https?://)?(?:(?:www|m)\.)?(bilibili\.com/video/[^\s\"'<>）)]+)", re.I)
_BILI_OPUS_URL_RE = re.compile(
    r"(?:https?://)?(?:(?:www|m)\.)?bilibili\.com/(?:opus|dynamic)/(\d{6,})(?=$|[/?#&\s\"'<>）)])",
    re.I,
)
_BILI_TDYN_URL_RE = re.compile(
    r"(?:https?://)?t\.bilibili\.com/(\d{6,})(?=$|[/?#&\s\"'<>）)])",
    re.I,
)
_BILI_CV_URL_RE = re.compile(
    r"(?:https?://)?(?:(?:www|m)\.)?bilibili\.com/read/(?:cv(\d{1,12})|mobile/(\d{1,12}))(?=$|[/?#&\s\"'<>）)])",
    re.I,
)
_BILI_CV_MOBILE_QS_RE = re.compile(
    r"(?:https?://)?(?:(?:www|m)\.)?bilibili\.com/read/mobile\?[^\s\"'<>）)]*?\bid=(\d{1,12})(?=$|[&#\s\"'<>）)])",
    re.I,
)
_BILI_PAGEPATH_OPUS_RE = re.compile(
    r"(?:opus|dynamic)[^?#]*?(?:[?&](?:id|opus_id|opusId|dyn_id|dynamic_id)=|/)(\d{6,})(?=$|[^0-9])",
    re.I,
)
_BILI_PAGEPATH_CV_RE = re.compile(
    r"(?:read|article)[^?#]*?(?:[?&](?:id|cvid)=|/?cv)(\d{1,12})(?=$|[^0-9])",
    re.I,
)
_BILI_HOST_HINTS = ("bilibili.com", "b23.tv", "bili2233.cn")
_BILI_SOURCE_HINTS = ("哔哩哔哩", "bilibili", "b站")
_BILI_TRAILING = ".,;，。；、"


def _card_looks_like_bili(card: dict) -> bool:
    for key in ("source", "sourcedisplayname", "appname", "summary", "url", "pagepath"):
        val = str(card.get(key) or "").lower()
        if any(h in val for h in _BILI_HOST_HINTS) or any(h in val for h in _BILI_SOURCE_HINTS):
            return True
    return False


_TIEBA_HOSTS = ("tieba.baidu.com", "wapp.baidu.com", "tiebac.baidu.com", "jump2.bdimg.com")
_TIEBA_SOURCE_HINTS = ("贴吧", "百度贴吧", "tieba")
_TIEBA_P_PATH_RE = re.compile(r"^/p/(\d{5,15})(?:/|$)", re.I)
_TIEBA_URL_IN_TEXT_RE = re.compile(
    r"(?:https?://)?(?:tieba\.baidu\.com|wapp\.baidu\.com|tiebac\.baidu\.com|jump2\.bdimg\.com)/p/(\d{5,15})(?=$|[/?#&\s\"'<>）)])",
    re.I,
)
_TIEBA_PAGEPATH_TID_RE = re.compile(
    r"(?:^|[?&/])(?:tid|kz|thread_id|threadId)=(\d{5,15})(?=$|[^0-9])",
    re.I,
)

_HEYBOX_HOSTS = ("xiaoheihe.cn", "www.xiaoheihe.cn", "api.xiaoheihe.cn", "bbs.xiaoheihe.cn", "m.xiaoheihe.cn")
_HEYBOX_SOURCE_HINTS = ("小黑盒", "heybox", "xiaoheihe")
_HEYBOX_LINK_PATH_RE = re.compile(r"^/(?:app/)?bbs/link/(\d{5,15})(?:/|$)", re.I)
_HEYBOX_LINK_ID_RE = re.compile(
    r"(?:^|[?&])(?:link_id|linkId)=(\d{5,15})(?=$|[^0-9])",
    re.I,
)


def _is_tieba_host(host: str) -> bool:
    h = str(host or "").lower()
    return h in _TIEBA_HOSTS or h.endswith(".tieba.baidu.com")


def _tieba_canonical_from(url) -> str:
    try:
        parsed = urllib.parse.urlsplit(str(url or ""))
    except Exception:
        return ""
    host = (parsed.hostname or "").lower()
    if not _is_tieba_host(host):
        return ""
    m = _TIEBA_P_PATH_RE.match(parsed.path or "")
    if m:
        return f"https://tieba.baidu.com/p/{m.group(1)}"
    qs = urllib.parse.parse_qs(parsed.query or "")
    for key in ("kz", "tid", "thread_id"):
        val = (qs.get(key) or [""])[0].strip()
        if val.isdigit() and 5 <= len(val) <= 15:
            return f"https://tieba.baidu.com/p/{val}"
    return ""


def _card_looks_like_tieba(card: dict) -> bool:
    for key in ("source", "sourcedisplayname", "appname", "summary", "url", "pagepath"):
        val = str(card.get(key) or "").lower()
        if any(h in val for h in _TIEBA_HOSTS) or any(h in val for h in _TIEBA_SOURCE_HINTS):
            return True
    return False


def tieba_url_from_card(card) -> str:
    """从微信分享卡片里提取标准百度贴吧帖子链接 https://tieba.baidu.com/p/<tid>。"""
    if not isinstance(card, dict):
        return ""
    canon = _tieba_canonical_from(card.get("url"))
    if canon:
        return canon
    pagepath = urllib.parse.unquote(str(card.get("pagepath") or ""))
    if pagepath:
        m = _TIEBA_URL_IN_TEXT_RE.search(pagepath)
        if m:
            return f"https://tieba.baidu.com/p/{m.group(1)}"
        if _card_looks_like_tieba(card):
            m = _TIEBA_PAGEPATH_TID_RE.search(pagepath)
            if m:
                return f"https://tieba.baidu.com/p/{m.group(1)}"
    for key in ("title", "des"):
        txt = urllib.parse.unquote(str(card.get(key) or ""))
        m = _TIEBA_URL_IN_TEXT_RE.search(txt)
        if m:
            return f"https://tieba.baidu.com/p/{m.group(1)}"
    return ""


def _is_heybox_host(host: str) -> bool:
    h = str(host or "").lower()
    return h in _HEYBOX_HOSTS or h.endswith(".xiaoheihe.cn")


def _heybox_canonical_from(url) -> str:
    try:
        parsed = urllib.parse.urlsplit(str(url or ""))
    except Exception:
        return ""
    host = (parsed.hostname or "").lower()
    if not _is_heybox_host(host):
        return ""
    m = _HEYBOX_LINK_PATH_RE.match(parsed.path or "")
    if m:
        return f"https://www.xiaoheihe.cn/app/bbs/link/{m.group(1)}"
    qs = urllib.parse.parse_qs(parsed.query or "")
    for key in ("link_id", "linkId"):
        val = (qs.get(key) or [""])[0].strip()
        if val.isdigit() and 5 <= len(val) <= 15:
            return f"https://www.xiaoheihe.cn/app/bbs/link/{val}"
    return ""


def _card_looks_like_heybox(card: dict) -> bool:
    for key in ("source", "sourcedisplayname", "appname", "summary", "url", "pagepath"):
        val = str(card.get(key) or "").lower()
        if "xiaoheihe.cn" in val or any(h in val for h in _HEYBOX_SOURCE_HINTS):
            return True
    return False


def heybox_url_from_card(card) -> str:
    """从微信分享卡片里提取规范小黑盒帖子链接 https://www.xiaoheihe.cn/app/bbs/link/<id>。"""
    if not isinstance(card, dict):
        return ""
    canon = _heybox_canonical_from(card.get("url"))
    if canon:
        return canon
    pagepath = urllib.parse.unquote(str(card.get("pagepath") or ""))
    if pagepath and _card_looks_like_heybox(card):
        m = _HEYBOX_LINK_ID_RE.search(pagepath)
        if m:
            return f"https://www.xiaoheihe.cn/app/bbs/link/{m.group(1)}"
        m = re.search(r"/link/(\d{5,15})(?=$|[^0-9])", pagepath, re.I)
        if m:
            return f"https://www.xiaoheihe.cn/app/bbs/link/{m.group(1)}"
    return ""


def bili_url_from_card(card) -> str:
    """从微信分享卡片里还原标准 B 站视频或图文链接；没有则返回空串。

    依次看 ``url / pagepath / title / des``（pagepath 先 URL 解码）：
      - ``BV[0-9A-Za-z]{10}`` → ``https://www.bilibili.com/video/BV...``
      - ``aid=123`` / ``avid=123`` → ``https://www.bilibili.com/video/av123``
        （仅 pagepath 或明确 B 站域名上下文；普通卡片的 ``paid=5`` 绝不当 aid）
      - ``opus/<id>`` / ``t.bilibili.com/<id>`` / ``dynamic/<id>`` → ``https://www.bilibili.com/opus/<id>``
      - ``read/cv<id>`` / ``read/mobile?id=<id>`` → ``https://www.bilibili.com/read/cv<id>``
      - B 站小程序 ``pagepath`` 里的 ``opus`` / ``dynamic`` / ``article`` ID 同样归一
      - ``b23.tv/...`` / ``bili2233.cn/...`` / ``bilibili.com/video/...`` 原样归一
    """
    if not isinstance(card, dict):
        return ""
    pagepath = urllib.parse.unquote(str(card.get("pagepath") or ""))
    is_bili_card = _card_looks_like_bili(card)
    fields = (
        (card.get("url"), False, False),
        (pagepath, True, True),
        (card.get("title"), False, False),
        (card.get("des"), False, False),
    )
    for raw, aid_allowed, is_pagepath in fields:
        text = urllib.parse.unquote(str(raw or ""))
        if not text:
            continue
        m = _BILI_BV_RE.search(text)
        if m:
            return f"https://www.bilibili.com/video/{m.group(0)}"
        lower = text.lower()
        if aid_allowed or any(hint in lower for hint in _BILI_HOST_HINTS):
            m = _BILI_AID_RE.search(text)
            if m:
                return f"https://www.bilibili.com/video/av{m.group(1)}"
        m = _BILI_OPUS_URL_RE.search(text)
        if m:
            return f"https://www.bilibili.com/opus/{m.group(1)}"
        m = _BILI_TDYN_URL_RE.search(text)
        if m:
            return f"https://www.bilibili.com/opus/{m.group(1)}"
        m = _BILI_CV_URL_RE.search(text)
        if m:
            cv_id = m.group(1) or m.group(2)
            return f"https://www.bilibili.com/read/cv{cv_id}"
        m = _BILI_CV_MOBILE_QS_RE.search(text)
        if m:
            return f"https://www.bilibili.com/read/cv{m.group(1)}"
        if is_pagepath and is_bili_card:
            m = _BILI_PAGEPATH_OPUS_RE.search(text)
            if m:
                return f"https://www.bilibili.com/opus/{m.group(1)}"
            m = _BILI_PAGEPATH_CV_RE.search(text)
            if m:
                return f"https://www.bilibili.com/read/cv{m.group(1)}"
        m = _BILI_SHORT_RE.search(text)
        if m:
            link = re.split(r"[?#]", m.group(1).rstrip(_BILI_TRAILING), 1)[0]
            return "https://" + link
        m = _BILI_LONG_RE.search(text)
        if m:
            link = re.split(r"[?#]", m.group(1).rstrip(_BILI_TRAILING), 1)[0]
            return "https://www." + link
    return ""


_BILI_SHORT_HOSTS = ("b23.tv", "bili2233.cn")
_BILI_REDIRECT_SUFFIX = ".bilibili.com"
_RE_BILI_AV_IN_URL = re.compile(r"/video/av(\d+)", re.I)
_RE_BILI_OPUS_PATH = re.compile(r"^/(?:opus|dynamic)/(\d{6,})(?:/|$)", re.I)
_RE_BILI_TDYN_PATH = re.compile(r"^/(\d{6,})(?:/|$)")
_RE_BILI_CV_PATH = re.compile(r"^/read/(?:cv(\d{1,12})|mobile/(\d{1,12}))(?:/|$)", re.I)


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """只把 3xx 的 Location 交回来，绝不自动跟跳（防内网 / SSRF 跳转）。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _is_bili_short_host(host) -> bool:
    return str(host or "").lower() in _BILI_SHORT_HOSTS


def _is_bili_redirect_host(host) -> bool:
    host = str(host or "").lower()
    return (
        host in _BILI_SHORT_HOSTS
        or host == "bilibili.com"
        or host.endswith(_BILI_REDIRECT_SUFFIX)
    )


def _bili_url_basic_ok(url, short_only=False) -> bool:
    """校验 http/https、无 userinfo、标准端口；入口短链额外要求 host 是 b23/bili2233。"""
    try:
        parsed = urllib.parse.urlsplit(str(url or ""))
    except Exception:
        return False
    scheme = (parsed.scheme or "").lower()
    host = (parsed.hostname or "").lower()
    if scheme not in ("http", "https") or not host or "@" in parsed.netloc:
        return False
    try:
        port = parsed.port
    except Exception:
        return False
    if scheme == "http":
        if port not in (None, 80):
            return False
    elif port not in (None, 443):
        return False
    return _is_bili_short_host(host) if short_only else _is_bili_redirect_host(host)


def _header_location(resp) -> str:
    """从响应 / HTTPError 里只读 Location 头，不碰正文。"""
    headers = getattr(resp, "headers", None)
    if headers is not None:
        for key in ("Location", "location"):
            try:
                val = headers.get(key)
            except Exception:
                val = None
            if val:
                if isinstance(val, bytes):
                    try:
                        val = val.decode("utf-8", "ignore")
                    except Exception:
                        val = ""
                val = str(val).strip()
                if val:
                    return val
    for meth in ("getheader", "get"):
        fn = getattr(resp, meth, None)
        if not callable(fn):
            continue
        try:
            val = fn("Location")
        except Exception:
            val = None
        if val:
            return str(val).strip()
    return ""


def _bili_canonical_from(url) -> str:
    """把已校验的 B 站地址归一成规范视频或图文地址。

    支持：
      - ``/video/BV...`` / ``/video/av...`` → ``https://www.bilibili.com/video/...``
      - ``/opus/<id>`` / ``t.bilibili.com/<id>`` / ``/dynamic/<id>`` → ``https://www.bilibili.com/opus/<id>``
      - ``/read/cv<id>`` / ``/read/mobile/<id>`` / ``/read/mobile?id=<id>`` → ``https://www.bilibili.com/read/cv<id>``
    """
    try:
        parsed = urllib.parse.urlsplit(str(url or ""))
    except Exception:
        return ""
    host = (parsed.hostname or "").lower()
    if not _is_bili_redirect_host(host):
        return ""
    text = urllib.parse.unquote(str(url or ""))
    m = _BV_IN_URL_RE.search(text)
    if m:
        return "https://www.bilibili.com/video/" + m.group(1)
    m = _RE_BILI_AV_IN_URL.search(text)
    if m:
        return "https://www.bilibili.com/video/av" + m.group(1)
    path = parsed.path or ""
    m = _RE_BILI_OPUS_PATH.match(path)
    if m:
        return "https://www.bilibili.com/opus/" + m.group(1)
    if host == "t.bilibili.com":
        m = _RE_BILI_TDYN_PATH.match(path)
        if m:
            return "https://www.bilibili.com/opus/" + m.group(1)
    m = _RE_BILI_CV_PATH.match(path)
    if m:
        cv_id = m.group(1) or m.group(2)
        return "https://www.bilibili.com/read/cv" + cv_id
    if path.rstrip("/").lower() == "/read/mobile":
        qs = urllib.parse.parse_qs(parsed.query or "")
        raw_id = (qs.get("id") or [""])[0]
        if raw_id and raw_id.isdigit():
            return "https://www.bilibili.com/read/cv" + raw_id
    return ""


def resolve_bili_short_url(url, timeout=3.5, opener=None, trace_id="") -> str:
    """把 ``b23.tv`` / ``bili2233.cn`` 短链展开成规范 B 站视频地址。

    安全约束：
      - 只接受 host 为 b23.tv / bili2233.cn 的 http(s) 短链，且无 userinfo、标准端口；
      - 用禁止自动跳转的 HTTPRedirectHandler，只读 Location，最多跟 2 跳；
      - 每跳目标 host 仅允许 b23.tv / bili2233.cn / *.bilibili.com；
      - 任何网络异常 / 超时 / 校验失败都原样返回短链，绝不抛错或卡死。
    """
    _t0 = time.time()
    original = str(url or "").strip()
    if not original or not _bili_url_basic_ok(original, short_only=True):
        _mlog("DEBUG", "B站短链无需展开", trace_id=trace_id, event="media.bili_resolve",
              httpStatus=0, costMs=round((time.time() - _t0) * 1000.0, 1))
        return original

    open_fn = None
    if opener is not None:
        open_fn = getattr(opener, "open", None) or opener
        if not callable(open_fn):
            return original
    if open_fn is None:
        try:
            open_fn = urllib.request.build_opener(_NoRedirectHandler()).open
        except Exception:
            return original

    current = original
    for _ in range(2):
        location = ""
        resp = None
        _http_status = 0
        try:
            req = urllib.request.Request(
                current,
                method="HEAD",
                headers={
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) DSH-WeChat-Bridge",
                    "Accept": "*/*",
                },
            )
            try:
                resp = open_fn(req, timeout=float(timeout))
            except urllib.error.HTTPError as exc:
                # 禁止自动跳转后，3xx 会以 HTTPError 形式冒出来，Location 仍在响应头里。
                _http_status = int(getattr(exc, "code", 0) or 0)
                location = _header_location(exc)
                try:
                    exc.close()
                except Exception:
                    pass
                resp = None
            if resp is not None:
                try:
                    location = _header_location(resp)
                    if not location:
                        try:
                            final_url = str(resp.geturl() or "").strip()
                        except Exception:
                            final_url = ""
                        if final_url and final_url != current:
                            location = final_url
                finally:
                    try:
                        resp.close()
                    except Exception:
                        pass
        except Exception as exc:
            _mlog("WARN", "B站短链展开异常", trace_id=trace_id, event="media.bili_resolve",
                  httpStatus=_http_status, errType=type(exc).__name__, err=str(exc)[:160],
                  costMs=round((time.time() - _t0) * 1000.0, 1))
            return original

        if not location:
            _mlog("WARN", "B站短链展开失败：无 Location", trace_id=trace_id,
                  event="media.bili_resolve", httpStatus=_http_status, err="no_location",
                  costMs=round((time.time() - _t0) * 1000.0, 1))
            return original
        try:
            nxt = urllib.parse.urljoin(current, location)
        except Exception:
            _mlog("WARN", "B站短链展开失败：URL 拼接异常", trace_id=trace_id,
                  event="media.bili_resolve", httpStatus=_http_status, err="urljoin_error",
                  costMs=round((time.time() - _t0) * 1000.0, 1))
            return original
        if not _bili_url_basic_ok(nxt):
            _mlog("WARN", "B站短链展开失败：跳转目标不在白名单", trace_id=trace_id,
                  event="media.bili_resolve", httpStatus=_http_status, err="host_rejected",
                  costMs=round((time.time() - _t0) * 1000.0, 1))
            return original
        current = nxt
        canonical = _bili_canonical_from(current)
        if canonical:
            _mlog("DEBUG", "B站短链展开成功", trace_id=trace_id, event="media.bili_resolve",
                  httpStatus=_http_status, costMs=round((time.time() - _t0) * 1000.0, 1))
            return canonical
    _mlog("WARN", "B站短链展开超过跳转上限", trace_id=trace_id, event="media.bili_resolve",
          httpStatus=0, err="too_many_hops",
          costMs=round((time.time() - _t0) * 1000.0, 1))
    return original


def _fmt_duration(sec: int) -> str:
    sec = max(0, int(sec or 0))
    if sec <= 0:
        return ""
    if sec < 60:
        return f"{sec}秒"
    m, s = divmod(sec, 60)
    if m < 60:
        return f"{m}分{s:02d}秒" if s else f"{m}分钟"
    h, m = divmod(m, 60)
    return f"{h}小时{m:02d}分{s:02d}秒"


def _parse_finder_feed(text: str, outer_title: str = "", outer_source: str = ""):
    """解析微信视频号 AppMsg（type=51 / <finderFeed>）：提取作者、完整文案、时长、封面图。"""
    scope = text
    m = re.search(r"<finderFeed\b[^>]*>(.*?)</finderFeed\s*>", text, re.I | re.S)
    if m:
        scope = m.group(1)

    author = _find_tag_text(scope, "nickname") or _find_tag_text(scope, "username") or outer_source
    desc = _find_tag_text(scope, "desc")
    # 时长可能在 <videoPlayDuration> 或 <media> 里的 <duration>
    dur_raw = _find_tag_text(scope, "videoPlayDuration") or _find_tag_text(scope, "duration")
    dur_sec = _as_int(dur_raw, 0)
    # 微信偶发给毫秒级时长（> 7200 视作毫秒折算，保守上限 2 小时）
    if dur_sec > 7200 and dur_sec % 1000 == 0:
        dur_sec = dur_sec // 1000

    cover_url = (
        _find_tag_text(scope, "fullCoverUrl")
        or _find_tag_text(scope, "coverUrl")
        or _find_tag_text(scope, "thumbUrl")
        or _find_tag_text(text, "thumburl")
    )
    if cover_url:
        cover_url = html.unescape(cover_url).strip()

    # 若 desc 为空，退化取外层 title（比如「某某的视频」）
    body_text = desc or outer_title
    if not author and not body_text:
        return None

    head = f"[视频号] {author}" if author else "[视频号]"
    if body_text:
        if author and body_text == f"{author}的视频":
            summary = f"{head}的视频"
        else:
            summary = f"{head}：{body_text[:220]}"
    else:
        summary = f"{head}的视频"
    dur_str = _fmt_duration(dur_sec)
    if dur_str:
        summary += f"（时长 {dur_str}）"

    return {
        "kind": "finder",
        "summary": summary,
        "title": (desc or outer_title or summary)[:120],
        "author": author,
        "desc": desc,
        "duration_sec": dur_sec,
        "cover_url": cover_url,
    }


def _parse_record_items(raw_xml: str, max_items: int = 15, max_chars: int = 1800):
    """解析微信合并转发聊天记录（type=19）里的 <recorditem>，还原逐条发言正文。

    兼容 CDATA 及多层 HTML 实体转义；无 <recorditem> 或解析为空时返回 ([], 0)。
    """
    m = re.search(r"<recorditem\b[^>]*>(.*?)</recorditem\s*>", raw_xml or "", re.I | re.S)
    if not m:
        return [], 0
    inner = m.group(1)
    for _ in range(3):
        unwrapped = _CDATA_RE.sub(r"\1", inner)
        unescaped = html.unescape(unwrapped)
        if unescaped == inner:
            break
        inner = unescaped
    if "<dataitem" not in inner.lower():
        return [], 0

    item_blocks = re.findall(r"<dataitem\b([^>]*)>(.*?)</dataitem\s*>", inner, re.I | re.S)
    if not item_blocks:
        return [], 0

    lines = []
    total_chars = 0
    total_valid = 0
    for attrs, body in item_blocks:
        dm = re.search(r'\bdatatype\s*=\s*["\']?(\d+)', attrs or "", re.I)
        dtype = int(dm.group(1)) if dm else 1
        sender = _find_tag_text(body, "sourcename") or _find_tag_text(body, "fromnewmsgid") or ""
        if sender and sender.isdigit():
            sender = ""
        stime = _find_tag_text(body, "sourcetime") or ""
        desc = _find_tag_text(body, "datadesc") or ""
        dtitle = _find_tag_text(body, "datatitle") or ""
        link = clean_card_url(_find_tag_text(body, "link") or _find_tag_text(body, "url"))

        if dtype == 2:
            content = f"[图片]{(' ' + desc) if desc else ''}"
        elif dtype == 3:
            content = "[语音]"
        elif dtype == 4:
            content = f"[视频]{(' ' + dtitle) if dtitle else ''}"
        elif dtype == 5:
            label = dtitle or desc or "链接"
            content = f"[链接：{label}]{(' ' + link) if link else ''}"
        elif dtype == 8:
            content = f"[文件：{dtitle or desc or '附件'}]"
        elif dtype == 17:
            content = f"[聊天记录：{dtitle or desc or '嵌套记录'}]"
        elif dtype == 19:
            content = f"[小程序：{dtitle or desc or '卡片'}]"
        else:
            content = desc or dtitle
            if link and link not in content:
                content = f"{content} {link}".strip()

        content = _WS_RE.sub(" ", str(content or "")).strip()
        if not content:
            continue
        total_valid += 1
        if len(lines) >= max_items or total_chars >= max_chars:
            continue
        if len(content) > 220:
            content = content[:220].rstrip() + "…"
        head = sender or "成员"
        if stime:
            # 精简时间到 HH:MM 或 MM-DD HH:MM，省 token
            tm = re.search(r"(\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2}|\d{1,2}:\d{2})", stime)
            if tm:
                head = f"{head}({tm.group(1)})"
        line = f"{head}：{content}"
        if total_chars + len(line) > max_chars and lines:
            continue
        lines.append(line)
        total_chars += len(line) + 1

    return lines, total_valid


def parse_appmsg_xml(raw, trace_id=""):
    """解析微信 AppMsg XML，返回卡片摘要 dict；无效返回 None。

    兼容 `wxid_xxx:\\n` 前缀与不规范 XML：先 ElementTree，失败后用正则兜底。
    type=57（引用）只标记 kind=quote，交给上层现有引用逻辑，不在这里重复渲染。
    type=51（视频号 finderFeed）专门提取作者、完整文案、时长与封面图 URL。
    """
    _t0 = time.time()
    text = _normalize_xml(raw)
    if not text:
        _mlog("DEBUG", "AppMsg XML 为空", trace_id=trace_id, event="media.parse_err",
              fn="parse_appmsg_xml", xmlLen=0, errType="Empty", errMsg="empty xml",
              costMs=round((time.time() - _t0) * 1000.0, 1))
        return None

    fields = _fields_by_et(text)
    # ET 成功但字段不全时，用正则补齐；ET 失败则完全走正则。
    if not fields:
        fields = _fields_by_regex(text)
        _mlog("DEBUG", "AppMsg XML 回退正则解析", trace_id=trace_id, event="media.parse_err",
              fn="parse_appmsg_xml", xmlLen=len(text), errType="ETFallback",
              errMsg="elementtree failed, regex fallback",
              costMs=round((time.time() - _t0) * 1000.0, 1))
    else:
        rg = _fields_by_regex(text)
        for key in ("type", "title", "des", "url", "sourcedisplayname", "appname",
                    "pagepath", "appid", "thumburl", "fileext"):
            if not fields.get(key) and rg.get(key):
                fields[key] = rg[key]

    title = _clean_fragment(fields.get("title"))
    des = _clean_fragment(fields.get("des"))
    url = _clean_fragment(fields.get("url"))
    pagepath = _clean_fragment(fields.get("pagepath"))
    appid = _clean_fragment(fields.get("appid"))
    source = _clean_fragment(_source_of(fields))
    thumburl = html.unescape(_clean_fragment(fields.get("thumburl"))).strip()
    app_type = _as_int(fields.get("type"), 0)

    # 视频号卡片：外层 <title> 可能为空或只是「某某的视频」，优先走 finderFeed 专用解析
    if app_type == 51 or re.search(r"<finderFeed\b", text, re.I):
        finder = _parse_finder_feed(text, outer_title=title, outer_source=source)
        if finder:
            _mlog("DEBUG", "AppMsg 解析完成", trace_id=trace_id, event="media.parse",
                  fn="parse_appmsg_xml", xmlLen=len(text),
                  costMs=round((time.time() - _t0) * 1000.0, 1))
            return finder

    # 大表情 / 自定义表情卡片（AppMsg type=8）：<title /> 通常为空，
    # 必须在空 title 拦截前返回 kind="emoji"，交由入站链路走表情包管道。
    if app_type == 8:
        emoji_attrs = parse_emoji_attrs(text)
        return {
            "kind": "emoji",
            "summary": "（发来一个表情包）",
            "title": title,
            "md5": emoji_attrs.get("md5") or "",
            "cdnurl": emoji_attrs.get("cdnurl") or "",
            "thumburl": emoji_attrs.get("thumburl") or "",
        }

    if not title:
        # 空 title 的 AppMsg 视为无效，避免产出 "[卡片] " 这种空气泡
        _mlog("DEBUG", "AppMsg 无标题视为无效", trace_id=trace_id, event="media.parse_err",
              fn="parse_appmsg_xml", xmlLen=len(text), errType="EmptyTitle",
              errMsg="empty title", costMs=round((time.time() - _t0) * 1000.0, 1))
        return None

    is_heybox = _card_looks_like_heybox({
        "source": source, "url": url, "pagepath": pagepath,
    })

    if app_type == 5:
        summary = "[链接卡片] " + title
        if des:
            # 小黑盒正文受动态签名限制不直抓，卡片自带 des 尽量多保留方便小鲸鱼理解
            summary += "｜" + des[:(180 if is_heybox else 60)]
        if source:
            summary += "（" + source + "）"
        # 普通链接卡片保持原 4 键；小黑盒带合法封面时附带 cover_url 供桥接落盘识图
        out = {"kind": "link", "summary": summary, "url": url, "title": title}
        if is_heybox and thumburl and _is_allowed_thumb_url(thumburl):
            out["cover_url"] = thumburl
        return out

    if app_type in (33, 36):
        summary = "[小程序] " + title
        if is_heybox and des:
            summary += "｜" + des[:180]
        if source:
            summary += "（" + source + "）"
        out = {
            "kind": "miniprogram", "summary": summary, "title": title,
            "url": url, "pagepath": pagepath, "appid": appid,
        }
        if is_heybox and thumburl and _is_allowed_thumb_url(thumburl):
            out["cover_url"] = thumburl
        return out

    if app_type == 4:
        # 视频分享卡片：以前默认分支会丢掉 <url>，B 站视频就只剩一句标题。
        summary = "[视频卡片] " + title
        if des:
            summary += "｜" + des[:60]
        if source:
            summary += "（" + source + "）"
        return {
            "kind": "card", "summary": summary, "title": title,
            "url": url, "pagepath": pagepath, "appid": appid,
        }

    if app_type == 19:
        rec_lines, rec_total = _parse_record_items(text)
        if rec_lines:
            tail = f"\n…（共 {rec_total} 条，已显示前 {len(rec_lines)} 条）" if rec_total > len(rec_lines) else ""
            summary = f"[聊天记录] {title}（共 {rec_total} 条）：\n" + "\n".join(rec_lines) + tail
            return {
                "kind": "chatrecord",
                "summary": summary,
                "title": title,
                "des": des,
                "items_count": rec_total,
            }
        summary = "[聊天记录] " + title
        if des:
            summary += "｜" + des[:80]
        return {"kind": "chatrecord", "summary": summary, "title": title, "des": des}

    # 微信 4.2 接收文件时首瞬间常先落库 <type>74</type>（传输中占位），随后翻为 <type>6</type>；
    # 两者均归入 kind="file"，以便桥接立刻进入等待落盘与文档解析流程。
    if app_type in (6, 74):
        out = {"kind": "file", "summary": "[文件] " + title, "title": title}
        fext = _clean_fragment(fields.get("fileext")).lower().lstrip(".")
        if fext:
            out["file_ext"] = fext
        return out

    if app_type == 57:
        # 不抢现有引用逻辑的活；调用方看到 kind=quote 就直接走原分支。
        return {
            "kind": "quote",
            "summary": "[引用] " + title,
            "title": title,
            "des": des,
            "url": url,
            "source": source,
        }

    if app_type in (2000, 2001) or re.search(r"<wcpayinfo\b", text, re.I):
        def _pay_tag(tag_name):
            m = re.search(rf"<{tag_name}\b[^>]*>(.*?)</{tag_name}>", text, re.I | re.S)
            return _clean_fragment(m.group(1)) if m else ""

        feedesc = _pay_tag("feedesc")
        pay_memo = _pay_tag("pay_memo")
        paysubtype = _pay_tag("paysubtype")
        sendertitle = _pay_tag("sendertitle")
        if app_type == 2001 or "红包" in title or bool(sendertitle):
            label = sendertitle or des or title
            return {"kind": "redpacket", "summary": "[微信红包] " + label, "title": title}
        status_map = {"3": "已收钱", "4": "已退回", "5": "已过期", "8": "群收款"}
        status_txt = status_map.get(paysubtype, "")
        summary = "[微信转账]"
        if feedesc:
            summary += " " + feedesc
        if status_txt:
            summary += f"（{status_txt}）"
        if pay_memo:
            summary += "｜备注：" + pay_memo[:60]
        return {
            "kind": "transfer",
            "summary": summary,
            "title": title,
            "amount": feedesc,
            "memo": pay_memo,
        }

    return {
        "kind": "card", "summary": "[卡片] " + title, "title": title,
        "url": url, "pagepath": pagepath, "appid": appid,
    }


# ---------------------------------------------------------------------------
# 最近消息缓存 / 撤回 / 拍一拍
# ---------------------------------------------------------------------------

def _norm_chat(chat) -> str:
    return _as_text(chat).strip()


def _norm_id(value) -> str:
    text = _as_text(value).strip()
    if not text or text.lower() in ("0", "none", "null"):
        return ""
    return text


def _to_ts(value, default=None):
    if value is None:
        return time.time() if default is None else float(default)
    try:
        if hasattr(value, "timestamp"):
            return float(value.timestamp())
        return float(value)
    except Exception:
        return time.time() if default is None else float(default)


class RecentMessageCache:
    """按 (chat, msg_svr_id/local_id) 和 chat 记住最近消息摘要。

    摘要是 `(sender, text, ts)` 三元组。每个会话最多保留 max_size 条；
    这样撤回事件只要还在这 120 条窗口里，就能把原话找回来。
    查询只读，线程安全交给调用方的桥接锁；这里内部操作简单且短。
    """

    def __init__(self, max_size=120):
        try:
            max_size = int(max_size)
        except Exception:
            max_size = 120
        self.max_size = max_size if max_size > 0 else 1
        self._chats = {}      # chat -> deque[record]
        self._by_key = {}     # (chat, id) -> record

    # -- 写入 ---------------------------------------------------------
    def add(self, chat, sender="", text="", ts=None, msg_svr_id=None,
            local_id=None, msg_id=None):
        chat = _norm_chat(chat)
        rec = {
            "sender": _as_text(sender).strip(),
            "text": _as_text(text),
            "ts": _to_ts(ts),
            "keys": [],
        }
        for value in (msg_id, msg_svr_id, local_id):
            key = _norm_id(value)
            if key and key not in rec["keys"]:
                rec["keys"].append(key)

        dq = self._chats.get(chat)
        if dq is None:
            dq = deque()
            self._chats[chat] = dq
        dq.append(rec)
        for key in rec["keys"]:
            self._by_key[(chat, key)] = rec
        while len(dq) > self.max_size:
            old = dq.popleft()
            for key in old.get("keys", ()):
                if self._by_key.get((chat, key)) is old:
                    self._by_key.pop((chat, key), None)
        return self._summary(rec)

    # 常用别名，调用方怎么叫都能用
    remember = add
    put = add
    record = add

    @staticmethod
    def _summary(rec):
        if not rec:
            return None
        return (rec["sender"], rec["text"], rec["ts"])

    # -- 查询 ---------------------------------------------------------
    def lookup(self, chat, msg_id=None, msg_svr_id=None, local_id=None):
        chat = _norm_chat(chat)
        for value in (msg_svr_id, local_id, msg_id):
            key = _norm_id(value)
            if not key:
                continue
            rec = self._by_key.get((chat, key))
            if rec is not None:
                return self._summary(rec)
        return None

    get = lookup

    def latest(self, chat):
        dq = self._chats.get(_norm_chat(chat))
        if not dq:
            return None
        return self._summary(dq[-1])

    def find(self, msg_id, chat=None):
        """按消息 id 查摘要；未指定 chat 时扫所有会话。"""
        key = _norm_id(msg_id)
        if not key:
            return None
        if chat is not None:
            return self.lookup(chat, msg_id=key)
        for chat_name in list(self._chats.keys()):
            rec = self._by_key.get((chat_name, key))
            if rec is not None:
                return self._summary(rec)
        return None

    def find_with_chat(self, msg_id, chat=None):
        """返回 (chat, summary)；查不到返回 (None, None)。"""
        key = _norm_id(msg_id)
        if not key:
            return None, None
        names = [chat] if chat is not None else list(self._chats.keys())
        for chat_name in names:
            chat_name = _norm_chat(chat_name)
            rec = self._by_key.get((chat_name, key))
            if rec is not None:
                return chat_name, self._summary(rec)
        return None, None

    find_by_id = find
    find_by_msg_id = find

    def messages(self, chat):
        """该会话的摘要列表（旧 → 新），主要给测试/诊断用。"""
        return [self._summary(r) for r in self._chats.get(_norm_chat(chat), ())]

    def clear(self):
        self._chats.clear()
        self._by_key.clear()

    def __len__(self):
        return sum(len(dq) for dq in self._chats.values())


def _revoke_chat_candidates(text: str):
    names = ("session", "chat", "chatroom", "talker", "username", "fromusername")
    out = []
    for tag in names:
        for value in _find_all_tag_text(text, tag):
            value = value.strip()
            if value and value not in out:
                out.append(value)
    return out


def _extract_revoke(raw_text, mtype, recent_cache):
    newmsgid = _find_tag_text(raw_text, "newmsgid")
    msgid = _find_tag_text(raw_text, "msgid")
    replacemsg = _find_tag_text(raw_text, "replacemsg")
    if not replacemsg:
        replacemsg = _find_tag_text(raw_text, "template")

    summary = None
    chat_hit = None
    if recent_cache is not None:
        for chat in _revoke_chat_candidates(raw_text):
            summary = recent_cache.lookup(chat, msg_id=msgid,
                                          msg_svr_id=newmsgid, local_id=msgid)
            if summary is not None:
                chat_hit = chat
                break
        if summary is None:
            for mid in (newmsgid, msgid):
                chat_hit, summary = recent_cache.find_with_chat(mid)
                if summary is not None:
                    break

    if summary is not None and _as_text(summary[1]).strip():
        sender = _clean_fragment(summary[0]) or "对方"
        original = _clean_fragment(summary[1], max_len=80)
        return {
            "kind": "revoke",
            "text": "[撤回] %s撤回了一条消息（原话：%s）" % (sender, original),
        }

    # 缓存里没有原话：退回微信自带的 replacemsg
    fallback = _clean_fragment(replacemsg)
    if not fallback:
        # 有些系统消息只给了 sysmsg 文本，去掉标签后通常就是 "xxx 撤回了一条消息"；
        # 如果只剩 newmsgid 之类的数字，就不要把它当文案。
        raw_clean = _clean_fragment(raw_text)
        if "撤回" in raw_clean:
            fallback = raw_clean
    if not fallback:
        fallback = "一条消息被撤回"
    if not fallback.startswith("[撤回]"):
        fallback = "[撤回] " + fallback
    return {"kind": "revoke", "text": fallback}


_PLACEHOLDER_RE = re.compile(r"\$\{\s*([^{}]+?)\s*\}")
_WXID_RE = re.compile(r"^wxid_[0-9A-Za-z_\-]+$", re.I)
# 纯文本拍一拍里，被拍者名字后面常见的分隔：的、养、被、标点
_PAT_NAME_STOP_RE = re.compile(r"(?:的|养|被|[，,。！!？?；;：:])")
# 纯文本里这些泛化自称不能做「装饰昵称包含匹配」，否则「别人拍自己」会误判
_GENERIC_SELF_NAMES = {"自己", "我", "你", "本人", "人家", "咱", "俺"}


def _looks_like_wxid(value) -> bool:
    return bool(_WXID_RE.match(_as_text(value).strip()))


def _unquote_name(value) -> str:
    """去掉昵称外面的中英文引号；不做 wxid 翻译。"""
    s = _clean_fragment(value).strip()
    if len(s) >= 2:
        pairs = {'"': '"', "“": "”", "‘": "’", "'": "'", "「": "」", "『": "』"}
        if s[0] in pairs and s[-1] == pairs[s[0]]:
            return s[1:-1].strip()
        if s[0] in "\"'“‘" and s[-1] in "\"'”’":
            return s[1:-1].strip()
    return s


def _unwrap_placeholder_name(value) -> str:
    """清理名字里的 `${...}` 占位符；结果仍是裸 wxid 时拒绝（不能当可读昵称）。"""
    s = _unquote_name(value)
    if not s:
        return ""
    m = _PLACEHOLDER_RE.fullmatch(s)
    if m:
        s = m.group(1).strip()
    else:
        s = _PLACEHOLDER_RE.sub(" ", s)
        s = _WS_RE.sub(" ", s).strip()
    # 嵌入占位符清理后若整体仍是 wxid，说明这不是可读名
    if _looks_like_wxid(s):
        return ""
    return s


def _placeholder_wxid(value) -> str:
    """从 ``${wxid_xxx}``（含嵌入形式）里取出裸 wxid，供后续查名。"""
    m = _PLACEHOLDER_RE.search(_unquote_name(value))
    if m:
        token = m.group(1).strip()
        if _looks_like_wxid(token):
            return token
    return ""


def _safe_pat_name(name_resolver, wxid) -> str:
    """调 resolver 查显示名：任何异常 / 空值 / 原样返回 wxid 都安全降级为空串。"""
    wxid = _as_text(wxid).strip()
    if not wxid or name_resolver is None:
        return ""
    try:
        name = name_resolver(wxid)
    except Exception:
        return ""
    name = _clean_fragment(name).strip()
    if not name or name == wxid or _PLACEHOLDER_RE.search(name):
        return ""
    return name


def _split_pat_text(text):
    """从「A 拍了拍 B 的脑袋」拆出 (A, B, 全文)。

    兼容英文/中文双引号、无引号、裸 wxid、以及「你/我」这种明确自称。
    只做文本切分，不查库；查不到的裸 wxid 留给调用方翻译。
    """
    s = _clean_fragment(text)
    s = re.sub(r"^\s*\[拍一拍\]\s*", "", s).strip()
    if not s or "拍了拍" not in s:
        return "", "", s
    m = re.search(r"(?s)^(.+?)\s*拍了拍\s*(.*)$", s)
    if not m:
        return "", "", s
    left = m.group(1).strip()
    rest = m.group(2).strip()

    from_name = _unquote_name(left)
    # 左侧偶尔带「某某: A」之类前缀，取最后一段
    if "：" in from_name or ":" in from_name:
        from_name = re.split(r"[:：]", from_name)[-1].strip()

    patted_name = ""
    if rest:
        q = re.match(r'^["“”\'‘’「『](.+?)["“”\'‘’」』]', rest)
        if q:
            patted_name = q.group(1).strip()
        elif rest.startswith("你"):
            patted_name = "你"
        elif rest.startswith("我"):
            patted_name = "我"
        else:
            first = rest.split()[0] if rest.split() else ""
            if _looks_like_wxid(first):
                patted_name = first
            else:
                cut = _PAT_NAME_STOP_RE.search(rest)
                patted_name = (rest[:cut.start()] if cut else rest).strip()
    return from_name, patted_name, s


def _pat_at_me(text: str, target: str = "", self_names=None, self_wxids=None,
               from_wxid="", patted_name="", from_name="") -> bool:
    """拍一拍是否拍到了自己 / 本机昵称。

    - 先用 wxid 做确定性判定：本机 wxid 命中才算；明确非本机 wxid 直接排除，
      群里第三人昵称恰好同名也不会误判。
    - `self_names` 只比对「被拍方」；`patted_name == "自己"` 只有本机拍自己才算。
    - 纯文本无 wxid 时，允许「🐳某昵称」这类装饰性自称（仅长度 >=2 的非泛化别名）。
    """
    if self_names is None:
        names = ["自己"]
    else:
        if isinstance(self_names, (str, bytes)):
            self_names = [self_names]
        names = [_as_text(n).strip() for n in (self_names or []) if _as_text(n).strip()]

    if self_wxids is None:
        wxids = []
    else:
        if isinstance(self_wxids, (str, bytes)):
            self_wxids = [self_wxids]
        wxids = [_as_text(n).strip() for n in (self_wxids or []) if _as_text(n).strip()]
    # 旧调用方把 wxid 混在 self_names 里：一并当精确 id 用
    for name in list(names):
        if _looks_like_wxid(name) and name not in wxids:
            wxids.append(name)

    target = _as_text(target).strip()
    from_wxid = _as_text(from_wxid).strip()
    patted_name = _unquote_name(patted_name)
    from_name = _unquote_name(from_name)

    # ---------- 确定性判定：必须先于任何人名启发式 ----------
    # 1) 被拍方 wxid 命中本机：最准
    if target and target in wxids:
        return True
    # 2) 被拍方是明确的非本机 wxid：压过所有同名昵称启发式
    if target and wxids and _looks_like_wxid(target):
        return False
    # 3) 本机拍别人：若 target == from_wxid，上面第一条已处理
    if from_wxid and from_wxid in wxids:
        return False
    if from_name and from_name in names and patted_name and patted_name not in names:
        return False

    # ---------- 名字匹配阶段 ----------
    # 「自己」是泛化自称：只有本机拍自己才算，别人拍「自己」一律不算
    if _unquote_name(target) == "自己" or patted_name == "自己":
        return bool(from_wxid and from_wxid in wxids)
    if target and target in names:
        return True
    if patted_name and patted_name in ("我", "你"):
        return True
    if patted_name and patted_name in names:
        return True
    # 纯文本无 wxid：允许「🐳某昵称」这类装饰性本机昵称
    if not target and not from_wxid and patted_name:
        for name in names:
            n = str(name or "").strip()
            if (len(n) >= 2 and n not in _GENERIC_SELF_NAMES
                    and n in patted_name):
                return True

    hay = " ".join(x for x in (text or "", target or "") if x)
    # 纯文本「拍了拍我/你」兜底（只认被拍侧）
    if not patted_name and re.search(
            r"拍了拍\s*[“\"'「]?(?:我|你)(?:[”\"'」]|$|\s|的|，|,)", hay):
        return True
    if _clean_fragment(target) == "我":
        return True
    # 既没解析出被拍 wxid、也没解析出被拍名时，退回旧的「正文出现自称」判断
    if not target and not patted_name:
        for name in names:
            if name and name in hay:
                return True
    return False


def _fill_pat_placeholders(text, name_resolver, from_wxid="", from_name="",
                           patted_wxid="", patted_name="") -> str:
    """把 `${wxid_xxx}` 占位符换成可读名；换不到就用「某人」，绝不原样外泄。"""
    cache = {}

    def repl(m):
        token = _as_text(m.group(1)).strip()
        if token in cache:
            return cache[token]
        name = ""
        if token and token == from_wxid:
            name = from_name
        elif token and token == patted_wxid:
            name = patted_name
        if not name and token:
            name = _safe_pat_name(name_resolver, token)
        if not name:
            name = "某人"
        cache[token] = name
        return name

    return _PLACEHOLDER_RE.sub(repl, _as_text(text))


def _extract_pat(raw_text, self_names=None, name_resolver=None, self_wxids=None):
    """解析微信 4.x 拍一拍：优先用可读 title，其次翻译 template 里的 wxid 占位符。"""
    from_wxid = ""
    for tag in ("fromusername", "fromuser"):
        from_wxid = _find_tag_text(raw_text, tag)
        if from_wxid:
            break
    patted_wxid = ""
    for tag in ("pattedusername", "patteduser"):
        patted_wxid = _find_tag_text(raw_text, tag)
        if patted_wxid:
            break
    chat_wxid = ""
    for tag in ("chatusername", "chatroom"):
        chat_wxid = _find_tag_text(raw_text, tag)
        if chat_wxid:
            break

    template = _find_tag_text(raw_text, "template")
    if not template:
        template = _find_tag_text(raw_text, "replacemsg")
    title = _find_tag_text(raw_text, "title")
    raw_clean = _clean_fragment(raw_text)

    template_has_ph = bool(template) and bool(_PLACEHOLDER_RE.search(template))
    title_has_ph = bool(title) and bool(_PLACEHOLDER_RE.search(title))

    # 正文来源：可读 template > 可读 title > 待翻译 template > title > 纯文本
    if template and not template_has_ph:
        base = template
    elif title and "拍了拍" in title and not title_has_ph:
        base = title
    elif template:
        base = template
    elif title and "拍了拍" in title:
        base = title
    elif "拍了拍" in raw_clean:
        base = raw_clean
    else:
        base = ""

    # 名字优先从「已带可读昵称」的来源提取；含占位符的来源放第二轮
    from_name = patted_name = ""
    sources = [x for x in (title, template, raw_clean) if x]
    for cand in sources:
        if not cand or "拍了拍" not in cand or _PLACEHOLDER_RE.search(cand):
            continue
        c_from, c_patted, _ = _split_pat_text(cand)
        if c_from and not from_name:
            from_name = c_from
        if c_patted and not patted_name:
            patted_name = c_patted
        if from_name and patted_name:
            break
    if not from_name or not patted_name:
        for cand in sources:
            if not cand or "拍了拍" not in cand:
                continue
            c_from, c_patted, _ = _split_pat_text(cand)
            if c_from and not from_name:
                from_name = c_from
            if c_patted and not patted_name:
                patted_name = c_patted
            if from_name and patted_name:
                break

    # XML 里有时直接带文本昵称字段，作为兜底
    if not from_name:
        for tag in ("fromname", "fromnickname", "fromdisplayname"):
            from_name = _find_tag_text(raw_text, tag)
            if from_name:
                break
    if not patted_name:
        for tag in ("pattedname", "pattednickname", "patteddisplayname"):
            patted_name = _find_tag_text(raw_text, tag)
            if patted_name:
                break

    # 名字可能是 ${wxid} 或裸 wxid：先提取 id，再把可读名洗干净
    raw_from = _unquote_name(from_name)
    raw_patted = _unquote_name(patted_name)
    from_ph_id = _placeholder_wxid(raw_from)
    patted_ph_id = _placeholder_wxid(raw_patted)
    if from_ph_id and not from_wxid:
        from_wxid = from_ph_id
    if patted_ph_id and not patted_wxid:
        patted_wxid = patted_ph_id
    if _looks_like_wxid(raw_from) and not from_wxid:
        from_wxid = raw_from
    if _looks_like_wxid(raw_patted) and not patted_wxid:
        patted_wxid = raw_patted
    from_name = _unwrap_placeholder_name(raw_from)
    patted_name = _unwrap_placeholder_name(raw_patted)
    if not from_name and from_wxid:
        from_name = _safe_pat_name(name_resolver, from_wxid)
    if not patted_name and patted_wxid:
        patted_name = _safe_pat_name(name_resolver, patted_wxid)

    # 模板占位符翻译（真实 4.2 的 template 长这样；title 可读时上面已优先用 title）
    if base and _PLACEHOLDER_RE.search(base):
        base = _fill_pat_placeholders(
            base, name_resolver,
            from_wxid=from_wxid, from_name=from_name,
            patted_wxid=patted_wxid, patted_name=patted_name,
        )

    if not base:
        if from_name or patted_name:
            base = "%s 拍了拍 %s" % (from_name or "有人", patted_name or "某人")
        else:
            base = "有人拍了拍"
    base = _clean_fragment(base)

    # 纯文本系统消息里若直接是裸 wxid，也一并翻成人名
    if from_wxid and from_name:
        base = re.sub(
            r"(?<![0-9A-Za-z_-])%s(?![0-9A-Za-z_-])" % re.escape(from_wxid),
            lambda _m: from_name, base)
    if patted_wxid and patted_name:
        base = re.sub(
            r"(?<![0-9A-Za-z_-])%s(?![0-9A-Za-z_-])" % re.escape(patted_wxid),
            lambda _m: patted_name, base)
    # 任何漏网的 ${...} 都不允许原样交给模型
    base = _PLACEHOLDER_RE.sub("某人", base)
    if not base:
        base = "有人拍了拍"

    if base.startswith("[拍一拍]"):
        text = base
    else:
        text = "[拍一拍] " + base
    return {
        "kind": "pat",
        "text": text,
        "at_me": bool(_pat_at_me(
            base, patted_wxid, self_names, self_wxids,
            from_wxid=from_wxid, patted_name=patted_name, from_name=from_name)),
        "from_wxid": from_wxid,
        "from_name": from_name,
        "patted_wxid": patted_wxid,
        "patted_name": patted_name,
        "chat_wxid": chat_wxid,
    }


_GENERIC_PAT_SENDER_NAMES = frozenset({
    "你", "我", "某人", "系统", "系统消息", "群友", "微信里的人",
})


def resolve_pat_sender_name(db_name, pat_name="", wxid=""):
    """拍一拍入站发送人署名：个人昵称/备注优先，查不到才用拍一拍显示名兜底。

    普通消息一直报 db.get_nickname(sender) 的个人昵称/备注；若拍一拍用群名片覆盖个人昵称，
    同一个 wxid 会在「个人昵称 ↔ 群名片」之间反复横跳并误触发宿主改名检测。
    """
    uid = str(wxid or "").strip()

    def _clean_valid(val):
        s = str(val or "").strip()
        if not s:
            return ""
        if uid and s == uid:
            return ""
        if s.lower().startswith("wxid_"):
            return ""
        if s in _GENERIC_PAT_SENDER_NAMES:
            return ""
        return s

    primary = _clean_valid(db_name)
    if primary:
        return primary
    return _clean_valid(pat_name)


def parse_system_event(raw, mtype="", recent_cache=None, self_names=None,
                       name_resolver=None, self_wxids=None):
    """识别撤回 / 拍一拍系统消息。

    返回 {"kind": "revoke"|"pat", ...}；不是这两类返回 None。
    `mtype` 可传微信消息类型（10000/10002/revokemsg/pat），也可留空。
    拍一拍新增可读字段：from_wxid / from_name / patted_wxid / patted_name /
    chat_wxid；原有 kind / text / at_me 保持不变。
    """
    text = _normalize_xml(raw)
    if not text:
        return None
    # 兼容把 self_names 作为第三个位置参数传入的写法
    if self_names is None and isinstance(recent_cache, (list, tuple, set, frozenset, str, bytes)):
        self_names = recent_cache
        recent_cache = None
    mt = _as_text(mtype).strip().lower()

    lower = text.lower()
    is_revoke = (
        "<revokemsg" in lower
        or "revokemsg" in mt
        or "撤回了一条消息" in text
    )
    if is_revoke:
        return _extract_revoke(text, mtype, recent_cache)

    # 只有明确的拍一拍 XML 标签，或系统消息类型里的纯文本「拍了拍」才算；
    # 普通聊天 / 链接 / 引用 / 卡片即使标题带「拍了拍」也不抢。
    is_pat_xml = bool(re.search(r"<patinfo\b|<pat(?:\s|>)", lower))
    is_pat_text = ("拍了拍" in text and mt in (
        "", "系统", "系统消息", "10000", "10002", "revokemsg", "pat", "sysmsg"))
    if is_pat_xml or is_pat_text:
        return _extract_pat(text, self_names,
                            name_resolver=name_resolver,
                            self_wxids=self_wxids)
    return None


# ---------------------------------------------------------------------------
# 语音
# ---------------------------------------------------------------------------

def parse_voice_meta(raw):
    """解析 `<voicemsg voicelength="8123">`，时长毫秒 → 秒（至少 1 秒）。"""
    text = _normalize_xml(raw)
    ms = None
    if text:
        m = re.search(
            r"<voicemsg\b[^>]*\bvoicelength\s*=\s*[\"']?\s*(\d+(?:\.\d+)?)",
            text,
            re.I | re.S,
        )
        if not m:
            # 兼容少数版本写成 length（仍是毫秒）
            m = re.search(
                r"<voicemsg\b[^>]*\blength\s*=\s*[\"']?\s*(\d+(?:\.\d+)?)",
                text,
                re.I | re.S,
            )
        if m:
            try:
                ms = float(m.group(1))
            except Exception:
                ms = None
    duration = 1
    if ms is not None and ms > 0:
        # 四舍五入（不是银行家舍入），且至少 1 秒
        duration = max(1, int(ms / 1000.0 + 0.5))
    return {"duration_sec": int(duration), "fallback_text": "[语音 %d秒]" % duration}


_EMOJI_MD5_RE = re.compile(r"^[0-9a-f]{32}$", re.I)
_REFERMSG_STRIP_RE = re.compile(r"<refermsg\b[^>]*>.*?</refermsg\s*>", re.I | re.S)
_EMOJIINFO_TAG_RE = re.compile(r"<emojiinfo\b[^>]*>(.*?)</emojiinfo\s*>", re.I | re.S)
_EMOTICON_MD5_TAG_RE = re.compile(r"<emoticonmd5\b[^>]*>(.*?)</emoticonmd5\s*>", re.I | re.S)
_ATTACHID_MD5_RE = re.compile(
    r"<attachid\b[^>]*>(?:<!\[CDATA\[)?\s*(?:[^:<]*:)*([0-9a-f]{32})\s*(?:\]\]>)?</attachid\s*>",
    re.I | re.S,
)
_CDNTHUMBURL_TAG_RE = re.compile(r"<cdnthumburl\b[^>]*>(.*?)</cdnthumburl\s*>", re.I | re.S)
_PB_MAX_B64_CHARS = 64 * 1024  # 防恶意超长 Base64 拖垮主循环


def _read_pb_varint(buf: bytes, pos: int):
    """读取一个 Protobuf varint（最多 10 字节）；截断或溢出返回 None。"""
    n = len(buf)
    value = 0
    shift = 0
    for _ in range(10):
        if pos >= n:
            return None
        b = buf[pos]
        pos += 1
        value |= (b & 0x7F) << shift
        if not (b & 0x80):
            return value, pos
        shift += 7
    return None


def parse_emojiinfo_pb(b64_text) -> dict:
    """解析微信 <emojiinfo> Base64 Protobuf，提取 md5 与明文原图 URL（纯函数，不抛错）。

    已知字段映射（实测样本验证）：
      - field 1 (bytes): 表情 32 位 hex md5
      - field 2 (bytes): 明文原图 stodownload URL（直接 HTTP GET 返回明文 GIF/PNG/JPG/WEBP）
      - field 5/6 (bytes): 加密原图 URL / aeskey（不作为明文 cdnurl）
      - field 8/9 (bytes): 加密缩略图 URL / aeskey（不作为明文 thumburl）
    """
    out = {
        "md5": "",
        "cdnurl": "",
        "encrypt_url": "",
        "aeskey": "",
        "thumb_encrypt_url": "",
        "thumb_aeskey": "",
    }
    raw = _strip_cdata(_as_text(b64_text)).strip()
    if not raw or len(raw) > _PB_MAX_B64_CHARS:
        return out
    cleaned = re.sub(r"\s+", "", raw)
    if not cleaned:
        return out
    # 兼容 URL-safe Base64 与缺失 '=' padding
    cleaned = cleaned.replace("-", "+").replace("_", "/")
    pad = (-len(cleaned)) % 4
    if pad == 3:
        return out
    if pad:
        cleaned += "=" * pad
    try:
        buf = base64.b64decode(cleaned, validate=True)
    except Exception:
        return out
    if not buf:
        return out

    pos = 0
    n = len(buf)
    while pos < n:
        tag_res = _read_pb_varint(buf, pos)
        if tag_res is None:
            break
        tag, pos = tag_res
        field_num = tag >> 3
        wire_type = tag & 0x07
        if field_num <= 0:
            break

        if wire_type == 0:  # varint
            val_res = _read_pb_varint(buf, pos)
            if val_res is None:
                break
            _, pos = val_res
        elif wire_type == 1:  # 64-bit
            if pos + 8 > n:
                break
            pos += 8
        elif wire_type == 2:  # length-delimited
            len_res = _read_pb_varint(buf, pos)
            if len_res is None:
                break
            ln, pos = len_res
            if ln < 0 or pos + ln > n:
                break
            chunk = buf[pos:pos + ln]
            pos += ln
            if not chunk:
                continue
            text_val = html.unescape(chunk.decode("utf-8", errors="ignore")).strip()
            if field_num == 1 and not out["md5"]:
                cand = text_val.lower()
                if _EMOJI_MD5_RE.match(cand):
                    out["md5"] = cand
            elif field_num == 2 and not out["cdnurl"]:
                if text_val.lower().startswith(("http://", "https://")):
                    out["cdnurl"] = text_val
            elif field_num == 5 and not out["encrypt_url"]:
                if text_val.lower().startswith(("http://", "https://")):
                    out["encrypt_url"] = text_val
            elif field_num == 6 and not out["aeskey"]:
                if re.fullmatch(r"[0-9a-f]{16,64}", text_val, re.I):
                    out["aeskey"] = text_val.lower()
            elif field_num == 8 and not out["thumb_encrypt_url"]:
                if text_val.lower().startswith(("http://", "https://")):
                    out["thumb_encrypt_url"] = text_val
            elif field_num == 9 and not out["thumb_aeskey"]:
                if re.fullmatch(r"[0-9a-f]{16,64}", text_val, re.I):
                    out["thumb_aeskey"] = text_val.lower()
        elif wire_type == 5:  # 32-bit
            if pos + 4 > n:
                break
            pos += 4
        else:
            # wire_type 3/4 (deprecated group) 或非法值：立即安全停止，保留已解出的有效字段
            break
    return out


def is_appmsg_type8_emoji(raw) -> bool:
    """判断报文顶层是否为 AppMsg type=8 大表情卡片（不受 <refermsg> 嵌套干扰）。"""
    text = _normalize_xml(raw)
    if not text or "<appmsg" not in text.lower():
        return False
    # 剥离 <refermsg> 块，防止外层 type=57（引用一条 type=8 表情）被误判为顶层 type=8
    outer = _REFERMSG_STRIP_RE.sub("", text)
    fields = _fields_by_et(outer)
    if not fields:
        fields = _fields_by_regex(outer)
    elif not fields.get("type"):
        rg = _fields_by_regex(outer)
        if rg.get("type"):
            fields["type"] = rg["type"]
    return _as_int(fields.get("type"), 0) == 8


def parse_emoji_attrs(raw, trace_id=""):
    """提取表情包 XML 里的 ``md5`` / ``cdnurl`` / ``thumburl``（纯函数，不联网）。

    兼容两种形态：
      1. 传统 local_type=47：<emoji md5="..." cdnurl="..." thumburl="..."/>
      2. AppMsg type=8：<emoticonmd5> / <attachid> / <emojiinfo> Protobuf (field 1/2)
    """
    _t0 = time.time()
    norm = _normalize_xml(raw)
    out = {"md5": "", "cdnurl": "", "thumburl": ""}
    if not norm:
        _mlog("DEBUG", "表情 XML 为空", trace_id=trace_id, event="media.parse_err",
              fn="parse_emoji_attrs", xmlLen=0, errType="Empty", errMsg="empty xml",
              costMs=round((time.time() - _t0) * 1000.0, 1))
        return out
    # 剥离外层 <refermsg>，避免引用消息（type=57）的外层调用把被引用表情当成当前消息本身
    outer = _REFERMSG_STRIP_RE.sub("", norm)
    text = html.unescape(outer)

    # 1) 传统 <emoji .../> 属性提取
    for name in ("md5", "cdnurl", "thumburl"):
        m = re.search(r"\b%s\s*=\s*[\"']([^\"']+)[\"']" % name, text, re.I)
        if m:
            out[name] = m.group(1).strip()
    md5 = out["md5"].lower()
    out["md5"] = md5 if _EMOJI_MD5_RE.match(md5) else ""
    for name in ("cdnurl", "thumburl"):
        value = out[name]
        if not value.lower().startswith(("http://", "https://")):
            out[name] = ""

    # 2) AppMsg type=8 / <appattach> 扩展字段提取
    if not out["md5"]:
        m_em = _EMOTICON_MD5_TAG_RE.search(outer)
        if m_em:
            cand = _clean_fragment(m_em.group(1)).lower()
            if _EMOJI_MD5_RE.match(cand):
                out["md5"] = cand

    pb = None
    if not out["md5"] or not out["cdnurl"]:
        m_info = _EMOJIINFO_TAG_RE.search(outer)
        if m_info:
            try:
                pb = parse_emojiinfo_pb(m_info.group(1))
            except Exception as exc:  # noqa: BLE001
                pb = None
                _mlog("DEBUG", "表情 protobuf 解析回退", trace_id=trace_id,
                      event="media.parse_err", fn="parse_emoji_attrs",
                      xmlLen=len(norm), errType=type(exc).__name__, errMsg=str(exc)[:160],
                      costMs=round((time.time() - _t0) * 1000.0, 1))
            if not out["md5"] and pb.get("md5"):
                out["md5"] = pb["md5"]
            if not out["cdnurl"] and pb.get("cdnurl"):
                out["cdnurl"] = pb["cdnurl"]

    if not out["md5"]:
        m_att = _ATTACHID_MD5_RE.search(outer)
        if m_att:
            cand = m_att.group(1).strip().lower()
            if _EMOJI_MD5_RE.match(cand):
                out["md5"] = cand

    # 仅在 <cdnthumburl> 确为明文 http(s) URL 时才回退，自动过滤 305f0201... 十六进制 fileid
    if not out["thumburl"]:
        m_th = _CDNTHUMBURL_TAG_RE.search(outer)
        if m_th:
            cand = html.unescape(_clean_fragment(m_th.group(1))).strip()
            if cand.lower().startswith(("http://", "https://")):
                out["thumburl"] = cand

    if not (out["md5"] or out["cdnurl"] or out["thumburl"]):
        _mlog("DEBUG", "表情 XML 未解析出有效字段", trace_id=trace_id, event="media.parse_err",
              fn="parse_emoji_attrs", xmlLen=len(norm), errType="NoFields",
              errMsg="md5/cdnurl/thumburl all empty",
              costMs=round((time.time() - _t0) * 1000.0, 1))
    else:
        _mlog("DEBUG", "表情属性解析完成", trace_id=trace_id, event="media.parse",
              fn="parse_emoji_attrs", xmlLen=len(norm),
              costMs=round((time.time() - _t0) * 1000.0, 1))
    return out


_STICKER_REF_RE = re.compile(r"^[0-9a-f]{8}$", re.I)


def sticker_ref_id(value):
    """给一张表情包生成 8 位十六进制短引用（纯函数，不碰磁盘）。

    优先用微信表情 XML 里的 32 位 md5 前 8 位；没有 md5 时退回
    “规范化绝对路径的 sha1 前 8 位”。同一个文件每次得到同一个引用，
    桥接重启、宿主换会话都不会漂。空值 / 非法值返回空串，绝不生成
    ``[表情包#]`` 这种空引用。
    """
    raw = str(value or "").strip()
    if not raw:
        return ""
    if _EMOJI_MD5_RE.match(raw):
        return raw[:8].lower()
    try:
        stem = os.path.splitext(os.path.basename(raw))[0]
    except Exception:
        stem = ""
    # 落盘文件名就是 md5：缓存命中 / 重启后也能从路径反推出稳定短号。
    if _EMOJI_MD5_RE.match(stem or ""):
        return stem[:8].lower()
    try:
        canonical = os.path.normcase(os.path.abspath(raw))
    except Exception:
        canonical = raw
    return hashlib.sha1(canonical.encode("utf-8", "replace")).hexdigest()[:8]


def sticker_ref_marker(handle):
    """把短号包成模型可见的引用标记 ``[表情包#a1b2c3d4]``；非法短号返回空串。"""
    h = str(handle or "").strip().lower().lstrip("#＃")
    return "[表情包#%s]" % h if _STICKER_REF_RE.match(h) else ""


def append_sticker_ref(text, handle):
    """在正文末尾补一个表情包短引用标记；已有同一个标记则不重复追加。"""
    body = str(text or "").rstrip()
    marker = sticker_ref_marker(handle)
    if not marker:
        return body
    if marker in body:
        return body
    return (body + (" " if body else "") + marker).strip()


def _audio_endpoint(base: str) -> str:
    url = _as_text(base).strip()
    if not url:
        return ""
    url = url.rstrip("/")
    if re.search(r"/audio/transcriptions$", url, re.I):
        return url
    return url + "/audio/transcriptions"


def _cfg_truthy(value) -> bool:
    if isinstance(value, str):
        return value.strip().lower() not in (
            "", "0", "false", "off", "no", "none", "否", "关", "关闭", "禁用",
        )
    return bool(value)


def _pick_cfg(cfg, keys, default=""):
    for key in keys:
        value = cfg.get(key)
        if value is not None and _as_text(value).strip():
            return _as_text(value).strip()
    return default


def _multipart_body(fields: dict, filename: str, file_bytes: bytes, mime: str):
    boundary = "----wxbridge" + uuid.uuid4().hex
    chunks = []
    for name, value in fields.items():
        if value is None or value == "":
            continue
        chunks.append(
            ("--%s\r\nContent-Disposition: form-data; name=\"%s\"\r\n\r\n%s\r\n"
             % (boundary, name, value)).encode("utf-8")
        )
    safe_name = os.path.basename(filename or "voice.wav").replace('"', "_").replace("\r", "_").replace("\n", "_")
    chunks.append(
        ("--%s\r\nContent-Disposition: form-data; name=\"file\"; filename=\"%s\"\r\n"
         "Content-Type: %s\r\n\r\n" % (boundary, safe_name, mime)).encode("utf-8")
    )
    chunks.append(file_bytes)
    chunks.append(("\r\n--%s--\r\n" % boundary).encode("utf-8"))
    return b"".join(chunks), boundary


def _urllib_post(url, data=None, headers=None, timeout=_STT_TIMEOUT):
    if not _is_valid_http_endpoint(url):
        raise ValueError("语音接口地址无效（仅允许 http/https）")
    req = urllib.request.Request(url, data=data, headers=headers or {}, method="POST")
    if urllib.request.urlopen is not _ORIG_URLOPEN:
        resp_obj = urllib.request.urlopen(req, timeout=timeout)
    else:
        resp_obj = urllib.request.build_opener(_STTRedirectHandler()).open(
            req, timeout=timeout)
    with resp_obj as resp:
        try:
            final_url = resp.geturl() if callable(getattr(resp, "geturl", None)) else getattr(resp, "url", "")
        except Exception:
            final_url = ""
        if final_url:
            old_p = urllib.parse.urlsplit(url)
            new_p = urllib.parse.urlsplit(str(final_url))
            if ((old_p.hostname or "").lower() != (new_p.hostname or "").lower()
                    or ((old_p.scheme or "").lower() == "https"
                        and (new_p.scheme or "").lower() != "https")):
                raise ValueError("语音接口重定向被拦截")
        try:
            raw = resp.read(_STT_MAX_RESPONSE_BYTES + 1)
        except TypeError:
            raw = resp.read()
    if len(raw) > _STT_MAX_RESPONSE_BYTES:
        raise ValueError("语音接口响应超过 1MB 上限")
    return raw


def _is_valid_http_endpoint(url) -> bool:
    """语音接口只允许 http/https，拒绝 file:// 等本地协议与凭据/异常端口。"""
    u = _as_text(url).strip()
    if not u:
        return False
    try:
        parsed = urllib.parse.urlsplit(u)
    except Exception:
        return False
    if (parsed.scheme or "").lower() not in ("http", "https"):
        return False
    if not parsed.netloc or not parsed.hostname:
        return False
    if parsed.username or parsed.password:
        return False
    try:
        port = parsed.port
    except ValueError:
        return False
    return port is None or 1 <= port <= 65535


class _STTRedirectHandler(urllib.request.HTTPRedirectHandler):
    """语音接口重定向守卫：禁止跨主机、协议降级，以及带 Authorization 自动跟随。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        new_abs = urllib.parse.urljoin(getattr(req, "full_url", ""), str(newurl or ""))
        old_p = urllib.parse.urlsplit(getattr(req, "full_url", ""))
        new_p = urllib.parse.urlsplit(new_abs)
        has_auth = False
        try:
            has_auth = bool(req.get_header("Authorization"))
        except Exception:
            has_auth = False
        if has_auth:
            raise urllib.error.HTTPError(
                req.full_url, code, "redirect with Authorization blocked", headers, fp)
        if (old_p.hostname or "").lower() != (new_p.hostname or "").lower():
            raise urllib.error.HTTPError(
                req.full_url, code, "cross-host redirect blocked", headers, fp)
        try:
            old_port = old_p.port or (443 if (old_p.scheme or "").lower() == "https" else 80)
            new_port = new_p.port or (443 if (new_p.scheme or "").lower() == "https" else 80)
        except ValueError:
            old_port, new_port = -1, -2
        if old_port != new_port:
            raise urllib.error.HTTPError(
                req.full_url, code, "cross-port redirect blocked", headers, fp)
        if not _is_valid_http_endpoint(new_abs):
            raise urllib.error.HTTPError(
                req.full_url, code, "redirect blocked by URL policy", headers, fp)
        if (old_p.scheme or "").lower() == "https" and (new_p.scheme or "").lower() != "https":
            raise urllib.error.HTTPError(
                req.full_url, code, "https downgrade redirect blocked", headers, fp)
        return super().redirect_request(req, fp, code, msg, headers, new_abs)


def _invoke_http_post(http_post, url, body, headers, timeout):
    """调用注入的 http_post；兼容 `(url, data=..., headers=..., timeout=...)`。"""
    if http_post is None:
        return _urllib_post(url, data=body, headers=headers, timeout=timeout)
    try:
        return http_post(url, data=body, headers=headers, timeout=timeout)
    except TypeError:
        # 单测里有人喜欢写成 (url, data, headers, timeout) 位置参数
        return http_post(url, body, headers, timeout)


def _decode_payload(payload):
    if isinstance(payload, bytes):
        for enc in ("utf-8", "utf-8-sig", "gb18030"):
            try:
                return payload.decode(enc)
            except UnicodeDecodeError:
                continue
        return payload.decode("utf-8", "replace")
    return payload


def _parse_stt_response(resp):
    """把 urllib / requests / 单测 mock 的返回值统一成 (text, reason)。"""
    status = None
    payload = resp

    if isinstance(resp, tuple) and len(resp) == 2:
        status, payload = resp
    elif hasattr(resp, "status_code"):
        status = getattr(resp, "status_code", None)
    elif hasattr(resp, "status"):
        status = getattr(resp, "status", None)

    if hasattr(payload, "json") and callable(getattr(payload, "json")):
        try:
            payload = payload.json()
        except Exception:
            pass
    elif hasattr(payload, "read") and callable(getattr(payload, "read")):
        try:
            try:
                payload = payload.read(_STT_MAX_RESPONSE_BYTES + 1)
            except TypeError:
                payload = payload.read()
        except Exception:
            pass

    if isinstance(payload, (bytes, bytearray)) and len(payload) > _STT_MAX_RESPONSE_BYTES:
        return None, "响应超过 1MB 上限"
    if isinstance(payload, str) and len(payload.encode("utf-8", "ignore")) > _STT_MAX_RESPONSE_BYTES:
        return None, "响应超过 1MB 上限"

    payload = _decode_payload(payload)

    if status is not None:
        try:
            status = int(status)
        except Exception:
            status = None
    if status is not None and not (200 <= status < 300):
        reason = _clean_fragment(payload, max_len=200) if isinstance(payload, str) else str(payload)[:200]
        return None, "HTTP %s: %s" % (status, reason or "请求失败")

    if isinstance(payload, dict):
        text = payload.get("text")
        if text is None:
            text = payload.get("result") or payload.get("transcript")
        if text is None and payload.get("error"):
            return None, "接口报错: %s" % _clean_fragment(payload.get("error"), max_len=200)
        text = _as_text(text).strip()
        if not text:
            return None, "识别结果为空"
        return text, "ok"

    if isinstance(payload, str):
        raw = payload.strip()
        if not raw:
            return None, "识别结果为空"
        if raw[:1] in ("{", "["):
            try:
                import json
                obj = json.loads(raw)
                if isinstance(obj, dict):
                    text = obj.get("text") or obj.get("result") or obj.get("transcript")
                    if text is None and obj.get("error"):
                        return None, "接口报错: %s" % _clean_fragment(obj.get("error"), max_len=200)
                    text = _as_text(text).strip()
                    if not text:
                        return None, "识别结果为空"
                    return text, "ok"
            except Exception:
                pass
        return raw, "ok"

    return None, "接口返回格式不认识"


def _ffmpeg_exe(explicit=""):
    """探测可用 ffmpeg 可执行路径：优先显式传参 -> PATH -> imageio_ffmpeg 兜底。"""
    exp = str(explicit or "").strip()
    if exp and (os.path.isfile(exp) or shutil.which(exp)):
        return exp
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg
        fb = imageio_ffmpeg.get_ffmpeg_exe()
        if fb and os.path.isfile(fb):
            return fb
    except Exception:
        pass
    return exp or ""


def _convert_to_wav(path: str):
    """ffmpeg 转临时 wav；没有 ffmpeg / 失败返回 None。调用方负责清理。"""
    ffmpeg = _ffmpeg_exe()
    if not ffmpeg:
        return None
    fd, tmp = tempfile.mkstemp(suffix=".wav", prefix="wxbridge_stt_")
    os.close(fd)
    try:
        proc = subprocess.run(
            [ffmpeg, "-y", "-loglevel", "error", "-nostdin",
             "-protocol_whitelist", "file",
             "-i", os.path.abspath(str(path)),
             "-ar", "16000", "-ac", "1", tmp],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=_FFMPEG_TIMEOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if proc.returncode == 0 and os.path.isfile(tmp) and os.path.getsize(tmp) > 0:
            return tmp
    except Exception:
        pass
    try:
        os.unlink(tmp)
    except Exception:
        pass
    return None


_LOCAL_VOICE_ENDPOINTS = frozenset({"local", "offline", "whisper", "faster-whisper", "本地", "本机"})
_VIDEO_FILE_EXTS = frozenset({".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"})


def is_video_file_card(card) -> bool:
    """判断 parse_appmsg_xml 返回的文件卡片是不是常见视频文件（如 .mp4/.mov/.mkv）。"""
    if not isinstance(card, dict):
        return False
    if str(card.get("kind") or "").strip().lower() != "file":
        return False
    ext = str(card.get("file_ext") or "").strip().lower().lstrip(".")
    if ext and ("." + ext) in _VIDEO_FILE_EXTS:
        return True
    title = str(card.get("title") or "").strip()
    if title:
        _, tail = os.path.splitext(title)
        if tail.lower() in _VIDEO_FILE_EXTS:
            return True
    return False


def transcribe_local_voice(
    audio_path,
    work_dir=None,
    ffmpeg_bin=None,
    asr_python=None,
    asr_model=None,
    asr_script=None,
    max_seconds=120,
    timeout=60.0,
    runner=None,
):
    """使用本机离线 faster-whisper 听写微信语音条，返回 ``(text, "ok")`` 或 ``(None, reason)``。"""
    path = _as_text(audio_path).strip()
    if not path or not os.path.isfile(path):
        return None, "音频文件不存在"
    wd = work_dir or os.path.dirname(os.path.abspath(path))
    d_py, d_md, d_sc = _resolve_default_asr_paths()
    py = asr_python or d_py
    md = asr_model or d_md
    sc = asr_script or d_sc
    ff = _ffmpeg_exe(ffmpeg_bin) or "ffmpeg"
    text, note = transcribe_local_video_audio(
        path,
        wd,
        ffmpeg_bin=ff,
        asr_python=py,
        asr_model=md,
        asr_script=sc,
        max_seconds=max_seconds,
        timeout=timeout,
        runner=runner,
    )
    if text:
        return text, "ok"
    return None, note or "本机听写无结果"


def transcribe_voice(audio_path, cfg, http_post=None, local_fn=None, trace_id=""):
    """可插拔语音转文字（支持云端 OpenAI 兼容 STT，或 endpoint=local 走本机离线 faster-whisper）。

    返回 `(识别文本, "ok")` 或 `(None, 错误原因)`。任何未启用 / 没文件都会
    立即返回 `(None, "未启用或无文件")`，调用方直接使用 parse_voice_meta 的
    fallback_text，绝不阻塞主循环。成功路径超时 12 秒，临时文件在 finally 清理。

    注入的 `http_post` 约定签名为
    `http_post(url, data=<multipart bytes>, headers=<dict>, timeout=12.0)`；
    返回值支持 `(status, body)`、bytes/str、dict，或带 `.status_code` /
    `.json()` / `.read()` 的 requests 风格对象。
    """
    _t0 = time.time()
    cfg = cfg if isinstance(cfg, dict) else {}
    path = _as_text(audio_path).strip()
    endpoint = _pick_cfg(cfg, ("语音接口", "语音接口地址", "stt_url", "stt_endpoint", "api_base"))
    enabled = _cfg_truthy(cfg.get("语音转文字"))
    engine = "local" if str(endpoint or "").strip().lower() in _LOCAL_VOICE_ENDPOINTS else "http"
    model = _pick_cfg(cfg, ("语音模型", "model"), "")
    if not model:
        if engine == "local":
            # 本地 faster-whisper 没显式填模型名时，日志打实际模型目录基名（如 faster-whisper-small），
            # 探测不到再退成 "local"；绝不把本地听写伪装成云端 whisper-1。
            try:
                _d_md = _resolve_default_asr_paths()[1]
                model = (os.path.basename(str(_d_md).rstrip("\\/"))
                         if _d_md else "local")
            except Exception:
                model = "local"
            model = model or "local"
        else:
            model = "whisper-1"

    def _asr_done(ok, *, text_len=0, bytes_len=0, err=""):
        _mlog("INFO" if ok else "WARN", "语音转写完成" if ok else "语音转写失败",
              trace_id=trace_id, event="media.asr", engine=engine, model=model,
              bytes=bytes_len, textLen=text_len, ok=bool(ok), err=err,
              costMs=round((time.time() - _t0) * 1000.0, 1))

    if not enabled or not endpoint or not path:
        _asr_done(False, err="未启用或无文件")
        return None, "未启用或无文件"
    try:
        if not os.path.isfile(path) or os.path.getsize(path) <= 0:
            _asr_done(False, err="未启用或无文件")
            return None, "未启用或无文件"
    except OSError:
        _asr_done(False, err="未启用或无文件")
        return None, "未启用或无文件"

    if endpoint.strip().lower() in _LOCAL_VOICE_ENDPOINTS:
        fn = local_fn if callable(local_fn) else transcribe_local_voice
        try:
            text, status = fn(path)
            _asr_done(bool(text), text_len=len(str(text or "")), bytes_len=os.path.getsize(path),
                      err="" if text else str(status or ""))
            return text, status
        except Exception as exc:
            _asr_done(False, err="本机听写异常: %s" % exc)
            return None, "本机听写异常: %s" % exc

    if not _is_valid_http_endpoint(endpoint):
        _asr_done(False, err="语音接口地址无效（仅允许 http/https）")
        return None, "语音接口地址无效（仅允许 http/https）"

    temp_path = None
    _audio_bytes = 0
    try:
        ext = os.path.splitext(path)[1].lower()
        send_path = path
        mime = _VOICE_MIME.get(ext)
        if ext not in _VOICE_EXTS or not mime:
            temp_path = _convert_to_wav(path)
            if not temp_path:
                _asr_done(False, err="不支持的音频格式")
                return None, "不支持的音频格式"
            send_path = temp_path
            ext = ".wav"
            mime = _VOICE_MIME[".wav"]
        else:
            mime = _VOICE_MIME.get(ext, "application/octet-stream")

        try:
            try:
                if os.path.getsize(send_path) > _STT_MAX_AUDIO_BYTES:
                    _asr_done(False, err="音频文件超过 25MB 上限")
                    return None, "音频文件超过 25MB 上限"
            except OSError:
                pass
            with open(send_path, "rb") as f:
                audio = f.read(_STT_MAX_AUDIO_BYTES + 1)
        except OSError as exc:
            _asr_done(False, err="读取音频失败: %s" % exc)
            return None, "读取音频失败: %s" % exc
        if not audio:
            _asr_done(False, err="音频文件为空")
            return None, "音频文件为空"
        if len(audio) > _STT_MAX_AUDIO_BYTES:
            _asr_done(False, err="音频文件超过 25MB 上限")
            return None, "音频文件超过 25MB 上限"
        _audio_bytes = len(audio)

        url = _audio_endpoint(endpoint)
        if not url:
            _asr_done(False, bytes_len=_audio_bytes, err="语音接口未配置")
            return None, "语音接口未配置"
        language = _pick_cfg(cfg, ("语音语言", "language"), "")
        fields = {"model": model, "response_format": "json"}
        if language:
            fields["language"] = language
        body, boundary = _multipart_body(fields, os.path.basename(send_path), audio, mime)
        headers = {
            "Content-Type": "multipart/form-data; boundary=%s" % boundary,
            "Accept": "application/json",
        }
        key = _pick_cfg(
            cfg,
            ("语音密钥", "语音接口密钥", "语音Key", "语音APIKey", "api_key", "apiKey", "stt_api_key"),
            "",
        )
        if key:
            headers["Authorization"] = "Bearer " + key

        try:
            resp = _invoke_http_post(http_post, url, body, headers, _STT_TIMEOUT)
        except Exception as exc:
            _asr_done(False, bytes_len=_audio_bytes, err="请求失败: %s" % exc)
            return None, "请求失败: %s" % exc

        text, reason = _parse_stt_response(resp)
        if text:
            _asr_done(True, text_len=len(str(text)), bytes_len=_audio_bytes)
            return text, "ok"
        _asr_done(False, bytes_len=_audio_bytes, err=reason or "识别结果为空")
        return None, reason or "识别结果为空"
    except Exception as exc:
        _asr_done(False, bytes_len=_audio_bytes, err="语音转写失败: %s" % exc)
        return None, "语音转写失败: %s" % exc
    finally:
        if temp_path:
            try:
                os.unlink(temp_path)
            except Exception:
                pass


# ---------------------------------------------------------------------------
# 发图前防白板 / 剪贴板保护
# ---------------------------------------------------------------------------

def _validate_image_path(path):
    p = _as_text(path).strip()
    if not p:
        return False, None, "图片路径为空"
    try:
        if not os.path.exists(p):
            return False, p, "图片文件不存在"
        if not os.path.isfile(p):
            return False, p, "图片路径不是文件"
        if os.path.getsize(p) <= 0:
            return False, p, "图片是空文件"
    except OSError as exc:
        return False, p, "图片文件读不到: %s" % exc
    return True, p, "ok"


ANIMATED_GIF_MAX_BYTES = 10 * 1024 * 1024
STICKER_GIF_CACHE_LIMIT = 400

VIDEO_EXTS = frozenset({".mp4", ".mov", ".webm", ".mkv", ".m4v"})
MAX_OUTBOUND_VIDEO_BYTES = 100 * 1024 * 1024


def is_video_path(path) -> bool:
    """判断路径字符串扩展名是否属于可直发的视频格式（大小写不敏感）。"""
    p = _as_text(path).strip()
    if not p:
        return False
    return os.path.splitext(p)[1].lower() in VIDEO_EXTS


def is_animated_gif(path, max_bytes=None):
    """纯判断：path 是否为可走 CF_HDROP 原生直发的动画 GIF（多帧且未超体积上限）。"""
    ok, p, _why = _validate_image_path(path)
    if not ok:
        return False
    try:
        limit = int(ANIMATED_GIF_MAX_BYTES if max_bytes is None else max_bytes)
        if limit <= 0 or os.path.getsize(p) > limit:
            return False
    except (OSError, TypeError, ValueError):
        return False
    try:
        from PIL import Image
    except Exception:
        return False
    try:
        with Image.open(p) as im:
            fmt = str(getattr(im, "format", "") or "").upper()
            if fmt != "GIF":
                return False
            if bool(getattr(im, "is_animated", False)):
                return True
            return int(getattr(im, "n_frames", 1) or 1) > 1
    except Exception:
        return False


def is_animated_webp(path, max_bytes=None):
    """纯判断：path 是否为多帧动画 WebP。"""
    ok, p, _why = _validate_image_path(path)
    if not ok:
        return False
    try:
        limit = int(ANIMATED_GIF_MAX_BYTES if max_bytes is None else max_bytes)
        if limit <= 0 or os.path.getsize(p) > limit:
            return False
    except (OSError, TypeError, ValueError):
        return False
    try:
        from PIL import Image
    except Exception:
        return False
    try:
        with Image.open(p) as im:
            fmt = str(getattr(im, "format", "") or "").upper()
            if fmt != "WEBP":
                return False
            if bool(getattr(im, "is_animated", False)):
                return True
            return int(getattr(im, "n_frames", 1) or 1) > 1
    except Exception:
        return False


def is_static_meme_candidate(path, max_bytes=2 * 1024 * 1024):
    """判断普通微信图片（type=图片）是否符合静态表情包/梗图特征（排除长截图与大照片）。"""
    ok, p, _why = _validate_image_path(path)
    if not ok:
        return False
    try:
        size = os.path.getsize(p)
        if size <= 0 or size > int(max_bytes):
            return False
    except (OSError, TypeError, ValueError):
        return False
    try:
        from PIL import Image
    except Exception:
        return False
    try:
        with Image.open(p) as im:
            w, h = im.size
            if w < 48 or h < 48 or w > 1280 or h > 1280:
                return False
            ratio = float(w) / float(h)
            return 0.4 <= ratio <= 2.5
    except Exception:
        return False


def _rgba_to_gif_frame(im, reserve_slot=False):
    """把单帧 PIL Image 转为带高质量自适应调色板的 P 模式帧，保留透明通道。

    当 ``reserve_slot=True``（双帧静态 GIF 兼容模式）时，量化颜色数少留 1 个槽位：
    - 透明图：仅用索引 ``0..253``，空出 ``254`` 专供第 2 帧微调单像素，``255`` 为透明索引；
    - 不透明图：仅用索引 ``0..254``，空出 ``255`` 专供第 2 帧微调单像素；
    绝不劫持原图已有像素正在使用的调色板槽，彻底杜绝第 2 帧闪白点/白块。
    返回 ``(pal_img, trans_idx, spare_idx)``。
    """
    from PIL import Image

    rgba = im.convert("RGBA")
    alpha = rgba.getchannel("A")
    alpha_extrema = alpha.getextrema()
    has_trans = bool(alpha_extrema and alpha_extrema[0] < 128)
    dither_cls = getattr(Image, "Dither", Image)
    dither_fs = getattr(dither_cls, "FLOYDSTEINBERG", 3)
    quant_cls = getattr(Image, "Quantize", Image)
    mediancut = getattr(quant_cls, "MEDIANCUT", 0)

    if has_trans:
        # 先把透明区域铺成干净白底（消除 PNG 透明像素隐藏 RGB 垃圾值在抖动时扩散成边缘杂点）
        clean_bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        rgb = Image.alpha_composite(clean_bg, rgba).convert("RGB")
        n_colors = 254 if reserve_slot else 255
        try:
            pal = rgb.quantize(colors=n_colors, method=mediancut, dither=dither_fs)
        except Exception:
            pal = rgb.convert("P", palette=getattr(getattr(Image, "Palette", Image), "ADAPTIVE", 1), colors=n_colors)
        mask = Image.eval(alpha, lambda a: 255 if a < 128 else 0)
        pal.paste(255, mask)
        return pal, 255, (254 if reserve_slot else None)

    rgb = rgba.convert("RGB")
    n_colors = 255 if reserve_slot else 256
    try:
        pal = rgb.quantize(colors=n_colors, method=mediancut, dither=dither_fs)
    except Exception:
        pal = rgb.convert("P", palette=getattr(getattr(Image, "Palette", Image), "ADAPTIVE", 1), colors=n_colors)
    return pal, None, (255 if reserve_slot else None)


def _prune_gif_cache(cache_dir, limit=STICKER_GIF_CACHE_LIMIT):
    """控制 GIF 缓存目录文件数量，超出上限时淘汰最旧的条目并清掉超时孤立 .tmp。"""
    try:
        entries = []
        now_ts = time.time()
        for fn in os.listdir(cache_dir):
            fp = os.path.join(cache_dir, fn)
            low = fn.lower()
            if low.endswith(".tmp"):
                try:
                    if now_ts - os.path.getmtime(fp) > 1800:
                        os.unlink(fp)
                except OSError:
                    pass
                continue
            if not low.endswith(".gif"):
                continue
            try:
                st = os.stat(fp)
                entries.append((max(st.st_atime, st.st_mtime), fp))
            except OSError:
                pass
        if len(entries) <= int(limit):
            return
        entries.sort(key=lambda x: x[0])
        for _mt, fp in entries[: len(entries) - int(limit) + 32]:
            try:
                os.unlink(fp)
            except OSError:
                pass
    except Exception:
        pass


def convert_to_wechat_sticker_gif(
    path,
    cache_dir=None,
    max_side=320,
    dual_frame=True,
    max_bytes=None,
):
    """将图片按需转为可供微信 4.2 CF_HDROP 发成原生表情气泡的标准 GIF（带哈希缓存）。

    返回 ``(gif_path, temp_to_cleanup_or_None)``；失败返回 ``(None, None)``。
    - 多帧动画 GIF（未超限）：原样返回，不重编码；
    - 多帧动画 WebP：逐帧转为动画 GIF（保留透明与帧间隔）；
    - 静态 PNG/JPG/WebP/单帧 GIF：等比缩放到 ``<= max_side``，用自适应 256 色调色板保留透明底；
      ``dual_frame=True`` 时写 2 帧同画面（``duration=[1000, 1000], loop=1, optimize=False``），
      肉眼完全静止但可 100% 触发 PC 微信原生表情气泡。
    """
    ok, p, _why = _validate_image_path(path)
    if not ok:
        return None, None
    limit = int(ANIMATED_GIF_MAX_BYTES if max_bytes is None else max_bytes)
    try:
        from PIL import Image
    except Exception:
        return None, None

    try:
        with Image.open(p) as im:
            fmt = str(getattr(im, "format", "") or "").upper()
            n_frames = int(getattr(im, "n_frames", 1) or 1)
            animated = bool(getattr(im, "is_animated", False)) or n_frames > 1
            if fmt == "GIF" and animated:
                if 0 < os.path.getsize(p) <= limit:
                    if os.path.splitext(p)[1].lower() == ".gif":
                        return p, None
                    fd, tmp = tempfile.mkstemp(suffix=".gif", prefix="wxbridge_anim_")
                    os.close(fd)
                    shutil.copyfile(p, tmp)
                    return tmp, tmp

            # 缓存命中直接返回，避免重复编码（d2v2 淘汰旧版调色板错位闪白块缓存）
            side = max(64, min(640, int(max_side or 320)))
            tag = "anim" if (fmt == "WEBP" and animated) else ("d2v2" if dual_frame else "d1")
            target_path = None
            is_temp = False
            if cache_dir:
                try:
                    os.makedirs(cache_dir, exist_ok=True)
                    h = hashlib.sha256()
                    with open(p, "rb") as rf:
                        for chunk in iter(lambda: rf.read(65536), b""):
                            h.update(chunk)
                    digest = h.hexdigest()[:16]
                    target_path = os.path.join(cache_dir, f"{digest}_{tag}_{side}.gif")
                    if os.path.isfile(target_path) and 0 < os.path.getsize(target_path) <= limit:
                        try:
                            os.utime(target_path, (time.time(), os.path.getmtime(target_path)))
                        except OSError:
                            pass
                        return target_path, None
                except Exception:
                    target_path = None

            if not target_path:
                fd, target_path = tempfile.mkstemp(suffix=".gif", prefix="wxbridge_stgif_")
                os.close(fd)
                is_temp = True

            resample = getattr(getattr(Image, "Resampling", Image), "LANCZOS", getattr(Image, "LANCZOS", 1))

            def _fit(img_obj):
                w, h_px = img_obj.size
                if max(w, h_px) <= side:
                    return img_obj
                scale = float(side) / float(max(w, h_px))
                nw = max(1, int(round(w * scale)))
                nh = max(1, int(round(h_px * scale)))
                return img_obj.resize((nw, nh), resample)

            tmp_write = target_path if is_temp else f"{target_path}.{uuid.uuid4().hex[:6]}.tmp"
            try:
                if fmt == "WEBP" and animated:
                    frames = []
                    durations = []
                    trans_idx = None
                    step = max(1, n_frames // 60) if n_frames > 60 else 1
                    for idx in range(0, n_frames, step):
                        try:
                            im.seek(idx)
                            frame_img = _fit(im.convert("RGBA"))
                            pf, ti, _spare = _rgba_to_gif_frame(frame_img, reserve_slot=False)
                            frames.append(pf)
                            if ti is not None:
                                trans_idx = ti
                            dur = int(im.info.get("duration", 80) or 80) * step
                            durations.append(max(20, min(5000, dur)))
                        except Exception:
                            break
                    if not frames:
                        raise ValueError("动画 WebP 无可用帧")
                    save_kw = {
                        "format": "GIF",
                        "save_all": True,
                        "append_images": frames[1:],
                        "duration": durations if len(durations) == len(frames) else 80,
                        "loop": int(im.info.get("loop", 0) or 0),
                        "disposal": 2 if trans_idx is not None else 0,
                    }
                    if trans_idx is not None:
                        save_kw["transparency"] = trans_idx
                    frames[0].save(tmp_write, **save_kw)
                else:
                    if animated:
                        try:
                            im.seek(0)
                        except Exception:
                            pass
                    im.load()
                    fitted = _fit(im)
                    pf, trans_idx, spare_idx = _rgba_to_gif_frame(fitted, reserve_slot=bool(dual_frame))
                    if dual_frame:
                        w_f, h_f = pf.size
                        pf2 = pf.copy()
                        if w_f > 0 and h_f > 0 and spare_idx is not None:
                            # Pillow 遇到两帧像素完全一致时会跳过写第 2 帧；
                            # spare_idx 是量化阶段预留的 0 像素空闲槽，把仅差 1/255 亮度的颜色
                            # 同步写进 pf 与 pf2 共用的全局调色板，仅将单个不透明像素切到 spare_idx：
                            # 全图两帧最大 RGB 差 <= 1，绝不会劫持原图任何已有颜色槽导致闪白点/白块。
                            pal_data = list(pf.getpalette() or [])
                            if len(pal_data) < 768:
                                pal_data.extend([0] * (768 - len(pal_data)))
                            px_x, px_y = w_f - 1, h_f - 1
                            orig_idx = int(pf.getpixel((px_x, px_y)))
                            if trans_idx is not None and orig_idx == trans_idx:
                                # 透明图优先挑一个不透明像素微调，绝不在透明背景角落留点
                                cx, cy = w_f // 2, h_f // 2
                                if int(pf.getpixel((cx, cy))) != trans_idx:
                                    px_x, px_y = cx, cy
                                    orig_idx = int(pf.getpixel((cx, cy)))
                                else:
                                    for yy in range(0, h_f, max(1, h_f // 16)):
                                        found_px = False
                                        for xx in range(0, w_f, max(1, w_f // 16)):
                                            if int(pf.getpixel((xx, yy))) != trans_idx:
                                                px_x, px_y = xx, yy
                                                orig_idx = int(pf.getpixel((xx, yy)))
                                                found_px = True
                                                break
                                        if found_px:
                                            break
                            r0 = pal_data[orig_idx * 3]
                            g0 = pal_data[orig_idx * 3 + 1]
                            b0 = pal_data[orig_idx * 3 + 2]
                            pal_data[spare_idx * 3] = r0 ^ 1
                            pal_data[spare_idx * 3 + 1] = g0
                            pal_data[spare_idx * 3 + 2] = b0
                            shared_pal = pal_data[:768]
                            pf.putpalette(shared_pal)
                            pf2.putpalette(shared_pal)
                            pf2.putpixel((px_x, px_y), spare_idx)
                        save_kw = {
                            "format": "GIF",
                            "save_all": True,
                            "append_images": [pf2],
                            "duration": [1000, 1000],
                            "loop": 1,
                            "optimize": False,
                            "disposal": 1 if trans_idx is not None else 0,
                        }
                        if trans_idx is not None:
                            save_kw["transparency"] = trans_idx
                        pf.save(tmp_write, **save_kw)
                    else:
                        save_kw = {"format": "GIF"}
                        if trans_idx is not None:
                            save_kw["transparency"] = trans_idx
                            save_kw["disposal"] = 2
                        pf.save(tmp_write, **save_kw)

                if not os.path.isfile(tmp_write) or os.path.getsize(tmp_write) <= 0:
                    raise OSError("生成的 GIF 为空")
                if os.path.getsize(tmp_write) > limit:
                    raise OSError("生成的 GIF 超出体积上限")
                if tmp_write != target_path:
                    os.replace(tmp_write, target_path)
                    _prune_gif_cache(cache_dir)
                return target_path, (target_path if is_temp else None)
            except Exception:
                try:
                    if os.path.isfile(tmp_write):
                        os.unlink(tmp_write)
                except OSError:
                    pass
                if is_temp:
                    try:
                        if os.path.isfile(target_path):
                            os.unlink(target_path)
                    except OSError:
                        pass
                return None, None
    except Exception:
        return None, None


def prepare_image_for_paste(path, as_sticker=False, dual_frame=True, cache_dir=None, trace_id=""):
    """发图前预处理：保留可直发动画 GIF，按需将表情包转标准 GIF，易白板静态图转 RGB PNG。

    返回 `(要发送的路径, 需要清理的临时文件或 None)`。
    - ``as_sticker=True`` 时：走 ``convert_to_wechat_sticker_gif`` 转为可供微信 4.2
      ``CF_HDROP`` 直发成原生表情气泡的标准 ``.gif``（原图库不动，带哈希缓存）；
      转换失败自动回落原有防白板 PNG 路线。
    - 多帧动画 GIF（未超过 ``ANIMATED_GIF_MAX_BYTES``）：保留全部动画帧直发；
    - 多帧动画 WebP：自动转为动画 GIF 走原生动图直发；
    - 其它静态图 / 超限图：转 RGB PNG 防止粘贴位图变白板。
    """
    _t0 = time.time()
    _src_fmt = os.path.splitext(str(path or ""))[1].lower().lstrip(".") or "unknown"

    def _paste_log(ok, out_path="", err="", *, src_fmt=None, dst_fmt=None, bytes_len=0):
        _cost = round((time.time() - _t0) * 1000.0, 1)
        _lvl = "DEBUG" if (ok and _cost <= 2000.0 and not err) else "WARN"
        _mlog(_lvl, "发图预处理完成" if ok else "发图预处理失败",
              trace_id=trace_id, event="media.paste_prep",
              srcFmt=src_fmt or _src_fmt,
              dstFmt=dst_fmt if dst_fmt is not None else (
                  os.path.splitext(str(out_path or ""))[1].lower().lstrip(".") or "unknown"),
              bytes=bytes_len, costMs=_cost, err=err)

    if is_video_path(path):
        p = _as_text(path).strip()
        try:
            if not p or not os.path.exists(p) or not os.path.isfile(p):
                _paste_log(False, err="视频文件不存在")
                return None, None
            size = os.path.getsize(p)
            if size <= 0 or size > MAX_OUTBOUND_VIDEO_BYTES:
                _paste_log(False, err="视频过大或为空", bytes_len=size)
                return None, None
            _paste_log(True, p, bytes_len=size, dst_fmt="video")
            return os.path.abspath(p), None
        except OSError as exc:
            _paste_log(False, err=str(exc)[:160])
            return None, None

    ok, p, _why = _validate_image_path(path)
    if not ok:
        _paste_log(False, err=_why)
        return None, None
    if as_sticker:
        gif_p, gif_tmp = convert_to_wechat_sticker_gif(
            p, cache_dir=cache_dir, dual_frame=dual_frame,
        )
        if gif_p:
            try:
                _paste_log(True, gif_p, bytes_len=os.path.getsize(gif_p), dst_fmt="gif")
            except Exception:
                _paste_log(True, gif_p, dst_fmt="gif")
            return gif_p, gif_tmp
    elif is_animated_webp(p):
        gif_p, gif_tmp = convert_to_wechat_sticker_gif(
            p, cache_dir=cache_dir, dual_frame=dual_frame,
        )
        if gif_p:
            try:
                _paste_log(True, gif_p, bytes_len=os.path.getsize(gif_p), dst_fmt="gif")
            except Exception:
                _paste_log(True, gif_p, dst_fmt="gif")
            return gif_p, gif_tmp
    try:
        from PIL import Image
    except Exception:
        # 没有 Pillow 时至少别挡住发图；调用方按原图处理
        _paste_log(True, p, err="", src_fmt=_src_fmt)
        return p, None

    tmp = None
    try:
        with Image.open(p) as im:
            fmt = str(getattr(im, "format", "") or "").upper()
            mode = str(getattr(im, "mode", "") or "").upper()
            animated = bool(getattr(im, "is_animated", False))
            try:
                animated = animated or int(getattr(im, "n_frames", 1) or 1) > 1
            except Exception:
                pass

            if fmt == "GIF" and animated:
                try:
                    file_size = os.path.getsize(p)
                except OSError:
                    file_size = 0
                if 0 < file_size <= int(ANIMATED_GIF_MAX_BYTES):
                    if os.path.splitext(p)[1].lower() == ".gif":
                        try:
                            _paste_log(True, p, bytes_len=os.path.getsize(p), dst_fmt="gif")
                        except Exception:
                            _paste_log(True, p, dst_fmt="gif")
                        return p, None
                    fd, tmp = tempfile.mkstemp(suffix=".gif", prefix="wxbridge_anim_")
                    os.close(fd)
                    shutil.copyfile(p, tmp)
                    if os.path.getsize(tmp) <= 0:
                        raise OSError("临时 GIF 是空文件")
                    _paste_log(True, tmp, bytes_len=os.path.getsize(tmp), dst_fmt="gif")
                    return tmp, tmp

            if fmt in ("PNG", "JPEG") and mode == "RGB" and not animated:
                try:
                    _paste_log(True, p, bytes_len=os.path.getsize(p), dst_fmt=fmt.lower())
                except Exception:
                    _paste_log(True, p, dst_fmt=fmt.lower())
                return p, None

            if animated:
                try:
                    im.seek(0)
                except Exception:
                    pass
            im.load()

            bands = set()
            try:
                bands = set(im.getbands())
            except Exception:
                pass
            transparent = bool({"A", "a"} & bands) or mode in ("RGBA", "LA", "PA") or mode == "P"
            if transparent:
                rgba = im.convert("RGBA")
                # 透明贴纸不能一律铺白：白字透明表情包会和白底融成空白图。
                # 只看不透明像素（alpha > 32）的平均亮度；几乎全是高亮白字时
                # 改用柔和深灰底，暗色/彩色贴纸仍保持白底。
                bg_color = (255, 255, 255)
                try:
                    from PIL import ImageStat

                    alpha = rgba.getchannel("A")
                    mask = alpha.point(lambda a: 255 if a > 32 else 0)
                    stat = ImageStat.Stat(rgba.convert("L"), mask)
                    valid_pixels = int(stat.count[0] or 0)
                    avg_luma = float(stat.mean[0] or 0.0) if valid_pixels else 0.0
                    if valid_pixels > 0 and avg_luma >= 225.0:
                        bg_color = (48, 48, 48)
                except Exception:
                    bg_color = (255, 255, 255)
                bg = Image.new("RGB", rgba.size, bg_color)
                bg.paste(rgba, mask=rgba.getchannel("A"))
                out = bg
            else:
                out = im.convert("RGB")

            fd, tmp = tempfile.mkstemp(suffix=".png", prefix="wxbridge_rgb_")
            os.close(fd)
            out.save(tmp, format="PNG")
            if os.path.getsize(tmp) <= 0:
                raise OSError("临时 PNG 是空文件")
            _paste_log(True, tmp, bytes_len=os.path.getsize(tmp), dst_fmt="png")
            return tmp, tmp
    except Exception as exc:
        if tmp:
            try:
                os.unlink(tmp)
            except Exception:
                pass
        # 预处理失败按原图发，保持和旧桥接一致的降级行为
        try:
            _paste_log(False, p, err=str(exc)[:160], dst_fmt=_src_fmt,
                       bytes_len=os.path.getsize(p) if os.path.exists(p) else 0)
        except Exception:
            pass
        return p, None


def _backup_clipboard_text():
    """只备份纯文本 CF_UNICODETEXT；没文本 / 没 pywin32 / 读不到 → None。"""
    try:
        import win32clipboard
        import win32con
    except Exception:
        return None
    for _ in range(3):
        try:
            win32clipboard.OpenClipboard()
            try:
                if not win32clipboard.IsClipboardFormatAvailable(win32con.CF_UNICODETEXT):
                    return None
                data = win32clipboard.GetClipboardData(win32con.CF_UNICODETEXT)
                return "" if data is None else str(data)
            finally:
                win32clipboard.CloseClipboard()
        except Exception:
            try:
                time.sleep(0.03)
            except Exception:
                pass
    return None


def _restore_clipboard_text(text):
    """只恢复纯文本；任何异常静默跳过，绝不影响发图。"""
    if text is None:
        return
    try:
        import win32clipboard
        import win32con
    except Exception:
        return
    for _ in range(3):
        try:
            win32clipboard.OpenClipboard()
            try:
                win32clipboard.EmptyClipboard()
                win32clipboard.SetClipboardData(win32con.CF_UNICODETEXT, text)
            finally:
                win32clipboard.CloseClipboard()
            return
        except Exception:
            try:
                time.sleep(0.03)
            except Exception:
                pass


_CLIPBOARD_GUARD_LOCK = threading.Lock()
_CLIPBOARD_SEQ_LOCK = threading.Lock()
_CLIPBOARD_SEQ_FN = None
_CLIPBOARD_SEQ_UNAVAILABLE = object()


def _load_clipboard_sequence_fn():
    """私有加载 user32.GetClipboardSequenceNumber，补齐完整 argtypes/restype。"""
    try:
        import ctypes
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        fn = user32.GetClipboardSequenceNumber
        fn.argtypes = []
        fn.restype = ctypes.c_uint32
        return fn
    except Exception:
        return _CLIPBOARD_SEQ_UNAVAILABLE


def _get_clipboard_sequence_number():
    """返回剪贴板序列号；平台不支持或调用失败返回 None（不阻断现有恢复行为）。"""
    global _CLIPBOARD_SEQ_FN
    fn = _CLIPBOARD_SEQ_FN
    if fn is None:
        with _CLIPBOARD_SEQ_LOCK:
            if _CLIPBOARD_SEQ_FN is None:
                _CLIPBOARD_SEQ_FN = _load_clipboard_sequence_fn()
            fn = _CLIPBOARD_SEQ_FN
    if fn is _CLIPBOARD_SEQ_UNAVAILABLE or not callable(fn):
        return None
    try:
        return int(fn())
    except Exception:
        return None


@contextmanager
def clipboard_text_guard(restore_delay=0.15):
    """剪贴板文本保护：进程内互斥；写入后记序列号，仅序列号未变时恢复旧文本。"""
    with _CLIPBOARD_GUARD_LOCK:
        saved = None
        try:
            saved = _backup_clipboard_text()
        except Exception:
            saved = None
        try:
            yield
        finally:
            if saved is not None:
                try:
                    delay = max(0.0, float(restore_delay))
                except Exception:
                    delay = 0.15
                seq_after_write = _get_clipboard_sequence_number()
                try:
                    time.sleep(delay)
                except Exception:
                    pass
                seq_before_restore = _get_clipboard_sequence_number()
                seq_changed = (
                    seq_after_write is not None
                    and seq_before_restore is not None
                    and seq_after_write != seq_before_restore
                )
                if not seq_changed:
                    try:
                        _restore_clipboard_text(saved)
                    except Exception:
                        pass


# ---------------------------------------------------------------------------
# 视频号封面下载（严格 CDN 白名单） & 微信普通小视频本地抽帧 + 听写
# ---------------------------------------------------------------------------

_THUMB_ALLOWED_SUFFIXES = (
    ".qpic.cn",
    ".qq.com",
    ".weixin.qq.com",
    ".wechat.com",
    ".max-c.com",
    ".xiaoheihe.cn",
    ".heybox.cn",
)
_THUMB_ALLOWED_EXACT = {"qpic.cn", "max-c.com", "xiaoheihe.cn", "heybox.cn"}
_VIDEO_DURATION_RE = re.compile(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", re.I)

def _resolve_default_asr_paths():
    """按环境变量与用户主目录自动探测本机 faster-whisper 环境；缺项时返回空串，优雅跳过听写。"""
    home = os.path.expanduser("~")
    dsh_home = os.environ.get("DSH_HOME") or os.path.join(home, ".dsh")
    py = os.environ.get("DSH_ASR_PYTHON") or os.path.join(
        dsh_home, "bili-humanism", "media-runtime", "venv", "Scripts", "python.exe"
    )
    model = os.environ.get("DSH_ASR_MODEL") or os.path.join(
        dsh_home, "bili-humanism", "media-runtime", "faster-whisper-small"
    )
    script = os.environ.get("DSH_ASR_SCRIPT") or ""
    if not script:
        for cand in (
            os.path.join(dsh_home, "wechat-bridge-runtime", "asr.py"),
            os.path.join(dsh_home, "fish-watch", "lib", "asr.py"),
        ):
            if os.path.isfile(cand):
                script = cand
                break
    return py, model, script


_DEFAULT_ASR_PYTHON, _DEFAULT_ASR_MODEL, _DEFAULT_ASR_SCRIPT = _resolve_default_asr_paths()


def _dns_resolve(host):
    """解析主机全部地址（可被单测替换/注入）。"""
    infos = socket.getaddrinfo(str(host), None, type=socket.SOCK_STREAM)
    out = []
    for info in infos or []:
        try:
            sockaddr = info[4]
            ip = str(sockaddr[0])
        except Exception:
            continue
        if ip and ip not in out:
            out.append(ip)
    return out


def _is_public_ip(ip_text) -> bool:
    try:
        ip = ipaddress.ip_address(str(ip_text).split("%", 1)[0])
    except ValueError:
        return False
    if ip.version == 6 and getattr(ip, "ipv4_mapped", None) is not None:
        ip = ip.ipv4_mapped
    if (ip.is_private or ip.is_loopback or ip.is_link_local
            or ip.is_reserved or ip.is_multicast or ip.is_unspecified):
        return False
    try:
        if not ip.is_global:
            return False
    except Exception:
        pass
    return True


def _dns_guard(url, resolver=None) -> bool:
    """连接前 DNS 守卫：解析出的全部 IP 必须为公网地址；解析失败不误伤离线/mock 单测。"""
    try:
        host = (urllib.parse.urlsplit(str(url or "")).hostname or "").strip().lower().rstrip(".")
    except Exception:
        return False
    if not host:
        return False
    fn = resolver if callable(resolver) else _dns_resolve
    try:
        resolved = fn(host)
    except Exception:
        # 真连网时 DNS 失败自然建立不了连接；这里放行避免离线/单测环境被误伤。
        return True
    if isinstance(resolved, str):
        resolved = [resolved]
    try:
        ips = list(resolved or [])
    except TypeError:
        return True
    if not ips:
        return True
    for raw in ips:
        ip_text = str(raw or "").strip()
        if not ip_text:
            continue
        if not _is_public_ip(ip_text):
            return False
    return True


def _is_allowed_thumb_url(raw_url: str) -> bool:
    u = html.unescape(str(raw_url or "")).strip()
    if not u:
        return False
    try:
        parsed = urllib.parse.urlsplit(u)
    except Exception:
        return False
    if (parsed.scheme or "").lower() not in ("http", "https"):
        return False
    if parsed.username or parsed.password:
        return False
    try:
        port = parsed.port
    except ValueError:
        return False
    if port not in (None, 80, 443):
        return False
    host = (parsed.hostname or "").lower().rstrip(".")
    if not host:
        return False
    try:
        ipaddress.ip_address(host)
    except ValueError:
        pass
    else:
        return False
    if host in _THUMB_ALLOWED_EXACT:
        return True
    return any(host.endswith(suf) for suf in _THUMB_ALLOWED_SUFFIXES)


# 表情包 CDN 白名单：只放行微信/腾讯常见图片域名，禁止私网/回环/凭据/怪端口。
_STICKER_ALLOWED_EXACT = frozenset({
    "qpic.cn", "qq.com", "weixin.qq.com", "wechat.com",
    "gtimg.cn", "gtimg.com", "weixinbridge.com", "wxqcloud.com",
    "servicewechat.com",
})
_STICKER_ALLOWED_SUFFIXES = (
    # 显式列出 .tc.qq.com，覆盖 vweixinf/wxapp/vweixinthumb 等表情 CDN 节点；
    # 避免后续收紧 .qq.com 泛域名时误伤。
    ".qpic.cn", ".qq.com", ".tc.qq.com", ".weixin.qq.com", ".wechat.com",
    ".gtimg.cn", ".gtimg.com", ".weixinbridge.com", ".wxqcloud.com",
    ".servicewechat.com",
)

STICKER_MAX_BYTES = 15 * 1024 * 1024


def is_allowed_sticker_url(raw_url):
    """表情包下载 URL 安全校验：微信/腾讯 CDN 白名单 + 端口/凭据/私网限制。"""
    u = html.unescape(str(raw_url or "")).strip()
    if not u:
        return False
    try:
        parsed = urllib.parse.urlsplit(u)
    except Exception:
        return False
    if (parsed.scheme or "").lower() not in ("http", "https"):
        return False
    if parsed.username or parsed.password:
        return False
    try:
        port = parsed.port
    except ValueError:
        return False
    if port not in (None, 80, 443):
        return False
    host = (parsed.hostname or "").lower().rstrip(".")
    if not host:
        return False
    # 明确拒绝任何 IP 字面量（尤其是 127.0.0.1 / 10.x / 192.168.x / ::1），
    # 即使后续白名单误配也不放行。
    try:
        ipaddress.ip_address(host)
    except ValueError:
        pass
    else:
        return False
    if host in _STICKER_ALLOWED_EXACT:
        return True
    return any(host.endswith(suf) for suf in _STICKER_ALLOWED_SUFFIXES)


class _PolicyRedirectHandler(urllib.request.HTTPRedirectHandler):
    """重定向逐跳校验器，防开放重定向 SSRF。"""

    def __init__(self, validator=is_allowed_sticker_url, resolver=None):
        super().__init__()
        self._validator = validator
        self._resolver = resolver

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        old_url = getattr(req, "full_url", "")
        new_abs = urllib.parse.urljoin(old_url, str(newurl or ""))
        try:
            old_scheme = (urllib.parse.urlsplit(old_url).scheme or "").lower()
            new_scheme = (urllib.parse.urlsplit(new_abs).scheme or "").lower()
        except Exception:
            old_scheme, new_scheme = "", ""
        if old_scheme == "https" and new_scheme != "https":
            raise urllib.error.HTTPError(
                old_url, code, "https downgrade redirect blocked", headers, fp)
        if not self._validator(new_abs):
            raise urllib.error.HTTPError(
                old_url, code,
                "redirect blocked by URL policy", headers, fp)
        if not _dns_guard(new_abs, resolver=self._resolver):
            raise urllib.error.HTTPError(
                old_url, code, "redirect host resolves to non-public IP", headers, fp)
        return super().redirect_request(req, fp, code, msg, headers, new_abs)


_StickerRedirectHandler = _PolicyRedirectHandler


def fetch_sticker_bytes(raw_url, timeout=30.0, max_bytes=STICKER_MAX_BYTES,
                        opener=None, trace_id="", resolver=None):
    """安全下载表情包字节，返回 ``(data, reason)``。

    只允许白名单主机；重定向逐跳校验；限制大小并校验图片魔数。
    失败 reason 只给简短原因，绝不回显完整 URL。
    """
    _t0 = time.time()
    _http_status = 0

    def _fetch_log(level, msg, **fields):
        _mlog(level, msg, trace_id=trace_id, event="media.fetch", kind="sticker",
              source="sticker", attempt=1, httpStatus=_http_status,
              costMs=round((time.time() - _t0) * 1000.0, 1), **fields)

    u = html.unescape(str(raw_url or "")).strip()
    if not is_allowed_sticker_url(u):
        _fetch_log("WARN", "表情包下载失败：URL 不在白名单", bytes=0, err="url_not_allowed")
        return None, "URL 不在微信/腾讯 CDN 白名单"
    if not _dns_guard(u, resolver=resolver):
        _fetch_log("WARN", "表情包下载失败：主机解析到非公网地址", bytes=0, err="dns_not_public")
        return None, "URL 主机解析到非公网地址"
    try:
        req = urllib.request.Request(
            u,
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                              "AppleWebKit/537.36",
                "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
            },
        )
        if callable(opener):
            response = opener(req, timeout=float(timeout))
        elif urllib.request.urlopen is not _ORIG_URLOPEN:
            response = urllib.request.urlopen(req, timeout=float(timeout))
        else:
            response = urllib.request.build_opener(
                _StickerRedirectHandler(resolver=resolver)).open(req, timeout=float(timeout))
        try:
            final_url = response.geturl() if callable(getattr(response, "geturl", None)) else getattr(response, "url", "")
        except Exception:
            final_url = ""
        if final_url:
            try:
                _u_scheme = (urllib.parse.urlsplit(u).scheme or "").lower()
                _f_scheme = (urllib.parse.urlsplit(str(final_url)).scheme or "").lower()
            except Exception:
                _u_scheme = _f_scheme = ""
            if _u_scheme == "https" and _f_scheme != "https":
                return None, "https 降级跳转被拦截"
            if not is_allowed_sticker_url(str(final_url)):
                return None, "重定向目标不在微信/腾讯 CDN 白名单"
        with response as resp:
            try:
                _http_status = int(getattr(resp, "status", 0) or getattr(resp, "code", 0) or 0)
            except Exception:
                _http_status = 0
            data = resp.read(int(max_bytes) + 1)
        if not data:
            _fetch_log("WARN", "表情包下载失败：空响应", bytes=0, err="empty_response")
            return None, "空响应"
        if len(data) > int(max_bytes):
            _fetch_log("WARN", "表情包下载失败：超过大小上限", bytes=len(data), err="too_large")
            return None, "超过大小上限"
        if not _detect_image_ext(data):
            _fetch_log("WARN", "表情包下载失败：不是可识别图片", bytes=len(data), err="bad_magic")
            return None, "不是可识别图片"
        _fetch_log("DEBUG", "表情包下载成功", bytes=len(data))
        return data, ""
    except urllib.error.HTTPError as exc:
        _http_status = int(getattr(exc, "code", 0) or 0)
        _fetch_log("WARN", "表情包下载失败：HTTP 错误", bytes=0,
                   err="HTTP %s" % (getattr(exc, "code", "") or "错误"))
        return None, "HTTP %s" % (getattr(exc, "code", "") or "错误")
    except urllib.error.URLError as exc:
        _fetch_log("WARN", "表情包下载失败：网络不可达", bytes=0,
                   errType=type(exc).__name__, err=str(getattr(exc, "reason", exc))[:160])
        return None, "网络不可达"
    except Exception as exc:
        _fetch_log("WARN", "表情包下载失败：下载异常", bytes=0,
                   errType=type(exc).__name__, err=str(exc)[:160])
        return None, "下载异常"


def _detect_image_ext(data: bytes) -> str:
    if not data or len(data) < 12:
        return ""
    if data[:3] == b"\xff\xd8\xff":
        return ".jpg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return ".png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return ".gif"
    return ""


def download_media_thumb(url, save_dir, timeout=8.0, max_bytes=3 * 1024 * 1024,
                         opener=None, trace_id="", resolver=None):
    """安全下载视频号封面图到 save_dir：仅允许微信/腾讯图片 CDN，校验图片魔数，失败返回 None。"""
    _t0 = time.time()
    _http_status = 0

    def _thumb_log(level, msg, **fields):
        _mlog(level, msg, trace_id=trace_id, event="media.fetch", kind="thumb",
              source="thumb", attempt=1, httpStatus=_http_status,
              costMs=round((time.time() - _t0) * 1000.0, 1), **fields)

    u = html.unescape(str(url or "")).strip()
    if not _is_allowed_thumb_url(u) or not save_dir:
        _thumb_log("WARN", "封面图下载失败：URL 不在白名单或目录为空", bytes=0,
                   err="url_not_allowed_or_no_dir")
        return None
    if not _dns_guard(u, resolver=resolver):
        _thumb_log("WARN", "封面图下载失败：主机解析到非公网地址", bytes=0, err="dns_not_public")
        return None
    try:
        os.makedirs(save_dir, exist_ok=True)
        req = urllib.request.Request(
            u,
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
            },
        )
        if callable(opener):
            response = opener(req, timeout=float(timeout))
        elif urllib.request.urlopen is not _ORIG_URLOPEN:
            response = urllib.request.urlopen(req, timeout=float(timeout))
        else:
            response = urllib.request.build_opener(
                _PolicyRedirectHandler(_is_allowed_thumb_url, resolver=resolver)).open(
                    req, timeout=float(timeout))
        try:
            final_url = response.geturl() if callable(getattr(response, "geturl", None)) else getattr(response, "url", "")
        except Exception:
            final_url = ""
        if final_url:
            try:
                _u_scheme = (urllib.parse.urlsplit(u).scheme or "").lower()
                _f_scheme = (urllib.parse.urlsplit(str(final_url)).scheme or "").lower()
            except Exception:
                _u_scheme = _f_scheme = ""
            if _u_scheme == "https" and _f_scheme != "https":
                return None
            if not _is_allowed_thumb_url(str(final_url)):
                return None
        with response as resp:
            try:
                _http_status = int(getattr(resp, "status", 0) or getattr(resp, "code", 0) or 0)
            except Exception:
                _http_status = 0
            data = resp.read(int(max_bytes) + 1)
        if not data:
            _thumb_log("WARN", "封面图下载失败：空响应", bytes=0, err="empty_response")
            return None
        if len(data) > int(max_bytes):
            _thumb_log("WARN", "封面图下载失败：超过大小上限", bytes=len(data), err="too_large")
            return None
        ext = _detect_image_ext(data)
        if not ext:
            _thumb_log("WARN", "封面图下载失败：不是可识别图片", bytes=len(data), err="bad_magic")
            return None
        digest = hashlib.sha256(u.encode("utf-8", "ignore")).hexdigest()[:16]
        out = os.path.join(save_dir, f"finder_{digest}{ext}")
        tmp_out = f"{out}.{os.getpid()}.{uuid.uuid4().hex[:6]}.tmp"
        try:
            with open(tmp_out, "wb") as f:
                f.write(data)
            os.replace(tmp_out, out)
        except Exception:
            try:
                if os.path.isfile(tmp_out):
                    os.unlink(tmp_out)
            except OSError:
                pass
            raise
        _thumb_log("DEBUG", "封面图下载成功", bytes=len(data))
        return out
    except urllib.error.HTTPError as exc:
        _http_status = int(getattr(exc, "code", 0) or 0)
        _thumb_log("WARN", "封面图下载失败：HTTP 错误", bytes=0,
                   err="HTTP %s" % (getattr(exc, "code", "") or "错误"))
        return None
    except Exception as exc:
        _thumb_log("WARN", "封面图下载异常", bytes=0,
                   errType=type(exc).__name__, err=str(exc)[:160])
        return None


def parse_video_meta(raw) -> dict:
    """解析微信普通视频消息（local_type=43）的 XML 元数据。"""
    text = _normalize_xml(raw)
    dur_sec = 0
    size_bytes = 0
    md5 = ""
    if text:
        m_len = re.search(r'\bplaylength\s*=\s*["\'](\d+)["\']', text, re.I)
        if m_len:
            dur_sec = _as_int(m_len.group(1), 0)
        m_sz = re.search(r'\blength\s*=\s*["\'](\d+)["\']', text, re.I)
        if m_sz:
            size_bytes = _as_int(m_sz.group(1), 0)
        m_md5 = re.search(r'\b(?:rawmd5|md5)\s*=\s*["\']([0-9a-fA-F]{16,64})["\']', text, re.I)
        if m_md5:
            md5 = m_md5.group(1).lower()
    dur_str = _fmt_duration(dur_sec)
    fallback = f"[视频 {dur_str}]" if dur_str else "[视频]"
    return {
        "duration_sec": dur_sec,
        "size_bytes": size_bytes,
        "md5": md5,
        "fallback_text": fallback,
    }


def _hidden_subprocess_kwargs() -> dict:
    kw = {}
    if os.name == "nt":
        kw["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    return kw


def probe_video_duration(video_path, ffmpeg_bin="ffmpeg", timeout=10.0, runner=None,
                         deadline_ts=None) -> float:
    """用 ffmpeg -i 解析视频时长（秒），不依赖 ffprobe；失败返回 0.0。"""
    if not video_path or not os.path.isfile(video_path):
        return 0.0
    eff_timeout = float(timeout)
    if deadline_ts is not None:
        remain = float(deadline_ts) - time.time()
        if remain <= 0:
            return 0.0
        eff_timeout = min(eff_timeout, max(0.05, remain))
    run_fn = runner if callable(runner) else subprocess.run
    try:
        proc = run_fn(
            [ffmpeg_bin, "-hide_banner", "-nostdin",
             "-protocol_whitelist", "file",
             "-i", os.path.abspath(str(video_path))],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=eff_timeout,
            **_hidden_subprocess_kwargs(),
        )
        err = proc.stderr.decode("utf-8", "ignore") if isinstance(proc.stderr, bytes) else str(proc.stderr or "")
        m = _VIDEO_DURATION_RE.search(err)
        if not m:
            return 0.0
        return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
    except Exception:
        return 0.0


def extract_video_contact_sheet(
    video_path,
    out_path,
    ffmpeg_bin="ffmpeg",
    max_frames=9,
    duration_sec=0.0,
    timeout=25.0,
    runner=None,
    deadline_ts=None,
):
    """用 ffmpeg 从本地视频等距抽帧并拼成一张白底网格图；失败退化抽第 1 帧。"""
    if not video_path or not os.path.isfile(video_path) or not out_path:
        return None
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    dur = float(duration_sec or 0.0)
    if dur <= 0:
        dur = probe_video_duration(
            video_path, ffmpeg_bin=ffmpeg_bin, runner=runner,
            deadline_ts=deadline_ts)

    def _eff_timeout():
        t = float(timeout)
        if deadline_ts is not None:
            remain = float(deadline_ts) - time.time()
            if remain <= 0:
                return 0.0
            t = min(t, max(0.05, remain))
        return t

    cap = max(1, min(9, int(max_frames or 9)))
    if dur <= 0:
        n_frames, cols, rows = 1, 1, 1
    elif dur <= 5.0:
        n_frames = min(cap, 4)
        cols, rows = 2, 2
    elif dur <= 20.0:
        n_frames = min(cap, 6)
        cols, rows = 3, 2
    else:
        n_frames = min(cap, 9)
        cols, rows = 3, 3

    run_fn = runner if callable(runner) else subprocess.run
    try:
        if n_frames > 1 and dur > 0.5:
            fps = max(0.02, n_frames / max(dur, 1.0))
            vf = (
                f"fps={fps:.4f},"
                f"scale=360:-2,"
                f"tile={cols}x{rows}:padding=4:margin=4:color=white"
            )
            cmd = [
                ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                "-nostdin", "-protocol_whitelist", "file",
                "-i", os.path.abspath(str(video_path)),
                "-vf", vf,
                "-frames:v", "1",
                str(out_path),
            ]
        else:
            cmd = [
                ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                "-nostdin", "-protocol_whitelist", "file",
                "-i", os.path.abspath(str(video_path)),
                "-vf", "scale=720:-2",
                "-frames:v", "1",
                str(out_path),
            ]
        t1 = _eff_timeout()
        if t1 <= 0:
            return None
        proc = run_fn(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=t1,
            **_hidden_subprocess_kwargs(),
        )
        if getattr(proc, "returncode", 1) == 0 and os.path.isfile(out_path) and os.path.getsize(out_path) > 512:
            return out_path
    except Exception:
        pass

    # 兜底：只抽第 1 帧，避免短视频/特殊帧率拼图失败时完全空白
    try:
        t2 = _eff_timeout()
        if t2 <= 0:
            return None
        cmd_fb = [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-nostdin", "-protocol_whitelist", "file",
            "-i", os.path.abspath(str(video_path)),
            "-vf", "scale=720:-2",
            "-frames:v", "1",
            str(out_path),
        ]
        proc2 = run_fn(
            cmd_fb,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=t2,
            **_hidden_subprocess_kwargs(),
        )
        if getattr(proc2, "returncode", 1) == 0 and os.path.isfile(out_path) and os.path.getsize(out_path) > 512:
            return out_path
    except Exception:
        pass
    return None


_ASR_PROMPT_HALLUCINATIONS = (
    "以下是普通话的句子请用简体中文转写",
    "以下是普通话的句子",
    "请用简体中文转写",
    "请使用简体中文转写",
    "简体中文转写",
    "以下是普通话句子",
)


def clean_asr_hallucination(text):
    """过滤 Whisper 在 1~2 秒静音/低噪短语音上原样或截断吐出的 initial_prompt 幻觉。"""
    raw = str(text or "").strip()
    if not raw:
        return ""
    norm = re.sub(r"[\s，,。\.！!？\?；;：:、\"'“”‘’（）\(\)\[\]【】]+", "", raw)
    if not norm:
        return ""
    if norm in _ASR_PROMPT_HALLUCINATIONS:
        return ""
    cleaned = raw
    for pat in (
        r"以下是普通话的?句子[，,\s]*请用?简体中文转写[。\.！!]*",
        r"请用?简体中文转写[。\.！!]*",
        r"以下是普通话的?句子[，,。\.！!]*",
    ):
        cleaned = re.sub(pat, "", cleaned).strip()
    cleaned = re.sub(r"^[，,。\.！!？\?；;：:、\s]+|[，,；;：:、\s]+$", "", cleaned).strip()
    # 保守折叠短语音重复幻觉：整句就是同一个 1~3 字短词原样连续重复 ≥3 次
    # （如「夜三夜三夜三夜三」）。只折叠、不整句删除；常见笑声/语气词（哈哈哈/啊啊啊/
    # 嘿嘿嘿/嗯嗯嗯…）一律放过，避免误杀正常短语音。
    _ASR_KEEP_REPEAT = frozenset("哈啊嘿嘻呵嗯哦噢唔哼")
    _m = re.fullmatch(r"(.{1,3})\1{2,}", norm)
    # 纯数字重复（666/555/111…）是常见群聊回应，绝不折叠。
    if _m and not _m.group(1).isdigit() and not (len(_m.group(1)) == 1 and _m.group(1) in _ASR_KEEP_REPEAT):
        return _m.group(1)
    return cleaned


def _silk_to_wav_16k(silk_path, wav_path):
    """用可选依赖 pilk 把 SILK 解成 16kHz 单声道 16-bit WAV；缺依赖或失败返回 False。"""
    try:
        import pilk
    except Exception:
        return False
    try:
        if callable(getattr(pilk, "silk_to_wav", None)):
            pilk.silk_to_wav(silk_path, wav_path, 16000)
        elif callable(getattr(pilk, "decode", None)):
            pcm_path = wav_path + ".pcm"
            try:
                pilk.decode(silk_path, pcm_path, 16000)
                with open(pcm_path, "rb") as fh:
                    pcm = fh.read()
                if not pcm:
                    return False
                with wave.open(wav_path, "wb") as wf:
                    wf.setnchannels(1)
                    wf.setsampwidth(2)
                    wf.setframerate(16000)
                    wf.writeframes(pcm)
            finally:
                try:
                    if os.path.isfile(pcm_path):
                        os.remove(pcm_path)
                except OSError:
                    pass
        else:
            return False
    except Exception:
        return False
    try:
        with wave.open(wav_path, "rb") as wf:
            return (wf.getnchannels() == 1 and wf.getframerate() == 16000
                    and wf.getsampwidth() == 2 and wf.getnframes() > 0)
    except Exception:
        return False


def _proc_stderr_brief(proc, limit=160):
    """提取子进程 stderr，经 _decode_payload 清洗后截断到前 ``limit`` 字符。"""
    try:
        raw = getattr(proc, "stderr", b"") or b""
    except Exception:
        return ""
    if isinstance(raw, (bytes, bytearray)):
        try:
            text = _decode_payload(bytes(raw))
        except Exception:
            text = ""
    else:
        text = str(raw)
    if not isinstance(text, str):
        return ""
    return re.sub(r"\s+", " ", text).strip()[:limit]


def transcribe_local_video_audio(
    video_path,
    work_dir,
    ffmpeg_bin="ffmpeg",
    asr_python=_DEFAULT_ASR_PYTHON,
    asr_model=_DEFAULT_ASR_MODEL,
    asr_script=_DEFAULT_ASR_SCRIPT,
    max_seconds=180,
    timeout=45.0,
    runner=None,
    deadline_ts=None,
):
    """提取本地视频音轨并用本机 faster-whisper 听写；返回 (text, note)，绝不抛异常。"""
    if not video_path or not os.path.isfile(video_path):
        return "", "视频文件不存在"
    if not (asr_python and os.path.isfile(asr_python)
            and asr_model and os.path.isdir(asr_model)
            and asr_script and os.path.isfile(asr_script)):
        return "", "本机听写环境未就绪"

    os.makedirs(work_dir, exist_ok=True)
    tag = uuid.uuid4().hex[:10]
    wav_path = os.path.join(work_dir, f"vid_{tag}.wav")
    json_path = os.path.join(work_dir, f"vid_{tag}.json")
    run_fn = runner if callable(runner) else subprocess.run

    def _eff_timeout(default_timeout):
        t = float(default_timeout)
        if deadline_ts is not None:
            remain = float(deadline_ts) - time.time()
            if remain <= 0:
                return 0.0
            t = min(t, max(0.05, remain))
        return t

    try:
        asr_in_path = ""
        # 0. SILK 早识别：pilk 缺失/解码失败时直接返回明确原因，绝不把 .silk 喂给必败的 ffmpeg。
        try:
            with open(video_path, "rb") as _fh:
                _head = _fh.read(16)
        except OSError:
            _head = b""
        if os.path.splitext(str(video_path))[1].lower() == ".silk" or b"#!SILK_V3" in _head:
            if not _silk_to_wav_16k(str(video_path), wav_path):
                return "", "SILK 未解码为 WAV（缺少 pilk 或解码失败）"
            asr_in_path = wav_path

        # 1. 提取 16kHz 单声道 WAV；输入本身已是标准 WAV 时直接旁路 ffmpeg（绝不删除原文件）。
        if (not asr_in_path
                and os.path.splitext(str(video_path))[1].lower() == ".wav"):
            try:
                with wave.open(str(video_path), "rb") as _wf:
                    _wav_ok = (
                        _wf.getnchannels() == 1
                        and _wf.getframerate() == 16000
                        and _wf.getsampwidth() == 2
                        and _wf.getnframes() > 0
                        and (_wf.getnframes() / 16000.0) <= float(max_seconds or 180)
                    )
            except Exception:
                _wav_ok = False
            if _wav_ok:
                asr_in_path = str(video_path)

        if not asr_in_path:
            t1 = _eff_timeout(20.0)
            if t1 <= 0:
                return "", "视频分析超时"
            p1 = run_fn(
                [
                    ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-nostdin", "-protocol_whitelist", "file",
                    "-i", os.path.abspath(str(video_path)),
                    "-vn", "-t", str(int(max_seconds or 180)),
                    "-ac", "1", "-ar", "16000", "-f", "wav",
                    wav_path,
                ],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=t1,
                **_hidden_subprocess_kwargs(),
            )
            if getattr(p1, "returncode", 1) != 0 or not os.path.isfile(wav_path) or os.path.getsize(wav_path) < 1024:
                _err = _proc_stderr_brief(p1)
                return "", ("无音轨或音频为空: " + _err) if _err else "无音轨或音频为空"
            asr_in_path = wav_path

        # 2. 调用本机 faster-whisper 听写脚本（CPU int8，不抢显存）
        t2 = _eff_timeout(timeout)
        if t2 <= 0:
            return "", "视频分析超时"
        p2 = run_fn(
            [
                str(asr_python),
                str(asr_script),
                "--in", asr_in_path,
                "--model", str(asr_model),
                "--json", json_path,
                "--lang", "zh",
                "--max-seconds", str(int(max_seconds or 180)),
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=t2,
            **_hidden_subprocess_kwargs(),
        )
        if getattr(p2, "returncode", 1) != 0 or not os.path.isfile(json_path):
            _err = _proc_stderr_brief(p2)
            return "", ("本机听写未返回结果: " + _err) if _err else "本机听写未返回结果"
        with open(json_path, "r", encoding="utf-8") as f:
            data = json.load(f) or {}
        lines = data.get("lines") or []
        parts = [clean_asr_hallucination(x.get("text") or "") for x in lines if isinstance(x, dict)]
        text = clean_asr_hallucination(" ".join(p for p in parts if p).strip())
        if not text:
            return "", "视频中无人声"
        if len(text) > 800:
            text = text[:800].rstrip() + "…"
        return text, ""
    except subprocess.TimeoutExpired:
        return "", "听写超时"
    except Exception as e:
        return "", str(e)[:80]
    finally:
        for tmp in (wav_path, json_path):
            try:
                if os.path.isfile(tmp):
                    os.remove(tmp)
            except Exception:
                pass


def analyze_local_video(
    video_path,
    save_dir,
    ffmpeg_bin=None,
    asr_python=_DEFAULT_ASR_PYTHON,
    asr_model=_DEFAULT_ASR_MODEL,
    asr_script=_DEFAULT_ASR_SCRIPT,
    max_file_bytes=50 * 1024 * 1024,
    max_asr_seconds=180,
    enable_asr=True,
    runner=None,
    trace_id="",
    deadline_sec=60.0,
) -> dict:
    """对本地微信视频执行「抽帧拼图 + 本机听写」，失败优雅降级，永不抛异常。"""
    _t0 = time.time()
    try:
        deadline_ts = _t0 + max(0.05, float(deadline_sec or 60.0))
    except Exception:
        deadline_ts = _t0 + 60.0
    _src_fmt = os.path.splitext(str(video_path or ""))[1].lower().lstrip(".") or "unknown"

    def _video_log(level, msg, *, frames=0, bytes_len=0, err="", **fields):
        _mlog(level, msg, trace_id=trace_id, event="media.video",
              srcFmt=_src_fmt, frames=frames, bytes=bytes_len,
              costMs=round((time.time() - _t0) * 1000.0, 1), err=err, **fields)

    if not video_path or not os.path.isfile(video_path):
        _video_log("WARN", "本地视频分析失败：文件不存在", err="file_missing")
        return {"ok": False, "duration_sec": 0.0, "sheet_path": None, "transcript": "", "note": "视频文件不存在"}
    try:
        size = os.path.getsize(video_path)
    except OSError:
        size = 0
    if size <= 0 or size > int(max_file_bytes):
        _video_log("WARN", "本地视频分析失败：视频过大或为空", bytes_len=size,
                   err="size_invalid")
        return {"ok": False, "duration_sec": 0.0, "sheet_path": None, "transcript": "", "note": "视频过大或为空"}

    ff = _ffmpeg_exe(ffmpeg_bin) or "ffmpeg"
    if not asr_python or not asr_model or not asr_script:
        d_py, d_md, d_sc = _resolve_default_asr_paths()
        asr_python = asr_python or d_py
        asr_model = asr_model or d_md
        asr_script = asr_script or d_sc
    os.makedirs(save_dir, exist_ok=True)
    dur = probe_video_duration(
        video_path, ffmpeg_bin=ff, runner=runner, deadline_ts=deadline_ts)

    stem = os.path.splitext(os.path.basename(video_path))[0]
    sheet_out = os.path.join(save_dir, f"vsheet_{stem}_{uuid.uuid4().hex[:6]}.png")
    sheet = None
    if time.time() < deadline_ts:
        sheet = extract_video_contact_sheet(
            video_path, sheet_out, ffmpeg_bin=ff, duration_sec=dur, runner=runner,
            deadline_ts=deadline_ts,
        )

    transcript = ""
    asr_note = ""
    if time.time() >= deadline_ts:
        asr_note = "视频分析超时"
    elif enable_asr and (dur <= 0 or dur <= float(max_asr_seconds) + 30.0):
        transcript, asr_note = transcribe_local_video_audio(
            video_path,
            save_dir,
            ffmpeg_bin=ff,
            asr_python=asr_python,
            asr_model=asr_model,
            asr_script=asr_script,
            max_seconds=max_asr_seconds,
            runner=runner,
            deadline_ts=deadline_ts,
        )
    elif enable_asr and dur > float(max_asr_seconds) + 30.0:
        asr_note = "视频较长，跳过自动听写"

    result = {
        "ok": bool(sheet or transcript),
        "duration_sec": round(dur, 1),
        "sheet_path": sheet,
        "transcript": transcript,
        "note": asr_note,
    }
    _cost = round((time.time() - _t0) * 1000.0, 1)
    if result["ok"] and _cost <= 2000.0 and not asr_note:
        _video_log("DEBUG", "本地视频分析完成", frames=(1 if sheet else 0),
                   bytes_len=size, durationSec=result["duration_sec"])
    else:
        _video_log("WARN", "本地视频分析降级完成" if result["ok"] else "本地视频分析失败",
                   frames=(1 if sheet else 0), bytes_len=size,
                   err="" if result["ok"] else (asr_note or "no_sheet_or_transcript"),
                   note=asr_note, durationSec=result["duration_sec"])
    return result


_SENT_IMAGE_MSG_TYPES = frozenset({"图片", "动画表情"})
_RE_APPMSG_TYPE8 = re.compile(r"<appmsg\b[^>]*>.*?<type>\s*8\s*</type>", re.I | re.S)
_RE_EMOTICON_MD5 = re.compile(r"<emoticonmd5>\s*[0-9a-fA-F]{16,64}\s*</emoticonmd5>", re.I)


def is_sent_image_message(msg) -> bool:
    """判断微信消息行是否为已发出的图片或表情包（含微信 4.2 大 GIF 落库成的 appmsg type=8）。"""
    if not isinstance(msg, dict):
        return False
    mtype = str(msg.get("type") or "").strip()
    if mtype in _SENT_IMAGE_MSG_TYPES:
        return True
    if mtype == "文件/链接/卡片":
        raw = str(msg.get("content") or "")
        if _RE_EMOTICON_MD5.search(raw):
            return True
        if _RE_APPMSG_TYPE8.search(raw):
            return True
    return False


_SENT_VIDEO_MSG_TYPES = frozenset({"视频", "文件/链接/卡片"})
_RE_APPMSG_TYPE6 = re.compile(r"<type>\s*6\s*</type>", re.I)


def is_sent_video_message(msg) -> bool:
    """判断微信消息行是否为已发出的视频或大视频文件卡片。

    - ``type == "视频"`` 直接认；
    - ``local_type == 43``（微信 4.2 普通视频落库类型）直接认；
    - ``type == "文件/链接/卡片"`` 时仅在内容里出现视频后缀、appmsg
      ``<type>6</type>`` 或 ``<videomsg`` 时认，避免把普通网页链接卡片误判成视频。
    """
    if not isinstance(msg, dict):
        return False
    mtype = str(msg.get("type") or "").strip()
    if mtype == "视频":
        return True
    try:
        local_type = int(msg.get("local_type") or 0)
    except (TypeError, ValueError):
        local_type = 0
    if local_type == 43:
        return True
    if mtype in _SENT_VIDEO_MSG_TYPES:
        raw = str(msg.get("content") or "")
        low = raw.lower()
        if any(ext in low for ext in VIDEO_EXTS):
            return True
        if _RE_APPMSG_TYPE6.search(raw):
            return True
        if "<videomsg" in low:
            return True
    return False


def is_sent_media_message(msg) -> bool:
    """判断消息行是否为已发出的图片、表情包或视频。"""
    return is_sent_image_message(msg) or is_sent_video_message(msg)
