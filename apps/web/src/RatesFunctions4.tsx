import { useEffect, useState } from 'react';
import { api } from './api';
import { MUT, useFlash, cssVars, cssPx } from './ui';
import { Drawer } from './Drawer';
import { RowCog } from './RowCog';
import { DataGrid, emptyState } from './DataGrid';
import { NoPerm, Panel, Stat, WhyNotYours, money } from './RatesFunctions';
import { AssessmentPicker } from './RatesFunctions2';
import { CustomerTypeahead } from './CustomerTypeahead';
import { Attachments, flushStagedDocs, type StagedDoc } from './Attachments';
import { RefundRequestsPanel } from './RefundRequests';
import { RequiredMark, useDialogForm } from './Dialog';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';

/* `htmlFor` and `required` are how a field here takes part in the required-field
   rule in Dialog.tsx: the marker sits beside the words and the label points at
   the id require() minted. */
function Field({ label, children, w, htmlFor, required }: { label: string; children: any; w?: number; htmlFor?: string; required?: boolean }) {
  return <div className={`lg-field lg-rates-functions4__div-i1 ${(w) ? '' : 'lg-rates-functions4__div-i1--v1b'}`} style={cssVars({ '--lg-rates-functions4-i1-width': cssPx(w) })}><label className="lg-label" htmlFor={htmlFor}>{label}{required ? <RequiredMark /> : null}</label>{children}</div>;
}

/* =============================================================================
 * SUCCESS AND FAILURE, KEPT APART.
 *
 * This file had no error UI at all. Every screen on it declared one `msg` and
 * one `flash()`, and every catch called `flash(e.message)` — so the SAME box
 * that says "Refunded $412.50" also said "403 rates.refund required", in green,
 * or in purple hint text, with role="status". A refused refund, a refused
 * exemption, a failed write-off and a failed reconciliation were all announced
 * to the officer in the box that means a thing worked, politely, as a status
 * rather than an alert. On a screen that moves ratepayers' money that is the
 * worst shape this defect takes: not a silent failure, a failure reported as a
 * success.
 *
 * And every `load` here was `api.x().then(setRows)` with no catch at all, so a
 * failed fetch left an empty register under "No assessments are in credit." or
 * "No hardship applications." — sentences about the council rather than about a
 * request that never came back.
 *
 * `flash` still means success. `fail` means failure, and renders red, with
 * role="alert", and does not clear itself after a few seconds.
 *
 * ---- WHY THIS IS NOW THREE LINES -------------------------------------------
 * This file's own `useFlash` was the right answer arrived at privately, and it
 * is now the kit's: one duration for the whole product instead of the six
 * seconds chosen here, a timer cleared on unmount, and both live regions in the
 * accessibility tree BEFORE there is anything to announce, which the `{msg &&
 * <div role="status">}` and `ErrBanner` below were not — a region inserted with
 * its own text in one commit announces nothing on several screen readers.
 * `screenFlash` keeps this file's `flash` / `fail` vocabulary so the five panels
 * and their forty call sites read exactly as they did.
 *
 * ---- AND WHY A REGISTER'S READ FAILURE IS NOT ON THAT CHANNEL --------------
 * THE DEFECT. `err` used to be DERIVED from the flash channel:
 *
 *     err: tone === 'fail' ? text : null
 *
 * so one piece of state did two jobs, and the rate exemptions register handed
 * that `err` straight to `DataGrid error={err}`. Three things followed, and the
 * third is the one that matters:
 *
 *   1. A SUCCESS ERASED A FAILURE. `setFlash` replaces the state, so an officer
 *      who got a genuine load failure and then successfully marked something
 *      exempt had the failure silently removed from under them.
 *   2. THE FAILURE DISAPPEARED ON A TIMER. The confirmation tone auto-clears
 *      after FLASH_MS. A load failure riding the same state went with it.
 *   3. THE REGISTER THEN FELL BACK TO ITS EMPTY STATE — "No exempt land
 *      recorded." — under a load that had been REFUSED. That is the exact
 *      falsehood that making `error` a required prop on DataGrid exists to
 *      prevent: a refused read reading as an empty register. On the exempt-land
 *      register it is worse than average, because that register is one a council
 *      is required by the Local Government Act to keep, and "there is no exempt
 *      land" is a statement about the council rather than about a request that
 *      never came back.
 *
 * And `load()` had neither half of the house pattern: it did not clear the error
 * when a later read succeeded, and it did not empty the rows when one failed, so
 * a refused reload left the PREVIOUS set of rows on screen underneath the
 * message. (The pattern is the Debtors register in ArWorkspace.tsx.)
 *
 * So a register's read failure now has its OWN state, which nothing else in the
 * screen can write and no timer can clear. `flash` and `fail` are unchanged and
 * still mean "that worked" and "that action was refused", which is what the
 * forty-odd save, refund, write-off and picker call sites in this file want:
 * a refused refund is not a statement about the contents of a register.
 * ===========================================================================*/
function screenFlash(className?: string) {
  const { setFlash, flashRegion } = useFlash(className);
  /* The register read's own state. Separate from the flash channel on purpose:
     see the note above. `loadFail` takes a sentence saying what the officer is
     NOT looking at, because "403" on its own leaves them to work out which of
     the things on the screen is missing. */
  const [err, setErr] = useState<string | null>(null);
  return {
    /** A refused READ of the register below, for DataGrid's `error` prop and for
     *  the table rows that draw their own. Persistent until a read succeeds. */
    err,
    /** The register's read failed: say what is not being shown, and keep saying
     *  it. The rows are emptied by the caller, so nothing on screen is left over
     *  from a read that worked. */
    loadFail: (what: string, e: any) => setErr(`${what} ${e?.message ? String(e.message) : String(e)}`.trim()),
    /** The register's read succeeded. Both halves of the pattern, or the message
     *  outlives the failure it describes. */
    loadOk: () => setErr(null),
    /** The live region for that read failure, mounted whether or not there is
     *  anything in it: a role="alert" inserted together with its own text
     *  announces nothing on several screen readers, so the MESSAGE is what is
     *  conditional and never the region. */
    errRegion: (
      <div role="alert">
        {err ? <div className={`lg-err${className ? ' ' + className : ''}`}>{err}</div> : null}
      </div>
    ),
    flash: (m: string) => setFlash(m),
    fail: (e: any) => setFlash(e?.message ? String(e.message) : String(e), 'fail'),
    flashRegion,
  };
}

