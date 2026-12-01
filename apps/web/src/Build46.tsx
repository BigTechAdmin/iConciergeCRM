import { useEffect, useState } from 'react';
import { api, b46Api } from './api';
import { fmtDate, fmtDateTime, fmtMoney, StatusChip } from './ui';
import { DataGrid, GridCol, GridAction } from './DataGrid';
import { Drawer } from './Drawer';
import { DateInput } from './DateInput';
import { ScreenTabs } from './ScreenTabs';
import { fileToBase64 } from './Attachments';
import './styles/screens/build46.css';

/* =============================================================================
 * BUILD 46 SCREENS (Changes for Claude version 11 and the demo requirements)
 *
 *   PoDocumentsPanel     on a purchase order: print portrait or landscape, email
 *                        it to the supplier, hold it, the send log, and what is
 *                        still outstanding per line (C3, C4, C7)
 *   OrderEmailsPanel     orders whose email failed or is held, and bills waiting
 *                        on a receipt with a prompt to the requisitioner (C4, C5)
 *   CaptureQueuePanel    supplier invoices dropped in or from the AP mailbox,
 *                        read to their lines with match suggestions (C8, C9)
 *   TimesheetPaperPanel  fortnightly sheets, payroll verification, the printed
 *                        layout, print for a crew, and scanned sheets (P1 to P5)
 *   NumberFormatsPanel   assessment and property number formats (R1)
 *   CapitalWipPanel      capital job costs to the WIP asset (A1)
 *   PlantBasisPanel      a plant item's charging basis from a date (P6)
 * ===========================================================================*/

function useAct(reload?: () => any) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => {
    setBusy(true); setErr(null); setMsg(null);
    try { const r = await fn(); setMsg(ok(r)); if (reload) await reload(); return r; } catch (e: any) { setErr(e?.message || String(e)); return null; } finally { setBusy(false); }
  };
  const banner = <>{msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}{err && <div className="lg-err" role="alert">{err}</div>}</>;
  return { act, busy, banner, setErr };
}

/* ---- C3, C4, C7: on a purchase order ------------------------------------------ */
export function PoDocumentsPanel({ po, canEdit, onChanged }: { po: any; canEdit: boolean; onChanged: () => void }) {
  const [log, setLog] = useState<any[]>([]);
  const [prog, setProg] = useState<any>(null);
  const load = async () => {
    setLog(await b46Api.poSendLog(po.id).catch(() => []));
    setProg(await b46Api.poProgress(po.id).catch(() => null));
  };
  useEffect(() => { load(); }, [po.id]);
  const { act, busy, banner } = useAct(async () => { await load(); onChanged(); });
  const sendable = ['approved', 'sent', 'part_received', 'received', 'part_invoiced'].includes(po.status);
  return (
    <div className="lg-mt-4 lg-pt-3">
      {banner}
      <div className="lg-fs-sm lg-fw-700 lg-text-muted lg-uppercase lg-mb-2">The order as a document</div>
      <div className="lg-flex lg-gap-2 lg-wrap lg-mb-3">
        <a className="lg-btn--ghost" href={b46Api.poPdfUrl(po.id, 'portrait')}>Print portrait</a>
        <a className="lg-btn--ghost" href={b46Api.poPdfUrl(po.id, 'landscape')}>Print landscape</a>
        {canEdit && <button className="lg-btn" title="Email the order to the supplier's orders address" disabled={busy}
          onClick={() => act(async () => { if (!sendable) throw new Error('Only an approved order can be sent to the supplier.'); return b46Api.poEmail(po.id, { release: true }); }, (r: any) => r.status === 'sent' ? `Emailed to ${r.to}.` : r.status === 'off' ? 'Email is not set up for this council, so the order was filed but not emailed.' : r.status === 'held' ? 'The order is held.' : `Not sent: ${r.reason || 'see the log'}.`)}>Email to supplier</button>}
        {canEdit && <button className="lg-btn--ghost" title={po.emailHold ? 'Let the order be emailed' : 'Hold the order until the requisitioner releases it'} disabled={busy}
          onClick={() => act(() => b46Api.poHold(po.id, !po.emailHold), (r) => r.emailHold ? 'The order is held.' : 'The order is released.')}>{po.emailHold ? 'Release the email' : 'Hold the email'}</button>}
      </div>
      {prog && (
        <div className="lg-mb-3">
          <div className="lg-fs-md lg-mb-1"><b>{prog.completion === 'partially completed' ? 'Partially completed' : prog.completion === 'completed' ? 'Completed' : 'Not started'}</b> · {fmtMoney(prog.outstandingValue)} still to be invoiced</div>
          <table className="lg-table lg-fs-md"><thead><tr><th>Line</th><th>Description</th><th className="lg-text-right">Ordered</th><th className="lg-text-right">Received</th><th className="lg-text-right">Invoiced</th><th className="lg-text-right">Still to receive</th><th className="lg-text-right">Still to invoice</th></tr></thead>
            <tbody>{prog.lines.map((l: any) => <tr key={l.lineNo}><td>{l.lineNo}</td><td>{l.description}</td><td className="lg-text-right">{l.ordered}</td><td className="lg-text-right">{l.received}</td><td className="lg-text-right">{l.invoiced}</td><td className="lg-text-right">{l.outstandingToReceive}</td><td className="lg-text-right">{l.outstandingToInvoice}</td></tr>)}</tbody></table>
        </div>
      )}
      <div className="lg-fs-sm lg-fw-700 lg-text-muted lg-uppercase lg-mb-1">Send log</div>
      {log.length === 0 ? <div className="lg-text-muted lg-fs-md">Not sent yet.</div> : log.map((l) => (
        <div key={l.id} className="lg-fs-md">{fmtDateTime(l.at)} · <StatusChip status={l.status} label={l.status} /> {l.to || ''} {l.layout ? `(${l.layout})` : ''} {l.by ? `by ${l.by}` : ''}{l.error ? ` · ${l.error}` : ''}</div>
      ))}
      {(po.receipts || []).length > 0 && canEdit && (
        <div className="lg-mt-3">
          <div className="lg-fs-sm lg-fw-700 lg-text-muted lg-uppercase lg-mb-1">Sign for a receipt</div>
          {(po.receipts || []).map((g: any) => <ReceiptSign key={g.id} g={g} onDone={() => { load(); onChanged(); }} />)}
        </div>
      )}
    </div>
  );
}

