import { TrackingFields } from './GlSetup';
import { useEffect, useId, useState } from 'react';
import { AccountCode4, splitAccount } from './AccountCode4';
import { Drawer } from './Drawer';
import { MyCardPanel, CardApprovalsPanel, CardStatementsPanel, CardReportsPanel } from './PcardPanels';
import { CaptureQueuePanel } from './Build46';
import { BillApprovalsPanel, CapturePanel, SupplierControlsPanel, RunFilesPanel, ApReportsPanel, ApSettingsPanel, CreditBillPanel } from './ApExtras';
import { RegisterLink } from './PropertyHubScreens';
import { api } from './api';
import { useDialog, useDialogForm, RequiredMark } from './Dialog';
import { fmtDate, fmtMoney, useFlash, ReconBadge } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { Panel } from './RatesFunctions';
import { DataGrid, emptyState } from './DataGrid';
import { KpiTiles, DashCard } from './DashKit';
import { CappedRegisterNotice, countRead, countUnavailable, isCapped, COUNT_UNREAD, type CountState } from './CappedRegisterNotice';
import { RecordFilesDialog } from './RecordFilesDialog';
import { DateInput } from './DateInput';
import { BankVerificationCard } from './VendorIntegrations';
import './styles/screens/batch2.css';

export const AP_TABS = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'creditors', label: 'Creditors' },
  { key: 'bills', label: 'Bills' },
  { key: 'payments', label: 'Payments' },
  { key: 'paymentrun', label: 'Payment Run' },
  { key: 'aged', label: 'Aged Creditors' },
  { key: 'approvals', label: 'Bills Awaiting Approval' },
  { key: 'capture', label: 'Capture and Import' },
  { key: 'capturequeue', label: 'Invoice Capture Queue' },
  { key: 'suppliers', label: 'Supplier Controls' },
  { key: 'runfiles', label: 'Payment Run Files' },
  { key: 'apreports', label: 'Creditor Reports' },
  { key: 'apsettings', label: 'Payables Settings' },
  { key: 'mycard', label: 'My Purchasing Card' },
  { key: 'cardapprovals', label: 'Card Approvals' },
  { key: 'cardstatements', label: 'Card Statements and Cards' },
  { key: 'cardreports', label: 'Card Reports' },
];
/** Accounts Payable — renders the function selected from the left-hand menu. */
export function ApWorkspace({ tab = 'dashboard', canEdit = true }: { tab?: string; canEdit?: boolean }) {
  const [t, setT] = useState(tab);
  const label = AP_TABS.find((x) => x.key === t)?.label || 'Accounts Payable';
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Financials', `Accounts Payable · ${label}`)} />
      <div className="lg-p-5">
        {t === 'dashboard' && <Dashboard go={setT} />}
        {t === 'creditors' && <Creditors canEdit={canEdit} />}
        {t === 'bills' && <Bills canEdit={canEdit} />}
        {t === 'payments' && <Payments canEdit={canEdit} />}
        {t === 'paymentrun' && <PaymentRun canEdit={canEdit} />}
        {t === 'aged' && <Aged />}
        {t === 'approvals' && <BillApprovalsPanel canEdit={canEdit} />}
        {t === 'capture' && <CapturePanel canEdit={canEdit} />}
        {t === 'capturequeue' && <CaptureQueuePanel canEdit={canEdit} />}
        {t === 'suppliers' && <SupplierControlsPanel canEdit={canEdit} />}
        {t === 'runfiles' && <RunFilesPanel canEdit={canEdit} />}
        {t === 'apreports' && <ApReportsPanel />}
        {t === 'apsettings' && <ApSettingsPanel canEdit={canEdit} />}
        {t === 'mycard' && <MyCardPanel />}
        {t === 'cardapprovals' && <CardApprovalsPanel canFinance={canEdit} />}
        {t === 'cardstatements' && <CardStatementsPanel canManage={canEdit} />}
        {t === 'cardreports' && <CardReportsPanel />}
      </div>
    </div>
  );
}

