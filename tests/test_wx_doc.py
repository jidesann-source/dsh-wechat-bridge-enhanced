# -*- coding: utf-8 -*-
"""wx_doc.py 单元测试：Word / Excel / PPT / 纯文本 / 文本型 PDF / 扫描版 PDF / 混合 PDF / 跨解释器调度。"""

import io
import json
import os
import subprocess
import sys
import tempfile
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "bridge"))

import wx_doc  # noqa: E402

try:
    from PIL import Image, ImageDraw
except Exception:
    Image = None
    ImageDraw = None


def _make_docx(path, paragraphs, table_rows=None):
    body_xml = "".join(
        f"<w:p><w:r><w:t>{p}</w:t></w:r></w:p>" for p in paragraphs
    )
    if table_rows:
        trs = []
        for row in table_rows:
            tcs = "".join(
                f"<w:tc><w:p><w:r><w:t>{cell}</w:t></w:r></w:p></w:tc>"
                for cell in row
            )
            trs.append(f"<w:tr>{tcs}</w:tr>")
        body_xml += f"<w:tbl>{''.join(trs)}</w:tbl>"
    doc_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f"<w:body>{body_xml}</w:body></w:document>"
    )
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", "<Types/>")
        zf.writestr("word/document.xml", doc_xml.encode("utf-8"))


def _make_xlsx(path):
    shared_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        "<si><t>姓名</t></si><si><t>部门</t></si><si><t>张三</t></si><si><t>研发部</t></si>"
        "</sst>"
    )
    wb_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        '<sheets><sheet name="花名册" sheetId="1" r:id="rId1"/></sheets>'
        "</workbook>"
    )
    rels_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>'
        "</Relationships>"
    )
    sheet_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        "<sheetData>"
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>分数</t></is></c></row>'
        '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c><c r="C2"><v>98.5</v></c></row>'
        "</sheetData></worksheet>"
    )
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("xl/sharedStrings.xml", shared_xml.encode("utf-8"))
        zf.writestr("xl/workbook.xml", wb_xml.encode("utf-8"))
        zf.writestr("xl/_rels/workbook.xml.rels", rels_xml.encode("utf-8"))
        zf.writestr("xl/worksheets/sheet1.xml", sheet_xml.encode("utf-8"))


def _make_pptx(path, slide_count=10):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
        for i in range(1, slide_count + 1):
            sxml = (
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
                'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
                f"<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>幻灯片第{i}页核心内容</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>"
                "</p:sld>"
            )
            zf.writestr(f"ppt/slides/slide{i}.xml", sxml.encode("utf-8"))
        nxml = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
            'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
            "<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>第一页演讲备注</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>"
            "</p:notes>"
        )
        zf.writestr("ppt/notesSlides/notesSlide1.xml", nxml.encode("utf-8"))


def _make_scan_image_bytes(color=(30, 80, 180)):
    assert Image is not None
    im = Image.new("RGB", (600, 800), (255, 255, 255))
    d = ImageDraw.Draw(im)
    d.rectangle([40, 40, 560, 140], fill=color)
    d.rectangle([40, 180, 560, 740], outline=(60, 60, 60), width=4)
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def test_is_readable_doc_card():
    for fname in ("合同.docx", "论文.PDF", "预算.xlsx", "汇报.pptx", "说明.txt", "notes.md", "data.csv", "page.html", "old.doc"):
        assert wx_doc.is_readable_doc_card({"kind": "file", "title": fname}) is True, fname
    assert wx_doc.is_readable_doc_card({"kind": "file", "title": "无后缀附件", "file_ext": "pdf"}) is True
    assert wx_doc.is_readable_doc_card({"kind": "file", "title": "video.mp4"}) is False
    assert wx_doc.is_readable_doc_card({"kind": "file", "title": "archive.zip"}) is False
    assert wx_doc.is_readable_doc_card({"kind": "link", "title": "合同.docx"}) is False


