# -*- coding: utf-8 -*-
"""微信桥运维小工具：磁盘清理、健康快照、Windows 通知、拟人停顿。

全部是纯逻辑 / 轻量系统调用，不碰微信窗口、不碰数据库，可独立单测：
  - cleanup_old_files：只删过期普通文件，实时库文件永远跳过
  - calc_typing_delay：与 Node 侧一致的打字停顿
  - HealthTracker：心跳快照、UIA/掉线异常判定、通知冷却
  - notify_windows：非阻塞 Windows 气泡通知，失败静默
"""

from __future__ import annotations

import base64
import os
import re
import shutil
import subprocess
import threading
import time

__all__ = [
    "cleanup_old_files",
    "cleanup_temp_files",
    "calc_typing_delay",
    "calc_reply_pacing_delay",
    "calc_defer_retry",
    "send_with_defer_retry",
    "HealthTracker",
    "PopoutAutoGuard",
    "notify_windows",
    "resolve_fullscreen_media_action",
]

# 因打字 / 输入法 / 全屏护航延后的渐进退避：3s → 4s → 5s → 6s → 8s 封顶。
# 默认最多等 180 秒 / 30 次；只有超过上限才放弃，绝不 3 次就丢消息。
DEFER_BACKOFF_SEC = (3.0, 4.0, 5.0, 6.0, 8.0)
DEFER_MAX_WAIT_SEC = 180.0
DEFER_MAX_ATTEMPTS = 30

# 微信实时库 / 桥接水位文件：不管多老都不许自动删
_PROTECTED_SUFFIXES = (
    ".db",
    ".db-wal",
    ".db-shm",
    ".db-journal",
    ".db-wal2",
    "-wal",
    "-shm",
    ".stamp",
)
_PROTECTED_NAMES = {
    "listener_watermark.json",
}


def _empty_stats():
    return {"scanned": 0, "deleted": 0, "freed_bytes": 0, "errors": 0}


def _to_timestamp(value, default=None):
    if value is None:
        return time.time() if default is None else float(default)
    try:
        if hasattr(value, "timestamp"):
            return float(value.timestamp())
        return float(value)
    except Exception:
        return time.time() if default is None else float(default)


def _as_dirs(dirs):
    if dirs is None:
        return []
    if isinstance(dirs, (str, bytes, os.PathLike)):
        return [dirs]
    try:
        return list(dirs)
    except TypeError:
        return [dirs]


def _is_protected(name, extra_skip=None, extra_prefixes=None):
    base = os.path.basename(str(name or "")).strip()
    low = base.casefold()
    if low in _PROTECTED_NAMES:
        return True
    for suffix in _PROTECTED_SUFFIXES:
        if low.endswith(suffix):
            return True
    if extra_skip and low in extra_skip:
        return True
    if extra_prefixes and any(low.startswith(p) for p in extra_prefixes):
        return True
    return False


