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


def test_py01_identity_replace_and_listener_lock_source():
    import wx_db_reader

    old = dict(wx_db_reader._本机身份缓存)
    old_names = list(old.get("names") or [])
    try:
        wx_db_reader._本机身份缓存["wxid"] = "wxid_old"
        wx_db_reader._本机身份缓存["names"] = ["旧昵称"]
        wx_db_reader._记录本机身份("wxid_new", ["新昵称"], replace=True)
        assert wx_db_reader._本机身份缓存["wxid"] == "wxid_new"
        assert wx_db_reader._本机身份缓存["names"] == ["新昵称"]

        wx_db_reader._记录本机身份("wxid_reset", ["重置昵称"], reset=True)
        assert wx_db_reader._本机身份缓存["wxid"] == "wxid_reset"
        assert wx_db_reader._本机身份缓存["names"] == ["重置昵称"]
    finally:
        wx_db_reader._本机身份缓存.clear()
        wx_db_reader._本机身份缓存.update(old)
        wx_db_reader._本机身份缓存["names"] = old_names

    db_src = open(os.path.join(BRIDGE, "wx_db_reader.py"), encoding="utf-8").read()
    assert "_listener_lock = threading.Lock()" in db_src
    assert "with _listener_lock:" in db_src
    assert 'close_fn = getattr(_old_db, "close", None)' in db_src
    assert "replace=True" in db_src
    bridge_src = open(os.path.join(BRIDGE, "wechat_bridge.py"), encoding="utf-8").read()
    assert "with wd._listener_lock:" in bridge_src


def test_py02_media_bg_semaphore_bounds_and_reinject_released():
    import threading as _threading
    import test_emoji_appmsg_type8 as t8
    import wx_inbound

    src = open(os.path.join(BRIDGE, "wx_inbound.py"), encoding="utf-8").read()
    assert "_media_bg_sem = threading.Semaphore(3)" in src
    assert "with _http_bg_sem" not in src.split("def _媒体后台解析槽", 1)[1].split(
        "def install_inbound", 1)[0]

    tmp, funcs, capture, _ = t8._setup_inbound()
    old_sem = wx_inbound._media_bg_sem
    old_transcribe = wx_inbound.transcribe_voice
    old_new_trace = wx_inbound.new_trace_id
    gate = _threading.Event()
    active = {"n": 0, "max": 0, "entered": 0}
    seen = []

    class FakeDL:
        def download_voice(self, username, local_id, save_dir=None, shard=None, to_wav=True):
            return os.path.join(str(save_dir), "voice_test.wav")

    funcs["媒体"]["下载器"] = FakeDL()
    wx_inbound._media_bg_sem = _threading.Semaphore(1)

    def fake_transcribe(path, cfg):
        active["n"] += 1
        active["entered"] += 1
        active["max"] = max(active["max"], active["n"])
        gate.wait(2.0)
        active["n"] -= 1
        return "你好", ""

    wx_inbound.transcribe_voice = fake_transcribe

    def probe_new_trace():
        got = wx_inbound._media_bg_sem.acquire(blocking=False)
        if got:
            wx_inbound._media_bg_sem.release()
        seen.append(got)
        return old_new_trace()

    wx_inbound.new_trace_id = probe_new_trace
    threads = []
    try:
        for i in range(2):
            msg = {
                "username": "wxid_test", "type": "语音",
                "local_id": 13000 + i, "sender_username": "wxid_test",
                "create_time": time.time() + i, "content": "1",
            }
            th = _threading.Thread(
                target=funcs["_语音转写线程"],
                args=(msg, None, {"duration_sec": 1, "fallback_text": "[语音 1秒]"}),
                daemon=True,
            )
            th.start()
            threads.append(th)
        deadline = time.time() + 2.0
        while active["entered"] < 1 and time.time() < deadline:
            time.sleep(0.02)
        time.sleep(0.15)
        assert active["entered"] == 1, active
        assert active["max"] == 1, active
        gate.set()
        for th in threads:
            th.join(3.0)
            assert not th.is_alive(), "重投 on_message 不得在持有媒体信号量时死锁"
        assert active["max"] == 1
        assert seen and all(seen), "重投 on_message 前必须已释放 _media_bg_sem：%r" % (seen,)
    finally:
        gate.set()
        for th in threads:
            th.join(1.0)
        wx_inbound._media_bg_sem = old_sem
        wx_inbound.transcribe_voice = old_transcribe
        wx_inbound.new_trace_id = old_new_trace


