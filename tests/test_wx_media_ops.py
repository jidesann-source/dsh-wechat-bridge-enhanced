# -*- coding: utf-8 -*-
r"""wx_media / wx_ops 的纯逻辑单测。

跑法：
  $py = "$env:USERPROFILE\.dsh\wechat-bridge-runtime\python\python.exe"
  & $py "tests\test_wx_media_ops.py"

不连微信、不读微信库、不发消息、不碰真实剪贴板、不弹真实通知。
"""

import base64
import html
import json
import os
import sys
import tempfile
import time
from pathlib import Path
from unittest import mock

# 隔离生产日志：跑单测时绝不向 ~/.dsh/logs/wechat-bridge.log 写入测试假数据。
os.environ.setdefault("DSH_WECHAT_BRIDGE_LOG_FILE", "null")

HERE = os.path.dirname(os.path.abspath(__file__))
BRIDGE = os.path.abspath(os.path.join(HERE, "..", "bridge"))
sys.path.insert(0, BRIDGE)

import wx_media  # noqa: E402
import wx_ops  # noqa: E402
import wx_window  # noqa: E402

T0 = 1700000000.0


# ---------------------------------------------------------------------------
# 小工具
# ---------------------------------------------------------------------------

_BRIDGE_SOURCE_FILES = (
    "wechat_bridge.py", "wx_config.py", "wx_db_reader.py",
    "wx_outbox.py", "wx_inbound.py",
)


def _read_bridge_combined_source():
    return "\n".join(
        open(os.path.join(BRIDGE, n), "r", encoding="utf-8").read()
        for n in _BRIDGE_SOURCE_FILES
    )


def _write(path, data=b"x"):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data)
    return path


def _age_file(path, now, days):
    ts = now - days * 86400.0
    os.utime(path, (ts, ts))
    return path


def _make_png(path, mode="RGB", color=(255, 0, 0), size=(8, 8)):
    from PIL import Image
    im = Image.new(mode, size, color)
    im.save(path, format="PNG")
    return path


class _FakeShortResponse:
    """只带 Location 头的最小响应，确保实现不会读正文。"""

    def __init__(self, location="", url=""):
        self.headers = {"Location": location} if location else {}
        self._url = url
        self.closed = False

    def geturl(self):
        return self._url

    def close(self):
        self.closed = True


class _FakeShortOpener:
    """按顺序回放 b23.tv 的 3xx Location，并记录每次请求。"""

    def __init__(self, locations):
        self.locations = list(locations)
        self.calls = []

    def open(self, req, timeout=None):
        self.calls.append({
            "url": req.full_url,
            "method": req.get_method(),
            "timeout": timeout,
        })
        if not self.locations:
            raise AssertionError("unexpected extra request")
        return _FakeShortResponse(
            location=self.locations.pop(0), url=req.full_url)


# ---------------------------------------------------------------------------
# AppMsg 卡片
# ---------------------------------------------------------------------------

def test_appmsg_link_et_with_prefix_and_entities():
    des = "描述" + "长" * 70
    raw = (
        "wxid_abc123:\n"
        '<msg><appmsg appid="" sdkver="0">'
        "<title>好文 &amp; 标题</title>"
        "<des>%s</des>"
        "<type>5</type>"
        "<url>https://example.com/a?x=1&amp;y=2</url>"
        "<sourcedisplayname>公众号A</sourcedisplayname>"
        "</appmsg></msg>"
    ) % des
    res = wx_media.parse_appmsg_xml(raw)
    assert res == {
        "kind": "link",
        "summary": "[链接卡片] 好文 & 标题｜" + des[:60] + "（公众号A）",
        "url": "https://example.com/a?x=1&y=2",
        "title": "好文 & 标题",
    }


def test_appmsg_link_malformed_xml_regex_fallback():
    raw = (
        "wxid_abc:\n<msg><appmsg>"
        "<title>乱 & 码</title>"
        "<des>a & b</des>"
        "<type>5</type>"
        "<url>https://x/y?a=1&b=2</url>"
        "<sourcedisplayname>来源</sourcedisplayname>"
        "</appmsg></msg>"
    )
    res = wx_media.parse_appmsg_xml(raw)
    assert res["kind"] == "link"
    assert res["title"] == "乱 & 码"
    assert res["url"] == "https://x/y?a=1&b=2"
    assert res["summary"] == "[链接卡片] 乱 & 码｜a & b（来源）"


def test_appmsg_link_without_des_or_source():
    raw = "<msg><appmsg><title>只有标题</title><type>5</type><url>https://e</url></appmsg></msg>"
    assert wx_media.parse_appmsg_xml(raw) == {
        "kind": "link",
        "summary": "[链接卡片] 只有标题",
        "url": "https://e",
        "title": "只有标题",
    }


def test_appmsg_direct_type_wins_over_nested_appinfo_type():
    raw = (
        "<msg><appmsg><appinfo><type>99</type></appinfo>"
        "<title>真正的链接</title><type>5</type><url>https://ok</url>"
        "</appmsg></msg>"
    )
    res = wx_media.parse_appmsg_xml(raw)
    assert res["kind"] == "link"
    assert res["url"] == "https://ok"


def test_appmsg_miniprogram_and_appname_fallback():
    raw = (
        "<msg><appmsg><title>点餐小程序</title><type>33</type>"
        "<appname>美团</appname><url>https://mp</url></appmsg></msg>"
    )
    res = wx_media.parse_appmsg_xml(raw)
    assert res["kind"] == "miniprogram"
    assert res["summary"] == "[小程序] 点餐小程序（美团）"
    assert res["url"] == "https://mp"


def test_appmsg_miniprogram_36_no_source():
    raw = "<msg><appmsg><title>小工具</title><type>36</type></appmsg></msg>"
    res = wx_media.parse_appmsg_xml(raw)
    assert res["kind"] == "miniprogram"
    assert res["summary"] == "[小程序] 小工具"


def test_appmsg_chatrecord_truncates_des_80():
    des = "记" * 100
    raw = "<msg><appmsg><title>群聊记录</title><des>%s</des><type>19</type></appmsg></msg>" % des
    res = wx_media.parse_appmsg_xml(raw)
    assert res["kind"] == "chatrecord"
    assert res["summary"] == "[聊天记录] 群聊记录｜" + ("记" * 80)


def test_appmsg_file():
    raw = "<msg><appmsg><title>报告.pdf</title><type>6</type></appmsg></msg>"
    res = wx_media.parse_appmsg_xml(raw)
    assert res["kind"] == "file"
    assert res["summary"] == "[文件] 报告.pdf"


def test_appmsg_quote_marked_without_stealing_logic():
    raw = (
        "<msg><appmsg><title>被引用的原话</title><des>引用说明</des>"
        "<type>57</type><url>https://q</url></appmsg></msg>"
    )
    res = wx_media.parse_appmsg_xml(raw)
    assert res["kind"] == "quote"
    assert res["title"] == "被引用的原话"
    assert res["des"] == "引用说明"
    assert res["summary"] == "[引用] 被引用的原话"


def test_appmsg_other_type_card():
    raw = "<msg><appmsg><title>一张普通卡片</title><type>49</type></appmsg></msg>"
    res = wx_media.parse_appmsg_xml(raw)
    assert res["kind"] == "card"
    assert res["summary"] == "[卡片] 一张普通卡片"


def test_appmsg_invalid_empty_title_and_empty_raw():
    assert wx_media.parse_appmsg_xml("<msg><appmsg><title>   </title><type>5</type></appmsg></msg>") is None
    assert wx_media.parse_appmsg_xml("") is None
    assert wx_media.parse_appmsg_xml(None) is None
    assert wx_media.parse_appmsg_xml("<msg><appmsg></appmsg></msg>") is None


def test_appmsg_cdata_title_and_des():
    raw = (
        "<msg><appmsg><title><![CDATA[标题<内部>]]></title>"
        "<des><![CDATA[说明 & 更多]]></des><type>5</type></appmsg></msg>"
    )
    res = wx_media.parse_appmsg_xml(raw)
    # CDATA 里的类标签字符按「剥标签」处理，避免把 <内部> 原样带进气泡
    assert res["title"] == "标题"
    assert res["summary"].startswith("[链接卡片] 标题｜说明 & 更多")


# ---------------------------------------------------------------------------
# 最近消息缓存 / 撤回 / 拍一拍
# ---------------------------------------------------------------------------

def test_recent_cache_lookup_and_ring():
    c = wx_media.RecentMessageCache(max_size=2)
    assert c.add("群A", "甲", "第一句", ts=1, msg_svr_id=101) == ("甲", "第一句", 1.0)
    c.add("群A", "乙", "第二句", ts=2, local_id=102)
    c.add("群A", "丙", "第三句", ts=3, msg_id=103)
    assert len(c) == 2
    assert c.lookup("群A", msg_svr_id=101) is None
    assert c.lookup("群A", local_id=102) == ("乙", "第二句", 2.0)
    assert c.lookup("群A", msg_id=103) == ("丙", "第三句", 3.0)
    assert c.latest("群A") == ("丙", "第三句", 3.0)
    assert c.messages("群A") == [("乙", "第二句", 2.0), ("丙", "第三句", 3.0)]
    assert c.find("102") == ("乙", "第二句", 2.0)
    assert c.find_with_chat(103) == ("群A", ("丙", "第三句", 3.0))
    assert c.find("not-there") is None
    c.clear()
    assert len(c) == 0


def test_recent_cache_max_size_floor_and_bad_input():
    c = wx_media.RecentMessageCache(max_size=0)
    assert c.max_size == 1
    c.add("", "", "", ts="bad", msg_svr_id=0)
    assert len(c) == 1
    snap = c.latest("")
    assert snap is not None and isinstance(snap[2], float)


def test_revoke_restores_original_from_cache():
    raw = (
        '<sysmsg type="revokemsg"><revokemsg>'
        "<session>示例群A</session><newmsgid>9001</newmsgid>"
        '<replacemsg><![CDATA["群友己" 撤回了一条消息]]></replacemsg>'
        "</revokemsg></sysmsg>"
    )
    cache = wx_media.RecentMessageCache()
    cache.add("示例群A", "群友己", "明天十点集合", ts=T0, msg_svr_id=9001)
    res = wx_media.parse_system_event(raw, "10002", cache)
    assert res == {
        "kind": "revoke",
        "text": "[撤回] 群友己撤回了一条消息（原话：明天十点集合）",
    }


def test_revoke_sender_and_original_truncated_80():
    raw = (
        '<sysmsg type="revokemsg"><revokemsg><session>群</session>'
        "<newmsgid>7</newmsgid><replacemsg>掉了</replacemsg>"
        "</revokemsg></sysmsg>"
    )
    cache = wx_media.RecentMessageCache()
    cache.add("群", "发送者", "原" * 100, ts=T0, msg_svr_id=7)
    res = wx_media.parse_system_event(raw, "", cache)
    assert res["kind"] == "revoke"
    assert "发送者撤回了一条消息" in res["text"]
    assert "原" * 80 in res["text"] and "原" * 81 not in res["text"]


def test_revoke_falls_back_to_replacemsg_when_cache_miss():
    raw = (
        '<sysmsg type="revokemsg"><revokemsg><session>群</session>'
        "<newmsgid>123</newmsgid>"
        '<replacemsg><![CDATA["群友己" 撤回了一条消息]]></replacemsg>'
        "</revokemsg></sysmsg>"
    )
    res = wx_media.parse_system_event(raw, "", wx_media.RecentMessageCache())
    assert res == {"kind": "revoke", "text": '[撤回] "群友己" 撤回了一条消息'}


def test_revoke_global_id_lookup_when_session_differs():
    raw = (
        '<sysmsg type="revokemsg"><revokemsg><session>另一个群</session>'
        "<newmsgid>555</newmsgid><replacemsg>撤回</replacemsg>"
        "</revokemsg></sysmsg>"
    )
    cache = wx_media.RecentMessageCache()
    cache.add("真实群", "甲", "被撤回的话", ts=T0, msg_svr_id=555)
    res = wx_media.parse_system_event(raw, "", cache)
    assert res["text"] == "[撤回] 甲撤回了一条消息（原话：被撤回的话）"


def test_revoke_by_mtype_without_tag():
    raw = "<sysmsg><replacemsg>你撤回了一条消息</replacemsg></sysmsg>"
    res = wx_media.parse_system_event(raw, "revokemsg", None)
    assert res == {"kind": "revoke", "text": "[撤回] 你撤回了一条消息"}


def test_revoke_pure_text_system_message():
    res = wx_media.parse_system_event("张三 撤回了一条消息", "10000", None)
    assert res == {"kind": "revoke", "text": "[撤回] 张三 撤回了一条消息"}


def test_revoke_without_replacemsg_does_not_show_raw_id():
    raw = '<sysmsg type="revokemsg"><revokemsg><newmsgid>123</newmsgid></revokemsg></sysmsg>'
    assert wx_media.parse_system_event(raw, "", None) == {
        "kind": "revoke",
        "text": "[撤回] 一条消息被撤回",
    }


def test_pat_at_me_true_and_clean_template():
    raw = (
        '<sysmsg type="pat"><pat>'
        "<fromusername>wxid_a</fromusername>"
        "<pattedusername>wxid_self</pattedusername>"
        '<template><![CDATA["群名片乙" 拍了拍 "小鲸鱼" 的狗头]]></template>'
        "</pat></sysmsg>"
    )
    res = wx_media.parse_system_event(raw, "pat", None, self_names=["小鲸鱼", "wxid_self"])
    assert res["kind"] == "pat"
    assert res["text"] == '[拍一拍] "群名片乙" 拍了拍 "小鲸鱼" 的狗头'
    assert res["at_me"] is True
    assert res["from_wxid"] == "wxid_a"
    assert res["from_name"] == "群名片乙"
    assert res["patted_wxid"] == "wxid_self"
    assert res["patted_name"] == "小鲸鱼"


def test_pat_self_names_as_third_positional_argument():
    raw = (
        '<sysmsg type="pat"><pat>'
        '<template><![CDATA["A" 拍了拍 "群友甲"]]></template>'
        "</pat></sysmsg>"
    )
    res = wx_media.parse_system_event(raw, "pat", ["群友甲"])
    assert res["at_me"] is True
    assert res["text"] == '[拍一拍] "A" 拍了拍 "群友甲"'


def test_pat_at_me_false_when_other_person():
    raw = (
        '<sysmsg type="pat"><pat><pattedusername>群友甲</pattedusername>'
        '<template><![CDATA["群友己" 拍了拍 "群友甲" 的猫粮]]></template>'
        "</pat></sysmsg>"
    )
    res = wx_media.parse_system_event(raw, "", None, self_names=["小鲸鱼", "自己"])
    assert res["kind"] == "pat"
    assert res["at_me"] is False


def test_pat_textual_system_message_default_self_names():
    res = wx_media.parse_system_event("群友 拍了拍 小鲸鱼", "10000")
    assert res["kind"] == "pat"
    assert res["text"] == "[拍一拍] 群友 拍了拍 小鲸鱼"
    # 去硬编码后默认只认「自己」：没显式传小鲸鱼时不再把它当本机自称
    assert res["at_me"] is False
    assert res["from_name"] == "群友"
    assert res["patted_name"] == "小鲸鱼"


def test_pat_strips_html_tags_and_detects_wo():
    raw = (
        '<sysmsg type="pat"><pat><pattedusername>我</pattedusername>'
        "<template><![CDATA[<b>某甲</b> 拍了拍 <i>我</i> 的脑袋]]></template>"
        "</pat></sysmsg>"
    )
    res = wx_media.parse_system_event(raw, "pat", None, self_names=[])
    assert res["text"] == "[拍一拍] 某甲 拍了拍 我 的脑袋"
    assert res["at_me"] is True


def test_pat_default_names_do_not_include_xiaojingyu():
    res = wx_media.parse_system_event("某乙 拍了拍 小鲸鱼", "", None)
    assert res["kind"] == "pat" and res["at_me"] is False


def test_pat_textual_system_message_custom_self_names():
    res = wx_media.parse_system_event(
        "某乙 拍了拍 自定义昵称", "", None, self_names=["自定义昵称", "自己"])
    assert res["kind"] == "pat" and res["at_me"] is True
    assert res["patted_name"] == "自定义昵称"


def test_resolve_pat_sender_name_prefers_db_name_over_group_card():
    # 有有效个人昵称/备注时，不被拍一拍的群名片覆盖，防止人物卡反复横跳
    assert wx_media.resolve_pat_sender_name("测试昵称A", "测试群名片B", "wxid_demo_pat_sender") == "测试昵称A"
    # db 查不到（返回空、wxid 原串或通用占位）时，退回拍一拍可读显示名
    assert wx_media.resolve_pat_sender_name("", "测试群名片B", "wxid_demo_pat_sender") == "测试群名片B"
    assert wx_media.resolve_pat_sender_name("wxid_demo_pat_sender", "测试群名片B", "wxid_demo_pat_sender") == "测试群名片B"
    assert wx_media.resolve_pat_sender_name("某人", "测试群名片B", "wxid_demo_pat_sender") == "测试群名片B"
    # 两侧都是裸 wxid 或占位词时返回空串
    assert wx_media.resolve_pat_sender_name("wxid_abc", "群友", "wxid_abc") == ""
    assert wx_media.resolve_pat_sender_name("", "某人", "user_1") == ""


def test_pat_appmsg_type62_resolves_wxid_placeholder_and_self_wxid():
    raw = (
        '<msg><appmsg><type>62</type><patinfo>'
        "<fromusername>wxid_demo_a</fromusername>"
        "<chatusername>demo@chatroom</chatusername>"
        "<pattedusername>wxid_demo_self</pattedusername>"
        "<patsuffix>的头</patsuffix>"
        '<template><![CDATA["${wxid_demo_a}" 拍了拍 "${wxid_demo_self}" 的头]]></template>'
        "</patinfo></appmsg></msg>"
    )
    names = {"wxid_demo_a": "群友甲", "wxid_demo_self": "小鲸鱼"}
    res = wx_media.parse_system_event(
        raw, "", None, self_names=["小鲸鱼", "自己"],
        name_resolver=names.get, self_wxids=["wxid_demo_self"])
    assert res["kind"] == "pat"
    assert res["text"] == '[拍一拍] "群友甲" 拍了拍 "小鲸鱼" 的头'
    assert res["from_wxid"] == "wxid_demo_a"
    assert res["from_name"] == "群友甲"
    assert res["patted_wxid"] == "wxid_demo_self"
    assert res["patted_name"] == "小鲸鱼"
    assert res["chat_wxid"] == "demo@chatroom"
    assert res["at_me"] is True
    assert "${" not in res["text"] and "wxid_demo" not in res["text"]


def test_pat_template_html_tags_and_wxid_placeholder_cleaned():
    raw = (
        '<sysmsg type="pat"><pat>'
        "<fromusername>wxid_demo_a</fromusername>"
        "<pattedusername>wxid_demo_self</pattedusername>"
        "<template><![CDATA["
        "<_wc_custom_link_>${wxid_demo_a}</_wc_custom_link_> 拍了拍 "
        "<_wc_custom_link_>${wxid_demo_self}</_wc_custom_link_> 的猫粮"
        "]]></template>"
        "</pat></sysmsg>"
    )
    names = {"wxid_demo_a": "群友甲", "wxid_demo_self": "小鲸鱼"}
    res = wx_media.parse_system_event(
        raw, "", None, self_names=["小鲸鱼"],
        name_resolver=names.get, self_wxids=["wxid_demo_self"])
    assert res["from_name"] == "群友甲"
    assert res["patted_name"] == "小鲸鱼"
    assert res["text"] == "[拍一拍] 群友甲 拍了拍 小鲸鱼 的猫粮"
    assert res["at_me"] is True
    assert "wxid_demo" not in res["text"] and "<_wc_custom_link_" not in res["text"]


def test_pat_appmsg_readable_title_wins_over_placeholder_template():
    raw = (
        '<msg><appmsg><type>62</type>'
        '<title><![CDATA["群友甲" 拍了拍 "小鲸鱼" 的狗头]]></title>'
        "<patinfo>"
        "<fromusername>wxid_demo_a</fromusername>"
        "<pattedusername>wxid_demo_self</pattedusername>"
        '<template><![CDATA["${wxid_demo_a}" 拍了拍 "${wxid_demo_self}" 的狗头]]></template>'
        "</patinfo></appmsg></msg>"
    )
    res = wx_media.parse_system_event(
        raw, "", None, self_names=["小鲸鱼"], self_wxids=["wxid_demo_self"])
    assert res["text"] == '[拍一拍] "群友甲" 拍了拍 "小鲸鱼" 的狗头'
    assert res["from_name"] == "群友甲"
    assert res["patted_name"] == "小鲸鱼"
    assert res["at_me"] is True
    assert "${" not in res["text"] and "wxid_demo" not in res["text"]


def test_pat_plain_text_quotes_and_self_markers():
    cases = [
        ('"张三" 拍了拍我', "张三", "我", True),
        ("“张三”拍了拍“小鲸鱼”的头", "张三", "小鲸鱼", True),
        ("张三拍了拍你的肩膀", "张三", "你", True),
        ('你拍了拍"李四"', "你", "李四", False),
    ]
    for raw, want_from, want_patted, want_at_me in cases:
        res = wx_media.parse_system_event(
            raw, "10000", None, self_names=["小鲸鱼", "自己"])
        assert res["kind"] == "pat"
        assert res["from_name"] == want_from, raw
        assert res["patted_name"] == want_patted, raw
        assert res["at_me"] is want_at_me, raw


def test_pat_plain_text_bare_wxid_translated_by_resolver():
    res = wx_media.parse_system_event(
        "wxid_demo_a 拍了拍 小鲸鱼", "10000", None,
        self_names=["小鲸鱼"],
        name_resolver={"wxid_demo_a": "群友甲"}.get,
        self_wxids=["wxid_demo_self"])
    assert res["from_wxid"] == "wxid_demo_a"
    assert res["from_name"] == "群友甲"
    assert res["text"] == "[拍一拍] 群友甲 拍了拍 小鲸鱼"
    assert res["at_me"] is True


def test_pat_self_patting_other_is_not_at_me():
    raw = (
        '<sysmsg type="pat"><pat>'
        "<fromusername>wxid_demo_self</fromusername>"
        "<pattedusername>wxid_demo_b</pattedusername>"
        '<template><![CDATA["小鲸鱼" 拍了拍 "群友甲"]]></template>'
        "</pat></sysmsg>"
    )
    res = wx_media.parse_system_event(
        raw, "", None, self_names=["小鲸鱼"], self_wxids=["wxid_demo_self"])
    assert res["from_wxid"] == "wxid_demo_self"
    assert res["patted_name"] == "群友甲"
    assert res["at_me"] is False


def test_pat_name_resolver_failure_degrades_without_leaking_placeholder():
    raw = (
        '<sysmsg type="pat"><pat>'
        "<fromusername>wxid_demo_a</fromusername>"
        "<pattedusername>wxid_demo_b</pattedusername>"
        "<template><![CDATA[${wxid_demo_a} 拍了拍 ${wxid_demo_b}]]></template>"
        "</pat></sysmsg>"
    )

    def boom(_wxid):
        raise RuntimeError("查名失败")

    for resolver in (boom, lambda _wxid: None, lambda wxid: wxid):
        res = wx_media.parse_system_event(
            raw, "", None, self_names=["小鲸鱼"], name_resolver=resolver)
        assert res["kind"] == "pat"
        assert "${" not in res["text"]
        assert "wxid_demo" not in res["text"]
        assert res["from_wxid"] == "wxid_demo_a"
        assert res["patted_wxid"] == "wxid_demo_b"
        assert res["from_name"] == ""
        assert res["at_me"] is False


def test_pat_third_person_same_name_but_other_wxid_is_not_at_me():
    raw = (
        '<sysmsg type="pat"><pat>'
        "<fromusername>wxid_demo_b</fromusername>"
        "<pattedusername>wxid_demo_c</pattedusername>"
        '<template><![CDATA["小鲸鱼" 拍了拍 "群友甲"]]></template>'
        "</pat></sysmsg>"
    )
    res = wx_media.parse_system_event(
        raw, "", None, self_names=["小鲸鱼", "自己"],
        self_wxids=["wxid_demo_self"])
    assert res["patted_wxid"] == "wxid_demo_c"
    assert res["at_me"] is False


def test_pat_someone_patting_self_marker_is_not_at_me():
    raw = (
        '<sysmsg type="pat"><pat>'
        "<fromusername>wxid_demo_a</fromusername>"
        "<pattedusername>wxid_demo_b</pattedusername>"
        '<template><![CDATA["群友甲" 拍了拍 "自己"]]></template>'
        "</pat></sysmsg>"
    )
    res = wx_media.parse_system_event(
        raw, "", None, self_names=["小鲸鱼", "自己"],
        self_wxids=["wxid_demo_self"])
    assert res["at_me"] is False
    # 纯文本无 wxid 时，别人拍「自己」同样不能算本机
    res2 = wx_media.parse_system_event(
        '"群友甲" 拍了拍 "自己"', "10000", None,
        self_names=["小鲸鱼", "自己"], self_wxids=["wxid_demo_self"])
    assert res2["patted_name"] == "自己"
    assert res2["at_me"] is False


def test_plain_chat_with_pat_phrase_is_not_system_event():
    assert wx_media.parse_system_event("他拍了拍我的肩膀", "文本", None) is None
    assert wx_media.parse_system_event("他拍了拍我的肩膀", "卡片", None) is None


def test_link_or_quote_card_with_pat_title_is_not_system_event():
    link = (
        '<msg><appmsg><title>他拍了拍我的肩膀</title>'
        "<type>5</type><url>https://example.com/a</url></appmsg></msg>"
    )
    quote = (
        '<msg><appmsg><title>引用</title><type>57</type>'
        "<refermsg><content>他拍了拍我的肩膀</content></refermsg></appmsg></msg>"
    )
    for raw in (link, quote):
        assert wx_media.parse_system_event(raw, "文件/链接/卡片", None) is None


def test_pat_plain_text_decorated_self_nickname_is_at_me():
    res = wx_media.parse_system_event(
        '"群友甲" 拍了拍 "🐳小鲸鱼"', "10000", None,
        self_names=["小鲸鱼", "自己"], self_wxids=["wxid_demo_self"])
    assert res["patted_name"] == "🐳小鲸鱼"
    assert res["at_me"] is True


def test_pat_path_tag_without_patinfo_is_not_system_event():
    raw = (
        '<msg><appmsg><title>普通卡片</title><path>/s/abc</path>'
        "<type>5</type></appmsg></msg>"
    )
    for mtype in ("文本", "文件/链接/卡片"):
        assert wx_media.parse_system_event(raw, mtype, None) is None


def test_system_event_returns_none_for_other_messages():
    assert wx_media.parse_system_event("今天天气不错", "", None) is None
    assert wx_media.parse_system_event("", "10000", None) is None
    assert wx_media.parse_system_event(None, None, None) is None


# ---------------------------------------------------------------------------
# 语音
# ---------------------------------------------------------------------------

def test_voice_meta_rounding_and_minimum():
    cases = {
        "8123": 8,
        "1500": 2,
        "1499": 1,
        "1": 1,
        "0": 1,
    }
    for raw_len, expect in cases.items():
        res = wx_media.parse_voice_meta('<msg><voicemsg voicelength="%s" /></msg>' % raw_len)
        assert res == {"duration_sec": expect, "fallback_text": "[语音 %d秒]" % expect}
    assert wx_media.parse_voice_meta("<msg><voicemsg voicelength='2000' /></msg>")["duration_sec"] == 2
    assert wx_media.parse_voice_meta('<voicemsg length="3000" />')["duration_sec"] == 3


def test_voice_meta_invalid_still_one_second():
    for raw in ("", None, "<msg></msg>", '<voicemsg voicelength="oops" />'):
        assert wx_media.parse_voice_meta(raw) == {
            "duration_sec": 1,
            "fallback_text": "[语音 1秒]",
        }


def test_transcribe_disabled_or_missing_file():
    with tempfile.TemporaryDirectory() as d:
        p = _write(os.path.join(d, "v.wav"), b"RIFFxxxx")
        assert wx_media.transcribe_voice(p, {"语音转文字": False, "语音接口": "http://x"}) == (None, "未启用或无文件")
        assert wx_media.transcribe_voice(p, {"语音转文字": "关闭", "语音接口": "http://x"}) == (None, "未启用或无文件")
        assert wx_media.transcribe_voice(p, {"语音接口": "http://x"}) == (None, "未启用或无文件")
        assert wx_media.transcribe_voice(p, {"语音转文字": True}) == (None, "未启用或无文件")
        assert wx_media.transcribe_voice(os.path.join(d, "nope.wav"), {
            "语音转文字": True, "语音接口": "http://x"}) == (None, "未启用或无文件")
        assert wx_media.transcribe_voice("", {"语音转文字": True, "语音接口": "http://x"}) == (None, "未启用或无文件")


def test_transcribe_success_with_injected_http_post():
    calls = {}

    def fake_post(url, data=None, headers=None, timeout=None):
        calls.update(url=url, data=data, headers=headers, timeout=timeout)
        return 200, '{"text":" 你好世界 "}'.encode("utf-8")

    with tempfile.TemporaryDirectory() as d:
        p = _write(os.path.join(d, "voice.wav"), b"RIFF" + b"0" * 40)
        text, status = wx_media.transcribe_voice(
            p,
            {
                "语音转文字": True,
                "语音接口": "https://api.example.com/v1/",
                "语音密钥": "secret",
                "语音模型": "whisper-1",
                "语音语言": "zh",
            },
            http_post=fake_post,
        )
        assert (text, status) == ("你好世界", "ok")
        assert calls["url"] == "https://api.example.com/v1/audio/transcriptions"
        assert calls["timeout"] == 12.0
        assert calls["headers"]["Authorization"] == "Bearer secret"
        assert calls["headers"]["Content-Type"].startswith("multipart/form-data; boundary=")
        body = calls["data"]
        assert b'name="file"' in body and b"voice.wav" in body
        assert b'name="model"' in body and b"whisper-1" in body
        assert b'name="language"' in body and b"zh" in body
        assert b"RIFF" in body


def test_transcribe_endpoint_already_full_and_dict_response():
    seen = {}

    def fake_post(url, data=None, headers=None, timeout=None):
        seen["url"] = url
        return {"text": "dict 结果"}

    with tempfile.TemporaryDirectory() as d:
        p = _write(os.path.join(d, "voice.mp3"), b"ID3" + b"0" * 20)
        text, status = wx_media.transcribe_voice(
            p, {"语音转文字": True, "语音接口": "https://x/v1/audio/transcriptions"}, fake_post)
        assert (text, status) == ("dict 结果", "ok")
        assert seen["url"] == "https://x/v1/audio/transcriptions"


def test_transcribe_response_object_json():
    class Resp:
        status_code = 200

        def json(self):
            return {"text": "对象结果"}

    with tempfile.TemporaryDirectory() as d:
        p = _write(os.path.join(d, "voice.m4a"), b"m4a" + b"0" * 20)
        text, status = wx_media.transcribe_voice(
            p,
            {"语音转文字": True, "语音接口": "http://x"},
            lambda *a, **k: Resp(),
        )
        assert (text, status) == ("对象结果", "ok")


def test_transcribe_failures_are_graceful():
    with tempfile.TemporaryDirectory() as d:
        p = _write(os.path.join(d, "voice.ogg"), b"OggS" + b"0" * 20)
        cfg = {"语音转文字": True, "语音接口": "http://x"}

        text, status = wx_media.transcribe_voice(
            p, cfg, lambda *a, **k: (500, b'{"error":"bad"}'))
        assert text is None and "500" in status

        text, status = wx_media.transcribe_voice(
            p, cfg, lambda *a, **k: {"text": ""})
        assert text is None and status == "识别结果为空"

        def boom(*a, **k):
            raise RuntimeError("网络断了")

        text, status = wx_media.transcribe_voice(p, cfg, boom)
        assert text is None and status.startswith("请求失败")

        text, status = wx_media.transcribe_voice(
            p, cfg, lambda *a, **k: b"not-json")
        assert text == "not-json" and status == "ok"


def test_transcribe_unsupported_ext_uses_ffmpeg_and_cleans_temp():
    created = []
    real_unlink = os.unlink

    def fake_convert(path):
        fd, tmp = tempfile.mkstemp(suffix=".wav", prefix="wxbridge_test_")
        os.close(fd)
        with open(tmp, "wb") as f:
            f.write(b"RIFFconverted")
        created.append(tmp)
        return tmp

    with tempfile.TemporaryDirectory() as d:
        p = _write(os.path.join(d, "voice.amr"), b"#!AMR" + b"0" * 20)
        old = wx_media._convert_to_wav
        wx_media._convert_to_wav = fake_convert
        try:
            text, status = wx_media.transcribe_voice(
                p,
                {"语音转文字": True, "语音接口": "http://x"},
                lambda *a, **k: (200, '{"text":"转换后"}'.encode("utf-8")),
            )
        finally:
            wx_media._convert_to_wav = old
        assert (text, status) == ("转换后", "ok")
        assert len(created) == 1
        assert not os.path.exists(created[0])  # finally 清理临时 wav

        old = wx_media._convert_to_wav
        wx_media._convert_to_wav = lambda path: None
        try:
            assert wx_media.transcribe_voice(
                p, {"语音转文字": True, "语音接口": "http://x"},
                lambda *a, **k: (200, b'{"text":"x"}')) == (None, "不支持的音频格式")
        finally:
            wx_media._convert_to_wav = old


# ---------------------------------------------------------------------------
# 发图前防白板 / 剪贴板
# ---------------------------------------------------------------------------

def test_prepare_rgb_png_and_jpeg_return_original():
    from PIL import Image
    with tempfile.TemporaryDirectory() as d:
        png = _make_png(os.path.join(d, "rgb.png"))
        assert wx_media.prepare_image_for_paste(png) == (png, None)
        jpg = os.path.join(d, "rgb.jpg")
        Image.new("RGB", (8, 8), (10, 20, 30)).save(jpg, format="JPEG")
        assert wx_media.prepare_image_for_paste(jpg) == (jpg, None)


def test_prepare_rgba_gets_white_background_rgb_png():
    from PIL import Image
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "alpha.png")
        im = Image.new("RGBA", (4, 4), (255, 0, 0, 0))
        im.putpixel((1, 1), (0, 0, 255, 255))
        im.save(p, format="PNG")

        send, temp = wx_media.prepare_image_for_paste(p)
        try:
            assert send == temp and temp and temp.lower().endswith(".png")
            assert os.path.abspath(temp) != os.path.abspath(p)
            with Image.open(temp) as out:
                assert out.mode == "RGB"
                assert out.getpixel((0, 0)) == (255, 255, 255)
                assert out.getpixel((1, 1)) == (0, 0, 255)
        finally:
            if temp:
                try:
                    os.unlink(temp)
                except OSError:
                    pass