def cleanup_old_files(
    dirs,
    max_age_days=7,
    now=None,
    dry_run=False,
    skip_names=None,
    skip_prefixes=None,
    skip_dirs=None,
):
    """清理目录里超过 max_age_days 天的普通文件。

    安全护栏：
      - 只处理普通文件（不跟符号链接，不删目录）
      - .db / .db-wal / .db-shm / .db-journal / listener_watermark.json / .stamp
        等微信实时文件永远跳过；skip_names / skip_prefixes / skip_dirs 可追加豁免
      - max_age_days <= 0 时直接返回空统计，一个文件都不碰

    返回 `{"scanned": n, "deleted": m, "freed_bytes": b, "errors": e}`。
    dry_run 时 deleted / freed_bytes 表示「本来会删多少」，磁盘不变。
    """
    stats = _empty_stats()
    try:
        days = float(max_age_days)
    except Exception:
        days = 0.0
    if days <= 0:
        return stats

    ts_now = _to_timestamp(now)
    cutoff = ts_now - days * 86400.0
    extra_skip = set()
    if isinstance(skip_names, (str, bytes)):
        skip_names = [skip_names]
    try:
        for name in (skip_names or []):
            name = str(name or "").strip()
            if name:
                extra_skip.add(os.path.basename(name).casefold())
    except TypeError:
        pass
    extra_prefixes = tuple(
        str(p).strip().casefold()
        for p in ([skip_prefixes] if isinstance(skip_prefixes, (str, bytes)) else (skip_prefixes or ()))
        if str(p or "").strip()
    )
    skip_dir_set = set(
        str(d).strip().casefold()
        for d in ([skip_dirs] if isinstance(skip_dirs, (str, bytes)) else (skip_dirs or ()))
        if str(d or "").strip()
    )

    seen_dirs = set()
    for folder in _as_dirs(dirs):
        try:
            folder = os.fspath(folder)
        except Exception:
            continue
        if not folder:
            continue
        try:
            if not os.path.isdir(folder):
                continue
            # 同一个目录传两次不重复扫/删
            norm = os.path.normcase(os.path.abspath(folder))
        except Exception:
            continue
        if norm in seen_dirs:
            continue
        seen_dirs.add(norm)

        def _onerror(_exc):
            stats["errors"] += 1

        try:
            walker = os.walk(folder, followlinks=False, onerror=_onerror)
            for root, subdirs, files in walker:
                if skip_dir_set:
                    subdirs[:] = [d for d in subdirs if d.casefold() not in skip_dir_set]
                    rel_parts = {p.casefold() for p in os.path.relpath(root, folder).split(os.sep) if p and p != "."}
                    if rel_parts & skip_dir_set:
                        continue
                for name in files:
                    full = os.path.join(root, name)
                    stats["scanned"] += 1
                    try:
                        # 符号链接不是「普通文件」，绝不顺着它删到目录外
                        if os.path.islink(full):
                            continue
                        if not os.path.isfile(full):
                            continue
                        if _is_protected(name, extra_skip, extra_prefixes):
                            continue
                        st = os.stat(full, follow_symlinks=False)
                    except OSError:
                        stats["errors"] += 1
                        continue

                    if float(st.st_mtime) >= cutoff:
                        continue

                    size = int(getattr(st, "st_size", 0) or 0)
                    if dry_run:
                        stats["deleted"] += 1
                        stats["freed_bytes"] += max(0, size)
                        continue
                    try:
                        os.remove(full)
                    except OSError:
                        stats["errors"] += 1
                        continue
                    stats["deleted"] += 1
                    stats["freed_bytes"] += max(0, size)
        except Exception:
            # 单个目录出错不影响其它目录
            stats["errors"] += 1
    return stats


def cleanup_temp_files(
    temp_dir=None,
    prefixes=("wxbridge_", "wxvision_", "dsh-vision-", "dsh-agy-vision-", "wxgf_"),
    max_age_sec=3600.0,
    now=None,
):
    """清理系统临时目录中超过 max_age_sec 秒的孤立微信桥临时文件/目录。"""
    import tempfile

    stats = _empty_stats()
    base = str(temp_dir or tempfile.gettempdir() or "").strip()
    if not base or not os.path.isdir(base):
        return stats
    ts_now = _to_timestamp(now)
    cutoff = ts_now - max(60.0, float(max_age_sec or 3600.0))
    pref_tuple = tuple(str(p).casefold() for p in (prefixes or ()) if str(p))
    if not pref_tuple:
        return stats
    try:
        entries = os.listdir(base)
    except OSError:
        stats["errors"] += 1
        return stats
    for name in entries:
        low = name.casefold()
        if not low.startswith(pref_tuple):
            continue
        full = os.path.join(base, name)
        stats["scanned"] += 1
        try:
            if os.path.islink(full):
                continue
            st = os.stat(full, follow_symlinks=False)
            if float(st.st_mtime) >= cutoff:
                continue
            if os.path.isfile(full):
                size = int(getattr(st, "st_size", 0) or 0)
                os.unlink(full)
                stats["deleted"] += 1
                stats["freed_bytes"] += max(0, size)
            elif os.path.isdir(full):
                shutil.rmtree(full, ignore_errors=False)
                stats["deleted"] += 1
        except OSError:
            stats["errors"] += 1
    return stats


def calc_typing_delay(text):
    """拟人打字停顿：非空正文 min(2.2, max(0.5, 0.5 + 字数*0.04)) 秒。

    空串 / 纯空白返回 0.0，和 Node 侧对齐。
    """
    body = "" if text is None else str(text)
    stripped = body.strip()
    if not stripped:
        return 0.0
    delay = 0.5 + len(stripped) * 0.04
    return float(min(2.2, max(0.5, delay)))


