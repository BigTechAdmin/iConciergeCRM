import { TrackingFields } from './GlSetup';
import { PoDocumentsPanel, OrderEmailsPanel, NominateApprover, DirectLines } from './Build46';
import { AccountCode4, AccountCode4Legend } from './AccountCode4';
import './styles/screens/procurement-documents.css';
import './styles/screens/account-code4.css';
import { useEffect, useId, useState } from 'react';
import { Drawer } from './Drawer';
import { RfqPanel, MatchPanel, PanelsPanel, KpiPanel, ClaimsPanel, ProcReportsPanel } from './ProcurementExtras';
import { api } from './api';
import { fmtDate, fmtMoney, useFlash, StatusChip, statusTone, type StatusTone, cssVars, cssPx } from './ui';
import { useDialog, useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, GridAction, emptyState } from './DataGrid';
import { KpiTiles, DashCard, DashTwoCol, Worklist, type WorkItem } from './DashKit';
import { CappedRegisterNotice, countRead, countUnavailable, isCapped, COUNT_UNREAD, type CountState } from './CappedRegisterNotice';
import { FileDocuments } from './FileDocuments';
import { LinkedDocuments } from './ProcurementDocuments';
import { Attachments, flushStagedDocs, type StagedDoc } from './Attachments';
import { RecordFilesDialog } from './RecordFilesDialog';
import { DateInput } from './DateInput';
import './styles/screens/batch1.css';

/* Procurement & Purchasing — the spend-control chain: requisition → purchase
 * order → goods receipt → 3-way match → AP bill, with GL commitment accounting
 * that reserves budget on approval and liquidates it as invoices post. */

/* The private pair that used to live here passed `undefined` as the locale, so
   the grouping and separators in every figure on this screen followed the
   WORKSTATION rather than the council. Both now come from ui.ts. */

/* THE WORDS OF THE SPEND CHAIN. What used to sit beside each of them was a
 * COLOUR, privately chosen on this screen, and the thirteen of them held two
 * greens that were the same green (#497609 for received and part_received,
 * #0f766e for invoiced and part_invoiced — so the distinction the two shades
 * looked like they carried was never there), an amber of its own for submitted,
 * and #c82020 for cancelled and rejected, which is a tenth red.
 *
 * The labels are what this module genuinely knows and nothing else can supply:
 * 'pending_second' reads "Awaiting 2nd approval" because that is the sentence a
 * delegated approver needs. The colour is StatusChip's, from the meaning — the
 * shared table for most of them and PROC_TONE below for the five words this
 * module means something particular by. Cancelled draws in the muted token now
 * rather than red: the kit's considered answer is that a cancelled thing is not a
 * failure, it is a thing that is no longer happening, and that is already how
 * Venue and Concierge draw it. Rejected stays red, because somebody refused it. */
const STATUS: Record<string, string> = {
  draft: 'Draft', submitted: 'Submitted', pending_second: 'Awaiting 2nd approval',
  approved: 'Approved', sent: 'Sent', part_received: 'Part received',
  received: 'Received', part_invoiced: 'Part invoiced', invoiced: 'Invoiced',
  closed: 'Closed', cancelled: 'Cancelled', rejected: 'Rejected', converted: 'Converted',
};
const statusLabel = (status: string) => STATUS[status] || status;

/* The five words statusTone cannot be asked to know, because they mean something
 * particular HERE. "Received" in this module is the goods arriving against an
 * order, which is a step completed; in Service Requests the SAME WORD is the
 * first status a request has, the moment it is lodged, and drawing that green
 * would say a job is done when nobody has started it. So this module states its
 * own meaning for them rather than widening the shared table with a word two
 * modules disagree about, exactly as the governance module does for
 * `changes_requested` and `authorised` — see GOV_TONE in GovernanceChrome.tsx and
 * the note above statusTone in ui.ts.
 *
 * All five were already green on this screen: #497609 for received and
 * part_received, #0f766e for invoiced and part_invoiced, and #117937 for
 * converted. The two pairs were the same colour as each other, so the
 * distinction those two shades looked like they carried was never there. */
const PROC_TONE: Record<string, StatusTone> = {
  received: 'good', part_received: 'good', invoiced: 'good', part_invoiced: 'good', converted: 'good',
};
const toneFor = (status: string): StatusTone => PROC_TONE[status] || statusTone(status);

const TABS = [['dashboard', 'Dashboard'], ['requisitions', 'Requisitions'], ['orders', 'Purchase Orders'], ['tenders', 'Tenders & Quotes'], ['rfq', 'RFQ Evaluation'], ['match', 'Match Invoices'], ['panels', 'Panels and Quote Bands'], ['contracts', 'Contracts Register'], ['kpis', 'Contract KPIs'], ['claims', 'Expense Claims'], ['reports', 'Procurement Reports'], ['budget', 'Budget Availability'], ['orderemails', 'Order Emails and Receipts'], ['settings', 'Settings']];

/**
 * `tab` lets another screen open Procurement ON a particular tab. App never
 * passed one, and `onOpenModule` had no 'procurement' case either, so clicking
 * a PO awaiting approval — or the Requisitions or Budget shortcuts — on the Home
 * dashboard landed you back on the Procurement Dashboard you clicked from.
 */
export function ProcurementWorkspace({ tab: initialTab = 'dashboard', canEdit = true, canApprove = true }: { tab?: string; canEdit?: boolean; canApprove?: boolean }) {
  const [tab, setTab] = useState(initialTab);
  useEffect(() => { setTab(initialTab); }, [initialTab]);
  /* ---- THE HEADING IS THE SCREEN, NOT THE MODULE ----------------------------
   * All seven Procurement rows on the menu open this one component, and it
   * passed no tab to moduleHeader, so the heading on every one of them was the
   * module name, "Procurement". Requisitions, Purchase Orders, Tenders &
   * Quotes, the Contracts Register, Budget Availability and Settings were
   * indistinguishable from one another, and from the dashboard, to anyone
   * reading by headings, and all seven carried the same document title. WCAG
   * 2.4.6 Headings and Labels (AA), and 2.4.2 Page Titled (A) with it.
   *
   * TABS is the list the tab strip below already draws from, so the heading and
   * the button a person pressed to reach it cannot drift apart. */
  const label = (TABS.find(([k]) => k === tab) || TABS[0])[1];
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Procurement', label)} />
      <div className="lg-p-5">
        <div className="lg-inline-flex lg-p-1 lg-mb-5 lg-wrap lg-procurement-workspace__box-bg-brand-tint-rounded">
          {TABS.map(([k, l]) => (
            <button key={k} onClick={() => setTab(k)} className={`lg-pointer lg-fs-md lg-fw-600 lg-procurement-workspace__btn-borderless-rounded ${(tab === k) ? 'lg-procurement-workspace__button-i1--v1a' : 'lg-procurement-workspace__button-i1--v1b'}`}>{l}</button>
          ))}
        </div>
        {tab === 'dashboard' && <Dashboard onOpenPo={() => setTab('orders')} go={setTab} />}
        {tab === 'requisitions' && <Requisitions canEdit={canEdit} canApprove={canApprove} onConverted={() => setTab('orders')} />}
        {tab === 'orders' && <PurchaseOrders canEdit={canEdit} canApprove={canApprove} />}
        {tab === 'tenders' && <Tenders canEdit={canEdit} canApprove={canApprove} />}
        {tab === 'contracts' && <Contracts canEdit={canEdit} />}
        {tab === 'rfq' && <RfqPanel canEdit={canEdit} />}
        {tab === 'match' && <MatchPanel canEdit={canEdit} />}
        {tab === 'panels' && <PanelsPanel canEdit={canEdit} />}
        {tab === 'kpis' && <KpiPanel canEdit={canEdit} />}
        {tab === 'claims' && <ClaimsPanel canEdit={canEdit} />}
        {tab === 'reports' && <ProcReportsPanel />}
        {tab === 'budget' && <BudgetAvailability />}
        {tab === 'orderemails' && <OrderEmailsPanel canEdit={canEdit} />}
        {tab === 'settings' && <Settings canApprove={canApprove} />}
      </div>
    </div>
  );
}

// ---- Dashboard --------------------------------------------------------------
function Dashboard({ onOpenPo, go }: { onOpenPo: () => void; go: (t: string) => void }) {
  const [d, setD] = useState<any>(null);
  /* Swallowed: a failed read left "Loading..." on screen for good, on the page
     that is meant to say what is waiting for approval. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.procDashboard().then((r) => { setD(r); setErr(null); }).catch((e: any) => setErr(`The procurement figures could not be loaded, so none are shown. ${e?.message || String(e)}`.trim())); }, []);
  if (err) return <div className="lg-err" role="alert">{err}</div>;
  if (!d) return <div className="lg-text-muted">Loading…</div>;
  const maxC = Math.max(1, ...(d.topCommitted || []).map((x: any) => Number(x.committed)));
  const approvals: WorkItem[] = (d.pendingApprovals || []).map((p: any) => ({
    id: p.id, title: `${p.poNumber} · ${p.creditor}`, meta: fmtMoney(p.total),
    tag: statusLabel(p.status), tagKind: 'warn' as const, onClick: onOpenPo,
  }));
  return (
    <div>
      <KpiTiles items={[
        { label: 'Open purchase orders', value: d.openPurchaseOrders, onClick: () => go('orders'), drill: { measure: 'procurement.open' } },
        { label: 'Awaiting approval', value: d.awaitingApproval, severity: d.awaitingApproval ? 'warn' : undefined, onClick: () => go('orders') },
        { label: 'Submitted requisitions', value: d.submittedRequisitions, severity: d.submittedRequisitions ? 'warn' : undefined, onClick: () => go('requisitions') },
        { label: 'Total committed', value: fmtMoney(d.totalCommitted), onClick: () => go('budget'), drill: { measure: 'procurement.committed' } },
      ]} />
      <DashTwoCol
        main={
          <DashCard title="Awaiting your approval" sub={approvals.length ? `${approvals.length} shown` : undefined} pad={false}>
            <Worklist items={approvals} empty="Nothing waiting. You are all caught up." />
          </DashCard>
        }
        rail={
          <DashCard title="Committed by account" sub="open commitments">
            {(d.topCommitted || []).length === 0 && <div className="lg-text-muted lg-fs-md">No open commitments.</div>}
            {(d.topCommitted || []).map((x: any) => (
              <div key={x.code} className="lg-mb-3">
                <div className="lg-flex lg-justify-between lg-gap-3 lg-fs-md lg-mb-1"><span title={`${x.code} ${x.name}`} className="lg-nowrap lg-procurement-workspace__text-clip-ellipsis">{x.code} {x.name}</span><b className="lg-tabular">{fmtMoney(x.committed)}</b></div>
                <div className="lg-procurement-workspace__box-h7-bg-page"><div className="lg-procurement-workspace__box-h7-rounded lg-procurement-workspace__div-i2" style={cssVars({ '--lg-procurement-workspace-i2-width': cssPx(`${(Number(x.committed) / maxC) * 100}%`) })} /></div>
              </div>
            ))}
          </DashCard>
        }
      />
    </div>
  );
}

// ---- Line editor (shared by requisitions + purchase orders) -----------------
function LineEditor({ lines, accounts, costCentres, onChange, defaultCostCentreId, readOnly = false }: { lines: any[]; accounts: any[]; costCentres: any[]; onChange: (l: any[]) => void; defaultCostCentreId?: string | null; readOnly?: boolean }) {
  /* Build 50 (Changes v13): each line is coded with the four-part account
     number. A line saved before it carries its account (and cost centre) only,
     and is shown that way until it is recoded. */
  const ccCode = (id: string | null | undefined) => costCentres.find((c: any) => c.id === id)?.code || '';
  const acctCode = (id: string | null | undefined) => accounts.find((a: any) => a.id === id)?.code || '';
  const shown = (l: any) => l.accountString || (l.accountId ? `${ccCode(l.costCentreId || defaultCostCentreId)}-${acctCode(l.accountId)}` : '');
  const set = (i: number, patch: any) => onChange(lines.map((l, j) => j === i ? { ...l, ...patch } : l));
  const netOf = (l: any) => (Number(l.quantity || 0) * Number(l.unitPrice || 0));
  /* Build 55 (styling fixes): the grid has a set width for the account column
     and Description takes the spare space; every cell is top aligned, level
     with the first row of boxes; the four segment names are a column heading
     (so every line's boxes line up with Description, Qty and Unit price); Qty
     and Unit price are right aligned and Unit price shows as currency; and a
     line that cannot be changed hides its remove and Add line buttons rather
     than greying them out. */
  return (
    <div className="lg-lines" data-readonly={readOnly ? 'true' : undefined}>
      <div className="lg-lines__row lg-lines__head">
        {/* Build 59 (Changes v19): every heading left aligned, and the account heading
            on its own line with the segment names under it, so they no longer overlap. */}
        <div>Description</div><div>Qty</div><div>Unit price</div>
        <div className="lg-lines__acct-head" title="Account and tracking: cost centre, natural account, project and sub project"><div>Account and tracking</div><AccountCode4Legend className="lg-lines__legend" /></div>
        <div>Net</div><div></div>
      </div>
      {lines.map((l, i) => (
        <div key={i} className="lg-lines__row">
          <input className="lg-lines__input" aria-label={`Line ${i + 1} description`} value={l.description || ''} onChange={(e) => set(i, { description: e.target.value })} placeholder="What are you buying?" />
          <input className="lg-lines__input lg-text-right" aria-label={`Line ${i + 1} quantity`} type="number" value={l.quantity ?? ''} onChange={(e) => set(i, { quantity: e.target.value })} />
          <MoneyInput label={`Line ${i + 1} unit price`} value={l.unitPrice} onChange={(v) => set(i, { unitPrice: v })} />
          <span className="lg-lines__acct">
            <AccountCode4 compact label={`Line ${i + 1} account`} value={shown(l)} defaultCostCentre={ccCode(defaultCostCentreId)} onChange={(v) => set(i, { accountString: v })} />
            {/* Build 52: tracking tags; they go onto the order, the bill and the ledger with the line. */}
            {shown(l) && <TrackingFields compact disabled={readOnly} accountString={shown(l)} value={l.tracking} onChange={(t) => set(i, { tracking: t })} />}
          </span>
          <div className="lg-lines__net lg-text-right lg-tabular">{fmtMoney(netOf(l))}</div>
          {/* This cross had NO name and no title either: Chromium computed U+2715
              and a screen reader read the codepoint. It sits beside a properly
              named "Close" in the same dialog, which is what made it easy to
              miss in review. The name says which line it removes, because there
              is one of these on every line. */}
          {readOnly ? <span /> : <button type="button" data-edit-action="remove-line" className="lg-pointer lg-fs-md lg-lines__remove" aria-label={`Remove line ${i + 1}${l.description ? `, ${l.description}` : ''}`} title="Remove this line" onClick={() => onChange(lines.filter((_, j) => j !== i))}><span aria-hidden="true">✕</span></button>}
        </div>
      ))}
      {!readOnly && <button type="button" data-edit-action="add-line" className="lg-btn--ghost lg-fs-sm lg-mt-1 lg-procurement-workspace__btn-padded" onClick={() => onChange([...lines, { quantity: 1, unitPrice: 0, taxable: true }])}>+ Add line</button>}
      <div className="lg-text-right lg-mt-2 lg-fs-base">
        Net <b>{fmtMoney(lines.reduce((s, l) => s + netOf(l), 0))}</b> · GST {fmtMoney(lines.reduce((s, l) => s + (l.taxable !== false ? netOf(l) * 0.1 : 0), 0))} · <b className="lg-text-brand">Total {fmtMoney(lines.reduce((s, l) => s + netOf(l) * (l.taxable !== false ? 1.1 : 1), 0))}</b>
      </div>
    </div>
  );
}

