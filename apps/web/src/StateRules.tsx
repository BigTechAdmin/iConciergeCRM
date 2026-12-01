import { useEffect, useState } from 'react';
import { stateRules } from './api';
import { StatusChip } from './ui';
import { DateInput } from './DateInput';

/* =============================================================================
 * STATE RULES (the Market Leadership Requirements, ML-10 to ML-15; build 13d).
 *
 * What the product assumes for the council's state, area by area: the rating
 * Act and basis, the state levy on the rate notice, the valuation file, the
 * agency unpaid fines go to, the animal law, the records authority and the
 * statement framework. Each area says "Awaiting practitioner check" until the
 * council records who checked it against the law in force, when, and their
 * reference. Another state can be looked at without changing anything.
 * ===========================================================================*/
const errOf = (e: any) => String(e?.message || e);

export function StateRulesCard({ canEdit }: { canEdit: boolean }) {
  const [states, setStates] = useState<any[]>([]);
  const [state, setState] = useState<string>('');
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [form, setForm] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const load = (s?: string) => (s ? stateRules.forState(s) : stateRules.current()).then((x) => { setD(x); setState(x.state); setErr(null); }).catch((e) => setErr(errOf(e)));
  useEffect(() => { stateRules.states().then(setStates).catch(() => {}); load(); }, []);
  const save = async () => {
    setBusy(true); setErr(null);
    try { const x = await stateRules.check(d.state, form.area, form); setD(x); setForm(null); } catch (e) { setErr(errOf(e)); } finally { setBusy(false); }
  };
  const clear = async (area: string) => {
    setBusy(true); setErr(null);
    try { setD(await stateRules.clear(d.state, area)); } catch (e) { setErr(errOf(e)); } finally { setBusy(false); }
  };
  return (
    <div className="lg-p-4 lg-mt-4 lg-crm-screens2__triage-queue-box">
      <h3 className="lg-fs-lg lg-crm-screens2__triage-queue-heading">State rules</h3>
      <div className="lg-fs-md lg-text-muted lg-mb-2">The rules that differ between the states, as this product assumes them for the council's state. Each area is awaiting a practitioner's check until the council records who read it against the law in force. Rates, levies and fees themselves are always the council's own figures, set in their own modules.</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-label lg-mb-3">Show the rules for
        <select className="lg-input" value={state} onChange={(e) => load(e.target.value)}>
          {states.map((s) => <option key={s.state} value={s.state}>{s.name}</option>)}
        </select>
      </label>
      {!d ? <div className="lg-fs-md">Loading…</div> : <>
        <div className="lg-fs-md lg-mb-3">{d.current ? `This council is in ${d.name}.` : `Showing ${d.name}. This council is not in ${d.name}, so nothing here applies to it until its state is changed above in Council Identity.`} {d.checked} of {d.areas.length} areas checked.{!d.hasCouncils ? ' There are no local councils in this jurisdiction.' : ''}</div>
        {d.areas.map((a: any) => (
          <div key={a.key} className="lg-ipr-row lg-ipr-row--d0 lg-wrap">
            <div className="lg-state-rules__body">
              <div className="lg-fw-600">{a.label} <StatusChip label={a.status === 'checked' ? 'Checked' : 'Awaiting practitioner check'} tone={a.status === 'checked' ? 'good' : 'waiting'} /></div>
              {a.rows.map(([k, v]: [string, string]) => <div key={k} className="lg-fs-md"><span className="lg-text-muted">{k}: </span>{v}</div>)}
              <div className="lg-fs-sm lg-text-muted">{a.statusText}{a.check?.note ? ` ${a.check.note}` : ''}</div>
            </div>
            {canEdit && <div className="lg-flex lg-gap-2">
              <button type="button" className="lg-btn--sm" onClick={() => setForm({ area: a.key, label: a.label, checkedName: '', checkedRole: '', checkedOn: new Date().toISOString().slice(0, 10), reference: '', note: '' })}>Record a check</button>
              {a.check && <button type="button" className="lg-btn--sm" disabled={busy} title={busy ? 'Working…' : 'Take the check off, so the area is awaiting a check again'} onClick={() => clear(a.key)}>Clear</button>}
            </div>}
            {form?.area === a.key && (
              <div className="lg-rx-form lg-mt-2 lg-w-full">
                <div className="lg-rx-form__wide lg-fw-600">Record the practitioner's check of {form.label.toLowerCase()}</div>
                <label className="lg-label">Checked by<input className="lg-input" value={form.checkedName} onChange={(e) => setForm({ ...form, checkedName: e.target.value })} /></label>
                <label className="lg-label">Their role<input className="lg-input" value={form.checkedRole} placeholder="Rates Coordinator" onChange={(e) => setForm({ ...form, checkedRole: e.target.value })} /></label>
                <label className="lg-label">Checked on<DateInput type="date" className="lg-input" value={form.checkedOn} onChange={(e) => setForm({ ...form, checkedOn: e.target.value })} /></label>
                <label className="lg-label">Reference<input className="lg-input" value={form.reference} placeholder="File note or record number" onChange={(e) => setForm({ ...form, reference: e.target.value })} /></label>
                <label className="lg-label lg-rx-form__wide">Note<input className="lg-input" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></label>
                <div className="lg-rx-form__wide lg-flex lg-gap-2">
                  <button type="button" className="lg-btn" disabled={busy} title={busy ? 'Saving…' : undefined} onClick={save}>Save the check</button>
                  <button type="button" className="lg-btn lg-btn--ghost" onClick={() => setForm(null)}>Cancel</button>
                </div>
              </div>
            )}
          </div>
        ))}
      </>}
    </div>
  );
}