def calc_reply_pacing_delay(text, jitter=0.0):
    """群聊首条回复前的拟人阅读 + 打字延迟（秒）。

    - 空串返回 0.0；
    - 基准按字数线性增长：min(5.5, max(1.2, 1.2 + 字数 * 0.08))；
    - 叠加 jitter（限幅 [-0.3, +0.3]），打破「每次模型回完 1 秒准点弹出」的机械感。
    """
    body = "" if text is None else str(text)
    stripped = body.strip()
    if not stripped:
        return 0.0
    base = min(5.5, max(1.2, 1.2 + len(stripped) * 0.08))
    try:
        j = max(-0.3, min(0.3, float(jitter)))
    except Exception:
        j = 0.0
    return round(float(max(0.8, base * (1.0 + j))), 2)


def calc_defer_retry(attempt, elapsed_sec, reason="",
                     max_wait_sec=DEFER_MAX_WAIT_SEC,
                     max_attempts=DEFER_MAX_ATTEMPTS,
                     max_retries=None):
    """纯函数：因打字/输入法/全屏护航延后时的渐进退避决策。

    ``attempt`` 为「本次将是第几次延后」（从 1 开始），``elapsed_sec`` 为从
    第一次延后到现在的累计秒数。返回::

        {"retry": bool, "give_up": bool, "delay": float,
         "attempt": int, "elapsed": float, "reason": str, "说": str}

    退避 3s → 4s → 5s → 6s → 8s 封顶；只有累计等待达到 ``max_wait_sec``
    （默认 180s）或次数超过上限才放弃。上限默认取 ``max_attempts``（30），
    也接受 ``max_retries`` 别名（调用方写 ``max_retries=25`` 更直观）。
    若剩余时间不足一个退避档位，则把 delay 截到剩余秒数，下一轮再判超时。
    """
    try:
        n = max(1, int(attempt))
    except Exception:
        n = 1
    try:
        elapsed = max(0.0, float(elapsed_sec))
    except Exception:
        elapsed = 0.0
    try:
        max_wait = max(0.0, float(max_wait_sec))
    except Exception:
        max_wait = DEFER_MAX_WAIT_SEC
    try:
        max_tries = max(1, int(max_attempts if max_retries is None else max_retries))
    except Exception:
        max_tries = DEFER_MAX_ATTEMPTS
    why = str(reason or "typing")

    def _give_up(message):
        return {
            "retry": False, "give_up": True, "delay": 0.0,
            "attempt": n, "elapsed": round(elapsed, 2),
            "reason": why, "说": message,
        }

    if n > max_tries:
        return _give_up("延后次数已达上限（%d 次）" % max_tries)
    remaining = max_wait - elapsed
    if remaining <= 0:
        return _give_up("累计延后已达上限（%.0f 秒）" % max_wait)
    delay = DEFER_BACKOFF_SEC[min(n - 1, len(DEFER_BACKOFF_SEC) - 1)]
    delay = round(float(min(delay, remaining)), 2)
    return {
        "retry": True, "give_up": False, "delay": delay,
        "attempt": n, "elapsed": round(elapsed, 2),
        "reason": why, "说": "第 %d 次延后，%.1f 秒后重试" % (n, delay),
    }


