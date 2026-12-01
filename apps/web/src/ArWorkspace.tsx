import { ScreenTabs } from './ScreenTabs';
import { CounterReceipt, ReceiptTypesAdmin, ReceiptEnquiry, CashReconciliation } from './CounterReceipting';
import { TrackingFields } from './GlSetup';
import { AccountCode4 } from './AccountCode4';
import { useEffect, useId, useState } from 'react';
import { Drawer } from './Drawer';
import { TrustRegister } from './PropertyHubScreens';
import { BondClaims } from './PermitReviews';
import { api } from './api';
import { useDialog, useDialogForm, useConfirm, RequiredMark } from './Dialog';
import { fmtDate, fmtMoney, useFlash, ReconBadge, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { Panel } from './RatesFunctions';
import { DataGrid, emptyState } from './DataGrid';
import { KpiTiles, DashCard, type KpiTile } from './DashKit';
import { useCustomerOpener, customerNameLink } from './CustomerDrawers';
import { CappedRegisterNotice, countRead, countUnavailable, isCapped, COUNT_UNREAD, type CountState } from './CappedRegisterNotice';
import { RecordFilesDialog } from './RecordFilesDialog';
import { CashierPanel, ReceiptApplyPanel, DirectDebitPanel, InvoiceTemplatesPanel, DebtorReportsPanel, ArSettingsPanel } from './ReceivablesExtras';

import {
  ChaseRegister, Arrangements, InvoiceQueries, RecoveryLadder, CollectionsSettings,
} from './CollectionsPanels';
import { DateInput } from './DateInput';
import './styles/screens/batch5.css';

export const AR_TABS = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'debtors', label: 'Debtors' },
  { key: 'invoices', label: 'Invoices' },
  { key: 'receipting', label: 'Receipting' },
  /* Build 58 (Changes v18): receipting codes, finding any receipt, and the day's banking. */
  { key: 'receipttypes', label: 'Receipting Codes' },
  { key: 'receiptenquiry', label: 'Receipt Enquiry' },
  { key: 'reconcile', label: 'Banking Reconciliation' },
  { key: 'credits', label: 'Credit Notes' },
  { key: 'standing', label: 'Standing Invoices' },
  { key: 'interest', label: 'Interest Run' },
  { key: 'aged', label: 'Aged Debtors' },
  { key: 'dunning', label: 'Dunning' },
  /* COLLECTIONS, which is the dunning run grown up. The old Dunning tab stays
     where it is and still shows the run history, because an officer who knows
     where it was should still find it; what the new tabs add is the ladder the
     council adopted, the arrangements that take a debtor out of the run, and
     the queries that stop an invoice ageing. */
  { key: 'chase', label: 'Chase Register' },
  { key: 'arrangements', label: 'Arrangements' },
  { key: 'queries', label: 'Invoice Queries' },
  { key: 'ladder', label: 'Recovery Ladder' },
  { key: 'colsettings', label: 'Collections Settings' },
  { key: 'trust', label: 'Trust Register' },
  { key: 'bondclaims', label: 'Bond Refund Claims' },
  { key: 'cashier', label: 'Cashier' },
  { key: 'apply', label: 'Apply Receipts' },
  { key: 'directdebit', label: 'Direct Debit Plans' },
  { key: 'templates', label: 'Invoice Groups and Templates' },
  { key: 'reports', label: 'Debtor Reports' },
  { key: 'arsettings', label: 'Receivables Settings' },
];
// The canonical register header — a quiet band closed by one hairline. This
// used to be a local copy at `2px solid #eef1f3` on white, which is why the AR
// registers did not match the rest of the product.
/* The five dunning stages, each with the colour the collections register draws it
   in and the words for it. It was local to `Dunning` below, and is at module scope
   now because the per-debtor dunning trail in the debtor drawer prints the same
   stages against the same debtor: two maps of the same five rows, one saying
   "First notice" and the other "first_notice", would be the same ladder described
   twice, and the drawer is the screen an officer reads out over the telephone.
   `stage` comes back raw from the API on the trail (ar_dunning_action.stage) and
   already labelled on the register, so the label is looked up here for the one and
   taken from the server for the other. */
const STAGES: Record<string, [string, string]> = { current: ['var(--lg-green-750)', 'Current'], reminder: ['var(--lg-amber-750)', 'Reminder'], first_notice: ['var(--lg-orange-700-5)', 'First notice'], final_notice: ['var(--lg-danger-text)', 'Final notice'], referred: ['var(--lg-danger-text)', 'Referred'] };
const stageWords = (stage?: string) => (STAGES[String(stage || '')] || ['var(--lg-grey-800)', String(stage || '').replace(/_/g, ' ')])[1];
// `reconBadge` was here, character for character the same function as the one in
// ApWorkspace and the one in AssetsWorkspace, with its own radius 12, its own
// 12px text and its own #256029/#a03 pair. It is ReconBadge in ui.ts now, and
// all three subledger dashboards draw the one badge. See the note above it.

/** Accounts Receivable — renders the function selected from the left-hand menu. */
export function ArWorkspace({ tab = 'dashboard', canEdit = true, canRun = false, canDecide = false, canConfig = false }: {
  tab?: string; canEdit?: boolean; canRun?: boolean; canDecide?: boolean; canConfig?: boolean;
}) {
  const [t, setT] = useState(tab);
  const label = AR_TABS.find((x) => x.key === t)?.label || 'Accounts Receivable';
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Financials', `Accounts Receivable · ${label}`)} />
      <div className="lg-p-5">
        {t === 'dashboard' && <Dashboard go={setT} />}
        {t === 'debtors' && <Debtors canEdit={canEdit} />}
        {t === 'trust' && <TrustRegister canEdit={canEdit} />}
        {t === 'bondclaims' && <BondClaims canEdit={canEdit} />}
        {t === 'invoices' && <Invoices canEdit={canEdit} />}
        {t === 'receipting' && <ReceiptingModes canEdit={canEdit} />}
        {t === 'receipttypes' && <ReceiptTypesAdmin canConfig={canConfig} />}
        {t === 'receiptenquiry' && <ReceiptEnquiry canEdit={canEdit} />}
        {t === 'reconcile' && <CashReconciliation />}
        {t === 'credits' && <CreditNotes canEdit={canEdit} />}
        {t === 'standing' && <Standing canEdit={canEdit} />}
        {t === 'interest' && <Interest canEdit={canEdit} />}
        {t === 'aged' && <Aged />}
        {t === 'dunning' && <Dunning canEdit={canEdit} />}
        {t === 'chase' && <ChaseRegister canEdit={canEdit} canRun={canRun} />}
        {t === 'arrangements' && <Arrangements canDecide={canDecide} />}
        {t === 'queries' && <InvoiceQueries canEdit={canEdit} />}
        {t === 'ladder' && <RecoveryLadder canConfig={canConfig} />}
        {t === 'colsettings' && <CollectionsSettings canConfig={canConfig} />}
        {t === 'cashier' && <CashierPanel canEdit={canEdit} canConfig={canConfig} />}
        {t === 'apply' && <ReceiptApplyPanel canEdit={canEdit} />}
        {t === 'directdebit' && <DirectDebitPanel canEdit={canEdit} />}
        {t === 'templates' && <InvoiceTemplatesPanel canEdit={canEdit} />}
        {t === 'reports' && <DebtorReportsPanel />}
        {t === 'arsettings' && <ArSettingsPanel canEdit={canConfig} />}
      </div>
    </div>
  );
}

