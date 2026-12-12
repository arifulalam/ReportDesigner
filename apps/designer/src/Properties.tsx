import { Fragment, type Dispatch } from 'react';
import type { Item, ReportDef, Style } from '@rdnext/core';
import {
  addGroup, align, deleteItems, distribute, duplicateItems, findItem, getSection, removeGroup, removeSection, reorder, sectionLabel, setConditional, setItemRect, setPageVariants,
  setPageSetup, setReportProps, setSectionProps, updateGroup, updateItem, validate, type AlignMode, type FieldInfo, type ItemRef, type SectionPath,
} from '@rdnext/designer-model';
import { emptyReport, type Action, type DocState } from './state.ts';
import { Area, Check, Num, Pick, Row, Section, Toggle, Txt } from './ui.tsx';

interface P { s: DocState; dispatch: Dispatch<Action>; fields: FieldInfo[] }

/** report.pos with some fields changed; undefined values are dropped and an empty object becomes no `pos` at all */
function posWith(def: ReportDef, patch: Partial<NonNullable<ReportDef['pos']>>): ReportDef['pos'] {
  const merged = { ...def.pos, ...patch };
  for (const k of Object.keys(merged) as (keyof typeof merged)[]) if (merged[k] === undefined) delete merged[k];
  return Object.keys(merged).length ? merged : undefined;
}

export function Properties({ s, dispatch, fields }: P) {
  const def = s.h.present;
  if (s.sel.length === 1) { const it = findItem(def, s.sel[0]!); if (it) return <ItemProps item={it} refItem={s.sel[0]!} {...{ s, dispatch, fields }} />; }
  if (s.sel.length > 1) return <MultiProps {...{ s, dispatch, fields }} />;
  if (s.band) return <BandProps path={s.band} {...{ s, dispatch, fields }} />;
  return <ReportProps {...{ s, dispatch, fields }} />;
}

const edit = (dispatch: Dispatch<Action>, fn: (d: ReportDef) => ReportDef, key?: string) => dispatch({ type: 'edit', fn, key });

function FieldList({ fields }: { fields: FieldInfo[] }) {
  return <datalist id="fieldlist">{fields.map((f) => <option key={f.name} value={`{${f.name}}`} />)}</datalist>;
}