def send_with_defer_retry(send_fn, sleep_fn=None, now_fn=None, reason="typing",
                          max_wait_sec=DEFER_MAX_WAIT_SEC,
                          max_retries=DEFER_MAX_ATTEMPTS,
                          should_stop=None, on_defer=None):
    """执行一次发送；遇到 ``defer=True`` 时按 ``calc_defer_retry`` 渐进退避补发。

    设计给「上线撒娇」这类只需发一条、又绝不能因主人正在打字就丢掉的后台
    任务：``send_fn`` 每次返回 ``send_one`` 那样的结果字典，只有 ``defer``
    才等待重试；``ok`` 立即成功返回；``ok=False, defer=False`` 的硬失败立刻
    停止，绝不无谓重试。

    参数全部可注入，方便离线单测：
      - ``send_fn``：无参可调用，返回结果字典；
      - ``sleep_fn``：``sleep_fn(seconds)``，默认 ``time.sleep``；
      - ``now_fn``：返回当前秒数，默认 ``time.time``；
      - ``should_stop``：可选无参可调用，返回 True 时立刻停止等待；
      - ``on_defer``：可选 ``(attempt, plan, res)`` 回调，用于记日志。

    返回最后一次结果字典的副本，并补充：
      - ``retries``：实际发出的重试次数（不含首次）；
      - ``give_up``：是否因 defer 超过上限而放弃；
      - ``stopped``：是否因 ``should_stop`` 提前停止。
    """
    sleep = time.sleep if sleep_fn is None else sleep_fn
    now = time.time if now_fn is None else now_fn
    retries = 0
    sent = 0
    defer_count = 0
    first_defer_at = None
    last = {}

    def _finish(res, give_up=False, stopped=False):
        out = dict(res) if isinstance(res, dict) else {"ok": False, "说": str(res)}
        out["retries"] = retries
        out["give_up"] = bool(give_up)
        out["stopped"] = bool(stopped)
        return out

    def _stop_requested():
        if should_stop is None:
            return False
        try:
            return bool(should_stop())
        except Exception:
            return False

    while True:
        if _stop_requested():
            return _finish(last, stopped=True)
        if sent > 0:
            retries += 1
        try:
            res = send_fn()
        except Exception as exc:  # noqa: BLE001
            res = {"ok": False, "defer": False, "说": "发送异常：%r" % (exc,)}
        sent += 1
        if not isinstance(res, dict):
            res = {"ok": False, "defer": False, "说": str(res)}
        last = res
        if bool(res.get("ok")):
            return _finish(res)
        if not bool(res.get("defer")):
            return _finish(res)

        # 只有 defer 才计次等待；attempt 从 1 开始，对应第一次延后
        defer_count += 1
        try:
            ts = float(now())
        except Exception:
            ts = time.time()
        if first_defer_at is None:
            first_defer_at = ts
        plan = calc_defer_retry(
            defer_count, ts - first_defer_at,
            reason=str(reason or "typing"),
            max_wait_sec=max_wait_sec,
            max_retries=max_retries,
        )
        if not plan.get("retry"):
            out = _finish(res, give_up=True)
            out["说"] = "延后放弃：%s" % (plan.get("说") or "超过重试上限")
            return out
        if on_defer is not None:
            try:
                on_defer(defer_count, plan, res)
            except Exception:
                pass
        if _stop_requested():
            return _finish(res, stopped=True)
        delay = max(0.0, float(plan.get("delay") or 0.0))
        sleep(delay)


def _local_date(ts):
    try:
        return time.strftime("%Y-%m-%d", time.localtime(ts))
    except Exception:
        return ""


