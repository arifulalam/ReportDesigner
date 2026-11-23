import { useEffect, useState, type ReactNode } from 'react';

export function Section({ title, children, open = true }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="psec" open={open}>
      <summary>{title}</summary>
      <div className="psec-body">{children}</div>
    </details>
  );
}

export function Row({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return <label className={`prow${wide ? ' prow-wide' : ''}`}><span className="plabel">{label}</span><span className="pctl">{children}</span></label>;
}

/** Text input that edits locally and commits on every change (parent coalesces history). */
export function Txt({ value, onChange, placeholder, list, testid }: { value: string | undefined; onChange: (v: string) => void; placeholder?: string; list?: string; testid?: string }) {
  return <input className="inp" data-testid={testid} value={value ?? ''} placeholder={placeholder} list={list} onChange={(e) => onChange(e.target.value)} />;
}

export function Area({ value, onChange, rows = 3, testid }: { value: string | undefined; onChange: (v: string) => void; rows?: number; testid?: string }) {
  return <textarea className="inp" data-testid={testid} rows={rows} value={value ?? ''} onChange={(e) => onChange(e.target.value)} spellCheck={false} />;
}

export function Num({ value, onChange, step = 1, min, testid }: { value: number | undefined; onChange: (v: number) => void; step?: number; min?: number; testid?: string }) {
  const [text, setText] = useState(value === undefined ? '' : String(value));
  useEffect(() => { setText(value === undefined ? '' : String(value)); }, [value]);
  return (
    <input className="inp inp-num" type="number" data-testid={testid} step={step} min={min} value={text}
      onChange={(e) => { setText(e.target.value); const n = parseFloat(e.target.value); if (Number.isFinite(n)) onChange(n); }} />
  );
}

export function Pick<T extends string>({ value, options, onChange, testid }: { value: T | undefined; options: readonly (T | { value: T; label: string })[]; onChange: (v: T) => void; testid?: string }) {
  return (
    <select className="inp" data-testid={testid} value={value ?? ''} onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => { const v = typeof o === 'string' ? o : o.value; const l = typeof o === 'string' ? o || '—' : o.label; return <option key={v} value={v}>{l}</option>; })}
    </select>
  );
}

export function Check({ value, onChange, testid }: { value: boolean | undefined; onChange: (v: boolean) => void; testid?: string }) {
  return <input type="checkbox" data-testid={testid} checked={!!value} onChange={(e) => onChange(e.target.checked)} />;
}

export function Toggle({ on, onClick, title, children, testid }: { on: boolean; onClick: () => void; title: string; children: ReactNode; testid?: string }) {
  return <button type="button" data-testid={testid} className={`tgl${on ? ' tgl-on' : ''}`} title={title} aria-pressed={on} onClick={onClick}>{children}</button>;
}
