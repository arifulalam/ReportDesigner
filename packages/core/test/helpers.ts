import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { ReportDef } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
export const sampleDir = join(here, '..', '..', 'sample');
export const goldenDir = join(here, 'golden');

/** fixed clock so Today()/Now() never change golden output */
export const FIXED_NOW = new Date(Date.UTC(2026, 10, 19, 12, 0, 0));

export function loadReport(file: string): ReportDef {
  return JSON.parse(readFileSync(join(sampleDir, file), 'utf8')) as ReportDef;
}

export const reportResolver = (ref: string): ReportDef | undefined => {
  try { return loadReport(ref); } catch { return undefined; }
};

/** deterministic invoice data identical to packages/sample/render-sample.ts */
export function invoiceRows() {
  const invoices: Record<string, unknown>[] = [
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
  for (let i = 0; i < 40; i++) {
    invoices.push({
      InvoiceNo: `INV-${1013 + i}`,
      InvoiceDate: `2026-0${(i % 3) + 1}-${String((i % 27) + 1).padStart(2, '0')}`,
      Customer: `Customer ${String.fromCharCode(65 + (i % 8))}`,
      Region: ['North', 'South', 'East', 'West'][i % 4],
      Amount: Math.round((250 + (i * 137) % 20000) * 100) / 100,
    });
  }
  for (const inv of invoices) inv.Month = String(inv.InvoiceDate).slice(5, 7);
  const customers = invoices.map(inv => ({ Customer: inv.Customer, Region: inv.Region, Amount: inv.Amount }));
  return { invoices, customers };
}
