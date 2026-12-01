import { useEffect, useState } from 'react';
import { api } from './api';
import { useFlash, cssVars, cssPx } from './ui';
import { Drawer } from './Drawer';
import { RowCog } from './RowCog';
import { DataGrid } from './DataGrid';
import { NoPerm, Panel, Stat, money } from './RatesFunctions';
import { AssessmentPicker } from './RatesFunctions2';
import { CappedRegisterNotice, countRead, countUnavailable, COUNT_UNREAD, type CountState } from './CappedRegisterNotice';
import { useDialogForm, RequiredMark } from './Dialog';
import { DateInput } from './DateInput';
import './styles/screens/batch4.css';

/* `htmlFor` and `required` are how a field here takes part in the required-field
   rule in Dialog.tsx: the marker goes beside the words a sighted reader is
   already looking at, and the label points at the id require() minted. */
function Field({ label, children, w, htmlFor, required }: { label: string; children: any; w?: number; htmlFor?: string; required?: boolean }) {
  return <div className={`lg-field lg-rates-functions3__div-i1 ${(w) ? '' : 'lg-rates-functions3__div-i1--v1b'}`} style={cssVars({ '--lg-rates-functions3-i1-width': cssPx(w) })}><label className="lg-label" htmlFor={htmlFor}>{label}{required ? <RequiredMark /> : null}</label>{children}</div>;
}

