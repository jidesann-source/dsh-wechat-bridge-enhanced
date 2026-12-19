#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""B 站内置看片 · 本地抽帧 / 3×3 拼图 / 原图放大 / 音频提取工具（仅标准库 + Pillow + ffmpeg CLI）。

用法（stdout 最后一行恒为单行 JSON；诊断走 stderr；失败退出码 1 但仍输出 {"ok": false, ...}）：
  python wx_bili_frames.py --mode plan  --duration 120 --target 27 [--peaks "10,20"] [--scene "5,15"]
  python wx_bili_frames.py --mode grid  --video v.mp4 --out-dir OUT --duration 120 --target 27 --peaks "10,20" [--scene "5,15"] [--prefix sheet]
  python wx_bili_frames.py --mode zoom  --video v.mp4 --out-dir OUT --start 10 --end 14 [--max-frames 3] [--prefix one] [--duration 120]
  python wx_bili_frames.py --mode audio --video v.mp4 [--audio a.m4s] --out audio.wav

说明：
  - grid 一次解析 `select='gt(scene,0.32)',showinfo` 的场景切换点（输入前加 `-skip_frame nokey` 仅解码关键帧，
    避免全片逐帧解码；检测失败静默 []，候选不足由均匀保底补齐），与 peaks、均匀保底一起喂
    plan_frames；逐时间戳抽帧（单帧提取统一用输入前 `-ss` 快速定位），按从左到右、从上到下拼 3×3 网格
    （单格 512×288，总图 1536×864，居中裁切适配，JPEG quality=88），每格左上角半透明黑底 + 白字 MM:SS 水印；
    临时单帧文件自动清理。
  - zoom 在 [start,end] 窗口内均匀抽 1..min(3,max_frames) 张原分辨率单帧（不缩放，JPEG quality=90）。
  - audio 提取 16kHz 单声道 WAV（有 --audio 时以音频文件为输入，不要求 --video）。
  - 本脚本不访问网络、不读写凭据；纯规划/解析函数可 import 且无副作用。
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

FFMPEG = os.environ.get('WX_BILI_FFMPEG') or 'ffmpeg'
SHEET_COLS = 3
SHEET_ROWS = 3
CELL_W = 512
CELL_H = 288
SHEET_W = CELL_W * SHEET_COLS
SHEET_H = CELL_H * SHEET_ROWS
SHEET_QUALITY = 88
ZOOM_QUALITY = 90
SCENE_THRESHOLD = 0.32
MAX_FRAMES_PER_SHEET = SHEET_COLS * SHEET_ROWS


class CliError(Exception):
    """命令行参数错误（由 main 捕获并转换为 JSON）。"""


class JsonArgumentParser(argparse.ArgumentParser):
    """argparse 的 error 不直接退出，而是抛 CliError 让 main 输出 ok:false JSON。"""

    def error(self, message):  # noqa: D401 - argparse hook
        raise CliError(message)


# ======================================================================
# 纯函数：时间戳 / 候选解析 / 选帧规划
# ======================================================================

def format_timestamp(seconds):
    """秒 → MM:SS（MM 可大于 99；向下取整到秒）。"""
    try:
        value = float(seconds)
    except (TypeError, ValueError):
        value = 0.0
    if not math.isfinite(value) or value < 0:
        value = 0.0
    total = int(math.floor(value + 1e-6))
    return f'{total // 60:02d}:{total % 60:02d}'


def parse_time_csv(raw):
    """解析逗号分隔秒数（也接受 list）；忽略空项/非数值/NaN/inf/负数，升序去重。"""
    if raw is None:
        return []
    if isinstance(raw, (list, tuple)):
        items = raw
    else:
        items = str(raw).split(',')
    values = []
    for item in items:
        if isinstance(item, bool) or item is None:
            continue
        text = str(item).strip()
        if not text:
            continue
        try:
            value = float(text)
        except (TypeError, ValueError):
            continue
        if math.isfinite(value) and value >= 0:
            values.append(value)
    return sorted(set(values))


def parse_showinfo_times(text):
    """从 ffmpeg showinfo 日志中解析 pts_time（升序去重；非法忽略）。"""
    values = []
    for match in re.finditer(r'pts_time:\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))', str(text or '')):
        try:
            value = float(match.group(1))
        except (TypeError, ValueError):
            continue
        if math.isfinite(value) and value >= 0:
            values.append(value)
    return sorted(set(values))


