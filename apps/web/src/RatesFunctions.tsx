import { useEffect, useState } from 'react';
import { api } from './api';
import { PURPLE, fmtDate, fmtMoney, cssVars, cssPx } from './ui';
import { RowCog } from './RowCog';
import { DataGrid, emptyState } from './DataGrid';
import { Explainer, Lead } from './ScreenTabs';
import { AssessmentDrawers } from './AssessmentDrawers';
import { DateInput } from './DateInput';
import './styles/screens/batch4.css';

/* `money` was this file's own amount formatter, and a dozen finance screens
   import it from here rather than write their own. It is now nothing but the
   shared `fmtMoney`, so every one of them changes at once: the same thousands
   separator, the same two decimals, and the minus OUTSIDE the dollar sign.
   The one behavioural change is the empty case, which used to read "$0.00" —
   a figure the council never recorded should not be printed as a balance of
   nothing owing. The name is kept because it is part of this module's surface. */
export const money = fmtMoney;

/**
 * Shown in place of a Rates function's action controls when the signed-in user
 * can SEE the screen but doesn't hold the permission the API enforces for the
 * action on it.
 *
 * Rates is not one permission, it is eight. The API requires rates.levy,
 * rates.receipt, rates.writeoff, rates.refund, rates.hardship, rates.gl or
 * rates.config depending on what you are doing, while the staff app used to
 * check only rates.view — so a Read Only user was shown all thirty Rates
 * screens with every button live, and every one of them answered 403. A button
 * that cannot work should not be a button: telling somebody up front that they
 * need `rates.levy` is a better answer than letting them fill in a form and
 * then handing them a server error.
 *
 * The banner names the permission on purpose. "You don't have permission" sends
 * the officer to the service desk with nothing; "you need rates.levy" lets an
 * administrator grant exactly that in Users & Roles.
 */
export function NoPerm({ action, perm }: { action: string; perm: string }) {
  return (
    <div className="lg-fs-md lg-mb-4 lg-rates-functions__no-perm-card">
      You can view this screen, but {action} needs the <b>{perm}</b> permission, which your role doesn’t have.
      An administrator can grant it in Administration → Users &amp; Roles.
    </div>
  );
}

/**
 * The explanation an officer who may not read a resident's financial
 * circumstances is owed, PUT WHERE THE MISSING COLUMNS AND CONTROLS WERE.
 *
 * This is the `WhyNotYours` pattern GovernanceWorkspace uses for
 * governance.confidential, and it is a different thing from `NoPerm` above.
 * `NoPerm` says "you can see everything on this screen and cannot change it".
 * This one says "you can see that this exists and not what is in it", which is a
 * harder thing for a person to work out from an empty column, because an empty
 * column reads as missing data rather than as a decision. A register showing a
 * dash where the means test should be, with nothing saying why, is how an officer
 * concludes the product is broken and rings somebody about it.
 *
 * The server has already redacted the rows: it does not send the reason, the
 * hardship category or the means test to a caller without the permission, so this
 * is an explanation and never the control itself. Whether to show it is driven by
 * a flag the SERVER put on the rows, not by a `can()` call in the browser, for the
 * same reason GovernanceWorkspace takes an `access` object from the API: two
 * copies of one rule, one of them in the browser, is how a screen ends up
 * describing a rule the server does not apply.
 */
export function WhyNotYours({ what, why, perm }: { what: string; why: string; perm: string }) {
  return (
    <Lead>
      You can see that {what} and not {why}, so some columns on this screen are not filled in and some
      actions are not offered. Reading it needs the <b>{perm}</b> permission as well as rates.view. Nothing is
      broken and no data is missing. An administrator can grant it in Administration → Users &amp; Roles.
    </Lead>
  );
}

