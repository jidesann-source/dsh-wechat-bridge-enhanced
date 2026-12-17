# -*- coding: utf-8 -*-
"""WXGF (WXAM) 容器解析与 HEVC 隔离解码模块。

职责边界：
- 纯本地字节解析与 ffmpeg 进程隔离解码，不碰微信进程、不读数据库、不发网络；
- 解决双流 Alpha(gray) + Color(yuv) 导致的：
  1) ffmpeg -frames:v 1 只解出全白 Alpha 遮罩；
  2) 同进程连解被首帧 gray 锁死滤镜链导致主图变灰度；
  3) 容器 4B 长度头混入 Annex-B 裸流污染解码；
  4) 真半透明图/贴纸丢失 Alpha 通道或 TV 限幅发灰。
"""

from __future__ import annotations

import io
import os
import shutil
import struct
import subprocess
import tempfile
import time
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import List, Optional, Tuple

try:
    from PIL import Image
except Exception:  # pragma: no cover
    Image = None

try:
    from . import wx_logger
except Exception:  # pragma: no cover - 直接脚本运行时退回顶层模块导入
    try:
        import wx_logger
    except Exception:
        wx_logger = None


WXGF_MAGIC = b"wxgf"
NAL_VPS = 32
NAL_SPS = 33
NAL_PPS = 34
# 资源熔断：输入体积 / 单帧像素 / 整次解码总耗时（防畸形多段 WXGF 拖死入站线程）。
WXGF_MAX_BYTES = 32 * 1024 * 1024
WXGF_MAX_PIXELS = 4096 * 4096
WXGF_DEFAULT_TOTAL_TIMEOUT = 15.0
_WXGF_DEADLINE: ContextVar[float] = ContextVar("wxgf_deadline", default=0.0)
_WXGF_PARSE_MODE: ContextVar[str] = ContextVar("wxgf_parse_mode", default="")
_WXGF_MAX_PIXELS: ContextVar[int] = ContextVar("wxgf_max_pixels", default=WXGF_MAX_PIXELS)


def _wxgf_warn(reason, message, **fields):
    """输出带原因与解析模式的 WXGF WARN；日志自身异常绝不影响解码主流程。"""
    parse_mode = str(fields.pop("parseMode", "") or _WXGF_PARSE_MODE.get() or "unknown")
    text = "%s（原因=%s，解析模式=%s）" % (message, reason, parse_mode)
    try:
        if wx_logger is not None:
            return wx_logger.log_warn(
                "wxgf", text, event="wxgf.decode",
                reason=reason, parseMode=parse_mode, **fields,
            )
    except Exception:
        pass
    return ""


def _wxgf_debug(message, **fields):
    try:
        if wx_logger is not None:
            return wx_logger.log_debug("wxgf", message, event="wxgf.decode", **fields)
    except Exception:
        pass
    return ""


@dataclass
class WxgfHeader:
    header_len: int
    version: int
    width: int
    height: int


@dataclass
class SpsInfo:
    chroma_format_idc: int  # 0=monochrome(alpha), 1=420, 2=422, 3=444
    width: int = 0
    height: int = 0

    @property
    def is_monochrome(self) -> bool:
        return self.chroma_format_idc == 0


@dataclass
class WxgfStream:
    index: int
    offset: int
    data: bytes
    role: str  # "alpha" | "color" | "unknown"
    sps: Optional[SpsInfo] = None


@dataclass
class WxgfContainer:
    header: Optional[WxgfHeader]
    streams: List[WxgfStream] = field(default_factory=list)
    parse_mode: str = "unknown"  # "length_chain" | "vps_scan" | "raw_fallback"


@dataclass
class WxgfDecodeResult:
    frames: List["Image.Image"]  # PIL Image 列表（RGB 或 RGBA）
    has_alpha: bool = False      # 是否含真半透明像素（min_a < 255）
    is_animated: bool = False
    parse_mode: str = "unknown"
    timed_out: bool = False      # 总预算耗尽，返回的是已解出的部分帧（可能为空）
    degraded: bool = False       # 非对称双流等降级处理标记


# ---------------------------------------------------------------------------
# HEVC Annex-B 扫描与 SPS chroma_format_idc 解析（纯 Python，零子进程）
# ---------------------------------------------------------------------------