def _sanitize_candidates(raw, duration):
    """候选时间戳过滤：仅保留有限且落在 [0, duration) 的值，升序去重。"""
    out = []
    if raw is None:
        return out
    if isinstance(raw, (list, tuple)):
        items = raw
    elif isinstance(raw, str):
        items = raw.split(',')
    else:
        items = [raw]
    for item in items:
        if isinstance(item, bool) or item is None:
            continue
        try:
            value = float(str(item).strip())
        except (TypeError, ValueError):
            continue
        if math.isfinite(value) and 0.0 <= value < duration:
            out.append(value)
    return sorted(set(out))


def _gap_capacities(sorted_times, duration, min_gap):
    """按已选时间点把 [0, duration) 切成若干可插入区间，返回每个区间的 [lo, hi] 与最大可插数量。"""
    eps = 1e-9
    hi_limit = max(0.0, duration - 1e-6)
    gaps = []

    def make_gap(lo, hi):
        lo = max(0.0, lo)
        hi = min(hi_limit, hi)
        if hi < lo - eps:
            cap = 0
        else:
            cap = max(0, int(math.floor((hi - lo) / min_gap + 1e-9)) + 1)
        gaps.append({'lo': lo, 'hi': hi, 'cap': cap})

    if not sorted_times:
        make_gap(0.0, hi_limit)
        return gaps
    make_gap(0.0, sorted_times[0] - min_gap)
    for left, right in zip(sorted_times, sorted_times[1:]):
        make_gap(left + min_gap, right - min_gap)
    make_gap(sorted_times[-1] + min_gap, hi_limit)
    return gaps


def _place_in_gap(lo, hi, count):
    """在一个可行区间内均匀放置 count 个点，保证两两间距 >= min_gap（count <= cap 时）。"""
    if count <= 0:
        return []
    if hi < lo:
        hi = lo
    if count == 1:
        return [(lo + hi) / 2.0]
    spacing = (hi - lo) / (count - 1)
    return [lo + i * spacing for i in range(count)]


