# -*- coding: utf-8 -*-
"""Python 日志基础设施单测：统一格式、限时 DEBUG、异常压缩、磁盘开关与 CLI stdout 隔离。"""

import contextlib
import io
import json
import os
os.environ.setdefault("PYTHONUTF8", "1")
os.environ.setdefault("PYTHONIOENCODING", "utf-8")
import re
import subprocess
import sys
import tempfile
import time

_TEST_HOME = tempfile.mkdtemp(prefix="wx-logger-test-")
os.environ["DSH_HOME"] = _TEST_HOME
os.environ.pop("DSH_WECHAT_BRIDGE_LOG_FILE", None)
os.environ.pop("DSH_WECHAT_BRIDGE_PY_EVENTS_FILE", None)
os.environ.pop("DSH_WECHAT_BRIDGE_LOG_LEVEL", None)
os.environ.pop("DSH_WECHAT_BRIDGE_DEBUG_UNTIL_MS", None)

HERE = os.path.dirname(os.path.abspath(__file__))
BRIDGE = os.path.abspath(os.path.join(HERE, "..", "bridge"))
if BRIDGE not in sys.path:
    sys.path.insert(0, BRIDGE)

import wx_config  # noqa: E402
import wx_logger  # noqa: E402

UNIFIED_RE = re.compile(
    r"^(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d{3})\s+"
    r"\[(DEBUG|INFO|WARN|ERROR)\]\s+\[([a-z0-9_-]{1,16})\]"
    r"(?:\s+\[trace=([A-Za-z0-9_-]{4,40})\])?\s+(.*)$"
)


def _reset_info():
    wx_logger.apply_log_policy(level="INFO", debug_until_ms=0, events_enabled=True)
    wx_logger.reset_loggers()


def test_legacy_log_signature_compatible():
    _reset_info()
    with contextlib.redirect_stdout(io.StringIO()):
        line = wx_config.log("旧签名兼容", 123)
    assert isinstance(line, str) and line
    assert "旧签名兼容 123" in line
    m = UNIFIED_RE.match(line)
    assert m, line
    assert m.group(2) == "INFO"
    assert m.group(3) == "bridge"


def test_unified_format_with_level_mod_trace_and_fields():
    _reset_info()
    with contextlib.redirect_stdout(io.StringIO()):
        line = wx_config.log_info(
            "vision", "看图完成", trace="tr_abc1234567",
            event="vision.done", costMs=12.3, status=200,
        )
    m = UNIFIED_RE.match(line)
    assert m, line
    assert m.group(2) == "INFO"
    assert m.group(3) == "vision"
    assert m.group(4) == "tr_abc1234567"
    assert "costMs=12.3" in m.group(5)
    assert "status=200" in m.group(5)
    assert re.match(r"^tr_[0-9a-z]{10}$", wx_config.new_trace_id())
    assert os.path.isfile(wx_logger.LOG_HOME_PATH)
    content = open(wx_logger.LOG_HOME_PATH, encoding="utf-8").read()
    assert "看图完成" in content


def test_apply_log_policy_debug_and_auto_expire():
    _reset_info()
    wx_logger.reset_loggers()
    now_ms = int(time.time() * 1000)
    state = wx_config.apply_log_policy(level="INFO", debug_until_ms=now_ms + 120, events_enabled=True)
    assert state["effectiveLevel"] == "DEBUG"
    with contextlib.redirect_stdout(io.StringIO()):
        dbg = wx_config.log_debug("media", "限时调试流水", trace="tr_dbg1234567")
        assert "[DEBUG]" in dbg and "[media]" in dbg
    time.sleep(0.18)
    assert wx_logger.effective_level() == "INFO"
    with contextlib.redirect_stdout(io.StringIO()):
        no_dbg = wx_config.log_debug("media", "不应输出")
        assert no_dbg == ""
        info = wx_config.log_info("media", "恢复 INFO")
        assert "[INFO]" in info
    content = open(wx_logger.LOG_HOME_PATH, encoding="utf-8").read()
    assert "临时 DEBUG 已到期" in content


def test_format_exc_compact_single_line_and_bounded():
    def _deep(n):
        if n <= 0:
            raise ValueError("第一行\n第二行 " + "x" * 400)
        return _deep(n - 1)

    try:
        _deep(12)
    except ValueError:
        info = wx_logger.format_exc_compact(max_frames=3, max_chars=120)
    assert info["errType"] == "ValueError"
    assert "\n" not in info["errMsg"] and "\n" not in info["stack"]
    assert len(info["stack"]) <= 120
    assert len(info["errMsg"]) <= 200


def test_infer_legacy_level_config_words_and_real_warnings():
    assert wx_logger._infer_legacy_level(
        "运维：长轮询 20 秒｜自动清理 60 天｜异常通知 开｜语音转文字 开"
    ) == "INFO"
    for msg in ("⚠ 回落", "发送失败", "读取异常", "接口出错", "等待超时", "触发熔断", "已拦截", "跳过宿主指令"):
        assert wx_logger._infer_legacy_level(msg) == "WARN", msg
    assert wx_logger._infer_legacy_level("托盘预热跳过强拉主窗") == "INFO"


def test_log_file_off_disables_disk_write():
    home = tempfile.mkdtemp(prefix="wx-logger-off-")
    env = dict(os.environ)
    env["DSH_HOME"] = home
    env["DSH_WECHAT_BRIDGE_LOG_FILE"] = "off"
    env["DSH_WECHAT_BRIDGE_PY_EVENTS_FILE"] = "off"
    code = (
        "import sys\n"
        "sys.path.insert(0, %r)\n"
        "import wx_config\n"
        "wx_config.log_error('off-test', '不应触盘', trace='tr_off1234567')\n"
        "print('OFF_OK')\n"
    ) % (BRIDGE,)
    proc = subprocess.run(
        [sys.executable, "-c", code], capture_output=True, text=True,
        encoding="utf-8", timeout=60, env=env,
    )
    assert proc.returncode == 0, proc.stderr
    assert "OFF_OK" in proc.stdout
    assert not os.path.exists(os.path.join(home, "logs"))


def test_wx_vision_cli_stdout_stays_pure_json():
    home = tempfile.mkdtemp(prefix="wx-logger-vision-")
    log_file = os.path.join(home, "vision.log")
    env = dict(os.environ)
    env["DSH_HOME"] = home
    env["DSH_WECHAT_BRIDGE_LOG_FILE"] = log_file
    env["DSH_WECHAT_BRIDGE_PY_EVENTS_FILE"] = os.path.join(home, "events.jsonl")
    missing = os.path.join(home, "missing-image.jpg")
    script = os.path.join(BRIDGE, "wx_vision.py")
    proc = subprocess.run(
        [sys.executable, script, "--src", missing, "--out-dir", home],
        capture_output=True, text=True, encoding="utf-8", timeout=60, env=env,
    )
    out_lines = [x for x in (proc.stdout or "").strip().splitlines() if x.strip()]
    assert len(out_lines) == 1, out_lines
    payload = json.loads(out_lines[-1])
    assert payload["ok"] is False
    assert "[WARN] [vision]" in (proc.stderr or "")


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