function Dashboard({ go }: { go: (t: string) => void }) {
  const [s, setS] = useState<any>(null);
  /* Swallowed, this left "Loading…" on the screen for ever, so nobody could
     tell a council with no debtors from a summary that never arrived. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.arSummary().then((r) => { setS(r); setErr(null); }).catch((e: any) => { setS(null); setErr(e?.message || String(e)); }); }, []);
  const tiles: KpiTile[] = s ? [
    { label: 'Debtors', value: s.debtors, onClick: () => go('debtors') },
    { label: 'Total owed', value: fmtMoney(s.totalOwed), onClick: () => go('invoices'), drill: { measure: 'ar.open' } },
    { label: 'Overdue', value: fmtMoney(s.overdueAmount), severity: s.overdueAmount > 0 ? 'crit' : 'good', context: `${s.overdueInvoices} invoice${s.overdueInvoices === 1 ? '' : 's'}`, onClick: () => go('aged'), drill: { measure: 'ar.open', params: { overdue: '1' } } },
    { label: 'Debtors control (GL)', value: fmtMoney(s.controlBalance), onClick: () => go('invoices'), drill: { measure: 'gl.account', params: { code: '1210' }, title: 'Debtors control (GL) ledger lines' } },
  ] : [];
  return (
    <Panel title="Accounts Receivable" blurb="Money owed to the council other than rates — sundry debtors, hire fees, commercial charges. Every invoice, receipt and credit note posts straight to the general ledger.">
      {err && <div className="lg-err" role="alert">The receivables position could not be loaded, so no figures are shown. {err}</div>}
      {!s ? (err ? null : <div className="lg-empty">Loading…</div>) : (
        <>
          <KpiTiles items={tiles} />
          <DashCard title="Ledger reconciliation" sub="subledger vs GL control account">
            <div className="lg-flex lg-items-center lg-gap-3 lg-fs-base lg-ar-workspace__dashboard-box">Debtors subledger vs control account <ReconBadge ok={s.reconciled} /></div>
          </DashCard>
        </>
      )}
    </Panel>
  );
}

// ---- Debtors ----------------------------------------------------------------
/* A DEBTOR IS OFTEN A CUSTOMER, AND THE REGISTER KNEW IT ALL ALONG.
   `ar.service.ts` has always selected `d.customer_id AS "customerId"` on this
   list, and the register drew the name as plain text — so a front-counter
   officer with the debtor on the phone read the name off this grid, opened
   Customers and typed it back in. It is linked where that id is present and
   left alone where it is not: a debtor may be a business or an agency with no
   customer record behind it, and `customerId` is nullable for exactly that
   reason. The Invoices register is NOT linked, because its read returns the
   debtor's name and id but no customerId, and inventing a second request per
   row to find one would be a worse answer than the sentence it already has.
   The debtor drawer's own heading is left alone as well: it is the dialog's
   `aria-labelledby`, and a control inside an accessible name is announced as
   part of it. */
function Debtors({ canEdit }: { canEdit: boolean }) {
  const { openCustomer, customerDrawer } = useCustomerOpener();
  const [rows, setRows] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [view, setView] = useState<any | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [cats, setCats] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = () => api.arDebtors().then((r) => { setRows(r); setError(null); }).catch((e) => { setRows([]); setError(e.message); });
  useEffect(() => {
    load();
    api.arCategories().then(setCats)
      .catch((e: any) => setError(`The debtor categories could not be loaded, so the category picker on a debtor will be empty. ${e?.message || ''}`.trim()));
  }, []);
  const openDebtor = (id: string) => api.arDebtor(id).then(setView).catch((e) => setError(e.message));
  return (
    <Panel title="Debtors" blurb="The debtor register. Open a debtor to see their invoices, transactions, aging and statement.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      <DataGrid gridId="ar-debtors" rows={rows} error={error} onRowClick={(r) => openDebtor(r.id)}
        columns={[
          { key: 'debtorNumber', label: 'Reference' },
          { key: 'name', label: 'Name', render: (d: any) => customerNameLink({ id: d.customerId, name: d.name, onOpen: openCustomer }), value: (d: any) => d.name || '' },
          { key: 'category', label: 'Category' },
          { key: 'email', label: 'Email' },
          { key: 'balance', label: 'Balance', align: 'right' as const, render: (d: any) => fmtMoney(d.balance) },
        ]}
        onCreate={canEdit ? () => setEdit({ termsDays: 30, interestApplies: true }) : undefined} createLabel="New debtor"
        actions={[{ label: 'Open', onClick: (r) => openDebtor(r.id) }]} empty={emptyState('No debtors yet.', 'A debtor is somebody who owes the council money on an invoice. One is created when you raise your first invoice against them, or add one here first.')} />
      {customerDrawer}
      {view && <DebtorView debtor={view} onClose={() => setView(null)} onEdit={() => { setEdit(view); setView(null); }} />}
      {edit && <DebtorEditor debtor={edit} cats={cats} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} onError={setError} />}
    </Panel>
  );
}
function DebtorView({ debtor, onClose, onEdit }: { debtor: any; onClose: () => void; onEdit: () => void }) {
  const ag = debtor.aging;
  /* THE ONE MESSAGE ON THIS SCREEN THAT NOTHING ANNOUNCED.
     This was a single `<span>` whose colour was chosen by testing whether the
     text happened to start with the word "Statement", and it carried no role at
     all — so an officer using a screen reader pressed "Email statement" and was
     told nothing, either way. It is not on the shared flash because it belongs
     in the dialog's action row beside the button that caused it, and S.banner
     would restack that row; what was missing was the live region, not the
     banner. So it is the same SHAPE as useFlash's: two regions, both mounted
     before there is anything to say, with the MESSAGE conditional — a region
     inserted together with its text announces nothing. `status` is polite for
     the confirmation; `alert` is assertive for the refusal, and the refusal is
     on no timer, exactly as the kit's is. */
  const [emailMsg, setEmailMsg] = useState<{ text: string; failed: boolean } | null>(null);
  /* ===========================================================================
   * THE PER-DEBTOR DUNNING TRAIL, WHICH WAS BUILT AND COULD NOT BE REACHED.
   *
   * `ar.dunningHistory` has existed in the API since the collections module
   * landed, `api.arDunningHistory` has existed in api.ts to call it, and NO
   * SCREEN IN apps/web RENDERED EITHER. This product has a documented history of
   * exactly that: a feature finished on the server, a client method written for
   * it, and no way in from any screen, so the only people who knew it was there
   * were the ones reading the source.
   *
   * It matters more than most of that class, because of what it holds. This is
   * every reminder and demand the council has sent one debtor: the stage, the
   * overdue balance the demand was made for, how far past due the oldest invoice
   * was at the time, whether it went by email and to which address, and the run
   * it belonged to. It is the answer to the question asked at the counter and on
   * the telephone, "have you people written to me about this, and when", and it
   * is the evidence a council needs if the debt goes to recovery and somebody
   * has to show what demands were made before it got there. Until now the only
   * way to answer either was to read the database.
   *
   * WHY IT IS HERE AND NOT ON THE COLLECTIONS SCREEN. The collections register
   * is a work list of who is overdue today, and a debtor who has paid up drops
   * off it entirely - which is precisely the debtor somebody rings about. This
   * drawer is where an officer already is when they are asked: it is the
   * debtor's own record, it opens from the Debtors register and from the name
   * link on it, and the trail sits under the invoices and above the statement
   * buttons, beside the rest of what the council has done about this account.
   *
   * THE PERMISSION IS THE MODULE'S AND NOTHING NEW. GET
   * /api/ar/debtors/:id/dunning-history carries no @RequirePermission of its
   * own, so ArController's @PermModule('finance') derives `finance.view` for it,
   * exactly as it does for the `arDebtor` read that filled this drawer. Anybody
   * looking at this dialog has already passed that check, so there is nothing to
   * gate here and no new permission to invent. It is a read, so `canEdit` is not
   * consulted either.
   *
   * NOTHING ABOUT IT GOES NEAR A RESIDENT. A dunning trail is a record of money
   * demands made to a person, so it stays on the staff app behind the finance
   * module: nothing in apps/mobile calls this endpoint, nothing in the resident
   * portal changes for it, and db/artest.js asserts both of those rather than
   * trusting that nobody adds one later.
   *
   * THREE STATES, NOT TWO, AND THIS IS WHY. `trail` starts null, meaning the
   * read is still in flight, and a refusal sets it to an EMPTY list with
   * `trailErr` beside it. Without that separation the table would print "No
   * reminder or demand has been recorded against this debtor" the moment the
   * read was refused - which, on the one screen a council would rely on to prove
   * it chased a debt before referring it, is the worst sentence this drawer could
   * say. It is the same rule DataGrid's required `error` prop exists to enforce;
   * this is a plain table inside a dialog rather than a DataGrid, matching the
   * Invoices table directly above it, so the rule is kept by hand.
   * ======================================================================== */
  const [trail, setTrail] = useState<any[] | null>(null);
  const [trailErr, setTrailErr] = useState<string | null>(null);
  useEffect(() => {
    api.arDunningHistory(debtor.id)
      .then((r) => { setTrail(r || []); setTrailErr(null); })
      .catch((e: any) => {
        setTrail([]);
        setTrailErr(`The reminders and demands sent to this debtor could not be read, so none are listed below. That is not the same as a debtor who has never been chased. ${e?.message || String(e)}`.trim());
      });
  }, [debtor.id]);
  /* What actually happened to one recorded action, in words. `method` is
     'recorded' or 'email' and `status` is 'recorded', 'queued', 'sent' or
     'failed' (see db/migrations/0105_ar_dunning.sql and runDunning), and the
     four are not interchangeable: a run records an action for every overdue
     debtor whether or not a notice was sent, and a notice is QUEUED at the
     moment of the run because delivery follows on the background worker. So
     "Emailed" on its own would claim something the register cannot prove, and
     "queued" is said as queued. */
  const sentWords = (a: any) => {
    if (a.method !== 'email') return <span className="lg-text-muted">Recorded, nothing sent</span>;
    if (a.status === 'failed') return <span className="lg-text-danger">Email failed{a.email ? ` (${a.email})` : ''}</span>;
    return <span>{a.status === 'queued' ? 'Queued for email' : 'Emailed'}{a.email ? <span className="lg-text-muted"> · {a.email}</span> : null}</span>;
  };
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();

  async function emailStatement() {
    setEmailMsg({ text: 'Sending…', failed: false });
    try {
      const r = await api.arEmailStatement(debtor.id);
      setEmailMsg(r.sent
        ? { text: `Statement emailed to ${r.to}.`, failed: false }
        // The server's own sentence, not a guess at it: "not set up yet" and
        // "withheld because this is not production" send an officer to two
        // different places.
        : { text: (r as any).reason || 'Email isn’t configured yet.', failed: true });
    } catch (e: any) { setEmailMsg({ text: e.message || String(e), failed: true }); }
  }
  const emailOk = emailMsg && !emailMsg.failed ? emailMsg.text : null;
  const emailFailed = emailMsg && emailMsg.failed ? emailMsg.text : null;
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-p-6 lg-ar-workspace__debtor-view-box" onClick={(e) => e.stopPropagation()}>
        <div className="lg-flex lg-justify-between lg-items-baseline">
          <div><h2 id={titleId} className="lg-fw-700 lg-text-brand lg-fs-xl lg-m-0">{debtor.name}</h2><div className="lg-hint">{debtor.debtorNumber} · {debtor.category} · {debtor.email || ''}</div></div>
          <div className="lg-text-right"><div className="lg-hint">Balance due</div><div className="lg-fs-2xl lg-fw-800 lg-text-brand">{fmtMoney(debtor.balance)}</div></div>
        </div>
        <div className="lg-flex lg-gap-0 lg-ar-workspace__debtor-view-box-2">
          {[['Current', ag.current], ['1–30', ag.d30], ['31–60', ag.d60], ['61–90', ag.d90], ['90+', ag.d90plus]].map(([l, v]: any) => (
            <div key={l} className="lg-flex-1 lg-p-3 lg-text-center lg-ar-workspace__debtor-view-box-3"><div className="lg-fs-xs lg-text-muted">{l}</div><div className="lg-fw-600">{fmtMoney(v)}</div></div>
          ))}
        </div>
        <div className="lg-fw-700 lg-text-brand lg-fs-md lg-ar-workspace__debtor-view-box-4">Invoices</div>
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Number</th><th className="lg-th--last">Date</th><th className="lg-th--last">Description</th><th className="lg-text-right lg-th--last">Total</th><th className="lg-text-right lg-th--last">Outstanding</th><th className="lg-th--last">Status</th></tr></thead>
          <tbody>
            {debtor.invoices.map((i: any) => (
              <tr key={i.id}><td className="lg-ar-workspace__td"><a href={api.arInvoiceUrl(i.id)} target="_blank" rel="noreferrer" className="lg-text-brand">{i.invoiceNumber}</a></td><td className="lg-ar-workspace__td">{fmtDate(i.invoiceDate)}</td><td className="lg-ar-workspace__td">{i.description}</td><td className="lg-ar-workspace__td-r">{fmtMoney(i.total)}</td><td className="lg-ar-workspace__td-r">{fmtMoney(i.balance)}</td><td className="lg-capitalize lg-ar-workspace__td">{String(i.status).replace('_', ' ')}</td></tr>
            ))}
            {!debtor.invoices.length && <tr><td colSpan={6} className="lg-empty">No invoices.</td></tr>}
          </tbody>
        </table>
        {/* The trail. See the long note beside the load above for why it is here
            and what it is for. The line under the heading says it is COMPLETE,
            which is worth saying out loud on a screen in a product where twenty
            other registers have had to admit the opposite: dunningHistory has no
            LIMIT of any kind, it is one debtor's own rows off
            idx_ar_dunning_action_debtor, and a debtor nobody could produce a
            hundred demands for is a debtor nobody has. So an officer reading this
            out over the telephone can say "that is all of them" and be right. */}
        <div className="lg-fw-700 lg-text-brand lg-fs-md lg-ar-workspace__debtor-view-box-5">Reminders and demands sent</div>
        <div className="lg-hint lg-mb-2">Every dunning action recorded against this debtor, newest first. This is the complete trail, not a recent page of it.</div>
        {trailErr && <div className="lg-err" role="alert">{trailErr}</div>}
        {!trailErr && (
          <table className="lg-w-full lg-collapse">
            <thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Stage</th><th className="lg-text-right lg-th--last">Overdue then</th><th className="lg-text-right lg-th--last">Days past due</th><th className="lg-th--last">Sent</th><th className="lg-th--last">Note</th></tr></thead>
            <tbody>
              {(trail || []).map((a: any) => (
                <tr key={a.id}>
                  <td className="lg-ar-workspace__td">{fmtDate(a.actionDate)}{a.runDate && String(a.runDate).slice(0, 10) !== String(a.actionDate).slice(0, 10) ? <div className="lg-text-muted lg-fs-sm">run {fmtDate(a.runDate)}</div> : null}</td>
                  <td className="lg-ar-workspace__td">{stageWords(a.stage)}</td>
                  <td className="lg-ar-workspace__td-r">{fmtMoney(a.balance)}</td>
                  <td className="lg-ar-workspace__td-r">{Number(a.oldestDays || 0)}</td>
                  <td className="lg-ar-workspace__td">{sentWords(a)}</td>
                  <td className="lg-ar-workspace__td">{a.note || <span className="lg-text-muted">—</span>}</td>
                </tr>
              ))}
              {/* "Loading" and "none" are two different sentences, and a refusal is
                  a third one that is not in this table at all (it is the red box
                  above, and this table is not drawn under it). */}
              {trail === null && <tr><td colSpan={6} className="lg-empty">Loading…</td></tr>}
              {trail != null && !trail.length && <tr><td colSpan={6} className="lg-empty">No reminder or demand has been recorded against this debtor.</td></tr>}
            </tbody>
          </table>
        )}
        <div className="lg-flex lg-justify-between lg-items-center lg-gap-3 lg-mt-4">
          <span>
            <span role="status" aria-live="polite" className="lg-fs-md lg-ar-workspace__debtor-view-text">{emailOk || ''}</span>
            <span role="alert" className="lg-fs-md lg-ar-workspace__debtor-view-text-2">{emailFailed || ''}</span>
          </span>
          <div className="lg-flex lg-gap-3">
            <a href={api.arStatementUrl(debtor.id)} target="_blank" rel="noreferrer" className="lg-btn--ghost lg-ar-workspace__debtor-view-link">Print statement</a>
            <a href={api.asPdf(api.arStatementUrl(debtor.id))} className="lg-btn--ghost lg-ar-workspace__debtor-view-link">Statement PDF</a>
            {/* Was `disabled={!debtor.email}` with the reason in a `title`, which
                is the one place it could not be read: a disabled button fires no
                mouse events in most browsers, so the tooltip never opens, and it
                is not focusable either. It stays enabled and answers when asked,
                in the region above, which is where the result of pressing it
                goes anyway. */}
            <button className="lg-btn--ghost" onClick={() => {
              if (!debtor.email) { setEmailMsg({ text: 'There is no email address on this debtor, so nothing was sent. Add one with Edit, or print the statement instead.', failed: true }); return; }
              emailStatement();
            }}>Email statement</button>
            <button className="lg-btn--ghost" onClick={onEdit}>Edit</button>
            <button className="lg-btn" onClick={onClose}>Close</button>
          </div>
        </div>
      </div>
    </div>
  );
}
function DebtorEditor({ debtor, cats, onClose, onSaved, onError }: any) {
  const [f, setF] = useState<any>({ ...debtor });
  /* The required field is MARKED and the button stays live: see the long note
     above require() in Dialog.tsx for why enabled-and-validate beat
     disabled-and-explain. */
  const form = useDialogForm();
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();
  async function save() { try { await api.arSaveDebtor(f); onSaved(); } catch (e: any) { onError(e.message); } }
  return (
    <Drawer title={debtor.id ? 'Edit debtor' : 'New debtor'} onClose={onClose}>
        {form.banner}
        <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label><input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <div className="lg-flex lg-gap-3 lg-mt-3">
          <div className="lg-flex-1"><label className="lg-label">Email</label><input className="lg-input" value={f.email || ''} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
          <div className="lg-flex-1"><label className="lg-label">Phone</label><input className="lg-input" value={f.phone || ''} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
        </div>
        <div className="lg-flex lg-gap-3 lg-mt-3">
          <div className="lg-flex-1"><label className="lg-label">Category</label><select className="lg-input" value={f.categoryId || ''} onChange={(e) => setF({ ...f, categoryId: e.target.value })}><option value="">Not set</option>{cats.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
          <div><label className="lg-label">Terms (days)</label><input className="lg-input lg-ar-workspace__debtor-editor-input" value={f.termsDays ?? 30} onChange={(e) => setF({ ...f, termsDays: Number(e.target.value) })} /></div>
        </div>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-3"><input type="checkbox" checked={f.interestApplies !== false} onChange={(e) => setF({ ...f, interestApplies: e.target.checked })} /> Charge interest on overdue accounts</label>
        <div className="lg-flex lg-justify-end lg-items-center lg-gap-3 lg-mt-4">{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(save)} className="lg-btn">Save</button></div>
      </Drawer>
  );
}

// ---- Invoices ---------------------------------------------------------------
function Invoices({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [create, setCreate] = useState(false);
  /** The invoice whose documents are open. */
  const [files, setFiles] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => api.arInvoices().then((r) => { setRows(r); setError(null); }).catch((e) => { setRows([]); setError(e.message); });
  /* The register returns the 500 most recent invoices and the grid filters THOSE
     in the browser. A council raises several thousand sundry invoices a year, so
     on real data this screen was showing a few months of them and calling itself
     the invoice register. A clerk taking a call about an invoice number typed it
     into the column filter and was told no such invoice existed, which is how a
     genuine debt gets dismissed as a mistake.
     The outstanding figure comes back summed over the WHOLE register rather than
     over these rows. "How much are we owed?" answered from the most recent five
     hundred invoices is a different and smaller number, and smaller is the
     direction where nobody goes looking for the missing money. */
  const [count, setCount] = useState<CountState<{ totalOutstanding: number }>>(null);
  /* The catch used to be `setCount(null)`, which silenced the notice below and
     handed the register straight back to presenting 500 invoices as the whole
     register. `countUnavailable()` says "asked, and could not be told" instead.
     See CappedRegisterNotice.tsx. */
  const loadCount = () => api.arInvoicesCount().then(setCount).catch(() => setCount(countUnavailable()));
  useEffect(() => { load(); loadCount(); }, []);
  const read = countRead(count);
  return (
    <Panel title="Invoices" blurb="Sales invoices raised to debtors. Each posts to the ledger — debtors control, revenue and GST — and can be printed as a tax invoice.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {isCapped(count, rows.length) && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-ar-workspace__dashboard-box">
          {/* Both figures ride on the count, so when the count did not answer they
              SAY SO rather than disappearing or reading as zero. "We are owed
              nothing" is the most expensive wrong sentence on this screen. */}
          <span>Invoices raised: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
          <span>Total outstanding: <b>{read ? fmtMoney(read.totalOutstanding) : COUNT_UNREAD}</b></span>
        </div>
      )}
      <CappedRegisterNotice shown={rows.length} count={count} noun="invoices"
        advice={<>{read ? 'The two figures above are for every invoice raised. ' : ''}To find one particular invoice, open the debtor from the Debtors tab: their record lists every invoice ever raised against them, with no cap.</>} />
      <DataGrid gridId="ar-invoices" rows={rows} error={error}
        columns={[
          { key: 'invoiceNumber', label: 'Reference', render: (i: any) => <a href={api.arInvoiceUrl(i.id)} target="_blank" rel="noreferrer" className="lg-text-brand" onClick={(e) => e.stopPropagation()}>{i.invoiceNumber}</a> },
          { key: 'invoiceDate', label: 'Date', render: (i: any) => fmtDate(i.invoiceDate) },
          { key: 'debtor', label: 'Debtor' },
          { key: 'description', label: 'Description' },
          { key: 'total', label: 'Total', align: 'right' as const, render: (i: any) => fmtMoney(i.total) },
          { key: 'balance', label: 'Outstanding', align: 'right' as const, render: (i: any) => fmtMoney(i.balance) },
          { key: 'status', label: 'Status', render: (i: any) => <span className="lg-capitalize">{String(i.status).replace('_', ' ')}</span> },
        ]}
        onCreate={canEdit ? () => setCreate(true) : undefined} createLabel="New invoice"
        /* The signed order the charge was raised on, the correspondence about a
           disputed amount, the photograph of the damage being charged for. A
           sundry invoice is the one finance record that can be about a RESIDENT,
           so these documents are inside the erasure plan — see the ar_invoice
           entry in apps/api/src/privacy/erasure.plan.ts, which destroys the
           paperwork and leaves the transaction alone. */
        actions={[
          { label: 'Open / print', onClick: (i: any) => window.open(api.arInvoiceUrl(i.id), '_blank') },
          { label: 'Download PDF', onClick: (i: any) => window.open(api.asPdf(api.arInvoiceUrl(i.id)), '_blank') },
          { label: 'Documents', onClick: (i: any) => setFiles(i) },
        ]} empty={emptyState('No invoices raised yet.', 'An invoice bills a debtor for work the council has done. Raising one posts the revenue to the general ledger and starts the clock on the due date.')} />
      {files && <RecordFilesDialog register="ar_invoice" recordId={files.id} canEdit={canEdit}
        title={`Documents on invoice ${files.invoiceNumber}`}
        panelTitle={[files.debtor, files.description].filter(Boolean).join(' · ') || null}
        onClose={() => setFiles(null)} />}
      {create && <InvoiceForm onClose={() => setCreate(false)} onSaved={() => { setCreate(false); load(); loadCount(); }} onError={setError} />}
    </Panel>
  );
}
function InvoiceForm({ onClose, onSaved, onError }: any) {
  const [debtors, setDebtors] = useState<any[]>([]);
  const [f, setF] = useState<any>({ debtorId: '', invoiceDate: new Date().toISOString().slice(0, 10), description: '', templateId: '', groupId: '', thresholdOverrideReason: '', lines: [{ description: '', quantity: 1, unitPrice: '', taxable: true }] });
  const [busy, setBusy] = useState(false);
  /* Templates and groups (WP07.11) and the invoicing threshold (WP07.01). */
  const [tpls, setTpls] = useState<any[]>([]);
  const [groups, setGroups] = useState<any[]>([]);
  const [minAmount, setMinAmount] = useState<number | null>(null);
  useEffect(() => { api.arInvoiceTemplates().then(setTpls).catch(() => undefined); api.arInvoiceGroups().then(setGroups).catch(() => undefined); api.arSettings().then((x: any) => setMinAmount(x?.invoiceMinAmount == null ? null : Number(x.invoiceMinAmount))).catch(() => undefined); }, []);
  const form = useDialogForm();
  /* Swallowed, the debtor picker came up empty and the form could never be
     submitted, with nothing saying why. */
  useEffect(() => { api.arDebtors().then(setDebtors).catch((e: any) => onError(`The debtor list could not be loaded, so no debtor can be chosen. ${e?.message || ''}`.trim())); }, []);
  const setLine = (i: number, patch: any) => setF((s: any) => ({ ...s, lines: s.lines.map((l: any, j: number) => j === i ? { ...l, ...patch } : l) }));
  const sub = f.lines.reduce((s: number, l: any) => s + (Number(l.quantity || 1) * Number(l.unitPrice || 0)), 0);
  const gst = f.lines.reduce((s: number, l: any) => s + (l.taxable !== false ? Number(l.quantity || 1) * Number(l.unitPrice || 0) * 0.1 : 0), 0);
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();
  async function save() {
    setBusy(true);
    const lines = f.lines.filter((l: any) => l.description || Number(l.unitPrice));
    try { await api.arCreateInvoice({ ...f, templateId: f.templateId || undefined, groupId: f.groupId || undefined, thresholdOverrideReason: f.thresholdOverrideReason || undefined, lines: f.templateId && !lines.length ? [] : lines }); onSaved(); } catch (e: any) { onError(e.message); setBusy(false); }
  }
  return (
    <Drawer title="New invoice" onClose={onClose}>
        {form.banner}
        {form.requiredLegend}
        <div className="lg-flex lg-gap-3 lg-wrap lg-mb-3">
          <div className="lg-flex-1 lg-ar-workspace__div-i1"><label className="lg-label" htmlFor={form.id('debtorId')}>Debtor<RequiredMark /></label><select {...form.require('debtorId', 'Debtor', f.debtorId)} className="lg-input" value={f.debtorId} onChange={(e) => setF({ ...f, debtorId: e.target.value })}><option value="">— choose debtor —</option>{debtors.map((d) => <option key={d.id} value={d.id}>{d.debtorNumber} · {d.name}</option>)}</select></div>
          <div><label className="lg-label">Invoice date</label><DateInput type="date" className="lg-input" value={f.invoiceDate} onChange={(e) => setF({ ...f, invoiceDate: e.target.value })} /></div>
        </div>
        <div className="lg-flex lg-gap-3 lg-wrap lg-mb-3">
          <div><label className="lg-label">From a template</label><select className="lg-input" value={f.templateId} onChange={(e) => setF({ ...f, templateId: e.target.value })}><option value="">None</option>{tpls.filter((t) => t.isActive).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
          <div><label className="lg-label">Group</label><select className="lg-input" value={f.groupId} onChange={(e) => setF({ ...f, groupId: e.target.value })}><option value="">{f.templateId ? 'The template\'s' : 'None'}</option>{groups.filter((g) => g.isActive).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></div>
        </div>
        {f.templateId && <div className="lg-hint lg-mb-2">Leave the lines empty to take the template's lines, with fees priced from this year's schedule.</div>}
        <label className="lg-label">Description</label><input className="lg-input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="What is this invoice for?" />
        {minAmount != null && !f.templateId && sub + gst > 0 && sub + gst < minAmount && <div className="lg-mt-2">
          <div className="lg-hint">This is under the council's {fmtMoney(minAmount)} threshold, so it would normally be receipted at the counter. To invoice it anyway, say why.</div>
          <input aria-label="Reason for invoicing under the threshold" className="lg-input" value={f.thresholdOverrideReason} onChange={(e) => setF({ ...f, thresholdOverrideReason: e.target.value })} />
        </div>}
        <table className="lg-w-full lg-collapse lg-mt-3">
          <thead><tr><th className="lg-th--last">Description</th><th className="lg-th--last">Account and tracking</th><th className="lg-text-right lg-th--last">Qty</th><th className="lg-text-right lg-th--last">Unit price</th><th className="lg-th--last">GST</th><th className="lg-text-right lg-th--last">Amount</th><th className="lg-th--last"></th></tr></thead>
          <tbody>
            {f.lines.map((l: any, i: number) => (
              <tr key={i}>
                <td className="lg-ar-workspace__td"><input className="lg-input lg-ar-workspace__input-i2" value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} /></td>
                {/* Build 52 (Changes v15): the revenue line's four-part account number (blank uses the debtor category's) and its tracking tags. */}
                <td className="lg-ar-workspace__td"><AccountCode4 compact={i > 0} required={false} label={`Invoice line ${i + 1} account`} value={l.accountString || ''} onChange={(v) => setLine(i, { accountString: v })} />
                  {l.accountString && <TrackingFields compact accountString={l.accountString} date={f.invoiceDate} value={l.tracking} onChange={(t) => setLine(i, { tracking: t })} />}</td>
                <td className="lg-ar-workspace__td-r"><input className="lg-input lg-text-right lg-ar-workspace__invoice-form-input" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} /></td>
                {/* The invoice has to come to more than nothing, and the first
                    line's unit price is where the officer would start filling
                    that in, so that is where the requirement is declared and
                    where pressing Save puts the cursor. */}
                <td className="lg-ar-workspace__td-r"><input {...(i === 0 ? form.require('lineAmount', 'Unit price on at least one line', sub + gst > 0 || f.templateId ? 'y' : '') : {})} className="lg-input lg-text-right lg-ar-workspace__debtor-editor-input" value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: e.target.value })} placeholder="0.00" /></td>
                <td className="lg-ar-workspace__td"><label className="lg-fs-sm"><input type="checkbox" checked={l.taxable !== false} onChange={(e) => setLine(i, { taxable: e.target.checked })} /> 10%</label></td>
                <td className="lg-ar-workspace__td-r">{fmtMoney(Number(l.quantity || 1) * Number(l.unitPrice || 0))}</td>
                <td className="lg-ar-workspace__td">{f.lines.length > 1 && <button data-edit-action="remove-line" className="lg-btn--sm" aria-label={`Remove line ${i + 1}`} onClick={() => setF((s: any) => ({ ...s, lines: s.lines.filter((_: any, j: number) => j !== i) }))}><span aria-hidden="true">✕</span></button>}</td>
              </tr>
            ))}
            <tr><td colSpan={7} className="lg-ar-workspace__td"><button data-edit-action="add-line" className="lg-btn--ghost" onClick={() => setF((s: any) => ({ ...s, lines: [...s.lines, { description: '', quantity: 1, unitPrice: '', taxable: true }] }))}>+ Add line</button></td></tr>
          </tbody>
        </table>
        <div className="lg-flex lg-justify-end lg-gap-7 lg-mt-3 lg-fs-base">
          <div>Subtotal <b>{fmtMoney(sub)}</b></div><div>GST <b>{fmtMoney(gst)}</b></div><div>Total <b className="lg-text-brand">{fmtMoney(sub + gst)}</b></div>
        </div>
        <div className="lg-flex lg-justify-end lg-items-center lg-gap-3 lg-mt-4">{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Posting…' : 'Create & post'}</button></div>
      </Drawer>
  );
}