def plan_frames(duration, target, peaks=None, scene=None):
    """三源融合选帧规划（纯算法）。

    规则：
      - duration 必须为有限正数；target 必须为正整数；否则抛 ValueError('invalid_duration'|'invalid_target')。
      - min_gap = max(1.5, duration / (target * 2))；相邻间隔 < min_gap 视为扎堆（按 峰值 > 场景 > 均匀 优先级保留先到者）。
      - peaks 与 scene 各最多占 floor(target * 0.35)（按当前目标动态配额，防扎堆）。
      - 均匀保底用“可行区间容量 + 按容量比例分配 + 区间内均匀铺满”补齐，确保覆盖前中后段。
      - 若时长过短无法放下 target，则按可行上限缩减并令 target = len(times)。
      - 始终 0 <= t < duration 且严格升序；peaks/scene 为空或非法时退化为纯均匀。
    """
    try:
        dur = float(duration)
    except (TypeError, ValueError):
        raise ValueError('invalid_duration')
    if not math.isfinite(dur) or dur <= 0:
        raise ValueError('invalid_duration')
    if isinstance(target, bool):
        raise ValueError('invalid_target')
    try:
        target_float = float(target)
    except (TypeError, ValueError):
        raise ValueError('invalid_target')
    if not math.isfinite(target_float) or target_float != int(target_float) or int(target_float) < 1:
        raise ValueError('invalid_target')
    requested = int(target_float)
    peak_list = _sanitize_candidates(peaks, dur)
    scene_list = _sanitize_candidates(scene, dur)

    target = requested
    accepted = []  # [(time, source)]
    counts = {'peak': 0, 'scene': 0, 'uniform': 0}
    min_gap = 1.5
    gaps = []

    def feasible_with(candidates, gap):
        times = sorted(value for value, _ in candidates)
        return len(candidates) + sum(item['cap'] for item in _gap_capacities(times, dur, gap))

    while True:
        quota = max(0, int(math.floor(target * 0.35 + 1e-9)))
        accepted = []
        counts = {'peak': 0, 'scene': 0, 'uniform': 0}
        min_gap = max(1.5, dur / (target * 2.0))

        def try_add(value, source):
            for existing, _ in accepted:
                if abs(value - existing) < min_gap - 1e-9:
                    return False
            accepted.append((float(value), source))
            counts[source] += 1
            return True

        for value in peak_list:
            if counts['peak'] >= quota:
                break
            try_add(value, 'peak')
        for value in scene_list:
            if counts['scene'] >= quota:
                break
            try_add(value, 'scene')

        # 修复：若已接收的峰值/场景点把时间轴切碎导致放不下 target，则按“移除后可行数最大”贪心
        # 丢弃最不划算的候选（同效时优先丢场景、再丢靠后的点），直到能装满 target 或已无可丢。
        while accepted:
            current_feasible = feasible_with(accepted, min_gap)
            if current_feasible >= target:
                break
            best_key = None
            best_idx = -1
            for idx in range(len(accepted)):
                trial = accepted[:idx] + accepted[idx + 1:]
                feas = feasible_with(trial, min_gap)
                priority = 1 if accepted[idx][1] == 'scene' else 0
                key = (feas, priority, idx)
                if best_key is None or key > best_key:
                    best_key = key
                    best_idx = idx
            if best_idx < 0:
                break
            removed = accepted.pop(best_idx)
            counts[removed[1]] -= 1

        sorted_accepted = sorted(value for value, _ in accepted)
        gaps = _gap_capacities(sorted_accepted, dur, min_gap)
        total_cap = sum(gap['cap'] for gap in gaps)
        feasible = len(accepted) + total_cap
        if feasible >= target:
            break
        # 丢弃全部候选后仍放不下：纯由时长决定，按可行上限缩减 target 后重算配额。
        new_target = min(target, feasible)
        if new_target <= 0:
            target = 0
            break
        if new_target >= target:
            break
        target = new_target

    if target <= 0:
        return {'ok': True, 'duration': dur, 'requestedTarget': requested, 'target': 0, 'times': [],
                'counts': {'peak': 0, 'scene': 0, 'uniform': 0}}

    sorted_accepted = sorted(value for value, _ in accepted)
    gaps = _gap_capacities(sorted_accepted, dur, min_gap)
    total_cap = sum(gap['cap'] for gap in gaps)
    need = min(max(0, target - len(accepted)), total_cap)

    alloc = [0] * len(gaps)
    if need > 0 and total_cap > 0:
        remainders = []
        assigned = 0
        for idx, gap in enumerate(gaps):
            if gap['cap'] <= 0:
                continue
            exact = need * gap['cap'] / total_cap
            base = min(gap['cap'], int(math.floor(exact)))
            alloc[idx] = base
            assigned += base
            remainders.append((exact - base, -idx, idx))
        left = need - assigned
        for _, _, idx in sorted(remainders, reverse=True):
            if left <= 0:
                break
            if alloc[idx] < gaps[idx]['cap']:
                alloc[idx] += 1
                left -= 1
        while left > 0:
            progressed = False
            for idx, gap in enumerate(gaps):
                if left <= 0:
                    break
                if alloc[idx] < gap['cap']:
                    alloc[idx] += 1
                    left -= 1
                    progressed = True
            if not progressed:
                break

    for idx, gap in enumerate(gaps):
        count = alloc[idx]
        if count <= 0:
            continue
        for value in _place_in_gap(gap['lo'], gap['hi'], count):
            clamped = max(0.0, min(float(value), dur - 1e-6))
            accepted.append((clamped, 'uniform'))
            counts['uniform'] += 1

    accepted.sort(key=lambda item: item[0])
    times = [float(value) for value, _ in accepted]
    # 防御性去重/约束（正常路径不会触发）
    cleaned = []
    for value in times:
        if value < 0 or value >= dur:
            continue
        if cleaned and value <= cleaned[-1]:
            continue
        cleaned.append(value)
    return {
        'ok': True,
        'duration': dur,
        'requestedTarget': requested,
        'target': len(cleaned),
        'times': cleaned,
        'counts': counts,
    }


def resolve_zoom_times(start, end, duration, max_frames=3):
    """计算 zoom 窗口内均匀抽取的时间点（返回 (clamped_start, clamped_end, times)；无效窗口抛 ValueError）。"""
    try:
        raw_start = float(start)
        raw_end = float(end)
        dur = float(duration)
    except (TypeError, ValueError):
        raise ValueError('invalid_window')
    if not (math.isfinite(raw_start) and math.isfinite(raw_end) and math.isfinite(dur)) or dur <= 0:
        raise ValueError('invalid_window')
    clamped_start = max(0.0, min(raw_start, dur))
    clamped_end = max(0.0, min(raw_end, dur))
    if clamped_end <= clamped_start:
        raise ValueError('invalid_window')
    try:
        max_raw = int(max_frames)
    except (TypeError, ValueError):
        max_raw = 3
    count = max(1, min(3, max_raw))
    if count == 1:
        times = [(clamped_start + clamped_end) / 2.0]
    else:
        times = [clamped_start + (clamped_end - clamped_start) * i / (count - 1) for i in range(count)]
    return clamped_start, clamped_end, times


# ======================================================================
# 外部进程辅助：ffmpeg 探测 / 场景检测 / 单帧抽取 / 音频
# ======================================================================