// ---- Rate exemptions / non-rateable land -------------------------------------
export function Exemptions({ canRun = true }: { canRun?: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [reasons, setReasons] = useState<Array<{ code: string; label: string }>>([]);
  const [picked, setPicked] = useState<any>(null);
  const form_ = useDialogForm();
  const [form, setForm] = useState<any>({ scope: 'all', section: '555' });
  const [busy, setBusy] = useState(false);
  const { err, loadFail, loadOk, errRegion, flash, fail, flashRegion } = screenFlash('lg-mb-3');
  /* Both halves of the pattern. Clearing the error on success is what stops the
     message outliving the failure; emptying the rows on failure is what stops a
     refused reload leaving the previous register on screen underneath it. */
  const load = () => api.exemptions()
    .then((r) => { setRows(r); loadOk(); })
    .catch((e: any) => { setRows([]); loadFail('The exempt-land register could not be read, so no exempt land is listed below. This is not a statement that the council has none.', e); });
  // The reason list was swallowed: a failed load left "Choose…" alone in the
  // dropdown and an exemption could be granted with no reason recorded. It stays
  // on the flash channel rather than the register's: the register read fine, and
  // what is broken is a picker on the form above it.
  useEffect(() => { load(); api.lookup('RATE_EXEMPTION_REASON').then(setReasons).catch(() => fail('The exemption reason list could not be read, so the Reason box below is empty. Do not grant an exemption without a reason recorded.')); }, []);
  async function apply() {
    if (!picked) return; setBusy(true);
    try { await api.setExemption(picked.id, { rateable: false, scope: form.scope, section: form.section, reason: form.reason }); flash(`${picked.assessmentNumber} marked exempt.`); setPicked(null); setForm({ scope: 'all', section: '555' }); await load(); }
    catch (e: any) { fail(e); } finally { setBusy(false); }
  }
  async function clear(id: string, num: string) {
    try { await api.setExemption(id, { rateable: true }); flash(`${num} is rateable again (re-run the levy to raise charges).`); await load(); } catch (e: any) { fail(e); }
  }
  return (
    <Panel title="Rate Exemptions & Non-Rateable Land" blurb="Mark land that is exempt from rates under the Local Government Act — s555 exempts land entirely (churches, schools, public hospitals, Crown land, public charities), s556 exempts it from the ordinary rate only. Exempt land is excluded when the levy runs. This is the exempt-land register councils are required to keep.">
      {!canRun && <NoPerm action="granting or removing an exemption" perm="rates.config" />}
      {flashRegion}
      {errRegion}
      {canRun && <div className="lg-p-4 lg-mb-4 lg-rates-functions4__exemptions-panel">
        <div className="lg-group-head lg-mt-0" >Grant an exemption</div>
        <div className="lg-mb-3">
          <label className="lg-label" htmlFor={form_.id('assessment')}>Assessment<RequiredMark /></label>
          <AssessmentPicker field={form_.require('assessment', 'Assessment', picked)} value={picked} onPick={setPicked} />
        </div>
        <div className="lg-flex lg-gap-3 lg-wrap">
          <Field label="Scope" w={220}><select className="lg-input" value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value, section: e.target.value === 'ordinary' ? '556' : '555' })}><option value="all">Fully exempt (s555)</option><option value="ordinary">Ordinary rate only (s556)</option></select></Field>
          <Field label="Section" w={110}><input className="lg-input" value={form.section} onChange={(e) => setForm({ ...form, section: e.target.value })} /></Field>
          <Field label="Reason"><select className="lg-input" value={form.reason ?? ''} onChange={(e) => setForm({ ...form, reason: e.target.value })}><option value="">Choose…</option>{reasons.map((r) => <option key={r.code} value={r.label}>{r.label}</option>)}</select></Field>
        </div>
        {form_.banner}
        <button {...form_.saveButton(apply, { busy })} className="lg-btn">Mark exempt</button>
        {form_.whyDisabled}
      </div>}
      <div className="lg-group-head">Exempt-land register</div>
      <DataGrid gridId="rates-exemptions" rows={rows} error={err}
        columns={[
          { key: 'assessmentNumber', label: 'Assessment', render: (r: any) => <span className="lg-fw-600 lg-text-brand">{r.assessmentNumber}</span> },
          { key: 'address', label: 'Property', render: (r: any) => r.address || '—' },
          { key: 'ratepayer', label: 'Ratepayer', render: (r: any) => r.ratepayer || '—' },
          { key: 'section', label: 'Section', value: (r: any) => `s${r.section} ${r.scope}`, render: (r: any) => `s${r.section} · ${r.scope === 'ordinary' ? 'ordinary only' : 'full'}` },
          { key: 'reason', label: 'Reason', render: (r: any) => r.reason || '—' },
          { key: 'rateableValue', label: 'Land value', align: 'right' as const, render: (r: any) => money(r.rateableValue) },
        ]}
        actions={canRun ? [{ label: 'Remove exemption', onClick: (r: any) => clear(r.assessmentId, r.assessmentNumber) }] : []} empty={emptyState('No exempt land recorded.', 'An exemption is land that pays no rates by law, such as a church, a school or a hospital. Record it against the assessment so the exemption is documented and auditable.')} />
    </Panel>
  );
}

// ---- Postponed / deferred rates ----------------------------------------------
export function Postponements({ canRun = true }: { canRun?: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [picked, setPicked] = useState<any>(null);
  const form_ = useDialogForm();
  const [detail, setDetail] = useState<any>(null);
  const [postVal, setPostVal] = useState('');
  const [years, setYears] = useState(5);
  const [busy, setBusy] = useState(false);
  const { err, loadFail, loadOk, errRegion, flash, fail, flashRegion } = screenFlash('lg-mb-3');
  const load = () => api.postponements()
    .then((r) => { setRows(r); loadOk(); })
    .catch((e: any) => { setRows([]); loadFail('The postponed rates register could not be read, so none is listed below and the two figures above are not the council’s.', e); });
  useEffect(() => { load(); }, []);
  // The assessment detail had no catch, so a failed fetch left the current
  // rateable value simply absent and the officer typing an attributable value
  // with nothing to compare it against.
  useEffect(() => { if (picked) api.assessment(picked.id).then(setDetail).catch(fail); else setDetail(null); }, [picked?.id]);
  const active = rows.filter((r) => r.status === 'active');
  const totalActive = active.reduce((s, r) => s + Number(r.postponedAmount), 0);
  async function apply() {
    if (!picked) return; setBusy(true);
    try { await api.setPostponement(picked.id, { postponementValue: postVal }); flash(`Attributable value set on ${picked.assessmentNumber} — re-run the levy (or raise the year) to apply.`); setPicked(null); setPostVal(''); await load(); }
    catch (e: any) { fail(e); } finally { setBusy(false); }
  }
  async function writeOff() {
    setBusy(true);
    try { const r = await api.writeOffPostponements(years); flash(r.writtenOff ? `Wrote off ${r.writtenOff} postponement(s) totalling ${money(r.totalWrittenOff)}.` : `No postponements older than ${years} years.`); await load(); }
    catch (e: any) { fail(e); } finally { setBusy(false); }
  }
  return (
    <Panel title="Postponed / Deferred Rates" blurb="Where land is valued above its current use (e.g. rural land with subdivision potential), rates are charged on a lower attributable value and the difference is postponed (LG Act s585). Postponed rates that have stood for more than five years are written off (s591). Set the attributable value here, then re-run the levy to apply it.">
      <div className="lg-grid lg-gap-3 lg-mb-4 lg-rates-functions4__postponements-max-w-620 lg-rates-functions4__div-i2">
        {/* Both tiles are reduced over the ROWS, so a refused read would make them
            read "0" and "$0.00" — a deferred-revenue figure of nothing, stated as
            a fact. They say what the banner says instead. */}
        <Stat label="Active postponements" value={err ? 'could not be read' : active.length} />
        <Stat label="Total postponed (deferred)" value={err ? 'could not be read' : money(totalActive)} accent />
      </div>
      {!canRun && <NoPerm action="setting an attributable value or running the write-off" perm="rates.config" />}
      {flashRegion}
      {errRegion}
      {canRun && <div className="lg-p-4 lg-mb-4 lg-rates-functions4__postponements-panel">
        <div className="lg-group-head lg-mt-0" >Set attributable value</div>
        <div className="lg-mb-3">
          <label className="lg-label" htmlFor={form_.id('assessment')}>Assessment<RequiredMark /></label>
          <AssessmentPicker field={form_.require('assessment', 'Assessment', picked)} value={picked} onPick={setPicked} />
        </div>
        {detail && <div className="lg-hint lg-mb-2" >Current rateable (land) value: <b>{money(detail.rateableValue)}</b>{detail.postponementValue != null && <> · currently postponed to <b>{money(detail.postponementValue)}</b></>}</div>}
        <div className="lg-flex lg-gap-3 lg-items-end">
          <Field label="Attributable value ($)" w={220}><input className="lg-input" value={postVal} onChange={(e) => setPostVal(e.target.value)} placeholder="e.g. 200000 (blank clears)" /></Field>
          <button {...form_.saveButton(apply, { busy })} className="lg-btn">Apply</button>
          {form_.whyDisabled}
        </div>
        {form_.banner}
      </div>}
      <div className="lg-flex lg-items-center lg-gap-3 lg-mb-3">
        <div className="lg-group-head">Postponed rates register</div>
        <div className="lg-flex-1" />
        {canRun && <>
          <label className="lg-label lg-mb-0" >Write off after</label>
          <select aria-label="Write off after this many years of postponement" className="lg-input lg-mb-0 lg-rates-functions4__postponements-max-w-90" value={years} onChange={(e) => setYears(Number(e.target.value))}>{[3, 4, 5, 6, 7].map((n) => <option key={n} value={n}>{n} yrs</option>)}</select>
          <button className="lg-btn--ghost" disabled={busy} onClick={writeOff}>Run write-off</button>
        </>}
      </div>
      <table className="lg-table"><thead><tr><th className="lg-th--last">Assessment</th><th className="lg-th--last">Property</th><th className="lg-th--last">Year</th><th className="lg-th--last lg-text-right" >Postponed</th><th className="lg-th--last lg-text-right" >Rateable / attributable</th><th className="lg-th--last">Status</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td className="lg-td lg-fw-600 lg-text-brand" >{r.assessmentNumber}</td><td className="lg-td">{r.address || '—'}</td><td className="lg-td">{r.yearCode}</td><td className="lg-td lg-text-right lg-fw-600" >{money(r.postponedAmount)}</td><td className="lg-td lg-text-right" >{money(r.rateableValue)} / {money(r.postponementValue)}</td><td className="lg-td lg-capitalize" >{String(r.status).replace('_', ' ')}</td></tr>)}
          {rows.length === 0 && (err
            ? <tr><td className="lg-td lg-text-danger" role="alert" colSpan={6}>{err}</td></tr>
            : <tr><td className="lg-td" colSpan={6}>No postponed rates.</td></tr>)}</tbody></table>
    </Panel>
  );
}

