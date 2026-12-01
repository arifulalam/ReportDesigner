import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { ReportDef } from '@rdnext/core';
import {
  addGroup, addItem, align, copyItems, itemsInRect, pasteItems, setConditional, canRedo, canUndo, commit, createHistory, deleteItems, distribute, duplicateItems, ensureIds, fieldsFor, findItem,
  hitTest, inferFields, makeItem, moveItems, moveToSection, redo, removeGroup, reorder, sectionOrder, setItemRect, setSectionProps, setPageVariants, snapRect,
  undo, updateItem, validate, type ItemRef,
} from '../src/index.ts';

const sample = (): ReportDef => ensureIds(JSON.parse(readFileSync(new URL('../../sample/invoice.report.json', import.meta.url), 'utf8')));
const detailsRefs = (d: ReportDef): ItemRef[] => d.sections.details.items.map((i) => ({ section: 'details', id: i.id! }));

test('ensureIds gives every item a unique id', () => {
  const d = sample();
  const ids = d.sections.details.items.map((i) => i.id);
  assert.ok(ids.every(Boolean)); assert.equal(new Set(ids).size, ids.length);
});

test('operations are pure (input never mutated)', () => {
  const d = sample(); const before = JSON.stringify(d);
  const [r0] = detailsRefs(d);
  moveItems(d, [r0!], 10, 10); updateItem(d, r0!, { style: { fontSize: 20 } }); deleteItems(d, [r0!]); addGroup(d, 'Region');
  assert.equal(JSON.stringify(d), before);
});

test('move, resize (min size 1), update style merge and removal', () => {
  let d = sample(); const [r] = detailsRefs(d); const x0 = findItem(d, r!)!.x ?? 0;
  d = moveItems(d, [r!], 5.123, -1); assert.equal(findItem(d, r!)!.x, Math.round((x0 + 5.123) * 100) / 100);
  d = setItemRect(d, r!, { width: -50, height: 0 }); assert.equal(findItem(d, r!)!.width, 1); assert.equal(findItem(d, r!)!.height, 1);
  const fs = findItem(d, r!)!.style?.fontSize;
  d = updateItem(d, r!, { style: { color: '#ff0000' } }); assert.equal(findItem(d, r!)!.style?.fontSize, fs); assert.equal(findItem(d, r!)!.style?.color, '#ff0000');
  d = updateItem(d, r!, { style: { color: undefined } }); assert.equal(findItem(d, r!)!.style?.color, undefined);
});

test('add / duplicate / delete / reorder / move between sections', () => {
  let d = sample(); const n = d.sections.details.items.length;
  const it = makeItem('field', { x: 10, y: 2 }, { field: 'Amount' });
  d = addItem(d, 'details', it); assert.equal(d.sections.details.items.length, n + 1);
  const ref = { section: 'details' as const, id: it.id! };
  assert.equal((findItem(d, ref) as { value: string }).value, '{Amount}');
  const dup = duplicateItems(d, [ref]); assert.equal(dup.def.sections.details.items.length, n + 2); assert.notEqual(dup.refs[0]!.id, ref.id);
  d = reorder(d, ref, 'back'); assert.equal(d.sections.details.items[0]!.id, ref.id);
  d = reorder(d, ref, 'front'); assert.equal(d.sections.details.items.at(-1)!.id, ref.id);
  const moved = moveToSection(d, ref, 'reportFooter', { x: 3, y: 4 });
  assert.equal(moved.ref.section, 'reportFooter'); assert.equal(moved.def.sections.details.items.length, n);
  assert.ok(findItem(moved.def, moved.ref));
  d = deleteItems(moved.def, [moved.ref]); assert.equal(findItem(d, moved.ref), undefined);
});

test('addItem creates a missing section', () => {
  const d = sample(); delete (d.sections as Record<string, unknown>).reportHeader;
  const r = addItem(d, 'reportHeader', makeItem('text', { x: 0, y: 0 }));
  assert.equal(r.sections.reportHeader!.items.length, 1); assert.ok(r.sections.reportHeader!.height! > 0);
});