def _remove_epb(payload: bytes) -> bytes:
    """移除 HEVC 防竞争字节 0x00 0x00 0x03 -> 0x00 0x00。"""
    out = bytearray()
    i = 0
    n = len(payload)
    while i < n:
        if i + 2 < n and payload[i] == 0 and payload[i + 1] == 0 and payload[i + 2] == 3:
            out.extend((0, 0))
            i += 3
        else:
            out.append(payload[i])
            i += 1
    return bytes(out)


class _BitReader:
    def __init__(self, data: bytes):
        self._data = data
        self._bit_pos = 0
        self._bit_len = len(data) * 8

    def read_bits(self, count: int) -> int:
        if self._bit_pos + count > self._bit_len:
            raise ValueError("unexpected EOF in bit reader")
        val = 0
        for _ in range(count):
            byte_idx = self._bit_pos >> 3
            bit_idx = 7 - (self._bit_pos & 7)
            val = (val << 1) | ((self._data[byte_idx] >> bit_idx) & 1)
            self._bit_pos += 1
        return val

    def skip_bits(self, count: int) -> None:
        if self._bit_pos + count > self._bit_len:
            raise ValueError("unexpected EOF in bit reader")
        self._bit_pos += count

    def read_ue(self) -> int:
        zeros = 0
        while self.read_bits(1) == 0:
            zeros += 1
            if zeros > 31:
                raise ValueError("invalid Exp-Golomb code")
        if zeros == 0:
            return 0
        return (1 << zeros) - 1 + self.read_bits(zeros)


def parse_hevc_sps(nal_unit: bytes) -> Optional[SpsInfo]:
    """按 ITU-T H.265 7.3.2.2.1 解析 SPS 的 chroma_format_idc 与编码宽高。"""
    if len(nal_unit) < 16:
        return None
    b0, b1 = nal_unit[0], nal_unit[1]
    if (b0 & 0x80) != 0 or ((b0 >> 1) & 0x3F) != NAL_SPS or (b1 & 0x07) == 0:
        return None
    try:
        rbsp = _remove_epb(nal_unit[2:])
        br = _BitReader(rbsp)
        br.skip_bits(4)  # sps_video_parameter_set_id
        max_sub_layers_minus1 = br.read_bits(3)
        br.skip_bits(1)  # sps_temporal_id_nesting_flag

        # profile_tier_level(1, max_sub_layers_minus1)
        br.skip_bits(88)  # general_profile (2+1+5+32+4+44)
        br.skip_bits(8)   # general_level_idc
        sub_profile = []
        sub_level = []
        for _ in range(max_sub_layers_minus1):
            sub_profile.append(br.read_bits(1))
            sub_level.append(br.read_bits(1))
        if max_sub_layers_minus1 > 0:
            for _ in range(max_sub_layers_minus1, 8):
                br.skip_bits(2)
        for p_flag, l_flag in zip(sub_profile, sub_level):
            if p_flag:
                br.skip_bits(88)
            if l_flag:
                br.skip_bits(8)

        _sps_id = br.read_ue()
        chroma_format_idc = br.read_ue()
        if chroma_format_idc > 3:
            return None
        if chroma_format_idc == 3:
            br.skip_bits(1)  # separate_colour_plane_flag
        pic_w = br.read_ue()
        pic_h = br.read_ue()
        return SpsInfo(chroma_format_idc=chroma_format_idc, width=pic_w, height=pic_h)
    except Exception as exc:
        _wxgf_debug("SPS 解析失败（忽略该流）",
                    errType=type(exc).__name__, err=str(exc)[:160])
        return None


def _is_valid_hevc_nal_header(data: bytes, pos: int) -> Tuple[bool, int]:
    """检查 pos 处的 2 字节是否为合法 HEVC NALU 头，返回 (是否合法, nal_type)。"""
    if pos + 2 > len(data):
        return False, -1
    b0, b1 = data[pos], data[pos + 1]
    if (b0 & 0x80) != 0:  # forbidden_zero_bit 必须为 0
        return False, -1
    nal_type = (b0 >> 1) & 0x3F
    tid = b1 & 0x07
    if tid == 0 or nal_type > 40:
        return False, -1
    return True, nal_type