def test_voice_save_retries_without_holding_lock_then_transcribes():
    import threading as _threading
    import test_emoji_appmsg_type8 as t8

    tmp, funcs, capture, _ = t8._setup_inbound()
    valid = os.path.join(tmp, "voices", "voice_ok.wav")
    os.makedirs(os.path.dirname(valid), exist_ok=True)
    with open(valid, "wb") as f:
        f.write(b"RIFF" + b"\x00" * 2048)
    attempts = []

    class FakeDL:
        def download_voice(self, username, local_id, save_dir=None, shard=None, to_wav=True):
            attempts.append((username, local_id, to_wav))
            return valid if len(attempts) >= 3 else None

    funcs["媒体"]["下载器"] = FakeDL()
    sleeps = []
    lock_free_during_sleep = []

    def fake_sleep(sec):
        sleeps.append(sec)
        ok = _threading.Event()

        def probe():
            with funcs["_媒体类型锁"]("语音"):
                ok.set()

        th = _threading.Thread(target=probe, daemon=True)
        th.start()
        lock_free_during_sleep.append(ok.wait(0.5))
        th.join(0.5)

    transcribed = []

    def fake_transcribe(path, cfg):
        transcribed.append((path, dict(cfg)))
        return "转写成功", ""

    old_sleep = wx_inbound.time.sleep
    old_tr = wx_inbound.transcribe_voice
    try:
        wx_inbound.time.sleep = fake_sleep
        wx_inbound.transcribe_voice = fake_transcribe
        msg = {
            "username": "wxid_test", "type": "语音", "local_id": 13101,
            "sender_username": "wxid_test", "create_time": time.time(), "content": "1",
        }
        funcs["_语音转写线程"](msg, None, {"duration_sec": 3, "fallback_text": "[语音 3秒]"})
    finally:
        wx_inbound.time.sleep = old_sleep
        wx_inbound.transcribe_voice = old_tr

    assert len(attempts) == 3, attempts
    assert sleeps == [0.4, 0.8], sleeps
    assert lock_free_during_sleep and all(lock_free_during_sleep), (
        "退避 sleep 必须在语音类型锁外，不能持锁空等"
    )
    assert len(transcribed) == 1 and transcribed[0][0] == valid
    assert transcribed[0][1].get("语音接口") == "local"
    assert len(capture["payloads"]) == 1, capture["logs"][-5:]
    assert capture["payloads"][0]["payload"]["text"] == "[语音 3秒]：转写成功"


def test_voice_missing_warns_and_degrades_to_duration():
    import test_emoji_appmsg_type8 as t8

    tmp, funcs, capture, _ = t8._setup_inbound()
    attempts = []

    class FakeDL:
        def download_voice(self, username, local_id, save_dir=None, shard=None, to_wav=True):
            attempts.append((username, local_id, to_wav))
            return None

    funcs["媒体"]["下载器"] = FakeDL()
    sleeps = []
    warns = []
    transcribe_calls = []

    old_sleep = wx_inbound.time.sleep
    old_warn = wx_inbound.log_warn
    old_tr = wx_inbound.transcribe_voice
    try:
        wx_inbound.time.sleep = lambda d: sleeps.append(d)
        wx_inbound.log_warn = lambda mod, msg, **kw: warns.append((mod, msg, kw))
        wx_inbound.transcribe_voice = lambda *a, **k: transcribe_calls.append((a, k)) or ("不该", "")
        msg = {
            "username": "wxid_test", "type": "语音", "local_id": 13102,
            "sender_username": "wxid_test", "create_time": time.time(), "content": "1",
        }
        funcs["_语音转写线程"](msg, None, {"duration_sec": 4, "fallback_text": "[语音 4秒]"})
    finally:
        wx_inbound.time.sleep = old_sleep
        wx_inbound.log_warn = old_warn
        wx_inbound.transcribe_voice = old_tr

    assert len(attempts) == 4, attempts
    assert sleeps == [0.4, 0.8, 1.5], sleeps
    assert transcribe_calls == []
    assert len(warns) == 1, warns
    mod, text, kw = warns[0]
    assert mod == "inbound" and "语音落盘为空" in text
    assert kw.get("event") == "media.voice_missing"
    assert kw.get("chat") == "wxid_test" and kw.get("localId") == 13102
    assert len(capture["payloads"]) == 1, capture["logs"][-5:]
    assert capture["payloads"][0]["payload"]["text"] == "[语音 4秒]"


