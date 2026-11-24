/**
 * Golden-file tests: the invoice report's HTML and PDF output is stored in
 * test/golden and compared byte for byte. These files are the contract the
 * Rust core must reproduce. Regenerate deliberately with:
 *   UPDATE_GOLDEN=1 npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { layout, renderHtml, renderPdf } from '../src/index.ts';
import { loadReport, invoiceRows, reportResolver, goldenDir, FIXED_NOW } from './helpers.ts';

async function render() {
  const { invoices, customers } = invoiceRows();
  const result = await layout(loadReport('invoice.report.json'), {
    parameters: { MinAmount: 500, Region: '' },
    memoryData: { invoices, customers },
    reportResolver,
    now: FIXED_NOW,
  });
  return { html: renderHtml(result), pdf: renderPdf(result) };
}

function compareGolden(name: string, actual: Uint8Array | string) {
  const path = join(goldenDir, name);
  const buf = typeof actual === 'string' ? Buffer.from(actual, 'utf8') : Buffer.from(actual);
  if (process.env.UPDATE_GOLDEN || !existsSync(path)) {
    mkdirSync(goldenDir, { recursive: true });
    writeFileSync(path, buf);
    return;
  }
  const expected = readFileSync(path);
  assert.ok(buf.equals(expected),
    `${name} differs from golden (${buf.length} vs ${expected.length} bytes). ` +
    `If the change is intended, regenerate with UPDATE_GOLDEN=1 npm test`);
}

test('output is deterministic across runs', async () => {
  const a = await render(), b = await render();
  assert.equal(a.html, b.html);
  assert.ok(Buffer.from(a.pdf).equals(Buffer.from(b.pdf)));
});

test('golden HTML', async () => compareGolden('invoice.html', (await render()).html));
test('golden PDF', async () => compareGolden('invoice.pdf', (await render()).pdf));

test('PDF is well-formed with the expected page count', async () => {
  const { pdf } = await render();
  const text = Buffer.from(pdf).toString('latin1');
  assert.ok(text.startsWith('%PDF-'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  assert.equal((text.match(/\/Type \/Page\b(?!s)/g) ?? []).length, 3);
});

test('barcode value renders as text, not NaN', async () => {
  const { html, pdf } = await render();
  assert.ok(!html.includes('NaN'));
  assert.ok(Buffer.from(pdf).toString('latin1').includes('RDNX-2026-Q1'));
});

test('PDF draws charts and the crosstab as vectors, not placeholders', async () => {
  const { pdf } = await render();
  const text = Buffer.from(pdf).toString('latin1');
  assert.ok(!text.includes('[chart]') && !text.includes('[crosstab]') && !text.includes('chart]'), 'no placeholder labels');
  assert.match(text, / c\n|\d c /, 'donut slices use bezier curves');
  assert.match(text, /\(Amount by Region\) Tj/);
  assert.match(text, /\(Region \\\\ Month\) Tj/);
});
