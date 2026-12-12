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
    b = bytes(data or b"")
    if len(b) >= 3 and b[:3] == b"\xff\xd8\xff":
        return "jpeg"
    if len(b) >= 8 and b[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if len(b) >= 6 and b[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    if len(b) >= 12 and b[:4] == b"RIFF" and b[8:12] == b"WEBP":
        return "webp"
    if len(b) >= 2 and b[:2] == b"BM":
        return "bmp"
    if len(b) >= 4 and b[:4] in (b"II*\x00", b"MM\x00*"):
        return "tiff"
    if len(b) >= 12 and b[4:8] == b"ftyp":
        brands = [b[8:12]]
        for i in range(16, min(len(b), 64) - 3, 4):
            brands.append(b[i:i + 4])
        if any(x in _AVIF_BRANDS for x in brands):
            return "avif"
        if any(x in _HEIC_BRANDS for x in brands):
            return "heic"
    if len(b) >= 4 and b[:4] == b"\x00\x00\x01\x00":
        return "ico"
    if b.startswith(b"\xff\x0a") or b[4:12] == b"JXL \r\n\x87\n":
        return "jxl"
    if len(b) >= 4 and b[:4] == b"wxgf":
        return "wxgf"
    return ""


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
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    try:
        import imageio_ffmpeg  # type: ignore

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:  # noqa: BLE001
        return None


def _ffmpeg_frames(src: str, workdir: str, limit: int = 24):
    """用 ffmpeg 把不支持的容器/裸流解成逐帧 PNG；失败返回空列表。"""
    exe = _ffmpeg_exe()
    if not exe:
        return []
    out_pat = os.path.join(workdir, "f_%03d.png")
    cmd = [exe, "-y", "-v", "error", "-i", src, "-vsync", "0",
           "-frames:v", str(int(limit)), out_pat]
    try:
        r = subprocess.run(cmd, capture_output=True, timeout=30)
    except Exception:  # noqa: BLE001
        return []
    if r.returncode != 0:
        return []
    frames = []
    for i in range(1, int(limit) + 1):
        p = os.path.join(workdir, "f_%03d.png" % i)
        if os.path.isfile(p) and os.path.getsize(p) > 0:
            frames.append(p)
    return frames


def _extract_hevc(data: bytes) -> bytes:
    start = data.find(b"\x00\x00\x00\x01")
    return data[start:] if start >= 0 else b""


def _decode_special(src: str, fmt: str, workdir: str):
    """HEIC/AVIF/WXGF 先交给 ffmpeg 解成 PNG 帧；返回图片路径列表。"""
    if fmt == "wxgf":
        with open(src, "rb") as f:
            raw = f.read()
        hevc = _extract_hevc(raw)
        if not hevc:
            return []
        hevc_path = os.path.join(workdir, "in.hevc")
        with open(hevc_path, "wb") as f:
            f.write(hevc)
        return _ffmpeg_frames(hevc_path, workdir)
    return _ffmpeg_frames(src, workdir)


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
            max_bytes: int = 4 * 1024 * 1024) -> dict:
    """把任意微信图片整理成视觉接口友好的 JPEG/PNG。

    返回 dict：ok / path / mime / source_format / converted / blank /
    extension_mismatch / width / height / bytes / frames / chosen_frame / reason
    """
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
        return result
    if os.path.getsize(p) <= 0:
        result["reason"] = "图片是空的"
        return result
    if Image is None:
        result["reason"] = "没有 Pillow，无法解码图片"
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
                return result
            frames = _decode_special(p, fmt, workdir)
            if not frames:
                result["reason"] = "图片解码失败（%s 容器/编码不受本机解码器支持）" % fmt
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
        small = max(rgba.size) <= max_edge and os.path.getsize(p) <= max_bytes
        if (fmt in ("jpeg", "png") and not animated and not alpha
                and str(getattr(im, "mode", "")).upper() in ("RGB", "L")
                and small and chosen == 0 and not result["extension_mismatch"]):
            result.update({
                "ok": True, "path": p, "mime": MIME.get(fmt, "image/jpeg"),
                "converted": False, "bytes": os.path.getsize(p),
                "reason": "原生 JPEG/PNG，直接使用",
            })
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
        if result["blank"]:
            reasons.append("解码后是纯白/全透明")
        result.update({
            "ok": True, "path": out_path, "mime": "image/jpeg",
            "converted": True, "width": dims[0], "height": dims[1],
            "bytes": size, "reason": "；".join(reasons) or "已转码",
        })
        return result
    except Exception as exc:  # noqa: BLE001
        result["reason"] = "图片解码失败：%s" % str(exc)[:120]
        return result
    finally:
        for x in owned:
            try:
                x.close()
            except Exception:  # noqa: BLE001
                pass
        shutil.rmtree(workdir, ignore_errors=True)


def _main(argv=None):
    ap = argparse.ArgumentParser(description="微信看图统一预处理")
    ap.add_argument("--src", required=True)
    ap.add_argument("--out-dir", default=tempfile.gettempdir())
    ap.add_argument("--max-edge", type=int, default=2048)
    ap.add_argument("--max-bytes", type=int, default=4 * 1024 * 1024)
    ap.add_argument("--info", action="store_true", help="只体检，不转码")
    a = ap.parse_args(argv)
    try:
        if a.info:
            out = image_info(a.src)
        else:
            out = prepare(a.src, a.out_dir, a.max_edge, a.max_bytes)
    except Exception as exc:  # noqa: BLE001
        out = {"ok": False, "reason": str(exc)[:160]}
    sys.stdout.write(json.dumps(out, ensure_ascii=False))
    sys.stdout.write("\n")
    return 0 if out.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(_main())