def test_prepare_palette_and_la_images():
    from PIL import Image
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "pal.png")
        im = Image.new("P", (4, 4))
        im.putpalette([255, 0, 0] * 256)
        im.save(p, format="PNG")
        send, temp = wx_media.prepare_image_for_paste(p)
        try:
            assert temp and send == temp
            with Image.open(temp) as out:
                assert out.mode == "RGB"
        finally:
            if temp:
                os.unlink(temp)

        la = os.path.join(d, "la.png")
        Image.new("LA", (4, 4), (0, 255)).save(la, format="PNG")
        send2, temp2 = wx_media.prepare_image_for_paste(la)
        try:
            assert temp2 and send2 == temp2
            with Image.open(temp2) as out:
                assert out.mode == "RGB"
        finally:
            if temp2:
                os.unlink(temp2)


def test_prepare_animated_gif_preserves_animation():
    from PIL import Image
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "anim.gif")
        frames = [Image.new("RGB", (4, 4), (255, 0, 0)),
                  Image.new("RGB", (4, 4), (0, 255, 0))]
        frames[0].save(p, save_all=True, append_images=frames[1:], duration=100, loop=0)
        send, temp = wx_media.prepare_image_for_paste(p)
        assert send == p and temp is None
        assert wx_media.is_animated_gif(send) is True
        with Image.open(send) as out:
            assert int(getattr(out, "n_frames", 1)) == 2


def test_is_animated_gif_detection():
    from PIL import Image
    with tempfile.TemporaryDirectory() as d:
        anim = os.path.join(d, "anim.gif")
        frames = [Image.new("RGB", (4, 4), (255, 0, 0)),
                  Image.new("RGB", (4, 4), (0, 255, 0))]
        frames[0].save(anim, save_all=True, append_images=frames[1:], duration=100, loop=0)

        single = os.path.join(d, "single.gif")
        Image.new("RGB", (4, 4), (10, 20, 30)).save(single, format="GIF")

        png = os.path.join(d, "static.png")
        Image.new("RGB", (4, 4), (10, 20, 30)).save(png, format="PNG")

        empty = _write(os.path.join(d, "empty.gif"), b"")

        assert wx_media.is_animated_gif(anim) is True
        assert wx_media.is_animated_gif(anim, max_bytes=4) is False
        assert wx_media.is_animated_gif(single) is False
        assert wx_media.is_animated_gif(png) is False
        assert wx_media.is_animated_gif(empty) is False
        assert wx_media.is_animated_gif(os.path.join(d, "missing.gif")) is False


def test_prepare_animated_gif_without_gif_ext_copies_to_gif():
    from PIL import Image
    with tempfile.TemporaryDirectory() as d:
        raw = os.path.join(d, "anim_file.bin")
        frames = [Image.new("RGB", (4, 4), (255, 0, 0)),
                  Image.new("RGB", (4, 4), (0, 255, 0))]
        frames[0].save(raw, format="GIF", save_all=True, append_images=frames[1:], duration=100, loop=0)
        send, temp = wx_media.prepare_image_for_paste(raw)
        try:
            assert temp and send == temp
            assert send.lower().endswith(".gif")
            assert wx_media.is_animated_gif(send) is True
            with Image.open(send) as out:
                assert int(getattr(out, "n_frames", 1)) == 2
        finally:
            if temp and os.path.exists(temp):
                os.unlink(temp)


def test_prepare_oversized_animated_gif_falls_back_to_static_png():
    from PIL import Image
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "big.gif")
        frames = [Image.new("RGB", (4, 4), (255, 0, 0)),
                  Image.new("RGB", (4, 4), (0, 255, 0))]
        frames[0].save(p, save_all=True, append_images=frames[1:], duration=100, loop=0)
        old_limit = wx_media.ANIMATED_GIF_MAX_BYTES
        wx_media.ANIMATED_GIF_MAX_BYTES = 10
        temp = None
        try:
            send, temp = wx_media.prepare_image_for_paste(p)
            assert temp and send == temp
            assert send.lower().endswith(".png")
            with Image.open(send) as out:
                assert out.mode == "RGB"
        finally:
            wx_media.ANIMATED_GIF_MAX_BYTES = old_limit
            if temp and os.path.exists(temp):
                os.unlink(temp)


def test_prepare_webp_when_supported():
    from PIL import Image, features
    if not features.check("webp"):
        return
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "x.webp")
        Image.new("RGB", (4, 4), (1, 2, 3)).save(p, format="WEBP")
        send, temp = wx_media.prepare_image_for_paste(p)
        try:
            assert temp and send == temp
            with Image.open(temp) as out:
                assert out.mode == "RGB"
        finally:
            if temp:
                os.unlink(temp)


def test_prepare_invalid_files():
    with tempfile.TemporaryDirectory() as d:
        assert wx_media.prepare_image_for_paste("") == (None, None)
        assert wx_media.prepare_image_for_paste(os.path.join(d, "nope.png")) == (None, None)
        empty = _write(os.path.join(d, "empty.png"), b"")
        assert wx_media.prepare_image_for_paste(empty) == (None, None)
        assert wx_media.prepare_image_for_paste(d) == (None, None)


def test_prepare_transparent_white_text_uses_dark_gray_background():
    from PIL import Image
    with tempfile.TemporaryDirectory() as d:
        for name, color, expected in (
            ("dark", (20, 20, 20, 255), (255, 255, 255)),
            ("white", (255, 255, 255, 255), (48, 48, 48)),
        ):
            p = os.path.join(d, name + ".png")
            im = Image.new("RGBA", (32, 32), (0, 0, 0, 0))
            # 顶部一条不透明像素；中心保持透明，用来检查铺底色
            for x in range(32):
                for y in range(2):
                    im.putpixel((x, y), color)
            im.save(p, format="PNG")
            send, temp = wx_media.prepare_image_for_paste(p)
            try:
                assert temp and send == temp
                with Image.open(temp) as out:
                    assert out.mode == "RGB"
                    assert out.getpixel((16, 16)) == expected
            finally:
                if temp:
                    try:
                        os.unlink(temp)
                    except OSError:
                        pass


def test_parse_emoji_attrs_spaces_entities_and_validation():
    raw = (
        '<msg><emoji md5 = "0123456789ABCDEF0123456789abcdef" '
        'cdnurl = "https://example.com/a.gif?x=1&amp;y=2" '
        'thumburl="http://example.com/t.png" /></msg>')
    attrs = wx_media.parse_emoji_attrs(raw)
    assert attrs["md5"] == "0123456789abcdef0123456789abcdef"
    assert attrs["cdnurl"] == "https://example.com/a.gif?x=1&y=2"
    assert attrs["thumburl"] == "http://example.com/t.png"
    # 只有 md5 也要保留，供本地缓存回退
    only_md5 = wx_media.parse_emoji_attrs(
        '<emoji md5="0123456789abcdef0123456789abcdef"/>')
    assert only_md5 == {
        "md5": "0123456789abcdef0123456789abcdef",
        "cdnurl": "", "thumburl": "",
    }
    # 非法 md5 / 非 http(s) URL 一律丢弃
    bad = wx_media.parse_emoji_attrs(
        '<emoji md5="not-a-md5" cdnurl="javascript:alert(1)" thumburl="file:///x"/>')
    assert bad == {"md5": "", "cdnurl": "", "thumburl": ""}
    assert wx_media.parse_emoji_attrs("") == {
        "md5": "", "cdnurl": "", "thumburl": "",
    }


def test_sticker_ref_id_stable_marker_and_no_path_leak():
    md5 = "0123456789abcdef0123456789abcdef"
    assert wx_media.sticker_ref_id(md5) == md5[:8]
    # 落盘名就是 md5：从路径也能反推出同一个短号
    p = os.path.join("C:\\demo", "wechat-inbound", "stickers", md5 + ".gif")
    assert wx_media.sticker_ref_id(p) == md5[:8]
    # 真路径用 sha1 兜底，但只输出 8 位 hex，绝不把路径带给模型
    h = wx_media.sticker_ref_id(r"C:\Users\demo\.dsh\wechat-inbound\stickers\cat.png")
    assert len(h) == 8 and all(c in "0123456789abcdef" for c in h)
    assert "\\" not in h and "/" not in h
    assert h == wx_media.sticker_ref_id(r"C:\Users\demo\.dsh\wechat-inbound\stickers\cat.png")
    assert h != wx_media.sticker_ref_id(r"C:\Users\demo\.dsh\wechat-inbound\stickers\dog.png")
    assert wx_media.sticker_ref_id("") == ""
    # 非法短号不生成标记；合法标记只出现一次
    assert wx_media.sticker_ref_marker("not-a-handle") == ""
    assert wx_media.sticker_ref_marker("A1B2C3D4") == "[表情包#a1b2c3d4]"
    assert wx_media.append_sticker_ref("（发来一个表情包）", "a1b2c3d4") == \
        "（发来一个表情包） [表情包#a1b2c3d4]"
    assert wx_media.append_sticker_ref(
        "（发来一个表情包） [表情包#a1b2c3d4]", "a1b2c3d4") == \
        "（发来一个表情包） [表情包#a1b2c3d4]"


def test_sticker_url_rejects_private_hosts_and_unsafe_ports():
    assert wx_media.is_allowed_sticker_url("http://127.0.0.1/x.png") is False
    assert wx_media.is_allowed_sticker_url("http://localhost/x.png") is False
    assert wx_media.is_allowed_sticker_url("http://10.0.0.1/x.png") is False
    assert wx_media.is_allowed_sticker_url("http://[::1]/x.png") is False
    assert wx_media.is_allowed_sticker_url("https://qpic.cn:8080/x.png") is False
    assert wx_media.is_allowed_sticker_url(
        "https://user:pass@qpic.cn/x.png") is False
    assert wx_media.is_allowed_sticker_url("ftp://qpic.cn/x.png") is False
    assert wx_media.is_allowed_sticker_url("https://mmbiz.qpic.cn/x.png") is True
    assert wx_media.is_allowed_sticker_url("https://wxapp.tc.qq.com/x.gif") is True
    data, why = wx_media.fetch_sticker_bytes("http://127.0.0.1/x.png")
    assert data is None and "白名单" in why


def test_clipboard_guard_backs_up_and_restores_after_delay():
    events = []
    old_b, old_r, old_sleep = (
        wx_media._backup_clipboard_text,
        wx_media._restore_clipboard_text,
        wx_media.time.sleep,
    )
    wx_media._backup_clipboard_text = lambda: "剪贴板原文"
    wx_media._restore_clipboard_text = lambda text: events.append(("restore", text))
    wx_media.time.sleep = lambda delay: events.append(("sleep", delay))
    try:
        with wx_media.clipboard_text_guard(restore_delay=0.2):
            events.append(("body",))
    finally:
        wx_media._backup_clipboard_text = old_b
        wx_media._restore_clipboard_text = old_r
        wx_media.time.sleep = old_sleep
    assert events == [("body",), ("sleep", 0.2), ("restore", "剪贴板原文")]


def test_clipboard_guard_restores_even_when_body_raises():
    restored = []
    old_b, old_r, old_sleep = (
        wx_media._backup_clipboard_text,
        wx_media._restore_clipboard_text,
        wx_media.time.sleep,
    )
    wx_media._backup_clipboard_text = lambda: "原文"
    wx_media._restore_clipboard_text = lambda text: restored.append(text)
    wx_media.time.sleep = lambda _d: None
    try:
        try:
            with wx_media.clipboard_text_guard():
                raise RuntimeError("发送失败")
        except RuntimeError:
            pass
    finally:
        wx_media._backup_clipboard_text = old_b
        wx_media._restore_clipboard_text = old_r
        wx_media.time.sleep = old_sleep
    assert restored == ["原文"]


def test_clipboard_guard_silently_handles_backup_and_restore_errors():
    old_b, old_r = wx_media._backup_clipboard_text, wx_media._restore_clipboard_text
    try:
        def boom_backup():
            raise OSError("clipboard busy")

        wx_media._backup_clipboard_text = boom_backup
        with wx_media.clipboard_text_guard():
            pass  # 备份失败也不能挡发图

        wx_media._backup_clipboard_text = lambda: "原文"

        def boom_restore(_text):
            raise OSError("clipboard gone")

        wx_media._restore_clipboard_text = boom_restore
        with wx_media.clipboard_text_guard(restore_delay="bad"):
            pass  # 恢复失败/延迟参数错误也必须静默
    finally:
        wx_media._backup_clipboard_text = old_b
        wx_media._restore_clipboard_text = old_r


# ---------------------------------------------------------------------------
# 磁盘清理
# ---------------------------------------------------------------------------

def test_cleanup_deletes_only_expired_regular_files_and_protects_db():
    with tempfile.TemporaryDirectory() as d:
        sub = os.path.join(d, "sub")
        os.makedirs(sub)
        old_png = _age_file(_write(os.path.join(d, "old.png"), b"12345"), T0, 10)
        new_png = _age_file(_write(os.path.join(d, "new.png"), b"new"), T0, 1)
        old_sub = _age_file(_write(os.path.join(sub, "old.txt"), b"abc"), T0, 9)
        db = _age_file(_write(os.path.join(d, "message.db"), b"db"), T0, 30)
        wal = _age_file(_write(os.path.join(d, "message.db-wal"), b"wal"), T0, 30)
        shm = _age_file(_write(os.path.join(d, "message.db-shm"), b"shm"), T0, 30)
        journal = _age_file(_write(os.path.join(d, "message.db-journal"), b"j"), T0, 30)
        watermark = _age_file(_write(os.path.join(d, "listener_watermark.json"), b"{}"), T0, 30)
        stamp = _age_file(_write(os.path.join(d, "sync.stamp"), b"s"), T0, 30)
        keep = _age_file(_write(os.path.join(d, "keep.png"), b"keep"), T0, 30)
        boundary = _age_file(_write(os.path.join(d, "boundary.png"), b"b"), T0, 7)

        stats = wx_ops.cleanup_old_files([d, d], max_age_days=7, now=T0,
                                         skip_names=["KEEP.PNG"])
        assert stats["scanned"] == 11
        assert stats["deleted"] == 2
        assert stats["freed_bytes"] == 5 + 3
        assert stats["errors"] == 0
        for gone in (old_png, old_sub):
            assert not os.path.exists(gone)
        for alive in (new_png, db, wal, shm, journal, watermark, stamp, keep, boundary):
            assert os.path.exists(alive), alive


def test_cleanup_disabled_age_and_dry_run():
    with tempfile.TemporaryDirectory() as d:
        old = _age_file(_write(os.path.join(d, "old.bin"), b"1234"), T0, 30)
        for days in (0, -1, None):
            stats = wx_ops.cleanup_old_files(d, max_age_days=days, now=T0)
            assert stats == {"scanned": 0, "deleted": 0, "freed_bytes": 0, "errors": 0}
            assert os.path.exists(old)

        stats = wx_ops.cleanup_old_files(Path(d), max_age_days=7, now=T0, dry_run=True)
        assert stats == {"scanned": 1, "deleted": 1, "freed_bytes": 4, "errors": 0}
        assert os.path.exists(old)


def test_cleanup_boundary_is_strict_and_future_files_safe():
    with tempfile.TemporaryDirectory() as d:
        exact = _write(os.path.join(d, "exact.bin"), b"exact")
        os.utime(exact, (T0 - 7 * 86400.0, T0 - 7 * 86400.0))
        future = _write(os.path.join(d, "future.bin"), b"future")
        os.utime(future, (T0 + 1000, T0 + 1000))
        stats = wx_ops.cleanup_old_files(d, max_age_days=7, now=T0)
        assert stats["deleted"] == 0
        assert os.path.exists(exact) and os.path.exists(future)


def test_cleanup_nonexistent_and_error_stats():
    assert wx_ops.cleanup_old_files(
        [os.path.join(tempfile.gettempdir(), "definitely-not-here-wx")], now=T0) == {
        "scanned": 0, "deleted": 0, "freed_bytes": 0, "errors": 0,
    }
    assert wx_ops.cleanup_old_files(None, now=T0) == {
        "scanned": 0, "deleted": 0, "freed_bytes": 0, "errors": 0,
    }

    with tempfile.TemporaryDirectory() as d:
        bad = _age_file(_write(os.path.join(d, "bad.bin"), b"bad"), T0, 30)
        good = _age_file(_write(os.path.join(d, "good.bin"), b"good"), T0, 30)
        real_remove = os.remove

        def flaky_remove(path):
            if os.path.abspath(path) == os.path.abspath(bad):
                raise OSError("locked")
            return real_remove(path)

        with mock.patch.object(wx_ops.os, "remove", side_effect=flaky_remove):
            stats = wx_ops.cleanup_old_files(d, max_age_days=7, now=T0)
        assert stats["deleted"] == 1 and stats["errors"] == 1
        assert os.path.exists(bad) and not os.path.exists(good)


# ---------------------------------------------------------------------------
# 打字停顿
# ---------------------------------------------------------------------------

def test_calc_typing_delay_formula_and_caps():
    assert wx_ops.calc_typing_delay("") == 0.0
    assert wx_ops.calc_typing_delay("   \n\t ") == 0.0
    assert wx_ops.calc_typing_delay(None) == 0.0
    assert abs(wx_ops.calc_typing_delay("a") - 0.54) < 1e-9
    assert abs(wx_ops.calc_typing_delay("a" * 10) - 0.9) < 1e-9
    assert wx_ops.calc_typing_delay("a" * 43) == 2.2
    assert wx_ops.calc_typing_delay("a" * 1000) == 2.2
    assert abs(wx_ops.calc_typing_delay("  你好  ") - (0.5 + 2 * 0.04)) < 1e-9


def test_calc_reply_pacing_delay_and_jitter():
    assert wx_ops.calc_reply_pacing_delay("") == 0.0
    assert wx_ops.calc_reply_pacing_delay("   ") == 0.0
    assert wx_ops.calc_reply_pacing_delay("a" * 10, jitter=0.0) == 2.0
    assert wx_ops.calc_reply_pacing_delay("a" * 10, jitter=0.25) == 2.5
    assert wx_ops.calc_reply_pacing_delay("a" * 10, jitter=-0.25) == 1.5
    assert wx_ops.calc_reply_pacing_delay("a" * 200, jitter=0.0) == 5.5


# ---------------------------------------------------------------------------
# HealthTracker
# ---------------------------------------------------------------------------

def test_health_record_sent_auto_reset_by_date():
    h = wx_ops.HealthTracker(now=T0)
    assert h.record_sent("群A", "uia", now=T0) == 1
    assert h.record_sent("群B", "sub", now=T0 + 10) == 2
    assert h.snapshot(now=T0 + 20)["sent_today"] == 2
    assert h.snapshot(now=T0 + 86400 + 20)["sent_today"] == 0
    assert h.record_sent("群C", "uia", now=T0 + 86400 + 30) == 1


def test_health_recent_blocks_ring_keeps_last_10():
    h = wx_ops.HealthTracker(now=T0)
    for i in range(15):
        h.record_block("群%d" % i, "原因%d" % i, now=T0 + i)
    snap = h.snapshot(now=T0 + 100)
    assert len(snap["recent_blocks"]) == 10
    assert snap["recent_blocks"][0]["chat"] == "群5"
    assert snap["recent_blocks"][-1]["chat"] == "群14"
    assert snap["recent_blocks"][-1]["reason"] == "原因14"


def test_health_uia_anomaly_threshold_and_cooldown():
    h = wx_ops.HealthTracker(now=T0)
    assert h.should_notify_anomaly(now=T0) is False
    h.set_uia_state(False, now=T0)
    assert h.uia_broken_since == T0
    assert h.should_notify_anomaly(now=T0 + 299) is False
    assert h.should_notify_anomaly(now=T0 + 300) is True
    assert h.last_notify_ts == T0 + 300
    assert h.should_notify_anomaly(now=T0 + 301) is False
    assert h.should_notify_anomaly(now=T0 + 1800) is False   # 还差 300 秒
    assert h.should_notify_anomaly(now=T0 + 2100) is True    # 冷却刚好满
    h.set_uia_state(True, now=T0 + 2200)
    assert h.uia_broken_since is None and h.uia_healthy is True
    assert h.should_notify_anomaly(now=T0 + 3000) is False


def test_health_wechat_offline_anomaly_and_recovery():
    h = wx_ops.HealthTracker(wechat_online=True, now=T0)
    h.set_wechat_online(False, now=T0)
    assert h.wechat_offline_since == T0
    assert h.should_notify_anomaly(now=T0 + 299) is False
    assert h.should_notify_anomaly(now=T0 + 300) is True
    h.set_wechat_online(True, now=T0 + 400)
    assert h.wechat_offline_since is None
    assert h.should_notify_anomaly(now=T0 + 5000) is False


def test_health_initial_offline_and_disabled_notifications():
    h = wx_ops.HealthTracker(wechat_online=False, uia_healthy=True, now=T0)
    assert h.should_notify_anomaly(enabled=False, now=T0 + 9999) is False
    assert h.last_notify_ts is None
    assert h.should_notify_anomaly(now=T0 + 100) is False
    assert h.should_notify_anomaly(now=T0 + 300) is True

    h2 = wx_ops.HealthTracker(now=T0)
    h2.set_uia_state(False, now=T0)
    assert h2.should_notify_anomaly(enabled=False, now=T0 + 9999) is False
    assert h2.should_notify_anomaly(broken_threshold_sec=10, now=T0 + 10) is True
    assert h2.should_notify_anomaly(broken_threshold_sec=10, notify_cooldown_sec=0,
                                    now=T0 + 11) is True


def test_health_popouts_cleanup_and_snapshot_json():
    h = wx_ops.HealthTracker(now=T0)
    assert h.set_popouts(["群A", " 群B ", "群A", ""]) == ["群A", "群B"]
    assert h.set_popouts("单窗口") == ["单窗口"]
    assert h.set_popouts(None) == []
    h.set_popouts(["独立窗"])
    ts = h.mark_cleanup({"deleted": 3, "freed_bytes": 100}, now=T0 + 5)
    assert ts == T0 + 5 and h.last_cleanup == T0 + 5
    assert h.set_last_cleanup(T0 + 6) == T0 + 6
    assert h.last_cleanup == T0 + 6
    snap = h.snapshot(now=T0 + 10)
    for key in ("wechat_online", "uia_healthy", "uia_broken_since", "popout_windows",
                "recent_blocks", "sent_today", "last_cleanup", "last_notify_ts"):
        assert key in snap
    assert snap["popout_windows"] == ["独立窗"]
    assert snap["last_cleanup"] == T0 + 6
    json.dumps(snap)  # 必须能直接序列化


def test_health_snapshot_includes_ages():
    h = wx_ops.HealthTracker(wechat_online=False, uia_healthy=False, now=T0)
    snap = h.snapshot(now=T0 + 42)
    assert snap["wechat_offline_since"] == T0
    assert snap["wechat_offline_sec"] == 42.0
    assert snap["uia_broken_since"] == T0
    assert snap["uia_broken_sec"] == 42.0


# ---------------------------------------------------------------------------
# Windows 通知（全部 mock，绝不起真实进程）
# ---------------------------------------------------------------------------

def test_notify_windows_empty_message_is_false():
    with mock.patch.object(wx_ops.subprocess, "Popen") as popen:
        assert wx_ops.notify_windows("标题", "") is False
        assert wx_ops.notify_windows("", "   ") is False
        assert popen.call_count == 0


def test_notify_windows_spawns_hidden_powershell_nonblocking():
    captured = {}

    class FakeProc:
        pass

    def fake_popen(args, **kwargs):
        captured["args"] = args
        captured["kwargs"] = kwargs
        return FakeProc()

    with mock.patch.object(wx_ops.os, "name", "nt"), \
            mock.patch.object(wx_ops.shutil, "which",
                              side_effect=lambda name: "C:\\Windows\\powershell.exe"
                              if "powershell" in name else None), \
            mock.patch.object(wx_ops.subprocess, "Popen", side_effect=fake_popen):
        assert wx_ops.notify_windows("微信桥异常", "UIA 连续 5 分钟不可用") is True

    args = captured["args"]
    assert args[0].endswith("powershell.exe")
    assert "-EncodedCommand" in args
    encoded = args[args.index("-EncodedCommand") + 1]
    script = base64.b64decode(encoded).decode("utf-16-le")
    assert "微信桥异常" in script and "UIA 连续 5 分钟不可用" in script
    assert "NotifyIcon" in script and "ShowBalloonTip" in script
    kw = captured["kwargs"]
    assert kw["creationflags"] == getattr(wx_ops.subprocess, "CREATE_NO_WINDOW", 0x08000000)
    assert kw["stdout"] == wx_ops.subprocess.DEVNULL
    assert kw["stderr"] == wx_ops.subprocess.DEVNULL
    # 不能等子进程，否则会阻塞主循环
    assert not hasattr(kw, "wait")


def test_notify_windows_handles_missing_powershell_and_exceptions():
    with mock.patch.object(wx_ops.os, "name", "nt"), \
            mock.patch.object(wx_ops.shutil, "which", return_value=None), \
            mock.patch.object(wx_ops.subprocess, "Popen") as popen:
        assert wx_ops.notify_windows("t", "m") is False
        assert popen.call_count == 0

    with mock.patch.object(wx_ops.os, "name", "nt"), \
            mock.patch.object(wx_ops.shutil, "which", return_value="powershell.exe"), \
            mock.patch.object(wx_ops.subprocess, "Popen", side_effect=OSError("no spawn")):
        assert wx_ops.notify_windows("t", "m") is False


# ---------------------------------------------------------------------------
# wx_window：安全导入 / 纯逻辑（不碰真实微信窗口、不移动真实鼠标）
# ---------------------------------------------------------------------------

def test_wx_window_imports_and_process_names():
    assert wx_window.__all__
    for name in ("enum_popout_windows", "find_main_window", "fix_window",
                 "snapshot_window", "restore_window", "sink_window",
                 "install_cursor_guard_click", "get_idle_ms",
                 "wait_for_user_idle", "send_via_popout_window"):
        assert callable(getattr(wx_window, name))
    assert wx_window.WECHAT_PROCESS_NAMES == ("weixin.exe", "wechat.exe")
    assert wx_window.is_wechat_process_name("Weixin.exe") is True
    assert wx_window.is_wechat_process_name("WeChat.exe") is True
    assert wx_window.is_wechat_process_name("wechat") is False
    assert wx_window.is_wechat_process_name("dsh.exe") is False
    assert wx_window.is_wechat_process_name(None) is False


def test_wx_window_parse_fixed_window():
    assert wx_window.parse_fixed_window(
        {"宽": 1200, "高": 800, "左": -2016, "上": 32}) == (-2016, 32, 1200, 800)
    assert wx_window.parse_fixed_window(
        {"宽": "800", "高": "600", "左": "10", "上": "20"}) == (10, 20, 800, 600)
    assert wx_window.parse_fixed_window({"宽": 0, "高": 800, "左": 0, "上": 0}) is None
    assert wx_window.parse_fixed_window({"宽": 800, "高": 600, "左": 0}) is None
    assert wx_window.parse_fixed_window(None) is None
    assert wx_window.parse_fixed_window("not-a-dict") is None


def test_wx_window_fixed_window_target_from_cfg():
    cfg = {"固定窗口": {"宽": 800, "高": 600, "左": 10, "上": 20}}
    assert wx_window.fixed_window_target(cfg) == (10, 20, 800, 600)
    # 字段坏了就返回 None，不抛异常（也不去动窗口）
    assert wx_window.fixed_window_target({"固定窗口": {"宽": "坏", "高": 600}}) is None
    assert wx_window.fixed_window_target({"固定窗口": {"宽": 0, "高": 0}}) is None


def test_wx_window_popout_display_names_dedup():
    windows = [
        {"title": "群A", "input_name": "输入框A"},
        {"title": " 群A ", "input_name": "重复"},
        {"title": "", "input_name": "群B"},
        {"title": "", "input_name": "", "automation_id": "ChatSingleWindow1"},
        {"title": "", "input_name": "", "hwnd": 77},
        None,
        "坏数据",
        {},
    ]
    assert wx_window.popout_display_names(windows) == [
        "群A", "群B", "ChatSingleWindow1", "hwnd:77"]
    assert wx_window.popout_display_names(None) == []


class _FakeUiaNode:
    def __init__(self, automation_id="", children=None):
        self.AutomationId = automation_id
        self._children = list(children or [])

    def GetChildren(self):
        return list(self._children)

    def Exists(self, *_a, **_k):
        return True


class _FakeUiaDirect(_FakeUiaNode):
    def __init__(self, edit):
        super().__init__()
        self._edit = edit

    def EditControl(self, AutomationId=None):
        return self._edit if AutomationId == "chat_input_field" else None


def test_wx_window_find_popout_input_direct_and_bfs():
    edit = _FakeUiaNode("chat_input_field")
    assert wx_window.find_popout_input(_FakeUiaDirect(edit)) is edit
    assert wx_window.find_popout_input(None) is None

    # 新版点分 AutomationId：直接 EditControl 找不到，靠 BFS 兜底
    deep = _FakeUiaNode("foo.chat_input_field.bar")
    root = _FakeUiaNode("", [_FakeUiaNode("misc"), _FakeUiaNode("wrap", [deep])])
    assert wx_window.find_popout_input(root) is deep


def test_wx_window_remember_restore_cursor_with_injected_api():
    class FakeApi:
        def __init__(self):
            self.pos = (11, 22)
            self.moved = []

        def GetCursorPos(self):
            return self.pos

        def SetCursorPos(self, x, y):
            self.moved.append((x, y))
            return True

    api = FakeApi()
    assert wx_window.remember_cursor(api=api) == (11, 22)
    assert wx_window.restore_cursor((33, 44), api=api) is True
    assert api.moved == [(33, 44)]
    assert wx_window.restore_cursor(None, api=api) is False

    class BrokenApi:
        def GetCursorPos(self):
            raise OSError("no desktop")

        def SetCursorPos(self, x, y):
            raise OSError("no desktop")

    assert wx_window.remember_cursor(api=BrokenApi()) is None
    assert wx_window.restore_cursor((1, 2), api=BrokenApi()) is False


def test_wx_window_cursor_guard_never_uses_uia_patterns_and_restores():
    calls = {}

    class FakeU:
        def _click_ctrl(self, ctrl, right=False):
            calls["ctrl"] = ctrl
            calls["right"] = right
            return "clicked"

    class FakeCtrl:
        # 如果补丁里真的调 Invoke/Select，这些方法会被打到并让测试失败
        def GetInvokePattern(self):
            raise AssertionError("绝不能调 InvokePattern")

        def GetSelectionItemPattern(self):
            raise AssertionError("绝不能调 Select")

        def Invoke(self):
            raise AssertionError("绝不能调 Invoke")

        def Select(self):
            raise AssertionError("绝不能调 Select")

    u = FakeU()
    ctrl = FakeCtrl()
    with mock.patch.object(wx_window, "remember_cursor", return_value=(7, 8)) as remember, \
            mock.patch.object(wx_window, "restore_cursor") as restore:
        assert wx_window.install_cursor_guard_click(u, log=lambda *a: None) is True
        assert u._click_ctrl(ctrl, right=True) == "clicked"
        assert calls["ctrl"] is ctrl and calls["right"] is True
        remember.assert_called_once_with()
        restore.assert_called_once_with((7, 8))
        # 重复挂载直接返回 False，不叠包装
        assert wx_window.install_cursor_guard_click(u) is False


def test_wx_window_wait_for_user_idle_avoids_then_stops():
    idle_values = iter([0, 0, 0, 2000])
    sleeps = []
    logs = []
    waited = wx_window.wait_for_user_idle(
        {"用户活跃避让": True},
        log=lambda *a: logs.append(a),
        idle_ms_fn=lambda: next(idle_values),
        sleep_fn=lambda sec: sleeps.append(sec),
    )
    assert waited == 1.5
    assert sleeps == [0.5, 0.5, 0.5]
    assert len(logs) == 1 and "避让" in str(logs[0])


def test_wx_window_wait_for_user_idle_disabled_and_max_wait():
    calls = []

    def _boom():
        calls.append(1)
        return 0

    assert wx_window.wait_for_user_idle(
        {"用户活跃避让": False}, idle_ms_fn=_boom,
        sleep_fn=lambda _s: calls.append("sleep")) == 0.0
    assert calls == []

    sleeps = []
    waited = wx_window.wait_for_user_idle(
        {"用户活跃避让": True},
        idle_ms_fn=lambda: 0,
        sleep_fn=lambda sec: sleeps.append(sec),
    )
    assert waited == 5.0
    assert len(sleeps) == 10


def test_wx_window_wait_for_user_idle_strict_idle_and_timeout():
    vals = iter([100, 500, 2100])
    sleeps = []
    waited, is_idle = wx_window.wait_for_user_idle_strict(
        {"用户活跃避让": True},
        idle_ms_fn=lambda: next(vals),
        sleep_fn=lambda s: sleeps.append(s),
        ime_fn=lambda: (False, ""),
        threshold_ms=2000,
        max_wait_sec=30.0,
    )
    assert is_idle is True and waited == 1.0 and len(sleeps) == 2

    sleeps2 = []
    waited2, is_idle2 = wx_window.wait_for_user_idle_strict(
        {"用户活跃避让": True},
        idle_ms_fn=lambda: 200,
        sleep_fn=lambda s: sleeps2.append(s),
        ime_fn=lambda: (False, ""),
        threshold_ms=2000,
        max_wait_sec=30.0,
    )
    assert is_idle2 is False and waited2 == 30.0 and len(sleeps2) == 60


