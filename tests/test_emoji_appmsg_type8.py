# -*- coding: utf-8 -*-
r"""AppMsg type=8 表情包解析/落盘/引用全链路单测。

跑法：
  $py = "$env:USERPROFILE\.dsh\wechat-bridge-runtime\python\python.exe"
  & $py "tests\test_emoji_appmsg_type8.py"

不连微信、不发消息、不读真实数据库、不访问网络。
"""

import base64
import html
import os
import sys
import tempfile
import threading
import time
import types
from collections import OrderedDict, deque
from unittest import mock

# 隔离生产日志与引用图缓存，绝不写到真实用户目录。
# 注意必须以赋值覆盖（不能用 setdefault）：宿主 shell 常已设置真实 DSH_HOME。
_TEST_ROOT = tempfile.mkdtemp(prefix="wx-emoji-type8-test-")
os.environ["DSH_HOME"] = _TEST_ROOT
os.environ["DSH_WECHAT_BRIDGE_LOG_FILE"] = "null"
os.environ["DSH_WECHAT_BRIDGE_PY_EVENTS_FILE"] = "null"

HERE = os.path.dirname(os.path.abspath(__file__))
BRIDGE = os.path.abspath(os.path.join(HERE, "..", "bridge"))
sys.path.insert(0, BRIDGE)

import wx_media  # noqa: E402
import wx_db_reader  # noqa: E402
import wx_inbound  # noqa: E402

SAMPLE_A_MD5 = "8aa85c22ec15ad65413c51fcf8c35d3b"
SAMPLE_A_EMOJIINFO = (
    "CiA4YWE4NWMyMmVjMTVhZDY1NDEzYzUxZmNmOGMzNWQzYhLEAmh0dHA6Ly92d2VpeGluZi50"
    "Yy5xcS5jb20vMTEwLzIwNDAxL3N0b2Rvd25sb2FkP209OGFhODVjMjJlYzE1YWQ2NTQxM2M1"
    "MWZjZjhjMzVkM2ImZmlsZWtleT0zMDQ0MDIwMTAxMDQzMDMwMmUwMjAxNmUwNDAyNTM0ODA0"
    "MjAzODYxNjEzODM1NjMzMjMyNjU2MzMxMzU2MTY0MzYzNTM0MzEzMzYzMzUzMTY2NjM2NjM4"
    "NjMzMzM1NjQzMzYyMDIwMzE0NWYwMTA0MGQwMDAwMDAwNDYyNzQ2NjczMDAwMDAwMDEzMiZo"
    "eT1TSCZzdG9yZWlkPTI2YjA4MDdhYzAwMGE4MmY1Y2QyZmQ4OTgwMDAwMDA2ZTAxMDA0ZmIx"
    "NTM0ODBiOGVjZDgxNTcwNGQyMmM4JmVmPTEmYml6aWQ9MTAyMirEAmh0dHA6Ly92d2VpeGlu"
    "Zi50Yy5xcS5jb20vMTEwLzIwNDAyL3N0b2Rvd25sb2FkP209MWRjMGU1MmUzN2ExMTk0OWQ2"
    "N2MwYmJhMTEwZTY0MzgmZmlsZWtleT0zMDQ0MDIwMTAxMDQzMDMwMmUwMjAxNmUwNDAyNTM0"
    "ODA0MjAzMTY0NjMzMDY1MzUzMjY1MzMzNzYxMzEzMTM5MzQzOTY0MzYzNzYzMzA2MjYyNjEz"
    "MTMxMzA2NTM2MzQzMzM4MDIwMzE0NWYxMDA0MGQwMDAwMDAwNDYyNzQ2NjczMDAwMDAwMDEz"
    "MiZoeT1TSCZzdG9yZWlkPTI2YjA4MDdhYzAwMGNiYWIyY2QyZmQ4OTgwMDAwMDA2ZTAyMDA0"
    "ZmIyNTM0ODBiOGVjZDgxNTcwNGQyMmUzJmVmPTImYml6aWQ9MTAyMjIgMDQ5YTQxZjc1OGRj"
    "NGI4N2EzY2I3MDc1ZThkYzU3ZDlCxAJodHRwOi8vdndlaXhpbmYudGMucXEuY29tLzExMC8y"
    "MDQwMy9zdG9kb3dubG9hZD9tPWE0ODVmMzljZmU1Mzc2ZmI3NzI4OWY3ODI5NTc4MzIyJmZp"
    "bGVrZXk9MzA0NDAyMDEwMTA0MzAzMDJlMDIwMTZlMDQwMjUzNDgwNDIwNjEzNDM4MzU2NjMz"
    "Mzk2MzY2NjUzNTMzMzczNjY2NjIzNzM3MzIzODM5NjYzNzM4MzIzOTM1MzczODMzMzIzMjAy"
    "MDMwMzcyYTAwNDBkMDAwMDAwMDQ2Mjc0NjY3MzAwMDAwMDAxMzImaHk9U0gmc3RvcmVpZD0y"
    "NmIwODA3YWMwMDBlMjRkZGNkMmZkODk4MDAwMDAwNmUwMzAwNGZiMzUzNDgwYjhlY2Q4MTU3"
    "MDRkMjJmMiZlZj0zJmJpemlkPTEwMjJKIGUxNjFhNGNmYmMzMjQyMzA1Zjc0NDI1YzQ1OWU0"
    "NTU4WgBiAGoAggEA"
)

