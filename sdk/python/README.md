# reportdesigner (Python)

Render ReportDesigner reports to HTML, PDF, Excel and Word from Python. Native Rust engine, no other dependencies.

```python
from reportdesigner import ReportEngine
pdf = ReportEngine().render_pdf(report, data={"orders": rows})
```

Guide: https://github.com/arifulalam/ReportDesigner/blob/main/docs/python.md
