# -*- coding: utf-8 -*-
r"""wx_media / wx_ops 的纯逻辑单测。

跑法：
  $py = "$env:USERPROFILE\.dsh\wechat-bridge-runtime\python\python.exe"
  & $py "tests\test_wx_media_ops.py"

不连微信、不读微信库、不发消息、不碰真实剪贴板、不弹真实通知。
"""

import base64
import json
import os
import sys
import tempfile
import time
from pathlib import Path
from unittest import mock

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
    assert res == {
        "kind": "pat",
        "text": '[拍一拍] "群名片乙" 拍了拍 "小鲸鱼" 的狗头',
        "at_me": True,
    }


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
    assert res == {
        "kind": "pat",
        "text": "[拍一拍] 群友 拍了拍 小鲸鱼",
        "at_me": True,
    }


def test_pat_strips_html_tags_and_detects_wo():
    raw = (
        '<sysmsg type="pat"><pat><pattedusername>我</pattedusername>'
        "<template><![CDATA[<b>某甲</b> 拍了拍 <i>我</i> 的脑袋]]></template>"
        "</pat></sysmsg>"
    )
    res = wx_media.parse_system_event(raw, "pat", None, self_names=[])
    assert res["text"] == "[拍一拍] 某甲 拍了拍 我 的脑袋"
    assert res["at_me"] is True


def test_pat_default_names_include_xiaojingyu():
    res = wx_media.parse_system_event("某乙 拍了拍 小鲸鱼", "", None)
    assert res["kind"] == "pat" and res["at_me"] is True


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


def test_prepare_animated_gif_takes_first_frame():
    from PIL import Image
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "anim.gif")
        frames = [Image.new("RGB", (4, 4), (255, 0, 0)),
                  Image.new("RGB", (4, 4), (0, 255, 0))]
        frames[0].save(p, save_all=True, append_images=frames[1:], duration=100, loop=0)
        send, temp = wx_media.prepare_image_for_paste(p)
        try:
            assert temp and send == temp
            with Image.open(temp) as out:
                assert out.mode == "RGB"
        finally:
            if temp:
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


def test_wx_window_has_typing_activity():
    assert wx_window.has_typing_activity(99999, True) == (True, "输入法正在组合/选词")
    active, why = wx_window.has_typing_activity(3999, False, threshold_ms=4000)
    assert active is True and "idle" in why
    assert wx_window.has_typing_activity(4000, False, threshold_ms=4000) == (False, "")
    assert wx_window.has_typing_activity(99999, False) == (False, "")
    assert wx_window.has_typing_activity("坏", False) == (False, "")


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


def test_wx_window_send_via_popout_background_guard_defers_without_writes():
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

    def _run(initial, ime_active, fg_active, draft_active):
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
                foreground_fn=lambda _h: fg_active,
                draft_fn=lambda _e: draft_active,
                post_enter_fn=lambda h, _e: post_calls.append(h) or True,
            )
        return res, edit, post_calls

    # 目标子窗在前台
    res, edit, posts = _run("", False, True, False)
    assert res["ok"] is False and res.get("defer") is True
    assert res.get("defer_kind") == "typing"
    assert edit.pattern.Value == "" and posts == []

    # 输入框已有主人草稿：绝不覆盖
    res, edit, posts = _run("主人正在写的草稿", False, False, True)
    assert res["ok"] is False and res.get("defer") is True
    assert edit.pattern.Value == "主人正在写的草稿" and posts == []

    # 输入法仍在组合：即使子窗不在前台也延后
    res, edit, posts = _run("", True, False, False)
    assert res["ok"] is False and res.get("defer") is True
    assert res.get("defer_kind") == "ime"
    assert edit.pattern.Value == "" and posts == []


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


def test_wx_window_popout_image_guard_defers_on_draft():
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
            draft_fn=lambda _e: True,
            foreground_fn=lambda _h: False,
        )
    assert res["ok"] is False and res.get("defer") is True
    assert res.get("defer_kind") == "typing"
    assert pasted == []
    assert edit.pattern.Value == "主人正在写的草稿"
    assert edit.keys == []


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
    assert calls == [(555, 6)]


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