// ---- Receipting -------------------------------------------------------------
/* Build 58 (Changes v18): "The current receipting module only allows matching new
   receipts to debt that has already been raised." Receipting now takes both: over the
   counter by receipting code (a new bin, a certificate, a hire fee), with several lines
   and several tenders on one receipt, or against a debtor's raised invoices as before. */
function ReceiptingModes({ canEdit }: { canEdit: boolean }) {
  return (
    <Panel title="Receipting" blurb="Take a payment over the counter by receipting code, or against a debtor's invoices. Both are counted in the cashier's session and on the end of day report.">
      <ScreenTabs remember="ar.receipting" tabs={[
        { key: 'counter', label: 'Over the counter (receipting codes)', render: () => <CounterReceipt canEdit={canEdit} /> },
        { key: 'debt', label: "Against a debtor's invoices", render: () => <Receipting canEdit={canEdit} embedded /> },
      ]} />
    </Panel>
  );
}

function Receipting({ canEdit, embedded = false }: { canEdit: boolean; embedded?: boolean }) {
  const [debtors, setDebtors] = useState<any[]>([]);
  const [debtorId, setDebtorId] = useState('');
  const [debtor, setDebtor] = useState<any>(null);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('eftpos');
  /* Build 59 (Changes v19): "the system should allow the cashier to make the payment
     against the chosen invoice, not the oldest invoice by default." The cashier ticks
     the invoices being paid and can change how much goes to each. Nothing ticked is
     the old behaviour, oldest first, and the screen says so. */
  const [picked, setPicked] = useState<Record<string, string>>({});
  const confirm = useConfirm();
  /* Was a `banner` with no timer: set on every receipt and cleared by nothing,
     so an officer receipting a queue read a confirmation about a payment two or
     three payments back. One duration, one region, cleared on unmount. */
  const { setFlash, flashRegion } = useFlash();
  /* The reload follows a counter that means what it says: a receipt has been taken. */
  const [receipted, setReceipted] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const form = useDialogForm();
  useEffect(() => { api.arDebtors().then(setDebtors).catch((e: any) => setError(`The debtor list could not be loaded, so no receipt can be taken. ${e?.message || ''}`.trim())); }, []);
  useEffect(() => {
    setPicked({});
    if (!debtorId) { setDebtor(null); return; }
    api.arDebtor(debtorId).then((d) => { setDebtor(d); setError(null); })
      .catch((e: any) => { setDebtor(null); setError(`This debtor could not be loaded, so their open invoices are not shown. ${e?.message || ''}`.trim()); });
  }, [debtorId, receipted]);
  const open = (debtor?.invoices || []).filter((i: any) => Number(i.balance) > 0.005 && i.status !== 'cancelled');
  const pickedIds = Object.keys(picked);
  const pickedTotal = Math.round(pickedIds.reduce((t, id) => t + (Number(picked[id]) || 0), 0) * 100) / 100;
  const amt = Math.round((Number(amount) || 0) * 100) / 100;
  const diff = Math.round((amt - pickedTotal) * 100) / 100;
  function toggle(i: any) {
    setPicked((p) => {
      const n = { ...p };
      if (n[i.id] !== undefined) delete n[i.id]; else n[i.id] = String(Number(i.balance).toFixed(2));
      /* Fill the amount with what is chosen, until the cashier types an amount of their own. */
      if (!amount || Math.abs(Number(amount) - pickedTotal) < 0.005) {
        const t = Object.keys(n).reduce((a, k) => a + (Number(n[k]) || 0), 0);
        setAmount(t > 0 ? t.toFixed(2) : '');
      }
      return n;
    });
  }
  async function take() {
    setError(null);
    const allocations = pickedIds.map((id) => ({ invoiceId: id, amount: Number(picked[id]) || 0 })).filter((a) => a.amount > 0);
    for (const a of allocations) {
      const inv = open.find((i: any) => i.id === a.invoiceId);
      if (inv && a.amount > Number(inv.balance) + 0.005) { setError(`${inv.invoiceNumber} has only ${fmtMoney(inv.balance)} outstanding. Pay no more than that against it.`); return; }
    }
    if (allocations.length && Math.abs(diff) > 0.005) {
      /* "When matching multiple invoices, the system should warn or alert the cashier
         showing the difference in the amount being paid." */
      const short = diff < 0;
      const answer = await confirm.ask({
        title: short ? 'The payment is less than the invoices chosen' : 'The payment is more than the invoices chosen',
        consequence: short
          ? `The invoices chosen total ${fmtMoney(pickedTotal)} and the payment is ${fmtMoney(amt)}, which is ${fmtMoney(-diff)} short. The payment will be applied in the order shown and the last invoice will be part paid.`
          : `The invoices chosen total ${fmtMoney(pickedTotal)} and the payment is ${fmtMoney(amt)}, which is ${fmtMoney(diff)} more. The extra ${fmtMoney(diff)} will be held on the debtor's account.`,
        confirmLabel: 'Take the receipt',
        cancelLabel: 'Go back and change it',
      });
      if (answer === null) return;
    }
    let toSend = allocations;
    if (allocations.length && diff < -0.005) {
      let left = amt; toSend = [];
      for (const a of allocations) { if (left <= 0.005) break; const use = Math.min(a.amount, left); toSend.push({ invoiceId: a.invoiceId, amount: Math.round(use * 100) / 100 }); left = Math.round((left - use) * 100) / 100; }
    }
    try {
      const r = await api.arReceipt({ debtorId, amount: amt, method, ...(toSend.length ? { allocations: toSend } : {}) });
      setReceipted((n) => n + 1);
      setFlash(`Receipt ${r.receiptNumber}: ${fmtMoney(r.allocated)} allocated${r.unallocated > 0 ? `, ${fmtMoney(r.unallocated)} on account` : ''}.`);
      setAmount('');
    } catch (e: any) { setError(e.message); }
  }
  return (
    <EmbedPanel embedded={embedded} title="Receipting" blurb="Take a payment from a debtor. Tick the invoices it pays, or leave them all unticked to pay the oldest first. It is posted to the bank and debtors control accounts.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {flashRegion}
      {form.banner}
      {form.requiredLegend}
      {confirm.node}
      <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-mb-4">
        <div className="lg-ar-workspace__div-i3"><label className="lg-label" htmlFor={form.id('debtorId')}>Debtor<RequiredMark /></label><select {...form.require('debtorId', 'Debtor', debtorId)} className="lg-input" value={debtorId} onChange={(e) => setDebtorId(e.target.value)}><option value="">— choose debtor —</option>{debtors.map((d) => <option key={d.id} value={d.id}>{d.debtorNumber} · {d.name} ({fmtMoney(d.balance)})</option>)}</select></div>
        <div><label className="lg-label" htmlFor={form.id('amount')}>Amount<RequiredMark /></label><input {...form.require('amount', 'Amount', Number(amount) ? amount : '')} className="lg-input lg-ar-workspace__receipting-input" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" /></div>
        <div><label className="lg-label" htmlFor="ar-rcpt-method">Method</label><select id="ar-rcpt-method" className="lg-input" value={method} onChange={(e) => setMethod(e.target.value)}>{['eftpos', 'cash', 'eft', 'bpay', 'cheque'].map((m) => <option key={m} value={m}>{m.toUpperCase()}</option>)}</select></div>
        {canEdit && <button {...form.saveButton(take)} className="lg-btn">Take receipt</button>}
        {form.whyDisabled}
      </div>
      {debtor && (
        <>
          <div className="lg-hint lg-mb-2">Open invoices for {debtor.name}, balance {fmtMoney(debtor.balance)}. {pickedIds.length
            ? <>Chosen: <b>{pickedIds.length}</b> totalling <b>{fmtMoney(pickedTotal)}</b>{amt > 0 && Math.abs(diff) > 0.005 && <span className="lg-ar-workspace__diff" role="status"> Difference {diff > 0 ? 'over' : 'short'} by {fmtMoney(Math.abs(diff))}</span>}</>
            : 'None chosen, so the payment goes to the oldest first.'}</div>
          <table className="lg-w-full lg-collapse lg-ar-workspace__pick">
            <thead><tr><th className="lg-th--last"><span className="lg-sr-only">Pay</span></th><th className="lg-th--last">Invoice</th><th className="lg-th--last">Reference</th><th className="lg-th--last">Description</th><th className="lg-th--last">Date</th><th className="lg-th--last">Due</th><th className="lg-text-right lg-th--last">Outstanding</th><th className="lg-text-right lg-th--last">Paying</th></tr></thead>
            <tbody>{open.map((i: any) => {
              const on = picked[i.id] !== undefined;
              return <tr key={i.id} className={on ? 'lg-ar-workspace__pick-on' : undefined}>
                <td className="lg-ar-workspace__td"><input type="checkbox" checked={on} onChange={() => toggle(i)} aria-label={`Pay invoice ${i.invoiceNumber}`} /></td>
                <td className="lg-ar-workspace__td">{i.invoiceNumber}</td>
                <td className="lg-ar-workspace__td">{i.reference || ''}</td>
                <td className="lg-ar-workspace__td">{i.whatFor || ''}</td>
                <td className="lg-ar-workspace__td">{fmtDate(i.invoiceDate)}</td>
                <td className="lg-ar-workspace__td">{fmtDate(i.dueDate)}</td>
                <td className="lg-ar-workspace__td-r">{fmtMoney(i.balance)}</td>
                <td className="lg-ar-workspace__td-r">{on ? <input className="lg-input lg-ar-workspace__pay-input" value={picked[i.id]} aria-label={`Amount paying on ${i.invoiceNumber}`} onChange={(e) => setPicked((p) => ({ ...p, [i.id]: e.target.value }))} /> : ''}</td>
              </tr>;
            })}
              {!open.length && <tr><td colSpan={8} className="lg-empty">No open invoices.</td></tr>}</tbody>
          </table>
        </>
      )}
    </EmbedPanel>
  );
}

