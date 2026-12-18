# -*- coding: utf-8 -*-
"""W1-C 深度审计 Python 回归：DP-05/07/09/10/11/12/15(db_reader)。

不连微信、不发真实消息、不访问外网。
"""

import base64
import contextlib
import glob as _glob
import io
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import types
import urllib.error
import urllib.request
from collections import OrderedDict, deque
from unittest import mock

_HOME = tempfile.mkdtemp(prefix="wx-w1c-deep-audit-")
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

import test_emoji_appmsg_type8 as t8  # noqa: E402
import wx_db_reader  # noqa: E402
import wx_inbound  # noqa: E402
import wx_media  # noqa: E402


# ---------------------------------------------------------------------------
# 通用小工具
# ---------------------------------------------------------------------------

def _set_cell(fn, name, value):
    for idx, free_name in enumerate(fn.__code__.co_freevars):
        if free_name == name:
            fn.__closure__[idx].cell_contents = value
            return True
    if hasattr(wx_db_reader, name):
        setattr(wx_db_reader, name, value)
        return True
    raise KeyError(name)


def _make_jpeg_bytes(color=(20, 120, 220), size=(32, 24)):
    from PIL import Image, ImageDraw
    im = Image.new("RGB", size, (245, 245, 245))
    ImageDraw.Draw(im).rectangle((2, 2, size[0] - 2, size[1] - 2), fill=color)
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=90)
    return buf.getvalue()


class _FakeProc:
    def __init__(self, rc=0, stderr=b"", stdout=b""):
        self.returncode = rc
        self.stderr = stderr
        self.stdout = stdout


class _OneShotStop:
    def __init__(self, limit=80):
        self.stop = False
        self.calls = 0
        self.limit = limit

    def wait(self, _timeout):
        self.calls += 1
        if self.stop or self.calls >= self.limit:
            return True
        time.sleep(0.01)
        return False

    def is_set(self):
        return self.stop


@contextlib.contextmanager
def _db_reader_env(fake_db, tmp_home):
    """最小可运行 install_db_reader 环境（隔离 ~/.dsh）。"""
    cfg = {
        "日记目录": os.path.join(tmp_home, "diary"),
        "日记": False,
        "批量群": [],
        "绑定名": [],
        "主人": [],
        "屏蔽规则": [],
        "屏蔽系统号": True,
        "群回复间隔秒": 0,
        "群每小时上限": 0,
        "外人人物卡": False,
        "AI乒乓账号": [],
        "AI乒乓上限": 3,
        "AI乒乓冷却秒": 10,
    }
    stack = contextlib.ExitStack()
    orig_expand = wx_db_reader.os.path.expanduser
    stack.enter_context(mock.patch.object(
        wx_db_reader.os.path, "expanduser",
        lambda p: os.path.join(tmp_home, p[2:]) if str(p).startswith("~") else p))
    stack.enter_context(mock.patch.object(wx_db_reader, "CFG", cfg, create=True))
    stack.enter_context(mock.patch.object(wx_db_reader, "db", fake_db, create=True))
    stack.enter_context(mock.patch.object(wx_db_reader, "me", "", create=True))
    stack.enter_context(mock.patch.object(wx_db_reader, "ONLY_CHATS", [], create=True))
    stack.enter_context(mock.patch.object(wx_db_reader, "ALIASES", [], create=True))
    stack.enter_context(mock.patch.object(wx_db_reader, "CFG_TS", 0, create=True))
    stack.enter_context(mock.patch.object(wx_db_reader, "SKIP_OLDER", 15.0, create=True))
    stack.enter_context(mock.patch.object(wx_db_reader, "INBOUND_DIR",
                                          os.path.join(tmp_home, "inbound"), create=True))
    stack.enter_context(mock.patch.object(wx_db_reader, "CURSOR_PATH",
                                          os.path.join(tmp_home, "cursor.json"), create=True))
    stack.enter_context(mock.patch.object(wx_db_reader, "check_block_action",
                                          lambda *a, **k: "allow", create=True))
    stack.enter_context(mock.patch.object(wx_db_reader, "me", "", create=True))
    stack.enter_context(mock.patch.object(wx_db_reader, "log",
                                          lambda *a, **k: None, create=True))
    stack.enter_context(mock.patch.object(wx_db_reader, "log_warn",
                                          lambda *a, **k: None, create=True))
    stack.enter_context(mock.patch.object(wx_db_reader, "log_debug",
                                          lambda *a, **k: None, create=True))
    stack.enter_context(mock.patch.object(
        wx_db_reader, "_stop_event", threading.Event(), create=True))
    try:
        funcs = wx_db_reader.install_db_reader(None)
        yield funcs, cfg
    finally:
        stack.close()
        try:
            wx_db_reader.os.path.expanduser = orig_expand
        except Exception:
            pass


# ---------------------------------------------------------------------------
# DP-05：批处理锁快照 / 过期复检 / 失败重试 / 工作线程池 / 乒乓与频率
# ---------------------------------------------------------------------------

def test_dp05_batch_source_guards_and_row_snapshot():
    src = open(os.path.join(BRIDGE, "wx_inbound.py"), encoding="utf-8").read()
    assert "rows_snap = list(b[\"rows\"])" in src
    assert "ThreadPoolExecutor" in src
    assert "_批结果可重试" in src
    assert "_频率已扣" in src
    # 过期删批前在批锁内复检最新末时间
    assert "(now - float(cur.get(\"末\") or 0)) <= 过期秒" in src
    # 不能保留旧的「先 pop 再 POST」结构
    assert "with 批锁:\n                        b = 批.pop(chat, None)" not in src