// ---------------------------------------------------------------------------------------------------------------------
function ItemProps({ item, refItem, s, dispatch, fields }: P & { item: Item; refItem: ItemRef }) {
  const key = (k: string) => `i:${refItem.id}:${k}`;
  const set = (patch: Record<string, unknown>, k: string) => edit(dispatch, (d) => updateItem(d, refItem, patch), key(k));
  const rect = (patch: Partial<{ x: number; y: number; width: number; height: number }>, k: string) => edit(dispatch, (d) => setItemRect(d, refItem, patch), key(k));
  const st: Style = item.style ?? {};
  const setStyle = (patch: Style, k: string) => set({ style: patch }, `s:${k}`);
  const bold = st.fontWeight === 'bold' || (typeof st.fontWeight === 'number' && st.fontWeight >= 600);
  const textual = item.type === 'text' || item.type === 'field' || item.type === 'checkbox' || item.type === 'richtext';
  const problems = validate(def0(s), fields).filter((p) => p.itemId === item.id);
  return (
    <div className="props" data-testid="props-item">
      <h3>{item.type}</h3>
      <FieldList fields={fields} />
      <Section title="Position & size">
        <div className="grid4">
          <Row label="X"><Num testid="p-x" value={item.x} step={0.5} onChange={(v) => rect({ x: v }, 'x')} /></Row>
          <Row label="Y"><Num testid="p-y" value={item.y} step={0.5} onChange={(v) => rect({ y: v }, 'y')} /></Row>
          <Row label="W"><Num testid="p-w" value={item.width} step={0.5} min={1} onChange={(v) => rect({ width: v }, 'w')} /></Row>
          <Row label="H"><Num testid="p-h" value={item.height} step={0.5} min={1} onChange={(v) => rect({ height: v }, 'h')} /></Row>
        </div>
        <div className="btns">
          <button onClick={() => edit(dispatch, (d) => reorder(d, refItem, 'front'))}>Bring to front</button>
          <button onClick={() => edit(dispatch, (d) => reorder(d, refItem, 'back'))}>Send to back</button>
        </div>
      </Section>
      <Section title="Content">
        {item.type === 'text' && <Row label="Text" wide><Area testid="p-text" value={item.text} onChange={(v) => set({ text: v }, 'text')} /></Row>}
        {item.type === 'field' && <>
          <Row label="Value" wide><Txt testid="p-value" list="fieldlist" value={item.value} onChange={(v) => set({ value: v }, 'value')} placeholder="{Field} or Sum(Amount)" /></Row>
          <Row label="Scope"><Txt value={item.aggregateScope} onChange={(v) => set({ aggregateScope: v || undefined }, 'scope')} placeholder="report / group name" /></Row>
        </>}
        {(item.type === 'barcode' || item.type === 'qrcode') && <>
          <Row label="Value" wide><Txt testid="p-value" list="fieldlist" value={item.value} onChange={(v) => set({ value: v }, 'value')} /></Row>
          {item.type === 'barcode' && <Row label="Symbology"><Pick value={item.symbology} options={['code128', 'code39', 'ean13']} onChange={(v) => set({ symbology: v }, 'sym')} /></Row>}
        </>}
        {item.type === 'checkbox' && <Row label="Value" wide><Txt list="fieldlist" value={item.value} onChange={(v) => set({ value: v }, 'value')} /></Row>}
        {item.type === 'image' && <>
          <Row label="Source" wide><Txt testid="p-image-source" value={item.source} onChange={(v) => set({ source: v }, 'src')} placeholder="data: URI, base64 or {Field}" /></Row>
          <Row label="File" wide>
            <input type="file" data-testid="p-image-file" accept="image/png,image/jpeg" onChange={(e) => {
              const f = e.target.files?.[0]; e.target.value = '';
              if (!f) return;
              const r = new FileReader();
              r.onload = () => set({ source: String(r.result) }, 'src');
              r.readAsDataURL(f);
            }} />
          </Row>
          <Row label="Note" wide><span className="hint">The picture is stored inside the report as a data: URI (PNG or JPEG). Keep it small.</span></Row>
          <Row label="Sizing"><Pick value={item.sizing} options={['clip', 'fit', 'stretch', 'fitProportional']} onChange={(v) => set({ sizing: v }, 'sizing')} /></Row>
        </>}
        {item.type === 'line' && <Row label="Direction"><Pick value={item.direction ?? 'horizontal'} options={['horizontal', 'vertical']} onChange={(v) => set({ direction: v }, 'dir')} /></Row>}
        {item.type === 'chart' && <>
          <Row label="Type"><Pick testid="p-charttype" value={item.chartType} options={['bar', 'line', 'area', 'pie', 'donut', 'radar', 'funnel', 'gauge', 'waterfall', 'heatmap', 'treemap', 'scatter', 'histogram', 'gantt', 'sankey']} onChange={(v) => set({ chartType: v }, 'ct')} /></Row>
          {item.chartType === 'gauge' && <>
            <Row label="Gauge min"><Num testid="p-gauge-min" value={item.min} onChange={(v) => set({ min: v }, 'gmin')} /></Row>
            <Row label="Gauge max"><Num testid="p-gauge-max" value={item.max} onChange={(v) => set({ max: v }, 'gmax')} /></Row>
          </>}
          {item.chartType === 'gantt' && <Row label="End" wide><Txt testid="p-gantt-end" value={item.endExpression} onChange={(v) => set({ endExpression: v || undefined }, 'gend')} placeholder="Max(EndDate); Value is the start" /></Row>}
          {item.chartType === 'sankey' && <Row label="Target"><Pick testid="p-sankey-target" value={item.targetField ?? ''} options={['', ...fields.map((f) => f.name)]} onChange={(v) => set({ targetField: v || undefined }, 'stgt')} /></Row>}
          <Row label="Category"><Pick testid="p-chart-category" value={item.categoryField} options={['', ...fields.map((f) => f.name)]} onChange={(v) => set({ categoryField: v }, 'cat')} /></Row>
          <Row label="Series"><Pick value={item.seriesField ?? ''} options={['', ...fields.map((f) => f.name)]} onChange={(v) => set({ seriesField: v || undefined }, 'ser')} /></Row>
          <Row label="Value" wide><Txt value={item.valueExpression} onChange={(v) => set({ valueExpression: v }, 'val')} placeholder="Sum(Amount)" /></Row>
          <Row label="Title" wide><Txt value={item.title} onChange={(v) => set({ title: v || undefined }, 'title')} /></Row>
        </>}
        {item.type === 'richtext' && <Row label="HTML" wide><Area value={item.html} rows={4} onChange={(v) => set({ html: v }, 'html')} /></Row>}
        {item.type === 'sparkline' && <>
          <Row label="Value"><Pick value={item.valueField} options={['', ...fields.map((f) => f.name)]} onChange={(v) => set({ valueField: v }, 'vf')} /></Row>
          <Row label="Style"><Pick value={item.sparkType ?? 'line'} options={['line', 'bar', 'winloss']} onChange={(v) => set({ sparkType: v }, 'st')} /></Row>
        </>}
        {item.type === 'crosstab' && <CrosstabEditor item={item} fields={fields} set={set} />}
        {item.type === 'subreport' && <SubreportEditor item={item} s={s} dispatch={dispatch} set={set} />}
      </Section>
      {textual && item.type !== 'richtext' && (
        <Section title="Font & text">
          <Row label="Family"><Txt testid="p-font" list="fontlist" value={st.fontFamily} onChange={(v) => setStyle({ fontFamily: v }, 'ff')} placeholder="default" /></Row>
          <datalist id="fontlist">{['sans-serif', 'serif', 'monospace', 'Helvetica', 'Times', 'Courier'].map((f) => <option key={f} value={f} />)}</datalist>
          <Row label="Size"><Num testid="p-size" value={st.fontSize} step={0.5} min={1} onChange={(v) => setStyle({ fontSize: v }, 'fs')} /></Row>
          <div className="btns">
            <Toggle testid="p-bold" on={bold} title="Bold" onClick={() => setStyle({ fontWeight: bold ? 'normal' : 'bold' }, 'fw')}><b>B</b></Toggle>
            <Toggle on={st.fontStyle === 'italic'} title="Italic" onClick={() => setStyle({ fontStyle: st.fontStyle === 'italic' ? 'normal' : 'italic' }, 'fi')}><i>I</i></Toggle>
            <Toggle on={st.textDecoration === 'underline'} title="Underline" onClick={() => setStyle({ textDecoration: st.textDecoration === 'underline' ? 'none' : 'underline' }, 'td')}><u>U</u></Toggle>
            <span className="sep" />
            {(['left', 'center', 'right'] as const).map((a) => <Toggle key={a} testid={`p-align-${a}`} on={(st.horizontalAlign ?? 'left') === a} title={`Align ${a}`} onClick={() => setStyle({ horizontalAlign: a }, 'ha')}>{a === 'left' ? '⇤' : a === 'center' ? '↔' : '⇥'}</Toggle>)}
          </div>
          <Row label="Vertical"><Pick value={st.verticalAlign ?? 'top'} options={['top', 'middle', 'bottom']} onChange={(v) => setStyle({ verticalAlign: v }, 'va')} /></Row>
          {item.type === 'field' && <>
            <Row label="Format"><Txt testid="p-format" list="fmtlist" value={st.format} onChange={(v) => setStyle({ format: v }, 'fmt')} placeholder="#,##0.00 / yyyy-MM-dd" /></Row>
            <datalist id="fmtlist">{['#,##0.00', '#,##0', '0.0%', 'yyyy-MM-dd', 'dd/MM/yyyy', 'dd MMM yyyy'].map((f) => <option key={f} value={f} />)}</datalist>
          </>}
        </Section>
      )}
      <Section title="Colour & border" open={!textual}>
        <Row label="Text"><input type="color" value={st.color ?? '#000000'} onChange={(e) => setStyle({ color: e.target.value }, 'color')} /></Row>
        <Row label="Fill">
          <input type="color" data-testid="p-fill" value={st.backgroundColor ?? '#ffffff'} onChange={(e) => setStyle({ backgroundColor: e.target.value }, 'bg')} />
          {st.backgroundColor && <button className="mini" onClick={() => setStyle({ backgroundColor: undefined }, 'bg')}>clear</button>}
        </Row>
        <BorderRow st={st} setStyle={setStyle} />
      </Section>
      <Section title="Conditions" open={false}>
        <Row label="Hide if" wide><Txt testid="p-suppress" value={item.suppressIf} onChange={(v) => set({ suppressIf: v || undefined }, 'sup')} placeholder="expression, e.g. Amount < 0" /></Row>
        {item.type === 'field' && <Row label="Repeats" wide><label className="chk" title="Hide the value when it is the same as in the previous row (restarts at every group header)"><input type="checkbox" data-testid="p-suppress-dup" checked={!!item.suppressIfDuplicated} onChange={(e) => set({ suppressIfDuplicated: e.target.checked || undefined }, 'dup')} />Hide if same as previous row</label></Row>}
      </Section>
      <Section title="Hyperlink" open={!!item.link}>
        <Row label="Link to" wide><Txt testid="p-link" value={item.link} onChange={(v) => set({ link: v || undefined }, 'link')} placeholder="https://example.com/orders/{OrderId} or mailto:{Email}" /></Row>
      </Section>
      <Section title="Drill-through" open={!!item.drill}>
        <Row label="Report" wide><Txt testid="p-drill-report" value={item.drill?.report} onChange={(v) => set({ drill: v ? { ...item.drill, report: v } : undefined }, 'drill')} placeholder="target report name, e.g. orders" /></Row>
        {item.drill && <Row label="Parameters" wide><Txt testid="p-drill-params" value={Object.entries(item.drill.parameters ?? {}).map(([k, v]) => `${k}=${v}`).join('; ')} onChange={(v) => { const parameters = Object.fromEntries(v.split(';').map((x) => x.trim()).filter((x) => x.includes('=')).map((x) => [x.slice(0, x.indexOf('=')).trim(), x.slice(x.indexOf('=') + 1).trim()] as [string, string]).filter(([k]) => k)); set({ drill: { ...item.drill!, parameters: Object.keys(parameters).length ? parameters : undefined } }, 'drillp'); }} placeholder="Customer={Customer}; Year=2026" /></Row>}
        {item.drill && <Row label="Viewer URL" wide><Txt testid="p-drill-base" value={item.drill.base} onChange={(v) => set({ drill: { ...item.drill!, base: v || undefined } }, 'drillb')} placeholder="/viewer/{report} (default ?report={report})" /></Row>}
      </Section>
      <Section title="Toggle visibility" open={!!item.toggle || !!item.id}>
        <Row label="Item id" wide><Txt testid="p-item-id" value={item.id} onChange={(v) => set({ id: v || undefined }, 'iid')} placeholder="name other items can toggle, e.g. details" /></Row>
        <Row label="Switch for" wide><Txt testid="p-toggle-target" value={item.toggle?.target} onChange={(v) => set({ toggle: v ? { ...item.toggle, target: v } : undefined }, 'tg')} placeholder="id of the item this one shows/hides" /></Row>
        {item.toggle && <Row label="Starts" wide><label className="chk"><input type="checkbox" data-testid="p-toggle-open" checked={item.toggle.startHidden === false} onChange={(e) => set({ toggle: { ...item.toggle!, startHidden: e.target.checked ? false : undefined } }, 'tgo')} />Target starts visible</label></Row>}
      </Section>
      <Section title="Conditional formatting" open={!!item.conditional?.length}>
        <Rules rules={item.conditional ?? []} onChange={(r, k) => edit(dispatch, (d) => setConditional(d, refItem, r), key(k))} />
      </Section>
      {problems.length > 0 && <ul className="problems">{problems.map((p, i) => <li key={i} className={p.severity}>{p.message}</li>)}</ul>}
      <div className="btns">
        <button onClick={() => { const r = duplicateItems(s.h.present, [refItem]); dispatch({ type: 'edit', fn: () => r.def }); dispatch({ type: 'select', refs: r.refs }); }}>Duplicate</button>
        <button className="danger" data-testid="p-delete" onClick={() => { edit(dispatch, (d) => deleteItems(d, [refItem])); dispatch({ type: 'select', refs: [], band: refItem.section }); }}>Delete</button>
      </div>
    </div>
  );
}
const def0 = (s: DocState) => s.h.present;

