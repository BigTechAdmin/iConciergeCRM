import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtMoney } from './ui';
import { DateInput } from './DateInput';
import './styles/screens/batch2.css';

/* =============================================================================
 * PROCUREMENT: RFQs, PANELS, MATCHING, KPIs, CLAIMS AND REPORTS (M09)
 *
 *   RfqPanel         items, weighted criteria, invite by hand or from a panel,
 *                    price and score quotes, the evaluation against the
 *                    purchasing policy, and the winner into a purchase order
 *   PanelsPanel      pre-qualified supplier panels and the quote bands
 *   MatchPanel       one invoice against lines of several orders, with an
 *                    authorised correction of account or GST
 *   KpiPanel         a contract's own KPIs and results by period
 *   ClaimsPanel      approved expense claims passed to accounts payable
 *   ProcReportsPanel retrospective orders, variance, orders with invoices,
 *                    open orders, GRNI, by job or RFT, conflict declarations
 * ========================================================================== */
const today = () => new Date().toISOString().slice(0, 10);
const fyStart = () => { const n = new Date(); return `${n.getMonth() >= 6 ? n.getFullYear() : n.getFullYear() - 1}-07-01`; };
const num = (v: any) => <td className="lg-td lg-text-right" >{fmtMoney(v || 0)}</td>;

function useAct(load: () => Promise<void>) {
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => {
    setBusy(true); setErr(null); setMsg(null);
    try { const r = await fn(); setMsg(ok(r)); await load(); return r; } catch (e: any) { setErr(e.message || String(e)); return null; } finally { setBusy(false); }
  };
  const banner = <>{msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}{err && <div className="lg-err" role="alert">{err}</div>}</>;
  return { act, busy, banner, setErr };
}

