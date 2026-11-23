import { useEffect, useRef, useState } from 'react';
import type { Engine } from './engine.ts';
import type { DocState } from './state.ts';

export function Preview({ s, engine }: { s: DocState; engine: Engine | null }) {
  const [html, setHtml] = useState('');
  const [err, setErr] = useState('');
  const [ms, setMs] = useState<number | null>(null);
  const seq = useRef(0);
  const def = s.h.present;
  useEffect(() => {
    if (!engine) return;
    const my = ++seq.current;
    const t = setTimeout(async () => {
      const t0 = performance.now();
      try {
        const out = await engine.html({ report: def, data: s.data, parameters: s.params, subreports: s.subreports });
        if (my !== seq.current) return;
        setHtml(out); setErr(''); setMs(Math.round(performance.now() - t0));
      } catch (e) { if (my === seq.current) setErr(String((e as Error).message ?? e)); }
    }, 150);
    return () => clearTimeout(t);
  }, [engine, def, s.data, s.params, s.subreports]);
  return (
    <div className="preview" data-testid="preview">
      {err && <div className="preview-err" data-testid="preview-error">{err}</div>}
      <iframe title="Report preview" data-testid="preview-frame" srcDoc={html} />
      <div className="preview-foot">{engine ? `${engine.name}${ms !== null ? ` · ${ms} ms` : ''}` : 'loading engine…'}</div>
    </div>
  );
}