def test_voice_requeue_expiry_uses_original_delay_and_caps_extreme_lag():
    import test_emoji_appmsg_type8 as t8

    tmp, funcs, capture, _ = t8._setup_inbound()
    wx_inbound.CFG["群上下文条数"] = 0
    now = time.time()

    def voice_msg(local_id, create_time, queued_ts):
        return {
            "username": "123456@chatroom", "type": "文本", "local_type": 1,
            "local_id": local_id, "sender_username": "wxid_member",
            "create_time": create_time, "content": "[语音 12秒]：后台转写正文",
            "_voice_queued_ts": queued_ts,
        }

    # 进入后台前只延迟 2 秒，转写+排队耗时 150 秒（<180）：按原始延迟判龄，应放行。
    funcs["on_message"](voice_msg(13201, now - 152.0, now - 150.0), None, _重投=True)
    assert len(capture["payloads"]) == 1, capture["logs"][-5:]
    assert "后台转写正文" in capture["payloads"][0]["payload"]["text"]
    assert not any("群消息过期" in x for x in capture["logs"])

    # 进入后台前就已经延迟 100 秒：仍按原规则过期。
    funcs["on_message"](voice_msg(13202, now - 120.0, now - 20.0), None, _重投=True)
    assert len(capture["payloads"]) == 1
    assert sum(1 for x in capture["logs"] if "群消息过期" in x) == 1

    # 排队+转写极端滞后 298 秒（>180）：即便原始延迟只有 2 秒也按过期丢弃。
    funcs["on_message"](voice_msg(13203, now - 300.0, now - 298.0), None, _重投=True)
    assert len(capture["payloads"]) == 1
    assert sum(1 for x in capture["logs"] if "群消息过期" in x) == 2


def test_py03_win32_structs_top_level_and_locked_lazy_protos():
    import types as _types
    import wx_win.monitors as monitors
    import wx_win.guards as guards

    mon_src = open(monitors.__file__, encoding="utf-8").read()
    guard_src = open(guards.__file__, encoding="utf-8").read()
    assert mon_src.count("class DISPLAY_DEVICEW(") == 1
    assert mon_src.count("class MONITORINFOEXW(") == 1
    assert guard_src.count("class GUITHREADINFO(") == 1
    assert "_MONITORS_PROTO_LOCK" in mon_src and "with _MONITORS_PROTO_LOCK:" in mon_src
    assert "_GUARDS_PROTO_LOCK" in guard_src and "with _GUARDS_PROTO_LOCK:" in guard_src
    assert hasattr(monitors, "DISPLAY_DEVICEW")
    assert hasattr(monitors, "MONITORINFOEXW")
    assert hasattr(guards, "GUITHREADINFO")

    class _Fn:
        def __init__(self):
            self.argtypes = None
            self.restype = None

        def __call__(self, *a, **k):
            return 0

    user32_names = (
        "EnumDisplayDevicesW", "GetMonitorInfoW", "EnumDisplayMonitors",
        "GetDpiForWindow", "MonitorFromPoint", "GetWindowPlacement",
        "SetWindowPlacement", "GetForegroundWindow", "GetWindowThreadProcessId",
        "GetGUIThreadInfo", "SendMessageTimeoutW", "EnumWindows",
        "IsWindowVisible", "IsIconic", "GetClassNameW", "GetWindowRect",
        "GetProcessWindowStation", "GetUserObjectInformationW",
        "OpenInputDesktop", "CloseDesktop",
    )
    fake_user32 = _types.SimpleNamespace(**{n: _Fn() for n in user32_names})
    cb_a = monitors._ensure_monitor_user32_protos(fake_user32)
    cb_b = monitors._ensure_monitor_user32_protos(fake_user32)
    assert cb_a is cb_b
    assert fake_user32.EnumDisplayDevicesW.argtypes is not None
    assert fake_user32.EnumDisplayMonitors.argtypes is not None
    assert fake_user32.EnumDisplayDevicesW.restype is not None

    guards._ensure_guards_user32_protos(fake_user32)
    guards._ensure_guards_user32_protos(fake_user32)
    assert fake_user32.GetGUIThreadInfo.argtypes is not None
    assert fake_user32.SendMessageTimeoutW.argtypes is not None
    assert fake_user32.EnumWindows.argtypes is not None

    fake_imm = _types.SimpleNamespace(**{
        n: _Fn() for n in (
            "ImmGetDefaultIMEWnd", "ImmGetContext",
            "ImmGetCompositionStringW", "ImmReleaseContext",
        )
    })
    guards._ensure_guards_imm32_protos(fake_imm)
    assert fake_imm.ImmGetContext.argtypes is not None
    assert fake_imm.ImmReleaseContext.argtypes is not None
    assert fake_imm.ImmGetCompositionStringW.argtypes is not None

    fake_dwm = _types.SimpleNamespace(DwmGetWindowAttribute=_Fn())
    guards._ensure_guards_dwmapi_protos(fake_dwm)
    assert fake_dwm.DwmGetWindowAttribute.argtypes is not None