// ---- Levy Run ----------------------------------------------------------------
export function LevyRun({ canRun = true }: { canRun?: boolean }) {
  const [years, setYears] = useState<any[]>([]);
  const [yearId, setYearId] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmReverse, setConfirmReverse] = useState(false);
  /* Had no catch at all: a failed read left the year picker empty and the run
     button permanently disabled, with nothing on screen to say why. */
  useEffect(() => { api.rateYears().then((y) => { setYears(y); const cur = y.find((x: any) => x.isCurrent) || y[0]; if (cur) setYearId(cur.id); }).catch((e: any) => setError(String(e?.message || e))); }, []);
  const yearCode = years.find((y) => y.id === yearId)?.code || '';
  async function run() {
    setBusy(true); setError(null); setResult(null);
    try { setResult(await api.levyRun(yearId)); } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }
  async function reverse() {
    setBusy(true); setError(null); setResult(null); setConfirmReverse(false);
    try { const r = await api.reverseLevy(yearId); setResult({ reversed: true, ...r }); } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <Panel title="Levy Run" blurb="Raise (or re-raise) a whole financial year's rates and charges across every active assessment in one batch — the “making of the rate” under the Local Government Act. Safe to re-run: each year's charges are replaced, not duplicated. Authorised users can reverse a levy.">
      <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-4">
        <label className="lg-label lg-mb-0" >Financial year</label>
        <select aria-label="Financial year" className="lg-input lg-mb-0 lg-rates-functions__select-i1" value={yearId} onChange={(e) => setYearId(e.target.value)}>
          {years.map((y) => <option key={y.id} value={y.id}>{y.code}{y.isCurrent ? ' (current)' : ''}</option>)}
        </select>
        {(() => {
          /* Only the current year's charges are on the balance. Said here, at
             the picker, so an officer levying another year knows before they
             press Run what the resident app will and will not show. */
          const cur = years.find((y) => y.isCurrent); const sel = years.find((y) => y.id === yearId);
          if (!cur || !sel || sel.isCurrent) return null;
          const past = String(sel.endDate).slice(0, 10) < String(cur.startDate).slice(0, 10);
          return <span className="lg-hint lg-rates-functions__levy-run-text">{past
            ? `${sel.code} is earlier than the current year, ${cur.code}, so it cannot be levied again here. To charge for an earlier year, use Supplementary Rates, which raises the difference in ${cur.code}.`
            : `${sel.code} is not the current year yet. Its charges join balances, and the resident app, when ${sel.code} becomes current at End of Financial Year.`}</span>;
        })()}
        {/* LEFT DEAD DELIBERATELY. The financial-year picker is not a field the
            officer has to fill in: it opens on the council's own current year,
            chosen in the effect above, so `!yearId` is only ever true when the
            year list could not be READ — and that failure is said in the error
            region on this same panel. Naming "Financial year" and putting the
            cursor in an empty select would send them to a control with nothing in
            it to choose. */}
        {canRun && <>
          <button className="lg-btn" title="No financial year has loaded, so there is no year to levy." disabled={!yearId || busy} onClick={run}>{busy ? 'Running…' : '▶ Run levy'}</button>
          <button className="lg-btn--ghost lg-text-danger lg-rates-functions__levy-run-button" title="No financial year has loaded, so there is no levy to reverse." disabled={!yearId || busy} onClick={() => setConfirmReverse(true)}>↩ Reverse levy</button>
        </>}
      </div>
      {!canRun && <NoPerm action="raising or reversing a levy" perm="rates.levy" />}
      {confirmReverse && (
        <div className="lg-mb-4 lg-rates-functions__levy-run-card">
          <div className="lg-mb-2">Reverse the levy for <b>{yearCode}</b>? This removes the ordinary rates & levies raised for that year across all assessments (supplementary charges are kept) and adjusts balances. This is audited.</div>
          <button className="lg-btn lg-rates-functions__levy-run-button-2" onClick={reverse}>Yes, reverse the levy</button>
          <button className="lg-btn--ghost lg-ml-2" onClick={() => setConfirmReverse(false)}>Cancel</button>
        </div>
      )}
      {error && <div className="lg-err" role="alert">{error}</div>}
      {result && !result.reversed && (
        <div className="lg-grid lg-gap-3 lg-rates-functions__div-i2">
          <Stat label="Year" value={result.yearCode} />
          <Stat label="Assessments processed" value={result.assessmentsProcessed} />
          <Stat label="Charges raised" value={result.chargesRaised} />
          <Stat label="Total levied (gross)" value={money(result.totalLevied)} accent />
          {result.totalRebates > 0 && <Stat label="Rebates / concessions" value={`− ${money(result.totalRebates)}`} />}
          {result.totalRebates > 0 && <Stat label="Net levied" value={money(result.netLevied)} accent />}
          {result.chargesCapped > 0 && <Stat label={`Pegged at ${result.ratePeg}%`} value={`${result.chargesCapped} charge${result.chargesCapped === 1 ? '' : 's'} capped`} />}
          {result.skippedNoConfig > 0 && <Stat label="Skipped (no rate for category)" value={result.skippedNoConfig} />}
        </div>
      )}
      {result && result.reversed && <div className="lg-banner lg-text-danger lg-rates-functions__levy-run-panel" role="status">Levy for <b>{result.yearCode}</b> reversed — {result.chargesReversed} charge(s) removed and balances adjusted.</div>}
    </Panel>
  );
}

