import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ChartItem, ReportDef } from '@rdnext/core';
import { buildChartReport, buildCrosstabReport, buildLabelReport, buildTabularReport, inferFields, LABEL_PRESETS, type Aggregate, type FieldInfo } from '@rdnext/designer-model';
import { Num, Pick, Row, Txt } from './ui.tsx';

export type WizardKind = 'report' | 'crosstab' | 'chart' | 'label';

const KIND_LABEL: Record<WizardKind, string> = { report: 'Report Wizard', crosstab: 'Cross-tab Wizard', chart: 'Chart Wizard', label: 'Label Wizard' };
const KIND_HINT: Record<WizardKind, string> = {
  report: 'A tabular report with a column per field, and an optional group.',
  crosstab: 'One summary table: rows x columns, aggregated into a value.',
  chart: 'One chart, aggregated over the whole report.',
  label: 'A sheet of mailing/product labels, a few fields per label.',
};
const AGGREGATES: Aggregate[] = ['Sum', 'Count', 'Avg', 'Min', 'Max'];
const CHART_TYPES: ChartItem['chartType'][] = ['bar', 'line', 'area', 'pie', 'donut', 'scatter', 'radar', 'funnel', 'gauge', 'histogram', 'waterfall', 'heatmap', 'treemap', 'gantt', 'sankey'];
const SAMPLE_PLACEHOLDER = `[
  { "Region": "EU", "Month": "Jan", "Customer": "Acme", "Amount": 120.5 },
  { "Region": "US", "Month": "Jan", "Customer": "Globex", "Amount": 200 }
]`;

/** The toolbar button + dropdown that pick a wizard kind, styled like the existing Templates menu. */
export function WizardMenuButton({ onPick }: { onPick: (kind: WizardKind) => void }) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  useEffect(() => {
    if (!open) return;
    const place = () => { const r = btnRef.current?.getBoundingClientRect(); if (r) setPos({ top: r.bottom, left: r.left }); };
    place();
    window.addEventListener('resize', place); window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open]);
  return (
    <span className="tplwrap">
      <button ref={btnRef} data-testid="wizards" aria-expanded={open} onClick={() => setOpen((o) => !o)}>Wizards</button>
      {open && createPortal(
        <div className="tplmenu" role="menu" data-testid="wizard-menu" style={{ position: 'fixed', top: pos.top, left: pos.left }}>
          {(['report', 'crosstab', 'chart', 'label'] as WizardKind[]).map((k) => (
            <button key={k} role="menuitem" data-testid={`wizard-${k}`} onClick={() => { setOpen(false); onPick(k); }}>
              <strong>{KIND_LABEL[k]}</strong><span>{KIND_HINT[k]}</span>
            </button>
          ))}
        </div>, document.body)}
    </span>
  );
}

interface WizardDialogProps {
  kind: WizardKind;
  onClose: () => void;
  onCreate: (report: ReportDef, data: Record<string, Record<string, unknown>[]>, fileName: string) => void;
}

/** A two-step modal: step 1 gets a sample data row or two (pasted or typed as JSON) and infers field names/types
 * from them; step 2 asks the few questions specific to the chosen wizard, using those fields as pick lists. */