// ---- Refunds & credit management ---------------------------------------------
export function RefundsCredits({ canRun = true, canApprove = false }: { canRun?: boolean; canApprove?: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [refundFor, setRefundFor] = useState<any>(null);
  const [transferFor, setTransferFor] = useState<any>(null);
  const [amount, setAmount] = useState('');
  const [target, setTarget] = useState<any>(null);
  const xferForm = useDialogForm();
  const [bank, setBank] = useState({ bankBsb: '', bankAccount: '', bankAccountName: '' });
  const [refundReason, setRefundReason] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const { err, loadFail, loadOk, errRegion, flash, fail, flashRegion } = screenFlash('lg-mb-3');
  const load = () => api.credits()
    .then((r) => { setRows(r); loadOk(); })
    .catch((e: any) => { setRows([]); loadFail('The assessments in credit could not be read, so none are listed below and the total credit held is not shown.', e); });
  useEffect(() => { load(); }, []);
  const totalCredit = rows.reduce((s, r) => s + Number(r.credit), 0);
  async function doRefund() {
    setBusy(true);
    try { const r = await api.raiseRefundRequest({ assessmentId: refundFor.assessmentId, amount: Number(amount), reason: refundReason || 'Credit refund', ...bank }); flash(`Refund request ${r.requestNumber} raised for ${money(r.amount)} on ${refundFor.assessmentNumber}. It is paid through accounts payable once the bank details are verified and somebody else approves it.`); setRefundFor(null); setAmount(''); setBank({ bankBsb: '', bankAccount: '', bankAccountName: '' }); setRefundReason(''); setRefreshKey((k) => k + 1); await load(); }
    catch (e: any) { fail(e); } finally { setBusy(false); }
  }
  async function doTransfer() {
    setBusy(true);
    try { await api.transferCredit({ fromId: transferFor.assessmentId, toId: target.id, amount: Number(amount) }); flash(`Transferred ${money(Number(amount))} from ${transferFor.assessmentNumber} to ${target.assessment_number}.`); setTransferFor(null); setTarget(null); setAmount(''); await load(); }
    catch (e: any) { fail(e); } finally { setBusy(false); }
  }
  return (
    <Panel title="Refunds & Credit Management" blurb="Assessments carrying a credit (a negative balance, usually after an overpayment). Refund the credit to the ratepayer through accounts payable, or transfer it to another of their assessments. Each action posts to the ledger with a full audit trail.">
      <div className="lg-grid lg-gap-3 lg-mb-4 lg-rates-functions4__refunds-credits-max-w-460 lg-rates-functions4__div-i2">
        {/* Reduced over the ROWS, so on a refused read they would say the council
            holds nobody's money. They say what the banner says instead. */}
        <Stat label="Assessments in credit" value={err ? 'could not be read' : rows.length} />
        <Stat label="Total credit held" value={err ? 'could not be read' : money(totalCredit)} accent />
      </div>
      {!canRun && <NoPerm action="refunding or transferring a credit" perm="rates.refund" />}
      {flashRegion}
      {errRegion}
      <table className="lg-table"><thead><tr><th className="lg-th--last">Assessment</th><th className="lg-th--last">Property</th><th className="lg-th--last">Ratepayer</th><th className="lg-th--last lg-text-right" >Credit</th><th className="lg-th--last lg-rates-functions4__refunds-credits-w-50"></th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.assessmentId}><td className="lg-td lg-fw-600 lg-text-brand" >{r.assessmentNumber}</td><td className="lg-td">{r.address || '—'}</td><td className="lg-td">{r.ratepayer || '—'}</td><td className="lg-td lg-text-right lg-fw-600 lg-rates-functions4__refunds-credits-cell">{money(r.credit)}</td>
          <td className="lg-td lg-text-right" ><RowCog actions={canRun ? [{ label: 'Refund to ratepayer', onClick: () => { setRefundFor(r); setAmount(String(r.credit)); } }, { label: 'Transfer to another assessment', onClick: () => { setTransferFor(r); setAmount(String(r.credit)); } }] : []} /></td></tr>)}
          {rows.length === 0 && (err
            ? <tr><td className="lg-td lg-text-danger" role="alert" colSpan={5}>{err}</td></tr>
            : <tr><td className="lg-td" colSpan={5}>No assessments are in credit.</td></tr>)}</tbody></table>

      {refundFor && <Drawer width={460} title={`Refund — ${refundFor.assessmentNumber}`} onClose={() => setRefundFor(null)}
        footer={<><button className="lg-btn--ghost" onClick={() => setRefundFor(null)}>Cancel</button><button className="lg-btn" disabled={busy} onClick={doRefund}>{busy ? 'Raising…' : 'Raise refund request'}</button></>}>
        <div className="lg-drawer-body">
          {/* The drawer is aria-modal, so the banner on the page behind it is
              neither visible nor in the accessibility tree. A refused refund is
              said here, where the officer is. */}
          {flashRegion}
          <div className="lg-mb-3">Credit available: <b className="lg-rates-functions4__refunds-credits-cell">{money(refundFor.credit)}</b></div>
          <div className="lg-hint lg-mb-3" >This raises a refund request. The bank details are verified by somebody else, a third person approves it, and it is paid through accounts payable.</div>
          <Field label="Refund amount ($)"><input className="lg-input" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <div className="lg-flex lg-gap-3">
            <Field label="BSB" w={130}><input className="lg-input" inputMode="numeric" value={bank.bankBsb} onChange={(e) => setBank({ ...bank, bankBsb: e.target.value })} /></Field>
            <Field label="Account number"><input className="lg-input" inputMode="numeric" value={bank.bankAccount} onChange={(e) => setBank({ ...bank, bankAccount: e.target.value })} /></Field>
          </div>
          <Field label="Name on the account"><input className="lg-input" value={bank.bankAccountName} onChange={(e) => setBank({ ...bank, bankAccountName: e.target.value })} /></Field>
          <Field label="Reason"><input className="lg-input" value={refundReason} onChange={(e) => setRefundReason(e.target.value)} /></Field>
        </div>
      </Drawer>}
      {transferFor && <Drawer width={520} title={`Transfer credit — ${transferFor.assessmentNumber}`} onClose={() => setTransferFor(null)}
        footer={<><button className="lg-btn--ghost" onClick={() => setTransferFor(null)}>Cancel</button>{xferForm.whyDisabled}<button {...xferForm.saveButton(doTransfer, { busy })} className="lg-btn">{busy ? 'Transferring…' : 'Transfer'}</button></>}>
        <div className="lg-drawer-body">
          {flashRegion}
          <div className="lg-mb-3">Credit available: <b className="lg-rates-functions4__refunds-credits-cell">{money(transferFor.credit)}</b></div>
          {xferForm.banner}
          <div className="lg-field"><label className="lg-label" htmlFor={xferForm.id('target')}>Transfer to<RequiredMark /></label><AssessmentPicker field={xferForm.require('target', 'Transfer to', target)} value={target} onPick={setTarget} placeholder="Search the target assessment…" /></div>
          <Field label="Amount ($)"><input className="lg-input" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        </div>
      </Drawer>}
      <RefundRequestsPanel key={refreshKey} canRun={canRun} canApprove={canApprove} />
    </Panel>
  );
}