// ---- Receipting --------------------------------------------------------------
const TENDERS: Array<[string, string]> = [
  ['cash', 'Cash'], ['cheque', 'Cheque'], ['eftpos', 'EFTPOS'], ['card', 'Credit / debit card'],
  ['bpay', 'BPAY'], ['eft', 'EFT / bank transfer'], ['money_order', 'Money order'], ['other', 'Other'],
];
export function Receipting({ canRun = true }: { canRun?: boolean }) {
  const [picked, setPicked] = useState<any>(null);
  const [detail, setDetail] = useState<any>(null);
  const [recent, setRecent] = useState<any[]>([]);
  const [form, setForm] = useState<any>({ tenderType: 'cash', amount: '' });
  /* `form_` rather than `form`, because `form` is already this panel's receipt
     state. The trailing underscore is the smaller evil against renaming a dozen
     references on a screen that takes money over the counter. */
  const form_ = useDialogForm();
  const [busy, setBusy] = useState(false);
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     Each of the three panels on this screen ran its own 5-second timer over its
     own `msg` state. The `style` passed to the hook is the look this line
     already had (purple hint text rather than a green strip, in the receipting
     and bulk-run panels), so the conversion moves nothing on the screen. */
  const { setFlash, flashRegion } = useFlash('lg-flash--quiet lg-mt-2 lg-mb-0');
  /* `msg` is the RECEIPT LINE: "Receipt R-00412 for $320.00, balance now
     $0.00", in purple under the Take button. Every refusal on this screen used
     to be flashed through it as well, so a payment the API turned down was
     reported to the officer at the counter in exactly the place a receipt is
     reported, while the customer stood there. Refusals go to `err`, in red,
     and they do not clear themselves after five seconds. Both loads also had no
     catch, so an assessment whose balance could not be read simply did not
     appear and no receipt panel opened. */
  const [err, setErr] = useState<string | null>(null);
  const loadRecent = () => api.receipts(picked ? { assessmentId: picked.id } : {}).then(setRecent).catch((e: any) => { setRecent([]); setErr(`Recent receipts could not be read. ${String(e?.message || e)}`); });
  /* HOW MANY RECEIPTS THERE REALLY ARE.
     The all-assessments table is capped at 500, which on a council banking tens
     of thousands of receipts a year is roughly a fortnight. "Recent receipts"
     is an honest heading as far as it goes, but it does not say a fortnight, and
     an officer who scrolls it looking for a receipt number a ratepayer quoted
     draws the wrong conclusion from not finding it - and on a payment, "we have
     no record of that" is the most expensive wrong answer this product gives.
     Counted on its own endpoint, once per assessment change. A failed count is
     STILL not a red box: the receipts themselves loaded, and a red box about a
     missing count on the counter-payments screen would be noise at the worst
     moment. But it used to be swallowed into `null`, which took the "this is a
     fortnight, not the whole year" notice away with it — the defect back in full
     on the screen where "we have no record of that payment" costs the most.
     `countUnavailable()` keeps the notice and drops only the number. */
  const [recentCount, setRecentCount] = useState<CountState>(null);
  useEffect(() => {
    setRecentCount(null);
    api.receiptsCount(picked ? { assessmentId: picked.id } : {}).then(setRecentCount).catch(() => setRecentCount(countUnavailable()));
  }, [picked?.id]);
  const loadDetail = () => picked ? api.assessment(picked.id).then((d) => setDetail(d)).catch((e: any) => { setDetail(null); setErr(`This assessment could not be read, so its balance is not shown. ${String(e?.message || e)}`); }) : Promise.resolve(setDetail(null));
  useEffect(() => { setErr(null); loadRecent(); loadDetail(); /* eslint-disable-next-line */ }, [picked?.id]);
  const flash = (m: string) => { setErr(null); setFlash(m); };
  const fail = (e: any) => { setFlash(null); setErr(String(e?.message || e)); };
  async function take() {
    setBusy(true); setErr(null);
    try {
      const r = await api.createReceipt({ ...form, assessmentId: picked.id });
      flash(`Receipt ${r.receiptNumber} for ${money(form.amount)} — balance now ${money(r.balanceAfter)}.`);
      window.open(api.receiptPrintUrl(r.id), '_blank');
      setForm({ tenderType: 'cash', amount: '' });
      await loadRecent(); await loadDetail();
    } catch (e: any) { fail(e); } finally { setBusy(false); }
  }
  async function reverse(id: string) {
    setErr(null);
    try { await api.reverseReceipt(id); flash('Receipt reversed.'); await loadRecent(); await loadDetail(); } catch (e: any) { fail(e); }
  }
  return (
    <Panel title="Receipting" blurb="Take a payment over the counter (or by phone/mail) against an assessment. Each receipt posts a payment to the ledger, reduces the balance, and prints a numbered official receipt. A dishonoured payment can be reversed.">
      {!canRun && <NoPerm action="taking or reversing a receipt" perm="rates.receipt" />}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <div className="lg-mb-4 lg-rates-functions3__receipting-box"><AssessmentPicker value={picked} onPick={setPicked} /></div>
      {picked && detail && (
        <div className="lg-flex lg-gap-5 lg-wrap lg-items-start">
          <div className="lg-rates-functions3__receipting-box-2 lg-rates-functions3__div-i2">
            <div className="lg-grid lg-gap-3 lg-mb-4 lg-rates-functions3__div-i3">
              <Stat label="Assessment" value={detail.assessmentNumber} />
              <Stat label="Current balance" value={money(detail.balance)} accent />
            </div>
            {canRun && <div className="lg-p-4 lg-rates-functions3__receipting-card">
              <div className="lg-group-head lg-mt-0" >Take a receipt</div>
              <div className="lg-flex lg-gap-3">
                <Field label="Amount ($)" htmlFor={form_.id('amount')} required><input {...form_.require('amount', 'Amount', Number(form.amount) ? form.amount : '')} className="lg-input" value={form.amount ?? ''} onChange={(e) => setForm({ ...form, amount: e.target.value })} placeholder="0.00" /></Field>
                <Field label="Tender"><select className="lg-input" value={form.tenderType} onChange={(e) => setForm({ ...form, tenderType: e.target.value })}>{TENDERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
              </div>
              <div className="lg-flex lg-gap-3">
                <Field label="Reference (cheque / card no.)"><input className="lg-input" value={form.reference ?? ''} onChange={(e) => setForm({ ...form, reference: e.target.value })} /></Field>
                <Field label="Date" w={140}><DateInput type="date" className="lg-input" value={form.receiptDate ?? ''} onChange={(e) => setForm({ ...form, receiptDate: e.target.value })} /></Field>
              </div>
              {form_.banner}
              <button {...form_.saveButton(take, { busy })} className="lg-btn">{busy ? 'Receipting…' : 'Take receipt & print'}</button>
              {form_.whyDisabled}
              {flashRegion}
            </div>}
          </div>
          <div className="lg-rates-functions3__div-i4">
            <div className="lg-group-head">Recent receipts</div>
            <ReceiptTable rows={recent} onReverse={reverse} canReverse={canRun} />
          </div>
        </div>
      )}
      {!picked && (<>
        <div className="lg-group-head">Recent receipts (all assessments)</div>
        <CappedRegisterNotice shown={recent.length} count={recentCount} noun="receipts"
          advice={<>Pick an assessment above to see every receipt taken against it, or open the assessment from the Assessments register and work from its transaction history.</>} />
        <ReceiptTable rows={recent} onReverse={reverse} canReverse={canRun} />
      </>)}
    </Panel>
  );
}
function ReceiptTable({ rows, onReverse, canReverse = true }: { rows: any[]; onReverse: (id: string) => void; canReverse?: boolean }) {
  return (
    <table className="lg-table"><thead><tr><th className="lg-th--last">Receipt #</th><th className="lg-th--last">Date</th><th className="lg-th--last">Assessment</th><th className="lg-th--last">Tender</th><th className="lg-th--last lg-text-right" >Amount</th><th className="lg-th--last">Status</th><th className="lg-th--last lg-rates-functions3__w50"></th></tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.id} className={`${(r.status === 'reversed') ? 'lg-rates-functions3__tr-i5--v1a' : 'lg-rates-functions3__tr-i5--v1b'}`}>
          <td className="lg-td lg-fw-600 lg-text-brand" >{r.receiptNumber}</td>
          <td className="lg-td">{String(r.receiptDate).slice(0, 10)}</td>
          {/* Who paid, beside what they paid it on. A payment made in the resident
              app has no ratepayer of record on many assessments, so the receipt
              named nobody at all — and "who paid this?" is the first question asked
              when somebody rings up about one. */}
          <td className="lg-td">
            {r.assessmentNumber}
            {(r.paidBy || r.ratepayer) && <div className="lg-text-muted lg-fs-sm">{r.paidBy || r.ratepayer}{r.channel === 'portal' ? ' · in the app' : ''}</div>}
          </td>
          <td className="lg-td lg-capitalize" >{String(r.tenderType).replace('_', ' ')}{r.reference ? ` · ${r.reference}` : ''}</td>
          <td className="lg-td lg-text-right lg-fw-600" >{money(r.amount)}</td>
          <td className="lg-td lg-capitalize" >{r.status}</td>
          <td className="lg-td lg-text-right" >
            <RowCog actions={[
              { label: 'Print receipt', onClick: () => window.open(api.receiptPrintUrl(r.id), '_blank') },
              { label: 'Receipt PDF', onClick: () => window.open(api.asPdf(api.receiptPrintUrl(r.id)), '_blank') },
              ...(canReverse && r.status !== 'reversed' ? [{ label: 'Reverse (dishonour)', onClick: () => onReverse(r.id) }] : []),
            ]} />
          </td>
        </tr>
      ))}
        {rows.length === 0 && <tr><td className="lg-td" colSpan={7}>No receipts yet.</td></tr>}</tbody></table>
  );
}

