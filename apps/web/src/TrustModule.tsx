import { useEffect, useState } from 'react';
import { trustApi } from './api';
import { fmtDate, fmtMoney } from './ui';
import { readCsvFile } from './csv-encoding.mjs';
import './styles/screens/batch5.css';

/* =============================================================================
 * THE TRUST MODULE (M07 WP02.04 to .07, .09, .10, .15, .16, .24)
 *
 * Under the trust register: refunds waiting for their bank details to be
 * confirmed and for approval; the trust trial balance against the ledger; the
 * listing of every trust item; categories and types, which can be archived;
 * and bringing in trust money held from before LGERP.
 * ========================================================================== */
const STATUS: Record<string, string> = { requested: 'Bank details to confirm', confirmed: 'Waiting for approval', approved: 'Approved, on an AP bill', declined: 'Declined' };

export function TrustModulePanel({ canEdit, onChanged }: { canEdit: boolean; onChanged: () => void }) {
  const [refunds, setRefunds] = useState<any[]>([]);
  const [recon, setRecon] = useState<any>(null);
  const [cats, setCats] = useState<any[]>([]);
  const [listing, setListing] = useState<any>(null);
  const [method, setMethod] = useState('call_back');
  const [why, setWhy] = useState<Record<string, string>>({});
  const [newType, setNewType] = useState<any>({ categoryId: '', code: '', name: '' });
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => { try { setRefunds(await trustApi.refunds()); setRecon(await trustApi.reconciliation()); setCats(await trustApi.categories()); } catch (e: any) { setErr(e.message || String(e)); } };
  useEffect(() => { load(); }, []);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => { setBusy(true); setErr(null); setMsg(null); try { const r = await fn(); setMsg(ok(r)); await load(); onChanged(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } };
  const importCsv = async (f: File) => {
    const text = (await readCsvFile(f)).text;
    const rows = text.split(/\r?\n/).filter((l) => l.trim());
    const head = rows[0].split(',').map((h) => h.trim().toLowerCase());
    const lines = rows.slice(1).map((r) => { const c = r.split(','); const g = (k: string) => (c[head.indexOf(k)] || '').trim(); return { kind: g('kind') || 'deposit', amount: Number(g('amount')), description: g('description'), holderName: g('holder'), typeCode: g('type_code'), receivedDate: g('received_date'), originalReference: g('reference') }; });
    await act(() => trustApi.historical(lines), (r) => `${r.added} historical holdings brought in.${r.problems.length ? ` ${r.problems.length} not: ${r.problems.slice(0, 3).join('; ')}` : ''}`);
  };
  return (
    <div className="lg-p-4 lg-mt-5 lg-trust-module__trust-module-panel-box">
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <h3 className="lg-fs-lg lg-text-brand lg-trust-module__trust-module-panel-heading">Trust refunds</h3>
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Refund</th><th className="lg-th--last">Holding</th><th className="lg-th--last">Creditor</th><th className="lg-th--last lg-text-right">Amount</th><th className="lg-th--last">Status</th>{canEdit && <th className="lg-th--last"/>}</tr></thead>
        <tbody>{refunds.map((r) => <tr key={r.id}><td className="lg-td">{r.refundNumber}<div className="lg-hint">{fmtDate(r.requestedAt)}</div></td><td className="lg-td">{r.holdingReference}</td><td className="lg-td">{r.creditorNumber} {r.creditorName}</td><td className="lg-td lg-text-right">{fmtMoney(r.amount)}</td><td className="lg-td">{STATUS[r.status]}{r.billNumber ? `, bill ${r.billNumber}` : ''}{r.declineReason ? `: ${r.declineReason}` : ''}</td>
          {canEdit && <td className="lg-td lg-nowrap">
            {r.status === 'requested' && <><select aria-label={`How the bank details for ${r.refundNumber} were confirmed`} value={method} onChange={(e) => setMethod(e.target.value)} className="lg-input lg-trust-module__trust-module-panel-select"><option value="call_back">Call back</option><option value="document">Document sighted</option><option value="in_person">In person</option></select> <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => trustApi.confirmBank(r.id, { method }), () => 'Bank details confirmed.')}>Confirm bank details</button> </>}
            {r.status === 'confirmed' && <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => trustApi.approveRefund(r.id), (x) => `Approved. AP bill ${x.billNumber} raised${x.holdingClosed ? ' and the holding released in full' : ''}.`)}>Approve</button>}
            {['requested', 'confirmed'].includes(r.status) && <> <input className="lg-input lg-trust-module__trust-module-panel-input" aria-label={`Reason for declining ${r.refundNumber}`} placeholder="Reason" value={why[r.id] || ''} onChange={(e) => setWhy({ ...why, [r.id]: e.target.value })} /> <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => trustApi.declineRefund(r.id, { reason: why[r.id] || '' }), () => 'Declined.')}>Decline</button></>}
          </td>}</tr>)}
          {refunds.length === 0 && <tr><td className="lg-td" colSpan={canEdit ? 6 : 5}>No trust refunds yet.</td></tr>}</tbody>
      </table>

      <h3 className="lg-fs-lg lg-text-brand lg-trust-module__trust-module-panel-heading-2">Trust trial balance</h3>
      {recon && <table className="lg-table">
        <thead><tr><th className="lg-th--last">Account</th><th className="lg-th--last">Categories</th><th className="lg-th--last lg-text-right">Register</th><th className="lg-th--last lg-text-right">Ledger</th><th className="lg-th--last lg-text-right">Difference</th></tr></thead>
        <tbody>{recon.accounts.map((a: any) => <tr key={a.account}><td className="lg-td">{a.account} {a.accountName}</td><td className="lg-td">{a.categories}</td><td className="lg-td lg-text-right">{fmtMoney(a.register)}</td><td className="lg-td lg-text-right">{fmtMoney(a.ledger)}</td><td className="lg-td lg-text-right lg-fw-700">{fmtMoney(a.difference)}</td></tr>)}</tbody>
      </table>}

      <h3 className="lg-fs-lg lg-text-brand lg-trust-module__trust-module-panel-heading-2">Every trust item</h3>
      <div className="lg-flex lg-gap-2">
        <button type="button" className="lg-btn--ghost" onClick={async () => { try { setListing(await trustApi.listing({ status: 'held' })); } catch (e: any) { setErr(e.message || String(e)); } }}>Show the listing</button>
        <button type="button" className="lg-btn--ghost" onClick={() => window.open(trustApi.listingXlsxUrl(), '_blank')}>Excel</button>
      </div>
      {listing && <div className="lg-hint lg-mt-2">{listing.totals.count} items held: {fmtMoney(listing.totals.inTrust)} in trust and {fmtMoney(listing.totals.outsideTrust)} restricted money held outside trust.</div>}

      <h3 className="lg-fs-lg lg-text-brand lg-trust-module__trust-module-panel-heading-2">Categories and types</h3>
      {cats.map((c) => <div key={c.id} className="lg-fs-md lg-mb-2">
        <b>{c.name}</b> ({c.code}), account {c.liabilityAccountCode}{c.heldOutsideTrust ? ', held outside trust' : ''}{c.archived ? ', archived' : ''}. {c.holdings} holdings.
        {canEdit && <button type="button" className="lg-btn--ghost lg-ml-2 lg-trust-module__trust-module-panel-btn" onClick={() => act(() => trustApi.saveCategory({ ...c, archived: !c.archived }), () => `${c.name} ${c.archived ? 'restored' : 'archived'}.`)}>{c.archived ? 'Restore' : 'Archive'}</button>}
        <div className="lg-trust-module__trust-module-panel-box-2">{c.types.map((t: any) => <span key={t.id} className="lg-mr-3">{t.name}{t.archived ? ' (archived)' : ''}{canEdit && <button type="button" className="lg-btn--ghost lg-ml-1 lg-fs-sm lg-trust-module__trust-module-panel-btn-2" aria-label={`${t.archived ? 'Restore' : 'Archive'} ${t.name}`} onClick={() => act(() => trustApi.saveType({ ...t, categoryId: c.id, archived: !t.archived }), () => `${t.name} ${t.archived ? 'restored' : 'archived'}.`)}>{t.archived ? 'Restore' : 'Archive'}</button>}</span>)}</div>
      </div>)}
      {canEdit && <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
        <label className="lg-label">Category<select className="lg-input" value={newType.categoryId} onChange={(e) => setNewType({ ...newType, categoryId: e.target.value })}><option value="">Choose…</option>{cats.filter((c) => !c.archived).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label className="lg-label">Code<input className="lg-input" value={newType.code} onChange={(e) => setNewType({ ...newType, code: e.target.value })} /></label>
        <label className="lg-label">Name<input className="lg-input" value={newType.name} onChange={(e) => setNewType({ ...newType, name: e.target.value })} /></label>
        <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => trustApi.saveType(newType), () => 'Type added.')}>Add a type</button>
      </div>}

      {canEdit && <>
        <h3 className="lg-fs-lg lg-text-brand lg-trust-module__trust-module-panel-heading-2">Historical trust money</h3>
        <div className="lg-hint">Trust money held from before iConciergeCRM, as a CSV with the columns kind, amount, description, holder, type_code, received_date and reference. Each comes in with its original date and reference and no journal, because the ledger already holds it.</div>
        <label className="lg-btn--ghost lg-inline-block lg-mt-2 lg-pointer">Bring in a file<input type="file" accept=".csv,text/csv" className="lg-trust-module__trust-module-panel-input-2" onChange={(e) => { const f = e.target.files?.[0]; e.currentTarget.value = ''; if (f) importCsv(f); }} /></label>
      </>}
    </div>
  );
}