def _scan_annexb_nals(buf: bytes, start: int = 0) -> List[Tuple[int, int, int]]:
    """扫描 Annex-B NALU，返回 [(start_code_pos, header_pos, nal_type), ...]。"""
    nals: List[Tuple[int, int, int]] = []
    n = len(buf)
    i = start
    while i < n - 4:
        pos = buf.find(b"\x00\x00", i)
        if pos < 0 or pos >= n - 4:
            break
        if buf[pos + 2] == 1:
            sc_len = 3
        elif buf[pos + 2] == 0 and pos + 3 < n and buf[pos + 3] == 1:
            sc_len = 4
        else:
            i = pos + 1
            continue
        hdr_pos = pos + sc_len
        ok, nal_type = _is_valid_hevc_nal_header(buf, hdr_pos)
        if ok:
            nals.append((pos, hdr_pos, nal_type))
            i = hdr_pos + 2
        else:
            i = pos + 2
    return nals


def _inspect_stream_sps(stream_bytes: bytes) -> Optional[SpsInfo]:
    nals = _scan_annexb_nals(stream_bytes)
    for idx, (_sc_pos, hdr_pos, nal_type) in enumerate(nals):
        if nal_type == NAL_SPS:
            end = nals[idx + 1][0] if idx + 1 < len(nals) else len(stream_bytes)
            info = parse_hevc_sps(stream_bytes[hdr_pos:end])
            if info is not None:
                return info
    return None


def _starts_with_hevc_nal(buf: bytes) -> bool:
    if len(buf) >= 6 and buf[:4] == b"\x00\x00\x00\x01":
        return _is_valid_hevc_nal_header(buf, 4)[0]
    if len(buf) >= 5 and buf[:3] == b"\x00\x00\x01":
        return _is_valid_hevc_nal_header(buf, 3)[0]
    return False


# ---------------------------------------------------------------------------
# 容器头与分块解析
# ---------------------------------------------------------------------------

def parse_wxgf_header(data: bytes) -> Optional[WxgfHeader]:
    if len(data) < 12 or data[:4] != WXGF_MAGIC:
        return None
    header_len = data[4]
    version = data[6]
    width, height = struct.unpack(">HH", data[7:11])
    return WxgfHeader(header_len=header_len, version=version, width=width, height=height)


def _try_parse_length_chain(data: bytes, first_vps_pos: int) -> Optional[List[Tuple[int, bytes]]]:
    """尝试从首个 VPS 前 4B 开始按 uint32 BE 长度前缀严格切分全部 Chunk。"""
    if first_vps_pos < 8:
        return None
    chunks: List[Tuple[int, bytes]] = []
    pos = first_vps_pos - 4
    total = len(data)
    while pos + 4 <= total:
        chunk_len = struct.unpack(">I", data[pos:pos + 4])[0]
        payload_start = pos + 4
        payload_end = payload_start + chunk_len
        if chunk_len < 16 or payload_end > total:
            return None
        chunk = data[payload_start:payload_end]
        if not _starts_with_hevc_nal(chunk):
            return None
        chunks.append((payload_start, chunk))
        pos = payload_end
        if pos == total:
            return chunks
        # 容忍末尾 <= 8B 且无起始码的尾对齐/校验字节
        if total - pos <= 8 and b"\x00\x00\x01" not in data[pos:]:
            return chunks
    return None


def _split_by_vps_boundaries(data: bytes) -> List[Tuple[int, bytes]]:
    """回退策略：按 VPS(32) 起始码切分独立 HEVC 流，并尽量剥离段间 4B 长度前缀。"""
    nals = _scan_annexb_nals(data, start=4 if data[:4] == WXGF_MAGIC else 0)
    vps_positions = [sc_pos for sc_pos, _hdr_pos, nal_type in nals if nal_type == NAL_VPS]
    if not vps_positions:
        # 无 VPS 时回退到首个合法起始码
        if nals:
            p = nals[0][0]
            return [(p, data[p:])]
        return []

    chunks: List[Tuple[int, bytes]] = []
    for i, start in enumerate(vps_positions):
        end = vps_positions[i + 1] if i + 1 < len(vps_positions) else len(data)
        # 若下一段前 4B 恰好是长度前缀（紧邻下一 VPS 且数值合法），裁掉防止污染上一段尾帧
        if i + 1 < len(vps_positions) and end - start > 8:
            maybe_next_len = struct.unpack(">I", data[end - 4:end])[0]
            next_end = vps_positions[i + 2] if i + 2 < len(vps_positions) else len(data)
            if maybe_next_len == (next_end - end) or (end + maybe_next_len == len(data)):
                end -= 4
        chunks.append((start, data[start:end]))
    return chunks


