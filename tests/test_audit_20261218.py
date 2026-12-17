# -*- coding: utf-8 -*-
"""2026-12-18 全量复查 AUD-05/07/08/09/10/11 纯逻辑回归单测（不连微信、不访问网络）。"""

import contextlib
import html
import io
import json
import os
import sys
import tempfile
import time

_HOME = tempfile.mkdtemp(prefix="wx-audit-20261218-")
os.environ["DSH_HOME"] = _HOME
os.environ["DSH_WECHAT_BRIDGE_LOG_FILE"] = "null"
os.environ["DSH_WECHAT_BRIDGE_PY_EVENTS_FILE"] = "null"
os.environ.setdefault("PYTHONUTF8", "1")
os.environ.setdefault("PYTHONIOENCODING", "utf-8")

HERE = os.path.dirname(os.path.abspath(__file__))
BRIDGE = os.path.abspath(os.path.join(HERE, "..", "bridge"))
if BRIDGE not in sys.path:
    sys.path.insert(0, BRIDGE)
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import wx_wxgf  # noqa: E402
from PIL import Image  # noqa: E402
# 复用 type8 的隔离夹具：它会把 DSH_HOME 指到临时根并首次 import wx_config/wx_inbound。
# 必须在任何 wx_config import 之前加载，保证所有后续用例看到同一套隔离路径。
import test_emoji_appmsg_type8 as t8  # noqa: E402
import wx_inbound  # noqa: E402
import wx_config  # noqa: E402


class _Patched:
    def __init__(self, obj, name, value):
        self.obj = obj
        self.name = name
        self.value = value
        self.old = None

    def __enter__(self):
        self.old = getattr(self.obj, self.name)
        setattr(self.obj, self.name, self.value)
        return self

    def __exit__(self, *a):
        setattr(self.obj, self.name, self.old)
        return False


def _fake_container(color_n=0, alpha_n=0, header=None, parse_mode="length_chain"):
    streams = []
    idx = 0
    for _ in range(color_n):
        streams.append(wx_wxgf.WxgfStream(idx, 0, b"c", "color", wx_wxgf.SpsInfo(1, 8, 8)))
        idx += 1
    for _ in range(alpha_n):
        streams.append(wx_wxgf.WxgfStream(idx, 0, b"a", "alpha", wx_wxgf.SpsInfo(0, 8, 8)))
        idx += 1
    return wx_wxgf.WxgfContainer(header=header, streams=streams, parse_mode=parse_mode)


def test_aud07_wxgf_max_bytes_and_pixels_fail_closed():
    # 输入体积熔断
    res = wx_wxgf.decode_wxgf(b"wxgf" + b"x" * 100, max_bytes=16)
    assert res.frames == []

    # 像素熔断：即使 parse_wxgf 已被调用来构造容器，超过 max_pixels 也不能起 ffmpeg/Pillow。
    calls = []
    bad_header = wx_wxgf.WxgfHeader(header_len=28, version=1, width=5000, height=5000)
    container = _fake_container(color_n=1, header=bad_header)
    with _Patched(wx_wxgf, "parse_wxgf", lambda _d: container), \
         _Patched(wx_wxgf, "_decode_single_hevc_stream", lambda *a, **k: calls.append(1) or []):
        res = wx_wxgf.decode_wxgf(b"x" * 64, total_timeout=1.0)
    assert res.frames == []
    assert calls == [], "像素超限必须在任何 ffmpeg 子进程解码之前拦下"


def test_aud07_total_timeout_bounds_pair_storm_and_asymmetric_pairing():
    # 10 组交替 Pair：old code 最多 48 次 ffmpeg 串行；新 code 必须在 0.09s 总预算内尽早 timed_out。
    container = _fake_container(color_n=10, alpha_n=10)
    calls = []

    def slow_decode(_data, pix_fmt, limit=24, ffmpeg_exe=None):
        calls.append((pix_fmt, limit))
        time.sleep(0.03)
        if pix_fmt == "gray":
            return [Image.new("L", (8, 8), 128)]
        return [Image.new("RGB", (8, 8), (10, 20, 30))]

    with _Patched(wx_wxgf, "parse_wxgf", lambda _d: container), \
         _Patched(wx_wxgf, "_decode_single_hevc_stream", slow_decode):
        res = wx_wxgf.decode_wxgf(b"x" * 64, limit=24, total_timeout=0.09)
    assert res.timed_out is True
    assert len(calls) < 20, "不能把 10 对（20 个子进程）全部跑完"
    assert len(res.frames) < 10

    # 非对称：3 color + 2 alpha，应尽力配 2 对并追加剩余 color，标记 degraded。
    asym = _fake_container(color_n=3, alpha_n=2)
    colors = []

    def fast_decode(_data, pix_fmt, limit=24, ffmpeg_exe=None):
        if pix_fmt == "gray":
            return [Image.new("L", (8, 8), 128)]
        colors.append(1)
        return [Image.new("RGB", (8, 8), (10 * len(colors), 20, 30))]

    with _Patched(wx_wxgf, "parse_wxgf", lambda _d: asym), \
         _Patched(wx_wxgf, "_decode_single_hevc_stream", fast_decode):
        res2 = wx_wxgf.decode_wxgf(b"x" * 64, limit=24, total_timeout=2.0)
    assert res2.degraded is True
    assert len(res2.frames) == 3, res2.frames
    assert len(colors) == 3