def test_wx_window_send_via_popout_background_post_enter_zero_focus():
    import types

    class FakeVP:
        def __init__(self):
            self.Value = ""

        def SetValue(self, v):
            self.Value = v

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self):
            self.pattern = FakeVP()
            self.keys = []

        def GetValuePattern(self):
            return self.pattern

        def SendKeys(self, keys, waitTime=0.05):
            self.keys.append(keys)

        def Exists(self, *_a, **_k):
            return True

    class FakeRoot:
        ClassName = "mmui::ChatSingleWindow"
        AutomationId = "ChatSingleWindow-1"
        Name = "示例测试群"

        def __init__(self, edit):
            self._edit = edit

        def EditControl(self, AutomationId=None):
            return self._edit if AutomationId == "chat_input_field" else None

        def GetChildren(self):
            return []

    edit = FakeEdit()
    root = FakeRoot(edit)
    bg_calls = []

    def fake_post_enter(hwnd, ed):
        bg_calls.append(hwnd)
        ed.pattern.Value = ""
        return True

    fake_auto = types.SimpleNamespace(ControlFromHandle=lambda _h: root)
    fake_win32con = types.SimpleNamespace(SW_SHOWNOACTIVATE=4)
    fake_win32gui = types.SimpleNamespace(
        IsWindow=lambda _h: True,
        IsIconic=lambda _h: False,
        IsWindowVisible=lambda _h: True,
        GetWindowText=lambda _h: "示例测试群",
        ShowWindow=lambda *_a: None,
    )
    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
    }), mock.patch.object(wx_window, "sink_window", lambda *_a, **_k: None):
        res = wx_window.send_via_popout_window(
            {"hwnd": 777, "title": "示例测试群", "class_name": "mmui::ChatSingleWindow"},
            "纯后台零抢焦点测试", [], "示例测试群", "",
            wait_text_landed=lambda _seg, _t: True,
            sleep=lambda _s: None,
            post_enter_fn=fake_post_enter,
            ime_active_fn=lambda: (False, ""),
            idle_ms_fn=lambda: 5000,
            foreground_fn=lambda _h: False,
            draft_fn=lambda _e: False,
        )
    assert res["ok"] is True
    assert bg_calls == [777]
    assert edit.keys == []

    edit2 = FakeEdit()
    root2 = FakeRoot(edit2)
    fake_auto2 = types.SimpleNamespace(ControlFromHandle=lambda _h: root2)
    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto2,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
    }):
        res_no_focus = wx_window.send_via_popout_window(
            {"hwnd": 777, "title": "示例测试群", "class_name": "mmui::ChatSingleWindow"},
            "后台未吃下时绝不抢焦点", [], "示例测试群", "",
            wait_text_landed=lambda _seg, _t: False,
            sleep=lambda _s: None,
            post_enter_fn=lambda _h, _e: False,
            allow_focus_fallback=False,
            ime_active_fn=lambda: (False, ""),
            idle_ms_fn=lambda: 5000,
            foreground_fn=lambda _h: False,
            draft_fn=lambda _e: False,
        )
    assert res_no_focus["ok"] is False
    assert res_no_focus["need_focus"] is True
    assert edit2.keys == []
    assert edit2.pattern.Value == ""

    res_img = wx_window.send_via_popout_window(
        {"hwnd": 777, "title": "示例测试群", "class_name": "mmui::ChatSingleWindow"},
        "", ["a.png"], "示例测试群", "",
        allow_focus_fallback=False,
    )
    assert res_img["ok"] is False and res_img["need_focus"] is True


def test_wx_window_get_idle_ms_returns_non_negative_int():
    value = wx_window.get_idle_ms()
    assert isinstance(value, int)
    assert value >= 0


def test_wx_window_send_via_popout_handles_empty_hwnd_safely():
    # hwnd 为空时在碰任何窗口/UIA 之前就返回；不发送、不移动鼠标
    result = wx_window.send_via_popout_window(
        {}, "你好", [], "测试群", "", log=lambda *a: None)
    assert result.get("ok") is False
    assert isinstance(result.get("说"), str) and result["说"]


def test_wx_window_send_via_popout_valuepattern_and_hooks():
    class FakeValuePattern:
        def __init__(self):
            self.Value = ""

        def SetValue(self, value):
            self.Value = value

    class FakeEdit:
        Name = "测试群"

        def __init__(self):
            self.pattern = FakeValuePattern()
            self.keys = []

        def GetValuePattern(self):
            return self.pattern

        def SendKeys(self, keys, waitTime=0.05):
            self.keys.append(keys)

        def Exists(self, *_a, **_k):
            return True

    class FakeRoot:
        ClassName = "mmui::ChatSingleWindow"
        AutomationId = "ChatSingleWindow-1"
        Name = "测试群"

        def __init__(self, edit):
            self.edit = edit

        def EditControl(self, AutomationId=None):
            return self.edit if AutomationId == "chat_input_field" else None

        def GetChildren(self):
            return []

    class FakeAuto:
        def __init__(self, root):
            self.root = root

        def ControlFromHandle(self, hwnd):
            return self.root

    class FakeWin32Gui:
        @staticmethod
        def IsWindow(hwnd):
            return True

        @staticmethod
        def IsIconic(hwnd):
            return False

        @staticmethod
        def IsWindowVisible(hwnd):
            return True

        @staticmethod
        def ShowWindow(hwnd, cmd):
            raise AssertionError("窗口已经可见，不该再 ShowWindow")

        @staticmethod
        def GetWindowText(hwnd):
            return "测试群"

    class FakeWin32Con:
        SW_SHOWNOACTIVATE = 4

    class FakeUser32:
        def GetForegroundWindow(self):
            return 0

        def IsWindow(self, hwnd):
            return False

        def SetForegroundWindow(self, hwnd):
            raise AssertionError("测试不该抢前台")

    class FakeWindll:
        user32 = FakeUser32()

    class FakeCtypes:
        windll = FakeWindll()

    edit = FakeEdit()
    sent = []
    fake_modules = {
        "uiautomation": FakeAuto(FakeRoot(edit)),
        "win32con": FakeWin32Con,
        "win32gui": FakeWin32Gui,
        "ctypes": FakeCtypes,
    }
    with mock.patch.dict(sys.modules, fake_modules):
        result = wx_window.send_via_popout_window(
            {"hwnd": 123}, "第一段\n第二段", [], "测试群", "",
            log=lambda *a: None,
            cfg={"副屏常驻": False},
            split_text=lambda _text: ["第一段", "第二段"],
            wait_text_landed=lambda seg, timeout: True,
            already_sent=lambda seg, within=60: False,
            segment_sent=lambda seg: False,
            mark_sent=lambda seg: None,
            on_text_sent=lambda seg: sent.append(seg),
            sleep=lambda _sec: None,
            # 这些纯逻辑用例不测真实系统键鼠 idle；不注入会被主人刚敲过的键干扰成偶发 defer。
            idle_ms_fn=lambda: 10000,
            ime_active_fn=lambda: (False, ""),
            draft_fn=lambda _e: False,
        )
    assert result["ok"] is True
    assert result["文字已发"] == 2
    assert sent == ["第一段", "第二段"]
    assert edit.keys.count("{Enter}") == 2


def test_clean_card_url_mp_and_bili():
    assert wx_media.clean_card_url(
        "http://mp.weixin.qq.com/s/AbCdEf123?chksm=111&scene=126&mpshare=1"
    ) == "https://mp.weixin.qq.com/s/AbCdEf123"
    assert wx_media.clean_card_url(
        "http://mp.weixin.qq.com/s?__biz=MzA==&mid=123&idx=1&sn=abc&chksm=999&scene=1"
    ) == "https://mp.weixin.qq.com/s?__biz=MzA==&mid=123&idx=1&sn=abc&chksm=999"
    assert wx_media.clean_card_url(
        "https://b23.tv/wY9NCzx?share_source=COPY&timestamp=123"
    ) == "https://b23.tv/wY9NCzx"
    assert wx_media.clean_card_url(
        "https://www.bilibili.com/video/BV1ds11zQEJo?spm_id_from=333&p=1"
    ) == "https://www.bilibili.com/video/BV1ds11zQEJo"
    assert wx_media.clean_card_url("javascript:alert(1)") == ""
    assert wx_media.clean_card_url("") == ""


def test_format_card_content_appends_url_for_link_and_miniprogram():
    card = wx_media.parse_appmsg_xml(
        "<msg><appmsg><type>5</type><title>麦当劳新品</title><des>脆鸡柳</des>"
        "<url>http://mp.weixin.qq.com/s/XYZ123?scene=126</url>"
        "<sourcedisplayname>麦当劳</sourcedisplayname></appmsg></msg>"
    )
    out = wx_media.format_card_content(card)
    assert "[链接卡片] 麦当劳新品｜脆鸡柳（麦当劳）" in out
    assert "链接：https://mp.weixin.qq.com/s/XYZ123" in out

    # 文件卡片不强行附带空链接
    fcard = {"kind": "file", "summary": "[文件] 报表.pdf", "title": "报表.pdf"}
    assert wx_media.format_card_content(fcard) == "[文件] 报表.pdf"


def test_parse_appmsg_finder_feed_extracts_author_desc_duration_cover():
    xml = (
        "<msg><appmsg><type>51</type><title>某博主 的视频</title>"
        "<finderFeed><nickname>老同学楠哥</nickname>"
        "<desc>今天带大家看看手工做一把吉他全过程！</desc>"
        "<mediaList><media><videoPlayDuration>83</videoPlayDuration>"
        "<coverUrl>https://finder.video.qq.com/251/cover.jpg?a=1&amp;b=2</coverUrl>"
        "</media></mediaList></finderFeed></appmsg></msg>"
    )
    card = wx_media.parse_appmsg_xml(xml)
    assert card is not None
    assert card["kind"] == "finder"
    assert card["author"] == "老同学楠哥"
    assert "手工做一把吉他" in card["desc"]
    assert card["duration_sec"] == 83
    assert card["cover_url"] == "https://finder.video.qq.com/251/cover.jpg?a=1&b=2"
    assert "[视频号] 老同学楠哥：今天带大家看看手工做一把吉他全过程！（时长 1分23秒）" == card["summary"]


def test_download_media_thumb_whitelist_and_magic():
    class FakeResp:
        def __init__(self, data):
            self._data = data
        def read(self, n=-1):
            return self._data if n < 0 else self._data[:n]
        def __enter__(self):
            return self
        def __exit__(self, *a):
            return False

    with tempfile.TemporaryDirectory() as d:
        # 非微信/腾讯 CDN 一律拒（防 SSRF）
        assert wx_media.download_media_thumb("http://127.0.0.1/a.jpg", d) is None
        assert wx_media.download_media_thumb("https://evil.example.com/a.jpg", d) is None
        # 合法 CDN 但不是图片内容 → None
        assert wx_media.download_media_thumb(
            "https://shp.qpic.cn/test/1.jpg", d,
            opener=lambda req, timeout=8: FakeResp(b"<html>not image</html>"),
        ) is None
        # 合法 CDN + JPEG 魔数 → 落盘成功
        jpg = b"\xff\xd8\xff\xe0" + b"\x00" * 32
        out = wx_media.download_media_thumb(
            "https://finder.video.qq.com/251/cover.jpg", d,
            opener=lambda req, timeout=8: FakeResp(jpg),
        )
        assert out and out.endswith(".jpg") and os.path.isfile(out)


def test_parse_video_meta_extracts_playlength_and_md5():
    xml = '<msg><videomsg length="2456789" playlength="18" md5="ab1191b8c30652914add2234026165e5"/></msg>'
    m = wx_media.parse_video_meta(xml)
    assert m["duration_sec"] == 18
    assert m["size_bytes"] == 2456789
    assert m["md5"] == "ab1191b8c30652914add2234026165e5"
    assert m["fallback_text"] == "[视频 18秒]"
    assert wx_media.parse_video_meta("")["fallback_text"] == "[视频]"


def test_probe_video_duration_and_contact_sheet_mock():
    with tempfile.TemporaryDirectory() as d:
        vp = _write(os.path.join(d, "a.mp4"), b"fake-mp4")
        out_png = os.path.join(d, "sheet.png")

        class FakeProc:
            def __init__(self, rc=0, stderr=b""):
                self.returncode = rc
                self.stderr = stderr

        seen_cmds = []
        def fake_runner(cmd, **kw):
            seen_cmds.append(cmd)
            if "-vf" not in cmd:
                return FakeProc(1, b"  Duration: 00:00:16.50, start: 0.000000")
            # 模拟 ffmpeg 写出有效拼图
            _write(out_png, b"\x89PNG\r\n\x1a\n" + b"0" * 600)
            return FakeProc(0, b"")

        dur = wx_media.probe_video_duration(vp, runner=fake_runner)
        assert abs(dur - 16.5) < 0.01
        sheet = wx_media.extract_video_contact_sheet(vp, out_png, duration_sec=dur, runner=fake_runner)
        assert sheet == out_png
        assert any("tile=3x2" in " ".join(c) for c in seen_cmds)


def test_transcribe_local_video_audio_and_analyze_flow():
    with tempfile.TemporaryDirectory() as d:
        vp = _write(os.path.join(d, "v.mp4"), b"fake-mp4")
        fake_py = _write(os.path.join(d, "py.exe"), b"x")
        fake_sc = _write(os.path.join(d, "asr.py"), b"x")
        fake_md = os.path.join(d, "model")
        os.makedirs(fake_md)

        class FakeProc:
            def __init__(self, rc=0, stderr=b""):
                self.returncode = rc
                self.stderr = stderr

        def fake_runner(cmd, **kw):
            if "-vn" in cmd:
                _write(cmd[-1], b"RIFF" + b"0" * 2048)
                return FakeProc(0)
            if "--json" in cmd:
                jpath = cmd[cmd.index("--json") + 1]
                _write(jpath, json.dumps({"lines": [{"text": "你好呀"}, {"text": "这是测试视频"}]}).encode("utf-8"))
                return FakeProc(0)
            if "-vf" in cmd:
                _write(cmd[-1], b"\x89PNG\r\n\x1a\n" + b"1" * 700)
                return FakeProc(0)
            return FakeProc(1, b"Duration: 00:00:08.00")

        res = wx_media.analyze_local_video(
            vp, d,
            ffmpeg_bin="ffmpeg",
            asr_python=fake_py,
            asr_model=fake_md,
            asr_script=fake_sc,
            runner=fake_runner,
        )
        assert res["ok"] is True
        assert res["sheet_path"] and os.path.isfile(res["sheet_path"])
        assert res["transcript"] == "你好呀 这是测试视频"
        # 超大文件守门测试
        big = wx_media.analyze_local_video(vp, d, max_file_bytes=2, runner=fake_runner)
        assert big["ok"] is False


# ---------------------------------------------------------------------------
# runner
# ---------------------------------------------------------------------------

def test_is_video_file_card():
    assert wx_media.is_video_file_card({"kind": "file", "title": "a.MP4"}) is True
    assert wx_media.is_video_file_card({"kind": "file", "file_ext": "mkv", "title": "x"}) is True
    assert wx_media.is_video_file_card({"kind": "file", "title": "报告.pdf"}) is False
    assert wx_media.is_video_file_card({"kind": "link", "title": "a.mp4"}) is False
    assert wx_media.is_video_file_card(None) is False


def test_transcribe_voice_local_endpoint():
    with tempfile.TemporaryDirectory() as d:
        p = _write(os.path.join(d, "v.silk"), b"abc")
        cfg = {"语音转文字": True, "语音接口": "local"}
        got = wx_media.transcribe_voice(p, cfg, local_fn=lambda path: ("你好", "ok"))
        assert got == ("你好", "ok")
        cfg2 = {"语音转文字": True, "语音接口": " 本机 "}
        got2 = wx_media.transcribe_voice(p, cfg2, local_fn=lambda path: (None, "无结果"))
        assert got2 == (None, "无结果")

        def boom(path):
            raise RuntimeError("炸了")

        t, why = wx_media.transcribe_voice(p, cfg, local_fn=boom)
        assert t is None and "本机听写异常" in why
        # 本地听写函数不存在的音频
        assert wx_media.transcribe_local_voice(os.path.join(d, "nope.wav")) == (None, "音频文件不存在")


def _make_fake_asr_env(d):
    fake_py = _write(os.path.join(d, "py.exe"), b"x")
    fake_sc = _write(os.path.join(d, "asr.py"), b"x")
    fake_md = os.path.join(d, "model")
    os.makedirs(fake_md, exist_ok=True)
    return fake_py, fake_md, fake_sc


class _VoiceFakeProc:
    def __init__(self, rc=0, stderr=b""):
        self.returncode = rc
        self.stderr = stderr


def test_transcribe_local_audio_silk_missing_pilk_never_calls_ffmpeg():
    with tempfile.TemporaryDirectory() as d:
        fake_py, fake_md, fake_sc = _make_fake_asr_env(d)
        calls = []

        def runner(cmd, **kw):
            calls.append(cmd)
            raise AssertionError("SILK 缺 pilk 时不得启动任何子进程: %r" % (cmd,))

        for name in ("voice.silk", "voice_without_ext.bin"):
            p = _write(os.path.join(d, name), b"\x02#!SILK_V3" + b"\x00" * 64)
            with mock.patch.dict(sys.modules, {"pilk": None}):
                text, note = wx_media.transcribe_local_video_audio(
                    p, d, ffmpeg_bin="ffmpeg",
                    asr_python=fake_py, asr_model=fake_md, asr_script=fake_sc,
                    runner=runner,
                )
            assert text == ""
            assert note == "SILK 未解码为 WAV（缺少 pilk 或解码失败）"
            assert os.path.isfile(p), "SILK 原文件不得被删除"
        assert calls == []


def test_transcribe_local_audio_standard_wav_bypasses_ffmpeg_and_keeps_source():
    import wave as _wave

    with tempfile.TemporaryDirectory() as d:
        fake_py, fake_md, fake_sc = _make_fake_asr_env(d)
        wp = os.path.join(d, "voice_16k.wav")
        with _wave.open(wp, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16000)
            wf.writeframes(b"\x01\x00" * 1600)
        calls = []

        def runner(cmd, **kw):
            calls.append(cmd)
            assert "--json" in cmd, "标准 16k WAV 应只调 asr.py，不应调 ffmpeg: %r" % (cmd,)
            assert cmd[cmd.index("--in") + 1] == wp
            jpath = cmd[cmd.index("--json") + 1]
            _write(jpath, json.dumps({"lines": [{"text": "标准音频"}]}).encode("utf-8"))
            return _VoiceFakeProc(0)

        text, note = wx_media.transcribe_local_video_audio(
            wp, d, ffmpeg_bin="ffmpeg",
            asr_python=fake_py, asr_model=fake_md, asr_script=fake_sc,
            runner=runner,
        )
        assert text == "标准音频" and note == ""
        assert len(calls) == 1 and "--json" in calls[0]
        assert os.path.isfile(wp), "旁路时绝不能删除外部传入的原始 WAV"
        assert not any(n.startswith("vid_") for n in os.listdir(d)), "临时 wav/json 应清理干净"
        assert os.path.isfile(fake_py) and os.path.isfile(fake_sc)

        # 非 16k 的 WAV 不得走旁路，仍应交给 ffmpeg 重采样。
        wp24 = os.path.join(d, "voice_24k.wav")
        with _wave.open(wp24, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(24000)
            wf.writeframes(b"\x01\x00" * 2400)
        calls24 = []

        def runner24(cmd, **kw):
            calls24.append(cmd)
            return _VoiceFakeProc(1, b"resample-failed")

        text24, note24 = wx_media.transcribe_local_video_audio(
            wp24, d, ffmpeg_bin="ffmpeg",
            asr_python=fake_py, asr_model=fake_md, asr_script=fake_sc,
            runner=runner24,
        )
        assert text24 == "" and "无音轨或音频为空" in note24
        assert calls24 and "-vn" in calls24[0] and "--json" not in calls24[0]
        assert os.path.isfile(wp24)


def test_transcribe_local_audio_exposes_truncated_stderr():
    with tempfile.TemporaryDirectory() as d:
        fake_py, fake_md, fake_sc = _make_fake_asr_env(d)
        vp = _write(os.path.join(d, "v.mp4"), b"fake-mp4")
        long_err = ("解码失败 " + "x" * 400).encode("utf-8")
        calls = []

        def runner_ffmpeg_fail(cmd, **kw):
            calls.append(cmd)
            assert "-vn" in cmd, "ffmpeg 失败后不应继续调用 asr.py"
            return _VoiceFakeProc(1, long_err)

        text, note = wx_media.transcribe_local_video_audio(
            vp, d, ffmpeg_bin="ffmpeg",
            asr_python=fake_py, asr_model=fake_md, asr_script=fake_sc,
            runner=runner_ffmpeg_fail,
        )
        assert text == ""
        assert note.startswith("无音轨或音频为空: ")
        assert "解码失败" in note
        assert len(note) <= len("无音轨或音频为空: ") + 160
        assert len(calls) == 1
        assert os.path.isfile(vp)

        def runner_asr_fail(cmd, **kw):
            if "-vn" in cmd:
                _write(cmd[-1], b"RIFF" + b"0" * 2048)
                return _VoiceFakeProc(0)
            if "--json" in cmd:
                return _VoiceFakeProc(2, ("听写脚本炸了: " + "y" * 400).encode("utf-8"))
            return _VoiceFakeProc(1)

        text2, note2 = wx_media.transcribe_local_video_audio(
            vp, d, ffmpeg_bin="ffmpeg",
            asr_python=fake_py, asr_model=fake_md, asr_script=fake_sc,
            runner=runner_asr_fail,
        )
        assert text2 == ""
        assert note2.startswith("本机听写未返回结果: ")
        assert "听写脚本炸了" in note2
        assert len(note2) <= len("本机听写未返回结果: ") + 160


def test_transcribe_local_voice_default_timeout_60s():
    import inspect

    assert inspect.signature(wx_media.transcribe_local_voice).parameters["timeout"].default == 60.0


def test_default_asr_paths_are_portable():
    # 发布版不能写死某台机器的用户目录
    src = Path(wx_media.__file__).read_text(encoding="utf-8")
    assert 'r"C:\\Users\\' not in src
    assert "_resolve_default_asr_paths()" in src


def test_is_fullscreen_rect():
    mon = (0, 0, 2560, 1440)
    assert wx_window.is_fullscreen_rect((0, 0, 2560, 1440), mon, "game.exe") is True
    assert wx_window.is_fullscreen_rect((-3, -3, 2563, 1443), mon, "game.exe") is True
    assert wx_window.is_fullscreen_rect((0, 0, 2560, 1400), mon, "chrome.exe") is False
    assert wx_window.is_fullscreen_rect((0, 0, 2560, 1440), mon, "explorer.exe") is False
    assert wx_window.is_fullscreen_rect((0, 0, 2560, 1440), mon, "Weixin.exe") is False
    assert wx_window.is_fullscreen_rect((0, 0, 2560, 1440), mon, "", "WorkerW") is False
    assert wx_window.is_fullscreen_rect((-2560, 0, 0, 1440), (-2560, 0, 0, 1440), "game.exe") is True
    assert wx_window.is_fullscreen_rect("坏", mon) is False
    assert wx_window.is_fullscreen_rect((0, 0, 1, 1), (0, 0, 0, 0)) is False


# ---------------------------------------------------------------------------
# IME 防打断门禁 / 写入门禁 / 延后退避
# ---------------------------------------------------------------------------

def test_wx_window_is_ime_candidate_window_common_imes():
    # 微软拼音（TextInputHost / ChsIME）只在小型悬浮窗类名 + 合理尺寸时命中
    assert wx_window.is_ime_candidate_window(
        "Windows.UI.Core.CoreWindow", "TextInputHost.exe", (100, 100, 520, 260)) is True
    assert wx_window.is_ime_candidate_window(
        "Microsoft.UI.Content.DesktopChildSiteBridge", "TextInputHost.exe",
        (300, 200, 900, 520)) is True
    assert wx_window.is_ime_candidate_window(
        "ApplicationFrameWindow", "ChsIME.exe", (50, 50, 450, 300)) is True
    # 搜狗 / 微信输入法 / QQ 拼音 / 小狼毫
    assert wx_window.is_ime_candidate_window(
        "SoPY_Comp", "SogouPY.exe", (10, 10, 300, 200)) is True
    assert wx_window.is_ime_candidate_window(
        "Sogou_Candidate", "SogouInput.exe", (10, 10, 300, 200)) is True
    assert wx_window.is_ime_candidate_window(
        "WeTypeCandidate", "WeType.exe", (10, 10, 260, 180)) is True
    assert wx_window.is_ime_candidate_window(
        "QQPYCandidate", "QQPY.exe", (10, 10, 260, 180)) is True
    assert wx_window.is_ime_candidate_window(
        "WeaselPanel", "WeaselServer.exe", (10, 10, 260, 180)) is True
    # 专属类名即使没给 rect 也能认；系统宿主没 rect 则保守不认
    assert wx_window.is_ime_candidate_window("SoPY_Comp", "SogouPY.exe", None) is True
    assert wx_window.is_ime_candidate_window(
        "Windows.UI.Core.CoreWindow", "TextInputHost.exe", None) is False


def test_wx_window_is_ime_candidate_window_no_false_positives():
    # 全屏 / 普通大窗口 / 隐藏窗口 / 普通应用进程都不算
    assert wx_window.is_ime_candidate_window(
        "Windows.UI.Core.CoreWindow", "TextInputHost.exe", (0, 0, 2560, 1440)) is False
    assert wx_window.is_ime_candidate_window(
        "SoPY_Comp", "SogouPY.exe", (0, 0, 1920, 1080)) is False
    assert wx_window.is_ime_candidate_window(
        "Windows.UI.Core.CoreWindow", "TextInputHost.exe", (100, 100, 520, 260),
        visible=False) is False
    assert wx_window.is_ime_candidate_window(
        "Chrome_WidgetWin_1", "chrome.exe", (0, 0, 1600, 900)) is False
    assert wx_window.is_ime_candidate_window(
        "ApplicationFrameWindow", "ApplicationFrameHost.exe", (0, 0, 800, 600)) is False
    assert wx_window.is_ime_candidate_window(
        "IME", "powershell.exe", (10, 10, 200, 40)) is False
    assert wx_window.is_ime_candidate_window(
        "Windows.UI.Core.CoreWindow", "TextInputHost.exe", (10, 10, 10, 10)) is False
    # Win11 cloak / 屏外 / 搜狗浏览器进程
    assert wx_window.is_ime_candidate_window(
        "Windows.UI.Core.CoreWindow", "TextInputHost.exe", (100, 100, 520, 260),
        cloaked=True) is False
    assert wx_window.is_ime_candidate_window(
        "Windows.UI.Core.CoreWindow", "TextInputHost.exe",
        (-32000, -32000, -31600, -31700)) is False
    assert wx_window.is_ime_candidate_window(
        "SogouExplorerMainWnd", "sogouexplorer.exe", (10, 10, 300, 200)) is False
    # 输入法常驻状态栏不是候选窗，不能永久误判
    assert wx_window.is_ime_candidate_window(
        "Sogou_Status", "SogouPY.exe", (0, 0, 200, 30)) is False
    assert wx_window.is_ime_candidate_window(
        "WeTypeStatus", "WeType.exe", (0, 0, 200, 30)) is False
    assert wx_window.is_ime_candidate_window("", "", None) is False


def test_wx_window_should_defer_fastpath():
    # 非微信前台动鼠标 2 秒：放行；连续猛打字 1 秒：暂缓
    assert wx_window.should_defer_fastpath(False, 2000, False) == (False, "")
    active, why = wx_window.should_defer_fastpath(False, 1000, False)
    assert active is True and "猛打字" in why
    # 输入法活跃：无论 idle 多大都让路
    assert wx_window.should_defer_fastpath(True, 99999, False)[0] is True
    # 前台是微信：3 秒仍暂缓，超过 4 秒放行
    assert wx_window.should_defer_fastpath(False, 3000, True)[0] is True
    assert wx_window.should_defer_fastpath(False, 4500, True)[0] is False
    # 自定义阈值与非法 idle
    assert wx_window.should_defer_fastpath(
        False, 1499, False, fast_idle_ms=1500)[0] is True
    assert wx_window.should_defer_fastpath(False, "坏", False) == (False, "")


def test_wx_window_should_defer_fastpath_self_send_grace():
    # 桥自己刚发完 1s，微信前台 idle=1s：这是自身重置的 idle，不误判成主人打字
    assert wx_window.should_defer_fastpath(
        False, 1000, True, since_self_send_ms=1000) == (False, "")
    # 输入法活跃时宽限绝不生效
    active, why = wx_window.should_defer_fastpath(
        True, 1000, True, since_self_send_ms=1000)
    assert active is True and "输入法" in why
    # 超过 2500ms 宽限窗口，恢复「微信前台打字」保护
    assert wx_window.should_defer_fastpath(
        False, 1000, True, since_self_send_ms=3000)[0] is True
    # 目标子窗有真草稿：不给宽限
    assert wx_window.should_defer_fastpath(
        False, 1000, True, since_self_send_ms=1000,
        draft_active=True)[0] is True
    # 前台不是微信、主人在别的窗口持续猛打字：宽限不适用，仍然保护
    assert wx_window.should_defer_fastpath(
        False, 500, False, since_self_send_ms=1000)[0] is True


def test_wx_window_has_typing_activity():
    assert wx_window.has_typing_activity(99999, True) == (True, "输入法正在组合/选词")
    active, why = wx_window.has_typing_activity(3999, False, threshold_ms=4000)
    assert active is True and "idle" in why
    assert wx_window.has_typing_activity(4000, False, threshold_ms=4000) == (False, "")
    assert wx_window.has_typing_activity(99999, False) == (False, "")
    assert wx_window.has_typing_activity("坏", False) == (False, "")


def test_read_current_chat_title_prefers_header_over_input_placeholder():
    import types

    import wechat_bridge as wb

    class FakeLabel:
        Name = "示例群A"
        AutomationId = (
            "top_content_h_view.top_spacing_v_view.top_left_info_v_view."
            "big_title_line_h_view.current_chat_name_label")
        ClassName = "TextControl"

        def Exists(self, *_a):
            return True

    class FakeInfo:
        Name = ""
        AutomationId = ""
        ClassName = "mmui::ChatInfoView"

        def Exists(self, *_a):
            return True

        def TextControl(self, AutomationId=None):
            return FakeLabel() if AutomationId else None

        def GetChildren(self):
            return [FakeLabel()]

    class FakeRoot:
        def GroupControl(self, ClassName=None):
            return FakeInfo() if ClassName == "mmui::ChatInfoView" else None

    class FakeEngine:
        _win = FakeRoot()

        def current_chat(self):
            return "输入"

        def _chat_input(self):
            return types.SimpleNamespace(
                Name="输入", AutomationId="chat_input_field")

    title, diag = wb._读当前会话标题(FakeEngine())
    assert title == "示例群A"
    assert diag["source"] == "mmui::ChatInfoView"
    assert "current_chat_name_label" in diag["automation_id"]

    class EmptyRoot:
        def GroupControl(self, ClassName=None):
            return None

    class EmptyEngine:
        _win = EmptyRoot()

        def current_chat(self):
            return "输入"

        def _chat_input(self):
            return types.SimpleNamespace(
                Name="输入", AutomationId="chat_input_field")

    title2, diag2 = wb._读当前会话标题(EmptyEngine())
    assert title2 == "" and diag2["source"] == "none"


def test_read_current_chat_title_trusted_header_allows_placeholder_name():
    import types

    import wechat_bridge as wb

    class FakeLabel:
        Name = "输入"
        AutomationId = (
            "top_content_h_view.top_spacing_v_view.top_left_info_v_view."
            "big_title_line_h_view.current_chat_name_label")
        ClassName = "TextControl"

        def Exists(self, *_a):
            return True

    class FakeInfo:
        Name = ""
        AutomationId = ""
        ClassName = "mmui::ChatInfoView"

        def Exists(self, *_a):
            return True

        def TextControl(self, AutomationId=None):
            return FakeLabel() if AutomationId else None

        def GetChildren(self):
            return [FakeLabel()]

    class FakeRoot:
        def GroupControl(self, ClassName=None):
            return FakeInfo() if ClassName == "mmui::ChatInfoView" else None

    class FakeEngine:
        _win = FakeRoot()

        def current_chat(self):
            return ""

        def _chat_input(self):
            return types.SimpleNamespace(
                Name="输入", AutomationId="chat_input_field")

    title, diag = wb._读当前会话标题(FakeEngine())
    # 可信聊天头部控件里的「输入」是真实会话名，不能再被占位词过滤
    assert title == "输入"
    assert diag["source"] == "mmui::ChatInfoView"


def test_wx_window_wait_for_user_idle_strict_ime_blocks_even_when_idle():
    sleeps = []
    waited, is_idle = wx_window.wait_for_user_idle_strict(
        {"用户活跃避让": True},
        idle_ms_fn=lambda: 99999,
        sleep_fn=lambda s: sleeps.append(s),
        ime_fn=lambda: (True, "输入法组合"),
        threshold_ms=4000,
        max_wait_sec=1.0,
    )
    assert is_idle is False and waited == 1.0 and len(sleeps) == 2

    seq = iter([True, True, False])
    sleeps2 = []
    waited2, is_idle2 = wx_window.wait_for_user_idle_strict(
        {"用户活跃避让": True},
        idle_ms_fn=lambda: 99999,
        sleep_fn=lambda s: sleeps2.append(s),
        ime_fn=lambda: (next(seq), "输入法组合"),
        threshold_ms=4000,
        max_wait_sec=30.0,
    )
    assert is_idle2 is True and waited2 == 1.0 and len(sleeps2) == 2


def test_wx_window_foreground_is_popout_and_draft():
    assert wx_window.foreground_is_popout(7, foreground=7) is True
    assert wx_window.foreground_is_popout(7, foreground=8) is False
    assert wx_window.foreground_is_popout(0, foreground=0) is False

    class FakeVP:
        def __init__(self, value):
            self.Value = value

    class FakeEdit:
        def __init__(self, value):
            self.value = value

        def GetValuePattern(self):
            return FakeVP(self.value)

    assert wx_window.popout_has_draft(FakeEdit("")) is False
    assert wx_window.popout_has_draft(FakeEdit("   ")) is False
    assert wx_window.popout_has_draft(FakeEdit("\u200b\u200c\ufeff")) is False
    assert wx_window.popout_has_draft(FakeEdit("输入消息")) is False
    assert wx_window.popout_has_draft(FakeEdit("在吗")) is True

    class NoneEdit:
        def GetValuePattern(self):
            return None

    assert wx_window.popout_has_draft(NoneEdit()) is False
    assert wx_window.draft_has_content(None) is False
    assert wx_window.draft_has_content("\u200b") is False
    assert wx_window.draft_has_content("输入消息") is False
    assert wx_window.draft_has_content("在吗") is True
    assert wx_window.popout_has_draft(object()) is False


def test_wx_window_send_via_popout_background_guard_defers_typing_and_clears_residue():
    import types

    class FakeVP:
        def __init__(self, value=""):
            self.Value = value

        def SetValue(self, value):
            self.Value = value

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self, value=""):
            self.pattern = FakeVP(value)
            self.keys = []

        def GetValuePattern(self):
            return self.pattern

        def SendKeys(self, keys, waitTime=0.05):
            self.keys.append(keys)

        def Exists(self, *_a, **_k):
            return True

    class FakeRoot:
        ClassName = "mmui::ChatSingleWindow"
        AutomationId = "ChatSingleWindow-1"
        Name = "示例测试群"

        def __init__(self, edit):
            self._edit = edit

        def EditControl(self, AutomationId=None):
            return self._edit if AutomationId == "chat_input_field" else None

        def GetChildren(self):
            return []

    class FakeUser32:
        def GetForegroundWindow(self):
            return 999

        def IsWindow(self, _hwnd):
            return True

        def SetForegroundWindow(self, _hwnd):
            raise AssertionError("纯后台门禁不该抢前台")

    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=FakeUser32()))
    fake_win32con = types.SimpleNamespace(SW_SHOWNOACTIVATE=4)
    fake_win32gui = types.SimpleNamespace(
        IsWindow=lambda _h: True,
        IsIconic=lambda _h: False,
        IsWindowVisible=lambda _h: True,
        GetWindowText=lambda _h: "示例测试群",
        ShowWindow=lambda *_a: None,
    )

    def _run(initial, ime_active, fg_active, draft_active, idle_ms=5000):
        edit = FakeEdit(initial)
        root = FakeRoot(edit)
        post_calls = []
        fake_auto = types.SimpleNamespace(ControlFromHandle=lambda _h: root)
        with mock.patch.dict(sys.modules, {
            "uiautomation": fake_auto,
            "win32con": fake_win32con,
            "win32gui": fake_win32gui,
            "ctypes": fake_ctypes,
        }):
            res = wx_window.send_via_popout_window(
                {"hwnd": 777, "title": "示例测试群",
                 "class_name": "mmui::ChatSingleWindow"},
                "门禁测试正文", [], "示例测试群", "",
                allow_focus_fallback=False,
                split_text=lambda _text: ["门禁测试正文"],
                wait_text_landed=lambda _seg, _t: True,
                sleep=lambda _s: None,
                log=lambda *_a: None,
                ime_active_fn=lambda: (ime_active, "测试输入法组合"),
                idle_ms_fn=lambda: idle_ms,
                foreground_fn=lambda _h: fg_active,
                draft_fn=lambda _e: draft_active,
                post_enter_fn=lambda h, _e: post_calls.append(h) or True,
            )
        return res, edit, post_calls

    # 目标子窗在前台，但主人 500ms 内刚动过键鼠 → 仍延后
    res, edit, posts = _run("", False, True, False, idle_ms=500)
    assert res["ok"] is False and res.get("defer") is True
    assert res.get("defer_kind") == "typing"
    assert edit.pattern.Value == "" and posts == []

    # 独立子窗里有残留（哪怕像草稿）：idle 门禁已过 → 清掉/覆盖继续发送，不卡队列
    res, edit, posts = _run("之前抢焦点留下的残留", False, False, True)
    assert res["ok"] is True and not res.get("defer")
    assert edit.pattern.Value == "门禁测试正文" and posts == [777]

    # 输入法仍在组合：即使子窗不在前台也延后
    res, edit, posts = _run("", True, False, False)
    assert res["ok"] is False and res.get("defer") is True
    assert res.get("defer_kind") == "ime"
    assert edit.pattern.Value == "" and posts == []


