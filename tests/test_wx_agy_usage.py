# -*- coding: utf-8 -*-
r"""wx_agy_usage 纯本地单测：参数校验、独立隐藏桌面隔离、与 CreateDesktopW 失败回退。

跑法：
  $py = "$env:USERPROFILE\.dsh\wechat-bridge-runtime\python\python.exe"
  & $py "tests\test_wx_agy_usage.py"
"""

import ctypes
import os
import sys
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
BRIDGE = os.path.abspath(os.path.join(HERE, "..", "bridge"))
sys.path.insert(0, BRIDGE)

import wx_agy_usage as W  # noqa: E402


class TestWxAgyUsage(unittest.TestCase):
    def test_cli_usage_validation(self):
        self.assertEqual(W.main([]), 2)
        self.assertEqual(W.main(["   "]), 2)

    @unittest.skipUnless(sys.platform == "win32", "Windows desktop isolation only")
    def test_isolated_desktop_blocks_visible_console_and_focus_steal(self):
        fg_before = int(W.user32.GetForegroundWindow() or 0)
        res = W._run_in_isolated_desktop(["cmd.exe", "/c", "echo isolated_ok && ping -n 2 127.0.0.1 >nul"])
        self.assertIsNotNone(res)
        rc, out, err, desk_name = res
        self.assertEqual(rc, 0, msg=err.decode("utf-8", "replace"))
        self.assertIn(b"isolated_ok", out)
        self.assertTrue(desk_name.startswith("dsh_agy_usage_"))

        # 主桌面下测试期间不应被新 cmd 窗口抢走前台焦点
        fg_after = int(W.user32.GetForegroundWindow() or 0)
        if fg_before:
            self.assertEqual(fg_after, fg_before)

    @unittest.skipUnless(sys.platform == "win32", "Windows fallback only")
    def test_fallback_when_create_desktop_fails(self):
        with mock.patch.object(W.user32, "CreateDesktopW", return_value=None):
            self.assertIsNone(W._run_in_isolated_desktop(["cmd.exe", "/c", "echo x"]))
        rc, out, _err = W._run_fallback_hidden(["cmd.exe", "/c", "echo fallback_ok"])
        self.assertEqual(rc, 0)
        self.assertIn(b"fallback_ok", out)


if __name__ == "__main__":
    unittest.main(verbosity=2)