// ---- Interest Run ------------------------------------------------------------
export function InterestRun({ canRun = true }: { canRun?: boolean }) {
  const [asAt, setAsAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [preview, setPreview] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  async function run(isPreview: boolean) {
    setBusy(true); setError(null);
    try {
      const r = await api.interestRun(asAt || undefined, isPreview);
      if (isPreview) { setPreview(r); setResult(null); } else { setResult(r); setPreview(null); }
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }
  const show = result || preview;
  return (
    <Panel title="Interest Run" blurb="Accrue overdue interest across every assessment as of a date. Interest is charged on the outstanding balance less the instalments not yet due, from the date it was last accrued (or the first overdue instalment) to the run date. Preview first, then run to post it to the ledger. Safe to re-run — it only accrues the days since the last run.">
      <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-4">
        <label className="lg-label lg-mb-0" >As at date</label>
        <DateInput type="date" className="lg-input" wrapClassName="lg-rates-functions__dateinput-wrap-i3" value={asAt} onChange={(e) => setAsAt(e.target.value)} />
        <span className="lg-hint">(defaults to today)</span>
        {canRun && <>
          <button className="lg-btn--ghost" disabled={busy} onClick={() => run(true)}>{busy ? 'Working…' : 'Preview'}</button>
          <button className="lg-btn" disabled={busy} onClick={() => run(false)}>{busy ? 'Working…' : '▶ Run interest'}</button>
        </>}
      </div>
      {!canRun && <NoPerm action="accruing interest" perm="rates.edit" />}
      {error && <div className="lg-err" role="alert">{error}</div>}
      {show && (
        <>
          {preview && <div className="lg-banner lg-text-brand lg-mb-3 lg-rates-functions__interest-run-panel" role="status">Preview only — nothing has been posted yet.</div>}
          {result && <div className="lg-banner lg-mb-3" role="status">Interest posted to the ledger for {result.assessmentsCharged} assessment{result.assessmentsCharged === 1 ? '' : 's'}.</div>}
          <div className="lg-grid lg-gap-3 lg-rates-functions__div-i2">
            <Stat label="Run date" value={fmtDate(show.runDate)} />
            <Stat label="Interest rate" value={`${show.rate}% p.a. (${show.method})`} />
            <Stat label="Assessments charged" value={show.assessmentsCharged} />
            <Stat label="Total interest" value={money(show.totalInterest)} accent />
          </div>
        </>
      )}
    </Panel>
  );
}

// ---- Arrears -----------------------------------------------------------------
export function Arrears() {
  const [data, setData] = useState<{ rows: any[]; count: number; shown: number; truncated: boolean; totalOutstanding: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewId, setViewId] = useState<string | null>(null);
  /* Clearing the error on success stops a failure from an earlier attempt
     outliving the reload that fixed it, and dropping the data on failure stops
     the tiles and the register showing the previous load's arrears underneath
     a message saying the read failed. */
  const load = () => api.rateArrears().then((d) => { setData(d); setError(null); })
    .catch((e) => { setData(null); setError(String(e.message || e)); });
  useEffect(() => { load(); }, []);
  return (
    <Panel title="Arrears" blurb="Assessments carrying an outstanding balance, highest first. Click a row to open the assessment — record a payment or write-off, raise charges, or edit it.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {data && (
        <>
          <div className="lg-grid lg-gap-3 lg-mb-4 lg-rates-functions__div-i2">
            <Stat label="Assessments in arrears" value={data.count} />
            <Stat label="Total outstanding" value={money(data.totalOutstanding)} accent />
          </div>
          {data.truncated && (
            <Lead>
              <b>Showing the {data.shown.toLocaleString('en-AU')} largest of {data.count.toLocaleString('en-AU')} assessments in arrears.</b>{' '}
              The figures above are for all of them. The filters on the columns below look only at what is
              shown, so a smaller balance will not be found by typing into them.
            </Lead>
          )}
          <DataGrid gridId="rates-arrears" rows={data.rows} error={error} onRowClick={(r) => setViewId(r.id)}
            columns={[
              { key: 'assessmentNumber', label: 'Reference', render: (r: any) => <span className="lg-fw-600 lg-text-brand">{r.assessmentNumber}</span> },
              { key: 'address', label: 'Property', render: (r: any) => r.address || '—' },
              { key: 'category', label: 'Category', render: (r: any) => r.category || '—' },
              { key: 'ratepayer', label: 'Ratepayer', render: (r: any) => r.ratepayer || '—' },
              { key: 'balance', label: 'Balance', align: 'right' as const, render: (r: any) => money(r.balance) },
            ]}
            actions={[{ label: 'Open assessment', onClick: (r: any) => setViewId(r.id) }]} empty={emptyState('No assessments are in arrears.', 'An assessment appears here when rates are overdue, and moves off again when it is paid or an arrangement is made. On a new install nothing is overdue yet.')} />
        </>
      )}
      <AssessmentDrawers id={viewId} onClose={() => setViewId(null)} onChanged={load} />
    </Panel>
  );
}