def _run_ffmpeg(args, timeout=60):
    return subprocess.run(
        [FFMPEG, *args],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        timeout=timeout,
        check=False,
    )


def probe_media_duration(video, timeout=30):
    """用 `ffmpeg -i` 解析容器 Duration（无 ffprobe 也可用）；Duration 为 N/A 时回退解码统计；失败返回 None。"""
    try:
        proc = subprocess.run(
            [FFMPEG, '-hide_banner', '-nostats', '-i', str(video)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            timeout=timeout,
            check=False,
        )
    except Exception:
        return None
    text = (proc.stderr or b'').decode('utf-8', 'replace')
    match = re.search(r'Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)', text)
    if match:
        try:
            value = int(match.group(1)) * 3600 + int(match.group(2)) * 60 + float(match.group(3))
        except (TypeError, ValueError):
            value = 0.0
        if math.isfinite(value) and value > 0:
            return value
    # 回退：m4s / 分片 MP4 等 Duration 可能显示 N/A，解码到 null 统计末尾 time=。
    try:
        proc2 = subprocess.run(
            [FFMPEG, '-hide_banner', '-nostats', '-i', str(video), '-an', '-sn', '-dn', '-f', 'null', '-'],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            timeout=120,
            check=False,
        )
    except Exception:
        return None
    text2 = (proc2.stderr or b'').decode('utf-8', 'replace')
    best = None
    for item in re.finditer(r'time=(\d+):(\d+):(\d+(?:\.\d+)?)', text2):
        try:
            value = int(item.group(1)) * 3600 + int(item.group(2)) * 60 + float(item.group(3))
        except (TypeError, ValueError):
            continue
        if math.isfinite(value) and value > 0 and (best is None or value > best):
            best = value
    return best


def detect_scene_times(video, duration=None, timeout=180):
    """一次 ffmpeg 调用检测镜头切换点：select='gt(scene,0.32)',showinfo；失败静默返回 []。

    输入前加 `-skip_frame nokey`：只解码关键帧计算场景分数，避免整片逐帧解码拖慢抽帧。
    关键帧稀疏导致候选不足时，plan_frames 仍会用均匀保底补齐 target。
    """
    cmd = [
        FFMPEG, '-hide_banner', '-nostats', '-loglevel', 'info',
        '-skip_frame', 'nokey', '-i', str(video),
        '-an', '-sn', '-dn', '-vf', "select='gt(scene,0.32)',showinfo", '-f', 'null', '-',
    ]
    try:
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout, check=False)
    except Exception as exc:  # ffmpeg 缺失 / 超时 / 解码错误 → 纯均匀退化
        print(f'[wx_bili_frames] scene detection skipped: {type(exc).__name__}', file=sys.stderr)
        return []
    text = (proc.stderr or b'').decode('utf-8', 'replace') + '\n' + (proc.stdout or b'').decode('utf-8', 'replace')
    times = parse_showinfo_times(text)
    if duration is not None and math.isfinite(float(duration)):
        times = [value for value in times if value < float(duration)]
    if proc.returncode != 0 and not times:
        print(f'[wx_bili_frames] scene detection failed (ffmpeg exit {proc.returncode}); fallback to uniform', file=sys.stderr)
    return times


def extract_frame(video, time_sec, out_path, timeout=45):
    """抽取 time_sec 处单帧到 out_path（PNG/JPEG 由后缀决定）；失败时回退到稍早位置重试。"""
    target = max(0.0, float(time_sec))
    attempts = [target]
    if target > 0.08:
        attempts.append(max(0.0, target - 0.06))
    if target > 0.20:
        attempts.append(max(0.0, target - 0.18))
    out = Path(out_path)
    for seek in attempts:
        try:
            if out.exists():
                out.unlink()
        except OSError:
            pass
        cmd = [
            FFMPEG, '-hide_banner', '-nostats', '-loglevel', 'error', '-y',
            '-ss', f'{seek:.6f}', '-i', str(video),
            '-frames:v', '1', '-an', '-sn', '-dn',
        ]
        suffix = out.suffix.lower()
        if suffix in ('.jpg', '.jpeg'):
            cmd += ['-q:v', '2']
        cmd.append(str(out))
        try:
            proc = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=timeout, check=False)
        except Exception:
            continue
        try:
            if proc.returncode == 0 and out.exists() and out.stat().st_size > 0:
                return True
        except OSError:
            continue
    return False


# ======================================================================
# 水印 / 拼图 / 字体
# ======================================================================

_FONT_CACHE = {}