function EmbedPanel({ embedded, title, blurb, children }: { embedded: boolean; title: string; blurb: string; children: any }) {
  if (embedded) return <div><p className="lg-hint lg-mt-0">{blurb}</p>{children}</div>;
  return <Panel title={title} blurb={blurb}>{children}</Panel>;
}

// ---- Credit Notes -----------------------------------------------------------
function CreditNotes({ canEdit }: { canEdit: boolean }) {
  const [debtors, setDebtors] = useState<any[]>([]);
  const [f, setF] = useState<any>({ debtorId: '', invoiceId: '', amount: '', taxable: true, reason: '' });
  const [invoices, setInvoices] = useState<any[]>([]);
  /* Was a `banner` with no timer, so the confirmation for one credit note was
     still on screen while the next was being keyed. See useFlash in ui.ts. */
  const { setFlash, flashRegion } = useFlash();
  const [error, setError] = useState<string | null>(null);
  const form = useDialogForm();
  useEffect(() => { api.arDebtors().then(setDebtors).catch((e: any) => setError(`The debtor list could not be loaded, so no credit note can be raised. ${e?.message || ''}`.trim())); }, []);
  /* The invoice load had no catch at all: a failure became an unhandled
     rejection and the "apply to invoice" picker silently kept the previous
     debtor's invoices. */
  useEffect(() => {
    if (!f.debtorId) { setInvoices([]); return; }
    api.arInvoices(f.debtorId).then((r) => { setInvoices(r.filter((i: any) => Number(i.balance) > 0.005)); setError(null); })
      .catch((e: any) => { setInvoices([]); setError(`This debtor's open invoices could not be loaded, so a credit note can only be raised on account. ${e?.message || ''}`.trim()); });
  }, [f.debtorId]);
  async function save() {
    setError(null);
    try { const r = await api.arCreditNote({ debtorId: f.debtorId, invoiceId: f.invoiceId || undefined, amount: Number(f.amount), taxable: f.taxable, reason: f.reason }); setFlash(`Credit note ${r.creditNumber} for ${fmtMoney(r.amount)}.`); setF({ ...f, amount: '', reason: '' }); } catch (e: any) { setError(e.message); }
  }
  return (
    <Panel title="Credit notes" blurb="Credit a debtor — a billing correction or goodwill. It reverses the revenue and GST and reduces the debtor's balance; apply it to a specific invoice or leave it on account.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {flashRegion}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
        <div className="lg-ar-workspace__div-i1"><label className="lg-label" htmlFor={form.id('debtorId')}>Debtor<RequiredMark /></label><select {...form.require('debtorId', 'Debtor', f.debtorId)} className="lg-input" value={f.debtorId} onChange={(e) => setF({ ...f, debtorId: e.target.value, invoiceId: '' })}><option value="">— choose debtor —</option>{debtors.map((d) => <option key={d.id} value={d.id}>{d.debtorNumber} · {d.name}</option>)}</select></div>
        <div className="lg-ar-workspace__div-i5"><label className="lg-label">Apply to invoice (optional)</label><select className="lg-input" value={f.invoiceId} onChange={(e) => setF({ ...f, invoiceId: e.target.value })}><option value="">— on account —</option>{invoices.map((i) => <option key={i.id} value={i.id}>{i.invoiceNumber} ({fmtMoney(i.balance)})</option>)}</select></div>
        <div><label className="lg-label" htmlFor={form.id('amount')}>Amount (incl GST)<RequiredMark /></label><input {...form.require('amount', 'Amount', Number(f.amount) ? f.amount : '')} className="lg-input lg-ar-workspace__receipting-input" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="0.00" /></div>
        <label className="lg-fs-md lg-mb-3"><input type="checkbox" checked={f.taxable} onChange={(e) => setF({ ...f, taxable: e.target.checked })} /> Includes GST</label>
      </div>
      <div className="lg-mt-3"><label className="lg-label">Reason</label><input className="lg-input lg-ar-workspace__credit-notes-input" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div>
      {canEdit && <div className="lg-mt-4 lg-flex lg-items-center lg-gap-3"><button {...form.saveButton(save)} className="lg-btn">Raise credit note</button>{form.whyDisabled}</div>}
    </Panel>
  );
}

