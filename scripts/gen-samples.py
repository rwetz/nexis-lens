"""Generate the lorem-ipsum .pptx, .pdf and .docx in ~/Dev/nexis-lens-samples.

Needs python-pptx, python-docx and fpdf2 (e.g. in a venv):
    python scripts/gen-samples.py ../nexis-lens-samples
"""
import sys
from pathlib import Path

from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE, XL_LEGEND_POSITION
from docx import Document
from docx.shared import Pt as DPt, RGBColor as DRGB
from fpdf import FPDF

OUT = Path(sys.argv[1])
LOREM = (
    "Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor "
    "incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud "
    "exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat."
)
LOREM2 = (
    "Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat "
    "nulla pariatur. Excepteur sint occaecat cupidatat non proident, sunt in culpa qui officia "
    "deserunt mollit anim id est laborum."
)
INK = RGBColor(0x0F, 0x17, 0x2A)
ACCENT = RGBColor(0x63, 0x66, 0xF1)
MUTED = RGBColor(0x64, 0x74, 0x8B)


# ---------------------------------------------------------------- PowerPoint
def pptx_deck(path: Path):
    prs = Presentation()
    prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
    blank = prs.slide_layouts[6]

    def bg(slide, rgb):
        fill = slide.background.fill
        fill.solid()
        fill.fore_color.rgb = rgb

    def text(slide, x, y, w, h, s, size, color=INK, bold=False):
        tb = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
        tf = tb.text_frame
        tf.word_wrap = True
        style(tf.paragraphs[0].add_run(), s, size, color, bold)
        return tf

    def style(run, s, size, color=INK, bold=False):
        # Set fonts on the run: viewers such as pptx-preview ignore paragraph defaults.
        run.text = s
        run.font.size = Pt(size)
        run.font.bold = bold
        run.font.color.rgb = color

    def bullets(slide, x, y, w, items, size=24):
        tf = text(slide, x, y, w, 4.5, "•  " + items[0], size)
        for it in items[1:]:
            p = tf.add_paragraph()
            p.space_before = Pt(14)
            style(p.add_run(), "•  " + it, size)

    # 1. Title
    s = prs.slides.add_slide(blank)
    bg(s, INK)
    text(s, 0.9, 2.4, 11, 1.4, "Lorem Ipsum Quarterly", 60, RGBColor(255, 255, 255), True)
    text(s, 0.9, 3.8, 11, 0.8, "Dolor sit amet · Q4 review", 28, RGBColor(0xA5, 0xB4, 0xFC))
    text(s, 0.9, 6.3, 11, 0.5, "Sample deck for Nexis Lens", 16, RGBColor(0x94, 0xA3, 0xB8))

    # 2. Agenda
    s = prs.slides.add_slide(blank)
    text(s, 0.9, 0.6, 11, 1, "Agenda", 44, INK, True)
    bullets(s, 0.9, 1.9, 11, ["Consectetur adipiscing elit", "Sed do eiusmod tempor", "Ut enim ad minim veniam", "Quis nostrud exercitation", "Questions"])

    # 3. Two columns
    s = prs.slides.add_slide(blank)
    text(s, 0.9, 0.6, 11, 1, "Duis aute irure", 44, INK, True)
    text(s, 0.9, 1.9, 5.6, 4.5, LOREM, 22, MUTED)
    text(s, 6.9, 1.9, 5.6, 4.5, LOREM2, 22, MUTED)

    # 4. Chart
    s = prs.slides.add_slide(blank)
    text(s, 0.9, 0.6, 11, 1, "Excepteur sint occaecat", 44, INK, True)
    data = CategoryChartData()
    data.categories = ["Q1", "Q2", "Q3", "Q4"]
    data.add_series("Lorem", (12, 19, 23, 31))
    data.add_series("Ipsum", (8, 11, 17, 20))
    chart = s.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(0.9), Inches(1.8), Inches(11.5), Inches(5.2), data).chart
    # pptx-preview needs explicit series colours and an explicit title (it
    # draws a placeholder title otherwise), and puts a top legend on the title.
    chart.has_title = True
    chart.chart_title.text_frame.text = "Lorem vs ipsum, per quarter"
    chart.has_legend = True
    chart.legend.position = XL_LEGEND_POSITION.BOTTOM
    chart.legend.include_in_layout = False
    for series, rgb in zip(chart.plots[0].series, [ACCENT, RGBColor(0x94, 0xA3, 0xB8)]):
        series.format.fill.solid()
        series.format.fill.fore_color.rgb = rgb

    # 5. Big number
    s = prs.slides.add_slide(blank)
    text(s, 0.9, 1.6, 11.5, 2.2, "42%", 160, ACCENT, True)
    text(s, 0.9, 4.6, 11.5, 1, "Cupidatat non proident, sunt in culpa.", 32, INK)

    # 6. Table
    s = prs.slides.add_slide(blank)
    text(s, 0.9, 0.6, 11, 1, "Mollit anim id est", 44, INK, True)
    rows = [("Item", "Owner", "Status"), ("Lorem", "Ipsum", "Done"), ("Dolor", "Sit", "In progress"), ("Amet", "Elit", "Planned")]
    tbl = s.shapes.add_table(len(rows), 3, Inches(0.9), Inches(1.9), Inches(11.5), Inches(3)).table
    for r, row in enumerate(rows):
        for c, v in enumerate(row):
            cell = tbl.cell(r, c)
            # Explicit fills: pptx-preview does not apply table styles.
            cell.fill.solid()
            cell.fill.fore_color.rgb = ACCENT if r == 0 else (RGBColor(0xEE, 0xF2, 0xFF) if r % 2 else RGBColor(255, 255, 255))
            style(cell.text_frame.paragraphs[0].add_run(), v, 22, RGBColor(255, 255, 255) if r == 0 else INK, r == 0)

    # 7. Close
    s = prs.slides.add_slide(blank)
    bg(s, INK)
    text(s, 0.9, 2.8, 11, 1.4, "Gratias tibi", 60, RGBColor(255, 255, 255), True)
    text(s, 0.9, 4.2, 11, 0.8, "Questions?", 28, RGBColor(0xA5, 0xB4, 0xFC))
    prs.save(path)