class HealthTracker:
    """微信桥健康状态 + 心跳快照 + 异常通知节流。

    属性都可直接读取；写操作统一走方法，内部用 RLock 保护，方便桥接的
    UIA / 发送 / 清理多个线程同时更新。
    """

    BLOCK_RING = 10

    def __init__(self, wechat_online=True, uia_healthy=True,
                 popout_windows=None, now=None):
        ts = _to_timestamp(now)
        self._lock = threading.RLock()

        self.wechat_online = bool(wechat_online)
        self.wechat_offline_since = None if self.wechat_online else ts
        self.uia_healthy = bool(uia_healthy)
        self.uia_broken_since = None if self.uia_healthy else ts

        self.popout_windows = []
        self.set_popouts(popout_windows or [])

        self.recent_blocks = []
        self.sent_today = 0
        self._sent_date = _local_date(ts)
        self.last_cleanup = None
        self.last_cleanup_stats = None
        self.last_notify_ts = None

        # 最近一次发送的简单上下文，方便排查（不参与快照必填字段）
        self.last_sent_ts = None
        self.last_sent_chat = ""
        self.last_sent_via = ""

    # -- 发送 / 拦截 --------------------------------------------------
    def _roll_date(self, ts):
        today = _local_date(ts)
        if today != self._sent_date:
            self._sent_date = today
            self.sent_today = 0

    def record_sent(self, chat, via, now=None):
        ts = _to_timestamp(now)
        with self._lock:
            self._roll_date(ts)
            self.sent_today += 1
            self.last_sent_ts = ts
            self.last_sent_chat = str(chat or "")
            self.last_sent_via = str(via or "")
            return self.sent_today

    def record_block(self, chat, reason, now=None):
        ts = _to_timestamp(now)
        entry = {
            "chat": str(chat or ""),
            "reason": str(reason or ""),
            "ts": ts,
        }
        with self._lock:
            self.recent_blocks.append(entry)
            if len(self.recent_blocks) > self.BLOCK_RING:
                del self.recent_blocks[:-self.BLOCK_RING]
            return dict(entry)

    # -- 状态切换 ------------------------------------------------------
    def set_uia_state(self, healthy, now=None):
        ts = _to_timestamp(now)
        healthy = bool(healthy)
        with self._lock:
            if healthy:
                self.uia_healthy = True
                self.uia_broken_since = None
            else:
                if self.uia_broken_since is None:
                    self.uia_broken_since = ts
                self.uia_healthy = False
            return self.uia_healthy

    def set_wechat_online(self, online, now=None):
        ts = _to_timestamp(now)
        online = bool(online)
        with self._lock:
            if online:
                self.wechat_offline_since = None
            elif self.wechat_offline_since is None:
                self.wechat_offline_since = ts
            self.wechat_online = online
            return self.wechat_online

    # 别名：上层叫法可能不同
    set_online = set_wechat_online
    set_wechat_state = set_wechat_online

    def set_popouts(self, names):
        out = []
        if isinstance(names, (str, bytes)):
            names = [names]
        try:
            for name in (names or []):
                text = str(name or "").strip()
                if text and text not in out:
                    out.append(text)
        except TypeError:
            pass
        with self._lock:
            self.popout_windows = out
            return list(out)

    # -- 清理记录 ------------------------------------------------------
    def mark_cleanup(self, stats=None, now=None):
        ts = _to_timestamp(now)
        with self._lock:
            self.last_cleanup = ts
            self.last_cleanup_stats = dict(stats) if isinstance(stats, dict) else stats
            return ts

    record_cleanup = mark_cleanup

    def set_last_cleanup(self, ts=None, stats=None, now=None):
        """直接设置 last_cleanup 时间戳（给心跳/外部调度器用）。"""
        value = _to_timestamp(ts if ts is not None else now)
        with self._lock:
            self.last_cleanup = value
            if stats is not None:
                self.last_cleanup_stats = dict(stats) if isinstance(stats, dict) else stats
            return value

    # -- 异常通知 ------------------------------------------------------
    def should_notify_anomaly(self, enabled=True, broken_threshold_sec=300,
                              notify_cooldown_sec=1800, now=None):
        """UIA 连续异常或微信掉线超过阈值时返回 True；30 分钟冷却防刷屏。"""
        if not enabled:
            return False
        ts = _to_timestamp(now)
        try:
            threshold = max(0.0, float(broken_threshold_sec))
        except Exception:
            threshold = 300.0
        try:
            cooldown = max(0.0, float(notify_cooldown_sec))
        except Exception:
            cooldown = 1800.0

        with self._lock:
            self._roll_date(ts)
            if not self.wechat_online and self.wechat_offline_since is None:
                self.wechat_offline_since = ts

            uia_anomaly = False
            if not self.uia_healthy:
                if self.uia_broken_since is None:
                    self.uia_broken_since = ts
                uia_anomaly = (ts - self.uia_broken_since) >= threshold

            offline_anomaly = False
            if not self.wechat_online and self.wechat_offline_since is not None:
                offline_anomaly = (ts - self.wechat_offline_since) >= threshold

            if not (uia_anomaly or offline_anomaly):
                return False
            if self.last_notify_ts is not None and (ts - self.last_notify_ts) < cooldown:
                return False
            self.last_notify_ts = ts
            return True

    # -- 快照 ----------------------------------------------------------
    def snapshot(self, now=None):
        """返回可直接 json.dumps 给 /heartbeat 的字典。"""
        ts = _to_timestamp(now)
        with self._lock:
            self._roll_date(ts)

            def _age(since):
                if since is None:
                    return 0.0
                try:
                    return round(max(0.0, float(ts) - float(since)), 1)
                except Exception:
                    return 0.0

            blocks = []
            for item in self.recent_blocks:
                try:
                    blocks.append(dict(item))
                except Exception:
                    continue

            return {
                "wechat_online": bool(self.wechat_online),
                "uia_healthy": bool(self.uia_healthy),
                "uia_broken_since": self.uia_broken_since,
                "uia_broken_sec": _age(self.uia_broken_since),
                "wechat_offline_since": self.wechat_offline_since,
                "wechat_offline_sec": _age(self.wechat_offline_since),
                "popout_windows": list(self.popout_windows),
                "recent_blocks": blocks,
                "sent_today": int(self.sent_today),
                "last_cleanup": self.last_cleanup,
                "last_notify_ts": self.last_notify_ts,
                "ts": round(float(ts), 3),
            }


def _ps_quote(text):
    return "'" + str(text or "").replace("'", "''") + "'"