// ---- Direct Debit Run --------------------------------------------------------
export function DirectDebitRun({ canRun = true }: { canRun?: boolean }) {
  const [asAt, setAsAt] = useState('');
  const [preview, setPreview] = useState<any>(null);
  const [runs, setRuns] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  /* `msg` is the GREEN role="status" banner that says how many ratepayers were
     debited. A refused preview and a refused run were both flashed through it,
     so "Run 41: processed 812 debits totalling $261,004.00" and the refusal that
     debited nobody appeared in the same green box. And `loadRuns` had no catch,
     so a refused read printed "No direct debit runs yet". */
  const [err, setErr] = useState<string | null>(null);
  const loadRuns = () => api.ddRuns().then((r) => { setRuns(r); setErr(null); }).catch((e: any) => { setRuns([]); setErr(`The past direct-debit runs could not be read, so none are listed below. ${String(e?.message || e)}`); });
  useEffect(() => { loadRuns(); }, []);
  const flash = (m: string) => { setErr(null); setFlash(m); };
  const fail = (e: any) => { setFlash(null); setErr(String(e?.message || e)); };
  async function doPreview() { setBusy(true); setErr(null); try { setPreview(await api.ddRun(asAt, true)); } catch (e: any) { fail(e); } finally { setBusy(false); } }
  async function process() {
    setBusy(true); setErr(null);
    try { const r = await api.ddRun(asAt, false); flash(`Run ${r.runNumber}: processed ${r.processed} debit(s) totalling ${money(r.total)}.`); setPreview(null); await loadRuns(); }
    catch (e: any) { fail(e); } finally { setBusy(false); }
  }
  return (
    <Panel title="Direct Debit Run" blurb="Process the direct-debit arrangements that are due — each records a payment against its assessment and advances the schedule — then download the bank direct-entry (ABA) file to lodge with your bank. Preview first to see what will be debited.">
      <div className="lg-flex lg-gap-3 lg-items-end lg-mb-4 lg-wrap">
        <Field label="Due on or before" w={180}><DateInput type="date" className="lg-input" value={asAt} onChange={(e) => setAsAt(e.target.value)} /></Field>
        {canRun && <button className="lg-btn--ghost" disabled={busy} onClick={doPreview}>Preview due</button>}
        {canRun && <button className="lg-btn" disabled={busy} onClick={process}>▶ Process direct debit run</button>}
        <a href={api.ddAbaUrl(asAt ? { asAt } : {})} target="_blank" rel="noreferrer" className="lg-btn--ghost lg-inline-block lg-rates-functions3__direct-debit-run-link">ABA file (due)</a>
      </div>
      {!canRun && <NoPerm action="processing a direct-debit run" perm="rates.receipt" />}
      {flashRegion}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {preview && (<>
        <div className="lg-grid lg-gap-3 lg-mb-3 lg-rates-functions3__div-i6">
          <Stat label="Due arrangements" value={preview.count} />
          <Stat label="Total to debit" value={money(preview.total)} accent />
        </div>
        <table className="lg-table"><thead><tr><th className="lg-th--last">Assessment</th><th className="lg-th--last">Account</th><th className="lg-th--last lg-text-right" >Scheduled</th><th className="lg-th--last lg-text-right" >To debit</th></tr></thead>
          <tbody>{preview.items.map((it: any, i: number) => <tr key={i}><td className="lg-td lg-fw-600 lg-text-brand" >{it.assessmentNumber}</td><td className="lg-td">{it.bankBsb || ''} {it.bankAccountMasked || ''}</td><td className="lg-td lg-text-right" >{money(it.amount)}</td><td className="lg-td lg-text-right lg-fw-600" >{money(it.debit)}</td></tr>)}
            {preview.items.length === 0 && <tr><td className="lg-td" colSpan={4}>Nothing due for this date.</td></tr>}</tbody></table>
      </>)}
      <div className="lg-group-head">Past runs</div>
      {/* THIS LIST IS THE MOST RECENT RUNS AND NOT ALL OF THEM, AND IT SAYS SO.
          api.ddRuns() is capped in the API at two hundred rows (see the census
          above listDirectDebitRuns in rates/rates.service.ts). That census is why
          there is NO count endpoint here and why none should be added: nothing on
          this screen aggregates over these rows - the two Stat cards above come
          from the PREVIEW, not from the runs - each row prints an item count and
          an amount that were stored on it when the run happened, and the
          regenerate-the-ABA-file link is per row, so a run that falls off the end
          takes only its own file link with it.

          What the census cannot fix from the server is the impression the screen
          gives. "Past runs" over a table that stops at a round number reads as the
          whole banking history to anybody who has been lodging fortnightly for a
          few years, and two hundred fortnights is under eight of them. So it is
          stated, in the same words the collections panel in ArWorkspace.tsx now
          carries, because the two lists have the same shape and an officer who
          reads one should not have to work out whether the other means something
          different.

          NO NUMBER IS PRINTED HERE ON PURPOSE. The cap lives in one place, in the
          service, and a copy of it in the browser is a second number that drifts
          the moment either side changes.

          WHERE THE SENTENCE POINTS. The third thing a capped list owes its reader
          is what to do instead, and it has to be somewhere they can actually go.
          Every debit a run took is posted to its assessment as a `payment`
          transaction with the method "Direct debit" (recordArrangementPayment in
          rates.service.ts), and the per-assessment ledger that lists it - reached
          by picking the assessment on Rates, Write-Offs & Adjustments - has no cap
          of any kind. So the question actually asked at the counter, "was this
          ratepayer debited, and when", is answered there whether or not the run
          that did it still appears in this list.

          THE LIVE REGION IS MOUNTED WHETHER OR NOT THERE IS ANYTHING IN IT. A
          role="status" inserted together with its own text announces nothing on
          several screen readers, because a live region only announces a CHANGE to
          something already in the tree - so the MESSAGE is what is conditional
          here, never the region. A council with no runs yet is not being warned
          about a cap it has not reached, and the officer whose first run completes
          while this screen is open is told. */}
      <div role="status" aria-live="polite" className="lg-fs-md lg-text-muted lg-mb-2 lg-rates-functions3__direct-debit-run-text">
        {runs.length > 0 ? (
          <>
            These are the most recent runs, not every run the council has ever made. Each debit a run took is also
            posted to the ledger of the assessment it was taken from, and that ledger is complete whatever is listed
            here, so it is the place to check whether a particular ratepayer was debited and when (Rates,
            Write-Offs &amp; Adjustments).
          </>
        ) : null}
      </div>
      <table className="lg-table"><thead><tr><th className="lg-th--last">Run #</th><th className="lg-th--last">Date</th><th className="lg-th--last lg-text-right" >Items</th><th className="lg-th--last lg-text-right" >Total</th><th className="lg-th--last lg-rates-functions3__w120"></th></tr></thead>
        <tbody>{runs.map((r) => <tr key={r.id}><td className="lg-td lg-fw-600 lg-text-brand" >{r.runNumber}</td><td className="lg-td">{String(r.runDate).slice(0, 10)}</td><td className="lg-td lg-text-right" >{r.itemCount}</td><td className="lg-td lg-text-right lg-fw-600" >{money(r.totalAmount)}</td><td className="lg-td lg-text-right" ><a href={api.ddAbaUrl({ runId: r.id })} target="_blank" rel="noreferrer" className="lg-text-brand">ABA file</a></td></tr>)}
          {runs.length === 0 && <tr><td className="lg-td" colSpan={5}>No direct debit runs yet.</td></tr>}</tbody></table>
    </Panel>
  );
}