def test_dp05_failure_keeps_batch_retries_and_no_pingpong_update():
    tmp, funcs, capture, _ = t8._setup_inbound(batch_chats=["测试群"])
    chat = "测试群"
    now = time.time()
    rows = [{"t": now, "谁": "甲", "文": "hi", "at": False, "sid": "wxid_a",
             "图": [], "图型": "", "图明细": [], "表情引用": [], "traceId": "",
             "msgId": "1"}]
    b = {"rows": rows, "首": now - 50.0, "末": now - 10.0,
         "id": "123@chatroom", "jitter": 0.0, "_在途": True}
    funcs["批"][chat] = b
    funcs["批乒乓态"][chat] = {"old": True}
    calls = []

    def fake_post(path, payload, timeout=None, trace_id=""):
        calls.append(payload)
        return {"ok": False, "说": "HTTP 500", "httpStatus": 500}

    old_post = wx_inbound._http_json_traced
    wx_inbound._http_json_traced = fake_post
    try:
        task = {
            "rows_all": rows, "rows": rows, "首": b["首"], "末": b["末"],
            "id": b["id"], "now": now, "trace": "tr_test",
            "batchId": "b-test", "pp_next": {"next": 1}, "pp_clear": False,
            "pp_tag": {}, "点名": False,
        }
        funcs["_执行批发送"](chat, task)
        assert calls, "应当发起了 /receive POST"
        assert chat in funcs["批"], "网络/5xx 失败必须保留批次等待重试"
        nb = funcs["批"][chat]
        assert nb.get("_在途") is False
        assert int(nb.get("_重试") or 0) == 1
        assert float(nb.get("_下次重试") or 0) > time.time() - 0.1
        assert len(nb["rows"]) == 1
        assert funcs["批乒乓态"].get(chat) == {"old": True}, "失败不得更新批乒乓态"
        assert "b-test" not in funcs["批乒乓标签"]

        # 命中重试上限后丢弃，不能无限循环
        nb["_重试"] = 3
        task2 = dict(task, now=time.time())
        funcs["_执行批发送"](chat, task2)
        assert chat not in funcs["批"]
        assert funcs["批乒乓态"].get(chat) == {"old": True}
    finally:
        wx_inbound._http_json_traced = old_post


def test_dp05_success_consumes_and_updates_pingpong_and_business_reject_no_retry():
    tmp, funcs, capture, _ = t8._setup_inbound(batch_chats=["测试群"])
    chat = "测试群"
    now = time.time()
    rows = [{"t": now, "谁": "甲", "文": "hi", "at": True, "sid": "wxid_a",
             "图": [], "图型": "", "图明细": [], "表情引用": [], "traceId": "",
             "msgId": "1"}]
    b = {"rows": rows, "首": now - 50.0, "末": now - 10.0,
         "id": "123@chatroom", "jitter": 0.0, "_在途": True}
    funcs["批"][chat] = b
    funcs["批乒乓态"][chat] = {"old": True}
    old_post = wx_inbound._http_json_traced
    wx_inbound._http_json_traced = lambda *a, **k: {"ok": True}
    try:
        task = {
            "rows_all": rows, "rows": rows, "首": b["首"], "末": b["末"],
            "id": b["id"], "now": now, "trace": "tr_ok",
            "batchId": "b-ok", "pp_next": {"next": 2}, "pp_clear": False,
            "pp_tag": {"wrapup": False}, "点名": True,
        }
        funcs["_执行批发送"](chat, task)
        assert chat not in funcs["批"]
        assert funcs["批乒乓态"].get(chat) == {"next": 2}
        assert "b-ok" in funcs["批点名"]
    finally:
        wx_inbound._http_json_traced = old_post

    # 明确业务拒收（400）确认消费、不进入重试队列
    rows2 = [dict(rows[0], msgId="2")]
    b2 = {"rows": rows2, "首": now - 50.0, "末": now - 10.0,
          "id": "123@chatroom", "jitter": 0.0, "_在途": True, "_重试": 0}
    funcs["批"][chat] = b2
    funcs["批乒乓态"][chat] = {"old": 2}
    wx_inbound._http_json_traced = lambda *a, **k: {
        "ok": False, "说": "bad request", "httpStatus": 400}
    try:
        task2 = {
            "rows_all": rows2, "rows": rows2, "首": b2["首"], "末": b2["末"],
            "id": b2["id"], "now": now, "trace": "tr_bad",
            "batchId": "b-bad", "pp_next": {"next": 3}, "pp_clear": False,
            "pp_tag": {}, "点名": False,
        }
        funcs["_执行批发送"](chat, task2)
        assert chat not in funcs["批"]
        assert funcs["批乒乓态"].get(chat) == {"next": 3}
    finally:
        wx_inbound._http_json_traced = old_post


def test_dp05_scheduler_retry_does_not_double_deduct_frequency():
    tmp, funcs, capture, _ = t8._setup_inbound(batch_chats=["测试群"])
    chat = "测试群"
    now = time.time()
    rows = [{"t": now, "谁": "甲", "文": "hi", "at": False, "sid": "wxid_a",
             "图": [], "图型": "", "图明细": [], "表情引用": [], "traceId": "",
             "msgId": "1"}]
    funcs["批"][chat] = {
        "rows": rows, "首": now - 100.0, "末": now - 20.0,
        "id": "123@chatroom", "jitter": 0.0,
    }
    freq_calls = []

    def fake_freq(_chat):
        freq_calls.append(_chat)
        return True

    old_freq = wx_inbound.频率允许
    old_post = wx_inbound._http_json_traced
    old_stop = getattr(wx_inbound, "_stop_event", None)
    old_cfg = dict(wx_inbound.CFG)
    stop = _OneShotStop(limit=120)
    post_called = threading.Event()

    def fake_post(path, payload, timeout=None, trace_id=""):
        post_called.set()
        return {"ok": False, "说": "timeout", "httpStatus": 503}

    wx_inbound.频率允许 = fake_freq
    wx_inbound._http_json_traced = fake_post
    wx_inbound._stop_event = stop
    wx_inbound.CFG.update({
        "批静默秒": 0, "批最短秒": 0, "批最长秒": 0, "批过期秒": 1000,
        "批自适应": False, "AI乒乓防线": False, "批发送重试上限": 3,
    })
    th = threading.Thread(target=funcs["_批线程"], daemon=True)
    try:
        th.start()
        assert post_called.wait(2.0), "调度线程应尽快触发首次发送"
        # 等 worker 写回 _重试，调度循环继续跑一小会儿，不应再次扣频率
        deadline = time.time() + 0.3
        while time.time() < deadline:
            if chat in funcs["批"] and funcs["批"][chat].get("_重试"):
                break
            time.sleep(0.01)
        time.sleep(0.08)
        assert len(freq_calls) == 1, "重试不得重复扣减频率允许：%r" % (freq_calls,)
        assert chat in funcs["批"]
        assert int(funcs["批"][chat].get("_重试") or 0) >= 1
    finally:
        stop.stop = True
        th.join(1.0)
        wx_inbound.频率允许 = old_freq
        wx_inbound._http_json_traced = old_post
        if old_stop is not None:
            wx_inbound._stop_event = old_stop
        wx_inbound.CFG.clear()
        wx_inbound.CFG.update(old_cfg)