SAMPLE_A_XML = (
    '<?xml version="1.0"?>\n'
    '<msg>\n'
    '\t<appmsg appid="" sdkver="0">\n'
    '\t\t<title />\n\t\t<des />\n\t\t<username />\n\t\t<action>view</action>\n'
    '\t\t<type>8</type>\n\t\t<showtype>0</showtype>\n'
    '\t\t<appattach>\n\t\t\t<totallen>1335041</totallen>\n'
    '\t\t\t<attachid>0:0:8aa85c22ec15ad65413c51fcf8c35d3b</attachid>\n'
    '\t\t\t<cdnattachurl />\n'
    '\t\t\t<emoticonmd5>8aa85c22ec15ad65413c51fcf8c35d3b</emoticonmd5>\n'
    '\t\t\t<aeskey></aeskey>\n\t\t\t<fileext />\n\t\t\t<islargefilemsg>0</islargefilemsg>\n'
    '\t\t\t<filename />\n\t\t\t<cdnthumburl>305f0201...</cdnthumburl>\n'
    '\t\t\t<cdnthumbaeskey>6475687173737671646263697373646e</cdnthumbaeskey>\n'
    '\t\t\t<cdnthumblength>28734</cdnthumblength>\n'
    '\t\t\t<cdnthumbwidth>300</cdnthumbwidth>\n\t\t\t<cdnthumbheight>300</cdnthumbheight>\n'
    '\t\t\t<cdnthumbmd5>e75406f95d9fc67cc56d542b5c028a7a</cdnthumbmd5>\n'
    '\t\t\t<emojiinfo>' + SAMPLE_A_EMOJIINFO + '</emojiinfo>\n'
    '\t\t</appattach>\n\t</appmsg>\n</msg>\n'
)

SAMPLE_C_XML = (
    '<?xml version="1.0"?>\n'
    '<msg><appmsg appid="" sdkver="0">'
    '<title>看得见这个吗</title><des /><type>57</type>'
    '<refermsg><type>49</type><svrid>1234567890</svrid>'
    '<content>' + html.escape(
        '<msg><appmsg appid="" sdkver="0"><title /><type>8</type>'
        '<appattach><attachid>0:0:8aa85c22ec15ad65413c51fcf8c35d3b</attachid>'
        '<emoticonmd5>8aa85c22ec15ad65413c51fcf8c35d3b</emoticonmd5>'
        '</appattach></appmsg></msg>', quote=True) +
    '</content></refermsg></appmsg></msg>'
)


# ---------------------------------------------------------------------------
# 小工具：手工 Protobuf / Base64 编码
# ---------------------------------------------------------------------------

def _varint(n):
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def _pb_bytes(field, value):
    if isinstance(value, str):
        value = value.encode("utf-8")
    return _varint((field << 3) | 2) + _varint(len(value)) + value


def _pb_sample(field1=SAMPLE_A_MD5, field2="http://wxapp.tc.qq.com/262/20304/stodownload?m=abc"):
    buf = b""
    if field1:
        buf += _pb_bytes(1, field1)
    if field2:
        buf += _pb_bytes(2, field2)
    # 多种 wire type + 多字节 tag field 16
    buf += _varint((7 << 3) | 0) + _varint(1234567)
    buf += _varint((3 << 3) | 1) + b"\x01\x02\x03\x04\x05\x06\x07\x08"
    buf += _varint((4 << 3) | 5) + b"\x01\x02\x03\x04"
    buf += _varint((16 << 3) | 0) + _varint(42)
    return buf


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


class _FakeResp:
    def __init__(self, data):
        self._data = data

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def read(self, n=-1):
        if n is not None and n >= 0:
            return self._data[:n]
        return self._data


class _FakeOpener:
    def __init__(self, data):
        self.data = data
        self.calls = []

    def __call__(self, req, timeout=None):
        self.calls.append({"url": req.full_url, "timeout": timeout})
        return _FakeResp(self.data)


# ---------------------------------------------------------------------------
# 6.1 wx_media.py 单测
# ---------------------------------------------------------------------------

def test_parse_emojiinfo_pb_real_sample_a():
    pb = wx_media.parse_emojiinfo_pb(SAMPLE_A_EMOJIINFO)
    assert pb["md5"] == SAMPLE_A_MD5
    assert pb["cdnurl"].startswith(
        "http://vweixinf.tc.qq.com/110/20401/stodownload?m=8aa85c22")
    assert "vweixinf.tc.qq.com" in pb["cdnurl"]
    assert pb["encrypt_url"].startswith("http://vweixinf.tc.qq.com/110/20402/stodownload?")
    assert pb["aeskey"] and len(pb["aeskey"]) == 32
    assert pb["thumb_encrypt_url"].startswith("http://vweixinf.tc.qq.com/110/20403/stodownload?")
    assert pb["thumb_aeskey"] and len(pb["thumb_aeskey"]) == 32
    assert pb["cdnurl"] != pb["encrypt_url"]
    assert pb["cdnurl"] != pb["thumb_encrypt_url"]


