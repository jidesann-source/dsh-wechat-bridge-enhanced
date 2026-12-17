# -*- coding: utf-8 -*-
"""看图前统一把微信图片整理成视觉接口能吃的 JPEG。

为什么要这一层：
  - 微信落盘的图片不一定和扩展名一致，也不一定是 JPEG/PNG；
  - 表情包 GIF 的第一帧经常是全透明的，视觉接口只看第一帧就会「看见白图」；
  - WebP/BMP/TIFF/HEIC/AVIF 等格式各家视觉接口支持不一，直传容易 400；
  - 透明图直接转 RGB 会发黑/发白，白字贴纸还会和白底融成一片。

这里只做本地解码、转码、选帧、铺底和限尺寸，不发网络、不碰微信、不读数据库。
Node 侧 lib/vision.js 与 Python 侧 wechat_bridge.py 共用本模块。
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import uuid

# Pillow 延迟导入：桥接启动阶段不装/没装 Pillow 时也不影响其它功能。
try:  # pragma: no cover - 由调用方兜底
    from PIL import Image, ImageChops, ImageDraw, ImageOps, ImageStat
    Image.MAX_IMAGE_PIXELS = 40_000_000
except Exception:  # noqa: BLE001
    Image = None
    ImageChops = None
    ImageDraw = None
    ImageOps = None
    ImageStat = None

# 兼容包导入与直接脚本运行（python bridge/wx_vision.py）。
_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)
try:
    from . import wx_wxgf
except ImportError:
    import wx_wxgf
try:
    from . import wx_logger
except ImportError:
    import wx_logger


def _vlog(level, msg, *, trace_id="", event="vision.prep", **fields):
    """wx_vision 日志只允许写 stderr/文件，绝不向 stdout 输出非 JSON 行。"""
    try:
        return wx_logger.emit(
            msg, level=level, mod="vision", trace=trace_id, event=event,
            to_stderr=True, **fields,
        )
    except Exception:
        return ""


MIME = {
    "jpeg": "image/jpeg",
    "png": "image/png",
    "gif": "image/gif",
    "webp": "image/webp",
    "bmp": "image/bmp",
    "tiff": "image/tiff",
    "heic": "image/heic",
    "avif": "image/avif",
    "ico": "image/x-icon",
    "jxl": "image/jxl",
    "wxgf": "application/octet-stream",
}

EXT_FORMAT = {
    ".jpg": "jpeg",
    ".jpeg": "jpeg",
    ".jpe": "jpeg",
    ".png": "png",
    ".gif": "gif",
    ".webp": "webp",
    ".bmp": "bmp",
    ".dib": "bmp",
    ".tif": "tiff",
    ".tiff": "tiff",
    ".heic": "heic",
    ".heif": "heic",
    ".avif": "avif",
    ".ico": "ico",
    ".jxl": "jxl",
    ".wxgf": "wxgf",
}

_HEIC_BRANDS = {
    b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis", b"hevm", b"hevs",
    b"mif1", b"msf1",
}
_AVIF_BRANDS = {b"avif", b"avis"}


def sniff(data: bytes) -> str:
    """按文件头（魔数）认格式，返回小写格式名；认不出返回空串。"""
    _t0 = time.time()
    b = bytes(data or b"")
    fmt = ""
    if len(b) >= 3 and b[:3] == b"\xff\xd8\xff":
        fmt = "jpeg"
    elif len(b) >= 8 and b[:8] == b"\x89PNG\r\n\x1a\n":
        fmt = "png"
    elif len(b) >= 6 and b[:6] in (b"GIF87a", b"GIF89a"):
        fmt = "gif"
    elif len(b) >= 12 and b[:4] == b"RIFF" and b[8:12] == b"WEBP":
        fmt = "webp"
    elif len(b) >= 2 and b[:2] == b"BM":
        fmt = "bmp"
    elif len(b) >= 4 and b[:4] in (b"II*\x00", b"MM\x00*"):
        fmt = "tiff"
    elif len(b) >= 12 and b[4:8] == b"ftyp":
        brands = [b[8:12]]
        for i in range(16, min(len(b), 64) - 3, 4):
            brands.append(b[i:i + 4])
        if any(x in _AVIF_BRANDS for x in brands):
            fmt = "avif"
        elif any(x in _HEIC_BRANDS for x in brands):
            fmt = "heic"
    elif len(b) >= 4 and b[:4] == b"\x00\x00\x01\x00":
        fmt = "ico"
    elif b.startswith(b"\xff\x0a") or b[4:12] == b"JXL \r\n\x87\n":
        fmt = "jxl"
    elif len(b) >= 4 and b[:4] == b"wxgf":
        fmt = "wxgf"
    _vlog("DEBUG", "sniff 完成", bytes=len(b), srcFmt=fmt or "unknown",
          costMs=round((time.time() - _t0) * 1000.0, 1))
    return fmt


def sniff_file(path: str) -> str:
    with open(path, "rb") as f:
        return sniff(f.read(64))


def _pil_open(path: str):
    if Image is None:
        raise RuntimeError("没有 Pillow，无法解码图片")
    im = Image.open(path)
    im.load()
    return im


def _ffmpeg_exe():
    _t0 = time.time()
    exe = shutil.which("ffmpeg")
    if exe:
        _vlog("DEBUG", "ffmpeg 可用", source="PATH", costMs=round((time.time() - _t0) * 1000.0, 1))
        return exe
    try:
        import imageio_ffmpeg  # type: ignore

        exe = imageio_ffmpeg.get_ffmpeg_exe()
        _vlog("DEBUG", "ffmpeg 可用", source="imageio_ffmpeg",
              costMs=round((time.time() - _t0) * 1000.0, 1))
        return exe
    except Exception:  # noqa: BLE001
        _vlog("WARN", "缺少 ffmpeg，特殊格式解码不可用", err="ffmpeg_not_found",
              costMs=round((time.time() - _t0) * 1000.0, 1))
        return None


def _ffmpeg_frames(src: str, workdir: str, limit: int = 24):
    """用 ffmpeg 把不支持的容器/裸流解成逐帧 PNG；失败返回空列表。"""
    _t0 = time.time()
    exe = _ffmpeg_exe()
    if not exe:
        _vlog("WARN", "ffmpeg 抽帧跳过：缺少 ffmpeg", frames=0)
        return []
    out_pat = os.path.join(workdir, "f_%03d.png")
    cmd = [exe, "-y", "-v", "error", "-i", src, "-vsync", "0",
           "-frames:v", str(int(limit)), out_pat]
    try:
        r = subprocess.run(
            cmd, capture_output=True, timeout=30,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except Exception as exc:  # noqa: BLE001
        _vlog("WARN", "ffmpeg 抽帧异常", frames=0, errType=type(exc).__name__,
              err=str(exc)[:160], costMs=round((time.time() - _t0) * 1000.0, 1))
        return []
    if r.returncode != 0:
        _vlog("WARN", "ffmpeg 抽帧失败", frames=0, rc=r.returncode,
              err="ffmpeg_returncode", costMs=round((time.time() - _t0) * 1000.0, 1))
        return []
    frames = []
    for i in range(1, int(limit) + 1):
        p = os.path.join(workdir, "f_%03d.png" % i)
        if os.path.isfile(p) and os.path.getsize(p) > 0:
            frames.append(p)
    _cost = round((time.time() - _t0) * 1000.0, 1)
    if frames:
        _vlog("DEBUG", "ffmpeg 抽帧完成", frames=len(frames), costMs=_cost)
    else:
        _vlog("WARN", "ffmpeg 未产出可用帧", frames=0, err="no_frames", costMs=_cost)
    return frames


def _decode_special(src: str, fmt: str, workdir: str):
    """HEIC/AVIF/WXGF 解成逐帧 PNG；返回图片路径列表。"""
    _t0 = time.time()
    try:
        if fmt == "wxgf":
            with open(src, "rb") as f:
                raw = f.read()
            res = wx_wxgf.decode_wxgf(raw, limit=ANIM_SAMPLE_LIMIT, ffmpeg_exe=_ffmpeg_exe())
            out_paths = []
            for idx, im in enumerate(res.frames, start=1):
                p = os.path.join(workdir, f"wxgf_{idx:03d}.png")
                im.save(p, format="PNG")
                out_paths.append(p)
            _cost = round((time.time() - _t0) * 1000.0, 1)
            if out_paths:
                _vlog("DEBUG", "wxgf 解码完成", srcFmt=fmt, wxgf=True,
                      frames=len(out_paths), costMs=_cost)
            else:
                _vlog("WARN", "wxgf 解码无可用帧", srcFmt=fmt, wxgf=True,
                      frames=0, err=("timeout" if res.timed_out else "no_frames"),
                      parseMode=res.parse_mode, costMs=_cost)
            return out_paths
        frames = _ffmpeg_frames(src, workdir)
        _vlog("DEBUG" if frames else "WARN", "特殊格式解码完成" if frames else "特殊格式解码失败",
              srcFmt=fmt, frames=len(frames), costMs=round((time.time() - _t0) * 1000.0, 1))
        return frames
    except Exception as exc:  # noqa: BLE001
        _vlog("WARN", "特殊格式解码异常", srcFmt=fmt, wxgf=(fmt == "wxgf"),
              frames=0, errType=type(exc).__name__, err=str(exc)[:160],
              costMs=round((time.time() - _t0) * 1000.0, 1))
        raise


def _alpha_stats(rgba):
    alpha = rgba.getchannel("A")
    hist = alpha.histogram()
    total = max(1, rgba.width * rgba.height)
    opaque = sum(hist[16:]) / float(total)
    semi = sum(hist[1:16]) / float(total)
    return opaque, semi


def _composite(rgba):
    """透明图铺底：普通图白底；近乎纯白的白字贴纸改深灰底，避免融成空白。"""
    bg_color = (255, 255, 255)
    try:
        alpha = rgba.getchannel("A")
        mask = alpha.point(lambda a: 255 if a > 32 else 0)
        stat = ImageStat.Stat(rgba.convert("L"), mask)
        valid = int(stat.count[0] or 0)
        avg = float(stat.mean[0] or 0.0) if valid else 0.0
        if valid > 0 and avg >= 225.0:
            bg_color = (48, 48, 48)
    except Exception:  # noqa: BLE001
        bg_color = (255, 255, 255)
    bg = Image.new("RGB", rgba.size, bg_color)
    bg.paste(rgba.convert("RGB"), mask=rgba.getchannel("A"))
    return bg


def _frame_info(rgba):
    opaque, semi = _alpha_stats(rgba)
    rgb = _composite(rgba)
    ext = rgb.getextrema()
    span = max(int(hi) - int(lo) for lo, hi in ext)
    return {
        "blank": span <= 2,
        "span": span,
        "opaque": round(opaque, 4),
        "semi": round(semi, 4),
        "width": rgba.width,
        "height": rgba.height,
    }


ANIM_SAMPLE_LIMIT = 24
ANIM_STORYBOARD_MAX_FRAMES = 6
MIN_EDGE = 32
ANIM_DIFF_THRESHOLD = 10.0
ANIM_SEQUENTIAL_DECODE_MAX = 240


def _sample_frame_indices(n: int, limit: int = ANIM_SAMPLE_LIMIT):
    """在整条动图时间轴 [0, n-1] 上均匀采样帧索引（含首尾），避免长动图漏掉后半段。"""
    n = max(1, int(n or 1))
    limit = max(2, int(limit or ANIM_SAMPLE_LIMIT))
    if n <= limit:
        return list(range(n))
    out = []
    for k in range(limit):
        idx = int(round(k * (n - 1) / float(limit - 1)))
        if not out or idx != out[-1]:
            out.append(idx)
    return out


def _frame_diff(rgb_a, rgb_b) -> float:
    """两帧 RGB 图像在 64x64 灰度缩略图上的综合像素差（0..255）。

    结合全图均值差与 4x4 分块最大块差异：底部仅换字幕或局部小表情变化的 GIF
    全图均值差很小，但局部块差异很大，能准确检出反转字幕而不会误判成静止图。
    """
    try:
        a = rgb_a.convert("L").resize((64, 64))
        b = rgb_b.convert("L").resize((64, 64))
        if ImageChops is not None:
            diff = ImageChops.difference(a, b)
            global_mean = float(ImageStat.Stat(diff).mean[0] or 0.0)
            max_block = 0.0
            for r in range(4):
                y0 = r * 16
                for c in range(4):
                    x0 = c * 16
                    bm = float(ImageStat.Stat(diff.crop((x0, y0, x0 + 16, y0 + 16))).mean[0] or 0.0)
                    if bm > max_block:
                        max_block = bm
            return max(global_mean, max_block * 0.65)
        ba = a.tobytes()
        bb = b.tobytes()
        if not ba:
            return 0.0
        return sum(abs(x - y) for x, y in zip(ba, bb)) / float(len(ba))
    except Exception:  # noqa: BLE001
        return 0.0


def _pick_storyboard_frames(valid_frames, max_cells: int = ANIM_STORYBOARD_MAX_FRAMES):
    """从按时间排序的可见候选帧里选出最具代表性的 2~6 帧拼图；变化不足返回空列表。

    采用「首帧 + 尾帧 + 贪心最远差异峰值帧」策略，精准抓住字幕切换与动作转折点。
    valid_frames 每项为 ``(frame_idx, rgb, info)``。
    """
    if len(valid_frames) < 2:
        return []
    # 计算相对首帧及相邻帧的最大画面差异；画面几乎静止的循环动图保持单帧，不浪费分辨率。
    max_diff = 0.0
    first_rgb = valid_frames[0][1]
    prev_rgb = first_rgb
    for _, rgb, _ in valid_frames[1:]:
        d1 = _frame_diff(first_rgb, rgb)
        d2 = _frame_diff(prev_rgb, rgb)
        if d1 > max_diff:
            max_diff = d1
        if d2 > max_diff:
            max_diff = d2
        prev_rgb = rgb
    if max_diff < ANIM_DIFF_THRESHOLD:
        return []

    cap = max(2, int(max_cells or ANIM_STORYBOARD_MAX_FRAMES))
    if len(valid_frames) <= cap:
        picked = list(valid_frames)
    else:
        # 固定保留首尾两帧，中间位置用贪心最大最小差异（farthest-point）挑出最具转折信息的帧
        selected_pos = [0, len(valid_frames) - 1]
        selected_set = set(selected_pos)
        while len(selected_pos) < cap:
            best_pos = -1
            best_score = -1.0
            for pos in range(1, len(valid_frames) - 1):
                if pos in selected_set:
                    continue
                cand_rgb = valid_frames[pos][1]
                min_d = min(_frame_diff(cand_rgb, valid_frames[s][1]) for s in selected_pos)
                if min_d > best_score:
                    best_score = min_d
                    best_pos = pos
            if best_pos < 0:
                break
            selected_pos.append(best_pos)
            selected_set.add(best_pos)
        selected_pos.sort()
        picked = [valid_frames[pos] for pos in selected_pos]
    return picked if len(picked) >= 2 else []


def _build_storyboard_image(rgb_list, max_edge: int = 1536):
    """把 2~6 帧 RGB 画面按时间顺序拼成网格图（2/3 帧 1xN，4 帧 2x2，5/6 帧 3x2），左上角标 1..N。"""
    count = len(rgb_list)
    if count <= 3:
        cols, rows = count, 1
    elif count == 4:
        cols, rows = 2, 2
    else:
        cols, rows = 3, (count + 2) // 3
    gap = 6
    limit = max(256, min(int(max_edge or 1536), 1536))

    base_w = max(1, max(im.width for im in rgb_list))
    base_h = max(1, max(im.height for im in rgb_list))
    max_cell_w = max(64, (limit - gap * (cols - 1)) // cols)
    max_cell_h = max(64, (limit - gap * (rows - 1)) // rows)
    scale = min(1.0, max_cell_w / float(base_w), max_cell_h / float(base_h))
    cell_w = max(32, int(round(base_w * scale)))
    cell_h = max(32, int(round(base_h * scale)))

    canvas_w = cols * cell_w + gap * (cols - 1)
    canvas_h = rows * cell_h + gap * (rows - 1)
    canvas = Image.new("RGB", (canvas_w, canvas_h), (128, 128, 128))
    draw = ImageDraw.Draw(canvas) if ImageDraw is not None else None

    for idx, src_im in enumerate(rgb_list):
        r = idx // cols
        c = idx % cols
        x0 = c * (cell_w + gap)
        y0 = r * (cell_h + gap)
        if src_im.size != (cell_w, cell_h):
            tile = src_im.resize((cell_w, cell_h), Image.LANCZOS)
        else:
            tile = src_im
        canvas.paste(tile, (x0, y0))
        if draw is not None:
            badge_w, badge_h = 22, 18
            draw.rectangle((x0 + 2, y0 + 2, x0 + 2 + badge_w, y0 + 2 + badge_h), fill=(24, 24, 24))
            draw.text((x0 + 8, y0 + 4), str(idx + 1), fill=(255, 255, 255))
    return canvas


def _choose_frame(im):
    """动图全时间轴顺序解码采样：返回最佳单帧 + 非空白候选列表（供智能关键帧拼图判定）。

    对帧数 <= ANIM_SEQUENTIAL_DECODE_MAX 的动图严格从第 0 帧逐帧顺序 seek，
    保证差分压缩 GIF（透明增量帧 / disposal）完整合成不出现缺块或残影。
    """
    try:
        n = int(getattr(im, "n_frames", 1) or 1)
    except Exception:  # noqa: BLE001
        n = 1
    if n <= 1:
        try:
            im.seek(0)
        except Exception:  # noqa: BLE001
            pass
        rgba = im.convert("RGBA")
        return 0, 1, rgba, _frame_info(rgba), []

    sample_indices = _sample_frame_indices(n)
    sample_set = set(sample_indices)
    walk_indices = range(n) if n <= ANIM_SEQUENTIAL_DECODE_MAX else sample_indices

    best = None
    valid_frames = []
    for i in walk_indices:
        try:
            im.seek(i)
            # 顺序解码推进每一帧的内部合成状态；仅在采样帧点执行完整转换与统计。
            if i not in sample_set:
                im.load()
                continue
            rgba = im.convert("RGBA")
        except Exception:  # noqa: BLE001
            continue
        info = _frame_info(rgba)
        if not info["blank"]:
            thumb_rgb = _composite(rgba)
            if max(thumb_rgb.size) > 720:
                thumb_rgb.thumbnail((720, 720), Image.LANCZOS)
            valid_frames.append((i, thumb_rgb, info))
        # 有内容优先；同样有内容时取不透明面积更大的那帧（淡入动画会越来越实）。
        score = (0 if info["blank"] else 1000) + info["opaque"] * 100 + info["span"] / 255.0
        if best is None or score > best[0]:
            best = (score, i, rgba, info)
    if best is None:
        try:
            im.seek(0)
        except Exception:  # noqa: BLE001
            pass
        rgba = im.convert("RGBA")
        return 0, n, rgba, _frame_info(rgba), []
    return best[1], n, best[2], best[3], valid_frames


def _ensure_min_edge(rgb, min_edge: int = MIN_EDGE, max_edge: int = 2048):
    """确保图片宽高均不低于 min_edge（规避 Qwen3-VL 等模型宽高 <=28 报 400）。

    优先在不超过 max_edge 的前提下等比放大以提升细长文字条可读性；
    若等比放大将突破 max_edge（极端细长图），则用自适应纯色背景居中补边至 min_edge。
    """
    if rgb is None or Image is None:
        return rgb, False
    w, h = rgb.size
    if w <= 0 or h <= 0 or (w >= min_edge and h >= min_edge):
        return rgb, False
    im = rgb.convert("RGB") if rgb.mode != "RGB" else rgb
    min_dim = min(w, h)
    scale = float(min_edge) / float(min_dim)
    scaled_w = max(min_edge, int(round(w * scale)))
    scaled_h = max(min_edge, int(round(h * scale)))
    if max(scaled_w, scaled_h) <= max_edge:
        return im.resize((scaled_w, scaled_h), Image.LANCZOS), True
    # 极端长宽比无法等比放大至 min_edge：保持不超 max_edge 后居中补边
    if max(w, h) > max_edge:
        im = im.copy()
        im.thumbnail((max_edge, max_edge), Image.LANCZOS)
        w, h = im.size
    pad_w = max(w, min_edge)
    pad_h = max(h, min_edge)
    # 按原图平均亮度选深/浅中性补边色，避免吞没边缘文字
    bg = (245, 245, 245)
    try:
        if ImageStat is not None:
            luma = float(ImageStat.Stat(im.convert("L")).mean[0])
            if luma < 128.0:
                bg = (24, 24, 24)
    except Exception:  # noqa: BLE001
        pass
    canvas = Image.new("RGB", (pad_w, pad_h), bg)
    canvas.paste(im, ((pad_w - w) // 2, (pad_h - h) // 2))
    return canvas, True


def _save_jpeg(rgb, out_path, max_edge=2048, max_bytes=4 * 1024 * 1024):
    im = rgb
    if max(im.size) > max_edge:
        im = im.copy()
        im.thumbnail((max_edge, max_edge), Image.LANCZOS)
    quality = 88
    data = b""
    for _ in range(8):
        buf = io.BytesIO()
        im.save(buf, format="JPEG", quality=quality, optimize=True, progressive=True)
        data = buf.getvalue()
        if len(data) <= max_bytes:
            break
        if quality > 62:
            quality -= 8
        elif max(im.size) > 512:
            im = im.copy()
            im.thumbnail((int(im.width * 0.8), int(im.height * 0.8)), Image.LANCZOS)
        else:
            break
    tmp_path = "%s.%d.%s.tmp" % (out_path, os.getpid(), uuid.uuid4().hex[:12])
    try:
        with open(tmp_path, "wb") as f:
            f.write(data)
        os.replace(tmp_path, out_path)
    except Exception:
        try:
            if os.path.isfile(tmp_path):
                os.unlink(tmp_path)
        except OSError:
            pass
        raise
    return len(data), im.size


def image_info(path: str) -> dict:
    """只看不解码整张图：返回格式、尺寸、是否纯白/全透明。用于收图后快速体检。"""
    p = os.path.abspath(str(path or ""))
    if not os.path.isfile(p):
        return {"ok": False, "blank": False, "error": "文件不存在"}
    if Image is None:
        return {"ok": False, "blank": False, "error": "没有 Pillow"}
    try:
        sniffed = sniff_file(p)
        with Image.open(p) as im:
            fmt = sniffed or (im.format or "").lower()
            im.draft("RGB", (96, 96))
            rgba = im.convert("RGBA")
            if max(rgba.size) > 96:
                rgba.thumbnail((96, 96))
            info = _frame_info(rgba)
            info.update({"ok": True, "format": fmt, "source": p})
            return info
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "blank": False, "error": str(exc)[:120], "format": ""}


def prepare(src: str, out_dir: str, max_edge: int = 2048,
            max_bytes: int = 4 * 1024 * 1024, trace_id: str = "") -> dict:
    """把任意微信图片整理成视觉接口友好的 JPEG/PNG。

    返回 dict：ok / path / mime / source_format / converted / blank /
    extension_mismatch / width / height / bytes / frames / chosen_frame / reason
    """
    _t0 = time.time()
    p = os.path.abspath(str(src or ""))
    result = {
        "ok": False, "path": "", "mime": "", "source_format": "",
        "converted": False, "blank": False, "extension_mismatch": False,
        "declared": "", "width": 0, "height": 0, "bytes": 0,
        "frames": 1, "chosen_frame": 0, "storyboard": False,
        "storyboard_frames": [], "reason": "",
    }
    if not os.path.isfile(p):
        result["reason"] = "图片文件不在了"
        _vlog("WARN", "图片预处理失败", trace_id=trace_id, costMs=round((time.time() - _t0) * 1000.0, 1),
              err="file_missing")
        return result
    if os.path.getsize(p) <= 0:
        result["reason"] = "图片是空的"
        _vlog("WARN", "图片预处理失败", trace_id=trace_id, costMs=round((time.time() - _t0) * 1000.0, 1),
              err="empty_file")
        return result
    if Image is None:
        result["reason"] = "没有 Pillow，无法解码图片"
        _vlog("WARN", "图片预处理失败", trace_id=trace_id, costMs=round((time.time() - _t0) * 1000.0, 1),
              err="no_pillow")
        return result

    fmt = sniff_file(p)
    ext = os.path.splitext(p)[1].lower()
    declared = EXT_FORMAT.get(ext, "")
    result["source_format"] = fmt
    result["declared"] = declared
    result["extension_mismatch"] = bool(declared and fmt and declared != fmt)

    workdir = tempfile.mkdtemp(prefix="wxvision_")
    owned = []
    try:
        im = None
        frames = [p]
        try:
            im = _pil_open(p)
            if im is not None:
                owned.append(im)
        except Exception:
            im = None
        if im is None:
            if not fmt:
                result["reason"] = "不是能认的图片格式（文件头无法识别）"
                _vlog("WARN", "图片预处理失败", trace_id=trace_id, srcFmt="",
                      costMs=round((time.time() - _t0) * 1000.0, 1), err="unknown_format")
                return result
            frames = _decode_special(p, fmt, workdir)
            if not frames:
                result["reason"] = "图片解码失败（%s 容器/编码不受本机解码器支持）" % fmt
                _vlog("WARN", "图片预处理失败", trace_id=trace_id, srcFmt=fmt,
                      wxgf=(fmt == "wxgf"), frames=0,
                      costMs=round((time.time() - _t0) * 1000.0, 1), err="decode_failed")
                return result
            im = _pil_open(frames[0])
            owned.append(im)

        # 动图不能走 exif_transpose：它会复制成单帧，n_frames 直接变成 1。
        try:
            if not getattr(im, "is_animated", False) and fmt in ("jpeg", "png", "tiff"):
                im = ImageOps.exif_transpose(im)
        except Exception:  # noqa: BLE001
            pass

        chosen, nframes, rgba, info, valid_frames = _choose_frame(im)
        result.update({
            "width": rgba.width, "height": rgba.height,
            "frames": nframes, "chosen_frame": chosen, "blank": bool(info["blank"]),
        })

        # 已经是视觉接口最稳的 RGB JPEG/PNG：不重编码，保留原始画质。
        bands = set(getattr(im, "getbands", lambda: ())() or ())
        alpha = bool({"A", "a"} & bands) or str(getattr(im, "mode", "")).upper() in (
            "RGBA", "LA", "PA", "P",
        )
        animated = nframes > 1
        small = (
            min(rgba.size) >= MIN_EDGE
            and max(rgba.size) <= max_edge
            and os.path.getsize(p) <= max_bytes
        )
        if (fmt in ("jpeg", "png") and not animated and not alpha
                and str(getattr(im, "mode", "")).upper() in ("RGB", "L")
                and small and chosen == 0 and not result["extension_mismatch"]):
            result.update({
                "ok": True, "path": p, "mime": MIME.get(fmt, "image/jpeg"),
                "converted": False, "bytes": os.path.getsize(p),
                "reason": "原生 JPEG/PNG，直接使用",
            })
            _cost = round((time.time() - _t0) * 1000.0, 1)
            _vlog("WARN" if result.get("blank") else "DEBUG", "图片预处理完成",
                  trace_id=trace_id, srcFmt=fmt, dstFmt=fmt, wxgf=False,
                  frames=nframes, blank=bool(result.get("blank")), storyboard=False,
                  costMs=_cost)
            return result

        picked_story = _pick_storyboard_frames(valid_frames) if animated else []
        if picked_story:
            rgb = _build_storyboard_image([item[1] for item in picked_story], max_edge=max_edge)
            story_indices = [int(item[0]) for item in picked_story]
            result["storyboard"] = True
            result["storyboard_frames"] = story_indices
            result["chosen_frame"] = story_indices[0]
            result["blank"] = False
        else:
            rgb = _composite(rgba)
        rgb, min_edge_adjusted = _ensure_min_edge(rgb, min_edge=MIN_EDGE, max_edge=max_edge)
        h = hashlib.sha1()
        with open(p, "rb") as src_f:
            for chunk in iter(lambda: src_f.read(65536), b""):
                h.update(chunk)
        src_hash = h.hexdigest()[:12]
        out_path = os.path.join(
            os.path.abspath(out_dir), "vision_%s.jpg" % src_hash,
        )
        os.makedirs(os.path.dirname(out_path), exist_ok=True)
        size, dims = _save_jpeg(rgb, out_path, max_edge=max_edge, max_bytes=max_bytes)
        reasons = []
        if result["extension_mismatch"]:
            reasons.append("扩展名 .%s 与实际 %s 不一致" % (ext.lstrip("."), fmt.upper()))
        if result["storyboard"]:
            frame_tags = "/".join("#%d" % i for i in result["storyboard_frames"])
            reasons.append("动图拼图（%d帧：%s，共 %d 帧）" % (
                len(result["storyboard_frames"]), frame_tags, nframes))
        elif animated:
            reasons.append("动图取第 %d 帧（共 %d 帧）" % (chosen, nframes))
        if alpha:
            reasons.append("透明通道已铺底")
        if fmt not in ("jpeg", "png"):
            reasons.append("%s 已转 JPEG" % fmt.upper())
        if max(rgba.size) > max_edge:
            reasons.append("最长边压到 %d" % max_edge)
        if min_edge_adjusted:
            reasons.append("短边不足 %d 已补齐" % MIN_EDGE)
        if result["blank"]:
            reasons.append("解码后是纯白/全透明")
        result.update({
            "ok": True, "path": out_path, "mime": "image/jpeg",
            "converted": True, "width": dims[0], "height": dims[1],
            "bytes": size, "reason": "；".join(reasons) or "已转码",
        })
        _cost = round((time.time() - _t0) * 1000.0, 1)
        _vlog("WARN" if result.get("blank") else "DEBUG", "图片预处理完成",
              trace_id=trace_id, srcFmt=fmt, dstFmt="jpeg", wxgf=(fmt == "wxgf"),
              frames=nframes, blank=bool(result.get("blank")),
              storyboard=bool(result.get("storyboard")), costMs=_cost)
        return result
    except Exception as exc:  # noqa: BLE001
        result["reason"] = "图片解码失败：%s" % str(exc)[:120]
        _vlog("WARN", "图片预处理异常", trace_id=trace_id, srcFmt=fmt,
              frames=0, errType=type(exc).__name__, err=str(exc)[:160],
              costMs=round((time.time() - _t0) * 1000.0, 1))
        return result
    finally:
        for x in owned:
            try:
                x.close()
            except Exception:  # noqa: BLE001
                pass
        shutil.rmtree(workdir, ignore_errors=True)


def prepare_batch(paths, out_dir: str, max_edge: int = 2048,
                  max_bytes: int = 4 * 1024 * 1024, trace_id: str = "") -> list:
    """单进程批量预处理：逐张创建子目录并复用 prepare，返回与输入等长的结果数组。"""
    _t0 = time.time()
    root = os.path.abspath(str(out_dir or tempfile.gettempdir()))
    items = paths if isinstance(paths, list) else []
    results = []
    for idx, raw in enumerate(items):
        src = str(raw or "")
        sub_dir = os.path.join(root, "img_%d" % idx)
        try:
            os.makedirs(sub_dir, exist_ok=True)
            r = prepare(src, sub_dir, max_edge, max_bytes, trace_id=trace_id)
        except Exception as exc:  # noqa: BLE001
            r = {"ok": False, "reason": str(exc)[:160]}
        results.append({
            "src": src,
            "ok": bool(r.get("ok")),
            "path": r.get("path", ""),
            "mime": r.get("mime", ""),
            "source_format": r.get("source_format", ""),
            "converted": bool(r.get("converted")),
            "blank": bool(r.get("blank")),
            "chosen_frame": int(r.get("chosen_frame", 0) or 0),
            "frames": int(r.get("frames", 1) or 1),
            "storyboard": bool(r.get("storyboard")),
            "storyboard_frames": list(r.get("storyboard_frames") or []),
            "reason": r.get("reason", ""),
        })
    _cost = round((time.time() - _t0) * 1000.0, 1)
    _ok_count = sum(1 for x in results if x.get("ok"))
    _fail_count = len(results) - _ok_count
    if _fail_count:
        _vlog("WARN", "批量图片预处理有失败", trace_id=trace_id,
              count=len(results), okCount=_ok_count, failCount=_fail_count, costMs=_cost)
    else:
        _vlog("DEBUG", "批量图片预处理完成", trace_id=trace_id,
              count=len(results), okCount=_ok_count, failCount=0, costMs=_cost)
    return results


def _to_hex64(bits) -> str:
    val = 0
    for b in bits:
        val = (val << 1) | (1 if b else 0)
    return "%016x" % (val & 0xFFFFFFFFFFFFFFFF)


def visual_hash(path: str) -> dict:
    """计算图片的 64-bit dHash / aHash 视觉感知指纹。

    与 prepare 使用同一套解码/选帧/铺底逻辑：动图取第一张有效非空白帧，
    非动图先按 EXIF 方向校正，再统一铺底转灰度，保证微信原图与转码图
    （JPEG/GIF 多帧等）得到近似指纹。
    """
    p = os.path.abspath(str(path or ""))
    if not os.path.isfile(p):
        return {"ok": False, "reason": "图片文件不在了"}
    if os.path.getsize(p) <= 0:
        return {"ok": False, "reason": "图片是空的"}
    if Image is None:
        return {"ok": False, "reason": "没有 Pillow，无法解码图片"}

    workdir = tempfile.mkdtemp(prefix="wxvhash_")
    owned = []
    try:
        try:
            fmt = sniff_file(p)
        except Exception:  # noqa: BLE001
            fmt = ""
        im = None
        try:
            im = _pil_open(p)
            if im is not None:
                owned.append(im)
        except Exception:
            im = None
        if im is None:
            if not fmt:
                return {"ok": False, "reason": "不是能认的图片格式（文件头无法识别）"}
            frames = _decode_special(p, fmt, workdir)
            if not frames:
                return {"ok": False, "reason": "图片解码失败（%s 容器/编码不受本机解码器支持）" % fmt}
            im = _pil_open(frames[0])
            owned.append(im)

        try:
            n_frames = int(getattr(im, "n_frames", 1) or 1)
        except Exception:  # noqa: BLE001
            n_frames = 1
        animated = bool(getattr(im, "is_animated", False)) or n_frames > 1
        if not animated:
            try:
                im = ImageOps.exif_transpose(im)
                if im is not None:
                    owned.append(im)
            except Exception:  # noqa: BLE001
                pass

        _chosen, nframes, rgba, _info, _valid_frames = _choose_frame(im)
        gray = _composite(rgba).convert("L")

        resampling = getattr(getattr(Image, "Resampling", Image), "LANCZOS", None)
        if resampling is None:
            resampling = getattr(Image, "LANCZOS", None)

        d_im = gray.resize((9, 8), resampling)
        dp = list(d_im.getdata())
        dbits = []
        for y in range(8):
            row = dp[y * 9:(y + 1) * 9]
            for x in range(8):
                dbits.append(row[x] > row[x + 1])

        a_im = gray.resize((8, 8), resampling)
        ap = list(a_im.getdata())
        avg = sum(ap) / float(len(ap) or 1)
        abits = [v >= avg for v in ap]

        return {
            "ok": True,
            "dhash": _to_hex64(dbits),
            "ahash": _to_hex64(abits),
            "width": int(rgba.width),
            "height": int(rgba.height),
            "frames": int(nframes),
        }
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "reason": "图片解码失败：%s" % str(exc)[:120]}
    finally:
        for x in owned:
            try:
                x.close()
            except Exception:  # noqa: BLE001
                pass
        shutil.rmtree(workdir, ignore_errors=True)


def _main(argv=None):
    ap = argparse.ArgumentParser(description="微信看图统一预处理")
    ap.add_argument("--src", required=False, default="")
    ap.add_argument("--out-dir", default=tempfile.gettempdir())
    ap.add_argument("--max-edge", type=int, default=2048)
    ap.add_argument("--max-bytes", type=int, default=4 * 1024 * 1024)
    ap.add_argument("--info", action="store_true", help="只体检，不转码")
    ap.add_argument("--vhash", action="store_true", help="只计算单张视觉感知指纹")
    ap.add_argument("--vhash-batch", default="", help="读取 JSON 路径数组并批量计算视觉感知指纹")
    ap.add_argument("--prep-batch", default="", help="读取 JSON 路径数组并单进程批量预处理图片")
    a = ap.parse_args(argv)
    is_list_out = False
    try:
        if a.prep_batch:
            with open(a.prep_batch, "r", encoding="utf-8") as f:
                paths = json.loads(f.read().replace("\ufeff", ""))
            if not isinstance(paths, list):
                out = {"ok": False, "reason": "批量路径清单必须是 JSON 数组"}
            else:
                out = prepare_batch(paths, a.out_dir, a.max_edge, a.max_bytes)
                is_list_out = True
        elif a.vhash_batch:
            with open(a.vhash_batch, "r", encoding="utf-8") as f:
                paths = json.loads(f.read().replace("\ufeff", ""))
            if not isinstance(paths, list):
                out = {"ok": False, "reason": "批量路径清单必须是 JSON 数组"}
            else:
                results = {}
                for raw_path in paths:
                    key = str(raw_path or "")
                    try:
                        results[key] = visual_hash(key)
                    except Exception as exc:  # noqa: BLE001
                        results[key] = {"ok": False, "reason": str(exc)[:160]}
                out = {"ok": True, "results": results}
        elif a.vhash:
            if not a.src:
                out = {"ok": False, "reason": "缺少 --src"}
            else:
                out = visual_hash(a.src)
        elif not a.src:
            out = {"ok": False, "reason": "缺少 --src"}
        elif a.info:
            out = image_info(a.src)
        else:
            out = prepare(a.src, a.out_dir, a.max_edge, a.max_bytes)
    except Exception as exc:  # noqa: BLE001
        out = {"ok": False, "reason": str(exc)[:160]}
    sys.stdout.write(json.dumps(out, ensure_ascii=False))
    sys.stdout.write("\n")
    if is_list_out:
        return 0
    return 0 if out.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(_main())