# ---------------------------------------------------------------------------
# DP-09：媒体锁拆分 / 锁外 WXGF 解码 / 附件扫描缓存 / 原子写 / 预热淘汰
# ---------------------------------------------------------------------------

def test_dp09_locks_split_and_reverse_lookup_not_holding_media_lock():
    tmp, funcs, capture, _ = t8._setup_inbound()
    src = open(os.path.join(BRIDGE, "wx_inbound.py"), encoding="utf-8").read()
    assert "媒体类型锁 = {" in src
    assert "defer_wxgf_decode" in src
    for kind in ("图片", "表情包", "语音", "视频", "文件"):
        assert kind in funcs["媒体类型锁"]
    saw_unlocked = []

    def slow_reverse(_db, _dl, _chat, _keys):
        saw_unlocked.append(not funcs["媒体下载锁"].locked())
        return "/tmp/fake_ref.jpg"

    old_rev = wx_inbound.反查并落盘引用图
    wx_inbound.反查并落盘引用图 = slow_reverse
    funcs["媒体"]["下载器"] = object()
    try:
        p = funcs["_反查引用图"](["0123456789abcdef0123456789abcdef", "1234567890"],
                                chat="123@chatroom")
        assert p == "/tmp/fake_ref.jpg"
        assert saw_unlocked == [True], "引用反查（含超时孤儿线程）不得持有媒体下载锁"
    finally:
        wx_inbound.反查并落盘引用图 = old_rev


def test_dp09_wxgf_decode_moved_outside_lock_and_atomic():
    tmp, funcs, capture, _ = t8._setup_inbound()
    jpeg = _make_jpeg_bytes()
    lock_states = []

    class _DL:
        def __init__(self):
            self.db = None

        def _out(self, save_dir, name):
            os.makedirs(save_dir, exist_ok=True)
            return os.path.join(save_dir, name)

        def _write_decrypted(self, data, stem, save_dir=None):
            raise AssertionError("不应走旧逻辑")

        def download_image(self, username, local_id, save_dir=None, tier="best", shard=None):
            return self._write_decrypted(
                b"wxgf" + b"\x00" * 32, f"{username}_{local_id}", save_dir=save_dir)

    dl = _DL()
    wx_inbound._挂载wxgf解码适配层(dl)
    funcs["媒体"]["下载器"] = dl
    old_decode = wx_inbound.wx_wxgf.wxgf_to_image_bytes

    def fake_decode(data):
        lock_states.append(funcs["媒体类型锁"]["图片"].locked())
        return jpeg, "jpg"

    wx_inbound.wx_wxgf.wxgf_to_image_bytes = fake_decode
    try:
        msg = {"local_id": 7788, "username": "u", "shard": "", "create_time": time.time()}
        p = funcs["_保存图片"](msg, "u", wait_retry=False)
        assert p and p.endswith(".jpg") and os.path.isfile(p)
        assert lock_states == [False], "耗时的 WXGF 解码必须在图片锁外执行"
        leftovers = [n for n in os.listdir(os.path.dirname(p)) if n.endswith(".tmp")]
        assert not leftovers, leftovers
    finally:
        wx_inbound.wx_wxgf.wxgf_to_image_bytes = old_decode


def test_dp09_attachment_scan_prefers_months_size_and_cache():
    tmp, funcs, capture, fake_db = t8._setup_inbound()
    acc = os.path.join(tmp, "account")
    now = time.time()
    y, m = time.localtime(now)[:2]
    cur_ym = "%04d-%02d" % (y, m)
    other_ym = "%04d-%02d" % (y, 1 if m != 1 else 2)
    good_dir = os.path.join(acc, "msg", "file", cur_ym)
    bad_dir = os.path.join(acc, "msg", "file", other_ym)
    os.makedirs(good_dir, exist_ok=True)
    os.makedirs(bad_dir, exist_ok=True)
    good = os.path.join(good_dir, "报告.pdf")
    bad = os.path.join(bad_dir, "报告.pdf")
    with open(good, "wb") as f:
        f.write(b"GOOD-DATA!")
    with open(bad, "wb") as f:
        f.write(b"WRONG-SIZE-DATA")
    for p in (good, bad):
        os.utime(p, (now, now))
    fake_db.account_dir = acc
    funcs["媒体"]["下载器"] = object()
    msg = {"local_id": 9911, "create_time": now, "file_size": len(b"GOOD-DATA!"),
           "content": "<msg><appmsg><type>6</type></appmsg></msg>"}
    walks = []
    real_walk = os.walk

    def counting_walk(*a, **k):
        walks.append(a[0] if a else k.get("top"))
        return real_walk(*a, **k)

    old_walk = wx_inbound.os.walk
    wx_inbound.os.walk = counting_walk
    try:
        p1 = funcs["_保存附件文件"](msg, "room@chatroom", "报告.pdf",
                                  subdir="files", max_wait_rounds=1)
        assert p1 == good, (p1, good)
        n1 = len(walks)
        p2 = funcs["_保存附件文件"](msg, "room@chatroom", "报告.pdf",
                                  subdir="files", max_wait_rounds=1)
        assert p2 == good
        assert len(walks) == n1, "短 TTL 缓存命中不应重复扫描目录"
        # 校验 file_size：声明大小不符时必须拒绝错误候选
        msg_bad = dict(msg, file_size=999999)
        assert funcs["_保存附件文件"](msg_bad, "room@chatroom", "报告.pdf",
                                   subdir="files", max_wait_rounds=1) is None
    finally:
        wx_inbound.os.walk = old_walk


