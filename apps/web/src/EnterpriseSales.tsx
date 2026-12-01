import { useEffect, useState } from 'react';
import { api } from './api';
import { DataGrid, type GridCol } from './DataGrid';
import { Drawer } from './Drawer';
import { DateInput } from './DateInput';
import { RequiredMark, useDialogForm } from './Dialog';
import { CustomerTypeahead, type CustomerPick } from './CustomerTypeahead';
import { fmtDate, fmtMoney, useFlash, StatusChip } from './ui';

/* =============================================================================
 * COUNCIL ENTERPRISE SALES, STAFF SCREENS (build 20a).
 *
 *   Bonded Liquor Store      sales from the bonded store, on trade accounts
 *   Treated Timber Plant     sales from the timber plant
 *   Trade Accounts           the accounts at both, applications from the app,
 *                            and the monthly statement run
 *   Orders for Collection    orders placed (in the app or at the counter),
 *                            made up, collected or cancelled
 *   Enterprise Price Lists   (Setup and Maintenance) each outlet's store in
 *                            Stores and Inventory, and its confirmed prices
 * ===========================================================================*/
const ASTATUS: Record<string, [string, string]> = { pending: ['Waiting for a decision', 'var(--lg-warning)'], open: ['Open', 'var(--lg-success)'], suspended: ['Suspended', 'var(--lg-red-550)'], closed: ['Closed', 'var(--lg-grey-550)'], refused: ['Refused', 'var(--lg-grey-550)'] };
const OSTATUS: Record<string, [string, string]> = { placed: ['Placed', 'var(--lg-warning)'], ready: ['Ready to collect', 'var(--lg-success)'], collected: ['Collected', 'var(--lg-grey-550)'], cancelled: ['Cancelled', 'var(--lg-grey-550)'] };
const lastMonth = () => { const d = new Date(); const p = new Date(d.getFullYear(), d.getMonth() - 1, 1); return `${p.getFullYear()}-${String(p.getMonth() + 1).padStart(2, '0')}`; };

/** Item lines picked from an outlet's confirmed price list. */
function LinePicker({ outlet, lines, onChange }: { outlet: string; lines: Array<{ stockItemId: string; quantity: string }>; onChange: (l: Array<{ stockItemId: string; quantity: string }>) => void }) {
  const [items, setItems] = useState<any[]>([]);
  useEffect(() => { api.entPrices(outlet).then((r: any[]) => setItems(r.filter((p) => p.confirmed && p.priceActive && p.unitPrice != null))).catch(() => setItems([])); }, [outlet]);
  const set = (i: number, k: 'stockItemId' | 'quantity', v: string) => onChange(lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const lt = (q: number, p: any) => { const a = Math.round(q * p.unitPrice * 100) / 100; return a + (p.taxable ? Math.round(a * 10) / 100 : 0); };
  const total = lines.reduce((t, l) => { const p = items.find((x) => x.stockItemId === l.stockItemId); return t + (p ? lt(Number(l.quantity || 0), p) : 0); }, 0);
  return (<>
    <table className="lg-table lg-table--plain"><thead><tr><th>Item</th><th>Quantity</th><th>Total with GST</th><th></th></tr></thead><tbody>
      {lines.map((l, i) => { const p = items.find((x) => x.stockItemId === l.stockItemId); return (<tr key={i}>
        <td><select className="lg-input lg-m-0" aria-label={`Item ${i + 1}`} value={l.stockItemId} onChange={(e) => set(i, 'stockItemId', e.target.value)}><option value="">Choose…</option>{items.map((x) => <option key={x.stockItemId} value={x.stockItemId}>{x.name} ({fmtMoney(x.unitPrice)} {String(x.unit).toUpperCase() === 'EACH' ? 'each' : `per ${String(x.unit).toLowerCase()}`}{x.taxable ? ' plus GST' : ''}, {x.onHand} held){x.tradeOnly ? ', trade only' : ''}</option>)}</select></td>
        <td><input type="number" min={0} step="any" className="lg-input lg-m-0" aria-label={`Quantity ${i + 1}`} value={l.quantity} onChange={(e) => set(i, 'quantity', e.target.value)} /></td>
        <td>{p && l.quantity ? fmtMoney(lt(Number(l.quantity), p)) : ''}</td>
        <td><button type="button" className="lg-linklike" onClick={() => onChange(lines.filter((_, j) => j !== i))}>Remove</button></td></tr>); })}
    </tbody></table>
    <div className="lg-flex lg-gap-3 lg-mt-2"><button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => onChange([...lines, { stockItemId: '', quantity: '' }])}>Add an item</button><strong>Total {fmtMoney(total)}</strong></div>
    {items.length === 0 && <p className="lg-text-muted">No item at this outlet has a confirmed price yet. Prices are set under Setup and Maintenance, Enterprise Price Lists.</p>}
  </>);
}

