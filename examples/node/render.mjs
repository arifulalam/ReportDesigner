// npm install && npm start            (optional: node render.mjs South 1000  -> only region South, amounts >= 1000)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { ReportEngine } from '@syncmachine/reportdesigner';

const here = new URL('.', import.meta.url);
const report = JSON.parse(readFileSync(new URL('../shared/sales.report.json', here), 'utf8'));
const rows = JSON.parse(readFileSync(new URL('../shared/sales.data.json', here), 'utf8'));

const request = {
  report,
  parameters: { Region: process.argv[2] ?? '', MinAmount: Number(process.argv[3] ?? 500) },
  data: { sales: rows },
  now: '2026-11-30T09:00:00Z',            // fixed so the output is reproducible; leave out to use the current time
};

const engine = new ReportEngine();
const out = new URL('out/', here);
mkdirSync(out, { recursive: true });
const files = {
  'sales.pdf': engine.renderPdf(request),
  'sales.html': engine.renderHtml(request),
  'sales.xlsx': engine.renderXlsx(request),
  'sales.docx': engine.renderDocx(request),
  'sales.csv': engine.renderCsv(request),
};
for (const [name, bytes] of Object.entries(files)) {
  writeFileSync(new URL(name, out), bytes);
  console.log(`wrote out/${name} (${bytes.length} bytes)`);
}
engine.close();