def _run_popout_guard_case(*, ime_active=False, fg_active=False,
                           draft_active=False, idle_ms=5000,
                           initial="", text="门禁测试正文",
                           since_self_send_ms=None):
    """构造独立子窗发送门禁用例；只碰假 UIA，不连微信、不发消息。"""
    import types

    class FakeVP:
        def __init__(self, value=""):
            self.Value = value
            self.set_values = []

        def SetValue(self, value):
            self.set_values.append(value)
            self.Value = value

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self, value=""):
            self.pattern = FakeVP(value)
            self.keys = []

        def GetValuePattern(self):
            return self.pattern

        def SendKeys(self, keys, waitTime=0.05):
            self.keys.append(keys)

        def Exists(self, *_a, **_k):
            return True

    class FakeRoot:
        ClassName = "mmui::ChatSingleWindow"
        AutomationId = "ChatSingleWindow-1"
        Name = "示例测试群"

        def __init__(self, edit):
            self._edit = edit

        def EditControl(self, AutomationId=None):
            return self._edit if AutomationId == "chat_input_field" else None

        def GetChildren(self):
            return []

    class FakeUser32:
        def GetForegroundWindow(self):
            return 999

        def IsWindow(self, _hwnd):
            return True

        def SetForegroundWindow(self, _hwnd):
            raise AssertionError("纯后台门禁不该抢前台")

    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=FakeUser32()))
    fake_win32con = types.SimpleNamespace(SW_SHOWNOACTIVATE=4)
    fake_win32gui = types.SimpleNamespace(
        IsWindow=lambda _h: True,
        IsIconic=lambda _h: False,
        IsWindowVisible=lambda _h: True,
        GetWindowText=lambda _h: "示例测试群",
        ShowWindow=lambda *_a: None,
    )

    edit = FakeEdit(initial)
    root = FakeRoot(edit)
    post_calls = []

    def _post_enter(h, ed):
        post_calls.append(h)
        ed.pattern.Value = ""
        return True

    fake_auto = types.SimpleNamespace(ControlFromHandle=lambda _h: root)
    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
        "ctypes": fake_ctypes,
    }):
        res = wx_window.send_via_popout_window(
            {"hwnd": 777, "title": "示例测试群",
             "class_name": "mmui::ChatSingleWindow"},
            text, [], "示例测试群", "",
            allow_focus_fallback=False,
            cfg={"副屏常驻": False},
            split_text=lambda _text: [text],
            wait_text_landed=lambda _seg, _t: True,
            sleep=lambda _s: None,
            log=lambda *_a: None,
            ime_active_fn=lambda: (ime_active, "测试输入法组合"),
            idle_ms_fn=lambda: idle_ms,
            foreground_fn=lambda _h: fg_active,
            draft_fn=lambda _e: draft_active,
            post_enter_fn=_post_enter,
            since_self_send_ms=since_self_send_ms,
        )
    return res, edit, post_calls


def test_wx_window_popout_foreground_idle_5s_sends():
    # 独立子窗在前台 + ime=False + 无草稿 + idle=5000ms → 直接放行
    res, edit, posts = _run_popout_guard_case(fg_active=True, idle_ms=5000)
    assert res["ok"] is True and not res.get("defer")
    assert posts == [777]
    assert edit.pattern.Value == ""


def test_wx_window_popout_foreground_idle_500ms_defers():
    # 独立子窗在前台 + ime=False + 无草稿 + idle=500ms → 主人还在动，延后
    res, edit, posts = _run_popout_guard_case(fg_active=True, idle_ms=500)
    assert res["ok"] is False and res.get("defer") is True
    assert res.get("defer_kind") == "typing"
    assert posts == [] and edit.pattern.Value == ""


def test_wx_window_popout_foreground_idle_500_self_send_grace_sends():
    # 内层门禁复用 since_self_send_ms：500ms 的 idle 是桥自己刚发完重置的，直接放行
    res, edit, posts = _run_popout_guard_case(
        fg_active=True, idle_ms=500, since_self_send_ms=1000)
    assert res["ok"] is True and not res.get("defer")
    assert posts == [777]
    assert "门禁测试正文" in edit.pattern.set_values


def test_wx_window_popout_foreground_ime_defers_even_idle_10s():
    # 独立子窗在前台 + ime=True + idle=10000ms → 输入法组合优先，必须延后
    res, edit, posts = _run_popout_guard_case(
        fg_active=True, ime_active=True, idle_ms=10000)
    assert res["ok"] is False and res.get("defer") is True
    assert res.get("defer_kind") == "ime"
    assert posts == [] and edit.pattern.Value == ""


def test_wx_window_popout_foreground_draft_cleared_after_idle_gate():
    # 独立子窗不是主人日常输入区：idle 门禁已过（10s）时，框里的字按残留清掉
    # 并继续发送，绝不因为「像草稿」把队列卡死。
    res, edit, posts = _run_popout_guard_case(
        fg_active=True, draft_active=True, idle_ms=10000,
        initial="之前抢焦点留下的残留")
    assert res["ok"] is True and not res.get("defer")
    assert posts == [777]
    assert edit.pattern.Value == ""
    assert "门禁测试正文" in edit.pattern.set_values


def test_wx_window_popout_foreground_draft_still_defers_while_typing():
    # 但主人确实还在敲键（500ms）时，源头门禁仍必须拦住，不能清、不能发。
    res, edit, posts = _run_popout_guard_case(
        fg_active=True, draft_active=True, idle_ms=500,
        initial="主人正在写的草稿")
    assert res["ok"] is False and res.get("defer") is True
    assert res.get("defer_kind") == "typing"
    assert posts == [] and edit.pattern.Value == "主人正在写的草稿"


def test_wx_window_popout_self_residue_clear_failure_still_proceeds_without_keyboard():
    """纯后台清自身残留失败也不卡队列：不抢焦点，继续写入覆盖。"""
    import types

    class FakeVP:
        def __init__(self):
            self.Value = ""

        def SetValue(self, value):
            # 模拟 ValuePattern 清空失败：空值写入被忽略
            if value == "":
                return
            self.Value = value

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self):
            self.pattern = FakeVP()
            self.keys = []
            self.focus_calls = []

        def GetValuePattern(self):
            return self.pattern

        def SendKeys(self, keys, waitTime=0.05):
            self.keys.append(keys)

        def SetFocus(self):
            self.focus_calls.append(1)

        def Exists(self, *_a, **_k):
            return True

    class FakeRoot:
        ClassName = "mmui::ChatSingleWindow"
        AutomationId = "ChatSingleWindow-1"
        Name = "示例测试群"

        def __init__(self, edit):
            self._edit = edit

        def EditControl(self, AutomationId=None):
            return self._edit if AutomationId == "chat_input_field" else None

        def GetChildren(self):
            return []

    class FakeUser32:
        def GetForegroundWindow(self):
            return 999

        def IsWindow(self, _hwnd):
            return True

        def SetForegroundWindow(self, _hwnd):
            raise AssertionError("纯后台门禁不该抢前台")

    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=FakeUser32()))
    fake_win32con = types.SimpleNamespace(SW_SHOWNOACTIVATE=4)
    fake_win32gui = types.SimpleNamespace(
        IsWindow=lambda _h: True,
        IsIconic=lambda _h: False,
        IsWindowVisible=lambda _h: True,
        GetWindowText=lambda _h: "示例测试群",
        ShowWindow=lambda *_a: None,
    )
    edit = FakeEdit()
    fake_auto = types.SimpleNamespace(ControlFromHandle=lambda _h: FakeRoot(edit))

    def _wait_landed(seg, _timeout):
        # 第一段：库里已确认落库，但 UI 还来不及清空（输入框里仍是第一段）。
        # 第二段写入前必须认出这是自身残留；ValuePattern 清不掉时只能延后。
        if seg == "第一段":
            edit.pattern.Value = "第一段"
        return True

    def _post_enter(_h, ed):
        ed.pattern.Value = ""
        return True

    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
        "ctypes": fake_ctypes,
    }), mock.patch.object(wx_window.time, "sleep", lambda _s: None):
        res = wx_window.send_via_popout_window(
            {"hwnd": 777, "title": "示例测试群",
             "class_name": "mmui::ChatSingleWindow"},
            "第一段\n第二段", [], "示例测试群", "",
            allow_focus_fallback=False,
            cfg={"副屏常驻": False},
            split_text=lambda _text: ["第一段", "第二段"],
            wait_text_landed=_wait_landed,
            sleep=lambda _sec: None,
            log=lambda *_a: None,
            ime_active_fn=lambda: (False, ""),
            idle_ms_fn=lambda: 5000,
            foreground_fn=lambda _h: False,
            draft_fn=lambda _e: False,
            post_enter_fn=_post_enter,
        )
    assert res["ok"] is True and not res.get("defer")
    assert res["文字已发"] == 2
    # 纯后台清理失败也绝不 SetFocus / SendKeys，直接覆盖继续。
    assert edit.focus_calls == []
    assert edit.keys == []


def test_wx_window_restore_window_never_yanks_user_back():
    import types

    calls = []

    class FakeUser32:
        current = 0

        def GetForegroundWindow(self):
            return self.current

        def IsWindow(self, _hwnd):
            return True

        def SetForegroundWindow(self, hwnd):
            calls.append(hwnd)

    user32 = FakeUser32()
    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=user32))

    class FakeWin32Gui:
        @staticmethod
        def ShowWindow(*_a):
            raise AssertionError("可见未最小化的窗口不该被 ShowWindow")

    snap = {"hwnd": 555, "foreground": 321, "visible": True, "iconic": False}
    with mock.patch.dict(sys.modules, {
        "ctypes": fake_ctypes,
        "win32gui": FakeWin32Gui,
    }), mock.patch.object(wx_window, "window_belongs_to_wechat",
                          lambda h: h == 1001):
        # 用户已经切去别的窗口：绝不拽回
        user32.current = 2002
        wx_window.restore_window(snap, {"副屏常驻": False})
        assert calls == []
        # 当前前台仍是微信：还焦点给原来的窗口
        user32.current = 1001
        wx_window.restore_window(snap, {"副屏常驻": False})
        assert calls == [321]


def test_wx_ops_calc_defer_retry_backoff_and_limits():
    assert wx_ops.calc_defer_retry(1, 0)["delay"] == 3.0
    assert wx_ops.calc_defer_retry(2, 0)["delay"] == 4.0
    assert wx_ops.calc_defer_retry(3, 0)["delay"] == 5.0
    assert wx_ops.calc_defer_retry(4, 0)["delay"] == 6.0
    assert wx_ops.calc_defer_retry(5, 0)["delay"] == 8.0
    assert wx_ops.calc_defer_retry(9, 0)["delay"] == 8.0

    near = wx_ops.calc_defer_retry(5, 175)
    assert near["retry"] is True and near["give_up"] is False
    assert near["delay"] == 5.0  # 截到剩余 5 秒

    timeout = wx_ops.calc_defer_retry(1, 180)
    assert timeout["retry"] is False and timeout["give_up"] is True
    assert timeout["delay"] == 0.0

    too_many = wx_ops.calc_defer_retry(31, 0)
    assert too_many["retry"] is False and too_many["give_up"] is True

    zero_window = wx_ops.calc_defer_retry(1, 0, max_wait_sec=0)
    assert zero_window["give_up"] is True

    fullscreen = wx_ops.calc_defer_retry(2, 0, "fullscreen")
    assert fullscreen["retry"] is True and fullscreen["reason"] == "fullscreen"


def test_send_with_defer_retry_backoff_then_success():
    replies = [
        {"ok": False, "defer": True, "defer_kind": "typing"},
        {"ok": False, "defer": True, "defer_kind": "typing"},
        {"ok": True, "说": "sent"},
    ]
    calls = []
    sleeps = []
    clock = {"t": 1000.0}
    plans = []

    def send():
        calls.append(len(calls) + 1)
        return replies[len(calls) - 1]

    def sleep(sec):
        sleeps.append(sec)
        clock["t"] += sec

    res = wx_ops.send_with_defer_retry(
        send, sleep_fn=sleep, now_fn=lambda: clock["t"],
        reason="typing", max_wait_sec=180, max_retries=25,
        on_defer=lambda n, plan, r: plans.append((n, plan["delay"])),
    )
    assert res["ok"] is True
    assert res["retries"] == 2
    assert res["give_up"] is False
    assert res["stopped"] is False
    assert calls == [1, 2, 3]
    assert sleeps == [3.0, 4.0]  # 复用 calc_defer_retry 的渐进退避
    assert plans == [(1, 3.0), (2, 4.0)]


def test_send_with_defer_retry_stops_at_limit_or_hard_failure():
    # 持续 defer：第 4 次延后超过 max_retries=3，优雅放弃且不再 sleep
    calls = []
    sleeps = []
    clock = {"t": 0.0}

    def always_defer():
        calls.append(1)
        return {"ok": False, "defer": True, "defer_kind": "typing"}

    def sleep(sec):
        sleeps.append(sec)
        clock["t"] += sec

    res = wx_ops.send_with_defer_retry(
        always_defer, sleep_fn=sleep, now_fn=lambda: clock["t"], max_retries=3)
    assert res["ok"] is False
    assert res["give_up"] is True
    assert res["retries"] == 3
    assert calls == [1, 1, 1, 1]
    assert sleeps == [3.0, 4.0, 5.0]
    assert "上限" in res["说"]

    # 硬失败（ok=False, defer=False）：立刻返回，一次 sleep 都不做
    hard_calls = []
    hard_sleeps = []

    def hard_fail():
        hard_calls.append(1)
        return {"ok": False, "defer": False, "说": "窗口找不到"}

    hard = wx_ops.send_with_defer_retry(
        hard_fail, sleep_fn=hard_sleeps.append, now_fn=lambda: 0.0)
    assert hard["ok"] is False
    assert hard["give_up"] is False
    assert hard["retries"] == 0
    assert hard_calls == [1]
    assert hard_sleeps == []
    assert hard["说"] == "窗口找不到"


def test_send_with_defer_retry_honors_stop_signal():
    calls = []
    sleeps = []
    flags = {"stop": False}

    def send():
        calls.append(1)
        return {"ok": False, "defer": True, "defer_kind": "typing"}

    def sleep(sec):
        # 等待期间收到进程停机信号：醒来后不再补发
        sleeps.append(sec)
        flags["stop"] = True

    res = wx_ops.send_with_defer_retry(
        send, sleep_fn=sleep, now_fn=lambda: 0.0,
        should_stop=lambda: flags["stop"])
    assert res["stopped"] is True
    assert res["ok"] is False
    assert res["retries"] == 0
    assert calls == [1]
    assert sleeps == [3.0]


def test_wx_window_popout_image_guard_clears_draft_after_idle_gate():
    import contextlib
    import types

    class FakeVP:
        def __init__(self, value=""):
            self.Value = value

        def SetValue(self, value):
            self.Value = value

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self, value="主人正在写的草稿"):
            self.pattern = FakeVP(value)
            self.keys = []

        def GetValuePattern(self):
            return self.pattern

        def SendKeys(self, keys, waitTime=0.05):
            self.keys.append(keys)

        def Exists(self, *_a, **_k):
            return True

    class FakeRoot:
        ClassName = "mmui::ChatSingleWindow"
        AutomationId = "ChatSingleWindow-1"
        Name = "示例测试群"

        def __init__(self, edit):
            self._edit = edit

        def EditControl(self, AutomationId=None):
            return self._edit if AutomationId == "chat_input_field" else None

        def GetChildren(self):
            return []

    class FakeUser32:
        def GetForegroundWindow(self):
            return 999

        def IsWindow(self, _hwnd):
            return True

        def SetForegroundWindow(self, _hwnd):
            raise AssertionError("发图门禁不该抢前台")

    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=FakeUser32()))
    fake_win32con = types.SimpleNamespace(SW_SHOWNOACTIVATE=4)
    fake_win32gui = types.SimpleNamespace(
        IsWindow=lambda _h: True,
        IsIconic=lambda _h: False,
        IsWindowVisible=lambda _h: True,
        GetWindowText=lambda _h: "示例测试群",
        ShowWindow=lambda *_a: None,
    )
    edit = FakeEdit()
    pasted = []
    fake_auto = types.SimpleNamespace(ControlFromHandle=lambda _h: FakeRoot(edit))
    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
        "ctypes": fake_ctypes,
    }):
        res = wx_window.send_via_popout_window(
            {"hwnd": 777, "title": "示例测试群",
             "class_name": "mmui::ChatSingleWindow"},
            "", ["a.png"], "示例测试群", "",
            allow_focus_fallback=True,
            cfg={"副屏常驻": False},
            localize_image=lambda p: p,
            prepare_image=lambda p: (p, None),
            put_image_dib_fn=lambda p: pasted.append(p) or True,
            clipboard_guard=contextlib.nullcontext,
            sleep=lambda _s: None,
            log=lambda *_a: None,
            ime_active_fn=lambda: (False, ""),
            idle_ms_fn=lambda: 5000,
            draft_fn=lambda _e: True,
            foreground_fn=lambda _h: False,
        )
    # 发图路径同样：idle 门禁已过时清掉残留继续发，不再 defer 卡队列。
    assert res["ok"] is True and not res.get("defer")
    assert pasted == ["a.png"]
    assert edit.pattern.Value == ""
    assert "{Ctrl}v" in edit.keys and "{Enter}" in edit.keys


def test_wx_window_popout_all_images_unavailable_returns_false():
    import contextlib
    import types

    class FakeVP:
        def __init__(self):
            self.Value = ""

        def SetValue(self, value):
            self.Value = value

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self):
            self.pattern = FakeVP()
            self.keys = []

        def GetValuePattern(self):
            return self.pattern

        def SendKeys(self, keys, waitTime=0.05):
            self.keys.append(keys)

        def Exists(self, *_a, **_k):
            return True

    class FakeRoot:
        ClassName = "mmui::ChatSingleWindow"
        AutomationId = "ChatSingleWindow-1"
        Name = "示例测试群"

        def __init__(self, edit):
            self._edit = edit

        def EditControl(self, AutomationId=None):
            return self._edit if AutomationId == "chat_input_field" else None

        def GetChildren(self):
            return []

    class FakeUser32:
        def GetForegroundWindow(self):
            return 999

        def IsWindow(self, _hwnd):
            return True

        def SetForegroundWindow(self, _hwnd):
            raise AssertionError("不该抢前台")

    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=FakeUser32()))
    fake_win32con = types.SimpleNamespace(SW_SHOWNOACTIVATE=4)
    fake_win32gui = types.SimpleNamespace(
        IsWindow=lambda _h: True,
        IsIconic=lambda _h: False,
        IsWindowVisible=lambda _h: True,
        GetWindowText=lambda _h: "示例测试群",
        ShowWindow=lambda *_a: None,
    )
    edit = FakeEdit()
    fake_auto = types.SimpleNamespace(ControlFromHandle=lambda _h: FakeRoot(edit))
    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
        "ctypes": fake_ctypes,
    }):
        res = wx_window.send_via_popout_window(
            {"hwnd": 777, "title": "示例测试群",
             "class_name": "mmui::ChatSingleWindow"},
            "", ["a.png", "b.png"], "示例测试群", "",
            allow_focus_fallback=True,
            cfg={"副屏常驻": False},
            localize_image=lambda _p: None,
            prepare_image=lambda p: (p, None),
            put_image_dib_fn=lambda _p: (_ for _ in ()).throw(
                AssertionError("全不可用不该碰剪贴板")),
            clipboard_guard=contextlib.nullcontext,
            sleep=lambda _s: None,
            log=lambda *_a: None,
            ime_active_fn=lambda: (False, ""),
            draft_fn=lambda _e: False,
            foreground_fn=lambda _h: False,
        )
    assert res["ok"] is False
    assert res["说"] == "图片全部不可用"
    assert res["图已发"] == 0


def test_wx_window_popout_image_success_logs_basename():
    import contextlib
    import types

    class FakeVP:
        Value = ""

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self):
            self.keys = []

        def GetValuePattern(self):
            return FakeVP()

        def SendKeys(self, keys, waitTime=0.05):
            self.keys.append(keys)

        def SetFocus(self):
            pass

        def Exists(self, *_a, **_k):
            return True

    class FakeRoot:
        ClassName = "mmui::ChatSingleWindow"
        AutomationId = "ChatSingleWindow-1"
        Name = "示例测试群"

        def __init__(self, edit):
            self._edit = edit

        def EditControl(self, AutomationId=None):
            return self._edit if AutomationId == "chat_input_field" else None

        def GetChildren(self):
            return []

    class FakeUser32:
        def GetForegroundWindow(self):
            return 999

        def IsWindow(self, _hwnd):
            return True

        def SetForegroundWindow(self, _hwnd):
            raise AssertionError("不该抢前台")

    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=FakeUser32()))
    fake_win32con = types.SimpleNamespace(SW_SHOWNOACTIVATE=4)
    fake_win32gui = types.SimpleNamespace(
        IsWindow=lambda _h: True,
        IsIconic=lambda _h: False,
        IsWindowVisible=lambda _h: True,
        GetWindowText=lambda _h: "示例测试群",
        ShowWindow=lambda *_a: None,
    )
    logs = []
    sent = []
    edit = FakeEdit()
    fake_auto = types.SimpleNamespace(ControlFromHandle=lambda _h: FakeRoot(edit))
    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
        "ctypes": fake_ctypes,
    }):
        res = wx_window.send_via_popout_window(
            {"hwnd": 777, "title": "示例测试群",
             "class_name": "mmui::ChatSingleWindow"},
            "", [r"demo_dir\秘密表情.png"], "示例测试群", "",
            allow_focus_fallback=True,
            cfg={"副屏常驻": False},
            localize_image=lambda p: p,
            prepare_image=lambda p: (p, None),
            put_image_dib_fn=lambda _p: True,
            clipboard_guard=contextlib.nullcontext,
            has_new_image=lambda _since: True,
            on_image_sent=lambda p: sent.append(p),
            sleep=lambda _s: None,
            idle_ms_fn=lambda: 10000,
            log=lambda line, *a: logs.append(str(line)),
            ime_active_fn=lambda: (False, ""),
            draft_fn=lambda _e: False,
            foreground_fn=lambda _h: False,
        )
    assert res["ok"] is True and res["图已发"] == 1
    assert sent == [r"demo_dir\秘密表情.png"]
    assert any("独立子窗已发图" in line for line in logs)
    assert any("秘密表情.png" in line for line in logs)
    # 成功日志只打 basename，绝不泄露本机路径
    assert not any("demo_dir" in line for line in logs)


def test_restore_foreground_safely_only_if_fg_hwnd_blocks_other_wechat_window():
    import types

    calls = []

    class FakeUser32:
        def GetForegroundWindow(self):
            return 200

        def IsWindow(self, _hwnd):
            return True

        def SetForegroundWindow(self, hwnd):
            calls.append(hwnd)

    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=FakeUser32()))
    with mock.patch.dict(sys.modules, {"ctypes": fake_ctypes}), \
            mock.patch.object(wx_window, "window_belongs_to_wechat", lambda _h: True):
        # 当前前台已变成另一个微信窗口 200，不是刚被顶起的子窗 100 → 绝不抢回
        ok = wx_window.restore_foreground_safely(
            321, current_hwnd=200, only_if_fg_hwnd=100)
    assert ok is False
    assert calls == []


def test_wx_window_restore_window_sink_keeps_iconic():
    import types

    calls = []

    class FakeWin32Gui:
        @staticmethod
        def ShowWindow(hwnd, cmd):
            calls.append((hwnd, cmd))

    class FakeUser32:
        def GetForegroundWindow(self):
            return 2002

        def IsWindow(self, _hwnd):
            return True

        def SetForegroundWindow(self, _hwnd):
            raise AssertionError("用户已切走，不该还焦点")

    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=FakeUser32()))
    with mock.patch.dict(sys.modules, {
        "ctypes": fake_ctypes,
        "win32gui": FakeWin32Gui,
    }), mock.patch.object(wx_window, "sink_window", lambda *_a, **_k: True), \
            mock.patch.object(wx_window, "window_belongs_to_wechat", lambda _h: False):
        wx_window.restore_window(
            {"hwnd": 555, "foreground": 321, "visible": True, "iconic": True},
            {"副屏常驻": True},
        )
    # R5-11：使用 SW_SHOWMINNOACTIVE(7) 最小化还原，避免 SW_MINIMIZE(6) 主动切换前景激活窗
    assert calls == [(555, 7)]


# ---------------------------------------------------------------------------
# 本轮修复回归：私有 WinDLL / 子窗回车已清空 / B 站卡片 / 引用视频与图片缓存
# ---------------------------------------------------------------------------

def test_wx_window_private_user32_does_not_touch_global_enumwindows_argtypes():
    import ctypes
    import types

    global_user32 = ctypes.windll.user32
    before = global_user32.EnumWindows.argtypes
    calls = {"enum": 0}

    class FakeUser32:
        # 用实例上的函数对象（而不是绑定方法）：真实 WinDLL 的函数允许
        # 设置 argtypes/restype，测试替身也要允许，才能走到 EnumWindows。
        def __init__(self):
            self.GetForegroundWindow = lambda: 321
            self.GetWindowThreadProcessId = lambda _hwnd, _pid_ref: 0
            self.IsWindowVisible = lambda _hwnd: False
            self.IsIconic = lambda _hwnd: False
            self.GetClassNameW = lambda _hwnd, _buf, _size: 0
            self.GetWindowRect = lambda _hwnd, _rect_ref: True

    fake_user32 = FakeUser32()

    def _enum_windows(callback, lparam):
        calls["enum"] += 1
        return callback(4321, lparam)

    fake_user32.EnumWindows = _enum_windows
    saved_user = wx_window._USER32_PRIV
    saved_dwm = wx_window._DWMAPI_PRIV
    saved_cache = dict(wx_window._IME_CACHE)
    try:
        wx_window._USER32_PRIV = fake_user32
        wx_window._DWMAPI_PRIV = types.SimpleNamespace()
        wx_window._IME_CACHE["ts"] = 0
        active, _why = wx_window.detect_ime_active(log=lambda *a: None)
        assert active is False
        assert calls["enum"] == 1
        # 私有实例被设置 argtypes，全局共享的那份必须原封不动
        assert fake_user32.EnumWindows.argtypes is not None
        assert ctypes.windll.user32.EnumWindows.argtypes is before
    finally:
        wx_window._USER32_PRIV = saved_user
        wx_window._DWMAPI_PRIV = saved_dwm
        wx_window._IME_CACHE.clear()
        wx_window._IME_CACHE.update(saved_cache)


def _popout_test_fakes(edit, auto_foreground=0):
    import types

    class FakeRoot:
        ClassName = "mmui::ChatSingleWindow"
        AutomationId = "ChatSingleWindow-1"
        Name = "示例测试群"

        def EditControl(self, AutomationId=None):
            return edit if AutomationId == "chat_input_field" else None

        def GetChildren(self):
            return []

    class FakeUser32:
        def GetForegroundWindow(self):
            return auto_foreground

        def IsWindow(self, _hwnd):
            return False

        def SetForegroundWindow(self, _hwnd):
            raise AssertionError("测试不该抢前台")

    return (
        types.SimpleNamespace(ControlFromHandle=lambda _h: FakeRoot()),
        types.SimpleNamespace(SW_SHOWNOACTIVATE=4),
        types.SimpleNamespace(
            IsWindow=lambda _h: True,
            IsIconic=lambda _h: False,
            IsWindowVisible=lambda _h: True,
            GetWindowText=lambda _h: "示例测试群",
            ShowWindow=lambda *_a: None,
        ),
        types.SimpleNamespace(windll=types.SimpleNamespace(user32=FakeUser32())),
    )


def test_wx_window_popout_enter_cleared_counts_as_sent_no_resend():
    class FakeVP:
        def __init__(self):
            self.Value = ""

        def SetValue(self, value):
            self.Value = value

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self):
            self.pattern = FakeVP()
            self.keys = []

        def GetValuePattern(self):
            return self.pattern

        def SendKeys(self, keys, waitTime=0.05):
            self.keys.append(keys)

        def Exists(self, *_a, **_k):
            return True

    edit = FakeEdit()
    fake_auto, fake_win32con, fake_win32gui, fake_ctypes = _popout_test_fakes(edit)
    logs = []

    def fake_post_enter(_hwnd, ed):
        # 模拟微信已经吃掉文字：输入框清空，但 SQLite 回读还没命中
        ed.pattern.Value = ""
        return True

    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
        "ctypes": fake_ctypes,
    }), mock.patch.object(wx_window, "sink_window", lambda *_a, **_k: None):
        res = wx_window.send_via_popout_window(
            {"hwnd": 777, "title": "示例测试群",
             "class_name": "mmui::ChatSingleWindow"},
            "纯后台已发出但库没回读", [], "示例测试群", "",
            allow_focus_fallback=False,
            cfg={"副屏常驻": False},
            wait_text_landed=lambda _seg, _t: False,
            already_sent=lambda _seg, _within=60: False,
            sleep=lambda _s: None,
            post_enter_fn=fake_post_enter,
            ime_active_fn=lambda: (False, ""),
            idle_ms_fn=lambda: 10000,
            foreground_fn=lambda _h: False,
            draft_fn=lambda _e: False,
            log=lambda *a: logs.append(a),
        )
    assert res["ok"] is True
    assert res["文字已发"] == 1
    assert edit.keys == []          # 绝不回退 SendKeys 重发
    assert any("已清空" in " ".join(str(x) for x in row) for row in logs)


def test_wx_window_popout_sendkeys_cleared_stops_second_enter():
    class FakeVP:
        def __init__(self):
            self.Value = ""

        def SetValue(self, value):
            self.Value = value

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self):
            self.pattern = FakeVP()
            self.keys = []

        def GetValuePattern(self):
            return self.pattern

        def SendKeys(self, keys, waitTime=0.05):
            self.keys.append(keys)
            if "{Enter}" in keys:
                # 回车后微信清空输入框，但库回读仍返回 False
                self.pattern.Value = ""

        def Exists(self, *_a, **_k):
            return True

    edit = FakeEdit()
    fake_auto, fake_win32con, fake_win32gui, fake_ctypes = _popout_test_fakes(edit)
    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
        "ctypes": fake_ctypes,
    }), mock.patch.object(wx_window, "sink_window", lambda *_a, **_k: None):
        res = wx_window.send_via_popout_window(
            {"hwnd": 777, "title": "示例测试群",
             "class_name": "mmui::ChatSingleWindow"},
            "回车后空框", [], "示例测试群", "",
            cfg={"副屏常驻": False},
            wait_text_landed=lambda _seg, _t: False,
            already_sent=lambda _seg, _within=60: False,
            segment_sent=lambda _seg: False,
            sleep=lambda _s: None,
            post_enter_fn=lambda _h, _e: False,   # 后台回车没吃下，走 SendKeys
            idle_ms_fn=lambda: 10000,
            ime_active_fn=lambda: (False, ""),
            foreground_fn=lambda _h: False,
            draft_fn=lambda _e: False,
            log=lambda *a: None,
        )
    assert res["ok"] is True
    # 只按一次回车；空框已证明发出，绝不补第二次
    assert edit.keys.count("{Enter}") == 1


def test_appmsg_type4_video_card_keeps_bili_url_pagepath_appid():
    bv = "BV1ds11zQEJo"
    raw = (
        "<msg><appmsg><title>B 站视频分享</title><type>4</type>"
        "<url>https://www.bilibili.com/video/%s?p=1</url>"
        "<weappinfo><pagepath>pages/video/video?bvid=%s&amp;aid=123</pagepath>"
        "<appid>wx_test_appid</appid></weappinfo></appmsg></msg>"
    ) % (bv, bv)
    card = wx_media.parse_appmsg_xml(raw)
    assert card["url"] == "https://www.bilibili.com/video/%s?p=1" % bv
    assert bv in card["pagepath"] and card["appid"] == "wx_test_appid"
    out = wx_media.format_card_content(card)
    assert "链接：https://www.bilibili.com/video/%s" % bv in out


