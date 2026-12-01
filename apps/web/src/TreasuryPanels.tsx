import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney, useFlash } from './ui';
import { Panel } from './RatesFunctions';
import { DataGrid, emptyState } from './DataGrid';
import { useConfirm } from './Dialog';
import { DateInput } from './DateInput';
import './styles/screens/batch2.css';

const INSTRUMENTS: Array<[string, string]> = [['term_deposit', 'Term deposit'], ['at_call', 'At call'], ['frn', 'Floating-rate note'], ['bond', 'Bond'], ['tcorp', 'TCorp / managed fund'], ['cash_fund', 'Cash fund'], ['other', 'Other']];
const FUNDS: Array<[string, string]> = [['general', 'General'], ['water', 'Water'], ['sewer', 'Sewer'], ['dwm', 'Domestic Waste']];
const pct = (v: any) => v == null ? '—' : `${Number(v).toFixed(2)}%`;

function Field({ label, children }: { label: string; children: any }) {
  return <div className="lg-field lg-flex-1" ><label className="lg-label">{label}</label>{children}</div>;
}

/** Cash & Investment register (LG Act s625 / Ministerial Investment Order) + the monthly report. */
export function InvestmentRegister({ canEdit = true }: { canEdit?: boolean }) {
  const confirm = useConfirm();
  const [rows, setRows] = useState<any[]>([]);
  const [report, setReport] = useState<any>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState<any>({ instrumentType: 'term_deposit', fund: 'general', mioCompliant: true });
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     This screen ran its own 5-second timer over its own `msg` state, which was
     one of the nine different lengths of time the product showed the same kind
     of sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [busy, setBusy] = useState(false);
  /* Both loads used to end in `.catch(() => {})`. A register the user may not
     read, or a server that is not up, then drew exactly the same screen as a
     council holding no investments at all. The list's failure goes to the grid
     (it is the grid that goes empty) and the report's to a banner. */
  const [listErr, setListErr] = useState<string | null>(null);
  const [reportErr, setReportErr] = useState<string | null>(null);
  const load = () => {
    api.investments().then((r) => { setRows(r); setListErr(null); }).catch((e: any) => { setRows([]); setListErr(e?.message || String(e)); });
    api.investmentReport().then((r) => { setReport(r); setReportErr(null); }).catch((e: any) => { setReport(null); setReportErr(e?.message || String(e)); });
  };
  useEffect(() => { load(); }, []);
  /* The loads were given their own error states above, but the WRITES were still
     flashed through `msg`, the green role="status" banner. A refused investment
     record and a refused interest receipt both appeared in the box that says the
     money was booked. `writeErr` is the refusal, red, and it does not clear
     itself after five seconds. */
  const [writeErr, setWriteErr] = useState<string | null>(null);
  const flash = (m: string) => { setWriteErr(null); setFlash(m); };
  const fail = (e: any) => { setFlash(null); setWriteErr(typeof e === 'string' ? e : String(e?.message || e)); };
  async function save() {
    if (!form.institution || !form.principal || !form.purchaseDate) { fail('Enter institution, principal and purchase date.'); return; }
    setBusy(true); setWriteErr(null);
    try { await api.saveInvestment(form); setAdding(false); setForm({ instrumentType: 'term_deposit', fund: 'general', mioCompliant: true }); load(); flash('Investment recorded.'); }
    catch (e: any) { fail(e); } finally { setBusy(false); }
  }
  async function addInterest(r: any) {
    /* Was a browser prompt whose failure mode was silence: `if (!Number(amt)) return;`
       meant "12,500" or a stray letter closed the box and posted nothing, on a
       figure that goes to the general ledger. */
    const amt = await confirm.ask({
      title: `Record interest received on ${r.reference}`,
      consequence: `${r.institution}. This receipts the interest to the general ledger as investment revenue, and it is one of the figures the monthly investment report is built from.`,
      confirmLabel: 'Receipt the interest',
      reason: {
        label: 'Interest received', type: 'number', placeholder: '1425.60',
        requiredMessage: 'Enter the interest received. This posts to the general ledger, so it cannot be left blank.',
        validate: (x) => (Number(x) > 0 ? null : 'The amount has to be greater than zero.'),
      },
    });
    if (amt === null) return;
    setWriteErr(null);
    try { await api.investmentInterest(r.id, { amount: Number(amt) }); load(); flash('Interest receipted to the ledger.'); } catch (e: any) { fail(e); }
  }

  return (
    <Panel title="Cash & Investment register" blurb="Every investment the council holds (LG Act s625 & the Ministerial Investment Order): institution, credit rating, instrument, principal, rate, maturity and fund. Record interest received (receipted to the general ledger) and table the monthly investment report — by institution, rating, maturity profile and the weighted-average yield.">
      {flashRegion}
      {writeErr && <div className="lg-err lg-mb-3" role="alert">{writeErr}</div>}
      {reportErr && <div className="lg-err" role="alert">Monthly investment report could not be loaded. {reportErr}</div>}
      {report && (
        <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
          {[['Portfolio', fmtMoney(report.totalPrincipal)], ['Weighted yield', pct(report.weightedAverageRate)], ['Holdings', String(report.count)], ['MIO compliant', `${report.mioCompliantPercent}%`]].map(([k, v]) => (
            <div key={k} className="lg-treasury-panels__investment-register-card lg-treasury-panels__div-i1">
              <div className="lg-fs-sm lg-text-muted">{k}</div><div className="lg-fs-xl lg-fw-700 lg-text-brand">{v}</div>
            </div>
          ))}
        </div>
      )}
      {report && (
        <div className="lg-flex lg-gap-5 lg-wrap lg-mb-4">
          <div className="lg-treasury-panels__div-i2">
            <div className="lg-group-head">Maturity profile</div>
            <table className="lg-table"><tbody>{(report.maturityProfile || []).map((m: any) => (
              <tr key={m.band}><td className="lg-td">{m.band}</td><td className="lg-td lg-text-right" >{fmtMoney(m.principal)}</td><td className="lg-td lg-text-right lg-text-muted" >{m.percent}%</td></tr>
            ))}</tbody></table>
          </div>
          <div className="lg-treasury-panels__div-i2">
            <div className="lg-group-head">By credit rating</div>
            <table className="lg-table"><tbody>{(report.byRating || []).map((m: any) => (
              <tr key={m.key}><td className="lg-td">{m.key}</td><td className="lg-td lg-text-right" >{fmtMoney(m.principal)}</td><td className="lg-td lg-text-right lg-text-muted" >{m.percent}%</td></tr>
            ))}</tbody></table>
          </div>
        </div>
      )}
      {canEdit && !adding && <button className="lg-btn lg-mb-3" onClick={() => setAdding(true)}>+ Record investment</button>}
      {adding && (
        <div className="lg-p-4 lg-mb-4 lg-treasury-panels__investment-register-card-2">
          <div className="lg-flex lg-gap-3">
            <Field label="Institution"><input className="lg-input" value={form.institution ?? ''} onChange={(e) => setForm({ ...form, institution: e.target.value })} /></Field>
            <Field label="Instrument"><select className="lg-input" value={form.instrumentType} onChange={(e) => setForm({ ...form, instrumentType: e.target.value })}>{INSTRUMENTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
            <Field label="Credit rating"><input className="lg-input" value={form.spRating ?? ''} onChange={(e) => setForm({ ...form, spRating: e.target.value })} placeholder="A-1+" /></Field>
          </div>
          <div className="lg-flex lg-gap-3">
            <Field label="Principal ($)"><input type="number" className="lg-input" value={form.principal ?? ''} onChange={(e) => setForm({ ...form, principal: e.target.value })} /></Field>
            <Field label="Rate (% pa)"><input type="number" className="lg-input" value={form.interestRate ?? ''} onChange={(e) => setForm({ ...form, interestRate: e.target.value })} /></Field>
            <Field label="Fund"><select className="lg-input" value={form.fund} onChange={(e) => setForm({ ...form, fund: e.target.value })}>{FUNDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          </div>
          <div className="lg-flex lg-gap-3 lg-items-end">
            <Field label="Purchase date"><DateInput type="date" className="lg-input" value={form.purchaseDate ?? ''} onChange={(e) => setForm({ ...form, purchaseDate: e.target.value })} /></Field>
            <Field label="Maturity date"><DateInput type="date" className="lg-input" value={form.maturityDate ?? ''} onChange={(e) => setForm({ ...form, maturityDate: e.target.value })} /></Field>
            <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mb-3"><input type="checkbox" checked={form.mioCompliant !== false} onChange={(e) => setForm({ ...form, mioCompliant: e.target.checked })} /> MIO compliant</label>
          </div>
          <div className="lg-flex lg-gap-2 lg-justify-end">
            <button className="lg-btn--ghost" onClick={() => setAdding(false)}>Cancel</button>
            <button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </div>
      )}
      <DataGrid gridId="investments" empty={emptyState('No investments recorded.', 'An investment is council money placed with an institution, such as a term deposit. Record them here and the register reports maturity, interest and compliance with the Minister\'s order.')} rows={rows} error={listErr} columns={[
        { key: 'reference', label: 'Reference' },
        { key: 'institution', label: 'Institution' },
        { key: 'instrumentType', label: 'Type', render: (r: any) => (INSTRUMENTS.find(([k]) => k === r.instrumentType) || [null, r.instrumentType])[1] },
        { key: 'spRating', label: 'Rating' },
        { key: 'principal', label: 'Principal', align: 'right' as const, render: (r: any) => fmtMoney(r.principal) },
        { key: 'interestRate', label: 'Rate', align: 'right' as const, render: (r: any) => pct(r.interestRate) },
        { key: 'maturityDate', label: 'Maturity', render: (r: any) => r.maturityDate ? fmtDate(r.maturityDate) : 'At call' },
        { key: 'mioCompliant', label: 'MIO', render: (r: any) => r.mioCompliant ? '✓' : '✗' },
        { key: 'status', label: 'Status', render: (r: any) => <span className="lg-capitalize">{r.status}</span> },
        ...(canEdit ? [{ key: '_act', label: '', render: (r: any) => r.status === 'active' ? <button className="lg-btn--sm" onClick={() => addInterest(r)}>+ Interest</button> : null }] : []),
      ]} />
      {confirm.node}
    </Panel>
  );
}

/** Loans / borrowings register with the amortising repayment schedule. */
export function BorrowingsRegister({ canEdit = true }: { canEdit?: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState<any>({ fund: 'general', repaymentFrequency: 'quarterly', termMonths: 120 });
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [busy, setBusy] = useState(false);
  /* See the note in InvestmentRegister: none of these loads could report a
     failure, so a refused read of the loan register looked like a debt-free
     council. The list's error goes to the grid; the summary's and the
     repayment schedule's go to a banner. */
  const [listErr, setListErr] = useState<string | null>(null);
  const [panelErr, setPanelErr] = useState<string | null>(null);
  const load = () => {
    api.borrowings().then((r) => { setRows(r); setListErr(null); }).catch((e: any) => { setRows([]); setListErr(e?.message || String(e)); });
    api.borrowingsSummary().then((s) => { setSummary(s); setPanelErr(null); }).catch((e: any) => { setSummary(null); setPanelErr(e?.message || String(e)); });
  };
  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (!openId) { setDetail(null); return; }
    api.borrowing(openId).then((d) => { setDetail(d); setPanelErr(null); }).catch((e: any) => { setDetail(null); setPanelErr(e?.message || String(e)); });
  }, [openId]);
  /* Same as the investment register: the refusals were going into the green
     banner, so a repayment the ledger would not accept was reported as one it
     had. */
  const [writeErr, setWriteErr] = useState<string | null>(null);
  const flash = (m: string) => { setWriteErr(null); setFlash(m); };
  const fail = (e: any) => { setFlash(null); setWriteErr(typeof e === 'string' ? e : String(e?.message || e)); };
  async function save() {
    if (!form.lender || !form.principal || !form.drawdownDate) { fail('Enter lender, principal and drawdown date.'); return; }
    setBusy(true); setWriteErr(null);
    try { await api.saveBorrowing(form); setAdding(false); setForm({ fund: 'general', repaymentFrequency: 'quarterly', termMonths: 120 }); load(); flash('Loan recorded with its repayment schedule.'); }
    catch (e: any) { fail(e); } finally { setBusy(false); }
  }
  async function payRepayment(rid: string) {
    setWriteErr(null);
    try {
      await api.payBorrowingRepayment(rid);
      // The refresh had no catch at all, so a failed reload became an unhandled
      // rejection and the schedule silently kept showing the pre-payment state.
      if (openId) api.borrowing(openId).then((d) => { setDetail(d); setPanelErr(null); }).catch((e: any) => setPanelErr(e?.message || String(e)));
      load(); flash('Repayment posted to the ledger.');
    } catch (e: any) { fail(e); }
  }

  return (
    <Panel title="Loans & borrowings register" blurb="The council's loans (TCorp and other), each with an amortising repayment schedule split into principal and interest. Recording a repayment reduces the outstanding balance and posts to the general ledger (Dr Borrowings / Dr Borrowing Costs / Cr Cash). Feeds GPFS Note 17 and the debt-service ratios.">
      {flashRegion}
      {writeErr && <div className="lg-err lg-mb-3" role="alert">{writeErr}</div>}
      {panelErr && <div className="lg-err" role="alert">{panelErr}</div>}
      {summary && (
        <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
          {[['Outstanding', fmtMoney(summary.totalOutstanding)], ['Annual debt service', fmtMoney(summary.annualDebtService)], ['Loans', String(summary.count)]].map(([k, v]) => (
            <div key={k} className="lg-treasury-panels__investment-register-card lg-treasury-panels__div-i4">
              <div className="lg-fs-sm lg-text-muted">{k}</div><div className="lg-fs-xl lg-fw-700 lg-text-brand">{v}</div>
            </div>
          ))}
        </div>
      )}
      {canEdit && !adding && <button className="lg-btn lg-mb-3" onClick={() => setAdding(true)}>+ Raise loan</button>}
      {adding && (
        <div className="lg-p-4 lg-mb-4 lg-treasury-panels__investment-register-card-2">
          <div className="lg-flex lg-gap-3">
            <Field label="Lender"><input className="lg-input" value={form.lender ?? ''} onChange={(e) => setForm({ ...form, lender: e.target.value })} placeholder="NSW TCorp" /></Field>
            <Field label="Purpose"><input className="lg-input" value={form.purpose ?? ''} onChange={(e) => setForm({ ...form, purpose: e.target.value })} /></Field>
            <Field label="Fund"><select className="lg-input" value={form.fund} onChange={(e) => setForm({ ...form, fund: e.target.value })}>{FUNDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          </div>
          <div className="lg-flex lg-gap-3">
            <Field label="Amount ($)"><input type="number" className="lg-input" value={form.principal ?? ''} onChange={(e) => setForm({ ...form, principal: e.target.value })} /></Field>
            <Field label="Rate (% pa)"><input type="number" className="lg-input" value={form.interestRate ?? ''} onChange={(e) => setForm({ ...form, interestRate: e.target.value })} /></Field>
            <Field label="Term (months)"><input type="number" className="lg-input" value={form.termMonths ?? ''} onChange={(e) => setForm({ ...form, termMonths: e.target.value })} /></Field>
            <Field label="Frequency"><select className="lg-input" value={form.repaymentFrequency} onChange={(e) => setForm({ ...form, repaymentFrequency: e.target.value })}><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="annual">Annual</option></select></Field>
          </div>
          <div className="lg-flex lg-gap-3 lg-items-end">
            <Field label="Drawdown date"><DateInput type="date" className="lg-input" value={form.drawdownDate ?? ''} onChange={(e) => setForm({ ...form, drawdownDate: e.target.value })} /></Field>
            <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mb-3"><input type="checkbox" checked={!!form.proposed} onChange={(e) => setForm({ ...form, proposed: e.target.checked })} />Proposed, for the budget and long-term plan (posts nothing until drawn down)</label>
            <div className="lg-flex-2" />
            <button className="lg-btn--ghost" onClick={() => setAdding(false)}>Cancel</button>
            <button className="lg-btn lg-mb-3" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Raise loan'}</button>
          </div>
        </div>
      )}
      <DataGrid gridId="borrowings" empty={emptyState('No borrowings recorded.', 'A borrowing is a loan the council has taken out. Record it here and the repayment schedule, interest and outstanding balance follow.')} rows={rows} error={listErr} onRowClick={(r: any) => setOpenId(r.id === openId ? null : r.id)} columns={[
        { key: 'reference', label: 'Reference' },
        { key: 'lender', label: 'Lender' },
        { key: 'purpose', label: 'Purpose' },
        { key: 'principal', label: 'Borrowed', align: 'right' as const, render: (r: any) => fmtMoney(r.principal) },
        { key: 'interestRate', label: 'Rate', align: 'right' as const, render: (r: any) => pct(r.interestRate) },
        { key: 'outstanding', label: 'Outstanding', align: 'right' as const, render: (r: any) => fmtMoney(r.outstanding) },
        { key: 'status', label: 'Status', render: (r: any) => <span className="lg-capitalize">{r.status}</span> },
      ]} />
      {detail && (
        <div className="lg-mt-4 lg-treasury-panels__borrowings-register-card">
          <div className="lg-text-white lg-fw-700 lg-treasury-panels__borrowings-register-band">{detail.reference} — {detail.lender} · repayment schedule</div>
          {detail.status === 'proposed' && canEdit && <div className="lg-fs-md lg-treasury-panels__padding-sp-2-sp-4">This loan is proposed and has posted nothing. <button type="button" className="lg-btn" onClick={async () => { try { await api.drawdownBorrowing(detail.id); load(); setOpenId(null); flash('Loan drawn down and posted to the ledger.'); } catch (e: any) { fail(e); } }}>Draw it down</button></div>}
          <div className="lg-treasury-panels__borrowings-register-box">
            <table className="lg-table"><thead><tr>{['#', 'Due', 'Opening', 'Principal', 'Interest', 'Total', 'Closing', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
              <tbody>{(detail.schedule || []).map((r: any) => (
                <tr key={r.id} className={`${(r.isPaid) ? 'lg-treasury-panels__tr-i5--v1a' : 'lg-treasury-panels__tr-i5--v1b'}`}>
                  <td className="lg-td">{r.seq}</td><td className="lg-td">{fmtDate(r.dueDate)}</td>
                  <td className="lg-td lg-text-right" >{fmtMoney(r.openingBalance)}</td>
                  <td className="lg-td lg-text-right" >{fmtMoney(r.principal)}</td>
                  <td className="lg-td lg-text-right" >{fmtMoney(r.interest)}</td>
                  <td className="lg-td lg-text-right lg-fw-600" >{fmtMoney(r.total)}</td>
                  <td className="lg-td lg-text-right" >{fmtMoney(r.closingBalance)}</td>
                  <td className="lg-td lg-text-right" >{r.isPaid ? <span className="lg-treasury-panels__color-green-750">paid</span> : (canEdit ? <button className="lg-btn--sm" onClick={() => payRepayment(r.id)}>Pay</button> : '')}</td>
                </tr>
              ))}</tbody></table>
          </div>
        </div>
      )}
    </Panel>
  );
}