def _load_font(size):
    if size in _FONT_CACHE:
        return _FONT_CACHE[size]
    try:
        from PIL import ImageFont
    except Exception:
        _FONT_CACHE[size] = None
        return None
    font = None
    candidates = [
        'arialbd.ttf', 'arial.ttf',
        r'C:\Windows\Fonts\arialbd.ttf', r'C:\Windows\Fonts\arial.ttf',
        r'C:\Windows\Fonts\segoeuib.ttf', r'C:\Windows\Fonts\msyhbd.ttc',
        'DejaVuSans-Bold.ttf', 'DejaVuSans.ttf',
    ]
    for name in candidates:
        try:
            font = ImageFont.truetype(name, size)
            break
        except Exception:
            continue
    if font is None:
        try:
            font = ImageFont.load_default(size=size)
        except Exception:
            try:
                font = ImageFont.load_default()
            except Exception:
                font = None
    _FONT_CACHE[size] = font
    return font


def stamp_cell(cell, timestamp):
    """给单格左上角叠加半透明黑底 + 白字 MM:SS 水印（返回 RGB 新图）。"""
    from PIL import Image, ImageDraw
    base = cell.convert('RGBA')
    overlay = Image.new('RGBA', base.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    font = _load_font(22)
    x, y = 10, 10
    if font is not None:
        try:
            bbox = draw.textbbox((0, 0), timestamp, font=font)
        except Exception:
            bbox = (0, 0, max(1, len(timestamp)) * 13, 22)
        text_w = max(1, bbox[2] - bbox[0])
        text_h = max(1, bbox[3] - bbox[1])
        pad_x, pad_y = 8, 5
        draw.rectangle((x, y, x + text_w + pad_x * 2, y + text_h + pad_y * 2), fill=(0, 0, 0, 150))
        try:
            draw.text((x + pad_x - bbox[0], y + pad_y - bbox[1]), timestamp, font=font, fill=(255, 255, 255, 255))
        except Exception:
            pass
    return Image.alpha_composite(base, overlay).convert('RGB')


def _safe_unlink(path):
    try:
        target = Path(path)
        if target.exists():
            target.unlink()
    except Exception:
        pass


def _sanitize_prefix(raw, default):
    text = str(raw or '').strip()
    if not text:
        return default
    text = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', '_', text)
    text = text.strip(' ._')
    return text[:60] or default


def _to_float(raw):
    if raw is None or isinstance(raw, bool):
        return None
    try:
        value = float(str(raw).strip())
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) else None


def _to_positive_int(raw):
    if raw is None or isinstance(raw, bool):
        return None
    try:
        value = float(str(raw).strip())
    except (TypeError, ValueError):
        return None
    if not math.isfinite(value) or value != int(value) or int(value) < 1:
        return None
    return int(value)


# ======================================================================
# 模式实现：plan / grid / zoom / audio
# ======================================================================

def run_plan(args):
    duration = _to_float(args.duration)
    if duration is None or duration <= 0:
        return {'ok': False, 'reason': 'invalid_duration', 'detail': '--duration 必须为有限正数（秒）'}
    target = _to_positive_int(args.target)
    if target is None:
        return {'ok': False, 'reason': 'invalid_target', 'detail': '--target 必须为正整数'}
    try:
        return plan_frames(duration, target, peaks=parse_time_csv(args.peaks), scene=parse_time_csv(args.scene))
    except ValueError as exc:
        return {'ok': False, 'reason': str(exc)}