function Dashboard({ go }: { go: (t: string) => void }) {
  const [s, setS] = useState<any>(null);
  /* Swallowed, this left "Loading…" on the screen for ever, so a council with
     bills outstanding looked the same as a summary that never arrived. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.apSummary().then((r) => { setS(r); setErr(null); }).catch((e: any) => { setS(null); setErr(e?.message || String(e)); }); }, []);
  return (
    <Panel title="Accounts Payable" blurb="Money the council owes its suppliers. Enter supplier bills with GST, pay them individually or in a batch payment run, and generate an ABA file for the bank. Every bill and payment posts straight to the general ledger.">
      {err && <div className="lg-err" role="alert">The payables position could not be loaded, so no figures are shown. {err}</div>}
      {!s ? (err ? null : <div className="lg-empty">Loading…</div>) : (
        <div className="lg-flex lg-col lg-gap-4">
          <KpiTiles items={[
            { label: 'Creditors', value: s.creditors, onClick: () => go('creditors') },
            { label: 'Total owed', value: fmtMoney(s.totalOwed), onClick: () => go('bills'), drill: { measure: 'ap.open' } },
            { label: 'Due now', value: fmtMoney(s.dueAmount), context: `${s.dueBills} bill${s.dueBills === 1 ? '' : 's'} due`, severity: s.dueAmount > 0 ? 'crit' : 'good', onClick: () => go('aged'), drill: { measure: 'ap.open', params: { due: '1' } } },
            { label: 'Creditors control (GL)', value: fmtMoney(s.controlBalance), onClick: () => go('bills'), drill: { measure: 'gl.account', params: { code: '2100' }, title: 'Creditors control (GL) ledger lines' } },
          ]} />
          <DashCard title="Ledger reconciliation" sub="creditors control vs subledger">
            <div className="lg-flex lg-items-center lg-gap-3 lg-fs-base lg-ap-workspace__color-blue-750">
              <ReconBadge ok={s.reconciled} />
              <span>{s.reconciled ? 'Creditors control matches the supplier subledger.' : 'Creditors control is out of balance with the supplier subledger.'}</span>
            </div>
          </DashCard>
        </div>
      )}
    </Panel>
  );
}

// ---- Creditors --------------------------------------------------------------
function Creditors({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [view, setView] = useState<any | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [cats, setCats] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = () => api.apCreditors().then((r) => { setRows(r); setError(null); }).catch((e) => { setRows([]); setError(e.message); });
  useEffect(() => {
    load();
    api.apCategories().then(setCats)
      .catch((e: any) => setError(`The creditor categories could not be loaded, so the category picker on a creditor will be empty. ${e?.message || ''}`.trim()));
  }, []);
  const openCreditor = (id: string) => api.apCreditor(id).then(setView).catch((e) => setError(e.message));
  return (
    <Panel title="Creditors" blurb="The supplier register. Open a creditor to see their bills, transactions, aging and bank details for EFT.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      <DataGrid gridId="ap-creditors" rows={rows} error={error} onRowClick={(r) => openCreditor(r.id)}
        columns={[
          { key: 'creditorNumber', label: 'Reference' },
          { key: 'name', label: 'Name' },
          { key: 'category', label: 'Category' },
          { key: 'paymentMethod', label: 'Method', render: (r: any) => <span className="lg-uppercase">{r.paymentMethod}</span> },
          { key: 'balance', label: 'Balance', align: 'right' as const, render: (r: any) => fmtMoney(r.balance) },
        ]}
        onCreate={canEdit ? () => setEdit({ termsDays: 30, paymentMethod: 'eft' }) : undefined} createLabel="New creditor"
        actions={[{ label: 'Open', onClick: (r) => openCreditor(r.id) }]} empty={emptyState('No creditors yet.', 'A creditor is a supplier the council owes money to. One is created the first time you enter a bill from them, or you can add one here before the first bill arrives.')} />
      {view && <CreditorView creditor={view} canEdit={canEdit} onClose={() => setView(null)} onEdit={() => { setEdit(view); setView(null); }} />}
      {edit && <CreditorEditor creditor={edit} cats={cats} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} onError={setError} />}
    </Panel>
  );
}
function CreditorView({ creditor, onClose, onEdit, canEdit = false }: { creditor: any; onClose: () => void; onEdit: () => void; canEdit?: boolean }) {
  const ag = creditor.aging;
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-p-6 lg-ap-workspace__creditor-view-band" onClick={(e) => e.stopPropagation()}>
        <div className="lg-flex lg-justify-between lg-items-baseline">
          <div><h2 id={titleId} className="lg-fw-700 lg-text-brand lg-fs-xl lg-m-0">{creditor.name}</h2><div className="lg-hint">{creditor.creditorNumber} · {creditor.category} · {creditor.email || ''}{creditor.abn ? ` · ABN ${creditor.abn}` : ''}</div></div>
          <div className="lg-text-right"><div className="lg-hint">Balance owing</div><div className="lg-fs-2xl lg-fw-800 lg-text-brand">{fmtMoney(creditor.balance)}</div></div>
        </div>
        <div className="lg-hint lg-mt-2" >
          {String(creditor.paymentMethod).toUpperCase()}{creditor.paymentMethod === 'eft' && creditor.bankBsb ? ` · BSB ${creditor.bankBsb} · Acct ${creditor.bankAccount || ''}` : ''} · Terms {creditor.termsDays} days
        </div>
        <div className="lg-flex lg-gap-0 lg-ap-workspace__creditor-view-card">
          {[['Current', ag.current], ['1–30', ag.d30], ['31–60', ag.d60], ['61–90', ag.d90], ['90+', ag.d90plus]].map(([l, v]: any) => (
            <div key={l} className="lg-flex-1 lg-p-3 lg-text-center lg-ap-workspace__border-right-1px-solid-grey-50"><div className="lg-fs-xs lg-text-muted">{l}</div><div className="lg-fw-600">{fmtMoney(v)}</div></div>
          ))}
        </div>
        <RegisterLink kind="creditor" id={creditor.id} canEdit={canEdit} />
        {/* Build 39: EftSure, Credit Sense or an officer's call back. */}
        {creditor.paymentMethod === 'eft' && <BankVerificationCard kind="supplier" id={creditor.id} canVerify={canEdit} />}
        <div className="lg-fw-700 lg-text-brand lg-fs-md lg-ap-workspace__margin-sp-2-0-sp-1">Bills</div>
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Number</th><th className="lg-th--last">Supplier ref</th><th className="lg-th--last">Date</th><th className="lg-text-right lg-th--last lg-ap-workspace__th">Total</th><th className="lg-text-right lg-th--last lg-ap-workspace__th">Outstanding</th><th className="lg-th--last">Status</th></tr></thead>
          <tbody>
            {creditor.invoices.map((i: any) => (
              <tr key={i.id}><td className="lg-ap-workspace__td"><a href={api.apBillUrl(i.id)} target="_blank" rel="noreferrer" className="lg-text-brand">{i.billNumber}</a></td><td className="lg-ap-workspace__td">{i.supplierRef}</td><td className="lg-ap-workspace__td">{fmtDate(i.invoiceDate)}</td><td className="lg-ap-workspace__td-r">{fmtMoney(i.total)}</td><td className="lg-ap-workspace__td-r">{fmtMoney(i.balance)}</td><td className="lg-capitalize lg-ap-workspace__td">{String(i.status).replace('_', ' ')}</td></tr>
            ))}
            {!creditor.invoices.length && <tr><td colSpan={6} className="lg-empty">No bills.</td></tr>}
          </tbody>
        </table>
        <div className="lg-flex lg-justify-end lg-gap-3 lg-mt-4">
          <button className="lg-btn--ghost" onClick={onEdit}>Edit</button>
          <button className="lg-btn" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