export function RfqPanel({ canEdit }: { canEdit: boolean }) {
  const [tenders, setTenders] = useState<any[]>([]);
  const [panels, setPanels] = useState<any[]>([]);
  const [creditors, setCreditors] = useState<any[]>([]);
  const [id, setId] = useState('');
  const [ev, setEv] = useState<any>(null);
  const [detail, setDetail] = useState<any>({ lines: [], criteria: [] });
  const [inv, setInv] = useState<any>({ panelId: '', creditorIds: [] as string[] });
  const [scores, setScores] = useState<Record<string, any>>({});
  const [reason, setReason] = useState('');
  const load = async () => { setTenders(await api.procTenders()); if (id) { const e = await api.procEvaluation(id); setEv(e); setDetail({ lines: e.lines || [], criteria: e.criteria || [] }); } };
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); api.procPanels().then(setPanels).catch(() => undefined); api.procCreditors().then(setCreditors).catch(() => undefined); }, []);
  useEffect(() => { setEv(null); if (id) load().catch(() => undefined); }, [id]);
  const setLine = (i: number, p: any) => setDetail({ ...detail, lines: detail.lines.map((l: any, j: number) => j === i ? { ...l, ...p } : l) });
  const setCrit = (i: number, p: any) => setDetail({ ...detail, criteria: detail.criteria.map((l: any, j: number) => j === i ? { ...l, ...p } : l) });
  return (
    <div>
      {banner}
      <div className="lg-procurement-extras__box">
        <h3 className="lg-procurement-extras__h3">Request for quote</h3>
        <div className="lg-hint lg-mb-2" >Raise the request under Tenders and Quotes, then set it up and evaluate it here.</div>
        <label className="lg-label lg-procurement-extras__max-width-460px">Request<select className="lg-input" value={id} onChange={(e) => setId(e.target.value)}><option value="">Choose…</option>{tenders.map((t) => <option key={t.id} value={t.id}>{t.tenderNumber} {t.title} ({t.status})</option>)}</select></label>
        {ev && <>
          {ev.band && <div className="lg-fs-md lg-mt-2">Policy band: {ev.band.description}. {ev.policy ? (ev.policy.meets ? 'The quotes received meet it.' : `${ev.policy.quotesReceived} conforming quote(s) received; the policy asks for ${ev.policy.tenderRequired ? 'a public tender' : ev.policy.quotesRequired}.`) : ''}</div>}
          <div className="lg-fw-600 lg-fs-md lg-mt-3">Items</div>
          {detail.lines.map((l: any, i: number) => <div key={i} className="lg-flex lg-gap-2 lg-mt-1 lg-wrap">
            <input aria-label="Item" className="lg-input lg-procurement-extras__width-260px" value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} />
            <input aria-label="Quantity" className="lg-input lg-procurement-extras__width-70px" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} />
            <input aria-label="Unit" className="lg-input lg-procurement-extras__width-70px" value={l.unit || ''} onChange={(e) => setLine(i, { unit: e.target.value })} />
            <input aria-label="Account" placeholder="Account" className="lg-input lg-procurement-extras__width-90px" value={l.accountCode || ''} onChange={(e) => setLine(i, { accountCode: e.target.value })} />
          </div>)}
          <div className="lg-fw-600 lg-fs-md lg-mt-3">Criteria (weights add to 100)</div>
          {detail.criteria.map((k: any, i: number) => <div key={i} className="lg-flex lg-gap-2 lg-mt-1">
            <input aria-label="Criterion" className="lg-input lg-procurement-extras__width-220px" value={k.name} onChange={(e) => setCrit(i, { name: e.target.value })} />
            <input aria-label="Weight" className="lg-input lg-procurement-extras__width-70px" value={k.weight} onChange={(e) => setCrit(i, { weight: e.target.value })} />
          </div>)}
          {canEdit && ev.status !== 'awarded' && <div className="lg-flex lg-gap-2 lg-mt-2 lg-wrap">
            <button type="button" className="lg-btn--ghost" onClick={() => setDetail({ ...detail, lines: [...detail.lines, { description: '', quantity: 1, unit: '' }] })}>Add item</button>
            <button type="button" className="lg-btn--ghost" onClick={() => setDetail({ ...detail, criteria: [...detail.criteria, { name: '', weight: 0 }] })}>Add criterion</button>
            <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.procSaveRfq(id, { lines: detail.lines, criteria: detail.criteria.map((k: any) => ({ ...k, weight: Number(k.weight) })) }), () => 'Saved.')}>Save</button>
          </div>}
          {canEdit && ev.status !== 'awarded' && <div className="lg-flex lg-gap-2 lg-mt-3 lg-wrap lg-items-end">
            <label className="lg-label">Invite a panel<select className="lg-input" value={inv.panelId} onChange={(e) => setInv({ ...inv, panelId: e.target.value })}><option value="">None</option>{panels.filter((p) => p.isActive).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
            <label className="lg-label">Or a supplier<select className="lg-input" value="" onChange={(e) => e.target.value && setInv({ ...inv, creditorIds: [...new Set([...inv.creditorIds, e.target.value])] })}><option value="">Add…</option>{creditors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
            <span className="lg-fs-md">{inv.creditorIds.map((cid: string) => creditors.find((c) => c.id === cid)?.name).join(', ')}</span>
            <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.procInviteRfq(id, inv), (r) => `${r.invited} invited; emailed ${r.emailed.length}.${r.noEmail.length ? ` No email for ${r.noEmail.join(', ')}.` : ''}`)}>Invite and send</button>
          </div>}
          {ev.invites?.length > 0 && <div className="lg-hint lg-mt-1" >Invited: {ev.invites.map((i: any) => `${i.name}${i.sentAt ? ' (sent)' : ''}`).join(', ')}.</div>}
          <div className="lg-fw-600 lg-fs-md lg-mt-3">Quotes, ranked</div>
          <table className="lg-table"><thead><tr>{['Rank', 'Supplier', 'Price', 'Score', ...(detail.criteria || []).map((k: any) => k.name), 'Prices per item', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
            <tbody>{(ev.responses || []).map((r: any) => { const sc = scores[r.id] || { scores: r.scores || {}, prices: '' }; return <tr key={r.id}><td className="lg-td">{r.rank}</td><td className="lg-td">{r.supplier}</td>{num(r.amount)}<td className="lg-td">{r.weightedScore ?? ''}</td>
              {(detail.criteria || []).map((k: any) => <td key={k.name} className="lg-td"><input aria-label={`${k.name} for ${r.supplier}`} className="lg-input lg-procurement-extras__width-56px" value={sc.scores[k.name] ?? ''} onChange={(e) => setScores({ ...scores, [r.id]: { ...sc, scores: { ...sc.scores, [k.name]: e.target.value } } })} /></td>)}
              <td className="lg-td"><input aria-label={`Prices from ${r.supplier}`} placeholder="300, 900" className="lg-input lg-procurement-extras__width-120px" value={sc.prices} onChange={(e) => setScores({ ...scores, [r.id]: { ...sc, prices: e.target.value } })} /></td>
              <td className="lg-td">{canEdit && ev.status !== 'awarded' && <><button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.procScoreResponse(r.id, { scores: Object.fromEntries(Object.entries(sc.scores).map(([k, v]) => [k, Number(v)])), linePrices: sc.prices ? String(sc.prices).split(/[,\s]+/).filter(Boolean).map(Number) : undefined }), () => 'Scored.')}>Score</button>
                <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.procRfqToPo(id, { responseId: r.id, overrideReason: reason || undefined }), (x) => `Order ${x.poNumber} drafted for ${fmtMoney(x.total)}.`)}>Accept</button></>}</td></tr>; })}</tbody></table>
          {canEdit && ev.policy && !ev.policy.meets && ev.status !== 'awarded' && <label className="lg-label lg-mt-2" >Reason to proceed outside the policy<input className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)} /></label>}
          {ev.poNumber && <div className="lg-fs-md lg-mt-2">Turned into purchase order {ev.poNumber}.</div>}
        </>}
      </div>
    </div>
  );
}

