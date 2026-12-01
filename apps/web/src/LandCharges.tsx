import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney } from './ui';
import { DateInput } from './DateInput';
import './styles/screens/batch5.css';

/* =============================================================================
 * ONE-OFF LAND CHARGES (M06 WP01.13)
 *
 * The catalogue (fee, income account, interest treatment) and the charges
 * raised from it onto assessments. A charge raised in error is reversed, not
 * deleted.
 * ========================================================================== */
const blank = { id: '', code: '', name: '', description: '', defaultAmount: '', incomeAccountId: '', interestExempt: false, interestRatePercent: '', isActive: true };

export function LandChargesPanel({ canEdit, canConfig, canReverse }: { canEdit: boolean; canConfig: boolean; canReverse: boolean }) {
  const [types, setTypes] = useState<any[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [raised, setRaised] = useState<any[]>([]);
  const [edit, setEdit] = useState<any>(null);
  const [form, setForm] = useState<any>({ assessmentNumber: '', typeId: '', amount: '', description: '', effectiveDate: '' });
  const [why, setWhy] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => { try { setTypes(await api.landChargeTypes()); setRaised(await api.landCharges()); if (canConfig) setAccounts(await api.glAccounts()); } catch (e: any) { setErr(e.message || String(e)); } };
  useEffect(() => { load(); }, []);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => { setBusy(true); setErr(null); setMsg(null); try { const r = await fn(); setMsg(ok(r)); await load(); return r; } catch (e: any) { setErr(e.message || String(e)); return null; } finally { setBusy(false); } };
  const active = types.filter((t) => t.isActive);
  const pick = (id: string) => { const t = types.find((x) => x.id === id); setForm({ ...form, typeId: id, amount: t?.defaultAmount != null ? String(t.defaultAmount) : form.amount, description: form.description || t?.name || '' }); };
  return (
    <div className="lg-p-4 lg-mt-5 lg-land-charges__land-charges-panel-box">
      <h3 className="lg-fs-lg lg-text-brand lg-land-charges__land-charges-panel-heading">One-off land charges</h3>
      <div className="lg-hint lg-mb-3">Charges against the land such as a hazard reduction burn or firebreak works, each with its own fee, income account and interest treatment. A charge is added to the assessment's balance, paid in the council's allocation order, and posted to its own income account by the rates general ledger run.</div>
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Charge</th><th className="lg-th--last lg-text-right">Fee</th><th className="lg-th--last">Income account</th><th className="lg-th--last">Interest</th><th className="lg-th--last">Active</th>{canConfig && <th className="lg-th--last"></th>}</tr></thead>
        <tbody>
          {types.map((t) => <tr key={t.id}><td className="lg-td">{t.code} {t.name}</td><td className="lg-td lg-text-right">{t.defaultAmount != null ? fmtMoney(t.defaultAmount) : 'Set when raised'}</td><td className="lg-td">{t.incomeAccountCode ? `${t.incomeAccountCode} ${t.incomeAccountName}` : 'Not set'}</td><td className="lg-td">{t.interestExempt ? 'Exempt' : t.interestRatePercent != null ? `${t.interestRatePercent}%` : "The year's rate"}</td><td className="lg-td">{t.isActive ? 'Yes' : 'No'}</td>
            {canConfig && <td className="lg-td"><button type="button" className="lg-btn--ghost" aria-label={`Edit ${t.name}`} onClick={() => setEdit({ ...blank, ...t, defaultAmount: t.defaultAmount ?? '', interestRatePercent: t.interestRatePercent ?? '', incomeAccountId: t.incomeAccountId || '' })}>Edit</button></td>}</tr>)}
        </tbody>
      </table>
      {canConfig && !edit && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setEdit({ ...blank })}>Add a land charge type</button>}
      {edit && (
        <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-mt-3">
          <label className="lg-label">Code<input className="lg-input" value={edit.code} onChange={(e) => setEdit({ ...edit, code: e.target.value })} /></label>
          <label className="lg-label">Name<input className="lg-input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
          <label className="lg-label">Fee ($)<input className="lg-input" inputMode="decimal" value={edit.defaultAmount} onChange={(e) => setEdit({ ...edit, defaultAmount: e.target.value })} /></label>
          <label className="lg-label">Income account<select className="lg-input" value={edit.incomeAccountId} onChange={(e) => setEdit({ ...edit, incomeAccountId: e.target.value })}><option value="">Choose…</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></label>
          <label className="lg-label lg-items-center lg-gap-2 lg-land-charges__label-i1"><input type="checkbox" checked={edit.interestExempt} onChange={(e) => setEdit({ ...edit, interestExempt: e.target.checked })} />Exempt from penalty interest</label>
          {!edit.interestExempt && <label className="lg-label">Own interest rate (%), blank for the year's<input className="lg-input" inputMode="decimal" value={edit.interestRatePercent} onChange={(e) => setEdit({ ...edit, interestRatePercent: e.target.value })} /></label>}
          <label className="lg-label lg-items-center lg-gap-2 lg-land-charges__label-i1"><input type="checkbox" checked={edit.isActive} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} />Active</label>
          <button type="button" className="lg-btn" disabled={busy} onClick={async () => { const r = await act(() => api.saveLandChargeType({ ...edit, id: edit.id || undefined }), () => `${edit.name} saved.`); if (r) setEdit(null); }}>Save</button>
          <button type="button" className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>
        </div>
      )}
      {canEdit && (
        <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-mt-4">
          <label className="lg-label">Assessment number<input className="lg-input" value={form.assessmentNumber} onChange={(e) => setForm({ ...form, assessmentNumber: e.target.value })} /></label>
          <label className="lg-label">Charge<select className="lg-input" value={form.typeId} onChange={(e) => pick(e.target.value)}><option value="">Choose…</option>{active.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label className="lg-label">Amount ($)<input className="lg-input" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></label>
          <label className="lg-label">Description<input className="lg-input" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
          <label className="lg-label">Date<DateInput type="date" className="lg-input" value={form.effectiveDate} onChange={(e) => setForm({ ...form, effectiveDate: e.target.value })} /></label>
          <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.raiseLandCharge(form), (r) => `${fmtMoney(r.amount)} raised on assessment ${r.assessmentNumber}.`)}>Raise the charge</button>
        </div>
      )}
      <table className="lg-table lg-mt-3">
        <thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Assessment</th><th className="lg-th--last">Charge</th><th className="lg-th--last">Description</th><th className="lg-th--last lg-text-right">Amount</th>{canReverse && <th className="lg-th--last"></th>}</tr></thead>
        <tbody>
          {raised.map((r) => <tr key={r.id}><td className="lg-td">{fmtDate(r.effectiveDate)}</td><td className="lg-td">{r.assessmentNumber}<div className="lg-hint">{r.address}</div></td><td className="lg-td">{r.typeName}</td><td className="lg-td">{r.reason}</td><td className="lg-td lg-text-right">{fmtMoney(r.amount)}</td>
            {canReverse && <td className="lg-td lg-nowrap">{Number(r.amount) > 0 && !r.reversed ? <><input className="lg-input lg-land-charges__land-charges-panel-input" aria-label={`Reason for reversing the charge on ${r.assessmentNumber}`} placeholder="Reason" value={why[r.id] || ''} onChange={(e) => setWhy({ ...why, [r.id]: e.target.value })} /> <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.reverseLandCharge(r.id, { reason: why[r.id] || '' }), () => 'Reversed.')}>Reverse</button></> : r.reversed ? 'Reversed' : ''}</td>}</tr>)}
          {raised.length === 0 && <tr><td className="lg-td" colSpan={canReverse ? 6 : 5}>No one-off land charges have been raised.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}
