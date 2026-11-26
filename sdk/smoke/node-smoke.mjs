// Run from a clean folder after `npm install <tarball>`: node node-smoke.mjs <fixtures dir>
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { ReportEngine, nativeVersion } from '@syncmachine/reportdesigner';
const fx = join(process.argv[2] ?? '.', '');
const req = JSON.parse(readFileSync(join(fx, 'invoice-request.json'), 'utf8'));
const e = new ReportEngine();
assert.equal(e.renderHtml(req), readFileSync(join(fx, 'invoice.golden.html'), 'utf8'), 'HTML differs from the golden file');
assert.ok(e.renderPdf(req).equals(readFileSync(join(fx, 'invoice.golden.pdf'))), 'PDF differs from the golden file');
e.close();
console.log(`node smoke ok (native ${nativeVersion()}, ${process.platform}-${process.arch})`);