def test_parse_emojiinfo_pb_wxapp_sample():
    b64 = _b64(_pb_sample())
    pb = wx_media.parse_emojiinfo_pb(b64)
    assert pb["md5"] == SAMPLE_A_MD5
    assert pb["cdnurl"] == "http://wxapp.tc.qq.com/262/20304/stodownload?m=abc"
    # 缺 padding / URL-safe / 换行空白均能解析
    unpadded = b64.rstrip("=")
    assert wx_media.parse_emojiinfo_pb(unpadded)["md5"] == SAMPLE_A_MD5
    wrapped = b64[:8] + "\n  " + b64[8:]
    assert wx_media.parse_emojiinfo_pb(wrapped)["cdnurl"].startswith(
        "http://wxapp.tc.qq.com/")


def test_parse_emojiinfo_pb_malformed_inputs():
    empty = {"md5": "", "cdnurl": "", "encrypt_url": "", "aeskey": "",
             "thumb_encrypt_url": "", "thumb_aeskey": ""}
    for bad in (None, "", "   ", "!!!not-base64", "A", "AAAAA",
                "A" * (64 * 1024 + 10)):
        pb = wx_media.parse_emojiinfo_pb(bad)
        assert isinstance(pb, dict)
        assert pb["md5"] == "" and pb["cdnurl"] == ""
    assert wx_media.parse_emojiinfo_pb("A") == empty

    # 截断 varint / 超长 11 字节 varint / 长度越界 / 非法 wire_type
    for raw in (
        b"\x80\x80",
        b"\x80" * 11,
        b"\x12\xff\x01abc",
        b"\x0b\x01",
        b"\x0e",
    ):
        pb = wx_media.parse_emojiinfo_pb(_b64(raw))
        assert pb["md5"] == "" and pb["cdnurl"] == ""

    # 仅 field1 + field5（无明文 field2）：不抛错，不把加密 URL 混进 cdnurl
    only_enc = _pb_bytes(1, SAMPLE_A_MD5) + _pb_bytes(5, "http://vweixinf.tc.qq.com/enc")
    pb = wx_media.parse_emojiinfo_pb(_b64(only_enc))
    assert pb["md5"] == SAMPLE_A_MD5
    assert pb["cdnurl"] == ""
    assert pb["encrypt_url"] == "http://vweixinf.tc.qq.com/enc"


def test_parse_emojiinfo_pb_partial_truncation():
    buf = _pb_sample() + b"\x1a\xff\xff"
    pb = wx_media.parse_emojiinfo_pb(_b64(buf))
    assert pb["md5"] == SAMPLE_A_MD5
    assert pb["cdnurl"].startswith("http://wxapp.tc.qq.com/262/20304/stodownload?")


def test_parse_emoji_attrs_type8_and_legacy():
    legacy = '<emoji md5="AABBCCDDEEFF00112233445566778899" cdnurl="https://mmbiz.qpic.cn/a.gif" thumburl="https://mmbiz.qpic.cn/t.png"/>'
    a = wx_media.parse_emoji_attrs(legacy)
    assert a["md5"] == "aabbccddeeff00112233445566778899"
    assert a["cdnurl"] == "https://mmbiz.qpic.cn/a.gif"
    assert a["thumburl"] == "https://mmbiz.qpic.cn/t.png"

    a = wx_media.parse_emoji_attrs("wxid_xxx:\n" + SAMPLE_A_XML)
    assert a["md5"] == SAMPLE_A_MD5
    assert a["cdnurl"].startswith("http://vweixinf.tc.qq.com/110/20401/stodownload?")
    assert a["thumburl"] == ""  # 十六进制 fileid 不应被当作 URL

    only_attach = "<msg><appmsg><type>8</type><appattach><attachid>0:0:0123456789abcdef0123456789abcdef</attachid></appattach></appmsg></msg>"
    a = wx_media.parse_emoji_attrs(only_attach)
    assert a["md5"] == "0123456789abcdef0123456789abcdef"

    only_pb = "<msg><appmsg><type>8</type><appattach><emojiinfo>%s</emojiinfo></appattach></appmsg></msg>" % _b64(_pb_sample())
    a = wx_media.parse_emoji_attrs(only_pb)
    assert a["md5"] == SAMPLE_A_MD5
    assert a["cdnurl"].startswith("http://wxapp.tc.qq.com/")


def test_is_appmsg_type8_emoji_and_refermsg_isolation():
    assert wx_media.is_appmsg_type8_emoji(SAMPLE_A_XML) is True
    assert wx_media.is_appmsg_type8_emoji("<msg><appmsg><type>8</type></appmsg></msg>") is True

    inner = ('<msg><appmsg><title /><type>8</type><appattach>'
             '<emoticonmd5>8aa85c22ec15ad65413c51fcf8c35d3b</emoticonmd5>'
             '</appattach></appmsg></msg>')
    outer_unescaped = ('<msg><appmsg><type>57</type><title>看得见这个吗</title>'
                       '<refermsg><content>' + inner + '</content></refermsg></appmsg></msg>')
    outer_escaped = ('<msg><appmsg><type>57</type><title>看得见这个吗</title>'
                     '<refermsg><content>' + html.escape(inner) + '</content></refermsg></appmsg></msg>')
    assert wx_media.is_appmsg_type8_emoji(outer_unescaped) is False
    assert wx_media.is_appmsg_type8_emoji(outer_escaped) is False

    assert wx_media.is_appmsg_type8_emoji("<msg><appmsg><type>5</type></appmsg></msg>") is False
    assert wx_media.is_appmsg_type8_emoji("<msg><appmsg><type>6</type></appmsg></msg>") is False