// ---- Pensioner Subsidy Claim -------------------------------------------------
export function SubsidyClaim() {
  const [years, setYears] = useState<any[]>([]);
  const [yearId, setYearId] = useState('');
  const [data, setData] = useState<any>(null);
  /* Neither read said anything when it failed. The years load had no catch at
     all, so the picker simply stayed empty; and the claim itself was swallowed
     into `null`, which hides the whole claim, so a refused read looked exactly
     like a year in which the council granted no pensioner rebates. This is the
     figure a council claims back from the state. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  useEffect(() => { api.rateYears().then((y) => { setYears(y); const cur = y.find((x: any) => x.isCurrent) || y[0]; if (cur) setYearId(cur.id); }).catch((e: any) => setLoadErr(String(e?.message || e))); }, []);
  useEffect(() => { if (yearId) { setLoadErr(null); api.subsidyClaim(yearId).then((d) => { setData(d); setLoadErr(null); }).catch((e: any) => { setData(null); setLoadErr(String(e?.message || e)); }); } }, [yearId]);
  function exportCsv() {
    if (!data) return;
    const head = ['Assessment', 'Property', 'Ratepayer', 'Rebate', 'Total rebate', 'Government-funded', 'Council-funded'];
    const lines = [head.join(',')].concat((data.lines || []).map((l: any) =>
      [l.assessmentNumber, `"${(l.address || '').replace(/"/g, '""')}"`, `"${(l.ratepayer || '').replace(/"/g, '""')}"`, `"${l.rebate || ''}"`, l.rebateTotal, l.government, l.councilPortion].join(',')));
    lines.push(['', '', '', 'TOTAL', data.totalRebate, data.governmentClaim, data.councilFunded].join(','));
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `pensioner-subsidy-claim-${data.yearCode.replace('/', '-')}.csv`; a.click();
  }
  return (
    <Panel title="Pensioner Rebate Subsidy Claim" blurb="The government-funded portion of pensioner and special rebates for a year — the amount the council claims back from the state. Each rebated assessment is listed with its total rebate split into the government-funded and council-funded shares.">
      <div className="lg-flex lg-gap-3 lg-items-center lg-mb-4 lg-wrap">
        <label className="lg-label lg-mb-0" >Financial year</label>
        <select className="lg-input lg-mb-0 lg-rates-functions3__select-i7" value={yearId} onChange={(e) => setYearId(e.target.value)}>{years.map((y) => <option key={y.id} value={y.id}>{y.code}</option>)}</select>
        {/* LEFT DEAD DELIBERATELY, and it is not a required field: what it is
            waiting for is a CLAIM to export. `!data` is the read still in flight
            or refused, and the sentence directly below says so in words when it
            was refused; `count === 0` is a year with no rebates, which the panel
            below states as well. There is nothing to type and nowhere to put a
            cursor. */}
        <button className="lg-btn--ghost" title="There is no claim to export for this year yet." disabled={!data || data.count === 0} onClick={exportCsv}>Export claim (CSV)</button>
      </div>
      {loadErr && <div className="lg-err lg-mb-3" role="alert">The pensioner subsidy claim could not be read, so nothing is shown below. This is not the same as a year with no rebates. {loadErr}</div>}
      {data && (<>
        <div className="lg-grid lg-gap-3 lg-mb-4 lg-rates-functions3__div-i8">
          <Stat label="Rebated assessments" value={data.count} />
          <Stat label="Total rebate granted" value={money(data.totalRebate)} />
          <Stat label="Government claim" value={money(data.governmentClaim)} accent />
          <Stat label="Council-funded" value={money(data.councilFunded)} />
        </div>
        <table className="lg-table"><thead><tr><th className="lg-th--last">Assessment</th><th className="lg-th--last">Property</th><th className="lg-th--last">Ratepayer</th><th className="lg-th--last">Rebate</th><th className="lg-th--last lg-text-right" >Total</th><th className="lg-th--last lg-text-right" >Government</th><th className="lg-th--last lg-text-right" >Council</th></tr></thead>
          <tbody>{(data.lines || []).map((l: any, i: number) => <tr key={i}><td className="lg-td lg-fw-600 lg-text-brand" >{l.assessmentNumber}</td><td className="lg-td">{l.address || '—'}</td><td className="lg-td">{l.ratepayer || '—'}</td><td className="lg-td">{l.rebate || '—'}</td><td className="lg-td lg-text-right" >{money(l.rebateTotal)}</td><td className="lg-td lg-text-right lg-fw-600" >{money(l.government)}</td><td className="lg-td lg-text-right" >{money(l.councilPortion)}</td></tr>)}
            {(data.lines || []).length === 0 && <tr><td className="lg-td" colSpan={7}>No rebates granted for this year.</td></tr>}</tbody></table>
      </>)}
    </Panel>
  );
}