def _classify_streams(raw_chunks: List[Tuple[int, bytes]]) -> List[WxgfStream]:
    streams: List[WxgfStream] = []
    for idx, (offset, payload) in enumerate(raw_chunks):
        sps = _inspect_stream_sps(payload)
        if sps is not None:
            role = "alpha" if sps.is_monochrome else "color"
        else:
            role = "unknown"
        streams.append(WxgfStream(index=idx, offset=offset, data=payload, role=role, sps=sps))
    return streams


def parse_wxgf(data: bytes) -> WxgfContainer:
    """解析 WXGF 容器，输出带角色标注的独立 HEVC 码流列表。"""
    header = parse_wxgf_header(data)
    nals = _scan_annexb_nals(data, start=4 if header else 0)
    first_vps = next((sc for sc, _hdr, nt in nals if nt == NAL_VPS), -1)

    if first_vps >= 8:
        chained = _try_parse_length_chain(data, first_vps)
        if chained:
            return WxgfContainer(
                header=header,
                streams=_classify_streams(chained),
                parse_mode="length_chain",
            )

    by_vps = _split_by_vps_boundaries(data)
    if by_vps:
        return WxgfContainer(
            header=header,
            streams=_classify_streams(by_vps),
            parse_mode="vps_scan",
        )

    pos = data.find(b"\x00\x00\x00\x01")
    if pos >= 0:
        return WxgfContainer(
            header=header,
            streams=_classify_streams([(pos, data[pos:])]),
            parse_mode="raw_fallback",
        )
    return WxgfContainer(header=header, streams=[], parse_mode="empty")


# ---------------------------------------------------------------------------
# 进程隔离的 ffmpeg 解码与 Alpha 合成
# ---------------------------------------------------------------------------

def _find_ffmpeg() -> Optional[str]:
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    try:
        import imageio_ffmpeg  # type: ignore

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception as exc:
        _wxgf_debug("ffmpeg 查找失败：imageio_ffmpeg 不可用",
                    errType=type(exc).__name__, err=str(exc)[:160])
        return None


def _wxgf_time_left() -> Optional[float]:
    """当前解码上下文剩余秒数；None 表示未设置总预算。"""
    deadline = _WXGF_DEADLINE.get()
    if not deadline:
        return None
    return max(0.0, float(deadline) - time.monotonic())


def _wxgf_expired() -> bool:
    left = _wxgf_time_left()
    return left is not None and left <= 0


def _subprocess_run_kwargs() -> dict:
    """Windows 下隐藏 ffmpeg 控制台窗口，避免每张图弹黑框。"""
    if os.name == "nt":
        return {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)}
    return {}