def test_parse_appmsg_xml_type8_empty_title():
    card = wx_media.parse_appmsg_xml(SAMPLE_A_XML)
    assert card["kind"] == "emoji"
    assert card["summary"] == "（发来一个表情包）"
    assert card["md5"] == SAMPLE_A_MD5
    assert card["cdnurl"].startswith("http://vweixinf.tc.qq.com/110/20401/stodownload?")

    plain_empty = "<msg><appmsg><title /><type>5</type><url>https://example.com/x</url></appmsg></msg>"
    assert wx_media.parse_appmsg_xml(plain_empty) is None


def test_is_allowed_sticker_url_and_fetch_size_limit():
    for u in (
        "http://vweixinf.tc.qq.com/110/20401/stodownload?m=abc",
        "http://wxapp.tc.qq.com/262/20304/stodownload?m=abc",
        "https://vweixinthumb.tc.qq.com/110/20401/stodownload?m=abc",
    ):
        assert wx_media.is_allowed_sticker_url(u) is True
    for u in (
        "https://qq.com.example.invalid/a.gif",
        "http://evil.com/a.gif",
        "http://127.0.0.1/a.gif",
        "http://192.168.1.10/a.gif",
        "http://[::1]/a.gif",
        "ftp://vweixinf.tc.qq.com/a.gif",
        "http://user:pass@vweixinf.tc.qq.com/a.gif",
        "http://vweixinf.tc.qq.com:8080/a.gif",
    ):
        assert wx_media.is_allowed_sticker_url(u) is False

    url = "http://vweixinf.tc.qq.com/110/20401/stodownload?m=abc"
    gif_6mb = b"GIF89a" + b"\x00" * (6 * 1024 * 1024)
    opener = _FakeOpener(gif_6mb)
    data, why = wx_media.fetch_sticker_bytes(url, opener=opener)
    assert why == "" and data == gif_6mb
    assert opener.calls and opener.calls[0]["url"] == url

    gif_15_1mb = b"GIF89a" + b"\x00" * (15 * 1024 * 1024 + 100 * 1024)
    data, why = wx_media.fetch_sticker_bytes(url, opener=_FakeOpener(gif_15_1mb))
    assert data is None and why == "超过大小上限"


# ---------------------------------------------------------------------------
# 6.3 wx_db_reader.py 单测
# ---------------------------------------------------------------------------

def test_image_fingerprints_type8_variants():
    xml = ('<msg><appmsg><type>8</type><appattach>'
           '<emoticonmd5>8aa85c22ec15ad65413c51fcf8c35d3b</emoticonmd5>'
           '<cdnthumbmd5>e75406f95d9fc67cc56d542b5c028a7a</cdnthumbmd5>'
           '</appattach></appmsg></msg>')
    fps = wx_db_reader.图指纹列表(xml)
    assert fps[0] == SAMPLE_A_MD5
    assert "e75406f95d9fc67cc56d542b5c028a7a" not in fps

    attach = "<msg><appattach><attachid>0:0:0123456789ABCDEF0123456789ABCDEF</attachid></appattach></msg>"
    assert wx_db_reader.图指纹列表(attach) == ["0123456789abcdef0123456789abcdef"]

    pb_xml = "<msg><appmsg><type>8</type><appattach><emojiinfo>%s</emojiinfo></appattach></appmsg></msg>" % _b64(_pb_sample())
    assert wx_db_reader.图指纹列表(pb_xml)[0] == SAMPLE_A_MD5


def test_refer_body_appmsg_type8():
    text, fps = wx_db_reader.引用正文(SAMPLE_C_XML)
    assert text == "引用了一个表情包"
    assert fps == [SAMPLE_A_MD5, "1234567890"]


def test_refer_body_non_emoji_appmsg_regression():
    for app_type, title in ((5, "一个链接"), (6, "一个文件.pdf")):
        inner = ('<msg><appmsg><title>%s</title><type>%d</type>'
                 '<url>https://example.com/x</url></appmsg></msg>' % (title, app_type))
        raw = ('<msg><appmsg><type>57</type><title>看看这个</title>'
               '<refermsg><type>49</type><content>%s</content></refermsg>'
               '</appmsg></msg>' % html.escape(inner, quote=True))
        text, fps = wx_db_reader.引用正文(raw)
        assert text.startswith("[卡片] ")
        assert title in text
        assert isinstance(fps, list)


# ---------------------------------------------------------------------------
# 6.2 wx_inbound.py 单测
# ---------------------------------------------------------------------------

class _FakeDB:
    account_dir = ""

    def __init__(self, server_id="1234567890"):
        self.server_id = server_id
        self.calls = []
        self.rows = {}

    def get_nickname(self, sender):
        return "测试用户"

    def get_message_row(self, username, local_id, local_type=None, shard=None):
        self.calls.append({
            "username": username,
            "local_id": local_id,
            "local_type": local_type,
            "shard": shard,
        })
        row = self.rows.get((local_type, local_id))
        if row is not None:
            return row
        if local_type == 49:
            return {"server_id": self.server_id}
        return {}


def _fake_wechatauto_env():
    pkg = types.ModuleType("wechatauto")
    mod = types.ModuleType("wechatauto.media")

    class _DummyDL:
        def __init__(self, db=None):
            self.db = db

    mod.MediaDownloader = _DummyDL
    pkg.media = mod
    return {"wechatauto": pkg, "wechatauto.media": mod}


