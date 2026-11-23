"""Run inside a clean venv after `pip install <wheel>`: python python-smoke.py <fixtures dir>"""
import json, platform, sys
from pathlib import Path
import reportdesigner
from reportdesigner import ReportEngine, native_version

fx = Path(sys.argv[1] if len(sys.argv) > 1 else ".")
req = json.loads((fx / "invoice-request.json").read_text("utf-8"))
assert "site-packages" in reportdesigner.__file__ or "dist-packages" in reportdesigner.__file__, "not running from the installed package"
with ReportEngine() as e:
    assert e.render(req) == (fx / "invoice.golden.html").read_text("utf-8"), "HTML differs from the golden file"
    assert e.render(req, "pdf") == (fx / "invoice.golden.pdf").read_bytes(), "PDF differs from the golden file"
print(f"python smoke ok (native {native_version()}, {sys.platform}-{platform.machine()})")
