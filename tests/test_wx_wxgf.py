# -*- coding: utf-8 -*-
r"""wx_wxgf 纯本地单测：容器解析、SPS 判定、双流合成、边界兜底与 wx_inbound 接线。

跑法：
  $py = "$env:USERPROFILE\.dsh\wechat-bridge-runtime\python\python.exe"
  & $py "tests\test_wx_wxgf.py"

不连微信、不发消息、不读数据库、不访问网络；无 ffmpeg 也不会硬挂。
"""

import os
import shutil
import struct
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
BRIDGE = os.path.abspath(os.path.join(HERE, "..", "bridge"))
sys.path.insert(0, BRIDGE)
os.environ.setdefault("DSH_WECHAT_BRIDGE_LOG_FILE", "null")
os.environ.setdefault("DSH_WECHAT_BRIDGE_PY_EVENTS_FILE", "null")

import wx_wxgf  # noqa: E402
from PIL import Image, ImageDraw  # noqa: E402


# ---------------------------------------------------------------------------
# 合成最小 HEVC / WXGF 字节工具（纯本地，零外部文件依赖）
# ---------------------------------------------------------------------------

def _ue_bits(value: int) -> str:
    code = value + 1
    n = code.bit_length()
    return ("0" * (n - 1)) + format(code, "b")


def _sps_rbsp(chroma: int, width: int, height: int, max_sub_layers: int = 0) -> bytes:
    bits = []
    bits.append(format(0, "04b"))  # sps_video_parameter_set_id
    bits.append(format(max_sub_layers, "03b"))
    bits.append("1")               # sps_temporal_id_nesting_flag
    bits.append("0" * 88)          # general profile
    bits.append(format(93, "08b"))  # general_level_idc
    for _ in range(max_sub_layers):
        bits.append("0")  # sub_layer_profile_present_flag
        bits.append("0")  # sub_layer_level_present_flag
    if max_sub_layers > 0:
        bits.append("00" * (8 - max_sub_layers))  # reserved_zero_2bits
    bits.append(_ue_bits(0))         # sps_seq_parameter_set_id
    bits.append(_ue_bits(chroma))    # chroma_format_idc
    if chroma == 3:
        bits.append("0")             # separate_colour_plane_flag
    bits.append(_ue_bits(width))
    bits.append(_ue_bits(height))
    bits.append("1")                 # rbsp_trailing_bits
    s = "".join(bits)
    while len(s) % 8:
        s += "0"
    data = bytes(int(s[i:i + 8], 2) for i in range(0, len(s), 8))
    while len(data) < 20:
        data += b"\x00"
    return data


def _epb_encode(rbsp: bytes) -> bytes:
    """按 H.265 规则插入防竞争字节 0x03。"""
    out = bytearray()
    zeros = 0
    for b in rbsp:
        if zeros >= 2 and b <= 3:
            out.append(3)
            zeros = 0
        out.append(b)
        zeros = zeros + 1 if b == 0 else 0
    return bytes(out)


def _nal(nal_type: int, rbsp: bytes, with_epb: bool = False) -> bytes:
    hdr = bytes([(nal_type << 1) & 0x7E, 0x01])
    payload = _epb_encode(rbsp) if with_epb else rbsp
    return b"\x00\x00\x00\x01" + hdr + payload


def _hevc_stream(chroma: int, width: int = 64, height: int = 48,
                 max_sub_layers: int = 0, with_epb: bool = False) -> bytes:
    vps = _nal(32, b"\x00" * 8)
    sps = _nal(33, _sps_rbsp(chroma, width, height, max_sub_layers), with_epb=with_epb)
    idr = _nal(19, b"\xaa" * 12)
    return vps + sps + idr


def _pad_chunk(stream: bytes, size: int) -> bytes:
    if len(stream) > size:
        raise AssertionError("stream too large for chunk")
    return stream + b"\x00" * (size - len(stream))


def _make_wxgf(chunks, width=1082, height=660, version=2) -> bytes:
    hdr = b"wxgf" + bytes([0x12, 0x00, version]) + struct.pack(">HH", width, height)
    hdr += b"\x00" * (28 - len(hdr))
    body = b"".join(struct.pack(">I", len(c)) + c for c in chunks)
    return hdr + body