def test_py04_int_and_refresh_config_single_field_tolerance():
    import wx_batch
    import wx_config

    assert wx_config._整数("abc", 7) == 7
    assert wx_config._整数("", 7) == 7
    assert wx_config._整数(None, 7) == 7
    assert wx_config._整数("0", 7) == 0
    assert wx_config._整数(0, 7) == 0
    assert wx_config._整数("12", 7) == 12
    assert wx_config._整数(-3, 7, 0, 50) == 0
    assert wx_config._整数(100, 7, 0, 50) == 50
    assert wx_config._整数(值="5", 默认值=2, 最小值=0, 最大值=9) == 5

    old_http = wx_config.http_json
    old_disk = wx_config._读磁盘配置
    old_bc = wx_config._broadcast
    old_apply = wx_config.apply_log_policy
    captured = {}

    def fake_bc(name, value):
        captured[name] = value

    try:
        wx_config._读磁盘配置 = lambda: {}
        wx_config._broadcast = fake_bc
        wx_config.apply_log_policy = lambda **kw: None
        wx_config.http_json = lambda path, **kw: {"ok": True, "配置": {
            "群上下文条数": "abc",
            "群回复间隔秒": "",
            "群每小时上限": "oops",
            "群过期秒": 0,
            "批最短秒": "abc",
            "批静默秒": 0,
            "批最长秒": "12.5",
            "批过期秒": None,
            "AI乒乓上限": "x",
            "AI乒乓冷却秒": 0,
        }}
        assert wx_config.refresh_config() is True
        cfg = captured["CFG"]
        assert cfg["群上下文条数"] == 0
        assert cfg["群回复间隔秒"] == 0.0
        assert cfg["群每小时上限"] == 0.0
        assert cfg["群过期秒"] == 0.0
        assert cfg["批最短秒"] == 30.0
        assert cfg["批静默秒"] == 0.0
        assert cfg["批最长秒"] == 12.5
        assert cfg["批过期秒"] == 120.0
        assert cfg["AI乒乓上限"] == wx_batch.AI_PINGPONG_LIMIT
        assert cfg["AI乒乓冷却秒"] == 0.0

        captured.clear()
        wx_config.http_json = lambda path, **kw: {"ok": True, "配置": {}}
        assert wx_config.refresh_config() is True
        cfg2 = captured["CFG"]
        assert cfg2["群上下文条数"] == 0
        assert cfg2["群回复间隔秒"] == 0.0
        assert cfg2["群每小时上限"] == 0.0
        assert cfg2["群过期秒"] == 90.0
        assert cfg2["批最短秒"] == 30.0
        assert cfg2["批静默秒"] == 7.0
        assert cfg2["批最长秒"] == 90.0
        assert cfg2["批过期秒"] == 120.0
        assert cfg2["AI乒乓上限"] == wx_batch.AI_PINGPONG_LIMIT
        assert cfg2["AI乒乓冷却秒"] == wx_batch.AI_PINGPONG_COOL_SEC
    finally:
        wx_config.http_json = old_http
        wx_config._读磁盘配置 = old_disk
        wx_config._broadcast = old_bc
        wx_config.apply_log_policy = old_apply


