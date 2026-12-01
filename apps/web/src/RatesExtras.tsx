import { useEffect, useState } from 'react';
import { api } from './api';
import { DateInput } from './DateInput';
import { fmtDate, fmtMoney } from './ui';

/* =============================================================================
 * ON THE ASSESSMENT: INTEREST HOLDS, PART OF THE LAND EXEMPT, LINKED
 * ASSESSMENTS AND SPLITTING (the Lockhart demonstration, 12 November).
 *
 * Each panel reads its own data and says plainly what it changes. Every action
 * is checked by the server against the officer's own permissions; an officer
 * without them sees the panel and is told so if they try.
 * ===========================================================================*/

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const errOf = (e: any) => String(e?.message || e || 'That did not work.');

/** Interest holds on one assessment, or (allAssessments) the council-wide interest free periods. */
export function InterestHoldsPanel({ assessmentId, allAssessments = false, onChanged }: { assessmentId?: string; allAssessments?: boolean; onChanged?: () => void }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [form, setForm] = useState<{ fromDate: string; toDate: string; days: string; reason: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.interestHolds(allAssessments ? undefined : assessmentId).then(setRows).catch((e) => { setErr(errOf(e)); setRows([]); });
  useEffect(() => { load(); }, [assessmentId, allAssessments]);
  const add = async () => {
    if (!form) return;
    setBusy(true); setErr(null);
    try {
      await api.addInterestHold({ assessmentId: allAssessments ? undefined : assessmentId, allAssessments, fromDate: form.fromDate || undefined,
        toDate: form.toDate || undefined, days: form.toDate ? undefined : Number(form.days) || undefined, reason: form.reason });
      setForm(null); await load(); onChanged?.();
    } catch (e) { setErr(errOf(e)); } finally { setBusy(false); }
  };
  const cancel = async (id: string) => { setErr(null); try { await api.cancelInterestHold(id); await load(); onChanged?.(); } catch (e) { setErr(errOf(e)); } };
  return (
    <div className="lg-rx-panel">
      <p className="lg-fs-md lg-text-muted lg-m-0">
        {allAssessments
          ? 'An interest free period for every assessment, for example a grace period after the due date or a period the council has resolved not to charge. The interest run leaves these days out.'
          : 'Switch interest off on this assessment for a period, with the reason, for example after a split from the Valuer General’s supplementary list to give another 30 days to pay. The interest run leaves these days out.'}
      </p>
      {err && <div className="lg-err lg-mt-2" role="alert">{err}</div>}
      {rows && rows.length > 0 && (
        <table className="lg-rx-table">
          <thead><tr><th>From</th><th>To</th><th>Applies to</th><th>Reason</th><th>Status</th><th><span className="lg-sr-only">Actions</span></th></tr></thead>
          <tbody>
            {rows.map((h) => (
              <tr key={h.id}>
                <td>{fmtDate(h.fromDate)}</td><td>{fmtDate(h.toDate)}</td>
                <td>{h.allAssessments ? 'Every assessment' : `Assessment ${h.assessmentNumber}`}</td>
                <td>{h.reason}</td>
                <td>{h.cancelledAt ? 'Cancelled' : h.inForce ? 'In force' : 'Set'}</td>
                <td>{!h.cancelledAt && (h.allAssessments === allAssessments) && <button type="button" className="lg-btn lg-btn--ghost lg-fs-sm" onClick={() => cancel(h.id)}>Cancel</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rows && rows.length === 0 && !form && <div className="lg-fs-md lg-mt-2">No interest holds. Interest is charged as usual.</div>}
      {!form && <button type="button" className="lg-btn lg-btn--ghost lg-mt-2" onClick={() => setForm({ fromDate: today(), toDate: '', days: '30', reason: '' })}>{allAssessments ? '+ Add an interest free period' : '+ Switch interest off for a period'}</button>}
      {form && (
        <div className="lg-rx-form">
          <label className="lg-label">From<DateInput className="lg-input" type="date" value={form.fromDate} onChange={(e) => setForm({ ...form, fromDate: e.target.value })} /></label>
          <label className="lg-label">To (or leave blank and give days)<DateInput className="lg-input" type="date" value={form.toDate} onChange={(e) => setForm({ ...form, toDate: e.target.value })} /></label>
          <label className="lg-label">Days<input className="lg-input" inputMode="numeric" value={form.days} disabled={form.toDate !== ''} title={form.toDate !== '' ? 'The hold ends on the date given.' : undefined} onChange={(e) => setForm({ ...form, days: e.target.value })} /></label>
          <label className="lg-label lg-rx-form__wide">Reason<input className="lg-input" value={form.reason} placeholder="For example: Split from VG supplementary list, 30 more days to pay" onChange={(e) => setForm({ ...form, reason: e.target.value })} /></label>
          <div className="lg-rx-form__wide lg-flex lg-gap-2">
            <button type="button" className="lg-btn" onClick={add} title={busy ? 'Saving the hold.' : undefined} disabled={busy === true}>Save the hold</button>
            <button type="button" className="lg-btn lg-btn--ghost" onClick={() => setForm(null)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Part of the land exempt, for example under a conservation agreement. */
export function PartExemptPanel({ assessmentId, onChanged }: { assessmentId: string; onChanged?: () => void }) {
  const [v, setV] = useState<any | null>(null);
  const [form, setForm] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.partExempt(assessmentId).then(setV).catch((e) => setErr(errOf(e)));
  useEffect(() => { load(); }, [assessmentId]);
  const save = async (clear = false) => {
    setErr(null);
    try { await api.savePartExempt(assessmentId, clear ? { clear: true } : form); setForm(null); await load(); onChanged?.(); } catch (e) { setErr(errOf(e)); }
  };
  if (!v) return <div className="lg-rx-panel lg-fs-md">{err || 'Loading…'}</div>;
  return (
    <div className="lg-rx-panel">
      <p className="lg-fs-md lg-text-muted lg-m-0">
        Part of this land taken out of the rates, for example the area under a conservation agreement. The ad valorem rate is charged on the rest at the next levy
        or when charges are raised again. Which law applies, and what share qualifies, is the council&rsquo;s to confirm.
      </p>
      {err && <div className="lg-err lg-mt-2" role="alert">{err}</div>}
      {v.percent ? (
        <div className="lg-mt-2 lg-fs-md">
          <b>{v.percent}%</b> of the land is exempt{v.basis === 'conservation_agreement' ? ' under a conservation agreement' : ''}
          {v.areaHa != null && v.totalAreaHa != null ? ` (${v.areaHa} ha of ${v.totalAreaHa} ha)` : ''}{v.reference ? `, reference ${v.reference}` : ''}{v.fromDate ? `, from ${fmtDate(v.fromDate)}` : ''}.
          {' '}The rate is charged on {fmtMoney(v.valueRated)} of the {fmtMoney(v.rateableValue)} rateable value.
        </div>
      ) : (!form && <div className="lg-mt-2 lg-fs-md">None. The whole rateable value is rated.</div>)}
      {!form && (
        <div className="lg-flex lg-gap-2 lg-mt-2">
          <button type="button" className="lg-btn lg-btn--ghost" onClick={() => setForm({ basis: v.basis || 'conservation_agreement', areaHa: v.areaHa ?? '', totalAreaHa: v.totalAreaHa ?? '', percent: v.percent ?? '', reference: v.reference || '', fromDate: v.fromDate || today() })}>{v.percent ? 'Change' : '+ Record part of the land as exempt'}</button>
          {v.percent && <button type="button" className="lg-btn lg-btn--ghost" onClick={() => save(true)}>Remove</button>}
        </div>
      )}
      {form && (
        <div className="lg-rx-form">
          <label className="lg-label">Why<select className="lg-input" value={form.basis} onChange={(e) => setForm({ ...form, basis: e.target.value })}><option value="conservation_agreement">Conservation agreement</option><option value="other">Other</option></select></label>
          <label className="lg-label">Area exempt (ha)<input className="lg-input" inputMode="decimal" value={form.areaHa} onChange={(e) => setForm({ ...form, areaHa: e.target.value, percent: '' })} /></label>
          <label className="lg-label">Whole area (ha)<input className="lg-input" inputMode="decimal" value={form.totalAreaHa} onChange={(e) => setForm({ ...form, totalAreaHa: e.target.value, percent: '' })} /></label>
          <label className="lg-label">Or the share exempt (%)<input className="lg-input" inputMode="decimal" value={form.percent} onChange={(e) => setForm({ ...form, percent: e.target.value })} /></label>
          <label className="lg-label">Agreement reference<input className="lg-input" value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} /></label>
          <label className="lg-label">From<DateInput className="lg-input" type="date" value={form.fromDate} onChange={(e) => setForm({ ...form, fromDate: e.target.value })} /></label>
          <div className="lg-rx-form__wide lg-flex lg-gap-2">
            <button type="button" className="lg-btn" onClick={() => save(false)}>Save</button>
            <button type="button" className="lg-btn lg-btn--ghost" onClick={() => setForm(null)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** The group of linked assessments this one is in, and one payment shared across them. */
export function LinkedAssessmentsPanel({ assessmentId, assessmentNumber, onChanged }: { assessmentId: string; assessmentNumber?: string; onChanged?: () => void }) {
  const [g, setG] = useState<any | null | undefined>(undefined);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ name: string; allocation: string; members: Array<{ id: string; label: string }> } | null>(null);
  const [q, setQ] = useState(''); const [found, setFound] = useState<any[]>([]);
  const [pay, setPay] = useState<{ amount: string; tenderType: string; reference: string; plan?: any; done?: any } | null>(null);
  const load = () => api.assessmentGroupFor(assessmentId).then((r) => setG(r && !r.none ? r : null)).catch((e) => { setErr(errOf(e)); setG(null); });
  useEffect(() => { load(); }, [assessmentId]);
  useEffect(() => {
    if (!editing || q.trim().length < 2) { setFound([]); return; }
    const t = setTimeout(() => { api.assessments({ assessment_number: q.trim() }).then((r) => setFound(r.rows || [])).catch(() => setFound([])); }, 250);
    return () => clearTimeout(t);
  }, [q, !!editing]);
  const startEdit = () => setEditing(g
    ? { name: g.name, allocation: g.allocation, members: g.members.map((m: any) => ({ id: m.id, label: `${m.assessmentNumber}${m.ratepayer ? `, ${m.ratepayer}` : ''}` })) }
    : { name: '', allocation: 'proportional', members: [{ id: assessmentId, label: assessmentNumber || 'This assessment' }] });
  const save = async () => {
    if (!editing) return; setErr(null);
    try { await api.saveAssessmentGroup({ id: g?.id, name: editing.name, allocation: editing.allocation, assessmentIds: editing.members.map((m) => m.id) }); setEditing(null); await load(); onChanged?.(); }
    catch (e) { setErr(errOf(e)); }
  };
  const unlink = async () => { if (!g) return; setErr(null); try { await api.deleteAssessmentGroup(g.id); await load(); onChanged?.(); } catch (e) { setErr(errOf(e)); } };
  const plan = async () => { if (!pay || !g) return; setErr(null); try { const p = await api.planGroupPayment(g.id, Number(pay.amount)); setPay({ ...pay, plan: p }); } catch (e) { setErr(errOf(e)); } };
  const take = async () => {
    if (!pay || !g) return; setErr(null);
    try { const d = await api.payGroup(g.id, { amount: Number(pay.amount), tenderType: pay.tenderType, reference: pay.reference }); setPay({ ...pay, done: d }); await load(); onChanged?.(); }
    catch (e) { setErr(errOf(e)); }
  };
  if (g === undefined) return <div className="lg-rx-panel lg-fs-md">Loading&hellip;</div>;
  return (
    <div className="lg-rx-panel">
      <p className="lg-fs-md lg-text-muted lg-m-0">
        Assessments held by one family or business in different names (a partner, a company, a super fund) can be linked, so one payment is shared across them:
        one receipt on each assessment it pays.
      </p>
      {err && <div className="lg-err lg-mt-2" role="alert">{err}</div>}
      {!editing && g && (
        <div className="lg-mt-2">
          <div className="lg-fs-md"><b>{g.name}</b>, {g.members.length} assessments, {fmtMoney(g.totalBalance)} owing in all. A payment is shared {g.allocation === 'oldest_first' ? 'oldest debt first' : 'in proportion to what each owes'}.</div>
          <table className="lg-rx-table">
            <thead><tr><th>Assessment</th><th>Address</th><th>Ratepayer</th><th className="lg-text-right">Balance</th></tr></thead>
            <tbody>{g.members.map((m: any) => <tr key={m.id}><td>{m.assessmentNumber}</td><td>{m.address || ''}</td><td>{m.ratepayer || ''}</td><td className="lg-text-right">{fmtMoney(m.balance)}</td></tr>)}</tbody>
          </table>
        </div>
      )}
      {!editing && !g && <div className="lg-mt-2 lg-fs-md">Not linked with any other assessment.</div>}
      {!editing && !pay && (
        <div className="lg-flex lg-gap-2 lg-mt-2 lg-wrap">
          <button type="button" className="lg-btn lg-btn--ghost" onClick={startEdit}>{g ? 'Change the linked assessments' : '+ Link with other assessments'}</button>
          {g && <button type="button" className="lg-btn lg-btn--ghost" onClick={() => setPay({ amount: '', tenderType: 'cash', reference: '' })}>Take one payment for the group</button>}
          {g && <button type="button" className="lg-btn lg-btn--ghost" onClick={unlink}>Unlink them all</button>}
        </div>
      )}
      {editing && (
        <div className="lg-rx-form">
          <label className="lg-label lg-rx-form__wide">Name of the group<input className="lg-input" value={editing.name} placeholder="For example: Smith family farms" onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></label>
          <label className="lg-label">Share a payment<select className="lg-input" value={editing.allocation} onChange={(e) => setEditing({ ...editing, allocation: e.target.value })}><option value="proportional">In proportion to what each owes</option><option value="oldest_first">Oldest debt first</option></select></label>
          <label className="lg-label">Add an assessment (type its number)<input className="lg-input" value={q} onChange={(e) => setQ(e.target.value)} /></label>
          {found.length > 0 && (
            <div className="lg-rx-form__wide lg-rx-found">
              {found.slice(0, 8).map((r: any) => {
                const label = `${r.assessment_number || r.assessmentNumber}${r.ratepayer ? `, ${r.ratepayer}` : ''}${r.address ? `, ${r.address}` : ''}`;
                const id = r.id;
                return <button key={id} type="button" className="lg-btn lg-btn--ghost lg-fs-sm" disabled={editing.members.some((m) => m.id === id)} title={editing.members.some((m) => m.id === id) ? 'Already in the group.' : undefined}
                  onClick={() => { setEditing({ ...editing, members: [...editing.members, { id, label }] }); setQ(''); }}>+ {label}</button>;
              })}
            </div>
          )}
          <div className="lg-rx-form__wide">
            {editing.members.map((m) => (
              <div key={m.id} className="lg-flex lg-items-center lg-gap-2 lg-fs-md">
                <span>{m.label}</span>
                {m.id !== assessmentId && <button type="button" className="lg-btn lg-btn--ghost lg-fs-sm" onClick={() => setEditing({ ...editing, members: editing.members.filter((x) => x.id !== m.id) })}>Remove</button>}
              </div>
            ))}
          </div>
          <div className="lg-rx-form__wide lg-flex lg-gap-2">
            <button type="button" className="lg-btn" onClick={save}>Save the group</button>
            <button type="button" className="lg-btn lg-btn--ghost" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </div>
      )}
      {pay && g && (
        <div className="lg-rx-form">
          <label className="lg-label">Amount paid ($)<input className="lg-input" inputMode="decimal" value={pay.amount} onChange={(e) => setPay({ amount: e.target.value, tenderType: pay.tenderType, reference: pay.reference })} /></label>
          <label className="lg-label">How it was paid<select className="lg-input" value={pay.tenderType} onChange={(e) => setPay({ ...pay, tenderType: e.target.value, plan: undefined })}>
            {['cash', 'cheque', 'eftpos', 'card', 'bpay', 'eft', 'money_order', 'other'].map((t) => <option key={t} value={t}>{t === 'eft' ? 'EFT' : t === 'bpay' ? 'BPAY' : t === 'eftpos' ? 'EFTPOS' : t.replace('_', ' ')}</option>)}
          </select></label>
          <label className="lg-label">Reference<input className="lg-input" value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} /></label>
          {pay.plan && !pay.done && (
            <div className="lg-rx-form__wide">
              <div className="lg-fs-md lg-mb-1">This is how {fmtMoney(pay.plan.amount)} will be shared{pay.plan.overpaid > 0 ? `, including ${fmtMoney(pay.plan.overpaid)} paid in advance` : ''}:</div>
              <table className="lg-rx-table"><tbody>{pay.plan.lines.map((l: any) => <tr key={l.assessmentId}><td>{l.assessmentNumber}</td><td>{l.ratepayer || ''}</td><td className="lg-text-right">{fmtMoney(l.amount)}</td></tr>)}</tbody></table>
            </div>
          )}
          {pay.done && <div className="lg-rx-form__wide lg-banner" role="status">Receipted: {pay.done.receipts.map((r: any) => `${r.receiptNumber} (${r.assessmentNumber}, ${fmtMoney(r.amount)})`).join('; ')}.</div>}
          <div className="lg-rx-form__wide lg-flex lg-gap-2">
            {!pay.plan && <button type="button" className="lg-btn" onClick={plan}>Show how it is shared</button>}
            {pay.plan && !pay.done && <button type="button" className="lg-btn" onClick={take}>Receipt it</button>}
            <button type="button" className="lg-btn lg-btn--ghost" onClick={() => setPay(null)}>{pay.done ? 'Close' : 'Cancel'}</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Split this assessment: some of its parcels move to a new assessment. */
export function SplitAssessmentPanel({ assessmentId, onChanged }: { assessmentId: string; onChanged?: () => void }) {
  const [p, setP] = useState<any | null>(null);
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<string[]>([]);
  const [value, setValue] = useState(''); const [hold, setHold] = useState('30'); const [reason, setReason] = useState(''); const [address, setAddress] = useState('');
  const [err, setErr] = useState<string | null>(null); const [done, setDone] = useState<any | null>(null);
  useEffect(() => { if (open && !p) api.splitPreview(assessmentId).then(setP).catch((e) => setErr(errOf(e))); }, [open]);
  const run = async () => {
    setErr(null);
    try {
      const r = await api.splitAssessment(assessmentId, { parcelIds: pick, newRateableValue: value === '' ? undefined : Number(value), holdInterestDays: Number(hold) || 0, reason, newAddress: address || undefined });
      setDone(r); setOpen(false); onChanged?.();
    } catch (e) { setErr(errOf(e)); }
  };
  return (
    <div className="lg-rx-panel">
      <p className="lg-fs-md lg-text-muted lg-m-0">
        Move some of this assessment&rsquo;s parcels to a new assessment, on the rating side, for example four parcels under one assessment becoming two. The owners come across,
        the rateable value is shared (by land area, or as you set it), and both can have interest switched off for a period. What has already been raised stays on this assessment.
      </p>
      {err && <div className="lg-err lg-mt-2" role="alert">{err}</div>}
      {done && <div className="lg-banner lg-mt-2" role="status">Split. New assessment {done.newAssessmentNumber} has {done.parcelsMoved} parcel{done.parcelsMoved === 1 ? '' : 's'} and a rateable value of {fmtMoney(done.newRateableValue)}; this assessment keeps {fmtMoney(done.oldRateableValue)}.{done.interestHoldDays ? ` Interest is off on both for ${done.interestHoldDays} days.` : ''} Raise the new assessment&rsquo;s charges, or adjust by supplementary levy, as usual.</div>}
      {!open && <button type="button" className="lg-btn lg-btn--ghost lg-mt-2" onClick={() => { setOpen(true); setDone(null); }}>Split this assessment</button>}
      {open && (
        <div className="lg-rx-form">
          {!p && <div className="lg-rx-form__wide lg-fs-md">Loading the parcels&hellip;</div>}
          {p && p.parcels.length < 2 && <div className="lg-rx-form__wide lg-fs-md">This assessment has {p.parcels.length} parcel, so there is nothing to split. Subdivide the land under Properties first.</div>}
          {p && p.parcels.length >= 2 && (
            <>
              <fieldset className="lg-rx-form__wide lg-rx-fieldset">
                <legend className="lg-label">Parcels that move to the new assessment</legend>
                {p.parcels.map((x: any) => (
                  <label key={x.id} className="lg-flex lg-items-center lg-gap-2 lg-fs-md">
                    <input type="checkbox" checked={pick.includes(x.id)} onChange={(e) => setPick(e.target.checked ? [...pick, x.id] : pick.filter((i) => i !== x.id))} />
                    {x.lot ? `Lot ${x.lot}` : x.parcelNumber}{x.plan ? ` ${x.plan}` : ''}{x.landArea ? `, ${x.landArea} m²` : ''}
                  </label>
                ))}
              </fieldset>
              <label className="lg-label">New assessment&rsquo;s rateable value ($, blank to share by area)<input className="lg-input" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} /></label>
              <label className="lg-label">Interest off on both for (days)<input className="lg-input" inputMode="numeric" value={hold} onChange={(e) => setHold(e.target.value)} /></label>
              <label className="lg-label lg-rx-form__wide">New property&rsquo;s address (blank to use this one, marked as a part)<input className="lg-input" value={address} onChange={(e) => setAddress(e.target.value)} /></label>
              <label className="lg-label lg-rx-form__wide">Reason<input className="lg-input" value={reason} placeholder="For example: VG supplementary list, two lots sold" onChange={(e) => setReason(e.target.value)} /></label>
              <div className="lg-rx-form__wide lg-flex lg-gap-2">
                {pick.length > 0 && pick.length < p.parcels.length
                  ? <button type="button" className="lg-btn" onClick={run}>Split it</button>
                  : <span className="lg-fs-md lg-text-muted">Tick at least one parcel, and leave at least one on this assessment.</span>}
                <button type="button" className="lg-btn lg-btn--ghost" onClick={() => setOpen(false)}>Cancel</button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