def _color_img(size=(32, 24)):
    im = Image.new("RGB", size, (245, 245, 245))
    d = ImageDraw.Draw(im)
    d.rectangle((2, 2, 17, 13), fill=(30, 110, 205))
    d.rectangle((14, 8, 30, 19), fill=(235, 190, 30))
    d.rectangle((6, 16, 12, 22), fill=(30, 170, 70))
    return im


def _alpha_img(mode="semi", size=(32, 24)):
    im = Image.new("L", size, 255)
    px = im.load()
    if mode == "semi":
        for y in range(size[1]):
            for x in range(size[0]):
                if x < 10:
                    px[x, y] = 0
                elif x < 22:
                    px[x, y] = 128
                else:
                    px[x, y] = 255
    elif mode == "tv":
        for y in range(size[1]):
            for x in range(size[0]):
                if x < 10:
                    px[x, y] = 16
                elif x < 22:
                    px[x, y] = 128
                else:
                    px[x, y] = 235
    elif mode == "opaque":
        im = Image.new("L", size, 255)
    elif mode == "black":
        im = Image.new("L", size, 0)
    return im


class _MockDecoder:
    """替换 _decode_single_hevc_stream，按 pix_fmt 返回合成 PIL 帧。"""

    def __init__(self, mapping):
        self.mapping = mapping
        self.calls = []
        self.orig = None

    def __enter__(self):
        self.orig = wx_wxgf._decode_single_hevc_stream

        def fake(hevc_bytes, pix_fmt, limit=24, ffmpeg_exe=None):
            self.calls.append((len(hevc_bytes), pix_fmt, limit))
            fn = self.mapping.get(pix_fmt) or self.mapping.get("default")
            if fn is None:
                return []
            frames = fn(hevc_bytes, limit)
            return list(frames)[:max(1, int(limit))]

        wx_wxgf._decode_single_hevc_stream = fake
        return self

    def __exit__(self, exc_type, exc, tb):
        wx_wxgf._decode_single_hevc_stream = self.orig
        return False


def _single_color_mapping(color_frames):
    return {
        "rgb24": lambda _b, limit: [f.copy() for f in color_frames][:limit],
        "gray": lambda _b, limit: [],
    }


def _dual_mapping(color_frames, alpha_frames):
    return {
        "rgb24": lambda _b, limit: [f.copy() for f in color_frames][:limit],
        "gray": lambda _b, limit: [f.copy() for f in alpha_frames][:limit],
    }


def _tmpdir():
    return tempfile.mkdtemp(prefix="wxwxgf-test-")


# ---------------------------------------------------------------------------
# T01 实测字节结构闭合解析
# ---------------------------------------------------------------------------

def test_t01_length_chain_real_layout():
    c1 = _pad_chunk(_hevc_stream(0, 270, 165), 186)
    c2 = _pad_chunk(_hevc_stream(1, 1082, 660), 46475)
    data = _make_wxgf([c1, c2], 1082, 660)
    assert len(data) == 28 + 4 + 186 + 4 + 46475
    container = wx_wxgf.parse_wxgf(data)
    assert container.parse_mode == "length_chain"
    assert container.header is not None
    assert container.header.width == 1082 and container.header.height == 660
    assert len(container.streams) == 2
    assert [s.role for s in container.streams] == ["alpha", "color"]
    assert container.streams[0].data == c1
    assert container.streams[1].data == c2
    assert container.streams[1].data[:4] == b"\x00\x00\x00\x01"
    assert not container.streams[1].data.startswith(b"\x00\x00\xb5\x8b")
    assert container.streams[0].sps is not None
    assert container.streams[0].sps.chroma_format_idc == 0
    assert container.streams[1].sps is not None
    assert container.streams[1].sps.chroma_format_idc == 1


# ---------------------------------------------------------------------------
# T02 / T03 / T04 / T05 单流与双流静态合成
# ---------------------------------------------------------------------------