def test_py05_outbox_stop_wait_and_send_guard_cap_source():
    src = open(os.path.join(BRIDGE, "wx_outbox.py"), encoding="utf-8").read()
    assert "time.sleep(delay)" not in src
    assert "time.sleep(first_delay)" not in src
    assert "_stop_event.wait(delay)" in src
    assert "_stop_event.wait(first_delay)" in src
    assert "_guard_elapsed >= 180.0 or _guard_attempt > 30" in src
    assert 'defer_reason="send_guard"' in src
    assert '_确认(item, False,\n                                  "发送熔断冷却延后超时' in src
    assert "_清空gui缓存()" in src
    assert '_读gui缓存()' in src


def test_py06_agy_win32_protos_and_dbg_log_self_limit():
    import wx_agy_hidden
    import wx_agy_usage

    if sys.platform == "win32":
        user32_names = (
            "GetWindowThreadProcessId", "GetWindowTextW", "ShowWindow",
            "IsWindowVisible", "GetClassNameW", "EnumWindows",
            "SetWinEventHook", "GetMessageW", "TranslateMessage",
            "DispatchMessageW",
        )
        kernel32_names = (
            "OpenProcess", "QueryFullProcessImageNameW", "CloseHandle",
            "WaitForSingleObject",
        )
        for mod in (wx_agy_hidden, wx_agy_usage):
            for name in user32_names:
                fn = getattr(mod.user32, name)
                assert getattr(fn, "argtypes", None) is not None, "%s.user32.%s argtypes" % (mod.__name__, name)
                assert getattr(fn, "restype", None) is not None, "%s.user32.%s restype" % (mod.__name__, name)
            for name in kernel32_names:
                fn = getattr(mod.kernel32, name)
                assert getattr(fn, "argtypes", None) is not None, "%s.kernel32.%s argtypes" % (mod.__name__, name)
                assert getattr(fn, "restype", None) is not None, "%s.kernel32.%s restype" % (mod.__name__, name)

    with tempfile.TemporaryDirectory() as td:
        for mod in (wx_agy_hidden, wx_agy_usage):
            old_log = mod.DEBUG_LOG
            old_max = mod.DEBUG_LOG_MAX_BYTES
            try:
                mod.DEBUG_LOG = os.path.join(td, os.path.basename(old_log))
                mod.DEBUG_LOG_MAX_BYTES = 200
                mod._dbg("x" * 300)
                mod._dbg("latest-marker")
                content = open(mod.DEBUG_LOG, encoding="utf-8").read()
                assert "latest-marker" in content
                assert "x" * 300 not in content
                assert os.path.getsize(mod.DEBUG_LOG) < 200
            finally:
                mod.DEBUG_LOG = old_log
                mod.DEBUG_LOG_MAX_BYTES = old_max