def run_grid(args):
    video_raw = str(args.video or '').strip()
    if not video_raw:
        return {'ok': False, 'reason': 'invalid_args', 'detail': '缺少 --video'}
    video = Path(video_raw)
    if not video.is_file():
        return {'ok': False, 'reason': 'video_not_found', 'detail': f'视频文件不存在: {video_raw}'}
    duration = _to_float(args.duration)
    if duration is None or duration <= 0:
        return {'ok': False, 'reason': 'invalid_duration', 'detail': '--duration 必须为有限正数（秒）'}
    target = _to_positive_int(args.target)
    if target is None:
        return {'ok': False, 'reason': 'invalid_target', 'detail': '--target 必须为正整数'}
    out_dir_raw = str(args.out_dir or '').strip()
    if not out_dir_raw:
        return {'ok': False, 'reason': 'invalid_args', 'detail': '缺少 --out-dir'}
    out_dir = Path(out_dir_raw)
    prefix = _sanitize_prefix(args.prefix, 'sheet')
    peaks = parse_time_csv(args.peaks)
    if args.scene is not None:
        scene = [value for value in parse_time_csv(args.scene) if value < duration]
    else:
        scene = detect_scene_times(video, duration=duration)
    try:
        plan = plan_frames(duration, target, peaks=peaks, scene=scene)
    except ValueError as exc:
        return {'ok': False, 'reason': str(exc)}
    times = plan['times']
    requested_target = plan['requestedTarget']
    try:
        out_dir.mkdir(parents=True, exist_ok=True)
    except Exception as exc:
        return {'ok': False, 'reason': 'out_dir_failed', 'detail': f'无法创建输出目录: {type(exc).__name__}'}

    tmpdir = Path(tempfile.mkdtemp(prefix='wx-bili-frames-'))
    skipped = []
    created = []
    try:
        extracted = []  # [(time, png_path)]
        for idx, value in enumerate(times):
            tmp_path = tmpdir / f'frame-{idx:03d}.png'
            if extract_frame(video, value, tmp_path):
                extracted.append((value, tmp_path))
            else:
                skipped.append({'time': value, 'timestamp': format_timestamp(value), 'reason': 'extract_failed'})
        if not extracted:
            return {'ok': False, 'reason': 'frame_extract_failed', 'duration': duration, 'target': 0,
                    'times': times, 'frames': [], 'grids': [], 'skipped': skipped}
        try:
            from PIL import Image, ImageOps
        except Exception as exc:
            return {'ok': False, 'reason': 'pillow_unavailable', 'detail': f'Pillow 不可用: {type(exc).__name__}'}

        decoded = []  # [(meta, cell_image)]
        for value, tmp_path in extracted:
            meta = {'time': value, 'timestamp': format_timestamp(value)}
            try:
                with Image.open(tmp_path) as img0:
                    img = ImageOps.exif_transpose(img0).convert('RGB')
                    cell = ImageOps.fit(img, (CELL_W, CELL_H), method=Image.Resampling.LANCZOS, centering=(0.5, 0.5))
                    cell.load()
                decoded.append((meta, cell))
            except Exception:
                skipped.append({'time': value, 'timestamp': meta['timestamp'], 'reason': 'decode_failed'})
        if not decoded:
            return {'ok': False, 'reason': 'frame_extract_failed', 'duration': duration, 'target': 0,
                    'times': times, 'frames': [], 'grids': [], 'skipped': skipped}

        frames = [meta for meta, _ in decoded]
        grids = []
        sheet_count = (len(decoded) + MAX_FRAMES_PER_SHEET - 1) // MAX_FRAMES_PER_SHEET
        for grid_index in range(sheet_count):
            chunk = decoded[grid_index * MAX_FRAMES_PER_SHEET:(grid_index + 1) * MAX_FRAMES_PER_SHEET]
            sheet = Image.new('RGB', (SHEET_W, SHEET_H), (0, 0, 0))
            grid_frames = []
            for cell_index, (meta, cell) in enumerate(chunk):
                row = cell_index // SHEET_COLS
                col = cell_index % SHEET_COLS
                try:
                    stamped = stamp_cell(cell, meta['timestamp'])
                    sheet.paste(stamped, (col * CELL_W, row * CELL_H))
                except Exception:
                    skipped.append({'time': meta['time'], 'timestamp': meta['timestamp'], 'reason': 'stamp_failed'})
                    continue
                grid_frames.append({'time': meta['time'], 'timestamp': meta['timestamp'], 'row': row, 'col': col})
            sheet_path = (out_dir / f'{prefix}-g{grid_index + 1}.jpg').resolve()
            sheet.save(sheet_path, 'JPEG', quality=SHEET_QUALITY)
            created.append(sheet_path)
            grids.append({'path': str(sheet_path), 'index': grid_index + 1, 'frames': grid_frames})

        emitted_keys = {(item['time']) for grid in grids for item in grid['frames']}
        frames = [meta for meta in frames if meta['time'] in emitted_keys]
        if not grids or not frames:
            for path in created:
                _safe_unlink(path)
            return {'ok': False, 'reason': 'frame_extract_failed', 'duration': duration, 'target': 0,
                    'times': times, 'frames': [], 'grids': [], 'skipped': skipped}
        return {
            'ok': True,
            'duration': duration,
            'requestedTarget': requested_target,
            'target': len(frames),
            'times': times,
            'frames': frames,
            'grids': grids,
            'skipped': skipped,
        }
    except Exception as exc:
        for path in created:
            _safe_unlink(path)
        print(f'[wx_bili_frames] grid failed: {type(exc).__name__}: {exc}', file=sys.stderr)
        return {'ok': False, 'reason': 'grid_failed', 'detail': f'{type(exc).__name__}: {str(exc)[:200]}'}
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def run_zoom(args):
    video_raw = str(args.video or '').strip()
    if not video_raw:
        return {'ok': False, 'reason': 'invalid_args', 'detail': '缺少 --video'}
    video = Path(video_raw)
    if not video.is_file():
        return {'ok': False, 'reason': 'video_not_found', 'detail': f'视频文件不存在: {video_raw}'}
    out_dir_raw = str(args.out_dir or '').strip()
    if not out_dir_raw:
        return {'ok': False, 'reason': 'invalid_args', 'detail': '缺少 --out-dir'}
    raw_start = _to_float(args.start)
    raw_end = _to_float(args.end)
    if raw_start is None or raw_end is None:
        return {'ok': False, 'reason': 'invalid_window', 'detail': '--start/--end 必须为有限数字（秒）'}
    duration = _to_float(getattr(args, 'duration', None)) if getattr(args, 'duration', None) is not None else None
    if duration is not None and duration <= 0:
        return {'ok': False, 'reason': 'invalid_duration', 'detail': '--duration 必须为有限正数（秒）'}
    if duration is None:
        duration = probe_media_duration(video)
    if duration is None or duration <= 0:
        return {'ok': False, 'reason': 'duration_unavailable', 'detail': '无法探测视频时长，请通过 --duration 指定'}
    try:
        clamped_start, clamped_end, times = resolve_zoom_times(raw_start, raw_end, duration, args.max_frames)
    except ValueError:
        return {'ok': False, 'reason': 'invalid_window',
                'detail': f'无效时间窗口: start={raw_start}, end={raw_end}, duration={duration}'}
    out_dir = Path(out_dir_raw)
    try:
        out_dir.mkdir(parents=True, exist_ok=True)
    except Exception as exc:
        return {'ok': False, 'reason': 'out_dir_failed', 'detail': f'无法创建输出目录: {type(exc).__name__}'}
    prefix = _sanitize_prefix(args.prefix, 'one')
    tmpdir = Path(tempfile.mkdtemp(prefix='wx-bili-zoom-'))
    frames = []
    skipped = []
    created = []
    try:
        try:
            from PIL import Image, ImageOps
        except Exception as exc:
            return {'ok': False, 'reason': 'pillow_unavailable', 'detail': f'Pillow 不可用: {type(exc).__name__}'}
        for idx, value in enumerate(times):
            # 贴近视频末尾时轻微回退，避免在精确 EOF 处抽不到帧
            seek_time = value
            if seek_time > duration - 0.03:
                seek_time = max(0.0, min(duration - 0.05, value))
                if seek_time < 0:
                    seek_time = 0.0
            tmp_png = tmpdir / f'zoom-{idx:03d}.png'
            if not extract_frame(video, seek_time, tmp_png):
                skipped.append({'time': seek_time, 'timestamp': format_timestamp(seek_time), 'reason': 'extract_failed'})
                continue
            out_path = (out_dir / f'{prefix}-z{idx + 1}.jpg').resolve()
            try:
                with Image.open(tmp_png) as img0:
                    img = ImageOps.exif_transpose(img0).convert('RGB')
                    img.save(out_path, 'JPEG', quality=ZOOM_QUALITY)
            except Exception:
                _safe_unlink(out_path)
                skipped.append({'time': seek_time, 'timestamp': format_timestamp(seek_time), 'reason': 'encode_failed'})
                continue
            created.append(out_path)
            frames.append({'path': str(out_path), 'time': seek_time, 'timestamp': format_timestamp(seek_time)})
        if not frames:
            for path in created:
                _safe_unlink(path)
            return {'ok': False, 'reason': 'frame_extract_failed', 'start': clamped_start, 'end': clamped_end,
                    'frames': [], 'skipped': skipped}
        return {'ok': True, 'start': clamped_start, 'end': clamped_end, 'frames': frames, 'skipped': skipped}
    except Exception as exc:
        for path in created:
            _safe_unlink(path)
        print(f'[wx_bili_frames] zoom failed: {type(exc).__name__}: {exc}', file=sys.stderr)
        return {'ok': False, 'reason': 'zoom_failed', 'detail': f'{type(exc).__name__}: {str(exc)[:200]}'}
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def run_audio(args):
    audio_raw = str(args.audio or '').strip()
    video_raw = str(args.video or '').strip()
    if audio_raw:
        source_raw = audio_raw
    else:
        if not video_raw:
            return {'ok': False, 'reason': 'invalid_args', 'detail': '缺少 --video 或 --audio'}
        source_raw = video_raw
    source = Path(source_raw)
    if not source.is_file():
        return {'ok': False, 'reason': 'audio_input_not_found', 'detail': f'输入文件不存在: {source_raw}'}
    out_raw = str(args.out or '').strip()
    if not out_raw:
        return {'ok': False, 'reason': 'invalid_args', 'detail': '缺少 --out'}
    out = Path(out_raw)
    try:
        out.parent.mkdir(parents=True, exist_ok=True)
    except Exception as exc:
        return {'ok': False, 'reason': 'out_dir_failed', 'detail': f'无法创建输出目录: {type(exc).__name__}'}
    _safe_unlink(out)
    cmd = [
        FFMPEG, '-hide_banner', '-nostats', '-loglevel', 'error', '-y',
        '-i', str(source), '-vn', '-sn', '-dn',
        '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', str(out),
    ]
    try:
        proc = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=600, check=False)
    except Exception as exc:
        _safe_unlink(out)
        return {'ok': False, 'reason': 'audio_extract_failed', 'detail': f'{type(exc).__name__}: {str(exc)[:160]}'}
    try:
        good = proc.returncode == 0 and out.exists() and out.stat().st_size > 0
    except OSError:
        good = False
    if not good:
        _safe_unlink(out)
        lines = (proc.stderr or b'').decode('utf-8', 'replace').strip().splitlines()
        detail = lines[-1] if lines else f'ffmpeg exit {proc.returncode}'
        return {'ok': False, 'reason': 'audio_extract_failed', 'detail': detail[:240]}
    result = {'ok': True, 'wav': str(out.resolve()), 'bytes': out.stat().st_size}
    duration = probe_media_duration(out)
    if duration is not None:
        result['duration'] = round(duration, 3)
    return result


