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

# Pillow 延迟导入：桥接启动阶段不装/没装 Pillow 时也不影响其它功能。
try:  # pragma: no cover - 由调用方兜底
    from PIL import Image, ImageOps, ImageStat
except Exception:  # noqa: BLE001
    Image = None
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


def _choose_frame(im):
    """动图取「第一张有可见内容」的帧；全透明/纯色则退回第一帧并标记 blank。"""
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
        return 0, 1, rgba, _frame_info(rgba)

    best = None
    for i in range(min(n, 24)):
        try:
            im.seek(i)
            rgba = im.convert("RGBA")
        except Exception:  # noqa: BLE001
            continue
        info = _frame_info(rgba)
        # 有内容优先；同样有内容时取不透明面积更大的那帧（淡入动画会越来越实）。
        score = (0 if info["blank"] else 1000) + info["opaque"] * 100 + info["span"] / 255.0
        if best is None or score > best[0]:
            best = (score, i, rgba, info)
    if best is None:
        im.seek(0)
        rgba = im.convert("RGBA")
        return 0, n, rgba, _frame_info(rgba)
    return best[1], n, best[2], best[3]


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
    with open(out_path, "wb") as f:
        f.write(data)
    return len(data), im.size


def image_info(path: str) -> dict:
    """只看不解码整张图：返回格式、尺寸、是否纯白/全透明。用于收图后快速体检。"""
    p = os.path.abspath(str(path or ""))
    if not os.path.isfile(p):
        return {"ok": False, "blank": False, "error": "文件不存在"}
    if Image is None:
        return {"ok": False, "blank": False, "error": "没有 Pillow"}
    try:
        fmt = sniff_file(p) or (Image.open(p).format or "").lower()
        with Image.open(p) as im:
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
        "frames": 1, "chosen_frame": 0, "reason": "",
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

        chosen, nframes, rgba, info = _choose_frame(im)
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

        rgb = _composite(rgba)
        with open(p, "rb") as src_f:
            src_hash = hashlib.sha1(src_f.read()).hexdigest()[:12]
        out_path = os.path.join(
            os.path.abspath(out_dir), "vision_%s.jpg" % src_hash,
        )
        os.makedirs(os.path.dirname(out_path), exist_ok=True)
        size, dims = _save_jpeg(rgb, out_path, max_edge=max_edge, max_bytes=max_bytes)
        reasons = []
        if result["extension_mismatch"]:
            reasons.append("扩展名 .%s 与实际 %s 不一致" % (ext.lstrip("."), fmt.upper()))
        if animated:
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