def test_appmsg_miniprogram_pagepath_bv_and_aid_links():
    bv = "BV1ds11zQEJo"
    raw = (
        "<msg><appmsg><title>B 站小程序</title><type>33</type>"
        "<weappinfo><pagepath>pages/video/video?bvid%%3D%s%%26aid%%3D123</pagepath>"
        "<appid>wx_test_appid</appid></weappinfo></appmsg></msg>"
    ) % bv
    card = wx_media.parse_appmsg_xml(raw)
    assert card["kind"] == "miniprogram"
    assert card["appid"] == "wx_test_appid"
    out = wx_media.format_card_content(card)
    assert "链接：https://www.bilibili.com/video/%s" % bv in out

    raw_aid = (
        "<msg><appmsg><title>B 站小程序 aid</title><type>36</type>"
        "<weappinfo><pagepath>pages/video/video?aid=456</pagepath></weappinfo>"
        "</appmsg></msg>"
    )
    out_aid = wx_media.format_card_content(wx_media.parse_appmsg_xml(raw_aid))
    assert "链接：https://www.bilibili.com/video/av456" in out_aid


def test_quote_emoji_and_image_extract_md5_and_aeskey():
    import wechat_bridge as wb

    md5 = "0123456789abcdef0123456789abcdef"
    aes = "0123456789abcdef"
    image_raw = (
        "<msg><appmsg><type>57</type><refermsg><type>49</type>"
        "<content><![CDATA[<msg><img md5=\"%s\" aeskey=\"%s\"/></msg>]]></content>"
        "</refermsg></appmsg></msg>"
    ) % (md5, aes)
    text, fps = wb.引用正文(image_raw)
    assert text == "引用了一张图片"
    assert fps == [md5, aes]

    emoji_raw = (
        "<msg><appmsg><type>57</type><refermsg><type>47</type>"
        "<content><![CDATA[<msg><emoji md5=\"%s\" aeskey=\"%s\"/></msg>]]></content>"
        "</refermsg></appmsg></msg>"
    ) % (md5, aes)
    text2, fps2 = wb.引用正文(emoji_raw)
    assert text2 == "引用了一个表情包"
    assert fps2 == [md5, aes]
    assert wb.图指纹(emoji_raw) == md5
    assert wb.图指纹列表(emoji_raw) == [md5, aes]


def test_quote_video_type43_duration_is_human_readable():
    import wechat_bridge as wb

    raw = (
        "<msg><appmsg><type>57</type><refermsg><type>43</type>"
        "<content>null:13:0</content><svrid>99887766</svrid>"
        "</refermsg></appmsg></msg>"
    )
    text, fps = wb.引用正文(raw)
    assert text == "引用了一个视频（13秒）"
    assert "null:13:0" not in text
    assert "99887766" in fps


def test_quote_image_cache_persists_md5_aeskey_and_disk_fallback():
    import wechat_bridge as wb

    md5 = "fedcba9876543210fedcba9876543210"
    aes = "fedcba9876543210"
    old_env = os.environ.get("DSH_HOME")
    old_cache = dict(wb._引用图缓存)
    old_loaded = wb._引用图缓存已加载
    old_inbound = wb.INBOUND_DIR
    try:
        with tempfile.TemporaryDirectory() as td:
            os.environ["DSH_HOME"] = td
            wb._引用图缓存.clear()
            wb._引用图缓存已加载 = False
            img = _write(os.path.join(td, "orig.png"), b"\x89PNG\r\n\x1a\n")

            wb.记引用图([md5, aes], img)
            assert os.path.isfile(os.path.join(td, "wechat-refimg-cache.json"))

            # 模拟桥重启：内存清空后从磁盘重新加载，aeskey 单键也能命中
            wb._引用图缓存.clear()
            wb._引用图缓存已加载 = False
            assert wb.找引用图(aes) == img
            assert wb.找引用图(md5) == img

            # 缓存未命中时按 md5 查 stickers/<md5>.* 磁盘兜底
            wb._引用图缓存.clear()
            wb._引用图缓存已加载 = True
            wb.INBOUND_DIR = os.path.join(td, "wechat-inbound")
            sticker = _write(
                os.path.join(wb.INBOUND_DIR, "stickers", md5 + ".gif"),
                b"GIF89a")
            assert wb.找引用图([aes]) == ""
            assert wb.找引用图([md5]) == sticker
    finally:
        if old_env is None:
            os.environ.pop("DSH_HOME", None)
        else:
            os.environ["DSH_HOME"] = old_env
        wb._引用图缓存.clear()
        wb._引用图缓存.update(old_cache)
        wb._引用图缓存已加载 = old_loaded
        wb.INBOUND_DIR = old_inbound


def test_quote_image_wechat42_refermsg_parses_svrid_md5_aes():
    """微信 4.2 图片引用：content 是转义 XML，svrid 在 refermsg 顶层。"""
    import wechat_bridge as wb

    md5 = "0123456789abcdef0123456789abcdef"
    aes = "0123456789abcdef"
    svrid = "9876543210123456789"
    inner = '<msg><img aeskey="%s" md5="%s" length="123"/></msg>' % (aes, md5)
    raw = (
        "<msg><appmsg><type>57</type><refermsg><type>3</type>"
        "<svrid>%s</svrid><content>%s</content></refermsg></appmsg></msg>"
    ) % (svrid, html.escape(inner))
    text, keys = wb.引用正文(raw)
    assert text == "引用了一张图片"
    assert md5 in keys and aes in keys and svrid in keys
    assert "<img" not in text and "<svrid" not in text

    # 4.2 也有 content 为空、只剩 svrid 的图片引用：不能退化成空白正文。
    raw_empty = (
        "<msg><appmsg><type>57</type><refermsg><type>3</type>"
        "<svrid>%s</svrid><content></content></refermsg></appmsg></msg>"
    ) % svrid
    text2, keys2 = wb.引用正文(raw_empty)
    assert text2 == "引用了一张图片"
    assert keys2 == [svrid]


def test_quote_image_cache_multi_key_svrid_and_local_id():
    import wechat_bridge as wb

    md5 = "fedcba9876543210fedcba9876543210"
    aes = "fedcba9876543210"
    svrid = "1234567890123456789"
    chat = "demo@chatroom"
    old_env = os.environ.get("DSH_HOME")
    old_cache = dict(wb._引用图缓存)
    old_loaded = wb._引用图缓存已加载
    old_inbound = wb.INBOUND_DIR
    old_resolver = wb._引用图反查器
    try:
        with tempfile.TemporaryDirectory() as td:
            os.environ["DSH_HOME"] = td
            wb._引用图缓存.clear()
            wb._引用图缓存已加载 = False
            wb._引用图反查失败.clear()
            wb._设置引用图反查器(None)
            img = _write(os.path.join(td, "orig.png"), b"\x89PNG\r\n\x1a\n")

            wb.记引用图([md5, aes], img, svrid=svrid, local_id=77, chat=chat)
            assert os.path.isfile(os.path.join(td, "wechat-refimg-cache.json"))

            # 模拟重启：只靠持久化缓存，svrid / md5 / aeskey / local_id 都应命中。
            wb._引用图缓存.clear()
            wb._引用图缓存已加载 = False
            assert wb.找引用图(svrid) == img
            assert wb.找引用图(aes) == img
            assert wb.找引用图(md5) == img
            assert wb.找引用图([md5], chat=chat, local_id=77) == img
    finally:
        if old_env is None:
            os.environ.pop("DSH_HOME", None)
        else:
            os.environ["DSH_HOME"] = old_env
        wb._引用图缓存.clear()
        wb._引用图缓存.update(old_cache)
        wb._引用图缓存已加载 = old_loaded
        wb._引用图反查失败.clear()
        wb._设置引用图反查器(old_resolver)
        wb.INBOUND_DIR = old_inbound


def test_quote_image_reverse_lookup_reuses_file_and_downloads():
    import wechat_bridge as wb

    svrid = "2233445566778899001"
    chat = "demo@chatroom"
    keys = ["0123456789abcdef0123456789abcdef", "0123456789abcdef", svrid]
    old_env = os.environ.get("DSH_HOME")
    old_cache = dict(wb._引用图缓存)
    old_loaded = wb._引用图缓存已加载
    old_inbound = wb.INBOUND_DIR
    old_resolver = wb._引用图反查器
    try:
        with tempfile.TemporaryDirectory() as td:
            os.environ["DSH_HOME"] = td
            wb._引用图缓存.clear()
            wb._引用图缓存已加载 = False
            wb._引用图反查失败.clear()
            wb._设置引用图反查器(None)
            wb.INBOUND_DIR = os.path.join(td, "wechat-inbound")

            class FakeDB:
                image_digest = ""
                cfg_dword = 0

                def __init__(self, local_id):
                    self.local_id = local_id

                def _run_msg_query(self, _chat, _builder):
                    return [{
                        "local_id": self.local_id, "local_type": 3,
                        "server_id": int(svrid), "shard": "message__message_0.db",
                        "sort_seq": 1,
                    }]

                def _shard_rows(self, _tables, _sql_ext, _params=()):
                    return []

                def get_image_rows(self, _chat, limit=3000):
                    return []

            # 1) 原消息已按 chatId_localId 落盘：直接复用，不重复解密。
            reused = _write(
                os.path.join(wb.INBOUND_DIR, "images", chat + "_77.jpg"),
                b"\xff\xd8\xff\xe0demo")
            p = wb.反查并落盘引用图(
                FakeDB(77), None, chat, keys, inbound_dir=wb.INBOUND_DIR)
            assert p == reused
            wb._引用图缓存.clear()
            wb._引用图缓存已加载 = False
            assert wb.找引用图(svrid, chat=chat) == reused

            # 2) 没有现成文件：用已就绪密钥按 svrid 取到 local_id 后解密落盘。
            calls = []

            class FakeDL:
                _img_key = ("0123456789abcdef", 7)

                def download_image(self, user, local_id, save_dir=None,
                                   tier=None, shard=None, aes_key=None,
                                   xor_key=None):
                    calls.append((user, local_id, tier, shard, aes_key, xor_key))
                    return _write(
                        os.path.join(save_dir, "%s_%s.jpg" % (user, local_id)),
                        b"\xff\xd8\xff\xe0full")

            p2 = wb.反查并落盘引用图(
                FakeDB(78), FakeDL(), chat, keys, inbound_dir=wb.INBOUND_DIR)
            assert p2 and os.path.isfile(p2) and p2.endswith("_78.jpg")
            assert calls and calls[0][1] == 78
            assert calls[0][4:] == ("0123456789abcdef", 7)
            wb._引用图缓存.clear()
            wb._引用图缓存已加载 = False
            assert wb.找引用图(svrid, chat=chat) == p2
    finally:
        if old_env is None:
            os.environ.pop("DSH_HOME", None)
        else:
            os.environ["DSH_HOME"] = old_env
        wb._引用图缓存.clear()
        wb._引用图缓存.update(old_cache)
        wb._引用图缓存已加载 = old_loaded
        wb._引用图反查失败.clear()
        wb._设置引用图反查器(old_resolver)
        wb.INBOUND_DIR = old_inbound


def test_quote_image_reverse_lookup_degrades_without_throwing():
    import wechat_bridge as wb

    chat = "demo@chatroom"
    svrid = "3344556677889900112"
    keys = [svrid]
    old_env = os.environ.get("DSH_HOME")
    old_cache = dict(wb._引用图缓存)
    old_loaded = wb._引用图缓存已加载
    old_inbound = wb.INBOUND_DIR
    old_resolver = wb._引用图反查器
    try:
        with tempfile.TemporaryDirectory() as td:
            os.environ["DSH_HOME"] = td
            wb._引用图缓存.clear()
            wb._引用图缓存已加载 = False
            wb._引用图反查失败.clear()
            wb._设置引用图反查器(None)
            wb.INBOUND_DIR = os.path.join(td, "wechat-inbound")

            class NonImageDB:
                image_digest = ""
                cfg_dword = 0

                def _run_msg_query(self, _chat, _builder):
                    return [{
                        "local_id": 5, "local_type": 49,
                        "server_id": int(svrid), "shard": "s0", "sort_seq": 1,
                    }]

                def get_image_rows(self, _chat, limit=3000):
                    return []

            class BoomDB:
                def _run_msg_query(self, _chat, _builder):
                    raise RuntimeError("db busy")

                def get_image_rows(self, _chat, limit=3000):
                    raise RuntimeError("db busy")

            assert wb.反查并落盘引用图(
                NonImageDB(), None, chat, keys, inbound_dir=wb.INBOUND_DIR) == ""
            assert wb.反查并落盘引用图(
                BoomDB(), None, chat, keys, inbound_dir=wb.INBOUND_DIR) == ""

            # resolver 抛错：find 必须吞掉并返回空串。
            def _boom(_keys, chat=""):
                raise RuntimeError("boom")

            assert wb.找引用图([svrid], chat=chat, resolver=_boom, timeout=0.2) == ""

            # resolver 卡住：硬超时立即降级，不能拖住监听线程。
            def _slow(_keys, chat=""):
                time.sleep(0.3)
                return ""

            start = time.time()
            assert wb.找引用图(
                ["4455667788990011223"], chat=chat,
                resolver=_slow, timeout=0.05) == ""
            assert time.time() - start < 0.5
    finally:
        if old_env is None:
            os.environ.pop("DSH_HOME", None)
        else:
            os.environ["DSH_HOME"] = old_env
        wb._引用图缓存.clear()
        wb._引用图缓存.update(old_cache)
        wb._引用图缓存已加载 = old_loaded
        wb._引用图反查失败.clear()
        wb._设置引用图反查器(old_resolver)
        wb.INBOUND_DIR = old_inbound


def test_quote_image_reverse_lookup_warms_from_local_key_cache():
    """重启后内存密钥为空：应毫秒级读 image_keys.json 并成功解密落盘。"""
    import wechat_bridge as wb

    svrid = "6677889900112233445"
    chat = "demo@chatroom"
    keys = [svrid]
    old_env = os.environ.get("DSH_HOME")
    old_cache = dict(wb._引用图缓存)
    old_loaded = wb._引用图缓存已加载
    old_inbound = wb.INBOUND_DIR
    old_resolver = wb._引用图反查器
    old_key_cache = dict(wb._图片密钥本地缓存)
    try:
        with tempfile.TemporaryDirectory() as td:
            os.environ["DSH_HOME"] = td
            wb._引用图缓存.clear()
            wb._引用图缓存已加载 = False
            wb._引用图反查失败.clear()
            wb._图片密钥本地缓存.clear()
            wb._设置引用图反查器(None)
            wb.INBOUND_DIR = os.path.join(td, "wechat-inbound")
            workdir = os.path.join(td, "wa-work")
            os.makedirs(workdir, exist_ok=True)
            cache_file = os.path.join(workdir, "image_keys.json")
            with open(cache_file, "w", encoding="utf-8") as f:
                json.dump({"demo-account": "fedcba9876543210"}, f)

            class FakeDB:
                account = "demo-account"
                image_digest = ""
                cfg_dword = 7

                def _run_msg_query(self, _chat, _builder):
                    return [{
                        "local_id": 79, "local_type": 3,
                        "server_id": int(svrid), "shard": "s0", "sort_seq": 1,
                    }]

                def _shard_rows(self, _tables, _sql_ext, _params=()):
                    return []

                def get_image_rows(self, _chat, limit=3000):
                    return []

            FakeDB.workdir = workdir

            calls = []

            class FakeDL:
                _img_key = None
                _image_key = None
                _xor_key = None

                def download_image(self, user, local_id, save_dir=None,
                                   tier=None, shard=None, aes_key=None,
                                   xor_key=None):
                    calls.append((user, local_id, tier, shard, aes_key, xor_key))
                    return _write(
                        os.path.join(save_dir, "%s_%s.jpg" % (user, local_id)),
                        b"\xff\xd8\xff\xe0cached")

            dl = FakeDL()
            p = wb.反查并落盘引用图(
                FakeDB(), dl, chat, keys, inbound_dir=wb.INBOUND_DIR)
            assert p and os.path.isfile(p) and p.endswith("_79.jpg")
            assert calls and calls[0][4:] == ("fedcba9876543210", 7)
            assert dl._img_key == ("fedcba9876543210", 7)
            assert dl._xor_key == 7
            assert wb._图片密钥本地缓存.get("demo-account") == (
                "fedcba9876543210", 7)
    finally:
        if old_env is None:
            os.environ.pop("DSH_HOME", None)
        else:
            os.environ["DSH_HOME"] = old_env
        wb._引用图缓存.clear()
        wb._引用图缓存.update(old_cache)
        wb._引用图缓存已加载 = old_loaded
        wb._引用图反查失败.clear()
        wb._设置引用图反查器(old_resolver)
        wb.INBOUND_DIR = old_inbound
        wb._图片密钥本地缓存.clear()
        wb._图片密钥本地缓存.update(old_key_cache)


def test_quote_image_reverse_lookup_degrades_when_local_key_cache_empty_or_boom():
    """本地缓存也没有 / 读取抛异常：保持纯文本降级，不卡顿、不抛出。"""
    import wechat_bridge as wb

    svrid = "7788990011223344556"
    chat = "demo@chatroom"
    keys = [svrid]
    old_env = os.environ.get("DSH_HOME")
    old_inbound = wb.INBOUND_DIR
    old_key_cache = dict(wb._图片密钥本地缓存)
    try:
        with tempfile.TemporaryDirectory() as td:
            os.environ["DSH_HOME"] = td
            wb.INBOUND_DIR = os.path.join(td, "wechat-inbound")
            wb._图片密钥本地缓存.clear()

            class FakeDB:
                account = ""
                workdir = ""
                image_digest = ""
                cfg_dword = 0

                def __init__(self, local_id):
                    self.local_id = local_id

                def _run_msg_query(self, _chat, _builder):
                    return [{
                        "local_id": self.local_id, "local_type": 3,
                        "server_id": int(svrid), "shard": "s0", "sort_seq": 1,
                    }]

                def _shard_rows(self, _tables, _sql_ext, _params=()):
                    return []

                def get_image_rows(self, _chat, limit=3000):
                    return []

            class FakeDL:
                _img_key = None
                _image_key = None
                _xor_key = None

                def download_image(self, *_a, **_k):
                    raise AssertionError("没有密钥时不该调用解密下载")

            start = time.time()
            assert wb.反查并落盘引用图(
                FakeDB(81), FakeDL(), chat, keys,
                inbound_dir=wb.INBOUND_DIR) == ""
            assert time.time() - start < 0.5

            # 缓存读取器自己抛异常也不能打断引用流程。
            with mock.patch.object(
                    wb, "_加载已缓存图片密钥",
                    side_effect=RuntimeError("cache boom")):
                start = time.time()
                assert wb.反查并落盘引用图(
                    FakeDB(82), FakeDL(), chat, keys,
                    inbound_dir=wb.INBOUND_DIR) == ""
                assert time.time() - start < 0.5
    finally:
        if old_env is None:
            os.environ.pop("DSH_HOME", None)
        else:
            os.environ["DSH_HOME"] = old_env
        wb.INBOUND_DIR = old_inbound
        wb._图片密钥本地缓存.clear()
        wb._图片密钥本地缓存.update(old_key_cache)


def test_describe_draft_value_redacts_content_and_reports_shape():
    """脱敏摘要只报长度/码点/粗分类，绝不回显正文。"""
    d = wx_window.describe_draft_value

    summary = d("你好")
    assert "len=2" in summary
    assert "nonblank=2" in summary
    assert "zw=0" in summary
    assert "head=U+4F60" in summary
    assert "tail=U+597D" in summary
    assert "kind=text" in summary
    assert "你" not in summary and "好" not in summary

    emoji = d("😀")
    assert "head=U+1F600" in emoji and "tail=U+1F600" in emoji
    assert "😀" not in emoji

    none_summary = d(None)
    assert "len=0" in none_summary
    assert "nonblank=0" in none_summary
    assert "kind=none" in none_summary

    empty = d("")
    assert "len=0" in empty and "nonblank=0" in empty
    assert "head=-" in empty and "tail=-" in empty and "kind=empty" in empty

    blank = d(" \t\n")
    assert "nonblank=0" in blank and "kind=blank" in blank

    hidden = d("\u200b\u200b")
    assert "zw=2" in hidden and "nonblank=0" in hidden
    assert "kind=invisible" in hidden
    assert "\u200b" not in hidden

    punct = d("。！")
    assert "kind=punct" in punct
    assert "。" not in punct and "！" not in punct

    control = d("\x00\x01")
    assert "kind=control" in control
    assert "\x00" not in control and "\x01" not in control

    child = d("\x00你好\x01")
    assert "kind=text" in child
    assert "你" not in child and "好" not in child

    class Boom:
        def __str__(self):
            raise RuntimeError("boom")

    bad = d(Boom())
    assert "kind=unknown" in bad


def test_wx_window_popout_read_none_does_not_use_empty_shortcut():
    """UIA 读不到 Value（None）时，绝不能把「空框」当成微信已发出。"""

    class FakeVP:
        def __init__(self):
            self.Value = ""

        def SetValue(self, value):
            self.Value = value

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self):
            self.pattern = FakeVP()
            self.keys = []

        def GetValuePattern(self):
            return self.pattern

        def SendKeys(self, keys, waitTime=0.05):
            self.keys.append(keys)

        def Exists(self, *_a, **_k):
            return True

    edit = FakeEdit()
    fake_auto, fake_win32con, fake_win32gui, fake_ctypes = _popout_test_fakes(edit)

    def fake_post_enter(_hwnd, ed):
        # 回车后 UIA 突然读不到值：必须保守，不能当空框已发
        ed.pattern.Value = None
        return True

    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
        "ctypes": fake_ctypes,
    }), mock.patch.object(wx_window, "sink_window", lambda *_a, **_k: None):
        res = wx_window.send_via_popout_window(
            {"hwnd": 777, "title": "示例测试群",
             "class_name": "mmui::ChatSingleWindow"},
            "读不到值不能当已发", [], "示例测试群", "",
            allow_focus_fallback=False,
            cfg={"副屏常驻": False},
            wait_text_landed=lambda _seg, _t: False,
            already_sent=lambda _seg, _within=60: False,
            sleep=lambda _s: None,
            post_enter_fn=fake_post_enter,
            ime_active_fn=lambda: (False, ""),
            idle_ms_fn=lambda: 10000,
            foreground_fn=lambda _h: False,
            draft_fn=lambda _e: False,
            log=lambda *a: None,
        )
    assert res["ok"] is False
    assert res.get("need_focus") is True
    assert edit.keys == []


def test_resolve_bili_short_url_skips_non_bili_without_request():
    class _Boom:
        def open(self, *_a, **_k):
            raise AssertionError("非 B 站域名绝不能发请求")

    url = "http://127.0.0.1/x"
    assert wx_media.resolve_bili_short_url(url, opener=_Boom()) == url


def test_resolve_bili_short_url_follows_302_to_clean_bv_url():
    opener = _FakeShortOpener([
        "https://www.bilibili.com/video/BV1xx411c7mD?spm_id_from=333.999",
    ])
    assert wx_media.resolve_bili_short_url(
        "https://b23.tv/2L7u5Uf", opener=opener
    ) == "https://www.bilibili.com/video/BV1xx411c7mD"
    assert len(opener.calls) == 1
    # HEAD 只拿响应头，不下载正文
    assert opener.calls[0]["method"] == "HEAD"
    assert opener.calls[0]["url"] == "https://b23.tv/2L7u5Uf"


def test_resolve_bili_short_url_rejects_internal_redirect():
    opener = _FakeShortOpener(["http://127.0.0.1/admin"])
    short = "https://b23.tv/2L7u5Uf"
    assert wx_media.resolve_bili_short_url(short, opener=opener) == short
    assert len(opener.calls) == 1


def test_resolve_bili_short_url_stops_after_two_hops():
    opener = _FakeShortOpener([
        "https://b23.tv/hop1",
        "https://b23.tv/hop2",
        "https://www.bilibili.com/video/BV1xx411c7mD",
    ])
    short = "https://b23.tv/start"
    assert wx_media.resolve_bili_short_url(short, opener=opener) == short
    assert len(opener.calls) == 2


def test_resolve_bili_short_url_av_and_network_error_fallback():
    opener = _FakeShortOpener([
        "https://www.bilibili.com/video/av123456?p=2",
    ])
    assert wx_media.resolve_bili_short_url(
        "https://bili2233.cn/abc", opener=opener
    ) == "https://www.bilibili.com/video/av123456"

    class _Broken:
        def open(self, *_a, **_k):
            raise TimeoutError("boom")

    short = "https://b23.tv/2L7u5Uf"
    assert wx_media.resolve_bili_short_url(short, opener=_Broken()) == short


def test_bridge_expand_bili_short_links_in_text():
    import wechat_bridge as wb

    canonical = "https://www.bilibili.com/video/BV1xx411c7mD"
    with mock.patch.object(
            wb, "resolve_bili_short_url", lambda _url, **_kw: canonical):
        assert wb.展开B站短链("看这个 https://b23.tv/2L7u5Uf 笑死") == (
            "看这个 %s 笑死" % canonical)
        # 没有 scheme、后面紧跟中文标点也能正确展开并保留标点
        assert wb.展开B站短链("b23.tv/abc，好看") == canonical + "，好看"
        # 失败时原样保留，不破坏正文
    with mock.patch.object(
            wb, "resolve_bili_short_url",
            lambda url, **_kw: url):
        raw = "https://b23.tv/2L7u5Uf 打不开"
        assert wb.展开B站短链(raw) == raw


def test_quote_refmsg_timestamp_md5_is_sticker():
    import wechat_bridge as wb

    md5 = "0123456789abcdef0123456789abcdef"
    raw = (
        "<msg><appmsg><type>57</type><refermsg><type>47</type>"
        "<content>1796065942369:0:%s</content>"
        "</refermsg></appmsg></msg>"
    ) % md5
    text, fps = wb.引用正文(raw)
    assert text == "引用了一个表情包"
    assert fps == [md5]

    # 即使没有 type=47，时间戳:md5 格式本身也足以识别为表情包
    raw2 = raw.replace("<type>47</type>", "")
    text2, fps2 = wb.引用正文(raw2)
    assert text2 == "引用了一个表情包"
    assert fps2 == [md5]


def test_quote_escaped_card_xml_extracts_title():
    import html as _html

    import wechat_bridge as wb

    inner = (
        "<msg><appmsg><type>5</type>"
        "<title>B 站视频：猫猫 &amp; 狗狗</title>"
        "<url>https://www.bilibili.com/video/BV1xx411c7mD</url>"
        "</appmsg></msg>"
    )
    raw = (
        "<msg><appmsg><type>57</type><refermsg><type>49</type>"
        "<content>%s</content></refermsg></appmsg></msg>"
    ) % _html.escape(inner)
    text, fps = wb.引用正文(raw)
    assert text == "[卡片] B 站视频：猫猫 & 狗狗 链接：https://www.bilibili.com/video/BV1xx411c7mD"
    assert fps == []


def test_bili_url_from_card_ignores_paid_and_non_bili_aid():
    # 普通卡片的 paid=5 绝不能变成 B 站 av5
    assert wx_media.bili_url_from_card(
        {"url": "https://shop.example/item?paid=5"}) == ""
    assert wx_media.bili_url_from_card(
        {"pagepath": "pages/shop?paid=5"}) == ""
    # 非 B 站域名的 aid 也不猜
    assert wx_media.bili_url_from_card(
        {"url": "https://example.com/?aid=5"}) == ""
    # pagepath 里的 aid 才可信
    assert wx_media.bili_url_from_card(
        {"pagepath": "pages/video?aid=456"}) == (
            "https://www.bilibili.com/video/av456")
    # 明确 B 站域名上下文里的 aid 也可信
    assert wx_media.bili_url_from_card(
        {"url": "https://www.bilibili.com/video?aid=456"}) == (
            "https://www.bilibili.com/video/av456")
    # BV 边界：前后粘连字母数字不认，独立 BV 才认
    assert wx_media.bili_url_from_card(
        {"title": "xBV1ds11zQEJoy"}) == ""
    assert wx_media.bili_url_from_card(
        {"title": "看 BV1ds11zQEJo 这个"}) == (
            "https://www.bilibili.com/video/BV1ds11zQEJo")


def test_wx_window_should_defer_focus_action_thresholds_and_grace():
    # 中文输入/思考停顿 2.5s：仍算在打字，绝不抢焦点
    defer, why = wx_window.should_defer_focus_action(
        False, 2500, False, typing_threshold_ms=4000)
    assert defer is True and "2500ms" in why
    # 停手满 4s 才放行
    assert wx_window.should_defer_focus_action(
        False, 4000, False, typing_threshold_ms=4000)[0] is False
    # 输入法组合永远优先
    assert wx_window.should_defer_focus_action(
        True, 99999, True, typing_threshold_ms=4000)[0] is True
    # 自身发送宽限只对「目标子窗在前台」生效；主人在主窗/别的窗口打字时无效
    assert wx_window.should_defer_focus_action(
        False, 500, True, typing_threshold_ms=4000,
        since_self_send_ms=1000)[0] is False
    assert wx_window.should_defer_focus_action(
        False, 500, False, typing_threshold_ms=4000,
        since_self_send_ms=1000)[0] is True


def test_wx_window_should_defer_fastpath_slow_pause_and_target_grace():
    # 非微信前台：旧默认 1500ms 会放行 2.5s 的思考停顿，现在默认 4000ms 必须延后
    active, _why = wx_window.should_defer_fastpath(
        False, 2500, False, fast_idle_ms=4000)
    assert active is True
    assert wx_window.should_defer_fastpath(
        False, 4500, False, fast_idle_ms=4000)[0] is False
    # 自身发送宽限必须要求目标子窗在前台；主人在微信主窗打字时不能吞掉 idle
    assert wx_window.should_defer_fastpath(
        False, 500, True, since_self_send_ms=1000,
        fg_is_target=False)[0] is True
    assert wx_window.should_defer_fastpath(
        False, 500, True, since_self_send_ms=1000,
        fg_is_target=True)[0] is False


def test_wx_window_popout_focus_guard_blocks_sendkeys_when_typing_resumes():
    """门禁通过后主人刚开始打字：SetValue 后复检必须拦下 SendKeys 并清掉自身残留。"""
    class FakeVP:
        def __init__(self, value=""):
            self.Value = value

        def SetValue(self, value):
            self.Value = value

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self):
            self.pattern = FakeVP("")
            self.keys = []
            self.focus_calls = []

        def GetValuePattern(self):
            return self.pattern

        def SendKeys(self, keys, waitTime=0.05):
            self.keys.append(keys)

        def SetFocus(self):
            self.focus_calls.append(1)

        def Exists(self, *_a, **_k):
            return True

    wx_window.forget_popout_residue(777)
    edit = FakeEdit()
    fake_auto, fake_win32con, fake_win32gui, fake_ctypes = _popout_test_fakes(edit)
    # 第一次读 idle 是 5s（写入门禁放行），真正抢焦点前复检时主人已开始打字（300ms）
    idle_values = iter([5000, 300, 300, 300])

    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
        "ctypes": fake_ctypes,
    }), mock.patch.object(wx_window, "sink_window", lambda *_a, **_k: None):
        res = wx_window.send_via_popout_window(
            {"hwnd": 777, "title": "示例测试群",
             "class_name": "mmui::ChatSingleWindow"},
            "写到一半主人开始打字", [], "示例测试群", "",
            cfg={"副屏常驻": False},
            split_text=lambda _text: ["写到一半主人开始打字"],
            wait_text_landed=lambda _seg, _t: True,
            post_enter_fn=lambda _h, _e: False,
            ime_active_fn=lambda: (False, ""),
            idle_ms_fn=lambda: next(idle_values, 300),
            foreground_fn=lambda _h: True,
            draft_fn=lambda _e: False,
            sleep=lambda _s: None,
            log=lambda *_a: None,
        )
    assert res["ok"] is False and res.get("defer") is True
    assert res.get("defer_kind") == "typing"
    # 最关键：绝不调用 SetFocus / SendKeys（它们会抢走主人正在打字的焦点）
    assert edit.focus_calls == []
    assert edit.keys == []
    # 已写入的自身残留用 ValuePattern 安全清掉，不留给下一轮当主人草稿
    assert edit.pattern.Value == ""
    assert wx_window.popout_self_residue(777) == ""


def test_wx_window_popout_self_residue_across_calls_clears_and_sends():
    """上一轮失败留下的自身残字：下一轮必须认得出、清得掉，不能锁死队列。"""
    class FakeVP:
        def __init__(self, value=""):
            self.Value = value

        def SetValue(self, value):
            self.Value = value

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self, value):
            self.pattern = FakeVP(value)
            self.keys = []

        def GetValuePattern(self):
            return self.pattern

        def SendKeys(self, keys, waitTime=0.05):
            self.keys.append(keys)

        def Exists(self, *_a, **_k):
            return True

    residue = "上一轮没发出去的残留"
    wx_window.remember_popout_residue(777, residue)
    edit = FakeEdit(residue)
    fake_auto, fake_win32con, fake_win32gui, fake_ctypes = _popout_test_fakes(edit)

    def _post_enter(_hwnd, ed):
        ed.pattern.Value = ""
        return True

    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
        "ctypes": fake_ctypes,
    }), mock.patch.object(wx_window, "sink_window", lambda *_a, **_k: None):
        res = wx_window.send_via_popout_window(
            {"hwnd": 777, "title": "示例测试群",
             "class_name": "mmui::ChatSingleWindow"},
            "这一轮的新对话", [], "示例测试群", "",
            allow_focus_fallback=False,
            cfg={"副屏常驻": False},
            split_text=lambda _text: ["这一轮的新对话"],
            wait_text_landed=lambda _seg, _t: True,
            post_enter_fn=_post_enter,
            ime_active_fn=lambda: (False, ""),
            idle_ms_fn=lambda: 5000,
            foreground_fn=lambda _h: False,
            draft_fn=lambda _e: False,
            sleep=lambda _s: None,
            log=lambda *_a: None,
        )
    assert res["ok"] is True and not res.get("defer")
    assert edit.pattern.Value == ""
    assert wx_window.popout_self_residue(777) == ""


