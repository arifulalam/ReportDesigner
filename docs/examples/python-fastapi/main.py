# pip install fastapi uvicorn reportdesigner     then: uvicorn main:app   ->  http://localhost:8000/invoice.pdf?region=EU
import json, os
from fastapi import FastAPI, Response
from fastapi.concurrency import run_in_threadpool
from reportdesigner import ReportEngine

sample = json.load(open(os.environ.get("REQUEST", "../../../sdk/fixtures/invoice-request.json"), encoding="utf-8"))
engine = ReportEngine()
app = FastAPI()


@app.get("/invoice.pdf")
async def invoice(region: str = ""):
    opts = dict(parameters={**sample.get("parameters", {}), "Region": region}, data=sample.get("data"), subreports=sample.get("subreports"))
    # rendering is CPU-bound and synchronous: keep it off the event loop
    pdf = await run_in_threadpool(engine.render_pdf, sample["report"], **opts)
    return Response(pdf, media_type="application/pdf")
