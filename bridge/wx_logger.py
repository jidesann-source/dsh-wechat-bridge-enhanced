#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""DSH 微信桥 Python 侧统一日志、限时 DEBUG、Trace 生成与异常压缩模块。

约束：
  - 仅使用 Python 标准库；
  - 完全兼容 wx_config.log(*a) 旧签名与 Windows 安全滚动；
  - 独立写 ~/.dsh/logs/wechat-bridge.log 与 ~/.dsh/logs/wechat-bridge-py-events.jsonl，
    不与 Node 宿主竞争同一文件句柄。
"""

from __future__ import annotations

import datetime
import json
import logging
from logging.handlers import RotatingFileHandler
import os
import secrets
import sys
import threading
import time
import traceback

LEVEL_MAP = {
    "DEBUG": 10,
    "INFO": 20,
    "WARN": 30,
    "WARNING": 30,
    "ERROR": 40,
}

def _current_log_paths() -> tuple[str, str, str]:
    """按当前 DSH_HOME 解析日志目录（允许测试/多实例运行期切换，不固化 import 时值）。"""
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    log_dir = os.path.join(home, "logs")
    return log_dir, os.path.join(log_dir, "wechat-bridge.log"), os.path.join(log_dir, "wechat-bridge-py-events.jsonl")


# 兼容旧单测/调用方在 import 后读取常量的习惯；实际打开句柄时用 _current_log_paths() 动态解析。
LOG_HOME = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
LOG_DIR = os.path.join(LOG_HOME, "logs")
LOG_HOME_PATH = os.path.join(LOG_DIR, "wechat-bridge.log")
PY_EVENTS_PATH = os.path.join(LOG_DIR, "wechat-bridge-py-events.jsonl")
LOG_MAX_BYTES = 4 * 1024 * 1024
LOG_BACKUP_COUNT = 3
EVENTS_MAX_BYTES = 2 * 1024 * 1024
EVENTS_BACKUP_COUNT = 2

_LOCK = threading.RLock()
_TEXT_LOGGER = None
_EVENT_LOGGER = None
_CONFIGURED_LEVEL = "INFO"
_DEBUG_UNTIL_MS = 0
_EVENTS_ENABLED = True
_DEBUG_EXPIRE_NOTIFIED_FOR = 0


class SafeRotatingFileHandler(RotatingFileHandler):
    """Windows 下若日志文件被外部工具占用，滚动遇 PermissionError 时静默跳过。"""

    def doRollover(self):
        try:
            super().doRollover()
        except PermissionError:
            if self.stream is None and not self.delay:
                try:
                    self.stream = self._open()
                except Exception:
                    pass


def normalize_level(level: str | None, default: str = "INFO") -> str:
    s = str(level or "").strip().upper()
    if s == "WARNING":
        return "WARN"
    return s if s in ("DEBUG", "INFO", "WARN", "ERROR") else default


def _init_from_env() -> None:
    global _CONFIGURED_LEVEL, _DEBUG_UNTIL_MS
    env_lv = os.environ.get("DSH_WECHAT_BRIDGE_LOG_LEVEL")
    if env_lv:
        _CONFIGURED_LEVEL = normalize_level(env_lv, "INFO")
    try:
        until = int(float(os.environ.get("DSH_WECHAT_BRIDGE_DEBUG_UNTIL_MS") or 0))
        if until > 0:
            _DEBUG_UNTIL_MS = until
    except Exception:
        pass


_init_from_env()


def make_rotating_handler(path: str, max_bytes: int = LOG_MAX_BYTES, backup_count: int = LOG_BACKUP_COUNT):
    folder = os.path.dirname(os.path.abspath(path))
    if folder:
        os.makedirs(folder, exist_ok=True)
    h = SafeRotatingFileHandler(
        path,
        maxBytes=int(max_bytes),
        backupCount=int(backup_count),
        encoding="utf-8",
    )
    h.setFormatter(logging.Formatter("%(message)s"))
    return h


def _is_env_off(val: str) -> bool:
    return str(val or "").strip().lower() in ("null", "none", "off", "nul")


def get_text_logger(fallback_path: str = ""):
    global _TEXT_LOGGER
    if _TEXT_LOGGER is not None:
        return _TEXT_LOGGER
    with _LOCK:
        if _TEXT_LOGGER is not None:
            return _TEXT_LOGGER
        logger = logging.getLogger("dsh_wechat_bridge")
        logger.setLevel(logging.DEBUG)
        logger.propagate = False
        for old in list(logger.handlers):
            logger.removeHandler(old)
            try:
                old.close()
            except Exception:
                pass
        env_log = str(os.environ.get("DSH_WECHAT_BRIDGE_LOG_FILE") or "").strip()
        if _is_env_off(env_log):
            logger.addHandler(logging.NullHandler())
            _TEXT_LOGGER = logger
            return logger
        candidates = ([env_log] if env_log else []) + [_current_log_paths()[1]] + ([fallback_path] if fallback_path else [])
        added = False
        for path in candidates:
            try:
                logger.addHandler(make_rotating_handler(path, LOG_MAX_BYTES, LOG_BACKUP_COUNT))
                added = True
                break
            except Exception:
                pass
        if not added:
            logger.addHandler(logging.NullHandler())
        _TEXT_LOGGER = logger
        return logger


def _get_event_logger():
    global _EVENT_LOGGER
    if _EVENT_LOGGER is not None:
        return _EVENT_LOGGER
    with _LOCK:
        if _EVENT_LOGGER is not None:
            return _EVENT_LOGGER
        logger = logging.getLogger("dsh_wechat_bridge_events")
        logger.setLevel(logging.DEBUG)
        logger.propagate = False
        for old in list(logger.handlers):
            logger.removeHandler(old)
            try:
                old.close()
            except Exception:
                pass
        env_text = str(os.environ.get("DSH_WECHAT_BRIDGE_LOG_FILE") or "").strip()
        env_ev = str(os.environ.get("DSH_WECHAT_BRIDGE_PY_EVENTS_FILE") or "").strip()
        if _is_env_off(env_text) or _is_env_off(env_ev):
            logger.addHandler(logging.NullHandler())
            _EVENT_LOGGER = logger
            return logger
        target = env_ev or _current_log_paths()[2]
        try:
            logger.addHandler(make_rotating_handler(target, EVENTS_MAX_BYTES, EVENTS_BACKUP_COUNT))
        except Exception:
            logger.addHandler(logging.NullHandler())
        _EVENT_LOGGER = logger
        return logger


def reset_loggers() -> None:
    """供单测在切换环境变量后重置 logger 句柄。"""
    global _TEXT_LOGGER, _EVENT_LOGGER
    with _LOCK:
        _TEXT_LOGGER = None
        _EVENT_LOGGER = None


def apply_log_policy(level: str | None = None, debug_until_ms: int | None = None, events_enabled: bool | None = None) -> dict:
    global _CONFIGURED_LEVEL, _DEBUG_UNTIL_MS, _EVENTS_ENABLED, _DEBUG_EXPIRE_NOTIFIED_FOR
    with _LOCK:
        if level is not None and str(level).strip():
            _CONFIGURED_LEVEL = normalize_level(level, _CONFIGURED_LEVEL)
        if debug_until_ms is not None:
            try:
                _DEBUG_UNTIL_MS = max(0, int(float(debug_until_ms)))
            except Exception:
                pass
            if _DEBUG_UNTIL_MS <= 0:
                _DEBUG_EXPIRE_NOTIFIED_FOR = 0
        if events_enabled is not None:
            _EVENTS_ENABLED = bool(events_enabled)
        return {
            "configuredLevel": _CONFIGURED_LEVEL,
            "effectiveLevel": effective_level(),
            "debugUntilMs": _DEBUG_UNTIL_MS,
            "eventsEnabled": _EVENTS_ENABLED,
        }


def effective_level(now_ms: int | None = None) -> str:
    global _DEBUG_EXPIRE_NOTIFIED_FOR
    cur = int(time.time() * 1000) if now_ms is None else int(now_ms)
    notify = False
    with _LOCK:
        debug_until = _DEBUG_UNTIL_MS
        if debug_until > cur:
            return "DEBUG"
        if debug_until > 0 and _DEBUG_EXPIRE_NOTIFIED_FOR != debug_until:
            _DEBUG_EXPIRE_NOTIFIED_FOR = debug_until
            notify = True
        level = _CONFIGURED_LEVEL
    if notify:
        try:
            emit("临时 DEBUG 已到期，自动恢复为 %s" % level,
                 level="INFO", mod="ops", event="log.policy")
        except Exception:
            pass
    return level


def new_trace_id(prefix: str = "tr_") -> str:
    # 毫秒时间戳 base36 后 6 位 + 4 位随机十六进制（hex，secrets.token_hex(2)）
    ms = int(time.time() * 1000)
    chars = "0123456789abcdefghijklmnopqrstuvwxyz"
    out = []
    n = ms
    while n:
        n, r = divmod(n, 36)
        out.append(chars[r])
    ts_part = ("".join(reversed(out)) or "0")[-6:].rjust(6, "0")
    return f"{prefix}{ts_part}{secrets.token_hex(2)}"


def _ts_now_ms() -> tuple[int, str]:
    now = datetime.datetime.now()
    ms = int(now.timestamp() * 1000)
    text = f"{now.strftime('%Y-%m-%d %H:%M:%S')}.{now.microsecond // 1000:03d}"
    return ms, text


def _single_line(val, max_len: int = 500) -> str:
    s = str("" if val is None else val).replace("\r\n", "\n").replace("\r", "\n")
    s = " ⏎ ".join(part.strip() for part in s.split("\n") if part.strip()).strip()
    if max_len > 0 and len(s) > max_len:
        s = s[:max(0, max_len - 1)] + "…"
    return s


def _format_fields(fields: dict) -> str:
    if not fields:
        return ""
    parts = []
    for k, v in fields.items():
        if v is None or v == "":
            continue
        key = "".join(ch for ch in str(k) if ch.isalnum() or ch in "_.-")
        if not key:
            continue
        if isinstance(v, (dict, list, tuple)):
            raw = json.dumps(v, ensure_ascii=False)
        elif isinstance(v, float):
            raw = f"{v:.1f}" if key.endswith("Ms") else f"{v:.2f}"
        else:
            raw = str(v)
        raw = _single_line(raw, 160)
        if any(c.isspace() for c in raw) or "=" in raw:
            raw = json.dumps(raw, ensure_ascii=False)
        parts.append(f"{key}={raw}")
    return (" | " + " ".join(parts)) if parts else ""


def format_exc_compact(exc: BaseException | None = None, max_frames: int = 5, max_chars: int = 700) -> dict:
    if exc is None:
        exc_type, exc_val, exc_tb = sys.exc_info()
    else:
        exc_type, exc_val, exc_tb = type(exc), exc, exc.__traceback__
    if exc_val is None:
        return {"errType": "", "errMsg": "", "stack": ""}
    err_type = getattr(exc_type, "__name__", "Exception")
    err_msg = _single_line(str(exc_val) or repr(exc_val), 200)
    tb_lines = traceback.format_tb(exc_tb, limit=max_frames) if exc_tb else []
    raw_stack = ("".join(tb_lines) + f"{err_type}: {err_msg}").strip()
    stack = _single_line(raw_stack, max_chars)
    return {"errType": err_type, "errMsg": err_msg, "stack": stack}


def _infer_legacy_level(msg: str) -> str:
    if any(k in msg for k in ("崩溃", "无法打开", "致命", "Traceback")):
        return "ERROR"
    cleaned = msg.replace("异常通知", "")
    if any(k in cleaned for k in ("⚠", "失败", "异常", "出错", "超时", "熔断", "拦截")):
        return "WARN"
    if "跳过宿主指令" in cleaned:
        return "WARN"
    return "INFO"


def emit(
    *args,
    level: str | None = None,
    mod: str = "bridge",
    trace: str = "",
    event: str = "",
    exc: BaseException | bool = False,
    to_stderr: bool = False,
    fallback_path: str = "",
    **fields,
) -> str:
    """统一日志输出入口。兼容旧 log(*a) 位置参数调用。"""
    raw_msg = " ".join(str(x) for x in args)
    lv = normalize_level(level, _infer_legacy_level(raw_msg)) if level is not None else _infer_legacy_level(raw_msg)
    now_ms, ts = _ts_now_ms()
    if LEVEL_MAP[lv] < LEVEL_MAP[effective_level(now_ms)]:
        return ""

    clean_mod = "".join(ch for ch in str(mod or "bridge").lower() if ch.isalnum() or ch in "_-")[:16] or "bridge"
    clean_trace = str(trace or "").strip()[:40]
    err_info = None
    if exc is True:
        err_info = format_exc_compact()
    elif isinstance(exc, BaseException):
        err_info = format_exc_compact(exc)
    if err_info and err_info.get("errType"):
        fields.setdefault("errType", err_info["errType"])
        if err_info.get("errMsg") and err_info["errMsg"] not in raw_msg:
            fields.setdefault("err", err_info["errMsg"])

    body = _single_line(raw_msg, 500)
    trace_seg = f" [trace={clean_trace}]" if clean_trace else ""
    line = f"{ts} [{lv}] [{clean_mod}]{trace_seg} {body}{_format_fields(fields)}"

    try:
        stream = sys.stderr if to_stderr else sys.stdout
        print(line, file=stream, flush=True)
    except Exception:
        pass
    try:
        get_text_logger(fallback_path=fallback_path).info(line)
    except Exception:
        pass

    if _EVENTS_ENABLED and (
        LEVEL_MAP[lv] >= LEVEL_MAP["WARN"]
        or (event and LEVEL_MAP[lv] >= LEVEL_MAP["INFO"])
    ):
        ev_obj = {
            "tsMs": now_ms,
            "ts": ts,
            "source": "bridge",
            "level": lv,
            "mod": clean_mod,
            "event": event or f"log.{lv.lower()}",
            "traceId": clean_trace,
            "msg": body,
            "fields": fields,
        }
        if err_info and err_info.get("stack"):
            ev_obj["stack"] = err_info["stack"]
        try:
            _get_event_logger().info(json.dumps(ev_obj, ensure_ascii=False))
        except Exception:
            pass
    return line


def _drop_reserved_fields(fields: dict, *reserved: str) -> dict:
    """去掉与 emit 具名参数冲突的 field，避免 **fields 造成重复关键字 TypeError。"""
    for key in reserved:
        fields.pop(key, None)
    return fields


def log_debug(mod: str, msg: str, *, trace: str = "", event: str = "", **fields) -> str:
    fields = _drop_reserved_fields(fields, "level", "mod", "trace", "event")
    return emit(msg, level="DEBUG", mod=mod, trace=trace, event=event, **fields)


def log_info(mod: str, msg: str, *, trace: str = "", event: str = "", **fields) -> str:
    fields = _drop_reserved_fields(fields, "level", "mod", "trace", "event")
    return emit(msg, level="INFO", mod=mod, trace=trace, event=event, **fields)


def log_warn(mod: str, msg: str, *, trace: str = "", event: str = "", exc: BaseException | bool = False, **fields) -> str:
    fields = _drop_reserved_fields(fields, "level", "mod", "trace", "event", "exc")
    return emit(msg, level="WARN", mod=mod, trace=trace, event=event, exc=exc, **fields)


def log_error(mod: str, msg: str, *, trace: str = "", event: str = "", exc: BaseException | bool = True, **fields) -> str:
    fields = _drop_reserved_fields(fields, "level", "mod", "trace", "event", "exc")
    return emit(msg, level="ERROR", mod=mod, trace=trace, event=event, exc=exc, **fields)


def log_exc(mod: str, msg: str, exc: BaseException | None = None, *, trace: str = "", event: str = "",
            level: str = "ERROR", **fields) -> str:
    err = True if exc is None else exc
    return emit(msg, level=level, mod=mod, trace=trace, event=event or "log.exc", exc=err, **fields)


def log_event(mod: str, event: str, msg: str = "", *, level: str = "INFO", trace: str = "", **fields) -> str:
    return emit(msg or event, level=level, mod=mod, trace=trace, event=event, **fields)