def test_aud07_static_probe_prefers_limit4_and_widens_only_when_blank():
    from PIL import ImageDraw
    nonblank = Image.new("RGB", (8, 8), (255, 255, 255))
    ImageDraw.Draw(nonblank).rectangle((1, 1, 6, 6), fill=(220, 40, 40))
    blank = Image.new("RGB", (8, 8), (255, 255, 255))
    calls = []

    def fake_decode_nb(_data, limit=24, **kw):
        calls.append(limit)
        return wx_wxgf.WxgfDecodeResult(frames=[nonblank.copy()], parse_mode="length_chain")

    with _Patched(wx_wxgf, "decode_wxgf", fake_decode_nb):
        raw = wx_wxgf.wxgf_to_image_bytes(b"x" * 64)
    assert raw is not None and raw[1] == "jpg"
    assert calls == [4], calls

    calls2 = []

    def fake_decode_blank_then_ok(_data, limit=24, **kw):
        calls2.append(limit)
        if limit == 4:
            return wx_wxgf.WxgfDecodeResult(frames=[blank.copy() for _ in range(4)], parse_mode="length_chain")
        return wx_wxgf.WxgfDecodeResult(frames=[blank.copy(), nonblank.copy()], parse_mode="length_chain")

    with _Patched(wx_wxgf, "decode_wxgf", fake_decode_blank_then_ok):
        raw2 = wx_wxgf.wxgf_to_image_bytes(b"x" * 64)
    assert raw2 is not None and raw2[1] == "jpg"
    assert calls2 == [4, 24], calls2


def test_aud07_static_probe_no_budget_float_zero_and_requires_four_blank_frames():
    from PIL import ImageDraw
    blank = Image.new("RGB", (8, 8), (255, 255, 255))
    nonblank = Image.new("RGB", (8, 8), (255, 255, 255))
    ImageDraw.Draw(nonblank).rectangle((1, 1, 6, 6), fill=(220, 40, 40))

    # 1) total_timeout=0 是无预算：必须传 0.0（不能覆盖回默认 15 秒）；1 帧纯白不得再跑一遍 limit=24。
    calls = []

    def fake_single_blank(_data, limit=24, **kw):
        calls.append((limit, kw.get("total_timeout")))
        return wx_wxgf.WxgfDecodeResult(frames=[blank.copy()], parse_mode="length_chain")

    with _Patched(wx_wxgf, "decode_wxgf", fake_single_blank):
        raw = wx_wxgf.wxgf_to_image_bytes(b"x" * 64, total_timeout=0)
    assert raw is not None and raw[1] == "jpg"
    assert calls == [(4, 0.0)], calls

    # 2) 只有 3 帧空白（len < 4）：即使有剩余预算也不扩到 24。
    calls2 = []

    def fake_three_blank(_data, limit=24, **kw):
        calls2.append((limit, kw.get("total_timeout")))
        return wx_wxgf.WxgfDecodeResult(frames=[blank.copy() for _ in range(3)], parse_mode="length_chain")

    with _Patched(wx_wxgf, "decode_wxgf", fake_three_blank):
        raw2 = wx_wxgf.wxgf_to_image_bytes(b"x" * 64, total_timeout=5.0)
    assert raw2 is not None and raw2[1] == "jpg"
    assert [c[0] for c in calls2] == [4], calls2

    # 3) total_timeout<0（无预算）且确实 4 帧全空白：允许扩到 24，两次都传 0.0。
    calls3 = []

    def fake_four_blank_then_nonblank(_data, limit=24, **kw):
        calls3.append((limit, kw.get("total_timeout")))
        if limit == 4:
            return wx_wxgf.WxgfDecodeResult(frames=[blank.copy() for _ in range(4)], parse_mode="length_chain")
        return wx_wxgf.WxgfDecodeResult(frames=[blank.copy(), nonblank.copy()], parse_mode="length_chain")

    with _Patched(wx_wxgf, "decode_wxgf", fake_four_blank_then_nonblank):
        raw3 = wx_wxgf.wxgf_to_image_bytes(b"x" * 64, total_timeout=-1.0)
    assert raw3 is not None and raw3[1] == "jpg"
    assert calls3 == [(4, 0.0), (24, 0.0)], calls3

    # 4) >=4 帧但前 4 帧并非全空白：已有非空白帧可选，不得重复扩探。
    calls4 = []

    def fake_four_with_nonblank(_data, limit=24, **kw):
        calls4.append((limit, kw.get("total_timeout")))
        return wx_wxgf.WxgfDecodeResult(
            frames=[blank.copy(), blank.copy(), blank.copy(), nonblank.copy()],
            parse_mode="length_chain",
        )

    with _Patched(wx_wxgf, "decode_wxgf", fake_four_with_nonblank):
        raw4 = wx_wxgf.wxgf_to_image_bytes(b"x" * 64, total_timeout=0)
    assert raw4 is not None and raw4[1] == "jpg"
    assert [c[0] for c in calls4] == [4], calls4