def test_py07_wxgf_pixel_limit_raw_fallback_cleanup_prefix_and_second_probe():
    import types as _types
    import wx_ops

    with tempfile.TemporaryDirectory() as td:
        now = 2_000_000_000.0
        old_dir = os.path.join(td, "wxgf_old_dirs")
        os.makedirs(old_dir)
        os.utime(old_dir, (now - 7200, now - 7200))
        res = wx_ops.cleanup_temp_files(temp_dir=td, max_age_sec=3600, now=now)
        assert res["deleted"] == 1 and not os.path.exists(old_dir)

    # raw_fallback 无 SPS/头宽高时，解帧后仍要复核像素上限。
    from PIL import Image
    warnings = []
    real_run = wx_wxgf.subprocess.run
    orig_parse = wx_wxgf.parse_wxgf
    orig_find = wx_wxgf._find_ffmpeg
    orig_warn = wx_wxgf._wxgf_warn
    container = wx_wxgf.WxgfContainer(
        header=None,
        streams=[wx_wxgf.WxgfStream(0, 0, b"rawstream", "unknown", None)],
        parse_mode="raw_fallback",
    )
    try:
        def fake_run(cmd, **kwargs):
            out_pat = cmd[-1]
            p = out_pat.replace("%03d", "001")
            Image.new("RGB", (8, 8), (10, 20, 30)).save(p, format="PNG")
            return _types.SimpleNamespace(returncode=0, stderr=b"")

        wx_wxgf.parse_wxgf = lambda _d: container
        wx_wxgf._find_ffmpeg = lambda: "ffmpeg"
        wx_wxgf.subprocess.run = fake_run
        wx_wxgf._wxgf_warn = lambda reason, *a, **k: warnings.append((reason, a, k)) or ""
        res = wx_wxgf.decode_wxgf(b"x" * 64, limit=1, max_pixels=10, total_timeout=2.0)
        assert res.frames == []
        assert res.parse_mode == "raw_fallback"
        assert any(w[0] == "pixel_limit" for w in warnings), warnings
    finally:
        wx_wxgf.subprocess.run = real_run
        wx_wxgf.parse_wxgf = orig_parse
        wx_wxgf._find_ffmpeg = orig_find
        wx_wxgf._wxgf_warn = orig_warn

    # 触发二轮探测但二轮超时无帧 → WARN + None；<4 帧全白仍保持非 None（既有红线单测另行覆盖）。
    blank = Image.new("RGB", (8, 8), (255, 255, 255))
    calls = []
    warns2 = []
    orig_decode = wx_wxgf.decode_wxgf
    orig_warn2 = wx_wxgf._wxgf_warn
    try:
        def fake_decode(_data, limit=4, **kw):
            calls.append(limit)
            if limit == 4:
                return wx_wxgf.WxgfDecodeResult(
                    frames=[blank.copy() for _ in range(4)], parse_mode="length_chain")
            return wx_wxgf.WxgfDecodeResult(
                frames=[], parse_mode="length_chain", timed_out=True)

        wx_wxgf.decode_wxgf = fake_decode
        wx_wxgf._wxgf_warn = lambda reason, *a, **k: warns2.append(reason) or ""
        out = wx_wxgf.wxgf_to_image_bytes(b"x" * 64, total_timeout=-1.0)
        assert out is None
        assert calls == [4, 24], calls
        assert warns2, "二轮探测超时无帧必须打 WARN"
    finally:
        wx_wxgf.decode_wxgf = orig_decode
        wx_wxgf._wxgf_warn = orig_warn2