def test_t02_single_color_stream():
    data = _make_wxgf([_hevc_stream(1, 64, 48)], 64, 48)
    color = _color_img((32, 24))
    with _MockDecoder(_single_color_mapping([color])):
        res = wx_wxgf.decode_wxgf(data)
        assert res.parse_mode == "length_chain"
        assert len(res.frames) == 1
        assert res.frames[0].mode == "RGB"
        assert res.has_alpha is False
        assert res.is_animated is False
        raw = wx_wxgf.wxgf_to_image_bytes(data)
        assert raw is not None
        img_bytes, ext = raw
        assert ext == "jpg"
        with Image.open(__import__("io").BytesIO(img_bytes)) as im:
            ex = im.convert("RGB").getextrema()
            assert max(int(hi) - int(lo) for lo, hi in ex) > 10


def test_t03_dual_stream_opaque_alpha_keeps_color():
    c_stream = _hevc_stream(1, 64, 48)
    a_stream = _hevc_stream(0, 64, 48)
    data = _make_wxgf([a_stream, c_stream], 64, 48)
    color = _color_img((32, 24))
    with _MockDecoder(_dual_mapping([color], [_alpha_img("opaque", (32, 24))])):
        res = wx_wxgf.decode_wxgf(data)
        assert res.has_alpha is False
        assert res.is_animated is False
        assert len(res.frames) == 1
        im = res.frames[0]
        assert im.mode == "RGB"
        # 检查确实是彩色，不是被首帧 gray 锁死的灰度图
        r, g, b = im.getextrema()
        assert (int(r[1]) - int(r[0])) != 0 or (int(g[1]) - int(g[0])) != 0
        raw = wx_wxgf.wxgf_to_image_bytes(data)
        assert raw is not None and raw[1] == "jpg"


def test_t04_dual_stream_true_alpha_rgba_and_png():
    c_stream = _hevc_stream(1, 64, 48)
    a_stream = _hevc_stream(0, 64, 48)
    data = _make_wxgf([a_stream, c_stream], 64, 48)
    color = _color_img((32, 24))
    alpha = _alpha_img("semi", (32, 24))
    with _MockDecoder(_dual_mapping([color], [alpha])):
        res = wx_wxgf.decode_wxgf(data)
        assert res.has_alpha is True
        assert res.is_animated is False
        assert len(res.frames) == 1
        im = res.frames[0]
        assert im.mode == "RGBA"
        assert im.getpixel((0, 0))[3] == 0
        assert 120 <= im.getpixel((15, 0))[3] <= 136
        assert im.getpixel((31, 0))[3] == 255
        raw = wx_wxgf.wxgf_to_image_bytes(data)
        assert raw is not None
        img_bytes, ext = raw
        assert ext == "png"
        with Image.open(__import__("io").BytesIO(img_bytes)) as out:
            assert out.mode == "RGBA"
            assert out.getpixel((0, 0))[3] == 0
            assert out.getpixel((31, 0))[3] == 255


def test_t04b_composite_white_sticker_gets_dark_background():
    import wx_vision

    rgba = Image.new("RGBA", (40, 40), (0, 0, 0, 0))
    ImageDraw.Draw(rgba).rectangle((5, 5, 35, 35), fill=(255, 255, 255, 255))
    out = wx_vision._composite(rgba)
    px = out.getpixel((1, 1))
    assert max(px) <= 80, px


def test_t05_reversed_stream_order_color_before_alpha():
    c_stream = _hevc_stream(1, 64, 48)
    a_stream = _hevc_stream(0, 64, 48)
    data_normal = _make_wxgf([a_stream, c_stream], 64, 48)
    data_reverted = _make_wxgf([c_stream, a_stream], 64, 48)
    color = _color_img((32, 24))
    alpha = _alpha_img("semi", (32, 24))
    with _MockDecoder(_dual_mapping([color], [alpha])):
        r1 = wx_wxgf.decode_wxgf(data_normal)
        r2 = wx_wxgf.decode_wxgf(data_reverted)
        assert r1.has_alpha is True and r2.has_alpha is True
        for x in (0, 15, 31):
            assert r1.frames[0].getpixel((x, 0))[3] == r2.frames[0].getpixel((x, 0))[3]
        c2 = wx_wxgf.parse_wxgf(data_reverted)
        assert [s.role for s in c2.streams] == ["color", "alpha"]


# ---------------------------------------------------------------------------
# T06 TV 限幅 Alpha 校准
# ---------------------------------------------------------------------------

