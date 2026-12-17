# -*- coding: utf-8 -*-
r"""wx_vision 纯本地单测：魔数、转码、动图选帧、透明铺底、坏图降级。

跑法：
  $py = "$env:USERPROFILE\.dsh\wechat-bridge-runtime\python\python.exe"
  & $py "tests\test_wx_vision.py"

不连微信、不发消息、不读数据库、不访问网络。
"""

import os
import shutil
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
BRIDGE = os.path.abspath(os.path.join(HERE, "..", "bridge"))
sys.path.insert(0, BRIDGE)

os.environ.setdefault("DSH_WECHAT_BRIDGE_LOG_FILE", "null")
os.environ.setdefault("DSH_WECHAT_BRIDGE_PY_EVENTS_FILE", "null")
# CLI 子进程统一 UTF-8（中文 Windows CP936 下父进程用 encoding='utf-8' 读取会 UnicodeDecodeError）。
os.environ.setdefault("PYTHONUTF8", "1")
os.environ.setdefault("PYTHONIOENCODING", "utf-8")

import wx_vision  # noqa: E402
from PIL import Image, ImageDraw  # noqa: E402


def _tmpdir():
    return tempfile.mkdtemp(prefix="wxvision-test-")


def _rgb_span(path):
    with Image.open(path) as im:
        rgb = im.convert("RGB")
        ex = rgb.getextrema()
        return max(int(hi) - int(lo) for lo, hi in ex)


def _content_image(path, fmt, size=(320, 240)):
    im = Image.new("RGB", size, (250, 250, 250))
    d = ImageDraw.Draw(im)
    d.rectangle((20, 20, size[0] - 20, size[1] - 20), fill=(30, 120, 210))
    d.line((20, 20, size[0] - 20, size[1] - 20), fill=(255, 255, 0), width=5)
    im.save(path, format=fmt)
    return path


# ---------------------------------------------------------------------------
# 魔数
# ---------------------------------------------------------------------------

def test_sniff_common_magic():
    assert wx_vision.sniff(b"\xff\xd8\xff\xe0" + b"0" * 12) == "jpeg"
    assert wx_vision.sniff(b"\x89PNG\r\n\x1a\n" + b"0" * 12) == "png"
    assert wx_vision.sniff(b"GIF89a" + b"0" * 12) == "gif"
    assert wx_vision.sniff(b"RIFF\x00\x00\x00\x00WEBP" + b"0" * 8) == "webp"
    assert wx_vision.sniff(b"BM" + b"0" * 20) == "bmp"
    assert wx_vision.sniff(b"II*\x00" + b"0" * 12) == "tiff"
    assert wx_vision.sniff(b"MM\x00*" + b"0" * 12) == "tiff"
    assert wx_vision.sniff(b"\x00\x00\x01\x00" + b"0" * 12) == "ico"
    assert wx_vision.sniff(b"wxgf" + b"0" * 12) == "wxgf"


def test_sniff_heic_avif_brands():
    def ftyp(brand, compat=b""):
        body = brand + b"\x00\x00\x00\x00" + compat
        return b"\x00\x00\x00" + bytes([8 + len(body)]) + b"ftyp" + body

    assert wx_vision.sniff(ftyp(b"heic")) == "heic"
    assert wx_vision.sniff(ftyp(b"mif1")) == "heic"
    assert wx_vision.sniff(ftyp(b"avif")) == "avif"
    assert wx_vision.sniff(ftyp(b"mp42")) == ""


def test_sniff_unknown():
    assert wx_vision.sniff(b"") == ""
    assert wx_vision.sniff(b"not an image at all") == ""


# ---------------------------------------------------------------------------
# 转码 / 铺底 / 选帧
# ---------------------------------------------------------------------------