def _setup_inbound(fetch_fn=None, db=None, batch_chats=None):
    """装好最小运行环境，返回 install_inbound 暴露的函数表与捕获器。"""
    tmp = tempfile.mkdtemp(prefix="wx-inbound-type8-")
    capture = {"logs": [], "payloads": [], "record": []}
    fake_db = db or _FakeDB()

    wx_db_reader._引用图缓存.clear()
    wx_db_reader._引用图缓存已加载 = True
    wx_db_reader._引用图反查器 = None

    def _log(*args, **kwargs):
        capture["logs"].append(" ".join(str(a) for a in args))

    def _http_json(path, payload=None, timeout=None):
        if path == "/dsh-wechat-bridge/receive":
            capture["payloads"].append({"path": path, "payload": payload})
        return {"ok": True}

    orig_record = wx_inbound.记引用图

    def _record(fps, path, svrid="", local_id=None, chat=""):
        capture["record"].append({
            "fps": list(fps or []), "path": path, "svrid": svrid,
            "local_id": local_id, "chat": chat,
        })
        return orig_record(fps, path, svrid=svrid, local_id=local_id, chat=chat)

    wx_inbound.INBOUND_DIR = tmp
    wx_inbound.CFG = {"日记": False, "批量群": list(batch_chats or []),
                      "群过期秒": 90, "AI乒乓防线": False}
    wx_inbound.ONLY_CHATS = []
    wx_inbound.ALIASES = {}
    wx_inbound.START_TS = 0
    wx_inbound.SKIP_OLDER = 0
    wx_inbound.me = ""
    wx_inbound.db = fake_db
    wx_inbound.log = _log
    wx_inbound.http_json = _http_json
    wx_inbound.记引用图 = _record
    wx_inbound._cache_lock = threading.RLock()
    wx_inbound._http_bg_sem = threading.Semaphore(4)
    wx_inbound.seen = set()
    wx_inbound.seen_order = deque(maxlen=2000)
    wx_inbound.LAST_CHAT = {"chat": "", "ts": 0.0}
    wx_inbound.recent_cache = wx_media.RecentMessageCache(max_size=120)
    wx_inbound._update_cursor = lambda *a, **k: None
    wx_inbound.display_name = lambda username: "测试群" if str(username).endswith("@chatroom") else "测试好友"
    wx_inbound.check_block_action = lambda *a, **k: "ok"
    wx_inbound._本机账号信息 = lambda: ("", [])
    wx_inbound.当前本机自称 = lambda: []
    wx_inbound.detect_account_mention = lambda *a, **k: False
    wx_inbound._gap_context_for_receive = lambda *a, **k: ""
    wx_inbound.名片按需 = lambda *a, **k: None
    wx_inbound.群名片映射 = lambda *a, **k: {}
    wx_inbound.translate_at_names = lambda content, mapping: content
    wx_inbound.频率允许 = lambda chat: True
    wx_inbound.group_context = lambda *a, **k: ""
    wx_inbound._上报群友样本 = lambda *a, **k: None
    wx_inbound.diary_append = lambda *a, **k: None
    wx_inbound.is_master = lambda *a, **k: False
    wx_inbound.is_fast_command = lambda *a, **k: False
    wx_inbound.resolve_chat_mention_aliases = lambda *a, **k: []
    wx_inbound.has_mention_alias = lambda *a, **k: False

    if fetch_fn is not None:
        wx_inbound.fetch_sticker_bytes = fetch_fn
    else:
        wx_inbound.fetch_sticker_bytes = lambda url, **kw: (None, "测试未启用网络")

    ctx = mock.Mock()
    ctx.adopt = lambda mapping: mapping
    funcs = wx_inbound.install_inbound(ctx)
    return tmp, funcs, capture, fake_db


_GIF_SMALL = b"GIF89a" + b"\x00" * 64


def test_inbound_appmsg_type8_enters_sticker_pipeline():
    calls = []

    def _fetch(url, **kwargs):
        calls.append(url)
        return _GIF_SMALL, ""

    tmp, funcs, capture, fake_db = _setup_inbound(fetch_fn=_fetch)
    now = time.time()
    msg = {
        "username": "wxid_test",
        "type": "文件/链接/卡片",
        "local_type": 49,
        "local_id": 12622,
        "sender_username": "wxid_test",
        "create_time": now,
        "content": SAMPLE_A_XML,
    }
    funcs["on_message"](msg, listener=None)
    assert len(capture["payloads"]) == 1
    payload = capture["payloads"][0]["payload"]
    expected_path = os.path.join(tmp, "stickers", SAMPLE_A_MD5 + ".gif")
    assert os.path.isfile(expected_path)
    assert "（发来一个表情包）" in payload["text"]
    assert "[表情包#8aa85c22]" in payload["text"]
    assert expected_path in payload["图片"]
    detail = payload["图片明细"][0]
    assert detail["wxKind"] == "sticker"
    assert detail["handle"] == "8aa85c22"
    assert detail["md5"] == SAMPLE_A_MD5
    assert calls and calls[0].startswith("http://vweixinf.tc.qq.com/")

    # 批量群路径：_入批 攒批，同样挂 sticker 明细与短引用
    tmp2, funcs2, capture2, _ = _setup_inbound(fetch_fn=_fetch, batch_chats=["测试群"])
    msg2 = dict(msg, username="123456@chatroom", sender_username="wxid_member",
                local_id=12623)
    funcs2["on_message"](msg2, listener=None)
    assert not capture2["payloads"]
    rows = funcs2["批"]["测试群"]["rows"]
    assert len(rows) == 1
    row = rows[0]
    assert "（发来一个表情包）" in row["文"]
    assert "[表情包#8aa85c22]" in row["文"]
    assert row["图明细"][0]["wxKind"] == "sticker"
    assert row["图明细"][0]["handle"] == "8aa85c22"
    assert row["图明细"][0]["md5"] == SAMPLE_A_MD5