export function PanelsPanel({ canEdit }: { canEdit: boolean }) {
  const [panels, setPanels] = useState<any[]>([]);
  const [bands, setBands] = useState<any[]>([]);
  const [creditors, setCreditors] = useState<any[]>([]);
  const [p, setP] = useState<any>({ name: '', serviceType: '', startsOn: '', endsOn: '', memberIds: [] as string[] });
  const load = async () => { setPanels(await api.procPanels()); setBands(await api.procBands()); };
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); api.procCreditors().then(setCreditors).catch(() => undefined); }, []);
  const setBand = (i: number, patch: any) => setBands(bands.map((b, j) => j === i ? { ...b, ...patch } : b));
  return (
    <div>
      {banner}
      <div className="lg-procurement-extras__box">
        <h3 className="lg-procurement-extras__h3">Supplier panels</h3>
        <table className="lg-table"><thead><tr>{['Panel', 'Service', 'Term', 'Members'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{panels.map((x) => <tr key={x.id}><td className="lg-td">{x.name}</td><td className="lg-td">{x.serviceType}</td><td className="lg-td">{x.startsOn ? String(x.startsOn).slice(0, 10) : ''} to {x.endsOn ? String(x.endsOn).slice(0, 10) : ''}</td><td className="lg-td">{x.members.map((m: any) => m.name).join(', ')}</td></tr>)}</tbody></table>
        {canEdit && <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label">Name<input className="lg-input" value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} /></label>
          <label className="lg-label">Service type<input className="lg-input" value={p.serviceType} onChange={(e) => setP({ ...p, serviceType: e.target.value })} /></label>
          <label className="lg-label">From<DateInput type="date" className="lg-input" value={p.startsOn} onChange={(e) => setP({ ...p, startsOn: e.target.value })} /></label>
          <label className="lg-label">To<DateInput type="date" className="lg-input" value={p.endsOn} onChange={(e) => setP({ ...p, endsOn: e.target.value })} /></label>
          <label className="lg-label">Add member<select className="lg-input" value="" onChange={(e) => e.target.value && setP({ ...p, memberIds: [...new Set([...p.memberIds, e.target.value])] })}><option value="">Choose…</option>{creditors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <span className="lg-fs-md">{p.memberIds.map((m: string) => creditors.find((c) => c.id === m)?.name).join(', ')}</span>
          <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.procSavePanel(p), () => `${p.name} saved.`)}>Save panel</button>
        </div>}
      </div>
      <div className="lg-procurement-extras__box">
        <h3 className="lg-procurement-extras__h3">Quote bands from the purchasing policy</h3>
        <div className="lg-hint lg-mb-2" >Seeded with the WA tender threshold of $250,000 and a typical policy below it. Confirm these against the council's own policy.</div>
        {bands.map((b, i) => <div key={i} className="lg-flex lg-gap-2 lg-mt-1 lg-wrap lg-items-center">
          <input aria-label="From value" className="lg-input lg-procurement-extras__width-110px" value={b.fromValue} onChange={(e) => setBand(i, { fromValue: e.target.value })} />
          <input aria-label="Quotes required" className="lg-input lg-procurement-extras__width-60px" value={b.minQuotes} onChange={(e) => setBand(i, { minQuotes: e.target.value })} />
          <label className="lg-fs-md"><input type="checkbox" checked={!!b.tender} onChange={(e) => setBand(i, { tender: e.target.checked })} /> Tender</label>
          <input aria-label="Description" className="lg-input lg-procurement-extras__width-340px" value={b.description} onChange={(e) => setBand(i, { description: e.target.value })} />
        </div>)}
        {canEdit && <div className="lg-flex lg-gap-2 lg-mt-2">
          <button type="button" className="lg-btn--ghost" onClick={() => setBands([...bands, { fromValue: '', minQuotes: 1, written: true, tender: false, description: '' }])}>Add band</button>
          <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.procSaveBands(bands.map((b) => ({ ...b, fromValue: Number(b.fromValue), minQuotes: Number(b.minQuotes) }))), () => 'Bands saved.')}>Save bands</button>
        </div>}
      </div>
    </div>
  );
}