export function EnterpriseOutlet({ outlet, canEdit }: { outlet: string; canEdit: boolean }) {
  const form = useDialogForm();
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<string | null>(null);
  const [selling, setSelling] = useState(false); const [accs, setAccs] = useState<any[]>([]); const [acc, setAcc] = useState(''); const [cust, setCust] = useState<CustomerPick | null>(null);
  const [lines, setLines] = useState<Array<{ stockItemId: string; quantity: string }>>([{ stockItemId: '', quantity: '' }]); const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.entSales(outlet).then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, [outlet]); // eslint-disable-line react-hooks/exhaustive-deps
  const start = () => { api.entAccounts(outlet).then((r: any[]) => setAccs(r.filter((a) => a.status === 'open'))).catch(() => setAccs([])); setAcc(''); setCust(null); setLines([{ stockItemId: '', quantity: '' }]); setSelling(true); };
  async function sell() {
    setBusy(true);
    try { const r: any = await api.entSell(outlet, { tradeAccountId: acc || null, customerId: acc ? null : cust?.customerId || null, lines: lines.filter((l) => l.stockItemId).map((l) => ({ stockItemId: l.stockItemId, quantity: Number(l.quantity) })) });
      setFlash(`Sale ${r.saleNumber} for ${fmtMoney(r.total)} recorded. ${r.tradeAccountId ? 'It goes on the next statement.' : `Invoice ${r.invoiceNumber} raised.`} The stock is issued from the store (${r.issueNumber}).`); setSelling(false); load(); }
    catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); }
  }
  const cols: GridCol[] = [
    { key: 'saleNumber', label: 'Reference' }, { key: 'saleDate', label: 'Date', render: (r) => fmtDate(r.saleDate) }, { key: 'customerName', label: 'Customer' },
    { key: 'accountNumber', label: 'Trade account' }, { key: 'total', label: 'Total', align: 'right', render: (r) => fmtMoney(r.total) },
    { key: 'statementMonth', label: 'Charged', render: (r) => (r.statementMonth ? `Statement ${r.statementMonth}` : r.charged ? 'Invoiced' : 'Next statement'), value: (r) => r.statementMonth || '' },
  ];
  return (<>
    {flashRegion}
    <DataGrid gridId={`ent-sales-${outlet}`} columns={cols} rows={rows} error={err} actions={[{ label: 'Open', onClick: (r) => setOpen(r.id) }]} onRowClick={(r) => setOpen(r.id)}
      createLabel={canEdit ? 'Make a sale' : undefined} onCreate={canEdit ? start : undefined} empty={<div className="lg-text-muted">No sales yet.</div>} />
    {selling && <Drawer title="Make a sale" width={760} onClose={() => setSelling(false)} footer={<><button className="lg-btn--ghost" onClick={() => setSelling(false)}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(sell, { busy })} className="lg-btn">Record the sale</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('a')}>Trade account</label><select id={form.id('a')} className="lg-input" value={acc} onChange={(e) => setAcc(e.target.value)}><option value="">None (charge the customer now)</option>{accs.map((a) => <option key={a.id} value={a.id}>{a.businessName} ({a.accountNumber})</option>)}</select>
      {!acc && <><label className="lg-label lg-mt-2">Customer</label><CustomerTypeahead value={cust} onChange={setCust} placeholder="Search customers…" /></>}
      <span hidden {...form.require('who', 'A trade account or a customer', acc || cust?.customerId || '')} />
      <h3 className="lg-mt-3">Items</h3><LinePicker outlet={outlet} lines={lines} onChange={setLines} />
      <span hidden {...form.require('l', 'At least one item', lines.some((l) => l.stockItemId && Number(l.quantity) > 0) ? 'y' : '')} />
    </Drawer>}
    {open && <SaleDrawer id={open} onClose={() => setOpen(null)} />}
  </>);
}

function SaleDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const [s, setS] = useState<any>(null); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.entSale(id).then(setS).catch((e: any) => setErr(String(e?.message || e))); }, [id]);
  return (<Drawer title={s ? `Sale ${s.saleNumber}` : 'Sale'} width={640} onClose={onClose} footer={<button className="lg-btn--ghost" onClick={onClose}>Close</button>}>
    {err && <div className="lg-err" role="alert">{err}</div>}
    {s && <><table className="lg-table lg-table--plain lg-mb-3"><tbody><tr><th>Customer</th><td>{s.customerName}</td></tr><tr><th>Date</th><td>{fmtDate(s.saleDate)}</td></tr>
      <tr><th>Charged</th><td>{s.invoiceNumber ? `Invoice ${s.invoiceNumber}${s.statementMonth ? ` (statement ${s.statementMonth})` : ''}` : 'On the next statement'}</td></tr><tr><th>Stock issue</th><td>{s.issueNumber}</td></tr></tbody></table>
      <table className="lg-table lg-table--plain"><thead><tr><th>Item</th><th>Quantity</th><th>Price before GST</th><th>Total with GST</th></tr></thead><tbody>{s.lines.map((l: any, i: number) => <tr key={i}><td>{l.name}</td><td>{l.quantity}</td><td>{fmtMoney(l.unitPrice)}</td><td>{fmtMoney(l.lineTotal)}</td></tr>)}<tr><th colSpan={3}>Total</th><th>{fmtMoney(s.total)}</th></tr></tbody></table></>}
  </Drawer>);
}

