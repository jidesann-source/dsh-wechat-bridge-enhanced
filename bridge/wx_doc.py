# -*- coding: utf-8 -*-
"""微信文档附件本地解析器（零网络、只读文件）。

支持：
  1. 零依赖本地文本提取：
     - Word：.docx（段落、标题、表格、页眉/页脚）
     - Excel：.xlsx / .xlsm（工作表名、共享字符串、表格行）
     - PowerPoint：.pptx / .ppsx（按页提取正文与演讲者备注）
     - OpenDocument：.odt / .ods / .odp
     - 纯文本 / 表格 / 代码 / 网页 / RTF：.txt / .md / .csv / .tsv / .json / .html / .rtf 等
     - 老版二进制 .doc：尽最大努力抽取可读 UTF-16LE/GBK 连续文本流；抽不出则给出明确提示
  2. PDF 混合解析（优先进程内 pymupdf，缺失时自动调度带 PyMuPDF 的本机运行时）：
     - 文本型 PDF：提取前 N 页正文并附总页数与字数统计
     - 扫描版 / 图片型 / 混合型 PDF：将无字扫描页渲染为高清晰度页图（单页直出，多页 2×2 拼图并带 P1/P2 角标），
       交由现有视觉看图链路（vision.js / Gemini 4）识字。
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import html as _html
import importlib.util
import io
import json
import os
import posixpath
import re
import shutil
import subprocess
import sys
import uuid
import zipfile
import xml.etree.ElementTree as ET

try:
    from PIL import Image, ImageDraw, ImageFont
except Exception:  # pragma: no cover
    Image = None
    ImageDraw = None
    ImageFont = None


MAX_DOC_BYTES = 50 * 1024 * 1024
MAX_PDF_BYTES = 200 * 1024 * 1024
MAX_ZIP_MEMBER_BYTES = 20 * 1024 * 1024
DEFAULT_MAX_CHARS = 3200
DEFAULT_PDF_TEXT_PAGES = 20
DEFAULT_PDF_SCAN_PAGES = 6

TEXT_DOC_EXTS = frozenset({
    ".txt", ".md", ".markdown", ".log", ".json", ".jsonl",
    ".yaml", ".yml", ".xml", ".ini", ".cfg", ".conf", ".toml",
    ".py", ".js", ".ts", ".tsx", ".jsx", ".mjs", ".cjs",
    ".java", ".c", ".cpp", ".h", ".hpp", ".go", ".rs",
    ".sql", ".sh", ".bat", ".ps1", ".css", ".scss",
})
TABULAR_TEXT_EXTS = frozenset({".csv", ".tsv"})
HTML_DOC_EXTS = frozenset({".html", ".htm", ".xhtml"})
OFFICE_DOC_EXTS = frozenset({".docx", ".doc", ".xlsx", ".xlsm", ".pptx", ".ppsx", ".odt", ".ods", ".odp", ".rtf"})
PDF_DOC_EXTS = frozenset({".pdf"})

READABLE_DOC_EXTS = (
    PDF_DOC_EXTS
    | OFFICE_DOC_EXTS
    | TEXT_DOC_EXTS
    | TABULAR_TEXT_EXTS
    | HTML_DOC_EXTS
)


def normalize_doc_ext(filename: str = "", file_ext: str = "") -> str:
    ext = str(file_ext or "").strip().lower()
    if ext and not ext.startswith("."):
        ext = "." + ext
    if ext in READABLE_DOC_EXTS:
        return ext
    name = str(filename or "").strip()
    if name:
        _, tail = os.path.splitext(name)
        tail = tail.lower()
        if tail:
            return tail
    return ext


def is_readable_doc_filename(filename: str = "", file_ext: str = "") -> bool:
    return normalize_doc_ext(filename, file_ext) in READABLE_DOC_EXTS


def is_readable_doc_card(card) -> bool:
    if not isinstance(card, dict):
        return False
    if str(card.get("kind") or "").strip().lower() != "file":
        return False
    return is_readable_doc_filename(card.get("title") or "", card.get("file_ext") or "")


def _clean_text_block(text: str) -> str:
    if not text:
        return ""
    s = str(text).replace("\r\n", "\n").replace("\r", "\n")
    s = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", s)
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in s.split("\n")]
    out = []
    blank = 0
    for ln in lines:
        if not ln:
            blank += 1
            if blank <= 1:
                out.append("")
        else:
            blank = 0
            out.append(ln)
    return "\n".join(out).strip()


def _truncate_text(text: str, max_chars: int) -> tuple[str, bool, int]:
    cleaned = _clean_text_block(text)
    total = len(cleaned)
    if total <= max_chars:
        return cleaned, False, total
    cut = cleaned[:max_chars].rstrip()
    return cut, True, total


def _decode_bytes(raw: bytes) -> str:
    if not raw:
        return ""
    if raw.startswith(b"\xef\xbb\xbf"):
        return raw[3:].decode("utf-8", errors="replace")
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw.decode("utf-16", errors="replace")
    for enc in ("utf-8", "gb18030", "utf-16le", "latin-1"):
        try:
            return raw.decode(enc)
        except Exception:
            continue
    return raw.decode("utf-8", errors="replace")


def _safe_zip_read(zf: zipfile.ZipFile, member: str, max_bytes: int = MAX_ZIP_MEMBER_BYTES) -> bytes:
    info = zf.getinfo(member)
    if int(getattr(info, "file_size", 0) or 0) > max_bytes:
        raise ValueError(f"压缩条目过大: {member}")
    with zf.open(info, "r") as fp:
        data = fp.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise ValueError(f"压缩条目超出读取上限: {member}")
    return data


def _local_name(tag: str) -> str:
    if not tag:
        return ""
    return tag.rsplit("}", 1)[-1]


def _docx_paragraph_text(elem) -> str:
    parts = []
    for node in elem.iter():
        ln = _local_name(node.tag)
        if ln in ("t", "delText", "instrText"):
            if node.text:
                parts.append(node.text)
        elif ln == "tab":
            parts.append("\t")
        elif ln in ("br", "cr"):
            parts.append("\n")
    return re.sub(r"[ \t]+", " ", "".join(parts)).strip()


def _extract_docx(path: str, max_chars: int = DEFAULT_MAX_CHARS) -> dict:
    blocks = []
    with zipfile.ZipFile(path, "r") as zf:
        names = set(zf.namelist())
        if "word/document.xml" not in names:
            raise ValueError("不是有效的 .docx 文件（缺少 word/document.xml）")
        root = ET.fromstring(_safe_zip_read(zf, "word/document.xml"))
        body = None
        for child in root:
            if _local_name(child.tag) == "body":
                body = child
                break
        if body is None:
            body = root
        for child in body:
            ln = _local_name(child.tag)
            if ln == "p":
                txt = _docx_paragraph_text(child)
                if txt:
                    blocks.append(txt)
            elif ln == "tbl":
                rows_added = 0
                for tr in child:
                    if _local_name(tr.tag) != "tr":
                        continue
                    cells = []
                    for tc in tr:
                        if _local_name(tc.tag) != "tc":
                            continue
                        cell_parts = []
                        for p in tc.iter():
                            if _local_name(p.tag) == "p":
                                pt = _docx_paragraph_text(p)
                                if pt:
                                    cell_parts.append(pt)
                        cells.append(" ".join(cell_parts).strip())
                    if any(cells):
                        blocks.append(" | ".join(cells))
                        rows_added += 1
                        if rows_added >= 120:
                            break
            else:
                for p in child.iter():
                    if _local_name(p.tag) == "p":
                        pt = _docx_paragraph_text(p)
                        if pt:
                            blocks.append(pt)
        if not blocks:
            extra_xmls = sorted(
                n for n in names
                if re.match(r"^word/(?:header|footer|footnotes|endnotes)\d*\.xml$", n)
            )
            for xn in extra_xmls[:6]:
                xroot = ET.fromstring(_safe_zip_read(zf, xn))
                for p in xroot.iter():
                    if _local_name(p.tag) == "p":
                        pt = _docx_paragraph_text(p)
                        if pt:
                            blocks.append(pt)
    text = "\n".join(blocks)
    snippet, truncated, total = _truncate_text(text, max_chars)
    return {
        "ok": True,
        "kind": "word",
        "text": snippet,
        "truncated": truncated,
        "total_chars": total,
        "note": "" if snippet else "文档里没有可提取的文字（可能只包含图片）",
    }


def _col_ref_to_index(cell_ref: str) -> int:
    m = re.match(r"^([A-Za-z]+)", str(cell_ref or ""))
    if not m:
        return -1
    idx = 0
    for ch in m.group(1).upper():
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return idx - 1


def _extract_xlsx(path: str, max_chars: int = DEFAULT_MAX_CHARS) -> dict:
    sections = []
    sheet_count = 0
    with zipfile.ZipFile(path, "r") as zf:
        names = set(zf.namelist())
        shared = []
        if "xl/sharedStrings.xml" in names:
            sroot = ET.fromstring(_safe_zip_read(zf, "xl/sharedStrings.xml"))
            for si in sroot:
                if _local_name(si.tag) != "si":
                    continue
                t_parts = [node.text for node in si.iter() if _local_name(node.tag) == "t" and node.text]
                shared.append("".join(t_parts))

        rels = {}
        if "xl/_rels/workbook.xml.rels" in names:
            rroot = ET.fromstring(_safe_zip_read(zf, "xl/_rels/workbook.xml.rels"))
            for rel in rroot:
                rid = rel.attrib.get("Id") or ""
                target = rel.attrib.get("Target") or ""
                if rid and target:
                    norm = target.lstrip("/")
                    if not norm.startswith("xl/"):
                        norm = posixpath.normpath(posixpath.join("xl", norm))
                    rels[rid] = norm

        sheets = []
        if "xl/workbook.xml" in names:
            wroot = ET.fromstring(_safe_zip_read(zf, "xl/workbook.xml"))
            for node in wroot.iter():
                if _local_name(node.tag) != "sheet":
                    continue
                sname = node.attrib.get("name") or f"Sheet{len(sheets) + 1}"
                rid = ""
                for ak, av in node.attrib.items():
                    if ak == "r:id" or ak.endswith("}id"):
                        rid = av
                        break
                spath = rels.get(rid, "")
                if spath and spath in names:
                    sheets.append((sname, spath))

        if not sheets:
            sheet_files = sorted(
                (n for n in names if re.match(r"^xl/worksheets/sheet\d+\.xml$", n)),
                key=lambda s: int(re.search(r"(\d+)", s).group(1)),
            )
            sheets = [(f"Sheet{i + 1}", n) for i, n in enumerate(sheet_files)]

        if not sheets:
            raise ValueError("不是有效的 .xlsx 文件（缺少工作表）")

        sheet_count = len(sheets)
        used = 0
        for sname, spath in sheets[:8]:
            sroot = ET.fromstring(_safe_zip_read(zf, spath))
            row_lines = []
            for node in sroot.iter():
                if _local_name(node.tag) != "row":
                    continue
                cells_map = {}
                max_col = -1
                seq_col = 0
                for c in node:
                    if _local_name(c.tag) != "c":
                        continue
                    ctype = c.attrib.get("t") or ""
                    cref = c.attrib.get("r") or ""
                    cidx = _col_ref_to_index(cref)
                    if cidx < 0:
                        cidx = seq_col
                    seq_col = cidx + 1
                    val = ""
                    v_node = None
                    is_node = None
                    for sub in c:
                        sln = _local_name(sub.tag)
                        if sln == "v":
                            v_node = sub
                        elif sln == "is":
                            is_node = sub
                    if ctype == "inlineStr" and is_node is not None:
                        val = "".join(
                            t.text for t in is_node.iter()
                            if _local_name(t.tag) == "t" and t.text
                        )
                    elif v_node is not None and v_node.text is not None:
                        raw_v = v_node.text
                        if ctype == "s":
                            try:
                                val = shared[int(raw_v)]
                            except Exception:
                                val = raw_v
                        elif ctype == "b":
                            val = "TRUE" if raw_v == "1" else "FALSE"
                        else:
                            val = raw_v
                    val = re.sub(r"\s+", " ", str(val or "")).strip()
                    if val:
                        cells_map[cidx] = val
                        if cidx > max_col:
                            max_col = cidx
                if cells_map:
                    # 防止稀疏列坐标超大（如 XFD1）撑爆行宽
                    capped_max = min(max_col, 24)
                    line = " | ".join(cells_map.get(i, "") for i in range(capped_max + 1)).strip(" |")
                    if line:
                        row_lines.append(line)
                if len(row_lines) >= 60:
                    break
            if row_lines:
                sec = f"[工作表: {sname}]\n" + "\n".join(row_lines)
                sections.append(sec)
                used += len(sec)
                if used >= max_chars + 400:
                    break

    text = "\n\n".join(sections)
    snippet, truncated, total = _truncate_text(text, max_chars)
    return {
        "ok": True,
        "kind": "excel",
        "page_count": sheet_count,
        "text": snippet,
        "truncated": truncated,
        "total_chars": total,
        "note": "" if snippet else "表格里没有可提取的数据",
    }


def _extract_pptx(path: str, max_chars: int = DEFAULT_MAX_CHARS) -> dict:
    sections = []
    slide_count = 0
    with zipfile.ZipFile(path, "r") as zf:
        names = set(zf.namelist())
        slides = sorted(
            (n for n in names if re.match(r"^ppt/slides/slide\d+\.xml$", n)),
            key=lambda s: int(re.search(r"(\d+)", s).group(1)),
        )
        if not slides:
            raise ValueError("不是有效的 .pptx 文件（缺少幻灯片）")
        slide_count = len(slides)
        for s_path in slides[:30]:
            num = re.search(r"(\d+)", s_path).group(1)
            sroot = ET.fromstring(_safe_zip_read(zf, s_path))
            lines = []
            for node in sroot.iter():
                if _local_name(node.tag) == "p":
                    pt = "".join(
                        t.text for t in node.iter()
                        if _local_name(t.tag) == "t" and t.text
                    )
                    pt = re.sub(r"\s+", " ", pt).strip()
                    if pt:
                        lines.append(pt)
            note_path = f"ppt/notesSlides/notesSlide{num}.xml"
            if note_path in names:
                nroot = ET.fromstring(_safe_zip_read(zf, note_path))
                nlines = []
                for node in nroot.iter():
                    if _local_name(node.tag) == "p":
                        pt = "".join(
                            t.text for t in node.iter()
                            if _local_name(t.tag) == "t" and t.text
                        )
                        pt = re.sub(r"\s+", " ", pt).strip()
                        if pt and pt != num:
                            nlines.append(pt)
                if nlines:
                    lines.append("备注：" + " ".join(nlines))
            if lines:
                sections.append(f"[第 {num} 页]\n" + "\n".join(lines))

    text = "\n\n".join(sections)
    snippet, truncated, total = _truncate_text(text, max_chars)
    return {
        "ok": True,
        "kind": "ppt",
        "page_count": slide_count,
        "text": snippet,
        "truncated": truncated,
        "total_chars": total,
        "note": "" if snippet else "幻灯片里没有可提取的文字（可能全是图片）",
    }


def _extract_odf(path: str, max_chars: int = DEFAULT_MAX_CHARS) -> dict:
    with zipfile.ZipFile(path, "r") as zf:
        if "content.xml" not in zf.namelist():
            raise ValueError("缺少 content.xml")
        root = ET.fromstring(_safe_zip_read(zf, "content.xml"))
    lines = []
    for node in root.iter():
        ln = _local_name(node.tag)
        if ln in ("p", "h"):
            txt = "".join(node.itertext()).strip()
            if txt:
                lines.append(txt)
    snippet, truncated, total = _truncate_text("\n".join(lines), max_chars)
    return {
        "ok": True,
        "kind": "doc",
        "text": snippet,
        "truncated": truncated,
        "total_chars": total,
        "note": "" if snippet else "文档里没有可提取的文字",
    }


def _extract_html(path: str, max_chars: int = DEFAULT_MAX_CHARS) -> dict:
    with open(path, "rb") as f:
        raw = f.read(min(MAX_ZIP_MEMBER_BYTES, MAX_DOC_BYTES))
    s = _decode_bytes(raw)
    s = re.sub(r"(?is)<(script|style|noscript)\b[^>]*>.*?</\1>", " ", s)
    s = re.sub(r"(?i)<(?:br|p|div|li|tr|h[1-6])\b[^>]*>", "\n", s)
    s = re.sub(r"<[^>]+>", " ", s)
    s = _html.unescape(s)
    snippet, truncated, total = _truncate_text(s, max_chars)
    return {
        "ok": True,
        "kind": "text",
        "text": snippet,
        "truncated": truncated,
        "total_chars": total,
        "note": "" if snippet else "网页文档里没有正文内容",
    }


def _extract_rtf(path: str, max_chars: int = DEFAULT_MAX_CHARS) -> dict:
    with open(path, "rb") as f:
        raw = f.read(min(MAX_ZIP_MEMBER_BYTES, MAX_DOC_BYTES))
    s = raw.decode("latin-1", errors="ignore")
    s = re.sub(r"\\par\b|\\line\b", "\n", s)
    s = re.sub(r"\\tab\b", "\t", s)
    def _rtf_unicode(m):
        cp = int(m.group(1)) & 0xFFFF
        if 0xD800 <= cp <= 0xDFFF:
            return "\ufffd"
        return chr(cp)

    s = re.sub(r"\\u(-?\d+)\??", _rtf_unicode, s)

    def _hex_sub(match):
        hx = bytes.fromhex(match.group(0).replace("\\'", ""))
        return hx.decode("gb18030", errors="ignore")

    s = re.sub(r"(?:\\'[0-9a-fA-F]{2})+", _hex_sub, s)
    s = re.sub(r"\{\\\*\\[^{}]*\}", " ", s)
    s = re.sub(r"\{\\(?:fonttbl|colortbl|stylesheet|info|pict|object)[^{}]*\}", " ", s)
    s = re.sub(r"\\[a-zA-Z]+-?\d*\s?", "", s)
    s = s.replace("{", "").replace("}", "")
    snippet, truncated, total = _truncate_text(s, max_chars)
    return {
        "ok": True,
        "kind": "text",
        "text": snippet,
        "truncated": truncated,
        "total_chars": total,
        "note": "" if snippet else "RTF 文档里没有可提取的文字",
    }


def _extract_csv_tsv(path: str, ext: str, max_chars: int = DEFAULT_MAX_CHARS) -> dict:
    with open(path, "rb") as f:
        raw = f.read(min(2 * 1024 * 1024, MAX_DOC_BYTES))
    text = _decode_bytes(raw)
    delim = "\t" if ext == ".tsv" else ","
    reader = csv.reader(io.StringIO(text), delimiter=delim)
    lines = []
    for i, row in enumerate(reader):
        if i >= 100:
            break
        cleaned = [re.sub(r"\s+", " ", str(c or "")).strip() for c in row[:20]]
        if any(cleaned):
            lines.append(" | ".join(cleaned))
    snippet, truncated, total = _truncate_text("\n".join(lines), max_chars)
    return {
        "ok": True,
        "kind": "excel",
        "text": snippet,
        "truncated": truncated,
        "total_chars": total,
        "note": "" if snippet else "表格是空的",
    }


def _extract_plain_text(path: str, max_chars: int = DEFAULT_MAX_CHARS) -> dict:
    with open(path, "rb") as f:
        raw = f.read(min(2 * 1024 * 1024, MAX_DOC_BYTES))
    text = _decode_bytes(raw)
    snippet, truncated, total = _truncate_text(text, max_chars)
    return {
        "ok": True,
        "kind": "text",
        "text": snippet,
        "truncated": truncated,
        "total_chars": total,
        "note": "" if snippet else "文本文件是空的",
    }


def _extract_legacy_doc(path: str, max_chars: int = DEFAULT_MAX_CHARS) -> dict:
    """对老版 .doc（OLE2 二进制）尝试抽取高信噪比 UTF-16LE 正文；抽不出则返回明确提示。"""
    with open(path, "rb") as f:
        raw = f.read(min(4 * 1024 * 1024, MAX_DOC_BYTES))
    if not raw.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"):
        # 有些伪装成 .doc 的文件实际是 RTF / HTML / DOCX
        if raw.lstrip().startswith(b"{\\rtf"):
            return _extract_rtf(path, max_chars)
        if raw.startswith(b"PK\x03\x04"):
            return _extract_docx(path, max_chars)
        if re.match(rb"\s*<(?:!doctype|html|\?xml)", raw[:200], re.I):
            return _extract_html(path, max_chars)
        return {
            "ok": False,
            "kind": "word",
            "text": "",
            "note": "老版 .doc 二进制格式暂不支持直接解析，建议另存为 .docx 或 .pdf 后重发",
        }

    # 扫描 UTF-16LE 可读片段（至少 8 个字符；中文或常见英文标点）
    utf16_chunks = []
    for m in re.finditer(rb"(?:(?:[\x20-\x7e\r\t]\x00)|(?:[\x00-\xff][\x4e-\x9f\x30-\x39\xff])){8,}", raw):
        seg = m.group(0).decode("utf-16le", errors="ignore")
        seg = _clean_text_block(seg)
        if not seg:
            continue
        # 过滤 Word 内部元数据关键词（Normal.dotm / Microsoft Word / 样式名）
        if re.match(r"^(?:Normal(?:\.dotm)?|Microsoft\s+(?:Office\s+)?Word|Times New Roman|Calibri|SimSun|Root Entry|WordDocument|1Table|0Table|SummaryInformation)$", seg, re.I):
            continue
        cjk_or_word = len(re.findall(r"[\u4e00-\u9fff]|[A-Za-z]{2,}", seg))
        if cjk_or_word >= 3 and len(seg) >= 6:
            utf16_chunks.append(seg)

    merged = "\n".join(dict.fromkeys(utf16_chunks))
    if len(re.sub(r"\s+", "", merged)) >= 20:
        snippet, truncated, total = _truncate_text(merged, max_chars)
        return {
            "ok": True,
            "kind": "word",
            "text": snippet,
            "truncated": truncated,
            "total_chars": total,
            "note": "（老版 .doc 格式，已尽力提取可读正文片段）",
        }

    return {
        "ok": False,
        "kind": "word",
        "text": "",
        "note": "老版 .doc 二进制格式暂不支持直接解析，建议另存为 .docx 或 .pdf 后重发",
    }


def _import_pymupdf():
    try:
        import pymupdf  # type: ignore
        return pymupdf
    except Exception:
        try:
            import fitz as pymupdf  # type: ignore
            return pymupdf
        except Exception:
            return None


def _file_sha1_head(path: str, length: int = 8) -> str:
    """计算文件内容 SHA1 前缀，用于扫描版 PDF 页图去重隔离，避免同名文档互相覆盖。"""
    try:
        h = hashlib.sha1()
        with open(path, "rb") as fp:
            while True:
                buf = fp.read(65536)
                if not buf:
                    break
                h.update(buf)
        return h.hexdigest()[:max(4, int(length or 8))]
    except Exception:
        return ""


def _resolve_pdf_python() -> str:
    """找一个装有 pymupdf 的本机 Python（用于嵌入式桥接环境无 fitz 时的子进程兜底）。"""
    dsh_home = os.path.join(os.path.expanduser("~"), ".dsh")
    cands = [
        os.environ.get("DSH_PDF_PYTHON"),
        os.environ.get("DSH_ASR_PYTHON"),
        os.path.join(dsh_home, "bili-humanism", "media-runtime", "venv", "Scripts", "python.exe"),
        os.path.join(dsh_home, "wechat-bridge-runtime", "python", "python.exe"),
        shutil.which("python"),
    ]
    cur = os.path.abspath(sys.executable) if sys.executable else ""
    for raw in cands:
        p = str(raw or "").strip()
        if not p or not os.path.isfile(p):
            continue
        if cur and os.path.abspath(p).lower() == cur.lower():
            continue
        # 兼容 venv\Scripts\python.exe（两级父目录）与系统直装版 python.exe（同级目录）
        roots = [os.path.dirname(p), os.path.dirname(os.path.dirname(p))]
        found = any(
            os.path.isdir(os.path.join(r, "Lib", "site-packages", pkg))
            for r in roots
            for pkg in ("pymupdf", "fitz")
        )
        if found or p == os.environ.get("DSH_PDF_PYTHON"):
            return p
    return ""


def _render_pdf_scan_sheets(
    doc,
    page_indices: list[int],
    out_dir: str,
    stem: str,
    tag_hash: str = "",
) -> list[str]:
    """将待识字的 PDF 页面渲染为高清图（单页直出，多页最多 4 页拼成一张 2×2 拼图，带 P1/P2 角标）。"""
    if not page_indices or Image is None:
        return []
    os.makedirs(out_dir, exist_ok=True)
    pymupdf = _import_pymupdf()
    if pymupdf is None:
        return []

    rendered = []
    single_mode = len(page_indices) == 1
    target_w = 1600 if single_mode else 960
    for idx in page_indices:
        page = doc[idx]
        rect = page.rect
        pw = max(1.0, float(rect.width))
        ph = max(1.0, float(rect.height))
        scale = max(1.0, min(2.6, target_w / pw))
        # 防超长长图页渲染分配数百 MB pixmap（按单页最高 4.2M 像素封顶）
        est_pixels = (pw * scale) * (ph * scale)
        if est_pixels > 4_200_000:
            scale = max(0.35, (4_200_000 / max(1.0, pw * ph)) ** 0.5)
        pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
        try:
            im = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
        finally:
            pix = None
        rendered.append((idx + 1, im))

    if not rendered:
        return []

    safe_stem = re.sub(r"[^0-9A-Za-z\u4e00-\u9fff._-]+", "_", str(stem or "doc"))[:32] or "doc"
    prefix = f"{safe_stem}_{tag_hash}" if tag_hash else safe_stem
    out_paths = []

    def _save_atomic_jpg(img_obj, dst_path, quality=88):
        tmp_path = f"{dst_path}.{os.getpid()}.{uuid.uuid4().hex[:6]}.tmp"
        try:
            img_obj.save(tmp_path, format="JPEG", quality=quality, optimize=True)
            os.replace(tmp_path, dst_path)
        except Exception:
            try:
                if os.path.isfile(tmp_path):
                    os.unlink(tmp_path)
            except OSError:
                pass
            raise

    if len(rendered) == 1:
        pno, im = rendered[0]
        try:
            im.thumbnail((2048, 2048), Image.Resampling.LANCZOS)
            out_path = os.path.join(out_dir, f"{prefix}_p{pno}.jpg")
            _save_atomic_jpg(im, out_path, quality=90)
        finally:
            try:
                im.close()
            except Exception:
                pass
        return [out_path]

    # 每 4 页拼成 1 张 2×2 高清网格（最多 2 张图覆盖 8 页，既清晰又符合 vision.js 限额）
    font = ImageFont.load_default()
    for chunk_idx in range(0, len(rendered), 4):
        group = rendered[chunk_idx:chunk_idx + 4]
        cols = 2
        rows = (len(group) + 1) // 2
        cell_w = min(980, max(im.width for _, im in group))
        cell_h = min(1320, max(im.height for _, im in group))
        # 控制拼图整体不超过 2048x2048，避免被视觉预处理再次重缩放降质
        gap = 12
        max_cw = (2048 - gap * (cols + 1)) // cols
        max_ch = (2048 - gap * (rows + 1)) // rows
        cell_w = min(cell_w, max_cw)
        cell_h = min(cell_h, max_ch)

        canvas_w = cols * cell_w + gap * (cols + 1)
        canvas_h = rows * cell_h + gap * (rows + 1)
        canvas = Image.new("RGB", (canvas_w, canvas_h), (244, 245, 247))
        draw = ImageDraw.Draw(canvas)

        for pos, (pno, im) in enumerate(group):
            r = pos // cols
            c = pos % cols
            x0 = gap + c * (cell_w + gap)
            y0 = gap + r * (cell_h + gap)
            tile = im.copy()
            tile.thumbnail((cell_w, cell_h), Image.Resampling.LANCZOS)
            dx = x0 + (cell_w - tile.width) // 2
            dy = y0 + (cell_h - tile.height) // 2
            canvas.paste(tile, (dx, dy))
            draw.rectangle([x0, y0, x0 + cell_w - 1, y0 + cell_h - 1], outline=(200, 204, 212), width=2)
            tag = f"P{pno}"
            draw.rectangle([x0 + 6, y0 + 6, x0 + 54, y0 + 30], fill=(24, 28, 36))
            draw.text((x0 + 14, y0 + 12), tag, fill=(255, 255, 255), font=font)

        p_start = group[0][0]
        p_end = group[-1][0]
        out_path = os.path.join(out_dir, f"{prefix}_p{p_start}-{p_end}.jpg")
        try:
            _save_atomic_jpg(canvas, out_path, quality=88)
        finally:
            try:
                canvas.close()
            except Exception:
                pass
            for _, g_im in group:
                try:
                    g_im.close()
                except Exception:
                    pass
        out_paths.append(out_path)

    return out_paths


def _extract_pdf_inproc(
    path: str,
    out_dir: str,
    max_chars: int = DEFAULT_MAX_CHARS,
    max_text_pages: int = DEFAULT_PDF_TEXT_PAGES,
    max_scan_pages: int = DEFAULT_PDF_SCAN_PAGES,
) -> dict:
    pymupdf = _import_pymupdf()
    if pymupdf is None:
        return {
            "ok": False,
            "kind": "pdf",
            "missing_engine": True,
            "text": "",
            "note": "本机未安装 PDF 解析组件 PyMuPDF",
        }

    doc = pymupdf.open(path)
    try:
        if getattr(doc, "needs_pass", False):
            if not doc.authenticate(""):
                return {
                    "ok": False,
                    "kind": "pdf",
                    "encrypted": True,
                    "text": "",
                    "note": "加密 PDF，需要密码才能查看",
                }

        page_count = len(doc)
        if page_count <= 0:
            return {"ok": True, "kind": "pdf", "page_count": 0, "text": "", "note": "PDF 没有页面"}

        page_texts = []
        non_ws_total = 0
        rich_text_pages = 0
        scan_candidates = []
        text_limit = min(page_count, max_text_pages)

        for idx in range(text_limit):
            page = doc[idx]
            raw_t = page.get_text("text") or ""
            cleaned_t = _clean_text_block(raw_t)
            non_ws = len(re.sub(r"\s+", "", cleaned_t))
            non_ws_total += non_ws
            if non_ws >= 15:
                page_texts.append(f"[第 {idx + 1} 页]\n{cleaned_t}")
            if non_ws >= 25:
                rich_text_pages += 1
            if len(scan_candidates) < max_scan_pages:
                has_visual = bool(page.get_images()) or len(page.get_drawings() or []) >= 4
                if non_ws < 40 and (has_visual or non_ws == 0):
                    scan_candidates.append(idx)

        need_vision = False
        render_indices = []
        is_pure_scan = non_ws_total < 80 and rich_text_pages == 0
        if is_pure_scan:
            # 整份基本无文本层（纯扫描版 / PPT 导出的图片 PDF）
            need_vision = True
            render_indices = list(range(min(page_count, max_scan_pages)))
        elif scan_candidates:
            # 混合型 PDF（含无文字的扫描页/附图页，无论是否位于首页都应渲染送看图）
            need_vision = True
            render_indices = scan_candidates[:max_scan_pages]

        image_paths = []
        if need_vision and render_indices and out_dir:
            stem = os.path.splitext(os.path.basename(path))[0]
            tag_hash = _file_sha1_head(path, 8)
            image_paths = _render_pdf_scan_sheets(doc, render_indices, out_dir, stem, tag_hash=tag_hash)

        snippet, truncated, total = _truncate_text("\n\n".join(page_texts), max_chars)
        return {
            "ok": True,
            "kind": "pdf",
            "page_count": page_count,
            "extracted_pages": text_limit,
            "text": snippet,
            "truncated": truncated,
            "total_chars": total,
            "is_scanned": bool(is_pure_scan),
            "scan_pages": [i + 1 for i in render_indices],
            "image_paths": image_paths,
            "image_type": "文档扫描页" if image_paths else "",
            "note": "" if (snippet or image_paths) else "PDF 中没有可提取的文字或图像",
        }
    finally:
        doc.close()


def _extract_pdf(
    path: str,
    out_dir: str,
    max_chars: int = DEFAULT_MAX_CHARS,
    max_text_pages: int = DEFAULT_PDF_TEXT_PAGES,
    max_scan_pages: int = DEFAULT_PDF_SCAN_PAGES,
) -> dict:
    if _import_pymupdf() is not None:
        return _extract_pdf_inproc(path, out_dir, max_chars, max_text_pages, max_scan_pages)

    py = _resolve_pdf_python()
    if not py:
        return {
            "ok": False,
            "kind": "pdf",
            "missing_engine": True,
            "text": "",
            "note": "本机未找到带 PyMuPDF 的 Python 环境，暂无法解析 PDF",
        }

    env = dict(os.environ)
    env["PYTHONIOENCODING"] = "utf-8"
    cmd = [
        py,
        os.path.abspath(__file__),
        "--pdf-json",
        os.path.abspath(path),
        "--out-dir",
        os.path.abspath(out_dir or os.path.dirname(path)),
        "--max-chars",
        str(int(max_chars)),
        "--max-text-pages",
        str(int(max_text_pages)),
        "--max-scan-pages",
        str(int(max_scan_pages)),
    ]
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=45,
            env=env,
            creationflags=creationflags,
        )
    except subprocess.TimeoutExpired:
        return {"ok": False, "kind": "pdf", "text": "", "note": "PDF 解析超时"}
    except Exception as exc:
        return {"ok": False, "kind": "pdf", "text": "", "note": f"PDF 子进程调度失败：{exc}"}

    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or "").strip().splitlines()
        msg = err[-1] if err else f"exit={proc.returncode}"
        return {"ok": False, "kind": "pdf", "text": "", "note": f"PDF 解析失败：{msg[:120]}"}

    try:
        return json.loads((proc.stdout or "").strip())
    except Exception as exc:
        return {"ok": False, "kind": "pdf", "text": "", "note": f"PDF 解析结果解析失败：{exc}"}


def analyze_document(
    path: str,
    out_dir: str = "",
    filename: str = "",
    max_chars: int = DEFAULT_MAX_CHARS,
    max_text_pages: int = DEFAULT_PDF_TEXT_PAGES,
    max_scan_pages: int = DEFAULT_PDF_SCAN_PAGES,
) -> dict:
    """统一入口：解析本地文档并返回结构化字典（绝不抛出未捕获异常）。"""
    fpath = str(path or "").strip()
    display_name = str(filename or (os.path.basename(fpath) if fpath else "文档")).strip() or "文档"
    if not fpath or not os.path.isfile(fpath):
        return {"ok": False, "kind": "file", "filename": display_name, "text": "", "image_paths": [], "note": "文件不在本地"}

    try:
        size = os.path.getsize(fpath)
    except Exception:
        size = 0
    if size <= 0:
        return {"ok": False, "kind": "file", "filename": display_name, "text": "", "image_paths": [], "note": "文件是空的"}
    ext = normalize_doc_ext(display_name)
    if ext not in READABLE_DOC_EXTS:
        ext = normalize_doc_ext(fpath)
    if ext not in READABLE_DOC_EXTS:
        return {"ok": False, "kind": "file", "filename": display_name, "text": "", "image_paths": [], "note": "暂不支持该文件格式"}

    size_limit = MAX_PDF_BYTES if ext == ".pdf" else MAX_DOC_BYTES
    if size > size_limit:
        return {
            "ok": False, "kind": "file", "filename": display_name,
            "text": "", "image_paths": [],
            "note": f"文件过大（{size // (1024 * 1024)} MB，上限 {size_limit // (1024 * 1024)} MB）",
        }

    try:
        if ext == ".pdf":
            res = _extract_pdf(
                fpath,
                out_dir or os.path.dirname(fpath),
                max_chars=max_chars,
                max_text_pages=max_text_pages,
                max_scan_pages=max_scan_pages,
            )
        elif ext == ".docx":
            res = _extract_docx(fpath, max_chars=max_chars)
        elif ext == ".doc":
            res = _extract_legacy_doc(fpath, max_chars=max_chars)
        elif ext in (".xlsx", ".xlsm"):
            res = _extract_xlsx(fpath, max_chars=max_chars)
        elif ext in (".pptx", ".ppsx"):
            res = _extract_pptx(fpath, max_chars=max_chars)
        elif ext in (".odt", ".ods", ".odp"):
            res = _extract_odf(fpath, max_chars=max_chars)
        elif ext in HTML_DOC_EXTS:
            res = _extract_html(fpath, max_chars=max_chars)
        elif ext == ".rtf":
            res = _extract_rtf(fpath, max_chars=max_chars)
        elif ext in TABULAR_TEXT_EXTS:
            res = _extract_csv_tsv(fpath, ext, max_chars=max_chars)
        else:
            res = _extract_plain_text(fpath, max_chars=max_chars)
    except zipfile.BadZipFile:
        res = {"ok": False, "kind": "doc", "text": "", "note": "文档压缩结构损坏，无法读取"}
    except Exception as exc:
        res = {"ok": False, "kind": "doc", "text": "", "note": f"文档解析失败：{str(exc)[:120]}"}

    res.setdefault("image_paths", [])
    res.setdefault("image_type", "")
    res.setdefault("text", "")
    res.setdefault("note", "")
    res["filename"] = display_name
    return res


def format_doc_summary(res: dict, fallback: str = "") -> str:
    """将 analyze_document 结果拼装为喂给小鲸鱼的安全消息正文（不含任何本地磁盘路径）。"""
    if not isinstance(res, dict):
        return fallback or "[文件]"
    fname = str(res.get("filename") or "文档").strip()
    if not res.get("ok"):
        note = str(res.get("note") or "").strip()
        return f"[文档 {fname}（{note}）]" if note else (fallback or f"[文件] {fname}")

    text = str(res.get("text") or "").strip()
    imgs = res.get("image_paths") or []
    pages = int(res.get("page_count") or 0)
    total_chars = int(res.get("total_chars") or len(text))
    note = str(res.get("note") or "").strip()
    kind = str(res.get("kind") or "")
    scan_pages = res.get("scan_pages") or []

    meta = []
    if kind == "pdf" and pages > 0:
        meta.append(f"共 {pages} 页")
    elif kind == "ppt" and pages > 0:
        meta.append(f"共 {pages} 页")
    elif kind == "excel" and pages > 0:
        meta.append(f"共 {pages} 张表")

    if imgs:
        if res.get("is_scanned"):
            meta.append("扫描版，已渲染页图待识字")
        elif scan_pages:
            p_str = "、".join(f"第{p}" for p in scan_pages[:6])
            meta.append(f"{p_str}页为扫描/图页，已渲染页图待识字")
    if text:
        meta.append(f"提取 {total_chars} 字" if not res.get("truncated") else f"原文 {total_chars} 字，已截取前 {len(text)} 字")

    head = f"[文档 {fname}" + (f"（{'，'.join(meta)}）" if meta else "") + "]"
    if text:
        body = f"{head}\n{text}"
        if note and note not in body:
            body += f"\n（注：{note}）"
        return body
    if note:
        return f"{head}（{note}）"
    return head


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="微信文档附件本地解析")
    parser.add_argument("--pdf-json", help="仅解析 PDF 并输出 JSON")
    parser.add_argument("--doc-json", help="解析任意支持文档并输出 JSON")
    parser.add_argument("--out-dir", default="", help="渲染页图输出目录")
    parser.add_argument("--max-chars", type=int, default=DEFAULT_MAX_CHARS)
    parser.add_argument("--max-text-pages", type=int, default=DEFAULT_PDF_TEXT_PAGES)
    parser.add_argument("--max-scan-pages", type=int, default=DEFAULT_PDF_SCAN_PAGES)
    args = parser.parse_args(argv)

    if args.pdf_json:
        res = _extract_pdf_inproc(
            args.pdf_json,
            args.out_dir or os.path.dirname(args.pdf_json),
            max_chars=args.max_chars,
            max_text_pages=args.max_text_pages,
            max_scan_pages=args.max_scan_pages,
        )
        print(json.dumps(res, ensure_ascii=False))
        return 0
    if args.doc_json:
        res = analyze_document(
            args.doc_json,
            out_dir=args.out_dir or os.path.dirname(args.doc_json),
            max_chars=args.max_chars,
            max_text_pages=args.max_text_pages,
            max_scan_pages=args.max_scan_pages,
        )
        print(json.dumps(res, ensure_ascii=False))
        return 0
    parser.print_help()
    return 1


if __name__ == "__main__":  # pragma: no cover
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
