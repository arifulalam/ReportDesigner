import { useEffect, useState, type Dispatch } from 'react';
import type { DataSourceDef, ItemType, ParameterDef, ReportDef } from '@rdnext/core';
import { addItem, makeItem, setReportProps, validate, type FieldInfo, type SectionPath } from '@rdnext/designer-model';
import type { Action, DocState } from './state.ts';
import { DRAG_MIME } from './Canvas.tsx';
import { Area, Num, Pick, Row, Section, Txt } from './ui.tsx';

const TOOLS: { type: ItemType; label: string; icon: string }[] = [
  { type: 'text', label: 'Text', icon: 'T' }, { type: 'field', label: 'Field', icon: '{}' }, { type: 'line', label: 'Line', icon: '—' }, { type: 'box', label: 'Box', icon: '▭' },
  { type: 'image', label: 'Image', icon: '▣' }, { type: 'barcode', label: 'Barcode', icon: '|||' }, { type: 'qrcode', label: 'QR code', icon: '▦' }, { type: 'chart', label: 'Chart', icon: '▥' },
  { type: 'sparkline', label: 'Sparkline', icon: '∿' }, { type: 'checkbox', label: 'Checkbox', icon: '☐' }, { type: 'pagebreak', label: 'Page break', icon: '⤓' },
];

/** Where "click to add" puts an item: the selected band, else the details band. */
export function targetBand(s: DocState): SectionPath { return s.band ?? s.sel[0]?.section ?? 'details'; }

function addAt(s: DocState, dispatch: Dispatch<Action>, type: ItemType, field?: string) {
  const path = targetBand(s);
  const sec = s.h.present.sections;
  const count = path === 'details' ? sec.details.items.length : 0;
  const item = makeItem(type, { x: 8 + (count % 6) * 6, y: 2 + (count % 4) * 2 }, { field });
  dispatch({ type: 'edit', fn: (d) => addItem(d, path, item) });
  dispatch({ type: 'select', refs: [{ section: path, id: item.id! }] });
}

export function Toolbox({ s, dispatch, icons }: { s: DocState; dispatch: Dispatch<Action>; icons?: Record<string, string> }) {
  return (
    <div className="tools" data-testid="toolbox">
      {TOOLS.map((t) => (
        <button key={t.type} className="tool" data-testid={`tool-${t.type}`} draggable title={`${t.label} — click to add, or drag onto a section`}
          onDragStart={(e) => { e.dataTransfer.setData(DRAG_MIME, JSON.stringify({ type: t.type })); e.dataTransfer.effectAllowed = 'copy'; }}
          onClick={() => addAt(s, dispatch, t.type)}>
          <span className="tool-icon">{icons?.[t.type] ?? t.icon}</span>{t.label}
        </button>
      ))}
    </div>
  );
}

const SPECIAL: { label: string; value: string }[] = [
  { label: 'Page number', value: 'PageNum()' }, { label: 'Total pages', value: 'TotalPages()' }, { label: 'Today', value: 'Today()' }, { label: 'Now', value: 'Now()' },
];
const AGG = ['Sum', 'Avg', 'Min', 'Max', 'Count'] as const;