export function MatchPanel({ canEdit }: { canEdit: boolean }) {
  const [pos, setPos] = useState<any[]>([]);
  const [picked, setPicked] = useState<any[]>([]);
  const [f, setF] = useState<any>({ supplierRef: '', invoiceDate: today(), recodeReason: '' });
  const [lines, setLines] = useState<Record<string, any>>({});
  const load = async () => setPos((await api.procPos()).filter((p: any) => ['approved', 'sent', 'part_received', 'received', 'part_invoiced'].includes(p.status)));
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, []);
  const add = async (id: string) => { if (!id || picked.some((p) => p.id === id)) return; setPicked([...picked, await api.procPo(id)]); };
  const supplier = picked[0]?.creditorId || picked[0]?.creditor_id;
  return (
    <div className="lg-procurement-extras__box">
      {banner}
      <h3 className="lg-procurement-extras__h3">Match one invoice to several orders</h3>
      <div className="lg-hint lg-mb-2" >Add each order the invoice covers (all with the same supplier), enter what is invoiced on each line, and enter the bill. Changing the account or GST carried from an order needs recode authority and a reason.</div>
      <label className="lg-label lg-procurement-extras__max-width-420px">Add an order<select className="lg-input" value="" onChange={(e) => add(e.target.value)}><option value="">Choose…</option>{pos.filter((p) => !supplier || (p.creditorId || p.creditor_id) === supplier).map((p) => <option key={p.id} value={p.id}>{p.poNumber || p.po_number} {p.supplier || p.creditorName || ''} ({p.status})</option>)}</select></label>
      {picked.map((po) => <div key={po.id} className="lg-mt-2">
        <div className="lg-fw-600 lg-fs-md">{po.poNumber || po.po_number}</div>
        {(po.lines || []).map((l: any) => { const v = lines[l.id] || {}; const set = (p: any) => setLines({ ...lines, [l.id]: { ...v, ...p, poId: po.id } }); return <div key={l.id} className="lg-flex lg-gap-2 lg-items-center lg-mt-1 lg-wrap lg-fs-md">
          <span className="lg-procurement-extras__span-i1">{l.description}: received {l.quantityReceived ?? l.quantity_received}, invoiced {l.quantityInvoiced ?? l.quantity_invoiced}</span>
          <input aria-label={`Quantity invoiced for ${l.description}`} placeholder="Qty" className="lg-input lg-procurement-extras__width-70px" value={v.quantity || ''} onChange={(e) => set({ quantity: e.target.value })} />
          <input aria-label={`Unit price for ${l.description}`} placeholder="Price" className="lg-input lg-procurement-extras__width-90px" value={v.unitPrice || ''} onChange={(e) => set({ unitPrice: e.target.value })} />
          <input aria-label={`Account for ${l.description}`} placeholder="Account" className="lg-input lg-procurement-extras__width-90px" value={v.expenseAccountCode || ''} onChange={(e) => set({ expenseAccountCode: e.target.value })} />
          <input aria-label={`GST for ${l.description}`} placeholder="GST" className="lg-input lg-procurement-extras__width-80px" value={v.gstAmount || ''} onChange={(e) => set({ gstAmount: e.target.value })} />
        </div>; })}
      </div>)}
      {canEdit && picked.length > 0 && <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-3">
        <label className="lg-label">Supplier invoice number<input className="lg-input" value={f.supplierRef} onChange={(e) => setF({ ...f, supplierRef: e.target.value })} /></label>
        <label className="lg-label">Invoice date<DateInput type="date" className="lg-input" value={f.invoiceDate} onChange={(e) => setF({ ...f, invoiceDate: e.target.value })} /></label>
        <label className="lg-label lg-procurement-extras__label-i2">Reason for any recoding<input className="lg-input" value={f.recodeReason} onChange={(e) => setF({ ...f, recodeReason: e.target.value })} /></label>
        <button type="button" className="lg-btn" disabled={busy} onClick={async () => { const r = await act(() => api.procMatchInvoice({ ...f, lines: Object.entries(lines).filter(([, v]: any) => Number(v.quantity) > 0).map(([poLineId, v]: any) => ({ poLineId, poId: v.poId, quantity: Number(v.quantity), unitPrice: v.unitPrice || undefined, expenseAccountCode: v.expenseAccountCode || undefined, gstAmount: v.gstAmount === '' || v.gstAmount == null ? undefined : Number(v.gstAmount) })) }), (x) => `Bill ${x.billNumber} entered against ${x.orders} order(s)${x.overrides ? ` with ${x.overrides} correction(s)` : ''}.`); if (r) { setPicked([]); setLines({}); } }}>Enter the bill</button>
      </div>}
    </div>
  );
}