def test_dp09_sticker_atomic_write_and_no_hotpath_sleep_and_prewarm_evict():
    tmp, funcs, capture, _ = t8._setup_inbound(fetch_fn=lambda url, **kw: (b"GIF89a" + b"\x00" * 64, ""))
    p = funcs["_保存表情包"](t8.SAMPLE_A_XML, {"type": "文件/链接/卡片", "local_id": 1}, "u")
    assert p and p.endswith(".gif") and os.path.isfile(p)
    assert not [n for n in os.listdir(os.path.dirname(p)) if n.endswith(".tmp")]

    sleeps = []
    old_sleep = wx_inbound.time.sleep
    old_dl = funcs["媒体"].get("下载器")
    old_img_lock = wx_inbound.媒体下载锁 if hasattr(wx_inbound, "媒体下载锁") else None

    class _NoDL:
        def download_image(self, *a, **k):
            return None

    funcs["媒体"]["下载器"] = _NoDL()
    wx_inbound.time.sleep = lambda s: sleeps.append(s)
    try:
        assert funcs["_保存图片"]({"local_id": 222}, "u", wait_retry=True) is None
        assert sleeps == [], "监听热路径不得同步 sleep 重试"
    finally:
        wx_inbound.time.sleep = old_sleep
        if old_dl is not None:
            funcs["媒体"]["下载器"] = old_dl

    pre = funcs["已预热图"]
    assert isinstance(pre, OrderedDict)
    pre.clear()
    for i in range(500):
        pre["/old/%d" % i] = True
    old_post = wx_inbound._http_json_traced
    wx_inbound._http_json_traced = lambda *a, **k: {"ok": True}
    try:
        funcs["_预热看图"](["/new/x.png"], "图片", details=[])
    finally:
        time.sleep(0.05)
        wx_inbound._http_json_traced = old_post
    assert len(pre) < 500 or "/new/x.png" in pre
    assert "/new/x.png" in pre
    assert "/old/0" not in pre, "达到上限应保序淘汰较旧一半"
    assert "/old/499" in pre, "较新条目必须保留"
    assert "/old/249" not in pre and "/old/250" in pre


# ---------------------------------------------------------------------------
# DP-07：语音接口限制 / 重定向协议降级 / DNS 公网守卫
# ---------------------------------------------------------------------------

def test_dp07_transcribe_endpoint_audio_response_limits():
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "voice.wav")
        with open(p, "wb") as f:
            f.write(b"RIFF" + b"0" * 64)
        called = []

        def fake_post(*a, **k):
            called.append(1)
            return 200, b'{"text":"ok"}'

        for bad in ("file:///C:/secret.wav", "ftp://example.com/a", "javascript:alert(1)"):
            text, why = wx_media.transcribe_voice(
                p, {"语音转文字": True, "语音接口": bad}, http_post=fake_post)
            assert text is None and "无效" in why, (bad, why)
        assert not called, "非法 endpoint 不得发起请求"

        with self_assert_raises(ValueError):
            wx_media._urllib_post("file:///C:/secret.wav", data=b"x")

        # 响应超过 1MB 上限
        big = b'{"text":"' + b"a" * (1024 * 1024) + b'"}'
        text, why = wx_media.transcribe_voice(
            p, {"语音转文字": True, "语音接口": "https://example.com/v1"},
            http_post=lambda *a, **k: (200, big))
        assert text is None and "1MB" in why, why

        # 音频超过 25MB 上限
        old_getsize = wx_media.os.path.getsize
        wx_media.os.path.getsize = lambda _p: 25 * 1024 * 1024 + 1
        try:
            text, why = wx_media.transcribe_voice(
                p, {"语音转文字": True, "语音接口": "https://example.com/v1"},
                http_post=fake_post)
            assert text is None and "25MB" in why, why
        finally:
            wx_media.os.path.getsize = old_getsize


class self_assert_raises:
    def __init__(self, exc):
        self.exc = exc

    def __enter__(self):
        return self

    def __exit__(self, et, ev, tb):
        assert et is not None and issubclass(et, self.exc), (et, ev)
        return True


def test_dp07_redirect_downgrade_and_dns_guard():
    class _Resp:
        def __init__(self, data=b"GIF89a" + b"\x00" * 32, url=""):
            self._data = data
            self._url = url
            self.closed = False

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def read(self, n=-1):
            return self._data if n < 0 or n is None else self._data[:n]

        def geturl(self):
            return self._url

        def close(self):
            self.closed = True

    # 重定向处理器：https -> http 降级必须拦截
    handler = wx_media._PolicyRedirectHandler()
    req = urllib.request.Request("https://vweixinf.tc.qq.com/a.gif")
    try:
        handler.redirect_request(
            req, None, 302, "Found", {}, "http://vweixinf.tc.qq.com/b.gif")
        raise AssertionError("https->http 降级重定向必须被拦截")
    except urllib.error.HTTPError:
        pass
    # 自定义 opener 返回降级后的最终 URL 也要拦截
    downgraded = _Resp(url="http://vweixinf.tc.qq.com/b.gif")
    data, why = wx_media.fetch_sticker_bytes(
        "https://vweixinf.tc.qq.com/a.gif",
        opener=lambda req, timeout=30: downgraded,
        resolver=lambda host: ["1.1.1.1"],
    )
    assert data is None and "降级" in why

    # DNS 守卫：解析到私网/回环/链路本地/保留地址必须阻断
    for bad_ip in ("127.0.0.1", "10.0.0.5", "192.168.1.9", "169.254.169.254",
                   "::1", "100.64.0.1", "203.0.113.5"):
        called = []
        data, why = wx_media.fetch_sticker_bytes(
            "https://wxapp.tc.qq.com/x.gif",
            opener=lambda *a, **k: called.append(1) or _Resp(),
            resolver=lambda host, ip=bad_ip: ["1.1.1.1", ip],
        )
        assert data is None and "非公网" in why, (bad_ip, why)
        assert not called, "DNS 守卫应在建立连接前拦截"

    # 全公网地址放行；DNS 解析失败不误伤离线/mock 单测
    opener_calls = []
    data, why = wx_media.fetch_sticker_bytes(
        "https://wxapp.tc.qq.com/x.gif",
        opener=lambda req, timeout=30: opener_calls.append(1) or _Resp(),
        resolver=lambda host: ["1.1.1.1", "2606:4700:4700::1111"],
    )
    assert data is not None and why == "" and opener_calls == [1]

    def dns_boom(_host):
        raise OSError("dns offline")

    data, why = wx_media.fetch_sticker_bytes(
        "https://wxapp.tc.qq.com/x.gif",
        opener=lambda req, timeout=30: _Resp(),
        resolver=dns_boom,
    )
    assert data is not None and why == ""

    with tempfile.TemporaryDirectory() as d:
        assert wx_media.download_media_thumb(
            "https://shp.qpic.cn/test/1.jpg", d,
            opener=lambda req, timeout=8: _Resp(b"\xff\xd8\xff\xe0" + b"\x00" * 32),
            resolver=lambda host: ["10.0.0.1"],
        ) is None


