import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { layout, renderHtml, renderPdf, validateReport, type ReportDef } from '../core/src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const def: ReportDef = JSON.parse(readFileSync(join(here, 'invoice.report.json'), 'utf8'));

const validation = validateReport(def);
if (validation.length) {
  console.error('Report definition failed validation:');
  for (const e of validation) console.error(`  ${e.path}: ${e.message}`);
  process.exit(1);
}

const invoices = [
  { InvoiceNo: 'INV-1001', InvoiceDate: '2026-01-05', Customer: 'Acme Corp',     Region: 'North', Amount: 12450.00 },
  { InvoiceNo: 'INV-1002', InvoiceDate: '2026-01-08', Customer: 'Globex Ltd',    Region: 'South', Amount: 3200.50 },
  { InvoiceNo: 'INV-1003', InvoiceDate: '2026-01-12', Customer: 'Initech',       Region: 'North', Amount: 875.25 },
  { InvoiceNo: 'INV-1004', InvoiceDate: '2026-01-19', Customer: 'Umbrella Inc',  Region: 'East',  Amount: 15780.00 },
  { InvoiceNo: 'INV-1005', InvoiceDate: '2026-02-02', Customer: 'Acme Corp',     Region: 'North', Amount: 2230.75 },
  { InvoiceNo: 'INV-1006', InvoiceDate: '2026-02-09', Customer: 'Hooli',         Region: 'West',  Amount: 6420.00 },
  { InvoiceNo: 'INV-1007', InvoiceDate: '2026-02-14', Customer: 'Globex Ltd',    Region: 'South', Amount: 9150.00 },
  { InvoiceNo: 'INV-1008', InvoiceDate: '2026-02-21', Customer: 'Stark Industries', Region: 'East', Amount: 410.00 },
  { InvoiceNo: 'INV-1009', InvoiceDate: '2026-03-03', Customer: 'Wayne Enterprises', Region: 'West', Amount: 28900.00 },
  { InvoiceNo: 'INV-1010', InvoiceDate: '2026-03-11', Customer: 'Initech',       Region: 'South', Amount: 1675.40 },
  { InvoiceNo: 'INV-1011', InvoiceDate: '2026-03-15', Customer: 'Hooli',         Region: 'North', Amount: 5640.90 },
  { InvoiceNo: 'INV-1012', InvoiceDate: '2026-03-28', Customer: 'Umbrella Inc',  Region: 'East',  Amount: 7305.60 },
];
// pad with deterministic extra rows so pagination has real work to do
for (let i = 0; i < 40; i++) {
  invoices.push({
    InvoiceNo: `INV-${1013 + i}`,
    InvoiceDate: `2026-0${(i % 3) + 1}-${String((i % 27) + 1).padStart(2, '0')}`,
    Customer: `Customer ${String.fromCharCode(65 + (i % 8))}`,
    Region: ['North', 'South', 'East', 'West'][i % 4],
    Amount: Math.round((250 + (i * 137) % 20000) * 100) / 100,
  });
}
// derived field: month number for the crosstab
for (const inv of invoices) inv.Month = inv.InvoiceDate.slice(5, 7);

// customer rows for the subreport
const customers = invoices.map(inv => ({ Customer: inv.Customer, Region: inv.Region, Amount: inv.Amount }));

// resolve subreport string references from files next to the report
const reportResolver = (ref: string): ReportDef | undefined => {
  try {
    return JSON.parse(readFileSync(join(here, ref), 'utf8')) as ReportDef;
  } catch {
    return undefined;
  }
};

const result = await layout(def, {
  parameters: { MinAmount: 500, Region: '' },
  memoryData: { invoices, customers },
  reportResolver,
});

const html = renderHtml(result);
const out = join(here, 'invoice-output.html');
writeFileSync(out, html);

const pdf = renderPdf(result);
const pdfOut = join(here, 'invoice-output.pdf');
writeFileSync(pdfOut, pdf);

console.log(`Rendered ${result.rowCount} rows, ${result.bands.length} bands → ${out} + ${pdfOut}`);