function ReceiptSign({ g, onDone }: { g: any; onDone: () => void }) {
  const [name, setName] = useState(''); const [kind, setKind] = useState('goods');
  const { act, busy, banner } = useAct(onDone);
  return (
    <div className="lg-flex lg-gap-2 lg-items-center lg-mb-1">
      {banner}
      <span className="lg-fs-md"><b>{g.grnNumber}</b></span>
      <select aria-label="Received as" className="lg-input" value={kind} onChange={(e) => setKind(e.target.value)}><option value="goods">Goods received</option><option value="service">Service delivered</option></select>
      <input aria-label="Signed for by" className="lg-input" placeholder="Name of the person signing" value={name} onChange={(e) => setName(e.target.value)} />
      <button className="lg-btn--ghost" title="Record the signature" disabled={busy} onClick={() => act(async () => { if (!name.trim()) throw new Error('Give the name of the person signing for it.'); return b46Api.signReceipt(g.id, { signedName: name, receiptKind: kind }); }, () => `${g.grnNumber} signed for by ${name}.`)}>Sign</button>
    </div>
  );
}

/* ---- C4, C5: the worklists --------------------------------------------------- */
export function OrderEmailsPanel({ canEdit }: { canEdit: boolean }) {
  const [fails, setFails] = useState<any[]>([]); const [waits, setWaits] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const load = async () => {
    try { setFails(await b46Api.poSendFailures()); setWaits(await b46Api.waitingOnReceipt()); setErr(null); } catch (e: any) { setErr(e?.message || String(e)); }
  };
  useEffect(() => { load(); }, []);
  const { act, banner } = useAct(load);
  const fcols: GridCol[] = [
    { key: 'poNumber', label: 'Order' }, { key: 'supplier', label: 'Supplier' },
    { key: 'status', label: 'Status', render: (r) => <StatusChip status={r.status} label={r.status === 'held' ? 'Held by the requisitioner' : 'Failed'} /> },
    { key: 'to', label: 'To' }, { key: 'error', label: 'Why' }, { key: 'at', label: 'When', render: (r) => fmtDateTime(r.at) },
  ];
  const factions: GridAction[] = canEdit ? [{ label: 'Send again', onClick: (r) => act(() => b46Api.poEmail(r.poId, { release: true }), (x) => x.status === 'sent' ? `Order ${r.poNumber} emailed.` : `Order ${r.poNumber}: ${x.status}.`) }] : [{ label: 'Filler', onClick: () => undefined, hide: () => true }];
  const wcols: GridCol[] = [
    { key: 'billNumber', label: 'Bill' }, { key: 'poNumber', label: 'Order' }, { key: 'requisitioner', label: 'Requisitioner' },
    { key: 'total', label: 'Total', align: 'right', render: (r) => fmtMoney(r.total) }, { key: 'promptedAt', label: 'Prompted', render: (r) => r.promptedAt ? fmtDateTime(r.promptedAt) : 'Not yet' },
  ];
  const wactions: GridAction[] = canEdit ? [{ label: 'Prompt the requisitioner', onClick: (r) => act(() => b46Api.promptReceipt(r.invoiceId), (x) => x.emailed ? `Asked ${x.to} to receipt order ${r.poNumber}.` : `Marked as prompted. ${x.to ? 'Email is not set up, so nothing was sent.' : 'The requisitioner has no email.'}`) }] : [{ label: 'Filler', onClick: () => undefined, hide: () => true }];
  return (
    <div>
      {banner}
      <h3 className="lg-fs-lg lg-fw-700 lg-mb-2">Order emails that failed or are held</h3>
      <DataGrid gridId="b46:po-fails" columns={fcols} rows={fails} actions={factions} error={err} empty="Every order email has gone. An order appears here when its email to the supplier fails or the requisitioner holds it." />
      <h3 className="lg-fs-lg lg-fw-700 lg-mt-5 lg-mb-2">Bills waiting on a receipt</h3>
      <DataGrid gridId="b46:wait-receipt" columns={wcols} rows={waits} actions={wactions} error={err} empty="No bill is waiting on a receipt. A bill against an order that nobody has receipted yet appears here, to prompt the requisitioner." />
    </div>
  );
}