def test_save_sticker_large_gif_over_8mb_and_svrid_type49():
    # 9 MB 合法 GIF：不再被旧 8 MB 硬编码拦截
    gif_9mb = b"GIF89a" + b"\x00" * (9 * 1024 * 1024)
    tmp, funcs, capture, fake_db = _setup_inbound(
        fetch_fn=lambda url, **kw: (gif_9mb, ""))
    path = funcs["_保存表情包"](
        SAMPLE_A_XML,
        {"type": "文件/链接/卡片", "local_id": 12622},
        "wxid_test",
    )
    assert path and os.path.isfile(path)
    assert os.path.basename(path) == SAMPLE_A_MD5 + ".gif"
    assert os.path.getsize(path) == len(gif_9mb)
    assert any(c["local_type"] == 49 for c in fake_db.calls)
    assert any(r["svrid"] == "1234567890" for r in capture["record"])

    # 16 MB 合法 GIF：拒绝落盘并打印超限日志
    gif_16mb = b"GIF89a" + b"\x00" * (16 * 1024 * 1024)
    tmp2, funcs2, capture2, _ = _setup_inbound(
        fetch_fn=lambda url, **kw: (gif_16mb, ""))
    with mock.patch.dict(sys.modules, _fake_wechatauto_env()):
        path2 = funcs2["_保存表情包"](
            SAMPLE_A_XML,
            {"type": "文件/链接/卡片", "local_type": 49, "local_id": 12624},
            "wxid_test",
        )
    assert path2 is None
    assert any("超过大小上限" in line for line in capture2["logs"])
    assert not os.path.isfile(os.path.join(tmp2, "stickers", SAMPLE_A_MD5 + ".gif"))


def test_inbound_quote_type8_hits_cached_sticker():
    tmp, funcs, capture, _ = _setup_inbound(
        fetch_fn=lambda url, **kw: (_GIF_SMALL, ""))
    now = time.time()
    msg_a = {
        "username": "wxid_test",
        "type": "文件/链接/卡片",
        "local_type": 49,
        "local_id": 12622,
        "sender_username": "wxid_test",
        "create_time": now,
        "content": SAMPLE_A_XML,
    }
    funcs["on_message"](msg_a, listener=None)
    expected_path = os.path.join(tmp, "stickers", SAMPLE_A_MD5 + ".gif")
    assert os.path.isfile(expected_path)

    msg_c = {
        "username": "wxid_test",
        "type": "文件/链接/卡片",
        "local_type": 49,
        "local_id": 12625,
        "sender_username": "wxid_test",
        "create_time": now + 1,
        "content": SAMPLE_C_XML,
    }
    funcs["on_message"](msg_c, listener=None)
    assert len(capture["payloads"]) == 2
    payload = capture["payloads"][1]["payload"]
    assert "（引用了一个表情包）" in payload["text"]
    assert "看得见这个吗" in payload["text"]
    assert "[表情包#8aa85c22]" in payload["text"]
    assert expected_path in payload["图片"]
    quoted = [d for d in payload["图片明细"] if d.get("path") == expected_path]
    assert quoted and quoted[0]["wxKind"] == "sticker"
    assert quoted[0]["isQuote"] is True


def test_inbound_cold_quote_type8_rescued_from_refermsg_emojiinfo():
    # 引用的是上线前历史表情包：本地无缓存，只能从 refermsg 内层 XML 的 emojiinfo 即时补捞
    tmp, funcs, capture, _ = _setup_inbound(
        fetch_fn=lambda url, **kw: (_GIF_SMALL, ""))
    inner = (
        '<msg><appmsg appid="" sdkver="0"><title /><type>8</type>'
        '<appattach><attachid>0:0:' + SAMPLE_A_MD5 + '</attachid>'
        '<emoticonmd5>' + SAMPLE_A_MD5 + '</emoticonmd5>'
        '<emojiinfo>' + SAMPLE_A_EMOJIINFO + '</emojiinfo>'
        '</appattach></appmsg></msg>'
    )
    cold_quote = (
        '<msg><appmsg appid="" sdkver="0"><title>历史表情还在吗</title>'
        '<type>57</type><refermsg><type>49</type><svrid>9876543210</svrid>'
        '<content>' + html.escape(inner, quote=True) + '</content></refermsg>'
        '</appmsg></msg>'
    )
    msg = {
        "username": "wxid_test",
        "type": "文件/链接/卡片",
        "local_type": 49,
        "local_id": 12626,
        "sender_username": "wxid_test",
        "create_time": time.time(),
        "content": cold_quote,
    }
    funcs["on_message"](msg, listener=None)
    expected_path = os.path.join(tmp, "stickers", SAMPLE_A_MD5 + ".gif")
    assert os.path.isfile(expected_path)
    payload = capture["payloads"][-1]["payload"]
    assert "（引用了一个表情包）" in payload["text"]
    assert "历史表情还在吗" in payload["text"]
    assert "[表情包#8aa85c22]" in payload["text"]
    assert expected_path in payload["图片"]
    detail = [d for d in payload["图片明细"] if d.get("path") == expected_path]
    assert detail and detail[0]["wxKind"] == "sticker" and detail[0]["isQuote"] is True


