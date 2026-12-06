"""python -m pip install -r requirements.txt && python render.py            (optional: python render.py South 1000)"""
import json
import sys
from pathlib import Path

from reportdesigner import ReportEngine

here = Path(__file__).parent
shared = here.parent / "shared"
report = json.loads((shared / "sales.report.json").read_text(encoding="utf-8"))
rows = json.loads((shared / "sales.data.json").read_text(encoding="utf-8"))
# a thermal/label printer has nothing to do with the sales register above; it's a second, self-contained report
# (examples/shared/receipt.report.json, the same one templates/receipt.report.json ships as a starting point)
receipt = json.loads((shared / "receipt.report.json").read_text(encoding="utf-8"))

options = dict(
    parameters={"Region": sys.argv[1] if len(sys.argv) > 1 else "",
                "MinAmount": float(sys.argv[2]) if len(sys.argv) > 2 else 500},
    data={"sales": rows},
    now="2026-11-30T09:00:00Z",          # fixed so the output is reproducible; leave out to use the current time
)

engine = ReportEngine()
out = here / "out"
out.mkdir(exist_ok=True)
files = {
    "sales.pdf": engine.render_pdf(report, **options),
    "sales.html": engine.render_html(report, **options),
    "sales.xlsx": engine.render_xlsx(report, **options),
    "sales.docx": engine.render_docx(report, **options),
    "sales.csv": engine.render_csv(report, **options),
}
for name, content in files.items():
    path = out / name
    if isinstance(content, str):
        path.write_text(content, encoding="utf-8")
    else:
        path.write_bytes(content)
    print(f"wrote out/{name} ({path.stat().st_size} bytes)")

# receipt printer formats: a thermal receipt (ESC/POS) and two label-printer dialects (Zebra ZPL, Eltron EPL)
receipt_files = {
    "receipt.escpos": engine.render_escpos(receipt, now="2026-11-30T09:00:00Z"),
    "receipt.zpl": engine.render_zpl(receipt, now="2026-11-30T09:00:00Z"),
    "receipt.epl": engine.render_epl(receipt, now="2026-11-30T09:00:00Z"),
}
for name, content in receipt_files.items():
    path = out / name
    path.write_bytes(content)
    print(f"wrote out/{name} ({path.stat().st_size} bytes)")