/* ---- C8, C9: the capture queue -------------------------------------------------- */
export function CaptureQueuePanel({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null); const [over, setOver] = useState(false);
  const load = async () => { try { setRows(await b46Api.captureQueue()); setErr(null); } catch (e: any) { setErr(e?.message || String(e)); } };
  useEffect(() => { load(); }, []);
  const { act, busy, banner } = useAct(load);
  const add = async (list: FileList | File[] | null) => {
    const files = [...(list || [])];
    if (!files.length) return;
    const payload = await Promise.all(files.map(async (f) => ({ fileName: f.name, contentType: f.type || 'application/octet-stream', dataBase64: await fileToBase64(f) })));
    await act(() => b46Api.captureUpload(payload), (r) => `${r.added} invoice file${r.added === 1 ? '' : 's'} added to the queue and read.`);
  };
  const cols: GridCol[] = [
    { key: 'fileName', label: 'File' }, { key: 'source', label: 'From', render: (r) => r.source === 'mailbox' ? `Mailbox${r.fromEmail ? ` (${r.fromEmail})` : ''}` : 'Dropped in' },
    { key: 'supplier', label: 'Supplier', render: (r) => r.supplier || 'Not recognised' }, { key: 'invoiceNumber', label: 'Invoice' },
    { key: 'total', label: 'Total', align: 'right', render: (r) => r.total != null ? fmtMoney(r.total) : '' },
    { key: 'lines', label: 'Lines', render: (r) => `${r.lines || 0}${r.lowConfidence ? ` (${r.lowConfidence} to check)` : ''}` },
    { key: 'status', label: 'Status', render: (r) => <StatusChip status={r.status} label={({ new: 'New', read: 'Read', in_progress: 'In progress', done: 'Done', rejected: 'Set aside', failed: 'Could not read' } as any)[r.status] || r.status} />, value: (r) => r.status },
    { key: 'claimedBy', label: 'Working on it' }, { key: 'receivedAt', label: 'Arrived', render: (r) => fmtDateTime(r.receivedAt) },
  ];
  const actions: GridAction[] = canEdit ? [
    { label: 'Work on it', onClick: (r) => act(() => b46Api.captureClaim(r.id), () => `You are working on ${r.fileName}.`).then(() => setOpen(r.id)), hide: (r) => ['done', 'rejected'].includes(r.status) },
    { label: 'Let it go', onClick: (r) => act(() => b46Api.captureRelease(r.id), () => `${r.fileName} is back in the queue.`), hide: (r) => r.status !== 'in_progress' },
  ] : [{ label: 'Filler', onClick: () => undefined, hide: () => true }];
  return (
    <div>
      {banner}
      {canEdit && (
        <div className={`lg-p-4 lg-mb-3 lg-text-center ${over ? 'lg-b46-drop--over' : 'lg-b46-drop'}`}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}>
          <div className="lg-fs-md lg-mb-2">Drop supplier invoices here (PDF or scanned images, several at once), or</div>
          <label className="lg-btn--ghost">Choose files<input type="file" multiple accept=".pdf,image/*" className="lg-sr-only" onChange={(e) => add(e.target.files)} /></label>
          <div className="lg-fs-xs lg-text-muted lg-mt-2">Invoices emailed to the accounts payable mailbox arrive here too: set the mailbox up under Email In with the purpose "Supplier invoices". Each file is read on the council's own server.</div>
        </div>
      )}
      <div className="lg-flex lg-gap-2 lg-mb-2">{canEdit && <button className="lg-btn--ghost" title="Read every new item from the mailbox" disabled={busy} onClick={() => act(() => b46Api.captureReadNew(), (r) => `${r.read} new item(s) read.`)}>Read new items</button>}</div>
      <DataGrid gridId="b46:capture" columns={cols} rows={rows} actions={actions} error={err} onRowClick={(r) => setOpen(r.id)} empty="The queue is empty. Drop supplier invoices above, or email them to the accounts payable mailbox, and they appear here read and ready." />
      {open && <CaptureItem id={open} canEdit={canEdit} onClose={() => { setOpen(null); load(); }} />}
    </div>
  );
}