def test_py08_filters_precede_heavy_io_and_py09_seen_key_safety():
    import collections
    import wx_inbound

    tmp, funcs, capture, _ = t8._setup_inbound()
    on_message = funcs["on_message"]
    heavy = []
    orig_expand = wx_inbound.展开B站短链
    orig_thumb = wx_inbound.download_media_thumb
    orig_find = wx_inbound.找引用图
    orig_block = wx_inbound.check_block_action
    orig_me = wx_inbound.me
    orig_start = wx_inbound.START_TS
    orig_older = wx_inbound.SKIP_OLDER
    orig_only = wx_inbound.ONLY_CHATS
    try:
        wx_inbound.展开B站短链 = lambda text, *a, **k: (heavy.append("expand") or text)
        wx_inbound.download_media_thumb = lambda *a, **k: (heavy.append("thumb") or "")
        wx_inbound.找引用图 = lambda *a, **k: (heavy.append("quote") or "")

        # 1) self_sent 过滤先于短链展开
        wx_inbound.me = "wxid_self"
        on_message({
            "username": "wxid_other", "type": "文本", "local_id": 90001,
            "sender_username": "wxid_self", "create_time": time.time(),
            "content": "https://b23.tv/selfskip",
        }, listener=None)
        assert not heavy and not capture["payloads"]
        wx_inbound.me = orig_me

        # 2) too_old 先于耗时操作
        wx_inbound.START_TS = time.time()
        wx_inbound.SKIP_OLDER = 100
        on_message({
            "username": "wxid_other", "type": "文本", "local_id": 90002,
            "sender_username": "wxid_member", "create_time": wx_inbound.START_TS - 500,
            "content": "https://b23.tv/old",
        }, listener=None)
        assert not heavy and not capture["payloads"]
        wx_inbound.START_TS = orig_start
        wx_inbound.SKIP_OLDER = orig_older

        # 3) ONLY_CHATS 过滤
        wx_inbound.ONLY_CHATS = ["不存在的群"]
        on_message({
            "username": "wxid_other", "type": "文本", "local_id": 90003,
            "sender_username": "wxid_member", "create_time": time.time(),
            "content": "hi",
        }, listener=None)
        assert not heavy and not capture["payloads"]
        wx_inbound.ONLY_CHATS = orig_only

        # 4) blocked 先于封面下载 / 引用媒体反查 / 短链展开
        wx_inbound.check_block_action = lambda *a, **k: "block"
        inner = '<msg><appmsg><type>47</type><img md5="abc"/></appmsg></msg>'
        raw = (
            '<msg><appmsg appid="" sdkver="0"><type>51</type>'
            '<title>带封面的视频号</title>'
            '<finderFeed><nickname>封面作者</nickname><desc>视频描述</desc>'
            '<mediaList><media><coverUrl>https://finder.video.qq.com/251/cover.jpg</coverUrl>'
            '</media></mediaList></finderFeed><refermsg><type>49</type>'
            '<svrid>9876543210</svrid><content>' + html.escape(inner, quote=True)
            + '</content></refermsg></appmsg></msg>'
        )
        on_message({
            "username": "wxid_other", "type": "文件/链接/卡片", "local_type": 49,
            "local_id": 90004, "sender_username": "wxid_member",
            "create_time": time.time(), "content": raw,
        }, listener=None)
        assert not heavy and not capture["payloads"]
        wx_inbound.check_block_action = orig_block

        # 5) PY-09：local_id 缺失时依次回退 msg_id / server_id / msg_svr_id，仍能区分不同消息。
        wx_inbound.seen = set()
        wx_inbound.seen_order = collections.deque(maxlen=2000)
        capture["payloads"].clear()
        base = {
            "username": "wxid_seen", "type": "文本",
            "sender_username": "wxid_member", "create_time": time.time() + 10,
            "content": "hello",
        }
        for m in (
            dict(base, msg_id="id1"),
            dict(base, server_id="id2"),
            dict(base, msg_svr_id="id3"),
        ):
            on_message(m, listener=None)
        assert len(capture["payloads"]) == 3, len(capture["payloads"])

        # 6) 重复消息（含 local_id）在耗时短链展开前就被 seen 拦住
        wx_inbound.seen = set()
        wx_inbound.seen_order = collections.deque(maxlen=2000)
        capture["payloads"].clear()
        heavy.clear()
        dup = {
            "username": "wxid_dup", "type": "文本", "local_id": 90010,
            "sender_username": "wxid_member", "create_time": time.time() + 20,
            "content": "https://b23.tv/dup",
        }
        on_message(dict(dup), listener=None)
        first_heavy = len(heavy)
        on_message(dict(dup), listener=None)
        assert first_heavy == 1 and len(heavy) == 1
        assert len(capture["payloads"]) == 1

        # 7) 长 raw 用完整原始报文短哈希，同秒同前 60 字符但后缀不同不再碰撞。
        wx_inbound.seen = set()
        wx_inbound.seen_order = collections.deque(maxlen=2000)
        capture["payloads"].clear()
        raw_base = {
            "username": "wxid_longraw", "type": "文本",
            "sender_username": "wxid_member", "create_time": time.time() + 30,
        }
        on_message(dict(raw_base, content="x" * 70 + "1"), listener=None)
        on_message(dict(raw_base, content="x" * 70 + "2"), listener=None)
        assert len(capture["payloads"]) == 2, len(capture["payloads"])
    finally:
        wx_inbound.展开B站短链 = orig_expand
        wx_inbound.download_media_thumb = orig_thumb
        wx_inbound.找引用图 = orig_find
        wx_inbound.check_block_action = orig_block
        wx_inbound.me = orig_me
        wx_inbound.START_TS = orig_start
        wx_inbound.SKIP_OLDER = orig_older
        wx_inbound.ONLY_CHATS = orig_only