export function TradeAccounts({ canEdit, canRegister }: { canEdit: boolean; canRegister: boolean }) {
  const form = useDialogForm();
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false); const [f, setF] = useState<Record<string, string>>({ outletCode: '' }); const [cust, setCust] = useState<CustomerPick | null>(null); const [lics, setLics] = useState<any[]>([]); const [busy, setBusy] = useState(false);
  const [month, setMonth] = useState(lastMonth());
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.entAccounts().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  useEffect(() => { if (adding && f.outletCode === 'bonded_store') api.liqList().then((r: any[]) => setLics(r.filter((l) => l.status === 'current'))).catch(() => setLics([])); }, [adding, f.outletCode]);
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  async function add() { setBusy(true); try { const r: any = await api.entOpenAccount({ ...f, customerId: cust?.customerId || null }); setFlash(`Trade account ${r.accountNumber} opened for ${r.businessName}.`); setAdding(false); setF({ outletCode: '' }); setCust(null); load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  async function statements() { try { const r: any = await api.entStatements({ month }); setFlash(r.statements ? `${r.statements} statement${r.statements === 1 ? '' : 's'} for ${month} raised, ${fmtMoney(r.total)} in all.` : `Nothing was waiting to go on a statement for ${month}.`); load(); } catch (e: any) { setErr(String(e?.message || e)); } }
  const cols: GridCol[] = [
    { key: 'accountNumber', label: 'Reference' }, { key: 'businessName', label: 'Business' }, { key: 'outlet', label: 'Enterprise' }, { key: 'licenceNumber', label: 'Liquor licence' },
    { key: 'unbilled', label: 'Next statement', align: 'right', render: (r) => fmtMoney(r.unbilled) }, { key: 'creditLimit', label: 'Credit limit', align: 'right', render: (r) => (r.creditLimit == null ? '' : fmtMoney(r.creditLimit)) },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={(ASTATUS[r.status] || [r.status])[0]} color={(ASTATUS[r.status] || ['', 'var(--lg-grey-550)'])[1]} />, value: (r) => r.status },
  ];
  return (<>
    {flashRegion}
    {canEdit && <div className="lg-flex lg-gap-2 lg-mb-3"><label className="lg-label lg-m-0" htmlFor="ent-month">Statement month</label><input id="ent-month" type="month" className="lg-input lg-m-0" value={month} onChange={(e) => setMonth(e.target.value)} /><button className="lg-btn--ghost" onClick={statements}>Run the statements</button></div>}
    <DataGrid gridId="ent-accounts" columns={cols} rows={rows} error={err} actions={[{ label: 'Open', onClick: (r) => setOpen(r.id) }]} onRowClick={(r) => setOpen(r.id)}
      createLabel={canEdit ? 'Open a trade account' : undefined} onCreate={canEdit ? () => setAdding(true) : undefined} empty={<div className="lg-text-muted">No trade accounts yet.</div>} />
    {adding && <Drawer title="Open a trade account" width={660} onClose={() => setAdding(false)} footer={<><button className="lg-btn--ghost" onClick={() => setAdding(false)}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(add, { busy })} className="lg-btn">Open</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('o')}>Enterprise<RequiredMark /></label><select {...form.require('o', 'Enterprise', f.outletCode)} className="lg-input" value={f.outletCode} onChange={(e) => set('outletCode', e.target.value)}><option value="">Choose…</option><option value="bonded_store">Bonded liquor store</option><option value="timber_plant">Treated timber plant</option></select>
      <label className="lg-label">Customer</label><CustomerTypeahead value={cust} onChange={setCust} placeholder="Search customers…" />
      <label className="lg-label lg-mt-2" htmlFor={form.id('b')}>Business name</label><input id={form.id('b')} className="lg-input" value={f.businessName || ''} onChange={(e) => set('businessName', e.target.value)} placeholder={cust?.customerName || ''} />
      {f.outletCode === 'bonded_store' && <><label className="lg-label" htmlFor={form.id('l')}>Liquor licence<RequiredMark /></label><select {...form.require('l', 'Liquor licence', f.liqLicenceId || '')} className="lg-input" value={f.liqLicenceId || ''} onChange={(e) => set('liqLicenceId', e.target.value)}><option value="">Choose…</option>{lics.map((l) => <option key={l.id} value={l.id}>{l.licenceNumber}, {l.premises} ({l.licenseeName})</option>)}</select></>}
      <label className="lg-label" htmlFor={form.id('cl')}>Credit limit</label><input id={form.id('cl')} type="number" min={0} className="lg-input" value={f.creditLimit || ''} onChange={(e) => set('creditLimit', e.target.value)} />
    </Drawer>}
    {open && <AccountDrawer id={open} canRegister={canRegister} onClose={() => { setOpen(null); load(); }} />}
  </>);
}