function CaptureItem({ id, canEdit, onClose }: { id: string; canEdit: boolean; onClose: () => void }) {
  const [it, setIt] = useState<any>(null); const [note, setNote] = useState(''); const [bill, setBill] = useState('');
  const load = async () => setIt(await b46Api.captureGet(id));
  useEffect(() => { load().catch(() => undefined); }, [id]);
  const { act, busy, banner } = useAct(load);
  const r = it?.reading || {}; const f = r.fields || {};
  return (
    <Drawer title={it?.fileName || 'Invoice'} subtitle={it ? `Read by ${r.engine === 'ocr' ? 'OCR on the council\'s server' : r.engine === 'cloud' ? 'the cloud reader' : 'the PDF text'}` : ''} onClose={onClose} width={900}>
      {banner}
      {!it ? <div className="lg-text-muted">Loading…</div> : (
        <div className="lg-flex lg-gap-4 lg-wrap">
          <div className="lg-flex-1">
            <a className="lg-btn--ghost lg-mb-2" href={b46Api.captureFileUrl(id)}>Open the file</a>
            <table className="lg-table lg-fs-md lg-mb-3"><tbody>
              <tr><th>Supplier</th><td>{f.creditor?.name || 'Not recognised'}{f.supplierAbn ? ` (ABN ${f.supplierAbn})` : ''}</td></tr>
              <tr><th>Invoice</th><td>{f.invoiceNumber || ''}</td></tr><tr><th>Date</th><td>{f.invoiceDate ? fmtDate(f.invoiceDate) : ''}</td></tr>
              <tr><th>Order quoted</th><td>{f.purchaseOrder?.poNumber || f.poNumber || ''}</td></tr>
              <tr><th>Total</th><td>{f.total != null ? fmtMoney(f.total) : ''}</td></tr><tr><th>GST</th><td>{f.gst != null ? fmtMoney(f.gst) : ''}</td></tr>
            </tbody></table>
            {r.note && <div className="lg-fs-md lg-text-muted lg-mb-2">{r.note}</div>}
          </div>
          <div className="lg-flex-2">
            <div className="lg-fs-sm lg-fw-700 lg-text-muted lg-uppercase lg-mb-1">Lines and the order lines they match</div>
            <table className="lg-table lg-fs-md"><thead><tr><th>Description</th><th className="lg-text-right">Qty</th><th className="lg-text-right">Unit</th><th className="lg-text-right">Amount</th><th>Suggested order line</th></tr></thead>
              <tbody>{(r.lines || []).map((l: any, i: number) => {
                const sug = (it.suggestions || [])[i] || [];
                return <tr key={i} className={l.confidence < 70 ? 'lg-b46-flag' : ''}><td>{l.description}{l.confidence < 70 ? ' (check this line)' : ''}</td><td className="lg-text-right">{l.quantity ?? ''}</td><td className="lg-text-right">{l.unitPrice != null ? fmtMoney(l.unitPrice) : ''}</td><td className="lg-text-right">{fmtMoney(l.amount)}</td>
                  <td>{sug.length ? sug.map((s: any) => <div key={s.poLineId}>{s.poNumber}: {s.description} ({s.score}% match, {s.invoiceable} to invoice)</div>) : <span className="lg-text-muted">No open order line; a direct line coded to an account</span>}</td></tr>;
              })}</tbody></table>
            {canEdit && !['done', 'rejected'].includes(it.status) && (
              <div className="lg-mt-3 lg-flex lg-gap-2 lg-wrap lg-items-center">
                <span className="lg-fs-md">Match it on the order (Procurement, Match Invoices), then record the bill here:</span>
                <input aria-label="Bill id" className="lg-input" placeholder="Bill id (optional)" value={bill} onChange={(e) => setBill(e.target.value)} />
                <button className="lg-btn" title="Mark the invoice as dealt with" disabled={busy} onClick={() => act(() => b46Api.captureFinish(id, { outcome: 'done', invoiceId: bill || undefined }), () => 'Marked as done.')}>Done</button>
                <input aria-label="Why it is set aside" className="lg-input" placeholder="Why it is set aside" value={note} onChange={(e) => setNote(e.target.value)} />
                <button className="lg-btn--ghost" title="Set the file aside" disabled={busy} onClick={() => act(async () => { if (!note.trim()) throw new Error('Say why the file is set aside.'); return b46Api.captureFinish(id, { outcome: 'rejected', note }); }, () => 'Set aside.')}>Set aside</button>
              </div>
            )}
          </div>
        </div>
      )}
    </Drawer>
  );
}

/* ---- P1 to P5: paper timesheets ---------------------------------------------- */
export function TimesheetPaperPanel({ canEdit }: { canEdit: boolean }) {
  return <ScreenTabs remember="b46-paper" tabs={[
    { key: 'settings', label: 'Timesheet Settings', render: () => <PaperSettings canEdit={canEdit} /> },
    { key: 'print', label: 'Print Timesheets', render: () => <PrintSheets /> },
    { key: 'scans', label: 'Scanned Timesheets', render: () => <Scans canEdit={canEdit} /> },
  ]} />;
}

