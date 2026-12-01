import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtMoney } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';

/* =============================================================================
 * THE HISTORY BROUGHT ACROSS FROM THE OLD SYSTEM (M21, migration 0401)
 *
 *   LegacyArchive        Administration: the archive of anything else, searched
 *                        across the modules the officer may see
 *   LedgerHistoryPanel   General Ledger: the prior-year ledger, by year and
 *                        account, down to the journal lines
 *   PayHistoryPanel      People: an employee's payslips from the old system
 *
 * All three are read only. History is loaded, and reverted, through Set Up
 * Your Council.
 * ========================================================================== */

export function LegacyArchive() {
  const [mods, setMods] = useState<any[]>([]);
  const [q, setQ] = useState(''); const [mod, setMod] = useState(''); const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const [res, setRes] = useState<any>(null); const [rec, setRec] = useState<any>(null); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.lgGet('archive/modules').then(setMods).catch((e: any) => setErr(e.message)); }, []);
  const search = async () => {
    setErr(null); setRec(null);
    try { setRes(await api.lgGet('archive', { ...(q ? { q } : {}), ...(mod ? { module: mod } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) })); } catch (e: any) { setErr(e.message); }
  };
  const open = async (id: string) => { setErr(null); try { setRec(await api.lgGet(`archive/${id}`)); } catch (e: any) { setErr(e.message); } };
  const modules = [...new Set(mods.map((m) => m.module))];
  return (
    <div className="lg-screen lg-app">
      <ScreenTitleBar {...moduleHeader('Information Management', 'Legacy Archive')} />
      <div className="lg-p-5">
      <p className="lg-text-muted lg-mt-0">Records brought across from the old system, kept read only because a council cannot delete its records. You see the records from the modules you may see in iConciergeCRM.</p>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {mods.length > 0 && <div className="lg-fs-md lg-text-muted lg-mb-2">{mods.map((m) => `${m.module}, ${m.recordType}: ${m.n}`).join(' · ')}</div>}
      <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
        <label className="lg-label">Search<input className="lg-input" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') search(); }} placeholder="A reference, name, number or word" /></label>
        <label className="lg-label">Module<select className="lg-input" value={mod} onChange={(e) => setMod(e.target.value)}><option value="">All I may see</option>{modules.map((m) => <option key={m} value={m}>{m}</option>)}</select></label>
        <label className="lg-label">From<DateInput type="date" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="lg-label">To<DateInput type="date" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button type="button" className="lg-btn" onClick={search}>Search</button>
      </div>
      {res && <section className="lg-legacy-archive__box-section">
        <h3 className="lg-legacy-archive__h3">{res.total} record(s){res.total > res.rows.length ? `, the first ${res.rows.length} shown` : ''}</h3>
        <table className="lg-table"><thead><tr><th className="lg-th">Date</th><th className="lg-th">Module</th><th className="lg-th">Type</th><th className="lg-th">Reference</th><th className="lg-th">Title</th><th className="lg-th">Property</th><th className="lg-th">Customer</th></tr></thead>
          <tbody>{res.rows.map((r: any) => <tr key={r.id}><td className="lg-td">{r.recordDate || ''}</td><td className="lg-td">{r.module}</td><td className="lg-td">{r.recordType}</td><td className="lg-td">{r.legacyRef}</td>
            <td className="lg-td"><button type="button" className="lg-legacy-archive__link" onClick={() => open(r.id)}>{r.title}</button></td><td className="lg-td">{r.propertyNumber || r.propertyRef || ''}</td><td className="lg-td">{r.customerName || r.customerRef || ''}</td></tr>)}
            {!res.rows.length && <tr><td className="lg-td lg-text-muted" colSpan={7}>Nothing in the archive you may see matches.</td></tr>}</tbody></table>
      </section>}
      {rec && <section className="lg-legacy-archive__box-section-2">
        <h3 className="lg-legacy-archive__h3">{rec.title}</h3>
        <div className="lg-fs-md lg-text-muted lg-mb-2">{rec.sourceSystem}, {rec.module}, {rec.recordType} {rec.legacyRef}{rec.recordDate ? `, ${rec.recordDate}` : ''}</div>
        <table className="lg-table"><tbody>{Object.entries(rec.data || {}).map(([k, v]) => <tr key={k}><td className="lg-td lg-fw-600 lg-legacy-archive__w-30pc">{k}</td><td className="lg-td">{String(v)}</td></tr>)}</tbody></table>
        <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setRec(null)}>Close</button>
      </section>}
      </div>
    </div>
  );
}