def test_webp_magic_mismatch_converts_to_jpeg():
    d = _tmpdir()
    try:
        p = os.path.join(d, "really_webp.png")
        Image.new("RGB", (120, 80), (90, 200, 40)).save(p, format="WEBP")
        r = wx_vision.prepare(p, os.path.join(d, "out"))
        assert r["ok"] is True, r
        assert r["source_format"] == "webp", r
        assert r["extension_mismatch"] is True, r
        assert r["converted"] is True, r
        assert r["mime"] == "image/jpeg", r
        assert os.path.getsize(r["path"]) > 0
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_jpeg_named_png_is_transcoded():
    d = _tmpdir()
    try:
        p = _content_image(os.path.join(d, "really_jpeg.png"), "JPEG")
        r = wx_vision.prepare(p, os.path.join(d, "out"))
        assert r["ok"] is True, r
        assert r["source_format"] == "jpeg", r
        assert r["extension_mismatch"] is True, r
        assert r["converted"] is True, r
        assert r["mime"] == "image/jpeg", r
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_bmp_and_tiff_convert():
    d = _tmpdir()
    try:
        for fmt, name in (("BMP", "a.bmp"), ("TIFF", "a.tiff")):
            p = _content_image(os.path.join(d, name), fmt)
            r = wx_vision.prepare(p, os.path.join(d, "out"))
            assert r["ok"] is True, (fmt, r)
            assert r["converted"] is True, (fmt, r)
            assert _rgb_span(r["path"]) > 10, (fmt, r["path"])
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_animated_gif_skips_transparent_first_frame():
    d = _tmpdir()
    try:
        frames = []
        for i in range(10):
            f = Image.new("RGBA", (100, 100), (0, 0, 0, 0))
            if i >= 4:
                ImageDraw.Draw(f).rectangle((20, 20, 80, 80), fill=(30, 180, 60, 255))
            frames.append(f)
        p = os.path.join(d, "fade.gif")
        frames[0].save(p, format="GIF", save_all=True, append_images=frames[1:],
                       duration=100, loop=0, disposal=2)
        r = wx_vision.prepare(p, os.path.join(d, "out"))
        assert r["ok"] is True, r
        assert r["converted"] is True, r
        assert r["blank"] is False, r
        assert r["frames"] >= 2, r
        assert r["chosen_frame"] >= 1, r
        assert _rgb_span(r["path"]) > 10, r
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_alpha_png_composited_not_blank():
    d = _tmpdir()
    try:
        p = os.path.join(d, "alpha.png")
        im = Image.new("RGBA", (200, 200), (0, 0, 0, 0))
        ImageDraw.Draw(im).rectangle((30, 30, 170, 170), fill=(220, 30, 30, 255))
        im.save(p, format="PNG")
        r = wx_vision.prepare(p, os.path.join(d, "out"))
        assert r["ok"] is True, r
        assert r["converted"] is True, r
        assert r["blank"] is False, r
        assert _rgb_span(r["path"]) > 10
        # 红色方块之外应铺成白底，而不是透明/黑底
        with Image.open(r["path"]) as out:
            px = out.convert("RGB").getpixel((5, 5))
        assert min(px) >= 240, px
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_white_text_transparent_sticker_gets_dark_background():
    d = _tmpdir()
    try:
        p = os.path.join(d, "white.png")
        im = Image.new("RGBA", (200, 200), (0, 0, 0, 0))
        d2 = ImageDraw.Draw(im)
        d2.rectangle((40, 40, 160, 160), fill=(255, 255, 255, 255))
        im.save(p, format="PNG")
        r = wx_vision.prepare(p, os.path.join(d, "out"))
        assert r["ok"] is True, r
        with Image.open(r["path"]) as out:
            px = out.convert("RGB").getpixel((5, 5))
        assert max(px) <= 80, px
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_blank_white_jpeg_marked():
    d = _tmpdir()
    try:
        p = os.path.join(d, "blank.jpg")
        Image.new("RGB", (640, 480), (255, 255, 255)).save(p, format="JPEG")
        r = wx_vision.prepare(p, os.path.join(d, "out"))
        assert r["ok"] is True, r
        assert r["blank"] is True, r
        assert r["converted"] is False, r
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_big_image_downscaled():
    d = _tmpdir()
    try:
        p = os.path.join(d, "big.png")
        im = Image.new("RGB", (3000, 1000), (245, 245, 245))
        dr = ImageDraw.Draw(im)
        for x in range(0, 3000, 40):
            dr.line((x, 0, x, 1000), fill=(20, 80, 160), width=3)
        im.save(p, format="PNG")
        r = wx_vision.prepare(p, os.path.join(d, "out"), max_edge=1024)
        assert r["ok"] is True, r
        assert max(r["width"], r["height"]) <= 1024, r
        assert r["blank"] is False, r
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_corrupt_image_fails_cleanly():
    d = _tmpdir()
    try:
        p = os.path.join(d, "broken.jpg")
        with open(p, "wb") as f:
            f.write(b"\xff\xd8\xff\xe0" + b"x" * 100)
        r = wx_vision.prepare(p, os.path.join(d, "out"))
        assert r["ok"] is False, r
        assert r["reason"], r
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_image_info_blank_and_content():
    d = _tmpdir()
    try:
        blank = os.path.join(d, "b.jpg")
        Image.new("RGB", (100, 100), (255, 255, 255)).save(blank, format="JPEG")
        assert wx_vision.image_info(blank)["blank"] is True
        content = _content_image(os.path.join(d, "c.jpg"), "JPEG")
        assert wx_vision.image_info(content)["blank"] is False
        assert wx_vision.image_info(os.path.join(d, "missing.jpg"))["ok"] is False
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_sample_frame_indices_covers_full_timeline():
    assert wx_vision._sample_frame_indices(1) == [0]
    assert wx_vision._sample_frame_indices(6) == [0, 1, 2, 3, 4, 5]
    idx = wx_vision._sample_frame_indices(100, limit=12)
    assert len(idx) == 12
    assert idx[0] == 0 and idx[-1] == 99
    assert idx == sorted(set(idx))