def test_aud11_card_cover_and_refer_emoji_both_preserved_without_overwrite():
    import test_emoji_appmsg_type8 as t8
    import wx_inbound

    tmp, funcs, capture, _ = t8._setup_inbound(fetch_fn=lambda url, **kw: (t8._GIF_SMALL, ""))
    cover_path = os.path.join(tmp, "cover.jpg")
    Image.new("RGB", (16, 16), (240, 30, 30)).save(cover_path, format="JPEG")
    orig_thumb = wx_inbound.download_media_thumb
    wx_inbound.download_media_thumb = lambda url, *a, **k: cover_path
    try:
        inner = (
            '<msg><appmsg appid="" sdkver="0"><title /><type>8</type>'
            '<appattach><attachid>0:0:' + t8.SAMPLE_A_MD5 + '</attachid>'
            '<emoticonmd5>' + t8.SAMPLE_A_MD5 + '</emoticonmd5>'
            '<emojiinfo>' + t8.SAMPLE_A_EMOJIINFO + '</emojiinfo>'
            '</appattach></appmsg></msg>'
        )
        raw = (
            '<msg><appmsg appid="" sdkver="0"><type>51</type>'
            '<title>带封面的视频号</title>'
            '<finderFeed><nickname>封面作者</nickname><desc>视频描述</desc>'
            '<mediaList><media><videoPlayDuration>12</videoPlayDuration>'
            '<coverUrl>https://finder.video.qq.com/251/cover.jpg</coverUrl>'
            '</media></mediaList></finderFeed>'
            '<refermsg><type>49</type><svrid>9876543210</svrid>'
            '<content>' + html.escape(inner, quote=True) + '</content></refermsg>'
            '</appmsg></msg>'
        )
        msg = {
            "username": "wxid_test", "type": "文件/链接/卡片", "local_type": 49,
            "local_id": 12628, "sender_username": "wxid_test",
            "create_time": time.time(), "content": raw,
        }
        funcs["on_message"](msg, listener=None)
        assert capture["payloads"], "带封面+引用的卡片必须入站成功"
        payload = capture["payloads"][-1]["payload"]
        paths = payload["图片"]
        sticker_path = os.path.join(tmp, "stickers", t8.SAMPLE_A_MD5 + ".gif")
        assert cover_path in paths, f"卡片封面不能丢：{paths}"
        assert sticker_path in paths, f"引用表情包不能丢：{paths}"
        detail_by_path = {d.get("path"): d for d in payload["图片明细"]}
        assert detail_by_path[cover_path]["wxKind"] == "finder_cover"
        assert not detail_by_path[cover_path].get("isQuote")
        assert detail_by_path[sticker_path]["wxKind"] == "sticker"
        assert detail_by_path[sticker_path].get("isQuote") is True
    finally:
        wx_inbound.download_media_thumb = orig_thumb


def test_aud05_cursor_path_respects_dsh_home():
    import wx_config
    import wx_inbound
    assert wx_config.CURSOR_PATH == os.path.join(os.path.dirname(wx_inbound.INBOUND_DIR), "wechat-bridge-cursor.json")
    assert os.path.dirname(wx_config.CURSOR_PATH) == os.path.dirname(wx_inbound.INBOUND_DIR)