def _decode_single_hevc_stream(
    hevc_bytes: bytes,
    pix_fmt: str,
    limit: int = 24,
    ffmpeg_exe: Optional[str] = None,
) -> List["Image.Image"]:
    """单进程独立解码一条纯净 HEVC 裸流，彻底隔离像素格式与滤镜链。"""
    if Image is None:
        _wxgf_warn("no_pillow", "WXGF 解码失败：缺少 Pillow",
                   pixFmt=pix_fmt, limit=limit)
        return []
    if not hevc_bytes:
        _wxgf_warn("empty_stream", "WXGF 解码失败：码流为空",
                   pixFmt=pix_fmt, limit=limit)
        return []
    exe = ffmpeg_exe or _find_ffmpeg()
    if not exe:
        _wxgf_warn("no_ffmpeg", "WXGF 解码失败：找不到 ffmpeg",
                   pixFmt=pix_fmt, limit=limit)
        return []

    with tempfile.TemporaryDirectory(prefix="wxgf_") as td:
        src = os.path.join(td, "stream.hevc")
        out_pat = os.path.join(td, "f_%03d.png")
        with open(src, "wb") as f:
            f.write(hevc_bytes)
        cmd = [
            exe, "-y", "-v", "error",
            "-f", "hevc", "-i", src,
            "-vsync", "0",
            "-frames:v", str(max(1, int(limit))),
            "-pix_fmt", pix_fmt,
            out_pat,
        ]
        left = _wxgf_time_left()
        timeout_s = 30.0 if left is None else max(0.05, min(30.0, left))
        if left is not None and left <= 0:
            _wxgf_warn("timeout", "WXGF 解码超时：总预算已耗尽",
                       pixFmt=pix_fmt, limit=limit, timeoutSec=timeout_s)
            return []
        try:
            r = subprocess.run(
                cmd, capture_output=True, timeout=timeout_s,
                **_subprocess_run_kwargs(),
            )
        except subprocess.TimeoutExpired as exc:
            _wxgf_warn("timeout", "WXGF 解码超时：ffmpeg 子进程未在预算内返回",
                       pixFmt=pix_fmt, limit=limit, timeoutSec=timeout_s,
                       errType=type(exc).__name__, err=str(exc)[:160])
            return []
        except FileNotFoundError as exc:
            _wxgf_warn("no_ffmpeg", "WXGF 解码失败：ffmpeg 可执行文件不存在",
                       pixFmt=pix_fmt, limit=limit, ffmpeg=exe,
                       errType=type(exc).__name__, err=str(exc)[:160])
            return []
        except Exception as exc:
            _wxgf_warn("exception", "WXGF 解码异常：ffmpeg 子进程调用失败",
                       pixFmt=pix_fmt, limit=limit, timeoutSec=timeout_s,
                       errType=type(exc).__name__, err=str(exc)[:160])
            return []
        if r.returncode != 0:
            stderr_text = ""
            try:
                raw_err = getattr(r, "stderr", b"") or b""
                if isinstance(raw_err, (bytes, bytearray)):
                    stderr_text = bytes(raw_err).decode("utf-8", "replace")
                else:
                    stderr_text = str(raw_err)
            except Exception:
                stderr_text = ""
            _wxgf_warn("nonzero_exit", "WXGF 解码失败：ffmpeg 非零退出",
                       pixFmt=pix_fmt, limit=limit, returncode=r.returncode,
                       err=" ".join(stderr_text.split())[-240:])
            return []

        frames: List["Image.Image"] = []
        max_pixels = int(_WXGF_MAX_PIXELS.get() or WXGF_MAX_PIXELS)
        for i in range(1, max(1, int(limit)) + 1):
            p = os.path.join(td, f"f_{i:03d}.png")
            if os.path.isfile(p) and os.path.getsize(p) > 0:
                try:
                    with Image.open(p) as im:
                        # raw_fallback 等无 SPS/头尺寸的畸形流也必须复核实际解出帧的像素数。
                        if im.width > 0 and im.height > 0 and im.width * im.height > max_pixels:
                            _wxgf_warn(
                                "pixel_limit",
                                "WXGF 解码失败：解出帧像素超过上限",
                                width=im.width, height=im.height,
                                maxPixels=max_pixels, parseMode="pixel_limit",
                            )
                            return []
                        im.load()
                        frames.append(im.copy())
                except Exception as exc:
                    _wxgf_warn("frame_read_error", "WXGF 解码失败：ffmpeg 产出的帧无法读取",
                               pixFmt=pix_fmt, limit=limit, frame=os.path.basename(p),
                               errType=type(exc).__name__, err=str(exc)[:160])
        if not frames:
            _wxgf_warn("no_frames", "WXGF 解码失败：ffmpeg 未产出可用帧",
                       pixFmt=pix_fmt, limit=limit, returncode=getattr(r, "returncode", 0))
        return frames


def _normalize_alpha_channel(alpha_im: "Image.Image", target_size: Tuple[int, int]) -> Tuple["Image.Image", bool]:
    """对齐 Alpha 尺寸、校准 TV 限幅，返回 (L 模式 Alpha 图, 是否含真半透明)。"""
    a = alpha_im.convert("L")
    if a.size != target_size:
        aw, ah = a.size
        tw, th = target_size
        if aw >= tw and ah >= th and (aw - tw) <= 16 and (ah - th) <= 16:
            a = a.crop((0, 0, tw, th))
        else:
            a = a.resize(target_size, Image.Resampling.BILINEAR)

    lo, hi = a.getextrema()
    # 全不透明（常见静态图冗余 Alpha，如 local_id=12553）
    if lo == 255:
        return a, False
    # 典型 TV 限幅 [16, 235] 校准到全幅 [0, 255]
    if 14 <= lo <= 18 and 233 <= hi <= 237:
        a = a.point(lambda v: max(0, min(255, round((v - 16) * 255.0 / 219.0))))
        lo, _hi = a.getextrema()
        if lo == 255:
            return a, False
    return a, True


