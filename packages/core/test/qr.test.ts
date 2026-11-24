import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qrMatrix, qrSvg, QR_MAX_BYTES } from '../src/index.ts';

test('QR size grows with the payload and the finder patterns are present', () => {
  assert.equal(qrMatrix('hello world ab')!.length, 21);   // version 1-M holds 14 bytes
  assert.equal(qrMatrix('hello world abc')!.length, 25);  // version 2
  assert.equal(qrMatrix('x'.repeat(QR_MAX_BYTES))!.length, 57); // version 10
  const m = qrMatrix('RDNX-2026-Q1')!;
  for (const [r, c] of [[0, 0], [0, m.length - 7], [m.length - 7, 0]] as const) {
    assert.ok(m[r]![c]! && m[r + 3]![c + 3]! && !m[r + 1]![c + 1]!, 'finder pattern');
  }
});

test('QR rejects payloads that do not fit and counts UTF-8 bytes', () => {
  assert.equal(qrMatrix('x'.repeat(QR_MAX_BYTES + 1)), null);
  assert.deepEqual(qrMatrix('é'.repeat(7)), qrMatrix('é'.repeat(7)), 'deterministic');
  assert.equal(qrMatrix('é'.repeat(7))!.length, 21);       // 14 bytes
  assert.equal(qrMatrix('é'.repeat(8))!.length, 25);       // 16 bytes
  assert.match(qrSvg('abc', 40)!, /^<svg [^>]*width="40"[^>]*viewBox="-4 -4 29 29"/);
});