function CreditorEditor({ creditor, cats, onClose, onSaved, onError }: any) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...creditor });
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [held, setHeld] = useState<string | null>(null);
  async function save() {
    try {
      const r: any = await api.apSaveCreditor(f);
      // Held for a second person (WP04.21): payments keep going to the account on file.
      if (r?.held) { setHeld(`Saved. Your council has bank detail changes confirmed by a second person, so the new bank details are waiting for approval under ${r.held.reference}. Payments go to the account on file until they are approved.`); return; }
      onSaved();
    } catch (e: any) { onError(e.message); }
  }
  return (
    <Drawer title={creditor.id ? 'Edit creditor' : 'New creditor'} onClose={onClose}>
        {held && <div className="lg-banner lg-mb-3" role="status">{held} <button className="lg-btn--ghost" onClick={onSaved}>Close</button></div>}
        <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label><input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <div className="lg-flex lg-gap-3 lg-mt-3">
          <div className="lg-flex-1"><label className="lg-label">Email</label><input className="lg-input" value={f.email || ''} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
          <div className="lg-flex-1"><label className="lg-label">ABN</label><input className="lg-input" value={f.abn || ''} onChange={(e) => setF({ ...f, abn: e.target.value })} /></div>
        </div>
        <label className="lg-label lg-mt-3" htmlFor="b46-ordersemail">Orders email (where purchase orders are sent; blank uses the email above)</label>
        <input id="b46-ordersemail" className="lg-input" value={f.ordersEmail || ''} onChange={(e) => setF({ ...f, ordersEmail: e.target.value })} />
        <div className="lg-flex lg-gap-3 lg-mt-3">
          <div className="lg-flex-1"><label className="lg-label">Category</label><select className="lg-input" value={f.categoryId || ''} onChange={(e) => setF({ ...f, categoryId: e.target.value })}><option value="">Not set</option>{cats.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
          <div><label className="lg-label">Terms (days)</label><input className="lg-input lg-ap-workspace__width-100px" value={f.termsDays ?? 30} onChange={(e) => setF({ ...f, termsDays: Number(e.target.value) })} /></div>
        </div>
        <div className="lg-flex lg-gap-3 lg-mt-3">
          <div><label className="lg-label">Payment method</label><select className="lg-input" value={f.paymentMethod || 'eft'} onChange={(e) => setF({ ...f, paymentMethod: e.target.value })}><option value="eft">EFT</option><option value="cheque">Cheque</option></select></div>
        </div>
        {f.paymentMethod !== 'cheque' && (
          <div className="lg-flex lg-gap-3 lg-mt-3">
            <div><label className="lg-label">BSB</label><input className="lg-input lg-ap-workspace__width-120px" value={f.bankBsb || ''} onChange={(e) => setF({ ...f, bankBsb: e.target.value })} placeholder="000-000" /></div>
            <div className="lg-flex-1"><label className="lg-label">Account number</label><input className="lg-input" value={f.bankAccount || ''} onChange={(e) => setF({ ...f, bankAccount: e.target.value })} /></div>
          </div>
        )}
        <div className="lg-flex lg-justify-end lg-gap-3 lg-mt-4"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></div>
      </Drawer>
  );
}