// ---- Reporting ---------------------------------------------------------------
export function RatesReporting() {
  const [years, setYears] = useState<any[]>([]);
  const [yearId, setYearId] = useState('');
  const [rep, setRep] = useState<any>(null);
  /* Neither read had a catch. The year picker just stayed empty, and the report
     itself was swallowed into `null`, which hides every figure on the panel, so
     a refused read looked exactly like a year in which nothing was levied. */
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.rateYears().then((y) => { setYears(y); const cur = y.find((x: any) => x.isCurrent) || y[0]; if (cur) setYearId(cur.id); }).catch((e: any) => setError(String(e?.message || e))); }, []);
  useEffect(() => { if (yearId) { setError(null); api.rateReports(yearId).then((r) => { setRep(r); setError(null); }).catch((e: any) => { setRep(null); setError(String(e?.message || e)); }); } }, [yearId]);
  return (
    <Panel title="Reporting" blurb="Revenue levied by category and by charge for the selected year, plus total outstanding. Below it, every rates report as at any day, with Excel, PDF and CSV downloads.">
      <div className="lg-flex lg-gap-3 lg-items-center lg-mb-4">
        <label className="lg-label lg-mb-0" >Financial year</label>
        <select aria-label="Financial year" className="lg-input lg-mb-0 lg-rates-functions__select-i1" value={yearId} onChange={(e) => setYearId(e.target.value)}>
          {years.map((y) => <option key={y.id} value={y.id}>{y.code}{y.isCurrent ? ' (current)' : ''}</option>)}
        </select>
      </div>
      {error && <div className="lg-err lg-mb-3" role="alert">The rating report could not be read, so no figures are shown below. This is not the same as a year with nothing levied. {error}</div>}
      {rep && (
        <>
          <div className="lg-grid lg-gap-3 lg-mb-4 lg-rates-functions__div-i2">
            <Stat label="Total levied (gross)" value={money(rep.totalLevied)} accent />
            {rep.totalRebates > 0 && <Stat label="Rebates / concessions" value={`− ${money(rep.totalRebates)}`} />}
            {rep.totalRebates > 0 && <Stat label="Net levied" value={money(rep.netLevied)} accent />}
            <Stat label="Total outstanding (all years)" value={money(rep.totalOutstanding)} />
          </div>
          {rep.totalRebates > 0 && (
            <div className="lg-hint lg-mb-4 lg-rates-functions__rates-reporting-box">Rebate funding split — government {money(rep.rebateGov)} · council {money(rep.rebateCouncil)}.</div>
          )}
          <div className="lg-grid lg-gap-5 lg-rates-functions__div-i7">
            <div>
              <div className="lg-group-head">Revenue by category</div>
              <table className="lg-table"><thead><tr><th className="lg-th--last">Category</th><th className="lg-th--last lg-text-right" >Assessments</th><th className="lg-th--last lg-text-right" >Levied</th></tr></thead>
                <tbody>{rep.byCategory.map((r: any, i: number) => <tr key={i}><td className="lg-td">{r.category}</td><td className="lg-td lg-text-right" >{r.assessments}</td><td className="lg-td lg-text-right lg-fw-600" >{money(r.levied)}</td></tr>)}
                  {rep.byCategory.length === 0 && <tr><td className="lg-td" colSpan={3}>No charges raised for this year yet — run the levy.</td></tr>}</tbody></table>
            </div>
            <div>
              <div className="lg-group-head">Revenue by charge</div>
              <table className="lg-table"><thead><tr><th className="lg-th--last">Charge</th><th className="lg-th--last lg-text-right" >Levied</th></tr></thead>
                <tbody>{rep.byCharge.map((r: any, i: number) => <tr key={i}><td className="lg-td">{r.charge}</td><td className="lg-td lg-text-right lg-fw-600" >{money(r.levied)}</td></tr>)}
                  {rep.byCharge.length === 0 && <tr><td className="lg-td" colSpan={2}>—</td></tr>}</tbody></table>
            </div>
          </div>
        </>
      )}
    </Panel>
  );
}