def notify_windows(title, message):
    """非阻塞 Windows 气泡通知；起进程即返回，任何异常静默 False。

    用 PowerShell + System.Windows.Forms.NotifyIcon；子进程自己展示几秒
    后退出，调用方线程不等它，绝不阻塞微信桥主循环。
    """
    if os.name != "nt":
        return False
    title = str(title or "").strip() or "DSH 微信桥"
    message = str(message or "").strip()
    if not message:
        return False
    try:
        exe = shutil.which("powershell") or shutil.which("powershell.exe") or shutil.which("pwsh")
        if not exe:
            return False
        script = (
            "$ErrorActionPreference = 'SilentlyContinue'\n"
            "Add-Type -AssemblyName System.Windows.Forms\n"
            "Add-Type -AssemblyName System.Drawing\n"
            "$n = New-Object System.Windows.Forms.NotifyIcon\n"
            "$n.Icon = [System.Drawing.SystemIcons]::Information\n"
            "$n.BalloonTipTitle = %s\n"
            "$n.BalloonTipText = %s\n"
            "$n.Visible = $true\n"
            "$n.ShowBalloonTip(5000)\n"
            "Start-Sleep -Milliseconds 6000\n"
            "$n.Dispose()\n"
        ) % (_ps_quote(title), _ps_quote(message))
        encoded = base64.b64encode(script.encode("utf-16-le")).decode("ascii")
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
        subprocess.Popen(
            [exe, "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden",
             "-EncodedCommand", encoded],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=flags,
            close_fds=True,
        )
        return True
    except Exception:
        return False


def should_apply_pacing_delay(retries=0, urgent=False):
    """纯函数：判断本条出站是否应执行拟人打字停顿。

    延后重试（retries > 0）或紧急消息（urgent=True）必须跳过拟人停顿：
    首次发送前已经等待过，重试阶段再白睡 3~6 秒极易错过主人停手空窗，
    把正常消息拖到 180 秒延后上限被放弃。
    """
    if urgent:
        return False
    try:
        return int(retries or 0) <= 0
    except Exception:
        return True


# ---------- 统一屏蔽规则引擎（替代旧 屏蔽 + 黑名单） ----------

SYSTEM_BLOCK_CHATS = (
    "微信运动",
    "微信团队",
    "微信支付",
    "服务通知",
    "订阅号消息",
    "折叠的群聊",
)

_SYSTEM_BLOCK_SET = frozenset(x.lower() for x in SYSTEM_BLOCK_CHATS)


def _norm_block_text(v):
    return str(v or "").strip().lower()


def _norm_block_type(v):
    s = _norm_block_text(v)
    if s in ("chat", "会话", "群", "group"):
        return "chat"
    if s in ("user", "人", "成员", "sender"):
        return "user"
    return ""


def _norm_block_mode(v):
    s = _norm_block_text(v)
    if s in ("diary_only", "mute", "只记不接", "留档"):
        return "diary_only"
    return "block"


def normalize_block_rules(raw_rules=None, legacy_blocked=None, legacy_blacklist=None):
    """清洗统一屏蔽规则；仅当 raw_rules 为 None 时兼容老宿主传来的 屏蔽/黑名单。"""
    source = []
    if isinstance(raw_rules, list):
        source = raw_rules
    elif raw_rules is None:
        if isinstance(legacy_blocked, list):
            for name in legacy_blocked:
                t = str(name or "").strip()
                if not t or t.lower() in _SYSTEM_BLOCK_SET:
                    continue
                source.append({"type": "chat", "target": t, "mode": "block"})
        if isinstance(legacy_blacklist, dict):
            for grp, people in legacy_blacklist.items():
                g = str(grp or "").strip()
                if not g or not isinstance(people, list):
                    continue
                for person in people:
                    p = str(person or "").strip()
                    if p:
                        source.append({
                            "type": "user",
                            "target": p,
                            "chat": g,
                            "mode": "diary_only",
                        })

    dedup = {}
    order = []
    for item in source:
        if not isinstance(item, dict):
            continue
        rtype = _norm_block_type(item.get("type") or item.get("范围类型"))
        target = str(item.get("target") or item.get("目标") or "").strip()[:80]
        if not rtype or not target:
            continue
        mode = _norm_block_mode(item.get("mode") or item.get("模式"))
        rule = {"type": rtype, "target": target, "mode": mode}
        if rtype == "user":
            chat_raw = str(item.get("chat") or item.get("群") or "").strip()[:80]
            chat_low = chat_raw.lower()
            rule["chat"] = "*" if (not chat_raw or chat_raw == "*" or chat_low in ("all", "全部")) else chat_raw
        label_raw = str(item.get("label") or item.get("备注") or "").strip()[:40]
        if label_raw and _norm_block_text(label_raw) != _norm_block_text(target):
            rule["label"] = label_raw
        key = (rtype, _norm_block_text(target), _norm_block_text(rule.get("chat", "")) if rtype == "user" else "")
        if key not in dedup:
            order.append(key)
        dedup[key] = rule
    return [dedup[k] for k in order[:500]]