// ---- Standing invoices ------------------------------------------------------
function Standing({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [debtors, setDebtors] = useState<any[]>([]);
  const [add, setAdd] = useState<any | null>(null);
  /* Was a `banner` with no timer, so "Raised invoice …" outlived the invoice it
     described and was read against the next one. See useFlash in ui.ts. */
  const { setFlash, flashRegion } = useFlash();
  const [error, setError] = useState<string | null>(null);
  const load = () => api.arStanding().then((r) => { setRows(r); setError(null); }).catch((e) => { setRows([]); setError(e.message); });
  useEffect(() => {
    load();
    api.arDebtors().then(setDebtors)
      .catch((e: any) => setError(`The debtor list could not be loaded, so no debtor can be chosen on a standing invoice. ${e?.message || ''}`.trim()));
  }, []);
  async function post(id: string) { try { const r = await api.arPostStanding(id); setFlash(`Raised invoice ${r.invoiceNumber} (${fmtMoney(r.total)}).`); load(); } catch (e: any) { setError(e.message); } }
  async function runDue() { try { const r = await api.arRunDueStanding(); setFlash(`Raised ${r.posted} due invoice${r.posted === 1 ? '' : 's'}.`); load(); } catch (e: any) { setError(e.message); } }
  return (
    <Panel title="Standing invoices" blurb="Recurring charges — ground rent, licence fees — raised automatically each period. Post one now, or raise every invoice that's due.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {flashRegion}
      {canEdit && <div className="lg-mb-3 lg-flex lg-gap-3"><button className="lg-btn" onClick={() => setAdd({ frequency: 'monthly', lines: [{ description: '', quantity: 1, unitPrice: '', taxable: true }] })}>New standing invoice</button><button className="lg-btn--ghost" onClick={runDue}>Run all due</button></div>}
      <table className="lg-w-full lg-collapse">
        <thead><tr><th className="lg-th--last">Debtor</th><th className="lg-th--last">Description</th><th className="lg-th--last">Frequency</th><th className="lg-th--last">Next run</th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
        <tbody>
          {rows.map((s) => (<tr key={s.id}><td className="lg-ar-workspace__td">{s.debtor}</td><td className="lg-ar-workspace__td">{s.description}</td><td className="lg-capitalize lg-ar-workspace__td">{s.frequency}</td><td className="lg-ar-workspace__td">{fmtDate(s.nextRunDate)}</td>{canEdit && <td className="lg-ar-workspace__td"><button className="lg-btn--sm" onClick={() => post(s.id)}>Post now</button></td>}</tr>))}
          {!rows.length && <tr><td colSpan={5} className="lg-empty">No standing invoices.</td></tr>}
        </tbody>
      </table>
      {add && <StandingEditor sj={add} debtors={debtors} onClose={() => setAdd(null)} onSaved={() => { setAdd(null); load(); }} onError={setError} />}
    </Panel>
  );
}
function StandingEditor({ sj, debtors, onClose, onSaved, onError }: any) {
  const [f, setF] = useState<any>({ ...sj });
  const form = useDialogForm();
  const setLine = (i: number, patch: any) => setF((s: any) => ({ ...s, lines: s.lines.map((l: any, j: number) => j === i ? { ...l, ...patch } : l) }));
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();
  async function save() { try { await api.arSaveStanding({ ...f, lines: f.lines.filter((l: any) => l.description || Number(l.unitPrice)) }); onSaved(); } catch (e: any) { onError(e.message); } }
  return (
    <Drawer title="New standing invoice" onClose={onClose}>
        {form.banner}
        <div className="lg-flex lg-gap-3 lg-wrap lg-mb-3">
          <div className="lg-flex-1 lg-ar-workspace__div-i6"><label className="lg-label" htmlFor={form.id('debtorId')}>Debtor<RequiredMark /></label><select {...form.require('debtorId', 'Debtor', f.debtorId)} className="lg-input" value={f.debtorId || ''} onChange={(e) => setF({ ...f, debtorId: e.target.value })}><option value="">— choose —</option>{debtors.map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>
          <div><label className="lg-label">Frequency</label><select className="lg-input" value={f.frequency} onChange={(e) => setF({ ...f, frequency: e.target.value })}>{['monthly', 'quarterly', 'annual'].map((x) => <option key={x} value={x}>{x[0].toUpperCase() + x.slice(1)}</option>)}</select></div>
          <div><label className="lg-label">Next run</label><DateInput type="date" className="lg-input" value={f.nextRunDate ? String(f.nextRunDate).slice(0, 10) : ''} onChange={(e) => setF({ ...f, nextRunDate: e.target.value })} /></div>
        </div>
        <label className="lg-label">Description</label><input className="lg-input" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} />
        <table className="lg-w-full lg-collapse lg-mt-3">
          <thead><tr><th className="lg-th--last">Description</th><th className="lg-text-right lg-th--last">Qty</th><th className="lg-text-right lg-th--last">Unit</th><th className="lg-th--last">GST</th><th className="lg-th--last"></th></tr></thead>
          <tbody>{f.lines.map((l: any, i: number) => (<tr key={i}><td className="lg-ar-workspace__td"><input className="lg-input lg-ar-workspace__input-i7" value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} /></td><td className="lg-ar-workspace__td-r"><input className="lg-input lg-text-right lg-ar-workspace__invoice-form-input" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} /></td><td className="lg-ar-workspace__td-r"><input className="lg-input lg-text-right lg-ar-workspace__debtor-editor-input" value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: e.target.value })} /></td><td className="lg-ar-workspace__td"><input type="checkbox" checked={l.taxable !== false} onChange={(e) => setLine(i, { taxable: e.target.checked })} /></td><td className="lg-ar-workspace__td">{f.lines.length > 1 && <button data-edit-action="remove-line" className="lg-btn--sm" aria-label={`Remove line ${i + 1}`} onClick={() => setF((s: any) => ({ ...s, lines: s.lines.filter((_: any, j: number) => j !== i) }))}><span aria-hidden="true">✕</span></button>}</td></tr>))}
            <tr><td colSpan={5} className="lg-ar-workspace__td"><button data-edit-action="add-line" className="lg-btn--ghost" onClick={() => setF((s: any) => ({ ...s, lines: [...s.lines, { description: '', quantity: 1, unitPrice: '', taxable: true }] }))}>+ Add line</button></td></tr></tbody>
        </table>
        <div className="lg-flex lg-justify-end lg-items-center lg-gap-3 lg-mt-4">{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(save)} className="lg-btn">Save</button></div>
      </Drawer>
  );
}