# ======================================================================
# CLI
# ======================================================================

def build_parser():
    parser = JsonArgumentParser(
        prog='wx_bili_frames.py',
        description='B 站内置看片：三源融合抽帧 / 3×3 水印网格图 / 原图局部放大 / 16kHz 单声道 WAV 提取',
    )
    parser.add_argument('--mode', required=True, choices=['plan', 'grid', 'zoom', 'audio'])
    parser.add_argument('--video', default=None, help='本地视频文件（grid/zoom/audio 用）')
    parser.add_argument('--out-dir', dest='out_dir', default=None, help='grid/zoom 输出目录')
    parser.add_argument('--duration', default=None, help='视频时长（秒）；grid/plan 必填，zoom 可选覆盖探测值')
    parser.add_argument('--target', default=None, help='目标抽帧总数（正整数）')
    parser.add_argument('--peaks', default='', help='高能波峰时间戳 CSV（秒）')
    parser.add_argument('--scene', default=None, help='镜头切换时间戳 CSV（秒）；grid 不传则用 ffmpeg 检测')
    parser.add_argument('--prefix', default=None, help='输出文件名前缀（默认 grid=sheet，zoom=one）')
    parser.add_argument('--max-frames', dest='max_frames', type=int, default=3, help='zoom 最多抽 1..3 帧（默认 3）')
    parser.add_argument('--start', default=None, help='zoom 起点（秒）')
    parser.add_argument('--end', default=None, help='zoom 终点（秒）')
    parser.add_argument('--out', default=None, help='audio 输出 WAV 路径')
    parser.add_argument('--audio', default=None, help='audio 输入音频文件（可选，替代 --video 作为输入）')
    return parser