// ---- Bills ------------------------------------------------------------------
function Bills({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [create, setCreate] = useState(false);
  /** The bill whose documents are open. */
  const [files, setFiles] = useState<any | null>(null);
  const [crediting, setCrediting] = useState<any | null>(null);
  const [creditMsg, setCreditMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => api.apBills().then((r) => { setRows(r); setError(null); }).catch((e) => { setRows([]); setError(e.message); });
  /* THE REGISTER SAYS WHEN IT IS NOT SHOWING EVERYTHING.
     A council enters several thousand supplier invoices a year, so this register,
     ordered by invoice date, was showing a few months and calling itself Bills.
     The grid then filtered and paged THOSE 500 in the browser, so a clerk
     chasing a supplier reference off a statement typed it into the column filter
     and was told the bill had never been entered. The next thing that happens
     after that answer is the invoice being entered and paid a second time.
     The outstanding figure comes back summed over the WHOLE register rather than
     over these rows. "What do we owe?" answered from the most recent five
     hundred bills is not an approximation of the creditors balance, it is a
     different and smaller number, and smaller is the direction that hurts. */
  const [count, setCount] = useState<CountState<{ totalOutstanding: number }>>(null);
  const loadCount = () => api.apBillsCount().then(setCount).catch(() => setCount(countUnavailable()));
  useEffect(() => { load(); loadCount(); }, []);
  const read = countRead(count);
  return (
    <Panel title="Bills" blurb="Supplier invoices entered for payment. Each posts to the ledger — expense, GST paid (input credit) and creditors control — and can be printed.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {isCapped(count, rows.length) && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-ap-workspace__color-blue-750">
          {/* Both ride on the count. A creditors balance that quietly reads as
              nothing because a second request failed is how a bill gets paid a
              second time, so they say they could not be read instead. */}
          <span>Bills entered: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
          <span>Total outstanding: <b>{read ? fmtMoney(read.totalOutstanding) : COUNT_UNREAD}</b></span>
        </div>
      )}
      {creditMsg && <div className="lg-ok lg-mb-3" role="status">{creditMsg}</div>}
      <CappedRegisterNotice shown={rows.length} count={count} noun="bills"
        advice={<>{read ? 'The two figures above are for every bill entered. ' : ''}To find one particular invoice, open the creditor from the Creditors tab and work from its transaction history.</>} />
      <DataGrid gridId="ap-bills" rows={rows} error={error}
        columns={[
          { key: 'billNumber', label: 'Bill reference', render: (i: any) => <a href={api.apBillUrl(i.id)} target="_blank" rel="noreferrer" className="lg-text-brand" onClick={(e) => e.stopPropagation()}>{i.billNumber}</a> },
          { key: 'supplierRef', label: 'Supplier reference' },
          { key: 'invoiceDate', label: 'Date', render: (i: any) => fmtDate(i.invoiceDate) },
          { key: 'creditor', label: 'Creditor' },
          { key: 'total', label: 'Total', align: 'right' as const, render: (i: any) => fmtMoney(i.total) },
          { key: 'balance', label: 'Outstanding', align: 'right' as const, render: (i: any) => fmtMoney(i.balance) },
          { key: 'status', label: 'Status', render: (i: any) => <span className="lg-capitalize">{String(i.status).replace('_', ' ')}</span> },
        ]}
        onCreate={canEdit ? () => setCreate(true) : undefined} createLabel="New bill"
        /* THE SUPPLIER'S OWN INVOICE HAD NOWHERE TO GO, which is the oddest gap
           this module had: the register held the council's numbers for a bill and
           no copy of the bill, so approving a payment meant trusting a keyed
           figure against a piece of paper in somebody else's drawer. */
        actions={[
          { label: 'Open / print', onClick: (i: any) => window.open(api.apBillUrl(i.id), '_blank') },
          { label: 'Download PDF', onClick: (i: any) => window.open(api.asPdf(api.apBillUrl(i.id)), '_blank') },
          { label: 'Documents', onClick: (i: any) => setFiles(i) },
          /* Build 56 (FIN-01): a supplier credit, on a posted bill that still owes something. */
          ...(canEdit ? [{ label: 'Credit', onClick: (i: any) => setCrediting(i), hide: (i: any) => !(Number(i.balance) > 0 && !['cancelled', 'awaiting_approval', 'declined'].includes(String(i.status))) }] : []),
        ]} empty={emptyState('No supplier bills yet.', 'A bill is an invoice a supplier has sent the council. Enter one here and it posts to the general ledger, waits for approval, and then joins a payment run.')} />
      {crediting && <Drawer title={`Credit on bill ${crediting.billNumber}`} onClose={() => setCrediting(null)}><CreditBillPanel billId={crediting.id} onDone={(m) => { setCrediting(null); load(); loadCount(); setCreditMsg(m); }} /></Drawer>}
      {files && <RecordFilesDialog register="ap_invoice" recordId={files.id} canEdit={canEdit}
        title={`Documents on bill ${files.billNumber}`}
        panelTitle={[files.creditor, files.supplierRef ? `supplier invoice ${files.supplierRef}` : null].filter(Boolean).join(' · ') || null}
        onClose={() => setFiles(null)} />}
      {/* THE COUNT AND THE LIST REFRESH TOGETHER, or the heading is describing a
          different register from the rows. `loadCount()` was missing here, so
          entering a bill re-read the 500 rows and left "Bills entered" and
          "Total outstanding" as they were before it — the two figures this
          screen exists to make trustworthy, one bill behind, until something
          else happened to remount the tab. The AR invoices register already had
          both calls; this is the same one line. */}
      {create && <BillForm onClose={() => setCreate(false)} onSaved={() => { setCreate(false); load(); loadCount(); }} onError={setError} />}
    </Panel>
  );
}
function BillForm({ onClose, onSaved, onError }: any) {
  const [creditors, setCreditors] = useState<any[]>([]);
  const [cats, setCats] = useState<any[]>([]);
  const [f, setF] = useState<any>({ creditorId: '', supplierRef: '', invoiceDate: new Date().toISOString().slice(0, 10), description: '', lines: [{ description: '', amount: '', taxable: true, expenseAccountCode: '' }] });
  const [busy, setBusy] = useState(false);
  const form = useDialogForm();
  /* Swallowed, both pickers came up empty and the bill could never be saved,
     with nothing on the screen saying why. */
  useEffect(() => {
    api.apCreditors().then(setCreditors).catch((e: any) => onError(`The creditor list could not be loaded, so no creditor can be chosen. ${e?.message || ''}`.trim()));
    api.apCategories().then(setCats).catch((e: any) => onError(`The expense categories could not be loaded, so no account can be chosen on a line. ${e?.message || ''}`.trim()));
  }, []);
  const setLine = (i: number, patch: any) => setF((s: any) => ({ ...s, lines: s.lines.map((l: any, j: number) => j === i ? { ...l, ...patch } : l) }));
  const sub = f.lines.reduce((s: number, l: any) => s + Number(l.amount || 0), 0);
  const gst = f.lines.reduce((s: number, l: any) => s + (l.taxable !== false ? Number(l.amount || 0) * 0.1 : 0), 0);
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();
  async function save() {
    setBusy(true);
    /* A line with a cost centre goes as the four-part number; one with only an account goes as that account. */
    const coded = (l: any) => { if (!l.accountString) return l; const [cc, acct, proj, sp] = splitAccount(l.accountString); const { accountString: _a, ...rest } = l;
      return cc ? { ...rest, accountString: l.accountString } : { ...rest, expenseAccountCode: acct || l.expenseAccountCode, projectCode: proj && proj !== '0000' ? proj : undefined, subProjectCode: sp && sp !== '0000' ? sp : undefined }; };
    try { await api.apCreateBill({ ...f, lines: f.lines.filter((l: any) => l.description || Number(l.amount)).map(coded) }); onSaved(); } catch (e: any) { onError(e.message); setBusy(false); }
  }
  return (
    <Drawer title="New bill" onClose={onClose}>
        {form.banner}
        {form.requiredLegend}
        <div className="lg-flex lg-gap-3 lg-wrap lg-mb-3">
          <div className="lg-flex-1 lg-ap-workspace__div-i1"><label className="lg-label" htmlFor={form.id('creditorId')}>Creditor<RequiredMark /></label><select {...form.require('creditorId', 'Creditor', f.creditorId)} className="lg-input" value={f.creditorId} onChange={(e) => setF({ ...f, creditorId: e.target.value })}><option value="">— choose creditor —</option>{creditors.map((d) => <option key={d.id} value={d.id}>{d.creditorNumber} · {d.name}</option>)}</select></div>
          <div><label className="lg-label">Supplier invoice #</label><input className="lg-input lg-ap-workspace__width-160px" value={f.supplierRef} onChange={(e) => setF({ ...f, supplierRef: e.target.value })} /></div>
          <div><label className="lg-label">Bill date</label><DateInput type="date" className="lg-input" value={f.invoiceDate} onChange={(e) => setF({ ...f, invoiceDate: e.target.value })} /></div>
        </div>
        <label className="lg-label">Description</label><input className="lg-input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="What is this bill for?" />
        <table className="lg-w-full lg-collapse lg-mt-3">
          <thead><tr><th className="lg-th--last">Description</th><th className="lg-th--last">Account and tracking</th><th className="lg-th--last">Fund</th><th className="lg-th--last">GST</th><th className="lg-text-right lg-th--last lg-ap-workspace__th">Amount (ex GST)</th><th className="lg-th--last"></th></tr></thead>
          <tbody>
            {f.lines.map((l: any, i: number) => (
              <tr key={i}>
                <td className="lg-ap-workspace__td"><input className="lg-input lg-ap-workspace__input-i2" value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} /></td>
                <td className="lg-ap-workspace__td">{/* Build 50: the four-part account number. Blank uses the creditor category's account. */}<AccountCode4 compact={i > 0} required={false} label={`Bill line ${i + 1} account`} value={l.accountString || ''} onChange={(v) => setLine(i, { accountString: v })} />
                  {l.accountString && <TrackingFields compact accountString={l.accountString} value={l.tracking} onChange={(t) => setLine(i, { tracking: t })} />}</td>
                {/* ML-07: the fund this cost belongs to, so the special purpose statements match by fund. */}
                <td className="lg-ap-workspace__td"><select className="lg-input" aria-label={`Fund for line ${i + 1}`} value={l.fund || ''} onChange={(e) => setLine(i, { fund: e.target.value || undefined })}><option value="">Account's fund</option><option value="general">General</option><option value="water">Water</option><option value="sewer">Sewer</option><option value="dwm">Domestic Waste</option></select></td>
                <td className="lg-ap-workspace__td"><label className="lg-fs-sm"><input type="checkbox" checked={l.taxable !== false} onChange={(e) => setLine(i, { taxable: e.target.checked })} /> 10%</label></td>
                {/* A bill has to come to something, and the first line's amount
                    is where the officer would start typing it, so that is where
                    the requirement is declared and where Save puts the cursor. */}
                <td className="lg-ap-workspace__td-r"><input {...(i === 0 ? form.require('lineAmount', 'Amount on at least one line', sub + gst > 0 ? 'y' : '') : {})} className="lg-input lg-text-right lg-ap-workspace__input-i4" value={l.amount} onChange={(e) => setLine(i, { amount: e.target.value })} placeholder="0.00" /></td>
                <td className="lg-ap-workspace__td">{f.lines.length > 1 && <button className="lg-btn--sm" aria-label={`Remove invoice line ${i + 1}`} onClick={() => setF((s: any) => ({ ...s, lines: s.lines.filter((_: any, j: number) => j !== i) }))}><span aria-hidden="true">✕</span></button>}</td>
              </tr>
            ))}
            <tr><td colSpan={6} className="lg-ap-workspace__td"><button data-edit-action="add-line" className="lg-btn--ghost" onClick={() => setF((s: any) => ({ ...s, lines: [...s.lines, { description: '', amount: '', taxable: true, expenseAccountCode: '' }] }))}>+ Add line</button></td></tr>
          </tbody>
        </table>
        <div className="lg-flex lg-justify-end lg-gap-7 lg-mt-3 lg-fs-base">
          <div>Subtotal <b>{fmtMoney(sub)}</b></div><div>GST <b>{fmtMoney(gst)}</b></div><div>Total <b className="lg-text-brand">{fmtMoney(sub + gst)}</b></div>
        </div>
        <div className="lg-flex lg-justify-end lg-items-center lg-gap-3 lg-mt-4">{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Posting…' : 'Create & post'}</button></div>
      </Drawer>
  );
}