function AccountDrawer({ id, canRegister, onClose }: { id: string; canRegister: boolean; onClose: () => void }) {
  const form = useDialogForm();
  const [a, setA] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [act, setAct] = useState(false); const [f, setF] = useState<Record<string, string>>({}); const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.entAccount(id).then((r: any) => { setA(r); setF({ status: '', creditLimit: r.creditLimit == null ? '' : String(r.creditLimit) }); }).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  async function save() { setBusy(true); try { await api.entAccountStatus(id, { status: f.status, note: f.note, creditLimit: f.creditLimit }); setFlash('Saved.'); setAct(false); await load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  const footer = !act ? <><button className="lg-btn--ghost" onClick={onClose}>Close</button>{canRegister && a && <button className="lg-btn" onClick={() => setAct(true)}>{a.status === 'pending' ? 'Decide…' : 'Change status or limit'}</button>}</>
    : <><button className="lg-btn--ghost" onClick={() => setAct(false)}>Back</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">Save</button></>;
  return (<Drawer title={a ? `${a.businessName} · ${a.accountNumber}` : 'Trade account'} width={720} onClose={onClose} footer={footer}>
    {flashRegion}{err && <div className="lg-err" role="alert">{err}</div>}{form.banner}
    {a && !act && <><table className="lg-table lg-table--plain lg-mb-3"><tbody><tr><th>Enterprise</th><td>{a.outlet}</td></tr><tr><th>Status</th><td>{(ASTATUS[a.status] || [a.status])[0]}{a.statusNote ? `: ${a.statusNote}` : ''}{a.appliedInApp ? ' (applied in the resident app)' : ''}</td></tr>
      {a.licenceNumber && <tr><th>Liquor licence</th><td>{a.licenceNumber} ({a.licenceStatus})</td></tr>}<tr><th>Credit limit</th><td>{a.creditLimit == null ? 'None' : fmtMoney(a.creditLimit)}</td></tr><tr><th>On the next statement</th><td>{fmtMoney(a.unbilled)}</td></tr></tbody></table>
      <h3>Sales</h3>{a.sales.length === 0 ? <p className="lg-text-muted">None yet.</p> : <table className="lg-table lg-table--plain"><thead><tr><th>Sale</th><th>Date</th><th>Total</th><th>Statement</th></tr></thead><tbody>{a.sales.map((s: any) => <tr key={s.id}><td>{s.saleNumber}</td><td>{fmtDate(s.saleDate)}</td><td>{fmtMoney(s.total)}</td><td>{s.statementMonth ? `${s.statementMonth} (${s.invoiceNumber})` : 'Next'}</td></tr>)}</tbody></table>}</>}
    {a && act && <><label className="lg-label" htmlFor={form.id('s')}>Status<RequiredMark /></label><select {...form.require('s', 'Status', f.status || '')} className="lg-input" value={f.status || ''} onChange={(e) => setF((p) => ({ ...p, status: e.target.value }))}><option value="">Choose…</option><option value="open">Open</option>{a.status === 'pending' && <option value="refused">Refused</option>}<option value="suspended">Suspended</option><option value="closed">Closed</option></select>
      <label className="lg-label" htmlFor={form.id('cl')}>Credit limit</label><input id={form.id('cl')} type="number" min={0} className="lg-input" value={f.creditLimit || ''} onChange={(e) => setF((p) => ({ ...p, creditLimit: e.target.value }))} />
      <label className="lg-label" htmlFor={form.id('n')}>Reason (the account holder is told)</label><textarea id={form.id('n')} className="lg-input" value={f.note || ''} onChange={(e) => setF((p) => ({ ...p, note: e.target.value }))} /></>}
  </Drawer>);
}

export function EnterpriseOrders({ canEdit }: { canEdit: boolean }) {
  const form = useDialogForm();
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false); const [cust, setCust] = useState<CustomerPick | null>(null); const [wanted, setWanted] = useState(''); const [note, setNote] = useState('');
  const [lines, setLines] = useState<Array<{ stockItemId: string; quantity: string }>>([{ stockItemId: '', quantity: '' }]); const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.entOrders().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  async function add() { setBusy(true); try { const r: any = await api.entPlaceOrder({ outletCode: 'timber_plant', customerId: cust?.customerId || null, wantedBy: wanted || null, note, lines: lines.filter((l) => l.stockItemId).map((l) => ({ stockItemId: l.stockItemId, quantity: Number(l.quantity) })) }); setFlash(`Order ${r.orderNumber} placed.`); setAdding(false); load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  const cols: GridCol[] = [
    { key: 'orderNumber', label: 'Reference' }, { key: 'outlet', label: 'Enterprise' }, { key: 'customerName', label: 'Customer' }, { key: 'wantedBy', label: 'Wanted by', render: (r) => fmtDate(r.wantedBy) },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={(OSTATUS[r.status] || [r.status])[0]} color={(OSTATUS[r.status] || ['', 'var(--lg-grey-550)'])[1]} />, value: (r) => r.status },
  ];
  return (<>
    {flashRegion}
    <DataGrid gridId="ent-orders" columns={cols} rows={rows} error={err} actions={[{ label: 'Open', onClick: (r) => setOpen(r.id) }]} onRowClick={(r) => setOpen(r.id)}
      createLabel={canEdit ? 'Place a timber order' : undefined} onCreate={canEdit ? () => { setCust(null); setWanted(''); setNote(''); setLines([{ stockItemId: '', quantity: '' }]); setAdding(true); } : undefined} empty={<div className="lg-text-muted">No orders yet.</div>} />
    {adding && <Drawer title="Place a timber order" width={760} onClose={() => setAdding(false)} footer={<><button className="lg-btn--ghost" onClick={() => setAdding(false)}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(add, { busy })} className="lg-btn">Place the order</button></>}>
      {form.banner}
      <label className="lg-label">Customer<RequiredMark /></label><CustomerTypeahead value={cust} onChange={setCust} placeholder="Search customers…" /><span hidden {...form.require('c', 'Customer', cust?.customerId || '')} />
      <label className="lg-label lg-mt-2" htmlFor={form.id('w')}>Wanted by</label><DateInput id={form.id('w')} type="date" className="lg-input" value={wanted} onChange={(e) => setWanted(e.target.value)} />
      <h3 className="lg-mt-3">Items</h3><LinePicker outlet="timber_plant" lines={lines} onChange={setLines} />
      <span hidden {...form.require('l', 'At least one item', lines.some((l) => l.stockItemId && Number(l.quantity) > 0) ? 'y' : '')} />
      <label className="lg-label" htmlFor={form.id('n')}>Note</label><textarea id={form.id('n')} className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} />
    </Drawer>}
    {open && <OrderDrawer id={open} canEdit={canEdit} onClose={() => { setOpen(null); load(); }} />}
  </>);
}

