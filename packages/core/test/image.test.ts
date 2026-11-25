import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseImage, zlibInflate, zlibStored } from '../src/index.ts';

// 1x1 PNGs / JPEG built by hand-checked tools; only headers matter here.
const PNG_RGB = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const PNG_RGBA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

test('PNG without alpha passes through; with alpha the colour and alpha planes are split', () => {
  const ok = parseImage(PNG_RGB)!;
  assert.equal(ok.kind, 'png');
  assert.deepEqual([ok.width, ok.height, ok.colors, ok.bpc], [1, 1, 3, 8]);
  assert.equal(ok.smask, undefined);
  const a = parseImage(PNG_RGBA)!;
  assert.deepEqual([a.width, a.height, a.colors, a.predictor], [1, 1, 3, false]);
  assert.equal(zlibInflate(a.smask!, 1)!.length, 1, 'one alpha byte per pixel');
});

test('stored-block zlib round-trips through the inflater', () => {
  const data = Uint8Array.from({ length: 70000 }, (_, i) => (i * 7) & 255);
  assert.deepEqual(zlibInflate(zlibStored(data), data.length), data);
  assert.equal(zlibInflate(zlibStored(data), data.length - 1), null);
});

test('garbage and non-image sources are rejected', () => {
  assert.equal(parseImage('logo.png'), null);
  assert.equal(parseImage('data:image/png;base64,AAAA'), null);
  assert.equal(parseImage('https://example.com/x.png'), null);
  assert.equal(parseImage(''), null);
});