def test_aud09_compat_layer_no_cross_module_pollution_and_del_cleanup():
    import wechat_bridge as wb
    import wx_config
    import wx_inbound
    import wx_window
    import wx_win.process_main as process_main
    import wx_win.monitors as monitors
    import wx_win.guards as guards
    import wx_win.popout as popout
    import wx_win.input_send as input_send

    # _BridgeCompatModule: name 原本只在 wx_config，不应空降到其他子模块；del 后恢复 wx_config。
    old_sync = wx_config._SYNC_MODULES
    owners_before = {m: ('_AUDIT_ONLY_FLAG' in vars(m)) for m in (wx_config, wx_inbound, process_main)}
    wx_config._AUDIT_ONLY_FLAG = "orig"
    try:
        wb._AUDIT_ONLY_FLAG = "patched"
        assert wx_config._AUDIT_ONLY_FLAG == "patched"
        assert "_AUDIT_ONLY_FLAG" not in vars(wx_inbound)
        del wb._AUDIT_ONLY_FLAG
        assert wx_config._AUDIT_ONLY_FLAG == "orig"
        assert "_AUDIT_ONLY_FLAG" not in vars(wx_inbound)
    finally:
        try:
            del wx_config._AUDIT_ONLY_FLAG
        except AttributeError:
            pass
        wx_config._SYNC_MODULES = old_sync

    # _WxWindowCompatModule: 只同步到原本拥有该符号的 process_main；del 恢复原值且不残留到其他子模块。
    old_names = wx_window.WECHAT_PROCESS_NAMES
    sentinel = ("audit.exe",)
    others = [monitors, guards, popout, input_send]
    had = {id(m): ("WECHAT_PROCESS_NAMES" in vars(m)) for m in [process_main] + others}
    try:
        wx_window.WECHAT_PROCESS_NAMES = sentinel
        assert process_main.WECHAT_PROCESS_NAMES == sentinel
        for m in others:
            if not had[id(m)]:
                assert "WECHAT_PROCESS_NAMES" not in vars(m), "不得污染原本没有该符号的子模块"
        del wx_window.WECHAT_PROCESS_NAMES
        assert process_main.WECHAT_PROCESS_NAMES == old_names
        for m in others:
            if not had[id(m)]:
                assert "WECHAT_PROCESS_NAMES" not in vars(m)
    finally:
        if "WECHAT_PROCESS_NAMES" not in vars(wx_window):
            wx_window.WECHAT_PROCESS_NAMES = old_names
        process_main.WECHAT_PROCESS_NAMES = old_names


def test_aud08_ensure_gui_main_window_passes_verify_ready_keyword():
    import wx_win.process_main as pm

    calls = []

    class FakeGUI:
        def __init__(self, hwnd=None):
            self.main_hwnd = hwnd or 100
            self._uia_window_kind = (self.main_hwnd, "main")

    def reveal(h, log=None, **kwargs):
        calls.append((h, log, kwargs))
        return True

    box = {"gui": None}
    gui = pm.ensure_gui_main_window(
        gui_box=box, gui_cls=FakeGUI, cfg={}, log=lambda *a: None,
        fix_fn=lambda *a: True, find_main_fn=lambda *a: 9001,
        quiet_fn=lambda *a: None, park_fn=lambda *a: None, reveal_fn=reveal,
    )
    assert gui.main_hwnd == 9001
    assert calls and calls[0][0] == 9001 and calls[0][2].get("verify_ready") is True