/* A money box: the figure as currency ($150.00) when the officer is not in
   it, the plain number while they type, right aligned with tabular figures. */
function MoneyInput({ value, onChange, label }: { value: any; onChange: (v: string) => void; label: string }) {
  const [editing, setEditing] = useState(false);
  const n = value === '' || value == null ? null : Number(value);
  const shownText = editing ? (value ?? '') : (n == null || Number.isNaN(n) ? '' : fmtMoney(n));
  return (
    <input className="lg-lines__input lg-text-right lg-tabular-input" aria-label={label} inputMode="decimal" value={shownText}
      onFocus={() => setEditing(true)} onBlur={() => setEditing(false)}
      onChange={(e) => onChange(e.target.value.replace(/[^0-9.\-]/g, ''))} />
  );
}

// ---- Requisitions -----------------------------------------------------------
function Requisitions({ canEdit, canApprove, onConverted }: { canEdit: boolean; canApprove: boolean; onConverted: () => void }) {
  const [actErr, setActErr] = useState<string | null>(null);
  const confirm = useConfirm();
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | 'new' | null>(null);
  const [convert, setConvert] = useState<any | null>(null);
  /* Was a private `banner` on its own four-second setTimeout, one of the three
     durations this file held for the same kind of sentence. One duration, one
     live region mounted before it has anything to say, cleared on unmount —
     useFlash in ui.ts. The register reload is keyed on `key` and always was, so
     the message expiring cannot stop it re-reading. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [key, setKey] = useState(0);
  /* A failed read used to be written as an empty register, so a permission
     refusal, a stopped database or a half-started server all rendered as a
     confident sentence saying there is nothing here - which is a sentence an
     officer acts on by doing nothing. The grid has taken an `error` prop for
     exactly this since it was written; fifteen other screens were fixed and
     this pass was not finished. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  useEffect(() => { api.procReqs().then((r) => { setRows(r); setLoadErr(null); })
    .catch((e: any) => { setRows([]); setLoadErr(`The requisitions could not be loaded, so none are listed. ${e?.message || String(e)}`.trim()); }); }, [key]);
  const reload = (m?: string) => { setKey((k) => k + 1); if (m) setFlash(m); };
  /* An approval the server will allow WITH A REASON (an override, or a council
     that lets one officer raise and approve) is asked for here rather than
     left as a refusal the officer has to decode. */
  const [reasonFor, setReasonFor] = useState<{ id: string; action: string; why: string } | null>(null);
  const act = async (id: string, action: string, body?: any) => {
    try {
      const r: any = await api.procReqAction(id, action, body); setReasonFor(null); setActErr(null);
      /* Build 50: a nominee whose delegation is too low is passed, and the requisitioner is told. */
      reload(action === 'reject' ? `Requisition rejected and returned to the requisitioner as a draft to amend${r?.emailed ? ', who has been emailed' : ''}.`
        : `Requisition ${action === 'submit' ? 'submitted' : `${action}d`}.${r?.delegationWarning ? ` ${r.delegationWarning}` : ''}`);
    }
    catch (e: any) {
      const text = e?.message || String(e);
      if (action === 'approve' && !body?.reason && /with a reason|add one/i.test(text)) { setReasonFor({ id, action, why: text }); return; }
      setActErr(text);
    }
  };
  const cols: GridCol[] = [
    { key: 'reqNumber', label: 'Reference', width: 90 },
    { key: 'title', label: 'Title' },
    { key: 'requestedBy', label: 'Requested by' },
    { key: 'department', label: 'Department', value: (r) => r.orgUnitPath || r.department || '' },
    { key: 'costCentre', label: 'Cost centre' },
    { key: 'estimatedTotal', label: 'Estimated', align: 'right', render: (r) => fmtMoney(r.estimatedTotal), value: (r) => Number(r.estimatedTotal) },
    { key: 'status', label: 'Status', render: (r) => <StatusChip status={r.status} label={statusLabel(r.status)} tone={toneFor(r.status)} />, value: (r) => r.status },
  ];
  const actions: GridAction[] = [
    { label: 'Open', onClick: (r) => setEdit(r) },
    /* Build 59 (Changes v19): "We need the ability to edit Requisitions." */
    { label: 'Edit', onClick: (r) => setEdit({ ...r, editing: true }), hide: (r) => !canEdit || ['draft', 'converted', 'cancelled'].includes(r.status) },
    { label: 'Submit', onClick: (r) => act(r.id, 'submit'), hide: (r) => !canEdit || r.status !== 'draft' },
    { label: 'Approve', onClick: (r) => act(r.id, 'approve'), hide: (r) => !canApprove || r.status !== 'submitted' },
    {
      label: 'Reject',
      onClick: async (r) => {
        /* The reason used to be optional through a prompt that accepted an
           empty string, so a requisition could come back to the officer who
           raised it saying only "rejected". They then ask, and somebody has to
           remember why. */
        const reason = await confirm.ask({
          title: `Reject requisition ${r.requisitionNumber || ''}`.trim() + '?',
          consequence: 'It goes back to the officer who raised it as a draft, with this reason, so they can amend it and submit it again. They are emailed. No commitment is made against the budget.',
          confirmLabel: 'Reject it', danger: true,
          reason: { label: 'Why is it being rejected?', requiredMessage: 'A reason is required. It is what the officer who raised this will be told.' },
        });
        if (reason === null) return;
        act(r.id, 'reject', { reason });
      },
      hide: (r) => !canApprove || r.status !== 'submitted',
    },
    { label: 'Convert to PO', onClick: (r) => setConvert(r), hide: (r) => !canEdit || r.status !== 'approved' },
    {
      label: 'Cancel',
      onClick: async (r) => {
        if (await confirm.ask({
          title: `Cancel requisition ${r.requisitionNumber || ''}`.trim() + '?',
          consequence: 'The requisition stops being actionable and stays on the register as cancelled, so the audit trail is unbroken. It cannot be reinstated; raise a new one if the purchase is still needed.',
          confirmLabel: 'Cancel it', cancelLabel: 'Keep it', danger: true,
        }) === null) return;
        act(r.id, 'cancel');
      },
      hide: (r) => !canEdit || ['converted', 'cancelled'].includes(r.status),
    },
  ];
  return (
    <div>
      {actErr && <div className="lg-err" role="alert">{actErr}</div>}
      {reasonFor && <ApprovalReason why={reasonFor.why} onCancel={() => setReasonFor(null)} onGo={(reason) => act(reasonFor.id, reasonFor.action, { reason })} />}
      {flashRegion}
      <DataGrid gridId="proc:reqs" columns={cols} rows={rows} error={loadErr} actions={actions}
        createLabel={canEdit ? 'New requisition' : undefined} onCreate={canEdit ? () => setEdit('new') : undefined}
        onRowClick={(r) => setEdit(r)} empty={emptyState('No requisitions yet.', 'A requisition is a staff member asking to buy something, before any commitment is made. Raise one with New requisition above; once it is approved it becomes a purchase order.')} />
      {edit && <RequisitionForm id={edit === 'new' ? null : edit.id} canEdit={canEdit} readOnly={edit !== 'new' && (!canEdit || ['converted', 'cancelled'].includes(edit.status) || (edit.status !== 'draft' && !edit.editing))} onClose={() => setEdit(null)} onSaved={(m) => { setEdit(null); reload(m || 'Requisition saved.'); }} />}
      {convert && <ConvertModal req={convert} onClose={() => setConvert(null)} onDone={() => { setConvert(null); reload('Purchase order created from requisition.'); onConverted(); }} />}
      {confirm.node}
    </div>
  );
}
function RequisitionForm({ id, readOnly: readOnlyIn, canEdit = true, onClose, onSaved }: { id: string | null; readOnly?: boolean; canEdit?: boolean; onClose: () => void; onSaved: (m?: string) => void }) {
  const [unlocked, setUnlocked] = useState(false);
  const readOnly = readOnlyIn && !unlocked;
  /* Build 59: quotes and contracts can be attached while the requisition is still being written. */
  const [staged, setStaged] = useState<StagedDoc[]>([]);
  const confirmEdit = useConfirm();
  const [f, setF] = useState<any>({ lines: [{ quantity: 1, unitPrice: 0, taxable: true }] });
  const [accounts, setAccounts] = useState<any[]>([]); const [ccs, setCcs] = useState<any[]>([]); const [creditors, setCreditors] = useState<any[]>([]);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  /* The requisition read was swallowed, which is the fallback-that-gets-written
     shape: `f` kept this component's own empty draft, the modal still carried
     the requisition's heading, and a save from there would have filed a SECOND
     requisition rather than changing the one on screen (the failed read left no
     id on the form). Saving is blocked and the failure is stated. The three
     pickers get the same treatment one step down: an empty account list is not
     "no accounts", and a line saved against it carries no account at all. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [pickErr, setPickErr] = useState<string | null>(null);
  useEffect(() => {
    api.procAccounts().then(setAccounts).catch((e: any) => setPickErr(`The accounts could not be loaded, so no account can be chosen on a line. ${e?.message || String(e)}`.trim()));
    api.procCostCentres().then(setCcs).catch((e: any) => setPickErr(`The cost centres could not be loaded, so none can be chosen. ${e?.message || String(e)}`.trim()));
    api.procCreditors().then(setCreditors).catch((e: any) => setPickErr(`The suppliers could not be loaded, so none can be suggested. ${e?.message || String(e)}`.trim()));
    /* Build 48: the units of the Org Structure; a new requisition starts in the officer's own. */
    api.procCodingOptions().then((o) => { setOrgUnits(o.orgUnits || []); if (!id && o.myOrgUnitId) setF((s: any) => ({ ...s, orgUnitId: s.orgUnitId || o.myOrgUnitId })); })
      .catch((e: any) => setPickErr(`The Org Structure could not be loaded, so no unit can be chosen. ${e?.message || String(e)}`.trim()));
  }, []);
  const [orgUnits, setOrgUnits] = useState<Array<{ id: string; name: string; path: string }>>([]);
  const [route, setRoute] = useState<{ approverPosition: string | null; approver: string | null; limit: number | null; covers: boolean; warnings: string[] } | null>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      const lines = (f.lines || []).filter((l: any) => l.description || Number(l.unitPrice));
      if (!lines.length) { setRoute(null); return; }
      api.procReqApprovalPreview({ lines, nominatedApproverId: f.nominatedApproverId || null }).then(setRoute).catch(() => setRoute(null));
    }, 400);
    return () => clearTimeout(t);
  }, [JSON.stringify(f.lines || []), f.nominatedApproverId]);
  useEffect(() => { if (id) api.procReq(id).then((r) => { setLoadErr(null); setF({ id, title: r.title, costCentreId: r.cost_centre_id, department: r.department, orgUnitId: r.orgUnitId || '', approvalReference: r.approvalReference, approvalStatus: r.approvalStatus, rejectedReason: r.rejectedReason, rejectedAt: r.rejectedAt, timesRejected: r.timesRejected, approverPosition: r.approverPosition, approverName: r.approverName, requiredDate: r.requiredDate ? String(r.requiredDate).slice(0, 10) : '', justification: r.justification, suggestedCreditorId: r.suggestedCreditorId, nominatedApproverId: r.nominated_approver_id || r.nominatedApproverId || '', notes: r.notes, status: r.status, reqNumber: r.reqNumber, lines: (r.lines || []).map((l: any) => ({ description: l.description, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice, accountId: l.accountId, costCentreId: l.costCentreId, accountString: l.accountString || '', taxable: l.taxable, tracking: l.tracking || {} })) }); }).catch((e: any) => setLoadErr(`This requisition could not be read, so the form below is empty rather than what is on file. Saving it would file a second requisition, so saving is switched off until it loads. ${e?.message || String(e)}`.trim())); }, [id]);
  async function save() {
    if (id && f.status && f.status !== 'draft') {
      const ok = await confirmEdit.ask({ title: 'Save the changes to this requisition?',
        consequence: f.status === 'approved' ? 'It has been approved. Saving a change takes the approval off: the requisition goes back to draft and must be submitted and approved again.'
          : 'It is waiting for approval. Saving a change takes it back out of Approvals: the requisition goes back to draft and must be submitted again.',
        confirmLabel: 'Save and return it to draft', cancelLabel: 'Keep editing' });
      if (ok === null) return;
    }
    setBusy(true); setErr(null);
    try {
      const r: any = await api.procSaveReq(f);
      let extra = '';
      if (!id && staged.length && r?.id) { await flushStagedDocs('purchase_requisition', r.id, staged); extra = ` ${staged.length} document${staged.length === 1 ? '' : 's'} attached.`; }
      onSaved(`Requisition saved${f.status && f.status !== 'draft' ? ' and returned to draft' : ''}.${extra}`);
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  /* `loadErr` keeps the save button disabled, and that one is not a required
     field: the requisition on file could not be read, so saving from here would
     file a SECOND one rather than change the one on screen. It is stated in red
     directly below the heading, which is why it is passed as `busy` rather than
     as something for the officer to fill in. */
  return (
    <Modal title={id ? `Requisition ${f.reqNumber || ''}` : 'New requisition'} onClose={onClose} wide
      footer={!readOnly && <>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(save, { busy: busy || !!loadErr })} className="lg-btn">{busy ? 'Saving…' : 'Save requisition'}</button></>}>
      {form.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {loadErr && <div className="lg-err" role="alert">{loadErr}</div>}
      {pickErr && <div className="lg-err" role="alert">{pickErr}</div>}
      {confirmEdit.node}
      {f.status === 'draft' && f.rejectedReason && <div className="lg-procreq__rejected" role="status"><b>Rejected{f.rejectedAt ? ` on ${fmtDate(f.rejectedAt)}` : ''} and returned to you to amend.</b> Reason: {String(f.rejectedReason).replace(/[.\s]+$/, '')}. Change what is needed and submit it again.</div>}
      {readOnly && (['converted', 'cancelled'].includes(f.status) || !canEdit
        ? <div className="lg-fs-md lg-text-brand lg-mb-3 lg-procurement-workspace__box-bg-brand-tint-bordered">{f.status === 'converted' ? 'This requisition is now a purchase order. Edit the purchase order instead.' : `This requisition is ${f.status} and can no longer be edited.`}</div>
        : <div className="lg-procreq__amend">This requisition is {f.status === 'approved' ? 'approved' : 'waiting for approval'}. <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => setUnlocked(true)}>Edit it</button> Saving a change returns it to draft, to be submitted again.</div>)}
      {!readOnly && f.status && f.status !== 'draft' && <div className="lg-procreq__amend">You are editing a requisition that is {f.status === 'approved' ? 'approved' : 'waiting for approval'}. Saving returns it to draft.</div>}
      <fieldset disabled={readOnly} className="lg-p-0 lg-m-0 lg-procurement-workspace__fieldset-borderless">
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-2"><label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced" htmlFor={form.id('title')}>Title<RequiredMark /></label><input {...form.require('title', 'Title', f.title)} className="lg-input" value={f.title || ''} onChange={(e) => setF((s: any) => ({ ...s, title: e.target.value }))} placeholder="What is this request for?" /></div>
          <div className="lg-flex-1"><label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced">Needed by</label><DateInput type="date" className="lg-input" value={f.requiredDate || ''} onChange={(e) => setF((s: any) => ({ ...s, requiredDate: e.target.value }))} /></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced">Cost centre</label><select className="lg-input" value={f.costCentreId || ''} onChange={(e) => setF((s: any) => ({ ...s, costCentreId: e.target.value }))}><option value="">Not set</option>{ccs.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select></div>
          <div className="lg-flex-1"><label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced">Suggested supplier</label><select className="lg-input" value={f.suggestedCreditorId || ''} onChange={(e) => setF((s: any) => ({ ...s, suggestedCreditorId: e.target.value }))}><option value="">Not set</option>{creditors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced" htmlFor="req-org-unit">Organisational Unit</label>
            <select id="req-org-unit" className="lg-input" value={f.orgUnitId || ''} onChange={(e) => setF((s: any) => ({ ...s, orgUnitId: e.target.value }))}>
              {!f.orgUnitId && <option value="">You have no position in the Org Structure</option>}
              {orgUnits.map((u) => <option key={u.id} value={u.id}>{u.path || u.name}</option>)}
            </select>
            <div className="lg-fs-xs lg-text-muted lg-mt-1">Your own organisational unit, from People &amp; Payroll, Org Structure. The approval goes up the Org Structure from you.</div>
          </div>
        </div>
        {/* Build 50: who it will go to, and whether their delegation covers it, before it is submitted. */}
        {!readOnly && route && (route.warnings.length
          ? <div className="lg-err lg-mt-2" role="alert">{route.warnings.join(' ')}</div>
          : route.approverPosition && <div className="lg-fs-md lg-mt-2" role="status">{`This requisition will go to ${route.approver ? `${route.approver} (${route.approverPosition})` : route.approverPosition}, whose delegation of $${Number(route.limit || 0).toLocaleString('en-AU', { minimumFractionDigits: 2 })} covers it.`}</div>)}
        {f.approvalReference && <div className="lg-fs-md lg-mt-2 lg-mb-3" role="status">{`In Approvals as ${f.approvalReference} (${f.approvalStatus})${f.approverPosition ? `, with ${f.approverPosition}${f.approverName ? ` (${f.approverName})` : ''}` : ''}.`}</div>}
        <NominateApprover value={f.nominatedApproverId || ''} onChange={(v) => setF((s: any) => ({ ...s, nominatedApproverId: v }))} />
        <label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced">Justification</label>
        <textarea className="lg-input lg-procurement-workspace__textarea-min-h50" value={f.justification || ''} onChange={(e) => setF((s: any) => ({ ...s, justification: e.target.value }))} />
        <label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced">Lines</label>
        <LineEditor readOnly={readOnly} lines={f.lines || []} accounts={accounts} costCentres={ccs} defaultCostCentreId={f.costCentreId} onChange={(l) => setF((s: any) => ({ ...s, lines: l }))} />
      </fieldset>
      {/* The quotes, the specification and the written approval — what justified
          the purchase, which is what an auditor asks for. Only once the
          requisition exists: a document needs a record to be filed against, and
          `id` is the test for that rather than `f.id`, which is empty while a new
          form is open and would offer an uploader with nowhere to put the file.
          OUTSIDE the fieldset, so a submitted requisition that can no longer be
          EDITED can still be given the quote that arrived after it was sent. */}
      {id && <div className="lg-mt-4 lg-pt-4 lg-procurement-workspace__box-rule-top">
        <FileDocuments register="purchase_requisition" recordId={id} title="Documents on this requisition" />
        <LinkedDocuments entityCode="purchase_requisition" recordId={id} canEdit={canEdit} />
      </div>}
      {!id && <div className="lg-mt-4 lg-pt-4 lg-procurement-workspace__box-rule-top">
        <h4 className="lg-procdocs__h">Documents (quotes, contracts, specifications)</h4>
        <p className="lg-hint lg-mt-0">Attach them now and they are filed with the requisition when it is saved. A document that already exists can be linked once it is saved.</p>
        <Attachments entityCode="purchase_requisition" staged={staged} onStagedChange={setStaged} />
      </div>}
    </Modal>
  );
}
function ConvertModal({ req, onClose, onDone }: { req: any; onClose: () => void; onDone: () => void }) {
  const [creditors, setCreditors] = useState<any[]>([]);
  const [creditorId, setCreditorId] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  /* Neither read had a catch: an unhandled rejection, an empty supplier list
     that looks like a council with no suppliers, and no suggested supplier. */
  useEffect(() => {
    api.procCreditors().then(setCreditors).catch((e: any) => setErr(`The suppliers could not be loaded, so none can be chosen. ${e?.message || String(e)}`.trim()));
    api.procReq(req.id).then((r) => setCreditorId(r.suggestedCreditorId || '')).catch((e: any) => setErr(`The requisition could not be re-read, so its suggested supplier is not pre-selected below. ${e?.message || String(e)}`.trim()));
  }, [req.id]);
  async function go() { setBusy(true); setErr(null); try { await api.procConvertReq(req.id, { creditorId }); onDone(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <Modal title={`Convert ${req.reqNumber} to a purchase order`} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(go, { busy })} className="lg-btn">{busy ? 'Creating…' : 'Create purchase order'}</button></>}>
      {form.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-fs-md lg-text-muted lg-mb-3">The requisition's lines will be copied into a new draft purchase order for the chosen supplier.</div>
      <label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced" htmlFor={form.id('creditorId')}>Supplier<RequiredMark /></label>
      <select {...form.require('creditorId', 'Supplier', creditorId)} className="lg-input" value={creditorId} onChange={(e) => setCreditorId(e.target.value)}><option value="">— choose supplier —</option>{creditors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
    </Modal>
  );
}

// ---- Purchase orders --------------------------------------------------------
function PurchaseOrders({ canEdit, canApprove }: { canEdit: boolean; canApprove: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<'new' | null>(null);
  const [view, setView] = useState<string | null>(null);
  // Was a private `banner` on its own four-second setTimeout. See useFlash in ui.ts.
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [key, setKey] = useState(0);
  /* A failed read used to be written as an empty register, so a permission
     refusal, a stopped database or a half-started server all rendered as a
     confident sentence saying there is nothing here - which is a sentence an
     officer acts on by doing nothing. The grid has taken an `error` prop for
     exactly this since it was written; fifteen other screens were fixed and
     this pass was not finished. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  useEffect(() => { api.procPos().then((r) => { setRows(r); setLoadErr(null); })
    .catch((e: any) => { setRows([]); setLoadErr(`The purchase orders could not be loaded, so none are listed. ${e?.message || String(e)}`.trim()); }); }, [key]);
  const reload = (m?: string) => { setKey((k) => k + 1); if (m) setFlash(m); };
  const cols: GridCol[] = [
    { key: 'poNumber', label: 'Reference', width: 90 },
    { key: 'creditor', label: 'Supplier' },
    { key: 'orderDate', label: 'Ordered', render: (r) => fmtDate(r.orderDate), value: (r) => r.orderDate },
    { key: 'total', label: 'Total', align: 'right', render: (r) => fmtMoney(r.total), value: (r) => Number(r.total) },
    { key: 'committed', label: 'Committed', align: 'right', render: (r) => Number(r.committed) ? <span className="lg-text-brand lg-fw-700">{fmtMoney(r.committed)}</span> : '—', value: (r) => Number(r.committed) },
    { key: 'status', label: 'Status', render: (r) => <span>{r.carriedForward && <span title="Carried forward" className="lg-mr-1">↪</span>}<StatusChip status={r.status} label={statusLabel(r.status)} tone={toneFor(r.status)} /></span>, value: (r) => r.status },
  ];
  return (
    <div>
      {flashRegion}
      <DataGrid gridId="proc:pos" columns={cols} rows={rows} error={loadErr} actions={[{ label: 'Open', onClick: (r) => setView(r.id) }]}
        createLabel={canEdit ? 'New purchase order' : undefined} onCreate={canEdit ? () => setEdit('new') : undefined}
        onRowClick={(r) => setView(r.id)} empty={emptyState('No purchase orders yet.', 'An order commits council money to a supplier and reserves it against the budget. Most are raised from an approved requisition; New purchase order above starts one directly.')} />
      {edit && <PoForm id={null} onClose={() => setEdit(null)} onSaved={(pid) => { setEdit(null); reload('Draft purchase order created.'); setView(pid); }} />}
      {view && <PoDetail id={view} canEdit={canEdit} canApprove={canApprove} onClose={() => setView(null)} onChanged={() => reload()} />}
    </div>
  );
}
function PoForm({ id, onClose, onSaved }: { id: string | null; onClose: () => void; onSaved: (pid: string) => void }) {
  const [f, setF] = useState<any>({ termsDays: 30, lines: [{ quantity: 1, unitPrice: 0, taxable: true }] });
  /* Build 59 (Changes v19): "We need the ability to edit … Purchase Orders." */
  const confirmAmend = useConfirm();
  useEffect(() => { if (id) api.procPo(id).then((r: any) => setF({ id, status: r.status, poNumber: r.poNumber, creditorId: r.creditor_id, requiredDate: r.requiredDate ? String(r.requiredDate).slice(0, 10) : '', termsDays: r.termsDays, deliveryTo: r.deliveryTo || '', deliveryInstructions: r.deliveryInstructions || '', notes: r.notes || '',
    lines: (r.lines || []).map((l: any) => ({ description: l.description, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice, accountId: l.accountId, costCentreId: l.costCentreId, accountString: l.accountString || '', taxable: l.taxable, tracking: l.tracking || {} })) }))
    .catch((e: any) => setErr(`This purchase order could not be read, so it cannot be edited. ${e?.message || String(e)}`.trim())); }, [id]);
  const [creditors, setCreditors] = useState<any[]>([]); const [accounts, setAccounts] = useState<any[]>([]); const [ccs, setCcs] = useState<any[]>([]);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  /* Two of these had no catch at all and the third was swallowed, on the form
     that raises a PURCHASE ORDER. No suppliers means nothing can be ordered and
     no accounts means a line is coded to nothing, and neither said so. */
  useEffect(() => {
    api.procCreditors().then(setCreditors).catch((e: any) => setErr(`The suppliers could not be loaded, so no purchase order can be raised. ${e?.message || String(e)}`.trim()));
    api.procAccounts().then(setAccounts).catch((e: any) => setErr(`The accounts could not be loaded, so no account can be coded on a line. ${e?.message || String(e)}`.trim()));
    api.procCostCentres().then(setCcs).catch((e: any) => setErr(`The cost centres could not be loaded, so none can be chosen. ${e?.message || String(e)}`.trim()));
  }, []);
  async function save() {
    if (id && f.status && f.status !== 'draft') {
      const ok = await confirmAmend.ask({ title: `Save the changes to purchase order ${f.poNumber || ''}?`.replace(' ?', '?'),
        consequence: 'Saving a change takes the approval off: the order goes back to draft and must be approved again before it is sent. If it was already sent, tell the supplier about the amendment.',
        confirmLabel: 'Save and return it to draft', cancelLabel: 'Keep editing' });
      if (ok === null) return;
    }
    setBusy(true); setErr(null); try { const r = await api.procSavePo(f); onSaved(r.id || id); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <Modal title={id ? `Edit purchase order ${f.poNumber || ''}` : 'New purchase order'} onClose={onClose} wide
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save draft'}</button></>}>
      {form.banner}
      {confirmAmend.node}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {id && f.status && f.status !== 'draft' && <div className="lg-procreq__amend">This order is {statusLabel(f.status).toLowerCase()}. Saving a change returns it to draft, to be approved again.</div>}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2"><label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced" htmlFor={form.id('creditorId')}>Supplier<RequiredMark /></label><select {...form.require('creditorId', 'Supplier', f.creditorId)} className="lg-input" value={f.creditorId || ''} onChange={(e) => setF((s: any) => ({ ...s, creditorId: e.target.value }))}><option value="">— choose supplier —</option>{creditors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <div className="lg-flex-1"><label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced">Required by</label><DateInput type="date" className="lg-input" value={f.requiredDate || ''} onChange={(e) => setF((s: any) => ({ ...s, requiredDate: e.target.value }))} /></div>
        <div className="lg-procurement-workspace__box-w110"><label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced">Terms (days)</label><input type="number" className="lg-input" value={f.termsDays} onChange={(e) => setF((s: any) => ({ ...s, termsDays: e.target.value }))} /></div>
      </div>
      <label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced">Deliver to</label>
      <input className="lg-input" value={f.deliveryTo || ''} onChange={(e) => setF((s: any) => ({ ...s, deliveryTo: e.target.value }))} placeholder="Delivery address / depot" />
      <label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced">Lines</label>
      <LineEditor lines={f.lines || []} accounts={accounts} costCentres={ccs} onChange={(l) => setF((s: any) => ({ ...s, lines: l }))} />
      {/* WP05.28: the officer raising the order declares any conflict of interest. */}
      <fieldset className="lg-mt-3 lg-procurement-workspace__fieldset-bordered-rounded">
        <legend className="lg-fs-md lg-fw-600">Conflict of interest</legend>
        <label className="lg-fs-md lg-block"><input type="checkbox" checked={f.coiDeclared === true} onChange={(e) => setF((s: any) => ({ ...s, coiDeclared: e.target.checked, coiHasConflict: e.target.checked ? s.coiHasConflict : undefined }))} /> I have considered whether I have a conflict of interest with this supplier</label>
        {f.coiDeclared && <label className="lg-fs-md lg-block lg-mt-1"><input type="checkbox" checked={f.coiHasConflict === true} onChange={(e) => setF((s: any) => ({ ...s, coiHasConflict: e.target.checked }))} /> I do have a conflict to declare</label>}
        {f.coiDeclared && f.coiHasConflict && <><label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced">What the conflict is</label><input className="lg-input" value={f.coiDetails || ''} onChange={(e) => setF((s: any) => ({ ...s, coiDetails: e.target.value }))} /></>}
      </fieldset>
    </Modal>
  );
}
function PoDetail({ id, canEdit, canApprove, onClose, onChanged }: { id: string; canEdit: boolean; canApprove: boolean; onClose: () => void; onChanged: () => void }) {
  const confirm = useConfirm();
  const [po, setPo] = useState<any>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  /* Was `msg` on a THREE AND A HALF second setTimeout, while the two registers
     behind it used four for the same kind of sentence and Settings used three.
     One duration for all of them now. */
  const { setFlash, flashRegion } = useFlash('lg-flash--mb10');
  const [receiving, setReceiving] = useState(false); const [matching, setMatching] = useState(false);
  const [editing, setEditing] = useState(false);
  /* Swallowed: a purchase order that could not be read said "Loading..." for
     good, and the re-read after an approval or a receipt was silent too, so a
     PO could go on showing the state it was in before the action. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.procPo(id).then((r) => { setPo(r); setLoadErr(null); }).catch((e: any) => setLoadErr(`This purchase order could not be read, so what is shown is not what is on file. ${e?.message || String(e)}`.trim()));
  useEffect(() => { load(); }, [id]);
  const refresh = (m?: string) => { load(); onChanged(); if (m) setFlash(m); };
  const [reasonFor, setReasonFor] = useState<string | null>(null);
  const act = async (action: string, body?: any) => {
    setBusy(true); setErr(null);
    try {
      const r: any = await api.procPoAction(id, action, body); setReasonFor(null); setFlash(null);
      if (action === 'send-for-approval') { refresh(`Sent for approval as ${r?.approval}${r?.approverPosition ? `, to ${r.approverPosition}${r.approver ? ` (${r.approver})` : ''}` : ''}.`); return; }
      refresh(r?.warning ? `Purchase order ${action}d. ${r.warning}` : `Purchase order ${action}d.`);
    }
    catch (e: any) {
      const text = e.message || String(e);
      if (action === 'approve' && !body?.reason && /with a reason|add one/i.test(text)) setReasonFor(text); else setErr(text);
    } finally { setBusy(false); }
  };
  if (!po) return <Modal title="Purchase order" onClose={onClose}>{loadErr ? <div className="lg-err" role="alert">{loadErr}</div> : <div className="lg-text-muted">Loading…</div>}</Modal>;
  const st = po.status;
  const canReceive = ['approved', 'sent', 'part_received', 'received'].includes(st);
  const canMatch = ['approved', 'sent', 'part_received', 'received', 'part_invoiced'].includes(st) && (po.lines || []).some((l: any) => Number(l.quantityReceived) - Number(l.quantityInvoiced) > 0.0001);
  return (
    <Modal title={`Purchase order ${po.poNumber}`} onClose={onClose} wide>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {reasonFor && <ApprovalReason why={reasonFor} onCancel={() => setReasonFor(null)} onGo={(reason) => act('approve', { reason })} />}
      {loadErr && <div className="lg-err" role="alert">{loadErr}</div>}
      {po.approvalReference && <div className="lg-fs-md lg-mb-2" role="status">{`In Approvals as ${po.approvalReference} (${po.approvalStatus})${po.approverPosition ? `, with ${po.approverPosition}${po.approverName ? ` (${po.approverName})` : ''}` : ''}. It goes up the Org Structure by purchase limit, and is escalated to the next level if it waits too long.`}</div>}
      <div className="lg-flex lg-gap-2 lg-items-center lg-mb-3 lg-wrap">
        <StatusChip status={st} label={statusLabel(st)} tone={toneFor(st)} />
        <span className="lg-fs-base lg-fw-600">{po.creditor}</span>
        <span className="lg-fs-md lg-text-muted">· Ordered {fmtDate(po.orderDate)}{po.requiredDate ? ` · due ${fmtDate(po.requiredDate)}` : ''}{po.reqNumber ? ` · from ${po.reqNumber}` : ''}</span>
        <span className="lg-ml-auto lg-fw-800 lg-text-brand">{fmtMoney(po.total)}</span>
      </div>

      {/* chain / actions */}
      <div className="lg-flex lg-gap-2 lg-wrap lg-mb-4">
        {canApprove && ['draft', 'pending_second'].includes(st) && <button className="lg-btn" disabled={busy} onClick={() => act('approve')}>{st === 'pending_second' ? 'Give 2nd approval' : 'Approve'}</button>}
        {/* Build 48: up the Org Structure to a position whose purchase limit covers the order. */}
        {canEdit && ['draft', 'pending_second'].includes(st) && !(po.approvalReference && ['pending', 'returned'].includes(po.approvalStatus)) && <button className="lg-btn--ghost" disabled={busy} onClick={() => act('send-for-approval')}>Send for approval</button>}
        {canEdit && ['draft', 'pending_second', 'approved', 'sent'].includes(st) && !(po.lines || []).some((l: any) => Number(l.quantityReceived) > 0 || Number(l.quantityInvoiced) > 0) && <button className="lg-btn--ghost" disabled={busy} onClick={() => setEditing(true)}>Edit</button>}
        {canEdit && st === 'approved' && <button className="lg-btn--ghost" disabled={busy} onClick={() => act('send')}>Mark sent to supplier</button>}
        {canEdit && canReceive && <button className="lg-btn--ghost" disabled={busy} onClick={() => setReceiving(true)}>Receive goods</button>}
        {canApprove && canMatch && <button className="lg-btn--ghost" disabled={busy} onClick={() => setMatching(true)}>Match invoice → bill</button>}
        {canEdit && !['draft', 'closed', 'cancelled'].includes(st) && <button className="lg-btn--ghost" disabled={busy} onClick={async () => {
          if (await confirm.ask({
            title: 'Close this purchase order?',
            consequence: 'Any commitment still held against the budget is released, so the money becomes available to spend elsewhere. Close it once everything ordered has been received and invoiced.',
            confirmLabel: 'Close the order',
          }) === null) return;
          act('close');
        }}>Close</button>}
        {canEdit && ['draft', 'pending_second', 'approved', 'sent'].includes(st) && <button className="lg-btn--ghost lg-text-danger" disabled={busy} onClick={async () => { const reason = await confirm.ask({ title: 'Cancel this purchase order?', consequence: 'The order stops being actionable, its commitment is released, and it stays on the register as cancelled. The supplier is not told by this \u2014 tell them yourself.', confirmLabel: 'Cancel the order', cancelLabel: 'Keep it', danger: true, reason: { label: 'Why is it being cancelled?', requiredMessage: 'A reason is required. A cancelled order with nothing beside it is the one an auditor asks about.' },
          }); if (reason === null) return; act('cancel', { reason });
        }}>Cancel</button>}
      </div>
      {st === 'pending_second' && <div className="lg-fs-md lg-mb-3 lg-procurement-workspace__box-bg-grey-50-2-bordered">This value needs a second, different approver. {po.firstApprovedBy ? `First approved by ${po.firstApprovedBy}.` : ''}</div>}

      {/* lines */}
      <table className="lg-w-full lg-collapse lg-fs-md">
        <thead><tr>{['Description', 'Account', 'Qty', 'Recd', 'Inv', 'Net', 'Committed'].map((h, i) => <th key={i} className={`lg-text-muted lg-fs-xs lg-uppercase lg-procurement-workspace__head-rule-bottom-padded ${(i < 2) ? 'lg-procurement-workspace__th-i5--v1a' : 'lg-procurement-workspace__th-i5--v1b'}`}>{h}</th>)}</tr></thead>
        <tbody>{(po.lines || []).map((l: any) => (
          <tr key={l.id}>
            <td className="lg-procurement-workspace__cell-rule-bottom-padded">{l.description}{l.plantNumber ? <span className="lg-text-muted"> · machine {l.plantNumber}</span> : ['approved', 'sent', 'part_received', 'received', 'part_invoiced', 'invoiced'].includes(st) && Number(l.quantity) === 1
              ? <> <button type="button" title="Start the plant record for the machine this line bought" className="lg-text-brand lg-pointer lg-p-0 lg-fs-sm lg-procurement-workspace__btn-bg-none-borderless"
                  onClick={async () => { setErr(null); try { const r: any = await api.plantFromPurchaseOrder(l.id, {}); refresh(`Machine ${r.plantNumber} started, commissioning, from this line. Add its registration and details in Plant and Fleet.`); } catch (e: any) { setErr(e.message || String(e)); } }}>start a machine</button></> : null}</td>
            <td className="lg-procurement-workspace__cell-rule-bottom-padded"><span className="lg-bud50__mono">{l.accountString || l.accountCode}</span> <span className="lg-text-muted">{l.accountName}</span></td>
            <td className="lg-text-right lg-tabular lg-procurement-workspace__cell-rule-bottom-padded">{Number(l.quantity)}{l.unit ? ` ${l.unit}` : ''}</td>
            <td className="lg-text-right lg-tabular lg-procurement-workspace__cell-rule-bottom-padded">{Number(l.quantityReceived)}</td>
            <td className="lg-text-right lg-tabular lg-procurement-workspace__cell-rule-bottom-padded">{Number(l.quantityInvoiced)}</td>
            <td className="lg-text-right lg-tabular lg-procurement-workspace__cell-rule-bottom-padded">{fmtMoney(l.lineTotal)}</td>
            <td className={`lg-text-right lg-tabular lg-procurement-workspace__cell-rule-bottom-padded ${(Number(l.committed)) ? 'lg-procurement-workspace__td-i6--v1a' : 'lg-procurement-workspace__td-i6--v1b'}`}>{Number(l.committed) ? fmtMoney(l.committed) : '—'}</td>
          </tr>
        ))}</tbody>
      </table>

      {/* receipts + invoices */}
      <div className="lg-flex lg-gap-5 lg-mt-4 lg-wrap">
        <div className="lg-procurement-workspace__div-i7">
          <div className="lg-fs-sm lg-fw-700 lg-text-muted lg-uppercase lg-mb-2">Goods receipts</div>
          {(po.receipts || []).length === 0 ? <div className="lg-text-muted lg-fs-md">None yet.</div> : (po.receipts || []).map((g: any) => (
            <div key={g.id} className="lg-fs-md lg-procurement-workspace__box-rule-bottom-padded"><b>{g.grnNumber}</b> · {fmtDate(g.receivedDate)} · {g.receivedBy || '—'}{g.docketRef ? ` · docket ${g.docketRef}` : ''}</div>
          ))}
        </div>
        <div className="lg-procurement-workspace__div-i7">
          <div className="lg-fs-sm lg-fw-700 lg-text-muted lg-uppercase lg-mb-2">Invoices (bills)</div>
          {(po.invoices || []).length === 0 ? <div className="lg-text-muted lg-fs-md">None yet.</div> : (po.invoices || []).map((iv: any) => (
            <div key={iv.id} className="lg-fs-md lg-flex lg-justify-between lg-procurement-workspace__box-rule-bottom-padded"><span><b>{iv.billNumber}</b> · {fmtDate(iv.invoiceDate)}</span><span>{fmtMoney(iv.total)}</span></div>
          ))}
        </div>
      </div>

      {/* THE PAPER. The order as sent, the supplier's acknowledgement, and the
          delivery dockets, which are filed against a goods receipt and appear
          here as parts of this order's file rather than as records of their own. */}
      <div className="lg-mt-5 lg-pt-4 lg-procurement-workspace__box-rule-top">
        <FileDocuments register="purchase_order" recordId={po.id} canEdit={canEdit} title="Documents on this order" />
      </div>
      <LinkedDocuments entityCode="purchase_order" recordId={po.id} canEdit={canEdit} />
      <PoDocumentsPanel po={po} canEdit={canEdit} onChanged={() => refresh()} />
      {editing && <PoForm id={po.id} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); refresh(st === 'draft' ? 'Purchase order saved.' : 'Purchase order amended and returned to draft, to be approved again.'); }} />}

      {receiving && <ReceiveModal po={po} onClose={() => setReceiving(false)} onDone={() => { setReceiving(false); refresh('Goods receipted.'); }} />}
      {matching && <MatchModal po={po} onClose={() => setMatching(false)} onDone={(bn) => { setMatching(false); refresh(`Invoice matched — bill ${bn} posted.`); }} />}
      {confirm.node}
    </Modal>
  );
}
function ReceiveModal({ po, onClose, onDone }: { po: any; onClose: () => void; onDone: () => void }) {
  const [qty, setQty] = useState<Record<string, string>>(() => {
    const o: Record<string, string> = {}; (po.lines || []).forEach((l: any) => { o[l.id] = String(Math.max(0, Number(l.quantity) - Number(l.quantityReceived))); }); return o;
  });
  const [docketRef, setDocket] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  async function go() {
    setBusy(true); setErr(null);
    try {
      const lines = (po.lines || []).map((l: any) => ({ poLineId: l.id, quantity: Number(qty[l.id] || 0) })).filter((x: any) => x.quantity > 0);
      await api.procPoAction(po.id, 'receive', { lines, docketRef });
      onDone();
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <Modal title={`Receive goods — ${po.poNumber}`} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={go}>{busy ? 'Recording…' : 'Record receipt'}</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced">Delivery docket ref</label>
      <input className="lg-input" value={docketRef} onChange={(e) => setDocket(e.target.value)} />
      <div className="lg-mt-2">
        {(po.lines || []).map((l: any) => {
          const outstanding = Number(l.quantity) - Number(l.quantityReceived);
          return (
            <div key={l.id} className="lg-flex lg-gap-3 lg-items-center lg-procurement-workspace__box-rule-bottom-padded-2">
              <div className="lg-flex-1 lg-fs-md">{l.description}<div className="lg-fs-xs lg-text-muted">ordered {Number(l.quantity)} · received {Number(l.quantityReceived)} · outstanding {outstanding}</div></div>
              {/* The line's description is the only thing saying which order
                  line this number belongs to, and it was in a <div> beside the
                  box rather than tied to it, so a goods receipt was a number
                  typed into an unidentified box. */}
              <input aria-label={`Quantity received, ${l.description}`} className="lg-fs-md lg-procurement-workspace__input-w80-bg-white" type="number" value={qty[l.id] ?? ''} onChange={(e) => setQty((s) => ({ ...s, [l.id]: e.target.value }))} />
            </div>
          );
        })}
      </div>
    </Modal>
  );
}
function MatchModal({ po, onClose, onDone }: { po: any; onClose: () => void; onDone: (billNo: string) => void }) {
  const matchable = (po.lines || []).filter((l: any) => Number(l.quantityReceived) - Number(l.quantityInvoiced) > 0.0001);
  const [qty, setQty] = useState<Record<string, string>>(() => { const o: Record<string, string> = {}; matchable.forEach((l: any) => { o[l.id] = String(Number(l.quantityReceived) - Number(l.quantityInvoiced)); }); return o; });
  const [price, setPrice] = useState<Record<string, string>>(() => { const o: Record<string, string> = {}; matchable.forEach((l: any) => { o[l.id] = String(Number(l.unitPrice)); }); return o; });
  const [supplierRef, setRef] = useState(''); const [invoiceDate, setDate] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [direct, setDirect] = useState<any[]>([]);
  async function go() {
    setBusy(true); setErr(null);
    try {
      const lines = matchable.map((l: any) => ({ poLineId: l.id, quantity: Number(qty[l.id] || 0), unitPrice: Number(price[l.id] || 0) })).filter((x: any) => x.quantity > 0);
      const r = await api.procPoAction(po.id, 'match', { lines, supplierRef, invoiceDate, directLines: direct.filter((d) => String(d.description || '').trim() && Number(d.amount) > 0).map((d) => ({ ...d, amount: Number(d.amount) })) });
      onDone(r.billNumber);
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  const total = matchable.reduce((s: number, l: any) => s + Number(qty[l.id] || 0) * Number(price[l.id] || 0) * (l.taxable !== false ? 1.1 : 1), 0);
  return (
    <Modal title={`Match invoice — ${po.poNumber}`} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={go}>{busy ? 'Posting…' : 'Match & post bill'}</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-fs-md lg-text-muted lg-mb-2">Only received-but-not-yet-invoiced quantities can be matched. The invoiced price can't exceed the PO price beyond the tolerance. Posting creates an AP bill and liquidates the commitment.</div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced">Supplier invoice ref</label><input className="lg-input" value={supplierRef} onChange={(e) => setRef(e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced">Invoice date</label><DateInput type="date" className="lg-input" value={invoiceDate} onChange={(e) => setDate(e.target.value)} /></div>
      </div>
      <div className="lg-mt-2">
        {matchable.map((l: any) => (
          <div key={l.id} className="lg-flex lg-gap-3 lg-items-center lg-procurement-workspace__box-rule-bottom-padded-2">
            <div className="lg-flex-1 lg-fs-md">{l.description}<div className="lg-fs-xs lg-text-muted">received {Number(l.quantityReceived)} · already invoiced {Number(l.quantityInvoiced)} · PO price {fmtMoney(l.unitPrice)}</div></div>
            <div><label className="lg-block lg-fs-xs lg-fw-600 lg-text-muted lg-mb-1">Qty</label><input className="lg-fs-md lg-procurement-workspace__input-w70-bg-white" type="number" value={qty[l.id] ?? ''} onChange={(e) => setQty((s) => ({ ...s, [l.id]: e.target.value }))} /></div>
            <div><label className="lg-block lg-fs-xs lg-fw-600 lg-text-muted lg-mb-1">Unit price</label><input className="lg-fs-md lg-procurement-workspace__input-w90-bg-white" type="number" value={price[l.id] ?? ''} onChange={(e) => setPrice((s) => ({ ...s, [l.id]: e.target.value }))} /></div>
          </div>
        ))}
      </div>
      <DirectLines lines={direct} onChange={setDirect} />
      <div className="lg-text-right lg-mt-3 lg-fs-base">Bill total (incl GST) <b className="lg-text-brand">{fmtMoney(total + direct.reduce((t: number, d: any) => t + (Number(d.amount) || 0) * 1.1, 0))}</b></div>
    </Modal>
  );
}

// ---- Budget availability ----------------------------------------------------
function BudgetAvailability() {
  const [d, setD] = useState<any>(null);
  /* Swallowed: a failed read left "Loading..." for good on the screen that says
     how much budget is left before a purchase order is approved. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.procBudget().then((r) => { setD(r); setErr(null); }).catch((e: any) => setErr(`The budget availability could not be read, so nothing below says what is left. ${e?.message || String(e)}`.trim())); }, []);
  if (err) return <div className="lg-err" role="alert">{err}</div>;
  if (!d) return <div className="lg-text-muted">Loading…</div>;
  if (!(d.accounts || []).length) return <div className="lg-text-muted">No expense budgets or commitments for the current year yet.</div>;
  return (
    <div className="lg-procurement-workspace__box-bg-white-bordered">
      <table className="lg-w-full lg-collapse lg-fs-base">
        <thead><tr>{['Account', 'Budget', 'Actual', 'Committed', 'Available', ''].map((h, i) => <th key={i} className={`lg-text-muted lg-fs-sm lg-uppercase lg-procurement-workspace__head-rule-bottom-padded-2 ${(i === 0 || i === 5) ? 'lg-procurement-workspace__th-i9--v1a' : 'lg-procurement-workspace__th-i9--v1b'}`}>{h}</th>)}</tr></thead>
        <tbody>{d.accounts.map((a: any) => {
          const used = a.budget ? Math.min(100, ((Number(a.actual) + Number(a.committed)) / Number(a.budget)) * 100) : 0;
          const over = Number(a.available) < 0;
          return (
            <tr key={a.code}>
              <td className="lg-procurement-workspace__cell-rule-bottom-padded-2">{a.code} {a.name}</td>
              <td className="lg-text-right lg-tabular lg-procurement-workspace__cell-rule-bottom-padded-2">{fmtMoney(a.budget)}</td>
              <td className="lg-text-right lg-tabular lg-procurement-workspace__cell-rule-bottom-padded-2">{fmtMoney(a.actual)}</td>
              <td className="lg-text-brand lg-text-right lg-tabular lg-procurement-workspace__cell-rule-bottom-padded-2">{fmtMoney(a.committed)}</td>
              <td className={`lg-fw-700 lg-text-right lg-tabular lg-procurement-workspace__cell-rule-bottom-padded-2 ${(over) ? 'lg-procurement-workspace__td-i10--v1a' : 'lg-procurement-workspace__td-i10--v1b'}`}>{fmtMoney(a.available)}</td>
              <td className="lg-procurement-workspace__cell-w160-rule-bottom">
                <div className="lg-flex lg-procurement-workspace__box-h8-bg-page">
                  <div className={`lg-procurement-workspace__box-h8 lg-procurement-workspace__div-i11 ${(over) ? 'lg-procurement-workspace__div-i11--v1a' : 'lg-procurement-workspace__div-i11--v1b'}`} style={cssVars({ '--lg-procurement-workspace-i11-width': cssPx(`${a.budget ? Math.min(100, (Number(a.actual) / Number(a.budget)) * 100) : 0}%`) })} />
                  <div className="lg-procurement-workspace__box-h8-bg-brand lg-procurement-workspace__div-i12" style={cssVars({ '--lg-procurement-workspace-i12-width': cssPx(`${a.budget ? Math.min(100 - (Number(a.actual) / Number(a.budget)) * 100, (Number(a.committed) / Number(a.budget)) * 100) : 0}%`) })} />
                </div>
                <div className="lg-fs-xs lg-text-muted lg-mt-1">{Math.round(used)}% used</div>
              </td>
            </tr>
          );
        })}</tbody>
      </table>
    </div>
  );
}

// ---- Settings ---------------------------------------------------------------
function Settings({ canApprove }: { canApprove: boolean }) {
  const [f, setF] = useState<any>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  // Was `msg` on its own three-second setTimeout. See useFlash in ui.ts.
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  /* Swallowed: a failed read left "Loading..." on screen for good. It never
     reached the form, so no default could be saved over the real thresholds,
     but it never said why either. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  useEffect(() => { api.procSettings().then((r) => { setF(r); setLoadErr(null); }).catch((e: any) => setLoadErr(`The procurement controls could not be read, so none are shown. ${e?.message || String(e)}`.trim())); }, []);
  if (loadErr) return <div className="lg-err" role="alert">{loadErr}</div>;
  if (!f) return <div className="lg-text-muted">Loading…</div>;
  const set = (k: string, v: any) => setF((s: any) => ({ ...s, [k]: v }));
  async function save() { setBusy(true); setErr(null); setFlash(null); try { const r = await api.procSaveSettings(f); setF(r); setFlash('Settings saved.'); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <div className="lg-p-5 lg-procurement-workspace__box-max-w620-bg-white">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-fw-700 lg-text-brand lg-fs-lg lg-mb-1">Procurement controls</div>
      <div className="lg-fs-md lg-text-muted lg-mb-4">The thresholds and tolerances that govern approvals and 3-way matching.</div>
      <fieldset disabled={!canApprove} className="lg-p-0 lg-m-0 lg-procurement-workspace__fieldset-borderless">
        <div className="lg-flex lg-gap-4">
          <div className="lg-flex-1"><label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced">Requisition required over ($)</label><input type="number" className="lg-input" value={f.requisitionRequiredOver} onChange={(e) => set('requisitionRequiredOver', e.target.value)} /><div className="lg-fs-xs lg-text-muted lg-mt-1">A PO above this must come from an approved requisition.</div></div>
          <div className="lg-flex-1"><label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced">Second approval over ($)</label><input type="number" className="lg-input" value={f.dualApprovalOver} onChange={(e) => set('dualApprovalOver', e.target.value)} /><div className="lg-fs-xs lg-text-muted lg-mt-1">A PO above this needs a second, different approver.</div></div>
        </div>
        <div className="lg-flex lg-gap-4">
          <div className="lg-flex-1"><label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced">Invoice match tolerance (%)</label><input type="number" className="lg-input" value={f.matchTolerancePercent} onChange={(e) => set('matchTolerancePercent', e.target.value)} /><div className="lg-fs-xs lg-text-muted lg-mt-1">How far an invoice price may exceed the PO price.</div></div>
          <div className="lg-flex-1"><label className="lg-block lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced">Default supplier terms (days)</label><input type="number" className="lg-input" value={f.defaultTermsDays} onChange={(e) => set('defaultTermsDays', e.target.value)} /></div>
        </div>
        <label className="lg-flex lg-gap-2 lg-items-center lg-mt-3 lg-fs-md lg-fw-600 lg-procurement-workspace__label-blue-750-spaced lg-procurement-workspace__label-i13"><input type="checkbox" checked={!!f.blockOverBudget} onChange={(e) => set('blockOverBudget', e.target.checked)} /> Block approving a purchase order that would exceed the available budget</label>
        {/* Build 46 (demo C1 to C5, Changes v11): requisitions through Approvals, straight-through orders, the order's layout and email. */}
        <label className="lg-flex lg-gap-2 lg-items-center lg-mt-3 lg-fs-md lg-fw-600"><input type="checkbox" checked={f.poApproval !== false} onChange={(e) => set('poApproval', e.target.checked)} /> A purchase order can be sent for approval: up the Org Structure from the person who raised it to a position whose purchase limit covers it, escalated to the next level when it waits too long</label>
        <label className="lg-flex lg-gap-2 lg-items-center lg-mt-3 lg-fs-md lg-fw-600"><input type="checkbox" checked={!!f.requisitionApproval} onChange={(e) => set('requisitionApproval', e.target.checked)} /> A submitted requisition goes to Approvals: up the Org Structure to a position whose purchase limit covers it (or the approver the requisitioner nominates, where Approval Paths allows it), with a warning when it is over the cost centre's budget</label>
        <label className="lg-flex lg-gap-2 lg-items-center lg-mt-2 lg-fs-md lg-fw-600"><input type="checkbox" checked={!!f.autoPoOnApproval} onChange={(e) => set('autoPoOnApproval', e.target.checked)} /> When a requisition is approved, raise its purchase order already approved (otherwise a buyer raises the order as a second step)</label>
        <div className="lg-flex lg-gap-4 lg-mt-3">
          <div className="lg-flex-1"><label className="lg-block lg-fs-md lg-fw-600" htmlFor="b46-poemail">Emailing an approved order to the supplier</label>
            <select id="b46-poemail" className="lg-input" value={f.poEmailMode || 'manual'} onChange={(e) => set('poEmailMode', e.target.value)}><option value="auto">Sent when it is approved</option><option value="manual">Sent by hand from the order</option><option value="hold">Held until the requisitioner releases it</option></select></div>
          <div className="lg-flex-1"><label className="lg-block lg-fs-md lg-fw-600" htmlFor="b46-polayout">Printed order layout</label>
            <select id="b46-polayout" className="lg-input" value={f.poLayout || 'portrait'} onChange={(e) => set('poLayout', e.target.value)}><option value="portrait">Portrait</option><option value="landscape">Landscape</option></select></div>
        </div>
        <label className="lg-block lg-fs-md lg-fw-600 lg-mt-3" htmlFor="b46-poterms">Terms and conditions printed on the order</label>
        <textarea id="b46-poterms" className="lg-input" rows={4} value={f.poTerms || ''} onChange={(e) => set('poTerms', e.target.value)} />
        <label className="lg-flex lg-gap-2 lg-items-center lg-mt-3 lg-fs-md lg-fw-600"><input type="checkbox" checked={!!f.receiptSignaturesRequired} onChange={(e) => set('receiptSignaturesRequired', e.target.checked)} /> Hold a bill against an order until somebody has signed for the goods or service</label>
        {canApprove ? <div className="lg-mt-4"><button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save settings'}</button></div>
          : <div className="lg-mt-4 lg-fs-md lg-text-muted">You need approval rights to change these settings.</div>}
      </fieldset>
    </div>
  );
}

// ---- Modal shell + styles ---------------------------------------------------
/**
 * The module-local modal. Dialog semantics, initial focus, a focus trap, Escape
 * to close and focus restoration all come from `useDialog` — this used to be a
 * bare overlay div with a "×" you could only reach with a mouse.
 */
/* Build 38 (Changes for Claude version 8): one form position across the product. This module's
   forms opened as a centred box; they now open as every other form does, through the shared
   Drawer: a new record as a page where Create Customer opens, an existing one beside the screen. */
function Modal({ title, onClose, children, footer, wide, guided }: { title: string; onClose: () => void; children: any; footer?: any; wide?: boolean; guided?: boolean }) {
  return <Drawer title={title} width={wide ? 900 : 620} onClose={onClose} footer={footer} guided={guided}>{children}</Drawer>;
}

// ---- Tenders & quotes (LG Act s55) ------------------------------------------
const METHOD_LABEL: Record<string, string> = { quote: 'Quotation', selective_tender: 'Selective tender', open_tender: 'Open tender', expression_of_interest: 'Expression of interest' };
const TSTATUS: Record<string, string> = { draft: 'var(--lg-grey-550)', invited: 'var(--lg-cyan-650)', evaluating: 'var(--lg-amber-750-3)', awarded: 'var(--lg-success)', declined: 'var(--lg-danger-text)', cancelled: 'var(--lg-grey-550)' };
function Tenders({ canEdit, canApprove }: { canEdit: boolean; canApprove: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [creditors, setCreditors] = useState<any[]>([]);
  const [settings, setSettings] = useState<any>({});
  const [edit, setEdit] = useState<any | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  /* The tender list had no catch at all, and the two side-loads swallowed:
     an empty register reads as a council with no tenders on foot, and an empty
     supplier list as a council with no suppliers to award one to. */
  const load = () => { api.procTenders().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(`The tenders could not be loaded, so none are listed. ${e?.message || String(e)}`.trim()); }); loadCount(); };
  /* The register returns the 500 most recent tenders and the grid filters THOSE in
     the browser. This screen is the evidence that the council followed s55, and it
     is also where the non-compliant awards are flagged, so the cap was hiding the
     two numbers an internal auditor comes here for: how many procurements there
     were, and how many of them breached the threshold. A breach rate computed over
     the most recent 500 of 1,800 is not a rate of anything, and it errs small,
     which reads as a better council. Both come back counted over the whole set. */
  const [count, setCount] = useState<CountState<{ totalAwarded: number; nonCompliant: number }>>(null);
  const loadCount = () => api.procTendersCount().then(setCount).catch(() => setCount(countUnavailable()));
  useEffect(() => {
    load();
    api.procCreditors().then(setCreditors).catch((e: any) => setErr(`The suppliers could not be loaded, so no response can be recorded. ${e?.message || String(e)}`.trim()));
    api.procSettings().then(setSettings).catch((e: any) => setErr(`The procurement controls could not be read, so the s55 tender threshold is not being applied on this screen. ${e?.message || String(e)}`.trim()));
  }, []);
  async function save() { setErr(null); try { await api.procSaveTender({ ...edit, estimatedValue: Number(edit.estimatedValue || 0) }); setEdit(null); load(); } catch (e: any) { setErr(e.message || String(e)); } }
  const read = countRead(count);
  const cols: GridCol[] = [
    { key: 'tenderNumber', label: 'Reference', width: 80 },
    { key: 'title', label: 'Title' },
    { key: 'method', label: 'Method', render: (r) => METHOD_LABEL[r.method] || r.method },
    { key: 'estimatedValue', label: 'Est. value', align: 'right', render: (r) => fmtMoney(r.estimatedValue), value: (r) => Number(r.estimatedValue) },
    { key: 's55', label: 's55', render: (r) => r.s55Required ? (r.compliant ? <span className="lg-text-success lg-fw-700">tender ✓</span> : <span className="lg-text-danger lg-fw-700">non-compliant</span>) : <span className="lg-text-muted">—</span> },
    { key: 'status', label: 'Status', render: (r) => <span className="lg-fw-600 lg-capitalize lg-procurement-workspace__span-i16" style={cssVars({ '--lg-procurement-workspace-i16-color': cssPx(TSTATUS[r.status] || 'var(--lg-grey-800)') })}>{r.status}</span> },
    { key: 'awardedTo', label: 'Awarded to', render: (r) => r.awardedTo || '—' },
  ];
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-fs-md lg-text-muted lg-mb-3">Quotations and tenders. Under LG Act s55 a formal open or selective tender is required at or above {fmtMoney(settings.tenderThreshold || 250000)}; awarding by quotes above that is flagged non-compliant.</div>
      {isCapped(count, rows.length) && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-procurement-workspace__box-blue-750">
          {/* All three ride on the count. A non-compliance count that reads as
              nil because a second request failed is the reading a council would
              most like to be true, so it says it could not be read instead. */}
          <span>Tenders and quotes: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
          <span>Value awarded: <b>{read ? fmtMoney(read.totalAwarded) : COUNT_UNREAD}</b></span>
          <span>Flagged non-compliant: <b className={`${(read && read.nonCompliant > 0) ? 'lg-procurement-workspace__b-i17--v1a' : ''}`}>{read ? read.nonCompliant.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
        </div>
      )}
      <CappedRegisterNotice shown={rows.length} count={count} noun="tenders"
        advice={<>{read ? 'The three figures above are for every tender and quote on the register, so the non-compliance count is the real one. ' : 'The non-compliance count above could not be read, so do not treat this page as evidence that nothing is flagged. '}These rows are the most recent, so to reach an older procurement open the contract it produced from the <b>Contracts</b> register, which links back to its tender.</>} />
      <DataGrid gridId="proc-tenders" rows={rows} error={err} onRowClick={(r) => setOpenId(r.id)} columns={cols}
        onCreate={canEdit ? () => setEdit({ method: 'quote' }) : undefined} createLabel="New tender / quote"
        actions={[{ label: 'Open', onClick: (r) => setOpenId(r.id) }]} empty={emptyState('No tenders or quotes yet.', 'A tender or quote is how the council tests the market before it commits. Start one here; the award becomes a contract on the register.')} />
      {edit && (
        <Modal title="New tender / quote" onClose={() => setEdit(null)} footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button><button {...form.saveButton(save)} className="lg-btn">Create</button></>}>
          {form.banner}
          <label className="lg-block lg-fs-xs lg-fw-600 lg-text-muted lg-mb-1" htmlFor={form.id('title')}>Title<RequiredMark /></label><input {...form.require('title', 'Title', edit.title)} className="lg-fs-md lg-w-full lg-procurement-workspace__input-bg-white-bordered" value={edit.title || ''} onChange={(e) => setEdit((s: any) => ({ ...s, title: e.target.value }))} />
          <div className="lg-flex lg-gap-3 lg-mt-2">
            <div className="lg-flex-1"><label className="lg-block lg-fs-xs lg-fw-600 lg-text-muted lg-mb-1">Method</label><select className="lg-fs-md lg-w-full lg-procurement-workspace__input-bg-white-bordered" value={edit.method} onChange={(e) => setEdit((s: any) => ({ ...s, method: e.target.value }))}>{Object.entries(METHOD_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
            <div className="lg-procurement-workspace__box-w140"><label className="lg-block lg-fs-xs lg-fw-600 lg-text-muted lg-mb-1">Estimated value</label><input type="number" className="lg-fs-md lg-w-full lg-procurement-workspace__input-bg-white-bordered" value={edit.estimatedValue ?? ''} onChange={(e) => setEdit((s: any) => ({ ...s, estimatedValue: e.target.value }))} /></div>
            <div className="lg-procurement-workspace__box-w140"><label className="lg-block lg-fs-xs lg-fw-600 lg-text-muted lg-mb-1">Close date</label><DateInput type="date" className="lg-procurement-workspace__dateinput-i4" wrapClassName="lg-date-input--fill lg-procurement-workspace__dateinput-wrap-i4" value={edit.closeDate || ''} onChange={(e) => setEdit((s: any) => ({ ...s, closeDate: e.target.value }))} /></div>
          </div>
          <div className="lg-mt-2"><label className="lg-block lg-fs-xs lg-fw-600 lg-text-muted lg-mb-1">Category</label><input className="lg-fs-md lg-w-full lg-procurement-workspace__input-bg-white-bordered" value={edit.category || ''} onChange={(e) => setEdit((s: any) => ({ ...s, category: e.target.value }))} /></div>
          {Number(edit.estimatedValue) >= Number(settings.tenderThreshold || 250000) && edit.method === 'quote' && <div className="lg-mt-2 lg-text-danger lg-fs-md lg-procurement-workspace__box-bg-danger-wash-rounded">This value is at/above the s55 tender threshold — a formal open or selective tender is required.</div>}
        </Modal>
      )}
      {openId && <TenderDetail id={openId} creditors={creditors} canApprove={canApprove} settings={settings} onClose={() => setOpenId(null)} onChanged={load} />}
    </div>
  );
}
function TenderDetail({ id, creditors, canApprove, settings, onClose, onChanged }: { id: string; creditors: any[]; canApprove: boolean; settings: any; onClose: () => void; onChanged: () => void }) {
  const [t, setT] = useState<any>(null);
  const [resp, setResp] = useState<any>({});
  const [award, setAward] = useState<any>({});
  /* Was an `alert` announcing the contract number — a browser box outside the
     page for the one piece of good news on this screen — and then a banner that
     nothing ever cleared. It is the shared flash: one duration, one live region,
     gone when the screen goes. */
  const { setFlash: setAwardFlash, flashRegion: awardRegion } = useFlash('lg-mb-3');
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const load = () => api.procTender(id).then(setT);
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [id]);
  async function addResp() { setErr(null); try { await api.procAddResponse(id, { creditorId: resp.creditorId || null, supplierName: resp.supplierName || (creditors.find((c) => c.id === resp.creditorId)?.name), amount: Number(resp.amount || 0) }); setResp({}); load(); onChanged(); } catch (e: any) { setErr(e.message || String(e)); } }
  async function doAward(responseId?: string, override = false) { setErr(null); try { const r = await api.procAwardTender(id, { responseId, amount: responseId ? undefined : Number(award.amount || 0), startDate: award.startDate, endDate: award.endDate, override, overrideReason: award.overrideReason }); load(); onChanged(); if (r.contractNumber) setAwardFlash(`Contract ${r.contractNumber} created from the award.`); } catch (e: any) { setErr(e.message || String(e)); } }
  if (!t) return <Modal title="Tender" onClose={onClose}><div className="lg-text-muted">Loading…</div></Modal>;
  const awarded = t.status === 'awarded';
  return (
    <Modal title={`${t.tenderNumber} — ${t.title}`} onClose={onClose} wide>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {awardRegion}
      {form.banner}
      <div className="lg-flex lg-gap-5 lg-wrap lg-mb-3 lg-fs-md">
        <div><span className="lg-block lg-fs-xs lg-fw-600 lg-text-muted lg-mb-1">Method</span>{METHOD_LABEL[t.method] || t.method}</div>
        <div><span className="lg-block lg-fs-xs lg-fw-600 lg-text-muted lg-mb-1">Estimated</span>{fmtMoney(t.estimatedValue)}</div>
        <div><span className="lg-block lg-fs-xs lg-fw-600 lg-text-muted lg-mb-1">s55</span>{t.s55Required ? (t.compliant ? <span className="lg-text-success">tender required ✓</span> : <span className="lg-text-danger">non-compliant</span>) : 'not required'}</div>
        <div><span className="lg-block lg-fs-xs lg-fw-600 lg-text-muted lg-mb-1">Status</span><span className="lg-capitalize">{t.status}</span></div>
      </div>
      <div className="lg-group-head">Responses received</div>
      <table className="lg-w-full lg-collapse lg-fs-md">
        <thead><tr><th className="lg-procurement-workspace__cell-rule-bottom-padded">Supplier</th><th className="lg-text-right lg-tabular lg-procurement-workspace__cell-rule-bottom-padded">Amount</th><th className="lg-procurement-workspace__cell-rule-bottom-padded"></th></tr></thead>
        <tbody>
          {(t.responses || []).map((r: any) => (
            <tr key={r.id}><td className="lg-procurement-workspace__cell-rule-bottom-padded">{r.supplierName}{r.isRecommended && <span className="lg-text-success lg-fw-700"> ★ awarded</span>}</td><td className="lg-text-right lg-tabular lg-procurement-workspace__cell-rule-bottom-padded">{fmtMoney(r.amount)}</td>
              <td className="lg-text-right lg-procurement-workspace__cell-rule-bottom-padded">{!awarded && canApprove && <button className="lg-btn--ghost lg-fs-sm lg-procurement-workspace__btn-padded" onClick={() => doAward(r.id)}>Award</button>}{/* Uncaught: a refused removal skipped the reload, so a tender response
    still on the file sat there as though the ✕ had not registered. */}
{!awarded && <button className="lg-pointer lg-fs-md lg-procurement-workspace__btn-w30-h30" aria-label={`Remove the response from ${r.supplierName}`} onClick={async () => { try { await api.procRemoveResponse(r.id); setErr(null); load(); } catch (e: any) { setErr(`${r.supplierName}'s response was not removed. ${e?.message || String(e)}`.trim()); } }}>✕</button>}</td></tr>
          ))}
          {!(t.responses || []).length && <tr><td colSpan={3} className="lg-text-muted lg-procurement-workspace__cell-rule-bottom-padded">No responses recorded.</td></tr>}
        </tbody>
      </table>
      {!awarded && (
        <div className="lg-flex lg-gap-2 lg-mt-3 lg-wrap lg-items-end lg-p-3 lg-procurement-workspace__box-bg-brand-wash-rounded">
          <div className="lg-procurement-workspace__div-i18"><label className="lg-block lg-fs-xs lg-fw-600 lg-text-muted lg-mb-1" htmlFor={form.id('creditorId')}>Supplier<RequiredMark /></label><select {...form.require('creditorId', 'Supplier', resp.creditorId)} className="lg-fs-md lg-w-full lg-procurement-workspace__input-bg-white-bordered" value={resp.creditorId || ''} onChange={(e) => setResp((s: any) => ({ ...s, creditorId: e.target.value }))}><option value="">— choose —</option>{creditors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
          <div className="lg-procurement-workspace__box-w130"><label className="lg-block lg-fs-xs lg-fw-600 lg-text-muted lg-mb-1" htmlFor={form.id('amount')}>Amount<RequiredMark /></label><input {...form.require('amount', 'Amount', Number(resp.amount) > 0 ? resp.amount : '')} type="number" className="lg-fs-md lg-w-full lg-procurement-workspace__input-bg-white-bordered" value={resp.amount ?? ''} onChange={(e) => setResp((s: any) => ({ ...s, amount: e.target.value }))} /></div>
          <button {...form.saveButton(addResp)} className="lg-btn">Add response</button>
          {form.whyDisabled}
        </div>
      )}
      {awarded && <div className="lg-mt-3 lg-procurement-workspace__box-bg-success-wash-rounded">Awarded to <b>{t.awardedTo}</b> for {fmtMoney(t.awardedValue)} — contract created in the register{t.compliant ? '' : ' (recorded as an s55 override)'}.</div>}

      {/* THE TENDER FILE. The request for tender, the addenda, the evaluation
          plan and the scoring, the recommendation — and each tenderer's own
          submission, which is filed against its response and shows up here as a
          part of this tender's file.
          A SUBMISSION IS ANOTHER COMPANY'S PRICING. This panel is behind
          procurement.view, the same permission as the responses table above it,
          and db/seed/0135 says why unsuccessful submissions want a document type
          of their own: the authority keeps a losing bid for two years and the
          tender itself for seven. */}
      <div className="lg-mt-5 lg-pt-4 lg-procurement-workspace__box-rule-top">
        <FileDocuments register="procurement_tender" recordId={id} title="Documents on this tender" />
      </div>
    </Modal>
  );
}

// ---- Contracts register (GIPA s.27E) ----------------------------------------
const CSTATUS: Record<string, string> = { active: 'var(--lg-success)', expired: 'var(--lg-amber-750-3)', completed: 'var(--lg-cyan-650)', terminated: 'var(--lg-danger-text)' };
function Contracts({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [pubOnly, setPubOnly] = useState(false);
  const [creditors, setCreditors] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  /** The contract whose documents are open. */
  const [files, setFiles] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  /* Same shape as the tenders above: no catch on the register, and the
     suppliers swallowed. The contract register is a public-facing list under
     s.217, so an empty one from a failed read is not a harmless blank. */
  const load = () => { api.procContracts({ publishable: pubOnly }).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(`The contracts could not be loaded, so none are listed. ${e?.message || String(e)}`.trim()); }); loadCount(); };
  /* The register returns the 500 most recently awarded contracts and the grid
     filters THOSE in the browser. With the GIPA tick on, this screen IS the
     council's s.27E disclosure, so the cap meant publishing the most recent 500
     qualifying contracts as though they were the register, with older ones missing
     and nothing on the page admitting it. That is not an officer failing to find a
     row; it is the council publishing an incomplete statutory register.
     The value comes back summed over the whole filtered set, because total value
     of contracts on foot is a figure that goes to the audit committee. */
  const [count, setCount] = useState<CountState<{ totalValue: number }>>(null);
  const loadCount = () => api.procContractsCount({ publishable: pubOnly }).then(setCount).catch(() => setCount(countUnavailable()));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [pubOnly]);
  useEffect(() => { api.procCreditors().then(setCreditors).catch((e: any) => setErr(`The suppliers could not be loaded, so none can be chosen on a contract. ${e?.message || String(e)}`.trim())); }, []);
  async function save() { setErr(null); try { await api.procSaveContract({ ...edit, value: Number(edit.value || 0) }); setEdit(null); load(); } catch (e: any) { setErr(e.message || String(e)); } }
  const read = countRead(count);
  const cols: GridCol[] = [
    { key: 'contractNumber', label: 'Reference', width: 80 },
    { key: 'title', label: 'Title' },
    { key: 'contractorName', label: 'Contractor', render: (r) => r.contractorName || '—' },
    { key: 'value', label: 'Value', align: 'right', render: (r) => fmtMoney(r.value), value: (r) => Number(r.value) },
    { key: 'startDate', label: 'Start', render: (r) => fmtDate(r.startDate) },
    { key: 'endDate', label: 'End', render: (r) => fmtDate(r.endDate) },
    { key: 'status', label: 'Status', render: (r) => <span className="lg-fw-600 lg-capitalize lg-procurement-workspace__span-i19" style={cssVars({ '--lg-procurement-workspace-i19-color': cssPx(CSTATUS[r.status] || 'var(--lg-grey-800)') })}>{r.status}</span> },
    { key: 'gipaPublishable', label: 'GIPA', render: (r) => r.gipaPublishable ? <span className="lg-fw-700 lg-procurement-workspace__text-cyan-650" title="Published on the GIPA contracts register">publish</span> : '—' },
  ];
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-justify-between lg-items-center lg-mb-3 lg-wrap lg-gap-2">
        <div className="lg-fs-md lg-text-muted">The contracts register. Contracts ≥ the GIPA threshold are flagged for publication under GIPA s.27E.</div>
        <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center"><input type="checkbox" checked={pubOnly} onChange={(e) => setPubOnly(e.target.checked)} /> GIPA-publishable only</label>
      </div>
      {isCapped(count, rows.length) && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-procurement-workspace__box-blue-750">
          {/* Both ride on the count. Total value of contracts on foot goes to the
              audit committee, so it says it could not be read rather than
              disappearing and leaving the page looking like the register. */}
          <span>{pubOnly ? 'GIPA-publishable contracts' : 'Contracts on the register'}: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
          <span>Total value: <b>{read ? fmtMoney(read.totalValue) : COUNT_UNREAD}</b></span>
        </div>
      )}
      <CappedRegisterNotice shown={rows.length} count={count} noun="contracts"
        advice={<>{read ? 'The two figures above are for every contract matching the tick above, so the count and the total value are right even though the list is not complete. ' : ''}The <b>GIPA-publishable only</b> tick narrows the whole register in the database rather than this page, so use it rather than the column filters. Beyond that, an older contract cannot be reached from this screen yet{pubOnly ? ', so do not publish this list as the complete s.27E register' : ''}.</>} />
      <DataGrid gridId="proc-contracts" rows={rows} error={err} columns={cols}
        onCreate={canEdit ? () => setEdit({ status: 'active' }) : undefined} createLabel="Add contract"
        /* The contract register held a title and a value and no contract. The
           signed agreement, the variations, the insurance certificates and the
           performance reports are the register's whole substance, and this is
           where they go until the register grows a detail screen of its own. */
        actions={[{ label: 'Documents', onClick: (r: any) => setFiles(r) }]}
        empty={emptyState('No contracts on the register.', 'A contract records what the council agreed, with whom, for how long and for how much, which is what the contracts register in the annual report is built from. Add one here or award a tender.')} />
      {files && <RecordFilesDialog register="procurement_contract" recordId={files.id} canEdit={canEdit}
        title={`Documents on ${files.contractNumber || 'this contract'}`}
        panelTitle={files.title || null} onClose={() => setFiles(null)} />}
      {edit && (
        <Modal title="Add contract" onClose={() => setEdit(null)} footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button><button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
          {form.banner}
          <label className="lg-block lg-fs-xs lg-fw-600 lg-text-muted lg-mb-1" htmlFor={form.id('title')}>Title<RequiredMark /></label><input {...form.require('title', 'Title', edit.title)} className="lg-fs-md lg-w-full lg-procurement-workspace__input-bg-white-bordered" value={edit.title || ''} onChange={(e) => setEdit((s: any) => ({ ...s, title: e.target.value }))} />
          <div className="lg-flex lg-gap-3 lg-mt-2">
            <div className="lg-flex-1"><label className="lg-block lg-fs-xs lg-fw-600 lg-text-muted lg-mb-1">Contractor</label><select className="lg-fs-md lg-w-full lg-procurement-workspace__input-bg-white-bordered" value={edit.contractorCreditorId || ''} onChange={(e) => setEdit((s: any) => ({ ...s, contractorCreditorId: e.target.value }))}><option value="">— choose —</option>{creditors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
            <div className="lg-procurement-workspace__box-w140"><label className="lg-block lg-fs-xs lg-fw-600 lg-text-muted lg-mb-1">Value</label><input type="number" className="lg-fs-md lg-w-full lg-procurement-workspace__input-bg-white-bordered" value={edit.value ?? ''} onChange={(e) => setEdit((s: any) => ({ ...s, value: e.target.value }))} /></div>
          </div>
          <div className="lg-flex lg-gap-3 lg-mt-2">
            <div className="lg-flex-1"><label className="lg-block lg-fs-xs lg-fw-600 lg-text-muted lg-mb-1">Start</label><DateInput type="date" className="lg-procurement-workspace__dateinput-i4" wrapClassName="lg-date-input--fill lg-procurement-workspace__dateinput-wrap-i8" value={edit.startDate || ''} onChange={(e) => setEdit((s: any) => ({ ...s, startDate: e.target.value }))} /></div>
            <div className="lg-flex-1"><label className="lg-block lg-fs-xs lg-fw-600 lg-text-muted lg-mb-1">End</label><DateInput type="date" className="lg-procurement-workspace__dateinput-i4" wrapClassName="lg-date-input--fill lg-procurement-workspace__dateinput-wrap-i20" value={edit.endDate || ''} onChange={(e) => setEdit((s: any) => ({ ...s, endDate: e.target.value }))} /></div>
            <div className="lg-procurement-workspace__box-w130"><label className="lg-block lg-fs-xs lg-fw-600 lg-text-muted lg-mb-1">Status</label><select className="lg-fs-md lg-w-full lg-procurement-workspace__input-bg-white-bordered" value={edit.status} onChange={(e) => setEdit((s: any) => ({ ...s, status: e.target.value }))}>{Object.keys(CSTATUS).map((k) => <option key={k} value={k}>{k}</option>)}</select></div>
          </div>
        </Modal>
      )}
    </div>
  );
}

// Home landing reuses this module dashboard as a tab.
export { Dashboard as ProcurementDashboard };


/** Asks for the reason an approval outside the ordinary route needs. */
function ApprovalReason({ why, onCancel, onGo }: { why: string; onCancel: () => void; onGo: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  const [miss, setMiss] = useState(false);
  return (
    <div className="lg-p-3 lg-procurement-workspace__box-bg-amber-50-4-bordered">
      <div className="lg-fs-md lg-mb-2">{why}</div>
      <label className="lg-fs-md lg-fw-600 lg-block">The reason, recorded with the approval
        <textarea aria-required="true" className="lg-input lg-w-full lg-mt-1 lg-procurement-workspace__textarea-min-h60" value={reason} onChange={(e) => { setReason(e.target.value); setMiss(false); }} />
      </label>
      {miss && <div className="lg-err lg-mt-2" role="alert">Add the reason first.</div>}
      <div className="lg-flex lg-gap-2 lg-justify-end lg-mt-2">
        <button className="lg-btn--ghost" onClick={onCancel}>Cancel</button>
        <button className="lg-btn" onClick={() => { if (!reason.trim()) { setMiss(true); return; } onGo(reason.trim()); }}>Approve with this reason</button>
      </div>
    </div>
  );
}