export function KpiPanel({ canEdit }: { canEdit: boolean }) {
  const [contracts, setContracts] = useState<any[]>([]);
  const [id, setId] = useState('');
  const [k, setK] = useState<any>(null);
  const [nk, setNk] = useState<any>({ name: '', target: '', unit: '', higherIsBetter: true, weight: 1 });
  const [res, setRes] = useState<any>({ kpiId: '', period: '', actual: '', note: '' });
  const load = async () => { if (id) setK(await api.procKpis(id)); };
  const { act, busy, banner } = useAct(load);
  useEffect(() => { api.procContracts().then(setContracts).catch(() => undefined); }, []);
  useEffect(() => { setK(null); load().catch(() => undefined); }, [id]);
  return (
    <div className="lg-procurement-extras__box">
      {banner}
      <h3 className="lg-procurement-extras__h3">Contract KPIs</h3>
      <label className="lg-label lg-procurement-extras__max-width-460px">Contract<select className="lg-input" value={id} onChange={(e) => setId(e.target.value)}><option value="">Choose…</option>{contracts.map((c) => <option key={c.id} value={c.id}>{c.contractNumber} {c.title}</option>)}</select></label>
      {k && <>
        <table className="lg-table lg-mt-2" ><thead><tr>{['KPI', 'Target', 'Better if', 'Weight', 'Results'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{k.kpis.map((x: any) => <tr key={x.id}><td className="lg-td">{x.name}</td><td className="lg-td">{x.target} {x.unit || ''}</td><td className="lg-td">{x.higherIsBetter ? 'Higher' : 'Lower'}</td><td className="lg-td">{x.weight}</td>
            <td className="lg-td">{k.results.filter((r: any) => r.kpiId === x.id).map((r: any) => `${r.period}: ${r.actual} ${r.met ? 'met' : 'not met'}`).join('; ')}</td></tr>)}</tbody></table>
        <div className="lg-fs-md lg-mt-2">{k.byPeriod.map((p: any) => `${p.period}: ${p.met} of ${p.measured} met, score ${p.score ?? ''}`).join('. ')}</div>
        {canEdit && <><div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label">KPI<input className="lg-input" value={nk.name} onChange={(e) => setNk({ ...nk, name: e.target.value })} /></label>
          <label className="lg-label">Target<input className="lg-input lg-procurement-extras__width-80px" value={nk.target} onChange={(e) => setNk({ ...nk, target: e.target.value })} /></label>
          <label className="lg-label">Unit<input className="lg-input lg-procurement-extras__width-80px" value={nk.unit} onChange={(e) => setNk({ ...nk, unit: e.target.value })} /></label>
          <label className="lg-label">Better if<select className="lg-input" value={nk.higherIsBetter ? 'h' : 'l'} onChange={(e) => setNk({ ...nk, higherIsBetter: e.target.value === 'h' })}><option value="h">Higher</option><option value="l">Lower</option></select></label>
          <label className="lg-label">Weight<input className="lg-input lg-procurement-extras__width-60px" value={nk.weight} onChange={(e) => setNk({ ...nk, weight: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.procSaveKpi(id, { ...nk, target: Number(nk.target), weight: Number(nk.weight) }), () => 'KPI added.')}>Add KPI</button>
        </div>
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label">Result for<select className="lg-input" value={res.kpiId} onChange={(e) => setRes({ ...res, kpiId: e.target.value })}><option value="">Choose…</option>{k.kpis.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <label className="lg-label">Period<input placeholder="2026-10 or 2026-Q2" className="lg-input lg-procurement-extras__width-140px" value={res.period} onChange={(e) => setRes({ ...res, period: e.target.value })} /></label>
          <label className="lg-label">Actual<input className="lg-input lg-procurement-extras__width-90px" value={res.actual} onChange={(e) => setRes({ ...res, actual: e.target.value })} /></label>
          <label className="lg-label">Note<input className="lg-input" value={res.note} onChange={(e) => setRes({ ...res, note: e.target.value })} /></label>
          <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.procRecordKpi(res.kpiId, { period: res.period, actual: Number(res.actual), note: res.note }), (x) => x.met ? 'Recorded: met.' : 'Recorded: not met.')}>Record</button>
        </div></>}
      </>}
    </div>
  );
}

export function ClaimsPanel({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const load = async () => setRows(await api.procClaims());
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, []);
  return (
    <div className="lg-procurement-extras__box">
      {banner}
      <h3 className="lg-procurement-extras__h3">Approved expense claims</h3>
      <div className="lg-hint lg-mb-2" >An approved reimbursement claim becomes a bill to the staff member, paid in the next payment run. A claim is passed to accounts payable once.</div>
      <table className="lg-table"><thead><tr>{['Claim', 'Employee', 'For', 'Amount', 'Bill', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td className="lg-td">{r.reference}</td><td className="lg-td">{r.employee}</td><td className="lg-td">{r.detail}</td>{num(r.amount)}<td className="lg-td">{r.billNumber || ''}</td>
          <td className="lg-td">{canEdit && !r.billNumber && <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.procReimburse(r.id), (x) => `Bill ${x.billNumber} raised for ${fmtMoney(x.total)}.`)}>Pass to AP</button>}</td></tr>)}</tbody></table>
    </div>
  );
}