def test_animated_gif_with_motion_builds_2x2_storyboard():
    d = _tmpdir()
    try:
        colors = [
            (220, 30, 30), (220, 30, 30),
            (30, 180, 50), (30, 180, 50),
            (30, 80, 220), (30, 80, 220),
            (230, 200, 20), (230, 200, 20),
        ]
        frames = []
        for idx, color in enumerate(colors):
            im = Image.new("RGB", (160, 120), (245, 245, 245))
            dr = ImageDraw.Draw(im)
            # 不同帧在不同位置画不同颜色块，模拟剧情/动作变化
            x0 = 10 + (idx % 4) * 30
            dr.rectangle((x0, 20, x0 + 50, 100), fill=color)
            frames.append(im)
        p = os.path.join(d, "story.gif")
        frames[0].save(p, format="GIF", save_all=True, append_images=frames[1:],
                       duration=100, loop=0)
        r = wx_vision.prepare(p, os.path.join(d, "out"))
        assert r["ok"] is True, r
        assert r["storyboard"] is True, r
        assert len(r["storyboard_frames"]) == 6, r
        assert r["storyboard_frames"][0] == 0 and r["storyboard_frames"][-1] == 7, r
        assert "动图拼图" in r["reason"], r
        # 3x2 拼图宽高应接近 3x2 倍单格（含间距）
        assert r["width"] >= 480 and r["height"] >= 240, r
        assert max(r["width"], r["height"]) <= 1536, r
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_animated_gif_static_loop_keeps_single_frame():
    d = _tmpdir()
    try:
        # 多帧画面几乎完全相同：不拼图，保持清晰单帧
        frames = []
        for _ in range(8):
            im = Image.new("RGB", (160, 120), (240, 240, 240))
            ImageDraw.Draw(im).rectangle((30, 30, 130, 90), fill=(50, 120, 200))
            frames.append(im)
        p = os.path.join(d, "still_loop.gif")
        frames[0].save(p, format="GIF", save_all=True, append_images=frames[1:],
                       duration=100, loop=0)
        r = wx_vision.prepare(p, os.path.join(d, "out"))
        assert r["ok"] is True, r
        assert r["storyboard"] is False, r
        assert r["storyboard_frames"] == [], r
        assert r["width"] == 160 and r["height"] == 120, r
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_animated_gif_long_timeline_captures_ending_twist():
    d = _tmpdir()
    try:
        # 40 帧动图：前 34 帧蓝块逐帧微移（防止 GIF 编码合并相同帧），最后 6 帧反转成大红块
        # （旧版只扫前 24 帧会完全错过末尾反转！）
        frames = []
        for i in range(40):
            im = Image.new("RGB", (120, 120), (250, 250, 250))
            if i < 34:
                dx = i % 10
                ImageDraw.Draw(im).rectangle((10 + dx, 15, 60 + dx, 105), fill=(30, 80, 210))
            else:
                dx = i - 34
                ImageDraw.Draw(im).rectangle((50 + dx, 15, 105 + dx, 105), fill=(230, 20, 20))
            frames.append(im)
        p = os.path.join(d, "twist40.gif")
        frames[0].save(p, format="GIF", save_all=True, append_images=frames[1:],
                       duration=80, loop=0)
        r = wx_vision.prepare(p, os.path.join(d, "out"))
        assert r["ok"] is True, r
        assert r["frames"] == 40, r
        assert r["storyboard"] is True, r
        assert len(r["storyboard_frames"]) == 6, r
        assert r["storyboard_frames"][-1] == 39, r
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_animated_gif_bottom_subtitle_change_triggers_storyboard():
    d = _tmpdir()
    try:
        # 模拟整图 85% 背景不动、仅底部字幕条在后半段翻转的 GIF（旧版全图均值差会被判成静止单帧）
        frames = []
        for i in range(10):
            im = Image.new("RGB", (200, 200), (240, 240, 240))
            dr = ImageDraw.Draw(im)
            dr.rectangle((40, 20, 160, 130), fill=(80, 130, 200))
            if i >= 5:
                dr.rectangle((10, 165, 190, 195), fill=(15, 15, 15))
            frames.append(im)
        p = os.path.join(d, "subtitle_flip.gif")
        frames[0].save(p, format="GIF", save_all=True, append_images=frames[1:],
                       duration=100, loop=0)
        r = wx_vision.prepare(p, os.path.join(d, "out"))
        assert r["ok"] is True, r
        assert r["storyboard"] is True, r
        assert r["storyboard_frames"][0] == 0 and r["storyboard_frames"][-1] == r["frames"] - 1, r
    finally:
        shutil.rmtree(d, ignore_errors=True)


