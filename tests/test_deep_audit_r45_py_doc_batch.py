# -*- coding: utf-8 -*-
"""Wave A1 深度审计回归测试：wx_doc R4-02~R4-06 + wx_batch R5-12/R5-13/R5-19。"""

import io
import json
import math
import os
import sys
import tempfile
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "bridge"))

import wx_doc  # noqa: E402
import wx_batch  # noqa: E402

try:
    from PIL import Image, ImageDraw
except Exception:
    Image = None
    ImageDraw = None


def _make_docx_from_body(path, body_xml):
    doc_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f"<w:body>{body_xml}</w:body></w:document>"
    )
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", "<Types/>")
        zf.writestr("word/document.xml", doc_xml.encode("utf-8"))


# ---------- R4-02: Zip 预算 / XML 实体拒绝 / 流式提取 ----------

def test_r402_zip_budget_and_xml_entity_rejected():
    with tempfile.TemporaryDirectory() as td:
        zp = os.path.join(td, "a.zip")
        with zipfile.ZipFile(zp, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("a.xml", b"123456")
            zf.writestr("b.xml", b"abcdef")
        with zipfile.ZipFile(zp, "r") as zf:
            budget = wx_doc._ZipBudget(total_limit=8, member_limit=8, max_entries=5000)
            assert wx_doc._safe_zip_read(zf, "a.xml", budget=budget) == b"123456"
            try:
                wx_doc._safe_zip_read(zf, "b.xml", budget=budget)
                raised = False
            except ValueError:
                raised = True
            assert raised is True

        class FakeZip:
            def namelist(self):
                return ["x"] * (wx_doc.MAX_ZIP_ENTRIES + 1)

        try:
            wx_doc._new_zip_budget().check_archive(FakeZip())
            raised = False
        except ValueError:
            raised = True
        assert raised is True

        # 单成员声明超过 8MB 上限直接拒绝
        class BigInfo:
            file_size = 9 * 1024 * 1024

        class FakeBigZip:
            def getinfo(self, _m):
                return BigInfo()

        try:
            wx_doc._safe_zip_read(FakeBigZip(), "big.xml")
            raised = False
        except ValueError:
            raised = True
        assert raised is True

        # DOCTYPE / ENTITY 大小写无关拒绝
        for payload in (
            b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><w:document/>',
            b'<?xml version="1.0"?><!entity x "y"><w:document/>',
        ):
            p_docx = os.path.join(td, "evil.docx")
            with zipfile.ZipFile(p_docx, "w", zipfile.ZIP_DEFLATED) as zf:
                zf.writestr("word/document.xml", payload)
            r = wx_doc.analyze_document(p_docx, out_dir=td)
            assert r["ok"] is False
            assert "DOCTYPE" in r["note"] or "ENTITY" in r["note"]


def test_r402_docx_nested_paragraph_table_and_budget():
    with tempfile.TemporaryDirectory() as td:
        p = os.path.join(td, "nested.docx")
        body_xml = (
            "<w:p><w:r><w:t>外层</w:t></w:r>"
            "<w:p><w:r><w:t>内层一次</w:t></w:r></w:p></w:p>"
            "<w:tbl><w:tr>"
            "<w:tc><w:p><w:r><w:t>项目</w:t></w:r></w:p></w:tc>"
            "<w:tc><w:p><w:r><w:t>金额</w:t></w:r></w:p></w:tc>"
            "</w:tr><w:tr>"
            "<w:tc><w:p><w:r><w:t>一期</w:t></w:r></w:p></w:tc>"
            "<w:tc><w:p><w:r><w:t>10万</w:t></w:r></w:p></w:tc>"
            "</w:tr></w:tbl>"
        )
        _make_docx_from_body(p, body_xml)
        r = wx_doc.analyze_document(p, out_dir=td)
        assert r["ok"] is True
        assert r["text"].count("内层一次") == 1
        assert "外层" in r["text"]
        assert "项目 | 金额" in r["text"]
        assert "一期 | 10万" in r["text"]

        # 大量段落时预算早停，不把全文都物化
        many = "".join(
            f"<w:p><w:r><w:t>段{i:03d} " + ("x" * 80) + "</w:t></w:r></w:p>"
            for i in range(200)
        )
        p2 = os.path.join(td, "many.docx")
        _make_docx_from_body(p2, many)
        r2 = wx_doc.analyze_document(p2, out_dir=td, max_chars=100)
        assert r2["ok"] is True and r2["truncated"] is True
        assert len(r2["text"]) <= 100
        assert r2["total_chars"] < 3000


def test_r402_pptx_odf_nested_paragraph_once():
    with tempfile.TemporaryDirectory() as td:
        p_ppt = os.path.join(td, "nested.pptx")
        sxml = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
            'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
            "<p:cSld><p:spTree><p:sp><p:txBody>"
            "<a:p><a:r><a:t>外层文本</a:t></a:r>"
            "<a:p><a:r><a:t>嵌套文本一次</a:t></a:r></a:p></a:p>"
            "</p:txBody></p:sp></p:spTree></p:cSld></p:sld>"
        )
        with zipfile.ZipFile(p_ppt, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("ppt/slides/slide1.xml", sxml.encode("utf-8"))
        r_ppt = wx_doc.analyze_document(p_ppt, out_dir=td)
        assert r_ppt["ok"] is True and r_ppt["page_count"] == 1
        assert r_ppt["text"].count("嵌套文本一次") == 1
        assert "外层文本" in r_ppt["text"]

        p_odf = os.path.join(td, "nested.odt")
        content = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
            'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">'
            "<office:body><office:text>"
            "<text:p>段落外层<text:p>嵌套段落一次</text:p></text:p>"
            "<text:h>标题一层</text:h>"
            "</office:text></office:body></office:document-content>"
        )
        with zipfile.ZipFile(p_odf, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("content.xml", content.encode("utf-8"))
        r_odf = wx_doc.analyze_document(p_odf, out_dir=td)
        assert r_odf["ok"] is True
        assert r_odf["text"].count("嵌套段落一次") == 1
        assert "标题一层" in r_odf["text"]


# ---------- R4-03: HTML 单遍状态机 ----------

def test_r403_html_parser_strips_script_entities_and_budget():
    with tempfile.TemporaryDirectory() as td:
        p = os.path.join(td, "a.html")
        with open(p, "w", encoding="utf-8") as f:
            f.write(
                "<html><head><style>.bad{color:red}</style>"
                "<script>var bad = 1;</script></head>"
                "<body><div>Hello &amp; 世界</div>"
                "<noscript>NOSCRIPT_CONTENT</noscript>"
                "<p>第二段</p></body></html>"
            )
        r = wx_doc.analyze_document(p, out_dir=td)
        assert r["ok"] is True
        assert "Hello & 世界" in r["text"]
        assert "第二段" in r["text"]
        assert "var bad" not in r["text"]
        assert ".bad" not in r["text"]
        assert "NOSCRIPT_CONTENT" not in r["text"]

        # 预算早停
        p2 = os.path.join(td, "long.html")
        with open(p2, "w", encoding="utf-8") as f:
            f.write("<p>" + ("字" * 5000) + "</p>")
        r2 = wx_doc.analyze_document(p2, out_dir=td, max_chars=80)
        assert r2["ok"] is True and r2["truncated"] is True
        assert len(r2["text"]) <= 80

        # 读取上限 2MB：超过上限的内容不参与提取
        p3 = os.path.join(td, "cap.html")
        with open(p3, "wb") as f:
            f.write(b"a" * (2 * 1024 * 1024) + b"TAILMARK")
        r3 = wx_doc.analyze_document(p3, out_dir=td, max_chars=3_000_000)
        assert r3["ok"] is True
        assert "TAILMARK" not in r3["text"]


# ---------- R4-04/R4-05: PDF 像素封顶 / 魔数 / 早停 / 钳制 / 临时目录 ----------

def test_r404_render_scale_strict_pixel_and_side_caps():
    if Image is None:
        print("SKIP test_r404_render_scale_strict_pixel_and_side_caps (no PIL)")
        return
    old_import = wx_doc._import_pymupdf
    scales = []

    class FakeMatrix:
        def __init__(self, x, y):
            self.x = x
            self.y = y

    class FakePix:
        width = 1
        height = 1
        samples = b"\x00\x00\x00"

    class FakePage:
        def __init__(self, w, h):
            self.rect = type("R", (), {"width": w, "height": h})()
            self._h = h

        def get_pixmap(self, matrix, alpha=False):
            scales.append((matrix.x, self.rect.width, self.rect.height))
            return FakePix()

    class FakeDoc:
        def __init__(self, pages):
            self.pages = pages

        def __getitem__(self, i):
            return self.pages[i]

    class FakePyMuPDF:
        Matrix = FakeMatrix

    try:
        wx_doc._import_pymupdf = lambda: FakePyMuPDF
        with tempfile.TemporaryDirectory() as td:
            # 超大方页：旧 max(0.35, ...) 下限会击穿 4.2M 像素封顶
            doc = FakeDoc([FakePage(10000.0, 10000.0)])
            paths = wx_doc._render_pdf_scan_sheets(doc, [0], td, "huge")
            assert len(paths) == 1 and os.path.isfile(paths[0])
            scale, pw, ph = scales[-1]
            assert scale > 0
            assert (pw * scale) * (ph * scale) <= 4_200_000.0
            assert max(pw, ph) * scale <= 4096.0

            # 超宽页：单边 <= 4096px
            doc2 = FakeDoc([FakePage(50000.0, 100.0)])
            paths2 = wx_doc._render_pdf_scan_sheets(doc2, [0], td, "wide")
            assert len(paths2) == 1
            scale2, pw2, ph2 = scales[-1]
            assert scale2 > 0
            assert max(pw2, ph2) * scale2 <= 4096.0
            assert (pw2 * scale2) * (ph2 * scale2) <= 4_200_000.0
    finally:
        wx_doc._import_pymupdf = old_import


def test_r404_pdf_magic_and_local_ext_quota_guard():
    with tempfile.TemporaryDirectory() as td:
        fake_pdf = os.path.join(td, "fake.pdf")
        with open(fake_pdf, "wb") as f:
            f.write(b"not a pdf at all")
        r = wx_doc._extract_pdf_inproc(fake_pdf, td)
        assert r["ok"] is False and "%PDF-" in r["note"]
        r2 = wx_doc.analyze_document(fake_pdf, out_dir=td)
        assert r2["ok"] is False

        # 本地真实扩展名 .txt，即使外部 filename 伪装成 .pdf 也不走 200MB PDF 额度
        txt = os.path.join(td, "note.txt")
        with open(txt, "w", encoding="utf-8") as f:
            f.write("普通文本内容")
        r3 = wx_doc.analyze_document(txt, out_dir=td, filename="伪装.pdf")
        assert r3["ok"] is True and r3["kind"] == "text"
        assert "普通文本内容" in r3["text"]

        # 无扩展名本地文件 + 外部 .pdf 但无魔数 → 拒绝，不打开非 PDF
        bare = os.path.join(td, "cached_blob")
        with open(bare, "wb") as f:
            f.write(b"PK\x03\x04not really")
        r4 = wx_doc.analyze_document(bare, out_dir=td, filename="外部.pdf")
        assert r4["ok"] is False and "%PDF-" in r4["note"]

        # CLI --pdf-json 文件不存在时安全返回 JSON 错误
        out = io.StringIO()
        old_stdout = sys.stdout
        try:
            sys.stdout = out
            code = wx_doc.main(["--pdf-json", os.path.join(td, "missing.pdf")])
        finally:
            sys.stdout = old_stdout
        assert code == 0
        data = json.loads(out.getvalue().strip())
        assert data["ok"] is False and "不在本地" in data["note"]


def test_r404_pdf_param_clamp_and_text_early_stop():
    assert wx_doc._clamp_pdf_params(0, -3, 999) == (1, 1, wx_doc.MAX_PDF_SCAN_PAGES_LIMIT)
    assert wx_doc._clamp_pdf_params(float("nan"), "bad", 2) == (
        wx_doc.DEFAULT_MAX_CHARS, wx_doc.DEFAULT_PDF_TEXT_PAGES, 2)
    assert wx_doc._clamp_pdf_params(10 ** 9, 10 ** 9, 10 ** 9) == (
        wx_doc.MAX_CHARS_LIMIT, wx_doc.MAX_PDF_TEXT_PAGES_LIMIT,
        wx_doc.MAX_PDF_SCAN_PAGES_LIMIT)

    with tempfile.TemporaryDirectory() as td:
        p = os.path.join(td, "fake_magic.pdf")
        with open(p, "wb") as f:
            f.write(b"%PDF-1.4\n")

        text_calls = []
        opened = []

        class FakePage:
            def __init__(self, i):
                self.i = i

            def get_text(self, mode):
                text_calls.append(self.i)
                return "word " * 100

            def get_images(self):
                return []

            def get_drawings(self):
                return []

        class FakeDoc:
            needs_pass = False

            def __len__(self):
                return 10

            def __getitem__(self, i):
                return FakePage(i)

            def close(self):
                opened.append("closed")

        class FakeOpen:
            @staticmethod
            def open(path, filetype=None):
                opened.append(filetype)
                return FakeDoc()

        old_import = wx_doc._import_pymupdf
        try:
            wx_doc._import_pymupdf = lambda: FakeOpen
            r = wx_doc._extract_pdf_inproc(
                p, td, max_chars=50, max_text_pages=10, max_scan_pages=2)
            assert r["ok"] is True and r["truncated"] is True
            # 打开时锁定 filetype="pdf"
            assert opened[0] == "pdf"
            # 累计超预算后不再继续全文 get_text
            assert text_calls == [0]
            assert opened[-1] == "closed"
        finally:
            wx_doc._import_pymupdf = old_import


def test_r405_empty_out_dir_uses_temp_subdir():
    pymupdf = wx_doc._import_pymupdf()
    if pymupdf is None or Image is None:
        print("SKIP test_r405_empty_out_dir_uses_temp_subdir (no pymupdf/PIL)")
        return
    with tempfile.TemporaryDirectory() as td:
        img = Image.new("RGB", (300, 400), (255, 255, 255))
        d = ImageDraw.Draw(img)
        d.rectangle([20, 20, 280, 100], fill=(20, 80, 160))
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        pdf_path = os.path.join(td, "scan.pdf")
        doc = pymupdf.open()
        page = doc.new_page(width=595, height=842)
        page.insert_image(page.rect, stream=buf.getvalue())
        doc.save(pdf_path)
        doc.close()
        r = wx_doc.analyze_document(pdf_path, out_dir="")
        assert r["ok"] is True and r["image_paths"]
        out_path = r["image_paths"][0]
        assert os.path.isfile(out_path)
        assert os.path.dirname(os.path.abspath(out_path)) != os.path.abspath(td)
        try:
            os.unlink(out_path)
            os.rmdir(os.path.dirname(out_path))
        except OSError:
            pass


# ---------- R4-06: RTF 控制组跳过 / CSV 容错 ----------

def test_r406_rtf_skips_nested_groups_and_keeps_unicode():
    with tempfile.TemporaryDirectory() as td:
        p = os.path.join(td, "a.rtf")
        raw = (
            r"{\rtf1\ansi"
            r"{\fonttbl{\f0\fnil Times New Roman;}}"
            r"{\stylesheet{\s0 Normal Style;}}"
            r"{\*\generator Msftedit;}"
            r"Hello\par World"
            r"{\pict\pngblip 89504e470d0a1a0a}"
            r"{\object\objemb JUNK_OBJECT}"
            r"{\pict{\*\picprop nested hidden}}"
            r" OK \u55296? \u-10179? \'c4\'e3"
            r"}"
        )
        with open(p, "wb") as f:
            f.write(raw.encode("ascii", errors="ignore"))
        r = wx_doc.analyze_document(p, out_dir=td)
        assert r["ok"] is True
        text = r["text"]
        assert "Hello" in text and "World" in text and "OK" in text
        assert "Times New Roman" not in text
        assert "Normal Style" not in text
        assert "Msftedit" not in text
        assert "89504e47" not in text
        assert "JUNK_OBJECT" not in text
        assert "nested hidden" not in text
        assert "你" in text
        text.encode("utf-8")


def test_r406_csv_null_bytes_and_error_fallback():
    with tempfile.TemporaryDirectory() as td:
        p_null = os.path.join(td, "null.csv")
        with open(p_null, "wb") as f:
            f.write(b"a\x00,b\n1\x00,2\n")
        r = wx_doc.analyze_document(p_null, out_dir=td)
        assert r["ok"] is True and "\x00" not in r["text"]
        assert "a | b" in r["text"]

        # 超长字段触发 csv.Error 降级逐行截断
        p_huge = os.path.join(td, "huge.csv")
        with open(p_huge, "w", encoding="utf-8") as f:
            f.write('a,b\n"' + ("x" * 140000) + '",2\n')
        r2 = wx_doc.analyze_document(p_huge, out_dir=td)
        assert r2["ok"] is True
        assert len(r2["text"]) <= 3200
        assert "a | b" in r2["text"]

        # 坏引号格式 strict csv 抛错后降级逐行
        p_bad = os.path.join(td, "bad.csv")
        with open(p_bad, "w", encoding="utf-8") as f:
            f.write('a,b\n"unclosed,1\n')
        r3 = wx_doc.analyze_document(p_bad, out_dir=td)
        assert r3["ok"] is True
        assert "a | b" in r3["text"]


# ---------- R5-12: recent_stats ----------

def test_r512_recent_stats_skip_empty_sid_and_allow_fourth_interjection():
    now = 10000.0
    rows = [
        {"t": now, "sid": ""}, {"t": now, "sid": ""},
        {"t": now, "sid": "a"}, {"t": now, "sid": "a"},
        {"t": now, "sid": "b"}, {"t": now, "sid": "b"},
        {"t": now, "sid": "c"}, {"t": now, "sid": "c"},
        {"t": now, "sid": "d"},
    ]
    st = wx_batch.recent_stats(rows, now)
    assert st["count"] == 9
    assert st["senders"] == 4
    assert st["high"] is True and st["flood"] is True

    # 只有 2 人达标 + 空 sid 刷屏：不误判为 3 人对线
    rows2 = [
        {"t": now, "sid": "a"}, {"t": now, "sid": "a"},
        {"t": now, "sid": "b"}, {"t": now, "sid": "b"},
        {"t": now, "sid": ""}, {"t": now, "sid": ""},
        {"t": now, "sid": ""}, {"t": now, "sid": ""},
    ]
    st2 = wx_batch.recent_stats(rows2, now)
    assert st2["count"] == 8 and st2["senders"] == 2
    assert st2["high"] is False and st2["flood"] is True


# ---------- R5-13: _数/_整 与 batch_pacing ----------

def test_r513_number_helpers_and_dirty_pacing_inputs():
    assert wx_batch._数(float("nan"), 5.0) == 5.0
    assert wx_batch._数(float("inf"), 5.0) == 5.0
    assert wx_batch._数("bad", 7.0) == 7.0
    assert wx_batch._数("3.5", 0.0) == 3.5
    assert wx_batch._整("bad", 4) == 4
    assert wx_batch._整(float("nan"), 4) == 4
    assert wx_batch._整(3.9, 0) == 3

    rows = [None, "x", 1, {"t": float("nan"), "sid": None, "at": False}]
    p = wx_batch.batch_pacing(
        rows, float("nan"), 30, 7, 90,
        idle=float("nan"), last_spoke_at=float("inf"),
        backoff_streak="bad", consecutive_replies=float("nan"))
    assert isinstance(p, dict)
    for k in ("min", "silence", "max"):
        assert math.isfinite(p[k]) and p[k] >= 0

    p_all_bad = wx_batch.batch_pacing(
        None, None, float("nan"), "bad", float("inf"), recent=123)
    assert p_all_bad["min"] >= 0 and p_all_bad["silence"] >= 0 and p_all_bad["max"] >= 0


def test_r513_pacing_jitter_cap_interval_and_tier_guards():
    T0 = 1795930000.0

    def rows(n, t=T0):
        return [{"t": t, "谁": "某人", "文": "话", "at": False, "sid": "wxid_a"}
                for _ in range(n)]

    # 用户 base_min > 90 秒时不被 90 秒硬顶截断
    p = wx_batch.batch_pacing(rows(3), T0, 120.0, 7.0, 300.0, idle=100, jitter=0.25)
    assert p["min"] >= 120.0 and p["min"] == 120.0
    p_back = wx_batch.batch_pacing(
        rows(3), T0, 120.0, 7.0, 300.0, idle=100, backoff_streak=2)
    assert p_back["min"] >= 120.0

    # 区间倒挂统一钳制：min <= max、silence <= max
    p_small_max = wx_batch.batch_pacing(
        rows(3), T0, 30.0, 7.0, 10.0, idle=100)
    assert p_small_max["min"] <= p_small_max["max"]
    assert p_small_max["silence"] <= p_small_max["max"]
    p_zero_max = wx_batch.batch_pacing(
        rows(3), T0, 30.0, 7.0, 0.0, idle=100)
    assert p_zero_max["max"] == 0.0 and p_zero_max["silence"] == 0.0
    p_neg = wx_batch.batch_pacing(
        rows(3), T0, -5.0, -5.0, -5.0, idle=100)
    assert p_neg["min"] == 0.0 and p_neg["max"] == 0.0 and p_neg["silence"] == 0.0

    # rows 无真实 t > 0 时不得进入 TIER_HOT
    now = T0 + 100
    no_ts = [{"t": 0, "sid": "a"}, {"t": 0, "sid": "a"}, {"t": 0, "sid": "a"}]
    p_hot_guard = wx_batch.batch_pacing(
        no_ts, now, 30.0, 7.0, 90.0, idle=40, last_spoke_at=now - 10)
    assert p_hot_guard["tier"] != wx_batch.TIER_HOT

    # TIER_SLOW 要求 1 <= len(rows) <= 2，空批不得落入慢聊
    p_empty = wx_batch.batch_pacing(
        [], now, 30.0, 7.0, 90.0, idle=100)
    assert p_empty["tier"] != wx_batch.TIER_SLOW


# ---------- R5-19: parse_room_ext / resolve_takeover / pingpong / 群名片表 ----------

def _pb_varint(n):
    out = b""
    while True:
        x = n & 0x7F
        n >>= 7
        out += bytes([x | (0x80 if n else 0)])
        if not n:
            return out


def _pb_entry(wxid, name):
    wx = wxid.encode()
    nm = name.encode()
    inner = b"\x0a" + _pb_varint(len(wx)) + wx
    if nm:
        inner += b"\x12" + _pb_varint(len(nm)) + nm
    inner += b"\x18\x01"
    return b"\x0a" + _pb_varint(len(inner)) + inner


def test_r519_parse_room_ext_dirty_and_truncated_safe():
    good = _pb_entry("wxid_a", "群名片乙") + _pb_entry("wxid_b", "")
    assert wx_batch.parse_room_ext(good) == [("wxid_a", "群名片乙"), ("wxid_b", "")]
    assert wx_batch.parse_room_ext(memoryview(good)) == [("wxid_a", "群名片乙"), ("wxid_b", "")]
    for bad in (None, "abc", 123, ["x"], {"a": 1}, b"", b"\x0a"):
        assert wx_batch.parse_room_ext(bad) == []
    # 超过 10 字节的 varint 不得死循环/越界
    assert wx_batch.parse_room_ext(b"\x0a" + b"\x80" * 12 + b"\x01") == []
    # 外层长度超出剩余数据
    assert wx_batch.parse_room_ext(b"\x0a\x7fabc") == []
    # 内层长度超出 chunk
    assert wx_batch.parse_room_ext(b"\x0a\x02\x0a\x7f") == []
    # 未知 wire type 后仍能正确解析后续字段
    inner = b"\x50\x2a" + b"\x0a\x07wxid_u1" + b"\x12\x09" + "群名片".encode()
    assert wx_batch.parse_room_ext(b"\x0a" + bytes([len(inner)]) + inner) == [
        ("wxid_u1", "群名片")]


def test_r519_resolve_takeover_timestamps_stale_cleanup_and_cap():
    now = 2000.0
    table = {"wxid_old": {"群名片": "群名片X", "昵称": "旧", "见过": now}}
    pairs = [("wxid_new", "群名片X")]
    t1, p1 = wx_batch.resolve_takeover(table, pairs, {}, now)
    assert t1["wxid_old"]["群名片"] == "群名片X"
    assert p1["群名片X"]["次数"] == 1
    assert p1["群名片X"]["时间"] == now

    # 超过 TTL (1800s) 的待定项作废：第二次出现重新从 1 次数计数，不误清旧归属
    t2, p2 = wx_batch.resolve_takeover(table, pairs, p1, now + 2000.0)
    assert t2["wxid_old"]["群名片"] == "群名片X"
    assert p2["群名片X"]["次数"] == 1
    assert p2["群名片X"]["时间"] == now + 2000.0

    # TTL 内第二次确认成功清旧归属
    t3, p3 = wx_batch.resolve_takeover(table, pairs, p1, now + 60.0)
    assert t3["wxid_old"]["群名片"] == ""
    assert "群名片X" not in p3

    # 不再出现在本次快照里的待定项被清理
    _, p4 = wx_batch.resolve_takeover(
        {}, [], {"旧待定": {"wxid": "w", "次数": 1, "时间": now}}, now)
    assert p4 == {}

    # 待定项条数上限
    entries = {
        "old%d" % i: {"群名片": "g%d" % i, "昵称": "x", "见过": now}
        for i in range(wx_batch.TAKEOVER_PENDING_MAX + 80)
    }
    many_pairs = [
        ("new%d" % i, "g%d" % i)
        for i in range(wx_batch.TAKEOVER_PENDING_MAX + 80)
    ]
    _, p5 = wx_batch.resolve_takeover(entries, many_pairs, {}, now)
    assert len(p5) <= wx_batch.TAKEOVER_PENDING_MAX


def test_r519_pingpong_and_room_table_dirty_inputs_degrade():
    # check_pingpong_gate：脏 state / now / rows / 参数都不崩
    res = wx_batch.check_pingpong_gate(
        {"ai_streak": "bad", "last_reply_at": float("nan"),
         "muted_until": float("inf"), "mute_kind": None},
        [None, "x", 1, {"sid": None, "at": False}],
        None, ai_accounts=["wxid_ai"], is_master_fn=None,
        ai_limit="bad", cool_sec=float("nan"))
    assert isinstance(res, tuple) and len(res) == 5
    res2 = wx_batch.check_pingpong_gate(
        "not-a-dict", 123, "bad", ai_accounts="wxid_ai",
        ai_limit=2, cool_sec=float("inf"))
    assert isinstance(res2, tuple) and len(res2) == 5
    res3 = wx_batch.record_pingpong_reply(
        {"ai_streak": "bad", "last_reply_at": float("nan")},
        {"only_ai": True}, float("nan"), ai_limit="bad", cool_sec=float("nan"))
    assert isinstance(res3, dict)

    # merge_room_names：脏 entries / pairs / personal / now
    merged = wx_batch.merge_room_names(
        ["bad"],
        [None, ("wxid_a", "群名片乙"), ("wxid_b",)],
        {"wxid_a": "昵称A"}, float("nan"))
    assert merged["wxid_a"]["群名片"] == "群名片乙"
    assert merged["wxid_a"]["昵称"] == "昵称A"
    assert merged["wxid_a"]["见过"] == 0.0
    merged2 = wx_batch.merge_room_names(
        {"wxid_x": None, "wxid_y": "bad", "wxid_z": {"群名片": "旧名"}},
        [], None, 10)
    assert set(merged2) == {"wxid_z"}

    # prune_room_names：脏 entries / 见过 / now / ttl
    assert wx_batch.prune_room_names("bad", 100) == {}
    assert wx_batch.prune_room_names(None, float("nan")) == {}
    kept = wx_batch.prune_room_names(
        {"a": {"见过": float("nan")}, "b": None, "c": {"见过": "bad"},
         "d": {"见过": 10}},
        100, ttl_sec=50)
    assert kept == {}
    kept2 = wx_batch.prune_room_names(
        {"a": {"见过": 10}}, 100, ttl_sec="bad")
    assert set(kept2) == {"a"}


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