def test_extract_docx_xlsx_pptx_text_csv_html():
    with tempfile.TemporaryDirectory() as td:
        p_docx = os.path.join(td, "合作协议.docx")
        _make_docx(
            p_docx,
            ["第一条 合作目标", "双方共同推进项目上线。"],
            table_rows=[["项目", "金额"], ["一期开发", "10万元"]],
        )
        r_docx = wx_doc.analyze_document(p_docx, out_dir=td)
        assert r_docx["ok"] is True and r_docx["kind"] == "word"
        assert "第一条 合作目标" in r_docx["text"]
        assert "项目 | 金额" in r_docx["text"]
        assert "一期开发 | 10万元" in r_docx["text"]
        assert r_docx["image_paths"] == []
        summary = wx_doc.format_doc_summary(r_docx)
        assert summary.startswith("[文档 合作协议.docx")
        assert td not in summary

        p_xlsx = os.path.join(td, "名单.xlsx")
        _make_xlsx(p_xlsx)
        r_xlsx = wx_doc.analyze_document(p_xlsx, out_dir=td)
        assert r_xlsx["ok"] is True and r_xlsx["kind"] == "excel"
        assert "[工作表: 花名册]" in r_xlsx["text"]
        assert "张三 | 研发部 | 98.5" in r_xlsx["text"]

        p_pptx = os.path.join(td, "路演.pptx")
        _make_pptx(p_pptx, slide_count=10)
        r_pptx = wx_doc.analyze_document(p_pptx, out_dir=td)
        assert r_pptx["ok"] is True and r_pptx["kind"] == "ppt"
        assert r_pptx["page_count"] == 10
        assert r_pptx["text"].index("[第 2 页]") < r_pptx["text"].index("[第 10 页]")
        assert "备注：第一页演讲备注" in r_pptx["text"]

        p_gbk = os.path.join(td, "日志.txt")
        with open(p_gbk, "wb") as f:
            f.write("服务器启动成功\n耗时 120ms".encode("gb18030"))
        r_gbk = wx_doc.analyze_document(p_gbk, out_dir=td)
        assert r_gbk["ok"] is True and "服务器启动成功" in r_gbk["text"]

        p_csv = os.path.join(td, "账单.csv")
        with open(p_csv, "w", encoding="utf-8") as f:
            f.write("日期,项目,金额\n2026-12-08,餐饮,68\n")
        r_csv = wx_doc.analyze_document(p_csv, out_dir=td)
        assert r_csv["ok"] is True and "2026-12-08 | 餐饮 | 68" in r_csv["text"]

        p_html = os.path.join(td, "简报.html")
        with open(p_html, "w", encoding="utf-8") as f:
            f.write("<html><script>bad()</script><body><h1>周报</h1><p>进度正常</p></body></html>")
        r_html = wx_doc.analyze_document(p_html, out_dir=td)
        assert r_html["ok"] is True and "周报" in r_html["text"] and "bad()" not in r_html["text"]


def test_legacy_doc_fallback():
    with tempfile.TemporaryDirectory() as td:
        p_bad = os.path.join(td, "old.doc")
        with open(p_bad, "wb") as f:
            f.write(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 512)
        r_bad = wx_doc.analyze_document(p_bad, out_dir=td)
        assert r_bad["ok"] is False
        assert "另存为 .docx 或 .pdf" in r_bad["note"]

        # 伪装成 .doc 的 RTF 自动识别
        p_rtf = os.path.join(td, "fake.doc")
        with open(p_rtf, "w", encoding="ascii") as f:
            f.write(r"{\rtf1\ansi Notice: Meeting at 3pm\par Confirmed}")
        r_rtf = wx_doc.analyze_document(p_rtf, out_dir=td)
        assert r_rtf["ok"] is True and "Meeting at 3pm" in r_rtf["text"]