def test_py10_bg_user32_resolver_and_fake_ctypes_protection():
    import ctypes
    import types as _types
    import wx_win.input_send as input_send

    src = open(input_send.__file__, encoding="utf-8").read()
    assert "def _resolve_bg_user32(" in src
    assert 'getattr(ctypes_mod, "WinDLL", None)' in src
    assert "_BG_USER32_PROTO_LOCK" in src and "_CLIPBOARD_PROTO_LOCK" in src

    class FakeUser32:
        def IsWindow(self, _h):
            return 1

        def PostMessageW(self, *_a):
            return 1

    fake_u32 = FakeUser32()
    fake_ctypes = _types.SimpleNamespace(
        windll=_types.SimpleNamespace(user32=fake_u32))
    assert input_send._resolve_bg_user32(fake_ctypes) is fake_u32

    if sys.platform == "win32":
        real_u32 = input_send._resolve_bg_user32(ctypes)
        assert real_u32.PostMessageW.argtypes is not None
        assert real_u32.PostMessageW.restype is not None
        assert real_u32.IsWindow.argtypes is not None
        assert real_u32.IsWindow.restype is not None
        assert real_u32.ClientToScreen.argtypes is not None


def test_py11_py12_py13_py14_source_and_behavior_guards():
    import subprocess
    import types as _types
    import wx_config
    import wx_inbound
    import wx_vision
    import wechat_bridge as wb

    logger_src = open(os.path.join(BRIDGE, "wx_logger.py"), encoding="utf-8").read()
    assert "_LOCK = threading.RLock()" in logger_src
    assert "with _LOCK:" in logger_src
    assert "十六进制" in logger_src

    cfg_src = open(os.path.join(BRIDGE, "wx_config.py"), encoding="utf-8").read()
    assert "_SafeRotatingFileHandler" not in cfg_src
    assert "_LOG = None" not in cfg_src
    assert "return wx_logger.get_text_logger(fallback_path=LOG_PATH)" in cfg_src
    assert "def make_rotating_handler" in cfg_src
    assert 'getattr(ctx, "cfg_lock", None)' in cfg_src

    # PY-12：明显未使用标准库 import 裁剪后，兼容导出与 monkeypatch 所需符号仍在。
    for rel in ("wx_config.py", "wx_inbound.py", "wx_outbox.py", "wx_db_reader.py"):
        s = open(os.path.join(BRIDGE, rel), encoding="utf-8").read()
        assert "\nimport argparse\n" not in s, rel
        assert "\nimport signal\n" not in s, rel
        assert "RotatingFileHandler" not in s, rel
    for name in ("CFG", "on_message", "make_rotating_handler", "_记录本机身份", "refresh_config"):
        assert hasattr(wb, name), name
    assert hasattr(wx_config, "urllib") and hasattr(wx_inbound, "hashlib")

    # PY-13：wx_vision._ffmpeg_frames 必须带 Windows CREATE_NO_WINDOW。
    vis_src = open(os.path.join(BRIDGE, "wx_vision.py"), encoding="utf-8").read()
    assert 'creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)' in vis_src
    captured = []
    orig_exe = wx_vision._ffmpeg_exe
    orig_run = wx_vision.subprocess.run
    try:
        wx_vision._ffmpeg_exe = lambda: "ffmpeg"

        def fake_run(cmd, **kwargs):
            captured.append(kwargs)
            return _types.SimpleNamespace(returncode=1, stdout=b"", stderr=b"")

        wx_vision.subprocess.run = fake_run
        with tempfile.TemporaryDirectory() as td:
            assert wx_vision._ffmpeg_frames("x", td, limit=1) == []
        assert captured and captured[0].get("creationflags") == getattr(
            subprocess, "CREATE_NO_WINDOW", 0)
    finally:
        wx_vision._ffmpeg_exe = orig_exe
        wx_vision.subprocess.run = orig_run

    # PY-14：SELF_NAMES 更新加锁且返回快照副本。
    db_src = open(os.path.join(BRIDGE, "wx_db_reader.py"), encoding="utf-8").read()
    assert "_自称锁 = threading.Lock()" in db_src
    assert "with _自称锁:" in db_src
    assert "return list(SELF_NAMES)" in db_src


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