def test_wx_window_popout_own_residue_plus_user_text_is_cleared_after_gate():
    """自身残字 + 补字：idle 门禁已过时按残留清掉并继续，不能锁死队列。"""
    class FakeVP:
        def __init__(self, value):
            self.Value = value

        def SetValue(self, value):
            self.Value = value

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self, value):
            self.pattern = FakeVP(value)
            self.keys = []

        def GetValuePattern(self):
            return self.pattern

        def SendKeys(self, keys, waitTime=0.05):
            self.keys.append(keys)

        def Exists(self, *_a, **_k):
            return True

    residue = "上一轮没发出去的残留"
    mixed = residue + "主人补的字"
    wx_window.remember_popout_residue(777, residue)
    edit = FakeEdit(mixed)
    fake_auto, fake_win32con, fake_win32gui, fake_ctypes = _popout_test_fakes(edit)
    post_calls = []

    def _post_enter(h, ed):
        post_calls.append(h)
        ed.pattern.Value = ""
        return True

    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
        "ctypes": fake_ctypes,
    }), mock.patch.object(wx_window, "sink_window", lambda *_a, **_k: None):
        res = wx_window.send_via_popout_window(
            {"hwnd": 777, "title": "示例测试群",
             "class_name": "mmui::ChatSingleWindow"},
            "新消息", [], "示例测试群", "",
            allow_focus_fallback=False,
            cfg={"副屏常驻": False},
            split_text=lambda _text: ["新消息"],
            wait_text_landed=lambda _seg, _t: True,
            post_enter_fn=_post_enter,
            ime_active_fn=lambda: (False, ""),
            idle_ms_fn=lambda: 10000,
            foreground_fn=lambda _h: False,
            draft_fn=lambda _e: False,
            sleep=lambda _s: None,
            log=lambda *_a: None,
        )
    assert res["ok"] is True and not res.get("defer")
    assert edit.pattern.Value == ""
    assert post_calls == [777]
    assert edit.keys == []
    wx_window.forget_popout_residue(777)


def test_wx_window_clear_popout_input_guard_blocks_keyboard_focus():
    class FakeVP:
        Value = "清不掉的草稿"

        def SetValue(self, _value):
            # 模拟控件不支持 ValuePattern 清空
            return None

    class FakeEdit:
        def __init__(self):
            self.focus_calls = []
            self.keys = []

        def GetValuePattern(self):
            return FakeVP()

        def SetFocus(self):
            self.focus_calls.append(1)

        def SendKeys(self, keys, waitTime=0.05):
            self.keys.append(keys)

    edit = FakeEdit()
    assert wx_window.clear_popout_input(edit, guard=lambda: False) is False
    assert edit.focus_calls == [] and edit.keys == []


def test_wx_window_popout_residue_cleanup_rechecks_idle_before_keyboard():
    """清残留需要键盘时，清框前复检发现主人又开始打字 → 仍绝不抢焦点。"""
    class FakeVP:
        def __init__(self):
            self.Value = "之前留下的残留"

        def SetValue(self, _value):
            # 模拟 ValuePattern 清空失败
            return None

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self):
            self.pattern = FakeVP()
            self.focus_calls = []
            self.keys = []

        def GetValuePattern(self):
            return self.pattern

        def SendKeys(self, keys, waitTime=0.05):
            self.keys.append(keys)

        def SetFocus(self):
            self.focus_calls.append(1)

        def Exists(self, *_a, **_k):
            return True

    wx_window.forget_popout_residue(777)
    edit = FakeEdit()
    fake_auto, fake_win32con, fake_win32gui, fake_ctypes = _popout_test_fakes(edit)
    idle_values = iter([5000, 300, 300, 300])

    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
        "ctypes": fake_ctypes,
    }), mock.patch.object(wx_window, "sink_window", lambda *_a, **_k: None):
        res = wx_window.send_via_popout_window(
            {"hwnd": 777, "title": "示例测试群",
             "class_name": "mmui::ChatSingleWindow"},
            "新消息", [], "示例测试群", "",
            cfg={"副屏常驻": False},
            split_text=lambda _text: ["新消息"],
            wait_text_landed=lambda _seg, _t: True,
            post_enter_fn=lambda _h, _e: True,
            ime_active_fn=lambda: (False, ""),
            idle_ms_fn=lambda: next(idle_values, 300),
            foreground_fn=lambda _h: True,
            draft_fn=lambda _e: False,
            sleep=lambda _s: None,
            log=lambda *_a: None,
        )
    assert res["ok"] is False and res.get("defer") is True
    assert edit.focus_calls == [] and edit.keys == []
    assert edit.pattern.Value == "之前留下的残留"


def test_wx_window_popout_read_none_does_not_lock_queue():
    """独立子窗读不到 Value（None）时，门禁过后直接推进发送，不再无限 defer。"""
    class FakeVP:
        def __init__(self):
            self.Value = None
            self.written = None

        def SetValue(self, value):
            # 模拟控件：能写入但 UIA 始终读不回值（Value 保持 None）
            self.written = value

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self):
            self.pattern = FakeVP()
            self.keys = []

        def GetValuePattern(self):
            return self.pattern

        def SendKeys(self, keys, waitTime=0.05):
            self.keys.append(keys)

        def Exists(self, *_a, **_k):
            return True

    wx_window.forget_popout_residue(777)
    edit = FakeEdit()
    fake_auto, fake_win32con, fake_win32gui, fake_ctypes = _popout_test_fakes(edit)
    post_calls = []

    def _post_enter(h, _ed):
        post_calls.append(h)
        return True

    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
        "ctypes": fake_ctypes,
    }), mock.patch.object(wx_window, "sink_window", lambda *_a, **_k: None):
        res = wx_window.send_via_popout_window(
            {"hwnd": 777, "title": "示例测试群",
             "class_name": "mmui::ChatSingleWindow"},
            "读不到也要推进", [], "示例测试群", "",
            allow_focus_fallback=False,
            cfg={"副屏常驻": False},
            split_text=lambda _text: ["读不到也要推进"],
            wait_text_landed=lambda _seg, _t: True,
            post_enter_fn=_post_enter,
            ime_active_fn=lambda: (False, ""),
            idle_ms_fn=lambda: 5000,
            foreground_fn=lambda _h: False,
            draft_fn=lambda _e: False,
            sleep=lambda _s: None,
            log=lambda *_a: None,
        )
    assert res["ok"] is True and not res.get("defer")
    assert post_calls == [777]
    assert edit.keys == []
    assert edit.pattern.written == "读不到也要推进"
    assert wx_window.popout_self_residue(777) == ""


def test_wx_ops_should_apply_pacing_delay_skips_retries_and_urgent():
    assert wx_ops.should_apply_pacing_delay(0, False) is True
    assert wx_ops.should_apply_pacing_delay(1, False) is False
    assert wx_ops.should_apply_pacing_delay(5, False) is False
    assert wx_ops.should_apply_pacing_delay(0, True) is False
    assert wx_ops.should_apply_pacing_delay("0", False) is True
    assert wx_ops.should_apply_pacing_delay("2", False) is False


def test_wx_ops_extract_heartbeat_commands():
    assert wx_ops.extract_heartbeat_commands(None) == []
    assert wx_ops.extract_heartbeat_commands({"ok": True}) == []
    cmds = wx_ops.extract_heartbeat_commands({
        "ok": True,
        "commands": [
            {"action": "repark_popouts", "payload": {"a": 1}},
            "  repark_popouts  ",
            {"action": ""},
            123,
        ],
    })
    assert len(cmds) == 2
    assert cmds[0] == {"action": "repark_popouts", "payload": {"a": 1}}
    assert cmds[1] == {"action": "repark_popouts", "payload": {}}


def test_wx_ops_normalize_block_rules_and_legacy_migration():
    # 老宿主无 屏蔽规则 字段时，自动从 屏蔽 / 黑名单 迁移并折叠内置系统号
    migrated = wx_ops.normalize_block_rules(
        None,
        legacy_blocked=["微信运动", "微信支付", "文件传输助手", "测试私聊"],
        legacy_blacklist={"测试群A": ["杠精1", "杠精2"]},
    )
    assert migrated == [
        {"type": "chat", "target": "文件传输助手", "mode": "block"},
        {"type": "chat", "target": "测试私聊", "mode": "block"},
        {"type": "user", "target": "杠精1", "chat": "测试群A", "mode": "diary_only"},
        {"type": "user", "target": "杠精2", "chat": "测试群A", "mode": "diary_only"},
    ]
    # 显式传空列表 [] 时不回读旧键
    assert wx_ops.normalize_block_rules([], legacy_blocked=["旧项"], legacy_blacklist={"群": ["人"]}) == []
    # 同键后项覆盖模式，保留展示 label
    dedup = wx_ops.normalize_block_rules([
        {"type": "user", "target": "wxid_u1", "chat": "全部", "mode": "diary_only", "label": "小红"},
        {"type": "user", "target": "wxid_u1", "chat": "*", "mode": "block", "label": "小红"},
    ])
    assert dedup == [{"type": "user", "target": "wxid_u1", "chat": "*", "mode": "block", "label": "小红"}]


def test_wx_ops_evaluate_block_rule_full_matrix():
    rules = wx_ops.normalize_block_rules([
        {"type": "chat", "target": "文件传输助手", "mode": "block"},
        {"type": "chat", "target": "潜水群", "mode": "diary_only"},
        {"type": "user", "target": "wxid_bad", "chat": "*", "mode": "block", "label": "拉黑哥"},
        {"type": "user", "target": "话痨", "chat": "哈基龙群", "mode": "diary_only"},
        # 同时命中 block 与 diary_only 时 block 优先
        {"type": "user", "target": "双规则人", "chat": "潜水群", "mode": "block"},
    ])
    # 1. 系统号开关
    assert wx_ops.evaluate_block_rule(rules, block_system=True, chat="微信运动") == "block"
    assert wx_ops.evaluate_block_rule(rules, block_system=False, chat="微信运动") == "allow"
    # 2. 会话规则：精确匹配 chat，绝不误伤同名群友
    assert wx_ops.evaluate_block_rule(rules, chat="文件传输助手", is_group=False) == "block"
    assert wx_ops.evaluate_block_rule(
        rules, chat="正常群", sender_name="文件传输助手", is_group=True) == "allow"
    assert wx_ops.evaluate_block_rule(
        rules, chat="潜水群", sender_name="普通群友", is_group=True) == "diary_only"
    # 3. 全局按人（按 wxid）：跨所有群与私聊均拦，对方改名不失效
    assert wx_ops.evaluate_block_rule(
        rules, chat="任意群", sender_name="改了新名字", sender_id="wxid_bad", is_group=True) == "block"
    assert wx_ops.evaluate_block_rule(
        rules, chat="改了新名字", chat_id="wxid_bad", sender_name="改了新名字", sender_id="wxid_bad",
        is_group=False) == "block"
    # 4. 指定群按人：只在该群拦，别的群与私聊放行
    assert wx_ops.evaluate_block_rule(
        rules, chat="哈基龙群", sender_name="话痨", is_group=True) == "diary_only"
    assert wx_ops.evaluate_block_rule(
        rules, chat="另一个群", sender_name="话痨", is_group=True) == "allow"
    assert wx_ops.evaluate_block_rule(
        rules, chat="话痨", sender_name="话痨", is_group=False) == "allow"
    # 5. 优先级：block > diary_only
    assert wx_ops.evaluate_block_rule(
        rules, chat="潜水群", sender_name="双规则人", is_group=True) == "block"


def test_put_image_for_paste_routes_animated_gif_and_falls_back():
    from PIL import Image
    with tempfile.TemporaryDirectory() as d:
        anim = os.path.join(d, "dance.gif")
        frames = [Image.new("RGB", (4, 4), (255, 0, 0)),
                  Image.new("RGB", (4, 4), (0, 255, 0))]
        frames[0].save(anim, save_all=True, append_images=frames[1:], duration=100, loop=0)

        single = os.path.join(d, "still.gif")
        Image.new("RGB", (4, 4), (0, 0, 255)).save(single, format="GIF")

        png = os.path.join(d, "pic.png")
        Image.new("RGB", (4, 4), (1, 2, 3)).save(png, format="PNG")

        calls = []
        orig_hdrop = wx_window.put_file_hdrop
        orig_dib = wx_window.put_image_dib
        try:
            wx_window.put_file_hdrop = lambda path, log=None: calls.append(("hdrop", path)) or True
            wx_window.put_image_dib = lambda path, log=None: calls.append(("dib", path)) or True

            assert wx_window.put_image_for_paste(anim) is True
            assert calls == [("hdrop", anim)]

            calls.clear()
            assert wx_window.put_image_for_paste(single) is True
            assert calls == [("dib", single)]

            calls.clear()
            assert wx_window.put_image_for_paste(png) is True
            assert calls == [("dib", png)]

            # CF_HDROP 失败时必须自动降级到 CF_DIB 发首帧，绝不丢图
            calls.clear()
            wx_window.put_file_hdrop = lambda path, log=None: calls.append(("hdrop", path)) or False
            assert wx_window.put_image_for_paste(anim) is True
            assert calls == [("hdrop", anim), ("dib", anim)]
        finally:
            wx_window.put_file_hdrop = orig_hdrop
            wx_window.put_image_dib = orig_dib


def test_put_file_hdrop_payload_structure():
    import ctypes
    import struct
    import types

    with tempfile.TemporaryDirectory() as d:
        gif_path = os.path.join(d, "测试动图.gif")
        _write(gif_path, b"GIF89a")

        allocs = {}
        freed = []
        clipboard_data = {}
        state = {"opened": False, "closed": False, "emptied": False, "fail_hdrop": False}

        class _FakeFn:
            def __init__(self, fn):
                self._fn = fn
                self.argtypes = None
                self.restype = None

            def __call__(self, *args):
                return self._fn(*args)

        def _galloc(_flags, size):
            buf = ctypes.create_string_buffer(size)
            addr = ctypes.addressof(buf)
            allocs[addr] = buf
            return addr

        def _glock(h):
            return h if h in allocs else 0

        def _gunlock(_h):
            return True

        def _gfree(h):
            freed.append(h)
            return 0

        def _open(_hwnd):
            state["opened"] = True
            return True

        def _empty():
            state["emptied"] = True
            clipboard_data.clear()
            return True

        def _set(fmt, h):
            if fmt == 15 and state["fail_hdrop"]:
                return 0
            clipboard_data[fmt] = allocs[h].raw
            return h

        def _close():
            state["closed"] = True
            return True

        def _reg(name):
            return 49404 if name == "Preferred DropEffect" else 0

        fake_u32 = types.SimpleNamespace(
            OpenClipboard=_FakeFn(_open),
            EmptyClipboard=_FakeFn(_empty),
            SetClipboardData=_FakeFn(_set),
            CloseClipboard=_FakeFn(_close),
            RegisterClipboardFormatW=_FakeFn(_reg),
        )
        fake_k32 = types.SimpleNamespace(
            GlobalAlloc=_FakeFn(_galloc),
            GlobalLock=_FakeFn(_glock),
            GlobalUnlock=_FakeFn(_gunlock),
            GlobalFree=_FakeFn(_gfree),
        )

        orig_u32 = wx_window._priv_user32
        orig_k32 = wx_window._priv_kernel32
        try:
            wx_window._priv_user32 = lambda: fake_u32
            wx_window._priv_kernel32 = lambda: fake_k32

            assert wx_window.put_file_hdrop(gif_path) is True
            assert state["opened"] and state["emptied"] and state["closed"]
            assert 15 in clipboard_data
            raw = clipboard_data[15]
            pfiles, x, y, fnc, fwide = struct.unpack("<IiiII", raw[:20])
            assert (pfiles, x, y, fnc, fwide) == (20, 0, 0, 0, 1)
            expected_path = os.path.abspath(gif_path).encode("utf-16le") + b"\x00\x00\x00\x00"
            assert raw[20:] == expected_path
            assert clipboard_data.get(49404) == struct.pack("<I", 1)

            # SetClipboardData 失败时释放句柄并关闭剪贴板
            state["fail_hdrop"] = True
            state["closed"] = False
            freed.clear()
            assert wx_window.put_file_hdrop(gif_path) is False
            assert state["closed"] is True
            # 预分配阶段同时分配 h_drop 与 h_eff，SetClipboardData(CF_HDROP) 失败时两者均需释放防泄漏
            assert len(freed) == 2
        finally:
            wx_window._priv_user32 = orig_u32
            wx_window._priv_kernel32 = orig_k32


def test_bridge_sent_image_types_include_animated_emoji():
    src = _read_bridge_combined_source()
    assert '_SENT_IMAGE_TYPES = ("图片", "动画表情")' in src
    assert "return put_image_for_paste(path, log" in src
    # 确认全部落库确认与引用登记均已统一走 is_sent_image_message（含动画表情与 appmsg type=8）
    assert src.count("is_sent_image_message(m)") >= 5


def test_wx_ops_is_master_rotate_command():
    assert wx_ops.is_master_rotate_command("/新会话") is True
    assert wx_ops.is_master_rotate_command("／换房") is True
    assert wx_ops.is_master_rotate_command("/NEW") is True
    assert wx_ops.is_master_rotate_command("@小鲸鱼\u2005/新会话 清空") is True
    assert wx_ops.is_master_rotate_command("@大肥鱼 /换房 全部 清空") is True
    assert wx_ops.is_master_rotate_command("/rotate all") is True
    assert wx_ops.is_master_rotate_command("新会话") is False
    assert wx_ops.is_master_rotate_command("今天要不要/新会话") is False
    assert wx_ops.is_master_rotate_command("/新会话 怎么用") is False
    assert wx_ops.is_master_rotate_command("") is False


def test_bili_opus_and_cv_url_normalization_and_short_resolve():
    # 1) clean_card_url 归一各类 B 站图文动态 / 专栏地址
    assert wx_media.clean_card_url("https://www.bilibili.com/opus/987654321012?spm_id_from=333") == "https://www.bilibili.com/opus/987654321012"
    assert wx_media.clean_card_url("https://m.bilibili.com/opus/987654321012/?foo=1") == "https://www.bilibili.com/opus/987654321012"
    assert wx_media.clean_card_url("https://t.bilibili.com/987654321012?tab=2") == "https://www.bilibili.com/opus/987654321012"
    assert wx_media.clean_card_url("https://m.bilibili.com/dynamic/987654321012?share=1") == "https://www.bilibili.com/opus/987654321012"
    assert wx_media.clean_card_url("https://www.bilibili.com/read/cv10000?from=web") == "https://www.bilibili.com/read/cv10000"
    assert wx_media.clean_card_url("https://www.bilibili.com/read/mobile?id=20480&spm=1") == "https://www.bilibili.com/read/cv20480"

    # 2) bili_url_from_card 支持小程序 pagepath 与 URL，不误伤非 B 站卡片
    assert wx_media.bili_url_from_card({
        "kind": "miniprogram",
        "sourcedisplayname": "哔哩哔哩",
        "pagepath": "pages/opus/opus?id=987654321012&share=1",
    }) == "https://www.bilibili.com/opus/987654321012"
    assert wx_media.bili_url_from_card({
        "kind": "miniprogram",
        "sourcedisplayname": "哔哩哔哩",
        "pagepath": "pages/article/article?id=10086",
    }) == "https://www.bilibili.com/read/cv10086"
    assert wx_media.bili_url_from_card({
        "kind": "miniprogram",
        "sourcedisplayname": "某外卖小程序",
        "pagepath": "pages/article/article?id=10086",
    }) == ""

    # 3) resolve_bili_short_url 展开图文与专栏短链，拦截外域跳转
    class _FakeResp:
        def __init__(self, loc):
            self.headers = {"Location": loc}

        def close(self):
            pass

    def _opener_opus(req, timeout=3.5):
        return _FakeResp("https://m.bilibili.com/opus/987654321012?share_source=copy_web")

    def _opener_cv(req, timeout=3.5):
        return _FakeResp("https://www.bilibili.com/read/cv10000?spm_id_from=333")

    def _opener_evil(req, timeout=3.5):
        return _FakeResp("https://evil.example.com/opus/987654321012")

    assert wx_media.resolve_bili_short_url("https://b23.tv/opTest1", opener=_opener_opus) == "https://www.bilibili.com/opus/987654321012"
    assert wx_media.resolve_bili_short_url("https://b23.tv/cvTest1", opener=_opener_cv) == "https://www.bilibili.com/read/cv10000"
    assert wx_media.resolve_bili_short_url("https://b23.tv/evilTest", opener=_opener_evil) == "https://b23.tv/evilTest"

    # 4) 确认 wechat_bridge.py 展开B站短链放行 opus 与 read/cv，且引用卡片保留链接并展开短链
    src = _read_bridge_combined_source()
    assert '"bilibili.com/opus/"' in src
    assert '"bilibili.com/read/cv"' in src
    assert "ref_card = parse_appmsg_xml(code)" in src
    assert 'ref_link = 展开B站短链(formatted.split(" 链接：", 1)[1].strip())' in src


def test_tieba_and_heybox_card_parsing_and_cover_support():
    # 1) 贴吧链接与小程序 pagepath 归一
    assert wx_media.clean_card_url("https://tieba.baidu.com/p/8000000000?share=1&fr=wechat") == "https://tieba.baidu.com/p/8000000000"
    assert wx_media.clean_card_url("https://wapp.baidu.com/mo/q/m?kz=8000000000&pn=1") == "https://tieba.baidu.com/p/8000000000"
    assert wx_media.tieba_url_from_card({
        "kind": "miniprogram",
        "summary": "[小程序] 贴吧热帖（百度贴吧）",
        "pagepath": "pages/pb/pb?tid=8000000000&fr=wx",
    }) == "https://tieba.baidu.com/p/8000000000"
    assert wx_media.tieba_url_from_card({
        "kind": "miniprogram",
        "summary": "[小程序] 普通商品（某商城）",
        "pagepath": "pages/pb/pb?tid=8000000000",
    }) == ""

    # 2) 小黑盒链接与小程序 pagepath 归一
    assert wx_media.clean_card_url("https://www.xiaoheihe.cn/bbs/post_share?link_id=123456789&share_from=wx") == "https://www.xiaoheihe.cn/app/bbs/link/123456789"
    assert wx_media.heybox_url_from_card({
        "kind": "miniprogram",
        "summary": "[小程序] Steam 史低汇总（小黑盒）",
        "pagepath": "pages/bbs/post?link_id=123456789&foo=bar",
    }) == "https://www.xiaoheihe.cn/app/bbs/link/123456789"

    # 3) 小黑盒 type=5 卡片保留长摘要（>60 字）与合法 max-c.com 封面，拒绝外域封面
    long_des = "这是一段超过六十个字的小黑盒帖子详细摘要内容" * 4
    hb_xml = f"""<msg><appmsg><type>5</type><title>今日 Steam 史低推荐</title><des>{long_des}</des>
    <url>https://www.xiaoheihe.cn/bbs/post_share?link_id=123456789&amp;utm=1</url>
    <thumburl>https://imgheybox.max-c.com/bbs/cover_demo.jpg</thumburl>
    <appinfo><appname>小黑盒</appname></appinfo></appmsg></msg>"""
    card = wx_media.parse_appmsg_xml(hb_xml)
    assert card["kind"] == "link"
    assert len(card["summary"]) > 100
    assert card["cover_url"] == "https://imgheybox.max-c.com/bbs/cover_demo.jpg"
    formatted = wx_media.format_card_content(card)
    assert "https://www.xiaoheihe.cn/app/bbs/link/123456789" in formatted

    # 非白名单封面不放行
    hb_bad_thumb = hb_xml.replace("https://imgheybox.max-c.com/bbs/cover_demo.jpg", "https://evil.example.com/x.jpg")
    card_bad = wx_media.parse_appmsg_xml(hb_bad_thumb)
    assert "cover_url" not in card_bad

    # 4) download_media_thumb 放行小黑盒官方图片 CDN
    assert wx_media._is_allowed_thumb_url("https://imgheybox.max-c.com/bbs/a.jpg") is True
    assert wx_media._is_allowed_thumb_url("https://cdn.xiaoheihe.cn/bbs/a.png") is True
    assert wx_media._is_allowed_thumb_url("https://evil.example.com/a.jpg") is False


def test_chatrecord_type19_restores_recorditem_messages():
    import html as _html

    inner = """<recordinfo><title>群聊的聊天记录</title><datalist count="4">
      <dataitem datatype="1"><sourcename>张三</sourcename><sourcetime>2026-12-05 18:01</sourcetime><datadesc>今晚八点打本</datadesc></dataitem>
      <dataitem datatype="2"><sourcename>李四</sourcename><sourcetime>2026-12-05 18:02</sourcetime><datadesc></datadesc></dataitem>
      <dataitem datatype="5"><sourcename>王五</sourcename><sourcetime>2026-12-05 18:03</sourcetime><datatitle>攻略贴</datatitle><link>https://tieba.baidu.com/p/8000000000?share=1</link></dataitem>
      <dataitem datatype="3"><sourcename>赵六</sourcename><sourcetime>18:04</sourcetime></dataitem>
    </datalist></recordinfo>"""
    xml = f"<msg><appmsg><type>19</type><title>群聊的聊天记录</title><des>张三: 今晚八点打本</des><recorditem>{_html.escape(inner)}</recorditem></appmsg></msg>"
    card = wx_media.parse_appmsg_xml(xml)
    assert card["kind"] == "chatrecord"
    assert card["items_count"] == 4
    assert "张三(12-05 18:01)：今晚八点打本" in card["summary"]
    assert "李四(12-05 18:02)：[图片]" in card["summary"]
    assert "王五(12-05 18:03)：[链接：攻略贴] https://tieba.baidu.com/p/8000000000" in card["summary"]
    assert "赵六(18:04)：[语音]" in card["summary"]

    # 无 <recorditem> 时保持旧行为零破坏
    legacy_xml = "<msg><appmsg><type>19</type><title>聊天记录</title><des>张三: 你好</des></appmsg></msg>"
    legacy_card = wx_media.parse_appmsg_xml(legacy_xml)
    assert legacy_card["summary"] == "[聊天记录] 聊天记录｜张三: 你好"


def test_keepalive_parks_popouts_even_when_main_window_hidden():
    src = _read_bridge_combined_source()
    start = src.index("def _uia_保活线程():")
    end = src.index("def _框里的字():", start)
    fn_src = src[start:end]
    # park_popout_windows 必须在检测主窗 `可见` 之前执行
    assert fn_src.index("park_popout_windows(CFG, log)") < fn_src.index("if 可见:")
    assert "time.sleep(30)" in fn_src or "_stop_event.wait(30)" in fn_src


def test_wx_window_pure_bg_mention_matching_and_fallback():
    import types
    from unittest import mock

    # 1) pick_mention_candidate_index：精确 > 忽略大小写 > 唯一包含；多候选重名拒绝
    assert wx_window.pick_mention_candidate_index(["张三", "李四", "王五"], "李四") == 1
    assert wx_window.pick_mention_candidate_index(["Alice", "Bob"], ["alice"]) == 0
    assert wx_window.pick_mention_candidate_index(["群友小明", "小红"], "小明") == 0
    # 多个候选都包含"小" → 拒绝返回 -1，绝不误选
    assert wx_window.pick_mention_candidate_index(["小明", "小红"], "小") == -1
    assert wx_window.pick_mention_candidate_index(["小明", "小红"], "不存在") == -1

    # 2) compose_mentions_fallback_text：降级自然喊名且不重复
    assert wx_window.compose_mentions_fallback_text([["群名片甲", "备注甲"]], "到点提醒啦") == "群名片甲，到点提醒啦"
    assert wx_window.compose_mentions_fallback_text(["张三"], "张三，开会啦") == "张三，开会啦"
    assert wx_window.compose_mentions_fallback_text(["张三", "李四"], "打本了") == "张三、李四，打本了"

    # 3) send_via_popout_window 接入纯后台真 @：成功不走 SetValue，失败自动降级自然喊名
    class FakeVP:
        def __init__(self):
            self.Value = ""
            self.set_values = []

        def SetValue(self, v):
            self.Value = v
            self.set_values.append(v)

    class FakeEdit:
        def __init__(self):
            self.pattern = FakeVP()

        def GetValuePattern(self):
            return self.pattern

        def Exists(self, *_a, **_k):
            return True

    class FakeRoot:
        ClassName = "mmui::ChatSingleWindow"
        AutomationId = "ChatSingleWindow-1"
        Name = "示例测试群"

        def __init__(self, edit):
            self._edit = edit

        def EditControl(self, AutomationId=None):
            return self._edit if AutomationId == "chat_input_field" else None

        def GetChildren(self):
            return []

    class FakeUser32:
        def GetForegroundWindow(self):
            return 999

        def IsWindow(self, _h):
            return True

    fake_ctypes = types.SimpleNamespace(windll=types.SimpleNamespace(user32=FakeUser32()))
    fake_win32con = types.SimpleNamespace(SW_SHOWNOACTIVATE=4)
    fake_win32gui = types.SimpleNamespace(
        IsWindow=lambda _h: True,
        IsIconic=lambda _h: False,
        IsWindowVisible=lambda _h: True,
        GetWindowText=lambda _h: "示例测试群",
        ShowWindow=lambda *_a: None,
    )

    # 场景 A：真 @ 写入成功，拆两条气泡时仅首条触发真 @
    edit_a = FakeEdit()
    at_calls = []
    posts = []

    def _ok_write_mentions(hwnd, ed, m_specs, seg, log=None, sleep=None):
        at_calls.append((hwnd, m_specs, seg))
        ed.pattern.Value = "\ufffc" + seg
        return True

    def _post_enter(h, ed):
        posts.append((h, ed.pattern.Value))
        ed.pattern.Value = ""
        return True

    fake_auto = types.SimpleNamespace(ControlFromHandle=lambda _h: FakeRoot(edit_a))
    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
        "ctypes": fake_ctypes,
    }):
        res_a = wx_window.send_via_popout_window(
            {"hwnd": 888, "title": "示例测试群", "class_name": "mmui::ChatSingleWindow"},
            "第一句\n第二句", [], "示例测试群", "",
            allow_focus_fallback=False,
            cfg={"副屏常驻": False},
            split_text=lambda t: t.split("\n"),
            wait_text_landed=lambda _seg, _t: True,
            sleep=lambda _s: None,
            log=lambda *_a: None,
            ime_active_fn=lambda: (False, ""),
            idle_ms_fn=lambda: 5000,
            foreground_fn=lambda _h: False,
            draft_fn=lambda _e: False,
            post_enter_fn=_post_enter,
            mentions=[["李四"]],
            write_mentions_fn=_ok_write_mentions,
        )
    assert res_a["ok"] is True
    assert len(at_calls) == 1 and at_calls[0][2] == "第一句"
    assert posts[0][1] == "\ufffc第一句"
    assert posts[1][1] == "第二句"
    assert edit_a.pattern.set_values == ["第二句"]

    # 场景 B：真 @ 未命中返回 False → 自动降级为「李四，到点啦」走 SetValue 发出
    edit_b = FakeEdit()
    posts_b = []

    def _post_enter_b(h, ed):
        posts_b.append(ed.pattern.Value)
        ed.pattern.Value = ""
        return True

    fake_auto_b = types.SimpleNamespace(ControlFromHandle=lambda _h: FakeRoot(edit_b))
    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto_b,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
        "ctypes": fake_ctypes,
    }):
        res_b = wx_window.send_via_popout_window(
            {"hwnd": 888, "title": "示例测试群", "class_name": "mmui::ChatSingleWindow"},
            "到点啦", [], "示例测试群", "",
            allow_focus_fallback=False,
            cfg={"副屏常驻": False},
            split_text=lambda t: [t],
            wait_text_landed=lambda _seg, _t: True,
            sleep=lambda _s: None,
            log=lambda *_a: None,
            ime_active_fn=lambda: (False, ""),
            idle_ms_fn=lambda: 5000,
            foreground_fn=lambda _h: False,
            draft_fn=lambda _e: False,
            post_enter_fn=_post_enter_b,
            mentions=[["李四"]],
            write_mentions_fn=lambda *_a, **_k: False,
        )
    assert res_b["ok"] is True
    assert posts_b == ["李四，到点啦"]


def test_convert_static_png_to_sticker_gif_dual_and_single_frame_with_cache():
    """静态透明 PNG 按需转标准 GIF：双帧模式 n_frames==2、保留透明、命中哈希缓存，单帧模式 n_frames==1。"""
    try:
        from PIL import Image
    except ImportError:
        return
    with tempfile.TemporaryDirectory() as td:
        src = os.path.join(td, "whale_alpha.png")
        cache_dir = os.path.join(td, "gif-cache")
        img = Image.new("RGBA", (420, 420), (0, 0, 0, 0))
        for x in range(100, 320):
            for y in range(100, 320):
                img.putpixel((x, y), (40, 140, 230, 255))
        img.save(src, format="PNG")

        out1, tmp1 = wx_media.prepare_image_for_paste(
            src, as_sticker=True, dual_frame=True, cache_dir=cache_dir,
        )
        assert out1 and out1.lower().endswith(".gif")
        assert tmp1 is None  # 缓存文件不作为临时文件误删
        with Image.open(out1) as g:
            assert g.format == "GIF"
            assert int(getattr(g, "n_frames", 1)) == 2
            assert max(g.size) <= 320
            assert "transparency" in g.info

        # 第二次转换直接命中缓存（路径与 mtime 不变）
        mt1 = os.path.getmtime(out1)
        out2, tmp2 = wx_media.prepare_image_for_paste(
            src, as_sticker=True, dual_frame=True, cache_dir=cache_dir,
        )
        assert out2 == out1 and tmp2 is None
        assert os.path.getmtime(out2) == mt1

        # 单帧模式生成 n_frames == 1
        out_single, tmp_single = wx_media.prepare_image_for_paste(
            src, as_sticker=True, dual_frame=False, cache_dir=cache_dir,
        )
        assert out_single and out_single != out1 and tmp_single is None
        with Image.open(out_single) as g1:
            assert g1.format == "GIF"
            assert int(getattr(g1, "n_frames", 1)) == 1


def test_convert_animated_webp_to_gif_preserves_animation():
    """多帧动画 WebP 无论是普通发图还是表情包发图，均自动转成多帧动画 GIF。"""
    try:
        from PIL import Image
    except ImportError:
        return
    with tempfile.TemporaryDirectory() as td:
        src = os.path.join(td, "anim.webp")
        f1 = Image.new("RGBA", (120, 120), (255, 60, 60, 255))
        f2 = Image.new("RGBA", (120, 120), (60, 200, 90, 255))
        try:
            f1.save(src, format="WEBP", save_all=True, append_images=[f2], duration=120, loop=0)
        except Exception:
            return
        assert wx_media.is_animated_webp(src) is True
        out, tmp = wx_media.prepare_image_for_paste(src, as_sticker=False)
        try:
            assert out and out.lower().endswith(".gif")
            assert wx_media.is_animated_gif(out) is True
        finally:
            if tmp and os.path.isfile(tmp):
                os.unlink(tmp)


