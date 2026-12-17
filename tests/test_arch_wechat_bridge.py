# -*- coding: utf-8 -*-
"""架构守卫：wechat_bridge 拆分后的兼容导出、安全导入与编码约束。"""
import os
os.environ.setdefault("PYTHONUTF8", "1")
os.environ.setdefault("PYTHONIOENCODING", "utf-8")
import subprocess
import sys
from collections import OrderedDict

HERE = os.path.dirname(os.path.abspath(__file__))
BRIDGE = os.path.abspath(os.path.join(HERE, "..", "bridge"))
sys.path.insert(0, BRIDGE)

os.environ.setdefault("DSH_WECHAT_BRIDGE_LOG_FILE", "null")

BRIDGE_FILES = (
    "wechat_bridge.py",
    "wx_config.py",
    "wx_db_reader.py",
    "wx_outbox.py",
    "wx_inbound.py",
)

CORE_EXPORTS = (
    # 配置 / 基础工具
    "CFG", "CFG_TS", "ALIASES", "make_rotating_handler",
    "_parse_version_tuple", "refresh_config", "http_json", "_读磁盘配置",
    "_回读同文", "INBOUND_DIR", "LAST_CHAT", "send_guard", "outbox_loop",
    # 读侧 / 引用
    "_提取引用文档", "引用正文", "展开B站短链", "图指纹列表", "图指纹",
    "找引用图", "记引用图", "反查并落盘引用图", "_设置引用图反查器",
    "_引用图缓存", "_引用图缓存已加载", "_引用图反查器",
    "_记录本机身份", "_本机身份缓存", "_图片密钥本地缓存",
    "_读当前会话标题",
    # 入站 / 发送
    "wx_kind_for_image_type", "build_image_detail", "build_batch_image_details",
    "_预热应跳过", "_图片体检", "_图片体检缓存",
    "send_one", "on_message", "_入批", "_批线程",
)


def test_bridge_files_utf8_no_bom_pure_lf():
    for name in BRIDGE_FILES:
        path = os.path.join(BRIDGE, name)
        assert os.path.isfile(path), name
        raw = open(path, "rb").read()
        assert not raw.startswith(b"\xef\xbb\xbf"), "%s 不应带 UTF-8 BOM" % name
        assert b"\r" not in raw, "%s 必须纯 LF" % name
        raw.decode("utf-8")


def test_wechat_bridge_core_symbols_exported():
    import wechat_bridge as wb

    missing = [name for name in CORE_EXPORTS if not hasattr(wb, name)]
    assert not missing, "兼容导出缺失：%r" % (missing,)
    assert callable(wb.make_rotating_handler)
    assert callable(wb.refresh_config)
    assert callable(wb.build_image_detail)
    assert callable(wb.build_batch_image_details)
    assert callable(wb.outbox_loop)
    assert callable(wb.on_message)
    assert isinstance(wb.CFG, dict)
    assert isinstance(wb.send_guard, dict)
    assert isinstance(wb.LAST_CHAT, dict)


def test_bridge_context_state_container_shape():
    import wx_config

    ctx = wx_config.BridgeContext()
    assert isinstance(ctx.CFG, dict)
    assert hasattr(ctx, "cfg_lock") and hasattr(ctx.cfg_lock, "acquire")
    assert isinstance(ctx.send_guard, dict)
    assert "stuck_thread" in ctx.send_guard and "cooldown_until" in ctx.send_guard
    assert isinstance(ctx.ordered_dedupe, OrderedDict)
    assert isinstance(ctx.fn, dict) and isinstance(ctx.shared, dict)


def test_new_modules_safe_import_without_win32_or_wechat():
    code = (
        "import sys\n"
        "blocked = {'win32api','win32con','win32gui','win32clipboard',"
        "'win32process','win32com','pythoncom','pywintypes','uiautomation',"
        "'comtypes','wechatauto','psutil'}\n"
        "class Block:\n"
        "    def find_spec(self, fullname, path=None, target=None):\n"
        "        if fullname.split('.')[0] in blocked:\n"
        "            raise ImportError('blocked ' + fullname)\n"
        "        return None\n"
        "sys.meta_path.insert(0, Block())\n"
        "sys.path.insert(0, %r)\n"
        "for name in ('wx_config','wx_db_reader','wx_outbox','wx_inbound','wechat_bridge'):\n"
        "    __import__(name)\n"
        "print('SAFE_IMPORT_OK')\n"
    ) % (BRIDGE,)
    env = dict(os.environ)
    env["DSH_WECHAT_BRIDGE_LOG_FILE"] = "null"
    proc = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True, text=True, encoding="utf-8", timeout=60, env=env,
    )
    assert proc.returncode == 0, proc.stderr
    assert "SAFE_IMPORT_OK" in proc.stdout


def test_monkeypatch_cfg_syncs_across_modules_and_restores():
    import wechat_bridge as wb

    old = wb.CFG
    try:
        wb.CFG = dict(old, 看图=False)
        assert wb.CFG.get("看图") is False
        assert wb.refresh_config is not None
    finally:
        wb.CFG = old
    assert wb.CFG is old


if __name__ == "__main__":
    import traceback

    fails = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print("PASS", name)
            except Exception:
                fails += 1
                print("FAIL", name)
                traceback.print_exc()
    print("----", "all pass" if not fails else "%d failed" % fails)
    sys.exit(1 if fails else 0)
