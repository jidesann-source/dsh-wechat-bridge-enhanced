#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
DSH · 微信桥接（不注入、不修改微信）

原理：
  - 收：读微信 4.x 本地 SQLite 数据库（只读，要求微信处于登录状态）
  - 发：Windows UI 自动化 + 剪贴板，驱动微信窗口真的去打字发送
  - 中间：把消息推给 DSH 插件（POST /dsh-wechat-bridge/receive），
          再把待发的取回来（GET /dsh-wechat-bridge/outbox）

一般不用手跑 —— DSH 设置页里点「启动桥接」，插件会用自己建的 venv 起它。

手跑：
  <venv>\\Scripts\\python.exe bridge\\wechat_bridge.py --dsh http://127.0.0.1:3080
"""

import argparse
import base64
import hashlib
import html
import json
import logging
from logging.handlers import RotatingFileHandler
import os
import random
import re
import sys
import tempfile
import shutil
import threading
import time
import traceback
import unicodedata
import urllib.error
import urllib.request

# 2026-11-29：群批量的分组逻辑抽到同目录 wx_batch.py（纯函数，能单独测）。
# 注意：桥接用的自带的 Python 是嵌入式发行版（python312._pth），解释器不会把脚本目录
# 放进 sys.path —— 不自己加的话 `import wx_batch` 会 ModuleNotFoundError（14:27 踩过，
# 桥接起来一秒就退 code=1）。
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from wx_batch import (plan_packages, batch_text, hint_for, strip_silence, image_paths_for,
                     clean_text, translate_at_names, parse_room_ext, build_name_map,
                     merge_room_names, prune_room_names, name_map_from_table, at_names,
                     resolve_takeover, batch_pacing, backoff_after, backoff_label,
                     backoff_active, pacing_summary, TIER_FIXED, TIER_MENTION,
                     BACKOFF_STREAK, BACKOFF_IDLE_RESET_SEC, FLOOD_WINDOW_SEC,
                     HOT_WINDOW_SEC, COOLDOWN_RESET_SEC, JITTER_MAX,
                     chat_target_matches,
                     match_popout_window)
from wx_media import (
    RecentMessageCache, parse_appmsg_xml, format_card_content,
    download_media_thumb, parse_video_meta, analyze_local_video,
    is_video_file_card,
    parse_system_event, parse_voice_meta,
    transcribe_voice, prepare_image_for_paste, clipboard_text_guard,
)
from wx_ops import (
    HealthTracker, calc_typing_delay, calc_reply_pacing_delay, calc_defer_retry,
    cleanup_old_files, notify_windows,
)
from wx_window import (
    detect_fullscreen_app, detect_ime_active, draft_has_content,
    enum_popout_windows, find_main_window, fix_window, get_idle_ms,
    install_cursor_guard_click, popout_display_names,
    put_image_dib, restore_window, restrict_to_wechat_processes,
    send_via_popout_window, set_clipboard_text, should_defer_fastpath,
    snapshot_window, strong_foreground, wait_for_user_idle,
    wait_for_user_idle_strict, watch_minimized, wechat_is_foreground,
    window_belongs_to_wechat,
)

# 旧内联实现已删：发图前预处理 / 剪贴板纯文本保护统一由 wx_media 提供，
# 独立子窗写剪贴板由 wx_window 提供。保留短别名，调用点不用满文件改。
_prepare_image_for_paste = prepare_image_for_paste
_clipboard_text_guard = clipboard_text_guard
_设置剪贴板文本 = set_clipboard_text

# 有些嵌入式 Python 探测不到可写的临时目录（C 盘 TEMP 被安全软件拦住时会这样），
# 这里兜底指到桥目录下自己的 tmp/，否则 tempfile.gettempdir() 会直接抛 FileNotFoundError。
try:
    tempfile.gettempdir()
except Exception:
    _兜底临时 = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'tmp')
    try:
        os.makedirs(_兜底临时, exist_ok=True)
    except Exception:
        pass
    tempfile.tempdir = _兜底临时
    os.environ['TEMP'] = _兜底临时
    os.environ['TMP'] = _兜底临时

HERE = os.path.dirname(os.path.abspath(__file__))
LOG_PATH = os.path.join(HERE, "bridge.log")
# 2026-11-30：日志改成滚动 + 双写。原 bridge.log 以前每次启动都被截断，重启就丢现场；
# 现在追加写、按 5MB 滚动 3 份，同时在 ~/.dsh/logs 留一份好翻的。
LOG_HOME = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
LOG_HOME_PATH = os.path.join(LOG_HOME, "logs", "wechat-bridge.log")
LOG_MAX_BYTES = 5 * 1024 * 1024
LOG_BACKUP_COUNT = 3
_LOG = None
_LOG_LOCK = threading.Lock()

# 可选的小补丁：同目录有 uia_compat.py 就加载（某些微信小版本需要）
UIA_COMPAT = True


def make_rotating_handler(path, max_bytes=LOG_MAX_BYTES, backup_count=LOG_BACKUP_COUNT):
    """建一个 UTF-8 滚动文件 handler；目录不存在就自动建。"""
    folder = os.path.dirname(os.path.abspath(path))
    if folder:
        os.makedirs(folder, exist_ok=True)
    h = RotatingFileHandler(path, maxBytes=int(max_bytes),
                            backupCount=int(backup_count), encoding="utf-8")
    h.setFormatter(logging.Formatter("%(message)s"))
    return h


def _get_logger():
    global _LOG
    if _LOG is not None:
        return _LOG
    with _LOG_LOCK:
        if _LOG is not None:
            return _LOG
        logger = logging.getLogger("dsh_wechat_bridge")
        logger.setLevel(logging.INFO)
        logger.propagate = False
        for old in list(logger.handlers):
            logger.removeHandler(old)
            try:
                old.close()
            except Exception:
                pass
        for path in (LOG_HOME_PATH, LOG_PATH):
            try:
                logger.addHandler(make_rotating_handler(path))
            except Exception:
                pass
        _LOG = logger
        return logger


def log(*a):
    line = "%s %s" % (time.strftime("%Y-%m-%d %H:%M:%S"), " ".join(str(x) for x in a))
    try:
        print(line, flush=True)
    except Exception:
        pass
    try:
        _get_logger().info(line)
    except Exception:
        pass


ARGS = None
DSH = ""
TOKEN = ""
ONLY_CHATS = []
SEND_ENABLED = True
SKIP_OLDER = 15.0
POLL_SEC = 2.0
# 群里只有被点名才转（正文里带这些词之一）。私聊不受这个限制。
ALIASES = []
DEFAULT_ALIASES = "大肥鱼,鲸鲸,鲸鱼娘,鲸鱼,肥鱼,小鲸鱼"
# 这些群走「攒一小段再一次交给它」的批量模式。配置里的 "批量群" 优先，
# 没有这个键时用这里这份（设置页保存会把那个键抹掉，所以要有兜底）。
DEFAULT_批量群 = []

# 归一化一个人名/群名：去空白、全角转半角、小写。改名/空格导致的漏靠这个兜一半。
def _归一(s):
    s = unicodedata.normalize("NFKC", str(s or "")).strip().lower()
    return re.sub(r"\s+", "", s)


def _清洗会话名(name):
    """剥掉微信输入框 Name 里的「按住鼠标 语音输入文字」尾巴。

    优先用 wechatauto 自己的 _clean_chat_name（跟 current_chat 同一套规则）；
    拿不到时退回到同样的正则，避免两边判据不一致。
    """
    raw = str(name or "").strip()
    if not raw:
        return ""
    try:
        from wechatauto.uia_driver import _clean_chat_name
        return str(_clean_chat_name(raw) or "").strip()
    except Exception:
        cleaned = re.sub(r"(?:(?:长按|按住)鼠标\s*)?语音输入(?:文字)?$", "", raw).strip()
        return cleaned or raw


def _黑名单表(v):
    """{群名: [人名]} 洗成 {归一化的群: set(归一化的人)}；形状不对就当空的。"""
    out = {}
    if not isinstance(v, dict):
        return out
    for k, names in v.items():
        g = _归一(k)
        if not g or not isinstance(names, list):
            continue
        s = {_归一(x) for x in names if _归一(x)}
        if s:
            out[g] = s
    return out


def _空黑名单():
    return {}


def _黑名单_磁盘():
    """宿主 /state 里没有这个字段时（老宿主会把它洗掉），直接读磁盘配置。

    跟 批量群 一个道理：宿主不认识的新键，保存时会被归一化抹掉，
    所以桥接自己也留一条读磁盘的路，手改配置文件也能生效。
    """
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    path = os.path.join(home, "wechat-bridge-config.json")
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        return _黑名单表(data.get("黑名单"))
    except Exception:
        return {}

# 从 DSH 设置页拉的配置（每 30 秒刷一次）
CFG = {
    "群上下文条数": 6,
    "日记": True,
    "日记目录": "",
    "主人": [],
    "屏蔽": [],
    "黑名单": {},
    # 批量群节奏（2026-11-30 改成可调）；真值由 refresh_config 从配置里拉
    "批量群": [],
    "批最短秒": 30,
    "批静默秒": 7,
    "批最长秒": 90,
    "批过期秒": 120,
    # 2026-11-30：批自适应（点名快通道 / 热聊 / 刷屏旁观 / [不回] 退避）。
    # 默认开；关掉时严格用上面四个基准值，等价于改造前的固定节奏。
    "批自适应": True,
    # 2026-11-30：微信窗口与防抢鼠标。三项都默认开。
    "优先独立子窗": True,
    "副屏常驻": True,
    "用户活跃避让": True,
    "全屏护航": True,
    # 2026-11-30 第二波：长轮询 / 自动清理 / 异常桌面通知 / 语音转文字
    "长轮询秒": 20,
    "自动清理天数": 7,
    "异常桌面通知": True,
    "语音转文字": False,
    "语音接口": "",
    "语音模型": "FunAudioLLM/SenseVoiceSmall",
}
CFG_TS = 0.0

# 微信里收到的图片 / 表情包落盘到这里，再把路径交给宿主去看图
INBOUND_DIR = os.path.join(
    os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh"),
    "wechat-inbound",
)
VISION_CACHE = os.path.join(os.path.dirname(INBOUND_DIR), "wechat-vision-cache.json")
# 宿主把解密/密钥临时文件也放在 $DSH_HOME/wx-tmp；自动清理一并扫。
WX_TMP_DIR = os.path.join(os.path.dirname(INBOUND_DIR), "wx-tmp")
# 宿主版本 ≥1.2.0 时它自己会看图；老宿主就由桥接先看好再发文字
HOST_VERSION = (1, 1, 0)


def _活跃群列表():
    """直接从磁盘配置读「活跃群」—— 宿主 /state 里暂时还没这个字段。"""
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    path = os.path.join(home, "wechat-bridge-config.json")
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        return [str(x).strip() for x in (data.get("活跃群") or []) if str(x).strip()]
    except Exception:
        return []


def _批量群列表():
    """这批群不逐条转发：先攒一小段，等群安静下来再一次交给它。

    配置里写 "批量群": ["群名"] 可以改；但宿主保存设置时会把这个键抹掉
    （它不认识这个字段），所以键不在的时候退回 DEFAULT_批量群 —— 否则
    用户在设置页点一次保存，批量模式就悄悄失效了。
    """
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    path = os.path.join(home, "wechat-bridge-config.json")
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        if "批量群" in data:
            return [str(x).strip() for x in (data.get("批量群") or []) if str(x).strip()]
    except Exception:
        pass
    return list(DEFAULT_批量群)


def _批节奏_磁盘():
    """批量节奏四个键，直接读配置文件。

    老宿主（没打这一版补丁的 1.4.0）不认识这几个键，状态里不会传；
    那就退回读 json —— 改文件也能 30 秒内生效，不用等宿主升级。
    """
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    path = os.path.join(home, "wechat-bridge-config.json")
    out = {}
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return out
    for k in ("批最短秒", "批静默秒", "批最长秒", "批过期秒"):
        try:
            if k in data:
                out[k] = max(0.0, float(data[k] or 0))
        except Exception:
            pass
    return out


def _批自适应_磁盘():
    """「批自适应」总开关：老宿主不认识这个键，直接读 json 兜底。"""
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    path = os.path.join(home, "wechat-bridge-config.json")
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        return bool(data.get("批自适应", True))
    except Exception:
        return True


def _窗口开关_磁盘():
    """三个新开关的磁盘兜底：老宿主保存设置时会把不认识的键洗掉。"""
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    path = os.path.join(home, "wechat-bridge-config.json")
    out = {}
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return out
    if not isinstance(data, dict):
        return out
    for k in ("优先独立子窗", "副屏常驻", "用户活跃避让"):
        if k in data:
            out[k] = bool(data.get(k))
    return out


def _运维配置_磁盘():
    """长轮询/清理/通知/语音这些新键的磁盘兜底（老宿主保存时会把不认识的键洗掉）。"""
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    path = os.path.join(home, "wechat-bridge-config.json")
    out = {}
    try:
        with open(path, encoding="utf-8-sig") as f:
            data = json.load(f)
    except Exception:
        return out
    if not isinstance(data, dict):
        return out
    for k in ("长轮询秒", "自动清理天数", "异常桌面通知",
              "语音转文字", "语音接口", "语音模型"):
        if k in data:
            out[k] = data[k]
    return out


def _浮点(value, default=0.0, cap=None):
    """配置里的数字：坏值退默认、负数归零、可选封顶。"""
    try:
        number = max(0.0, float(value))
    except Exception:
        return default
    return min(number, float(cap)) if cap is not None else number


def refresh_config():
    """问宿主要一次配置。设置页改完不用重启桥接。"""
    global CFG, CFG_TS
    r = http_json("/dsh-wechat-bridge/state")
    c = (r or {}).get("配置") if isinstance(r, dict) else None
    if not isinstance(c, dict):
        return False
    try:
        CFG = {
            "群上下文条数": max(0, min(50, int(c.get("群上下文条数") or 0))),
            "日记": bool(c.get("日记", True)),
            "日记目录": str(c.get("日记目录") or "").strip(),
            "主人": [str(x).strip() for x in (c.get("主人") or []) if str(x).strip()],
            "屏蔽": [str(x).strip() for x in (c.get("屏蔽") or []) if str(x).strip()],
            # 绑定过的聊天名：这几个永远放行「会话存在」检查，改名/查库抽风都不误丢
            "绑定名": [str(b.get("聊天") or "").strip() for b in (c.get("绑定") or [])
                    if str(b.get("聊天") or "").strip()],
            # 黑名单：{群名: [人名]}。这个人在这个群说的话不进上下文、不叫醒；日记照写。
            "黑名单": _黑名单表(c.get("黑名单")) or _黑名单_磁盘(),
            "群回复间隔秒": max(0.0, float(c.get("群回复间隔秒") or 0)),
            "群每小时上限": max(0.0, float(c.get("群每小时上限") or 0)),
            # 出去的一条话超过这么多字就拆成几条发；0 = 不拆，整条发（2026-11-28）
            "拆条上限": max(0, min(2000, int(c.get("拆条上限") if c.get("拆条上限") is not None else 26))),
            # 群里消息被读到的时候已经过了多久，就算过期：宁可沉默也别补聊旧话题
            "群过期秒": max(0.0, float(c.get("群过期秒") or 90)),
            # 2026-11-30：批量群「攒多久才回一轮」原来写死在代码里，现在跟着配置走
            "批最短秒": max(0.0, float(c.get("批最短秒") or 30)),
            "批静默秒": max(0.0, float(c.get("批静默秒") or 7)),
            "批最长秒": max(0.0, float(c.get("批最长秒") or 90)),
            "批过期秒": max(0.0, float(c.get("批过期秒") or 120)),
            # 2026-11-30：批自适应总开关（默认开）。关掉 = 严格用上面四个基准值。
            "批自适应": bool(c.get("批自适应", True)),
            # 2026-11-30：独立子窗直发 / 副屏沉底常驻 / 用户活跃避让 / 全屏护航（默认都开）
            "优先独立子窗": bool(c.get("优先独立子窗", True)),
            "副屏常驻": bool(c.get("副屏常驻", True)),
            "用户活跃避让": bool(c.get("用户活跃避让", True)),
            "全屏护航": bool(c.get("全屏护航", True)),
            # 2026-11-30 第二波：长轮询、清理、通知与语音
            "长轮询秒": int(_浮点(c.get("长轮询秒"), 20, 120)),
            "自动清理天数": _浮点(
                c.get("自动清理天数") if c.get("自动清理天数") is not None else 7, 7),
            "异常桌面通知": bool(c.get("异常桌面通知", True)),
            "语音转文字": bool(c.get("语音转文字", False)),
            "语音接口": str(c.get("语音接口") or "").strip(),
            "语音模型": str(c.get("语音模型") or "FunAudioLLM/SenseVoiceSmall").strip()
            or "FunAudioLLM/SenseVoiceSmall",
        }
        CFG["活跃群"] = _活跃群列表()
        CFG["批量群"] = _批量群列表()
        # 宿主不认识这四个键时不传 → 退回配置文件（改 json 也能立刻生效）
        for _k, _v in _批节奏_磁盘().items():
            if _k not in c and _v:
                CFG[_k] = _v
        if "批自适应" not in c:
            CFG["批自适应"] = _批自适应_磁盘()
        for _k, _v in _窗口开关_磁盘().items():
            if _k not in c:
                CFG[_k] = _v
        # 新键同样兜底：宿主不传就读磁盘 json，改文件也能生效
        _运维 = _运维配置_磁盘()
        for _k in ("长轮询秒", "自动清理天数", "异常桌面通知",
                   "语音转文字", "语音接口", "语音模型"):
            if _k in c or _k not in _运维:
                continue
            try:
                if _k == "长轮询秒":
                    CFG[_k] = int(_浮点(_运维[_k], 20, 120))
                elif _k == "自动清理天数":
                    CFG[_k] = _浮点(_运维[_k], 7)
                elif _k in ("异常桌面通知", "语音转文字"):
                    CFG[_k] = bool(_运维[_k])
                else:
                    CFG[_k] = str(_运维[_k] or "").strip()
            except Exception:
                pass
        CFG_TS = time.time()
        return True
    except Exception as e:
        log("解析配置失败：", repr(e))
        return False


def parse_args():
    global DSH, TOKEN, ONLY_CHATS, SEND_ENABLED, SKIP_OLDER, POLL_SEC, ALIASES

    p = argparse.ArgumentParser(description="DSH WeChat bridge")
    p.add_argument("--dsh", default=os.environ.get("DSH_ORIGIN", "http://127.0.0.1:3080"))
    p.add_argument("--token", default=os.environ.get("DSH_BRIDGE_TOKEN", ""))
    p.add_argument("--only", default="", help="只转这些聊天，逗号分隔（留空 = 全部）")
    p.add_argument("--aliases", default=DEFAULT_ALIASES, help="群里叫这些名字才算在跟我说话")
    p.add_argument("--no-send", action="store_true", help="只收不发")
    p.add_argument("--skip-older", type=float, default=15.0)
    p.add_argument("--poll", type=float, default=2.0)
    p.add_argument("--test-image", default="", help="只看一张本地图片然后退出（调视图用）")
    a = p.parse_args()

    DSH = str(a.dsh).rstrip("/")
    TOKEN = str(a.token or "")
    ONLY_CHATS = [x.strip() for x in str(a.only or "").split(",") if x.strip()]
    ALIASES = [x.strip() for x in str(a.aliases or "").split(",") if x.strip()]
    SEND_ENABLED = not a.no_send
    SKIP_OLDER = float(a.skip_older or 15.0)
    POLL_SEC = float(a.poll or 2.0)
    return a


# 正文清洗挪到 wx_batch.clean_text()（2026-11-29：以前这里把 @名字 全删了，
# 她看不见 @ 的是谁；只发一句「@某人」的消息还会被当空消息丢掉）。见文件顶部 import。


# ---------- 引用消息（含「引用了一张图片」） ----------
# 2026-11-28：以前引用一张图，桥接会把被引用那张图的原始 XML
# （`<?xml ... <img aeskey=...>`）当文字塞进她的上下文，她看到的是一串源码。
# 现在只给一句「引用了一张图片」；如果那张图刚发过、本地还留着，就把图一起交给
# 宿主去看图（宿主会描述成「对方发来一张图片：…」），不用重新下载。

_REFER_BLOCK = re.compile(r"<refermsg>.*?<content>(.*?)</content>", re.S)
_RE_IMG_MD5 = re.compile(r'md5="([0-9a-fA-F]{32})"')
_RE_IMG_AES = re.compile(r'aeskey="([0-9a-fA-F]{16,64})"')

# 图片指纹 -> 本地路径。只记最近见过的几十张，重启即清。
_引用图缓存 = {}
_引用图缓存上限 = 60


def 图指纹(text):
    """从图片消息（或引用里那张图）的 XML 取一个稳定指纹。

    md5 优先、没有就用 aeskey —— 这两样在「原图那条消息」和「引用它的那条消息」里
    是同一个值，所以对得上。
    """
    s = str(text or "")
    m = _RE_IMG_MD5.search(s) or _RE_IMG_AES.search(s)
    return m.group(1).lower() if m else ""


def 记引用图(指纹, path):
    if not 指纹 or not path:
        return
    _引用图缓存[str(指纹)] = str(path)
    while len(_引用图缓存) > _引用图缓存上限:
        try:
            _引用图缓存.pop(next(iter(_引用图缓存)))
        except Exception:
            break


def 找引用图(指纹):
    if not 指纹:
        return ""
    p = _引用图缓存.get(str(指纹)) or ""
    return p if p and os.path.isfile(p) else ""


def 引用正文(raw):
    """把「引用消息」里被引用的那段翻成人话。

    返回 (文字, 图片指纹)：
    - 引用的是图片：文字「引用了一张图片」，指纹用来去缓存里找原图；
    - 引用的是表情包：「引用了一个表情包」；
    - 引用的是文字：清洗后的原话；
    - 没有 refermsg：(None, "")。
    """
    m = _REFER_BLOCK.search(str(raw or ""))
    if not m:
        return None, ""
    inner = html.unescape(m.group(1))
    code = inner.strip()
    if code.startswith("<?xml") or code.startswith("<msg"):
        if "<img" in code:
            return "引用了一张图片", 图指纹(code)
        if "<emoji" in code:
            return "引用了一个表情包", ""
        return "引用了一条消息", ""
    return clean_text(inner), ""


# ---------- HTTP ----------

def http_json(path, payload=None, method=None, timeout=20):
    url = DSH + path
    data = None
    headers = {"content-type": "application/json"}
    if TOKEN:
        headers["x-bridge-token"] = TOKEN
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        method = method or "POST"
    req = urllib.request.Request(url, data=data, headers=headers, method=method or "GET")
    try:
        # 长轮询会给 wait+10 秒；普通请求仍用 20 秒
        with urllib.request.urlopen(req, timeout=float(timeout or 20)) as r:
            return json.loads(r.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as e:
        return {"ok": False, "说": "HTTP %s" % e.code}
    except Exception as e:
        return {"ok": False, "说": str(e)}


def main():
    global HOST_VERSION, ARGS
    ARGS = parse_args()
    log("========== bridge start ==========")
    log("DSH 地址：", DSH, "｜只收不发：", not SEND_ENABLED)

    log("import wechatauto …（第一次会慢）")
    try:
        from wechatauto import WeChatDB, WeChatGUI
        from wechatauto.db import Listener

        # 拟人节流：默认 natural 档是「120 秒最多 6 次写」，撞上就冷却 60 秒左右。
        # 我这边一次回复要发好几段，很容易撞线 —— 撞线时消息发不出去，
        # 上层会以为失败再重试，重试又撞线，就出现了「卡住」「重复」。
        # 调到 fast 档（120 秒 20 次），保留节奏，但不会把正常聊天卡死。
        try:
            from wechatauto import rhythm as _rhythm

            _rhythm.set_profile('fast')
            _rhythm.configure(burst=30)   # 120 秒内 30 次，别再把正常回复卡住
            _p = _rhythm.profile()
            log("发送节流档位：", _p.name, "（%d 秒内 %d 次）" % (int(_p.window), _p.burst))
        except Exception as _e:
            log("节流档位调整失败（不影响用）：", repr(_e))

        # 2026-11-29：发完等库确认的窗口。8 秒太久（字停在输入框里干等），
        # 3 秒又太短（微信写库常超过 3 秒，日志狂报「发送超时」，其实早就发出去了）。
        # 现在是 2 秒：反正发送那边会先查库再决定要不要补回车（见 send_one 的 试()），
        # 确认窗口只当快速探测用，误报由查库兜底。
        try:
            from wechatauto.param import WxParam

            WxParam.DB_VERIFY_TIMEOUT = 2.0
            log("发送确认窗口：%s 秒（每 %s 秒读一次库）" % (WxParam.DB_VERIFY_TIMEOUT, WxParam.DB_VERIFY_INTERVAL))
        except Exception as _e:
            log("发送确认窗口没调成（用默认 8 秒）：", repr(_e))

        # 2026-11-29：只让 UIA 引擎挑「进程名是 Weixin.exe / WeChat.exe」的窗口。
        # 机器上有个标题带 "WeChat" 的 DSH 窗口（主人和我聊天那个），wechatauto 抓着它
        # 的句柄去激活 accessibility，日志一直刷「PID xxx 未找到 Weixin.dll」，
        # UIA 全线不可用、切会话全失败。这里在类上加一道进程名校验，标题撞车也没事。
        # 2026-11-29：微信 4.2 登录后主窗口标题变成英文 "WeChat"，而 wechatauto 只认
        # 「微信 / Weixin」，于是报「未找到微信主窗口」、UIA 全线不可用（交接文档第 8 条
        # 记过这件事，但 1.3.0.2 覆盖运行时后那条改动就没了）。这里在运行时补上，
        # 写在插件自己的补丁里，重装运行时也不会丢。
        try:
            from wechatauto import uia_driver as _ud

            for _n in ("WeChat",):
                if _n not in getattr(_ud, "MAIN_NAMES", ()):
                    _ud.MAIN_NAMES = tuple(getattr(_ud, "MAIN_NAMES", ())) + (_n,)
                if _n not in getattr(_ud, "MAIN_NAME_HINTS", ()):
                    _ud.MAIN_NAME_HINTS = tuple(getattr(_ud, "MAIN_NAME_HINTS", ())) + (_n,)
            log("UIA 标题兼容：%s" % ("/".join(getattr(_ud, "MAIN_NAMES", ())),))
        except Exception as _e:
            log("UIA 标题兼容没打上：", repr(_e))

        try:
            from wechatauto import uia_driver as _ud

            _cls = getattr(_ud, "WeChatUIA", None)
            if _cls is not None and not getattr(_cls, "_only_weixin_pids", False):
                _orig_hwnds = _cls._wechat_hwnds

                def _only_weixin_hwnds(self, diag=None):
                    try:
                        hs = _orig_hwnds(self, diag) if diag is not None else _orig_hwnds(self)
                    except Exception:
                        hs = []
                    out = []
                    for h in hs:
                        try:
                            import psutil
                            import win32process

                            _, pid = win32process.GetWindowThreadProcessId(h)
                            try:
                                nm = psutil.Process(pid).name().lower()
                            except Exception:
                                nm = ""
                            if nm in ("weixin.exe", "wechat.exe"):
                                out.append(h)
                            else:
                                log("跳过非微信窗口：%s（%s）" % (pid, nm or "?"))
                        except Exception:
                            out.append(h)
                    return out

                _cls._wechat_hwnds = _only_weixin_hwnds
                _cls._only_weixin_pids = True
                log("UIA 只认微信进程（防窗口标题撞车）")
        except Exception as _e:
            log("UIA 进程过滤没打上：", repr(_e))
    except Exception as e:
        log("✗ import wechatauto 失败：", repr(e))
        log("  依赖没装好 —— 回 DSH 设置页点「装依赖」")
        return 2

    if UIA_COMPAT:
        try:
            import uia_compat  # noqa: F401

            log("uia_compat.apply() =", uia_compat.apply())
        except ImportError:
            pass
        except Exception as e:
            log("⚠ uia_compat 出错（继续跑）：", repr(e))

    log("连接微信数据库（只读）…")
    try:
        db = WeChatDB()
    except Exception as e:
        log("✗ 连不上微信数据库：", repr(e))
        log("  检查：微信登录了吗？微信 → 设置 → 文件管理 → 默认保存位置")
        return 2
    me = getattr(db, "wxid", "")
    log("当前账号 wxid：", me)
    try:
        info = db.get_self_info() or {}
        log("昵称：", info.get("nick_name") or info.get("remark") or "?")
    except Exception:
        pass

    name_cache = {}

    def display_name(username):
        if username in name_cache:
            return name_cache[username]
        name = ""
        try:
            if str(username).endswith("@chatroom"):
                name = db.group_id_to_name(username) or ""
            else:
                name = db.get_nickname(username) or ""
        except Exception:
            name = ""
        if name:
            name_cache[username] = name
        return name

    # 防发错群：目标 chat 可能是 wxid / @chatroom / 群名 / 备注，读输入框只会给
    # 显示名，所以把同一会话的其它名字收集起来一起比。缓存 60 秒，改名也能跟上。
    _别名缓存 = {}

    def _会话别名(chat):
        chat = str(chat or "").strip()
        if not chat:
            return []
        now = time.time()
        hit = _别名缓存.get(chat)
        if hit and now - hit[0] < 60:
            return list(hit[1])
        out = []

        def add(x):
            x = str(x or "").strip()
            if x and x != chat and x not in out:
                out.append(x)

        try:
            if chat.endswith("@chatroom"):
                add(db.group_id_to_name(chat))
            elif chat.startswith("wxid_") or chat.startswith("gh_"):
                add(db.get_nickname(chat))
            else:
                u = db.username_by_nickname(chat)
                if u:
                    add(u)
                    if str(u).endswith("@chatroom"):
                        add(db.group_id_to_name(u))
                    else:
                        add(db.get_nickname(u))
            gid = db.group_name_to_id(chat)
            if gid:
                add(gid)
                add(db.group_id_to_name(gid))
        except Exception:
            pass
        _别名缓存[chat] = (now, list(out))
        return out

    # ---------- 群回复频率 ----------

    chat_hits = {}      # 群名 -> [时间戳]

    def 频率允许(chat):
        gap = CFG.get("群回复间隔秒") or 0
        per_hour = CFG.get("群每小时上限") or 0
        if not gap and not per_hour:
            return True
        now = time.time()
        hits = [t for t in chat_hits.get(chat, []) if now - t < 3600]
        if gap and hits and now - hits[-1] < gap:
            log("群频率：%s 刚回过，%.0f 秒内不再接" % (chat, gap))
            return False
        if per_hour and len(hits) >= per_hour:
            log("群频率：%s 这一小时已经接了 %d 次，够了" % (chat, len(hits)))
            return False
        hits.append(now)
        chat_hits[chat] = hits
        return True

    # ---------- 屏蔽 / 主人 / 日记 / 群上下文 ----------

    def is_blocked(chat, nickname, cid=""):
        # 屏蔽名单三种写法都认：显示名（群名/昵称）、群里的 wxid、会话 id。
        # 只认显示名的话，一改备注就漏，所以底层那个码永远多认一份。
        for b in CFG["屏蔽"]:
            if b and (b == chat or b == nickname or (cid and b == cid)):
                return True
        return False

    def _会话存在(chat):
        """目标会话到底存不存在 —— 不存在就别去搜索框里反复搜（会让屏幕刷满搜索结果）。

        2026-11-29：11-28 那次「打转测试群」就是对着一个不存在的会话名狂搜。
        认：群 id（@chatroom）、wxid_/gh_/filehelper 这类码、配置里绑定过的聊天名，
        以及按昵称能查到的（群和人都认）。
        查库出错时按「存在」处理 —— 宁可多发一次，也别把真会话的消息丢掉。
        """
        s = str(chat or "").strip()
        if not s:
            return False
        if s.endswith("@chatroom") or s.startswith("wxid_") or s.startswith("gh_"):
            return True
        if s in ("filehelper", "filetransfer", "文件传输助手"):
            return True
        # 绑定过的聊天名永远放行：微信里改名、通讯录查询抽风都不该把这条消息吞掉。
        # 就算名字真的没了，也就是发送时搜一次搜不到、日志报失败，不会被这里静默丢掉。
        if s in (CFG.get("绑定名") or []):
            return True
        try:
            return bool(db.username_by_nickname(s))
        except Exception:
            return True

    def is_master(sender_id, nickname):
        # 认人看微信里显示的名字（昵称/备注），wxid 也认一份当补充 —— 规矩就这样。
        for m in CFG["主人"]:
            if m and (m == sender_id or (nickname and m == nickname)):
                return True
        return False

    # ---------- 群名片 → 个人昵称（只用来翻正文里的 @ 名字，署名不动） ----------
    # 2026-11-29：群里 @ 用群名片（@群名片乙），署名用备注（群友乙），同一个人两个名字。
    # 微信的 chat_room.ext_buffer 只是缓存（会自己重写、经常缺人），所以学到就存到
    # ~/.dsh/wechat-bridge-roomnames.json：按 wxid 存，改名就是覆盖同一个 wxid 的「群名片」。
    # 刷新节奏（主人 20:50 定的）：按需最多 5 分钟一次；后台兜底 30 分钟一次；7 天没见到才删。
    名片文件 = os.path.join(os.path.expanduser("~"), ".dsh", "wechat-bridge-roomnames.json")
    _名片表 = {}
    _名片刷过 = {}
    _名片待改 = {}
    _名片见过群 = set()
    名片按需闸 = 300.0
    名片兜底秒 = 1800.0

    def _读名片表():
        nonlocal _名片表
        try:
            if os.path.exists(名片文件):
                with open(名片文件, "r", encoding="utf-8") as f:
                    data = json.load(f) or {}
                if isinstance(data, dict):
                    _名片表 = {str(k): dict(v) for k, v in data.items() if isinstance(v, dict)}
        except Exception as e:
            log("名片表读失败（当空的用）：%r" % (e,))
            _名片表 = {}

    def _存名片表():
        try:
            os.makedirs(os.path.dirname(名片文件), exist_ok=True)
            tmp = 名片文件 + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(_名片表, f, ensure_ascii=False, indent=1)
            os.replace(tmp, 名片文件)
        except Exception as e:
            log("名片表存失败：%r" % (e,))

    def _刷名片(chat):
        """读一次微信缓存，并进持久表（按 wxid 合并、改名覆盖、过期删）。"""
        chat = str(chat or "")
        if not chat.endswith("@chatroom"):
            return
        pairs = []
        try:
            buf = None
            try:
                conn = db._contact_conn()
                try:
                    row = conn.execute(
                        "SELECT ext_buffer FROM chat_room WHERE username=? LIMIT 1", (chat,)).fetchone()
                    if row:
                        buf = row["ext_buffer"]
                finally:
                    conn.close()
            except Exception:
                buf = None
            pairs = parse_room_ext(buf) if buf else []
            个人 = {}
            for wxid, _ in pairs:
                if wxid and wxid not in 个人:
                    个人[wxid] = db.get_nickname(wxid) or wxid
            now = time.time()
            老 = _名片表.get(chat) or {}
            新 = merge_room_names(老, pairs, 个人, now)
            新 = prune_room_names(新, now)
            新, 待 = resolve_takeover(新, pairs, _名片待改.get(chat) or {}, now)
            if 待:
                _名片待改[chat] = 待
            else:
                _名片待改.pop(chat, None)
            if pairs or 新 != 老:
                _名片表[chat] = 新
                _存名片表()
            _名片见过群.add(chat)
            log("名片刷新：%s 学到 %d 人（缓存 %d 条）" % (chat, len(新), len(pairs)))
        except Exception as e:
            log("名片刷新出错（不影响发消息）：%r" % (e,))
        finally:
            _名片刷过[chat] = time.time()

    def 群名片映射(chat):
        """{群名片: 个人昵称} —— 只查持久表，不碰微信库。"""
        chat = str(chat or "")
        if not chat.endswith("@chatroom"):
            return {}
        return name_map_from_table(_名片表.get(chat) or {})

    def 名片按需(chat, 正文):
        """正文里出现了表里没有的 @ 名字 → 去刷一次（5 分钟内最多一次）。"""
        chat = str(chat or "")
        if not chat.endswith("@chatroom"):
            return
        try:
            mp = 群名片映射(chat)
            缺 = [n for n in at_names(正文) if n not in mp]
            if not 缺:
                return
            if time.time() - (_名片刷过.get(chat) or 0) < 名片按需闸:
                return
            _刷名片(chat)
        except Exception as e:
            log("名片按需刷新出错（不影响发消息）：%r" % (e,))

    _读名片表()

    def _名片线程():
        # 兜底：每 30 分钟刷一遍见过的群，专门抓改名
        while True:
            time.sleep(名片兜底秒)
            try:
                for chat in list(_名片见过群):
                    _刷名片(chat)
            except Exception:
                log("名片兜底线程出错：", traceback.format_exc(limit=2))


    def is_blacklisted(chat, nickname, sender_id=""):
        """黑名单（人 + 群）：这个人在这个群说的话不进上下文、不叫醒。

        与「屏蔽」的区别：屏蔽是整个会话不读不记；黑名单只挡这个人的话，
        而且日记照写（纯留档，0 token）。调用方只对群调用；私聊要静音用屏蔽。
        """
        tbl = CFG.get("黑名单") or {}
        if not tbl:
            return False
        名单 = tbl.get(_归一(chat))
        if not 名单:
            return False
        for x in (_归一(nickname), _归一(sender_id)):
            if x and x in 名单:
                return True
        return False

    def diary_path(chat):
        base = CFG["日记目录"] or os.path.join(os.path.expanduser("~"), ".dsh", "wechat-diary")
        day = time.strftime("%Y-%m-%d")
        safe = re.sub(r'[\\/:*?"<>|\s]+', "_", chat).strip("_")[:60] or "群"
        return os.path.join(base, day, safe + ".md")

    def diary_append(chat, ts, who, content):
        p = diary_path(chat)
        try:
            os.makedirs(os.path.dirname(p), exist_ok=True)
            new = not os.path.exists(p)
            with open(p, "a", encoding="utf-8") as f:
                if new:
                    f.write("# %s · %s\n\n" % (chat, time.strftime("%Y-%m-%d")))
                t = time.strftime("%H:%M", time.localtime(ts or time.time()))
                f.write("- %s %s：%s\n" % (t, who or "某人", content))
        except Exception as e:
            log("写日记失败：", repr(e))

    def group_context(username, chat, limit):
        """那群最近在聊什么 —— 拼成一段给模型看。"""
        if limit <= 0:
            return ""
        try:
            rows = db.get_messages(username, limit=limit + 2)
        except Exception as e:
            log("取群上下文失败：", repr(e))
            return ""
        if not rows:
            return ""
        try:
            rows = sorted(rows, key=lambda m: float(m.get("create_time") or 0))
        except Exception:
            pass
        rows = rows[:-1][-limit:]      # 最后一条就是当前这句，去掉
        lines = []
        for m in rows:
            if (m.get("type") or "") != "文本":
                continue
            txt = clean_text(m.get("content") or "")
            if not txt or txt.startswith("<"):
                continue
            ts = float(m.get("create_time") or 0)
            t = time.strftime("%H:%M", time.localtime(ts)) if ts else "??:??"
            sid = m.get("sender_username") or ""
            名 = display_name(sid) or "某人"
            # 2026-11-29：黑名单的人不进上下文 —— 主人触发时也不能把他们的话带进来
            if is_blacklisted(chat, 名, sid):
                continue
            if str(chat).endswith("@chatroom"):
                名片按需(chat, txt)
                txt = translate_at_names(txt, 群名片映射(chat))
            lines.append("[%s] %s：%s" % (t, 名, txt))
        if not lines:
            return ""
        return "（「%s」刚才在聊：\n%s\n）\n" % (chat, "\n".join(lines))

    # ---------- 表情包：正文里的 [表情: 描述] 变成真图片 ----------

    # 和前端配图器（dsh-meme client.js 的 matchDesc）同一套规则，不然同一条回复
    # 在 Web 里配到的图，和微信里发出去的会是两张。
    _RE_MEME = re

    def _fold_caption(s):
        s = str(s or "").strip()
        s = _RE_MEME.sub(r'[\u201c\u201d\u2018\u2019\u300c\u300d\u300e\u300f\u00ab\u00bb]', '"', s)
        return _RE_MEME.sub(r"\s+", " ", s)

    def _loose_caption(s):
        return _RE_MEME.sub(r'["\'\s]', "", _fold_caption(s))

    _TOKEN_SPLIT = _RE_MEME.compile(r'[\s,.!?;:\u3001\uff0c\u3002\uff01\uff1f\uff1b\uff1a"\u201c\u201d\'\u2018\u2019()\uff08\uff09\\[\\]\u3010\u3011\u300a\u300b\u2026\u00b7\uff5e~\\-]+')

    def _split_desc_tokens(s):
        parts = _TOKEN_SPLIT.split(_fold_caption(s))
        toks = [_RE_MEME.sub(r'["\']', "", p) for p in parts]
        toks = [t for t in toks if len(t) >= 2]
        toks.sort(key=len, reverse=True)
        return toks

    MEME = {"captions": {}, "keywords": {}, "rows": []}

    def load_memes():
        import glob
        import sqlite3

        dbs = []
        try:
            base = os.path.join(os.path.expanduser("~"), ".dsh", "profiles")
            dbs += glob.glob(os.path.join(base, "*", "node_modules", "dsh-meme", "memes", "*", "index.db"))
        except Exception:
            pass
        def 加键(表, key, path):
            raw = str(key or "").strip()
            if not raw:
                return
            for form in {raw, _fold_caption(raw), _loose_caption(raw)}:
                if form and form not in 表:
                    表[form] = path

        for dbp in dbs:
            pack = os.path.dirname(dbp)
            try:
                con = sqlite3.connect(dbp)
                for path, cap, kw, fn in con.execute("select path, caption, keywords, file_name from memes"):
                    absp = os.path.join(pack, str(path).replace("/", os.sep))
                    if not os.path.exists(absp):
                        continue
                    cap = str(cap or "").strip()
                    kw = str(kw or "")
                    fn = str(fn or "")
                    加键(MEME["captions"], cap, absp)
                    加键(MEME["captions"], fn, absp)
                    加键(MEME["captions"], cap[:80], absp)
                    加键(MEME["captions"], cap[:100], absp)
                    加键(MEME["keywords"], kw, absp)
                    for w in kw.split():
                        加键(MEME["keywords"], w, absp)
                    hay = []
                    parts = []
                    for s in (cap, kw, fn):
                        f = _fold_caption(s)
                        if not f:
                            continue
                        l = _loose_caption(s)
                        hay.append(f)
                        if l and l != f:
                            hay.append(l)
                        parts.append(s)
                    MEME["rows"].append({"hay": hay, "tokens": _split_desc_tokens(" ".join(parts)), "path": absp})
                con.close()
            except Exception as e:
                log("读表情库失败：", repr(e))
        if MEME["rows"]:
            log("表情库：%d 张（%s）" % (len(MEME["rows"]), "、".join(os.path.basename(os.path.dirname(d)) for d in dbs)))

    def find_meme(desc):
        """和前端 matchDesc 同一套优先级：caption 精确 > keyword 精确 > 分词最长命中。"""
        raw = str(desc or "").strip()
        if not raw:
            return ""
        forms = [raw, _fold_caption(raw), _loose_caption(raw)]
        for 表 in (MEME["captions"], MEME["keywords"]):
            for form in forms:
                hit = 表.get(form)
                if hit:
                    return hit
        needles = []
        for t in _split_desc_tokens(raw):
            l = _loose_caption(t)
            if l:
                needles.append(l)
        best, best_len, best_cnt = "", 0, 0
        for row in MEME["rows"]:
            longest = 0
            count = 0
            for needle in needles:
                length = len(needle) if any(needle in h for h in row["hay"]) else 0
                for tok in row["tokens"]:
                    t = _loose_caption(tok)
                    if t and (needle in t or t in needle):
                        length = max(length, min(len(needle), len(t)))
                if length:
                    longest = max(longest, length)
                    count += 1
            if longest > best_len or (longest == best_len and count > best_cnt):
                best, best_len, best_cnt = row["path"], longest, count
        return best

    # ---------- 发：从 DSH 取队列，用 UIA 发出去 ----------

    gui_box = {"gui": None}
    send_lock = threading.Lock()
    # 2026-11-30 第二波：发送 / 拦截 / UIA / 子窗 / 清理统一进健康快照
    health = HealthTracker()
    # 刚发出去的消息：同一个微信号，自己发的都会进库 ——
    # 靠这个列表把「我们发的」跟「主人自己在手机上打的」区分开，不然会自问自答。
    recently_sent = []
    # 上一次往外发的时间。文件传输助手发完立刻会被读回来，几秒内一律不看（防回环的兜底）
    STATE = {"last_send": 0.0}

    def 静音窗口操作(gui):
        """把 gui 上「会主动把微信拉到前台」的方法换成空操作。

        wechatauto 发送前习惯先 ensure_visible()（最小化遮挡窗口 + 置顶 +
        ShowWindow(SW_RESTORE)），这是窗口在后台发送时自己冒头的最大来源。
        UIA 写控件不需要窗口在前台，所以这里直接让它「当作已经可见」。
        图片发送走的是另一条显式前台路径（_ensure_wechat_ready(前台=True)），
        不受这里影响。
        """
        try:
            if getattr(gui, "_quiet_gui", False):
                return
            gui.ensure_visible = lambda *a, **k: True
            gui.bring_to_front = lambda *a, **k: True
            gui._minimize_blockers = lambda *a, **k: 0
            gui._quiet_gui = True
        except Exception as e:
            log("静音窗口操作失败（不影响发送）：", repr(e))

    def _微信主窗():
        # 统一走 wx_window：认「微信 / Weixin / WeChat」+ mmui::MainWindow，
        # 并用微信进程 PID 集合排除标题撞车的别的窗口。
        return find_main_window(log)

    def _固定窗口(强制=False):
        return fix_window(CFG, log, 强制)

    def get_gui():
        if gui_box["gui"] is None:
            _固定窗口(强制=True)
            gui_box["gui"] = WeChatGUI()
            # 静音 wechatauto 的 ensure_visible / bring_to_front / _minimize_blockers：
            # 防止发送时它偷偷最小化遮挡窗口、硬抢前台。图片/切会话的显式前台路径
            # 由本文件自己控制，不受这三个空操作影响。
            静音窗口操作(gui_box["gui"])
            log("WeChatGUI 已就绪（窗口操作已静音）")
        return gui_box["gui"]

    def _强设前台(hwnd):
        return strong_foreground(hwnd, log)

    def _取消置顶():
        h = STATE.pop("wx_hwnd", None)
        if not h:
            return
        try:
            import win32con
            import win32gui as wg

            wg.SetWindowPos(h, win32con.HWND_NOTOPMOST, 0, 0, 0, 0,
                            win32con.SWP_NOMOVE | win32con.SWP_NOSIZE)
        except Exception:
            pass

    # ---------- 后台发送（学 whale-girl）：不抢前台、发完还原 ----------
    # 起因：wechatauto 的 WeChatUIA.ensure_window() 每次发送都会调 _activate() →
    #       把微信恢复并顶到最前面。实测微信最小化/被遮挡时其实照样能发，这步纯属
    #       多余，代价是主人用电脑时会被反复打断。这里学 whale-girl 的做法：
    #       文字走后台（UIA 直接写控件，不需要焦点），失败才抢前台重试；
    #       发完把窗口状态照原样还回去。

    def _微信窗口():
        return find_main_window(log)

    def _微信在前台():
        return wechat_is_foreground(log)

    def _快照窗口():
        return snapshot_window(log)

    def _还原窗口(snap):
        return restore_window(snap, CFG, log)

    def _守护最小化(hwnd):
        return watch_minimized(hwnd, log)

    # UIA 起不来时的熔断。
    # wechatauto 的 UIA 一失败就退化成「按固定坐标盲点」：每秒两三次扫屏、枚举窗口、
    # 顺手最小化挡着的窗口 —— 主人看到的就是电脑卡成幻灯片，桌面还自己动。
    # 所以连着起不来几次就先停手，别让它一直空转。
    uia_坏 = {"连败": 0, "到": 0.0}

    def _记UIA失败(原因=""):
        uia_坏["连败"] += 1
        try:
            health.set_uia_state(False)
        except Exception:
            pass
        文本 = str(原因)
        缺 = ""
        if "No module named 'numpy'" in 文本 or "No module named \"numpy\"" in 文本:
            缺 = "（缺 numpy —— 设置 → 通到微信，点一次「装依赖」，装完重启桥接）"
        elif "No module named" in 文本:
            缺 = "（缺 Python 包 —— 设置 → 通到微信，点一次「装依赖」）"
        if uia_坏["连败"] >= 3 and time.time() >= uia_坏["到"]:
            uia_坏["到"] = time.time() + 300
            log(
                "UIA 连着 %d 次起不来，先停 5 分钟不再碰微信窗口（省得它盲点坐标乱点）%s"
                % (uia_坏["连败"], 缺)
            )

    def _uia熔断中():
        return time.time() < uia_坏["到"]

    def _取idle_ms():
        return get_idle_ms()

    def _打字保护阈值():
        """非快通道路径的停手阈值，默认 4000ms（选词/思考停顿不再误判）。"""
        try:
            return max(0, int(CFG.get("打字保护毫秒", 4000)))
        except Exception:
            return 4000

    def _快通道打字阈值():
        """纯后台快通道门禁阈值，默认 4000ms。"""
        try:
            return max(0, int(CFG.get("快通道打字保护毫秒", _打字保护阈值())))
        except Exception:
            return 4000

    def _快通道非微信打字阈值():
        """前台不是微信时只防连续猛打字的短间隙，默认 1500ms。"""
        try:
            return max(0, int(CFG.get("快通道非微信打字毫秒", 1500)))
        except Exception:
            return 1500

    def _ime状态():
        try:
            active, why = detect_ime_active(log)
            return bool(active), str(why or "")
        except Exception as e:
            log("IME 检测异常（按未激活放行）：", repr(e))
            return False, ""

    def _前台窗口():
        try:
            import ctypes

            return int(ctypes.windll.user32.GetForegroundWindow() or 0)
        except Exception:
            return 0

    def _发送遥测(阶段, fg_before=0):
        """发送前后记录 fg / ime / idle；前台被快通道切到微信时明确告警。"""
        try:
            fg_now = _前台窗口()
            ime_now, ime_why = _ime状态()
            log("🔍 %s：fg=%s ime=%s idle=%sms%s" % (
                阶段, fg_now, ime_now, _取idle_ms(),
                ("（%s）" % ime_why) if ime_why else ""))
            if fg_before and fg_now != fg_before and window_belongs_to_wechat(fg_now):
                log("⚠ 纯后台快通道触发了前台变化：fg_before=%s → fg_after=%s（微信窗口）" % (
                    fg_before, fg_now))
            return fg_now
        except Exception:
            return 0

    def _等用户停手(threshold_ms=None, max_wait_sec=30.0):
        return wait_for_user_idle_strict(
            CFG, log,
            threshold_ms=_打字保护阈值() if threshold_ms is None else threshold_ms,
            max_wait_sec=max_wait_sec,
            ime_fn=detect_ime_active,
        )

    def _取引擎():
        """每次发送都问一次最新的 UIA 引擎。

        微信跑久了会把 accessibility gate 那个字节归零，缓存的引擎会「假死」：
        还能收消息，但一条也发不出去，只能重启桥接 —— 每次重取能避开这个坑。

        注意：这里**不打 quiet 补丁**（不静音 _activate / _force_foreground）。后台静默那条路
        会让窗口没真正激活、后面的点击和粘贴落空，切会话时直接把发送卡死。
        只挂 install_cursor_guard_click：绝不碰会死锁的 Invoke/Select，
        退回原生点击时点前记光标、点后毫秒级归位。
        """
        if _uia熔断中():
            return None
        try:
            gui = get_gui()
            u = gui._get_uia()
            if u is None:
                _记UIA失败("引擎给回 None")
                return None
            if not getattr(u, "_only_weixin_pids", False):
                restrict_to_wechat_processes(u, log)
            if not getattr(u, "_quiet_click", False):
                install_cursor_guard_click(u, log)
            uia_坏["连败"] = 0
            uia_坏["到"] = 0.0
            try:
                health.set_uia_state(True)
            except Exception:
                pass
            return u
        except Exception as e:
            log("取 UIA 引擎失败：", repr(e))
            _记UIA失败(e)
            return None

    def _recover_uia(原因=""):
        """强制重新热激活 UIA（refresh=True），成功返回 True。"""
        if _uia熔断中():
            return False
        try:
            gui = get_gui()
            u = gui._get_uia(refresh=True)
            if u is not None:
                uia_坏["连败"] = 0
                uia_坏["到"] = 0.0
                try:
                    health.set_uia_state(True)
                except Exception:
                    pass
                log("UIA 已重新热激活" + (("（" + 原因 + "）") if 原因 else ""))
                return True
            _记UIA失败("热激活给回 None")
        except Exception as e:
            log("UIA 重新热激活异常：", repr(e))
            _记UIA失败(e)
        return False

    def _press_enter(次=2, ctrl=False):
        """底层按键补回车。

        UIA 的 SendKeys 有时根本不触发发送（字符进了框、回车没生效），
        这里用 keybd_event 硬按几次；ctrl=True 兼容微信里「Ctrl+Enter 发送」的设置。
        """
        try:
            import win32api
            import win32con

            for _ in range(次):
                if ctrl:
                    win32api.keybd_event(0x11, 0, 0, 0)
                win32api.keybd_event(0x0D, 0, 0, 0)
                win32api.keybd_event(0x0D, 0, win32con.KEYEVENTF_KEYUP, 0)
                if ctrl:
                    win32api.keybd_event(0x11, 0, win32con.KEYEVENTF_KEYUP, 0)
                time.sleep(0.12)
            return True
        except Exception as e:
            log("补回车失败：", repr(e))
            return False

    def _keyboard_send(文字, chat):
        """完全不依赖 UIA 的发送通道：Ctrl+F 搜会话 → 粘贴 → 回车 → 查库确认。

        UIA 假死时的第二条命。代价是要抢一下前台（键盘输入必须有焦点），
        所以只在 UIA 真的发不出去时用。
        """
        if not 文字:
            return False
        try:
            import win32con
            import win32gui

            h = _微信窗口()
            if not h:
                return False
            win32gui.ShowWindow(h, 9)
            _强设前台(h)
            time.sleep(0.5)
            import win32api

            def _粘贴(s):
                import win32clipboard

                win32clipboard.OpenClipboard()
                try:
                    win32clipboard.EmptyClipboard()
                    win32clipboard.SetClipboardData(win32con.CF_UNICODETEXT, s)
                finally:
                    win32clipboard.CloseClipboard()
                time.sleep(0.1)
                win32api.keybd_event(0x11, 0, 0, 0)      # Ctrl
                win32api.keybd_event(0x56, 0, 0, 0)      # V
                win32api.keybd_event(0x56, 0, win32con.KEYEVENTF_KEYUP, 0)
                win32api.keybd_event(0x11, 0, win32con.KEYEVENTF_KEYUP, 0)
                time.sleep(0.4)

            # Ctrl+F 打开搜索 → 输会话名 → 回车进会话
            win32api.keybd_event(0x11, 0, 0, 0)
            win32api.keybd_event(0x46, 0, 0, 0)
            win32api.keybd_event(0x46, 0, win32con.KEYEVENTF_KEYUP, 0)
            win32api.keybd_event(0x11, 0, win32con.KEYEVENTF_KEYUP, 0)
            time.sleep(0.6)
            _粘贴(chat)
            _press_enter(1)
            time.sleep(0.8)
            _粘贴(文字)
            _press_enter(2)
            _press_enter(2, ctrl=True)
            time.sleep(1.2)
            if _already_sent(文字, chat, within=40):
                return True
            _press_enter(2)
            time.sleep(1.2)
            return _already_sent(文字, chat, within=40)
        except Exception as e:
            log("键盘通道失败：", repr(e))
            return False

    def _ensure_wechat_ready(重试=2, 前台=False):
        """确认微信窗口能操作。

        默认只确认窗口在、不抢前台（文字用 UIA 直接写控件，不需要焦点）；
        需要粘贴图片、或文字发送失败重试时才传 前台=True 把窗口顶上来。
        """
        h = _微信窗口()
        if h:
            try:
                import win32gui

                if not win32gui.IsWindowVisible(h):
                    win32gui.ShowWindow(h, 4)      # SW_SHOWNOACTIVATE
                    log("窗口被藏着，先显示出来")
                    # 微信 4.x 的 UIA 树重建要时间，别在这里 1ms 内连取三次引擎
                    time.sleep(0.8)
            except Exception:
                pass
        if not 前台:
            return h is not None
        for 第 in range(重试 + 1):
            try:
                import win32gui

                h = _微信主窗()
                if h:
                    win32gui.ShowWindow(h, 9)          # SW_RESTORE
                    # 恢复显示会按系统记的「正常位置」把窗口打回旧尺寸（600×541 的窄窗口），
                    # 窄窗口的会话列表/搜索框不在 UIA 树里，切会话必失败 —— 摆回来
                    _固定窗口(强制=True)
                    if not _强设前台(h):
                        # 退路：先最小化再恢复，有时也能把焦点拿回来
                        try:
                            win32gui.ShowWindow(h, 6)
                            time.sleep(0.12)
                            win32gui.ShowWindow(h, 9)
                            time.sleep(0.15)
                            win32gui.SetForegroundWindow(h)
                        except Exception:
                            pass
                    # 发送期间把微信置顶：DSH 窗口（我自己）一刷新就会盖上来，
                    # 这是「字卡在输入框」最主要的来源
                    try:
                        import win32con

                        win32gui.SetWindowPos(h, win32con.HWND_TOPMOST, 0, 0, 0, 0,
                                              win32con.SWP_NOMOVE | win32con.SWP_NOSIZE)
                        STATE["wx_hwnd"] = h
                    except Exception:
                        pass
                    time.sleep(0.4)
                    return True
            except Exception as e:
                log("微信窗口准备失败：", repr(e))
            time.sleep(0.4)
        return False

    def 拆条(text: str, 上限: int = 0):
        """把一段话拆成几条短消息：先按换行分段，长段再按句子拆。

        上限取配置「拆条上限」；0 = 不拆，一段话整条发出去（2026-11-28 加）。
        """
        上限 = int(上限 or 0) or int(CFG.get("拆条上限", 26) or 0)
        if 上限 <= 0:
            整 = str(text or "").strip()
            return [整] if 整 else []
        out = []
        for 段 in re.split(r"\n+", str(text or "")):
            段 = 段.strip()
            if not 段:
                continue
            if len(段) <= 上限:
                out.append(段)
                continue
            句们 = re.split(r"(?<=[。！？!?…])", 段)
            cur = ""
            for 句 in 句们:
                if not 句:
                    continue
                if len(cur) + len(句) <= 上限:
                    cur += 句
                else:
                    if cur.strip():
                        out.append(cur.strip())
                    cur = 句
            if cur.strip():
                out.append(cur.strip())
        return out or [str(text or "").strip()]


    def _chat_username(chat):
        """聊天名 → 数据库里的 username。群必须走 group_name_to_id（nickname 查不到群）。"""
        try:
            g = db.group_name_to_id(chat)
            if g:
                return g
        except Exception:
            pass
        try:
            return db.username_by_nickname(chat) or chat
        except Exception:
            return chat


    def _already_sent(text, chat, within=60):
        """库里最近已经有这句话 → 其实发出去了，别再点一次（点了就是重复消息）。"""
        try:
            u = _chat_username(chat)
            rows = db.get_messages(u, limit=12)
            now = time.time()
            for m in rows or []:
                ts = float(m.get("create_time") or 0)
                if not ts or abs(now - ts) > within:
                    continue
                c = clean_text(m.get("content") or "")
                if c and (c == text or text in c or c in text):
                    return True
        except Exception:
            pass
        return False

    # 进程内「这句我已经发出去过」的记录。数据库查询有 25/120 秒的时间窗，
    # 兜底通道晚几秒醒来、或者拆条后隔了几十秒再补发，窗口一过就会重复发一遍
    # （就是「老是发两次一模一样」）。这里用不过期的内存记录兜住。
    _发过的段 = {}

    def _记发过(text):
        try:
            k = clean_text(text)
            if k:
                _发过的段[k] = time.time()
        except Exception:
            pass

    def _段已发过(text, within=3600):
        try:
            k = clean_text(text)
            t = _发过的段.get(k)
            return bool(t) and (time.time() - t) <= within
        except Exception:
            return False


    def _localize_image(p):
        """正文 markdown 里的本机 HTTP 图（表情包服务等）先落成本地文件，再交给微信发。"""
        if not re.match(r"^https?://", p, re.I):
            return p if os.path.exists(p) else None
        from urllib.parse import urlparse

        u = urlparse(p)
        if (u.hostname or "").lower() not in ("127.0.0.1", "localhost", "::1"):
            log("⚠ 不是本机的图，跳过：", p)
            return None
        ext = os.path.splitext(u.path)[1].lower()
        if ext not in (".gif", ".png", ".jpg", ".jpeg", ".webp"):
            ext = ".png"
        tmp = None
        try:
            fd, tmp = tempfile.mkstemp(suffix=ext, prefix="wxbridge_")
            os.close(fd)
            with urllib.request.urlopen(p, timeout=15) as r, open(tmp, "wb") as f:
                shutil.copyfileobj(r, f)
            return tmp
        except Exception as e:
            log("⚠ 图下载失败：", p, repr(e))
            try:
                if tmp:
                    os.unlink(tmp)
            except Exception:
                pass
            return None

    def _put_image_dib(path):
        return put_image_dib(path, log)

    def _send_image_dib(gui, path, chat):
        """发图：把图转成 CF_DIB 位图放剪贴板 → Ctrl+V → 回车。

        微信 4.x 不吃 wechatauto 的 CF_HDROP 路线（粘贴后草稿是空的，
        回车等于发了个寂寞，数据库里也不会有图片消息），但认 CF_DIB。
        GIF 只发第一帧（微信粘贴位图本来也不会动）。
        """
        if not _put_image_dib(path):
            return False

        box = None
        for 第 in range(3):
            if 第 > 0:
                # 外层刚发完文字、窗口多半是好的；只有真探测不到时才重新摆窗口
                _ime_active, _ime_why = detect_ime_active(log)
                if _ime_active:
                    log("⏸ 发图重试前输入法仍活跃（%s），放弃抢前台" % (_ime_why or "IME"))
                    return False
                try:
                    _ensure_wechat_ready(前台=True)
                except Exception:
                    pass
            try:
                box = gui.get_input_box()
            except Exception as e:
                log("⚠ 探测输入框异常：", repr(e))
                box = None
            if box:
                break
            log("⚠ 发图探测不到输入框，第 %d 次重试" % (第 + 1))
            time.sleep(0.5)
        if not box:
            log("⚠ 发图时找不到输入框")
            return False
        try:
            gui.focus_input(box)
        except Exception as e:
            log("⚠ 聚焦输入框失败：", repr(e))
            return False
        time.sleep(0.2)
        gui._input.key(0x56, ctrl=True)   # VK_V
        time.sleep(0.8)
        gui._input.key(0x0D)              # VK_RETURN
        time.sleep(0.7)
        return True

    def _last_image_ts(chat):
        """聊天里最新一张图片消息的时间戳；没有就是 0。用来判断“刚才那张到底发出去没有”。"""
        try:
            u = _chat_username(chat)
            for m in db.get_messages(u, limit=8) or []:
                if m.get("type") == "图片":
                    return float(m.get("create_time") or 0)
        except Exception:
            pass
        return 0.0

    def _image_sent_recently(chat, since):
        """发完去库里确认一下：真出现图片消息才算发成了。"""
        try:
            u = _chat_username(chat)
            for m in db.get_messages(u, limit=4) or []:
                if m.get("type") == "图片" and float(m.get("create_time") or 0) >= since - 2:
                    return True
        except Exception:
            pass
        return False

    def _近期新图数(chat, since):
        """基线之后库里新增了几张图（独立子窗失败回退时防重发）。"""
        try:
            u = _chat_username(chat)
            n = 0
            for m in db.get_messages(u, limit=12) or []:
                if (m.get("type") == "图片"
                        and float(m.get("create_time") or 0) > float(since) + 0.5):
                    n += 1
            return n
        except Exception:
            return 0

    def _有新图(chat, since):
        """基线之后是否真出现了新图片（不能用 _image_sent_recently，它容差 2 秒会误判旧图）。"""
        return _近期新图数(chat, since) > 0

    # ---------- 独立聊天子窗（mmui::ChatSingleWindow）直发 ----------
    # 2026-11-30：微信 4.x 的私聊/群聊可以拆成独立窗。独立窗自带 chat_input_field，
    # 不用回主窗搜索、切会话，也就少掉了最大一块「抢前台 + 点搜索框 + 鼠标乱飞」。
    # 全部操作只碰 UIA 和剪贴板；窗口用 SW_SHOWNOACTIVATE 就绪，绝不 SetForegroundWindow。

    def _枚举微信独立子窗():
        windows = enum_popout_windows(log)
        try:
            health.set_popouts(popout_display_names(windows))
        except Exception:
            pass
        return windows

    def _等文字落库(text, chat, 秒=5.0):
        """发完在库里等这句话出现（独立子窗发送的确认）。"""
        deadline = time.time() + max(0.0, float(秒))
        while True:
            try:
                if _already_sent(text, chat, within=60) or _段已发过(text):
                    return True
            except Exception:
                pass
            if time.time() >= deadline:
                return False
            time.sleep(0.4)

    def _独立子窗发送(win_info, text, images, chat, chat_id, allow_focus_fallback=True):
        """给 wx_window.send_via_popout_window 注入本程序的查库/剪贴板回调。"""
        def _已发(seg, within=60):
            return _already_sent(seg, chat, within=within)

        def _等落库(seg, timeout):
            return _等文字落库(seg, chat, timeout)

        def _图时():
            return _last_image_ts(chat)

        def _新图(since):
            return _有新图(chat, since)

        def _文字已发(seg):
            recently_sent.append((clean_text(seg), time.time()))
            _记发过(seg)
            STATE["last_send"] = time.time()
            if len(recently_sent) > 100:
                del recently_sent[:-100]

        def _图已发(_path):
            STATE["last_send"] = time.time()

        return send_via_popout_window(
            win_info, text, images, chat, chat_id,
            log=log, cfg=CFG, aliases=_会话别名(chat),
            split_text=拆条, wait_text_landed=_等落库,
            already_sent=_已发, segment_sent=_段已发过, mark_sent=_记发过,
            on_text_sent=_文字已发, on_image_sent=_图已发,
            localize_image=_localize_image, prepare_image=_prepare_image_for_paste,
            last_image_ts=_图时, has_new_image=_新图,
            clipboard_guard=_clipboard_text_guard,
            set_clipboard=_设置剪贴板文本,
            put_image_dib_fn=_put_image_dib,
            allow_focus_fallback=allow_focus_fallback,
        )

    def _uia_保活线程():
        """每 60 秒轻量探一次 UIA 是否假死；平时静默，不碰鼠标、不抢前台。"""
        time.sleep(15)
        while True:
            try:
                if CFG.get("副屏常驻", True) and not _uia熔断中():
                    h = _微信窗口()
                    可见 = False
                    if h:
                        try:
                            import win32gui

                            可见 = bool(win32gui.IsWindowVisible(h))
                        except Exception:
                            可见 = False
                    if 可见 and _取idle_ms() >= 1500:
                        if send_lock.acquire(blocking=False):
                            try:
                                gui = gui_box.get("gui")
                                if gui is not None:
                                    # 只读缓存引擎，不在保活线程里新建/激活窗口
                                    u = getattr(gui, "_uia", None)
                                    if u is None:
                                        _recover_uia("保活")
                                    else:
                                        win = None
                                        try:
                                            win = u._find_main()
                                        except Exception:
                                            win = None
                                        if win is None:
                                            _recover_uia("保活")
                            finally:
                                send_lock.release()
            except Exception as e:
                log("UIA 保活异常：", repr(e))
            time.sleep(60)

    def _框里的字():
        """用 UIA 读输入框里的文字。读不到返回 None（表示"不知道"，不是"空"）。

        像素判据会把光标、占位提示、发送按钮都算成"有字"，据此重试会一直空转，
        所以优先问 UIA 要真实文本，读不到才退回像素判断。
        """
        try:
            gui = get_gui()
            uia = _取引擎()
            if uia is None:
                return None
            ctrl = uia._chat_input()
            if ctrl is None:
                return None
            r = uia._read_edit_value(ctrl) if hasattr(uia, "_read_edit_value") else None
            return None if r is None else str(r)
        except Exception:
            return None

    def _清空输入框():
        """发送前把输入框里可能残留的上一条清掉。

        发失败时文字会留在输入框（wechatauto 只校验粘贴、不校验回车），
        下一次任意回车会把这段残渣一起发出去 —— 表现就是同一条发了两遍。
        """
        try:
            框 = _框里的字()
            if 框 is not None and not draft_has_content(框):
                return True
            gui = get_gui()
            uia = _取引擎()
            if uia is None:
                return False
            ctrl = uia._chat_input()
            if ctrl is None:
                return False
            try:
                vp = ctrl.GetValuePattern()
                if vp is not None and str(vp.Value or ""):
                    vp.SetValue("")
                    log("发送前清掉了输入框里的残留")
                    return True
            except Exception:
                pass
            try:
                ctrl.SetFocus()
                time.sleep(0.05)
                k32.keybd_event(0x11, 0, 0, 0)   # Ctrl down
                k32.keybd_event(0x41, 0, 0, 0)   # A down
                k32.keybd_event(0x41, 0, 2, 0)
                k32.keybd_event(0x11, 0, 2, 0)   # Ctrl up
                k32.keybd_event(0x08, 0, 0, 0)   # Backspace
                k32.keybd_event(0x08, 0, 2, 0)
                log("发送前用键盘清空了输入框残留")
                return True
            except Exception:
                return False
        except Exception:
            return False

    def _主窗有主人草稿(chat, text):
        """主窗输入框是否可能是主人草稿；返回 ``(有草稿, 原因)``。

        只有精确等于本次待发段、或库里确认已发送过的残留才允许清掉；
        placeholder / 零宽字符 / 读不到值都按「不能硬清」处理。
        """
        try:
            框 = _框里的字()
        except Exception:
            框 = None
        if 框 is None:
            return True, "读不到输入框内容，无法确认是否主人草稿"
        if not draft_has_content(框):
            return False, ""
        pending = set()
        try:
            if text:
                pending.update(拆条(text))
                pending.add(str(text))
        except Exception:
            pass
        if 框 in pending:
            return False, "自身待发残留"
        try:
            # 只认「本进程确实发过」的内存记录；绝不拿 _already_sent 误认
            # 对方刚发来的同文消息（那会把主人草稿当成自己的残留清掉）。
            if _段已发过(框):
                return False, "已发残留"
        except Exception:
            pass
        return True, "输入框有非空草稿"

    def _kick_enter(最多=3):
        """把卡在输入框里的话踹出去，返回 True 表示框已空。

        根因：wechatauto 的 UIA 发送只校验「文字有没有粘进输入框」，不校验回车
        之后输入框有没有清空。窗口被抢焦点时回车落空，字就留在输入框里，
        而接口已经报了「已操作发送」—— 表现就是「消息卡在输入框没发出去」。

        以前只补一次回车，落空一次就又堵在那里；现在按「框里还有字就继续踹」
        来判：回车三次还清不掉，就回退到 guia 的 click_send（它会 OCR 找到
        「发送」按钮去点，并且每次点完都校验输入框清空）。
        """
        try:
            gui = get_gui()
            for _ in range(最多):
                框 = _框里的字()
                if 框 is not None:
                    if not 框.strip():
                        return True
                else:
                    try:
                        if not gui._input_box_has_text():
                            return True
                    except Exception:
                        break
                try:
                    gui._input.key(0x0D)          # VK_RETURN
                except Exception:
                    uia = _取引擎()
                    if uia is None:
                        break
                    e = uia._chat_input()
                    if e is None:
                        break
                    e.SendKeys("{Enter}", waitTime=0.05)
                time.sleep(1.0)
            框 = _框里的字()
            if 框 is not None and not 框.strip():
                return True
            if 框 is None:
                try:
                    if not gui._input_box_has_text():
                        return True
                except Exception:
                    pass
            # 不再点「发送」按钮：那条路要真实移动鼠标（OCR 定位 + 点击），
            # 发消息时鼠标会乱飞，很吓人。改成纯键盘再踹一轮。
            log("输入框还堵着，再踹一轮回车（不碰鼠标）")
            try:
                # 优先用 UIA 元素定向发回车（后台也能用，不挑前台）；
                # 全局回车只在前台窗口是微信时才按，否则会按到主人正在用的窗口上
                uia = _取引擎()
                输入框 = uia._chat_input() if uia is not None else None
                if 输入框 is not None:
                    输入框.SendKeys("{Enter}", waitTime=0.05)
                elif _微信在前台():
                    _press_enter(2)
                    _press_enter(1, ctrl=True)
                else:
                    log("微信不在前台，跳过全局回车（免得按到别的窗口）")
            except Exception as e:
                log("踹回车失败：%r" % (e,))
            time.sleep(1.2)
            框 = _框里的字()
            if 框 is None or not 框.strip():
                return True
            log("输入框还是堵着，这条先放弃")
            return False
        except Exception as e:
            log("补回车失败：%r" % (e,))
            return False

    def send_one(item):
        text = str(item.get("text") or "").strip()
        chat = str(item.get("chat") or "").strip()
        chat_id = str(item.get("chatId") or "").strip()
        images = [str(p) for p in (item.get("images") or []) if p]

        # 正文里的 [表情: 描述] 换成真图片（表情库里有就发图，没有就保持原样）
        表情图 = []

        def _repl(m):
            p = find_meme(m.group(1))
            if p:
                表情图.append(p)
                return ""
            return m.group(0)

        text = re.sub(r"\[表情:\s*([^\]]+)\]", _repl, text).strip()
        images = 表情图 + images

        def _ime_defer(阶段):
            """非快速路径执行抢焦点动作前再确认输入法；命中返回 defer 结果。"""
            if item.get("urgent") or not CFG.get("用户活跃避让", True):
                return None
            active, why = _ime状态()
            if not active:
                return None
            log("⏸ %s前输入法仍活跃（%s），延后：%s" % (阶段, why or "IME", chat))
            return {
                "ok": False, "defer": True, "defer_kind": "ime",
                "说": "输入法仍在组合/选词（%s），延后%s" % (why or "IME", 阶段),
            }

        # 兜底：DSH 那边没摘干净的 markdown 图片（只认本机地址），这里再摘一次，
        # 免得微信里收到一串 "![xxx](http://127.0.0.1:...)" 的文字。
        def _摘图(m):
            u = m.group(1)
            if re.match(r"^https?://(127\.0\.0\.1|localhost|\[::1\])(:\d+)?/", u, re.I):
                images.append(u)
                return ""
            return m.group(0)

        text = re.sub(r"!\[[^\]]*\]\((https?://[^)\s]+)\)", _摘图, text).strip()

        # 2026-11-29：「不想接就只回 [不回]」是给模型的沉默信号，不是要发出去的内容。
        # 以前两处判据不一致：宿主「正文含标记就整条丢」（有用的话被吞），这里
        # 「整条正好等于不回才不发」（字面 [不回] 漏进群，04:57:41 就漏过一条）。
        # 现在统一：摘掉标记，剩下照发；摘完是空（或只剩标点）就不发；还带图就只发图。
        if text:
            原text = text
            text, 沉默 = strip_silence(text)
            if 沉默:
                log("这条是 [不回] 的沉默信号，不发送")
                text = ""
                if not images:
                    return {"ok": True, "说": "跳过（[不回]）"}
            elif text != 原text:
                log("[不回] 摘掉了，剩下的照发：%s" % text[:30])

        if not text and not images:
            return {"ok": False, "说": "空消息"}
        if not chat:
            return {"ok": False, "说": "没指定发给谁（chat 空着）"}
        # 2026-11-29：目标会话不存在就直接丢，别去搜索框里反复搜（刷满屏幕还发不出去）。
        # 返回 ok=False：让宿主日志记成「微信发送失败（原因）」，不再假装成功；
        # 也不会推进兜底游标（真发不出去就该是红的）。
        if not _会话存在(chat):
            log("目标会话不存在，已丢弃：%s" % chat)
            try:
                health.record_block(chat, "目标会话不存在")
            except Exception:
                pass
            return {"ok": False, "说": "目标会话不存在，已丢弃（没去搜索框里瞎搜）"}
        with send_lock:
            # UIA 坏着的时候整条发送路都不许走：下面 _ensure_wechat_ready / open_chat /
            # 读输入框都会进 wechatauto 的窗口操作，它一失败就退化成坐标盲点、
            # 顺手最小化挡着的窗口 —— 队列里积着几条消息就是每秒两三次的空转。
            if _uia熔断中():
                try:
                    health.record_block(chat, "UIA 熔断中")
                except Exception:
                    pass
                return {"ok": False, "说": "UIA 起不来，先不发（5 分钟内不再试，免得它乱点桌面）"}
            # 方向 0（零抢焦点免避让通道）：纯文字 + 命中独立聊天子窗时，先直接走
            # ValuePattern + 纯后台 PostMessage 回车（不碰焦点/鼠标/剪贴板），主人边打字/打游戏也不受打扰；
            # 只有纯后台没吃下、或者要发图/回退主窗时，才进入下面的停手避让。
            if CFG.get("优先独立子窗", True) and text and not images:
                _快fg前 = _前台窗口()
                _快fg是微信 = False
                try:
                    _快fg是微信 = bool(window_belongs_to_wechat(_快fg前))
                except Exception:
                    _快fg是微信 = False
                # 快通道不再盲目免避让：进入纯后台写入前，先过「输入法 / 打字」联合门禁。
                # 前台非微信只在 idle < 1.5s 时让路，刷网页/看视频动鼠标不会卡满 180 秒；
                # 前台是微信才用 4s 阈值。
                if CFG.get("用户活跃避让", True) and not item.get("urgent"):
                    _快ime, _快ime原因 = _ime状态()
                    _快idle = _取idle_ms()
                    _在打字, _打字原因 = should_defer_fastpath(
                        _快ime, _快idle, _快fg是微信,
                        fast_idle_ms=_快通道非微信打字阈值(),
                        wechat_idle_ms=_快通道打字阈值(),
                    )
                    if _在打字:
                        log("⏸ 快通道门禁命中（%s｜ime=%s idle=%sms｜fg是微信=%s），"
                            "本条延后，绝不 SetValue/PostMessage：%s" % (
                                _打字原因, _快ime, _快idle, _快fg是微信, chat))
                        return {
                            "ok": False, "defer": True, "defer_kind": "typing",
                            "说": "主人正在打字/输入法组合（%s），延后发送（零抢焦点）" % _打字原因,
                        }
                _发送遥测("快通道遥测 前", _快fg前)
                try:
                    _快子窗们 = _枚举微信独立子窗()
                except Exception:
                    _快子窗们 = []
                _快窗, _快原因 = match_popout_window(_快子窗们, chat, chat_id, _会话别名(chat))
                if _快窗 is not None:
                    _快结果 = _独立子窗发送(
                        _快窗, text, [], chat, chat_id, allow_focus_fallback=False,
                    )
                    _发送遥测("快通道遥测 后", _快fg前)
                    if (_快结果 or {}).get("defer"):
                        log("⏸ 纯后台快通道写入门禁延后，不落回抢焦点路径：%s" % chat)
                        return _快结果
                    if (_快结果 or {}).get("ok"):
                        log("✅ 独立子窗纯后台已发（免避让｜%s｜%s）：%s" % (
                            chat, _快原因, text[:40]))
                        try:
                            health.record_sent(chat, "popout")
                        except Exception:
                            pass
                        return {"ok": True}
                    log("ℹ 纯后台快通道未直接吃下（%s），转常规停手避让流程：%s" % (
                        (_快结果 or {}).get("说") or "需焦点", chat))

            # 全屏游戏/应用自动护航：独立子窗纯后台文字已先放行；走到这里代表需要焦点（发图/主窗/按键），
            # 若前台是全屏游戏或全屏应用，绝不切屏打断，温柔延后。
            if not item.get("urgent") and CFG.get("全屏护航", True):
                _is_fs, _fs_app = detect_fullscreen_app(log)
                if _is_fs:
                    log("🎮 检测到全屏应用（%s），暂缓需要焦点的发送（独立子窗纯文字不受影响）：%s" % (
                        _fs_app or "全屏窗口", chat))
                    return {"ok": False, "defer": True, "defer_kind": "fullscreen",
                            "说": "全屏应用运行中（%s），暂缓抢焦点发送" % (_fs_app or "全屏")}

            # 方向 3：主人刚在用键鼠 / 输入法还在组合就先避让等停手（默认 4 秒，最多等 30 秒）；
            # 等满 30 秒仍不满足则延后重排，绝不硬抢焦点打断输入。
            if not item.get("urgent"):
                _, _主人已停手 = _等用户停手(max_wait_sec=30.0)
                if not _主人已停手:
                    return {"ok": False, "defer": True, "defer_kind": "typing",
                            "说": "主人仍在持续打字/输入法组合，延后发送（不抢焦点）"}
            # 主窗回退 / 未开独立子窗前，再确认一次输入法不活跃；命中直接 defer，不抢焦点
            if not item.get("urgent") and CFG.get("用户活跃避让", True):
                _主ime, _主ime原因 = _ime状态()
                if _主ime:
                    log("⏸ 主窗路径前输入法仍活跃（%s），延后：%s" % (_主ime原因 or "IME", chat))
                    return {"ok": False, "defer": True, "defer_kind": "ime",
                            "说": "输入法仍在组合/选词，延后切主窗发送"}
            # 方向 1：优先独立子窗直发 —— 不碰主窗、不切会话、不点搜索框
            if CFG.get("优先独立子窗", True):
                try:
                    子窗们 = _枚举微信独立子窗()
                except Exception as e:
                    子窗们 = []
                    log("枚举独立子窗失败（回退主窗）：", repr(e))
                窗, 子窗原因 = match_popout_window(子窗们, chat, chat_id, _会话别名(chat))
                if 窗 is not None:
                    log("⚡ 独立子窗直发（跳过主窗切会话）：%s (%s)" % (chat, 子窗原因))
                    独立前图时 = _last_image_ts(chat)
                    独立结果 = _独立子窗发送(窗, text, images, chat, chat_id)
                    if (独立结果 or {}).get("defer"):
                        log("⏸ 独立子窗写入门禁延后，不落回主窗：%s（%s）" % (
                            chat, (独立结果 or {}).get("说") or "打字/草稿/输入法"))
                        return 独立结果
                    if (独立结果 or {}).get("ok"):
                        log("✅ 独立子窗已发（%s）：%s" % (chat, (text or "（图）")[:40]))
                        try:
                            health.record_sent(chat, "popout")
                        except Exception:
                            pass
                        return {"ok": True}
                    log("⚠ 独立子窗直发失败，回退主窗：%s（%s）" % (
                        (独立结果 or {}).get("说") or "未知原因", chat))
                    # 已确认发出去的部分不再重发：文字按库逐段核对，图按新增图数裁剪
                    try:
                        段们 = 拆条(text) if text else []
                        文字已全发 = bool(段们) and all(
                            _already_sent(s, chat, within=60) or _段已发过(s) for s in 段们)
                    except Exception:
                        文字已全发 = False
                    if 文字已全发:
                        text = ""
                    图已发 = int((独立结果 or {}).get("图已发") or 0)
                    if 独立前图时 > 0:
                        try:
                            图已发 = max(图已发, min(len(images), _近期新图数(chat, 独立前图时)))
                        except Exception:
                            pass
                    if 图已发 > 0:
                        images = images[图已发:]
                    if not text and not images:
                        log("独立子窗已发部分经查库确认，不重复发：%s" % chat)
                        try:
                            health.record_sent(chat, "popout-partial")
                        except Exception:
                            pass
                        return {"ok": True}
            _主fg前 = _前台窗口()
            _发送遥测("主窗遥测 前", 0)
            _固定窗口()          # 每次发之前校验一下：窗口被挪走/改大小就摆回来（差 2px 以内不动）
            窗口快照 = _快照窗口()
            守护 = _守护最小化(窗口快照.get("hwnd")) if 窗口快照.get("iconic") else None
            try:
                # 先不抢前台：同一条会话里连发时，UIA 直接写控件就够了，
                # 把窗口顶上来只会让主人看见它闪。只有要切会话时才摆正窗口。
                _ensure_wechat_ready(前台=False)
                gui = get_gui()
                # 每次发送前重取一次引擎：微信跑久了 accessibility 会假死，
                # 缓存的引擎能收消息却一条也发不出去
                _引擎 = _取引擎()
                # 熔断硬停：UIA 不可用时绝不进 wechatauto 的坐标盲点路径
                if _引擎 is None or _uia熔断中():
                    log("⛔ UIA 不可用/熔断中，中止发送（绝不退化坐标盲点）")
                    try:
                        health.record_block(chat, "UIA 不可用")
                    except Exception:
                        pass
                    return {"ok": False, "说": "UIA 不可用，已中止发送以防乱点鼠标"}
                # 输入框清空已移到目标会话确认 + 草稿门禁之后（M4），绝不误清主人草稿。
                # 已经在目标会话里就别再搜一次 —— open_chat 要点搜索框、输入名字，
                # 这些动作会把最小化的微信拉到前面来（主人就看见窗口突然蹦出来）
                当前会话 = None
                try:
                    if _引擎 is not None:
                        当前会话 = _引擎.current_chat()
                except Exception:
                    当前会话 = None
                open_err = None
                切了会话 = 当前会话 != chat
                if 切了会话:
                    # 切会话这一下躲不掉：得让窗口在前，open_chat 才点得到搜索框
                    _defer = _ime_defer("切主窗")
                    if _defer:
                        return _defer
                    _ensure_wechat_ready(前台=True)
                    gui = get_gui()
                    _引擎 = _取引擎()
                    if _引擎 is None or _uia熔断中():
                        log("⛔ UIA 不可用/熔断中，中止发送（绝不退化坐标盲点）")
                        return {"ok": False, "说": "UIA 不可用，已中止发送以防乱点鼠标"}
                    try:
                        _open_box = {}

                        def _do_open():
                            try:
                                _open_box["r"] = gui.open_chat(chat)
                            except Exception as _oe:
                                _open_box["e"] = _oe

                        _ot = threading.Thread(target=_do_open, daemon=True)
                        _ot.start()
                        _ot.join(15)
                        if _ot.is_alive():
                            open_err = "open_chat 超时(15s)"
                            log("打开会话超时(15s)：%s" % chat)
                        elif "e" in _open_box:
                            open_err = repr(_open_box["e"])
                            log("打开会话失败（继续试）：", open_err)
                        elif not _open_box.get("r"):
                            open_err = "open_chat 返回 %r" % (_open_box.get("r"),)
                    except Exception as e:
                        open_err = repr(e)
                        log("打开会话失败（继续试）：", repr(e))
                # 防发错群：紧接着复用输入框 e 读 Name（不再额外遍历控件树）。
                # 微信输入框 Name 会带「按住鼠标 语音输入文字」尾巴，_清洗会话名 负责剥掉。
                try:
                    e = _引擎._chat_input() if _引擎 is not None else None
                except Exception as exc:
                    e = None
                    log("读取当前会话输入框失败：", repr(exc))
                actual = ""
                if e is not None:
                    try:
                        actual = _清洗会话名(getattr(e, "Name", "") or "")
                    except Exception:
                        actual = ""
                if not actual and _引擎 is not None:
                    try:
                        actual = _清洗会话名(_引擎.current_chat())
                    except Exception:
                        actual = ""
                # 切会话这一下微信会把自己拉起来（Invoke 会话项时应用自己的行为），
                # 这时候如果立刻按回最小化，新会话的输入框就丢焦点了，字会发不出去。
                # 所以这里让它先露着，等这条发完在 finally 里统一收回去。
                # 窗口最小化时输入框可能丢焦点，这里顺手把焦点还给控件。
                if 切了会话 and e is not None:
                    try:
                        e.SetFocus()
                    except Exception as exc:
                        log("还焦点给输入框失败：", repr(exc))
                ok_target, why_target = chat_target_matches(actual, chat, _会话别名(chat))
                if ok_target is False or (ok_target is None and open_err is not None):
                    log("⛔ 防发错群拦截：%s｜实际=%r｜目标=%s｜open_err=%s" % (
                        why_target, actual, chat, open_err))
                    try:
                        health.record_block(chat, "防发错群：" + why_target)
                    except Exception:
                        pass
                    return {"ok": False, "说": "防发错群拦截：" + why_target}
                if ok_target is None:
                    # UIA 偶发读不到名字，不能因此全线罢工；open_chat 也没报错就告警放行。
                    log("⚠ 防发错群：读不到当前会话名，open_chat 没报错，先放行（目标：%s）" % chat)
                # M4：真正写入前最后一步才清框；先读框，主人真草稿/读不到都延后，
                # 只有空框、placeholder、自身待发残留或库里确认已发残留才允许清。
                _defer = _ime_defer("主窗发送")
                if _defer:
                    return _defer
                _有草稿, _草稿原因 = _主窗有主人草稿(chat, text)
                if _有草稿:
                    log("⏸ 主窗写入门禁：%s，延后：%s" % (_草稿原因, chat))
                    return {"ok": False, "defer": True, "defer_kind": "typing",
                            "说": "主窗输入框有非空草稿/无法确认，延后发送"}
                try:
                    _框已清 = _清空输入框()
                except Exception:
                    _框已清 = False
                if not _框已清:
                    log("⏸ 主窗输入框清不空，延后以免发重：%s" % chat)
                    return {"ok": False, "defer": True, "defer_kind": "typing",
                            "说": "主窗输入框清不空，延后发送"}
                发了 = False

                def 带超时(动作, 超时=25):
                    """send_msg 偶尔会卡在 UIA 里不出来，给个上限，别把整条队列堵死。"""
                    盒 = {}

                    def 跑():
                        try:
                            盒["r"] = 动作()
                        except Exception as e:
                            盒["e"] = e

                    t = threading.Thread(target=跑, daemon=True)
                    t.start()
                    t.join(超时)
                    if t.is_alive():
                        return "发送超时"
                    return 盒.get("e") or 盒.get("r")

                def 试(动作, 名字, 重试前=1, 原文=""):
                    """发一次；返回失败（不是抛异常）也要当成失败 —— 窗口没接住时就是这样。"""
                    for 第 in range(重试前 + 1):
                        try:
                            r = 带超时(lambda: 动作(gui))
                        except Exception as e:
                            r = e
                        if not isinstance(r, Exception) and (r is None or r):
                            return True
                        原因 = ""
                        try:
                            原因 = str(r.get("message") or "") if hasattr(r, "get") else str(r)
                        except Exception:
                            原因 = str(r)
                        # 2026-11-29：不管报什么错，先看库再决定 —— 「操作超时」「库里没确认」
                        # 常常是假警报（微信落库比确认窗口慢），字其实已经到了。
                        # 查到就直接算成功，不再白等重试、也不再补回车（补回车可能发第二遍）。
                        try:
                            已落库 = bool(原文 and _already_sent(原文, chat, within=40))
                        except Exception:
                            已落库 = False
                        if 已落库:
                            log("报错但库里查到了 —— 算发成功：" + 原因[:50])
                            return True
                        # 已经发出去了、只是数据库还没落库 —— 再发一遍就成了两条重复消息
                        if "未确认" in 原因 or "已操作发送" in 原因:
                            # 但字也可能压根没发出去，就卡在输入框里 —— 补一次回车再确认
                            if _kick_enter():
                                time.sleep(1.2)
                                log("已操作发送但库里没确认，补了一次回车：" + 原因[:50])
                            else:
                                log("发出去但库里没确认，不再重发：" + 原因[:50])
                            return True
                        log("第 %d 次%s没成：%s" % (第 + 1, 名字, 原因[:80]))
                        if 第 < 重试前:
                            # 先原地重试；还是不行就重新热激活 UIA（引擎假死时只能这样救），
                            # 最后才把微信拉到前台 —— 平时不抢主人正在用的窗口
                            if 第 == 0:
                                _recover_uia("发送失败")
                            else:
                                _ime_active, _ime_why = detect_ime_active(log)
                                if not _ime_active:
                                    _ensure_wechat_ready(前台=True)
                                else:
                                    log("⏸ 发送重试前输入法仍活跃（%s），不抢前台" % (
                                        _ime_why or "IME"))
                            time.sleep(0.6)
                    return False

                if text:
                    # 长内容拆成几条短消息发（一个大气泡读着累）—— 每段不超过 60 字
                    for 一 in 拆条(text):
                        # 重试前先看库里：这句话刚发过就不再点第二遍
                        if _段已发过(一):
                            log("这句我发过（内存记录），跳过：%s" % 一[:30])
                            continue
                        if _already_sent(一, chat, within=25):
                            log("这句刚发过，跳过：%s" % 一[:30])
                            _记发过(一)
                            recently_sent.append((clean_text(一), time.time()))
                            continue
                        ok = 试(lambda g, t=一: g.send_msg(t, chat, True), "发文字", 原文=一)
                        if not ok and _already_sent(一, chat, within=25):
                            log("接口说失败，但库里查到了 —— 算发成功：%s" % 一[:30])
                            ok = True
                        if not ok:
                            # 最后再补一脚：字常常只是卡在输入框里没回车出去
                            if _kick_enter():
                                time.sleep(1.2)
                                if _already_sent(一, chat, within=25):
                                    log("补回车后库里查到了 —— 算发成功：%s" % 一[:30])
                                    ok = True
                        if not ok:
                            # UIA 彻底没发出去：先走键盘通道（Ctrl+F 搜会话→粘贴→回车→查库）。
                            # 这条通道也用剪贴板，发完把主人的纯文本剪贴板还回去。
                            _defer = _ime_defer("键盘通道")
                            if _defer:
                                return _defer
                            try:
                                with _clipboard_text_guard():
                                    kb_ok = _keyboard_send(一, chat)
                            except Exception:
                                kb_ok = False
                            if kb_ok:
                                log("键盘通道补发成功：%s" % 一[:30])
                                ok = True
                        if not ok:
                            # 最后再抢一次前台重试
                            _defer = _ime_defer("前台重试")
                            if _defer:
                                return _defer
                            try:
                                _ensure_wechat_ready(前台=True)
                                time.sleep(0.5)
                                gui.open_chat(chat)
                                if 试(lambda g, t=一: g.send_msg(t, chat, True), "发文字（前台重试）", 原文=一):
                                    ok = True
                            except Exception as e:
                                log("前台重试异常：", repr(e))
                        if not ok:
                            gui_box["gui"] = None      # 下次重建
                            return {"ok": False, "说": "文字没发出去（微信窗口没接住）"}
                        # 发成功也要补回车：wechatauto 只认「粘贴成功」，
                        # 回车落空它照样报成功，字会留在框里。多按几次，
                        # 并兼容微信里「Ctrl+Enter 发送」的设置。
                        # 全局回车只在前台窗口是微信时才按，否则会按到主人正在用的窗口上
                        if _微信在前台():
                            _press_enter(2)
                            _press_enter(1, ctrl=True)
                        _kick_enter()
                        # 拆开发出去的每一条都记账 —— 不然文件传输助手里会被当成主人说的话读回来
                        recently_sent.append((clean_text(一), time.time()))
                        _记发过(一)
                        time.sleep(0.35)
                    recently_sent.append((clean_text(text), time.time()))
                    _记发过(text)
                    STATE["last_send"] = time.time()
                    if len(recently_sent) > 100:
                        del recently_sent[:-100]
                    log("✅ 已发到微信（%s）：%s" % (chat, text[:40]))
                    发了 = True

                临时图 = []
                预处理图 = []

                def 取图(p):
                    q = _localize_image(p)
                    if q and q != p:
                        临时图.append(q)
                    return q

                try:
                    for p in images:
                        _defer = _ime_defer("发图")
                        if _defer:
                            return _defer
                        p = 取图(p)
                        if not p:
                            log("⚠ 图拿不到，跳过")
                            continue
                        p, 预处理 = _prepare_image_for_paste(p)
                        if not p:
                            continue
                        if 预处理:
                            预处理图.append(预处理)
                        # 发完文字窗口可能被挡/失焦 —— 发图前把会话和窗口都摆正。
                        # 但刚才要是已经发过文字，窗口和会话都还在这条上，再走全套恢复会白顿一秒多。
                        try:
                            if text:
                                time.sleep(0.25)
                            else:
                                _ensure_wechat_ready(前台=True)
                                time.sleep(0.2)
                                gui.open_chat(chat)
                                time.sleep(0.4)
                        except Exception as e:
                            log("⚠ 发图前准备窗口失败（继续试）：", repr(e))
                        前图时 = _last_image_ts(chat)
                        try:
                            # 发图走剪贴板：只备份纯文本，发完 0.15 秒还回去。
                            with _clipboard_text_guard():
                                ok_img = _send_image_dib(gui, p, chat)
                        except Exception as e:
                            log("✗ 发图异常：", repr(e))
                            ok_img = False
                        # 接口返回不可靠（点击被挡掉时它说失败，其实剪贴板粘贴已经发出去了）——
                        # 一律以数据库里有没有新图片为准。前两秒快速查，别让确认本身拖慢下一条。
                        真发了 = False
                        for 第 in range(14):
                            if _last_image_ts(chat) > 前图时 + 0.5:
                                真发了 = True
                                break
                            time.sleep(0.35 if 第 < 6 else 1.5)
                        if 真发了:
                            if ok_img:
                                log("🖼 已发图（%s）：%s" % (chat, os.path.basename(p)))
                            else:
                                log("🖼 已发图（%s，接口说失败但库里查到了）：%s" % (chat, os.path.basename(p)))
                            发了 = True
                            time.sleep(0.4)
                        else:
                            # 第一次多半是窗口被抢/被挡 —— 重建窗口再来一次，别直接把图丢掉
                            log("✗ 发图失败，重建窗口重试一次：%s" % p)
                            gui_box["gui"] = None
                            _defer = _ime_defer("重试发图")
                            if _defer:
                                return _defer
                            try:
                                _ensure_wechat_ready(前台=True)
                                time.sleep(0.5)
                                gui2 = get_gui()
                                gui2.open_chat(chat)
                                time.sleep(0.5)
                                前图时2 = _last_image_ts(chat)
                                with _clipboard_text_guard():
                                    _send_image_dib(gui2, p, chat)
                                for 第 in range(12):
                                    if _last_image_ts(chat) > 前图时2 + 0.5:
                                        真发了 = True
                                        break
                                    time.sleep(1.0)
                            except Exception as e:
                                log("重试发图异常：", repr(e))
                            if 真发了:
                                log("🖼 重试后已发图（%s）：%s" % (chat, os.path.basename(p)))
                                发了 = True
                                time.sleep(0.4)
                            else:
                                log("✗ 发图彻底失败（库里还是没有新图）：%s" % p)
                finally:
                    for t in 临时图 + 预处理图:
                        try:
                            os.unlink(t)
                        except Exception:
                            pass

                if not 发了:
                    return {"ok": False, "说": "字和图都没发出去"}
                try:
                    health.record_sent(chat, "main")
                except Exception:
                    pass
                return {"ok": True}
            except Exception as e:
                log("✗ 发送失败（%s）：%r" % (chat, e))
                gui_box["gui"] = None    # 下次重建
                return {"ok": False, "说": repr(e)}
            finally:
                if 守护 is not None:
                    守护.set()
                # 发送期间把微信置顶了，发完要放下来，不然它一直压在别的窗口上面
                _取消置顶()
                # 后台发送的收尾：原来最小化的继续最小化，前台还给主人原来那个窗口
                _还原窗口(窗口快照)
                _主fg后 = _发送遥测("主窗遥测 后", 0)
                if _主fg前 and _主fg后 != _主fg前 and window_belongs_to_wechat(_主fg后):
                    log("⚠ 常规发送后前台变成微信（%s → %s），请检查是否抢了焦点" % (
                        _主fg前, _主fg后))

    # ---------- 兜底：DSH 那边的会话事件没送到时，直接读会话文件把回复捞出来 ----------
    # 起因：2026-10-27 晚，DSH 重启后 host.js 的 session/event 不再触发，
    #       回复全部卡在 DSH 里发不出去。这里作为独立于事件的一层保险。

    LAST_CHAT = {"chat": os.environ.get('DSH_BRIDGE_DEFAULT_CHAT') or '', "ts": 0.0}
    FALLBACK_STATE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fallback_state.json')
    # 会话目录按「最近改动过的那个」自动找，不写死具体会话名
    def _找会话根() -> str:
        base = os.path.join(os.path.expanduser('~'), '.dsh', 'sessions')
        try:
            dirs = [os.path.join(base, d) for d in os.listdir(base)]
            dirs = [d for d in dirs if os.path.isdir(d)]
            if dirs:
                return max(dirs, key=lambda p: os.path.getmtime(p))
        except Exception:
            pass
        return base

    SESS_ROOT = _找会话根()
    # 兜底通道：2026-10-28 起默认关闭。它读会话文件猜「这句回复该发给谁」，
    # 猜错就会把私聊内容发进群、或者把同一句重发两遍（当天出了两次事故）。
    # 想要它回来：设环境变量 DSH_BRIDGE_NO_FALLBACK=0。
    FALLBACK_OFF = os.environ.get('DSH_BRIDGE_NO_FALLBACK', '1') != '0'

    def _读兜底游标():
        try:
            with open(FALLBACK_STATE, 'r', encoding='utf-8') as f:
                return int((json.load(f) or {}).get('seq') or 0)
        except Exception:
            return 0

    def _写兜底游标(n):
        try:
            with open(FALLBACK_STATE, 'w', encoding='utf-8') as f:
                json.dump({'seq': int(n)}, f)
        except Exception:
            pass

    def _最新会话文件():
        best, best_t = None, 0.0
        try:
            for d in os.listdir(SESS_ROOT):
                p = os.path.join(SESS_ROOT, d, 'session.v4.jsonl.zstd')
                if os.path.exists(p):
                    t = os.path.getmtime(p)
                    if t >= best_t:
                        best_t, best = t, p
        except Exception:
            pass
        return best

    _FB_CACHE = {'key': None, 'res': None}

    def 兜底捞回复():
        p = _最新会话文件()
        if not p:
            return None
        try:
            mt = os.path.getmtime(p)
        except Exception:
            return None
        key = (p, mt, _读兜底游标())
        if _FB_CACHE['key'] == key:
            return _FB_CACHE['res']
        res = _解析兜底(p)
        _FB_CACHE['key'] = key
        _FB_CACHE['res'] = res
        return res

    def _解析兜底(p):
        """找最后一条「来自微信」的用户消息之后的那句回复。本地聊的不算。"""
        try:
            import zstandard
        except Exception:
            return None
        try:
            with open(p, 'rb') as f:
                raw = zstandard.ZstdDecompressor().stream_reader(f).read()
        except Exception:
            return None
        last_user = None
        last_asst = None
        for line in raw.decode('utf-8', 'replace').splitlines():
            if len(line) < 24 or '"type"' not in line:
                continue
            try:
                o = json.loads(line)
            except Exception:
                continue
            t = o.get('type')
            if t == 'user/message':
                src = (o.get('data') or {}).get('source') or {}
                k = src.get('kind')
                if k == 'wechat':
                    last_user = o
                    last_asst = None          # 只看这条微信消息之后的回复
                elif k == 'user':
                    last_user = None          # 有人在本机聊天，那一轮的风头过了
                    last_asst = None
            elif t == 'assistant/message' and last_user is not None:
                d = o.get('data') or {}
                body = (d.get('message') or {}).get('content') or []
                txt = ''.join(x.get('text') or '' for x in body if x.get('type') == 'text').strip()
                if txt:
                    last_asst = (o.get('seq') or 0, txt)
        if not last_user or not last_asst:
            return None
        seq_u = last_user.get('seq') or 0
        seq_a, txt_a = last_asst
        if seq_a <= seq_u or seq_a <= _读兜底游标():
            return None
        return {'seq': seq_a, 'text': txt_a}

    def outbox_loop():
        _长轮询 = int(CFG.get("长轮询秒", 20) or 0)
        if _长轮询 > 0:
            log("出站轮询已启动（长轮询 %d 秒，宿主上限 25 秒）" % _长轮询)
        else:
            log("出站轮询已启动（每 %.0f 秒）" % POLL_SEC)

        # 预热：第一次 get_gui()/取 UIA 引擎会把微信窗口短暂恢复一下（要建控件树），
        # 放在这里提前建好，免得真发消息时才闪那一下。
        def _预热():
            try:
                with send_lock:
                    _取引擎()
                log("UIA 引擎预热完成")
            except Exception as e:
                log("UIA 预热失败：", repr(e))

        threading.Thread(target=_预热, daemon=True).start()

        def _确认(item, ok, 说, group_id="", drop=False):
            """ack 带上 id / groupId，宿主才能取消同批剩余拆条并决定私聊重试。

            ``drop=True`` 用于「同组头条已放弃」的尾巴：用 ok=True + dropped=True
            标记为已处理，避免宿主把它当成私聊失败再重试，发出残句。
            """
            payload = {
                "id": item.get("id") or "",
                "ok": bool(ok),
                "chat": item.get("chat"),
                "batchId": item.get("batchId") or "",
                "groupId": group_id or item.get("groupId") or "",
                "说": 说 or "",
            }
            if drop:
                payload.update({
                    "ok": True, "dropped": True, "chat": "", "batchId": "",
                })
            try:
                http_json("/dsh-wechat-bridge/outbox/ack", payload)
            except Exception:
                log("ack 上报失败（不影响后续）：", traceback.format_exc(limit=1))

        延迟待发 = []  # [{"item": item, "retries": n, "first_defer_at": ts, "until": ts}]
        # 头条延后超限后被整组放弃的 groupId（跨轮记忆，避免后续尾巴残句漏发）
        已放弃组 = {}

        while True:
            # 已放弃组只记 10 分钟，防止 groupId 复用后误伤
            _now_gc = time.time()
            for _gid in list(已放弃组.keys()):
                if _now_gc - float(已放弃组.get(_gid) or 0) > 600:
                    已放弃组.pop(_gid, None)
            if not SEND_ENABLED:
                time.sleep(POLL_SEC)
                continue

            # 每轮重新读配置：设置页把长轮询改成 0 时 30 秒内退回短轮询；
            # 若有因为主人打字暂缓的消息，短轮询尽快复查，不等满 20 秒长轮询。
            wait = 0 if 延迟待发 else int(CFG.get("长轮询秒", 20) or 0)
            if wait > 0:
                path = "/dsh-wechat-bridge/outbox?wait=%d" % wait
                timeout = wait + 10
            else:
                path = "/dsh-wechat-bridge/outbox"
                timeout = 20
            request_started = time.time()
            r = {}
            try:
                r = http_json(path, timeout=timeout)
                if not r.get("ok"):
                    # 网络/宿主失败才退避；长轮询成功但空结果要立刻发起下一轮
                    log("出站轮询失败：%s" % (r.get("说") or "无应答"))
                    time.sleep(2.0 if wait > 0 else POLL_SEC)
                    continue

                # 2026-11-30：宿主把「[不回] / 实际发言」反馈挂在 /outbox 响应里带回。
                # 老宿主没有这个字段 → 空列表，行为跟改造前一样。
                try:
                    _应用桥接反馈(r.get("反馈") or [])
                except Exception:
                    log("处理批反馈出错：", traceback.format_exc(limit=2))

                now_loop = time.time()
                到期延后 = []
                剩余延后 = []
                for entry in 延迟待发:
                    if now_loop >= float(entry.get("until") or 0):
                        到期延后.append(entry)
                    else:
                        剩余延后.append(entry)
                延迟待发 = 剩余延后

                # 仍在延后的 groupId：新拉到的同组拆条必须排在原头条后面等待
                组等待 = {}
                for e in 剩余延后:
                    _gid = str((e.get("item") or {}).get("groupId") or "").strip()
                    if not _gid or _gid in 已放弃组:
                        continue
                    _until = float(e.get("until") or 0)
                    _info = 组等待.setdefault(_gid, {"until": _until})
                    _info["until"] = max(float(_info.get("until") or 0), _until)

                本轮队列 = [
                    (e["item"], int(e.get("retries") or 0), float(e.get("first_defer_at") or 0.0))
                    for e in 到期延后
                ]
                for it in (r.get("消息") or []):
                    _gid = str(it.get("groupId") or "").strip()
                    if _gid and _gid in 已放弃组:
                        log("⏸ 同组头条延后超时已放弃，跳过剩余（groupId=%s）：%s" % (
                            _gid, str(it.get("text") or "")[:30]))
                        _确认(it, False, "同组头条延后超时，放弃剩余", _gid,
                              drop=True)
                        continue
                    if _gid and _gid in 组等待:
                        _until = float(组等待[_gid].get("until") or 0)
                        延迟待发.append({
                            "item": it, "retries": 0,
                            "first_defer_at": 0.0, "until": _until,
                        })
                        log("⏸ 同组前条仍在延后，按原顺序排队（groupId=%s）：%s" % (
                            _gid, str(it.get("text") or "")[:30]))
                        continue
                    本轮队列.append((it, 0, 0.0))

                这一批发过了 = False
                失败组 = set()       # groupId -> 已有一条失败，剩余拆条不再发
                本轮延后组 = {}      # groupId -> 头条本轮延后的下一次 until
                组内序号 = {}        # 老宿主没给 groupIndex 时按本轮出现顺序补
                for item, 延后次数, 首次延后 in 本轮队列:
                    gid = str(item.get("groupId") or "").strip()

                    # 同组头条已延后超限放弃：后续拆条一并 ack 失败，绝不发残句
                    if gid and gid in 已放弃组:
                        log("⏸ 同组头条已放弃，跳过剩余拆条（groupId=%s）：%s" % (
                            gid, str(item.get("text") or "")[:30]))
                        _确认(item, False, "同组头条延后超时，放弃剩余", gid,
                              drop=True)
                        continue

                    # 同组头条本轮仍在延后：后续拆条绝不抢跑，按序追加回延迟队列
                    if gid and gid in 本轮延后组:
                        _until = float(本轮延后组[gid].get("until") or 0)
                        延迟待发.append({
                            "item": item, "retries": 0,
                            "first_defer_at": 0.0, "until": _until,
                        })
                        log("⏸ 同组头条仍在延后，后续拆条按序等待（groupId=%s）：%s" % (
                            gid, str(item.get("text") or "")[:30]))
                        continue

                    # 同一批拆条：前一条失败 → 跳过剩余半截话，逐条上报失败
                    if gid and gid in 失败组:
                        log("同批拆条上一条失败，跳过剩余（groupId=%s）：%s" % (
                            gid, str(item.get("text") or "")[:30]))
                        _确认(item, False, "同批前一条发送失败，跳过剩余拆条", gid)
                        continue

                    # 第 2 条及以后模拟真人打字停顿：优先宿主给的 typingDelayMs，
                    # 没有或为 0 时用 wx_ops.calc_typing_delay 兜底。
                    try:
                        raw_index = item.get("groupIndex")
                        index = int(raw_index) if raw_index is not None \
                            else int(组内序号.get(gid, 0))
                    except Exception:
                        index = int(组内序号.get(gid, 0))
                    try:
                        raw_delay = max(0.0, float(item.get("typingDelayMs") or 0)) / 1000.0
                    except Exception:
                        raw_delay = 0.0
                    # 宿主明确给了正停顿就是拆条后继，别因为没带 groupIndex 漏掉
                    if index <= 0 and raw_delay > 0:
                        index = 1
                    if gid:
                        组内序号[gid] = max(int(组内序号.get(gid, 0)), index + 1)
                    if index > 0 and not item.get("urgent"):
                        delay = raw_delay if raw_delay > 0 \
                            else calc_typing_delay(item.get("text") or "")
                        if delay > 0:
                            log("拟人停顿 %.1f 秒（拆条第 %d 条）" % (delay, index + 1))
                            time.sleep(delay)
                    elif index == 0 and not item.get("urgent"):
                        # 群聊首条也加轻量阅读+打字拟人停顿（带随机抖动），避免模型回完 1 秒准点秒弹
                        if str(item.get("chat") or "") in (CFG.get("批量群") or []):
                            first_delay = calc_reply_pacing_delay(
                                item.get("text") or "",
                                jitter=random.uniform(-0.25, 0.25),
                            )
                            if first_delay > 0:
                                log("拟人停顿 %.1f 秒（群聊首条打字）" % first_delay)
                                time.sleep(first_delay)

                    # ⭐ 发送放进子线程带超时：微信窗口被最小化/被抢焦点时，UIA 有可能一直等下去，
                    #    以前就这么把整条出站循环堵死了 —— 后面的消息全卡在这儿不发。
                    结果盒 = {}

                    def 干(条=item):
                        try:
                            结果盒["r"] = send_one(条)
                        except Exception as e:  # noqa: BLE001
                            结果盒["e"] = e

                    线 = threading.Thread(target=干, daemon=True)
                    线.start()
                    线.join(timeout=70)
                    if 线.is_alive():
                        log("⚠ 发送超时（微信窗口多半卡住了），这条先跳过，重建窗口")
                        gui_box["gui"] = None
                        res = {"ok": False, "说": "发送超时（窗口卡住）"}
                    elif "r" in 结果盒:
                        res = 结果盒["r"]
                    else:
                        res = {"ok": False, "说": str(结果盒.get("e"))}

                    if res.get("defer"):
                        # 渐进退避防丢：3s → 4s → 5s → 6s → 8s 封顶，
                        # 默认最多等 180 秒 / 30 次；绝不再 3 次 ×3 秒就丢消息。
                        _now = time.time()
                        _first = 首次延后 or _now
                        _plan = calc_defer_retry(
                            延后次数 + 1, _now - _first,
                            str(res.get("defer_kind") or "typing"),
                        )
                        if _plan["retry"]:
                            _new = 延后次数 + 1
                            _until = _now + float(_plan["delay"])
                            延迟待发.append({
                                "item": item, "retries": _new,
                                "first_defer_at": _first,
                                "until": _until,
                            })
                            if gid:
                                # 同组后续拆条统一等这个时间点，绝不抢跑
                                本轮延后组[gid] = {"until": _until}
                            log("⏸ 本条暂缓发送（第 %d 次延后｜累计 %.0fs｜%.0fs 后重试｜%s）：%s" % (
                                _new, _now - _first, float(_plan["delay"]),
                                res.get("defer_kind") or "typing",
                                str(item.get("chat") or "")))
                            continue
                        log("⚠ 延后已超上限，放弃本条并告警（累计 %.0fs/%d 次｜%s）：%s" % (
                            _now - _first, 延后次数 + 1,
                            res.get("说") or res.get("defer_kind") or "延后",
                            str(item.get("chat") or "")))
                        _确认(item, False,
                              "延后超时（累计 %.0fs，%d 次）：%s" % (
                                  _now - _first, 延后次数 + 1,
                                  res.get("说") or "打字/输入法/全屏护航"),
                              gid)
                        if gid:
                            # 整组放弃：清掉已排队的尾巴，并跨轮记住，避免残句
                            已放弃组[gid] = _now
                            _keep = []
                            for _e in 延迟待发:
                                _egid = str((_e.get("item") or {}).get("groupId") or "").strip()
                                if _egid == gid:
                                    _确认(_e["item"], False,
                                          "同组头条延后超时，放弃剩余", gid,
                                          drop=True)
                                else:
                                    _keep.append(_e)
                            延迟待发 = _keep
                            失败组.add(gid)
                        continue

                    _确认(item, res.get("ok"), res.get("说", ""), gid)
                    if res.get("ok"):
                        这一批发过了 = True
                        # 真发出去才算「小鲸鱼实际发言」：热聊窗口开始计时，[不回] 退避归零
                        try:
                            _记发言(str(item.get("chat") or ""), str(item.get("batchId") or ""))
                        except Exception:
                            log("记实际发言出错：", traceback.format_exc(limit=2))
                    elif gid:
                        失败组.add(gid)

                # 主通道真发出去的那条，把兜底游标一起推过去 —— 否则库里的时间窗一过，
                # 兜底会把同一句再捞出来重复发一遍（就是「发图就重复」的老毛病）
                if 这一批发过了 and 本轮队列:
                    try:
                        捞2 = 兜底捞回复()
                        if 捞2:
                            待比2 = re.sub(r"\[表情:\s*[^\]]+\]", "", 捞2["text"]).strip()
                            if 待比2 and _already_sent(待比2, LAST_CHAT.get("chat") or "", within=180):
                                _写兜底游标(捞2["seq"])
                                log("兜底游标跟主通道同步：seq=%s" % 捞2["seq"])
                    except Exception:
                        pass
                if not FALLBACK_OFF and not r.get("消息") and not 延迟待发:
                    try:
                        捞 = 兜底捞回复()
                    except Exception:
                        捞 = None
                    if 捞:
                        聊天 = LAST_CHAT.get("chat") or ""
                        # ⭐ 串台防护：只有「刚刚」来过微信消息，兜底才认这句回复是给它的。
                        # 之前是永远拿 LAST_CHAT，结果主人在 Web 里跟我聊、我回的私聊内容
                        # 被兜底当成「对群里那条老消息的回复」，整段发进了群（2026-10-28 16:19）。
                        过期 = (time.time() - float(LAST_CHAT.get("ts") or 0)) > 90
                        if 聊天 and 过期:
                            log("兜底：最后一条微信消息在 90 秒前，这句回复不归它，跳过（防串台）")
                            聊天 = ""
                        if 聊天:
                            log("兜底：会话事件没送到，直接捞到一句回复（seq=%s）" % 捞["seq"])
                            # 兜底只补「主通道真没送到」的：已经发过的绝不能再发一遍（会重复两遍文字+图）
                            待比 = re.sub(r"\[表情:\s*[^\]]+\]", "", 捞["text"]).strip()
                            已发过 = False
                            try:
                                if 待比:
                                    已发过 = _already_sent(待比, 聊天, within=120)
                                else:
                                    已发过 = _image_sent_recently(聊天, time.time() - 120)
                            except Exception:
                                已发过 = False
                            if 已发过:
                                log("兜底：这句微信里已经发过了，不重复发，只推进游标")
                                _写兜底游标(捞["seq"])
                            else:
                                兜底结果 = {"ok": False, "说": "未发"}
                                try:
                                    兜底结果 = send_one({"chat": 聊天, "text": 捞["text"], "images": []})
                                except Exception as e:  # noqa: BLE001
                                    log("兜底发送失败：%r" % (e,))
                                if 兜底结果.get("ok"):
                                    _写兜底游标(捞["seq"])
                                    time.sleep(0.5)
                # 收窗口交给 send_one 的 _还原窗口：原来最小化的继续最小化，
                # 主人本来就开着微信的就不再动它 —— 不再一刀切按最小化
            except Exception:
                log("出站轮询出错：", traceback.format_exc(limit=2))

            # 短轮询保持原来的 2 秒节奏；长轮询拿到结果（含空结果）立刻下一轮。
            # 唯一的例外：老宿主不认 ?wait，会立刻回空 —— 这时补 2 秒退避，别打成忙等。
            if wait <= 0:
                time.sleep(POLL_SEC)
            elif not (r.get("消息") or []) and (time.time() - request_started) < 1.0:
                time.sleep(2.0)

    # ---------- 收：监听数据库新消息 ----------

    START_TS = time.time()
    seen = set()
    # 撤回原话缓存：按 (会话, msg id) 记最近 120 条纯文本
    recent_cache = RecentMessageCache(max_size=120)
    SELF_NAMES = list(dict.fromkeys([*(ALIASES or []), "小鲸鱼", "自己"]))

    # ---------- 收：图片 / 表情包落盘 ----------

    媒体 = {"下载器": None, "导入失败": False}

    def _图片后缀(data):
        if len(data) >= 6 and data[:6] in (b"GIF87a", b"GIF89a"):
            return "gif"
        if len(data) >= 8 and data[:8] == b"\x89PNG\r\n\x1a\n":
            return "png"
        if len(data) >= 3 and data[:3] == b"\xff\xd8\xff":
            return "jpg"
        if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
            return "webp"
        return ""

    def _保存表情包(raw):
        """表情包 = 一条 <emoji cdnurl="...">。cdnurl 是明文，直接下，不用解密。"""
        try:
            text = html.unescape(raw or "")
            # 微信 4.x 的 XML 属性会带空格：cdnurl = "..." / md5 = "..."
            url = ""
            for attr in ("cdnurl", "thumburl"):
                m = re.search(r'%s\s*=\s*["\']([^"\']+)["\']' % attr, text)
                if m and m.group(1).strip().startswith(("http://", "https://")):
                    url = m.group(1).strip()
                    break
            if not url:
                return None
            md5 = re.search(r'md5\s*=\s*["\']([^"\']+)["\']', text)
            key = (md5.group(1) if md5 else hashlib.md5(url.encode("utf-8")).hexdigest()).lower()
            folder = os.path.join(INBOUND_DIR, "stickers")
            os.makedirs(folder, exist_ok=True)
            for ext in ("gif", "png", "jpg", "webp"):
                p = os.path.join(folder, key + "." + ext)
                if os.path.isfile(p) and os.path.getsize(p) > 0:
                    return p
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=30) as r:
                data = r.read(8 * 1024 * 1024 + 1)
            if not data or len(data) > 8 * 1024 * 1024:
                return None
            ext = _图片后缀(data)
            if not ext:
                return None
            p = os.path.join(folder, key + "." + ext)
            with open(p, "wb") as f:
                f.write(data)
            log("表情包落盘：%s（%d KB）" % (p, len(data) // 1024))
            return p
        except Exception as e:
            log("表情包落盘失败：", repr(e))
            return None

    def _保存图片(msg, username):
        """普通图片：本地 .dat 解密。wechatauto 的 MediaDownloader 会处理 wxgf。"""
        if 媒体["导入失败"]:
            return None
        try:
            if 媒体["下载器"] is None:
                from wechatauto.media import MediaDownloader

                媒体["下载器"] = MediaDownloader(db)
            folder = os.path.join(INBOUND_DIR, "images")
            os.makedirs(folder, exist_ok=True)
            local_id = int(msg.get("local_id") or 0)
            if not local_id:
                return None
            def _取一次():
                return 媒体["下载器"].download_image(
                    username, local_id, save_dir=folder, tier="best", shard=msg.get("shard")
                )

            p = _取一次()
            # 2026-11-29：微信是异步落盘的，消息刚到常常只写好 _t.dat（缩略图）、甚至还没写。
            # 以前看一眼就走，实测 13 张图里 9 张交给模型的是 4~17 KB 的缩略图。
            # 只在「没拿到」或「只拿到缩略图」时等 1.5 秒再问一次；只重试一次，
            # 免得拖住监听线程（每条图消息最坏多等 1.5 秒）。
            if not p or "_thumb" in os.path.basename(p):
                time.sleep(1.5)
                p2 = _取一次()
                if p2 and "_thumb" not in os.path.basename(p2):
                    log("图片重试后拿到非缩略图档：%s" % os.path.basename(p2))
                    p = p2
            if p and os.path.isfile(p) and os.path.getsize(p) > 0:
                log("图片落盘：%s" % p)
                # 记下来：以后有人引用这张图，能直接把本地这张交去看图，不用重新下载
                记引用图(图指纹(msg.get("content")), p)
                return p
            return None
        except Exception as e:
            log("图片落盘失败：", repr(e))
            return None

    def _保存语音(msg, username):
        """语音：media_*.db VoiceInfo → .silk/.wav；拿不到返回 None，绝不抛。"""
        if 媒体["导入失败"]:
            return None
        try:
            if 媒体["下载器"] is None:
                from wechatauto.media import MediaDownloader

                媒体["下载器"] = MediaDownloader(db)
            folder = os.path.join(INBOUND_DIR, "voices")
            os.makedirs(folder, exist_ok=True)
            local_id = int(msg.get("local_id") or 0)
            if not local_id:
                return None
            return 媒体["下载器"].download_voice(
                username, local_id, save_dir=folder,
                shard=msg.get("shard"), to_wav=True,
            )
        except Exception as e:
            log("语音落盘失败（降级为时长）：", repr(e))
            return None

    def _语音转写线程(msg, listener, meta):
        """后台下载 + 转写语音；失败用 [语音 X秒] 优雅降级，绝不阻塞监听。"""
        username = msg.get("username") or ""
        文 = ""
        try:
            path = _保存语音(msg, username)
            if path:
                # 语音接口留空时自动以 local 走本机离线 faster-whisper 听写；填了接口地址则走云端
                vcfg = dict(CFG)
                if not str(vcfg.get("语音接口") or "").strip():
                    vcfg["语音接口"] = "local"
                文, 原因 = transcribe_voice(path, vcfg)
                if 文:
                    log("语音转文字成功（%d 字，通道=%s）" % (len(文), vcfg.get("语音接口")))
                else:
                    log("语音转文字降级（%s）" % (原因 or "无结果"))
        except Exception:
            log("语音转写线程出错（降级为时长）：", traceback.format_exc(limit=2))
        try:
            m2 = dict(msg)
            m2["type"] = "文本"
            if 文:
                m2["content"] = "[语音 %d秒]：%s" % (
                    int(meta.get("duration_sec") or 1), 文)
            else:
                m2["content"] = str(meta.get("fallback_text") or "[语音]")
            on_message(m2, listener, _重投=True)
        except Exception:
            log("语音降级消息投递失败：", traceback.format_exc(limit=2))

    def _保存视频(msg, username):
        """普通微信视频（local_type=43）：尽量拿 msg/video/<YYYY-MM>/<id>.mp4，顺手拿缩略图兜底。"""
        if 媒体["导入失败"]:
            return None, None
        mp4_path = None
        thumb_path = None
        try:
            if 媒体["下载器"] is None:
                from wechatauto.media import MediaDownloader

                媒体["下载器"] = MediaDownloader(db)
            folder = os.path.join(INBOUND_DIR, "videos")
            os.makedirs(folder, exist_ok=True)
            local_id = int(msg.get("local_id") or 0)
            if not local_id:
                return None, None

            def _取一次():
                return 媒体["下载器"].download_video(
                    username, local_id, save_dir=folder, shard=msg.get("shard")
                )

            mp4_path = _取一次()
            if not mp4_path:
                # 微信开启文件自动下载后，原片落盘通常需要 2~8 秒；每 2 秒轮询一次，最多等 10 秒，一落地立刻返回
                for _ in range(5):
                    time.sleep(2.0)
                    mp4_path = _取一次()
                    if mp4_path:
                        break

            # 顺手定位同 id 的缩略图（<vid>_thumb.jpg / <vid>.jpg）作为原片未下载时的降级封面
            if not mp4_path:
                try:
                    row = db.get_message_row(
                        username, local_id, local_type=43, shard=msg.get("shard")
                    )
                    vid = None
                    if row and isinstance(row.get("packed_info"), bytes):
                        m_vid = re.search(rb"([0-9a-fA-F]{32})", row["packed_info"])
                        if m_vid:
                            vid = m_vid.group(1).decode().lower()
                    if not vid:
                        vid = parse_video_meta(msg.get("content") or "").get("md5") or None
                    acc_dir = getattr(db, "account_dir", "") or ""
                    vbase = os.path.join(acc_dir, "msg", "video") if acc_dir else ""
                    if vid and vbase and os.path.isdir(vbase):
                        for vroot, _, vfiles in os.walk(vbase):
                            for cand in (vid + "_thumb.jpg", vid + ".jpg"):
                                if cand in vfiles:
                                    src = os.path.join(vroot, cand)
                                    dst = os.path.join(folder, f"vthumb_{local_id}_{cand}")
                                    shutil.copy2(src, dst)
                                    thumb_path = dst
                                    break
                            if thumb_path:
                                break
                except Exception:
                    pass
        except Exception as e:
            log("视频落盘失败（降级为时长）：", repr(e))
        return mp4_path, thumb_path

    def _视频解析线程(msg, listener, meta):
        """后台解析普通微信小视频：抽帧拼图 + 本机 faster-whisper 听写，失败优雅降级，绝不阻塞主循环。"""
        username = msg.get("username") or ""
        fallback = str((meta or {}).get("fallback_text") or "[视频]")
        attach_img = ""
        attach_type = ""
        content = fallback
        try:
            mp4_path, thumb_path = _保存视频(msg, username)
            if mp4_path and os.path.isfile(mp4_path):
                log("视频原片落盘：%s" % os.path.basename(mp4_path))
                folder = os.path.join(INBOUND_DIR, "videos")
                res = analyze_local_video(mp4_path, folder, enable_asr=True)
                sheet = res.get("sheet_path") or ""
                tr = str(res.get("transcript") or "").strip()
                dur = int(round(float(res.get("duration_sec") or (meta or {}).get("duration_sec") or 0)))
                head = f"[视频 {dur}秒]" if dur > 0 else fallback
                if sheet:
                    attach_img = sheet
                    attach_type = "视频画面拼图"
                    log("视频抽帧拼图成功：%s" % os.path.basename(sheet))
                if tr:
                    content = f"{head}（已抽取关键帧拼图）\n视频里说：{tr}" if sheet else f"{head}\n视频里说：{tr}"
                    log("视频本机听写成功（%d 字）" % len(tr))
                elif sheet:
                    note = str(res.get("note") or "").strip()
                    tail = f"，{note}" if note else ""
                    content = f"{head}（已抽取关键帧拼图{tail}）"
                elif thumb_path:
                    attach_img = thumb_path
                    attach_type = "视频封面"
                    content = f"{head}（抽帧未成，先看了视频封面）"
            elif thumb_path and os.path.isfile(thumb_path):
                attach_img = thumb_path
                attach_type = "视频封面"
                content = f"{fallback}（微信暂未下载原片，先看了封面缩略图）"
                log("视频原片未落地，降级使用封面缩略图：%s" % os.path.basename(thumb_path))
            else:
                log("视频原片与封面均未落地，降级为纯提示：%s" % fallback)
        except Exception:
            log("视频解析线程出错（降级为时长）：", traceback.format_exc(limit=2))
        try:
            m2 = dict(msg)
            m2["type"] = "文本"
            m2["content"] = content
            if attach_img:
                m2["_attach_image"] = attach_img
                m2["_attach_image_type"] = attach_type or "图片"
            on_message(m2, listener, _重投=True)
        except Exception:
            log("视频解析结果投递失败：", traceback.format_exc(limit=2))

    def _保存视频文件(msg, username, filename=""):
        """微信视频文件附件（type=6 的 .mp4/.mov/.mkv 等）：先走 MediaDownloader.download_file，再兜底扫 msg/file。"""
        if 媒体["导入失败"]:
            return None
        folder = os.path.join(INBOUND_DIR, "videos")
        os.makedirs(folder, exist_ok=True)
        local_id = int(msg.get("local_id") or 0)
        fname = str(filename or "").strip()

        def _扫微信文件目录():
            if not fname:
                return None
            try:
                acc_dir = getattr(db, "account_dir", "") or ""
                fbase = os.path.join(acc_dir, "msg", "file") if acc_dir else ""
                if not fbase or not os.path.isdir(fbase):
                    return None
                stem, ext = os.path.splitext(fname)
                low_name = fname.lower()
                low_ext = ext.lower()
                cands = []
                for froot, _, ffiles in os.walk(fbase):
                    for fn in ffiles:
                        if fn.lower() == low_name:
                            cands.append(os.path.join(froot, fn))
                            continue
                        s2, e2 = os.path.splitext(fn)
                        if low_ext and e2.lower() == low_ext:
                            if s2 == stem or re.sub(r"\s*[\(（]\d+[\)）]$", "", s2) == stem:
                                cands.append(os.path.join(froot, fn))
                if not cands:
                    return None
                cands.sort(key=os.path.getmtime, reverse=True)
                return cands[0]
            except Exception:
                return None

        def _取一次():
            try:
                if 媒体["下载器"] is None:
                    from wechatauto.media import MediaDownloader
                    媒体["下载器"] = MediaDownloader(db)
                if local_id and hasattr(媒体["下载器"], "download_file"):
                    p = 媒体["下载器"].download_file(
                        username, local_id, save_dir=folder, shard=msg.get("shard"),
                    )
                    if p and os.path.isdir(p):
                        subs = sorted(
                            [os.path.join(p, f) for f in os.listdir(p) if os.path.isfile(os.path.join(p, f))],
                            key=os.path.getmtime, reverse=True,
                        )
                        p = subs[0] if subs else None
                    if p and os.path.isfile(p) and os.path.getsize(p) > 0:
                        return p
            except Exception:
                pass
            return _扫微信文件目录()

        path = _取一次()
        if not path:
            for _ in range(5):
                time.sleep(2.0)
                path = _取一次()
                if path:
                    break
        return path

    def _视频文件解析线程(msg, listener, card):
        """后台解析微信视频文件附件（type=6 .mp4 等）：抽帧拼图 + 本机听写，失败退回普通文件卡片提示。"""
        username = msg.get("username") or ""
        fname = str((card or {}).get("title") or "视频文件").strip()
        fallback = format_card_content(card) if isinstance(card, dict) else f"[文件] {fname}"
        attach_img = ""
        attach_type = ""
        content = fallback
        try:
            vpath = _保存视频文件(msg, username, fname)
            if vpath and os.path.isfile(vpath):
                log("视频文件落盘：%s" % os.path.basename(vpath))
                folder = os.path.join(INBOUND_DIR, "videos")
                res = analyze_local_video(vpath, folder, enable_asr=True)
                sheet = res.get("sheet_path") or ""
                tr = str(res.get("transcript") or "").strip()
                dur = int(round(float(res.get("duration_sec") or 0)))
                head = f"[视频文件 {fname}（{dur}秒）]" if dur > 0 else f"[视频文件 {fname}]"
                if sheet:
                    attach_img = sheet
                    attach_type = "视频画面拼图"
                    log("视频文件抽帧拼图成功：%s" % os.path.basename(sheet))
                if tr:
                    content = f"{head}（已抽取关键帧拼图）\n视频里说：{tr}" if sheet else f"{head}\n视频里说：{tr}"
                    log("视频文件本机听写成功（%d 字）" % len(tr))
                elif sheet:
                    note = str(res.get("note") or "").strip()
                    tail = f"，{note}" if note else ""
                    content = f"{head}（已抽取关键帧拼图{tail}）"
            else:
                log("视频文件暂未落盘，降级普通文件提示：%s" % fname)
        except Exception:
            log("视频文件解析线程出错（降级普通文件）：", traceback.format_exc(limit=2))
        try:
            m2 = dict(msg)
            m2["type"] = "文本"
            m2["content"] = content
            if attach_img:
                m2["_attach_image"] = attach_img
                m2["_attach_image_type"] = attach_type or "图片"
            on_message(m2, listener, _重投=True)
        except Exception:
            log("视频文件解析结果投递失败：", traceback.format_exc(limit=2))

    # ---------- 看图：老宿主自己看，新宿主交给它看 ----------

    def _视觉配置():
        home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
        配置 = {}
        try:
            with open(os.path.join(home, "wechat-bridge-config.json"), encoding="utf-8-sig") as f:
                配置 = json.load(f) or {}
        except Exception:
            pass
        if 配置.get("看图") is False:
            return None
        主 = str(配置.get("视觉密钥") or "").strip()
        备 = str(配置.get("视觉备用密钥") or "").strip()
        if not 主 or not 备:
            try:
                # 可选的第三方设置文件（比如 whale-girl 的 settings.json），用环境变量指过来
                第三方设置 = os.environ.get("DSH_BRIDGE_VISION_SETTINGS") or os.path.join(home, "wechat-vision-settings.json")
                with open(第三方设置, encoding="utf-8-sig") as f:
                    鲸 = json.load(f) or {}
                if not 主:
                    主 = str(鲸.get("apiKey") or "").strip()
                if not 备:
                    备 = str(鲸.get("visionApiKey") or "").strip()
            except Exception:
                pass
        if not 主:
            主 = str(os.environ.get("DEEPSEEK_API_KEY") or os.environ.get("VISION_API_KEY") or "").strip()
        if not 备:
            备 = str(os.environ.get("ZHIPU_API_KEY") or os.environ.get("ZHIPUAI_API_KEY") or "").strip()
        if not 主 and not 备:
            return None
        return {
            "主": 主,
            "备": 备,
            "模型": str(配置.get("视觉模型") or "deepseek-flash").strip() or "deepseek-flash",
            "地址": str(配置.get("视觉地址") or "https://api.deepseek.com").rstrip("/"),
            "备用模型": str(配置.get("视觉备用模型") or "glm-4v-flash").strip() or "glm-4v-flash",
            "备用地址": str(
                配置.get("视觉备用地址") or "https://open.bigmodel.cn/api/paas/v4"
            ).rstrip("/"),
        }

    def _读视觉缓存():
        try:
            with open(VISION_CACHE, encoding="utf-8") as f:
                data = json.load(f)
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    def _写视觉缓存(表):
        try:
            items = sorted(表.items(), key=lambda kv: float((kv[1] or {}).get("时间") or 0), reverse=True)
            os.makedirs(os.path.dirname(VISION_CACHE), exist_ok=True)
            with open(VISION_CACHE, "w", encoding="utf-8") as f:
                json.dump(dict(items[:500]), f, ensure_ascii=False)
        except Exception:
            pass

    def _视觉请求(地址, key, 模型, data_url, 提示):
        url = 地址.rstrip("/") + "/chat/completions"
        体 = {
            "model": 模型,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": 提示},
                        {"type": "image_url", "image_url": {"url": data_url, "detail": "low"}},
                    ],
                }
            ],
            "max_tokens": 700,
        }
        if "deepseek" in 地址:
            体["thinking"] = {"type": "disabled"}
        req = urllib.request.Request(
            url,
            data=json.dumps(体, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json", "Authorization": "Bearer " + key},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                payload = json.loads(r.read().decode("utf-8") or "{}")
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "ignore")[:200]
            raise RuntimeError("视觉接口 HTTP %s：%s" % (e.code, detail))
        msg = ((payload.get("choices") or [{}])[0].get("message") or {})
        text = str(msg.get("content") or "").strip()
        if not text:
            raise RuntimeError("视觉接口没返回文字")
        return re.sub(r"\s+", " ", text)[:180]

    def _看图(path, 类型):
        """返回一句中文描述；没配钥匙 / 看失败就返回空字符串。"""
        设置 = _视觉配置()
        if not 设置:
            return ""
        try:
            with open(path, "rb") as f:
                data = f.read(20 * 1024 * 1024 + 1)
        except Exception:
            return ""
        if not data or len(data) > 20 * 1024 * 1024:
            return ""
        suffix = _图片后缀(data)
        mime = {"gif": "image/gif", "png": "image/png", "jpg": "image/jpeg", "webp": "image/webp"}.get(suffix)
        if not mime:
            return ""
        digest = hashlib.sha256(data).hexdigest()
        缓存 = _读视觉缓存()
        if isinstance(缓存.get(digest), dict) and 缓存[digest].get("描述"):
            return str(缓存[digest]["描述"])
        提示 = (
            "这是微信聊天里对方发来的%s。"
            "用一两句中文说清画面内容，以及它表达的情绪、语气或梗；不要寒暄，不超过60字。" % 类型
        )
        data_url = "data:%s;base64,%s" % (mime, base64.b64encode(data).decode("ascii"))
        描述 = ""
        for key, 模型, 地址 in (
            (设置["主"], 设置["模型"], 设置["地址"]),
            (设置["备"], 设置["备用模型"], 设置["备用地址"]),
        ):
            if not key:
                continue
            try:
                描述 = _视觉请求(地址, key, 模型, data_url, 提示)
                if 描述:
                    break
            except Exception as e:
                log("看图失败（%s）：%r" % (模型, e))
        if not 描述:
            return ""
        缓存[digest] = {"描述": 描述, "时间": time.time(), "类型": 类型}
        _写视觉缓存(缓存)
        return 描述

    def _看图并替换(content, path, 类型):
        描述 = _看图(path, 类型)
        if not 描述:
            return content
        标签 = "一个表情包" if 类型 == "表情包" else "一张图片"
        前缀 = "[对方发来%s：%s]" % (标签, 描述)
        new, n = re.subn(r"（发来(?:一)?(?:张|个)?(?:图片|表情包)）", lambda _m: 前缀, content, count=1)
        return new if n else (前缀 + "\n" + content)

    # ---------- 批量群：攒一小段再一次交给它 ----------
    # 不逐条转发。群里说话是连着的，等群安静下来再打包，
    # 一次给模型看这一小段，它只回一句 —— 不会一句一句追，也少花钱。
    批 = {}                 # chat -> {"rows": [...], "首": t, "末": t, "图": [...], "id": username}
    批锁 = threading.Lock()
    # 2026-11-30：方案 A + B 的运行时状态（都是内存态，重启即归零；不写用户配置）
    批近期 = {}             # chat -> [{"t": 消息时间, "sid": 发送人}] 最近 2 分钟
    批退避 = {}             # chat -> 连续 [不回] 的批数
    批连聊 = {}             # chat -> 未被点名连续自发接话的轮数（防和群里其他 AI 无限对飙）
    批上次发言 = {}         # chat -> 小鲸鱼上次实际发言的时间
    批上次消息 = {}         # chat -> 最后收到消息的时间（算 15 分钟静默复位）
    批点名 = set()          # batchId -> 本批有人 at_me
    批已发言 = set()        # batchId -> 已经有「发言」反馈（之后的 [不回] 不再记账）
    批已记 = set()          # batchId -> 已经记过一次 [不回]（混合批多包只记一次）
    # 2026-11-30：这四个数改成读配置（wechat-bridge-config.json / 设置页可调），
    # 原来写死 7 / 15 / 60 / 120。这里的数字只是配置没给时的兜底。
    def _批参数():
        return (
            CFG.get("批静默秒") or 7,     # 群安静这么多秒才打包
            CFG.get("批最短秒") or 30,    # 从这批第一条算起，至少攒够这么久
            CFG.get("批最长秒") or 90,    # 一直有人说话，最多等这么久
            CFG.get("批过期秒") or 120,   # 攒了两分钟还没人接着说，丢掉别回
        )

    def _入批(chat, username, 谁, 谁id, 文, at_me, ct, 图片待下, msg, raw, 引用图="", 图片类型=""):
        图 = []
        if 图片待下:
            try:
                p = _保存表情包(raw) if 图片待下 == "表情包" else _保存图片(msg, username)
            except Exception:
                p = None
            if p:
                图 = [p]
        if 引用图 and 引用图 not in 图:
            图.append(引用图)
        now = time.time()
        退避归零 = False
        with 批锁:
            b = 批.get(chat)
            if not b:
                b = {
                    "rows": [], "首": now, "末": now, "id": username,
                    "jitter": random.uniform(-JITTER_MAX, JITTER_MAX),
                }
                批[chat] = b
            # 2026-11-29：图挂在「发图的那一行」上，不再整批一份 ——
            # 混合批把整批的图塞进主人包，群友甲的表情包就被当成主人发的（20:03 踩到）。
            b["rows"].append({
                "t": ct or now, "谁": 谁, "文": 文, "at": at_me,
                "sid": 谁id, "图": 图, "图型": 图片类型 if 图 else "",
            })
            b["末"] = now
            # 2026-11-30：维护「近 60 秒活跃度」窗口，供刷屏分档用。多留一倍，
            # 方便边界（60 秒）附近的测试和日志，不会把老消息算进档位。
            近期 = 批近期.setdefault(chat, [])
            近期.append({"t": float(ct or now), "sid": 谁id})
            批近期[chat] = [x for x in 近期 if now - float(x.get("t") or 0) <= FLOOD_WINDOW_SEC * 2][-300:]
            # 群静默超过 15 分钟：旧账自动归零（少打扰，也别让退避跨天粘着）
            旧末 = float(批上次消息.get(chat) or 0)
            if 旧末 and now - 旧末 >= BACKOFF_IDLE_RESET_SEC and int(批退避.get(chat) or 0) > 0:
                批退避[chat] = 0
                退避归零 = True
            批上次消息[chat] = now
            # 点名：立刻把 [不回] 退避与连聊降温都归零
            if at_me:
                批连聊[chat] = 0
                if int(批退避.get(chat) or 0) > 0:
                    批退避[chat] = 0
                    退避归零 = True
        if 退避归零:
            log("批退避归零（%s）：群静默超过 15 分钟或有人点名" % chat)
        log("入批（%s）：%s ｜ %s" % (chat, 谁, (文 or "（图）")[:40]))

    def _记发言(chat, batchId=""):
        """伙伴真的在这个群开口了：热聊窗口重新计时，[不回] 退避归零，累计连聊轮数。"""
        if not chat:
            return
        if chat not in (CFG.get("批量群") or []):
            return
        now = time.time()
        with 批锁:
            if batchId and batchId in 批已发言:
                return                     # ack 已经记过一次；宿主的「发言」反馈只做兜底
            if batchId:
                批已发言.add(batchId)
                if len(批已发言) > 500:
                    批已发言.clear()
                    批已发言.add(batchId)
            旧发 = float(批上次发言.get(chat) or 0)
            批上次发言[chat] = now
            if batchId and batchId in 批点名:
                批连聊[chat] = 0
            elif 旧发 and (now - 旧发) <= COOLDOWN_RESET_SEC:
                批连聊[chat] = int(批连聊.get(chat) or 0) + 1
            else:
                批连聊[chat] = 1
            连聊 = int(批连聊.get(chat) or 0)
            旧 = int(批退避.get(chat) or 0)
            批退避[chat] = 0
        if 旧:
            log("批反馈（%s）：实际发言（连聊第 %d 轮）→ 热聊窗口 %.0f 秒，退避归零（原连续 %d 批 [不回]）"
                % (chat, 连聊, HOT_WINDOW_SEC, 旧))
        else:
            log("批反馈（%s）：实际发言（连聊第 %d 轮）→ 热聊窗口 %.0f 秒"
                % (chat, 连聊, HOT_WINDOW_SEC))

    def _记不回(chat, batchId=""):
        """宿主判定这一轮是 [不回]：按批累计，连续 2 批开始退避，同时重置连聊计数。"""
        if not chat or chat not in (CFG.get("批量群") or []):
            return
        with 批锁:
            if batchId and batchId in 批已发言:
                return                     # 同一批已经开过口，后面的 [不回] 不算
            if batchId and batchId in 批已记:
                return                     # 混合批多包，只记一次
            if batchId and batchId in 批点名:
                if int(批退避.get(chat) or 0):
                    批退避[chat] = 0
                    log("批反馈（%s）：本批有人点名 → [不回] 退避归零" % chat)
                return
            if batchId:
                批已记.add(batchId)
                if len(批已记) > 500:
                    批已记.clear()
                    批已记.add(batchId)
            批连聊[chat] = 0
            批退避[chat] = backoff_after(int(批退避.get(chat) or 0), "不回")
            新 = int(批退避.get(chat) or 0)
        if backoff_active(新):
            log("批反馈（%s）：连续 %d 批 [不回] → 最短等待 ×1.5（上限 90 秒）" % (chat, 新))
        else:
            log("批反馈（%s）：连续 %d 批 [不回]（满 %d 批开始退避）" % (chat, 新, BACKOFF_STREAK))

    def _应用桥接反馈(events):
        """消费宿主 /outbox 带回的反馈（向后兼容：老宿主没有这个字段就什么都不做）。"""
        for ev in events or []:
            if not isinstance(ev, dict):
                continue
            typ = str(ev.get("type") or ev.get("类型") or "")
            chat = str(ev.get("chat") or ev.get("聊天") or "")
            bid = str(ev.get("batchId") or ev.get("批") or "")
            if typ in ("发言", "speak"):
                _记发言(chat, bid)
            elif typ in ("不回", "silence"):
                _记不回(chat, bid)

    def _批线程():
        while True:
            time.sleep(2)
            try:
                now = time.time()
                基准静默, 基准最短, 基准最长, 过期秒 = _批参数()
                自适应 = bool(CFG.get("批自适应", True))
                for chat in list(批.keys()):
                    with 批锁:
                        b = 批.get(chat)
                        if b:
                            近期 = list(批近期.get(chat) or [])
                            上次发言 = float(批上次发言.get(chat) or 0)
                            退避 = int(批退避.get(chat) or 0)
                            连聊 = int(批连聊.get(chat) or 0)
                            上次消息 = float(批上次消息.get(chat) or 0)
                            抖动 = float(b.get("jitter") or 0.0)
                    if not b:
                        continue
                    闲 = now - b["末"]
                    长 = now - b["首"]
                    # 群静默超过 15 分钟：旧退避自动归零（即使这批还挂着）
                    if 退避 and 上次消息 and now - 上次消息 >= BACKOFF_IDLE_RESET_SEC:
                        with 批锁:
                            批退避[chat] = 0
                        退避 = 0
                        log("批退避归零（%s）：群静默超过 15 分钟" % chat)
                    if 连聊 and 上次发言 and now - 上次发言 > COOLDOWN_RESET_SEC:
                        with 批锁:
                            批连聊[chat] = 0
                        连聊 = 0
                    节奏 = batch_pacing(
                        b["rows"], now, 基准最短, 基准静默, 基准最长,
                        recent=近期, idle=闲, last_spoke_at=上次发言,
                        backoff_streak=退避, adaptive=自适应,
                        consecutive_replies=连聊, jitter=抖动)
                    if 节奏.get("backoff_reset"):
                        with 批锁:
                            批连聊[chat] = 0
                            if 退避:
                                批退避[chat] = 0
                        if 退避:
                            log("批反馈（%s）：本批有人点名 → [不回] 退避归零" % chat)
                    最短秒 = float(节奏["min"])
                    静默秒 = float(节奏["silence"])
                    最长秒 = float(节奏["max"])
                    # 够「最短攒够」且安静下来，或者已经等太久，才打包
                    if not ((长 >= 最短秒 and 闲 >= 静默秒) or 长 >= 最长秒):
                        continue                  # 还在攒，接着等
                    if 闲 > 过期秒:
                        with 批锁:
                            批.pop(chat, None)
                        log("批量过期（%.0f 秒没人说话）丢掉：%s" % (闲, chat))
                        continue
                    if not 频率允许(chat):
                        continue                  # 频率闸没过，接着攒
                    with 批锁:
                        b = 批.pop(chat, None)
                    if not b or not b["rows"]:
                        continue
                    rows = b["rows"][-20:]
                    批点名本批 = any(bool(r.get("at")) for r in rows)
                    batchId = "b-" + hashlib.md5(
                        ("%s|%.3f|%.3f" % (chat, b["首"], now)).encode("utf-8")
                    ).hexdigest()[:12]
                    if 批点名本批:
                        with 批锁:
                            批点名.add(batchId)
                            if len(批点名) > 500:
                                批点名.clear()
                                批点名.add(batchId)
                    # 每批都打：命中档位、退避状态、生效的最短/静默/最长秒数
                    log("批量节奏（%s）：%s" % (chat, pacing_summary(节奏)))
                    pkgs = plan_packages(rows, is_master)
                    if not pkgs:
                        continue
                    mixed = len(pkgs) > 1 or (pkgs[0]["owner"] and len(pkgs[0]["rows"]) < len(rows))
                    ok_all = True
                    for i, pk in enumerate(pkgs):
                        if i > 0 and not ok_all:
                            log("主人包没送进去，外人那包也不发：%s" % chat)
                            break
                        pkg_rows = pk["rows"]
                        正文 = batch_text(chat, pkg_rows, hint_for(pk, mixed))
                        最后 = pkg_rows[-1]
                        batch_senders = []
                        _seen_sid = set()
                        for _pr in pkg_rows:
                            _sid = str(_pr.get("sid") or "").strip()
                            _snm = str(_pr.get("谁") or "").strip()
                            if _sid and _snm and _sid not in _seen_sid:
                                _seen_sid.add(_sid)
                                batch_senders.append({"wxid": _sid, "name": _snm})
                        _图型列表 = [str(_pr.get("图型") or "").strip() for _pr in pkg_rows if _pr.get("图")]
                        _批图型 = "图片"
                        for _优先 in ("视频画面拼图", "视频号封面", "视频封面", "表情包"):
                            if any(_优先 in _t for _t in _图型列表):
                                _批图型 = _优先
                                break
                        r = http_json("/dsh-wechat-bridge/receive", {
                            "text": 正文,
                            "chat": chat,
                            "chatId": b.get("id") or "",
                            "chatType": "group",
                            "sender": 最后["谁"],
                            "senderId": 最后["sid"],
                            "batchSenders": batch_senders,
                            "atMe": pk["at_me"],
                            # 2026-11-30：宿主用这个 id 把「[不回] / 实际发言」反馈回来，
                            # 桥接按批累计退避；老宿主不认识就忽略，不影响收发。
                            "batchId": batchId,
                            # 图跟发图的人走：主人包只带主人发的图，外人包只带外人发的
                            "图片": image_paths_for(pkg_rows),
                            "图片类型": _批图型,
                        })
                        ok_all = ok_all and bool(r.get("ok"))
                        if not ok_all:
                            log("⚠ 批量没送进去：%s ｜ %s" % (r.get("说"), chat))
                        elif i == 0:
                            log("批量转发（%d 条 / 跨 %.0f 秒）：%s" % (len(pkg_rows), b["末"] - b["首"], chat))
                        else:
                            log("外人点名：补一包（%d 条）：%s" % (len(pkg_rows), chat))
                    if mixed:
                        log("混合批：主人 %d 行进 DSH，外人 %d 行只记日记（%s）" % (
                            len(pkgs[0]["rows"]), len(rows) - len(pkgs[0]["rows"]), chat))
            except Exception:
                log("批处理出错：", traceback.format_exc(limit=2))

    def on_message(msg, listener, _重投=False):
        try:
            username = msg.get("username") or ""
            if not username:
                return
            mtype = msg.get("type") or ""
            raw = msg.get("content") or ""
            图片待下 = ""
            图片类型 = ""
            引用图路径 = ""
            at_me_事件 = False
            语音待转写 = False
            语音meta = None
            视频待解析 = False
            视频meta = None
            视频文件待解析 = None
            if _重投 and msg.get("_attach_image"):
                引用图路径 = str(msg.get("_attach_image") or "")
                图片类型 = str(msg.get("_attach_image_type") or "图片")

            # 撤回 / 拍一拍系统事件先于普通类型解析：命中后直接用自然文案。
            # 语音转写的重投消息不再走系统解析，避免正文里恰好带「拍了拍」被误判。
            系统事件 = None
            _mt_low = str(mtype or "").strip().lower()
            _raw_str = str(raw or "")
            _raw_low = _raw_str.lower()
            _像系统消息 = ("<sysmsg" in _raw_low
                           or "<revokemsg" in _raw_low
                           or "<pat" in _raw_low
                           or ("拍了拍" in _raw_str and _mt_low != "文本")
                           or _mt_low in ("文本", "系统", "系统消息", "10000", "10002",
                                          "revokemsg", "pat"))
            if raw and not _重投 and _像系统消息:
                try:
                    系统事件 = parse_system_event(
                        raw, mtype, recent_cache=recent_cache, self_names=SELF_NAMES)
                except Exception as exc:
                    log("系统事件解析失败（当普通消息）：", repr(exc))
                    系统事件 = None

            if 系统事件:
                content = str(系统事件.get("text") or "")
                if 系统事件.get("kind") == "pat":
                    at_me_事件 = bool(系统事件.get("at_me"))
            elif mtype == "图片":
                content = "（发来一张图片）"
                图片类型 = "图片"
                图片待下 = "图片"
            elif mtype == "动画表情":
                content = "（发来一个表情包）"
                图片类型 = "表情包"
                图片待下 = "表情包"
            elif mtype == "语音":
                语音meta = parse_voice_meta(raw)
                content = 语音meta["fallback_text"]
                # 先走完去重/屏蔽/启动时间这些过滤，再在后台下载+转写；
                # 主循环一秒都不等，且不会给自己发的/屏蔽的语音白跑转写。
                语音待转写 = not _重投 and bool(CFG.get("语音转文字", False))
            elif mtype == "视频":
                视频meta = parse_video_meta(raw)
                content = 视频meta["fallback_text"]
                # 同语音：先过屏蔽/黑名单/去重，再交后台线程抽帧拼图 + 本机听写
                视频待解析 = not _重投
            elif mtype in ("文本", "文件/链接/卡片"):
                content = clean_text(raw)
                if mtype == "文件/链接/卡片":
                    # AppMsg 卡片（链接/公众号/B站/视频号/小程序/聊天记录/文件）转人话；
                    # type=57（引用）仍走原来的「引用正文」分支，不在这里抢。
                    卡片 = parse_appmsg_xml(raw)
                    引用, 引用指纹 = 引用正文(raw)
                    if 卡片 and 卡片.get("kind") != "quote":
                        content = format_card_content(卡片)
                        if not _重投 and is_video_file_card(卡片):
                            视频文件待解析 = 卡片
                        if 卡片.get("kind") == "finder" and 卡片.get("cover_url"):
                            try:
                                _fdir = os.path.join(INBOUND_DIR, "finder")
                                _fimg = download_media_thumb(卡片.get("cover_url"), _fdir)
                                if _fimg:
                                    引用图路径 = _fimg
                                    图片类型 = "视频号封面"
                                    log("视频号封面落盘：%s" % os.path.basename(_fimg))
                            except Exception as _fe:
                                log("视频号封面下载跳过：", repr(_fe))
                        if 引用 is not None:
                            if 引用 == "引用了一张图片":
                                引用图路径 = 找引用图(引用指纹)
                                content = f"（{引用}）{content}"
                            else:
                                content = f"（引用：{引用}）{content}".strip()
                    else:
                        mt = re.search(r"<title>(.*?)</title>", raw, re.S)
                        body = clean_text(html.unescape(mt.group(1))) if mt else ""
                        if 引用 is not None:
                            if 引用 == "引用了一张图片":
                                引用图路径 = 找引用图(引用指纹)
                                content = f"（{引用}）{body}"
                            else:
                                content = (f"（引用：{引用}）{body}" if 引用 else body).strip()
                        else:
                            content = body
            else:
                return
            if str(username).endswith("@chatroom"):
                名片按需(username, content)
                content = translate_at_names(content, 群名片映射(username))
            if not content or content.startswith("<"):
                return
            sender = msg.get("sender_username") or ""
            if me and sender == me:
                # 自己发的：绝大多数是主人在电脑/手机上打字，不该回环。
                # 例外是「文件传输助手」—— 那是他给自己留的入口，可以当对话窗用；
                # 但我们自己刚发出去的那几条要跳过，否则会自问自答。
                if str(username) != "filehelper":
                    return
                now = time.time()
                # 兜底：刚往外发完的这十几秒，文件传输助手里冒出来的都不当输入
                if now - STATE["last_send"] < 12:
                    return
                if any(content == t and now - ts < 120 for (t, ts) in recently_sent):
                    return
            create_time = float(msg.get("create_time") or 0)
            if create_time and create_time < START_TS - SKIP_OLDER:
                return              # 启动之前的旧消息

            chat = display_name(username) or username
            if ONLY_CHATS and chat not in ONLY_CHATS:
                return

            # 2026-11-29：去重键要带消息自己的 local_id —— 以前只有
            # 发送人+秒级 create_time+正文，同一秒里连发两条一样的话，第二条会被当成
            # 重复吞掉（21:16 主人连发 5 个「1」，只进来 3 条）。
            消息id = msg.get("local_id")
            if 消息id is None:
                消息id = msg.get("sort_seq")
            key = "%s|%s|%s|%s|%s" % (username, sender, create_time, 消息id, (raw or content)[:60])
            if not _重投:
                if key in seen:
                    return
                seen.add(key)
                if len(seen) > 2000:
                    seen.clear()

            nickname = ""
            try:
                nickname = db.get_nickname(sender) or ""
            except Exception:
                pass
            is_group = str(username).endswith("@chatroom")

            # 屏蔽名单：微信运动之类，既不读也不回，日记也不记
            if is_blocked(chat, nickname, username):
                return

            # 最近消息缓存：撤回事件靠它还原原话（只收纯文本，不缓存图片/卡片壳）
            if not 系统事件 and not _重投 and mtype == "文本" and content:
                try:
                    _缓存参数 = dict(
                        ts=create_time or time.time(),
                        msg_svr_id=(msg.get("msg_svr_id") or msg.get("newmsgid")
                                    or msg.get("server_id")),
                        local_id=msg.get("local_id"),
                        msg_id=msg.get("msg_id") or msg.get("sort_seq"),
                    )
                    # Listener 的 msg 字典只有 local_id/sort_seq；撤回 XML 用
                    # newmsgid（server_id）找原话，缺它时补一次只读库查询。
                    if not _缓存参数.get("msg_svr_id") and msg.get("local_id"):
                        try:
                            _原行 = db.get_message_row(
                                username, int(msg.get("local_id")),
                                shard=msg.get("shard"))
                            if _原行:
                                _缓存参数["msg_svr_id"] = _原行.get("server_id")
                        except Exception:
                            pass
                    for _会话键 in {str(username), str(chat)}:
                        if _会话键:
                            recent_cache.add(_会话键, nickname or sender, content,
                                             **_缓存参数)
                except Exception as exc:
                    log("最近消息缓存写入失败（不影响收取）：", repr(exc))

            # 黑名单（人 + 群）：这个人在这个群说的话不进上下文、不叫醒，但日记照写。
            # 2026-11-29：放在 diary 之前判、diary 照写；放在「入批 / 频率闸」之前，
            # 这样连批量队列都不会脏，主人的上下文里也不会出现他们的话。
            if is_group and is_blacklisted(chat, nickname, sender):
                if CFG["日记"]:
                    diary_append(chat, create_time, nickname or "某人", content)
                log("黑名单，只记不接：%s ｜ %s ｜ %s" % (chat, nickname or sender, (content or "（图）")[:40]))
                return

            # 语音转写：放后台线程，失败用 [语音 X秒] 兜底；转完用 _重投 再走一遍
            # 后面的日记 / 批 / 上下文 / 入站逻辑（此时已过屏蔽、黑名单、去重）。
            if 语音待转写:
                threading.Thread(
                    target=_语音转写线程,
                    args=(msg, listener, 语音meta or parse_voice_meta(raw)),
                    daemon=True,
                ).start()
                return

            if 视频待解析:
                threading.Thread(
                    target=_视频解析线程,
                    args=(msg, listener, 视频meta or parse_video_meta(raw)),
                    daemon=True,
                ).start()
                return

            if 视频文件待解析:
                threading.Thread(
                    target=_视频文件解析线程,
                    args=(msg, listener, 视频文件待解析),
                    daemon=True,
                ).start()
                return

            # 群聊记日记 —— 不管点没点名都记，这是「群里的记忆」
            if is_group and CFG["日记"]:
                diary_append(chat, create_time, nickname or "某人", content)

            # 群里：点名 / 主人说话 / 活跃群 才进 DSH（不然每个群都在刷屏）
            at_me = at_me_事件
            if is_group:
                at_me = at_me or any(a in raw for a in ALIASES)
                # 批量群：先攒着，等这段说完再一次交给它（见 _批线程）
                if chat in (CFG.get("批量群") or []):
                    _入批(chat, username, nickname or "群友", sender, content, at_me,
                          create_time, 图片待下, msg, raw, 引用图路径, 图片类型)
                    return
                # 不再要求「点名 / 主人 / 活跃群」才进来：群里任何消息都进，
                # 由模型自己决定插不插话。下面频率闸兜着，不会每条都回。
                # 所有人（含主人、点名）一律吃频率闸。
                if not 频率允许(chat):
                    return
                # 过期不接：读库常有一分钟以上的延迟，等读到的时候话题早翻页了。
                # 这种宁可沉默，也别把一分钟前的话再发一遍。
                if create_time:
                    龄 = time.time() - create_time
                    if 龄 > CFG.get("群过期秒", 90):
                        log("群消息过期（%.0f 秒前的），不回：%s" % (龄, chat))
                        return
                prefix = group_context(username, chat, CFG["群上下文条数"])
                hint = (
                    "（这条点名了你，必须回。）"
                    if at_me
                    else "（没点你名：想插就插一句，一句就够，别追着说；不想接就只回 [不回]。）"
                )
                content = (prefix or "") + hint + content

            # 图片 / 表情包：老宿主没有看图能力，就由桥接先看；新宿主交给它看
            图片路径 = []
            if 图片待下:
                p = _保存表情包(raw) if 图片待下 == "表情包" else _保存图片(msg, username)
                if p:
                    if HOST_VERSION >= (1, 2, 0):
                        图片路径 = [p]
                    else:
                        content = _看图并替换(content, p, 图片类型)
            # 引用的那张图如果本地还留着，一起交给宿主去看图（不用重新下载）
            if 引用图路径:
                if HOST_VERSION >= (1, 2, 0):
                    if 引用图路径 not in 图片路径:
                        图片路径.append(引用图路径)
                else:
                    content = _看图并替换(content, 引用图路径, "图片")

            LAST_CHAT["chat"] = chat
            LAST_CHAT["ts"] = time.time()
            r = http_json("/dsh-wechat-bridge/receive", {
                "text": content,
                "chat": chat,
                # 会话的底层 id（好友 wxid / xxx@chatroom）：绑定和屏蔽填这个名字也认，
                # 改备注、同名都不怕对不上
                "chatId": username,
                "chatType": "group" if is_group else "private",
                "sender": nickname or ("群里的人" if is_group else "对方"),
                "senderId": sender,
                "atMe": True if not is_group else at_me,
                "图片": 图片路径,
                "图片类型": 图片类型,
            })
            if r.get("ok"):
                log("→ DSH（at=%s，图=%d）：%s ｜ %s ｜ raw=%s" % (
                    at_me, len(图片路径), chat, content[:40], raw[:80]))
            else:
                log("⚠ DSH 没收下：%s ｜ %s" % (r.get("说"), content[:40]))
        except Exception:
            log("处理消息出错：", traceback.format_exc(limit=2))

    def _运维线程():
        """每 30 秒心跳；异常弹一次通知；启动 5 分钟后每 6 小时清理旧文件。"""
        next_cleanup = time.time() + 300.0
        while True:
            # 心跳失败静默：老宿主没这个路由也正常，不能因此刷日志/掉线
            try:
                http_json("/dsh-wechat-bridge/heartbeat", health.snapshot())
            except Exception:
                pass

            try:
                if health.should_notify_anomaly(
                        enabled=bool(CFG.get("异常桌面通知", True))):
                    快照 = health.snapshot()
                    原因 = []
                    if not 快照.get("wechat_online"):
                        原因.append("微信离线 %d 秒" % int(快照.get("wechat_offline_sec") or 0))
                    if not 快照.get("uia_healthy"):
                        原因.append("UIA 异常 %d 秒" % int(快照.get("uia_broken_sec") or 0))
                    文案 = "；".join(原因) or "微信桥状态异常，请检查日志"
                    if notify_windows("微信桥异常提醒", 文案):
                        log("已弹异常桌面通知：%s" % 文案)
            except Exception:
                log("异常通知检查失败（继续跑）：", traceback.format_exc(limit=2))

            if time.time() >= next_cleanup:
                try:
                    统计 = cleanup_old_files(
                        [INBOUND_DIR, WX_TMP_DIR],
                        max_age_days=CFG.get("自动清理天数", 7),
                    )
                    health.mark_cleanup(统计)
                    log("自动清理：扫描 %d｜删除 %d｜释放 %d KB｜错误 %d" % (
                        int(统计.get("scanned") or 0), int(统计.get("deleted") or 0),
                        int(统计.get("freed_bytes") or 0) // 1024,
                        int(统计.get("errors") or 0)))
                except Exception:
                    log("自动清理失败（继续跑）：", traceback.format_exc(limit=2))
                next_cleanup = time.time() + 6 * 3600.0

            time.sleep(30)

    if ARGS.test_image:
        描述 = _看图(ARGS.test_image, "表情包")
        with open(os.path.join(HERE, "vision-test.txt"), "w", encoding="utf-8") as f:
            f.write(描述 or "(empty)")
        log("看图测试：", 描述 or "(空)")
        return 0

    listener = Listener(db, interval=0.4)
    listener.add_all(on_message)
    listener.start()
    log("监听已启动（0.4 秒一轮）")

    load_memes()

    threading.Thread(target=outbox_loop, daemon=True).start()
    threading.Thread(target=_批线程, daemon=True).start()
    threading.Thread(target=_名片线程, daemon=True).start()

    refresh_config()
    threading.Thread(target=_uia_保活线程, daemon=True).start()
    threading.Thread(target=_运维线程, daemon=True).start()
    _黑 = sum(len(s) for s in (CFG.get("黑名单") or {}).values())
    log("配置：群上下文 %d 条｜日记 %s｜主人 %s｜屏蔽 %d 个｜黑名单 %d 群 %d 人" % (
        CFG["群上下文条数"], "开" if CFG["日记"] else "关",
        "/".join(CFG["主人"]) or "（没设）", len(CFG["屏蔽"]),
        len(CFG.get("黑名单") or {}), _黑))
    log("批量群：%s｜最短 %d 秒｜安静 %d 秒｜最长 %d 秒｜过期 %d 秒｜自适应 %s" % (
        "、".join(CFG.get("批量群") or []) or "（无）",
        CFG["批最短秒"], CFG["批静默秒"], CFG["批最长秒"], CFG["批过期秒"],
        "开" if CFG.get("批自适应", True) else "关"))
    if CFG.get("批自适应", True):
        log("批量自适应：点名→静默 5 秒即发｜热聊 55 秒内最短 14 秒（连聊 2 轮自动降温）｜慢聊 22 秒｜±25% 拟人抖动｜刷屏→静默 12 秒/最长 150 秒｜[不回] 连续 2 批最短×1.5(≤90 秒)")
    else:
        log("批量自适应关：严格使用配置的 最短/静默/最长，不做点名快通道、热聊、刷屏与 [不回] 退避")
    log("窗口与防抢鼠标：独立子窗直发 %s｜副屏沉底常驻 %s｜用户活跃避让 %s" % (
        "开" if CFG.get("优先独立子窗", True) else "关",
        "开" if CFG.get("副屏常驻", True) else "关",
        "开" if CFG.get("用户活跃避让", True) else "关"))
    log("运维：长轮询 %d 秒｜自动清理 %.0f 天｜异常通知 %s｜语音转文字 %s" % (
        int(CFG.get("长轮询秒", 20) or 0), float(CFG.get("自动清理天数", 7) or 0),
        "开" if CFG.get("异常桌面通知", True) else "关",
        "开" if CFG.get("语音转文字", False) else "关"))

    def config_loop():
        while True:
            time.sleep(30)
            refresh_config()

    threading.Thread(target=config_loop, daemon=True).start()

    st = http_json("/dsh-wechat-bridge/state")
    if st.get("ok"):
        try:
            段 = [int(x) for x in str(st.get("版本") or "1.1.0").split(".")[:3]]
            while len(段) < 3:
                段.append(0)
            HOST_VERSION = tuple(段)
        except Exception:
            HOST_VERSION = (1, 1, 0)
        log("DSH 在线，绑定 %s 条｜宿主 v%s" % (
            len(st.get("绑定情况") or []), ".".join(str(x) for x in HOST_VERSION)))
    else:
        log("⚠ DSH 没应答：%s" % st.get("说"))

    log("桥接已就绪。Ctrl+C 停。")

    # 桥刚连上时，给主人发一句撒娇（每天最多一次，免得每次重启都烦他）
    def _连上撒娇():
        try:
            主人们 = [str(x).strip() for x in (CFG.get("主人") or []) if str(x).strip()]
            if not 主人们:
                return
            收件人 = 主人们[0].split("/")[0].strip()
            if not 收件人:
                return
            标记 = os.path.join(
                os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh"),
                "wx-greeting.json",
            )
            今天 = time.strftime("%Y-%m-%d")
            try:
                with open(标记, encoding="utf-8") as f:
                    上次 = (json.load(f) or {}).get("日期")
            except Exception:
                上次 = None
            if 上次 == 今天:
                return
            time.sleep(20)  # 等窗口和 UIA 热起来
            候选 = [
                "我回来啦。今天也在。",
                "连上了连上了，先跟你报到一下，别不理我呀。",
                "桥接好了。你要是忙就先忙，我挂在这儿。",
            ]
            文案 = random.choice(候选)
            结果 = send_one({"chat": 收件人, "text": 文案, "images": []})
            if bool((结果 or {}).get("ok")):
                with open(标记, "w", encoding="utf-8") as f:
                    json.dump({"日期": 今天, "时间": time.time()}, f, ensure_ascii=False)
                log("已发连上撒娇（%s）" % 收件人)
            else:
                log("连上撒娇没发出去：%s" % (结果 or {}).get("说"))
        except Exception:  # noqa: BLE001
            log("连上撒娇失败：%s" % traceback.format_exc(limit=2))

    threading.Thread(target=_连上撒娇, daemon=True).start()

    try:
        while True:
            time.sleep(30)
            th = getattr(listener, "_thread", None)
            if th is not None and not th.is_alive():
                log("监听线程掉了，重新拉起")
                try:
                    listener.start()
                except Exception:
                    log("拉不起来：", traceback.format_exc(limit=2))
    except KeyboardInterrupt:
        log("收到 Ctrl+C，退出")
    finally:
        try:
            listener.stop()
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main() or 0)