def test_pdf_text_scan_mixed_encrypted_and_cli():
    pymupdf = wx_doc._import_pymupdf()
    has_pdf_py = bool(pymupdf or wx_doc._resolve_pdf_python())
    if not has_pdf_py:
        print("SKIP test_pdf_text_scan_mixed_encrypted_and_cli (no pymupdf in environment)")
        return

    with tempfile.TemporaryDirectory() as td:
        docs_out = os.path.join(td, "docs_out")
        os.makedirs(docs_out, exist_ok=True)
        p_text = os.path.join(td, "text_only.pdf")
        p_scan1 = os.path.join(td, "scan_1p.pdf")
        p_scan5 = os.path.join(td, "scan_5p.pdf")
        p_mixed = os.path.join(td, "mixed.pdf")
        p_enc = os.path.join(td, "secret.pdf")

        # 用带 pymupdf 的 python（或进程内）生成真实 PDF 夹具
        gen_code = """
import sys, pymupdf
p_text, p_scan1, p_scan5, p_mixed, p_enc, img_path = sys.argv[1:7]

doc1 = pymupdf.open()
pg = doc1.new_page()
pg.insert_text((72, 72), "Quarterly Engineering Report\\n" + "System latency dropped by 42 percent across all nodes. " * 6)
doc1.save(p_text)
doc1.close()

img_bytes = open(img_path, "rb").read()
doc2 = pymupdf.open()
p2 = doc2.new_page(width=595, height=842)
p2.insert_image(p2.rect, stream=img_bytes)
doc2.save(p_scan1)
doc2.close()

doc3 = pymupdf.open()
for _ in range(5):
    px = doc3.new_page(width=595, height=842)
    px.insert_image(px.rect, stream=img_bytes)
doc3.save(p_scan5)
doc3.close()

doc4 = pymupdf.open()
m0 = doc4.new_page(width=595, height=842)
m0.insert_image(m0.rect, stream=img_bytes)
m1 = doc4.new_page(width=595, height=842)
m1.insert_text((72, 72), "Appendix page two summary note.")
doc4.save(p_mixed)
doc4.close()

doc5 = pymupdf.open()
doc5.new_page().insert_text((72, 72), "Top Secret")
doc5.save(p_enc, encryption=pymupdf.PDF_ENCRYPT_AES_256, owner_pw="owner", user_pw="123456")
doc5.close()
"""
        img_path = os.path.join(td, "scan_page.png")
        with open(img_path, "wb") as f:
            f.write(_make_scan_image_bytes())

        py_exe = sys.executable if pymupdf else wx_doc._resolve_pdf_python()
        subprocess.run([py_exe, "-c", gen_code, p_text, p_scan1, p_scan5, p_mixed, p_enc, img_path], check=True)

        # 1. 纯文本 PDF：不渲染图，零看图消耗
        r_text = wx_doc.analyze_document(p_text, out_dir=docs_out)
        assert r_text["ok"] is True and r_text["kind"] == "pdf"
        assert "Quarterly Engineering Report" in r_text["text"]
        assert r_text["is_scanned"] is False
        assert r_text["image_paths"] == []

        # 2. 单页扫描 PDF：渲染 1 张高清图
        r_scan1 = wx_doc.analyze_document(p_scan1, out_dir=docs_out)
        assert r_scan1["ok"] is True and r_scan1["is_scanned"] is True
        assert len(r_scan1["image_paths"]) == 1
        assert os.path.isfile(r_scan1["image_paths"][0])
        assert r_scan1["image_type"] == "文档扫描页"
        assert "扫描版" in wx_doc.format_doc_summary(r_scan1)

        # 3. 5 页扫描 PDF：按每 4 页 1 张拆为 2 张拼图，宽高均 <= 2048px
        r_scan5 = wx_doc.analyze_document(p_scan5, out_dir=docs_out)
        assert r_scan5["ok"] is True and r_scan5["is_scanned"] is True
        assert len(r_scan5["image_paths"]) == 2
        for sp in r_scan5["image_paths"]:
            assert os.path.isfile(sp)
            if Image is not None:
                with Image.open(sp) as im:
                    assert max(im.size) <= 2048

        # 4. 混合型 PDF：第 1 页扫描图 + 第 2 页文本
        r_mix = wx_doc.analyze_document(p_mixed, out_dir=docs_out)
        assert r_mix["ok"] is True and r_mix["is_scanned"] is False
        assert "Appendix page two summary note" in r_mix["text"]
        assert r_mix["scan_pages"] == [1]
        assert len(r_mix["image_paths"]) == 1

        # 5. 加密 PDF：优雅提示
        r_enc = wx_doc.analyze_document(p_enc, out_dir=docs_out)
        assert r_enc["ok"] is False and "加密 PDF" in r_enc["note"]
        assert "需要密码" in wx_doc.format_doc_summary(r_enc)

        # 6. 大 PDF 上限应 >= 200MB（如 56MB 扫描手册可正常放行）
        assert wx_doc.MAX_PDF_BYTES >= 200 * 1024 * 1024

        # 7. 同名不同内容的扫描 PDF 渲染文件名必须带内容哈希前缀防互相覆盖
        p_dup1 = os.path.join(td, "same_a", "same.pdf")
        p_dup2 = os.path.join(td, "same_b", "same.pdf")
        os.makedirs(os.path.dirname(p_dup1), exist_ok=True)
        os.makedirs(os.path.dirname(p_dup2), exist_ok=True)
        dup_code = """
import sys, fitz
for out_p, txt in [(sys.argv[1], ""), (sys.argv[2], "")]:
    d = fitz.open()
    pg = d.new_page()
    pg.insert_image(pg.rect, filename=sys.argv[3])
    if out_p == sys.argv[2]:
        pg.insert_image(fitz.Rect(20, 20, 120, 120), filename=sys.argv[3])
    d.save(out_p); d.close()
"""
        subprocess.run([py_exe, "-c", dup_code, p_dup1, p_dup2, img_path], check=True)
        d1 = wx_doc.analyze_document(p_dup1, out_dir=docs_out)
        d2 = wx_doc.analyze_document(p_dup2, out_dir=docs_out)
        assert d1["image_paths"] and d2["image_paths"]
        assert d1["image_paths"][0] != d2["image_paths"][0]

        # 8. 混合型 PDF 当首页为 >=300 字纯文字、第 2 页为纯扫描图时，第 2 页也必须渲染
        p_cover_mix = os.path.join(td, "cover_mix.pdf")
        cover_code = """
import sys, fitz
d = fitz.open()
p1 = d.new_page()
p1.insert_text((40, 40), "Executive Summary " * 35)
p2 = d.new_page()
p2.insert_image(p2.rect, filename=sys.argv[2])
d.save(sys.argv[1]); d.close()
"""
        subprocess.run([py_exe, "-c", cover_code, p_cover_mix, img_path], check=True)
        r_cm = wx_doc.analyze_document(p_cover_mix, out_dir=docs_out)
        assert r_cm["ok"] is True
        assert r_cm["scan_pages"] == [2]
        assert len(r_cm["image_paths"]) == 1