// ---- Payments (single) ------------------------------------------------------
function Payments({ canEdit }: { canEdit: boolean }) {
  const [creditors, setCreditors] = useState<any[]>([]);
  const [creditorId, setCreditorId] = useState('');
  const [creditor, setCreditor] = useState<any>(null);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('eft');
  const [reference, setReference] = useState('');
  const [bankAccountCode, setBankAccountCode] = useState('1100');
  /* THE RECEIPT, and a COUNTER, which used to be the same thing.
     The creditor reload below was keyed on `[creditorId, banner]` — that is, on
     the receipt banner's own identity — so the open-bill list refreshed after a
     payment only because the receipt was set and never cleared. Clearing a
     message must never be what stops a screen reloading, so the reload is keyed
     on a counter and the receipt is free to go.
     The receipt itself is deliberately NOT on the shared flash: it carries the
     remittance-advice link the officer has to be able to click, and a
     confirmation that times out would take the link with it. The refusal beside
     it is the shared one, red, and on no timer at all. */
  const [receipt, setReceipt] = useState<any>(null);
  const [paidKey, setPaidKey] = useState(0);
  const { setFlash, flashRegion } = useFlash();
  const form = useDialogForm();
  useEffect(() => { api.apCreditors().then(setCreditors).catch((e: any) => setFlash(`The creditor list could not be loaded, so no payment can be made. ${e?.message || ''}`.trim(), 'fail')); }, []);
  /* This had no catch at all, so a failed reload became an unhandled rejection
     and the open-bill list below silently kept the previous creditor's. */
  useEffect(() => {
    if (!creditorId) { setCreditor(null); return; }
    api.apCreditor(creditorId).then((c) => { setCreditor(c); setMethod(c.paymentMethod || 'eft'); setFlash(null); })
      .catch((e: any) => { setCreditor(null); setFlash(`This creditor could not be loaded, so their open bills and bank details are not shown. ${e?.message || ''}`.trim(), 'fail'); });
  }, [creditorId, paidKey]);
  async function pay() {
    setFlash(null);
    try {
      const r = await api.apPayment({ creditorId, amount: Number(amount), method, reference, bankAccountCode });
      setReceipt(r); setAmount(''); setReference(''); setPaidKey((k) => k + 1);
    } catch (e: any) { setFlash(e.message, 'fail'); }
  }
  const open = (creditor?.invoices || []).filter((i: any) => Number(i.balance) > 0.005 && i.status !== 'cancelled');
  return (
    <Panel title="Payments" blurb="Pay a single creditor. The payment is allocated to their oldest open bills first and posted to the bank and creditors-control accounts.">
      {flashRegion}
      {receipt && <div className="lg-banner lg-flex lg-gap-4 lg-items-center" role="status">Payment {receipt.paymentNumber} — {fmtMoney(receipt.allocated)} allocated{receipt.unallocated > 0 ? `, ${fmtMoney(receipt.unallocated)} on account` : ''}. <a href={api.apRemittanceUrl(receipt.id)} target="_blank" rel="noreferrer" className="lg-fw-700 lg-ap-workspace__color-green-750">Remittance advice ↗</a> <a href={api.asPdf(api.apRemittanceUrl(receipt.id))} className="lg-fw-700 lg-ap-workspace__color-green-750">PDF</a></div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-mb-4">
        <div className="lg-ap-workspace__div-i5"><label className="lg-label" htmlFor={form.id('creditorId')}>Creditor<RequiredMark /></label><select {...form.require('creditorId', 'Creditor', creditorId)} className="lg-input" value={creditorId} onChange={(e) => setCreditorId(e.target.value)}><option value="">— choose creditor —</option>{creditors.map((d) => <option key={d.id} value={d.id}>{d.creditorNumber} · {d.name} ({fmtMoney(d.balance)})</option>)}</select></div>
        <div><label className="lg-label" htmlFor={form.id('amount')}>Amount<RequiredMark /></label><input {...form.require('amount', 'Amount', Number(amount) ? amount : '')} className="lg-input lg-ap-workspace__width-130px" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" /></div>
        <div><label className="lg-label">Method</label><select className="lg-input" value={method} onChange={(e) => setMethod(e.target.value)}>{['eft', 'cheque', 'bpay', 'cash'].map((m) => <option key={m} value={m}>{m.toUpperCase()}</option>)}</select></div>
        <div><label className="lg-label">Reference</label><input className="lg-input lg-ap-workspace__width-150px" value={reference} onChange={(e) => setReference(e.target.value)} /></div>
        <div><label className="lg-label" htmlFor="ap-pay-bank">Paid from account</label><input id="ap-pay-bank" className="lg-input lg-ap-workspace__width-110px" value={bankAccountCode} onChange={(e) => setBankAccountCode(e.target.value)} title="The bank account the payment comes out of: 1100 for the municipal bank, or the trust or bond account" /></div>
        {canEdit && <button {...form.saveButton(pay)} className="lg-btn">Pay</button>}
        {form.whyDisabled}
      </div>
      {creditor && (
        <>
          <div className="lg-hint lg-mb-2" >Open bills for {creditor.name} — balance {fmtMoney(creditor.balance)}</div>
          <table className="lg-w-full lg-collapse">
            <thead><tr><th className="lg-th--last">Bill</th><th className="lg-th--last">Date</th><th className="lg-th--last">Due</th><th className="lg-text-right lg-th--last lg-ap-workspace__th">Outstanding</th></tr></thead>
            <tbody>{open.map((i: any) => <tr key={i.id}><td className="lg-ap-workspace__td">{i.billNumber}</td><td className="lg-ap-workspace__td">{fmtDate(i.invoiceDate)}</td><td className="lg-ap-workspace__td">{fmtDate(i.dueDate)}</td><td className="lg-ap-workspace__td-r">{fmtMoney(i.balance)}</td></tr>)}
              {!open.length && <tr><td colSpan={4} className="lg-empty">No open bills.</td></tr>}</tbody>
          </table>
        </>
      )}
    </Panel>
  );
}

// ---- Payment run ------------------------------------------------------------
function PaymentRun({ canEdit }: { canEdit: boolean }) {
  const [asAt, setAsAt] = useState(new Date().toISOString().slice(0, 10));
  const [preview, setPreview] = useState<any>(null);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function doPreview() { setError(null); setResult(null); try { const p = await api.apRunPreview(asAt); setPreview(p); const sel: Record<string, boolean> = {}; p.creditors.forEach((c: any) => { sel[c.creditorId] = true; }); setSelected(sel); } catch (e: any) { setError(e.message); } }
  const chosen = (preview?.creditors || []).filter((c: any) => selected[c.creditorId]);
  const chosenTotal = chosen.reduce((s: number, c: any) => s + Number(c.amount), 0);
  async function run() {
    setBusy(true); setError(null);
    try { const r = await api.apRunExecute({ asAt, creditorIds: chosen.map((c: any) => c.creditorId) }); setResult(r); setPreview(null); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  return (
    <Panel title="Payment run" blurb="Pay every approved bill due on or before a date in one batch. Choose which creditors to include, post the run, then download an ABA file to upload to the bank.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      <div className="lg-flex lg-gap-3 lg-items-end lg-mb-4">
        <div><label className="lg-label">Pay bills due on/before</label><DateInput type="date" className="lg-input" value={asAt} onChange={(e) => setAsAt(e.target.value)} /></div>
        <button className="lg-btn--ghost" onClick={doPreview}>Preview</button>
        {/* The one place on these two screens where a dead button is left alone,
            deliberately: there is no field to name. The button's own words are
            "Pay 0 creditors · $0.00", which says exactly what it is waiting for
            and where to do something about it — the ticks in the table below. */}
        {canEdit && preview && <button className="lg-btn" title="Tick at least one creditor in the table below." disabled={busy || !chosen.length} onClick={run}>{busy ? 'Posting…' : `Pay ${chosen.length} creditor${chosen.length === 1 ? '' : 's'} · ${fmtMoney(chosenTotal)}`}</button>}
      </div>
      {preview && (
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last"></th><th className="lg-th--last">Creditor</th><th className="lg-th--last">Method</th><th className="lg-th--last">Bank</th><th className="lg-text-right lg-th--last lg-ap-workspace__th">Bills</th><th className="lg-text-right lg-th--last lg-ap-workspace__th">Amount</th></tr></thead>
          <tbody>
            {preview.creditors.map((c: any) => (
              <tr key={c.creditorId}>
                <td className="lg-ap-workspace__td"><input type="checkbox" checked={!!selected[c.creditorId]} onChange={(e) => setSelected((s) => ({ ...s, [c.creditorId]: e.target.checked }))} /></td>
                <td className="lg-ap-workspace__td">{c.name}</td><td className="lg-uppercase lg-ap-workspace__td">{c.paymentMethod}</td>
                <td className="lg-ap-workspace__td">{c.paymentMethod === 'eft' ? (c.bankBsb ? <>{`${c.bankBsb} ${c.bankAccount || ''}`}{c.bankVerified === false && <span className={preview.blockUnverified ? 'lg-text-danger' : 'lg-text-muted'}> · not verified{preview.blockUnverified ? ', left out of the run' : ''}</span>}{c.bankVerified === true && <span className="lg-text-success"> · verified</span>}</> : <span className="lg-text-danger">no bank details</span>) : '—'}</td>
                <td className="lg-ap-workspace__td-r">{c.billCount}</td><td className="lg-ap-workspace__td-r">{fmtMoney(c.amount)}</td>
              </tr>
            ))}
            {!preview.creditors.length && <tr><td colSpan={6} className="lg-empty">Nothing due for payment.</td></tr>}
          </tbody>
          <tfoot><tr className="lg-fw-800 lg-ap-workspace__border-top-2px-solid-page"><td className="lg-ap-workspace__td"></td><td className="lg-ap-workspace__td">Selected total</td><td className="lg-ap-workspace__td"></td><td className="lg-ap-workspace__td"></td><td className="lg-ap-workspace__td"></td><td className="lg-ap-workspace__td-r">{fmtMoney(chosenTotal)}</td></tr></tfoot>
        </table>
      )}
      {result && (
        <div>
          <div className="lg-banner lg-flex lg-gap-4 lg-items-center lg-ap-workspace__payment-run-band" role="status">
            Paid {result.paid} creditor{result.paid === 1 ? '' : 's'} — {fmtMoney(result.total)}.
            {result.runId && <a href={api.apAbaUrl(result.runId)} target="_blank" rel="noreferrer" className="lg-fw-700 lg-ap-workspace__color-green-750">Download ABA file ↗</a>}
          </div>
          <table className="lg-w-full lg-collapse lg-mt-3">
            <thead><tr><th className="lg-th--last">Payment</th><th className="lg-th--last">Creditor</th><th className="lg-th--last">Method</th><th className="lg-text-right lg-th--last lg-ap-workspace__th">Amount</th></tr></thead>
            <tbody>{result.payments.map((p: any) => <tr key={p.paymentNumber}><td className="lg-ap-workspace__td">{p.paymentNumber}</td><td className="lg-ap-workspace__td">{p.creditor}</td><td className="lg-uppercase lg-ap-workspace__td">{p.method}</td><td className="lg-ap-workspace__td-r">{fmtMoney(p.amount)}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

// ---- Aged creditors ---------------------------------------------------------
function Aged() {
  const [d, setD] = useState<any>(null);
  /* Swallowed, a failed load drew a blank panel, which on the payables view
     reads as a council that owes nothing. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.apAged().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); }); }, []);
  const cols = [['current', 'Current'], ['d30', '1–30'], ['d60', '31–60'], ['d90', '61–90'], ['d90plus', '90+'], ['total', 'Total']];
  return (
    <Panel title="Aged creditors" blurb="Every creditor's outstanding balance split by how overdue it is — the payables view.">
      {err && <div className="lg-err" role="alert">The aged creditors could not be produced, so nothing here is what the council owes. {err}</div>}
      {d && <table className="lg-w-full lg-collapse">
        <thead><tr><th className="lg-th--last">Creditor</th>{cols.map(([k, l]) => <th key={k} className="lg-text-right lg-th--last lg-ap-workspace__th">{l}</th>)}</tr></thead>
        <tbody>
          {d.creditors.map((g: any) => (<tr key={g.creditorNumber}><td className="lg-ap-workspace__td">{g.name}</td>{cols.map(([k]) => <td key={k} className={`lg-ap-workspace__td-r ${(k === 'total') ? 'lg-ap-workspace__td-i6--v1a' : 'lg-ap-workspace__td-i6--v1b'}`}>{fmtMoney(g[k])}</td>)}</tr>))}
          {!d.creditors.length && <tr><td colSpan={7} className="lg-empty">No outstanding creditors.</td></tr>}
        </tbody>
        <tfoot><tr className="lg-fw-800 lg-ap-workspace__border-top-2px-solid-page"><td className="lg-ap-workspace__td">Total</td>{cols.map(([k]) => <td key={k} className="lg-ap-workspace__td-r">{fmtMoney(d.totals[k])}</td>)}</tr></tfoot>
      </table>}
    </Panel>
  );
}

// Home landing reuses this module dashboard as a tab.
export { Dashboard as ApDashboard };
