import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseImage } from '../src/index.ts';

// 1x1 PNGs / JPEG built by hand-checked tools; only headers matter here.
const PNG_RGB = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const PNG_RGBA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

test('PNG without alpha passes through, with alpha is rejected', () => {
  const ok = parseImage(PNG_RGB)!;
  assert.equal(ok.kind, 'png');
  assert.deepEqual([ok.width, ok.height, ok.colors, ok.bpc], [1, 1, 3, 8]);
  assert.equal(parseImage(PNG_RGBA), null);
});

test('garbage and non-image sources are rejected', () => {
  assert.equal(parseImage('logo.png'), null);
  assert.equal(parseImage('data:image/png;base64,AAAA'), null);
  assert.equal(parseImage('https://example.com/x.png'), null);
  assert.equal(parseImage(''), null);
});