function PaperSettings({ canEdit }: { canEdit: boolean }) {
  const [s, setS] = useState<any>(null); const [positions, setPositions] = useState<any[]>([]);
  const load = async () => setS(await b46Api.paperSettings());
  useEffect(() => { load().catch(() => undefined); api.orgPositions({}).then(setPositions).catch(() => setPositions([])); }, []);
  const { act, busy, banner } = useAct(load);
  if (!s) return <div className="lg-text-muted">Loading…</div>;
  const cols: string[] = s.layout.columns || [];
  const toggle = (c: string) => setS({ ...s, layout: { ...s.layout, columns: cols.includes(c) ? cols.filter((x) => x !== c) : [...cols, c] } });
  return (
    <div className="lg-p-4">
      {banner}
      <fieldset disabled={!canEdit} className="lg-b46-fieldset">
        <label className="lg-block lg-fw-600 lg-mb-1" htmlFor="b46-period">A timesheet covers</label>
        <select id="b46-period" className="lg-input lg-mb-3" value={s.timesheetPeriod} onChange={(e) => setS({ ...s, timesheetPeriod: e.target.value })}>
          <option value="week">One week</option><option value="pay_group">The pay group's whole period (one fortnightly sheet, one submission, one approval)</option>
        </select>
        <label className="lg-flex lg-gap-2 lg-mb-2"><input type="checkbox" checked={!!s.verifyTimesheets} onChange={(e) => setS({ ...s, verifyTimesheets: e.target.checked })} /> Payroll verifies each timesheet after the manager approves it</label>
        {s.verifyTimesheets && (<>
          <label className="lg-block lg-fw-600 lg-mb-1" htmlFor="b46-verifier">The payroll position that verifies</label>
          <select id="b46-verifier" className="lg-input lg-mb-3" value={s.verifierPositionId || ''} onChange={(e) => setS({ ...s, verifierPositionId: e.target.value })}>
            <option value="">Choose a position</option>{positions.map((p: any) => <option key={p.id} value={p.id}>{p.title}{p.positionNumber ? ` (${p.positionNumber})` : ''}</option>)}
          </select>
          <div className="lg-fs-md lg-text-muted lg-mb-3">Payroll can accept a sheet (it is released to pay close) or return it to the employee. A returned sheet goes back through the manager and payroll again, on the same approval and its history.</div>
        </>)}
        <h3 className="lg-fs-lg lg-fw-700 lg-mt-3 lg-mb-2">The printed sheet</h3>
        <label className="lg-block lg-fw-600 lg-mb-1" htmlFor="b46-title">Title</label>
        <input id="b46-title" className="lg-input lg-mb-2" value={s.layout.title || ''} onChange={(e) => setS({ ...s, layout: { ...s.layout, title: e.target.value } })} />
        <div className="lg-fw-600 lg-mb-1">Columns, in this order</div>
        <div className="lg-flex lg-gap-3 lg-wrap lg-mb-2">{Object.entries(s.columns).map(([k, l]: any) => <label key={k} className="lg-flex lg-gap-1"><input type="checkbox" checked={cols.includes(k)} disabled={k === 'date'} onChange={() => toggle(k)} /> {l}</label>)}</div>
        <label className="lg-flex lg-gap-2 lg-mb-2"><input type="checkbox" checked={s.layout.signatures !== false} onChange={(e) => setS({ ...s, layout: { ...s.layout, signatures: e.target.checked } })} /> Employee and supervisor signature boxes</label>
        <label className="lg-block lg-fw-600 lg-mb-1" htmlFor="b46-footer">Footer note</label>
        <input id="b46-footer" className="lg-input lg-mb-3" value={s.layout.footer || ''} onChange={(e) => setS({ ...s, layout: { ...s.layout, footer: e.target.value } })} />
        {canEdit && <button className="lg-btn" title="Save the timesheet settings" disabled={busy} onClick={() => act(() => b46Api.savePaperSettings({ timesheetPeriod: s.timesheetPeriod, verifyTimesheets: !!s.verifyTimesheets, verifierPositionId: s.verifierPositionId || null, layout: s.layout }), () => 'Timesheet settings saved.')}>Save settings</button>}
      </fieldset>
    </div>
  );
}

function PrintSheets() {
  const [people, setPeople] = useState<any[]>([]); const [q, setQ] = useState(''); const [picked, setPicked] = useState<string[]>([]);
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10)); const [prefilled, setPrefilled] = useState(true);
  useEffect(() => { const t = setTimeout(() => api.orgPeople(q || undefined).then(setPeople).catch(() => setPeople([])), 250); return () => clearTimeout(t); }, [q]);
  return (
    <div className="lg-p-4">
      <div className="lg-fs-md lg-text-muted lg-mb-2">Each page carries a QR code and its sheet code, so a scanned sheet finds its own employee and period. Tick a whole crew to print them together.</div>
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-wrap">
        <input aria-label="Search staff" className="lg-input" placeholder="Search staff" value={q} onChange={(e) => setQ(e.target.value)} />
        <DateInput aria-label="A day in the period" className="lg-input" value={date} onChange={(e: any) => setDate(e.target.value)} />
        <label className="lg-flex lg-gap-1"><input type="checkbox" checked={prefilled} onChange={(e) => setPrefilled(e.target.checked)} /> Fill in what is already entered</label>
        {picked.length ? <a className="lg-btn" href={b46Api.printUrl(picked, date, prefilled)}>Print {picked.length} sheet{picked.length === 1 ? '' : 's'}</a> : <span className="lg-text-muted lg-fs-md">Tick the people to print for.</span>}
      </div>
      <div className="lg-b46-list">{people.map((p: any) => (
        <label key={p.id} className="lg-flex lg-gap-2 lg-fs-md"><input type="checkbox" checked={picked.includes(p.id)} onChange={() => setPicked((x) => x.includes(p.id) ? x.filter((y) => y !== p.id) : [...x, p.id])} /> {p.name || `${p.firstName} ${p.lastName}`} {p.employeeNumber ? `(${p.employeeNumber})` : ''} {p.positionTitle ? `· ${p.positionTitle}` : ''}</label>
      ))}</div>
    </div>
  );
}