def test_wechat_bridge_extract_quoted_doc_has_no_nameerror():
    import wechat_bridge
    raw_quote = (
        '<msg><appmsg><title>再看看@小鲸鱼</title><type>57</type>'
        '<refermsg><type>49</type><svrid>3402684915633820067</svrid>'
        '<content>&lt;msg&gt;&lt;appmsg&gt;&lt;title&gt;8.22（2）.pdf&lt;/title&gt;'
        '&lt;type&gt;6&lt;/type&gt;&lt;appattach&gt;&lt;fileext&gt;pdf&lt;/fileext&gt;'
        '&lt;/appattach&gt;&lt;/appmsg&gt;&lt;/msg&gt;</content></refermsg>'
        '</appmsg></msg>'
    )
    res = wechat_bridge._提取引用文档(raw_quote)
    assert res is not None
    assert res["svrid"] == "3402684915633820067"
    assert res["card"]["title"] == "8.22（2）.pdf"
    assert wechat_bridge._提取引用文档('<msg><appmsg><title>普通消息</title><type>57</type></appmsg></msg>') is None


def test_rtf_lone_surrogate_escape_safe_utf8():
    with tempfile.TemporaryDirectory() as td:
        p = os.path.join(td, "surr.rtf")
        with open(p, "w", encoding="ascii") as f:
            f.write(r"{\rtf1\ansi Hello \u55296? \u-10179? World}")
        r = wx_doc.analyze_document(p, out_dir=td)
        assert r["ok"] is True
        encoded = r["text"].encode("utf-8")
        assert b"Hello" in encoded and b"World" in encoded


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
