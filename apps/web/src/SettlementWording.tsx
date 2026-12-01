import { useEffect, useState } from 'react';
import { api } from './api';
import { PURPLE } from './ui';
import './styles/screens/batch2.css';

/* =============================================================================
 * SETTLEMENT STATEMENT WORDING (M06 WP01.17)
 *
 * The paragraphs printed on the settlement statement, for the council's state
 * (a WA response to orders and requisitions, or a NSW settlement statement).
 * They ship as proposals; the council edits and confirms each one. While any
 * is unconfirmed the printed statement says the wording is a draft.
 * ========================================================================== */
export function SettlementWordingPanel({ canConfig }: { canConfig: boolean }) {
  const [w, setW] = useState<any>(null);
  const [layout, setLayout] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async (l = layout) => { try { setW(await api.settlementWording(l || undefined)); } catch (e: any) { setErr(e.message || String(e)); } };
  useEffect(() => { load(); }, []);
  const save = async (x: any, confirmed: boolean) => { setBusy(true); setErr(null); setMsg(null); try { await api.saveSettlementWording({ id: x.id, heading: x.heading, body: x.body, confirmed }); setMsg(`${x.heading} ${confirmed ? 'saved and confirmed' : 'saved, not confirmed'}.`); await load(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } };
  if (!w) return err ? <div className="lg-err" role="alert">{err}</div> : null;
  const edit = (i: number, k: string, v: string) => { const n = { ...w, sections: w.sections.slice() }; n.sections[i] = { ...n.sections[i], [k]: v }; setW(n); };
  return (
    <div className="lg-p-4 lg-mt-5 lg-settlement-wording__settlement-wording-panel-card">
      <h3 className="lg-fs-lg lg-text-brand lg-settlement-wording__margin-0-0-sp-1">Settlement statement wording</h3>
      <div className="lg-hint lg-mb-3" >The settlement statement is printed from an assessment (Rates apportionment, Settlement statement), laid out for the council's state. These paragraphs are proposed wording for the council to confirm. Until every paragraph is confirmed the printed statement says the wording is a draft.</div>
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-label lg-settlement-wording__max-width-260px">Layout<select className="lg-input" value={layout} onChange={(e) => { setLayout(e.target.value); load(e.target.value); }}><option value="">The council's state ({w.layout})</option><option value="WA">Western Australia</option><option value="NSW">New South Wales</option></select></label>
      {w.sections.map((x: any, i: number) => (
        <div key={x.id} className="lg-pt-3 lg-mt-3 lg-settlement-wording__border-top-1px-solid-grey-50">
          <label className="lg-label">Heading<input className="lg-input" value={x.heading} disabled={!canConfig} onChange={(e) => edit(i, 'heading', e.target.value)} /></label>
          <label className="lg-label">Wording<textarea className="lg-input lg-settlement-wording__min-height-70px" value={x.body} disabled={!canConfig} onChange={(e) => edit(i, 'body', e.target.value)} /></label>
          <div className="lg-flex lg-gap-3 lg-items-center">
            <span className="lg-hint">{x.confirmed ? 'Confirmed by the council' : 'Proposed, not yet confirmed'}</span>
            {canConfig && <button type="button" className="lg-btn" disabled={busy} onClick={() => save(x, true)}>Save and confirm</button>}
            {canConfig && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => save(x, false)}>Save as proposed</button>}
          </div>
        </div>
      ))}
    </div>
  );
}