def evaluate_block_rule(
    rules,
    *,
    block_system=True,
    chat="",
    chat_id="",
    sender_name="",
    sender_id="",
    is_group=False,
):
    """统一入站屏蔽判定：返回 'block'（不读不记）| 'diary_only'（只记日记不接话）| 'allow'。

    优先级：block > diary_only > allow。
    - type='chat' 仅匹配 chat/chat_id，不再误拿 sender_name 撞会话规则。
    - type='user' 且 chat='*' 匹配全群与私聊的发送者（私聊同时匹配 chat/chat_id）。
    - type='user' 且 chat 为具体群名/群 id，仅在该群内匹配对应发送者。
    """
    chat_low = _norm_block_text(chat)
    cid_low = _norm_block_text(chat_id)
    sender_low = _norm_block_text(sender_name)
    sid_low = _norm_block_text(sender_id)

    if block_system:
        if (chat_low and chat_low in _SYSTEM_BLOCK_SET) or (cid_low and cid_low in _SYSTEM_BLOCK_SET):
            return "block"

    if not rules:
        return "allow"

    hit = None
    for rule in rules:
        if not isinstance(rule, dict):
            continue
        rtype = rule.get("type")
        target_low = _norm_block_text(rule.get("target"))
        if not target_low:
            continue
        mode = "diary_only" if rule.get("mode") == "diary_only" else "block"
        matched = False
        if rtype == "chat":
            matched = (chat_low and target_low == chat_low) or (cid_low and target_low == cid_low)
        elif rtype == "user":
            scope_chat = _norm_block_text(rule.get("chat") or "*") or "*"
            if scope_chat == "*":
                sender_hit = (sender_low and target_low == sender_low) or (sid_low and target_low == sid_low)
                dm_hit = (not is_group) and (
                    (chat_low and target_low == chat_low) or (cid_low and target_low == cid_low)
                )
                matched = sender_hit or dm_hit
            elif is_group and (
                (chat_low and scope_chat == chat_low) or (cid_low and scope_chat == cid_low)
            ):
                matched = (sender_low and target_low == sender_low) or (sid_low and target_low == sid_low)
        if matched:
            if mode == "block":
                return "block"
            hit = "diary_only"
    return hit or "allow"



def extract_heartbeat_commands(resp):
    """纯函数：从宿主 /heartbeat 响应里提取待执行的运维指令列表。"""
    if not isinstance(resp, dict):
        return []
    raw = resp.get("commands")
    if not isinstance(raw, list):
        return []
    out = []
    for item in raw:
        if isinstance(item, dict):
            action = str(item.get("action") or "").strip()
            if action:
                out.append({"action": action, "payload": item.get("payload") or {}})
        elif isinstance(item, str) and item.strip():
            out.append({"action": item.strip(), "payload": {}})
    return out


_RE_MASTER_ROTATE_CMD = re.compile(
    r"^(?:@[^\r\n/／]{1,32}?[\s\u2005]+)?[/／](?:新会话|换房|new|rotate)"
    r"(?:\s+(?:清空|干净|不带记忆|纯新|无记忆|clean|fresh|全部|全换|所有|all)){0,2}$",
    re.IGNORECASE,
)


def is_master_rotate_command(text):
    """纯函数：判断一条微信原文是否为纯「换新会话」快捷指令（供桥接秒直通宿主）。"""
    s = str(text or "").replace("\u2005", " ").strip()
    if not s:
        return False
    return bool(_RE_MASTER_ROTATE_CMD.match(s))


