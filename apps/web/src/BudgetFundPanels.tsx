import { useEffect, useState } from 'react';
import { api } from './api';
import { PURPLE, useFlash, cssVars, cssPx } from './ui';
import { Panel, money } from './RatesFunctions';
import './styles/screens/batch1.css';

const FUND_LABEL: Record<string, string> = { general: 'General Fund', water: 'Water Fund', sewer: 'Sewer Fund', dwm: 'Domestic Waste' };

/** Quarterly Budget Review Statement (LG Reg cl.203) — original vs revised
 *  budget, approved adjustments, actual YTD, and the RAO's statement. */
export function QbrsPanel({ canEdit = true }: { canEdit?: boolean }) {
  const [years, setYears] = useState<any[]>([]);
  const [yearId, setYearId] = useState('');
  const [quarter, setQuarter] = useState(1);
  const [data, setData] = useState<any>(null);
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     This screen ran its own 5-second timer over its own `msg` state, which was
     one of the nine different lengths of time the product showed the same kind
     of sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  /* A failed load used to leave the whole statement blank with no explanation,
     so a review that could not be read looked identical to a quarter with no
     budget in it. Keep the server's own words. */
  const [err, setErr] = useState<string | null>(null);
  const [rao, setRao] = useState<any>({ position: 'satisfactory', commentary: '', responsibleOfficer: '' });
  useEffect(() => { api.rateYears().then((y) => { setYears(y); const cur = y.find((x: any) => x.isCurrent) || y[0]; if (cur) setYearId(cur.id); }).catch((e: any) => setErr(e?.message || String(e))); }, []);
  const load = () => {
    if (!yearId) return;
    setErr(null);
    api.finQbrs(yearId, quarter).then((d) => { setData(d); if (d.review) setRao({ position: d.review.position, commentary: d.review.commentary || '', responsibleOfficer: d.review.responsibleOfficer || '' }); else setRao({ position: 'satisfactory', commentary: '', responsibleOfficer: '' }); })
      .catch((e: any) => { setData(null); setErr(e?.message || String(e)); });
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [yearId, quarter]);
  const flash = (m: string) => { setErr(null); setFlash(m); };
  /* A refused save used to be flashed into `msg`, the GREEN banner, so a
     responsible accounting officer's statement the server would not take read
     as saved. It goes to the red region `err` already renders. */
  async function saveReview() {
    try { await api.finSaveBudgetReview({ financialYearId: yearId, quarter, ...rao }); load(); flash('Review statement saved.'); } catch (e: any) { setFlash(null); setErr(e?.message || String(e)); }
  }
  const t = data?.totals;
  const Row = ({ l }: { l: any }) => (
    <tr><td className="lg-td">{l.code} · {l.name}</td>
      <td className="lg-td lg-text-right" >{money(l.original)}</td>
      <td className={`lg-td lg-text-right ${(l.adjThisQuarter) ? 'lg-budget-fund-panels__td-i1--v1a' : 'lg-budget-fund-panels__td-i1--v1b'}`}>{l.adjThisQuarter ? money(l.adjThisQuarter) : '—'}</td>
      <td className="lg-td lg-text-right lg-fw-600" >{money(l.revised)}</td>
      <td className="lg-td lg-text-right lg-budget-fund-panels__cell-blue-750">{money(l.actualYtd)}</td></tr>
  );
  return (
    <Panel title="Quarterly Budget Review Statement (QBRS)" blurb="The quarterly budget review required by the Local Government (General) Regulation cl.203: the adopted (original) budget, approved changes (revotes) this quarter, the revised budget, and actual income & expenditure to date — with the responsible accounting officer's statement on whether the council's financial position is satisfactory.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-items-center lg-mb-4">
        <select aria-label="Financial year" className="lg-input lg-mb-0 lg-budget-fund-panels__select-max-w160" value={yearId} onChange={(e) => setYearId(e.target.value)}>{years.map((y) => <option key={y.id} value={y.id}>{y.code}</option>)}</select>
        <div className="lg-flex lg-gap-1">{[1, 2, 3, 4].map((q) => <button key={q} type="button" className={`${(q === quarter ? 'lg-btn' : 'lg-btn--ghost')} lg-budget-fund-panels__button-i2`} aria-pressed={q === quarter} onClick={() => setQuarter(q)}>Q{q}</button>)}</div>
        {data && <span className="lg-hint lg-m-0" >as at {String(data.asAtDate).slice(0, 10)}</span>}
      </div>
      {t && (
        <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
          {[['Revised income', money(t.revisedIncome)], ['Revised expenditure', money(t.revisedExpense)], ['Projected result', money(t.revisedResult)], ['Actual result YTD', money(t.actualResult)]].map(([k, v]) => (
            <div key={k} className="lg-budget-fund-panels__box-bg-brand-wash-bordered lg-budget-fund-panels__div-i3">
              <div className="lg-fs-sm lg-text-muted">{k}</div><div className="lg-fs-xl lg-fw-700 lg-text-brand">{v}</div>
            </div>
          ))}
        </div>
      )}
      {data && (
        <table className="lg-table">
          <thead><tr>{['Account', 'Original', `Q${quarter} change`, 'Revised', 'Actual YTD'].map((h) => <th key={h} className={`lg-th--last ${(h === 'Account') ? 'lg-budget-fund-panels__th-i4--v1a' : 'lg-budget-fund-panels__th-i4--v1b'}`}>{h}</th>)}</tr></thead>
          <tbody>
            <tr><td colSpan={5} className="lg-td lg-fw-700 lg-text-brand lg-budget-fund-panels__cell-bg-brand-wash">Income</td></tr>
            {data.income.map((l: any) => <Row key={l.code} l={l} />)}
            <tr className="lg-fw-700"><td className="lg-td">Total income</td><td className="lg-td lg-text-right" >{money(t.originalIncome)}</td><td className="lg-td"></td><td className="lg-td lg-text-right" >{money(t.revisedIncome)}</td><td className="lg-td lg-text-right" >{money(t.actualIncome)}</td></tr>
            <tr><td colSpan={5} className="lg-td lg-fw-700 lg-text-brand lg-budget-fund-panels__cell-bg-brand-wash">Expenditure</td></tr>
            {data.expenses.map((l: any) => <Row key={l.code} l={l} />)}
            <tr className="lg-fw-700"><td className="lg-td">Total expenditure</td><td className="lg-td lg-text-right" >{money(t.originalExpense)}</td><td className="lg-td"></td><td className="lg-td lg-text-right" >{money(t.revisedExpense)}</td><td className="lg-td lg-text-right" >{money(t.actualExpense)}</td></tr>
          </tbody>
        </table>
      )}
      <div className="lg-mt-5 lg-p-4 lg-budget-fund-panels__box-bg-page-bordered">
        <div className="lg-group-head lg-mt-0" >Responsible accounting officer's statement</div>
        <div className="lg-flex lg-gap-3 lg-items-center lg-mb-2">
          <label className="lg-fs-md">Position:</label>
          <select className="lg-input lg-mb-0 lg-budget-fund-panels__select-max-w200" value={rao.position} onChange={(e) => setRao({ ...rao, position: e.target.value })} disabled={!canEdit}>
            <option value="satisfactory">Satisfactory</option><option value="unsatisfactory">Unsatisfactory</option>
          </select>
          <input className="lg-input lg-mb-0" placeholder="Responsible accounting officer" value={rao.responsibleOfficer} onChange={(e) => setRao({ ...rao, responsibleOfficer: e.target.value })} disabled={!canEdit} />
        </div>
        <textarea className="lg-input lg-budget-fund-panels__textarea-min-h60" placeholder="Commentary on the council's financial position…" value={rao.commentary} onChange={(e) => setRao({ ...rao, commentary: e.target.value })} disabled={!canEdit} />
        {canEdit && <button className="lg-btn" onClick={saveReview}>Save review statement</button>}
      </div>
    </Panel>
  );
}