# ---------------------------------------------------------------------------
# DP-10：视频子进程 stdin / ffmpeg 参数 / deadline / 剪贴板序列号守卫
# ---------------------------------------------------------------------------

def test_dp10_video_subprocess_stdin_ffmpeg_args_and_deadline():
    with tempfile.TemporaryDirectory() as d:
        vp = os.path.join(d, "v.mp4")
        with open(vp, "wb") as f:
            f.write(b"fake-mp4")
        calls = []

        def make_runner(write_out=True):
            def runner(cmd, **kw):
                calls.append((cmd, kw))
                if "-vn" in cmd:
                    with open(cmd[-1], "wb") as f:
                        f.write(b"RIFF" + b"0" * 2048)
                    return _FakeProc(0)
                if "--json" in cmd:
                    jpath = cmd[cmd.index("--json") + 1]
                    with open(jpath, "w", encoding="utf-8") as f:
                        json.dump({"lines": [{"text": "你好"}]}, f)
                    return _FakeProc(0)
                if "-vf" in cmd:
                    if write_out:
                        with open(cmd[-1], "wb") as f:
                            f.write(b"\x89PNG\r\n\x1a\n" + b"1" * 700)
                        return _FakeProc(0)
                    return _FakeProc(1)
                return _FakeProc(1, b"Duration: 00:00:10.00")
            return runner

        fake_py = os.path.join(d, "py.exe")
        fake_sc = os.path.join(d, "asr.py")
        fake_md = os.path.join(d, "model")
        os.makedirs(fake_md, exist_ok=True)
        for fp in (fake_py, fake_sc):
            with open(fp, "wb") as f:
                f.write(b"x")

        wx_media.probe_video_duration(vp, runner=make_runner())
        out_png = os.path.join(d, "sheet.png")
        # 第一次抽帧失败触发兜底二次调用，共 2 次
        wx_media.extract_video_contact_sheet(
            vp, out_png, duration_sec=10.0,
            runner=make_runner(write_out=False), deadline_ts=time.time() + 20.0)
        # 让兜底写作成功，额外验证命令参数
        wx_media.extract_video_contact_sheet(
            vp, out_png, duration_sec=10.0,
            runner=make_runner(write_out=True), deadline_ts=time.time() + 20.0)
        wx_media.transcribe_local_video_audio(
            vp, d, ffmpeg_bin="ffmpeg", asr_python=fake_py,
            asr_model=fake_md, asr_script=fake_sc, runner=make_runner())
        # probe(1) + 失败抽取含兜底(2) + 成功抽取(1) + 音轨/ASR(2)
        assert len(calls) == 6, len(calls)
        for cmd, kw in calls:
            assert kw.get("stdin") == subprocess.DEVNULL
            if os.path.basename(str(cmd[0])).lower().startswith("ffmpeg") or cmd[0] == "ffmpeg":
                assert "-nostdin" in cmd, cmd
                assert "-protocol_whitelist" in cmd, cmd
                assert cmd[cmd.index("-protocol_whitelist") + 1] == "file"
                i = cmd.index("-i")
                assert cmd[i + 1] == os.path.abspath(vp), cmd[i + 1]

        # analyze_local_video 整体 deadline：坏视频 probe 花完后不再串行跑后续阶段
        probe_calls = []

        def slow_runner(cmd, **kw):
            probe_calls.append(cmd)
            time.sleep(0.08)
            return _FakeProc(1, b"Duration: 00:00:08.00")

        t0 = time.time()
        res = wx_media.analyze_local_video(
            vp, d, ffmpeg_bin="ffmpeg", runner=slow_runner,
            enable_asr=False, deadline_sec=0.05)
        elapsed = time.time() - t0
        assert res["ok"] is False and res["sheet_path"] is None
        assert res["note"] == "视频分析超时", res
        assert elapsed < 0.5, elapsed
        assert not any("-vf" in c for c in probe_calls)


def test_dp10_clipboard_sequence_guard_and_mutex():
    events = []
    old_b, old_r, old_sleep, old_seq = (
        wx_media._backup_clipboard_text,
        wx_media._restore_clipboard_text,
        wx_media.time.sleep,
        wx_media._get_clipboard_sequence_number,
    )
    wx_media._backup_clipboard_text = lambda: "旧文本"
    wx_media._restore_clipboard_text = lambda text: events.append(("restore", text))
    wx_media.time.sleep = lambda _d: None
    try:
        # 序列号变化：期间用户改过剪贴板，不覆盖
        seqs = iter([10, 11])
        wx_media._get_clipboard_sequence_number = lambda: next(seqs)
        with wx_media.clipboard_text_guard(restore_delay=0.1):
            assert wx_media._CLIPBOARD_GUARD_LOCK.locked() is True
            events.append(("body",))
        assert events == [("body",)], events

        # 序列号不变：正常恢复
        events.clear()
        seqs2 = iter([20, 20])
        wx_media._get_clipboard_sequence_number = lambda: next(seqs2)
        with wx_media.clipboard_text_guard(restore_delay=0.1):
            events.append(("body2",))
        assert events == [("body2",), ("restore", "旧文本")], events
    finally:
        wx_media._backup_clipboard_text = old_b
        wx_media._restore_clipboard_text = old_r
        wx_media.time.sleep = old_sleep
        wx_media._get_clipboard_sequence_number = old_seq

    src = open(os.path.join(BRIDGE, "wx_media.py"), encoding="utf-8").read()
    assert "GetClipboardSequenceNumber" in src
    assert "argtypes = []" in src and "restype = ctypes.c_uint32" in src
    assert "_CLIPBOARD_GUARD_LOCK = threading.Lock()" in src