def test_inbound_cold_quote_type8_md5_only_hits_local_emoticon_cache():
    """内层只有 md5（无 cdnurl）也要尝试 _保存表情包，从微信本地表情缓存兜底落盘。"""
    tmp, funcs, capture, fake_db = _setup_inbound(
        fetch_fn=lambda url, **kw: (None, "不应联网"))
    acc = os.path.join(tmp, "account")
    cache_file = os.path.join(
        acc, "business", "emoticon", "Persist", SAMPLE_A_MD5[:2], SAMPLE_A_MD5)
    os.makedirs(os.path.dirname(cache_file), exist_ok=True)
    with open(cache_file, "wb") as f:
        f.write(_GIF_SMALL)
    fake_db.account_dir = acc
    inner = (
        '<msg><appmsg appid="" sdkver="0"><title /><type>8</type>'
        '<appattach><attachid>0:0:' + SAMPLE_A_MD5 + '</attachid>'
        '<emoticonmd5>' + SAMPLE_A_MD5 + '</emoticonmd5>'
        '</appattach></appmsg></msg>'
    )
    cold_quote = (
        '<msg><appmsg appid="" sdkver="0"><title>只有 md5</title>'
        '<type>57</type><refermsg><type>49</type><svrid>9876543211</svrid>'
        '<content>' + html.escape(inner, quote=True) + '</content></refermsg>'
        '</appmsg></msg>'
    )
    msg = {
        "username": "wxid_test",
        "type": "文件/链接/卡片",
        "local_type": 49,
        "local_id": 12701,
        "sender_username": "wxid_test",
        "create_time": time.time(),
        "content": cold_quote,
    }
    funcs["on_message"](msg, listener=None)
    expected_path = os.path.join(tmp, "stickers", SAMPLE_A_MD5 + ".gif")
    assert os.path.isfile(expected_path)
    payload = capture["payloads"][-1]["payload"]
    assert "（引用了一个表情包）" in payload["text"]
    assert expected_path in payload["图片"]
    assert "[表情包#8aa85c22]" in payload["text"]


def test_inbound_cold_quote_type8_thumburl_only_downloads():
    """内层只有 thumburl 也要尝试 _保存表情包 下载（旧逻辑只认 cdnurl）。"""
    tmp, funcs, capture, _ = _setup_inbound(
        fetch_fn=lambda url, **kw: (_GIF_SMALL, ""))
    inner = (
        '<msg><emoji md5="" '
        'thumburl="http://wxapp.tc.qq.com/262/20304/stodownload?x=thumb-only" /></msg>'
    )
    cold_quote = (
        '<msg><appmsg appid="" sdkver="0"><title>只有 thumburl</title>'
        '<type>57</type><refermsg><type>47</type><svrid>9876543212</svrid>'
        '<content>' + html.escape(inner, quote=True) + '</content></refermsg>'
        '</appmsg></msg>'
    )
    msg = {
        "username": "wxid_test",
        "type": "文件/链接/卡片",
        "local_type": 49,
        "local_id": 12702,
        "sender_username": "wxid_test",
        "create_time": time.time(),
        "content": cold_quote,
    }
    funcs["on_message"](msg, listener=None)
    payload = capture["payloads"][-1]["payload"]
    assert "（引用了一个表情包）" in payload["text"]
    assert payload["图片"], payload
    assert os.path.isfile(payload["图片"][0])


def test_inbound_cold_quote_type8_reverse_lookup_original_message():
    """冷引用无内层 md5/URL 时，允许用 svrid 反查 type=8 原消息并补捞表情包。"""
    svrid = "5556667778889990001"

    class _ReverseDB(_FakeDB):
        def _run_msg_query(self, _chat, builder):
            return builder(["message_0"])

        def _shard_rows(self, _tables, _where, params=()):
            if not params or str(params[0]) != svrid:
                return []
            return [{
                "local_id": 13001,
                "local_type": 49,
                "server_id": int(svrid),
                "shard": "s0",
                "sort_seq": 1,
                "content": SAMPLE_A_XML,
            }]

    tmp, funcs, capture, _ = _setup_inbound(
        fetch_fn=lambda url, **kw: (_GIF_SMALL, ""), db=_ReverseDB())
    funcs["媒体"]["下载器"] = object()
    other_md5 = "1111111111111111111111111111111a"
    cold_quote = (
        '<msg><appmsg appid="" sdkver="0"><title>反查原消息</title>'
        '<type>57</type><refermsg><type>47</type>'
        '<svrid>' + svrid + '</svrid>'
        '<content>1700000000:0:' + other_md5 + '</content></refermsg>'
        '</appmsg></msg>'
    )
    msg = {
        "username": "wxid_test",
        "type": "文件/链接/卡片",
        "local_type": 49,
        "local_id": 12703,
        "sender_username": "wxid_test",
        "create_time": time.time(),
        "content": cold_quote,
    }
    funcs["on_message"](msg, listener=None)
    expected_path = os.path.join(tmp, "stickers", SAMPLE_A_MD5 + ".gif")
    assert os.path.isfile(expected_path)
    payload = capture["payloads"][-1]["payload"]
    assert "（引用了一个表情包）" in payload["text"]
    assert expected_path in payload["图片"]
    assert "[表情包#8aa85c22]" in payload["text"]
    # 反查命中后，外层引用键（含 svrid）也登记到缓存，后续引用可直接命中。
    assert wx_db_reader.找引用图([svrid], chat="wxid_test") == expected_path