/** Fund accounting position — each fund (General/Water/Sewer/DWM) balances
 *  independently (no cross-subsidy), with a fund-level trial balance. */
export function FundsPanel() {
  const [funds, setFunds] = useState<any>(null);
  const [fund, setFund] = useState<string>('');
  const [tb, setTb] = useState<any>(null);
  /* "No funds" and "the fund list would not load" drew the same empty panel,
     which on a screen whose whole job is to prove each fund balances is a
     dangerous thing to be unable to tell apart. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.finFunds().then((f) => { setFunds(f); setErr(null); if (f.funds?.[0]) setFund(f.funds[0].fund); }).catch((e: any) => { setFunds(null); setErr(e?.message || String(e)); }); }, []);
  useEffect(() => { if (fund) api.finTrialBalance(fund).then((d) => { setTb(d); setErr(null); }).catch((e: any) => { setTb(null); setErr(e?.message || String(e)); }); }, [fund]);
  return (
    <Panel title="Funds" blurb="NSW councils ring-fence the General, Water, Sewer and Domestic Waste funds with no cross-subsidy. Every ledger journal carries a fund, and because each journal balances, each fund balances on its own — shown here with a fund-level trial balance.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      {funds && (
        /* Picking a fund is what changes the trial balance below, and on a
           <div onClick> that was a mouse-only control (WCAG 2.1.1). A real
           button with the card's styling flushed onto it keeps the appearance
           and gives it focus, Enter and Space for nothing. aria-pressed says
           which one is currently showing. */
        <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
          {funds.funds.map((f: any) => (
            <button key={f.fund} type="button" onClick={() => setFund(f.fund)} aria-pressed={f.fund === fund}
              className={`lg-text-left lg-pointer lg-budget-fund-panels__btn-rounded-inherit-font lg-budget-fund-panels__button-i5 ${(f.fund === fund) ? 'lg-budget-fund-panels__button-i5--v1a' : 'lg-budget-fund-panels__button-i5--v1b'}`} style={cssVars({ '--lg-budget-fund-panels-i5-border': cssPx(`1px solid ${f.fund === fund ? PURPLE : 'var(--lg-line)'}`) })}>
              <div className="lg-fs-md lg-fw-700 lg-text-brand">{FUND_LABEL[f.fund] || f.fund}</div>
              <div className="lg-fs-sm lg-text-muted">{money(f.totalDebit)} · {f.balanced ? <span className="lg-budget-fund-panels__text-green-750">balanced ✓</span> : <span className="lg-text-danger">OUT OF BALANCE</span>}</div>
            </button>
          ))}
        </div>
      )}
      {funds && <div className="lg-hint lg-mb-4" >{funds.allBalanced ? 'All funds balance independently — no cross-subsidy.' : 'One or more funds do not balance — review inter-fund postings.'}</div>}
      {tb && (
        <>
          <div className="lg-group-head">{FUND_LABEL[fund] || fund} — trial balance</div>
          <table className="lg-table">
            <thead><tr><th className="lg-th--last">Code</th><th className="lg-th--last">Account</th><th className="lg-th--last lg-text-right" >Debit</th><th className="lg-th--last lg-text-right" >Credit</th></tr></thead>
            <tbody>
              {tb.accounts.map((a: any) => <tr key={a.code}><td className="lg-td">{a.code}</td><td className="lg-td">{a.name}</td><td className="lg-td lg-text-right" >{a.debit ? money(a.debit) : ''}</td><td className="lg-td lg-text-right" >{a.credit ? money(a.credit) : ''}</td></tr>)}
              <tr className="lg-fw-700"><td className="lg-td" colSpan={2}>Total</td><td className="lg-td lg-text-right" >{money(tb.totalDebit)}</td><td className="lg-td lg-text-right" >{money(tb.totalCredit)}</td></tr>
            </tbody>
          </table>
        </>
      )}
      <InterfundAccounts />
    </Panel>
  );
}