export function ProcReportsPanel() {
  const [kind, setKind] = useState('retrospective');
  const [from, setFrom] = useState(fyStart());
  const [to, setTo] = useState(today());
  const [cap, setCap] = useState('');
  const [rep, setRep] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async () => { try { setErr(null); setRep({ kind, d: await api.procReport(kind, kind === 'open-orders' ? (cap ? { kind: cap } : {}) : kind === 'grni' ? { asAt: to } : { from, to }) }); } catch (e: any) { setErr(e.message); } };
  const d = rep?.d;
  return (
    <div className="lg-procurement-extras__box">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
        <label className="lg-label">Report<select className="lg-input" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="retrospective">Retrospective orders</option><option value="variance">Order to invoice variance</option><option value="orders-with-invoices">Orders with their invoices</option>
          <option value="open-orders">Open orders</option><option value="grni">Goods received not invoiced</option><option value="by-project">By job and RFT</option><option value="conflicts-of-interest">Conflict of interest declarations</option></select></label>
        {kind === 'open-orders' ? <label className="lg-label">Kind<select className="lg-input" value={cap} onChange={(e) => setCap(e.target.value)}><option value="">All</option><option value="capital">Capital</option><option value="operating">Operating</option></select></label>
          : <>{kind !== 'grni' && <label className="lg-label">From<DateInput type="date" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>}<label className="lg-label">{kind === 'grni' ? 'As at' : 'To'}<DateInput type="date" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></label></>}
        <button type="button" className="lg-btn" onClick={run}>Run</button>
      </div>
      {rep?.kind === 'retrospective' && <table className="lg-table lg-mt-3" ><thead><tr>{['Order', 'Ordered', 'Supplier', 'Invoice', 'Invoice date', 'Days before', 'Total', 'Raised by'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{d.rows.map((r: any, i: number) => <tr key={i}><td className="lg-td">{r.poNumber}</td><td className="lg-td">{String(r.orderDate).slice(0, 10)}</td><td className="lg-td">{r.supplier}</td><td className="lg-td">{r.supplierRef}</td><td className="lg-td">{String(r.invoiceDate).slice(0, 10)}</td><td className="lg-td">{r.daysBefore}</td>{num(r.total)}<td className="lg-td">{r.raisedBy}</td></tr>)}</tbody></table>}
      {rep?.kind === 'variance' && <table className="lg-table lg-mt-3" ><thead><tr>{['Order', 'Supplier', 'Ordered', 'Received', 'Invoiced', 'Variance', '%'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{d.rows.map((r: any) => <tr key={r.poNumber}><td className="lg-td">{r.poNumber}</td><td className="lg-td">{r.supplier}</td>{num(r.ordered)}{num(r.received)}{num(r.invoiced)}{num(r.variance)}<td className="lg-td">{r.variancePercent ?? ''}</td></tr>)}</tbody></table>}
      {rep?.kind === 'orders-with-invoices' && <table className="lg-table lg-mt-3" ><thead><tr>{['Order', 'Date', 'Supplier', 'Order total', 'Invoices'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{d.rows.map((r: any) => <tr key={r.poNumber}><td className="lg-td">{r.poNumber}</td><td className="lg-td">{String(r.orderDate).slice(0, 10)}</td><td className="lg-td">{r.creditorNumber} {r.supplier}</td>{num(r.orderTotal)}<td className="lg-td">{r.invoices.map((i: any) => `${i.supplierRef || i.billNumber} ${String(i.invoiceDate).slice(0, 10)} ${fmtMoney(i.total)}`).join('; ')}</td></tr>)}</tbody></table>}
      {rep?.kind === 'open-orders' && <><div className="lg-fs-md lg-mt-2">Capital {fmtMoney(d.capital)}, operating {fmtMoney(d.operating)}.</div><table className="lg-table"><thead><tr>{['Order', 'Supplier', 'Line', 'Account', 'Kind', 'Outstanding'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{d.rows.map((r: any, i: number) => <tr key={i}><td className="lg-td">{r.poNumber}</td><td className="lg-td">{r.supplier}</td><td className="lg-td">{r.description}</td><td className="lg-td">{r.account}</td><td className="lg-td">{r.kind}</td>{num(r.outstanding)}</tr>)}</tbody></table></>}
      {rep?.kind === 'grni' && <><div className="lg-fs-md lg-mt-2">Received not invoiced {fmtMoney(d.totalGrni)}; within open commitments {fmtMoney(d.commitmentsOnLines)}; beyond them {fmtMoney(d.uncommitted)}; all open commitments in the ledger {fmtMoney(d.allOpenCommitments)}.</div>
        <table className="lg-table"><thead><tr>{['Order', 'Supplier', 'Line', 'Received', 'Invoiced', 'Not invoiced', 'Commitment', 'Last received'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{d.rows.map((r: any, i: number) => <tr key={i}><td className="lg-td">{r.poNumber}</td><td className="lg-td">{r.supplier}</td><td className="lg-td">{r.description}</td><td className="lg-td">{r.received}</td><td className="lg-td">{r.invoiced}</td>{num(r.grni)}{num(r.openCommitment)}<td className="lg-td">{r.lastReceived ? String(r.lastReceived).slice(0, 10) : ''}</td></tr>)}</tbody></table></>}
      {rep?.kind === 'by-project' && <><div className="lg-fw-600 lg-fs-md lg-mt-2">By job</div><table className="lg-table"><thead><tr>{['Job', 'Ordered', 'Invoiced', 'Paid'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{d.jobs.map((r: any) => <tr key={r.jobNumber}><td className="lg-td">{r.jobNumber} {r.job}</td>{num(r.ordered)}{num(r.invoiced)}{num(r.paid)}</tr>)}</tbody></table>
        <div className="lg-fw-600 lg-fs-md lg-mt-2">By RFT</div><table className="lg-table"><thead><tr>{['RFT', 'Ordered', 'Invoiced', 'Paid'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{d.rfts.map((r: any) => <tr key={r.tenderNumber}><td className="lg-td">{r.tenderNumber} {r.title}</td>{num(r.ordered)}{num(r.invoiced)}{num(r.paid)}</tr>)}</tbody></table></>}
      {rep?.kind === 'conflicts-of-interest' && <table className="lg-table lg-mt-3" ><thead><tr>{['Order', 'Date', 'Supplier', 'Declared', 'Conflict', 'Details', 'By'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{d.map((r: any) => <tr key={r.poNumber}><td className="lg-td">{r.poNumber}</td><td className="lg-td">{String(r.orderDate).slice(0, 10)}</td><td className="lg-td">{r.supplier}</td><td className="lg-td">{r.declared ? 'Yes' : 'No'}</td><td className="lg-td">{r.hasConflict ? 'Yes' : r.declared ? 'No' : ''}</td><td className="lg-td">{r.details || ''}</td><td className="lg-td">{r.declaredBy || ''}</td></tr>)}</tbody></table>}
    </div>
  );
}