export function FieldExplorer({ s, dispatch, fields }: { s: DocState; dispatch: Dispatch<Action>; fields: FieldInfo[] }) {
  const def = s.h.present;
  const addValue = (value: string) => {
    const path = targetBand(s);
    const item = { ...makeItem('field', { x: 8, y: 2 }), value } as ReturnType<typeof makeItem>;
    dispatch({ type: 'edit', fn: (d) => addItem(d, path, item) });
    dispatch({ type: 'select', refs: [{ section: path, id: item.id! }] });
  };
  return (
    <div className="explorer" data-testid="explorer">
      <Section title={`Fields${def.dataSource ? ' · ' + def.dataSource : ''}`}>
        {fields.length === 0 && <p className="hint">No fields yet. Add a data source with sample rows in the Data tab.</p>}
        {fields.map((f) => (
          <div key={f.name} className="field" draggable data-testid={`field-${f.name}`}
            onDragStart={(e) => { e.dataTransfer.setData(DRAG_MIME, JSON.stringify({ type: 'field', field: f.name })); e.dataTransfer.effectAllowed = 'copy'; }}
            onDoubleClick={() => addValue(`{${f.name}}`)} title="Double-click to add, or drag onto a section">
            <span className={`ftype ft-${f.type}`}>{f.type === 'number' ? '#' : f.type === 'date' ? '◷' : f.type === 'boolean' ? '✓' : 'a'}</span>
            <span className="fname">{f.name}</span>
            {f.type === 'number' && (
              <span className="aggs">{AGG.map((a) => <button key={a} className="mini" title={`${a}(${f.name}) in the selected section`} onClick={() => addValue(`${a}(${f.name})`)}>{a}</button>)}</span>
            )}
          </div>
        ))}
      </Section>
      <Section title="Parameters" open={!!def.parameters?.length}>
        {(def.parameters ?? []).map((p) => <div key={p.name} className="field" onDoubleClick={() => addValue(`{${p.name}}`)} title="Double-click to add"><span className="ftype">?</span><span className="fname">{p.name}</span></div>)}
        {!def.parameters?.length && <p className="hint">None. Add parameters in the Data tab.</p>}
      </Section>
      <Section title="Special fields" open={false}>
        {SPECIAL.map((f) => <div key={f.value} className="field" onDoubleClick={() => addValue(f.value)} title="Double-click to add"><span className="ftype">ƒ</span><span className="fname">{f.label}</span></div>)}
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
export function DataPanel({ s, dispatch }: { s: DocState; dispatch: Dispatch<Action> }) {
  const def = s.h.present;
  const [sel, setSel] = useState(def.dataSource ?? def.dataSources[0]?.name ?? '');
  const ds = def.dataSources.find((d) => d.name === sel) ?? def.dataSources[0];
  const setSources = (next: DataSourceDef[], key?: string) => dispatch({ type: 'edit', fn: (d) => setReportProps(d, { dataSources: next }), key });
  const patchDs = (name: string, patch: Partial<DataSourceDef>, k: string) => setSources(def.dataSources.map((d) => (d.name === name ? { ...d, ...patch } : d)), `ds:${name}:${k}`);
  const rowsJson = ds ? JSON.stringify(ds.type === 'inline' ? ds.rows ?? [] : s.data[ds.name] ?? [], null, 1) : '[]';
  const [rowsText, setRowsText] = useState(rowsJson);
  const [rowsErr, setRowsErr] = useState('');
  useEffect(() => { setRowsText(rowsJson); setRowsErr(''); }, [ds?.name, ds?.type]); // eslint-disable-line react-hooks/exhaustive-deps
  const applyRows = (text: string) => {
    setRowsText(text);
    if (!ds) return;
    try {
      const rows = JSON.parse(text);
      if (!Array.isArray(rows)) throw new Error('must be a JSON array of objects');
      setRowsErr('');
      if (ds.type === 'inline') patchDs(ds.name, { rows }, 'rows');
      else dispatch({ type: 'set', patch: { data: { ...s.data, [ds.name]: rows } } });
    } catch (e) { setRowsErr(String((e as Error).message)); }
  };
  const addSource = () => {
    let n = 1; while (def.dataSources.some((d) => d.name === `data${n}`)) n++;
    const name = `data${n}`;
    dispatch({ type: 'edit', fn: (d) => setReportProps(setReportProps(d, { dataSources: [...d.dataSources, { name, type: 'inline', rows: [] }] }), { dataSource: d.dataSource ?? name }) });
    setSel(name);
  };
  const params = def.parameters ?? [];
  const setParams = (next: ParameterDef[], k: string) => dispatch({ type: 'edit', fn: (d) => setReportProps(d, { parameters: next.length ? next : undefined }), key: `par:${k}` });
  return (
    <div className="props" data-testid="data-panel">
      <Section title="Data sources">
        <div className="listrow"><Pick value={ds?.name ?? ''} options={def.dataSources.map((d) => d.name)} onChange={setSel} testid="ds-pick" /><button data-testid="add-ds" onClick={addSource}>+ Add</button></div>
        {ds && <>
          <Row label="Name"><Txt value={ds.name} onChange={(v) => { if (v && !def.dataSources.some((d) => d.name === v && d !== ds)) { const old = ds.name; dispatch({ type: 'edit', fn: (d) => setReportProps(setReportProps(d, { dataSources: d.dataSources.map((x) => x.name === old ? { ...x, name: v } : x) }), { dataSource: d.dataSource === old ? v : d.dataSource }), key: 'ds:name' }); setSel(v); } }} /></Row>
          <Row label="Type"><Pick value={ds.type} options={['inline', 'memory', 'sql', 'json', 'rest', 'graphql']} onChange={(v) => patchDs(ds.name, { type: v }, 'type')} /></Row>
          {(ds.type === 'sql' || ds.type === 'rest' || ds.type === 'json' || ds.type === 'graphql') && <>
            <Row label="Connection" wide><Txt value={ds.connection} onChange={(v) => patchDs(ds.name, { connection: v || undefined }, 'conn')} placeholder="connection name or URL" /></Row>
            <Row label="Query" wide><Area rows={4} value={ds.query} onChange={(v) => patchDs(ds.name, { query: v || undefined }, 'q')} /></Row>
            <p className="hint">Use <code>@Name</code> in SQL to bind report parameters. The host application runs the query; here, preview uses the sample rows below.</p>
          </>}
          <Row label={ds.type === 'inline' ? 'Rows (JSON)' : 'Sample rows (preview only)'} wide><Area testid="rows-json" rows={8} value={rowsText} onChange={applyRows} /></Row>
          {rowsErr && <p className="err">{rowsErr}</p>}
          <button className="danger" onClick={() => { dispatch({ type: 'edit', fn: (d) => setReportProps(setReportProps(d, { dataSources: d.dataSources.filter((x) => x.name !== ds.name) }), { dataSource: d.dataSource === ds.name ? undefined : d.dataSource }) }); setSel(''); }}>Remove source</button>
        </>}
      </Section>
      <Section title="Parameters">
        {params.map((p, i) => (
          <div className="plist" key={i}>
            <div className="listrow">
              <Txt value={p.name} onChange={(v) => setParams(params.map((x, j) => j === i ? { ...x, name: v } : x), 'name' + i)} />
              <Pick value={p.type} options={['string', 'number', 'integer', 'date', 'datetime', 'boolean', 'currency']} onChange={(v) => setParams(params.map((x, j) => j === i ? { ...x, type: v } : x), 'type' + i)} />
              <button className="mini danger" onClick={() => setParams(params.filter((_, j) => j !== i), 'del')}>✕</button>
            </div>
            <Row label="Default"><Txt value={p.defaultValue === undefined ? '' : String(p.defaultValue)} onChange={(v) => setParams(params.map((x, j) => j === i ? { ...x, defaultValue: coerce(v, x.type) } : x), 'def' + i)} /></Row>
            <Row label="List from"><Txt testid={`param-src-${i}`} value={p.dynamicValues?.source} placeholder="data source name (query-backed list)" onChange={(v) => setParams(params.map((x, j) => j !== i ? x : v ? { ...x, dynamicValues: { labelField: '', valueField: '', ...x.dynamicValues, source: v } } : { ...x, dynamicValues: undefined }), 'dsrc' + i)} /></Row>
            {p.dynamicValues && <>
              <Row label="Label field"><Txt testid={`param-label-${i}`} value={p.dynamicValues.labelField} onChange={(v) => setParams(params.map((x, j) => j === i ? { ...x, dynamicValues: { ...x.dynamicValues!, labelField: v } } : x), 'dlab' + i)} /></Row>
              <Row label="Value field"><Txt testid={`param-value-${i}`} value={p.dynamicValues.valueField} onChange={(v) => setParams(params.map((x, j) => j === i ? { ...x, dynamicValues: { ...x.dynamicValues!, valueField: v } } : x), 'dval' + i)} /></Row>
              <Row label="Depends on"><Txt testid={`param-deps-${i}`} value={(p.dynamicValues.dependsOn ?? []).join(', ')} placeholder="Country or Country=CountryCode, ..." onChange={(v) => { const dependsOn = v.split(',').map((x) => x.trim()).filter(Boolean); setParams(params.map((x, j) => j === i ? { ...x, dynamicValues: { ...x.dynamicValues!, dependsOn: dependsOn.length ? dependsOn : undefined } } : x), 'ddep' + i); }} /></Row>
            </>}
            <Row label="Preview value"><Txt testid={`param-${p.name}`} value={s.params[p.name] === undefined ? '' : String(s.params[p.name])} placeholder="(default)" onChange={(v) => dispatch({ type: 'set', patch: { params: { ...s.params, [p.name]: v === '' ? undefined : coerce(v, p.type) } } })} /></Row>
          </div>
        ))}
        <button data-testid="add-param" onClick={() => setParams([...params, { name: `param${params.length + 1}`, type: 'string' }], 'add')}>+ Add parameter</button>
      </Section>
    </div>
  );
}

function coerce(v: string, type: ParameterDef['type']): unknown {
  if (type === 'number' || type === 'integer' || type === 'currency') { const n = parseFloat(v); return Number.isFinite(n) ? n : v; }
  if (type === 'boolean') return v === 'true';
  return v;
}

// ---------------------------------------------------------------------------------------------------------------------
export function JsonPanel({ s, dispatch }: { s: DocState; dispatch: Dispatch<Action> }) {
  const json = JSON.stringify(s.h.present, null, 2);
  const [text, setText] = useState(json);
  const [err, setErr] = useState('');
  useEffect(() => { setText(json); setErr(''); }, [json]);
  return (
    <div className="props" data-testid="json-panel">
      <p className="hint">The whole report definition. Edit anything the designer does not cover yet, then Apply.</p>
      <Area testid="json-text" rows={28} value={text} onChange={setText} />
      {err && <p className="err" data-testid="json-error">{err}</p>}
      <div className="btns"><button data-testid="json-apply" onClick={() => {
        try {
          const next = JSON.parse(text) as ReportDef;
          if (!next || typeof next !== 'object' || !next.sections || !Array.isArray(next.dataSources)) throw new Error('not a report definition (needs "sections" and "dataSources")');
          setErr(''); dispatch({ type: 'edit', fn: () => next });
        } catch (e) { setErr(String((e as Error).message)); }
      }}>Apply</button></div>
    </div>
  );
}

export function Problems({ s, fields }: { s: DocState; fields: FieldInfo[] }) {
  const issues = validate(s.h.present, fields.length ? fields : undefined);
  if (!issues.length) return <div className="problems-bar ok" data-testid="problems">✓ No problems</div>;
  return (
    <details className="problems-bar" data-testid="problems">
      <summary>{issues.filter((i) => i.severity === 'error').length} errors · {issues.filter((i) => i.severity === 'warning').length} warnings</summary>
      <ul>{issues.map((i, k) => <li key={k} className={i.severity}>{i.message}</li>)}</ul>
    </details>
  );
}

export { Num };