// ---- Hardship applications & financial relief --------------------------------
const RELIEF: Array<[string, string]> = [
  ['payment_plan', 'Payment arrangement (s564)'], ['extension', 'Extension of time'],
  ['interest_waiver', 'Interest waiver / remission (s567)'], ['interest_reduction', 'Interest reduction (s567)'],
  ['write_off', 'Write-off (s567 / Regulation)'], ['postponement', 'Postponement / deferral (pensioner accrual)'],
  ['pension_concession', 'Pension concession extension (s577/578)'], ['centrepay', 'Centrepay arrangement'],
  ['valuation_relief', 'Valuation-change relief (s601)'], ['other', 'Other'],
];
const reliefLabel = (r?: string) => (RELIEF.find(([k]) => k === r) || [null, '—'])[1];
const REDUCES_BALANCE = ['interest_waiver', 'interest_reduction', 'write_off', 'valuation_relief'];
const RELIEF_STATUTE: Record<string, string> = { payment_plan: 's564 LGA 1993', extension: 's564 LGA 1993', interest_waiver: 's567 LGA 1993', interest_reduction: 's567 LGA 1993', write_off: 's567 LGA 1993 / Reg', postponement: 's585 LGA 1993', pension_concession: 's577/578 LGA 1993', centrepay: 'Centrepay', valuation_relief: 's601 LGA 1993', other: '' };
const HARDSHIP_CATEGORIES: Array<[string, string]> = [
  ['loss_of_employment', 'Loss of employment'], ['reduced_income', 'Reduced income / hours'], ['illness_injury', 'Illness or injury'],
  ['family_breakdown', 'Family breakdown'], ['bereavement', 'Bereavement / death in family'], ['natural_disaster', 'Natural disaster / emergency'],
  ['business_downturn', 'Business downturn'], ['excessive_increase', 'Excessive rate increase (s601)'], ['cost_of_living', 'Cost-of-living pressure'], ['other', 'Other'],
];
const OWNERSHIP: Array<[string, string]> = [['sole', 'Sole owner'], ['joint', 'Joint owners'], ['company', 'Company'], ['trust', 'Trust'], ['deceased_estate', 'Deceased estate']];
const PENSION_TYPES: Array<[string, string]> = [['age', 'Age pension'], ['disability', 'Disability support'], ['carer', 'Carer payment'], ['veteran', 'DVA / veteran'], ['dva_war_widow', 'War widow(er)'], ['other', 'Other']];
const FREQ: Array<[string, string]> = [['weekly', 'Weekly'], ['fortnightly', 'Fortnightly'], ['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['annually', 'Annually']];
const DOCUMENTS: Array<[string, string]> = [
  ['centrelink', 'Centrelink income statement'], ['bank', 'Bank statements (3 months)'], ['payslips', 'Payslips / income evidence'],
  ['medical', 'Medical certificate'], ['statdec', 'Statutory declaration'], ['bills', 'Utility bills / expense evidence'], ['other', 'Other supporting evidence'],
];
const FREQ_MULT: Record<string, number> = { weekly: 52, fortnightly: 26, monthly: 12, quarterly: 4, annually: 1 };
const annualise = (items: any[]) => (items || []).reduce((s, it) => s + (Number(it.amount) || 0) * (FREQ_MULT[it.frequency] || 1), 0);
const sumBy = (items: any[], k: string) => (items || []).reduce((s, it) => s + (Number(it[k]) || 0), 0);

function ItemTable({ items, onChange, nameKey, namePlaceholder, valueKey, valuePlaceholder, withFreq, options }:
  { items: any[]; onChange: (v: any[]) => void; nameKey: string; namePlaceholder: string; valueKey: string; valuePlaceholder: string; withFreq?: boolean; options?: Array<[string, string]> }) {
  const rows = items || [];
  const set = (i: number, patch: any) => onChange(rows.map((r, j) => j === i ? { ...r, ...patch } : r));
  const add = () => onChange([...rows, withFreq ? { [nameKey]: '', [valueKey]: '', frequency: 'weekly' } : { [nameKey]: '', [valueKey]: '' }]);
  return (
    <div>
      {rows.map((r, i) => (
        <div key={i} className="lg-flex lg-gap-2 lg-mb-1 lg-items-center">
          {/* Every box on a line is named for the column it is in and the line
              it is on. The two text boxes had a placeholder, which the naming
              pass in a11y.ts turns into a name, but a select has no placeholder
              and the "how often" chooser had no name at all: an officer adding
              instalment lines to a hardship application heard "combo box" once
              per line, with nothing saying which line. */}
          {options
            ? <select aria-label={`${namePlaceholder}, line ${i + 1}`} className="lg-input lg-flex-1 lg-mb-0" value={r[nameKey] || ''} onChange={(e) => set(i, { [nameKey]: e.target.value })}><option value="">{namePlaceholder}</option>{options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            : <input aria-label={`${namePlaceholder}, line ${i + 1}`} className="lg-input lg-flex-1 lg-mb-0" placeholder={namePlaceholder} value={r[nameKey] || ''} onChange={(e) => set(i, { [nameKey]: e.target.value })} />}
          <input type="number" aria-label={`${valuePlaceholder}, line ${i + 1}`} className="lg-input lg-mb-0 lg-rates-functions4__item-table-w-110" placeholder={valuePlaceholder} value={r[valueKey] ?? ''} onChange={(e) => set(i, { [valueKey]: e.target.value })} />
          {withFreq && <select aria-label={`How often, line ${i + 1}`} className="lg-input lg-mb-0 lg-rates-functions4__item-table-w-120" value={r.frequency || 'weekly'} onChange={(e) => set(i, { frequency: e.target.value })}>{FREQ.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}
          <button className="lg-rates-functions4__item-table-mini-x" aria-label={`Remove row ${i + 1}`} title="Remove this row" onClick={() => onChange(rows.filter((_, j) => j !== i))}><span aria-hidden="true">✕</span></button>
        </div>
      ))}
      <button className="lg-btn--ghost lg-fs-sm lg-rates-functions4__item-table-btn" onClick={add}>+ Add</button>
    </div>
  );
}

/**
 * THE REGISTER IS TWO REGISTERS, AND THE SERVER DECIDES WHICH ONE ARRIVES.
 *
 * `rates.view` gets THAT an application exists: the assessment, the address, the
 * applicant, the relief sought, the stage, the amount and the dates. That is what
 * a rates officer at a counter needs, so that they do not start recovery against
 * somebody the council has already agreed terms with. `rates.hardship_read` gets
 * WHY: the reason in the resident's own words, the hardship category and the
 * rates-to-income test. The redaction happens in
 * apps/api/src/rates/hardship-access.ts, which is also where the whole argument
 * for the split is written down.
 *
 * SO THIS SCREEN ASKS THE ROWS AND NOT `can()`. `circumstancesRedacted` is a flag
 * the server puts on every row it redacted, exactly as GovernanceWorkspace takes
 * an `access` object from the API instead of re-deriving governance.confidential
 * in the browser. Two copies of an access rule, one of them here, is how a screen
 * ends up describing a rule the server does not apply. The consequence is that
 * with an EMPTY register nothing is explained, which is right: there is no
 * application whose reason is being withheld.
 */
const isRedacted = (rows: any[]) => rows.some((r) => r?.circumstancesRedacted);

export function Hardship({ initialCustomer, canRun = true }: { initialCustomer?: { customerId: string; label: string }; canRun?: boolean } = {}) {
  const [rows, setRows] = useState<any[]>([]);
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState<any | null>(null);
  const [picked, setPicked] = useState<any>(null);
  const [deciding, setDeciding] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [stagedDocs, setStagedDocs] = useState<StagedDoc[]>([]);
  const { err, loadFail, loadOk, errRegion, flash, fail, flashRegion } = screenFlash('lg-mb-3');
  const load = () => api.hardship(filter || undefined)
    .then((r) => { setRows(r); loadOk(); })
    .catch((e: any) => { setRows([]); loadFail('The hardship applications could not be read, so none are listed below. This is not a statement that there are none awaiting a decision.', e); });
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [filter]);
  // Opened from the customer action menu ("Hardship") → start a new application
  // pre-linked to that customer (their contact + property/ownership auto-fill).
  useEffect(() => {
    if (initialCustomer?.customerId) { setPicked(null); setStagedDocs([]); setEditing(blank()); onPickCustomer(initialCustomer); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCustomer?.customerId]);
  function blank() { return { reliefType: 'payment_plan', incomeItems: [], expenseItems: [], assetItems: [], liabilityItems: [], documents: [], principalResidence: true }; }
  async function openEdit(id: string) {
    try { const full = await api.hardshipGet(id); setPicked(null); setStagedDocs([]); setEditing({ ...full, customer: full.applicantCustomerId ? { customerId: full.applicantCustomerId, label: full.customerName } : null }); }
    catch (e: any) { fail(e); }
  }
  async function save() {
    setBusy(true);
    try {
      const relief = editing.reliefType;
      const res = await api.saveHardship({ ...editing, assessmentId: editing.id ? editing.assessmentId : picked?.id, applicantCustomerId: editing.customer?.customerId || null, statutoryReference: RELIEF_STATUTE[relief] || null });
      // Upload any documents staged while the application was still new.
      let extra = '';
      if (stagedDocs.length && res?.id) { await flushStagedDocs('hardship_application', res.id, stagedDocs); extra = ` — ${stagedDocs.length} document${stagedDocs.length === 1 ? '' : 's'} attached`; }
      setStagedDocs([]);
      flash(`Application saved${extra}.`); setEditing(null); setPicked(null); await load();
    } catch (e: any) { fail(e); } finally { setBusy(false); }
  }
  async function cloneApp(id: string, number: string) {
    try { const r = await api.cloneHardship(id); flash(`Cloned ${number} into a new application (awaiting decision).`); await load(); openEdit(r.id); }
    catch (e: any) { fail(e); }
  }
  async function submitDecision() {
    try { const r = await api.decideHardship(deciding.id, { decision: deciding.decision, decidedBy: 'Gloria Jean', decisionReason: deciding.decisionReason, conditions: deciding.conditions, reviewDate: deciding.reviewDate || null }); flash(`Application ${deciding.decision}${r.transactionId ? ' — relief posted to the ledger' : ''}.`); setDeciding(null); await load(); }
    catch (e: any) { fail(e); }
  }
  // Picking the assessment flows through to the customer (ratepayer/owner) and
  // property — filling blanks the officer can still change.
  async function onPickAssessment(a: any) {
    setPicked(a);
    if (!a) return;
    try {
      const lk = await api.resolveLinks({ assessmentId: a.id });
      setEditing((prev: any) => ({
        ...prev,
        applicant: prev.applicant || lk.customer?.name || '',
        customer: prev.customer || (lk.customer ? { customerId: lk.customer.id, label: lk.customer.name } : null),
        contactPhone: prev.contactPhone || lk.customer?.phone || '',
        contactEmail: prev.contactEmail || lk.customer?.email || '',
        ownershipType: prev.ownershipType || lk.ownership || '',
        address: lk.property?.address || prev.address, propertyId: lk.property?.id || prev.propertyId,
      }));
    } catch { /* auto-fill is best-effort */ }
  }
  // Picking a customer directly (Link customer) also flows their contact details
  // and, where the property is known, a suggested ownership type — all blanks the
  // officer can still change.
  async function onPickCustomer(v: any) {
    setEditing((prev: any) => ({ ...prev, customer: v, applicant: prev.applicant || v?.label }));
    if (!v?.customerId) return;
    try {
      const lk = await api.resolveLinks({ customerId: v.customerId });
      setEditing((prev: any) => ({
        ...prev,
        contactPhone: prev.contactPhone || lk.customer?.phone || '',
        contactEmail: prev.contactEmail || lk.customer?.email || '',
        ownershipType: prev.ownershipType || lk.ownership || '',
        address: prev.address || lk.property?.address || '', propertyId: prev.propertyId || lk.property?.id,
      }));
    } catch { /* auto-fill is best-effort */ }
  }
  const statusColor: Record<string, string> = { draft: MUT, applied: 'var(--lg-orange-700-2)', under_review: 'var(--lg-cyan-650)', approved: 'var(--lg-green-750)', declined: 'var(--lg-danger-text)', deferred: 'var(--lg-amber-750-3)', withdrawn: MUT };
  const e = editing || {};
  const annualIncome = annualise(e.incomeItems || []);
  const annualExpenses = annualise(e.expenseItems || []);
  const ratesPayable = Number(e.ratesPayable || 0);
  const ratio = annualIncome > 0 ? (ratesPayable / annualIncome) * 100 : null;
  /* The server has redacted these rows, so the means-test column and the hardship
     category under the applicant's name have nothing to put in them, and "Open /
     edit" would open a drawer the server refuses. Both come out and an explanation
     goes where they were, rather than leaving a column of dashes that reads as
     missing data. `colSpan` on the empty row follows the column count so a
     redacted empty register does not draw a table with a hole in it. */
  const redacted = isRedacted(rows);
  const cols = redacted ? 7 : 8;
  return (
    <Panel title="Financial Hardship Relief" blurb="A complete NSW financial-hardship application: applicant &amp; pensioner status, the hardship circumstances, the applicant's full financial position (income, expenses, assets and liabilities) with the rates-to-income test, the relief sought (LG Act s564 payment arrangement, s567 interest remission / write-off, s577/578 pension concession, s601 valuation relief, Centrepay, deferral), supporting documents and declaration — then an officer decision with reasons, conditions and a review date. Approving a balance-reducing relief posts it to the ledger.">
      <div className="lg-flex lg-gap-2 lg-items-center lg-mb-4 lg-wrap">
        {[['', 'All'], ['applied', 'Awaiting decision'], ['under_review', 'Under review'], ['approved', 'Approved'], ['declined', 'Declined'], ['deferred', 'Deferred']].map(([k, l]) => <button key={k} type="button" className={`${(filter === k ? 'lg-btn' : 'lg-btn--ghost')} lg-rates-functions4__button-i4`} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>)}
        <div className="lg-flex-1" />
        {canRun && <button className="lg-btn" onClick={() => { setPicked(null); setStagedDocs([]); setEditing(blank()); }}>+ Log application</button>}
      </div>
      {!canRun && <NoPerm action="logging, editing or deciding a hardship application" perm="rates.hardship" />}
      {redacted && <WhyNotYours
        what="a hardship application has been made on this assessment, what relief was asked for and what was decided"
        why="the resident’s circumstances behind it: the reason in their own words, their household’s income and expenses, or the documents they supplied"
        perm="rates.hardship_read" />}
      {flashRegion}
      {errRegion}
      <table className="lg-table"><thead><tr><th className="lg-th--last">Assessment</th><th className="lg-th--last">Applicant</th><th className="lg-th--last">Relief sought</th>{!redacted && <th className="lg-th--last lg-text-right" >Rates/income</th>}<th className="lg-th--last lg-text-right" >Amount</th><th className="lg-th--last lg-text-right" >Balance</th><th className="lg-th--last">Status</th><th className="lg-th--last lg-rates-functions4__refunds-credits-w-50"></th></tr></thead>
        <tbody>{rows.map((h) => <tr key={h.id}><td className="lg-td lg-fw-600 lg-text-brand" >{h.assessmentNumber}<div className="lg-fw-400 lg-text-muted lg-fs-sm">{h.address || ''}</div></td>
          <td className="lg-td">{h.applicant || '—'}{!redacted && <div className="lg-text-muted lg-fs-sm">{(HARDSHIP_CATEGORIES.find(([k]) => k === h.hardshipCategory) || [null, ''])[1]}{h.eligiblePensioner ? ' · pensioner' : ''}</div>}</td>
          <td className="lg-td">{reliefLabel(h.reliefType)}</td>
          {!redacted && <td className="lg-td lg-text-right" >{h.ratesToIncomeRatio != null ? <span className={`lg-fw-600 ${(Number(h.ratesToIncomeRatio) >= 5) ? 'lg-rates-functions4__span-i5--v1a' : 'lg-rates-functions4__span-i5--v1b'}`}>{Number(h.ratesToIncomeRatio).toFixed(1)}%</span> : '—'}</td>}
          <td className="lg-td lg-text-right" >{h.amount != null ? money(h.amount) : '—'}</td><td className="lg-td lg-text-right" >{money(h.balance)}</td>
          <td className="lg-td"><span className="lg-fw-600 lg-capitalize lg-rates-functions4__span-i6" style={cssVars({ '--lg-rates-functions4-i6-color': cssPx(statusColor[h.status] || 'var(--lg-grey-650)') })}>{String(h.status).replace('_', ' ')}</span></td>
          {/* An officer who may not READ the application is not offered a control
              that opens it. "Clone application" goes too: cloning copies the reason,
              the means test and the documents into a new row, which is a read of
              every one of them however the result is displayed. Only the decision
              stays, and only for somebody holding rates.hardship, who is granted
              rates.hardship_read by db/seed/0126 and therefore never sees this. */}
          <td className="lg-td lg-text-right" ><RowCog actions={!canRun ? [] : [
            ...(['applied', 'under_review', 'deferred'].includes(h.status) ? [{ label: 'Decision…', onClick: () => setDeciding({ id: h.id, decision: 'approved' }) }] : []),
            ...(redacted ? [] : [
              { label: 'Open / edit', onClick: () => openEdit(h.id) },
              { label: 'Clone application', onClick: () => cloneApp(h.id, h.assessmentNumber) },
            ]),
          ]} /></td></tr>)}
          {rows.length === 0 && (err
            ? <tr><td className="lg-td lg-text-danger" role="alert" colSpan={cols}>{err}</td></tr>
            : <tr><td className="lg-td" colSpan={cols}>No hardship applications.</td></tr>)}</tbody></table>

      {editing && <Drawer width={760} title={editing.id ? `Hardship application — ${editing.assessmentNumber || ''}` : 'Log hardship application'} onClose={() => setEditing(null)}
        footer={<><button className="lg-btn--ghost" onClick={() => setEditing(null)}>Cancel</button><button className="lg-btn" disabled={busy || (!editing.id && !picked)} onClick={save}>{busy ? 'Saving…' : 'Save application'}</button></>}>
        <div className="lg-drawer-body">
          {flashRegion}
          {/* Applicant & property */}
          {editing.id ? <div className="lg-field"><label className="lg-label">Assessment</label><div className="lg-fw-600 lg-text-brand">{editing.assessmentNumber} · {editing.address || ''}</div></div>
            : <div className="lg-field"><label className="lg-label">Assessment<RequiredMark /></label><AssessmentPicker value={picked} onPick={onPickAssessment} />
              {picked && e.address && <div className="lg-hint lg-mt-1" >Property: <b>{e.address}</b>{e.customer?.label ? <> · Ratepayer/owner: <b>{e.customer.label}</b> (auto-filled — change below if needed)</> : ''}</div>}</div>}
          <div className="lg-flex lg-gap-3">
            <Field label="Applicant name"><input className="lg-input" value={e.applicant ?? ''} onChange={(ev) => setEditing({ ...e, applicant: ev.target.value })} /></Field>
            <Field label="Link customer"><CustomerTypeahead value={e.customer || null} onChange={onPickCustomer} placeholder="Search customers…" /></Field>
          </div>
          <div className="lg-flex lg-gap-3">
            <Field label="Phone"><input className="lg-input" value={e.contactPhone ?? ''} onChange={(ev) => setEditing({ ...e, contactPhone: ev.target.value })} /></Field>
            <Field label="Email"><input className="lg-input" value={e.contactEmail ?? ''} onChange={(ev) => setEditing({ ...e, contactEmail: ev.target.value })} /></Field>
          </div>
          <div className="lg-flex lg-gap-3">
            <Field label="Ownership"><select className="lg-input" value={e.ownershipType || ''} onChange={(ev) => setEditing({ ...e, ownershipType: ev.target.value })}><option value="">Not set</option>{OWNERSHIP.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
            <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mt-6"><input type="checkbox" checked={e.principalResidence !== false} onChange={(ev) => setEditing({ ...e, principalResidence: ev.target.checked })} /> Principal place of residence</label>
          </div>
          <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-rates-functions4__hardship-label"><input type="checkbox" checked={!!e.eligiblePensioner} onChange={(ev) => setEditing({ ...e, eligiblePensioner: ev.target.checked })} /> Eligible pensioner</label>
          {e.eligiblePensioner && <div className="lg-flex lg-gap-3">
            <Field label="Pension type"><select className="lg-input" value={e.pensionType || ''} onChange={(ev) => setEditing({ ...e, pensionType: ev.target.value })}><option value="">Not set</option>{PENSION_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
            <Field label="Pensioner card no."><input className="lg-input" value={e.pensionerCardNumber ?? ''} onChange={(ev) => setEditing({ ...e, pensionerCardNumber: ev.target.value })} /></Field>
            <Field label="Centrelink ref."><input className="lg-input" value={e.centrelinkReference ?? ''} onChange={(ev) => setEditing({ ...e, centrelinkReference: ev.target.value })} /></Field>
          </div>}

          {/* Hardship circumstances */}
          <div className="lg-rates-functions4__hardship-sec-head">Hardship circumstances</div>
          <div className="lg-flex lg-gap-3">
            <Field label="Category"><select className="lg-input" value={e.hardshipCategory || ''} onChange={(ev) => setEditing({ ...e, hardshipCategory: ev.target.value })}><option value="">Not set</option>{HARDSHIP_CATEGORIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
            <Field label="Adults" w={90}><input type="number" className="lg-input" value={e.householdAdults ?? ''} onChange={(ev) => setEditing({ ...e, householdAdults: ev.target.value })} /></Field>
            <Field label="Dependents" w={90}><input type="number" className="lg-input" value={e.householdDependents ?? ''} onChange={(ev) => setEditing({ ...e, householdDependents: ev.target.value })} /></Field>
          </div>
          <div className="lg-field"><label className="lg-label">Reason / circumstances</label><textarea className="lg-input lg-rates-functions4__hardship-textarea" value={e.reason ?? ''} onChange={(ev) => setEditing({ ...e, reason: ev.target.value })} placeholder="Describe what has changed and why paying the rates would cause hardship." /></div>

          {/* Financial position */}
          <div className="lg-rates-functions4__hardship-sec-head">Financial position</div>
          <div className="lg-fs-md lg-fw-600 lg-rates-functions4__hardship-tone">Income (all household sources)</div>
          <ItemTable items={e.incomeItems || []} onChange={(v) => setEditing({ ...e, incomeItems: v })} nameKey="source" namePlaceholder="Source (wages, Centrelink, rent…)" valueKey="amount" valuePlaceholder="Amount" withFreq />
          <div className="lg-fs-md lg-fw-600 lg-rates-functions4__hardship-tone-2">Living expenses</div>
          <ItemTable items={e.expenseItems || []} onChange={(v) => setEditing({ ...e, expenseItems: v })} nameKey="category" namePlaceholder="Category (rent, food, utilities…)" valueKey="amount" valuePlaceholder="Amount" withFreq />
          <div className="lg-flex lg-gap-5">
            <div className="lg-flex-1">
              <div className="lg-fs-md lg-fw-600 lg-rates-functions4__hardship-tone-2">Assets</div>
              <ItemTable items={e.assetItems || []} onChange={(v) => setEditing({ ...e, assetItems: v })} nameKey="type" namePlaceholder="Asset (property, vehicle, savings…)" valueKey="value" valuePlaceholder="Value" />
            </div>
            <div className="lg-flex-1">
              <div className="lg-fs-md lg-fw-600 lg-rates-functions4__hardship-tone-2">Liabilities / debts</div>
              <ItemTable items={e.liabilityItems || []} onChange={(v) => setEditing({ ...e, liabilityItems: v })} nameKey="type" namePlaceholder="Debt (mortgage, loans, arrears…)" valueKey="balance" valuePlaceholder="Balance" />
            </div>
          </div>
          <div className="lg-mt-3 lg-fs-md lg-flex lg-gap-5 lg-wrap lg-rates-functions4__hardship-panel">
            <span>Annual income <b>{money(annualIncome)}</b></span>
            <span>Annual expenses <b>{money(annualExpenses)}</b></span>
            <span>Net <b className={`${(annualIncome - annualExpenses < 0) ? 'lg-rates-functions4__b-i7--v1a' : 'lg-rates-functions4__b-i7--v1b'}`}>{money(annualIncome - annualExpenses)}</b></span>
            <span>Assets <b>{money(sumBy(e.assetItems || [], 'value'))}</b></span>
            <span>Liabilities <b>{money(sumBy(e.liabilityItems || [], 'balance'))}</b></span>
            {ratio != null && <span>Rates are <b className={`${(ratio >= 5) ? 'lg-rates-functions4__b-i8--v1a' : 'lg-rates-functions4__b-i8--v1b'}`}>{ratio.toFixed(1)}%</b> of income {ratio >= 5 ? '(meets the 5% hardship test)' : '(under the 5% guide)'}</span>}
            {editing.id && ratesPayable > 0 && <span className="lg-text-muted">Current-year rates {money(ratesPayable)}</span>}
          </div>

          {/* Relief sought */}
          <div className="lg-rates-functions4__hardship-sec-head">Relief sought</div>
          <div className="lg-flex lg-gap-3">
            <Field label="Relief"><select className="lg-input" value={e.reliefType} onChange={(ev) => setEditing({ ...e, reliefType: ev.target.value })}>{RELIEF.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
            {REDUCES_BALANCE.includes(e.reliefType) && <Field label="Relief amount ($) — posted on approval"><input type="number" className="lg-input" value={e.amount ?? ''} onChange={(ev) => setEditing({ ...e, amount: ev.target.value })} /></Field>}
          </div>
          <div className="lg-fs-sm lg-text-muted lg-rates-functions4__hardship-box">{RELIEF_STATUTE[e.reliefType] ? `Legislative basis: ${RELIEF_STATUTE[e.reliefType]}.` : ''} A balance-reducing relief (interest waiver/reduction, write-off, valuation relief) posts to the ledger when approved.</div>

          {/* Supporting documents */}
          <div className="lg-rates-functions4__hardship-sec-head">Supporting documents provided</div>
          <div className="lg-flex lg-wrap lg-rates-functions4__hardship-box-2">
            {DOCUMENTS.map(([k, l]) => {
              const on = (e.documents || []).includes(k);
              return <label key={k} className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-rates-functions4__hardship-w-220">
                <input type="checkbox" checked={on} onChange={(ev) => setEditing({ ...e, documents: ev.target.checked ? [...(e.documents || []), k] : (e.documents || []).filter((x: string) => x !== k) })} /> {l}
              </label>;
            })}
          </div>
          <div className="lg-mt-3">
            <div className="lg-fs-sm lg-fw-600 lg-text-brand lg-mb-2">Attached files</div>
            <Attachments entityCode="hardship_application" recordId={e.id} staged={stagedDocs} onStagedChange={setStagedDocs} />
          </div>

          {/* Declaration */}
          <div className="lg-rates-functions4__hardship-sec-head">Declaration &amp; consent</div>
          <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mb-1"><input type="checkbox" checked={!!e.declarationSigned} onChange={(ev) => setEditing({ ...e, declarationSigned: ev.target.checked })} /> The applicant declares the information given is true and complete.</label>
          <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mb-2"><input type="checkbox" checked={!!e.privacyConsent} onChange={(ev) => setEditing({ ...e, privacyConsent: ev.target.checked })} /> The applicant consents to Council collecting and using this information to assess the application (Privacy &amp; Personal Information Protection Act 1998).</label>
          <div className="lg-flex lg-gap-3">
            <Field label="Signed by"><input className="lg-input" value={e.declarationName ?? ''} onChange={(ev) => setEditing({ ...e, declarationName: ev.target.value })} /></Field>
            <Field label="Date signed" w={160}><DateInput type="date" className="lg-input" value={e.declarationDate ? String(e.declarationDate).slice(0, 10) : ''} onChange={(ev) => setEditing({ ...e, declarationDate: ev.target.value })} /></Field>
          </div>

          {/* Officer assessment */}
          <div className="lg-rates-functions4__hardship-sec-head">Officer assessment (internal)</div>
          <div className="lg-field"><label className="lg-label">Assessment notes / recommendation</label><textarea className="lg-input lg-rates-functions4__hardship-textarea-2" value={e.assessmentNotes ?? ''} onChange={(ev) => setEditing({ ...e, assessmentNotes: ev.target.value })} /></div>
          <div className="lg-field"><label className="lg-label">Notes</label><textarea className="lg-input lg-rates-functions4__hardship-textarea-3" value={e.notes ?? ''} onChange={(ev) => setEditing({ ...e, notes: ev.target.value })} /></div>
        </div>
      </Drawer>}

      {deciding && <Drawer width={480} title="Record decision" onClose={() => setDeciding(null)}
        footer={<><button className="lg-btn--ghost" onClick={() => setDeciding(null)}>Cancel</button><button className="lg-btn" onClick={submitDecision}>Record decision</button></>}>
        <div className="lg-drawer-body">
          {flashRegion}
          <Field label="Decision"><select className="lg-input" value={deciding.decision} onChange={(ev) => setDeciding({ ...deciding, decision: ev.target.value })}>
            {[['approved', 'Approve'], ['declined', 'Decline'], ['deferred', 'Defer (need more information)'], ['withdrawn', 'Withdraw']].map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></Field>
          <div className="lg-field"><label className="lg-label">Reason for the decision</label><textarea className="lg-input lg-rates-functions4__hardship-textarea" value={deciding.decisionReason ?? ''} onChange={(ev) => setDeciding({ ...deciding, decisionReason: ev.target.value })} /></div>
          <div className="lg-field"><label className="lg-label">Conditions (for an approval)</label><textarea className="lg-input lg-rates-functions4__hardship-textarea-2" value={deciding.conditions ?? ''} onChange={(ev) => setDeciding({ ...deciding, conditions: ev.target.value })} placeholder="e.g. maintain the agreed instalments; notify Council of any change of circumstances." /></div>
          <Field label="Review date" w={180}><DateInput type="date" className="lg-input" value={deciding.reviewDate ?? ''} onChange={(ev) => setDeciding({ ...deciding, reviewDate: ev.target.value })} /></Field>
        </div>
      </Drawer>}
    </Panel>
  );
}

// ---- Statutory rating statement ----------------------------------------------
export function StatutoryStatement() {
  const [years, setYears] = useState<any[]>([]);
  const [yearId, setYearId] = useState('');
  const [d, setD] = useState<any>(null);
  /* Both loads were silent, and the statement one swallowed into `setD(null)`.
     The whole screen then rendered nothing at all below the year selector, with
     no heading, no message and no way to tell a failed request from a year that
     has not been levied. These are the figures behind the annual return to the
     Office of Local Government. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.rateYears().then((y) => { setYears(y); const cur = y.find((x: any) => x.isCurrent) || y[0]; if (cur) setYearId(cur.id); }).catch((e: any) => setErr(e.message || String(e))); }, []);
  useEffect(() => { if (yearId) api.ratingStatement(yearId).then((r) => { setErr(null); setD(r); }).catch((e: any) => { setErr(e.message || String(e)); setD(null); }); }, [yearId]);
  return (
    <Panel title="Statutory Rating Statement" blurb="The rating picture for a year in one place — revenue by category and charge, rebates and their government/council split, exempt and postponed land, the outstanding balance aged into buckets, and the collection rate. The figures behind the annual return to the Office of Local Government.">
      <div className="lg-flex lg-gap-3 lg-items-center lg-mb-4">
        <label className="lg-label lg-mb-0" >Financial year</label>
        <select className="lg-input lg-mb-0 lg-rates-functions4__statutory-statement-max-w-200" value={yearId} onChange={(e) => setYearId(e.target.value)}>{years.map((y) => <option key={y.id} value={y.id}>{y.code}</option>)}</select>
      </div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {d && (<>
        <div className="lg-grid lg-gap-3 lg-mb-5 lg-rates-functions4__div-i9">
          <Stat label="Total levied" value={money(d.totalLevied)} accent />
          <Stat label="Rebates granted" value={money(d.totalRebates)} />
          <Stat label="Net levied" value={money(d.netLevied)} />
          <Stat label="Collected this year" value={money(d.collectedThisYear)} />
          <Stat label="Collection rate" value={`${d.collectionRate}%`} />
          <Stat label="Outstanding" value={money(d.totalOutstanding)} />
        </div>
        <div className="lg-grid lg-gap-5 lg-rates-functions4__div-i10">
          <div>
            <div className="lg-group-head">Revenue by category</div>
            <table className="lg-table"><thead><tr><th className="lg-th--last">Category</th><th className="lg-th--last lg-text-right" >Assessments</th><th className="lg-th--last lg-text-right" >Levied</th></tr></thead>
              <tbody>{(d.byCategory || []).map((r: any, i: number) => <tr key={i}><td className="lg-td">{r.category}</td><td className="lg-td lg-text-right" >{r.assessments}</td><td className="lg-td lg-text-right" >{money(r.levied)}</td></tr>)}</tbody></table>
          </div>
          <div>
            <div className="lg-group-head">Outstanding by age</div>
            <table className="lg-table"><tbody>
              <tr><td className="lg-td">Current year</td><td className="lg-td lg-text-right" >{money(d.aging.current)}</td></tr>
              <tr><td className="lg-td">1 year</td><td className="lg-td lg-text-right" >{money(d.aging.y1)}</td></tr>
              <tr><td className="lg-td">2 years</td><td className="lg-td lg-text-right" >{money(d.aging.y2)}</td></tr>
              <tr><td className="lg-td">3+ years</td><td className="lg-td lg-text-right lg-text-danger" >{money(d.aging.y3plus)}</td></tr>
            </tbody></table>
            <div className="lg-group-head">Exempt &amp; postponed</div>
            <table className="lg-table"><tbody>
              <tr><td className="lg-td">Exempt assessments</td><td className="lg-td lg-text-right" >{d.exemptCount} · {money(d.exemptValue)} land value</td></tr>
              <tr><td className="lg-td">Postponed rates (deferred)</td><td className="lg-td lg-text-right" >{d.postponedCount} · {money(d.postponedActive)}</td></tr>
              <tr><td className="lg-td">Pensioner rebate — government share</td><td className="lg-td lg-text-right" >{money(d.rebateGov)}</td></tr>
              <tr><td className="lg-td">Pensioner rebate — council share</td><td className="lg-td lg-text-right" >{money(d.rebateCouncil)}</td></tr>
            </tbody></table>
          </div>
        </div>
      </>)}
    </Panel>
  );
}

// ---- Subdivision / consolidation reconciliation ------------------------------
export function AssessmentSync({ canRun = true }: { canRun?: boolean }) {
  const [d, setD] = useState<any>(null);
  const [openSel, setOpenSel] = useState<Set<string>>(new Set());
  const [closeSel, setCloseSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const { err, loadFail, loadOk, errRegion, flash, fail, flashRegion } = screenFlash('lg-mb-3');
  const load = () => api.reconcile()
    .then((r) => { setD(r); setOpenSel(new Set()); setCloseSel(new Set()); loadOk(); })
    .catch((e: any) => { setD(null); setOpenSel(new Set()); setCloseSel(new Set()); loadFail('The reconciliation between the property register and the rate roll could not be read, so neither list below is showing. This is not a statement that the two are in step.', e); });
  useEffect(() => { load(); }, []);
  const toggle = (set: Set<string>, setSet: (s: Set<string>) => void, id: string) => { const n = new Set(set); n.has(id) ? n.delete(id) : n.add(id); setSet(n); };
  async function apply() {
    setBusy(true);
    try { const r = await api.reconcileApply({ open: [...openSel], close: [...closeSel] }); flash(`Opened ${r.opened} assessment(s), closed ${r.closed}.${r.blocked?.length ? ' Blocked (balance outstanding): ' + r.blocked.join(', ') : ''}`); await load(); }
    catch (e: any) { fail(e); } finally { setBusy(false); }
  }
  return (
    <Panel title="Assessment Sync (Subdivision / Consolidation)" blurb="Keeps the rate roll in step with the property register. When a property is subdivided, the new lots need assessments opened; when properties are consolidated or made historical, their assessments should be closed. This reconciles the two — open the missing assessments and close the orphaned ones (closing is blocked while a balance is outstanding).">
      {flashRegion}
      {errRegion}
      {!canRun && <NoPerm action="opening or closing assessments" perm="rates.config" />}
      {canRun && <div className="lg-flex lg-justify-end lg-mb-3">
        <button className="lg-btn" disabled={busy || (openSel.size === 0 && closeSel.size === 0)} onClick={apply}>Apply — open {openSel.size}, close {closeSel.size}</button>
      </div>}
      <div className="lg-grid lg-gap-5 lg-rates-functions4__div-i11">
        <div>
          {/* `{d?.openCount ?? 0}` printed "(0)" on a refused read, which reads as
              "nothing to do" — the one answer this screen must not give when it
              does not know. When the read failed the heading carries no number. */}
          <div className="lg-group-head">Properties without an assessment ({d ? d.openCount : err ? 'not read' : 0}) — open</div>
          {/* The two headings above and opposite used to print the LENGTH OF THE
              CAPPED LIST returned by the server, so a council with three thousand
              unassessed properties read "(500)", worked the five hundred, applied,
              and read "(500)" again with no idea the roll was still short. They
              now print the count taken over the whole register, and this line
              says which of those the officer can actually tick. */}
          {d?.openTruncated && (
            <div className="lg-hint lg-mb-2 lg-rates-functions4__assessment-sync-box" role="status">
              The {d.openShown.toLocaleString('en-AU')} listed here are the first of {d.openCount.toLocaleString('en-AU')},
              in address order. Open these, then reload the screen for the next batch.
            </div>
          )}
          <table className="lg-table"><thead><tr><th className="lg-th--last lg-rates-functions4__assessment-sync-w-30"></th><th className="lg-th--last">Property</th></tr></thead>
            <tbody>{(d?.toOpen || []).map((r: any) => <tr key={r.propertyId}><td className="lg-td"><input type="checkbox" aria-label={`Open an assessment for ${r.address || r.propertyNumber}`} disabled={!canRun} checked={openSel.has(r.propertyId)} onChange={() => toggle(openSel, setOpenSel, r.propertyId)} /></td><td className="lg-td">{r.address || r.propertyNumber}</td></tr>)}
              {(!d || d.toOpen.length === 0) && (!d && err
                ? <tr><td className="lg-td lg-text-danger" role="alert" colSpan={2}>{err}</td></tr>
                : <tr><td className="lg-td" colSpan={2}>Every active property has an assessment.</td></tr>)}</tbody></table>
        </div>
        <div>
          <div className="lg-group-head">Assessments on inactive property ({d ? d.closeCount : err ? 'not read' : 0}) — close</div>
          {d?.closeTruncated && (
            <div className="lg-hint lg-mb-2 lg-rates-functions4__assessment-sync-box" role="status">
              The {d.closeShown.toLocaleString('en-AU')} listed here are the first of {d.closeCount.toLocaleString('en-AU')},
              in assessment number order. Close these, then reload the screen for the next batch.
            </div>
          )}
          <table className="lg-table"><thead><tr><th className="lg-th--last lg-rates-functions4__assessment-sync-w-30"></th><th className="lg-th--last">Assessment</th><th className="lg-th--last lg-text-right" >Balance</th></tr></thead>
            <tbody>{(d?.toClose || []).map((r: any) => <tr key={r.assessmentId}><td className="lg-td"><input type="checkbox" aria-label={`Close assessment ${r.assessmentNumber}`} disabled={!canRun || Math.abs(Number(r.balance)) > 0.005} checked={closeSel.has(r.assessmentId)} onChange={() => toggle(closeSel, setCloseSel, r.assessmentId)} /></td><td className="lg-td">{r.assessmentNumber}<div className="lg-text-muted lg-fs-sm">{r.address || ''} · {r.propertyStatus || 'no property'}</div></td><td className={`lg-td lg-text-right ${(Number(r.balance)) ? 'lg-rates-functions4__td-i12--v1a' : ''}`}>{money(r.balance)}</td></tr>)}
              {(!d || d.toClose.length === 0) && (!d && err
                ? <tr><td className="lg-td lg-text-danger" role="alert" colSpan={3}>{err}</td></tr>
                : <tr><td className="lg-td" colSpan={3}>No assessments on inactive property.</td></tr>)}</tbody></table>
        </div>
      </div>
    </Panel>
  );
}