# ---------------------------------------------------------------------------
# DP-11 / DP-12：db_reader 群上下文 / 引用 / 名片 / 日记 / 表情库
# ---------------------------------------------------------------------------

class _DBBase:
    account_dir = ""

    def __init__(self):
        self.calls = []

    def get_nickname(self, wxid):
        return "昵称:" + str(wxid)

    def group_id_to_name(self, gid):
        return "测试群"

    def get_self_info(self):
        return {"nick_name": "小鲸鱼", "remark": "本机"}

    def get_messages(self, username, limit=20, offset=0):
        return []


def _matching_rows(mm, payloads):
    out = []
    for i, p in enumerate(payloads):
        if isinstance(p, dict) and any(isinstance(v, str) and v in p for v in ("msg", "text")):
            out.append(p)
    return out


def test_dp11_group_context_uses_username_not_display_chat():
    with tempfile.TemporaryDirectory() as td:
        class _DB(_DBBase):
            def __init__(self):
                super().__init__()
                self.contact_calls = []

            def _contact_conn(self):
                self.contact_calls.append(1)
                raise RuntimeError("no contact db")

            def get_messages(self, username, limit=20, offset=0):
                self.calls.append(("get_messages", username, limit, offset))
                now = time.time()
                return [
                    {"create_time": now - 10, "type": "文本",
                     "sender_username": "wxid_a", "content": "@群名片甲 你好"},
                    {"create_time": now, "type": "文本",
                     "sender_username": "wxid_b", "content": "当前句"},
                ]

        fake_db = _DB()
        with _db_reader_env(fake_db, td) as (funcs, cfg):
            # 表里有该群（username=123@chatroom）的群名片映射时，应把群名片翻成个人昵称
            funcs["_名片表"]["123@chatroom"] = {
                "wxid_a": {"群名片": "群名片甲", "昵称": "甲", "见过": time.time()},
            }
            out = funcs["group_context"]("123@chatroom", "测试群", 10)
            assert out
            assert "甲 你好" in out, out
            assert "@群名片甲" not in out, "必须按 username(@chatroom) 取群名片映射"

            # 表里缺名片时应按 username 调 名片按需 → 刷库（旧代码传显示名会直接 return）
            funcs["_名片表"].pop("123@chatroom", None)
            funcs["_名片刷过"].pop("123@chatroom", None)
            fake_db.contact_calls.clear()
            out2 = funcs["group_context"]("123@chatroom", "测试群", 10)
            assert out2
            assert fake_db.contact_calls, "名片按需必须以 username 触发刷新"


def test_dp12_refermsg_nested_direction_and_no_sync_bili_expand():
    doc1 = (
        '<msg><appmsg><type>57</type><refermsg><type>49</type>'
        '<svrid>1111111111</svrid><content>' +
        '<msg><appmsg><title>第一份.pdf</title><type>6</type>'
        '<appattach><fileext>pdf</fileext></appattach></appmsg></msg>'
        '</content></refermsg></appmsg></msg>'
    )
    doc2 = doc1.replace("1111111111", "2222222222").replace("第一份.pdf", "第二份.pdf")
    raw = '<msg><appmsg><type>57</type>' + doc1.split('<appmsg><type>57</type>', 1)[1]
    # 简单拼接两个同级 refermsg 块，两者必须统一取第一个块
    two = (
        '<msg><appmsg><type>57</type>'
        '<refermsg><type>49</type><svrid>1111111111</svrid><content><![CDATA['
        '<msg><appmsg><title>第一份.pdf</title><type>6</type>'
        '<appattach><fileext>pdf</fileext></appattach></appmsg></msg>'
        ']]></content></refermsg>'
        '<refermsg><type>49</type><svrid>2222222222</svrid><content><![CDATA['
        '<msg><appmsg><title>第二份.pdf</title><type>6</type>'
        '<appattach><fileext>pdf</fileext></appattach></appmsg></msg>'
        ']]></content></refermsg>'
        '</appmsg></msg>'
    )
    doc = wx_db_reader._提取引用文档(two)
    assert doc is not None and doc["svrid"] == "1111111111", doc
    assert doc["card"]["title"] == "第一份.pdf"

    # 引用卡片里的 B 站短链不能在引用正文阶段同步展开（网络调用）
    card_inner = (
        '<msg><appmsg><type>5</type><title>B站视频</title>'
        '<url>https://b23.tv/abc123</url></appmsg></msg>'
    )
    import html as _html
    raw_quote = (
        '<msg><appmsg><type>57</type><refermsg><type>49</type>'
        '<content>' + _html.escape(card_inner, quote=True) + '</content>'
        '</refermsg></appmsg></msg>'
    )
    boom = []

    def fake_expand(*a, **k):
        boom.append(1)
        raise AssertionError("引用正文不得同步展开 B 站短链")

    old_expand = wx_db_reader.展开B站短链
    wx_db_reader.展开B站短链 = fake_expand
    try:
        text, fps = wx_db_reader.引用正文(raw_quote)
        assert not boom, "引用正文不得触发展开网络调用"
        assert "b23.tv/abc123" in text, text
        assert isinstance(fps, list)
    finally:
        wx_db_reader.展开B站短链 = old_expand


def test_dp12_card_table_deepcopy_tmp_cleanup_and_cooldown():
    with tempfile.TemporaryDirectory() as td:
        class _DB(_DBBase):
            def _contact_conn(self):
                raise RuntimeError("db busy")

        fake_db = _DB()
        with _db_reader_env(fake_db, td) as (funcs, cfg):
            card_file = os.path.join(td, ".dsh", "wechat-bridge-roomnames.json")
            os.makedirs(os.path.dirname(card_file), exist_ok=True)
            # funcs["名片文件"] 是用真实临时 home 算的；以它为准准备目录
            card_file = funcs["名片文件"]
            os.makedirs(os.path.dirname(card_file), exist_ok=True)
            funcs["_名片表"]["g@chatroom"] = {"wxid_1": {"群名片": "旧", "昵称": "旧"}}
            snapshots = []
            real_dump = wx_db_reader.json.dump

            def mutating_dump(obj, f, **kw):
                snapshots.append(json.loads(json.dumps(obj, ensure_ascii=False)))
                # 若快照是浅拷贝，改原表会污染 obj
                funcs["_名片表"]["g@chatroom"]["wxid_1"]["群名片"] = "被改"
                raise RuntimeError("disk full")

            wx_db_reader.json.dump = mutating_dump
            try:
                funcs["_存名片表"]()
            finally:
                wx_db_reader.json.dump = real_dump
            assert snapshots and snapshots[0]["g@chatroom"]["wxid_1"]["群名片"] == "旧"
            leftovers = [n for n in os.listdir(os.path.dirname(card_file))
                         if n.endswith(".tmp")]
            assert not leftovers, leftovers

            # DB 查询异常不得写入 _名片刷过 冷却
            funcs["_名片刷过"].pop("bad@chatroom", None)
            funcs["_刷名片"]("bad@chatroom")
            assert "bad@chatroom" not in funcs["_名片刷过"]

    src = open(os.path.join(BRIDGE, "wx_db_reader.py"), encoding="utf-8").read()
    assert "snap = copy.deepcopy(_名片表)" in src
    assert "_本机身份锁 = threading.RLock()" in src
    assert "_资料卡缓存锁 = threading.RLock()" in src