// ---- Interest ---------------------------------------------------------------
function Interest({ canEdit }: { canEdit: boolean }) {
  const [rate, setRate] = useState('10');
  const [preview, setPreview] = useState<any>(null);
  /* Was a `banner` with no timer. An interest run is the one confirmation on this
     screen that must not be mistaken for a second run's. See useFlash in ui.ts. */
  const { setFlash, flashRegion } = useFlash();
  const [error, setError] = useState<string | null>(null);
  async function doPreview() { setError(null); try { setPreview(await api.arInterest({ ratePercent: Number(rate), preview: true })); } catch (e: any) { setError(e.message); } }
  /* "Raise interest" used to be `disabled={!preview?.details?.length}`, and
     before a preview has been run there is nothing on the screen to say so: the
     officer types a rate, sees a dead button and cannot tell whether the rate is
     wrong, the permission is missing or nothing is overdue. It is live, and it
     answers when it is pressed — which is also the only moment the question has
     actually been asked. */
  async function run() {
    setError(null);
    if (!preview) { setError('Press Preview first. The interest run is raised from the preview below, so you can see which debtors it will charge and how much before anything is posted.'); return; }
    if (!preview.details?.length) { setError('There are no overdue accounts attracting interest, so there is nothing to raise. Debtors are only charged where their account is past due and the debtor is flagged to attract interest.'); return; }
    try { const r = await api.arInterest({ ratePercent: Number(rate) }); setFlash(`Raised interest on ${r.charged} debtor${r.charged === 1 ? '' : 's'} — ${fmtMoney(r.totalInterest)}.`); setPreview(null); } catch (e: any) { setError(e.message); }
  }
  return (
    <Panel title="Interest on overdue accounts" blurb="Charge interest on invoices past their due date, for debtors flagged to attract interest. Preview first, then raise the interest charges.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {flashRegion}
      <div className="lg-flex lg-gap-3 lg-items-end lg-mb-4">
        <div><label className="lg-label">Annual rate %</label><input className="lg-input lg-ar-workspace__debtor-editor-input" value={rate} onChange={(e) => setRate(e.target.value)} /></div>
        <button className="lg-btn--ghost" onClick={doPreview}>Preview</button>
        {canEdit && <button className="lg-btn" onClick={run}>Raise interest</button>}
      </div>
      {preview && (
        <>
          <div className="lg-hint lg-mb-2">{preview.debtors} debtor(s), total interest {fmtMoney(preview.totalInterest)}</div>
          <table className="lg-w-full lg-collapse">
            <thead><tr><th className="lg-th--last">Debtor</th><th className="lg-text-right lg-th--last">Interest</th></tr></thead>
            <tbody>{(preview.details || []).map((d: any) => <tr key={d.debtorId}><td className="lg-ar-workspace__td">{d.name}</td><td className="lg-ar-workspace__td-r">{fmtMoney(d.interest)}</td></tr>)}
              {!preview.details?.length && <tr><td colSpan={2} className="lg-empty">No overdue accounts attracting interest.</td></tr>}</tbody>
          </table>
        </>
      )}
    </Panel>
  );
}