def test_t06_tv_range_alpha_normalized():
    alpha = _alpha_img("tv", (32, 24))
    normalized, has_trans = wx_wxgf._normalize_alpha_channel(alpha, (32, 24))
    assert has_trans is True
    assert normalized.mode == "L"
    assert normalized.getpixel((0, 0)) == 0
    assert normalized.getpixel((31, 0)) == 255
    assert 118 <= normalized.getpixel((15, 0)) <= 138

    opaque, has_trans2 = wx_wxgf._normalize_alpha_channel(_alpha_img("opaque", (32, 24)), (32, 24))
    assert has_trans2 is False
    assert opaque.getextrema() == (255, 255)

    # 尺寸对齐：Color 比 Alpha 大 <=16px 时左上角裁剪
    big = _alpha_img("semi", (48, 40))
    cropped, has_trans3 = wx_wxgf._normalize_alpha_channel(big, (32, 24))
    assert cropped.size == (32, 24)
    assert has_trans3 is True


# ---------------------------------------------------------------------------
# T07 / T08 动图
# ---------------------------------------------------------------------------

def test_t07_animated_no_alpha_picks_first_non_blank_frame():
    data = _make_wxgf([_hevc_stream(1, 64, 48, max_sub_layers=0)], 64, 48)
    white = Image.new("RGB", (32, 24), (255, 255, 255))
    red = Image.new("RGB", (32, 24), (210, 30, 30))
    ImageDraw.Draw(red).rectangle((4, 4, 16, 12), fill=(250, 220, 40))
    blue = Image.new("RGB", (32, 24), (30, 30, 210))
    ImageDraw.Draw(blue).rectangle((4, 4, 16, 12), fill=(40, 220, 80))
    with _MockDecoder(_single_color_mapping([white, red, blue])):
        res = wx_wxgf.decode_wxgf(data, limit=24)
        assert res.is_animated is True
        assert len(res.frames) == 3
        raw = wx_wxgf.wxgf_to_image_bytes(data)
        assert raw is not None
        assert raw[1] == "jpg"
        with Image.open(__import__("io").BytesIO(raw[0])) as im:
            r, g, b = im.convert("RGB").getpixel((2, 20))
            assert r > b and r > g, (r, g, b)


def test_t08_animated_with_alpha_dual_stream():
    c_stream = _hevc_stream(1, 64, 48)
    a_stream = _hevc_stream(0, 64, 48)
    data = _make_wxgf([a_stream, c_stream], 64, 48)
    colors = [
        _color_img((32, 24)),
        Image.new("RGB", (32, 24), (40, 180, 60)),
        Image.new("RGB", (32, 24), (50, 60, 220)),
    ]
    alphas = [_alpha_img("semi", (32, 24)) for _ in range(3)]
    with _MockDecoder(_dual_mapping(colors, alphas)):
        res = wx_wxgf.decode_wxgf(data, limit=24)
        assert res.is_animated is True
        assert res.has_alpha is True
        assert len(res.frames) == 3
        assert all(f.mode == "RGBA" for f in res.frames)
        assert res.frames[0].getpixel((0, 0))[3] == 0
        assert res.frames[2].getpixel((31, 0))[3] == 255


def test_t08b_animated_alternating_alpha_color_pairs():
    chunks = []
    for idx in range(3):
        chunks.append(_hevc_stream(1, 64, 48))
        chunks.append(_hevc_stream(0, 64, 48))
    data = _make_wxgf(chunks, 64, 48)
    container = wx_wxgf.parse_wxgf(data)
    assert [s.role for s in container.streams] == [
        "color", "alpha", "color", "alpha", "color", "alpha",
    ]
    color = _color_img((32, 24))
    alpha = _alpha_img("semi", (32, 24))
    with _MockDecoder(_dual_mapping([color], [alpha])):
        res = wx_wxgf.decode_wxgf(data, limit=24)
        assert res.is_animated is True
        assert res.has_alpha is True
        assert len(res.frames) == 3
        assert all(f.mode == "RGBA" for f in res.frames)


# ---------------------------------------------------------------------------
# T09 纯灰度单流不误丢
# ---------------------------------------------------------------------------

