# pip install flask reportdesigner     then: flask --app app run   ->  http://localhost:5000/invoice.pdf?region=EU
import json, os
from flask import Flask, Response, request
from reportdesigner import ReportEngine, ReportError

sample = json.load(open(os.environ.get("REQUEST", "../../../sdk/fixtures/invoice-request.json"), encoding="utf-8"))
engine = ReportEngine()          # one per process; rendering is thread-safe
# engine.add_font(open("NotoSansBengali-Regular.ttf", "rb").read())   # only for non-Latin text
app = Flask(__name__)


def options():
    params = {**sample.get("parameters", {}), "Region": request.args.get("region", "")}
    return dict(parameters=params, data=sample.get("data"), subreports=sample.get("subreports"))


@app.get("/invoice.pdf")
def pdf():
    return Response(engine.render_pdf(sample["report"], **options()), mimetype="application/pdf")


@app.get("/invoice.html")
def html():
    return Response(engine.render_html(sample["report"], **options()), mimetype="text/html")


@app.errorhandler(ReportError)
def report_error(e):
    return {"error": str(e)}, 500