def _merge_color_and_alpha(
    color_frames: List["Image.Image"],
    alpha_frames: List["Image.Image"],
) -> Tuple[List["Image.Image"], bool]:
    merged: List["Image.Image"] = []
    any_transparent = False
    for idx, c_im in enumerate(color_frames):
        rgb = c_im.convert("RGB")
        if idx < len(alpha_frames):
            a_ch, has_trans = _normalize_alpha_channel(alpha_frames[idx], rgb.size)
            if has_trans:
                rgba = rgb.convert("RGBA")
                rgba.putalpha(a_ch)
                merged.append(rgba)
                any_transparent = True
                continue
        merged.append(rgb)
    return merged, any_transparent


def _decode_wxgf_impl(
    data: bytes,
    limit: int = 24,
    ffmpeg_exe: Optional[str] = None,
    max_bytes: int = WXGF_MAX_BYTES,
    max_pixels: int = WXGF_MAX_PIXELS,
) -> WxgfDecodeResult:
    limit = max(1, int(limit))
    if not data or len(data) > max_bytes:
        mode = "too_large" if data and len(data) > max_bytes else "empty"
        _WXGF_PARSE_MODE.set(mode)
        _wxgf_warn("too_large" if data else "empty",
                   "WXGF 解码失败：输入体积超过上限" if data else "WXGF 解码失败：输入为空",
                   bytes=len(data) if data else 0, maxBytes=max_bytes,
                   parseMode=mode)
        return WxgfDecodeResult(frames=[], parse_mode=mode)
    container = parse_wxgf(data)
    _WXGF_PARSE_MODE.set(container.parse_mode)
    if not container.streams:
        _wxgf_warn("no_streams", "WXGF 解码失败：未从容器解析出任何码流",
                   streams=0)
        return WxgfDecodeResult(frames=[], parse_mode=container.parse_mode)

    # 像素熔断：容器头与每条流 SPS 的宽高任一超限都直接拒绝，避免畸形超大帧把 Pillow/内存打爆。
    hdr = container.header
    if hdr and hdr.width > 0 and hdr.height > 0 and hdr.width * hdr.height > max_pixels:
        _WXGF_PARSE_MODE.set("pixel_limit")
        _wxgf_warn("pixel_limit", "WXGF 解码失败：像素超过上限",
                   width=hdr.width, height=hdr.height, maxPixels=max_pixels,
                   parseMode="pixel_limit")
        return WxgfDecodeResult(frames=[], parse_mode="pixel_limit")
    for st in container.streams:
        sp = st.sps
        if sp and sp.width > 0 and sp.height > 0 and sp.width * sp.height > max_pixels:
            _WXGF_PARSE_MODE.set("pixel_limit")
            _wxgf_warn("pixel_limit", "WXGF 解码失败：码流像素超过上限",
                       width=sp.width, height=sp.height, maxPixels=max_pixels,
                       parseMode="pixel_limit")
            return WxgfDecodeResult(frames=[], parse_mode="pixel_limit")

    color_streams = [s for s in container.streams if s.role == "color"]
    alpha_streams = [s for s in container.streams if s.role == "alpha"]
    unknown_streams = [s for s in container.streams if s.role == "unknown"]
    timed_out = False

    # 1) 标准场景：1 路 Color + 1 路 Alpha（静态双流或双流透明动图）
    if len(color_streams) == 1 and len(alpha_streams) == 1:
        c_frames = _decode_single_hevc_stream(color_streams[0].data, "rgb24", limit, ffmpeg_exe)
        if not c_frames:
            return WxgfDecodeResult(frames=[], parse_mode=container.parse_mode, timed_out=_wxgf_expired())
        a_frames = _decode_single_hevc_stream(alpha_streams[0].data, "gray", len(c_frames), ffmpeg_exe)
        frames, has_alpha = _merge_color_and_alpha(c_frames, a_frames)
        return WxgfDecodeResult(
            frames=frames,
            has_alpha=has_alpha,
            is_animated=len(frames) > 1,
            parse_mode=container.parse_mode,
            timed_out=_wxgf_expired(),
        )

    # 2) 多组交替 Pair（动图每帧独立 VPS：[Alpha_0, Color_0, Alpha_1, Color_1, ...]）。
    #    非对称（color/alpha 数量不等）按 min 配对，多余 color 继续按无 alpha 解，并标 degraded。
    if alpha_streams and (len(color_streams) > 1 or len(alpha_streams) > 1) and color_streams:
        frames: List["Image.Image"] = []
        any_alpha = False
        degraded = len(color_streams) != len(alpha_streams)
        pair_count = min(len(color_streams), len(alpha_streams), limit)
        for i in range(pair_count):
            if _wxgf_expired():
                timed_out = True
                break
            cf = _decode_single_hevc_stream(color_streams[i].data, "rgb24", 1, ffmpeg_exe)
            if not cf:
                continue
            af: List["Image.Image"] = []
            if i < len(alpha_streams) and not _wxgf_expired():
                af = _decode_single_hevc_stream(alpha_streams[i].data, "gray", 1, ffmpeg_exe)
            pair_frames, has_a = _merge_color_and_alpha(cf, af)
            frames.extend(pair_frames)
            any_alpha = any_alpha or has_a
        # 非对称缺 Alpha 的剩余 Color 流：仍尽量解码成普通帧，不因长度不等整段丢弃。
        for cs in color_streams[pair_count:]:
            remain = limit - len(frames)
            if remain <= 0:
                break
            if _wxgf_expired():
                timed_out = True
                break
            frames.extend(_decode_single_hevc_stream(cs.data, "rgb24", remain, ffmpeg_exe))
        return WxgfDecodeResult(
            frames=frames,
            has_alpha=any_alpha,
            is_animated=len(frames) > 1,
            parse_mode=container.parse_mode,
            timed_out=timed_out or _wxgf_expired(),
            degraded=degraded,
        )

    # 3) 纯彩色单流或多段 Color 流（无 Alpha 静态图 / 无 Alpha 多帧动图）
    if color_streams:
        frames = []
        for cs in color_streams:
            remain = limit - len(frames)
            if remain <= 0:
                break
            if _wxgf_expired():
                timed_out = True
                break
            frames.extend(_decode_single_hevc_stream(cs.data, "rgb24", remain, ffmpeg_exe))
        return WxgfDecodeResult(
            frames=frames,
            has_alpha=False,
            is_animated=len(frames) > 1,
            parse_mode=container.parse_mode,
            timed_out=timed_out or _wxgf_expired(),
            degraded=bool(alpha_streams),
        )

    # 4) 仅存在单色流（纯灰度单流图，绝不误丢）或未知角色流（按体积降序试解兜底）
    candidates = unknown_streams or alpha_streams
    candidates = sorted(candidates, key=lambda s: len(s.data), reverse=True)
    for st in candidates:
        if _wxgf_expired():
            timed_out = True
            break
        frames = _decode_single_hevc_stream(st.data, "rgb24", limit, ffmpeg_exe)
        if frames:
            return WxgfDecodeResult(
                frames=frames,
                has_alpha=False,
                is_animated=len(frames) > 1,
                parse_mode=container.parse_mode,
                timed_out=_wxgf_expired(),
            )

    if timed_out or _wxgf_expired():
        _wxgf_warn("timeout", "WXGF 解码失败：总预算超时且无可用帧")
    else:
        _wxgf_warn("no_frames", "WXGF 解码失败：所有码流均未产出可用帧")
    return WxgfDecodeResult(frames=[], parse_mode=container.parse_mode, timed_out=timed_out or _wxgf_expired())