test('align and distribute', () => {
  let d = sample();
  const a = makeItem('box', { x: 10, y: 0 }), b = makeItem('box', { x: 100, y: 10 }), c = makeItem('box', { x: 400, y: 20 });
  for (const i of [a, b, c]) d = addItem(d, 'details', i);
  const refs = [a, b, c].map((i) => ({ section: 'details' as const, id: i.id! }));
  const l = align(d, refs, 'left'); assert.deepEqual(refs.map((r) => findItem(l, r)!.x), [10, 10, 10]);
  const rt = align(d, refs, 'right'); const right = refs.map((r) => (findItem(rt, r)!.x ?? 0) + (findItem(rt, r)!.width ?? 0)); assert.equal(new Set(right).size, 1);
  const dist = distribute(d, refs, 'horizontal'); const xs = refs.map((r) => findItem(dist, r)!); 
  const g1 = xs[1]!.x! - (xs[0]!.x! + xs[0]!.width!), g2 = xs[2]!.x! - (xs[1]!.x! + xs[1]!.width!); assert.ok(Math.abs(g1 - g2) < 0.02);
  assert.equal(align(d, refs.slice(0, 1), 'left'), d, 'needs 2+ items');
});

test('groups: add, section order, remove', () => {
  let d = sample(); const base = (d.groups ?? []).length;
  d = addGroup(d, 'Region'); assert.equal(d.groups!.length, base + 1);
  const order = sectionOrder(d); const n = d.groups!.length;
  assert.equal(order.indexOf('details') - order.indexOf('pageHeader'), n + 1);
  assert.ok(order.indexOf(`group:${n - 1}:footer`) > order.indexOf('details') && order.at(-1) === 'pageFooter');
  d = removeGroup(d, d.groups!.length - 1); assert.equal((d.groups ?? []).length, base);
});

test('section properties: height clamps, falsy flags are removed', () => {
  let d = sample();
  d = setSectionProps(d, 'details', { height: -5, keepTogether: true }); assert.equal(d.sections.details.height, 1); assert.equal(d.sections.details.keepTogether, true);
  d = setSectionProps(d, 'details', { keepTogether: false }); assert.equal('keepTogether' in d.sections.details, false);
});

test('history: undo/redo, coalescing, branch cut, limit', () => {
  let h = createHistory(0);
  h = commit(h, 1); h = commit(h, 2); assert.equal(h.present, 2);
  h = undo(h); assert.equal(h.present, 1); assert.ok(canRedo(h)); h = redo(h); assert.equal(h.present, 2);
  h = undo(h); h = commit(h, 9); assert.equal(canRedo(h), false, 'new edit drops the redo branch');
  let g = createHistory(0); g = commit(g, 1, 'drag', 1000); g = commit(g, 2, 'drag', 1200); g = commit(g, 3, 'drag', 1400);
  assert.equal(g.past.length, 1, 'one undo step for the whole drag'); g = undo(g); assert.equal(g.present, 0);
  let k = createHistory(0); k = commit(k, 1, 'a', 0); k = commit(k, 2, 'a', 5000); assert.equal(k.past.length, 2, 'a pause starts a new step');
  assert.equal(commit(h, h.present), h, 'no-op commit changes nothing');
  assert.equal(canUndo(createHistory(0)), false);
});

test('snapping: edges, centres, bounds, grid, priority', () => {
  const other = { x: 100, y: 50, width: 40, height: 20 };
  const s = snapRect({ x: 97, y: 10, width: 30, height: 10 }, [other], { width: 500, height: 100 }, { threshold: 4 });
  assert.equal(s.x, 100); assert.deepEqual(s.guides.find((g) => g.axis === 'x'), { axis: 'x', at: 100 });
  const edge = snapRect({ x: 468, y: 5, width: 30, height: 10 }, [], { width: 500, height: 100 }, { threshold: 4 });
  assert.equal(edge.x, 470, 'right edge snaps to the band edge');
  const grid = snapRect({ x: 33, y: 33, width: 5, height: 5 }, [], { width: 500, height: 500 }, { threshold: 1, grid: 10 });
  assert.deepEqual([grid.x, grid.y], [30, 30]);
  const none = snapRect({ x: 200, y: 20, width: 10, height: 10 }, [other], { width: 500, height: 100 }, { threshold: 2 });
  assert.deepEqual([none.x, none.y, none.guides.length], [200, 20, 0]);
});

test('hit testing: topmost wins, thin lines are pickable', () => {
  const items = [{ x: 0, y: 0, width: 100, height: 50 }, { x: 10, y: 10, width: 30, height: 20 }, { x: 0, y: 60, width: 200, height: 1 }];
  assert.equal(hitTest(items, 20, 20), 1); assert.equal(hitTest(items, 80, 40), 0); assert.equal(hitTest(items, 50, 62), 2); assert.equal(hitTest(items, 300, 300), -1);
});

