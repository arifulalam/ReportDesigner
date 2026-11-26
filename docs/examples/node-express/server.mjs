// npm install express @syncmachine/reportdesigner     then: node server.mjs   ->  http://localhost:3000/invoice.pdf?region=EU
import { readFileSync } from 'node:fs';
import express from 'express';
import { ReportEngine } from '@syncmachine/reportdesigner';

const sample = JSON.parse(readFileSync(process.env.REQUEST ?? '../../../sdk/fixtures/invoice-request.json', 'utf8'));
const engine = new ReportEngine();               // create once, reuse for every request
// engine.addFont(readFileSync('NotoSansBengali-Regular.ttf'));   // only for non-Latin text

const app = express();
const build = (req) => ({ ...sample, parameters: { ...sample.parameters, Region: String(req.query.region ?? '') } });

app.get('/invoice.pdf', (req, res) => res.type('application/pdf').send(engine.renderPdf(build(req))));
app.get('/invoice.html', (req, res) => res.type('html').send(engine.renderHtml(build(req))));
app.get('/invoice.xlsx', (req, res) => res
  .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  .attachment('invoice.xlsx').send(engine.renderXlsx(build(req))));

app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));   // ReportError carries the engine's message
app.listen(process.env.PORT ?? 3000, () => console.log('listening'));
process.on('exit', () => engine.close());