export function WizardDialog({ kind, onClose, onCreate }: WizardDialogProps) {
  const [step, setStep] = useState<1 | 2>(1);
  const [sampleText, setSampleText] = useState(SAMPLE_PLACEHOLDER);
  const [sampleError, setSampleError] = useState('');
  const [fields, setFields] = useState<FieldInfo[]>([]);
  const [sample, setSample] = useState<Record<string, unknown>[]>([]);
  const [name, setName] = useState(KIND_LABEL[kind]);

  // report + label: which fields, in order
  const [picked, setPicked] = useState<string[]>([]);
  const [groupBy, setGroupBy] = useState('');
  const [presetIdx, setPresetIdx] = useState(0);

  // crosstab + chart
  const [field1, setField1] = useState(''); // rowField / categoryField
  const [field2, setField2] = useState(''); // columnField / seriesField (chart, optional)
  const [valueField, setValueField] = useState('');
  const [aggregate, setAggregate] = useState<Aggregate>('Sum');
  const [chartType, setChartType] = useState<ChartItem['chartType']>('bar');

  function parseSample() {
    try {
      const rows = JSON.parse(sampleText);
      if (!Array.isArray(rows) || !rows.length || typeof rows[0] !== 'object') throw new Error('expected a JSON array of row objects');
      const info = inferFields(rows);
      setSample(rows); setFields(info); setSampleError('');
      setPicked(info.map((f) => f.name));
      setField1(info[0]?.name ?? ''); setField2(info[1]?.name ?? '');
      const numeric = info.find((f) => f.type === 'number');
      setValueField((numeric ?? info[0])?.name ?? '');
      setStep(2);
    } catch (e) { setSampleError((e as Error).message); }
  }

  function toggle(name: string) { setPicked((p) => p.includes(name) ? p.filter((x) => x !== name) : [...p, name]); }

  function finish() {
    const data = { data: sample };
    if (kind === 'report') {
      const report = buildTabularReport({ name, fields: picked.length ? picked : fields.map((f) => f.name), groupBy: groupBy || undefined, sample });
      onCreate(report, data, `${slug(name)}.report.json`);
    } else if (kind === 'crosstab') {
      const report = buildCrosstabReport({ name, rowField: field1, columnField: field2, valueField, aggregate, sample });
      onCreate(report, data, `${slug(name)}.report.json`);
    } else if (kind === 'chart') {
      const report = buildChartReport({ name, chartType, categoryField: field1, valueField, aggregate, seriesField: field2 || undefined, sample });
      onCreate(report, data, `${slug(name)}.report.json`);
    } else {
      const report = buildLabelReport({ name, preset: LABEL_PRESETS[presetIdx]!, lines: picked.length ? picked : fields.map((f) => f.name), sample });
      onCreate(report, data, `${slug(name)}.report.json`);
    }
  }

  const canFinish = kind === 'crosstab' ? !!(field1 && field2 && valueField)
    : kind === 'chart' ? !!(field1 && valueField)
    : picked.length > 0;

  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={KIND_LABEL[kind]} data-testid="wizard-dialog">
        <div className="modal-head"><strong>{KIND_LABEL[kind]}</strong><button className="modal-x" onClick={onClose} aria-label="Close">×</button></div>
        <div className="modal-body">
          {step === 1 && (
            <>
              <p className="muted">Paste a row or two of sample data (JSON array of objects) — it seeds the wizard's field list and becomes the new report's starting sample data.</p>
              <textarea className="inp" rows={8} data-testid="wizard-sample" value={sampleText} onChange={(e) => setSampleText(e.target.value)} spellCheck={false} />
              {sampleError && <p className="err" data-testid="wizard-sample-error">{sampleError}</p>}
            </>
          )}
          {step === 2 && (
            <>
              <Row label="Name"><Txt value={name} onChange={setName} testid="wizard-name" /></Row>
              {(kind === 'report' || kind === 'label') && (
                <>
                  {kind === 'label' && (
                    <Row label="Label size"><Pick value={presetIdx.toString()} options={LABEL_PRESETS.map((p, i) => ({ value: String(i), label: p.name }))} onChange={(v) => setPresetIdx(Number(v))} testid="wizard-preset" /></Row>
                  )}
                  <Row label={kind === 'label' ? 'Lines (top to bottom)' : 'Columns'} wide>
                    <div className="fieldpicks" data-testid="wizard-fields">
                      {fields.map((f) => (
                        <label key={f.name} className="fieldpick"><input type="checkbox" checked={picked.includes(f.name)} onChange={() => toggle(f.name)} />{f.name} <em>{f.type}</em></label>
                      ))}
                    </div>
                  </Row>
                  {kind === 'report' && (
                    <Row label="Group by"><Pick value={groupBy} options={[{ value: '', label: '(none)' }, ...fields.map((f) => ({ value: f.name, label: f.name }))]} onChange={setGroupBy} testid="wizard-groupby" /></Row>
                  )}
                </>
              )}
              {kind === 'crosstab' && (
                <>
                  <Row label="Rows"><Pick value={field1} options={fields.map((f) => f.name)} onChange={setField1} testid="wizard-rowfield" /></Row>
                  <Row label="Columns"><Pick value={field2} options={fields.map((f) => f.name)} onChange={setField2} testid="wizard-colfield" /></Row>
                  <Row label="Value"><Pick value={valueField} options={fields.map((f) => f.name)} onChange={setValueField} testid="wizard-valuefield" /><Pick value={aggregate} options={AGGREGATES} onChange={(v) => setAggregate(v as Aggregate)} testid="wizard-aggregate" /></Row>
                </>
              )}
              {kind === 'chart' && (
                <>
                  <Row label="Chart type"><Pick value={chartType} options={CHART_TYPES} onChange={(v) => setChartType(v as ChartItem['chartType'])} testid="wizard-charttype" /></Row>
                  <Row label="Category"><Pick value={field1} options={fields.map((f) => f.name)} onChange={setField1} testid="wizard-category" /></Row>
                  <Row label="Value"><Pick value={valueField} options={fields.map((f) => f.name)} onChange={setValueField} testid="wizard-valuefield" /><Pick value={aggregate} options={AGGREGATES} onChange={(v) => setAggregate(v as Aggregate)} testid="wizard-aggregate" /></Row>
                  <Row label="Series (optional)"><Pick value={field2} options={[{ value: '', label: '(none)' }, ...fields.map((f) => ({ value: f.name, label: f.name }))]} onChange={setField2} testid="wizard-series" /></Row>
                </>
              )}
            </>
          )}
        </div>
        <div className="modal-foot">
          {step === 2 && <button onClick={() => setStep(1)}>Back</button>}
          <span className="grow" />
          <button onClick={onClose}>Cancel</button>
          {step === 1
            ? <button data-testid="wizard-next" onClick={parseSample}>Next</button>
            : <button data-testid="wizard-finish" disabled={!canFinish} onClick={finish}>Create report</button>}
        </div>
      </div>
    </div>, document.body);
}

function slug(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'report';
}