def _visual_pattern_image(size=(240, 180)):
    im = Image.new("RGB", size, (248, 248, 248))
    d = ImageDraw.Draw(im)
    d.rectangle((12, 12, size[0] // 2, size[1] // 2), fill=(20, 70, 180))
    d.rectangle((size[0] // 2, size[1] // 2, size[0] - 12, size[1] - 12), fill=(190, 40, 40))
    d.rectangle((size[0] // 2 + 10, 14, size[0] - 14, 58), fill=(240, 200, 30))
    d.rectangle((16, size[1] // 2 + 10, 80, size[1] - 14), fill=(30, 160, 80))
    return im


def _hex_hamming(a, b):
    return bin(int(a, 16) ^ int(b, 16)).count("1")


def test_visual_hash_matches_converted_variants():
    d = _tmpdir()
    try:
        im = _visual_pattern_image()
        p_png = os.path.join(d, "v.png")
        p_jpg = os.path.join(d, "v.jpg")
        p_gif = os.path.join(d, "v.gif")
        im.save(p_png, format="PNG")
        im.save(p_jpg, format="JPEG", quality=88)
        f1 = im.copy()
        f2 = im.copy()
        # 让第二帧有极小差异，确保确实编码为 2 帧 GIF，同时不改变整体视觉指纹
        ImageDraw.Draw(f2).rectangle((236, 176, 238, 178), fill=(10, 10, 10))
        f1.save(p_gif, format="GIF", save_all=True, append_images=[f2],
                duration=100, loop=0)

        h_png = wx_vision.visual_hash(p_png)
        h_jpg = wx_vision.visual_hash(p_jpg)
        h_gif = wx_vision.visual_hash(p_gif)
        for h in (h_png, h_jpg, h_gif):
            assert h["ok"] is True, h
            assert len(h["dhash"]) == 16 and h["dhash"] == h["dhash"].lower(), h
            assert len(h["ahash"]) == 16 and h["ahash"] == h["ahash"].lower(), h
            assert h["width"] > 0 and h["height"] > 0, h
        assert h_gif["frames"] >= 2, h_gif
        assert _hex_hamming(h_png["dhash"], h_jpg["dhash"]) <= 2, (h_png, h_jpg)
        assert _hex_hamming(h_png["ahash"], h_jpg["ahash"]) <= 2, (h_png, h_jpg)
        assert _hex_hamming(h_png["dhash"], h_gif["dhash"]) <= 2, (h_png, h_gif)
        assert _hex_hamming(h_png["ahash"], h_gif["ahash"]) <= 2, (h_png, h_gif)
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_visual_hash_different_images_do_not_collide():
    d = _tmpdir()
    try:
        a = _visual_pattern_image()
        pa = os.path.join(d, "a.png")
        a.save(pa, format="PNG")
        b = Image.new("RGB", (240, 180), (250, 250, 250))
        db = ImageDraw.Draw(b)
        db.ellipse((30, 20, 130, 120), fill=(20, 20, 20))
        db.rectangle((160, 100, 230, 170), fill=(20, 180, 220))
        pb = os.path.join(d, "b.png")
        b.save(pb, format="PNG")
        ha = wx_vision.visual_hash(pa)
        hb = wx_vision.visual_hash(pb)
        assert ha["ok"] and hb["ok"], (ha, hb)
        assert not (
            _hex_hamming(ha["dhash"], hb["dhash"]) <= 2
            and _hex_hamming(ha["ahash"], hb["ahash"]) <= 2
        ), (ha, hb)
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_visual_hash_missing_and_corrupt_fail_cleanly():
    d = _tmpdir()
    try:
        r = wx_vision.visual_hash(os.path.join(d, "nope.png"))
        assert r["ok"] is False and r.get("reason"), r
        bad = os.path.join(d, "bad.jpg")
        with open(bad, "wb") as f:
            f.write(b"\xff\xd8\xff\xe0" + b"x" * 80)
        r2 = wx_vision.visual_hash(bad)
        assert r2["ok"] is False and r2.get("reason"), r2
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_visual_hash_cli_single_and_batch():
    import json
    import subprocess
    d = _tmpdir()
    try:
        p = os.path.join(d, "cli.png")
        _visual_pattern_image().save(p, format="PNG")
        script = os.path.join(BRIDGE, "wx_vision.py")
        r = subprocess.run(
            [sys.executable, script, "--vhash", "--src", p],
            capture_output=True, text=True, encoding="utf-8", timeout=60,
        )
        out = json.loads((r.stdout or "").strip().splitlines()[-1])
        assert out["ok"] is True, out
        assert len(out["dhash"]) == 16 and len(out["ahash"]) == 16, out

        missing = os.path.join(d, "missing.png")
        list_path = os.path.join(d, "list.json")
        with open(list_path, "w", encoding="utf-8") as f:
            json.dump([p, missing], f)
        r2 = subprocess.run(
            [sys.executable, script, "--vhash-batch", list_path],
            capture_output=True, text=True, encoding="utf-8", timeout=60,
        )
        out2 = json.loads((r2.stdout or "").strip().splitlines()[-1])
        assert out2["ok"] is True, out2
        assert out2["results"][p]["ok"] is True, out2
        assert out2["results"][missing]["ok"] is False, out2
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_prep_batch_cli_processes_multiple_images():
    import json
    import subprocess
    d = _tmpdir()
    try:
        p_jpg = _content_image(os.path.join(d, "a.jpg"), "JPEG")
        p_webp = os.path.join(d, "b.webp")
        Image.new("RGB", (120, 80), (90, 200, 40)).save(p_webp, format="WEBP")
        p_alpha = os.path.join(d, "c.png")
        im = Image.new("RGBA", (160, 120), (0, 0, 0, 0))
        ImageDraw.Draw(im).rectangle((20, 20, 140, 100), fill=(220, 30, 30, 255))
        im.save(p_alpha, format="PNG")
        missing = os.path.join(d, "missing.jpg")
        list_path = os.path.join(d, "paths.json")
        with open(list_path, "w", encoding="utf-8") as f:
            json.dump([p_jpg, p_webp, p_alpha, missing], f)
        out_dir = os.path.join(d, "batch_out")
        script = os.path.join(BRIDGE, "wx_vision.py")
        r = subprocess.run(
            [sys.executable, script, "--prep-batch", list_path, "--out-dir", out_dir],
            capture_output=True, text=True, encoding="utf-8", timeout=120,
        )
        out = json.loads((r.stdout or "").strip().splitlines()[-1])
        assert isinstance(out, list) and len(out) == 4, out
        expected_keys = {
            "src", "ok", "path", "mime", "source_format", "converted",
            "blank", "chosen_frame", "frames", "storyboard",
            "storyboard_frames", "reason",
        }
        for item in out:
            assert expected_keys.issubset(item.keys()), item
        assert out[0]["src"] == p_jpg and out[0]["ok"] is True, out[0]
        assert out[0]["source_format"] == "jpeg" and out[0]["converted"] is False, out[0]
        assert out[0]["path"] == p_jpg, out[0]
        assert out[1]["ok"] is True and out[1]["converted"] is True, out[1]
        assert out[1]["source_format"] == "webp" and out[1]["mime"] == "image/jpeg", out[1]
        assert os.path.isfile(out[1]["path"]), out[1]
        assert os.path.dirname(os.path.abspath(out[1]["path"])) != os.path.abspath(out_dir)
        assert out[2]["ok"] is True and out[2]["blank"] is False, out[2]
        assert out[3]["src"] == missing and out[3]["ok"] is False and out[3]["reason"], out[3]
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_narrow_and_extreme_aspect_images_meet_min_edge():
    d = _tmpdir()
    try:
        # 复现线上 470x27 细长 PNG：不得走原生直通，应放大至短边 >= 32
        p_narrow = os.path.join(d, "narrow.png")
        im = Image.new("RGB", (470, 27), (245, 245, 245))
        ImageDraw.Draw(im).rectangle((10, 4, 460, 23), fill=(30, 80, 180))
        im.save(p_narrow, format="PNG")
        r = wx_vision.prepare(p_narrow, os.path.join(d, "out"))
        assert r["ok"] is True, r
        assert r["converted"] is True, r
        assert r["width"] >= 470 and r["height"] >= 32, r
        assert min(r["width"], r["height"]) >= wx_vision.MIN_EDGE, r

        # 极端细长图 2000x10：等比放大到 32 会突破 max_edge，应自动居中补边且不超 max_edge
        p_extreme = os.path.join(d, "extreme.png")
        ex = Image.new("RGB", (2000, 10), (20, 20, 20))
        ImageDraw.Draw(ex).rectangle((50, 2, 1950, 8), fill=(240, 240, 240))
        ex.save(p_extreme, format="PNG")
        r2 = wx_vision.prepare(p_extreme, os.path.join(d, "out"), max_edge=1024)
        assert r2["ok"] is True, r2
        assert r2["converted"] is True, r2
        assert max(r2["width"], r2["height"]) <= 1024, r2
        assert min(r2["width"], r2["height"]) >= wx_vision.MIN_EDGE, r2
    finally:
        shutil.rmtree(d, ignore_errors=True)


if __name__ == "__main__":
    import traceback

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
                traceback.print_exc()
    print("---- %d passed, %d failed" % (passed, fails))
    sys.exit(1 if fails else 0)