def test_is_static_meme_candidate_filters_long_screenshots_and_allows_memes():
    """静态梗图判断：放行方图/短图，过滤长截图和超大分辨率照片。"""
    try:
        from PIL import Image
    except ImportError:
        return
    with tempfile.TemporaryDirectory() as td:
        meme_p = os.path.join(td, "meme.png")
        Image.new("RGB", (360, 320), (200, 180, 160)).save(meme_p, format="PNG")
        assert wx_media.is_static_meme_candidate(meme_p) is True

        long_shot = os.path.join(td, "long.png")
        Image.new("RGB", (400, 1200), (255, 255, 255)).save(long_shot, format="PNG")
        assert wx_media.is_static_meme_candidate(long_shot) is False

        big_photo = os.path.join(td, "big.jpg")
        Image.new("RGB", (2000, 1500), (100, 100, 100)).save(big_photo, format="JPEG")
        assert wx_media.is_static_meme_candidate(big_photo) is False


def test_put_image_for_paste_allows_static_gif_when_as_sticker():
    """单帧 GIF：allow_static_gif=False 回落 CF_DIB；allow_static_gif=True 走 CF_HDROP 原生表情气泡。"""
    try:
        from PIL import Image
    except ImportError:
        return
    with tempfile.TemporaryDirectory() as td:
        p = os.path.join(td, "single.gif")
        Image.new("RGB", (120, 120), (30, 150, 220)).save(p, format="GIF")
        assert wx_media.is_animated_gif(p) is False

        calls = []
        with mock.patch.object(wx_window, "put_file_hdrop", lambda path, log=None: (calls.append(("hdrop", path)), True)[1]), \
                mock.patch.object(wx_window, "put_image_dib", lambda path, log=None: (calls.append(("dib", path)), True)[1]):
            assert wx_window.put_image_for_paste(p, allow_static_gif=False) is True
            assert wx_window.put_image_for_paste(p, allow_static_gif=True) is True
        assert calls == [("dib", p), ("hdrop", p)]


def test_bg_clear_edit_box_never_sends_esc_to_chat_window():
    """回归防线：_bg_clear_edit_box 绝不能向独立子窗句柄发 VK_ESCAPE(0x1B)，否则会关掉微信子窗。"""
    import types

    posted = []

    class FakeUser32:
        def IsWindow(self, h):
            return h == 7777

        def IsWindowVisible(self, h):
            return h == 7777

        def PostMessageW(self, hwnd, msg, wp, lp):
            posted.append((hwnd, msg, wp))
            return 1

    class FakeVP:
        def __init__(self):
            self.val = "@大酱法师"

        def SetValue(self, v):
            self.val = v

    class FakeEdit:
        def __init__(self):
            self.vp = FakeVP()

        def GetValuePattern(self):
            return self.vp

    edit = FakeEdit()
    fake_ctypes = types.SimpleNamespace(windll=types.SimpleNamespace(user32=FakeUser32()))
    with mock.patch.dict(sys.modules, {"ctypes": fake_ctypes}), \
            mock.patch.object(wx_window, "read_control_value", lambda _e: edit.vp.val):
        # 1) 无浮层时：绝不对子窗 9999 发任何 0x1B
        ok1 = wx_window._bg_clear_edit_box(9999, edit, sleep=lambda _s: None)
        assert ok1 is True
        assert all(not (h == 9999 and wp == 0x1B) for (h, _m, wp) in posted)
        assert edit.vp.val == ""

        # 2) 传入存活浮层 7777 时：只对浮层 7777 发 0x1B，绝不对子窗 9999 发 0x1B
        posted.clear()
        edit.vp.val = "@test"
        ok2 = wx_window._bg_clear_edit_box(9999, edit, sleep=lambda _s: None, popup_hwnds=[7777])
        assert ok2 is True
        assert any(h == 7777 and wp == 0x1B for (h, _m, wp) in posted)
        assert all(not (h == 9999 and wp == 0x1B) for (h, _m, wp) in posted)


def test_main_window_image_send_allows_recent_self_input_grace():
    """回归防线：主窗发图前复检必须允许 _可动键盘(允许自身=True)，防止 open_chat 重置 idle 后自锁。"""
    src = _read_bridge_combined_source()
    assert "not (_用户已停手() or _可动键盘(允许自身=True))" in src
    # 回归防线：send_one 查群名片映射必须用 chat_id(@chatroom) 而非中文群名 chat
    assert "card_map = 群名片映射(room_key)" in src
    assert "card_map = 群名片映射(chat)" not in src


def test_plan_missing_popouts_dedup_already_and_blocked():
    existing = [
        {"hwnd": 1001, "title": "示例群A", "automation_id": "ChatSingleWindow100@chatroom"},
    ]
    targets = [
        {"chat": "示例群A", "chat_id": "100@chatroom", "aliases": []},
        {"chat": "示例群A重复", "chat_id": "100@chatroom", "aliases": []},
        {"chat": "示例群B", "chat_id": "200@chatroom", "aliases": ["别名B"]},
        {"chat": "文件传输助手", "chat_id": "filehelper", "aliases": []},
    ]
    plan = wx_window.plan_missing_popouts(
        targets,
        existing,
        blocked_fn=lambda c, cid: cid == "filehelper" or c == "文件传输助手",
    )
    assert [x["chat"] for x in plan["already"]] == ["示例群A"]
    assert plan["already"][0]["hwnd"] == 1001
    assert [x["chat"] for x in plan["missing"]] == ["示例群B"]
    assert [x["chat"] for x in plan["blocked"]] == ["文件传输助手"]


def test_session_item_match_and_click_geometry():
    assert wx_window.is_session_item_match("session_item_示例群B", "", "示例群B") is True
    assert wx_window.is_session_item_match("MainView.session_list.session_item_示例群B", "", "示例群B") is True
    assert wx_window.is_session_item_match("", "示例群B 03:20\n最新一条消息", "示例群B") is True
    assert wx_window.is_session_item_match("", "示例群B2 03:20\n消息", "示例群B") is False
    assert wx_window.is_session_item_match("", "示例群B2", "示例群B") is False
    assert wx_window.is_session_item_match("", "备注名\n内容", "原名", aliases=["备注名"]) is True

    cont = (100, 100, 360, 700)
    assert wx_window.is_rect_visible_in_container((100, 120, 360, 180), cont) is True
    assert wx_window.is_rect_visible_in_container((100, 710, 360, 770), cont) is False
    pt = wx_window.compute_session_row_click_point((100, 120, 360, 180), cont)
    assert pt == (256, 150)  # x=100+260*0.6=256（消息预览区，避开头像）


def test_pick_popout_menu_item():
    assert wx_window.pick_popout_menu_item(["置顶", "消息免打扰", "独立窗口显示", "删除"]) == 2
    assert wx_window.pick_popout_menu_item(["Pin", "在独立窗口中打开"]) == 1
    assert wx_window.pick_popout_menu_item(["关闭独立窗口", "标为未读"]) == -1
    assert wx_window.pick_popout_menu_item(["Pop Out"]) == 0


def test_ensure_popout_windows_skip_defer_open_park_and_restore():
    # 1) 全已打开：0 窗口操作直接跳过
    snap_called = []
    res_skip = wx_window.ensure_popout_windows(
        [{"chat": "示例群A", "chat_id": "100@chatroom"}],
        cfg={"优先独立子窗": True, "副屏常驻": True},
        enum_fn=lambda _l=None: [{"hwnd": 1001, "title": "示例群A", "automation_id": "ChatSingleWindow100@chatroom"}],
        snapshot_fn=lambda _l=None: (snap_called.append(1), {})[1],
    )
    assert res_skip["ok"] is True and res_skip["skipped"] is True
    assert snap_called == []

    # 2) 全屏护航：直接 defer，不碰主窗
    res_fs = wx_window.ensure_popout_windows(
        [{"chat": "示例群B", "chat_id": "200@chatroom"}],
        cfg={"优先独立子窗": True, "全屏护航": True},
        enum_fn=lambda _l=None: [],
        fullscreen_fn=lambda _l=None: (True, "game.exe"),
        locked_fn=lambda _l=None: False,
        snapshot_fn=lambda _l=None: (snap_called.append(1), {})[1],
    )
    assert res_fs["ok"] is False and res_fs["defer"] is True and res_fs["defer_kind"] == "fullscreen"
    assert snap_called == []

    # 3) 打字活跃：直接 defer
    res_typing = wx_window.ensure_popout_windows(
        [{"chat": "示例群B", "chat_id": "200@chatroom"}],
        cfg={"优先独立子窗": True, "全屏护航": False, "用户活跃避让": True},
        enum_fn=lambda _l=None: [],
        idle_wait_fn=lambda **_k: (12.0, False),
        locked_fn=lambda _l=None: False,
    )
    assert res_typing["ok"] is False and res_typing["defer"] is True and res_typing["defer_kind"] == "typing"

    # 4) 隐藏主窗亮出 → 逐个弹出 → 立刻无焦点泊副屏 → 必还原主窗
    events = []

    def fake_popout(chat, **_k):
        events.append(("popout", chat))
        if chat == "示例群B":
            return {"ok": True, "hwnd": 2002, "already": False}
        return {"ok": False, "reason": "session_item_not_found"}

    res_ok = wx_window.ensure_popout_windows(
        [
            {"chat": "示例群A", "chat_id": "100@chatroom"},
            {"chat": "示例群B", "chat_id": "200@chatroom"},
            {"chat": "示例群C", "chat_id": "300@chatroom"},
        ],
        cfg={"优先独立子窗": True, "副屏常驻": True, "全屏护航": False, "用户活跃避让": False},
        enum_fn=lambda _l=None: [{"hwnd": 1001, "title": "示例群A", "automation_id": "ChatSingleWindow100@chatroom"}],
        snapshot_fn=lambda _l=None: {"hwnd": 9000, "visible": False, "iconic": False, "foreground": 8888},
        locked_fn=lambda _l=None: False,
        reveal_fn=lambda h, _l=None: events.append(("reveal", h)),
        verify_reveal=False,
        user_resumed_fn=lambda: (False, ""),
        popout_one_fn=fake_popout,
        park_one_fn=lambda h, **k: events.append(("park_one", h, k.get("fg_hwnd"))),
        park_all_fn=lambda _c, _l=None: events.append(("park_all",)),
        restore_fn=lambda snap, **_k: events.append(("restore", snap["hwnd"], snap["visible"])),
        sleep=lambda _s: None,
    )
    assert res_ok["ok"] is True
    assert [x["chat"] for x in res_ok["opened"]] == ["示例群B"]
    assert [x["chat"] for x in res_ok["failed"]] == ["示例群C"]
    assert ("reveal", 9000) in events
    assert ("park_one", 2002, None) in events
    assert ("park_all",) in events
    assert events[-1] == ("restore", 9000, False)


def test_popout_auto_guard_startup_restart_and_manual_close_safety():
    guard = wx_ops.PopoutAutoGuard(cooldown_sec=120.0)
    # 微信未运行不触发
    assert guard.try_begin(main_pid=None, pids=[], now=100.0) == (False, "no_wechat")

    # 首次启动放行，并发期间互斥
    assert guard.try_begin(main_pid=5000, pids=[5000, 5001, 5002], now=100.0) == (True, "startup")
    assert guard.try_begin(main_pid=5000, pids=[5000, 5001], now=105.0) == (False, "in_flight")
    guard.finish(main_pid=5000, pids=[5000, 5001, 5002], succeeded=True, now=110.0)

    # 同一微信主进程（即使小程序辅助进程增减）：绝不重开（保护主人手动关子窗）
    assert guard.try_begin(main_pid=5000, pids=[5000, 5099], now=500.0) == (False, "same_wechat_session")

    # 手动指令无视同进程/冷却直接放行
    assert guard.try_begin(main_pid=5000, pids=[5000, 5099], manual=True, now=505.0) == (True, "manual")
    guard.finish(main_pid=5000, pids=[5000, 5099], succeeded=True, now=510.0)

    # 微信主进程重启但在冷却期内：先挡住；过冷却后自动触发 wechat_restart
    assert guard.try_begin(main_pid=6000, pids=[6000, 6001], now=550.0) == (False, "cooldown")
    assert guard.try_begin(main_pid=6000, pids=[6000, 6001], now=650.0) == (True, "wechat_restart")
    guard.finish(main_pid=6000, pids=[6000, 6001], succeeded=True, now=655.0)
    assert guard.try_begin(main_pid=6000, pids=[6000, 6001], now=900.0) == (False, "same_wechat_session")


def test_clean_asr_hallucination_filters_prompt_and_keeps_speech():
    assert wx_media.clean_asr_hallucination("请用简体中文转写。") == ""
    assert wx_media.clean_asr_hallucination("以下是普通话的句子，请用简体中文转写。") == ""
    assert wx_media.clean_asr_hallucination("以下是普通话的句子。") == ""
    assert wx_media.clean_asr_hallucination("请用简体中文转写。今晚吃烧烤吗") == "今晚吃烧烤吗"
    assert wx_media.clean_asr_hallucination("大酱法师快起床") == "大酱法师快起床"


def test_should_defer_fastpath_non_wechat_cap_prevents_starvation():
    # 非微信前台 + 无 IME：未达 20s 上限时继续避让
    defer, _ = wx_window.should_defer_fastpath(
        False, 0, False, fast_idle_ms=4000, wechat_idle_ms=4000,
        defer_elapsed_sec=12.0, max_non_wechat_defer_sec=20.0,
    )
    assert defer is True

    # 累计避让 >= 20s 且非微信前台无 IME：放行快通道纯后台写入，防止 180s 饿死丢消息
    defer, why = wx_window.should_defer_fastpath(
        False, 16, False, fast_idle_ms=4000, wechat_idle_ms=4000,
        defer_elapsed_sec=21.0, max_non_wechat_defer_sec=20.0,
    )
    assert defer is False and why == ""

    # 若 IME 正在组合选词，或前台本身就是微信：即使超过 20s 依然绝不硬闯
    defer_ime, _ = wx_window.should_defer_fastpath(
        True, 0, False, fast_idle_ms=4000, wechat_idle_ms=4000,
        defer_elapsed_sec=40.0, max_non_wechat_defer_sec=20.0,
    )
    assert defer_ime is True
    defer_wx, _ = wx_window.should_defer_fastpath(
        False, 500, True, fast_idle_ms=4000, wechat_idle_ms=4000,
        defer_elapsed_sec=40.0, max_non_wechat_defer_sec=20.0,
    )
    assert defer_wx is True


def test_fetch_sticker_bytes_default_limit_accepts_over_8mb():
    # 默认上限已放宽至 15MB：构造 9MB 伪 GIF 验证不再触发“超过大小上限”
    gif_9mb = b"GIF89a" + (b"\x00" * (9 * 1024 * 1024))

    class _Resp:
        def __init__(self, payload):
            self._p = payload
        def __enter__(self):
            return self
        def __exit__(self, *a):
            return False
        def read(self, n=-1):
            return self._p[:n] if n >= 0 else self._p

    data, why = wx_media.fetch_sticker_bytes(
        "https://wxapp.tc.qq.com/test.gif",
        opener=lambda req, timeout=30.0: _Resp(gif_9mb),
    )
    assert data is not None and len(data) == len(gif_9mb) and why == ""


def test_convert_to_wechat_sticker_gif_dual_frame_no_white_flash():
    """回归：满 256 色复杂彩色图与透明图转双帧 GIF，两帧间绝不能出现调色板劫持导致闪白点/白块。"""
    from PIL import Image, ImageChops

    with tempfile.TemporaryDirectory() as td:
        # 1) 全彩复杂渐变不透明 PNG（必占满全部量化调色板槽，最容易复现旧版白块闪屏）
        im_rgb = Image.new("RGB", (256, 256))
        px = im_rgb.load()
        for y in range(256):
            for x in range(256):
                px[x, y] = (x, y, (x * 3 + y * 5) % 256)
        # 右下角设纯白模拟表情包常见白边，旧版会把原图深色槽覆写成纯白
        for y in range(240, 256):
            for x in range(240, 256):
                px[x, y] = (255, 255, 255)
        src_rgb = os.path.join(td, "fullcolor.png")
        im_rgb.save(src_rgb, "PNG")

        out_rgb, _tmp = wx_media.convert_to_wechat_sticker_gif(src_rgb, cache_dir=td, dual_frame=True)
        assert out_rgb and os.path.isfile(out_rgb)
        with Image.open(out_rgb) as g:
            assert getattr(g, "n_frames", 1) == 2
            g.seek(0)
            f0 = g.convert("RGB")
            g.seek(1)
            f1 = g.convert("RGB")
            diff_bytes = ImageChops.difference(f0, f1).tobytes()
            max_diff = max(diff_bytes) if diff_bytes else 0
            big_px = sum(1 for i in range(0, len(diff_bytes), 3) if max(diff_bytes[i], diff_bytes[i + 1], diff_bytes[i + 2]) > 2)
            assert big_px == 0 and max_diff <= 1, f"rgb gif flash detected: big_px={big_px} max_diff={max_diff}"

        # 2) 带透明通道复杂彩色 PNG（含透明垃圾 RGB 值 + 满色前景）
        im_rgba = Image.new("RGBA", (200, 200), (0, 255, 0, 0))
        pxa = im_rgba.load()
        for y in range(30, 170):
            for x in range(30, 170):
                pxa[x, y] = ((x * 2) % 256, (y * 2) % 256, (x + y) % 256, 255)
        src_rgba = os.path.join(td, "trans_fullcolor.png")
        im_rgba.save(src_rgba, "PNG")

        out_rgba, _tmp2 = wx_media.convert_to_wechat_sticker_gif(src_rgba, cache_dir=td, dual_frame=True)
        assert out_rgba and os.path.isfile(out_rgba)
        with Image.open(out_rgba) as g2:
            assert getattr(g2, "n_frames", 1) == 2
            g2.seek(0)
            a0 = g2.convert("RGBA")
            g2.seek(1)
            a1 = g2.convert("RGBA")
            diff_a = ImageChops.difference(a0, a1).tobytes()
            max_da = max(diff_a) if diff_a else 0
            big_pa = sum(1 for i in range(0, len(diff_a), 4) if max(diff_a[i], diff_a[i + 1], diff_a[i + 2], diff_a[i + 3]) > 2)
            assert big_pa == 0 and max_da <= 1, f"rgba gif flash detected: big_pa={big_pa} max_da={max_da}"


def test_parse_appmsg_xml_file_extracts_fileext():
    raw = (
        '<msg><appmsg appid="" sdkver="0"><title>合同扫描件</title>'
        '<type>6</type><appattach><totallen>2048</totallen><fileext>PDF</fileext></appattach>'
        '</appmsg></msg>'
    )
    res = wx_media.parse_appmsg_xml(raw)
    assert res["kind"] == "file"
    assert res["title"] == "合同扫描件"
    assert res["summary"] == "[文件] 合同扫描件"
    assert res.get("file_ext") == "pdf"

    # 微信 4.2 接收文件首瞬间常写 <type>74</type> 占位，随后更新为 <type>6</type>
    raw74 = (
        '<msg><appmsg appid="" sdkver="0"><title>8.22（2）.pdf</title>'
        '<type>74</type><appattach><totallen>58832771</totallen><fileext>pdf</fileext></appattach>'
        '</appmsg></msg>'
    )
    res74 = wx_media.parse_appmsg_xml(raw74)
    assert res74["kind"] == "file"
    assert res74["summary"] == "[文件] 8.22（2）.pdf"
    assert res74.get("file_ext") == "pdf"


def test_is_sent_image_message_handles_appmsg_type8_large_gif():
    assert wx_media.is_sent_image_message({"type": "图片"}) is True
    assert wx_media.is_sent_image_message({"type": "动画表情"}) is True
    big_gif = (
        '<msg><appmsg appid="" sdkver="0"><title></title><type>8</type>'
        '<appattach><totallen>3910494</totallen>'
        '<emoticonmd5>beaf4fd10225b4e06e4e4cabe3bcc9c1</emoticonmd5>'
        '<fileext>gif</fileext></appattach></appmsg></msg>'
    )
    assert wx_media.is_sent_image_message({"type": "文件/链接/卡片", "content": big_gif}) is True
    pdf_card = (
        '<msg><appmsg><title>报告.pdf</title><type>6</type>'
        '<appattach><fileext>pdf</fileext></appattach></appmsg></msg>'
    )
    assert wx_media.is_sent_image_message({"type": "文件/链接/卡片", "content": pdf_card}) is False
    assert wx_media.is_sent_image_message({"type": "文本", "content": "<emoticonmd5>abcd</emoticonmd5>"}) is False


def test_is_input_desktop_locked_state():
    # 非交互 Window Station（如单元测试/服务隔离区）：绝不误杀
    assert wx_window.is_input_desktop_locked_state("", False, "", 5) is False
    assert wx_window.is_input_desktop_locked_state("Service-0x0-3e7$", True, "Winlogon", 0) is False
    # WinSta0 下正常 Default 桌面放行
    assert wx_window.is_input_desktop_locked_state("WinSta0", True, "Default", 0) is False
    assert wx_window.is_input_desktop_locked_state("winsta0", True, "default", 0) is False
    # WinSta0 下切到 Winlogon / Screen-saver 或拒绝访问 (ERROR_ACCESS_DENIED=5) → 锁屏拦截
    assert wx_window.is_input_desktop_locked_state("WinSta0", True, "Winlogon", 0) is True
    assert wx_window.is_input_desktop_locked_state("WinSta0", True, "Screen-saver", 0) is True
    assert wx_window.is_input_desktop_locked_state("WinSta0", False, "", 5) is True
    # 其它非 5 的错误码不误判为锁屏
    assert wx_window.is_input_desktop_locked_state("WinSta0", False, "", 2) is False


def test_classify_main_draft_gate_separates_uia_unready_from_typing():
    blocked, kind, _why = wx_window.classify_main_draft_gate(None)
    assert blocked is True and kind == "uia_unready"

    assert wx_window.classify_main_draft_gate("") == (False, "", "")
    assert wx_window.classify_main_draft_gate("输入") == (False, "", "")
    assert wx_window.classify_main_draft_gate(
        "待发正文", pending_texts={"待发正文"}
    ) == (False, "", "自身待发残留")
    assert wx_window.classify_main_draft_gate(
        "刚发出的话", is_sent_fn=lambda s: s == "刚发出的话"
    ) == (False, "", "已发残留")

    blocked, kind, why = wx_window.classify_main_draft_gate("主人写到一半的草稿")
    assert blocked is True and kind == "typing" and "草稿" in why


def test_fastpath_requires_matched_popout_and_main_lock_guards():
    src = _read_bridge_combined_source()
    idx_match = src.index("_快窗, _快原因 = match_popout_window(")
    idx_guard = src.index("if _快窗 is not None:")
    idx_defer = src.index("should_defer_fastpath(")
    idx_tele = src.index('_发送遥测("快通道遥测 前"')
    assert idx_match < idx_guard < idx_defer < idx_tele
    assert "is_desktop_locked(log)" in src
    assert 'defer_kind": "locked"' in src
    assert '_草稿门禁类型 == "uia_unready"' in src
    assert "max_non_wechat_defer_sec=_非微上限" in src


def test_send_via_popout_window_long_defer_bypass_matches_fastpath_guard():
    """纯后台模式在非微信前台且无 IME 避让满上限时，内层门禁必须放行而不互搏。"""
    class FakeVP:
        def __init__(self, value=""):
            self.Value = value

        def SetValue(self, value):
            self.Value = value

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self, value=""):
            self.pattern = FakeVP(value)

        def GetValuePattern(self):
            return self.pattern

        def Exists(self, *_a, **_k):
            return True

    def _run_case(*, fg_is_wechat, ime_active, fg_is_target=False, elapsed=20.0):
        edit = FakeEdit("")
        fake_auto, fake_win32con, fake_win32gui, fake_ctypes = _popout_test_fakes(edit)

        def _post_enter(_hwnd, ed):
            ed.pattern.Value = ""
            return True

        with mock.patch.dict(sys.modules, {
            "uiautomation": fake_auto,
            "win32con": fake_win32con,
            "win32gui": fake_win32gui,
            "ctypes": fake_ctypes,
        }), mock.patch.object(wx_window, "sink_window", lambda *_a, **_k: None):
            return wx_window.send_via_popout_window(
                {"hwnd": 888, "title": "示例测试群", "class_name": "mmui::ChatSingleWindow"},
                "测试放行", [], "示例测试群", "",
                allow_focus_fallback=False,
                cfg={"副屏常驻": False},
                split_text=lambda _t: ["测试放行"],
                wait_text_landed=lambda _s, _t: True,
                post_enter_fn=_post_enter,
                ime_active_fn=lambda: (ime_active, "IME" if ime_active else ""),
                idle_ms_fn=lambda: 10,
                foreground_fn=lambda _h: fg_is_target,
                fg_wechat_fn=lambda: fg_is_wechat,
                draft_fn=lambda _e: False,
                defer_elapsed_sec=elapsed,
                max_non_wechat_defer_sec=20.0,
                sleep=lambda _s: None,
                log=lambda *_a: None,
            )

    ok_res = _run_case(fg_is_wechat=False, ime_active=False, elapsed=20.0)
    assert ok_res["ok"] is True and not ok_res.get("defer")

    # 仍在微信前台或 IME 激活或未满 20s 时，依然严格拦截
    wx_res = _run_case(fg_is_wechat=True, ime_active=False, elapsed=30.0)
    assert wx_res["ok"] is False and wx_res.get("defer") is True and wx_res.get("defer_kind") == "typing"

    ime_res = _run_case(fg_is_wechat=False, ime_active=True, elapsed=30.0)
    assert ime_res["ok"] is False and ime_res.get("defer") is True and ime_res.get("defer_kind") == "ime"

    early_res = _run_case(fg_is_wechat=False, ime_active=False, elapsed=12.0)
    assert early_res["ok"] is False and early_res.get("defer") is True


def test_send_via_popout_window_non_wechat_keyboard_idle_threshold_and_cap():
    """非微信前台纯后台写入只看键盘 idle；2500ms 与 outbox 外层同口径，15s 上限仍放行。"""
    class FakeVP:
        def __init__(self, value=""):
            self.Value = value

        def SetValue(self, value):
            self.Value = value

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self, value=""):
            self.pattern = FakeVP(value)

        def GetValuePattern(self):
            return self.pattern

        def Exists(self, *_a, **_k):
            return True

    def _run_case(*, keyboard_idle, mouse_idle=50, elapsed=0.0,
                  fg_is_wechat=False):
        edit = FakeEdit("")
        fake_auto, fake_win32con, fake_win32gui, fake_ctypes = _popout_test_fakes(edit)

        def _post_enter(_hwnd, ed):
            ed.pattern.Value = ""
            return True

        with mock.patch.dict(sys.modules, {
            "uiautomation": fake_auto,
            "win32con": fake_win32con,
            "win32gui": fake_win32gui,
            "ctypes": fake_ctypes,
        }), mock.patch.object(wx_window, "sink_window", lambda *_a, **_k: None):
            return wx_window.send_via_popout_window(
                {"hwnd": 888, "title": "示例测试群", "class_name": "mmui::ChatSingleWindow"},
                "测试键盘避让", [], "示例测试群", "",
                allow_focus_fallback=False,
                cfg={"副屏常驻": False},
                split_text=lambda _t: ["测试键盘避让"],
                wait_text_landed=lambda _s, _t: True,
                post_enter_fn=_post_enter,
                ime_active_fn=lambda: (False, ""),
                idle_ms_fn=lambda: mouse_idle,
                keyboard_idle_ms_fn=lambda: keyboard_idle,
                foreground_fn=lambda _h: False,
                fg_wechat_fn=lambda: fg_is_wechat,
                draft_fn=lambda _e: False,
                defer_elapsed_sec=elapsed,
                max_non_wechat_defer_sec=15.0,
                sleep=lambda _s: None,
                log=lambda *_a: None,
            )

    # 键鼠 idle=0ms（鼠标在动）但键盘已停 3s：越过 2500ms 即放行，不被内层 4000ms 拦下。
    ok_res = _run_case(keyboard_idle=3000, mouse_idle=0, elapsed=0.0)
    assert ok_res["ok"] is True and not ok_res.get("defer"), ok_res

    # 键鼠 idle=10s（鼠标刚停）但键盘仍在打：必须按键盘 idle 继续避让。
    typing_res = _run_case(keyboard_idle=100, mouse_idle=10000, elapsed=0.0)
    assert typing_res["ok"] is False and typing_res.get("defer") is True
    assert typing_res.get("defer_kind") == "typing"

    # 连续打字满 15s：兜底放行，不把消息饿死。
    cap_res = _run_case(keyboard_idle=100, mouse_idle=10000, elapsed=15.0)
    assert cap_res["ok"] is True and not cap_res.get("defer"), cap_res

    # 前台是微信时仍保持原键鼠避让，不用键盘专属阈值/放行。
    wx_res = _run_case(keyboard_idle=3000, mouse_idle=0, elapsed=0.0,
                       fg_is_wechat=True)
    assert wx_res["ok"] is False and wx_res.get("defer") is True


def test_put_image_dib_handles_alloc_and_lock_failures_without_crash():
    """GlobalAlloc / GlobalLock 失败或 SetClipboardData 失败时绝不崩并释放内存。"""
    import ctypes as real_ctypes
    from PIL import Image

    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tf:
        bmp_path = tf.name
    Image.new("RGB", (4, 4), (10, 20, 30)).save(bmp_path, format="PNG")
    try:
        for mode in ("alloc_fail", "lock_fail", "set_fail"):
            freed = []

            class FakeUser32:
                def OpenClipboard(self, _h):
                    return 1

                def EmptyClipboard(self):
                    return 1

                def CloseClipboard(self):
                    return 1

                def SetClipboardData(self, _fmt, _h):
                    return 0 if mode == "set_fail" else 1

                class _Fn:
                    argtypes = None
                    restype = None

                SetClipboardData_obj = None

            u32 = FakeUser32()
            u32.OpenClipboard = type("F", (), {"__call__": lambda _s, _h: 1, "argtypes": None, "restype": None})()
            u32.SetClipboardData = type("F", (), {
                "__call__": lambda _s, _f, _h: 0 if mode == "set_fail" else 1,
                "argtypes": None, "restype": None,
            })()

            class FakeKernel32:
                GlobalAlloc = type("F", (), {
                    "__call__": lambda _s, _fl, _sz: 0 if mode == "alloc_fail" else 1234,
                    "argtypes": None, "restype": None,
                })()
                GlobalLock = type("F", (), {
                    "__call__": lambda _s, _h: 0 if mode == "lock_fail" else 5678,
                    "argtypes": None, "restype": None,
                })()
                GlobalUnlock = type("F", (), {
                    "__call__": lambda _s, _h: 1, "argtypes": None, "restype": None,
                })()
                GlobalFree = type("F", (), {
                    "__call__": lambda _s, h: freed.append(h) or 0, "argtypes": None, "restype": None,
                })()

            with mock.patch.object(wx_window, "_priv_user32", lambda: u32), \
                    mock.patch.object(wx_window, "_priv_kernel32", lambda: FakeKernel32()), \
                    mock.patch.object(real_ctypes, "memmove", lambda *_a: None):
                ok = wx_window.put_image_dib(bmp_path, log=lambda *_a: None)
            assert ok is False
            if mode in ("lock_fail", "set_fail"):
                assert freed == [1234]
            else:
                assert freed == []
    finally:
        try:
            os.unlink(bmp_path)
        except OSError:
            pass


def test_send_via_popout_window_at_confirm_timeout_checks_already_sent_and_rechecks_guard():
    """纯后台真 @ 超时查库已发时不双发；真正降级前必复检门禁防耗时窗口强写。"""
    class FakeVP:
        def __init__(self, value=""):
            self.Value = value

        def SetValue(self, value):
            self.Value = value

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self, value=""):
            self.pattern = FakeVP(value)

        def GetValuePattern(self):
            return self.pattern

        def Exists(self, *_a, **_k):
            return True

    # 场景 A：真 @ 发送后 UIA 确认超时，但 already_sent 查库已有 → 直接算成功，不调用 SetValue 降级双发
    edit_a = FakeEdit("临时框")
    fake_auto, fake_win32con, fake_win32gui, fake_ctypes = _popout_test_fakes(edit_a)
    set_vals_a = []
    orig_set_a = edit_a.pattern.SetValue
    edit_a.pattern.SetValue = lambda v: (set_vals_a.append(v), orig_set_a(v))[1]
    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
        "ctypes": fake_ctypes,
    }), mock.patch.object(wx_window, "sink_window", lambda *_a, **_k: None):
        res_a = wx_window.send_via_popout_window(
            {"hwnd": 889, "title": "示例测试群", "class_name": "mmui::ChatSingleWindow"},
            "该喝水了", [], "示例测试群", "",
            allow_focus_fallback=False,
            cfg={"副屏常驻": False},
            mentions=[["继德"]],
            write_mentions_fn=lambda *_a, **_k: True,
            post_enter_fn=lambda *_a, **_k: True,
            split_text=lambda _t: ["该喝水了"],
            wait_text_landed=lambda _s, _t: False,
            already_sent=lambda _s, _w=15: True,
            ime_active_fn=lambda: (False, ""),
            idle_ms_fn=lambda: 5000,
            foreground_fn=lambda _h: False,
            draft_fn=lambda _e: False,
            sleep=lambda _s: None,
            log=lambda *_a: None,
        )
    assert res_a["ok"] is True
    assert set_vals_a == []

    # 场景 B：真 @ 写失败欲降级前，主人刚好开始打字 → 降级门禁必须拦截 defer=True，不写 SetValue
    edit_b = FakeEdit("")
    fake_auto2, fake_win32con2, fake_win32gui2, fake_ctypes2 = _popout_test_fakes(edit_b)
    idle_seq = iter([5000, 100])
    set_vals_b = []
    orig_set_b = edit_b.pattern.SetValue
    edit_b.pattern.SetValue = lambda v: (set_vals_b.append(v), orig_set_b(v))[1]
    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto2,
        "win32con": fake_win32con2,
        "win32gui": fake_win32gui2,
        "ctypes": fake_ctypes2,
    }), mock.patch.object(wx_window, "sink_window", lambda *_a, **_k: None):
        res_b = wx_window.send_via_popout_window(
            {"hwnd": 890, "title": "示例测试群", "class_name": "mmui::ChatSingleWindow"},
            "该喝水了", [], "示例测试群", "",
            allow_focus_fallback=False,
            cfg={"副屏常驻": False},
            mentions=[["继德"]],
            write_mentions_fn=lambda *_a, **_k: False,
            split_text=lambda _t: ["该喝水了"],
            wait_text_landed=lambda _s, _t: True,
            already_sent=lambda _s, _w=15: False,
            ime_active_fn=lambda: (False, ""),
            idle_ms_fn=lambda: next(idle_seq, 100),
            foreground_fn=lambda _h: False,
            draft_fn=lambda _e: False,
            sleep=lambda _s: None,
            log=lambda *_a: None,
        )
    assert res_b["ok"] is False and res_b.get("defer") is True
    assert set_vals_b == []