def decode_wxgf(
    data: bytes,
    limit: int = 24,
    ffmpeg_exe: Optional[str] = None,
    total_timeout: float = WXGF_DEFAULT_TOTAL_TIMEOUT,
    max_bytes: int = WXGF_MAX_BYTES,
    max_pixels: int = WXGF_MAX_PIXELS,
) -> WxgfDecodeResult:
    """解码 WXGF 容器，自动处理单流、Alpha+RGB 双流、多帧动图与损坏兜底。

    总时间预算默认 15s（<=0 表示不设预算）；每次 ffmpeg 子进程的 timeout 取剩余预算的
    较小值，多组 Pair 最多可创建 48 个子进程的旧行为因此被硬封顶。
    """
    deadline = (time.monotonic() + float(total_timeout)) if total_timeout and float(total_timeout) > 0 else 0.0
    token = _WXGF_DEADLINE.set(deadline)
    mode_token = _WXGF_PARSE_MODE.set("")
    pixels_token = _WXGF_MAX_PIXELS.set(int(max_pixels))
    try:
        return _decode_wxgf_impl(data, limit=limit, ffmpeg_exe=ffmpeg_exe, max_bytes=max_bytes, max_pixels=max_pixels)
    finally:
        _WXGF_DEADLINE.reset(token)
        _WXGF_PARSE_MODE.reset(mode_token)
        _WXGF_MAX_PIXELS.reset(pixels_token)


