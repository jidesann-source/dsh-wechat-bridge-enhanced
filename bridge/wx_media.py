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

import hashlib
import html
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import uuid
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections import deque
from contextlib import contextmanager

__all__ = [
    "parse_appmsg_xml",
    "clean_card_url",
    "format_card_content",
    "download_media_thumb",
    "parse_video_meta",
    "probe_video_duration",
    "extract_video_contact_sheet",
    "transcribe_local_video_audio",
    "analyze_local_video",
    "RecentMessageCache",
    "parse_system_event",
    "parse_voice_meta",
    "transcribe_voice",
    "prepare_image_for_paste",
    "clipboard_text_guard",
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

    # B 站链接：含 BV 号直接归一成短净链接；b23.tv / bili2233.cn 短链去掉追踪参数
    if host in ("b23.tv", "bili2233.cn"):
        path = parsed.path or ""
        return urllib.parse.urlunsplit(("https", host, path, "", "")) if path and path != "/" else ""
    if host == "bilibili.com" or host.endswith(".bilibili.com"):
        m = _BV_IN_URL_RE.search(u)
        if m:
            return f"https://www.bilibili.com/video/{m.group(1)}"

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
        url = clean_card_url(card.get("url"))
        if url and url not in summary:
            return f"{summary} 链接：{url}"
    return summary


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


def parse_appmsg_xml(raw):
    """解析微信 AppMsg XML，返回卡片摘要 dict；无效返回 None。

    兼容 `wxid_xxx:\\n` 前缀与不规范 XML：先 ElementTree，失败后用正则兜底。
    type=57（引用）只标记 kind=quote，交给上层现有引用逻辑，不在这里重复渲染。
    type=51（视频号 finderFeed）专门提取作者、完整文案、时长与封面图 URL。
    """
    text = _normalize_xml(raw)
    if not text:
        return None

    fields = _fields_by_et(text)
    # ET 成功但字段不全时，用正则补齐；ET 失败则完全走正则。
    if not fields:
        fields = _fields_by_regex(text)
    else:
        rg = _fields_by_regex(text)
        for key in ("type", "title", "des", "url", "sourcedisplayname", "appname"):
            if not fields.get(key) and rg.get(key):
                fields[key] = rg[key]

    title = _clean_fragment(fields.get("title"))
    des = _clean_fragment(fields.get("des"))
    url = _clean_fragment(fields.get("url"))
    source = _clean_fragment(_source_of(fields))
    app_type = _as_int(fields.get("type"), 0)

    # 视频号卡片：外层 <title> 可能为空或只是「某某的视频」，优先走 finderFeed 专用解析
    if app_type == 51 or re.search(r"<finderFeed\b", text, re.I):
        finder = _parse_finder_feed(text, outer_title=title, outer_source=source)
        if finder:
            return finder

    if not title:
        # 空 title 的 AppMsg 视为无效，避免产出 "[卡片] " 这种空气泡
        return None

    if app_type == 5:
        summary = "[链接卡片] " + title
        if des:
            summary += "｜" + des[:60]
        if source:
            summary += "（" + source + "）"
        # 与设计约定保持一致：只返回这四个键
        return {"kind": "link", "summary": summary, "url": url, "title": title}

    if app_type in (33, 36):
        summary = "[小程序] " + title
        if source:
            summary += "（" + source + "）"
        return {"kind": "miniprogram", "summary": summary, "title": title, "url": url}

    if app_type == 19:
        summary = "[聊天记录] " + title
        if des:
            summary += "｜" + des[:80]
        return {"kind": "chatrecord", "summary": summary, "title": title, "des": des}

    if app_type == 6:
        return {"kind": "file", "summary": "[文件] " + title, "title": title}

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

    return {"kind": "card", "summary": "[卡片] " + title, "title": title}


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


def _pat_at_me(text: str, target: str, self_names=None) -> bool:
    """拍一拍是否拍到了自己 / 小鲸鱼。

    self_names 传入时按它判断（可包含 wxid、昵称、群名片）；不传时用默认
    「小鲸鱼 / 自己 / 我」。模板和 pattedusername 任一命中即算。
    """
    hay = " ".join(x for x in (text or "", target or "") if x)
    if self_names is None:
        names = ["小鲸鱼", "自己"]
    else:
        if isinstance(self_names, (str, bytes)):
            self_names = [self_names]
        names = [_as_text(n).strip() for n in (self_names or []) if _as_text(n).strip()]

    for name in names:
        if name and name in hay:
            return True
    # "拍了拍我" / "拍了拍 我" 这种没有名字的模板
    if re.search(r"拍了拍\s*[“\"']?我(?:[”\"']|$|\s|的)", hay):
        return True
    if _clean_fragment(target) == "我":
        return True
    return False


def _extract_pat(raw_text, self_names):
    template = _find_tag_text(raw_text, "template")
    if not template:
        template = _find_tag_text(raw_text, "replacemsg")
    target = _find_tag_text(raw_text, "pattedusername")
    if not target:
        target = _find_tag_text(raw_text, "patteduser")
    if not template:
        # 纯文本系统消息（数据库里经常直接是 "A 拍了拍 B"）
        template = _clean_fragment(raw_text)
    template = _clean_fragment(template)
    if not template:
        template = "有人拍了拍"
    if template.startswith("[拍一拍]"):
        text = template
    else:
        text = "[拍一拍] " + template
    return {
        "kind": "pat",
        "text": text,
        "at_me": bool(_pat_at_me(template, target, self_names)),
    }


def parse_system_event(raw, mtype="", recent_cache=None, self_names=None):
    """识别撤回 / 拍一拍系统消息。

    返回 {"kind": "revoke"|"pat", ...}；不是这两类返回 None。
    `mtype` 可传微信消息类型（10000/10002/revokemsg/pat），也可留空。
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

    is_pat = (
        "<pat" in lower
        or "pat" in mt
        or "拍了拍" in text
    )
    if is_pat:
        return _extract_pat(text, self_names)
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
    req = urllib.request.Request(url, data=data, headers=headers or {}, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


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
            payload = payload.read()
        except Exception:
            pass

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


def _convert_to_wav(path: str):
    """ffmpeg 转临时 wav；没有 ffmpeg / 失败返回 None。调用方负责清理。"""
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return None
    fd, tmp = tempfile.mkstemp(suffix=".wav", prefix="wxbridge_stt_")
    os.close(fd)
    try:
        proc = subprocess.run(
            [ffmpeg, "-y", "-loglevel", "error", "-i", path, "-ar", "16000", "-ac", "1", tmp],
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
    timeout=45.0,
    runner=None,
):
    """使用本机离线 faster-whisper 听写微信语音条，返回 ``(text, "ok")`` 或 ``(None, reason)``。"""
    path = _as_text(audio_path).strip()
    if not path or not os.path.isfile(path):
        return None, "音频文件不存在"
    wd = work_dir or os.path.dirname(os.path.abspath(path))
    py = asr_python or _DEFAULT_ASR_PYTHON
    md = asr_model or _DEFAULT_ASR_MODEL
    sc = asr_script or _DEFAULT_ASR_SCRIPT
    ff = ffmpeg_bin or shutil.which("ffmpeg") or "ffmpeg"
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


def transcribe_voice(audio_path, cfg, http_post=None, local_fn=None):
    """可插拔语音转文字（支持云端 OpenAI 兼容 STT，或 endpoint=local 走本机离线 faster-whisper）。

    返回 `(识别文本, "ok")` 或 `(None, 错误原因)`。任何未启用 / 没文件都会
    立即返回 `(None, "未启用或无文件")`，调用方直接使用 parse_voice_meta 的
    fallback_text，绝不阻塞主循环。成功路径超时 12 秒，临时文件在 finally 清理。

    注入的 `http_post` 约定签名为
    `http_post(url, data=<multipart bytes>, headers=<dict>, timeout=12.0)`；
    返回值支持 `(status, body)`、bytes/str、dict，或带 `.status_code` /
    `.json()` / `.read()` 的 requests 风格对象。
    """
    cfg = cfg if isinstance(cfg, dict) else {}
    path = _as_text(audio_path).strip()
    endpoint = _pick_cfg(cfg, ("语音接口", "语音接口地址", "stt_url", "stt_endpoint", "api_base"))
    enabled = _cfg_truthy(cfg.get("语音转文字"))
    if not enabled or not endpoint or not path:
        return None, "未启用或无文件"
    try:
        if not os.path.isfile(path) or os.path.getsize(path) <= 0:
            return None, "未启用或无文件"
    except OSError:
        return None, "未启用或无文件"

    if endpoint.strip().lower() in _LOCAL_VOICE_ENDPOINTS:
        fn = local_fn if callable(local_fn) else transcribe_local_voice
        try:
            return fn(path)
        except Exception as exc:
            return None, "本机听写异常: %s" % exc

    temp_path = None
    try:
        ext = os.path.splitext(path)[1].lower()
        send_path = path
        mime = _VOICE_MIME.get(ext)
        if ext not in _VOICE_EXTS or not mime:
            temp_path = _convert_to_wav(path)
            if not temp_path:
                return None, "不支持的音频格式"
            send_path = temp_path
            ext = ".wav"
            mime = _VOICE_MIME[".wav"]
        else:
            mime = _VOICE_MIME.get(ext, "application/octet-stream")

        try:
            with open(send_path, "rb") as f:
                audio = f.read()
        except OSError as exc:
            return None, "读取音频失败: %s" % exc
        if not audio:
            return None, "音频文件为空"

        url = _audio_endpoint(endpoint)
        if not url:
            return None, "语音接口未配置"
        model = _pick_cfg(cfg, ("语音模型", "model"), "whisper-1")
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
            return None, "请求失败: %s" % exc

        text, reason = _parse_stt_response(resp)
        if text:
            return text, "ok"
        return None, reason or "识别结果为空"
    except Exception as exc:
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


def prepare_image_for_paste(path):
    """发图前预处理：易白板格式转白底 RGB PNG，正常 RGB PNG/JPEG 原样用。

    返回 `(要发送的路径, 需要清理的临时文件或 None)`。
    webp / RGBA / LA / P / 动画图在微信粘贴位图时容易变白底，统一铺白后
    生成临时 PNG；普通 RGB PNG / JPEG 不重编码，避免拖慢发送。
    """
    ok, p, _why = _validate_image_path(path)
    if not ok:
        return None, None
    try:
        from PIL import Image
    except Exception:
        # 没有 Pillow 时至少别挡住发图；调用方按原图处理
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

            if fmt in ("PNG", "JPEG") and mode == "RGB" and not animated:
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
                bg = Image.new("RGB", rgba.size, (255, 255, 255))
                bg.paste(rgba, mask=rgba.getchannel("A"))
                out = bg
            else:
                out = im.convert("RGB")

            fd, tmp = tempfile.mkstemp(suffix=".png", prefix="wxbridge_rgb_")
            os.close(fd)
            out.save(tmp, format="PNG")
            if os.path.getsize(tmp) <= 0:
                raise OSError("临时 PNG 是空文件")
            return tmp, tmp
    except Exception:
        if tmp:
            try:
                os.unlink(tmp)
            except Exception:
                pass
        # 预处理失败按原图发，保持和旧桥接一致的降级行为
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


@contextmanager
def clipboard_text_guard(restore_delay=0.15):
    """剪贴板文本保护：进入时备份纯文本，退出延迟后恢复；异常全部静默。"""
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
            try:
                time.sleep(delay)
            except Exception:
                pass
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
)
_THUMB_ALLOWED_EXACT = {"qpic.cn"}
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
            os.path.join(home, "Documents", "deepseek-harness", "default-workspace", "fish-watch", "lib", "asr.py"),
            os.path.join(dsh_home, "fish-watch", "lib", "asr.py"),
        ):
            if os.path.isfile(cand):
                script = cand
                break
    return py, model, script


_DEFAULT_ASR_PYTHON, _DEFAULT_ASR_MODEL, _DEFAULT_ASR_SCRIPT = _resolve_default_asr_paths()


def _is_allowed_thumb_url(raw_url: str) -> bool:
    u = str(raw_url or "").strip()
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
    host = (parsed.hostname or "").lower().rstrip(".")
    if not host:
        return False
    if host in _THUMB_ALLOWED_EXACT:
        return True
    return any(host.endswith(suf) for suf in _THUMB_ALLOWED_SUFFIXES)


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


def download_media_thumb(url, save_dir, timeout=8.0, max_bytes=3 * 1024 * 1024, opener=None):
    """安全下载视频号封面图到 save_dir：仅允许微信/腾讯图片 CDN，校验图片魔数，失败返回 None。"""
    u = html.unescape(str(url or "")).strip()
    if not _is_allowed_thumb_url(u) or not save_dir:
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
        fn = opener if callable(opener) else urllib.request.urlopen
        with fn(req, timeout=float(timeout)) as resp:
            data = resp.read(int(max_bytes) + 1)
        if not data or len(data) > int(max_bytes):
            return None
        ext = _detect_image_ext(data)
        if not ext:
            return None
        digest = hashlib.sha256(u.encode("utf-8", "ignore")).hexdigest()[:16]
        out = os.path.join(save_dir, f"finder_{digest}{ext}")
        with open(out, "wb") as f:
            f.write(data)
        return out
    except Exception:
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


def probe_video_duration(video_path, ffmpeg_bin="ffmpeg", timeout=10.0, runner=None) -> float:
    """用 ffmpeg -i 解析视频时长（秒），不依赖 ffprobe；失败返回 0.0。"""
    if not video_path or not os.path.isfile(video_path):
        return 0.0
    run_fn = runner if callable(runner) else subprocess.run
    try:
        proc = run_fn(
            [ffmpeg_bin, "-hide_banner", "-i", str(video_path)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=float(timeout),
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
):
    """用 ffmpeg 从本地视频等距抽帧并拼成一张白底网格图；失败退化抽第 1 帧。"""
    if not video_path or not os.path.isfile(video_path) or not out_path:
        return None
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    dur = float(duration_sec or 0.0)
    if dur <= 0:
        dur = probe_video_duration(video_path, ffmpeg_bin=ffmpeg_bin, runner=runner)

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
                "-i", str(video_path),
                "-vf", vf,
                "-frames:v", "1",
                str(out_path),
            ]
        else:
            cmd = [
                ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                "-i", str(video_path),
                "-vf", "scale=720:-2",
                "-frames:v", "1",
                str(out_path),
            ]
        proc = run_fn(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=float(timeout),
            **_hidden_subprocess_kwargs(),
        )
        if getattr(proc, "returncode", 1) == 0 and os.path.isfile(out_path) and os.path.getsize(out_path) > 512:
            return out_path
    except Exception:
        pass

    # 兜底：只抽第 1 帧，避免短视频/特殊帧率拼图失败时完全空白
    try:
        cmd_fb = [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-i", str(video_path),
            "-vf", "scale=720:-2",
            "-frames:v", "1",
            str(out_path),
        ]
        proc2 = run_fn(
            cmd_fb,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=float(timeout),
            **_hidden_subprocess_kwargs(),
        )
        if getattr(proc2, "returncode", 1) == 0 and os.path.isfile(out_path) and os.path.getsize(out_path) > 512:
            return out_path
    except Exception:
        pass
    return None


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

    try:
        # 1. 提取 16kHz 单声道 WAV（无音轨的视频这里会非 0 或空文件）
        p1 = run_fn(
            [
                ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                "-i", str(video_path),
                "-vn", "-t", str(int(max_seconds or 180)),
                "-ac", "1", "-ar", "16000", "-f", "wav",
                wav_path,
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=20.0,
            **_hidden_subprocess_kwargs(),
        )
        if getattr(p1, "returncode", 1) != 0 or not os.path.isfile(wav_path) or os.path.getsize(wav_path) < 1024:
            return "", "无音轨或音频为空"

        # 2. 调用本机 faster-whisper 听写脚本（CPU int8，不抢显存）
        p2 = run_fn(
            [
                str(asr_python),
                str(asr_script),
                "--in", wav_path,
                "--model", str(asr_model),
                "--json", json_path,
                "--lang", "zh",
                "--max-seconds", str(int(max_seconds or 180)),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=float(timeout),
            **_hidden_subprocess_kwargs(),
        )
        if getattr(p2, "returncode", 1) != 0 or not os.path.isfile(json_path):
            return "", "本机听写未返回结果"
        with open(json_path, "r", encoding="utf-8") as f:
            data = json.load(f) or {}
        lines = data.get("lines") or []
        parts = [str(x.get("text") or "").strip() for x in lines if isinstance(x, dict)]
        text = " ".join(p for p in parts if p).strip()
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
) -> dict:
    """对本地微信视频执行「抽帧拼图 + 本机听写」，失败优雅降级，永不抛异常。"""
    if not video_path or not os.path.isfile(video_path):
        return {"ok": False, "duration_sec": 0.0, "sheet_path": None, "transcript": "", "note": "视频文件不存在"}
    try:
        size = os.path.getsize(video_path)
    except OSError:
        size = 0
    if size <= 0 or size > int(max_file_bytes):
        return {"ok": False, "duration_sec": 0.0, "sheet_path": None, "transcript": "", "note": "视频过大或为空"}

    ff = ffmpeg_bin or shutil.which("ffmpeg") or "ffmpeg"
    os.makedirs(save_dir, exist_ok=True)
    dur = probe_video_duration(video_path, ffmpeg_bin=ff, runner=runner)

    stem = os.path.splitext(os.path.basename(video_path))[0]
    sheet_out = os.path.join(save_dir, f"vsheet_{stem}_{uuid.uuid4().hex[:6]}.png")
    sheet = extract_video_contact_sheet(
        video_path, sheet_out, ffmpeg_bin=ff, duration_sec=dur, runner=runner,
    )

    transcript = ""
    asr_note = ""
    if enable_asr and (dur <= 0 or dur <= float(max_asr_seconds) + 30.0):
        transcript, asr_note = transcribe_local_video_audio(
            video_path,
            save_dir,
            ffmpeg_bin=ff,
            asr_python=asr_python,
            asr_model=asr_model,
            asr_script=asr_script,
            max_seconds=max_asr_seconds,
            runner=runner,
        )
    elif enable_asr and dur > float(max_asr_seconds) + 30.0:
        asr_note = "视频较长，跳过自动听写"

    return {
        "ok": bool(sheet or transcript),
        "duration_sec": round(dur, 1),
        "sheet_path": sheet,
        "transcript": transcript,
        "note": asr_note,
    }