/* INTERFUND ACCOUNTS (the Lockhart demonstration, 12 November). Once accounts
   are put into funds (Chart of Accounts, Fund), a journal with lines in two
   funds is balanced through these, so each fund still balances on its own:
   sewer income on a rates receipt banked in the General Fund, or a bill coded
   to sewer and paid from the General bank account. */
function InterfundAccounts() {
  const [d, setD] = useState<any>(null);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [edit, setEdit] = useState<{ fund: string; fundAccountId: string; generalAccountId: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.finInterfund().then(setD).catch((e: any) => setErr(e?.message || String(e)));
  useEffect(() => { load(); api.finAccounts().then((a) => setAccounts(a.filter((x: any) => x.isActive !== false))).catch(() => setAccounts([])); }, []);
  const save = async () => { if (!edit) return; setErr(null); try { await api.finSaveInterfund(edit); setEdit(null); await load(); } catch (e: any) { setErr(e?.message || String(e)); } };
  const label = (a: any) => `${a.code} ${a.name}`;
  return (
    <div className="lg-mt-5">
      <div className="lg-group-head">Interfund accounts</div>
      <div className="lg-hint lg-mb-2">When a journal has lines in two funds, each fund is balanced through its pair of interfund accounts: one in the fund itself (due to or from the General Fund) and one in the General Fund (due to or from that fund).</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {d && (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Fund</th><th className="lg-th--last">In the fund</th><th className="lg-th--last">In the General Fund</th><th className="lg-th--last"><span className="lg-sr-only">Change</span></th></tr></thead>
          <tbody>
            {['water', 'sewer', 'dwm'].map((f) => {
              const r = (d.interfund || []).find((x: any) => x.fund === f);
              return (
                <tr key={f}>
                  <td className="lg-td">{FUND_LABEL[f] || f}</td>
                  <td className="lg-td">{r ? `${r.fundAccountCode} ${r.fundAccountName}` : <span className="lg-text-muted">Not set</span>}</td>
                  <td className="lg-td">{r ? `${r.generalAccountCode} ${r.generalAccountName}` : <span className="lg-text-muted">Not set</span>}</td>
                  <td className="lg-td"><button type="button" className="lg-btn lg-btn--ghost lg-fs-sm" onClick={() => setEdit({ fund: f, fundAccountId: r?.fundAccountId || '', generalAccountId: r?.generalAccountId || '' })}>{r ? 'Change' : 'Set'}</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {edit && (
        <div className="lg-rx-form">
          <label className="lg-label">In the {FUND_LABEL[edit.fund] || edit.fund}
            <select className="lg-input" value={edit.fundAccountId} onChange={(e) => setEdit({ ...edit, fundAccountId: e.target.value })}><option value="">Choose an account</option>{accounts.map((a) => <option key={a.id} value={a.id}>{label(a)}</option>)}</select></label>
          <label className="lg-label">In the General Fund
            <select className="lg-input" value={edit.generalAccountId} onChange={(e) => setEdit({ ...edit, generalAccountId: e.target.value })}><option value="">Choose an account</option>{accounts.map((a) => <option key={a.id} value={a.id}>{label(a)}</option>)}</select></label>
          <div className="lg-rx-form__wide lg-flex lg-gap-2">
            <button type="button" className="lg-btn" onClick={save}>Save</button>
            <button type="button" className="lg-btn lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