def test_cleanup_old_files_exempts_protected_dirs_and_temp_cleanup():
    """7 天清理不误删 ref_* / stickers / gif-stickers；临时目录清理只清超期前缀项。"""
    now = 1_800_000_000.0
    old_mtime = now - 20 * 86400.0
    with tempfile.TemporaryDirectory() as root:
        img_dir = os.path.join(root, "images")
        stk_dir = os.path.join(root, "stickers")
        gif_dir = os.path.join(root, "gif-stickers")
        os.makedirs(img_dir)
        os.makedirs(stk_dir)
        os.makedirs(gif_dir)

        ref_file = os.path.join(img_dir, "ref_abc123.jpg")
        normal_old = os.path.join(img_dir, "normal_old.jpg")
        stk_file = os.path.join(stk_dir, "keep.gif")
        gif_file = os.path.join(gif_dir, "keep_d2v2.gif")
        for p in (ref_file, normal_old, stk_file, gif_file):
            open(p, "wb").write(b"1234")
            os.utime(p, (old_mtime, old_mtime))

        st = wx_ops.cleanup_old_files(
            [root], max_age_days=7, now=now,
            skip_prefixes=("ref_",), skip_dirs=("stickers", "gif-stickers"),
        )
        assert st["deleted"] == 1
        assert not os.path.exists(normal_old)
        assert os.path.exists(ref_file)
        assert os.path.exists(stk_file)
        assert os.path.exists(gif_file)

        # cleanup_temp_files 测试
        tmp = os.path.join(root, "tmp")
        os.makedirs(tmp)
        old_tmp = os.path.join(tmp, "wxbridge_old.jpg")
        fresh_tmp = os.path.join(tmp, "wxbridge_new.jpg")
        other_tmp = os.path.join(tmp, "unrelated.jpg")
        for p in (old_tmp, fresh_tmp, other_tmp):
            open(p, "wb").write(b"x")
        os.utime(old_tmp, (now - 7200, now - 7200))
        os.utime(other_tmp, (now - 7200, now - 7200))
        os.utime(fresh_tmp, (now - 60, now - 60))
        ts = wx_ops.cleanup_temp_files(temp_dir=tmp, max_age_sec=3600, now=now)
        assert ts["deleted"] == 1
        assert not os.path.exists(old_tmp)
        assert os.path.exists(fresh_tmp) and os.path.exists(other_tmp)


def test_wechat_bridge_static_regression_fixes():
    """静态回归：无未定义 k32、有可替换 send_lock_box、跳过沉默不误记发言、_记发言保留乒乓标签、清空框守前台。"""
    import re
    src = _read_bridge_combined_source()
    assert "k32.keybd_event" not in src
    assert "send_lock_box" in src
    assert not re.search(r"(?m)^\s*with\s+send_lock\b", src)
    assert '"skipped_silence": True' in src
    assert 'not res.get("skipped_silence")' in src
    assert src.count("def _上报群友样本(") == 1
    assert "def _记发言(" in src
    # _记发言 绝不能在 if batchId and batchId in 批已发言 之前 pop 批乒乓标签
    m_fn = re.search(r"def _记发言\(.*?(?=\n    def |\n\n    def )", src, re.S)
    assert m_fn is not None
    fn_body = m_fn.group(0)
    idx_dup = fn_body.index("if batchId and batchId in 批已发言:")
    idx_real_pop = fn_body.rindex("批乒乓标签.pop(batchId, None)")
    assert idx_real_pop > idx_dup
    assert "_可动键盘(允许自身=True)" in src
    assert "if sender and me and sender != me:" in src
    assert 'sent_images"] = list(已发原图路径)' in src
    assert "媒体下载器[" not in src
    assert "_发送尝试" not in src
    assert '媒体["下载器"] = None' in src


def test_popout_text_then_image_defer_sets_text_sent():
    """文+图走独立子窗且发完文字后在图片前触发 defer，必须带回 text_sent=True 防主窗重发。"""
    import tempfile
    import types
    from unittest import mock

    class FakeVP:
        def __init__(self, v=""):
            self.Value = v

        def SetValue(self, v):
            self.Value = v

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self):
            self.pattern = FakeVP("")
            self.keys = []

        def GetValuePattern(self):
            return self.pattern

        def SendKeys(self, keys, waitTime=0.05):
            self.keys.append(keys)

        def Exists(self, *_a):
            return True

    class FakeRoot:
        ClassName = "mmui::ChatSingleWindow"
        AutomationId = "ChatSingleWindow-1"
        Name = "示例测试群"

        def __init__(self, ed):
            self._ed = ed

        def EditControl(self, AutomationId=None):
            return self._ed if AutomationId == "chat_input_field" else None

        def GetChildren(self):
            return []

    class FakeUser32:
        def GetForegroundWindow(self):
            return 999

        def IsWindow(self, _h):
            return True

    edit = FakeEdit()
    root = FakeRoot(edit)
    ime_calls = {"n": 0}

    def _ime_fn():
        ime_calls["n"] += 1
        # 文字发送期间无输入法；进入图片发送时模拟主人开启输入法
        return (ime_calls["n"] >= 3, "模拟输入法活跃")

    with tempfile.TemporaryDirectory() as td:
        img_p = _write(os.path.join(td, "pic.png"), b"\x89PNG\r\n\x1a\n" + b"0" * 32)
        with mock.patch.dict(sys.modules, {
            "uiautomation": types.SimpleNamespace(ControlFromHandle=lambda _h: root),
            "win32con": types.SimpleNamespace(SW_SHOWNOACTIVATE=4),
            "win32gui": types.SimpleNamespace(
                IsWindow=lambda _h: True, IsIconic=lambda _h: False,
                IsWindowVisible=lambda _h: True, GetWindowText=lambda _h: "示例测试群",
                ShowWindow=lambda *_a: None),
            "ctypes": types.SimpleNamespace(windll=types.SimpleNamespace(user32=FakeUser32())),
        }):
            res = wx_window.send_via_popout_window(
                {"hwnd": 777, "title": "示例测试群", "class_name": "mmui::ChatSingleWindow"},
                "测试先发文字", [img_p], "示例测试群", "",
                cfg={"副屏常驻": False},
                split_text=lambda _t: ["测试先发文字"],
                wait_text_landed=lambda _s, _to: True,
                sleep=lambda _s: None,
                log=lambda *_a: None,
                ime_active_fn=_ime_fn,
                idle_ms_fn=lambda: 5000,
                foreground_fn=lambda _h: False,
                draft_fn=lambda _e: False,
                post_enter_fn=lambda _h, ed: (setattr(ed.pattern, "Value", "") or True),
                localize_image=lambda p: p,
                prepare_image=lambda p: (p, None),
            )
    assert res["defer"] is True
    assert res["文字已发"] == 1
    assert res["图已发"] == 0
    assert res.get("text_sent") is True


def test_cleanup_temp_files_covers_wxvision_and_thumb_blocks_redirect():
    with tempfile.TemporaryDirectory() as td:
        now = 2_000_000_000.0
        old_v = os.path.join(td, "wxvision_ab12")
        os.makedirs(old_v)
        os.utime(old_v, (now - 7200, now - 7200))
        res = wx_ops.cleanup_temp_files(temp_dir=td, max_age_sec=3600, now=now)
        assert res["deleted"] == 1 and not os.path.exists(old_v)

    assert wx_media._is_allowed_thumb_url("https://127.0.0.1/a.jpg") is False
    assert wx_media._is_allowed_thumb_url("https://shp.qpic.cn:8443/a.jpg") is False


def test_send_via_popout_window_aborts_immediately_on_cancel_check():
    """超时取消后，send_via_popout_window 必须立刻中止剩余分段与图片粘贴，绝不继续抢键盘/剪贴板。"""
    import tempfile
    import types
    from unittest import mock

    class FakeVP:
        def __init__(self, v=""):
            self.Value = v

        def SetValue(self, v):
            self.Value = v

    class FakeEdit:
        Name = "示例测试群"

        def __init__(self):
            self.pattern = FakeVP("")
            self.keys = []

        def GetValuePattern(self):
            return self.pattern

        def SendKeys(self, keys, waitTime=0.05):
            self.keys.append(keys)

        def SetFocus(self):
            pass

        def Exists(self, *_a):
            return True

    class FakeRoot:
        ClassName = "mmui::ChatSingleWindow"
        AutomationId = "ChatSingleWindow-1"
        Name = "示例测试群"

        def __init__(self, ed):
            self._ed = ed

        def EditControl(self, AutomationId=None):
            return self._ed if AutomationId == "chat_input_field" else None

        def GetChildren(self):
            return []

    class FakeUser32:
        def GetForegroundWindow(self):
            return 999

        def IsWindow(self, _h):
            return True

    edit = FakeEdit()
    root = FakeRoot(edit)
    sent_segs = []
    img_calls = []
    cancelled = {"flag": False}

    def _on_text(seg):
        sent_segs.append(seg)
        # 模拟发完第 1 段时发送线程正好超时被取消
        cancelled["flag"] = True

    with tempfile.TemporaryDirectory() as td:
        img_p = _write(os.path.join(td, "pic.png"), b"\x89PNG\r\n\x1a\n" + b"0" * 32)
        with mock.patch.dict(sys.modules, {
            "uiautomation": types.SimpleNamespace(ControlFromHandle=lambda _h: root),
            "win32con": types.SimpleNamespace(SW_SHOWNOACTIVATE=4),
            "win32gui": types.SimpleNamespace(
                IsWindow=lambda _h: True, IsIconic=lambda _h: False,
                IsWindowVisible=lambda _h: True, GetWindowText=lambda _h: "示例测试群",
                ShowWindow=lambda *_a: None),
            "ctypes": types.SimpleNamespace(windll=types.SimpleNamespace(user32=FakeUser32())),
        }):
            res = wx_window.send_via_popout_window(
                {"hwnd": 777, "title": "示例测试群", "class_name": "mmui::ChatSingleWindow"},
                "第一段\n第二段", [img_p], "示例测试群", "",
                cfg={"副屏常驻": False},
                split_text=lambda _t: ["第一段", "第二段"],
                wait_text_landed=lambda _s, _to: True,
                on_text_sent=_on_text,
                sleep=lambda _s: None,
                log=lambda *_a: None,
                ime_active_fn=lambda: (False, ""),
                idle_ms_fn=lambda: 5000,
                foreground_fn=lambda _h: False,
                draft_fn=lambda _e: False,
                post_enter_fn=lambda _h, ed: (setattr(ed.pattern, "Value", "") or True),
                put_image_dib_fn=lambda _p: (img_calls.append(_p) or True),
                localize_image=lambda p: p,
                prepare_image=lambda p: (p, None),
                cancel_check=lambda: cancelled["flag"],
            )
    assert res["ok"] is False
    assert res["cancelled"] is True
    assert sent_segs == ["第一段"]
    assert img_calls == []


def test_wechat_bridge_deep_audit_regressions():
    """深审回归：超时取消透传与全阶段拦截、部分子窗@回退不重发、微信退出重启强重建 DB、wx_vision UUID 临时名。"""
    bridge_src = _read_bridge_combined_source()
    vision_src = open(os.path.join(BRIDGE, "wx_vision.py"), "r", encoding="utf-8").read()
    assert bridge_src.count("cancel_check=_cancelled") == 2
    assert 'if _cancelled() or (独立结果 or {}).get("cancelled"):' in bridge_src
    assert 'if _cancelled() or (_快结果 or {}).get("cancelled"):' in bridge_src
    assert "if not _cancelled():" in bridge_src
    assert "text = \"\\n\".join(未发段)" in bridge_src
    assert '_上次在线pids["saw_empty"]' in bridge_src
    assert "uuid.uuid4().hex" in vision_src
    assert "id(data)" not in vision_src


def test_parse_appmsg_xml_transfer_and_redpacket_strip_upgrade_url():
    transfer_xml = (
        '<msg><appmsg appid="" sdkver="0"><title>微信转账</title><type>2000</type>'
        '<url>https://support.weixin.qq.com/cgi-bin/mmsupport-bin/readtemplate?t=page/common_page__upgrade&amp;text=text001</url>'
        '<wcpayinfo><paysubtype>1</paysubtype><feedesc>￥0.01</feedesc><pay_memo>版权费</pay_memo></wcpayinfo>'
        '</appmsg></msg>'
    )
    card = wx_media.parse_appmsg_xml(transfer_xml)
    assert card["kind"] == "transfer"
    formatted = wx_media.format_card_content(card)
    assert formatted == "[微信转账] ￥0.01｜备注：版权费"
    assert "support.weixin.qq.com" not in formatted
    assert "链接：" not in formatted

    redpacket_xml = (
        '<msg><appmsg appid="" sdkver="0"><title>微信红包</title><type>2001</type>'
        '<url>https://support.weixin.qq.com/cgi-bin/mmsupport-bin/readtemplate?t=page/common_page__upgrade</url>'
        '<wcpayinfo><sendertitle>恭喜发财，大吉大利</sendertitle></wcpayinfo>'
        '</appmsg></msg>'
    )
    rp_card = wx_media.parse_appmsg_xml(redpacket_xml)
    assert rp_card["kind"] == "redpacket"
    rp_formatted = wx_media.format_card_content(rp_card)
    assert rp_formatted == "[微信红包] 恭喜发财，大吉大利"
    assert "support.weixin.qq.com" not in rp_formatted


def test_batch_thumb_image_skips_prewarm_and_upgrades_before_send():
    bridge_src = _read_bridge_combined_source()
    assert "def _保存图片(msg, username, wait_retry=True):" in bridge_src
    assert "缩略待升级" in bridge_src
    assert "_跳过预热图" in bridge_src
    assert "_保存图片(_up[\"msg\"], _up[\"username\"], wait_retry=False)" in bridge_src
    assert "图片出池前已升级为高清图" in bridge_src


def test_fastpath_zero_non_wechat_defer_and_mid_restore_uses_attach_helper():
    # 1) max_non_wechat_defer_sec=0.0 时：非微信前台 + 无 IME 即使 idle=0 也不避让（0 秒直发）
    assert wx_window.should_defer_fastpath(
        False, 0, False, fast_idle_ms=4000, wechat_idle_ms=4000,
        defer_elapsed_sec=0.0, max_non_wechat_defer_sec=0.0,
    ) == (False, "")
    # 2) 但 IME 组合中 / 前台是微信且在打字时，仍然严格避让
    assert wx_window.should_defer_fastpath(
        True, 0, False, fast_idle_ms=4000, wechat_idle_ms=4000,
        defer_elapsed_sec=0.0, max_non_wechat_defer_sec=0.0,
    )[0] is True
    assert wx_window.should_defer_fastpath(
        False, 100, True, fast_idle_ms=4000, wechat_idle_ms=4000,
        defer_elapsed_sec=0.0, max_non_wechat_defer_sec=0.0,
    )[0] is True

    # 3) wechat_bridge 快通道默认使用 15.0s 非微信避让上限，且 wx_window _restore_foreground_now 复用 restore_foreground_safely
    bridge_src = _read_bridge_combined_source()
    assert 'CFG.get("快通道非微信避让上限秒", 15.0)' in bridge_src

    class FakeVP:
        def __init__(self, value=""):
            self.Value = value
        def SetValue(self, value):
            self.Value = value

    class FakeEdit:
        Name = "示例测试群"
        def __init__(self, value=""):
            self.pattern = FakeVP(value)
        def GetValuePattern(self):
            return self.pattern
        def Exists(self, *_a, **_k):
            return True

    edit = FakeEdit("")
    fake_auto, fake_win32con, fake_win32gui, fake_ctypes = _popout_test_fakes(edit, auto_foreground=1111)
    # 模拟 SetValue / post_enter 后微信把独立子窗(888)顶到前台：
    # 必须在 post_enter_fn 之后才调 restore_foreground_safely(1111)，绝不能在回车前提前抢走焦点
    fg_seq = [1111, 888, 1111, 1111]
    def _next_fg():
        return fg_seq.pop(0) if fg_seq else 1111
    fake_ctypes.windll.user32.GetForegroundWindow = _next_fg
    events = []

    def _post_enter(_hwnd, ed):
        events.append(("post_enter", fg_seq[0] if fg_seq else 1111))
        ed.pattern.Value = ""
        return True

    def _fake_restore(tgt, **kw):
        events.append(("restore", tgt, kw.get("current_hwnd")))
        return True

    with mock.patch.dict(sys.modules, {
        "uiautomation": fake_auto,
        "win32con": fake_win32con,
        "win32gui": fake_win32gui,
        "ctypes": fake_ctypes,
    }), mock.patch.object(wx_window, "sink_window", lambda *_a, **_k: None), \
        mock.patch.object(wx_window, "window_belongs_to_wechat", lambda h: int(h or 0) == 888), \
        mock.patch.object(wx_window, "restore_foreground_safely", _fake_restore):
        res = wx_window.send_via_popout_window(
            {"hwnd": 888, "title": "示例测试群", "class_name": "mmui::ChatSingleWindow"},
            "测试零避让", [], "示例测试群", "",
            allow_focus_fallback=False,
            cfg={"副屏常驻": False},
            split_text=lambda _t: ["测试零避让"],
            wait_text_landed=lambda _s, _t: True,
            post_enter_fn=_post_enter,
            ime_active_fn=lambda: (False, ""),
            idle_ms_fn=lambda: 0,
            foreground_fn=lambda _h: False,
            fg_wechat_fn=lambda: False,
            draft_fn=lambda _e: False,
            defer_elapsed_sec=0.0,
            max_non_wechat_defer_sec=0.0,
            sleep=lambda _s: None,
            log=lambda *_a: None,
        )
    assert res["ok"] is True and not res.get("defer")
    assert events[0][0] == "post_enter"
    assert ("restore", 1111, 888) in events[1:]


def test_resolve_fullscreen_media_action():
    # 全屏下纯后台已发完文字 + 附带表情包：直接降级放行，不丢字也不堵队列
    sticker_res = wx_ops.resolve_fullscreen_media_action(
        text_sent=True, has_images=True, is_sticker=True, fs_app="KRWebClient.exe"
    )
    assert sticker_res["ok"] is True
    assert sticker_res.get("sticker_skipped_fullscreen") is True
    assert not sticker_res.get("defer")
    assert "KRWebClient.exe" in sticker_res["说"]

    # 全屏下纯后台已发完文字 + 正式图片（如 wx_draw 成图）：保留图片延后并带 text_sent=True
    img_res = wx_ops.resolve_fullscreen_media_action(
        text_sent=True, has_images=True, is_sticker=False, fs_app="Client-Win64-Shipping.exe"
    )
    assert img_res["ok"] is False
    assert img_res.get("defer") is True and img_res.get("defer_kind") == "fullscreen"
    assert img_res.get("text_sent") is True
    assert "Client-Win64-Shipping.exe" in img_res["说"]

    # 未发文字（如纯图消息或无独立子窗）：走常规全屏延后
    pure_img = wx_ops.resolve_fullscreen_media_action(
        text_sent=False, has_images=True, is_sticker=True, fs_app=""
    )
    assert pure_img["ok"] is False
    assert pure_img.get("defer") is True and pure_img.get("defer_kind") == "fullscreen"
    assert not pure_img.get("text_sent")


def test_is_video_path_and_prepare_video_passthrough():
    assert wx_media.is_video_path("clip.mp4") is True
    assert wx_media.is_video_path("C:\\tmp\\CLIP.MOV") is True
    assert wx_media.is_video_path("a.webm") is True
    assert wx_media.is_video_path("a.mkv") is True
    assert wx_media.is_video_path("a.m4v") is True
    assert wx_media.is_video_path("a.png") is False
    assert wx_media.is_video_path("") is False
    assert wx_media.is_video_path(None) is False

    with tempfile.TemporaryDirectory() as td:
        video = _write(os.path.join(td, "demo.mp4"), b"\x00\x00\x00\x18ftypmp42")
        got_path, cleanup = wx_media.prepare_image_for_paste(video)
        assert got_path == os.path.abspath(video)
        assert cleanup is None

        empty = _write(os.path.join(td, "empty.mp4"), b"")
        assert wx_media.prepare_image_for_paste(empty) == (None, None)

        with mock.patch.object(
            wx_media.os.path, "getsize",
            return_value=wx_media.MAX_OUTBOUND_VIDEO_BYTES + 1,
        ):
            assert wx_media.prepare_image_for_paste(video) == (None, None)


def test_is_sent_video_message():
    assert wx_media.is_sent_video_message({"type": "视频", "content": ""}) is True
    assert wx_media.is_sent_video_message({"type": "文本", "local_type": 43}) is True
    assert wx_media.is_sent_video_message({"type": "文本", "local_type": "43"}) is True
    assert wx_media.is_sent_video_message({
        "type": "文件/链接/卡片", "local_type": 49,
        "content": "<msg><videomsg></videomsg></msg>",
    }) is True
    assert wx_media.is_sent_video_message({
        "type": "文件/链接/卡片", "local_type": 49,
        "content": "<msg><appmsg><type>6</type><title>x</title></appmsg></msg>",
    }) is True
    assert wx_media.is_sent_video_message({
        "type": "文件/链接/卡片", "local_type": 49,
        "content": "<msg><appmsg><type>6</type><title>clip.MP4</title></appmsg></msg>",
    }) is True
    assert wx_media.is_sent_video_message({"type": "文本", "content": "hello"}) is False
    assert wx_media.is_sent_video_message({
        "type": "文件/链接/卡片", "local_type": 49,
        "content": "<msg><appmsg><type>5</type><url>https://example.com/a</url></appmsg></msg>",
    }) is False
    assert wx_media.is_sent_video_message(None) is False
    assert wx_media.is_sent_media_message({"type": "视频"}) is True
    assert wx_media.is_sent_media_message({"type": "图片"}) is True
    assert wx_media.is_sent_media_message({"type": "文本", "content": "x"}) is False


def test_put_image_for_paste_routes_video_to_hdrop():
    path = "C:\\tmp\\clip.mp4"
    with mock.patch.object(wx_window, "put_file_hdrop", return_value=True) as hdrop, \
            mock.patch.object(wx_window, "put_image_dib") as dib:
        assert wx_window.put_image_for_paste(path) is True
        assert hdrop.call_count == 1
        assert hdrop.call_args[0][0] == path
        assert dib.call_count == 0

    with mock.patch.object(wx_window, "put_file_hdrop", return_value=False) as hdrop, \
            mock.patch.object(wx_window, "put_image_dib") as dib:
        assert wx_window.put_image_for_paste("C:\\tmp\\clip.MOV") is False
        assert hdrop.call_count == 1
        assert dib.call_count == 0


def test_write_mentions_and_text_bg_posts_non_bmp_emoji_as_utf16_units():
    import types

    posted = []
    state = {"value": "", "popup": False}
    body_text = "你好😂测试"

    class FakeUser32:
        def ClientToScreen(self, hwnd, pt_ref):
            return 1

        def PostMessageW(self, hwnd, msg, wp, lp):
            posted.append((hwnd, msg, wp, lp))
            if msg == 0x0102 and wp == 0x40:
                state["popup"] = True
            elif msg == 0x0100 and wp == 0x0D:
                state["popup"] = False
                state["value"] = "\ufffc" + body_text
            return 1

    fake_ctypes = types.ModuleType("ctypes")
    fake_ctypes.windll = types.SimpleNamespace(user32=FakeUser32())
    fake_ctypes.byref = lambda obj: obj
    fake_wt = types.ModuleType("ctypes.wintypes")
    fake_wt.POINT = lambda x, y: types.SimpleNamespace(x=x, y=y)
    fake_ctypes.wintypes = fake_wt

    class FakeRect:
        left = 10
        top = 10
        right = 110
        bottom = 40

    class FakeEdit:
        BoundingRectangle = FakeRect()

    def fake_popups():
        return [8888] if state["popup"] else []

    with mock.patch.dict(sys.modules, {"ctypes": fake_ctypes, "ctypes.wintypes": fake_wt}), \
            mock.patch.object(wx_window, "_find_at_popup_hwnds", fake_popups), \
            mock.patch.object(wx_window, "_read_at_popup_items", lambda _h: [{"name": "小鱼"}]), \
            mock.patch.object(wx_window, "pick_mention_candidate_index", lambda _items, _names: 0), \
            mock.patch.object(wx_window, "read_control_value", lambda _e: state["value"]):
        ok = wx_window.write_mentions_and_text_bg(
            777, FakeEdit(), ["小鱼"], body_text,
            log=lambda *_a: None, sleep=lambda _s: None,
        )

    assert ok is True
    char_posts = [wp for (h, msg, wp, _lp) in posted if h == 777 and msg == 0x0102]
    assert 0xD83D in char_posts and 0xDE02 in char_posts, "😂 应拆成 UTF-16 代理对逐 unit 投递"
    assert 0x1F602 not in char_posts, "超出 BMP 的码点不能直接塞进 WM_CHAR"
    assert all(0 <= wp <= 0xFFFF for wp in char_posts)
    idx = char_posts.index(0xD83D)
    assert char_posts[idx + 1] == 0xDE02


def test_wechat_bridge_outbox_timeout_no_lock_swap_and_uses_cooldown_guard():
    import re

    src = _read_bridge_combined_source()
    assert "send_lock_box[0] = threading.Lock()" not in src
    assert "_send_guard_wait_seconds" in src
    assert "send_guard" in src and "cooldown_until" in src
    assert "健康告警：发送超时" in src
    timeout_sec = re.search(r"if 线\.is_alive\(\):[\s\S]{0,900}", src)
    assert timeout_sec is not None
    block = timeout_sec.group(0)
    assert "_cancel_ev.set()" in block
    assert 'gui_box["gui"] = None' in block
    assert "send_lock_box[0] =" not in block
    assert "stuck_thread" in block and "cooldown_until" in block


def test_inbound_image_detail_never_preappends_sticker_ref():
    """普通图片入站：不再在 Python 侧提前贴 [表情包#...]，只输出 图片明细 供宿主 VLM 裁决。"""
    import wechat_bridge as wb

    assert wb.wx_kind_for_image_type("图片") == "image"
    assert wb.wx_kind_for_image_type("表情包") == "sticker"
    assert wb.wx_kind_for_image_type("文档扫描页") == "doc_page"
    assert wb.wx_kind_for_image_type("视频画面拼图") == "video_grid"
    assert wb.wx_kind_for_image_type("视频封面") == "video_cover"
    assert wb.wx_kind_for_image_type("视频号封面") == "finder_cover"
    assert wb.wx_kind_for_image_type("卡片封面") == "card_cover"

    with tempfile.TemporaryDirectory() as td:
        p = os.path.join(td, "普通图片.png")
        with open(p, "wb") as f:
            f.write(b"not-a-real-png-but-detail-does-not-care")
        item = wb.build_image_detail(p, "image", sender="群友甲")
        assert item["path"] == p
        assert item["wxKind"] == "image"
        assert item["handle"] == ""
        assert item["sender"] == "群友甲"
        assert isinstance(item["staticMemeCandidate"], bool)

        sticker = wb.build_image_detail(p, "sticker", sender="群友乙", raw="")
        assert sticker["wxKind"] == "sticker"
        assert len(sticker["handle"]) == 8
        assert sticker["staticMemeCandidate"] is False

    bridge_src = _read_bridge_combined_source()
    # 旧的「普通图片尺寸命中即早升格」代码必须彻底移除
    assert '_表情引用条目(p, raw, kind="image")' not in bridge_src
    assert '_表情引用条目(_p_hd, _up["msg"].get("content") or "", kind="image")' not in bridge_src
    assert 'CFG.get("静态梗图可偷", True) and is_static_meme_candidate(p)' not in bridge_src
    # 单条与批量 /receive 都带逐图结构化字段
    assert '"图片明细": 图片明细[:3]' in bridge_src
    assert '"图片明细": _包明细' in bridge_src
    assert '"图片明细": 图片明细' in bridge_src


def test_build_image_detail_quote_marker_optional_and_batch_preserved():
    import wechat_bridge as wb

    with tempfile.TemporaryDirectory() as td:
        p = os.path.join(td, "引用图.png")
        with open(p, "wb") as f:
            f.write(b"not-a-real-png-but-detail-does-not-care")
        quote_img = wb.build_image_detail(p, "image", sender="甲", is_quote=True)
        assert quote_img.get("isQuote") is True
        plain_img = wb.build_image_detail(p, "image", sender="甲")
        assert not plain_img.get("isQuote")
        quote_sticker = wb.build_image_detail(p, "sticker", sender="乙", raw="", is_quote=True)
        assert quote_sticker.get("isQuote") is True

        rows = [{
            "谁": "甲", "图": [p], "图型": "图片",
            "图明细": [quote_img], "表情引用": [],
        }]
        batch = wb.build_batch_image_details(rows, limit=3)
        assert len(batch) == 1
        assert batch[0].get("isQuote") is True

    bridge_src = _read_bridge_combined_source()
    assert 'is_quote=True' in bridge_src
    assert 'CFG.get("批静默秒") if CFG.get("批静默秒") is not None else 7' in bridge_src
    assert 'CFG.get("批最短秒") if CFG.get("批最短秒") is not None else 30' in bridge_src


def test_outbox_guard_cooldown_defers_registers_group_chat_and_blocks_fallback():
    src = _read_bridge_combined_source()
    start = src.index("_guard_wait = _send_guard_wait_seconds()")
    end = src.index("_cancel_ev = threading.Event()", start)
    guard_block = src[start:end]
    assert "_now_guard = time.time()" in guard_block
    assert "_until = _now_guard + min(30.0, max(2.0, _guard_wait))" in guard_block
    assert '"until": _until,' in guard_block
    assert "本轮延后组[gid] = {\"until\": _until}" in guard_block
    assert "本轮延后聊天[item_chat] = max(" in guard_block
    assert 'not item.get("urgent")' in guard_block

    fb = src.index('if (not FALLBACK_OFF and not r.get("消息") and not 延迟待发')
    fb_block = src[fb:fb + 260]
    assert "_send_guard_wait_seconds() <= 0" in fb_block


def test_build_image_detail_single_pillow_metadata_passthrough():
    import wechat_bridge as wb

    with tempfile.TemporaryDirectory() as td:
        p = os.path.join(td, "体检透传.png")
        with open(p, "wb") as f:
            f.write(b"x" * 128)
        calls = {"inspect": 0, "static": 0}
        old_inspect = wb._图片体检
        old_static = wb.is_static_meme_candidate
        try:
            def _fake_inspect(_path):
                calls["inspect"] += 1
                return {
                    "ok": True, "blank": False,
                    "width": 120, "height": 80,
                }

            def _fake_static(_path):
                calls["static"] += 1
                return False

            wb._图片体检 = _fake_inspect
            wb.is_static_meme_candidate = _fake_static
            wb._图片体检缓存.pop(p, None)

            detail = wb.build_image_detail(p, "image", sender="群友甲")
            assert detail["blank"] is False
            assert detail["width"] == 120 and detail["height"] == 80
            assert detail["staticMemeCandidate"] is True
            assert calls["inspect"] == 1, "只允许一次 Pillow 体检"
            assert calls["static"] == 0, "已有尺寸时不应再调 is_static_meme_candidate"

            # 调用方显式透传时零次体检
            calls["inspect"] = 0
            explicit = wb.build_image_detail(
                p, "sticker", sender="群友乙", raw="", blank=False,
                width=64, height=64)
            assert explicit["blank"] is False
            assert explicit["width"] == 64 and explicit["height"] == 64
            assert calls["inspect"] == 0
        finally:
            wb._图片体检 = old_inspect
            wb.is_static_meme_candidate = old_static
            wb._图片体检缓存.pop(p, None)


def test_on_message_quote_sticker_branch_single_ref_lookup():
    import re

    src = _read_bridge_combined_source()
    m = re.search(r"def on_message\(.*?(?=\n    def |\n\ndef |\Z)", src, re.S)
    assert m is not None
    body = m.group(0)
    assert body.count("_表情引用条目(引用图路径)") == 1
    assert "elif _引用是表情:" in body
    assert '_d["wxKind"] = "sticker"' in body
    assert '_d["isQuote"] = True' in body


def test_20261219_local_voice_log_model_is_real_local_name():
    import wx_logger

    calls = []
    old_emit = wx_logger.emit

    def capture_emit(*args, **kwargs):
        calls.append((args, kwargs))
        return old_emit(*args, **kwargs)

    with tempfile.TemporaryDirectory() as d:
        p = _write(os.path.join(d, "v.silk"), b"abc")
        old_resolver = wx_media._resolve_default_asr_paths
        wx_logger.emit = capture_emit
        try:
            wx_media._resolve_default_asr_paths = lambda: (
                "py", os.path.join(d, "faster-whisper-small"), "asr.py")
            got = wx_media.transcribe_voice(
                p, {"语音转文字": True, "语音接口": "local", "语音模型": ""},
                local_fn=lambda _path: ("你好", "ok"))
            ev = [kw for _a, kw in calls if kw.get("event") == "media.asr"][-1]
            assert got == ("你好", "ok")
            assert ev.get("engine") == "local"
            assert ev.get("model") == "faster-whisper-small"
            assert ev.get("model") != "whisper-1"

            wx_media.transcribe_voice(
                p, {"语音转文字": True, "语音接口": "local", "语音模型": "自定义模型"},
                local_fn=lambda _path: ("在", "ok"))
            ev2 = [kw for _a, kw in calls if kw.get("event") == "media.asr"][-1]
            assert ev2.get("model") == "自定义模型"

            got3 = wx_media.transcribe_voice(
                "", {"语音转文字": True, "语音接口": "http://127.0.0.1:1/v1"})
            ev3 = [kw for _a, kw in calls if kw.get("event") == "media.asr"][-1]
            assert got3 == (None, "未启用或无文件")
            assert ev3.get("engine") == "http" and ev3.get("model") == "whisper-1"
        finally:
            wx_media._resolve_default_asr_paths = old_resolver
            wx_logger.emit = old_emit


def test_20261219_clean_asr_hallucination_folds_only_short_repeat():
    c = wx_media.clean_asr_hallucination
    assert c("夜三夜三夜三夜三") == "夜三"
    assert c("夜三夜三夜三。") == "夜三"
    assert c("好的好的好的") == "好的"
    assert c("你好你好") == "你好你好"
    assert c("哈哈哈") == "哈哈哈"
    assert c("啊啊啊啊") == "啊啊啊啊"
    assert c("嘿嘿嘿") == "嘿嘿嘿"
    assert c("666") == "666"
    assert c("55555") == "55555"
    assert c("正常的一句话中间夜三夜三夜三不算整句") == "正常的一句话中间夜三夜三夜三不算整句"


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