def test_aud10_python_logger_paths_dynamic_and_debug_expire_notice_once():
    import wx_logger

    old_home = os.environ.get("DSH_HOME")
    old_log_file = os.environ.get("DSH_WECHAT_BRIDGE_LOG_FILE")
    old_ev_file = os.environ.get("DSH_WECHAT_BRIDGE_PY_EVENTS_FILE")
    new_home = tempfile.mkdtemp(prefix="wx-logger-audit-home-")
    try:
        os.environ["DSH_HOME"] = new_home
        # 让动态 DSH_HOME 日志路径真正可用（顶层默认设为 null 只为隔离磁盘写入）。
        os.environ.pop("DSH_WECHAT_BRIDGE_LOG_FILE", None)
        os.environ.pop("DSH_WECHAT_BRIDGE_PY_EVENTS_FILE", None)
        wx_logger.reset_loggers()
        wx_logger.apply_log_policy(level="INFO", debug_until_ms=0, events_enabled=False)
        with contextlib.redirect_stdout(io.StringIO()):
            wx_logger.log_info("audit", "dynamic-home-marker")
        new_log = os.path.join(new_home, "logs", "wechat-bridge.log")
        assert os.path.isfile(new_log)
        assert "dynamic-home-marker" in open(new_log, encoding="utf-8").read()

        # 到期通知只发一次（并发/多次查询不重复刷屏）
        wx_logger.reset_loggers()
        wx_logger.apply_log_policy(level="INFO", debug_until_ms=int(time.time() * 1000) - 1000, events_enabled=False)
        with contextlib.redirect_stdout(io.StringIO()):
            assert wx_logger.effective_level() == "INFO"
            assert wx_logger.effective_level() == "INFO"
            wx_logger.log_info("audit", "after-expire-marker")
        content = open(new_log, encoding="utf-8").read()
        assert content.count("临时 DEBUG 已到期") == 1, content.count("临时 DEBUG 已到期")
    finally:
        if old_home is None:
            os.environ.pop("DSH_HOME", None)
        else:
            os.environ["DSH_HOME"] = old_home
        if old_log_file is None:
            os.environ.pop("DSH_WECHAT_BRIDGE_LOG_FILE", None)
        else:
            os.environ["DSH_WECHAT_BRIDGE_LOG_FILE"] = old_log_file
        if old_ev_file is None:
            os.environ.pop("DSH_WECHAT_BRIDGE_PY_EVENTS_FILE", None)
        else:
            os.environ["DSH_WECHAT_BRIDGE_PY_EVENTS_FILE"] = old_ev_file
        wx_logger.reset_loggers()
        wx_logger.apply_log_policy(level="INFO", debug_until_ms=0, events_enabled=False)


def test_log_level_policy_command_uses_configured_level():
    import wx_db_reader

    seen = []

    def fake_apply(level=None, debug_until_ms=None, events_enabled=None):
        seen.append((level, debug_until_ms, events_enabled))
        return {
            "configuredLevel": "INFO",
            "effectiveLevel": "INFO",
            "debugUntilMs": 0,
            "eventsEnabled": False,
        }

    out = io.StringIO()
    with _Patched(wx_db_reader.wx_config, "apply_log_policy", fake_apply):
        with contextlib.redirect_stdout(out):
            pol = wx_db_reader._执行宿主日志策略指令({
                "level": "INFO",
                "debugUntilMs": 0,
                "eventsEnabled": False,
            })
    text = out.getvalue()
    assert seen == [("INFO", 0, False)], seen
    assert pol["configuredLevel"] == "INFO"
    assert "[INFO] [cfg]" in text
    assert "configuredLevel=INFO" in text
    assert "level=INFO |" not in text, "日志字段不应再以 level= 冲突，而是 configuredLevel="


def test_log_wrappers_tolerate_level_field_conflict():
    import wx_logger

    wx_logger.reset_loggers()
    wx_logger.apply_log_policy(level="DEBUG", debug_until_ms=0, events_enabled=False)
    out = io.StringIO()
    try:
        with contextlib.redirect_stdout(out):
            wx_logger.log_debug("cfg", "m-debug", level="ERROR", configuredLevel="DEBUG", keepMe="ok")
            wx_logger.log_info("cfg", "m-info", level="ERROR", configuredLevel="INFO", keepMe="ok")
            wx_logger.log_warn("cfg", "m-warn", level="ERROR", configuredLevel="WARN", exc=False, keepMe="ok")
            wx_logger.log_error("cfg", "m-error", level="INFO", configuredLevel="ERROR", exc=False, keepMe="ok")
        text = out.getvalue()
        assert "[DEBUG] [cfg] m-debug" in text
        assert "[INFO] [cfg] m-info" in text
        assert "[WARN] [cfg] m-warn" in text
        assert "[ERROR] [cfg] m-error" in text
        assert "configuredLevel=DEBUG" in text
        assert "configuredLevel=INFO" in text
        assert "configuredLevel=WARN" in text
        assert "configuredLevel=ERROR" in text
        assert "keepMe=ok" in text
        assert "| level=" not in text
    finally:
        wx_logger.apply_log_policy(level="INFO", debug_until_ms=0, events_enabled=False)


def _main():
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
                import traceback
                traceback.print_exc()
    print("---- %d passed, %d failed" % (passed, fails))
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(_main())