test('field inference and explorer source', () => {
  const f = inferFields([{ a: 1, b: null, c: '2026-01-01' }, { a: 2, b: 'x', d: true }]);
  assert.deepEqual(Object.fromEntries(f.map((x) => [x.name, x.type])), { a: 'number', b: 'string', c: 'date', d: 'boolean' });
  const d = sample(); assert.ok(fieldsFor(d, { [d.dataSource!]: [{ Amount: 5 }] }).some((x) => x.name === 'Amount'));
});

test('validation finds real problems and stays quiet on the sample', () => {
  const d = sample();
  const fields = inferFields(d.dataSources.flatMap((x) => x.rows ?? []));
  assert.deepEqual(validate(d).filter((i) => i.severity === 'error'), []);
  let bad = addItem(d, 'details', makeItem('field', { x: 0, y: 0 }, { field: 'NoSuchColumn' }));
  bad = addItem(bad, 'details', { ...makeItem('text', { x: 0, y: 0 }), text: '  ' });
  bad = addItem(bad, 'details', { ...makeItem('box', { x: 500, y: 0 }), width: 200 });
  bad = addGroup(bad, '');
  const msgs = validate(bad, fields.length ? fields : [{ name: 'Amount', type: 'number' }]).map((i) => i.message).join('\n');
  assert.match(msgs, /unknown field 'NoSuchColumn'/); assert.match(msgs, /is empty/); assert.match(msgs, /beyond the page width/); assert.match(msgs, /has no field/);
});

test('copy and paste: new ids, offset, original untouched, can target another section', () => {
  const d = sample();
  const refs = detailsRefs(d).slice(0, 2);
  const clip = copyItems(d, refs);
  const a = pasteItems(d, clip, null);
  assert.equal(a.def.sections.details.items.length, d.sections.details.items.length + 2);
  assert.equal(new Set(a.def.sections.details.items.map((i) => i.id)).size, a.def.sections.details.items.length);
  const orig = findItem(d, refs[0]!)!; const copy = findItem(a.def, a.refs[0]!)!;
  assert.equal(copy.x, (orig.x ?? 0) + 10); assert.equal(copy.value, orig.value);
  assert.equal(findItem(d, a.refs[0]!), undefined, 'the original report is unchanged');
  const b = pasteItems(d, clip, 'reportFooter', 0, 0);
  assert.equal(b.refs[0]!.section, 'reportFooter'); assert.ok(findItem(b.def, b.refs[0]!));
  // pasting twice from one clipboard gives distinct items
  const c = pasteItems(a.def, clip, null);
  assert.notEqual(c.refs[0]!.id, a.refs[0]!.id);
});

test('marquee selects items touching the rectangle, any corner order', () => {
  const items = [{ id: 'a', x: 0, y: 0, width: 50, height: 10 }, { id: 'b', x: 100, y: 0, width: 50, height: 10 }, { id: 'c', x: 0, y: 40, width: 50, height: 10 }];
  assert.deepEqual(itemsInRect(items, { x: 120, y: 20 }, { x: 10, y: -5 }), ['a', 'b']);
  assert.deepEqual(itemsInRect(items, { x: 200, y: 200 }, { x: 300, y: 300 }), []);
});

test('conditional rules can be set, changed and removed', () => {
  const d = sample(); const ref = detailsRefs(d)[0]!;
  const a = setConditional(d, ref, [{ expression: 'Amount > 100', style: { color: '#c00', fontWeight: 'bold' } }]);
  assert.equal(findItem(a, ref)!.conditional!.length, 1);
  assert.equal(findItem(d, ref)!.conditional?.length ?? 0, 0, 'the input is not mutated');
  const b = setConditional(a, ref, []);
  assert.equal(findItem(b, ref)!.conditional, undefined);
});

test('page variants toggle on and off', () => {
  let d = setPageVariants(sample(), 'first', true);
  assert.ok(d.sections.firstPageHeader && d.sections.firstPageFooter);
  assert.ok(sectionOrder(d).includes('firstPageHeader'));
  d = setPageVariants(d, 'first', false);
  assert.ok(!d.sections.firstPageHeader && !d.sections.firstPageFooter);
});