function BorderRow({ st, setStyle }: { st: Style; setStyle: (p: Style, k: string) => void }) {
  const b = st.border && typeof st.border === 'object' && !('top' in st.border) ? (st.border as { style?: string; width?: number; color?: string }) : undefined;
  const put = (p: Record<string, unknown>) => setStyle({ border: { style: 'solid', width: 1, color: '#000000', ...b, ...p } as never }, 'border');
  return <>
    <Row label="Border"><Pick value={(b?.style as 'none') ?? 'none'} options={['none', 'solid', 'dashed', 'dotted', 'double']} onChange={(v) => v === 'none' ? setStyle({ border: undefined }, 'border') : put({ style: v })} /></Row>
    {b && <div className="grid2"><Row label="Width"><Num value={b.width ?? 1} step={0.5} min={0.25} onChange={(v) => put({ width: v })} /></Row><Row label="Colour"><input type="color" value={b.color ?? '#000000'} onChange={(e) => put({ color: e.target.value })} /></Row></div>}
  </>;
}

// ---------------------------------------------------------------------------------------------------------------------
function MultiProps({ s, dispatch }: P) {
  const refs = s.sel;
  const same = refs.every((r) => r.section === refs[0]!.section);
  const al = (m: AlignMode, label: string) => <button key={m} disabled={!same} onClick={() => edit(dispatch, (d) => align(d, refs, m))}>{label}</button>;
  return (
    <div className="props" data-testid="props-multi">
      <h3>{refs.length} items</h3>
      <Section title="Align">
        <div className="btns">{al('left', 'Left')}{al('centerH', 'Centre')}{al('right', 'Right')}{al('top', 'Top')}{al('middle', 'Middle')}{al('bottom', 'Bottom')}</div>
        <div className="btns">
          <button disabled={!same || refs.length < 3} onClick={() => edit(dispatch, (d) => distribute(d, refs, 'horizontal'))}>Distribute horizontally</button>
          <button disabled={!same || refs.length < 3} onClick={() => edit(dispatch, (d) => distribute(d, refs, 'vertical'))}>Distribute vertically</button>
        </div>
        {!same && <p className="hint">Alignment works within one section.</p>}
      </Section>
      <Section title="Style (all selected)">
        <Row label="Size"><Num onChange={(v) => edit(dispatch, (d) => refs.reduce((acc, r) => updateItem(acc, r, { style: { fontSize: v } }), d), 'multi:fs')} value={undefined} step={0.5} min={1} /></Row>
        <div className="btns"><button onClick={() => edit(dispatch, (d) => refs.reduce((acc, r) => updateItem(acc, r, { style: { fontWeight: 'bold' } }), d))}>Bold</button><button onClick={() => edit(dispatch, (d) => refs.reduce((acc, r) => updateItem(acc, r, { style: { fontWeight: 'normal' } }), d))}>Normal</button></div>
      </Section>
      <div className="btns">
        <button onClick={() => { const r = duplicateItems(s.h.present, refs); dispatch({ type: 'edit', fn: () => r.def }); dispatch({ type: 'select', refs: r.refs }); }}>Duplicate</button>
        <button className="danger" onClick={() => { edit(dispatch, (d) => deleteItems(d, refs)); dispatch({ type: 'select', refs: [] }); }}>Delete</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
function BandProps({ path, s, dispatch }: P & { path: SectionPath }) {
  const def = s.h.present;
  const sec = getSection(def, path);
  if (!sec) return <ReportProps {...{ s, dispatch, fields: [] }} />;
  const set = (patch: Record<string, unknown>, k: string) => edit(dispatch, (d) => setSectionProps(d, path, patch), `b:${path}:${k}`);
  return (
    <div className="props" data-testid="props-band">
      <h3>{sectionLabel(def, path)}</h3>
      <Section title="Section">
        <Row label="Height"><Num testid="p-bandh" value={sec.height} min={4} onChange={(v) => set({ height: v }, 'h')} /></Row>
        <Row label="Can grow"><Check value={sec.canGrow} onChange={(v) => set({ canGrow: v }, 'cg')} /></Row>
        <Row label="Can shrink"><Check value={sec.canShrink} onChange={(v) => set({ canShrink: v }, 'cs')} /></Row>
        <Row label="Keep together"><Check value={sec.keepTogether} onChange={(v) => set({ keepTogether: v }, 'kt')} /></Row>
        <Row label="New page before"><Check value={sec.newPageBefore} onChange={(v) => set({ newPageBefore: v }, 'npb')} /></Row>
        <Row label="New page after"><Check value={sec.newPageAfter} onChange={(v) => set({ newPageAfter: v }, 'npa')} /></Row>
        <Row label="Bookmark" wide><Txt testid="p-bookmark" value={sec.bookmark} onChange={(v) => set({ bookmark: v || undefined }, 'bm')} placeholder="{Customer} — link target and PDF outline entry" /></Row>
        <Row label="Print at bottom"><Check testid="p-bottom" value={sec.printAtBottom} onChange={(v) => set({ printAtBottom: v }, 'pab')} /></Row>
        <Row label="Underlay following"><Check testid="p-underlay" value={sec.underlayFollowing} onChange={(v) => set({ underlayFollowing: v }, 'ulf')} /></Row>
        <Row label="Hide if" wide><Txt value={sec.suppressIf} onChange={(v) => set({ suppressIf: v || undefined }, 'sup')} placeholder="expression" /></Row>
      </Section>
      {path !== 'details' && <div className="btns"><button className="danger" onClick={() => { edit(dispatch, (d) => removeSection(d, path)); dispatch({ type: 'select', refs: [], band: null }); }}>Remove section</button></div>}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
const INTERVALS = ['each value', 'hour', 'day', 'week', 'month', 'quarter', 'year', 'number range', 'first letters'] as const;
type GroupInterval = NonNullable<import('@rdnext/core').GroupDef['interval']>;
function intervalKey(iv: GroupInterval | undefined): (typeof INTERVALS)[number] {
  if (!iv) return 'each value';
  if (iv.unit) return iv.unit;
  return iv.size !== undefined ? 'number range' : iv.chars !== undefined ? 'first letters' : 'each value';
}
function intervalFrom(key: (typeof INTERVALS)[number], prev: GroupInterval | undefined): GroupInterval | undefined {
  if (key === 'each value') return undefined;
  if (key === 'number range') return { size: prev?.size ?? 100 };
  if (key === 'first letters') return { chars: prev?.chars ?? 1 };
  return { unit: key };
}

function ReportProps({ s, dispatch, fields }: P) {
  const def = s.h.present;
  const ps = def.pageSetup ?? {};
  const m = ps.margins ?? { top: 36, right: 36, bottom: 36, left: 36 };
  const names = fields.map((f) => f.name);
  const pset = (patch: Record<string, unknown>, k: string) => edit(dispatch, (d) => setPageSetup(d, patch), `ps:${k}`);
  const rset = (patch: Record<string, unknown>, k: string) => edit(dispatch, (d) => setReportProps(d, patch), `r:${k}`);
  const sort = def.sort ?? [];
  return (
    <div className="props" data-testid="props-report">
      <h3>Report</h3>
      <Section title="General">
        <Row label="Name"><Txt testid="p-name" value={def.name} onChange={(v) => rset({ name: v }, 'name')} /></Row>
        <Row label="Data source"><Pick value={def.dataSource ?? ''} options={['', ...def.dataSources.map((d) => d.name)]} onChange={(v) => rset({ dataSource: v || undefined }, 'ds')} /></Row>
        <Row label="Filter" wide><Txt value={def.filter} onChange={(v) => rset({ filter: v || undefined }, 'filter')} placeholder="record selection, e.g. Amount > 500" /></Row>
      </Section>
      <Section title="Culture">
        {(['locale', 'currency', 'timeZone'] as const).map((k) => (
          <Row key={k} label={k === 'timeZone' ? 'Time zone' : k === 'locale' ? 'Locale' : 'Currency'}>
            <Txt testid={`r-${k === 'timeZone' ? 'tz' : k}`} value={def.culture?.[k]} placeholder={k === 'locale' ? 'en, en-IN, bn, hi, de, fr' : k === 'currency' ? 'USD, BDT, INR, EUR' : 'Asia/Dhaka, +05:30'}
              onChange={(v) => { const c = { ...def.culture, [k]: v || undefined }; const any = c.locale || c.currency || c.timeZone; rset({ culture: any ? c : undefined }, 'culture'); }} />
          </Row>
        ))}
      </Section>
      <Section title="Receipt printer (ESC/POS)">
        <Row label="Columns"><Num testid="r-pos-cols" value={def.pos?.columns} min={16} onChange={(v) => rset({ pos: posWith(def, { columns: v }) }, 'pos-columns')} /></Row>
        <Row label="Cut paper"><Check testid="r-pos-cut" value={def.pos?.cut ?? true} onChange={(v) => rset({ pos: posWith(def, { cut: v ? undefined : false }) }, 'pos-cut')} /></Row>
        <Row label="Open cash drawer"><Check testid="r-pos-drawer" value={def.pos?.drawer ?? false} onChange={(v) => rset({ pos: posWith(def, { drawer: v || undefined }) }, 'pos-drawer')} /></Row>
        <Row label="Print graphics and Bangla as bitmaps"><Check testid="r-pos-raster" value={def.pos?.raster !== 'off'} onChange={(v) => rset({ pos: posWith(def, { raster: v ? undefined : 'off' }) }, 'pos-raster')} /></Row>
      </Section>
      <Section title="Label printer (ZPL/EPL)">
        <Row label="Printer DPI"><Pick testid="r-label-dpi" value={String(def.label?.dpi ?? 203)} options={['203', '300']}
          onChange={(v) => rset({ label: Number(v) === 203 ? undefined : { dpi: Number(v) } }, 'label-dpi')} /></Row>
      </Section>
      <Section title="Page">
        <Row label="Size"><Pick testid="p-pagesize" value={ps.size ?? 'A4'} options={['A4', 'A3', 'Letter', 'Legal']} onChange={(v) => pset({ size: v }, 'size')} /></Row>
        <Row label="Orientation"><Pick testid="p-orient" value={ps.orientation ?? 'portrait'} options={['portrait', 'landscape']} onChange={(v) => pset({ orientation: v }, 'or')} /></Row>
        <Row label="Columns"><Num testid="p-cols" value={ps.columns?.count ?? 1} min={1} onChange={(v) => pset({ columns: v > 1 ? { ...ps.columns, count: Math.floor(v) } : undefined }, 'cols')} /></Row>
        {(ps.columns?.count ?? 1) > 1 && <Row label="Fill order"><Pick testid="p-coldir" value={ps.columns?.direction ?? 'across'} options={['across', 'down']} onChange={(v) => pset({ columns: { ...ps.columns!, direction: v === 'down' ? 'down' : undefined } }, 'coldir')} /></Row>}
        {(ps.columns?.count ?? 1) > 1 && <Row label="Column gap"><Num testid="p-colgap" value={ps.columns?.gap ?? 0} min={0} onChange={(v) => pset({ columns: { ...ps.columns!, gap: v > 0 ? v : undefined } }, 'colgap')} /></Row>}
        <Row label="Different first page"><Check testid="p-firstpage" value={!!def.sections.firstPageHeader || !!def.sections.firstPageFooter} onChange={(v) => edit(dispatch, (d) => setPageVariants(d, 'first', v))} /></Row>
        <Row label="Different even pages"><Check testid="p-evenpage" value={!!def.sections.evenPageHeader || !!def.sections.evenPageFooter} onChange={(v) => edit(dispatch, (d) => setPageVariants(d, 'even', v))} /></Row>
        <Row label="Mirror margins"><Check testid="p-mirror" value={ps.mirrorMargins} onChange={(v) => pset({ mirrorMargins: v || undefined }, 'mirror')} /></Row>
        <div className="grid4">
          {(['top', 'right', 'bottom', 'left'] as const).map((k) => <Row key={k} label={k[0]!.toUpperCase()}><Num value={m[k]} min={0} onChange={(v) => pset({ margins: { ...m, [k]: v } }, 'm' + k)} /></Row>)}
        </div>
      </Section>
      <Section title="Grouping">
        {(def.groups ?? []).map((g, i) => (
          <Fragment key={i}>
          <div className="listrow">
            <Pick value={g.field} options={['', ...names, ...(g.field && !names.includes(g.field) ? [g.field] : [])]} onChange={(v) => edit(dispatch, (d) => updateGroup(d, i, { field: v, name: v }))} />
            <Pick value={g.sort ?? 'asc'} options={['asc', 'desc']} onChange={(v) => edit(dispatch, (d) => updateGroup(d, i, { sort: v }))} />
            <Pick testid={`g-interval-${i}`} value={intervalKey(g.interval)} options={INTERVALS} onChange={(v) => edit(dispatch, (d) => updateGroup(d, i, { interval: intervalFrom(v, g.interval) }))} />
            {(g.interval?.size !== undefined || g.interval?.chars !== undefined) && <Num testid={`g-interval-n-${i}`} value={g.interval.size ?? g.interval.chars} min={1} onChange={(v) => edit(dispatch, (d) => updateGroup(d, i, { interval: g.interval!.size !== undefined ? { size: v } : { chars: Math.max(1, Math.floor(v)) } }))} />}
            <label className="mini" title="Repeat this group's header at the top of every page the group continues onto"><input type="checkbox" data-testid={`g-repeat-${i}`} checked={!!g.repeatHeader} onChange={(e) => edit(dispatch, (d) => updateGroup(d, i, { repeatHeader: e.target.checked ? true : undefined }))} />↻</label>
            <label className="mini" title="Each new instance of this group starts on a new page and restarts the page numbers"><input type="checkbox" data-testid={`g-reset-${i}`} checked={!!g.resetPageNumber} onChange={(e) => edit(dispatch, (d) => updateGroup(d, i, { resetPageNumber: e.target.checked ? true : undefined }))} />#1</label>
            <button className="mini danger" title="Remove group" onClick={() => edit(dispatch, (d) => removeGroup(d, i))}>✕</button>
          </div>
          <div className="listrow" title="Keep only groups where the condition is true; order or cut groups by an aggregate of their rows">
            <Txt testid={`g-having-${i}`} placeholder="Keep if… Sum(Amount) > 1000" value={g.having} onChange={(v) => edit(dispatch, (d) => updateGroup(d, i, { having: v || undefined }))} />
            <Txt testid={`g-sortby-${i}`} placeholder="Order by… Sum(Amount)" value={g.sortBy?.aggregate} onChange={(v) => edit(dispatch, (d) => updateGroup(d, i, { sortBy: v ? { aggregate: v, ...(g.sortBy?.direction ? { direction: g.sortBy.direction } : {}) } : undefined }))} />
            {g.sortBy && <Pick testid={`g-sortdir-${i}`} value={g.sortBy.direction ?? 'asc'} options={['asc', 'desc']} onChange={(v) => edit(dispatch, (d) => updateGroup(d, i, { sortBy: { ...g.sortBy!, direction: v } }))} />}
            <Num testid={`g-topn-${i}`} value={g.topN?.n ?? 0} min={0} onChange={(v) => edit(dispatch, (d) => updateGroup(d, i, { topN: v >= 1 ? { ...g.topN, n: Math.floor(v), aggregate: g.topN?.aggregate ?? 'Sum(' + (names[0] ?? 'x') + ')' } : undefined }))} />
            {g.topN && <Txt testid={`g-topagg-${i}`} placeholder="Top by…" value={g.topN.aggregate} onChange={(v) => edit(dispatch, (d) => updateGroup(d, i, { topN: { ...g.topN!, aggregate: v } }))} />}
            {g.topN && <Txt testid={`g-topother-${i}`} placeholder="Others label" value={g.topN.otherLabel} onChange={(v) => edit(dispatch, (d) => updateGroup(d, i, { topN: { ...g.topN!, otherLabel: v || undefined } }))} />}
          </div>
          </Fragment>
        ))}
        <button data-testid="add-group" disabled={!names.length} onClick={() => edit(dispatch, (d) => addGroup(d, names.find((n) => !d.groups?.some((g) => g.field === n)) ?? names[0]!))}>+ Group by…</button>
      </Section>
      <Section title="Running totals">
        {(def.runningTotals ?? []).map((rt, i, all) => {
          const upd = (patch: Record<string, unknown>) => {
            const next = all.map((x, j) => (j === i ? { ...x, ...patch } : x)).map((x) => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined && v !== '')));
            rset({ runningTotals: next.length ? next : undefined }, 'rt');
          };
          return (
            <Fragment key={i}>
              <div className="listrow">
                <Txt testid={`rt-name-${i}`} placeholder="Name" value={rt.name} onChange={(v) => upd({ name: v })} />
                <Txt testid={`rt-value-${i}`} placeholder="Amount or Qty * Price" value={rt.value} onChange={(v) => upd({ value: v })} />
                <Pick testid={`rt-op-${i}`} value={rt.op ?? 'sum'} options={['sum', 'count', 'avg', 'min', 'max', 'distinctcount']} onChange={(v) => upd({ op: v === 'sum' ? undefined : v })} />
                <button className="mini danger" title="Remove running total" onClick={() => rset({ runningTotals: all.length > 1 ? all.filter((_, j) => j !== i) : undefined }, 'rt')}>✕</button>
              </div>
              <div className="listrow" title={`Use it as {RunningTotal("${rt.name}")}`}>
                <Txt testid={`rt-when-${i}`} placeholder="Only when…" value={rt.when} onChange={(v) => upd({ when: v })} />
                <Pick testid={`rt-reset-${i}`} value={rt.resetGroup ?? ''} options={['', ...(def.groups ?? []).map((g) => g.name ?? g.field)]} onChange={(v) => upd({ resetGroup: v })} />
                <Txt testid={`rt-resetwhen-${i}`} placeholder="Reset when…" value={rt.resetWhen} onChange={(v) => upd({ resetWhen: v })} />
              </div>
            </Fragment>
          );
        })}
        <button data-testid="add-rt" onClick={() => rset({ runningTotals: [...(def.runningTotals ?? []), { name: `RT${(def.runningTotals?.length ?? 0) + 1}`, value: names[0] ?? '' }] }, 'rt')}>+ Running total</button>
      </Section>
      <Section title="Script hooks">
        {(() => {
          const sset = (patch: Record<string, string | undefined>) => {
            const next = { ...def.scripts, ...patch };
            const any = next.onReportStart || next.onDetailFormat || next.onReportEnd;
            rset({ scripts: any ? next : undefined }, 'scripts');
          };
          return (
            <>
              <div title='Runs once before the report header; one or more ;-separated statements, e.g. SetVar("Total", value) to seed a variable'>
                <Row label="On report start" wide><Area testid="r-script-start" rows={2} value={def.scripts?.onReportStart} onChange={(v) => sset({ onReportStart: v || undefined })} /></Row>
              </div>
              <div title='Runs once per detail row, before the row is laid out; read the running value back with GetVar("Name")'>
                <Row label="On each detail" wide><Area testid="r-script-detail" rows={2} value={def.scripts?.onDetailFormat} onChange={(v) => sset({ onDetailFormat: v || undefined })} /></Row>
              </div>
              <div title="Runs once before the report footer, after every row has been processed">
                <Row label="On report end" wide><Area testid="r-script-end" rows={2} value={def.scripts?.onReportEnd} onChange={(v) => sset({ onReportEnd: v || undefined })} /></Row>
              </div>
            </>
          );
        })()}
      </Section>
      <Section title="Sorting">
        {sort.map((r, i) => (
          <div className="listrow" key={i}>
            <Pick value={r.field} options={['', ...names, ...(r.field && !names.includes(r.field) ? [r.field] : [])]} onChange={(v) => rset({ sort: sort.map((x, j) => j === i ? { ...x, field: v } : x) }, 'sort')} />
            <Pick value={r.direction ?? 'asc'} options={['asc', 'desc']} onChange={(v) => rset({ sort: sort.map((x, j) => j === i ? { ...x, direction: v } : x) }, 'sort')} />
            <button className="mini danger" onClick={() => rset({ sort: sort.length > 1 ? sort.filter((_, j) => j !== i) : undefined }, 'sort')}>✕</button>
          </div>
        ))}
        <button disabled={!names.length} onClick={() => rset({ sort: [...sort, { field: names[0]!, direction: 'asc' }] }, 'sort')}>+ Sort by…</button>
      </Section>
    </div>
  );
}

type Rule = { expression: string; style: Style };

/** Style overrides applied when an expression is true; later matching rules win. */
function Rules({ rules, onChange }: { rules: Rule[]; onChange: (r: Rule[], k: string) => void }) {
  const patch = (i: number, p: Partial<Rule> | { style: Style }, k: string) => onChange(rules.map((r, j) => (j === i ? { ...r, ...p } : r)), `rule${i}:${k}`);
  return (
    <div data-testid="rules">
      {rules.map((r, i) => {
        const bold = r.style.fontWeight === 'bold';
        const clean = (st: Style): Style => Object.fromEntries(Object.entries(st).filter(([, v]) => v !== undefined)) as Style;
        return (
          <div className="rule" key={i}>
            <Txt testid={`rule-expr-${i}`} value={r.expression} onChange={(v) => patch(i, { expression: v }, 'expr')} placeholder="when… e.g. Amount > 1000" />
            <div className="rule-row">
              <span className="plabel">Text</span>
              <input type="color" data-testid={`rule-color-${i}`} value={r.style.color ?? '#000000'} onChange={(e) => patch(i, { style: { ...r.style, color: e.target.value } }, 'color')} />
              <span className="plabel">Fill</span>
              <input type="color" data-testid={`rule-fill-${i}`} value={r.style.backgroundColor ?? '#ffffff'} onChange={(e) => patch(i, { style: { ...r.style, backgroundColor: e.target.value } }, 'fill')} />
              <label><input type="checkbox" data-testid={`rule-bold-${i}`} checked={bold} onChange={(e) => patch(i, { style: clean({ ...r.style, fontWeight: e.target.checked ? 'bold' : undefined }) }, 'bold')} /> bold</label>
              <button className="mini danger" data-testid={`rule-del-${i}`} onClick={() => onChange(rules.filter((_, j) => j !== i), 'del')}>remove</button>
            </div>
          </div>
        );
      })}
      <button data-testid="add-rule" onClick={() => onChange([...rules, { expression: '', style: { color: '#c00000' } }], 'add')}>+ Add rule</button>
    </div>
  );
}

type SetFn = (patch: Record<string, unknown>, k: string) => void;

function CrosstabEditor({ item, fields, set }: { item: Extract<Item, { type: 'crosstab' }>; fields: FieldInfo[]; set: SetFn }) {
  const names = ['', ...fields.map((f) => f.name)];
  const dim = (kind: 'rows' | 'columns', title: string) => {
    const list = item[kind];
    return (
      <div data-testid={`xt-${kind}`}>
        <div className="plabel">{title}</div>
        {list.map((d, i) => (
          <div className="rule-row" key={i}>
            <Pick testid={`xt-${kind}-${i}`} value={d.field} options={names} onChange={(v) => set({ [kind]: list.map((x, j) => (j === i ? { ...x, field: v } : x)) }, `${kind}${i}`)} />
            <Txt value={d.label} placeholder="label" onChange={(v) => set({ [kind]: list.map((x, j) => (j === i ? { ...x, label: v || undefined } : x)) }, `${kind}${i}l`)} />
            <button className="mini danger" onClick={() => set({ [kind]: list.filter((_, j) => j !== i) }, `${kind}del`)}>×</button>
          </div>
        ))}
        <button data-testid={`xt-add-${kind}`} onClick={() => set({ [kind]: [...list, { field: fields[0]?.name ?? '' }] }, `${kind}add`)}>+ {title}</button>
      </div>
    );
  };
  return (
    <>
      {dim('rows', 'Row field')}
      {dim('columns', 'Column field')}
      <div data-testid="xt-values">
        <div className="plabel">Values</div>
        {item.values.map((v, i) => (
          <div className="rule-row" key={i}>
            <Txt testid={`xt-value-${i}`} value={v.expression} placeholder="Sum(Amount)" onChange={(x) => set({ values: item.values.map((y, j) => (j === i ? { ...y, expression: x } : y)) }, `v${i}`)} />
            <Txt value={v.label} placeholder="label" onChange={(x) => set({ values: item.values.map((y, j) => (j === i ? { ...y, label: x || undefined } : y)) }, `v${i}l`)} />
            <button className="mini danger" onClick={() => set({ values: item.values.filter((_, j) => j !== i) }, 'vdel')}>×</button>
          </div>
        ))}
        <button data-testid="xt-add-value" onClick={() => set({ values: [...item.values, { expression: 'Sum(Amount)' }] }, 'vadd')}>+ Value</button>
      </div>
    </>
  );
}

function SubreportEditor({ item, s, dispatch, set }: { item: Extract<Item, { type: 'subreport' }>; s: DocState; dispatch: Dispatch<Action>; set: SetFn }) {
  const keys = Object.keys(s.subreports);
  const ref = typeof item.report === 'string' ? item.report : '';
  const inline = typeof item.report !== 'string';
  const known = ref !== '' && keys.includes(ref);
  const links = item.links ?? [];
  const subParams = known ? (s.subreports[ref]!.parameters ?? []).map((p) => p.name) : [];
  const setLinks = (next: { parameter: string; expression: string }[], k: string) => set({ links: next.length ? next : undefined }, k);
  const create = () => {
    let n = 1; while (s.subreports[`subreport${n}.subreport.json`]) n++;
    const key = `subreport${n}.subreport.json`;
    const fresh = { ...emptyReport(), name: `Subreport ${n}`, sections: { details: { height: 14, items: [] } } } as ReportDef;
    dispatch({ type: 'set', patch: { subreports: { ...s.subreports, [key]: fresh } } });
    set({ report: key }, 'ref');
  };
  return (
    <>
      {inline ? <p className="hint">This subreport is embedded in the report (edit it in the JSON view).</p> : (
        <Row label="Report" wide>
          <Pick testid="sub-ref" value={ref} options={['', ...keys, ...(ref && !known ? [ref] : [])]} onChange={(v) => set({ report: v }, 'ref')} />
        </Row>
      )}
      {!inline && ref !== '' && !known && <p className="hint warn">'{ref}' is not among the subreports loaded in the designer.</p>}
      <div className="btns">
        {!inline && <button data-testid="sub-new" onClick={create}>New subreport</button>}
        {!inline && !s.parent && <button data-testid="sub-open" disabled={!known} onClick={() => dispatch({ type: 'openSub', key: ref })}>Edit subreport…</button>}
      </div>
      <div className="plabel">Parameter links</div>
      <datalist id="subparams">{subParams.map((n) => <option key={n} value={n} />)}</datalist>
      {links.map((l, i) => (
        <div className="rule-row" key={i}>
          <Txt testid={`sub-link-param-${i}`} list="subparams" value={l.parameter} placeholder="parameter" onChange={(v) => setLinks(links.map((x, j) => (j === i ? { ...x, parameter: v } : x)), `lp${i}`)} />
          <Txt testid={`sub-link-expr-${i}`} value={l.expression} placeholder="Groups.Region" onChange={(v) => setLinks(links.map((x, j) => (j === i ? { ...x, expression: v } : x)), `le${i}`)} />
          <button className="mini danger" onClick={() => setLinks(links.filter((_, j) => j !== i), 'ldel')}>×</button>
        </div>
      ))}
      <button data-testid="sub-add-link" onClick={() => setLinks([...links, { parameter: subParams.find((n) => !links.some((l) => l.parameter === n)) ?? '', expression: '' }], 'ladd')}>+ Link</button>
      <label className="prow"><span className="plabel">On demand</span><input type="checkbox" checked={!!item.onDemand} onChange={(e) => set({ onDemand: e.target.checked || undefined }, 'od')} /></label>
    </>
  );
}