def test_t09_pure_gray_single_stream_not_dropped():
    data = _make_wxgf([_hevc_stream(0, 64, 48)], 64, 48)
    gray_rgb = Image.new("RGB", (32, 24), (90, 90, 90))
    ImageDraw.Draw(gray_rgb).rectangle((4, 4, 24, 18), fill=(220, 220, 220))
    mapping = {
        "rgb24": lambda _b, limit: [gray_rgb.copy()],
        "gray": lambda _b, limit: [],
    }
    with _MockDecoder(mapping):
        res = wx_wxgf.decode_wxgf(data)
        assert len(res.frames) == 1
        assert res.frames[0].mode == "RGB"
        assert res.has_alpha is False
        raw = wx_wxgf.wxgf_to_image_bytes(data)
        assert raw is not None and raw[1] == "jpg"


# ---------------------------------------------------------------------------
# T10 损坏头 / 长度不闭合 / 垃圾字节兜底
# ---------------------------------------------------------------------------

def test_t10_broken_length_chain_falls_back_to_vps_scan():
    c_stream = _hevc_stream(1, 64, 48)
    a_stream = _hevc_stream(0, 64, 48)
    data = _make_wxgf([a_stream, c_stream], 64, 48)
    broken = bytearray(data)
    # 首块长度改大，长度链不再闭合
    broken[28:32] = struct.pack(">I", 999999)
    container = wx_wxgf.parse_wxgf(bytes(broken))
    assert container.parse_mode == "vps_scan"
    assert len(container.streams) == 2
    assert sorted(s.role for s in container.streams) == ["alpha", "color"]

    # 截断尾部，仍应靠 VPS 边界切出有效段
    truncated = data[:-20]
    container2 = wx_wxgf.parse_wxgf(truncated)
    assert container2.parse_mode == "vps_scan"
    assert len(container2.streams) == 2

    # 完全非 HEVC 垃圾字节：安全返回空，不抛异常
    garbage = b"not a wxgf image at all" * 10
    container3 = wx_wxgf.parse_wxgf(garbage)
    assert container3.streams == []
    res = wx_wxgf.decode_wxgf(garbage, ffmpeg_exe="nonexistent-ffmpeg")
    assert res.frames == []
    assert wx_wxgf.wxgf_to_image_bytes(garbage, ffmpeg_exe="nonexistent-ffmpeg") is None


# ---------------------------------------------------------------------------
# T11 SPS EPB 与多 sub-layer 边界
# ---------------------------------------------------------------------------

def test_t11_epb_and_multi_sublayer_sps():
    assert wx_wxgf._remove_epb(b"\x00\x00\x03\x01") == b"\x00\x00\x01"
    rbsp = _sps_rbsp(1, 1920, 1080, max_sub_layers=1)
    nal = _nal(33, rbsp, with_epb=True)
    decoded = wx_wxgf.parse_hevc_sps(nal[4:])
    assert decoded is not None
    assert decoded.chroma_format_idc == 1
    assert decoded.width == 1920
    assert decoded.height == 1080
    assert decoded.is_monochrome is False

    encoded_rbsp = _epb_encode(rbsp)
    assert b"\x00\x00\x03" in encoded_rbsp
    rbsp2 = _sps_rbsp(0, 320, 240, max_sub_layers=2)
    nal2 = _nal(33, rbsp2, with_epb=True)
    decoded2 = wx_wxgf.parse_hevc_sps(nal2[4:])
    assert decoded2 is not None
    assert decoded2.chroma_format_idc == 0
    assert decoded2.is_monochrome is True
    assert (decoded2.width, decoded2.height) == (320, 240)


# ---------------------------------------------------------------------------
# ffmpeg 查找 / 子进程隐藏窗口 / Pillow 缺失安全
# ---------------------------------------------------------------------------