def test_dp12_diary_sanitize_lock_and_newline_fold():
    with tempfile.TemporaryDirectory() as td:
        fake_db = _DBBase()
        with _db_reader_env(fake_db, td) as (funcs, cfg):
            cfg["日记目录"] = os.path.join(td, "diary")
            p_con = funcs["diary_path"]("CON")
            base_con = os.path.basename(p_con)
            assert not base_con.upper().startswith("CON."), base_con
            p_colon = funcs["diary_path"]("群:A. ")
            assert ":" not in os.path.basename(p_colon)
            assert not os.path.basename(p_colon).endswith(".")
            p_a = funcs["diary_path"]("群/A")
            p_b = funcs["diary_path"]("群_A")
            assert p_a != p_b, "不同群名清洗后碰撞必须用哈希区分"
            for name in ("NUL", "COM1", "LPT9", "PRN", "AUX"):
                assert not os.path.basename(funcs["diary_path"](name)).upper().startswith(name + ".")

            threads = []
            for i in range(4):
                th = threading.Thread(
                    target=funcs["diary_append"],
                    args=("测试群", time.time(), "甲",
                          "第一行\n第二行\r\n第三行-%d" % i),
                    daemon=True,
                )
                th.start()
                threads.append(th)
            for th in threads:
                th.join(2.0)
                assert not th.is_alive()
            p = funcs["diary_path"]("测试群")
            content = open(p, "r", encoding="utf-8").read()
            lines = [ln for ln in content.splitlines() if ln.startswith("- ")]
            assert len(lines) == 4, content
            for ln in lines:
                assert ln.count("第一行") == 1 and ln.count("第二行") == 1
                assert "\r" not in ln


def test_dp12_load_memes_closing_and_path_escape():
    with tempfile.TemporaryDirectory() as td:
        profiles = os.path.join(td, ".dsh", "profiles", "desktop", "node_modules",
                                "dsh-meme", "memes", "pack1")
        os.makedirs(profiles, exist_ok=True)
        img = os.path.join(profiles, "cat.png")
        with open(img, "wb") as f:
            f.write(b"PNG")
        outside = os.path.join(os.path.dirname(profiles), "evil.png")
        with open(outside, "wb") as f:
            f.write(b"EVIL")
        dbp = os.path.join(profiles, "index.db")
        con = sqlite3.connect(dbp)
        con.execute("create table memes (path text, caption text, keywords text, file_name text)")
        con.execute("insert into memes values (?,?,?,?)", ("cat.png", "猫猫", "cat", "cat.png"))
        con.execute("insert into memes values (?,?,?,?)", ("../evil.png", "越界", "evil", "evil.png"))
        con.commit()
        con.close()

        fake_db = _DBBase()
        with _db_reader_env(fake_db, td) as (funcs, cfg):
            funcs["MEME"]["rows"].clear()
            funcs["MEME"]["captions"].clear()
            funcs["MEME"]["keywords"].clear()
            with mock.patch.object(_glob, "glob", return_value=[dbp]):
                funcs["load_memes"]()
            paths = [r["path"] for r in funcs["MEME"]["rows"]]
            assert paths == [os.path.realpath(img)], paths
            assert "越界" not in funcs["MEME"]["captions"]

            # 异常路径也必须关闭连接
            closed = []

            class _BadConn:
                def execute(self, *a, **k):
                    raise RuntimeError("bad schema")
                def close(self):
                    closed.append(1)

            funcs["MEME"]["rows"].clear()
            with mock.patch.object(_glob, "glob", return_value=[dbp]), \
                    mock.patch.object(sqlite3, "connect", lambda *a, **k: _BadConn()):
                funcs["load_memes"]()
            assert closed, "load_memes 异常时必须关闭 sqlite 连接"


# ---------------------------------------------------------------------------
# DP-15：catchup_on_startup 翻页与半开区间
# ---------------------------------------------------------------------------