// ---- General Ledger ----------------------------------------------------------
export function GeneralLedger({ canPost = true }: { canPost?: boolean }) {
  const [sub, setSub] = useState<'post' | 'trial' | 'recon'>('post');
  const SUBS: Array<[typeof sub, string]> = [['post', 'Post to GL'], ['trial', 'Trial Balance'], ['recon', 'Reconciliation']];
  return (
    <div>
      <div className="lg-fs-xl lg-fw-700 lg-text-brand lg-mb-1">General Ledger</div>
      <div className="lg-hint lg-fs-base lg-mb-4 lg-rates-functions__general-ledger-box">Summarise a rating year's activity into a balanced GL journal, view the trial balance, and reconcile the rates debtors control account to the sum of assessment balances.</div>
      <div className="lg-flex lg-gap-1 lg-mb-4 lg-rates-functions__general-ledger-box-2">
        {SUBS.map(([k, l]) => <button key={k} onClick={() => setSub(k)} className={`lg-pointer lg-fs-md lg-fw-600 lg-rates-functions__general-ledger-button lg-rates-functions__button-i8 ${(sub === k) ? 'lg-rates-functions__button-i8--v1a' : 'lg-rates-functions__button-i8--v1b'}`}>{l}</button>)}
      </div>
      {sub === 'post' && <GlPost canPost={canPost} />}
      {sub === 'trial' && <GlTrial />}
      {sub === 'recon' && <GlRecon />}
    </div>
  );
}
function GlPost({ canPost = true }: { canPost?: boolean }) {
  const [years, setYears] = useState<any[]>([]);
  const [yearId, setYearId] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<any>(null);
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /* Had no catch at all: a failed read left the year picker empty and the run
     button permanently disabled, with nothing on screen to say why. */
  useEffect(() => { api.rateYears().then((y) => { setYears(y); const cur = y.find((x: any) => x.isCurrent) || y[0]; if (cur) setYearId(cur.id); }).catch((e: any) => setError(String(e?.message || e))); }, []);
  async function run(pv: boolean) {
    setBusy(true); setError(null);
    try { setRes(await api.glPost(yearId, pv)); setPreview(pv); } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <>
      <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-4">
        <label className="lg-label lg-mb-0" >Financial year</label>
        <select aria-label="Financial year" className="lg-input lg-mb-0 lg-rates-functions__select-i9" value={yearId} onChange={(e) => setYearId(e.target.value)}>{years.map((y) => <option key={y.id} value={y.id}>{y.code}{y.isCurrent ? ' (current)' : ''}</option>)}</select>
        {/* LEFT DEAD DELIBERATELY. The financial-year picker is not a field the
            officer has to fill in: it opens on the council's own current year,
            chosen in the effect above, so `!yearId` is only ever true when the
            year list could not be READ — and that failure is said in the error
            region on this same panel. Naming "Financial year" and putting the
            cursor in an empty select would send them to a control with nothing in
            it to choose. */}
        {canPost && <>
          <button className="lg-btn--ghost" title="No financial year has loaded, so there is nothing to preview." disabled={!yearId || busy} onClick={() => run(true)}>Preview</button>
          <button className="lg-btn" title="No financial year has loaded, so there is nothing to post." disabled={!yearId || busy} onClick={() => run(false)}>▶ Post to GL</button>
        </>}
      </div>
      {!canPost && <NoPerm action="posting rates to the general ledger" perm="rates.gl" />}
      {error && <div className="lg-err" role="alert">{error}</div>}
      {res && (<>
        {preview ? <div className="lg-banner lg-text-brand lg-mb-3 lg-rates-functions__interest-run-panel" role="status">Preview — nothing posted yet.</div>
                 : <div className="lg-banner lg-mb-3" role="status">{res.journalNumber ? <>Posted journal <b>{res.journalNumber}</b> for {res.yearCode}.</> : (res.note || 'Nothing to post.')}</div>}
        {res.lines?.length > 0 && (
          <table className="lg-table lg-rates-functions__gl-post-table">
            <thead><tr><th className="lg-th--last">Account</th><th className="lg-th--last lg-text-right" >Debit</th><th className="lg-th--last lg-text-right" >Credit</th></tr></thead>
            <tbody>
              {res.lines.map((l: any, i: number) => <tr key={i}><td className="lg-td">{l.account}</td><td className="lg-td lg-text-right" >{l.debit ? money(l.debit) : ''}</td><td className="lg-td lg-text-right" >{l.credit ? money(l.credit) : ''}</td></tr>)}
              <tr className="lg-rates-functions__gl-post-row"><td className="lg-td lg-fw-700 lg-text-brand" >Total</td><td className="lg-td lg-text-right lg-fw-700" >{money(res.totalDebit)}</td><td className="lg-td lg-text-right lg-fw-700" >{money(res.totalCredit)}</td></tr>
            </tbody>
          </table>
        )}
      </>)}
    </>
  );
}
function GlTrial() {
  const [tb, setTb] = useState<any>(null);
  /* Had no catch: a failed read left "Loading…" on the screen for ever, which
     reads as a slow network rather than a refusal, and a trial balance nobody
     can see is not the same as one that does not balance. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.glTrialBalance().then(setTb).catch((e: any) => setErr(String(e?.message || e))); }, []);
  if (err) return <div className="lg-err" role="alert">The trial balance could not be read. {err}</div>;
  if (!tb) return <div className="lg-hint">Loading…</div>;
  return (
    <table className="lg-table lg-rates-functions__gl-trial-table">
      <thead><tr><th className="lg-th--last">Account</th><th className="lg-th--last">Type</th><th className="lg-th--last lg-text-right" >Debit</th><th className="lg-th--last lg-text-right" >Credit</th><th className="lg-th--last lg-text-right" >Balance</th></tr></thead>
      <tbody>
        {tb.accounts.map((a: any) => <tr key={a.code}><td className="lg-td">{a.code} {a.name}{a.isControl ? <span className="lg-fs-xs lg-text-brand lg-ml-2">control</span> : ''}</td><td className="lg-td lg-capitalize lg-text-muted" >{a.accountType}</td><td className="lg-td lg-text-right" >{a.debit ? money(a.debit) : ''}</td><td className="lg-td lg-text-right" >{a.credit ? money(a.credit) : ''}</td><td className="lg-td lg-text-right lg-fw-600" >{money(a.balance)}</td></tr>)}
        <tr className="lg-rates-functions__gl-post-row"><td className="lg-td lg-fw-700 lg-text-brand" colSpan={2}>Total {tb.balanced ? '· balanced ✓' : '· NOT balanced'}</td><td className="lg-td lg-text-right lg-fw-700" >{money(tb.totalDebit)}</td><td className="lg-td lg-text-right lg-fw-700" >{money(tb.totalCredit)}</td><td className="lg-td"></td></tr>
      </tbody>
    </table>
  );
}
function GlRecon() {
  const [r, setR] = useState<any>(null);
  /* Same shape, and the figure this panel exists for is whether the control
     account reconciles to the debtors ledger. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.glReconciliation().then(setR).catch((e: any) => setErr(String(e?.message || e))); }, []);
  if (err) return <div className="lg-err" role="alert">The general-ledger reconciliation could not be read. {err}</div>;
  if (!r) return <div className="lg-hint">Loading…</div>;
  return (
    <div className="lg-rates-functions__gl-recon-box">
      <div className="lg-grid lg-gap-3 lg-mb-4 lg-rates-functions__div-i2">
        <Stat label={r.controlAccount} value={money(r.glDebtors)} accent />
        <Stat label="Sum of assessment balances" value={money(r.assessmentBalances)} />
        <Stat label={r.reconciled ? 'Reconciled ✓' : 'Difference'} value={money(r.difference)} />
      </div>
      {!r.reconciled && <div className="lg-hint lg-mb-3" >The difference is rates activity not yet posted to the GL — post each rating year (above) to reconcile the control account to the debtors ledger.</div>}
      {r.postedYears?.length > 0 && (<>
        <div className="lg-group-head">Posted journals</div>
        <table className="lg-table lg-rates-functions__gl-recon-table"><thead><tr><th className="lg-th--last">Year</th><th className="lg-th--last">Journal</th><th className="lg-th--last lg-text-right" >Debit</th></tr></thead>
          <tbody>{r.postedYears.map((y: any, i: number) => <tr key={i}><td className="lg-td">{y.yearCode}</td><td className="lg-td">{y.journalNumber}</td><td className="lg-td lg-text-right" >{money(y.totalDebit)}</td></tr>)}</tbody></table>
      </>)}
    </div>
  );
}

// ---- Framework panel for functions coming in later waves ---------------------
export function Planned({ title, blurb, points }: { title: string; blurb: string; points?: string[] }) {
  return (
    <Panel title={title} blurb={blurb}>
      <div className="lg-rates-functions__planned-card">
        <div className="lg-fs-sm lg-uppercase lg-text-brand lg-fw-700 lg-mb-2 lg-rates-functions__planned-text">Framework in place — building next</div>
        {points && <ul className="lg-pl-5 lg-fs-base lg-rates-functions__planned-list">{points.map((p, i) => <li key={i}>{p}</li>)}</ul>}
      </div>
    </Panel>
  );
}

// ---- Shared bits -------------------------------------------------------------
/* =============================================================================
 * THE LEAD IS ONE SENTENCE. THE REST IS PUT AWAY, NOT DELETED.
 *
 * Measured across the staff app: 101 screens opened with a lead of more than
 * two hundred characters, and nineteen of those with more than three hundred
 * and fifty. Those paragraphs are good writing and they are in the wrong place.
 * They are read once, by the person setting the module up, and then skipped
 * every morning by the officer who already knows what the screen is for,
 * pushing the work itself below the fold on the screen they open forty times a
 * day. The complaint that arrives is that the product is "text heavy", and it
 * is: not because the words are wrong, but because all of them are at the top.
 *
 * So the lead keeps its FIRST SENTENCE and the remainder moves behind a
 * disclosure. That split is almost always the right cut in this codebase,
 * because the leads are written the same way throughout: the first sentence
 * says WHAT the screen is, and everything after it says WHY it works as it
 * does. "A tenant or licensee occupying council property." is what an officer
 * needs at a glance; "A lease grants exclusive possession and a licence does
 * not, which is a real difference in law" is what they need once.
 *
 * Three rules keep it honest:
 *
 *   1. NOTHING IS DELETED and nothing is truncated. The whole text is in the
 *      DOM either way, so the browser's own find, a screen reader and the
 *      measurement sweep all still reach every word.
 *   2. A SHORT LEAD IS LEFT ALONE. Below the threshold there is nothing to
 *      gain, and a disclosure on a one-line blurb is more furniture than prose.
 *   3. A FIRST SENTENCE THAT IS ITSELF LONG IS NOT HIDDEN. If splitting would
 *      leave the lead over the threshold anyway, the whole thing stays visible:
 *      hiding the opening sentence of a screen would be worse than a long one.
 *
 * A screen that wants a better disclosure label than the automatic one passes
 * `detail` and writes its own, which several now do.
 * ===========================================================================*/
const LEAD_MAX = 190;
/** Split a lead after its first sentence, when that is worth doing. */
export function splitLead(blurb: string): { lead: string; rest: string } {
  const text = String(blurb || '').trim();
  if (text.length <= LEAD_MAX) return { lead: text, rest: '' };
  /* The end of the first sentence: a full stop, question or exclamation
     followed by a space and a capital. Not a bare '.', which would cut
     "cl.203", "s555", "1A, 1B" and every abbreviation a council writes. */
  const m = /[.?!]\s+(?=[A-Z“"(])/.exec(text);
  if (!m) return { lead: text, rest: '' };
  const cut = m.index + 1;
  const lead = text.slice(0, cut).trim();
  const rest = text.slice(cut).trim();
  if (!rest || lead.length > LEAD_MAX) return { lead: text, rest: '' };
  return { lead, rest };
}
/** "Leases and licences" -> "leases and licences", for the disclosure label. */
const lowerFirst = (t: string) => (t ? t.charAt(0).toLowerCase() + t.slice(1) : t);

export function Panel({ title, blurb, detail, detailSummary, children }: {
  title: string; blurb: string;
  /** Written by the screen when it wants its own wording. Overrides the split. */
  detail?: any;
  /** Names what is behind the disclosure. Never "More", "Details" or "Read more",
   *  which say nothing and which the staff navigation suite refuses. */
  detailSummary?: string;
  children?: any;
}) {
  const auto = detail ? { lead: String(blurb || '').trim(), rest: '' } : splitLead(blurb);
  const hidden = detail ?? (auto.rest || null);
  return (
    <div>
      <div className="lg-fs-xl lg-fw-700 lg-text-brand lg-mb-1">{title}</div>
      {auto.lead && (
        <div className={`lg-hint lg-fs-base lg-rates-functions__general-ledger-box ${(hidden) ? 'lg-rates-functions__div-i11--v1a' : 'lg-rates-functions__div-i11--v1b'}`}>{auto.lead}</div>
      )}
      {hidden && (
        <div className="lg-mb-4">
          <Explainer summary={detailSummary || `More about ${lowerFirst(title)}`}>{hidden}</Explainer>
        </div>
      )}
      {children}
    </div>
  );
}
export function Stat({ label, value, accent }: { label: string; value: any; accent?: boolean }) {
  return (
    <div className={`lg-rates-functions__stat-box lg-rates-functions__div-i12 ${(accent) ? 'lg-rates-functions__div-i12--v1a' : 'lg-rates-functions__div-i12--v1b'}`} style={cssVars({ '--lg-rates-functions-i12-border': cssPx(`1px solid ${accent ? PURPLE : 'var(--lg-line)'}`) })}>
      <div className={`lg-fs-xs lg-uppercase lg-fw-700 lg-rates-functions__stat-text ${(accent) ? 'lg-rates-functions__div-i13--v1a' : 'lg-rates-functions__div-i13--v1b'}`}>{label}</div>
      <div className="lg-fs-2xl lg-fw-700 lg-mt-1">{value}</div>
    </div>
  );
}