def test_ffmpeg_decode_helper_safe_and_hidden_window():
    orig_image = wx_wxgf.Image
    orig_run = wx_wxgf.subprocess.run
    try:
        wx_wxgf.Image = None
        assert wx_wxgf._decode_single_hevc_stream(b"xx", "rgb24", 1, "ffmpeg") == []
        wx_wxgf.Image = orig_image

        captured = {}

        class _R:
            returncode = 0

        def fake_run(cmd, **kwargs):
            captured["cmd"] = cmd
            captured["kwargs"] = kwargs
            return _R()

        wx_wxgf.subprocess.run = fake_run
        out = wx_wxgf._decode_single_hevc_stream(b"\x00\x00\x00\x01\x40\x01", "rgb24", 1, "ffmpeg")
        assert out == []
        assert "-f" in captured["cmd"] and "hevc" in captured["cmd"]
        assert captured["cmd"][captured["cmd"].index("-pix_fmt") + 1] == "rgb24"
        if os.name == "nt":
            assert "windowsHide" not in captured["kwargs"]
            assert captured["kwargs"].get("creationflags") == 0x08000000
    finally:
        wx_wxgf.Image = orig_image
        wx_wxgf.subprocess.run = orig_run
    # 实测真实 subprocess.run 可正常接受 _subprocess_run_kwargs()
    real_r = subprocess.run(
        [sys.executable, "-c", "pass"],
        capture_output=True, timeout=15, **wx_wxgf._subprocess_run_kwargs(),
    )
    assert real_r.returncode == 0

    orig_which = wx_wxgf.shutil.which
    try:
        wx_wxgf.shutil.which = lambda _name: "/tmp/ffmpeg"
        assert wx_wxgf._find_ffmpeg() == "/tmp/ffmpeg"
    finally:
        wx_wxgf.shutil.which = orig_which


# ---------------------------------------------------------------------------
# T12 wx_inbound 适配层与二次防线
# ---------------------------------------------------------------------------

class _FakeDL:
    def __init__(self, save_dir):
        self.save_dir = save_dir
        self.legacy_calls = []

    def _out(self, save_dir, name):
        d = os.path.abspath(save_dir or self.save_dir)
        os.makedirs(d, exist_ok=True)
        return os.path.join(d, name)

    def _write_decrypted(self, data, stem, save_dir=None):
        self.legacy_calls.append((data, stem, save_dir))
        p = self._out(save_dir, stem + ".legacy.jpg")
        with open(p, "wb") as f:
            f.write(b"legacy")
        return p


class _FakeDB:
    def __init__(self):
        self.calls = []

    def get_message_row(self, username, local_id, local_type=3, shard=None):
        self.calls.append((username, local_id, local_type, shard))
        return {"local_id": local_id}


class _FakeRescueDL:
    def __init__(self, raw):
        self.db = _FakeDB()
        self.raw = raw

    def _img_md5(self, row):
        return "md5abc"

    def _image_files(self, username, md5):
        assert md5 == "md5abc"
        return {"original": ("/fake/orig.dat",)}

    def decrypt_image(self, path):
        if path != "/fake/orig.dat":
            raise AssertionError(path)
        return self.raw


def test_t12_inbound_hook_writes_decoded_and_passthrough():
    import wx_wxgf as mod
    import wx_inbound

    d = _tmpdir()
    orig_decode = mod.wxgf_to_image_bytes
    try:
        dl = _FakeDL(d)
        ret = wx_inbound._挂载wxgf解码适配层(dl)
        assert ret is dl
        assert getattr(dl, "_dsh_wxgf_patched", False) is True
        # 重复挂载不二次包装
        again = wx_inbound._挂载wxgf解码适配层(dl)
        assert again is dl
        assert dl._write_decrypted.__name__ == "_patched_write_decrypted"

        mod.wxgf_to_image_bytes = lambda _data: (b"JPG-BYTES", "jpg")
        out = dl._write_decrypted(b"wxgf" + b"\x00" * 20, "m1", save_dir=d)
        assert out.endswith("m1.jpg")
        assert open(out, "rb").read() == b"JPG-BYTES"
        assert dl.legacy_calls == []

        mod.wxgf_to_image_bytes = lambda _data: (b"PNG-BYTES", "png")
        out_png = dl._write_decrypted(b"wxgf" + b"\x01" * 20, "m2", save_dir=d)
        assert out_png.endswith("m2.png")
        assert open(out_png, "rb").read() == b"PNG-BYTES"

        # 解码失败落原始 .wxgf，不产出伪纯白 .jpg
        mod.wxgf_to_image_bytes = lambda _data: None
        raw = b"wxgf" + b"\x02" * 20
        out_raw = dl._write_decrypted(raw, "m3", save_dir=d)
        assert out_raw.endswith("m3.wxgf")
        assert open(out_raw, "rb").read() == raw

        # 非 wxgf 透传原逻辑
        mod.wxgf_to_image_bytes = lambda _data: (_ for _ in ()).throw(AssertionError("不应调用"))
        out_legacy = dl._write_decrypted(b"\xff\xd8\xff\xe0jpeg", "m4", save_dir=d)
        assert out_legacy.endswith("m4.legacy.jpg")
        assert len(dl.legacy_calls) == 1
    finally:
        mod.wxgf_to_image_bytes = orig_decode
        shutil.rmtree(d, ignore_errors=True)