function Scans({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<string | null>(null);
  const load = async () => { try { setRows(await b46Api.scans()); setErr(null); } catch (e: any) { setErr(e?.message || String(e)); } };
  useEffect(() => { load(); }, []);
  const { act, banner } = useAct(load);
  const up = async (f: File | undefined) => { if (!f) return; const b = await fileToBase64(f); await act(() => b46Api.scanUpload({ fileName: f.name, dataBase64: b }), (r) => `${r.pages.length} page(s) read: ${r.pages.filter((p: any) => p.matched).length} matched to their sheet.`); };
  const cols: GridCol[] = [
    { key: 'fileName', label: 'File' }, { key: 'page', label: 'Page' }, { key: 'employee', label: 'Employee', render: (r) => r.employee ? `${r.employee} (${r.employeeNumber || ''})` : 'Not matched' },
    { key: 'periodStart', label: 'Period from', render: (r) => r.periodStart ? fmtDate(r.periodStart) : '' }, { key: 'cells', label: 'Rows', render: (r) => `${r.cells}${r.flagged ? ` (${r.flagged} to check)` : ''}` },
    { key: 'confidence', label: 'Read with', render: (r) => r.confidence != null ? `${r.confidence}% confidence` : '' },
    { key: 'status', label: 'Status', render: (r) => <StatusChip status={r.status} label={({ read: 'To review', unmatched: 'Not matched', filed: 'Filed', reviewed: 'Reviewed', failed: 'Failed' } as any)[r.status] || r.status} />, value: (r) => r.status },
  ];
  return (
    <div className="lg-p-4">
      {banner}
      {canEdit && <label className="lg-btn--ghost lg-mb-3">Upload scanned timesheets (PDF or images)<input type="file" accept=".pdf,image/*" className="lg-sr-only" onChange={(e) => up(e.target.files?.[0])} /></label>}
      <DataGrid gridId="b46:scans" columns={cols} rows={rows} error={err} onRowClick={(r) => setOpen(r.id)} empty="No scanned sheets yet. Upload a PDF or images of signed paper timesheets and each page appears here to check." />
      {open && <ScanReview id={open} canEdit={canEdit} onClose={() => { setOpen(null); load(); }} />}
    </div>
  );
}

const hhmm = (m: any) => (m == null ? '' : `${String(Math.floor(Number(m) / 60)).padStart(2, '0')}:${String(Number(m) % 60).padStart(2, '0')}`);
const toMin = (v: string) => { const m = String(v).match(/^(\d{1,2}):(\d{2})$/); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

function ScanReview({ id, canEdit, onClose }: { id: string; canEdit: boolean; onClose: () => void }) {
  const [s, setS] = useState<any>(null); const [cells, setCells] = useState<any[]>([]); const [signed, setSigned] = useState(false);
  const [people, setPeople] = useState<any[]>([]); const [emp, setEmp] = useState(''); const [period, setPeriod] = useState('');
  useEffect(() => { b46Api.scan(id).then((r) => { setS(r); setCells(r.cells || []); setSigned(!!r.supervisorSigned); setEmp(r.employeeId || ''); setPeriod(r.periodStart || ''); }).catch(() => undefined); api.orgPeople().then(setPeople).catch(() => setPeople([])); }, [id]);
  const { act, busy, banner } = useAct();
  const setCell = (i: number, patch: any) => setCells((x) => x.map((c, j) => j === i ? { ...c, ...patch, lowConfidence: false, flags: [] } : c));
  return (
    <Drawer title="Check the scanned sheet" subtitle={s?.employee || 'Not matched yet'} onClose={onClose} width={1000}>
      {banner}
      {!s ? <div className="lg-text-muted">Loading…</div> : (
        <div className="lg-flex lg-gap-4 lg-wrap">
          <div className="lg-flex-1"><img src={b46Api.scanImageUrl(id)} alt="The scanned page" className="lg-b46-scan" /></div>
          <div className="lg-flex-1">
            <div className="lg-flex lg-gap-2 lg-mb-2 lg-wrap">
              <select aria-label="Employee" className="lg-input" value={emp} onChange={(e) => setEmp(e.target.value)}><option value="">Choose the employee</option>{people.map((p: any) => <option key={p.id} value={p.id}>{p.name || `${p.firstName} ${p.lastName}`} {p.employeeNumber ? `(${p.employeeNumber})` : ''}</option>)}</select>
              <DateInput aria-label="Period starts" className="lg-input" value={period} onChange={(e: any) => setPeriod(e.target.value)} />
            </div>
            <table className="lg-table lg-fs-md"><thead><tr><th>Date</th><th>Start</th><th>Finish</th><th>Break</th><th>Job or cost centre</th></tr></thead>
              <tbody>{cells.map((c, i) => (
                <tr key={i} className={c.lowConfidence ? 'lg-b46-flag' : ''}>
                  <td><DateInput aria-label="Date" className="lg-input" value={c.workDate || ''} onChange={(e: any) => setCell(i, { workDate: e.target.value })} /></td>
                  <td><input aria-label="Start" className="lg-input" value={hhmm(c.startMin)} onChange={(e) => setCell(i, { startMin: toMin(e.target.value) })} /></td>
                  <td><input aria-label="Finish" className="lg-input" value={hhmm(c.endMin)} onChange={(e) => setCell(i, { endMin: toMin(e.target.value) })} /></td>
                  <td><input aria-label="Break" className="lg-input" value={c.breakMin ?? 0} onChange={(e) => setCell(i, { breakMin: Number(e.target.value) || 0 })} /></td>
                  <td><input aria-label="Job" className="lg-input" value={c.job || ''} onChange={(e) => setCell(i, { job: e.target.value })} /></td>
                </tr>
              ))}</tbody></table>
            <button className="lg-btn--ghost lg-mt-2" onClick={() => setCells((x) => [...x, { workDate: period, startMin: null, endMin: null, breakMin: 0 }])}>Add a row</button>
            <div className="lg-fs-md lg-text-muted lg-mt-2">Highlighted rows were read with low confidence or did not make sense (a finish before the start, a date outside the period). Correct them against the image.</div>
            <label className="lg-flex lg-gap-2 lg-mt-2"><input type="checkbox" checked={signed} onChange={(e) => setSigned(e.target.checked)} /> The supervisor signed the sheet</label>
            {canEdit && s.status !== 'filed' && <button className="lg-btn lg-mt-3" title="Put the rows on the timesheet and file the scan" disabled={busy}
              onClick={() => act(async () => { if (!emp || !period) throw new Error('Choose the employee and the day the period starts.'); return b46Api.fileScan(id, { employeeId: emp, periodStart: period, cells, supervisorSigned: signed }); }, (r: any) => `${r.added} day(s) put on the timesheet and the scan filed on it.${r.skipped.length ? ` ${r.skipped.length} not added: ${r.skipped.map((x: any) => `${x.date} (${x.why})`).join('; ')}` : ''}`)}>File on the timesheet</button>}
          </div>
        </div>
      )}
    </Drawer>
  );
}

/* ---- R1: number formats ------------------------------------------------------- */
export function NumberFormatsPanel({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const load = async () => setRows(await b46Api.numberFormats());
  useEffect(() => { load().catch(() => undefined); }, []);
  const { act, busy, banner } = useAct(load);
  const set = (code: string, patch: any) => setRows((x) => x.map((r) => r.code === code ? { ...r, ...patch } : r));
  return (
    <div className="lg-p-4">
      {banner}
      <div className="lg-fs-md lg-text-muted lg-mb-3">New assessment and property numbers can carry a prefix, a fixed length and a check digit. Numbers already issued, and numbers brought across in a migration, are kept as they are.</div>
      {rows.map((r) => (
        <fieldset key={r.code} disabled={!canEdit} className="lg-b46-fieldset lg-mb-4">
          <h3 className="lg-fs-lg lg-fw-700 lg-mb-2">{r.code === 'assessment' ? 'Assessment numbers' : 'Property numbers'}</h3>
          <label className="lg-flex lg-gap-2 lg-mb-2"><input type="checkbox" checked={!!r.enforce} onChange={(e) => set(r.code, { enforce: e.target.checked })} /> Issue new numbers in this format</label>
          <div className="lg-flex lg-gap-3 lg-wrap">
            <label>Prefix <input className="lg-input" value={r.prefix} onChange={(e) => set(r.code, { prefix: e.target.value })} /></label>
            <label>Length (digits) <input className="lg-input" type="number" value={r.digits} onChange={(e) => set(r.code, { digits: Number(e.target.value) })} /></label>
            <label>Check digit <select className="lg-input" value={r.checkDigit} onChange={(e) => set(r.code, { checkDigit: e.target.value })}><option value="none">None</option><option value="mod10">Mod 10 (Luhn)</option><option value="mod11">Mod 11</option></select></label>
          </div>
          {r.sample && <div className="lg-fs-md lg-mt-2">The 123rd number would be <b>{r.sample}</b>.</div>}
          {canEdit && <button className="lg-btn lg-mt-2" title="Save this format" disabled={busy} onClick={() => act(() => b46Api.saveNumberFormat(r.code, r), () => 'Format saved.')}>Save</button>}
        </fieldset>
      ))}
    </div>
  );
}

/* ---- A1: capital job costs to WIP ----------------------------------------------- */
export function CapitalWipPanel({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [on, setOn] = useState(false);
  const load = async () => { try { setRows(await b46Api.wipJobCosts()); setOn((await b46Api.wipSetting()).capitalToWip); setErr(null); } catch (e: any) { setErr(e?.message || String(e)); } };
  useEffect(() => { load(); }, []);
  const { act, busy, banner } = useAct(load);
  const cols: GridCol[] = [
    { key: 'assetNumber', label: 'Asset' }, { key: 'name', label: 'Name' },
    ...['labour', 'plant', 'stores', 'invoices', 'other', 'total'].map((k) => ({ key: k, label: k === 'total' ? 'To move' : k.charAt(0).toUpperCase() + k.slice(1), align: 'right' as const, render: (r: any) => fmtMoney(r[k]) })),
    { key: 'costSoFar', label: 'Cost so far', align: 'right', render: (r) => fmtMoney(r.costSoFar) },
  ];
  const actions: GridAction[] = canEdit ? [{ label: 'Move to WIP', onClick: (r) => act(() => b46Api.moveWipJobCosts({ assetId: r.assetId }), (x) => `${fmtMoney(x.moved)} moved to ${r.assetNumber}.`) }] : [{ label: 'Filler', onClick: () => undefined, hide: () => true }];
  return (
    <div>
      {banner}
      <div className="lg-fs-md lg-text-muted lg-mb-2">Costs posted to a capital job (labour, plant, stores and supplier invoices) move to the job's work in progress asset: Work in Progress is debited and the expense credited, and the job's own cost reports are unchanged. Capitalise the asset from Work in Progress when it is finished.</div>
      {canEdit && <label className="lg-flex lg-gap-2 lg-mb-2"><input type="checkbox" checked={on} onChange={(e) => act(() => b46Api.saveWipSetting(e.target.checked), (r) => r.capitalToWip ? 'Capital job costs now move by themselves each day.' : 'Capital job costs move only when you press Move.')} /> Move capital job costs to work in progress each day</label>}
      {canEdit && <button className="lg-btn lg-mb-2" title="Move every capital job's posted costs now" disabled={busy} onClick={() => act(() => b46Api.moveWipJobCosts({}), (x) => `${fmtMoney(x.moved)} moved to ${x.assets} asset(s).`)}>Move all now</button>}
      <DataGrid gridId="b46:wip" columns={cols} rows={rows} actions={actions} error={err} empty="No capital job has costs waiting to move. Costs posted to a job of a capital job type, with a work in progress asset named on the job, appear here." />
    </div>
  );
}

/* ---- P6: plant charging basis from a date --------------------------------------- */
export function PlantBasisPanel({ plantId, canEdit }: { plantId: string; canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [basis, setBasis] = useState('hours'); const [from, setFrom] = useState(''); const [note, setNote] = useState('');
  const load = async () => setRows(await b46Api.plantBasis(plantId));
  useEffect(() => { load().catch(() => undefined); }, [plantId]);
  const { act, busy, banner } = useAct(load);
  return (
    <div className="lg-mt-3">
      {banner}
      <div className="lg-fs-sm lg-fw-700 lg-text-muted lg-uppercase lg-mb-1">Charging basis from a date</div>
      {rows.map((r) => <div key={r.id} className="lg-fs-md">From {fmtDate(r.effectiveFrom)}: by {r.basis}{r.note ? ` (${r.note})` : ''}</div>)}
      {canEdit && <div className="lg-flex lg-gap-2 lg-mt-1 lg-wrap">
        <select aria-label="Basis" className="lg-input" value={basis} onChange={(e) => setBasis(e.target.value)}><option value="hours">Hours</option><option value="kilometres">Kilometres</option></select>
        <DateInput aria-label="From" className="lg-input" value={from} onChange={(e: any) => setFrom(e.target.value)} />
        <input aria-label="Note" className="lg-input" placeholder="Why" value={note} onChange={(e) => setNote(e.target.value)} />
        <button className="lg-btn--ghost" title="Charge by this basis from the date" disabled={busy} onClick={() => act(async () => { if (!from) throw new Error('Give the date the basis applies from.'); return b46Api.addPlantBasis(plantId, { basis, effectiveFrom: from, note }); }, () => 'Saved.')}>Add</button>
      </div>}
    </div>
  );
}

/* ---- Changes v11: the approver the requisitioner nominates (where Approval Paths allows it). */
export function NominateApprover({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [people, setPeople] = useState<any[]>([]);
  useEffect(() => { api.orgPeople().then(setPeople).catch(() => setPeople([])); }, []);
  return (
    <div className="lg-mb-2">
      <label className="lg-block lg-fs-md lg-fw-600" htmlFor="b46-nominee">Nominated approver (optional)</label>
      <select id="b46-nominee" className="lg-input" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Route through the structure</option>
        {people.map((p: any) => <option key={p.id} value={p.id}>{p.name || `${p.firstName} ${p.lastName}`}{p.positionTitle ? ` (${p.positionTitle})` : ''}</option>)}
      </select>
      <div className="lg-fs-xs lg-text-muted">Used where the purchase kind in Approval Paths allows a nominee. Over the nominee's purchase limit it goes up the structure to someone whose limit covers it.</div>
    </div>
  );
}

/* ---- C6: lines on the same invoice that are not on any order -------------------- */
export function DirectLines({ lines, onChange }: { lines: any[]; onChange: (l: any[]) => void }) {
  const [ccs, setCcs] = useState<any[]>([]);
  useEffect(() => { api.procCostCentres().then(setCcs).catch(() => setCcs([])); }, []);
  const set = (i: number, patch: any) => onChange(lines.map((l, j) => j === i ? { ...l, ...patch } : l));
  return (
    <div className="lg-mt-3">
      <div className="lg-fs-sm lg-fw-700 lg-text-muted lg-uppercase lg-mb-1">Lines not on an order</div>
      {lines.map((l, i) => (
        <div key={i} className="lg-flex lg-gap-2 lg-mb-1 lg-wrap">
          <input aria-label="Description" className="lg-input lg-flex-2" placeholder="Description" value={l.description || ''} onChange={(e) => set(i, { description: e.target.value })} />
          <input aria-label="Amount (excluding GST)" className="lg-input lg-flex-1" type="number" placeholder="Amount ex GST" value={l.amount ?? ''} onChange={(e) => set(i, { amount: e.target.value })} />
          <input aria-label="Account code" className="lg-input lg-flex-1" placeholder="Account code" value={l.accountCode || ''} onChange={(e) => set(i, { accountCode: e.target.value })} />
          <select aria-label="Cost centre" className="lg-input lg-flex-1" value={l.costCentreId || ''} onChange={(e) => set(i, { costCentreId: e.target.value })}><option value="">Cost centre</option>{ccs.map((c: any) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select>
          <button className="lg-btn--ghost" onClick={() => onChange(lines.filter((_x, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <button className="lg-btn--ghost" onClick={() => onChange([...lines, { description: '', amount: '', accountCode: '', costCentreId: '', taxable: true }])}>Add a line not on an order</button>
    </div>
  );
}