export function LedgerHistoryPanel() {
  const [sum, setSum] = useState<any>(null); const [fy, setFy] = useState(''); const [lines, setLines] = useState<any[] | null>(null); const [which, setWhich] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const load = (year?: string) => { setErr(null); setLines(null); api.lgGet('ledger', year ? { financialYear: year } : {}).then((s) => { setSum(s); setFy(s.financialYear || ''); }).catch((e: any) => setErr(e.message)); };
  useEffect(() => { load(); }, []);
  const drill = async (account: string) => { setErr(null); setWhich(account); try { setLines(await api.lgGet('ledger/lines', { financialYear: fy, account })); } catch (e: any) { setErr(e.message); } };
  return (
    <div>
      <p className="lg-text-muted lg-mt-0">The general ledger from the years before go-live, brought across from the old system. It is kept beside the live ledger and never posted to it, because the opening trial balance already carries those years. Prior-year comparatives in the statutory reports include it.</p>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {sum && !sum.years.length && <div className="lg-text-muted">No ledger history has been brought across. It is loaded in Set Up Your Council, General Ledger History.</div>}
      {sum && sum.years.length > 0 && <>
        <label className="lg-label">Financial year<select className="lg-input" value={fy} onChange={(e) => load(e.target.value)}>{sum.years.map((y: any) => <option key={y.financialYear} value={y.financialYear}>{y.financialYear}: {y.journals} journals</option>)}</select></label>
        <section className="lg-legacy-archive__box-section"><table className="lg-table"><thead><tr><th className="lg-th">Account</th><th className="lg-th">Name</th><th className="lg-th">Debits</th><th className="lg-th">Credits</th><th className="lg-th">Net</th><th className="lg-th">Lines</th></tr></thead>
          <tbody>{sum.accounts.map((a: any) => <tr key={a.code}><td className="lg-td"><button type="button" className="lg-legacy-archive__link" onClick={() => drill(a.code)}>{a.code}</button></td><td className="lg-td">{a.unmapped ? <span className="lg-legacy-archive__ledger-history-panel-tone">Old code, not mapped to the new chart</span> : a.name}</td>
            <td className="lg-td">{fmtMoney(a.debits)}</td><td className="lg-td">{fmtMoney(a.credits)}</td><td className="lg-td">{fmtMoney(a.net)}</td><td className="lg-td">{a.lines}</td></tr>)}</tbody></table></section>
      </>}
      {lines && <section className="lg-legacy-archive__box-section-2">
        <h3 className="lg-legacy-archive__h3">Account {which}, {fy}</h3>
        <table className="lg-table"><thead><tr><th className="lg-th">Date</th><th className="lg-th">Journal</th><th className="lg-th">Narration</th><th className="lg-th">Cost centre</th><th className="lg-th">Source</th><th className="lg-th">Debit</th><th className="lg-th">Credit</th></tr></thead>
          <tbody>{lines.map((l) => <tr key={l.id}><td className="lg-td">{l.date}</td><td className="lg-td">{l.journalRef}</td><td className="lg-td">{l.narration}</td><td className="lg-td">{l.costCentre || ''}</td><td className="lg-td">{l.sourceModule || ''}</td><td className="lg-td">{l.debit ? fmtMoney(l.debit) : ''}</td><td className="lg-td">{l.credit ? fmtMoney(l.credit) : ''}</td></tr>)}</tbody></table>
        <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setLines(null)}>Close</button>
      </section>}
    </div>
  );
}

export function PayHistoryPanel({ canSee }: { canSee: boolean }) {
  const [emp, setEmp] = useState(''); const [res, setRes] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<string | null>(null);
  const find = async () => { setErr(null); if (!emp.trim()) { setErr('Type the employee number first.'); return; } try { setRes(await api.lgGet('payroll', { employeeNumber: emp.trim() })); } catch (e: any) { setErr(e.message); setRes(null); } };
  return (
    <div className="lg-screen lg-app">
      <ScreenTitleBar {...moduleHeader('Payroll', 'Pay History (old system)')} />
      <div className="lg-p-5">
      {!canSee ? <div className="lg-text-muted">Pay history from the old system is for the payroll officers. Seeing it needs payroll.approve; ask your system administrator.</div> : <>
        <p className="lg-text-muted lg-mt-0">Payslips from the old system, kept beside the live pay runs so they are never counted in this year's figures or in Single Touch Payroll.</p>
        {err && <div className="lg-err" role="alert">{err}</div>}
        <div className="lg-flex lg-gap-2 lg-items-end">
          <label className="lg-label">Employee number<input className="lg-input" value={emp} onChange={(e) => setEmp(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') find(); }} /></label>
          <button type="button" className="lg-btn" onClick={find}>Show pay history</button>
        </div>
        {res && <section className="lg-legacy-archive__box-section">
          <h3 className="lg-legacy-archive__h3">{res.payslips[0]?.employeeName || emp}: {res.totals.count} payslip(s), gross {fmtMoney(res.totals.gross)}, tax {fmtMoney(res.totals.tax)}, net {fmtMoney(res.totals.net)}</h3>
          <table className="lg-table"><thead><tr><th className="lg-th">Paid</th><th className="lg-th">Period</th><th className="lg-th">Reference</th><th className="lg-th">Gross</th><th className="lg-th">Tax</th><th className="lg-th">Super</th><th className="lg-th">Deductions</th><th className="lg-th">Net</th><th className="lg-th">Hours</th></tr></thead>
            <tbody>{res.payslips.map((p: any) => [<tr key={p.id}><td className="lg-td">{p.payDate}</td><td className="lg-td">{p.periodStart ? `${p.periodStart} to ${p.periodEnd || ''}` : ''}</td>
              <td className="lg-td">{p.lines?.length ? <button type="button" className="lg-legacy-archive__link" onClick={() => setOpen(open === p.id ? null : p.id)}>{p.legacyRef}</button> : p.legacyRef}</td>
              <td className="lg-td">{fmtMoney(p.gross)}</td><td className="lg-td">{fmtMoney(p.tax)}</td><td className="lg-td">{fmtMoney(p.super)}</td><td className="lg-td">{fmtMoney(p.deductions)}</td><td className="lg-td">{fmtMoney(p.net)}</td><td className="lg-td">{p.hours ?? ''}</td></tr>,
              open === p.id && <tr key={p.id + 'l'}><td className="lg-td"></td><td className="lg-td" colSpan={8}>{p.lines.map((l: any, i: number) => <div key={i}>{l.description}: {fmtMoney(l.amount)}</div>)}</td></tr>])}
              {!res.payslips.length && <tr><td className="lg-td lg-text-muted" colSpan={9}>No pay history for that employee number.</td></tr>}</tbody></table>
        </section>}
      </>}
      </div>
    </div>
  );
}