# ---------------------------------------------------------------------- PDF
def pdf_doc(path: Path):
    pdf = FPDF(format="Letter")
    pdf.set_auto_page_break(True, margin=20)
    pdf.set_title("Lorem Ipsum Whitepaper")

    pdf.add_page()
    pdf.set_fill_color(15, 23, 42)
    pdf.rect(0, 0, 216, 280, "F")
    pdf.set_text_color(255, 255, 255)
    pdf.set_font("Helvetica", "B", 36)
    pdf.set_xy(20, 100)
    pdf.multi_cell(176, 16, "Lorem Ipsum\nWhitepaper")
    pdf.set_font("Helvetica", "", 16)
    pdf.set_text_color(165, 180, 252)
    pdf.set_x(20)
    pdf.cell(0, 14, "Consectetur adipiscing elit - sample PDF for Nexis Lens")

    sections = ["1. Introduction", "2. Methodus", "3. Resultata", "4. Conclusio"]
    for i, h in enumerate(sections):
        if i % 2 == 0:
            pdf.add_page()
        pdf.set_text_color(15, 23, 42)
        pdf.set_font("Helvetica", "B", 20)
        pdf.cell(0, 14, h, new_x="LMARGIN", new_y="NEXT")
        pdf.set_font("Helvetica", "", 12)
        pdf.set_text_color(51, 65, 85)
        for _ in range(3):
            pdf.multi_cell(0, 7, LOREM + " " + LOREM2)
            pdf.ln(4)
        if h.startswith("3"):
            # simple bar figure
            y0 = pdf.get_y() + 4
            for k, v in enumerate([40, 70, 55, 95]):
                pdf.set_fill_color(99, 102, 241)
                pdf.rect(30 + k * 38, y0 + 60 - v * 0.6, 24, v * 0.6, "F")
            pdf.set_y(y0 + 66)
            pdf.set_font("Helvetica", "I", 10)
            pdf.cell(0, 6, "Figura 1. Lorem ipsum per quartam.", align="C", new_x="LMARGIN", new_y="NEXT")
            pdf.ln(6)
    pdf.output(str(path))


# --------------------------------------------------------------------- Word
def docx_doc(path: Path):
    d = Document()
    d.add_heading("Memorandum: Lorem Ipsum", 0)
    p = d.add_paragraph()
    r = p.add_run("To: Dolor Team   ·   From: Sit Amet   ·   Re: Consectetur")
    r.font.color.rgb = DRGB(0x64, 0x74, 0x8B)
    d.add_heading("Summary", 1)
    d.add_paragraph(LOREM)
    d.add_heading("Key points", 1)
    # Literal bullets: docx-preview has no Symbol font for Word's list bullets.
    for b in ["Sed do eiusmod tempor incididunt", "Ut labore et dolore magna aliqua", "Quis nostrud exercitation ullamco"]:
        d.add_paragraph("•  " + b)
    d.add_heading("Details", 1)
    d.add_paragraph(LOREM2)
    t = d.add_table(rows=4, cols=3)
    t.style = "Light Grid Accent 1"
    for r_, row in enumerate([("Phase", "Start", "End"), ("Lorem", "Jan", "Mar"), ("Ipsum", "Apr", "Jun"), ("Dolor", "Jul", "Sep")]):
        for c, v in enumerate(row):
            t.cell(r_, c).text = v
    d.add_heading("Next steps", 1)
    for n, b in enumerate(["Excepteur sint occaecat", "Cupidatat non proident", "Sunt in culpa qui officia"], 1):
        d.add_paragraph(f"{n}.  {b}")
    q = d.add_paragraph(LOREM)
    q.runs[0].font.size = DPt(10)
    q.runs[0].italic = True
    d.save(path)


(OUT / "slides").mkdir(parents=True, exist_ok=True)
(OUT / "docs").mkdir(parents=True, exist_ok=True)
pptx_deck(OUT / "slides" / "quarterly-review.pptx")
pdf_doc(OUT / "docs" / "whitepaper.pdf")
docx_doc(OUT / "docs" / "memo.docx")
print("ok")