def test_inbound_cold_quote_type8_miss_warns_with_trace_and_msgid():
    """冷引用彻底未命中：必须落带 trace / msgId 的 WARN，而非静默返回空图片。"""
    tmp, funcs, capture, _ = _setup_inbound(
        fetch_fn=lambda url, **kw: (None, "测试未启用网络"))
    funcs["媒体"]["下载器"] = object()
    warned = []
    orig_warn = wx_inbound.log_warn

    def _cap_warn(mod, msg, **kw):
        warned.append((mod, msg, kw))
        return ""

    wx_inbound.log_warn = _cap_warn
    try:
        missing_md5 = "22222222222222222222222222222222"
        inner = '<msg><emoji md5="' + missing_md5 + '" /></msg>'
        cold_quote = (
            '<msg><appmsg appid="" sdkver="0"><title>彻底冷引用</title>'
            '<type>57</type><refermsg><type>47</type><svrid>9876543213</svrid>'
            '<content>' + html.escape(inner, quote=True) + '</content></refermsg>'
            '</appmsg></msg>'
        )
        msg = {
            "username": "wxid_test",
            "type": "文件/链接/卡片",
            "local_type": 49,
            "local_id": 12704,
            "sender_username": "wxid_test",
            "create_time": time.time(),
            "content": cold_quote,
        }
        funcs["on_message"](msg, listener=None)
    finally:
        wx_inbound.log_warn = orig_warn
    misses = [x for x in warned if x[2].get("event") == "inbound.quote.miss"]
    assert misses, "冷引用彻底未命中应有 WARN"
    _mod, _msg, kw = misses[-1]
    assert kw.get("trace"), "WARN 必须带 trace"
    assert kw.get("msgId") == "12704", "WARN 必须带 msgId"
    assert kw.get("chat") == "wxid_test"
    assert kw.get("quote") == "引用了一个表情包"
    assert kw.get("hasMd5") is True
    assert kw.get("hasUrl") is False


def test_inbound_wxgf_hard_failure_triggers_rescue_then_thumb_fallback():
    """WXGF 硬失败落原始 .wxgf 时：先桥接重解兜底，重解不行再换缩略图档。"""
    import io
    from PIL import Image, ImageDraw

    buf = io.BytesIO()
    im = Image.new("RGB", (32, 24), (240, 240, 240))
    ImageDraw.Draw(im).rectangle((2, 2, 22, 18), fill=(20, 120, 220))
    im.save(buf, format="JPEG", quality=90)
    jpeg = buf.getvalue()
    raw_wxgf = b"wxgf" + b"\x00" * 64

    class _HardFailDL:
        def __init__(self, root):
            self.root = root
            self.calls = []

        def download_image(self, username, local_id, save_dir=None, tier="best", shard=None):
            self.calls.append(tier)
            if tier == "thumb":
                p = os.path.join(save_dir, "%s_%s_thumb.jpg" % (username, local_id))
                with open(p, "wb") as f:
                    f.write(jpeg)
                return p
            p = os.path.join(save_dir, "%s_%s.wxgf" % (username, local_id))
            with open(p, "wb") as f:
                f.write(raw_wxgf)
            return p

    def _msg(local_id):
        return {
            "username": "wxid_test",
            "sender_username": "wxid_test",
            "local_id": local_id,
            "shard": "",
            "create_time": time.time(),
            "content": "<msg/>",
        }

    # ① 重解成功：不应再取缩略图
    tmp, funcs, capture, _ = _setup_inbound()
    dl = _HardFailDL(tmp)
    funcs["媒体"]["下载器"] = dl
    rescued = os.path.join(tmp, "wxid_test_10701_rescued.jpg")
    with open(rescued, "wb") as f:
        f.write(jpeg)
    with mock.patch.object(wx_inbound, "_尝试桥接重解wxgf", lambda *a, **k: rescued):
        p = funcs["_保存图片"](_msg(10701), "wxid_test", wait_retry=False)
    assert p == rescued
    assert dl.calls == ["best"]

    # ② 重解失败：换缩略图档
    tmp2, funcs2, capture2, _ = _setup_inbound()
    dl2 = _HardFailDL(tmp2)
    funcs2["媒体"]["下载器"] = dl2
    with mock.patch.object(wx_inbound, "_尝试桥接重解wxgf", lambda *a, **k: None):
        p2 = funcs2["_保存图片"](_msg(10702), "wxid_test", wait_retry=False)
    assert p2 and p2.endswith("_thumb.jpg")
    assert os.path.isfile(p2)
    assert dl2.calls == ["best", "thumb"]
    assert any("缩略图档" in line for line in capture2["logs"])


def _main():
    tests = [v for k, v in sorted(globals().items())
             if k.startswith("test_") and callable(v)]
    failed = 0
    for fn in tests:
        try:
            fn()
            print("PASS", fn.__name__)
        except Exception:
            failed += 1
            import traceback
            print("FAIL", fn.__name__)
            traceback.print_exc()
    print("%d passed, %d failed, %d total" % (len(tests) - failed, failed, len(tests)))
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(_main())