def test_dp15_catchup_paginates_caps_and_keeps_half_open_interval():
    with tempfile.TemporaryDirectory() as td:
        now = time.time()
        start_ts = now
        skip_older = 15.0
        gap_end = start_ts - skip_older
        gap_start = start_ts - 1800.0
        # 210 条落在 [gap_start, gap_end) 内；另加两条边界（gap_start 内 / gap_end 排除）
        rows = []
        for i in range(210):
            ct = gap_start + 1.0 + i * 8.0
            if ct >= gap_end:
                break
            rows.append({
                "create_time": ct, "type": "文本",
                "sender_username": "wxid_member", "content": "消息%d" % i,
            })
        boundary_excluded = {
            "create_time": gap_end, "type": "文本",
            "sender_username": "wxid_member", "content": "SHOULD_EXCLUDE",
        }
        boundary_included = {
            "create_time": gap_start, "type": "文本",
            "sender_username": "wxid_member", "content": "SHOULD_INCLUDE",
        }
        all_rows = rows + [boundary_excluded, boundary_included]

        class _DB(_DBBase):
            def __init__(self):
                super().__init__()
                self.offsets = []

            def get_messages(self, username, limit=20, offset=0):
                self.offsets.append((limit, offset))
                desc = sorted(all_rows, key=lambda r: float(r["create_time"]), reverse=True)
                return desc[offset:offset + limit]

        fake_db = _DB()
        logs = []
        with _db_reader_env(fake_db, td) as (funcs, cfg):
            cfg["日记"] = False
            old_log = wx_db_reader.log
            wx_db_reader.log = lambda *a, **k: logs.append(" ".join(str(x) for x in a))
            try:
                funcs["_cursor"]["chats"] = {
                    "123@chatroom": {"chat": "测试群", "last_ts": gap_start - 1.0},
                }
                funcs["_cursor"]["global_last_ts"] = gap_start - 1.0
                funcs["_pending_gap_context"].clear()
                _set_cell(funcs["catchup_on_startup"], "START_TS", start_ts)
                wx_db_reader.SKIP_OLDER = skip_older
                funcs["catchup_on_startup"]()
            finally:
                wx_db_reader.log = old_log
            offsets = [o for (_, o) in fake_db.offsets]
            assert offsets[:3] == [0, 30, 60], offsets
            assert len(fake_db.offsets) >= 7, fake_db.offsets
            assert len(fake_db.offsets) * 30 >= 200
            assert any("上限" in ln for ln in logs), logs
            pending = funcs["_pending_gap_context"].get("123@chatroom") or []
            assert pending, "应缓存补拉上下文"
            texts = [x["text"] for x in pending]
            assert all("SHOULD_EXCLUDE" not in t for t in texts)
            # 半开区间下界包含（若被截到最近 15 条，至少边界本身应通过过滤并可能被保留）
            assert len(pending) <= 15


def test_dp15_catchup_stops_when_page_crosses_gap_start():
    with tempfile.TemporaryDirectory() as td:
        start_ts = time.time()
        skip_older = 15.0
        gap_end = start_ts - skip_older
        gap_start = start_ts - 1800.0
        rows = []
        for i in range(298):
            rows.append({
                "create_time": gap_start - 5000.0 + i * 10.0,
                "type": "文本", "sender_username": "wxid_member",
                "content": "窗口外-%d" % i,
            })
        for i in range(2):
            rows.append({
                "create_time": gap_start + 10.0 + i * 10.0,
                "type": "文本", "sender_username": "wxid_member",
                "content": "窗口内-%d" % i,
            })
        assert len(rows) == 300
        assert len([r for r in rows if gap_start <= r["create_time"] < gap_end]) == 2

        class _DB(_DBBase):
            def __init__(self):
                super().__init__()
                self.offsets = []

            def get_messages(self, username, limit=20, offset=0):
                self.offsets.append((limit, offset))
                desc = sorted(rows, key=lambda r: float(r["create_time"]), reverse=True)
                return desc[offset:offset + limit]

        fake_db = _DB()
        logs = []
        warns = []
        with _db_reader_env(fake_db, td) as (funcs, cfg):
            cfg["日记"] = False
            old_log = wx_db_reader.log
            old_log_warn = wx_db_reader.log_warn
            wx_db_reader.log = lambda *a, **k: logs.append(" ".join(str(x) for x in a))
            wx_db_reader.log_warn = lambda *a, **k: warns.append((a, k))
            try:
                funcs["_cursor"]["chats"] = {
                    "123@chatroom": {"chat": "测试群", "last_ts": gap_start - 1.0},
                }
                funcs["_cursor"]["global_last_ts"] = gap_start - 1.0
                funcs["_pending_gap_context"].clear()
                _set_cell(funcs["catchup_on_startup"], "START_TS", start_ts)
                wx_db_reader.SKIP_OLDER = skip_older
                funcs["catchup_on_startup"]()
            finally:
                wx_db_reader.log = old_log
                wx_db_reader.log_warn = old_log_warn
            assert fake_db.offsets == [(30, 0)], fake_db.offsets
            assert not any("停机补拉命中单会话总上限" in ln for ln in logs), logs
            assert warns == [], warns
            pending = funcs["_pending_gap_context"].get("123@chatroom") or []
            assert len(pending) == 2, pending


def test_dp15_catchup_still_caps_when_all_rows_are_in_gap():
    with tempfile.TemporaryDirectory() as td:
        start_ts = time.time()
        skip_older = 15.0
        gap_end = start_ts - skip_older
        gap_start = start_ts - 1800.0
        rows = []
        for i in range(250):
            rows.append({
                "create_time": gap_start + 1.0 + i * 5.0,
                "type": "文本", "sender_username": "wxid_member",
                "content": "窗口内-%d" % i,
            })
        assert all(gap_start <= r["create_time"] < gap_end for r in rows)

        class _DB(_DBBase):
            def __init__(self):
                super().__init__()
                self.offsets = []

            def get_messages(self, username, limit=20, offset=0):
                self.offsets.append((limit, offset))
                desc = sorted(rows, key=lambda r: float(r["create_time"]), reverse=True)
                return desc[offset:offset + limit]

        fake_db = _DB()
        logs = []
        warns = []
        with _db_reader_env(fake_db, td) as (funcs, cfg):
            cfg["日记"] = False
            old_log = wx_db_reader.log
            old_log_warn = wx_db_reader.log_warn
            wx_db_reader.log = lambda *a, **k: logs.append(" ".join(str(x) for x in a))
            wx_db_reader.log_warn = lambda *a, **k: warns.append((a, k))
            try:
                funcs["_cursor"]["chats"] = {
                    "123@chatroom": {"chat": "测试群", "last_ts": gap_start - 1.0},
                }
                funcs["_cursor"]["global_last_ts"] = gap_start - 1.0
                funcs["_pending_gap_context"].clear()
                _set_cell(funcs["catchup_on_startup"], "START_TS", start_ts)
                wx_db_reader.SKIP_OLDER = skip_older
                funcs["catchup_on_startup"]()
            finally:
                wx_db_reader.log = old_log
                wx_db_reader.log_warn = old_log_warn
            offsets = [o for (_, o) in fake_db.offsets]
            assert offsets == [0, 30, 60, 90, 120, 150, 180], offsets
            assert any("停机补拉命中单会话总上限" in ln for ln in logs), logs
            assert warns, "命中上限时必须同时写结构化告警"
            pending = funcs["_pending_gap_context"].get("123@chatroom") or []
            assert len(pending) == 15, pending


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