def test_t12_secondary_rescue_from_dat_and_wiring_order():
    import wx_wxgf as mod
    import wx_inbound

    d = _tmpdir()
    orig_decode = mod.wxgf_to_image_bytes
    try:
        raw = b"wxgf" + b"\x00" * 30
        dl = _FakeRescueDL(raw)
        mod.wxgf_to_image_bytes = lambda data: (b"RESCUED-PNG", "png") if data == raw else None
        rescued = wx_inbound._尝试桥接重解wxgf(dl, "user@chat", 12553, d, shard=2)
        assert rescued is not None
        assert rescued.endswith("user@chat_12553_rescued.png")
        assert open(rescued, "rb").read() == b"RESCUED-PNG"
        assert dl.db.calls == [("user@chat", 12553, 3, 2)]

        # 解密结果不是 wxgf：返回 None
        dl2 = _FakeRescueDL(b"\xff\xd8\xff\xe0notwxgf")
        assert wx_inbound._尝试桥接重解wxgf(dl2, "u", 1, d) is None

        # 异常安全兜底
        class _BoomDL:
            @property
            def db(self):
                raise RuntimeError("boom")

        assert wx_inbound._尝试桥接重解wxgf(_BoomDL(), "u", 1, d) is None
    finally:
        mod.wxgf_to_image_bytes = orig_decode
        shutil.rmtree(d, ignore_errors=True)

    # 源级接线守卫：主防线包裹 MediaDownloader(db)，二次防线先于缩略图降级
    src = open(os.path.join(BRIDGE, "wx_inbound.py"), "r", encoding="utf-8").read()
    assert "_挂载wxgf解码适配层(MediaDownloader(db))" in src
    start = src.index('if _体检.get("blank"):')
    seg = src[start:src.index("_记图片体检(p, _体检)", start)]
    assert seg.index("_尝试桥接重解wxgf") < seg.index('_取一次("thumb")')