function OrderDrawer({ id, canEdit, onClose }: { id: string; canEdit: boolean; onClose: () => void }) {
  const form = useDialogForm();
  const [o, setO] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [act, setAct] = useState(''); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.entOrder(id).then(setO).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (fn: () => Promise<any>, msg: string) => { setBusy(true); try { await fn(); setFlash(msg); setAct(''); setNote(''); await load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } };
  const doIt: Record<string, () => Promise<void>> = {
    ready: () => run(() => api.entOrderReady(id, { note }), 'Marked ready to collect.'),
    cancel: () => run(() => api.entCancelOrder(id, { note }), 'Cancelled. The customer is told why.'),
  };
  const footer = !act ? <>
    <button className="lg-btn--ghost" onClick={onClose}>Close</button>
    {canEdit && ['placed', 'ready'].includes(o?.status) && <button className="lg-btn--ghost" onClick={() => setAct('cancel')}>Cancel the order…</button>}
    {canEdit && o?.status === 'placed' && <button className="lg-btn" onClick={() => setAct('ready')}>Ready to collect…</button>}
    {canEdit && o?.status === 'ready' && <button className="lg-btn" onClick={() => run(() => api.entCollect(id), 'Collected. The stock is issued and the sale charged.')}>Collected</button>}
  </> : <><button className="lg-btn--ghost" onClick={() => setAct('')}>Back</button>{form.whyDisabled}<button {...form.saveButton(doIt[act], { busy })} className="lg-btn">{act === 'ready' ? 'Mark ready' : 'Cancel the order'}</button></>;
  return (<Drawer title={o ? `Order ${o.orderNumber} · ${o.customerName}` : 'Order'} width={680} onClose={onClose} footer={footer}>
    {flashRegion}{err && <div className="lg-err" role="alert">{err}</div>}{form.banner}
    {o && !act && <><table className="lg-table lg-table--plain lg-mb-3"><tbody><tr><th>Enterprise</th><td>{o.outlet}</td></tr><tr><th>Status</th><td>{(OSTATUS[o.status] || [o.status])[0]}{o.statusNote ? `: ${o.statusNote}` : ''}{o.placedInApp ? ' (placed in the resident app)' : ''}</td></tr>
      {o.wantedBy && <tr><th>Wanted by</th><td>{fmtDate(o.wantedBy)}</td></tr>}{o.note && <tr><th>Note</th><td>{o.note}</td></tr>}</tbody></table>
      <table className="lg-table lg-table--plain"><thead><tr><th>Item</th><th>Quantity</th><th>Estimate</th></tr></thead><tbody>{o.lines.map((l: any, i: number) => <tr key={i}><td>{l.name}</td><td>{l.quantity} {l.unit}</td><td>{l.lineTotal == null ? '' : fmtMoney(l.lineTotal)}</td></tr>)}<tr><th colSpan={2}>Estimate</th><th>{fmtMoney(o.estimate)}</th></tr></tbody></table></>}
    {act === 'ready' && <><label className="lg-label" htmlFor={form.id('n')}>Note for the customer (for example where to collect)</label><textarea id={form.id('n')} className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} /></>}
    {act === 'cancel' && <><label className="lg-label" htmlFor={form.id('n')}>Why<RequiredMark /></label><textarea {...form.require('n', 'Why', note)} className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} /></>}
  </Drawer>);
}

