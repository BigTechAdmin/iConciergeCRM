import { useEffect, useState } from 'react';
import { aiGovernance } from './api';
import { StatusChip } from './ui';
import { DateInput } from './DateInput';

/* =============================================================================
 * AI GOVERNANCE (the Market Leadership Requirements, ML-44; build 13e).
 * The AI use register, the council's review of each use, how often officers
 * accepted the triage suggestions, and where the provider keeps the data. Shown
 * to administrators (admin.config); for anyone else the card is not drawn.
 * ===========================================================================*/
const errOf = (e: any) => String(e?.message || e);
const pct = (v: number | null) => (v == null ? 'no decisions yet' : `${v}% accepted`);

export function AiGovernanceCard() {
  const [d, setD] = useState<any>(null);
  const [acc, setAcc] = useState<any>(null);
  const [hidden, setHidden] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [form, setForm] = useState<any | null>(null);
  const [res, setRes] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => Promise.all([aiGovernance.register(), aiGovernance.triageAccuracy(90)])
    .then(([r, a]) => { setD(r); setAcc(a); setErr(null); })
    .catch((e) => { if (e?.status === 403) setHidden(true); else setErr(errOf(e)); });
  useEffect(() => { load(); }, []);
  const act = async (fn: () => Promise<any>) => { setBusy(true); setErr(null); try { setD(await fn()); return true; } catch (e) { setErr(errOf(e)); return false; } finally { setBusy(false); } };
  if (hidden) return null;
  return (
    <div className="lg-p-4 lg-mt-4 lg-crm-screens2__triage-queue-box">
      <h3 className="lg-fs-lg lg-crm-screens2__triage-queue-heading">AI governance</h3>
      <div className="lg-fs-md lg-text-muted lg-mb-2">Every place this system uses AI, what is sent, how a person checks what comes back, and the council's own review of each use. For the audit and risk committee.</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!d ? <div className="lg-fs-md">Loading…</div> : <>
        <div className="lg-group-head lg-mt-3">Where the data goes</div>
        <div className="lg-fs-md">{d.provider.text}{d.provider.regionNote ? ` ${d.provider.regionNote}` : ''}</div>
        {!res && <button type="button" className="lg-btn--sm lg-mt-2" onClick={() => setRes({ dataRegion: d.provider.dataRegion, requireAustralia: d.provider.requireAustralia, regionNote: d.provider.regionNote || '' })}>Change where the data goes</button>}
        {res && (
          <div className="lg-rx-form lg-mt-2">
            <label className="lg-label">The provider keeps the data<select className="lg-input" value={res.dataRegion} onChange={(e) => setRes({ ...res, dataRegion: e.target.value })}>
              <option value="au">In Australia</option><option value="overseas">Outside Australia</option><option value="unknown">Not known</option></select></label>
            <label className="lg-label">How the council knows<input className="lg-input" value={res.regionNote} placeholder="Azure OpenAI, Australia East; contract clause 7.2" onChange={(e) => setRes({ ...res, regionNote: e.target.value })} /></label>
            <label className="lg-fs-md lg-rx-form__wide"><input type="checkbox" checked={!!res.requireAustralia} onChange={(e) => setRes({ ...res, requireAustralia: e.target.checked })} /> Only use an Australian-hosted provider (nothing is sent otherwise)</label>
            <div className="lg-rx-form__wide lg-flex lg-gap-2">
              <button type="button" className="lg-btn" disabled={busy} title={busy ? 'Saving…' : undefined} onClick={async () => { if (await act(() => aiGovernance.residency(res))) setRes(null); }}>Save</button>
              <button type="button" className="lg-btn lg-btn--ghost" onClick={() => setRes(null)}>Cancel</button>
            </div>
          </div>
        )}
        <div className="lg-group-head lg-mt-4">The AI use register ({d.reviewed} of {d.uses.length} reviewed in the last year)</div>
        {d.uses.map((u: any) => (
          <div key={u.key} className="lg-ipr-row lg-ipr-row--d0 lg-wrap">
            <div className="lg-state-rules__body">
              <div className="lg-fw-600">{u.name} <StatusChip label={u.active ? 'In use' : u.switchedOn ? 'Not sending' : 'Switched off'} tone={u.active ? 'good' : 'neutral'} />{' '}
                <StatusChip label={u.review && !u.reviewDue ? `Reviewed, ${u.review.risk} risk` : 'Review due'} tone={u.review && !u.reviewDue ? 'good' : 'waiting'} /></div>
              <div className="lg-fs-md">{u.purpose}</div>
              <div className="lg-fs-md"><span className="lg-text-muted">What is sent: </span>{u.sent}</div>
              <div className="lg-fs-md"><span className="lg-text-muted">How a person checks it: </span>{u.humanReview}</div>
              <div className="lg-fs-sm lg-text-muted">{u.logged ? `Used ${u.usedLast90Days || 0} times in the last 90 days, each prompt and reply kept in the AI log.` : 'Not counted in the AI log.'}{u.review ? ` Reviewed by ${u.review.reviewedName}${u.review.reviewedRole ? ` (${u.review.reviewedRole})` : ''} on ${u.review.reviewedOn.split('-').reverse().join('/')}.${u.review.note ? ` ${u.review.note}` : ''}` : ''}</div>
            </div>
            <button type="button" className="lg-btn--sm" onClick={() => setForm({ feature: u.key, name: u.name, reviewedName: '', reviewedRole: '', reviewedOn: new Date().toISOString().slice(0, 10), risk: 'low', note: '' })}>Record a review</button>
            {form?.feature === u.key && (
              <div className="lg-rx-form lg-mt-2 lg-w-full">
                <label className="lg-label">Reviewed by<input className="lg-input" value={form.reviewedName} onChange={(e) => setForm({ ...form, reviewedName: e.target.value })} /></label>
                <label className="lg-label">Their role<input className="lg-input" value={form.reviewedRole} onChange={(e) => setForm({ ...form, reviewedRole: e.target.value })} /></label>
                <label className="lg-label">Reviewed on<DateInput type="date" className="lg-input" value={form.reviewedOn} onChange={(e) => setForm({ ...form, reviewedOn: e.target.value })} /></label>
                <label className="lg-label">Risk<select className="lg-input" value={form.risk} onChange={(e) => setForm({ ...form, risk: e.target.value })}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label>
                <label className="lg-label lg-rx-form__wide">Note<input className="lg-input" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></label>
                <div className="lg-rx-form__wide lg-flex lg-gap-2">
                  <button type="button" className="lg-btn" disabled={busy} title={busy ? 'Saving…' : undefined} onClick={async () => { if (await act(() => aiGovernance.review(form.feature, form))) setForm(null); }}>Save the review</button>
                  <button type="button" className="lg-btn lg-btn--ghost" onClick={() => setForm(null)}>Cancel</button>
                </div>
              </div>
            )}
          </div>
        ))}
        {acc && <>
          <div className="lg-group-head lg-mt-4">Triage accuracy (last {acc.days} days, {acc.decided} decided)</div>
          <table className="lg-rx-table"><thead><tr><th>Suggestion</th><th>From the AI</th><th>From the on-device rules</th></tr></thead>
            <tbody>{['type', 'priority', 'hazard', 'team'].map((f) => (
              <tr key={f}><td>{f === 'type' ? 'Request type' : f === 'priority' ? 'Priority' : f === 'hazard' ? 'Hazard' : 'Team'}</td>
                <td>{pct(acc.bySource.ai[f].acceptedRate)} ({acc.bySource.ai[f].accepted} accepted, {acc.bySource.ai[f].changed} changed)</td>
                <td>{pct(acc.bySource.onDevice[f].acceptedRate)} ({acc.bySource.onDevice[f].accepted} accepted, {acc.bySource.onDevice[f].changed} changed)</td></tr>
            ))}</tbody></table>
          <div className="lg-fs-sm lg-text-muted lg-mt-1">{acc.note}</div>
        </>}
      </>}
    </div>
  );
}