def _emit(result):
    try:
        sys.stdout.write(json.dumps(result, ensure_ascii=False, separators=(',', ':')) + '\n')
        sys.stdout.flush()
    except Exception:
        try:
            sys.stdout.write(json.dumps(result, ensure_ascii=True, separators=(',', ':')) + '\n')
            sys.stdout.flush()
        except Exception:
            pass


def main(argv=None):
    try:
        try:
            sys.stdout.reconfigure(encoding='utf-8', errors='replace')
            sys.stderr.reconfigure(encoding='utf-8', errors='replace')
        except Exception:
            pass
        try:
            args = build_parser().parse_args(argv)
            if args.mode == 'plan':
                result = run_plan(args)
            elif args.mode == 'grid':
                result = run_grid(args)
            elif args.mode == 'zoom':
                result = run_zoom(args)
            else:
                result = run_audio(args)
        except CliError as exc:
            result = {'ok': False, 'reason': 'invalid_args', 'detail': str(exc)[:300]}
        except SystemExit:
            raise
        except Exception as exc:
            print(f'[wx_bili_frames] internal error: {type(exc).__name__}: {exc}', file=sys.stderr)
            result = {'ok': False, 'reason': 'internal_error', 'detail': f'{type(exc).__name__}: {str(exc)[:200]}'}
    except SystemExit:
        raise
    _emit(result)
    return 0 if result.get('ok') else 1


if __name__ == '__main__':
    sys.exit(main())