export function EnterprisePrices({ canConfig }: { canConfig: boolean }) {
  const [outlets, setOutlets] = useState<any[]>([]); const [code, setCode] = useState('bonded_store'); const [rows, setRows] = useState<any[]>([]); const [stores, setStores] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null); const [draft, setDraft] = useState<Record<string, string>>({});
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => { api.entOutlets().then(setOutlets).catch((e: any) => setErr(String(e?.message || e))); api.entPrices(code).then(setRows).catch((e: any) => setErr(String(e?.message || e))); };
  useEffect(() => { setDraft({}); load(); }, [code]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api.stkLocations().then((r: any[]) => setStores(r || [])).catch(() => setStores([])); }, []);
  const o = outlets.find((x) => x.code === code);
  const act = async (fn: () => Promise<any>, msg: string, key?: string) => { try { await fn(); setFlash(msg); if (key) setDraft((d) => { const n = { ...d }; delete n[key]; return n; }); load(); } catch (e: any) { setErr(String(e?.message || e)); } };
  return (<>
    {flashRegion}{err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    <p className="lg-fs-md lg-mt-0">Each enterprise sells from a store in Stores and Inventory, where its stock is received and counted. Set the store, then the selling price of each item it holds. A price is used only once the council confirms it.</p>
    <label className="lg-label" htmlFor="ent-outlet">Enterprise</label><select id="ent-outlet" className="lg-input" value={code} onChange={(e) => setCode(e.target.value)}>{outlets.map((x) => <option key={x.code} value={x.code}>{x.label}</option>)}</select>
    {o && <><label className="lg-label" htmlFor="ent-store">Store in Stores and Inventory</label>
      <select id="ent-store" className="lg-input" disabled={!canConfig} value={o.stockLocationId || ''} onChange={(e) => act(() => api.entSaveOutlet(code, { stockLocationId: e.target.value || null, statementTermsDays: o.statementTermsDays }), 'Store set.')}><option value="">Not set</option>{stores.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}</select></>}
    <table className="lg-table lg-table--plain lg-mt-3"><thead><tr><th>Item</th><th>Held</th><th>Price before GST</th><th>Trade only</th><th>Confirmed</th><th></th></tr></thead>
      <tbody>{rows.map((r) => { const k = r.stockItemId; return (<tr key={k}><td>{r.name} ({r.itemNumber})</td><td>{r.onHand} {r.unit}</td>
        <td>{canConfig ? <input type="number" min={0} step="0.01" className="lg-input lg-m-0" aria-label={`${r.name} price`} value={draft[k] ?? (r.unitPrice ?? '')} onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))} /> : (r.unitPrice == null ? 'Not set' : fmtMoney(r.unitPrice))}</td>
        <td>{canConfig ? <input type="checkbox" aria-label={`${r.name} trade only`} checked={!!r.tradeOnly} onChange={(e) => act(() => api.entSavePrice(code, k, { unitPrice: r.unitPrice, taxable: r.taxable, tradeOnly: e.target.checked }), 'Saved.')} /> : (r.tradeOnly ? 'Yes' : '')}</td>
        <td>{r.confirmed ? 'Yes' : 'No'}</td>
        <td>{canConfig && <span className="lg-flex lg-gap-2">{draft[k] != null && <button className="lg-btn--ghost lg-btn--sm" onClick={() => act(() => api.entSavePrice(code, k, { unitPrice: draft[k], taxable: r.taxable, tradeOnly: r.tradeOnly }), `${r.name} saved. Confirm it before it is used.`, k)}>Save</button>}{!r.confirmed && r.unitPrice != null && draft[k] == null && <button className="lg-btn lg-btn--sm" onClick={() => act(() => api.entConfirmPrice(code, k), `${r.name} confirmed.`)}>Confirm</button>}</span>}</td></tr>); })}</tbody></table>
    {o && !o.stockLocationId && <p className="lg-text-muted">Choose the store above to list the items it holds.</p>}
  </>);
}