// ---- Dunning (collections) --------------------------------------------------
function Dunning({ canEdit }: { canEdit: boolean }) {
  const [d, setD] = useState<any>(null);
  const [runs, setRuns] = useState<any[]>([]);
  const [minStage, setMinStage] = useState('reminder');
  const [doEmail, setDoEmail] = useState(false);
  const [busy, setBusy] = useState(false);
  const { setFlash: setMsgFlash, flashRegion: msgRegion } = useFlash();
  const [err, setErr] = useState<string | null>(null);
  const load = () => {
    api.arDunning().then(setD).catch((e) => setErr(e.message));
    api.arDunningRuns().then(setRuns).catch((e: any) => setErr(`The recent dunning runs could not be listed. ${e?.message || ''}`.trim()));
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, []);
  /* NOT A CHIP, and deliberately outside StatusChip: this is COLOURED TEXT. No
     fill, no radius, no padding — `<span className="lg-fw-600" style={{ color }}>` and
     nothing else. It draws the dunning STAGE in the collections register, where
     the five stages read as a ladder of words down a column, and turning them
     into filled chips would change the look of that register in a way nobody
     asked for. So its five stage colours stay literals. See the note above
     CHIP_BUDGET in db/staffnavtest.js. (This file DID hold a real chip, the third
     copy of `reconBadge`, and that one is now the shared ReconBadge in ui.ts.) */
  const chip = (label: string, tone: string) => <span className="lg-fw-600 lg-ar-workspace__span-i8" style={cssVars({ '--lg-ar-workspace-i8-color': cssPx(tone) })}>{label}</span>;

  async function run() {
    setBusy(true); setErr(null); setMsgFlash(null);
    try {
      const r = await api.arDunningRun({ minStage, email: doEmail });
      setMsgFlash(`Dunning run recorded for ${r.count} debtor${r.count === 1 ? '' : 's'}${doEmail ? ` — ${r.emailed} emailed` : ''}.`);
      load();
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  /* Same as the debtor drawer's: the reason this cannot be done was in a `title`
     on a DISABLED button, where it could not be read by anybody. The button is
     live and says so when asked. */
  async function emailOne(g: any) {
    setErr(null); setMsgFlash(null);
    if (!g.email) { setErr(`There is no email address on ${g.name}, so nothing was sent. Add one on the debtor, or send them the printed notice.`); return; }
    try { const r = await api.arEmailStatement(g.id); setMsgFlash(r.sent ? `Statement emailed to ${r.to}.` : 'Email isn’t configured yet (Administration → Email).'); load(); }
    catch (e: any) { setErr(e.message || String(e)); }
  }

  return (
    <Panel title="Dunning — debtor collections" blurb="Overdue sundry debtors, staged by how far past due they are. Run dunning to record a reminder/notice against each overdue debtor and (optionally) email them their statement.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      {msgRegion}
      <div className="lg-flex lg-gap-3 lg-items-end lg-wrap lg-mb-4 lg-ar-workspace__dunning-box">
        <div><label className="lg-label">Include debtors at least at</label>
          <select className="lg-input lg-mb-0 lg-ar-workspace__dunning-select" value={minStage} onChange={(e) => setMinStage(e.target.value)}>
            <option value="reminder">Reminder (1+ days)</option>
            <option value="first_notice">First notice (30+ days)</option>
            <option value="final_notice">Final notice (60+ days)</option>
          </select>
        </div>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-pb-2"><input type="checkbox" checked={doEmail} onChange={(e) => setDoEmail(e.target.checked)} /> Email each debtor their statement</label>
        <button className="lg-btn" disabled={!canEdit || busy} onClick={run}>{busy ? 'Running…' : 'Run dunning'}</button>
      </div>
      {d && <table className="lg-w-full lg-collapse">
        <thead><tr><th className="lg-th--last">Debtor</th><th className="lg-th--last">Stage</th><th className="lg-text-right lg-th--last">Overdue</th><th className="lg-text-right lg-th--last">Oldest (days)</th><th className="lg-th--last">Last action</th><th className="lg-th--last"></th></tr></thead>
        <tbody>
          {d.debtors.map((g: any) => (
            <tr key={g.id}>
              <td className="lg-ar-workspace__td">{g.name} <span className="lg-text-muted lg-fs-sm">· {g.debtorNumber}</span></td>
              <td className="lg-ar-workspace__td">{chip(g.stageLabel, (STAGES[g.stage] || STAGES.reminder)[0])}</td>
              <td className="lg-fw-700 lg-ar-workspace__td-r">{fmtMoney(g.overdue)}</td>
              <td className="lg-ar-workspace__td-r">{g.oldestDays}</td>
              <td className="lg-ar-workspace__td">{g.lastStage ? `${g.lastStage} · ${fmtDate(g.lastActionDate)}` : '—'}</td>
              <td className="lg-text-right lg-nowrap lg-ar-workspace__td">
                <a href={api.arDunningNoticeUrl(g.id, g.stage)} target="_blank" rel="noreferrer" className="lg-btn--ghost lg-fs-sm lg-ar-workspace__dunning-link">Notice</a>
                {' '}<button className="lg-btn--ghost lg-fs-sm lg-ar-workspace__dunning-btn" onClick={() => emailOne(g)}>Email</button>
              </td>
            </tr>
          ))}
          {!d.debtors.length && <tr><td colSpan={6} className="lg-empty">No overdue debtors — nothing to chase.</td></tr>}
        </tbody>
        {d.debtors.length > 0 && <tfoot><tr className="lg-fw-800 lg-ar-workspace__dunning-row"><td className="lg-ar-workspace__td">{d.count} debtor{d.count === 1 ? '' : 's'} overdue</td><td className="lg-ar-workspace__td"></td><td className="lg-ar-workspace__td-r">{fmtMoney(d.totalOverdue)}</td><td colSpan={3} className="lg-ar-workspace__td"></td></tr></tfoot>}
      </table>}
      {runs.length > 0 && <div className="lg-mt-5">
        <div className="lg-fw-700 lg-text-brand lg-mb-2">Recent runs</div>
        {/* THIS LIST IS THE MOST RECENT RUNS AND NOT ALL OF THEM, AND IT SAYS SO.
            api.arDunningRuns() is capped in the API (see the census above
            listDunningRuns in ar/ar.service.ts for why it is left capped rather
            than given a count and the shared CappedRegisterNotice: nothing here
            aggregates over these rows, and the trail an officer actually needs is
            the uncapped per-debtor dunning history).

            What that census cannot fix from the server is the impression the
            screen gives, and "Recent runs" over a table that stops at a round
            number reads as the whole history to anybody who has run dunning for a
            few years. So it is stated, with the place to look instead - which is
            the half a bare warning always leaves out.

            NO NUMBER IS PRINTED HERE ON PURPOSE. The cap lives in one place, in
            the service, and a copy of it in the browser is a second number that
            drifts the moment either side changes.

            WHERE THE SENTENCE POINTS. At the Last action column in the register
            directly above, which is fed by dunningRegister and is NOT capped:
            that column is a DISTINCT ON over every dunning action ever recorded,
            so a debtor chased four years ago still shows it whether or not the run
            is in this list.

            AND, NOW, AT THE FULL TRAIL. This used to end by saying it could not
            point at the per-debtor dunning history, because api.arDunningHistory
            and ar.dunningHistory both existed and no screen in apps/web rendered
            either, so naming it would have been advice about a screen an officer
            could not open. There is one: the debtor drawer draws the complete
            trail (see the long note beside the load in DebtorView above). It is
            named here because the Last action column answers only "chased, and
            when", and the question behind a debt that is about to be referred for
            recovery is "what exactly was sent, and to where", which is the trail
            and nothing else.

            STILL NO COUNT, AND STILL NO COUNT ENDPOINT. A number over this table
            would say how many times the council has ever pressed Run dunning. No
            officer asks that, nothing on this screen adds anything up over these
            rows, and a figure nobody reads is not honesty, it is furniture. The
            census above listDunningRuns in ar/ar.service.ts reached the same
            answer from the server side. */}
        <div role="status" className="lg-fs-md lg-text-muted lg-mb-2 lg-ar-workspace__dunning-box-2">
          These are the most recent runs, not every run the council has ever made. The Last action column in the
          register above is complete whatever is listed here, so it is the place to check whether a particular
          debtor has been chased and when, and the debtor{'’'}s own record on the Debtors tab lists every
          reminder and demand ever sent to them.
        </div>
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">From stage</th><th className="lg-text-right lg-th--last">Debtors</th><th className="lg-text-right lg-th--last">Amount</th><th className="lg-text-right lg-th--last">Emailed</th></tr></thead>
          <tbody>{runs.map((r) => <tr key={r.id}><td className="lg-ar-workspace__td">{fmtDate(r.runDate)}</td><td className="lg-ar-workspace__td">{(STAGES[r.minStage] || ['var(--lg-grey-800)', r.minStage])[1]}</td><td className="lg-ar-workspace__td-r">{r.debtorsCount}</td><td className="lg-ar-workspace__td-r">{fmtMoney(r.totalAmount)}</td><td className="lg-ar-workspace__td-r">{r.emailedCount}</td></tr>)}</tbody>
        </table>
      </div>}
    </Panel>
  );
}

// ---- Aged debtors -----------------------------------------------------------
function Aged() {
  const [d, setD] = useState<any>(null);
  /* Swallowed, a failed load drew a blank panel, which on the collections view
     reads as a council with nothing outstanding. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.arAged().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); }); }, []);
  const cols = [['current', 'Current'], ['d30', '1–30'], ['d60', '31–60'], ['d90', '61–90'], ['d90plus', '90+'], ['total', 'Total']];
  return (
    <Panel title="Aged debtors" blurb="Every debtor's outstanding balance split by how overdue it is — the collections view.">
      {err && <div className="lg-err" role="alert">The aged debtors could not be produced, so nothing here is the council's collections position. {err}</div>}
      {d && <table className="lg-w-full lg-collapse">
        <thead><tr><th className="lg-th--last">Debtor</th>{cols.map(([k, l]) => <th key={k} className="lg-text-right lg-th--last">{l}</th>)}</tr></thead>
        <tbody>
          {d.debtors.map((g: any) => (<tr key={g.debtorNumber}><td className="lg-ar-workspace__td">{g.name}</td>{cols.map(([k]) => <td key={k} className={`lg-ar-workspace__td-r ${(k === 'total') ? 'lg-ar-workspace__td-i9--v1a' : 'lg-ar-workspace__td-i9--v1b'}`}>{fmtMoney(g[k])}</td>)}</tr>))}
          {!d.debtors.length && <tr><td colSpan={7} className="lg-empty">No outstanding debtors.</td></tr>}
        </tbody>
        <tfoot><tr className="lg-fw-800 lg-ar-workspace__dunning-row"><td className="lg-ar-workspace__td">Total</td>{cols.map(([k]) => <td key={k} className="lg-ar-workspace__td-r">{fmtMoney(d.totals[k])}</td>)}</tr></tfoot>
      </table>}
    </Panel>
  );
}

// Home landing reuses this module dashboard as a tab.
export { Dashboard as ArDashboard };