// ---- Debt Recovery -----------------------------------------------------------
const STAGES: Array<[string, string]> = [
  ['reminder', 'Reminder'], ['overdue_notice', 'Overdue notice'], ['final_notice', 'Final notice'],
  ['legal_referral', 'Legal referral'], ['payment_plan', 'Payment plan'], ['resolved', 'Resolved'],
];
const stageLabel = (s?: string) => (STAGES.find(([k]) => k === s) || [null, '—'])[1];
export function DebtRecovery({ canRun = true }: { canRun?: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [sel, setSel] = useState<any>(null);
  const [actions, setActions] = useState<any[]>([]);
  const [form, setForm] = useState<any>({ stage: 'reminder', generateNotice: true });
  const [runStage, setRunStage] = useState('reminder');
  const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-flash--quiet lg-mt-0 lg-mb-0');
  /* `flash` is the CONFIRMATION, shown in purple hint text beside the bulk-run
     button. Every refusal here used to be flashed through it as well, so a
     refused recovery action and a refused bulk run both appeared in the line
     that means the notices went out. Refusals go to `err` in red, and the
     drawer gets its own copy because the page behind an aria-modal drawer is
     neither visible nor in the accessibility tree.
     The register load had no catch at all: a refused read printed "No
     assessments with an overdue balance", which is the opposite of the truth. */
  const [err, setErr] = useState<string | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.recovery().then((r) => { setRows(r); setLoadErr(null); }).catch((e: any) => { setRows([]); setLoadErr(String(e?.message || e)); });
  /* THE REGISTER SAYS HOW MUCH OF THE DEBT BOOK IT IS SHOWING.
     This is the sibling of the Arrears screen and carried the same defect in a
     worse place. The register is ordered by arrears outstanding, so the 500-row
     cap always fell on the SMALLEST debts - defensible, and exactly why nobody
     noticed. The officer never saw an empty screen; they saw a full one, worked
     it, and never learned the tail existed. On a council where every assessment
     can carry a balance the screen could be showing one per cent of the accounts
     in recovery while looking complete.
     The total outstanding comes back summed over the WHOLE register, not over
     these rows: an officer can accept seeing 500 of 40,000 accounts, but a
     figure headed "total in recovery" that quietly adds up the 500 largest is a
     wrong number, and that is the kind that gets quoted to council. */
  const [count, setCount] = useState<CountState<{ totalOutstanding: number }>>(null);
  const loadCount = () => api.recoveryCount().then(setCount).catch(() => setCount(countUnavailable()));
  useEffect(() => { load(); loadCount(); }, []);
  const read = countRead(count);
  const flash = (m: string) => { setErr(null); setFlash(m); };
  const fail = (e: any) => { setFlash(null); setErr(String(e?.message || e)); };
  async function openActions(r: any) {
    setSel(r); setErr(null); setForm({ stage: 'reminder', generateNotice: true });
    /* Was a bare await: a refused history read rejected, `setActions` never ran
       and the drawer opened showing the PREVIOUS assessment's actions under this
       one's number. */
    try { setActions(await api.recoveryActions(r.assessmentId)); }
    catch (e: any) { setActions([]); setErr(`The recovery history for this assessment could not be read, so none is listed below. ${String(e?.message || e)}`); }
  }
  async function recordAction() {
    setBusy(true); setErr(null);
    try {
      const r = await api.recordRecoveryAction({ ...form, assessmentId: sel.assessmentId });
      flash(`Recorded ${stageLabel(form.stage)}${r.noticeId ? ' + generated notice' : ''}.`);
      if (r.noticeId) window.open(api.noticePrintUrl(r.noticeId), '_blank');
      setActions(await api.recoveryActions(sel.assessmentId)); await load(); await loadCount();
    } catch (e: any) { fail(e); } finally { setBusy(false); }
  }
  async function bulkRun() {
    setBusy(true); setErr(null);
    try { const r = await api.runRecoveryStage({ stage: runStage }); flash(`Generated ${r.generated} ${stageLabel(runStage).toLowerCase()}(s) across overdue assessments.`); await load(); await loadCount(); }
    catch (e: any) { fail(e); } finally { setBusy(false); }
  }
  return (
    <Panel title="Debt Recovery" blurb="The recovery register: every assessment with an overdue balance, its arrears age and the last recovery action taken. Escalate an assessment through the stages (reminder → overdue → final notice → legal referral), generating printable notices, or run a stage in bulk across all overdue accounts.">
      {!canRun && <NoPerm action="recording or running a recovery action" perm="rates.writeoff" />}
      {canRun && <div className="lg-flex lg-gap-3 lg-items-center lg-mb-4 lg-wrap">
        <span className="lg-hint">Bulk generate:</span>
        <select aria-label="Bulk generate: the recovery stage to run for all overdue accounts" className="lg-input lg-mb-0 lg-rates-functions3__select-i9" value={runStage} onChange={(e) => setRunStage(e.target.value)}>{STAGES.filter(([k]) => ['reminder', 'overdue_notice', 'final_notice'].includes(k)).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <button className="lg-btn" disabled={busy} onClick={bulkRun}>Run stage for all overdue</button>
        {flashRegion}
      </div>}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {count && (
        <div className="lg-grid lg-gap-3 lg-mb-4 lg-rates-functions3__div-i8">
          {/* Both tiles ride on the count endpoint. They used to disappear with
              it, so a failed count left the screen with no figures at all and no
              word about why — and "total in recovery" is a figure that gets
              quoted to council, so it says it could not be read instead. */}
          <Stat label="Assessments in recovery" value={read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD} />
          <Stat label="Total outstanding" value={read ? money(read.totalOutstanding) : COUNT_UNREAD} accent />
        </div>
      )}
      <CappedRegisterNotice shown={rows.length} count={count} noun="assessments"
        advice={<>{read ? 'The two figures above are for all of them. ' : ''}These are the largest debts first, so the accounts not listed owe less than the smallest one shown. Open an account directly from the Assessments register to record an action against it.</>} />
      <DataGrid gridId="rates-recovery" rows={rows} error={loadErr}
        columns={[
          { key: 'assessmentNumber', label: 'Assessment', render: (r: any) => <span className="lg-fw-600 lg-text-brand">{r.assessmentNumber}</span> },
          { key: 'address', label: 'Property', render: (r: any) => r.address || '—' },
          { key: 'ratepayer', label: 'Ratepayer', render: (r: any) => r.ratepayer || '—' },
          { key: 'balance', label: 'Balance', align: 'right' as const, render: (r: any) => money(r.balance) },
          { key: 'arrearsOutstanding', label: 'Arrears', align: 'right' as const, render: (r: any) => <span className={`${(Number(r.arrearsOutstanding) > 0) ? 'lg-rates-functions3__span-i11--v1a' : ''}`}>{money(r.arrearsOutstanding)}</span> },
          { key: 'oldestArrears', label: 'Oldest arrears', render: (r: any) => r.oldestArrears ? String(r.oldestArrears).slice(0, 10) : '—' },
          { key: 'lastStage', label: 'Last action', value: (r: any) => r.lastStage ? stageLabel(r.lastStage) : 'none', render: (r: any) => r.lastStage ? <span>{stageLabel(r.lastStage)} <span className="lg-text-muted lg-fs-sm">{r.lastActionDate ? String(r.lastActionDate).slice(0, 10) : ''}</span></span> : <span className="lg-text-muted">none</span> },
        ]}
        actions={[{ label: 'Recovery actions…', onClick: (r: any) => openActions(r) }]} empty="No assessments with an overdue balance." />

      {sel && <Drawer width={620} title={`Recovery — ${sel.assessmentNumber}`} onClose={() => setSel(null)}
        footer={<button className="lg-btn--ghost" onClick={() => setSel(null)}>Close</button>}>
        <div className="lg-drawer-body">
          {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
          <div className="lg-grid lg-gap-3 lg-mb-4 lg-rates-functions3__div-i3">
            <Stat label="Balance" value={money(sel.balance)} accent />
            <Stat label="Arrears outstanding" value={money(sel.arrearsOutstanding)} />
          </div>
          {canRun && <div className="lg-p-3 lg-mb-4 lg-rates-functions3__receipting-card">
            <div className="lg-group-head lg-mt-0" >Record a recovery action</div>
            <div className="lg-flex lg-gap-3 lg-items-end">
              <Field label="Stage"><select className="lg-input" value={form.stage} onChange={(e) => setForm({ ...form, stage: e.target.value })}>{STAGES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
              <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-pb-2"><input type="checkbox" checked={!!form.generateNotice} disabled={!['reminder', 'overdue_notice', 'final_notice'].includes(form.stage)} onChange={(e) => setForm({ ...form, generateNotice: e.target.checked })} /> generate notice</label>
            </div>
            <div className="lg-field"><label className="lg-label">Notes</label><textarea className="lg-input lg-rates-functions3__debt-recovery-textarea" value={form.notes ?? ''} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></div>
            <button className="lg-btn" disabled={busy} onClick={recordAction}>{busy ? 'Recording…' : 'Record action'}</button>
          </div>}
          <div className="lg-group-head">History</div>
          <table className="lg-table"><thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Stage</th><th className="lg-th--last lg-text-right" >Balance</th><th className="lg-th--last">Notes</th><th className="lg-th--last lg-rates-functions3__w50"></th></tr></thead>
            <tbody>{actions.map((a) => <tr key={a.id}><td className="lg-td">{String(a.actionDate).slice(0, 10)}</td><td className="lg-td">{stageLabel(a.stage)}</td><td className="lg-td lg-text-right" >{money(a.amount)}</td><td className="lg-td">{a.notes || '—'}</td><td className="lg-td lg-text-right" >{a.noticeId ? <a href={api.noticePrintUrl(a.noticeId)} target="_blank" rel="noreferrer" className="lg-text-brand">Notice</a> : ''}</td></tr>)}
              {actions.length === 0 && <tr><td className="lg-td" colSpan={5}>No actions recorded yet.</td></tr>}</tbody></table>
        </div>
      </Drawer>}
    </Panel>
  );
}
