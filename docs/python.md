# Python

Package `reportdesigner` (Python 3.8+, no dependencies; a single wheel carries the native library for Windows, Linux
x64/arm64 and macOS).

```
pip install reportdesigner
```

## Minimal use

```python
import json
from reportdesigner import ReportEngine

engine = ReportEngine()                     # one per process; thread-safe
report = json.load(open("invoice.report.json", encoding="utf-8"))

pdf  = engine.render_pdf(report, parameters={"Region": "EU", "MinAmount": 500}, data={"invoices": rows})   # bytes
html = engine.render_html(report, parameters={"Region": "EU"}, data={"invoices": rows})                   # str
xlsx = engine.render_xlsx(report, data={"invoices": rows})                                               # bytes
docx = engine.render_docx(report, data={"invoices": rows})                                               # bytes
open("invoice.pdf", "wb").write(pdf)
```

Options for every `render_*`: `parameters`, `data`, `subreports`, `now` (a `datetime` or ISO string; default = current UTC), `tier`,
`grants`. `render(request_dict, "pdf")` accepts a complete request document. Dates, `Decimal`, `UUID` and `bytes` values
in rows and parameters are converted for you. Errors raise `ReportError`.

## Data from a database

```python
# SQLite / SQL Server / anything with a DB-API driver: ready-made provider
import sqlite3, pyodbc
from reportdesigner import ReportEngine, SqlProvider

sql = SqlProvider({
    "main":  lambda: pyodbc.connect(CONN_STR),             # factory: opened and closed per query
    "local": sqlite3.connect("cache.db", check_same_thread=False),   # or an existing connection
})
engine = ReportEngine(data_source=sql)
```
The report's `connection` picks the entry (empty = the first). `@Name` in the query binds the report parameter `Name`;
the placeholder style (`?`, `%s`, `:name`) is chosen from the driver.

Or pass rows you already have (ORM, API, DataFrame): `data={"invoices": rows}`.

```python
# Django ORM
rows = list(Invoice.objects.filter(region=region).values())
# SQLAlchemy 2
rows = [dict(r._mapping) for r in session.execute(select(Invoice).where(Invoice.region == region))]
# pandas
rows = df.to_dict("records")
```
A custom callback: `ReportEngine(data_source=lambda ds, params: rows)`; `ds` is the source definition dict.

Ready-made REST source:

```python
from reportdesigner import ReportEngine, RestProvider
rest = RestProvider({"main": "https://api.example.com/"})
engine = ReportEngine(data_source=rest)
```
`query` is a path joined onto the base URL (or a full URL), with `@Name` tokens replaced by the URL-encoded report
parameter `Name` (missing -> empty string, via stdlib `urllib`). The response body must be JSON: an array, or an
object with exactly one array-valued property (so `{"data": [...]}` works too). Pass a callable
`lambda url, params: rows` as a connection instead for auth headers, another method, pagination, or `requests`.

Ready-made GraphQL source:

```python
from reportdesigner import ReportEngine, GraphqlProvider
gql = GraphqlProvider({"main": "https://api.example.com/graphql"})
engine = ReportEngine(data_source=gql)
```
`query` is the GraphQL query text itself (not a URL); report parameters are sent as GraphQL `variables`, matched by
name (via stdlib `urllib`). The response must be `{"data": {...}}` with no (or an empty) top-level `errors` array;
`data` must have exactly one field (the query's result), which must be an array, or an object with exactly one
array-valued property (one level deep, for Relay-style `{"people": {"nodes": [...]}}` wrappers). Pass a callable
`lambda body: response` as a connection instead for auth headers, a mock in tests, or `requests`.

## Fonts

```python
engine.add_font(open("NotoSansBengali-Regular.ttf", "rb").read())
engine.add_font(open("NotoSans-Regular.ttf", "rb").read())
```

## Flask  (tested: `docs/examples/python-flask`)

```python
engine = ReportEngine()
@app.get("/invoice.pdf")
def invoice():
    pdf = engine.render_pdf(report, parameters={"Region": request.args.get("region", "")}, data={"invoices": load_rows()})
    return Response(pdf, mimetype="application/pdf", headers={"Content-Disposition": 'inline; filename="invoice.pdf"'})
```

## FastAPI  (tested: `docs/examples/python-fastapi`)

```python
@app.get("/invoice.pdf")
async def invoice(region: str = ""):
    pdf = await run_in_threadpool(engine.render_pdf, report, parameters={"Region": region}, data={"invoices": rows})
    return Response(pdf, media_type="application/pdf")
```
Rendering is CPU-bound: `run_in_threadpool` (or `asyncio.to_thread`) keeps the event loop free; the engine is thread-safe.

## Django

```python
# reports/engine.py
import json
from pathlib import Path
from django.conf import settings
from reportdesigner import ReportEngine

engine = ReportEngine()
REPORT = json.loads((Path(settings.BASE_DIR) / "reports" / "invoice.report.json").read_text(encoding="utf-8"))

# reports/views.py
from django.http import HttpResponse
from .engine import engine, REPORT

def invoice_pdf(request):
    region = request.GET.get("region", "")
    rows = list(Invoice.objects.filter(region=region).values())
    pdf = engine.render_pdf(REPORT, parameters={"Region": region}, data={"invoices": rows})
    return HttpResponse(pdf, content_type="application/pdf", headers={"Content-Disposition": 'inline; filename="invoice.pdf"'})
```
Django REST Framework: return `Response(pdf, content_type="application/pdf")` from an `APIView`, or a `FileResponse(io.BytesIO(pdf), as_attachment=True, filename="invoice.pdf")`.
Under gunicorn with `--preload`, import the engine lazily (inside a function) so each worker creates its own after the fork.

## Celery, RQ, cron jobs

```python
@app.task
def monthly_invoice(region):
    engine = get_engine()                      # module-level lazy singleton
    pdf = engine.render_pdf(REPORT, parameters={"Region": region}, data={"invoices": load(region)}, now="2026-12-01T00:00:00Z")
    storage.save(f"invoices/{region}.pdf", pdf)
```

## Jupyter

```python
from IPython.display import HTML, IFrame
HTML(engine.render_html(report, data={"invoices": df.to_dict("records")}))
```

## Troubleshooting

- `OSError: ... librdnext.so` / `ImportError: ABI`: wrong platform or musl (Alpine). Use a `python:3.x-slim` (Debian) image, or set `RDNEXT_LIB`.
- Windows 32-bit Python is supported (x86 library).
- `sqlite3` objects used from another thread need `check_same_thread=False`, or pass a factory.