def _frame_is_blank(fr: "Image.Image") -> bool:
    """RGB 通道极差 <= 2 视为空白帧（与 _choose_nonblank_frame 判定一致）。"""
    ext = fr.convert("RGB").getextrema()
    return max(hi - lo for lo, hi in ext) <= 2


def _choose_nonblank_frame(frames: List["Image.Image"]) -> Optional["Image.Image"]:
    if not frames:
        return None
    for fr in frames:
        if not _frame_is_blank(fr):
            return fr
    return None


def wxgf_to_image_bytes(
    data: bytes,
    jpg_quality: int = 92,
    ffmpeg_exe: Optional[str] = None,
    total_timeout: float = WXGF_DEFAULT_TOTAL_TIMEOUT,
    max_bytes: int = WXGF_MAX_BYTES,
    max_pixels: int = WXGF_MAX_PIXELS,
) -> Optional[Tuple[bytes, str]]:
    """供落盘调用：不透明图返回 (jpeg_bytes, 'jpg')，真半透明图返回 (png_bytes, 'png')。

    静态落盘只需要 1 帧：先以 limit=4 轻量探测非空白帧，仅当确实解出至少 4 帧且前 4 帧全空白时
    才扩到 24 帧，避免 1 帧纯白静态图重复跑两遍 ffmpeg；无总预算时向 decode_wxgf 原样传 0.0。
    """
    started = time.monotonic()
    deadline = (started + float(total_timeout)) if total_timeout and float(total_timeout) > 0 else 0.0

    def _remaining() -> float:
        if not deadline:
            return 0.0
        return max(0.0, deadline - time.monotonic())

    res = decode_wxgf(
        data, limit=4, ffmpeg_exe=ffmpeg_exe,
        total_timeout=_remaining(), max_bytes=max_bytes, max_pixels=max_pixels,
    )
    if not res.frames:
        _wxgf_warn(
            "timeout" if res.timed_out else "no_frames",
            "WXGF 落盘解码失败：无可用帧",
            parseMode=res.parse_mode, timedOut=bool(res.timed_out),
        )
        return None
    chosen = _choose_nonblank_frame(res.frames)
    if (
        chosen is None
        and len(res.frames) >= 4
        and all(_frame_is_blank(fr) for fr in res.frames[:4])
    ):
        # 至少 4 帧且前 4 帧全空白（可能动图开头有纯白/全透明帧），在剩余预算内才扩大探测。
        remain = _remaining()
        if not deadline or remain > 0.05:
            res2 = decode_wxgf(
                data, limit=24, ffmpeg_exe=ffmpeg_exe,
                total_timeout=remain, max_bytes=max_bytes, max_pixels=max_pixels,
            )
            if not res2.frames:
                _wxgf_warn(
                    "timeout" if res2.timed_out else "no_frames",
                    "WXGF 落盘二轮探测无可用帧",
                    parseMode=res2.parse_mode, timedOut=bool(res2.timed_out),
                )
                return None
            chosen = _choose_nonblank_frame(res2.frames)
            if chosen is None:
                chosen = res2.frames[0]
    if chosen is None:
        chosen = res.frames[0]

    buf = io.BytesIO()
    if chosen.mode == "RGBA":
        chosen.save(buf, format="PNG")
        return buf.getvalue(), "png"
    chosen.convert("RGB").save(buf, format="JPEG", quality=jpg_quality, subsampling=0)
    return buf.getvalue(), "jpg"