class PopoutAutoGuard:
    """自动弹出独立子窗的触发守卫：只在「首次启动」或「微信主进程重启」时自动放行。

    设计目的：
      - 微信 4.2 存在多辅助进程（小程序/渲染进程增减不会改变主窗 PID），
        优先跟踪 main_pid；拿不到 main_pid 时仅在所有旧 PID 全部消失（完全无交集）
        才判定微信重启。
      - 主人平时主动关闭某个子窗时微信主进程 PID 未变，本守卫返回 False，
        绝不和主人对着干无限重开。
    """

    def __init__(self, cooldown_sec=120.0, retry_cooldown_sec=180.0):
        self._lock = threading.Lock()
        self.cooldown_sec = max(0.0, float(cooldown_sec or 0.0))
        self.retry_cooldown_sec = max(0.0, float(retry_cooldown_sec or 0.0))
        self.last_main_pid = None
        self.last_pids = frozenset()
        self.last_done_ts = 0.0
        self.last_fail_ts = 0.0
        self.in_flight = False

    @staticmethod
    def _norm_pids(pids):
        out = set()
        for p in pids or ():
            try:
                v = int(p)
                if v > 0:
                    out.add(v)
            except Exception:
                continue
        return frozenset(out)

    @staticmethod
    def _norm_main(main_pid):
        try:
            v = int(main_pid or 0)
            return v if v > 0 else None
        except Exception:
            return None

    def try_begin(self, *, main_pid=None, pids=None, manual=False, now=None):
        """判断是否应开始一轮自动/手动弹子窗；返回 ``(allowed, trigger_reason)``。"""
        ts = _to_timestamp(now)
        mpid = self._norm_main(main_pid)
        pset = self._norm_pids(pids)
        if mpid is not None:
            pset = pset | {mpid}

        with self._lock:
            if self.in_flight:
                return False, "in_flight"
            if manual:
                self.in_flight = True
                return True, "manual"
            if not pset:
                return False, "no_wechat"
            if not self.last_pids and self.last_main_pid is None:
                if self.retry_cooldown_sec > 0 and self.last_fail_ts > 0 \
                        and (ts - self.last_fail_ts) < self.retry_cooldown_sec:
                    return False, "retry_cooldown"
                self.in_flight = True
                return True, "startup"

            restarted = False
            if mpid is not None and self.last_main_pid is not None:
                restarted = mpid != self.last_main_pid
            elif mpid is not None and self.last_pids:
                restarted = mpid not in self.last_pids
            elif self.last_main_pid is not None:
                restarted = self.last_main_pid not in pset
            elif self.last_pids:
                restarted = pset.isdisjoint(self.last_pids)

            if not restarted:
                return False, "same_wechat_session"
            if self.cooldown_sec > 0 and (ts - self.last_done_ts) < self.cooldown_sec:
                return False, "cooldown"
            self.in_flight = True
            return True, "wechat_restart"

    def finish(self, *, main_pid=None, pids=None, succeeded=True, now=None):
        """结束一轮弹子窗；成功或非延后结束时记录当前微信身份，避免重复触发。"""
        ts = _to_timestamp(now)
        mpid = self._norm_main(main_pid)
        pset = self._norm_pids(pids)
        if mpid is not None:
            pset = pset | {mpid}
        with self._lock:
            self.in_flight = False
            if succeeded and (mpid is not None or pset):
                if mpid is not None:
                    self.last_main_pid = mpid
                if pset:
                    self.last_pids = pset
                self.last_done_ts = ts
                self.last_fail_ts = 0.0
            elif not succeeded:
                self.last_fail_ts = ts


def resolve_fullscreen_media_action(text_sent, has_images, is_sticker=False, fs_app=""):
    """全屏护航下独立子窗纯后台发完文字后的媒体处置决策。

    - 已发文字且仅附带表情图（``is_sticker=True``）：直接降级为纯文字已送达，
      跳过需要抢焦点的贴图操作，避免整条超时丢失及堵塞后续群聊队列。
    - 已发文字但附带正式图片（如画图成图，``is_sticker=False``）：保留图片
      走全屏延后重试（带 ``text_sent=True``），仅暂缓抢焦点发图。
    - 文字未发或无图片时：按常规全屏延后处理。
    """
    app_label = str(fs_app or "").strip() or "全屏"
    if text_sent and has_images and is_sticker:
        return {
            "ok": True,
            "sticker_skipped_fullscreen": True,
            "说": "全屏应用运行中（%s），已纯后台发出文字并跳过表情图" % app_label,
        }
    if text_sent and has_images:
        return {
            "ok": False,
            "defer": True,
            "defer_kind": "fullscreen",
            "text_sent": True,
            "说": "全屏应用运行中（%s），文字已发，仅暂缓抢焦点发图" % app_label,
        }
    return {
        "ok": False,
        "defer": True,
        "defer_kind": "fullscreen",
        "说": "全屏应用运行中（%s），暂缓抢焦点发送" % app_label,
    }