def test_wxgf_hard_failures_warn_with_reason_and_parse_mode():
    """缺 ffmpeg / 超时 / 非零退出 / 无帧 / 异常都必须打带原因+解析模式的 WARN。"""
    data = _make_wxgf([_pad_chunk(_hevc_stream(1, 64, 48), 64)], 64, 48)
    calls = []
    orig_warn = wx_wxgf._wxgf_warn
    orig_find = wx_wxgf._find_ffmpeg
    orig_run = wx_wxgf.subprocess.run

    def cap_warn(reason, message, **fields):
        fields.setdefault("parseMode", wx_wxgf._WXGF_PARSE_MODE.get() or "unknown")
        calls.append({"reason": reason, "message": message, **fields})
        return ""

    class _R:
        def __init__(self, returncode, stderr=b""):
            self.returncode = returncode
            self.stderr = stderr

    try:
        wx_wxgf._wxgf_warn = cap_warn

        # ① 找不到 ffmpeg（_find_ffmpeg 返回 None）
        wx_wxgf._find_ffmpeg = lambda: None
        calls.clear()
        assert wx_wxgf.wxgf_to_image_bytes(data) is None
        assert any(c["reason"] == "no_ffmpeg" and c.get("parseMode") == "length_chain" for c in calls), calls

        # ② 传入的 ffmpeg 可执行文件不存在
        def _missing(*_a, **_k):
            raise FileNotFoundError("ffmpeg missing")

        wx_wxgf.subprocess.run = _missing
        calls.clear()
        assert wx_wxgf.wxgf_to_image_bytes(data, ffmpeg_exe="missing-ffmpeg") is None
        assert any(c["reason"] == "no_ffmpeg" and c.get("parseMode") == "length_chain" for c in calls), calls

        # ③ 子进程超时
        def _timeout(cmd, **kw):
            raise subprocess.TimeoutExpired(cmd, kw.get("timeout", 1))

        wx_wxgf.subprocess.run = _timeout
        calls.clear()
        assert wx_wxgf.wxgf_to_image_bytes(data, ffmpeg_exe="ffmpeg") is None
        assert any(c["reason"] == "timeout" and c.get("parseMode") == "length_chain" for c in calls), calls

        # ④ 非零退出
        wx_wxgf.subprocess.run = lambda cmd, **kw: _R(1, b"boom stderr")
        calls.clear()
        assert wx_wxgf.wxgf_to_image_bytes(data, ffmpeg_exe="ffmpeg") is None
        nonzero = [c for c in calls if c["reason"] == "nonzero_exit"]
        assert nonzero and nonzero[0].get("parseMode") == "length_chain", calls
        assert nonzero[0].get("returncode") == 1
        assert "boom" in str(nonzero[0].get("err") or "")

        # ⑤ 正常退出但无帧
        wx_wxgf.subprocess.run = lambda cmd, **kw: _R(0, b"")
        calls.clear()
        assert wx_wxgf.wxgf_to_image_bytes(data, ffmpeg_exe="ffmpeg") is None
        assert any(c["reason"] == "no_frames" and c.get("parseMode") == "length_chain" for c in calls), calls

        # ⑥ 子进程调用抛其它异常也不能静默吞掉
        def _boom(*_a, **_k):
            raise RuntimeError("spawn boom")

        wx_wxgf.subprocess.run = _boom
        calls.clear()
        assert wx_wxgf.wxgf_to_image_bytes(data, ffmpeg_exe="ffmpeg") is None
        exc_call = [c for c in calls if c["reason"] == "exception"]
        assert exc_call and exc_call[0].get("parseMode") == "length_chain", calls
        assert exc_call[0].get("errType") == "RuntimeError"

        # 容器级解析模式也随 WARN 输出（garbage → empty）
        wx_wxgf.subprocess.run = orig_run
        calls.clear()
        assert wx_wxgf.wxgf_to_image_bytes(b"garbage", ffmpeg_exe="ffmpeg") is None
        assert any(c.get("parseMode") == "empty" for c in calls), calls
    finally:
        wx_wxgf._wxgf_warn = orig_warn
        wx_wxgf._find_ffmpeg = orig_find
        wx_wxgf.subprocess.run = orig_run

    # WARN 日志 helper 自身调用的 wx_logger 也要真的输出级别 WARN
    import wx_logger
    captured = []
    orig_log_warn = wx_logger.log_warn
    try:
        wx_logger.log_warn = lambda mod, msg, **kw: captured.append((mod, msg, kw)) or ""
        wx_wxgf._wxgf_warn("no_ffmpeg", "WXGF 解码失败：找不到 ffmpeg", pixFmt="rgb24")
    finally:
        wx_logger.log_warn = orig_log_warn
    assert captured
    mod, msg, kw = captured[0]
    assert mod == "wxgf" and kw.get("reason") == "no_ffmpeg" and kw.get("parseMode") == "unknown"
    assert "原因=" in msg and "解析模式=" in msg


# ---------------------------------------------------------------------------
# 编码约束：UTF-8 无 BOM、纯 LF
# ---------------------------------------------------------------------------

def test_encoding_utf8_no_bom_pure_lf():
    files = [
        os.path.join(BRIDGE, "wx_wxgf.py"),
        os.path.join(BRIDGE, "wx_vision.py"),
        os.path.join(BRIDGE, "wx_inbound.py"),
        os.path.join(HERE, "test_wx_wxgf.py"),
    ]
    for path in files:
        raw = open(path, "rb").read()
        assert not raw.startswith(b"\xef\xbb\xbf"), "%s 不应带 UTF-8 BOM" % path
        assert b"\r" not in raw, "%s 必须纯 LF" % path
        raw.decode("utf-8")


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
