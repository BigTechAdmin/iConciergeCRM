import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney, fmtMoneyRounded, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { useConfirm } from './Dialog';
import { Drawer } from './Drawer';
import { DataGrid, GridCol, emptyState } from './DataGrid';
import { DateInput } from './DateInput';
import { Lead } from './ScreenTabs';
import { KpiTiles, DashCard, type KpiTile } from './DashKit';
import { FileDocuments } from './FileDocuments';
import { readCsvFile, encodingNotice } from './csv-encoding.mjs';
import './styles/screens/batch2.css';

/* =============================================================================
 * DEVELOPER CONTRIBUTIONS: THE SCREENS BUILT TO BTC-SPEC-DC-01.
 *
 * Planning agreements (DC-01 to DC-04), securities (DC-03), infrastructure
 * projects (DC-07), outstanding and ageing (DC-06), the forecast (DC-05), the
 * funding gap (DC-08), TechnologyOne (DC-09 to DC-11), reconciliation (DC-12),
 * the dashboard tiles that open their own lists (DC-13), the worklist and alerts
 * (DC-14), the history on every record (DC-15), the reports (DC-16) and the
 * demonstration data (DC-18).
 *
 * Every figure on these screens comes from the server, which computes the tile,
 * the list behind it and the report from the same query; a screen never adds
 * anything up for itself.
 * ===========================================================================*/

const today = () => new Date().toISOString().slice(0, 10);
const words = (v: any) => String(v ?? '').replace(/_/g, ' ').replace(/^\w/, (m) => m.toUpperCase());
const td: any = { padding: '6px 8px', borderBottom: '1px solid var(--lg-page)', verticalAlign: 'top' };
const tdr: any = { ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' };
const toneOf = (s: string) => (['paid', 'accepted', 'released', 'delivered', 'matched', 'completed', 'registered', 'executed'].includes(s) ? 'good'
  : ['overdue', 'called', 'exception', 'terminated'].includes(s) ? 'bad'
    : ['due', 'partly_released', 'partly_delivered', 'on_exhibition', 'construction'].includes(s) ? 'warning' : 'neutral') as any;
const Status = ({ s }: { s: string }) => <StatusChip tone={toneOf(s)} label={words(s)} />;

function useLoad<T = any>(fn: () => Promise<T>, deps: any[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => { let live = true; fn().then((d) => { if (live) { setData(d); setErr(null); } }).catch((e: any) => { if (live) setErr(e?.message || String(e)); }); return () => { live = false; }; }, [...deps, n]);
  return { data, err, reload: () => setN((x) => x + 1) };
}

function Field({ label, children, w }: { label: string; children: any; w?: number | string }) {
  return <div className="lg-contributions-more__div-i10" style={cssVars({ '--lg-contributions-more-i10-width': cssPx(w) })}><label className="lg-block lg-contributions-more__lbl">{label}</label>{children}</div>;
}
function Txt({ v, on, w, type = 'text', label }: { v: any; on: (x: string) => void; w?: number | string; type?: string; label: string }) {
  return <Field label={label} w={w}>{type === 'date'
    ? <DateInput type="date" aria-label={label} className="lg-input" value={v ? String(v).slice(0, 10) : ''} onChange={(e) => on(e.target.value)} />
    : <input aria-label={label} className="lg-input" type={type} value={v ?? ''} onChange={(e) => on(e.target.value)} />}</Field>;
}

/* ===========================================================================
 * DC-15: WHO CHANGED WHAT, AND WHEN
 * ========================================================================= */
export function HistoryPanel({ kind, id }: { kind: string; id: string }) {
  const { data, err } = useLoad<any[]>(() => api.dcGet(`history/${kind}/${id}`), [kind, id]);
  if (err) return <div className="lg-err" role="alert">The history could not be loaded. {err}</div>;
  if (!data) return <div className="lg-text-muted">Loading…</div>;
  if (!data.length) return <div className="lg-text-muted lg-fs-md">Nothing has been recorded against this record yet.</div>;
  return (
    <table className="lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th">When</th><th className="lg-contributions-more__th">Who</th><th className="lg-contributions-more__th">What</th><th className="lg-contributions-more__th">Changed</th></tr></thead>
      <tbody>{data.map((h) => (
        <tr key={h.id}><td className="lg-contributions-more__td">{new Date(h.changedAt).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' })}</td><td className="lg-contributions-more__td">{h.user}</td>
          <td className="lg-contributions-more__td">{h.action === 'insert' ? 'Created' : h.action === 'delete' ? 'Removed' : 'Changed'} <span className="lg-text-muted">{words(h.table)}</span></td>
          <td className="lg-contributions-more__td">{h.changes.slice(0, 12).map((c: any) => (
            <div key={c.field}><b>{words(c.field)}</b>: {h.action === 'update' ? <>{c.before ?? '(empty)'} <span className="lg-text-muted">to</span> {c.after ?? '(empty)'}</> : (c.after ?? c.before)}</div>))}</td></tr>))}
      </tbody></table>
  );
}

/* ===========================================================================
 * DC-13: THE DASHBOARD TILES, EACH OPENING ITS OWN LIST
 * ========================================================================= */
export function ContributionsInsight({ onGo }: { onGo?: (tab: string) => void }) {
  const [f, setF] = useState<any>({ planId: '', catchment: '', year: '' });
  const plans = useLoad<any[]>(() => api.contribPlans(), []);
  const { data, err } = useLoad<any>(() => api.dcGet('insight', f), [f.planId, f.catchment, f.year]);
  const [drill, setDrill] = useState<any>(null);
  const open = async (key: string) => { try { setDrill(await api.dcGet(`drill/${key}`, f)); } catch (e: any) { setDrill({ error: e?.message || String(e), label: key, columns: [], rows: [] }); } };
  const years = (() => { const d = new Date(); const y = d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1; return [0, -1, -2, -3].map((k) => `${y + k}/${String((y + k + 1) % 100).padStart(2, '0')}`); })();
  return (
    <div className="lg-mt-5">
      <div className="lg-mb-3 lg-flex lg-contributions-more__row">
        <Field label="Plan" w={240}><select aria-label="Plan" className="lg-input" value={f.planId} onChange={(e) => setF({ ...f, planId: e.target.value })}><option value="">All plans</option>{(plans.data || []).map((p: any) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}</select></Field>
        <Field label="Catchment" w={180}><select aria-label="Catchment" className="lg-input" value={f.catchment} onChange={(e) => setF({ ...f, catchment: e.target.value })}><option value="">All catchments</option>{(data?.catchments || []).map((c: string) => <option key={c} value={c}>{c}</option>)}</select></Field>
        <Field label="Financial year" w={150}><select aria-label="Financial year" className="lg-input" value={f.year} onChange={(e) => setF({ ...f, year: e.target.value })}><option value="">This year</option>{years.map((y) => <option key={y} value={y}>{y}</option>)}</select></Field>
      </div>
      {err && <div className="lg-err" role="alert">The contributions dashboard could not be loaded. {err}</div>}
      {data && <>
        <KpiTiles items={data.tiles.map((t: any): KpiTile => ({
          key: t.key, label: t.label, onClick: () => open(t.key),
          value: t.unit === 'count' ? String(t.value) : fmtMoneyRounded(t.value),
          context: t.secondary != null ? (t.key === 'income' ? `forecast ${fmtMoneyRounded(t.secondary)}` : t.key === 'held_vs_works' ? `works due ${fmtMoneyRounded(t.secondary)}` : `payable today ${fmtMoneyRounded(t.secondary)}`) : `${t.count} item${t.count === 1 ? '' : 's'}`,
          severity: ['securities_expiring', 'obligations_due', 'works_behind', 'held_beyond'].includes(t.key) && Number(t.value) > 0 ? 'warn' : undefined,
        }))} />
        <div className="lg-grid lg-gap-3 lg-mt-3 lg-contributions-more__div-i1">
          <DashCard title="Outstanding contributions by age">
            {Object.entries<any>(data.ageing).map(([k, a]) => {
              const max = Math.max(1, ...Object.values<any>(data.ageing).map((x) => x.base));
              return (<div key={k} className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-contributions-more__margin-sp-1-0">
                <span className="lg-contributions-more__width-150px">{a.label}</span>
                <div className="lg-flex-1 lg-contributions-more__contributions-insight-band"><div className="lg-contributions-more__contributions-insight-box lg-contributions-more__div-i2" style={cssVars({ '--lg-contributions-more-i2-width': cssPx(`${(a.base / max) * 100}%`), '--lg-contributions-more-i2-background': cssPx(k === 'd90' ? 'var(--lg-red-600)' : k === 'd60' ? 'var(--lg-orange-650-4)' : k === 'notDue' ? 'var(--lg-teal-750-4)' : 'var(--lg-blue-600-4)') })} /></div>
                <span className="lg-text-right lg-contributions-more__width-110px">{fmtMoneyRounded(a.base)}</span></div>);
            })}
          </DashCard>
          <DashCard title="Income against forecast" sub={data.actualVsForecast.snapshot ? `forecast saved ${fmtDate(data.actualVsForecast.snapshot.savedOn)}` : 'no forecast saved yet'}>
            <table className="lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th">Year</th><th className="lg-text-right lg-contributions-more__th">Forecast</th><th className="lg-text-right lg-contributions-more__th">Actual</th><th className="lg-text-right lg-contributions-more__th">Difference</th></tr></thead>
              <tbody>{data.actualVsForecast.rows.map((r: any) => <tr key={r.financialYear}><td className="lg-contributions-more__td">{r.financialYear}{r.toDate ? ' (to date)' : ''}</td><td className="lg-contributions-more__tdr">{r.forecast == null ? '—' : fmtMoneyRounded(r.forecast)}</td><td className="lg-contributions-more__tdr">{fmtMoneyRounded(r.actual)}</td><td className="lg-contributions-more__tdr">{r.variance == null ? '—' : fmtMoneyRounded(r.variance)}</td></tr>)}</tbody></table>
            {onGo && <button className="lg-mt-2 lg-btn--ghost lg-contributions-more__small" onClick={() => onGo('forecast')}>Open the forecast</button>}
          </DashCard>
        </div>
      </>}
      {drill && <Drawer title={drill.label} subtitle={drill.error ? undefined : `${drill.rows.length} row${drill.rows.length === 1 ? '' : 's'}`} onClose={() => setDrill(null)} width={900} dismissOnBackdrop>
        {drill.error ? <div className="lg-err" role="alert">{drill.error}</div> : <>
          <div className="lg-fs-md lg-mb-2">Total on the tile: <b>{drill.unit === 'count' ? drill.value : fmtMoney(drill.value)}</b>, the sum of the rows below.</div>
          <DataGrid gridId={`contrib:drill:${drill.key}`} rows={drill.rows} error={null}
            columns={drill.columns.map((c: any): GridCol => ({ key: c.key, label: c.label, align: c.money ? 'right' : undefined, render: c.money ? (r: any) => fmtMoney(r[c.key]) : undefined, value: c.money ? (r: any) => Number(r[c.key]) : undefined }))}
            empty={emptyState('Nothing on this tile for the filters chosen.', 'Change the plan, catchment or year above to widen it.')} />
        </>}
      </Drawer>}
    </div>
  );
}

/* ===========================================================================
 * DC-01 TO DC-04: PLANNING AGREEMENTS
 * ========================================================================= */
const PA_STATUS = ['draft', 'on_exhibition', 'executed', 'registered', 'partly_delivered', 'delivered', 'discharged', 'terminated'];
export function PlanningAgreements({ canEdit, canDecide }: { canEdit: boolean; canDecide: boolean }) {
  const [q, setQ] = useState<any>({});
  const { data, err, reload } = useLoad<any[]>(() => api.dcGet('agreements', q), [JSON.stringify(q)]);
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const cols: GridCol[] = [
    { key: 'reference', label: 'Reference', width: 100, render: (r) => <b className="lg-text-brand">{r.reference}</b> },
    { key: 'title', label: 'Agreement' },
    { key: 'agreementType', label: 'Type', render: (r) => words(r.agreementType) },
    { key: 'status', label: 'Status', render: (r) => <Status s={r.status} />, value: (r) => r.status },
    { key: 'developers', label: 'Developer' },
    { key: 'applications', label: 'Applications' },
    { key: 'executedDate', label: 'Executed', render: (r) => fmtDate(r.executedDate) },
    { key: 'totalValue', label: 'Value', align: 'right', render: (r) => fmtMoney(r.totalValue), value: (r) => Number(r.totalValue) },
    { key: 'received', label: 'Received', align: 'right', render: (r) => fmtMoney(r.received), value: (r) => Number(r.received) },
    { key: 'overdue', label: 'Overdue', align: 'right' },
  ];
  return (
    <div>
      <Lead summary="Every planning agreement, found by any application, property, lot or party linked to it.">The published register prints in the form councils publish, and the annual statement carries each executed agreement's figures for the year.</Lead>
      <div className="lg-mb-3 lg-flex lg-contributions-more__row">
        <Field label="Find by application" w={170}><input aria-label="Find by application" className="lg-input" value={q.application || ''} onChange={(e) => setQ({ ...q, application: e.target.value })} /></Field>
        <Field label="Find by property or lot" w={200}><input aria-label="Find by property or lot" className="lg-input" value={q.property || ''} onChange={(e) => setQ({ ...q, property: e.target.value })} /></Field>
        <Field label="Find by party" w={170}><input aria-label="Find by party" className="lg-input" value={q.party || ''} onChange={(e) => setQ({ ...q, party: e.target.value })} /></Field>
        <a className="lg-mb-1 lg-btn--ghost lg-contributions-more__small-2" href={api.dcUrl('agreements/register/print')} target="_blank" rel="noreferrer">Public register</a>
        <a className="lg-mb-1 lg-btn--ghost lg-contributions-more__small-2" href={api.dcUrl('agreements/register/print', { format: 'pdf' })} target="_blank" rel="noreferrer">Register PDF</a>
      </div>
      <DataGrid gridId="contrib:agreements" columns={cols} rows={data || []} error={err} onRowClick={(r) => setOpen(r.id)} actions={[{ label: 'Open', onClick: (r) => setOpen(r.id) }]}
        createLabel={canEdit ? 'New agreement' : undefined} onCreate={canEdit ? () => setOpen('new') : undefined}
        empty={emptyState('No planning agreements yet.', 'Record each agreement from its draft, through exhibition and execution, to its discharge.')} />
      {open && <AgreementDrawer id={open} canEdit={canEdit} canDecide={canDecide} onClose={() => setOpen(null)} onChanged={(id) => { reload(); if (id) setOpen(id); }} />}
    </div>
  );
}

function AgreementDrawer({ id, canEdit, canDecide, onClose, onChanged }: { id: string; canEdit: boolean; canDecide: boolean; onClose: () => void; onChanged: (id?: string) => void }) {
  const isNew = id === 'new';
  const { data, err, reload } = useLoad<any>(() => (isNew ? Promise.resolve({ agreementType: 'vpa', totalValue: 0, status: 'draft', parties: [], applications: [], land: [], plans: [], events: [], obligations: [], securities: [], balance: null }) : api.dcGet(`agreements/${id}`)), [id]);
  const [a, setA] = useState<any>(null);
  const flash = useFlash();
  const confirm = useConfirm();
  const plans = useLoad<any[]>(() => api.contribPlans(), []);
  useEffect(() => { if (data) setA(data); }, [data]);
  const run = async (fn: () => Promise<any>, ok: string) => { try { const r = await fn(); flash.setFlash(ok); reload(); onChanged(); return r; } catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); return null; } };
  if (err) return <Drawer title="Planning agreement" onClose={onClose}><div className="lg-err" role="alert">{err}</div></Drawer>;
  if (!a) return <Drawer title="Planning agreement" onClose={onClose}><div className="lg-text-muted">Loading…</div></Drawer>;
  const save = async () => { try { const r = await api.dcPost('agreements', a); flash.setFlash('Saved.'); if (isNew) onChanged(r.id); else { reload(); onChanged(); } } catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); } };
  const move = async () => {
    const to = await confirm.ask({ title: 'Move the agreement on', consequence: `It is ${words(a.status).toLowerCase()} now. Type the new status: ${PA_STATUS.filter((s) => s !== a.status).map(words).join(', ')}.`, confirmLabel: 'Next',
      reason: { label: 'New status', placeholder: 'Executed', validate: (v) => (PA_STATUS.includes(v.trim().toLowerCase().replace(/ /g, '_')) ? null : 'That is not one of the statuses listed.') } });
    if (!to) return;
    const status = to.trim().toLowerCase().replace(/ /g, '_');
    const date = await confirm.ask({ title: `The date it became ${words(status).toLowerCase()}`, consequence: 'Written as YYYY-MM-DD.', confirmLabel: 'Move it on', reason: { label: 'Date', initial: today(), validate: (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? null : 'Write the date as YYYY-MM-DD.') } });
    if (!date) return;
    let reason: string | null = null;
    if (status === 'terminated') { reason = await confirm.ask({ title: 'Why was it terminated?', consequence: 'Kept on the agreement and in its history.', confirmLabel: 'Terminate', danger: true, reason: { label: 'Reason' } }); if (!reason) return; }
    await run(() => api.dcPost(`agreements/${id}/status`, { status, date, reason }), `Now ${words(status).toLowerCase()}.`);
  };
  return (
    <Drawer title={isNew ? 'New planning agreement' : `${a.reference} ${a.title}`} subtitle={isNew ? undefined : words(a.status)} onClose={onClose} width={980}
      footer={canEdit && <><button className="lg-btn--ghost" onClick={onClose}>Close</button><button className="lg-btn" onClick={save}>Save</button></>}>
      {flash.flashRegion}{confirm.node}
      {!isNew && a.balance && <div className="lg-flex lg-gap-5 lg-wrap lg-mb-3 lg-fs-md">
        <span>Money due <b>{fmtMoney(a.balance.monetaryValue)}</b></span><span>Received <b>{fmtMoney(a.balance.received)}</b></span>
        <span>Drawn on projects <b>{fmtMoney(a.balance.drawnOnProjects)}</b></span><span>Held <b>{fmtMoney(a.balance.held)}</b></span>
        <span>Delivered in kind <b>{fmtMoney(a.balance.deliveredInKind)}</b></span><span>Still owed <b>{fmtMoney(a.balance.outstandingValue)}</b></span>
        {canEdit && <button className="lg-btn--ghost lg-contributions-more__small" onClick={move}>Move status on</button>}</div>}
      <AgreementTabs a={a} setA={setA} isNew={isNew} canEdit={canEdit} canDecide={canDecide} plans={plans.data || []} run={run} confirm={confirm} />
    </Drawer>
  );
}

function AgreementTabs({ a, setA, isNew, canEdit, canDecide, plans, run, confirm }: any) {
  const [t, setT] = useState('details');
  const keys = isNew ? ['details'] : ['details', 'parties', 'links', 'obligations', 'securities', 'documents', 'history'];
  const label: Record<string, string> = { details: 'Details', parties: 'Parties', links: 'Applications, land and plans', obligations: 'Obligations', securities: 'Securities', documents: 'Documents', history: 'History' };
  const set = (k: string, v: any) => setA((x: any) => ({ ...x, [k]: v }));
  const [party, setParty] = useState<any>({ role: 'developer' });
  const [link, setLink] = useState<any>({});
  const [ob, setOb] = useState<any>(null);
  const [sec, setSec] = useState<any>(null);
  return (
    <div>
      <div className="lg-flex lg-gap-2 lg-wrap lg-contributions-more__margin-sp-1-0-sp-3">{keys.map((k) => (
        <button key={k} type="button" className={`lg-btn--ghost lg-btn--compact ${((t === k)) ? 'lg-contributions-more__button-i11--v1a' : ''}`} aria-pressed={t === k} onClick={() => setT(k)}>{label[k]}</button>))}</div>
      {t === 'details' && <fieldset disabled={!canEdit} className="lg-p-0 lg-m-0 lg-contributions-more__border-none">
        <div className="lg-flex lg-contributions-more__row"><Txt label="Title" w={420} v={a.title} on={(v) => set('title', v)} />
          <Field label="Type" w={200}><select aria-label="Type" className="lg-input" value={a.agreementType} onChange={(e) => set('agreementType', e.target.value)}><option value="vpa">Voluntary planning agreement</option><option value="works_agreement">Works agreement</option><option value="land_dedication">Land dedication</option></select></Field>
          <Txt label="Total value" w={140} type="number" v={a.totalValue} on={(v) => set('totalValue', v)} /></div>
        <div className="lg-flex lg-contributions-more__row"><Txt label="Exhibition starts" type="date" w={160} v={a.exhibitionStart} on={(v) => set('exhibitionStart', v)} /><Txt label="Exhibition ends" type="date" w={160} v={a.exhibitionEnd} on={(v) => set('exhibitionEnd', v)} />
          <Txt label="Council resolution" type="date" w={160} v={a.resolutionDate} on={(v) => set('resolutionDate', v)} /><Txt label="Resolution reference" w={150} v={a.resolutionRef} on={(v) => set('resolutionRef', v)} />
          <Txt label="Registration dealing" w={150} v={a.registrationDealing} on={(v) => set('registrationDealing', v)} /><Txt label="Income account" w={120} v={a.incomeAccountCode} on={(v) => set('incomeAccountCode', v)} /></div>
        {!isNew && <div className="lg-fs-md lg-text-muted lg-mt-2 lg-flex lg-contributions-more__row">Executed {a.executedDate ? fmtDate(a.executedDate) : 'not yet'} · Registered {a.registeredDate ? fmtDate(a.registeredDate) : 'not yet'} · Discharged {a.dischargedDate ? fmtDate(a.dischargedDate) : 'not yet'}{a.terminatedReason ? ` · Terminated: ${a.terminatedReason}` : ''}</div>}
        <label className="lg-block lg-contributions-more__lbl">Description</label><textarea aria-label="Description" className="lg-input lg-contributions-more__min-height-50px" value={a.description || ''} onChange={(e) => set('description', e.target.value)} />
        <label className="lg-block lg-contributions-more__lbl">Summary for the public register</label><textarea aria-label="Summary for the public register" className="lg-input lg-contributions-more__min-height-40px" value={a.publicSummary || ''} onChange={(e) => set('publicSummary', e.target.value)} />
        <label className="lg-block lg-contributions-more__lbl">Notes</label><textarea aria-label="Notes" className="lg-input lg-contributions-more__min-height-40px" value={a.notes || ''} onChange={(e) => set('notes', e.target.value)} />
        {!isNew && <><div className="lg-contributions-more__sub">Status history</div>
          <table className="lg-contributions-more__tbl"><tbody>{a.events.map((e: any) => <tr key={e.id}><td className="lg-contributions-more__td">{fmtDate(e.eventDate)}</td><td className="lg-contributions-more__td">{e.fromStatus ? `${words(e.fromStatus)} to ` : ''}<b>{words(e.toStatus)}</b></td><td className="lg-contributions-more__td">{e.detail}</td><td className="lg-contributions-more__td">{e.officerName}</td></tr>)}</tbody></table></>}
      </fieldset>}
      {t === 'parties' && <div>
        <table className="lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th">Role</th><th className="lg-contributions-more__th">Party</th><th className="lg-contributions-more__th">ABN</th><th className="lg-contributions-more__th">Customer</th><th className="lg-contributions-more__th"></th></tr></thead>
          <tbody>{a.parties.map((p: any) => <tr key={p.id}><td className="lg-contributions-more__td">{words(p.role)}</td><td className="lg-contributions-more__td">{p.partyName}</td><td className="lg-contributions-more__td">{p.abn}</td><td className="lg-contributions-more__td">{p.customerNumber || ''}</td>
            <td className="lg-contributions-more__td">{canEdit && <button className="lg-btn--ghost lg-contributions-more__small" onClick={() => run(() => api.dcPost(`agreements/${a.id}/parties/${p.id}/remove`), 'Party removed.')}>Remove</button>}</td></tr>)}</tbody></table>
        {canEdit && <div className="lg-mt-3 lg-flex lg-contributions-more__row">
          <Field label="Role" w={170}><select aria-label="Role" className="lg-input" value={party.role} onChange={(e) => setParty({ ...party, role: e.target.value })}>{['developer', 'council', 'public_authority', 'landowner', 'other'].map((r) => <option key={r} value={r}>{words(r)}</option>)}</select></Field>
          <Txt label="Party name" w={260} v={party.partyName} on={(v) => setParty({ ...party, partyName: v })} /><Txt label="ABN" w={140} v={party.abn} on={(v) => setParty({ ...party, abn: v })} />
          <button className="lg-btn" onClick={async () => { if (await run(() => api.dcPost(`agreements/${a.id}/parties`, party), 'Party added.')) setParty({ role: 'developer' }); }}>Add party</button></div>}
      </div>}
      {t === 'links' && <div>
        <div className="lg-contributions-more__sub">Development applications</div>
        {a.applications.map((x: any) => <div key={x.id} className="lg-fs-md lg-contributions-more__padding-sp-1-0"><b>{x.applicationNumber}</b> {x.description} {canEdit && <button className="lg-btn--ghost lg-contributions-more__small" onClick={() => run(() => api.dcPost(`agreements/${a.id}/applications/${x.applicationId}/remove`), 'Application unlinked.')}>Unlink</button>}</div>)}
        {canEdit && <div className="lg-flex lg-contributions-more__row"><Txt label="Application number" w={180} v={link.app} on={(v) => setLink({ ...link, app: v })} /><button className="lg-btn--ghost lg-contributions-more__small" onClick={() => run(() => api.dcPost(`agreements/${a.id}/applications`, { applicationNumber: link.app }), 'Application linked.')}>Link</button></div>}
        <div className="lg-contributions-more__sub">Properties and lots</div>
        {a.land.map((x: any) => <div key={x.id} className="lg-fs-md lg-contributions-more__padding-sp-1-0">{x.title || ''}{x.title && x.address ? ', ' : ''}{x.address || ''} {canEdit && <button className="lg-btn--ghost lg-contributions-more__small" onClick={() => run(() => api.dcPost(`agreements/${a.id}/land/${x.id}/remove`), 'Removed.')}>Remove</button>}</div>)}
        {canEdit && <div className="lg-flex lg-contributions-more__row"><Txt label="Lot title, for example Lot 12 DP 758394" w={300} v={link.title} on={(v) => setLink({ ...link, title: v })} /><button className="lg-btn--ghost lg-contributions-more__small" onClick={() => run(() => api.dcPost(`agreements/${a.id}/land`, { title: link.title }), 'Lot added.')}>Add lot</button></div>}
        <div className="lg-contributions-more__sub">Contribution plans</div>
        {a.plans.map((x: any) => <div key={x.id} className="lg-fs-md lg-contributions-more__padding-sp-1-0"><b>{x.code}</b> {x.name}: <StatusChip tone={x.treatment === 'excluded' ? 'warning' : 'neutral'} label={words(x.treatment)} /> {x.notes} {canEdit && <button className="lg-btn--ghost lg-contributions-more__small" onClick={() => run(() => api.dcPost(`agreements/${a.id}/plans/${x.planId}/remove`), 'Plan unlinked.')}>Unlink</button>}</div>)}
        {canEdit && <div className="lg-flex lg-contributions-more__row">
          <Field label="Plan" w={260}><select aria-label="Plan" className="lg-input" value={link.planId || ''} onChange={(e) => setLink({ ...link, planId: e.target.value })}><option value="">Choose…</option>{plans.map((p: any) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}</select></Field>
          <Field label="The agreement makes the plan" w={180}><select aria-label="Treatment" className="lg-input" value={link.treatment || 'additional'} onChange={(e) => setLink({ ...link, treatment: e.target.value })}><option value="excluded">Excluded</option><option value="offset">Offset</option><option value="additional">Additional</option></select></Field>
          <button className="lg-btn--ghost lg-contributions-more__small" onClick={() => run(() => api.dcPost(`agreements/${a.id}/plans`, { planId: link.planId, treatment: link.treatment || 'additional' }), 'Plan linked.')}>Link plan</button></div>}
      </div>}
      {t === 'obligations' && <div>
        <table className="lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th">Ref</th><th className="lg-contributions-more__th">Type</th><th className="lg-contributions-more__th">Obligation</th><th className="lg-contributions-more__th">Trigger</th><th className="lg-contributions-more__th">Due</th><th className="lg-contributions-more__th">Status</th><th className="lg-text-right lg-contributions-more__th">Value</th><th className="lg-text-right lg-contributions-more__th">Received / accepted</th><th className="lg-contributions-more__th"></th></tr></thead>
          <tbody>{a.obligations.map((o: any) => <tr key={o.id}>
            <td className="lg-contributions-more__td">{o.reference}</td><td className="lg-contributions-more__td">{words(o.obligationType)}</td><td className="lg-contributions-more__td">{o.description}{o.projectCode ? <div className="lg-text-muted">Project {o.projectCode}</div> : null}</td>
            <td className="lg-contributions-more__td">{words(o.triggerType)}{o.triggerLots ? ` (${o.triggerLots} lots)` : ''}</td><td className="lg-contributions-more__td">{fmtDate(o.dueDate)}</td><td className="lg-contributions-more__td"><Status s={o.status} /></td>
            <td className="lg-contributions-more__tdr">{fmtMoney(o.value)}</td><td className="lg-contributions-more__tdr">{o.obligationType === 'monetary' ? fmtMoney(o.receivedAmount) : o.acceptedValue != null ? fmtMoney(o.acceptedValue) : ''}</td>
            <td className="lg-contributions-more__td">{canEdit && <ObligationActions o={o} canDecide={canDecide} run={run} confirm={confirm} />}</td></tr>)}</tbody></table>
        {canEdit && !ob && <button className="lg-mt-2 lg-btn--ghost lg-contributions-more__small" onClick={() => setOb({ obligationType: 'monetary', triggerType: 'construction_certificate', indexationBasis: 'cpi' })}>Add obligation</button>}
        {ob && <div className="lg-p-3 lg-mt-2 lg-contributions-more__agreement-tabs-band">
          <div className="lg-flex lg-contributions-more__row">
            <Field label="Type" w={170}><select aria-label="Obligation type" className="lg-input" value={ob.obligationType} onChange={(e) => setOb({ ...ob, obligationType: e.target.value })}><option value="monetary">Monetary contribution</option><option value="land">Land dedication</option><option value="works">Works</option><option value="other">Other public benefit</option></select></Field>
            <Txt label="Description" w={320} v={ob.description} on={(v) => setOb({ ...ob, description: v })} /><Txt label="Value" type="number" w={120} v={ob.value} on={(v) => setOb({ ...ob, value: v })} />
            <Field label="Indexed by" w={130}><select aria-label="Indexed by" className="lg-input" value={ob.indexationBasis} onChange={(e) => setOb({ ...ob, indexationBasis: e.target.value })}><option value="none">Not indexed</option><option value="cpi">CPI</option><option value="fixed_pct">Fixed percentage</option></select></Field></div>
          <div className="lg-flex lg-contributions-more__row">
            <Field label="Trigger" w={230}><select aria-label="Trigger" className="lg-input" value={ob.triggerType} onChange={(e) => setOb({ ...ob, triggerType: e.target.value })}>{['construction_certificate', 'occupation_certificate', 'subdivision_certificate', 'by_date', 'lots_released', 'on_execution', 'other'].map((x) => <option key={x} value={x}>{x === 'by_date' ? 'By a date' : x === 'lots_released' ? 'At a number of lots' : words(x)}</option>)}</select></Field>
            {ob.triggerType === 'by_date' && <Txt label="Due date" type="date" w={160} v={ob.dueDate} on={(v) => setOb({ ...ob, dueDate: v })} />}
            {ob.triggerType === 'lots_released' && <Txt label="Lots" type="number" w={90} v={ob.triggerLots} on={(v) => setOb({ ...ob, triggerLots: v })} />}
            <Txt label="Expected date (for the forecast)" type="date" w={200} v={ob.expectedDate} on={(v) => setOb({ ...ob, expectedDate: v })} />
            <Field label="Credited to plan" w={200}><select aria-label="Credited to plan" className="lg-input" value={ob.planId || ''} onChange={(e) => setOb({ ...ob, planId: e.target.value })}><option value="">No plan</option>{plans.map((p: any) => <option key={p.id} value={p.id}>{p.code}</option>)}</select></Field>
            <button className="lg-btn" onClick={async () => { if (await run(() => api.dcPost(`agreements/${a.id}/obligations`, ob), 'Obligation added.')) setOb(null); }}>Save obligation</button>
            <button className="lg-btn--ghost" onClick={() => setOb(null)}>Cancel</button></div></div>}
      </div>}
      {t === 'securities' && <div>
        <SecuritiesTable rows={a.securities} />
        {canEdit && !sec && <button className="lg-mt-2 lg-btn--ghost lg-contributions-more__small" onClick={() => setSec({ securityType: 'bank_guarantee', agreementId: a.id })}>Record a security</button>}
        {sec && <SecurityForm v={sec} setV={setSec} onSave={async () => { if (await run(() => api.dcPost('securities', sec), 'Security recorded.')) setSec(null); }} />}
      </div>}
      {t === 'documents' && <div>
        <div className="lg-fs-md lg-text-muted lg-mb-2">The executed agreement, the explanatory note, the exhibition material and the registration documents. Each is filed to the records module under the agreement's own file.</div>
        <FileDocuments register="planning_agreement" recordId={a.id} canEdit={canEdit} title={null} />
      </div>}
      {t === 'history' && <HistoryPanel kind="agreement" id={a.id} />}
    </div>
  );
}

function ObligationActions({ o, canDecide, run, confirm }: any) {
  const ask = (title: string, label: string, opts: any = {}) => confirm.ask({ title, consequence: opts.consequence || '', confirmLabel: opts.confirmLabel || 'Save', danger: opts.danger, reason: { label, initial: opts.initial, type: opts.type, validate: opts.validate } });
  const isDate = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? null : 'Write the date as YYYY-MM-DD.');
  const btns: any[] = [];
  if (o.status === 'not_triggered') btns.push(<button key="t" className="lg-btn--ghost lg-contributions-more__small" onClick={async () => { const d = await ask('The trigger has happened', 'Date', { initial: today(), validate: isDate, consequence: 'The obligation becomes due on this date.' }); if (d) run(() => api.dcPost(`obligations/${o.id}/trigger`, { date: d }), 'Now due.'); }}>Trigger</button>);
  if (o.obligationType === 'monetary' && !['paid', 'waived'].includes(o.status)) btns.push(<button key="r" className="lg-btn--ghost lg-contributions-more__small" onClick={async () => {
    const p = await api.dcGet(`obligations/${o.id}/payable`);
    const amt = await ask('Receipt money under the obligation', 'Amount', { initial: String(p.payable), type: 'number', consequence: `Indexed to today it is ${fmtMoney(p.indexed)}, of which ${fmtMoney(p.received)} has been received. Receipting posts to the general ledger.`, confirmLabel: 'Receipt' });
    if (amt) run(() => api.dcPost(`obligations/${o.id}/receipt`, { amount: Number(amt), paidDate: today() }), 'Receipted and posted to the ledger.'); }}>Receipt</button>);
  if (o.obligationType !== 'monetary' && !['delivered', 'accepted', 'waived'].includes(o.status)) btns.push(<button key="d" className="lg-btn--ghost lg-contributions-more__small" onClick={async () => { const d = await ask('Delivered and inspected', 'Date delivered', { initial: today(), validate: isDate }); if (!d) return; const n = await confirm.ask({ title: 'Inspection notes', consequence: 'Optional.', confirmLabel: 'Record delivery', reason: { label: 'Notes', required: false } }); run(() => api.dcPost(`obligations/${o.id}/deliver`, { deliveredDate: d, inspectedDate: d, inspectionNotes: n || null }), 'Delivery recorded.'); }}>Delivered</button>);
  if (canDecide && o.status === 'delivered') btns.push(<button key="a" className="lg-btn--ghost lg-contributions-more__small" onClick={async () => { const v = await ask('Accept it for the council', 'Accepted value', { initial: String(o.value), type: 'number', confirmLabel: 'Accept', consequence: 'Accepting credits the obligation at this value and records you as accepting it.' }); if (v) run(() => api.dcPost(`obligations/${o.id}/accept`, { acceptedValue: Number(v), handoverDate: today() }), 'Accepted.'); }}>Accept</button>);
  if (canDecide && !['paid', 'accepted', 'waived'].includes(o.status)) btns.push(<button key="w" className="lg-btn--ghost lg-contributions-more__small" onClick={async () => { const r = await ask('Waive the obligation', 'Reason', { danger: true, confirmLabel: 'Waive', consequence: 'Waiving is a decision not to collect, and it is recorded with your name.' }); if (r) run(() => api.dcPost(`obligations/${o.id}/waive`, { reason: r }), 'Waived.'); }}>Waive</button>);
  return <div className="lg-flex lg-gap-1 lg-wrap">{btns}</div>;
}

/* ===========================================================================
 * DC-03: SECURITIES
 * ========================================================================= */
function SecuritiesTable({ rows, onOpen }: { rows: any[]; onOpen?: (r: any) => void }) {
  if (!rows.length) return <div className="lg-text-muted lg-fs-md">No securities recorded.</div>;
  return (<table className="lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th">Security</th><th className="lg-contributions-more__th">Type</th><th className="lg-contributions-more__th">Issuer</th><th className="lg-contributions-more__th">Expires</th><th className="lg-contributions-more__th">Status</th><th className="lg-text-right lg-contributions-more__th">Held</th></tr></thead>
    <tbody>{rows.map((s) => <tr key={s.id} className={`${(onOpen) ? 'lg-contributions-more__tr-i3--v1a' : ''}`} onClick={() => onOpen?.(s)}><td className="lg-contributions-more__td"><b>{s.securityNumber}</b></td><td className="lg-contributions-more__td">{words(s.securityType)}</td><td className="lg-contributions-more__td">{s.issuer}</td>
      <td className="lg-contributions-more__td">{fmtDate(s.expiryDate)}{s.daysToExpiry != null && s.daysToExpiry <= 60 && ['held', 'partly_released'].includes(s.status) ? <span className="lg-contributions-more__color-orange-650-4"> ({s.daysToExpiry} days)</span> : null}</td><td className="lg-contributions-more__td"><Status s={s.status} /></td><td className="lg-contributions-more__tdr">{fmtMoney(s.heldAmount)}</td></tr>)}</tbody></table>);
}
function SecurityForm({ v, setV, onSave }: any) {
  return (<div className="lg-p-3 lg-mt-2 lg-contributions-more__agreement-tabs-band"><div className="lg-flex lg-contributions-more__row">
    <Field label="Type" w={170}><select aria-label="Security type" className="lg-input" value={v.securityType} onChange={(e) => setV({ ...v, securityType: e.target.value })}><option value="bank_guarantee">Bank guarantee</option><option value="bond">Bond</option><option value="insurance_bond">Insurance bond</option><option value="cash">Cash</option></select></Field>
    <Txt label="Issuer" w={200} v={v.issuer} on={(x) => setV({ ...v, issuer: x })} /><Txt label="Issuer reference" w={130} v={v.issuerReference} on={(x) => setV({ ...v, issuerReference: x })} />
    <Txt label="Amount" type="number" w={120} v={v.amount} on={(x) => setV({ ...v, amount: x })} /><Txt label="Expires" type="date" w={160} v={v.expiryDate} on={(x) => setV({ ...v, expiryDate: x })} />
    <Txt label="Held at" w={160} v={v.heldLocation} on={(x) => setV({ ...v, heldLocation: x })} />
    <button className="lg-btn" onClick={onSave}>Save security</button><button className="lg-btn--ghost" onClick={() => setV(null)}>Cancel</button></div></div>);
}

export function Securities({ canEdit, canDecide }: { canEdit: boolean; canDecide: boolean }) {
  const [expiring, setExpiring] = useState(false);
  const { data, err, reload } = useLoad<any[]>(() => api.dcGet(expiring ? 'securities/expiring' : 'securities'), [expiring]);
  const [open, setOpen] = useState<string | null>(null);
  const cols: GridCol[] = [
    { key: 'securityNumber', label: 'Security', width: 100, render: (r) => <b className="lg-text-brand">{r.securityNumber}</b> },
    { key: 'securityType', label: 'Type', render: (r) => words(r.securityType) }, { key: 'issuer', label: 'Issuer' }, { key: 'issuerReference', label: 'Issuer reference' },
    { key: 'agreementReference', label: 'Agreement' }, { key: 'expiryDate', label: 'Expires', render: (r) => fmtDate(r.expiryDate) },
    { key: 'daysToExpiry', label: 'Days', align: 'right' }, { key: 'status', label: 'Status', render: (r) => <Status s={r.status} />, value: (r) => r.status },
    { key: 'originalAmount', label: 'Original', align: 'right', render: (r) => fmtMoney(r.originalAmount), value: (r) => Number(r.originalAmount) },
    { key: 'heldAmount', label: 'Held', align: 'right', render: (r) => fmtMoney(r.heldAmount), value: (r) => Number(r.heldAmount) },
  ];
  return (<div>
    <Lead summary="Bank guarantees, bonds and cash held against planning agreements and works in kind.">Each release and call is recorded with its date, the amount left and who approved it. A security shows on the expiring list 60 days before it expires (the lead time is an alert setting).</Lead>
    <label className="lg-fs-md lg-inline-flex lg-gap-2 lg-items-center lg-mb-2"><input type="checkbox" checked={expiring} onChange={(e) => setExpiring(e.target.checked)} /> Only those expiring soon</label>
    <DataGrid gridId="contrib:securities" columns={cols} rows={data || []} error={err} onRowClick={(r) => setOpen(r.id)} actions={[{ label: 'Open', onClick: (r) => setOpen(r.id) }]} empty={emptyState('No securities recorded yet.', 'Record a bank guarantee or bond from its planning agreement, on the Securities tab of the agreement.')} />
    {open && <SecurityDrawer id={open} canEdit={canEdit} canDecide={canDecide} onClose={() => setOpen(null)} onChanged={reload} />}
  </div>);
}
function SecurityDrawer({ id, canEdit, canDecide, onClose, onChanged }: any) {
  const { data: s, err, reload } = useLoad<any>(() => api.dcGet(`securities/${id}`), [id]);
  const flash = useFlash(); const confirm = useConfirm();
  const [t, setT] = useState('events');
  if (!s) return <Drawer title="Security" onClose={onClose}>{err ? <div className="lg-err" role="alert">{err}</div> : <div className="lg-text-muted">Loading…</div>}</Drawer>;
  const act = async (kind: 'release' | 'call') => {
    const amt = await confirm.ask({ title: kind === 'call' ? 'Call on the security' : 'Release the security', consequence: `${fmtMoney(s.heldAmount)} is held. Leave the amount as it is to ${kind} all of it.`, confirmLabel: 'Next', danger: kind === 'call', reason: { label: 'Amount', type: 'number', initial: String(s.heldAmount) } });
    if (!amt) return;
    const why = await confirm.ask({ title: 'Why?', consequence: 'Recorded with the amount, the date and your name as approver.', confirmLabel: kind === 'call' ? 'Call it' : 'Release it', danger: kind === 'call', reason: { label: 'Reason' } });
    if (!why) return;
    try { await api.dcPost(`securities/${id}/${kind}`, { amount: Number(amt), reason: why, date: today() }); flash.setFlash(kind === 'call' ? 'Called.' : 'Released.'); reload(); onChanged(); } catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); }
  };
  const live = ['held', 'partly_released'].includes(s.status);
  return (<Drawer title={`${s.securityNumber} ${words(s.securityType)}`} subtitle={words(s.status)} onClose={onClose} width={820}>
    {flash.flashRegion}{confirm.node}
    <div className="lg-flex lg-gap-5 lg-wrap lg-fs-md lg-mb-3"><span>Issuer <b>{s.issuer || 'n/a'}</b></span><span>Issuer reference <b>{s.issuerReference || 'n/a'}</b></span><span>Original <b>{fmtMoney(s.originalAmount)}</b></span><span>Held <b>{fmtMoney(s.heldAmount)}</b></span><span>Expires <b>{fmtDate(s.expiryDate) || 'no expiry'}</b></span><span>Held at <b>{s.heldLocation || 'n/a'}</b></span><span>Agreement <b>{s.agreementReference || 'n/a'}</b></span></div>
    {live && canDecide && <div className="lg-flex lg-gap-2 lg-mb-3"><button className="lg-btn--ghost lg-contributions-more__small" onClick={() => act('release')}>Release</button><button className="lg-btn--ghost lg-contributions-more__small" onClick={() => act('call')}>Call</button>
      {canEdit && <button className="lg-btn--ghost lg-contributions-more__small" onClick={async () => { const d = await confirm.ask({ title: 'New expiry date', consequence: 'Recorded in the history.', confirmLabel: 'Save', reason: { label: 'Date', validate: (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? null : 'Write the date as YYYY-MM-DD.') } }); if (d) { try { await api.dcPost(`securities/${id}/extend`, { expiryDate: d }); reload(); onChanged(); } catch (e: any) { flash.setFlash(e?.message, 'fail'); } } }}>Extend expiry</button>}</div>}
    {live && !canDecide && <div className="lg-fs-md lg-text-muted lg-mb-3">Releasing or calling a security needs the works in kind decision permission.</div>}
    <div className="lg-flex lg-gap-2 lg-mb-3">{[['events', 'Release and call history'], ['documents', 'Documents'], ['history', 'Audit history']].map(([k, l]) => <button key={k} type="button" className={`lg-btn--ghost lg-btn--compact ${((t === k)) ? 'lg-contributions-more__button-i12--v1a' : ''}`} aria-pressed={t === k} onClick={() => setT(k)}>{l}</button>)}</div>
    {t === 'events' && <table className="lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th">Date</th><th className="lg-contributions-more__th">What</th><th className="lg-text-right lg-contributions-more__th">Amount</th><th className="lg-text-right lg-contributions-more__th">Held after</th><th className="lg-contributions-more__th">Approved by</th><th className="lg-contributions-more__th">Reason</th></tr></thead>
      <tbody>{s.events.map((e: any) => <tr key={e.id}><td className="lg-contributions-more__td">{fmtDate(e.eventDate)}</td><td className="lg-contributions-more__td">{words(e.kind)}</td><td className="lg-contributions-more__tdr">{fmtMoney(e.amount)}</td><td className="lg-contributions-more__tdr">{fmtMoney(e.heldAfter)}</td><td className="lg-contributions-more__td">{e.approverName}</td><td className="lg-contributions-more__td">{e.reason}</td></tr>)}</tbody></table>}
    {t === 'documents' && <FileDocuments register="contribution_security" recordId={s.id} canEdit={canEdit} title={null} />}
    {t === 'history' && <HistoryPanel kind="security" id={s.id} />}
  </Drawer>);
}

/* ===========================================================================
 * DC-07: INFRASTRUCTURE PROJECTS
 * ========================================================================= */
const SOURCE_LABEL: Record<string, string> = { s7_11: 's7.11 plan', s7_12: 's7.12 plan', planning_agreement: 'Planning agreement', works_in_kind: 'Works in kind', grant: 'Grant', general_revenue: 'General revenue', loan: 'Loan' };
export function InfrastructureProjects({ canEdit }: { canEdit: boolean }) {
  const { data, err, reload } = useLoad<any[]>(() => api.dcGet('projects'), []);
  const [open, setOpen] = useState<string | null>(null);
  const cols: GridCol[] = [
    { key: 'code', label: 'Project', width: 110, render: (r) => <b className="lg-text-brand">{r.code}</b> }, { key: 't1ProjectNumber', label: 'TechnologyOne', width: 110 },
    { key: 'name', label: 'Name' }, { key: 'assetClass', label: 'Asset class' }, { key: 'status', label: 'Status', render: (r) => <><Status s={r.status} />{r.behindSchedule ? <StatusChip tone="bad" label="Behind" /> : null}</>, value: (r) => r.status },
    { key: 'plannedCompletion', label: 'Planned completion', render: (r) => fmtDate(r.plannedCompletion) },
    { key: 'sources', label: 'Funded from', render: (r) => r.sources.map((s: string) => SOURCE_LABEL[s]).join(', ') },
    { key: 'estimatedCost', label: 'Estimate', align: 'right', render: (r) => fmtMoney(r.estimatedCost), value: (r) => Number(r.estimatedCost) },
    { key: 'allocated', label: 'Allocated', align: 'right', render: (r) => fmtMoney(r.allocated), value: (r) => Number(r.allocated) },
    { key: 'spent', label: 'Spent', align: 'right', render: (r) => fmtMoney(r.spent), value: (r) => Number(r.spent) },
    { key: 'unfunded', label: 'Unfunded', align: 'right', render: (r) => fmtMoney(r.unfunded), value: (r) => Number(r.unfunded) },
  ];
  return (<div>
    <Lead summary="What the council is building, what it will cost, when, and where the money comes from.">A project is funded from one or more sources by year. Money spent on it is split across those sources in proportion, and the share from a contribution plan draws that plan down.</Lead>
    <DataGrid gridId="contrib:projects" columns={cols} rows={data || []} error={err} onRowClick={(r) => setOpen(r.id)} actions={[{ label: 'Open', onClick: (r) => setOpen(r.id) }]}
      createLabel={canEdit ? 'New project' : undefined} onCreate={canEdit ? () => setOpen('new') : undefined} empty={emptyState('No infrastructure projects yet.', 'Add a project with New project, then allocate its funding by source and year.')} />
    {open && <ProjectDrawer id={open} canEdit={canEdit} onClose={() => setOpen(null)} onChanged={(nid?: string) => { reload(); if (nid) setOpen(nid); }} />}
  </div>);
}
function ProjectDrawer({ id, canEdit, onClose, onChanged }: any) {
  const isNew = id === 'new';
  const { data, err, reload } = useLoad<any>(() => (isNew ? Promise.resolve({ status: 'planned', indexationBasis: 'cpi', estimatedCost: 0, funding: [], works: [], spends: [], bySource: [], byYear: [] }) : api.dcGet(`projects/${id}`)), [id]);
  const plans = useLoad<any[]>(() => api.contribPlans(), []);
  const agreements = useLoad<any[]>(() => api.dcGet('agreements'), []);
  const [p, setP] = useState<any>(null); const [fund, setFund] = useState<any>(null); const [sp, setSp] = useState<any>(null); const [t, setT] = useState('details');
  const flash = useFlash();
  useEffect(() => { if (data) setP(data); }, [data]);
  if (!p) return <Drawer title="Infrastructure project" onClose={onClose}>{err ? <div className="lg-err" role="alert">{err}</div> : <div className="lg-text-muted">Loading…</div>}</Drawer>;
  const set = (k: string, v: any) => setP((x: any) => ({ ...x, [k]: v }));
  const go = async (fn: () => Promise<any>, ok: string) => { try { const r = await fn(); flash.setFlash(ok); reload(); onChanged(); return r || true; } catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); return null; } };
  const tabs = isNew ? ['details'] : ['details', 'funding', 'spend', 'works', 'history'];
  return (<Drawer title={isNew ? 'New infrastructure project' : `${p.code} ${p.name}`} subtitle={isNew ? undefined : words(p.status)} onClose={onClose} width={980}
    footer={canEdit && t === 'details' && <><button className="lg-btn--ghost" onClick={onClose}>Close</button><button className="lg-btn" onClick={async () => { try { const r = await api.dcPost('projects', p); flash.setFlash('Saved.'); if (isNew) onChanged(r.id); else { reload(); onChanged(); } } catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); } }}>Save</button></>}>
    {flash.flashRegion}
    <div className="lg-flex lg-gap-2 lg-mb-3">{tabs.map((k) => <button key={k} type="button" className={`lg-btn--ghost lg-btn--compact ${((t === k)) ? 'lg-contributions-more__button-i13--v1a' : ''}`} aria-pressed={t === k} onClick={() => setT(k)}>{words(k)}</button>)}</div>
    {t === 'details' && <fieldset disabled={!canEdit} className="lg-p-0 lg-m-0 lg-contributions-more__border-none">
      <div className="lg-flex lg-contributions-more__row">{isNew && <Txt label="Code (blank to number it)" w={170} v={p.code} on={(v) => set('code', v)} />}<Txt label="Name" w={360} v={p.name} on={(v) => set('name', v)} /><Txt label="TechnologyOne project or job" w={190} v={p.t1ProjectNumber} on={(v) => set('t1ProjectNumber', v)} /></div>
      <div className="lg-flex lg-contributions-more__row"><Txt label="Asset class" w={180} v={p.assetClass} on={(v) => set('assetClass', v)} /><Txt label="Location" w={260} v={p.location} on={(v) => set('location', v)} />
        <Field label="Status" w={160}><select aria-label="Status" className="lg-input" value={p.status} onChange={(e) => set('status', e.target.value)}>{['proposed', 'planned', 'design', 'construction', 'completed', 'deferred', 'cancelled'].map((s) => <option key={s} value={s}>{words(s)}</option>)}</select></Field></div>
      <div className="lg-flex lg-contributions-more__row"><Txt label="Estimated cost" type="number" w={150} v={p.estimatedCost} on={(v) => set('estimatedCost', v)} /><Txt label="Estimate date" type="date" w={160} v={p.estimateDate} on={(v) => set('estimateDate', v)} />
        <Field label="Indexed by" w={160}><select aria-label="Indexed by" className="lg-input" value={p.indexationBasis} onChange={(e) => set('indexationBasis', e.target.value)}><option value="none">Not indexed</option><option value="cpi">CPI</option><option value="ppi_roads">Road construction PPI</option><option value="fixed_pct">Fixed percentage</option></select></Field></div>
      <div className="lg-flex lg-contributions-more__row"><Txt label="Planned start" type="date" w={160} v={p.plannedStart} on={(v) => set('plannedStart', v)} /><Txt label="Planned completion" type="date" w={160} v={p.plannedCompletion} on={(v) => set('plannedCompletion', v)} />
        <Txt label="Actual start" type="date" w={160} v={p.actualStart} on={(v) => set('actualStart', v)} /><Txt label="Actual completion" type="date" w={160} v={p.actualCompletion} on={(v) => set('actualCompletion', v)} /></div>
      <label className="lg-block lg-contributions-more__lbl">Notes</label><textarea aria-label="Notes" className="lg-input lg-contributions-more__min-height-44px" value={p.notes || ''} onChange={(e) => set('notes', e.target.value)} />
    </fieldset>}
    {t === 'funding' && <div>
      <div className="lg-contributions-more__sub">By source</div>
      <table className="lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th">Source</th><th className="lg-text-right lg-contributions-more__th">Share</th><th className="lg-text-right lg-contributions-more__th">Allocated</th><th className="lg-text-right lg-contributions-more__th">Drawn</th></tr></thead>
        <tbody>{p.bySource.map((s: any, i: number) => <tr key={i}><td className="lg-contributions-more__td">{s.label}</td><td className="lg-contributions-more__tdr">{s.sharePct}%</td><td className="lg-contributions-more__tdr">{fmtMoney(s.allocated)}</td><td className="lg-contributions-more__tdr">{fmtMoney(s.drawn)}</td></tr>)}</tbody></table>
      <div className="lg-contributions-more__sub">By year</div>
      <table className="lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th">Year</th>{Object.keys(SOURCE_LABEL).map((k) => <th key={k} className="lg-text-right lg-contributions-more__th">{SOURCE_LABEL[k]}</th>)}<th className="lg-text-right lg-contributions-more__th">Total</th></tr></thead>
        <tbody>{p.byYear.map((y: any) => <tr key={y.financialYear}><td className="lg-contributions-more__td">{y.financialYear}</td>{Object.keys(SOURCE_LABEL).map((k) => <td key={k} className="lg-contributions-more__tdr">{y.bySource[k] ? fmtMoneyRounded(y.bySource[k]) : ''}</td>)}<td className="lg-contributions-more__tdr"><b>{fmtMoneyRounded(y.total)}</b></td></tr>)}</tbody></table>
      <div className="lg-contributions-more__sub">Allocations</div>
      {p.funding.map((f: any) => <div key={f.id} className="lg-fs-md lg-contributions-more__padding-sp-1-0">{f.financialYear}: {SOURCE_LABEL[f.sourceType]} {f.planCode || f.agreementReference || f.sourceReference || ''} <b>{fmtMoney(f.amount)}</b> {canEdit && <button className="lg-btn--ghost lg-contributions-more__small" onClick={() => go(() => api.dcPost(`projects/${p.id}/funding/${f.id}/remove`), 'Allocation removed.')}>Remove</button>}</div>)}
      {canEdit && !fund && <button className="lg-mt-2 lg-btn--ghost lg-contributions-more__small" onClick={() => setFund({ sourceType: 's7_11' })}>Add allocation</button>}
      {fund && <div className="lg-p-3 lg-mt-2 lg-flex lg-contributions-more__row-2">
        <Field label="Source" w={170}><select aria-label="Source" className="lg-input" value={fund.sourceType} onChange={(e) => setFund({ ...fund, sourceType: e.target.value })}>{Object.entries(SOURCE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        {(fund.sourceType === 's7_11' || fund.sourceType === 's7_12') && <Field label="Plan" w={220}><select aria-label="Plan" className="lg-input" value={fund.planId || ''} onChange={(e) => setFund({ ...fund, planId: e.target.value })}><option value="">Choose…</option>{(plans.data || []).filter((x: any) => x.planType === (fund.sourceType === 's7_11' ? 's7.11' : 's7.12')).map((x: any) => <option key={x.id} value={x.id}>{x.code} {x.name}</option>)}</select></Field>}
        {fund.sourceType === 'planning_agreement' && <Field label="Agreement" w={220}><select aria-label="Agreement" className="lg-input" value={fund.agreementId || ''} onChange={(e) => setFund({ ...fund, agreementId: e.target.value })}><option value="">Choose…</option>{(agreements.data || []).map((x: any) => <option key={x.id} value={x.id}>{x.reference} {x.title}</option>)}</select></Field>}
        {['grant', 'general_revenue', 'loan', 'works_in_kind'].includes(fund.sourceType) && <Txt label="Reference" w={200} v={fund.sourceReference} on={(v) => setFund({ ...fund, sourceReference: v })} />}
        <Txt label="Financial year (2027/28)" w={170} v={fund.financialYear} on={(v) => setFund({ ...fund, financialYear: v })} /><Txt label="Amount" type="number" w={130} v={fund.amount} on={(v) => setFund({ ...fund, amount: v })} />
        <button className="lg-btn" onClick={async () => { if (await go(() => api.dcPost(`projects/${p.id}/funding`, fund), 'Allocation added.')) setFund(null); }}>Save</button><button className="lg-btn--ghost" onClick={() => setFund(null)}>Cancel</button></div>}
    </div>}
    {t === 'spend' && <div>
      {canEdit && <div className="lg-mb-3 lg-flex lg-contributions-more__row"><Txt label="Date" type="date" w={160} v={sp?.spentDate || today()} on={(v) => setSp({ ...(sp || {}), spentDate: v })} /><Txt label="Description" w={300} v={sp?.description} on={(v) => setSp({ ...(sp || {}), description: v })} />
        <Txt label="Reference" w={130} v={sp?.reference} on={(v) => setSp({ ...(sp || {}), reference: v })} /><Txt label="Amount" type="number" w={130} v={sp?.amount} on={(v) => setSp({ ...(sp || {}), amount: v })} />
        <button className="lg-btn" onClick={async () => { if (await go(() => api.dcPost(`projects/${p.id}/spend`, { ...sp, spentDate: sp?.spentDate || today() }), 'Spent, and split across the funding sources.')) setSp(null); }}>Record spend</button></div>}
      <table className="lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th">Date</th><th className="lg-contributions-more__th">Description</th><th className="lg-contributions-more__th">Reference</th><th className="lg-text-right lg-contributions-more__th">Amount</th><th className="lg-contributions-more__th">Split</th></tr></thead>
        <tbody>{p.spends.map((s: any) => <tr key={s.id}><td className="lg-contributions-more__td">{fmtDate(s.spentDate)}</td><td className="lg-contributions-more__td">{s.description}</td><td className="lg-contributions-more__td">{s.reference}</td><td className="lg-contributions-more__tdr">{fmtMoney(s.amount)}</td>
          <td className="lg-contributions-more__td">{(s.lines || []).map((l: any, i: number) => <div key={i}>{SOURCE_LABEL[l.sourceType]} {l.planCode || l.agreementReference || ''}: {fmtMoney(l.amount)} ({Number(l.sharePct)}%)</div>)}</td></tr>)}</tbody></table>
    </div>}
    {t === 'works' && <div>{p.works.length ? p.works.map((w: any) => <div key={w.id} className="lg-fs-md lg-contributions-more__padding-sp-1-0"><b>{w.planCode} {w.workRef}</b> {w.description} · {w.currentYear || 'no year'} · {words(w.status)} · {fmtMoney(w.contributionFunded)}</div>) : <div className="lg-text-muted lg-fs-md">No works from a plan's schedule are under this project. Link them from the Works Schedule.</div>}</div>}
    {t === 'history' && <HistoryPanel kind="project" id={p.id} />}
  </Drawer>);
}

/* ===========================================================================
 * DC-06: OUTSTANDING AND AGEING
 * ========================================================================= */
export function OutstandingContributions({ canEdit }: { canEdit: boolean }) {
  const [f, setF] = useState<any>({});
  const plans = useLoad<any[]>(() => api.contribPlans(), []);
  const projects = useLoad<any[]>(() => api.dcGet('projects/pick'), []);
  const { data, err, reload } = useLoad<any>(() => api.dcGet('outstanding', f), [JSON.stringify(f)]);
  const [by, setBy] = useState('byPlan');
  const flash = useFlash(); const confirm = useConfirm();
  const [hist, setHist] = useState<any>(null);
  const arrange = async (r: any) => {
    const kind = await confirm.ask({ title: `Arrangement for ${r.levyNumber}`, consequence: 'Type deferred, instalments, or none to end an arrangement.', confirmLabel: 'Next', reason: { label: 'Arrangement', initial: 'deferred', validate: (v) => (['deferred', 'instalments', 'none'].includes(v.trim().toLowerCase()) ? null : 'Type deferred, instalments or none.') } });
    if (!kind) return;
    const k = kind.trim().toLowerCase(); const body: any = { kind: k };
    if (k === 'deferred') { const d = await confirm.ask({ title: 'Deferred to', consequence: 'YYYY-MM-DD', confirmLabel: 'Defer', reason: { label: 'Date' } }); if (!d) return; body.deferredUntil = d; }
    if (k === 'instalments') {
      const n = await confirm.ask({ title: 'How many instalments?', consequence: 'Between 2 and 60.', confirmLabel: 'Next', reason: { label: 'Instalments', type: 'number', initial: '4' } }); if (!n) return;
      const d = await confirm.ask({ title: 'First instalment due', consequence: 'YYYY-MM-DD. Later instalments fall due every three months.', confirmLabel: 'Agree instalments', reason: { label: 'Date' } }); if (!d) return;
      Object.assign(body, { instalments: Number(n), firstDue: d, intervalMonths: 3 });
    }
    try { await api.dcPost(`levies/${r.id}/arrangement`, body); flash.setFlash('Arrangement recorded.'); reload(); } catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); }
  };
  const cols: GridCol[] = [
    { key: 'levyNumber', label: 'Levy', width: 100, render: (r) => <b className="lg-text-brand">{r.levyNumber}</b> }, { key: 'planCode', label: 'Plan', width: 90 },
    { key: 'applicationNumber', label: 'Development' }, { key: 'developer', label: 'Developer' }, { key: 'address', label: 'Property' }, { key: 'projectCode', label: 'Project' },
    { key: 'dueTrigger', label: 'Due on', render: (r) => words(r.dueTrigger) }, { key: 'effectiveDue', label: 'Due', render: (r) => fmtDate(r.effectiveDue) },
    { key: 'bucket', label: 'Ageing', render: (r) => <StatusChip tone={r.bucket === 'd90' || r.bucket === 'd60' ? 'bad' : r.bucket === 'd30' || r.bucket === 'due' ? 'warning' : 'neutral'} label={data?.ageing?.[r.bucket]?.label || r.bucket} />, value: (r) => r.daysPastDue },
    { key: 'arrangement', label: 'Arrangement' },
    { key: 'base', label: 'Levied', align: 'right', render: (r) => fmtMoney(r.base), value: (r) => Number(r.base) },
    { key: 'indexFactor', label: 'Index', align: 'right' },
    { key: 'payableToday', label: 'Payable today', align: 'right', render: (r) => <b>{fmtMoney(r.payableToday)}</b>, value: (r) => Number(r.payableToday) },
  ];
  const groups: Record<string, string> = { byPlan: 'Plan', byDevelopment: 'Development', byDeveloper: 'Developer', byProperty: 'Property', byProject: 'Project' };
  return (<div>
    {flash.flashRegion}{confirm.node}
    <div className="lg-mb-3 lg-flex lg-contributions-more__row">
      <Field label="Plan" w={220}><select aria-label="Plan" className="lg-input" value={f.planId || ''} onChange={(e) => setF({ ...f, planId: e.target.value })}><option value="">All plans</option>{(plans.data || []).map((p: any) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}</select></Field>
      <Field label="Project" w={200}><select aria-label="Project" className="lg-input" value={f.projectId || ''} onChange={(e) => setF({ ...f, projectId: e.target.value })}><option value="">All projects</option>{(projects.data || []).map((p: any) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}</select></Field>
      <Txt label="Development" w={150} v={f.application} on={(v) => setF({ ...f, application: v })} /><Txt label="Developer" w={160} v={f.developer} on={(v) => setF({ ...f, developer: v })} /><Txt label="Property" w={170} v={f.property} on={(v) => setF({ ...f, property: v })} />
    </div>
    {err && <div className="lg-err" role="alert">{err}</div>}
    {data && <>
      <KpiTiles items={Object.entries<any>(data.ageing).map(([k, a]): KpiTile => ({ key: k, label: a.label, value: fmtMoneyRounded(a.base), context: `${a.count} levies, ${fmtMoneyRounded(a.payableToday)} payable today`, severity: k === 'd90' || k === 'd60' ? (a.count ? 'crit' : undefined) : k === 'd30' && a.count ? 'warn' : undefined }))} />
      <div className="lg-fs-md lg-contributions-more__margin-sp-3-0">Outstanding <b>{fmtMoney(data.totalBase)}</b> across {data.rows.length} levies, <b>{fmtMoney(data.totalPayable)}</b> payable today with indexation. {data.agrees ? <span className="lg-text-success">The register agrees: {fmtMoney(data.registerTotal)} across {data.registerCount} levies for the same filters.</span> : <span className="lg-contributions-more__color-red-600">The register says {fmtMoney(data.registerTotal)} across {data.registerCount}.</span>}</div>
      <DataGrid gridId="contrib:outstanding" columns={cols} rows={data.rows} error={null} empty={emptyState('Nothing is outstanding for these filters.', 'Clear a filter above to see every outstanding levy.')}
        actions={[
          ...(canEdit ? [{ label: 'Defer or put on instalments', onClick: arrange }] : []),
          { label: 'History', onClick: (r: any) => setHist(r) },
        ]} />
      <div className="lg-contributions-more__sub">Grouped by <select aria-label="Group by" className="lg-input lg-inline-block lg-contributions-more__width-160px" value={by} onChange={(e) => setBy(e.target.value)}>{Object.entries(groups).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
      <table className="lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th">{groups[by]}</th><th className="lg-text-right lg-contributions-more__th">Levies</th><th className="lg-text-right lg-contributions-more__th">Outstanding</th><th className="lg-text-right lg-contributions-more__th">Payable today</th></tr></thead>
        <tbody>{(data[by] || []).map((g: any) => <tr key={String(g.key)}><td className="lg-contributions-more__td">{g.label}</td><td className="lg-contributions-more__tdr">{g.count}</td><td className="lg-contributions-more__tdr">{fmtMoney(g.base)}</td><td className="lg-contributions-more__tdr">{fmtMoney(g.payableToday)}</td></tr>)}</tbody></table>
    </>}
    {hist && <Drawer title={`History of ${hist.levyNumber}`} onClose={() => setHist(null)} width={820} dismissOnBackdrop><HistoryPanel kind="levy" id={hist.id} /></Drawer>}
  </div>);
}

/* ===========================================================================
 * DC-05: FORECAST
 * ========================================================================= */
export function ContributionsForecast({ canEdit }: { canEdit: boolean }) {
  const scen = useLoad<any[]>(() => api.dcGet('forecast/scenarios'), []);
  const plans = useLoad<any[]>(() => api.contribPlans(), []);
  const [sid, setSid] = useState(''); const [planId, setPlanId] = useState('');
  const { data, err, reload } = useLoad<any>(() => api.dcGet('forecast', { scenarioId: sid, planId }), [sid, planId]);
  const cmp = useLoad<any>(() => api.dcGet('forecast/compare', { planId }), [planId]);
  const growth = useLoad<any[]>(() => (sid || scen.data?.[0]?.id ? api.dcGet('forecast/growth', { scenarioId: sid || scen.data?.[0]?.id, planId }) : Promise.resolve([])), [sid, planId, scen.data?.length]);
  const [g, setG] = useState<any>({});
  const flash = useFlash(); const confirm = useConfirm();
  const [open, setOpen] = useState<string | null>(null);
  const scenarioId = sid || scen.data?.[0]?.id || '';
  const saveGrowth = async () => { try { await api.dcPost('forecast/growth', { ...g, scenarioId }); flash.setFlash('Assumption saved. The forecast has been recalculated.'); setG({}); reload(); growth.reload(); cmp.reload(); } catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); } };
  return (<div>
    {flash.flashRegion}{confirm.node}
    <Lead summary="Ten years of projected contributions income by plan and year, from four sources.">Levied but unpaid (expected on its trigger), approved but not yet levied, planning agreement money, and the officer's own growth assumptions at each plan's rates, grown by the scenario's index. Save a forecast to read next year's receipts against it.</Lead>
    <div className="lg-mb-3 lg-flex lg-contributions-more__row">
      <Field label="Scenario" w={200}><select aria-label="Scenario" className="lg-input" value={sid} onChange={(e) => setSid(e.target.value)}>{(scen.data || []).map((s: any) => <option key={s.id} value={s.id}>{s.name} ({s.kind})</option>)}</select></Field>
      <Field label="Plan" w={240}><select aria-label="Plan" className="lg-input" value={planId} onChange={(e) => setPlanId(e.target.value)}><option value="">All plans</option>{(plans.data || []).map((p: any) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}</select></Field>
      {canEdit && <button className="lg-btn--ghost lg-contributions-more__small" onClick={async () => { const name = await confirm.ask({ title: 'New scenario from this one', consequence: 'The growth assumptions are copied and scaled, for example 70 for a low case or 130 for a high case.', confirmLabel: 'Next', reason: { label: 'Name', placeholder: 'Low growth' } }); if (!name) return; const pct = await confirm.ask({ title: 'Scale the growth to', consequence: 'Per cent of this scenario.', confirmLabel: 'Create', reason: { label: 'Per cent', type: 'number', initial: '70' } }); if (!pct) return; try { await api.dcPost('forecast/scenarios', { name, kind: Number(pct) < 100 ? 'low' : Number(pct) > 100 ? 'high' : 'custom', copyFrom: scenarioId, growthFactorPct: Number(pct) }); scen.reload(); cmp.reload(); flash.setFlash('Scenario created.'); } catch (e: any) { flash.setFlash(e?.message, 'fail'); } }}>New scenario</button>}
      {canEdit && <button className="lg-btn--ghost lg-contributions-more__small" onClick={async () => { const label = await confirm.ask({ title: 'Save this forecast', consequence: 'It is kept exactly as it stands today, so next year\'s actual receipts can be read against it.', confirmLabel: 'Save forecast', reason: { label: 'Label', initial: `${data?.scenario?.name || 'Base'} forecast ${today()}` } }); if (!label) return; try { await api.dcPost('forecast/snapshots', { scenarioId, label }); flash.setFlash('Forecast saved.'); reload(); } catch (e: any) { flash.setFlash(e?.message, 'fail'); } }}>Save forecast</button>}
    </div>
    {err && <div className="lg-err" role="alert">{err}</div>}
    {data && <div className="lg-contributions-more__overflow-x-auto">
      <table className="lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th">Plan</th>{data.years.map((y: string) => <th key={y} className="lg-text-right lg-contributions-more__th">{y}</th>)}<th className="lg-text-right lg-contributions-more__th">Ten years</th></tr></thead>
        <tbody>{data.plans.map((p: any) => [
          <tr key={p.code} className="lg-pointer" onClick={() => setOpen(open === p.code ? null : p.code)}><td className="lg-fw-700 lg-contributions-more__td">{open === p.code ? '▾' : '▸'} {p.code} <span className="lg-fw-400 lg-text-muted">{p.catchment || ''}</span></td>{data.years.map((y: string) => <td key={y} className="lg-contributions-more__tdr">{fmtMoneyRounded(p.total[y])}</td>)}<td className="lg-contributions-more__tdr"><b>{fmtMoneyRounded(p.tenYear)}</b></td></tr>,
          ...(open === p.code ? Object.keys(data.sourceLabels).map((k) => <tr key={p.code + k}><td className="lg-pl-6 lg-text-muted lg-contributions-more__td">{data.sourceLabels[k]}</td>{data.years.map((y: string) => <td key={y} className="lg-text-muted lg-contributions-more__tdr">{p.sources[k][y] ? fmtMoneyRounded(p.sources[k][y]) : ''}</td>)}<td className="lg-contributions-more__td"></td></tr>) : []),
        ])}</tbody>
        <tfoot><tr><td className="lg-fw-800 lg-contributions-more__td">All plans</td>{data.years.map((y: string) => <td key={y} className="lg-fw-800 lg-contributions-more__tdr">{fmtMoneyRounded(data.totals.byYear[y])}</td>)}<td className="lg-contributions-more__td"></td></tr></tfoot></table>
      {data.totals.unscheduled > 0 && <div className="lg-fs-md lg-text-muted lg-mt-2">{fmtMoney(data.totals.unscheduled)} of agreement money has no due or expected date and is not in any year. Give those obligations an expected date to place them.</div>}
      <div className="lg-grid lg-gap-3 lg-mt-4 lg-contributions-more__div-i4">
        <DashCard title="Actual against forecast" sub={data.actualVsForecast.snapshot ? data.actualVsForecast.snapshot.label : 'no forecast saved yet'}>
          <table className="lg-contributions-more__tbl"><tbody>{data.actualVsForecast.rows.map((r: any) => <tr key={r.financialYear}><td className="lg-contributions-more__td">{r.financialYear}{r.toDate ? ' to date' : ''}</td><td className="lg-contributions-more__tdr">forecast {r.forecast == null ? '—' : fmtMoneyRounded(r.forecast)}</td><td className="lg-contributions-more__tdr">actual <b>{fmtMoneyRounded(r.actual)}</b></td></tr>)}</tbody></table>
        </DashCard>
        <DashCard title="Scenarios compared">
          <table className="lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th">Scenario</th><th className="lg-text-right lg-contributions-more__th">Next 3 years</th><th className="lg-text-right lg-contributions-more__th">Ten years</th></tr></thead>
            <tbody>{(cmp.data?.scenarios || []).map((s: any) => <tr key={s.id}><td className="lg-contributions-more__td">{s.name}</td><td className="lg-contributions-more__tdr">{fmtMoneyRounded(cmp.data.years.slice(0, 3).reduce((t: number, y: string) => t + Number(s.byYear[y] || 0), 0))}</td><td className="lg-contributions-more__tdr">{fmtMoneyRounded(s.tenYear)}</td></tr>)}</tbody></table>
        </DashCard>
      </div>
      <div className="lg-contributions-more__sub">Growth assumptions ({data.scenario.name})</div>
      <table className="lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th">Plan</th><th className="lg-contributions-more__th">Year</th><th className="lg-text-right lg-contributions-more__th">Dwellings</th><th className="lg-text-right lg-contributions-more__th">Lots</th><th className="lg-contributions-more__th">Notes</th></tr></thead>
        <tbody>{(growth.data || []).map((x: any) => <tr key={x.id} className={`${(canEdit) ? 'lg-contributions-more__tr-i5--v1a' : ''}`} onClick={() => canEdit && setG({ planId: x.planId, financialYear: x.financialYear, dwellings: x.dwellings, lots: x.lots, notes: x.notes })}><td className="lg-contributions-more__td">{x.planCode}</td><td className="lg-contributions-more__td">{x.financialYear}</td><td className="lg-contributions-more__tdr">{Number(x.dwellings)}</td><td className="lg-contributions-more__tdr">{Number(x.lots)}</td><td className="lg-contributions-more__td">{x.notes}</td></tr>)}</tbody></table>
      {canEdit && <div className="lg-mt-2 lg-flex lg-contributions-more__row">
        <Field label="Plan" w={180}><select aria-label="Assumption plan" className="lg-input" value={g.planId || ''} onChange={(e) => setG({ ...g, planId: e.target.value })}><option value="">Choose…</option>{(plans.data || []).map((p: any) => <option key={p.id} value={p.id}>{p.code}</option>)}</select></Field>
        <Field label="Year" w={120}><select aria-label="Assumption year" className="lg-input" value={g.financialYear || ''} onChange={(e) => setG({ ...g, financialYear: e.target.value })}><option value="">Choose…</option>{data.years.map((y: string) => <option key={y} value={y}>{y}</option>)}</select></Field>
        <Txt label="Dwellings" type="number" w={110} v={g.dwellings} on={(v) => setG({ ...g, dwellings: v })} /><Txt label="Lots" type="number" w={100} v={g.lots} on={(v) => setG({ ...g, lots: v })} /><Txt label="Notes" w={240} v={g.notes} on={(v) => setG({ ...g, notes: v })} />
        <button className="lg-btn" onClick={saveGrowth}>Save assumption</button></div>}
    </div>}
  </div>);
}

/* ===========================================================================
 * DC-08: FUNDING GAP AND DELIVERY
 * ========================================================================= */
export function FundingGap() {
  const plans = useLoad<any[]>(() => api.contribPlans(), []);
  const [planId, setPlanId] = useState('');
  const { data, err } = useLoad<any>(() => api.dcGet('funding-gap', { planId }), [planId]);
  return (<div>
    <Lead summary="Money held plus money forecast, against what each plan's works schedule commits it to, year by year.">The first year a plan goes into deficit is marked, and so are years where money is held with no works scheduled. Works behind the year their plan programmed them for are listed underneath.</Lead>
    <Field label="Plan" w={260}><select aria-label="Plan" className="lg-input" value={planId} onChange={(e) => setPlanId(e.target.value)}><option value="">All plans</option>{(plans.data || []).map((p: any) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}</select></Field>
    {err && <div className="lg-err" role="alert">{err}</div>}
    {data && <>
      {data.plans.map((p: any) => (<div key={p.planId} className="lg-mt-4">
        <div className="lg-fw-700 lg-text-brand">{p.code} {p.name} <span className="lg-fw-400 lg-text-muted">held {fmtMoney(p.held)}</span>{' '}
          {p.firstDeficit ? <StatusChip tone="bad" label={`First deficit ${p.firstDeficit}`} /> : <StatusChip tone="good" label="Fundable over the horizon" />}
          {p.heldBeyondPeriod > 0 ? <> <StatusChip tone="warning" label={`${fmtMoneyRounded(p.heldBeyondPeriod)} held beyond the spend period`} /></> : null}</div>
        <div className="lg-contributions-more__overflow-x-auto"><table className="lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th"></th>{p.rows.map((r: any) => <th key={r.financialYear} className="lg-text-right lg-contributions-more__th">{r.financialYear}</th>)}</tr></thead>
          <tbody>{[['opening', 'Opening'], ['income', 'Forecast income'], ['committed', 'Committed works'], ['closing', 'Closing']].map(([k, l]) => (
            <tr key={k}><td className={`lg-contributions-more__td ${(k === 'closing') ? 'lg-contributions-more__td-i6--v1a' : 'lg-contributions-more__td-i6--v1b'}`}>{l}</td>{p.rows.map((r: any) => <td key={r.financialYear} className={`lg-contributions-more__tdr ${(k === 'closing') ? 'lg-contributions-more__td-i7--v1a' : 'lg-contributions-more__td-i7--v1b'} ${(k === 'closing' && r.deficit) ? 'lg-contributions-more__td-i7--v2a' : ''} ${(k === 'closing' && r.idle) ? 'lg-contributions-more__td-i7--v3a' : ''}`}>{fmtMoneyRounded(r[k])}</td>)}</tr>))}</tbody></table></div>
        {p.idleYears.length > 0 && <div className="lg-fs-sm lg-text-muted">Money held with no works scheduled in {p.idleYears.join(', ')}.</div>}
        {p.noYear.length > 0 && <div className="lg-fs-sm lg-text-muted">{p.noYear.length} open work{p.noYear.length === 1 ? ' has' : 's have'} no programme year and {p.noYear.length === 1 ? 'is' : 'are'} not counted in any year.</div>}
      </div>))}
      <div className="lg-contributions-more__sub">Works behind their planned delivery year</div>
      {data.worksBehind.length ? <table className="lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th">Plan</th><th className="lg-contributions-more__th">Work</th><th className="lg-contributions-more__th">Planned year</th><th className="lg-contributions-more__th">Status</th><th className="lg-text-right lg-contributions-more__th">Still to spend</th></tr></thead>
        <tbody>{data.worksBehind.map((w: any) => <tr key={w.id}><td className="lg-contributions-more__td">{w.planCode}</td><td className="lg-contributions-more__td">{w.workRef} {w.description}</td><td className="lg-contributions-more__td">{w.plannedYear}{w.revisedYear ? ` (first programmed ${w.programmeYear})` : ''}</td><td className="lg-contributions-more__td">{words(w.status)}</td><td className="lg-contributions-more__tdr">{fmtMoney(w.remaining)}</td></tr>)}</tbody></table>
        : <div className="lg-text-muted lg-fs-md">No work is behind its planned year.</div>}
      <div className="lg-contributions-more__sub">Projects</div>
      <table className="lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th">Project</th><th className="lg-contributions-more__th">Status</th><th className="lg-text-right lg-contributions-more__th">Estimate</th><th className="lg-text-right lg-contributions-more__th">Allocated</th><th className="lg-text-right lg-contributions-more__th">Unfunded</th><th className="lg-contributions-more__th">Plan years in deficit</th></tr></thead>
        <tbody>{data.projects.map((p: any) => <tr key={p.id}><td className="lg-contributions-more__td">{p.code} {p.name}</td><td className="lg-contributions-more__td"><Status s={p.status} />{p.behindSchedule ? <StatusChip tone="bad" label="Behind" /> : null}</td><td className="lg-contributions-more__tdr">{fmtMoney(p.estimatedCost)}</td><td className="lg-contributions-more__tdr">{fmtMoney(p.allocated)}</td><td className="lg-contributions-more__tdr">{p.unfunded ? <b className="lg-contributions-more__color-red-600">{fmtMoney(p.unfunded)}</b> : fmtMoney(0)}</td><td className="lg-contributions-more__td">{p.planShort.map((x: any) => `${x.planCode} ${x.financialYear}`).join(', ')}</td></tr>)}</tbody></table>
      <div className="lg-fs-sm lg-text-muted lg-mt-2">{data.note}</div>
    </>}
  </div>);
}

/* ===========================================================================
 * DC-09 TO DC-11: TECHNOLOGYONE
 * ========================================================================= */
export function TechnologyOne({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const [t, setT] = useState('import');
  const tabs = [['import', 'Import'], ['receipts', 'Receipts'], ['proposals', 'Proposed levies'], ['events', 'Certificates'], ['property', 'Property search'], ['export', 'Export'], ['settings', 'Settings']];
  return (<div>
    <Lead summary="Receipts, properties and parcels, applications, consent conditions and certificates from TechnologyOne, and journals back to it.">Every feed works by file. Where the council grants API access, the same feeds are fetched from the TechnologyOne endpoint in the settings and go through the same importer.</Lead>
    <div className="lg-flex lg-gap-2 lg-wrap lg-mb-3">{tabs.map(([k, l]) => <button key={k} type="button" className={`lg-btn--ghost lg-btn--compact ${((t === k)) ? 'lg-contributions-more__button-i14--v1a' : ''}`} aria-pressed={t === k} onClick={() => setT(k)}>{l}</button>)}</div>
    {t === 'import' && <T1Import canEdit={canEdit} />}
    {t === 'receipts' && <T1Receipts canEdit={canEdit} />}
    {t === 'proposals' && <T1Proposals canEdit={canEdit} />}
    {t === 'events' && <T1Events />}
    {t === 'property' && <T1Property />}
    {t === 'export' && <T1Export canEdit={canEdit} />}
    {t === 'settings' && <T1Settings canConfig={canConfig} />}
  </div>);
}
function T1Import({ canEdit }: { canEdit: boolean }) {
  const set = useLoad<any>(() => api.dcGet('t1/settings'), []);
  const imports = useLoad<any[]>(() => api.dcGet('t1/imports'), []);
  const [feed, setFeed] = useState('receipts'); const [res, setRes] = useState<any>(null);
  const flash = useFlash();
  const upload = async (file: File | null) => {
    if (!file) return;
    try { const decoded = await readCsvFile(file); const r = await api.dcPost(`t1/import/${feed}`, { fileName: file.name, content: decoded.text }); const note = encodingNotice(decoded); setRes(r); imports.reload(); flash.setFlash(`${r.applied} of ${r.rowsRead} rows applied.${note ? ` ${note}` : ''}`); } catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); }
  };
  const pull = async () => { try { const r = await api.dcPost(`t1/pull/${feed}`, {}); setRes(r); imports.reload(); flash.setFlash(`${r.applied} of ${r.rowsRead} rows applied.`); } catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); } };
  const cols = set.data?.feeds?.[feed] || [];
  return (<div>
    {flash.flashRegion}
    <div className="lg-flex lg-contributions-more__row">
      <Field label="Feed" w={200}><select aria-label="Feed" className="lg-input" value={feed} onChange={(e) => setFeed(e.target.value)}>{['receipts', 'properties', 'applications', 'conditions', 'events', 'ledger', 'balances'].map((f) => <option key={f} value={f}>{words(f)}</option>)}</select></Field>
      {canEdit && <Field label="CSV file from TechnologyOne" w={300}><input aria-label="CSV file" type="file" accept=".csv,text/csv" className="lg-input" onChange={(e) => upload(e.target.files?.[0] || null)} /></Field>}
      {canEdit && set.data && set.data.interfaceStyle !== 'file' && <button className="lg-btn--ghost lg-contributions-more__small" onClick={pull}>Fetch from the API</button>}
    </div>
    <div className="lg-fs-md lg-text-muted lg-contributions-more__margin-sp-2-0-sp-3">The first row names the columns. This feed needs {cols.join(', ')}.</div>
    {res && <div className="lg-fs-md lg-mb-3">Read {res.rowsRead}, applied {res.applied}, skipped {res.skipped}.{(res.problems || []).length ? <ul>{res.problems.slice(0, 20).map((p: any, i: number) => <li key={i}>Row {p.row}: {p.message}</li>)}</ul> : null}</div>}
    <div className="lg-contributions-more__sub">Imports</div>
    <DataGrid gridId="contrib:t1imports" rows={imports.data || []} error={imports.err} empty={emptyState('Nothing has been imported yet.', 'Choose a feed and a CSV file exported from TechnologyOne above, and each import is listed here.')}
      columns={[{ key: 'runAt', label: 'When', render: (r) => new Date(r.runAt).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' }) }, { key: 'feed', label: 'Feed', render: (r) => words(r.feed) }, { key: 'channel', label: 'By' }, { key: 'fileName', label: 'File' }, { key: 'rowsRead', label: 'Read', align: 'right' }, { key: 'rowsApplied', label: 'Applied', align: 'right' }, { key: 'problems', label: 'Problems', align: 'right' }, { key: 'runBy', label: 'Officer' }]} />
  </div>);
}
function T1Receipts({ canEdit }: { canEdit: boolean }) {
  const [status, setStatus] = useState('');
  const { data, err, reload } = useLoad<any[]>(() => api.dcGet('t1/receipts', { status }), [status]);
  const flash = useFlash(); const confirm = useConfirm();
  const match = async (r: any) => { const ref = await confirm.ask({ title: `Match receipt ${r.receiptNumber}`, consequence: `${fmtMoney(r.amount)} on ${fmtDate(r.receiptDate)}. Type the levy number it pays (for example CL000012). The amount has to agree with what was payable that day.`, confirmLabel: 'Match and receipt', reason: { label: 'Levy number' } }); if (!ref) return;
    try { const lv = await api.contribLevies({ q: ref.trim() }); const id = lv?.[0]?.id; if (!id) throw new Error(`No levy is numbered ${ref}.`); const out = await api.dcPost(`t1/receipts/${r.id}/match`, { levyId: id }); flash.setFlash(out.status === 'matched' ? 'Matched and receipted.' : out.note, out.status === 'matched' ? 'ok' : 'fail'); reload(); } catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); } };
  const ignore = async (r: any) => { const n = await confirm.ask({ title: 'Set the receipt aside', consequence: 'For a receipt that is not a contribution.', confirmLabel: 'Set aside', reason: { label: 'Why' } }); if (!n) return; try { await api.dcPost(`t1/receipts/${r.id}/ignore`, { note: n }); reload(); } catch (e: any) { flash.setFlash(e?.message, 'fail'); } };
  return (<div>{flash.flashRegion}{confirm.node}
    <Field label="Status" w={180}><select aria-label="Status" className="lg-input" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option><option value="matched">Matched</option><option value="exception">Exceptions</option><option value="unmatched">Unmatched</option><option value="ignored">Set aside</option></select></Field>
    <DataGrid gridId="contrib:t1receipts" rows={data || []} error={err} empty={emptyState('No TechnologyOne receipts have been imported.', 'Import the receipts feed on the Import tab, and each receipt is listed here, matched or not.')}
      columns={[{ key: 'receiptNumber', label: 'Receipt' }, { key: 'receiptDate', label: 'Date', render: (r) => fmtDate(r.receiptDate) }, { key: 'payReference', label: 'Reference' }, { key: 'channel', label: 'Channel' },
        { key: 'amount', label: 'Amount', align: 'right', render: (r) => fmtMoney(r.amount), value: (r) => Number(r.amount) }, { key: 'status', label: 'Status', render: (r) => <Status s={r.status} /> },
        { key: 'levyNumber', label: 'Paid', render: (r) => r.levyNumber || r.obligationReference || '' }, { key: 'note', label: 'Note' }]}
      actions={canEdit ? [{ label: 'Match to a levy', onClick: match, hide: (r: any) => r.status === 'matched' }, { label: 'Set aside', onClick: ignore, hide: (r: any) => r.status === 'matched' }] : undefined} />
  </div>);
}
function T1Proposals({ canEdit }: { canEdit: boolean }) {
  const { data, err, reload } = useLoad<any[]>(() => api.dcGet('t1/proposals'), []);
  const flash = useFlash(); const confirm = useConfirm();
  return (<div>{flash.flashRegion}{confirm.node}
    <div className="lg-fs-md lg-text-muted lg-mb-2">Levies proposed from consent conditions. Nothing is levied until an officer accepts it.</div>
    <DataGrid gridId="contrib:proposals" rows={data || []} error={err} empty={emptyState('No levies are waiting for review.', 'Import the consent conditions from TechnologyOne, and each condition that imposes a contribution proposes a levy here.')}
      columns={[{ key: 'applicationNumber', label: 'Application' }, { key: 'conditionNumber', label: 'Condition' }, { key: 'conditionText', label: 'Wording' }, { key: 'planCode', label: 'Plan' }, { key: 'rateDescription', label: 'Rate' },
        { key: 'quantity', label: 'Quantity', align: 'right', render: (r) => Number(r.quantity) }, { key: 'baseAmount', label: 'At consent', align: 'right', render: (r) => fmtMoney(r.baseAmount) }, { key: 'indexedAmount', label: 'Indexed today', align: 'right', render: (r) => <b>{fmtMoney(r.indexedAmount)}</b> }]}
      actions={canEdit ? [
        { label: 'Accept and levy', onClick: async (r: any) => { const q = await confirm.ask({ title: `Levy ${r.planCode} ${r.rateDescription} on ${r.applicationNumber}`, consequence: 'Confirm the quantity. The levy is raised from the plan rate and falls due on the construction certificate.', confirmLabel: 'Raise the levy', reason: { label: 'Quantity', type: 'number', initial: String(Number(r.quantity)) } }); if (!q) return; try { await api.dcPost(`t1/proposals/${r.id}/accept`, { quantity: Number(q) }); flash.setFlash('Levied.'); reload(); } catch (e: any) { flash.setFlash(e?.message, 'fail'); } } },
        { label: 'Reject', danger: true, onClick: async (r: any) => { const why = await confirm.ask({ title: 'Do not levy this', consequence: 'Recorded with your name.', confirmLabel: 'Reject', danger: true, reason: { label: 'Why' } }); if (!why) return; try { await api.dcPost(`t1/proposals/${r.id}/reject`, { reason: why }); reload(); } catch (e: any) { flash.setFlash(e?.message, 'fail'); } } },
      ] : undefined} />
  </div>);
}
function T1Events() {
  const { data, err } = useLoad<any[]>(() => api.dcGet('t1/events'), []);
  return (<DataGrid gridId="contrib:events" rows={data || []} error={err} empty={emptyState('No certificates recorded yet.', 'Import the certificates feed from TechnologyOne, and each construction, occupation or subdivision certificate is listed here.')}
    columns={[{ key: 'applicationNumber', label: 'Application' }, { key: 'eventType', label: 'Certificate', render: (r) => words(r.eventType) }, { key: 'eventDate', label: 'Issued', render: (r) => fmtDate(r.eventDate) }, { key: 'certificateNumber', label: 'Certificate reference' }, { key: 'source', label: 'From', render: (r) => (r.source === 't1' ? 'TechnologyOne' : 'Recorded here') }]} />);
}
function T1Property() {
  const [q, setQ] = useState(''); const [rows, setRows] = useState<any[] | null>(null); const [err, setErr] = useState<string | null>(null);
  const [parcel, setParcel] = useState<any>(null);
  const find = async () => { try { setRows(await api.dcGet('t1/property-search', { q })); setErr(null); } catch (e: any) { setErr(e?.message || String(e)); } };
  const open = async (id: string) => { try { setParcel(await api.dcGet(`parcels/${id}/contributions`)); } catch (e: any) { setErr(e?.message); } };
  return (<div>
    <div className="lg-flex lg-contributions-more__row"><Txt label="Address, or lot and plan (Lot 12 DP 758394)" w={360} v={q} on={setQ} /><button className="lg-btn" onClick={find}>Find</button></div>
    {err && <div className="lg-err" role="alert">{err}</div>}
    {rows && <table className="lg-mt-3 lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th">TechnologyOne property</th><th className="lg-contributions-more__th">Parcel key</th><th className="lg-contributions-more__th">Address</th><th className="lg-contributions-more__th">Title</th><th className="lg-contributions-more__th">Came from</th><th className="lg-contributions-more__th">Subdivided into</th><th className="lg-contributions-more__th"></th></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}><td className="lg-contributions-more__td"><b>{r.t1PropertyKey || 'not imported'}</b></td><td className="lg-contributions-more__td">{r.t1ParcelKey}</td><td className="lg-contributions-more__td">{r.address}</td><td className="lg-contributions-more__td">{r.parcelTitle}</td><td className="lg-contributions-more__td">{(r.parents || []).map((p: any) => p.title).join(', ')}</td><td className="lg-contributions-more__td">{(r.children || []).map((p: any) => p.title).join(', ')}</td>
        <td className="lg-contributions-more__td">{r.parcelId && <button className="lg-btn--ghost lg-contributions-more__small" onClick={() => open(r.parcelId)}>Contributions</button>}</td></tr>)}</tbody></table>}
    {rows && !rows.length && <div className="lg-text-muted lg-mt-2">Nothing matched.</div>}
    {parcel && <Drawer title={`Contributions on ${parcel.parcel.title}`} onClose={() => setParcel(null)} width={760} dismissOnBackdrop>
      <div className="lg-fs-md lg-text-muted lg-mb-2">Including those raised on the land this lot was subdivided from. A contribution follows the land.</div>
      <table className="lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th">Levy</th><th className="lg-contributions-more__th">Plan</th><th className="lg-contributions-more__th">Application</th><th className="lg-contributions-more__th">Raised on</th><th className="lg-contributions-more__th">Status</th><th className="lg-text-right lg-contributions-more__th">Amount</th></tr></thead>
        <tbody>{parcel.levies.map((l: any) => <tr key={l.id}><td className="lg-contributions-more__td">{l.levyNumber}</td><td className="lg-contributions-more__td">{l.planCode}</td><td className="lg-contributions-more__td">{l.applicationNumber}</td><td className="lg-contributions-more__td">{l.onParcel}{l.inherited ? ' (parent lot)' : ''}</td><td className="lg-contributions-more__td"><Status s={l.status} /></td><td className="lg-contributions-more__tdr">{fmtMoney(l.amount)}</td></tr>)}</tbody></table>
      {parcel.agreements.length > 0 && <><div className="lg-contributions-more__sub">Planning agreements</div>{parcel.agreements.map((a: any) => <div key={a.id} className="lg-fs-md">{a.reference} {a.title}{a.inherited ? ' (on the parent lot)' : ''}</div>)}</>}
    </Drawer>}
  </div>);
}
function T1Export({ canEdit }: { canEdit: boolean }) {
  const ex = useLoad<any[]>(() => api.dcGet('t1/exports'), []);
  const [p, setP] = useState<any>({ from: today().slice(0, 8) + '01', to: today() });
  const flash = useFlash();
  const run = async () => {
    try {
      const r = await api.dcPost('t1/export', p);
      if (!r.body) { flash.setFlash(r.note || 'Nothing to send.'); return; }
      const url = URL.createObjectURL(new Blob([r.body], { type: 'text/csv' }));
      const a = document.createElement('a'); a.href = url; a.download = r.fileName; a.click(); URL.revokeObjectURL(url);
      flash.setFlash(`Batch ${r.batchNumber}: ${r.lines} lines, ${fmtMoney(r.total)}.`); ex.reload();
    } catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); }
  };
  return (<div>{flash.flashRegion}
    <div className="lg-fs-md lg-text-muted lg-mb-2">Receipts, refunds, waivers, interest and expenditure not sent before, coded by plan, reserve account, debit and credit account and TechnologyOne project. A receipt that came from TechnologyOne is left out, because it is there already.</div>
    {canEdit && <div className="lg-flex lg-contributions-more__row"><Txt label="From" type="date" w={160} v={p.from} on={(v) => setP({ ...p, from: v })} /><Txt label="To" type="date" w={160} v={p.to} on={(v) => setP({ ...p, to: v })} /><button className="lg-btn" onClick={run}>Make the export file</button></div>}
    <div className="lg-contributions-more__sub">Batches sent</div>
    <DataGrid gridId="contrib:t1exports" rows={ex.data || []} error={ex.err} empty={emptyState('Nothing has been exported yet.', 'Choose a period above and make the export file; each batch is listed here so nothing is sent twice.')}
      columns={[{ key: 'batchNumber', label: 'Batch' }, { key: 'dateFrom', label: 'From', render: (r) => fmtDate(r.dateFrom) }, { key: 'dateTo', label: 'To', render: (r) => fmtDate(r.dateTo) }, { key: 'lines', label: 'Lines', align: 'right' }, { key: 'total', label: 'Total', align: 'right', render: (r) => fmtMoney(r.total) }, { key: 'runBy', label: 'Officer' }]} />
  </div>);
}
function T1Settings({ canConfig }: { canConfig: boolean }) {
  const { data, err, reload } = useLoad<any>(() => api.dcGet('t1/settings'), []);
  const [s, setS] = useState<any>(null); const flash = useFlash();
  useEffect(() => { if (data) setS(data); }, [data]);
  if (err) return <div className="lg-err" role="alert">{err}</div>;
  if (!s) return <div className="lg-text-muted">Loading…</div>;
  return (<fieldset disabled={!canConfig} className="lg-p-0 lg-m-0 lg-contributions-more__border-none">{flash.flashRegion}
    <div className="lg-flex lg-contributions-more__row">
      <Field label="Interface" w={220}><select aria-label="Interface" className="lg-input" value={s.interfaceStyle} onChange={(e) => setS({ ...s, interfaceStyle: e.target.value })}><option value="file">Files only</option><option value="api">API (Ci Anywhere or OneCouncil)</option><option value="both">API with file fallback</option></select></Field>
      <Txt label="API address (https)" w={340} v={s.apiBaseUrl} on={(v) => setS({ ...s, apiBaseUrl: v })} /><Txt label="Server variable holding the token" w={220} v={s.apiTokenEnv} on={(v) => setS({ ...s, apiTokenEnv: v })} /></div>
    <div className="lg-fs-md lg-text-muted lg-contributions-more__margin-sp-2-0">The token itself is never stored here. {s.tokenPresent ? 'The server has it.' : 'The server does not have it yet, so the API cannot be used until it is set.'}</div>
    <div className="lg-flex lg-contributions-more__row"><Txt label="Cash account" w={130} v={s.cashAccountCode} on={(v) => setS({ ...s, cashAccountCode: v })} /><Txt label="Interest income account" w={170} v={s.interestAccountCode} on={(v) => setS({ ...s, interestAccountCode: v })} />
      <Txt label="Expenditure debit account" w={190} v={s.expenditureDebitAccount} on={(v) => setS({ ...s, expenditureDebitAccount: v })} /><Txt label="Receipt tolerance ($)" type="number" w={150} v={s.receiptMatchTolerance} on={(v) => setS({ ...s, receiptMatchTolerance: v })} />
      <Txt label="Days after a certificate a levy is due" type="number" w={240} v={s.triggerDueDays} on={(v) => setS({ ...s, triggerDueDays: v })} /></div>
    {canConfig && <button className="lg-btn lg-mt-3" onClick={async () => { try { await api.dcPut('t1/settings', s); flash.setFlash('Saved.'); reload(); } catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); } }}>Save settings</button>}
  </fieldset>);
}

/* ===========================================================================
 * DC-12: RECONCILIATION
 * ========================================================================= */
export function Reconciliation({ canEdit }: { canEdit: boolean }) {
  const plans = useLoad<any[]>(() => api.contribPlans(), []);
  const [q, setQ] = useState<any>({ planId: '', from: today().slice(0, 8) + '01', to: today() });
  const [r, setR] = useState<any>(null); const flash = useFlash();
  const run = async () => { try { setR(await api.dcGet('reconciliation', q)); } catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); } };
  return (<div>{flash.flashRegion}
    <Lead summary="The register against the TechnologyOne ledger for a plan's restricted reserve.">Each TechnologyOne line is matched to the register item whose reference it quotes. Anything left on either side is listed as an exception by name.</Lead>
    <div className="lg-flex lg-contributions-more__row"><Field label="Plan" w={260}><select aria-label="Plan" className="lg-input" value={q.planId} onChange={(e) => setQ({ ...q, planId: e.target.value })}><option value="">Choose…</option>{(plans.data || []).map((p: any) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}</select></Field>
      <Txt label="From" type="date" w={160} v={q.from} on={(v) => setQ({ ...q, from: v })} /><Txt label="To" type="date" w={160} v={q.to} on={(v) => setQ({ ...q, to: v })} /><button className="lg-btn" onClick={run}>Reconcile</button></div>
    {r && <div className="lg-mt-3">
      {r.note && <div className="lg-err" role="alert">{r.note}</div>}
      <div className="lg-flex lg-gap-6 lg-wrap lg-fs-md lg-contributions-more__margin-sp-2-0">
        <span>Register movement <b>{fmtMoney(r.registerTotal)}</b></span><span>TechnologyOne movement <b>{fmtMoney(r.t1Total)}</b></span>
        <span>Matched <b>{r.matched}</b></span><span>Variance after matching <b className={`${(r.matchedVariance === 0) ? 'lg-contributions-more__b-i8--v1a' : 'lg-contributions-more__b-i8--v1b'}`}>{fmtMoney(r.matchedVariance)}</b></span>
        <span>Exceptions <b>{r.exceptions.length}</b>{r.reconciled ? ', reconciled' : ''}</span></div>
      {r.balance && <div className="lg-fs-md lg-contributions-more__margin-sp-2-0">Balance at {fmtDate(r.balance.asAt)}: register {fmtMoney(r.balance.registerBalance)}, TechnologyOne {fmtMoney(r.balance.t1Balance)}, difference {fmtMoney(r.balance.variance)}.</div>}
      <div className="lg-contributions-more__sub">Exceptions</div>
      {r.exceptions.length ? <table className="lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th">Side</th><th className="lg-contributions-more__th">Date</th><th className="lg-contributions-more__th">Reference</th><th className="lg-contributions-more__th">Description</th><th className="lg-text-right lg-contributions-more__th">Amount</th></tr></thead>
        <tbody>{r.exceptions.map((x: any, i: number) => <tr key={i}><td className="lg-contributions-more__td">{x.side === 'register' ? 'In the register only' : 'In TechnologyOne only'}</td><td className="lg-contributions-more__td">{fmtDate(x.date)}</td><td className="lg-contributions-more__td">{x.reference}{x.t1Journal ? ` (${x.t1Journal})` : ''}</td><td className="lg-contributions-more__td">{x.description}</td><td className="lg-contributions-more__tdr">{fmtMoney(x.amount)}</td></tr>)}</tbody></table>
        : <div className="lg-text-success lg-fs-md">No exceptions.</div>}
      <div className="lg-contributions-more__sub">Matched ({r.pairs.length})</div>
      <table className="lg-contributions-more__tbl"><tbody>{r.pairs.map((p: any, i: number) => <tr key={i}><td className="lg-contributions-more__td">{fmtDate(p.register.date)}</td><td className="lg-contributions-more__td">{words(p.register.kind)} {p.register.reference}</td><td className="lg-contributions-more__td">{p.t1.t1Journal}</td><td className="lg-contributions-more__tdr">{fmtMoney(p.register.amount)}</td><td className="lg-contributions-more__tdr">{p.variance ? <b className="lg-contributions-more__color-red-600">{fmtMoney(p.variance)}</b> : ''}</td></tr>)}</tbody></table>
      {canEdit && r.pairs.length > 0 && <button className="lg-mt-2 lg-btn--ghost lg-contributions-more__small" onClick={async () => { try { const c = await api.dcPost('reconciliation/confirm', q); flash.setFlash(`TechnologyOne journal recorded on ${c.recorded} items.`); } catch (e: any) { flash.setFlash(e?.message, 'fail'); } }}>Record the matches</button>}
    </div>}
  </div>);
}

/* ===========================================================================
 * DC-14: THE WORKLIST AND ITS ALERTS
 * ========================================================================= */
export function ComplianceWorklist({ canConfig, onGo }: { canConfig: boolean; onGo?: (tab: string) => void }) {
  const { data, err, reload } = useLoad<any>(() => api.dcGet('alerts/worklist'), []);
  const settings = useLoad<any[]>(() => api.dcGet('alerts/settings'), []);
  const users = useLoad<any[]>(() => api.dcGet('alerts/officers'), []);
  const flash = useFlash();
  const save = async (s: any) => { try { await api.dcPut('alerts/settings', s); settings.reload(); reload(); flash.setFlash('Saved.'); } catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); } };
  return (<div>{flash.flashRegion}
    <Lead summary="Everything in contributions that is due, overdue or held too long, today.">An item appears on the day its alert's lead time is reached. Where email is on, the responsible officer is emailed once about each item.</Lead>
    {err && <div className="lg-err" role="alert">{err}</div>}
    {data && data.groups.map((g: any) => (<div key={g.key} className="lg-mb-4">
      <div className="lg-fw-700 lg-text-brand">{g.label} <span className="lg-fw-400 lg-text-muted">({g.count})</span></div>
      {g.items.length ? <table className="lg-contributions-more__tbl"><tbody>{g.items.map((i: any) => <tr key={i.recordId + i.due}><td className="lg-contributions-more__td">{i.title}</td><td className="lg-contributions-more__td">{i.detail}</td><td className="lg-contributions-more__td">{i.due && /^\d{4}-/.test(i.due) ? fmtDate(i.due) : i.due}</td><td className="lg-contributions-more__tdr">{i.amount != null ? fmtMoney(i.amount) : ''}</td><td className="lg-contributions-more__td">{i.officer || <span className="lg-text-muted">No officer</span>}</td>
        <td className="lg-contributions-more__td">{onGo && i.link?.tab && <button className="lg-btn--ghost lg-contributions-more__small" onClick={() => onGo(i.link.tab)}>Open</button>}</td></tr>)}</tbody></table> : <div className="lg-text-muted lg-fs-md">Nothing today.</div>}
    </div>))}
    <div className="lg-contributions-more__sub">Alert settings</div>
    <table className="lg-contributions-more__tbl"><thead><tr><th className="lg-contributions-more__th">Alert</th><th className="lg-contributions-more__th">On</th><th className="lg-contributions-more__th">Days ahead</th><th className="lg-contributions-more__th">Email</th><th className="lg-contributions-more__th">Officer when the record names none</th><th className="lg-contributions-more__th"></th></tr></thead>
      <tbody>{(settings.data || []).map((s: any) => <AlertRow key={s.key} s={s} users={users.data || []} canConfig={canConfig} onSave={save} />)}</tbody></table>
    {canConfig && <button className="lg-mt-2 lg-btn--ghost lg-contributions-more__small" onClick={async () => { try { const r = await api.dcPost('alerts/run'); flash.setFlash(`Sent ${r.sent}, held back by the email settings ${r.withheld}, no address ${r.noEmail}, already told ${r.already}.`); } catch (e: any) { flash.setFlash(e?.message, 'fail'); } }}>Send the emails now</button>}
  </div>);
}
function AlertRow({ s, users, canConfig, onSave }: any) {
  const [v, setV] = useState<any>(s);
  return (<tr><td className="lg-contributions-more__td"><b>{s.label}</b><div className="lg-text-muted lg-fs-sm">{s.what}</div></td>
    <td className="lg-contributions-more__td"><input type="checkbox" aria-label={`${s.label} on`} disabled={!canConfig} checked={v.isEnabled} onChange={(e) => setV({ ...v, isEnabled: e.target.checked })} /></td>
    <td className="lg-contributions-more__td"><input aria-label={`${s.label} days ahead`} disabled={!canConfig} className="lg-input lg-contributions-more__width-80px" type="number" value={v.leadDays} onChange={(e) => setV({ ...v, leadDays: e.target.value })} /></td>
    <td className="lg-contributions-more__td"><input type="checkbox" aria-label={`${s.label} email`} disabled={!canConfig} checked={v.sendEmail} onChange={(e) => setV({ ...v, sendEmail: e.target.checked })} /></td>
    <td className="lg-contributions-more__td"><select aria-label={`${s.label} officer`} disabled={!canConfig} className="lg-input lg-contributions-more__width-200px" value={v.defaultOfficerId || ''} onChange={(e) => setV({ ...v, defaultOfficerId: e.target.value || null })}><option value="">None</option>{users.map((u: any) => <option key={u.id} value={u.id}>{u.displayName || u.display_name || u.username}</option>)}</select></td>
    <td className="lg-contributions-more__td">{canConfig && <button className="lg-btn--ghost lg-contributions-more__small" onClick={() => onSave({ ...v, leadDays: Number(v.leadDays) })}>Save</button>}</td></tr>);
}

/* ===========================================================================
 * DC-16: THE REPORTS
 * ========================================================================= */
export function ContributionsReports() {
  const list = useLoad<any[]>(() => api.dcGet('reports'), []);
  const plans = useLoad<any[]>(() => api.contribPlans(), []);
  const [key, setKey] = useState('received');
  const [q, setQ] = useState<any>({ planId: '', from: '', to: '' });
  const { data, err } = useLoad<any>(() => api.dcGet(`reports/${key}`, q), [key, JSON.stringify(q)]);
  const flash = useFlash();
  return (<div>{flash.flashRegion}
    <div className="lg-flex lg-contributions-more__row">
      <Field label="Report" w={320}><select aria-label="Report" className="lg-input" value={key} onChange={(e) => setKey(e.target.value)}>{(list.data || []).map((r: any) => <option key={r.key} value={r.key}>{r.title}</option>)}</select></Field>
      <Field label="Plan" w={220}><select aria-label="Plan" className="lg-input" value={q.planId} onChange={(e) => setQ({ ...q, planId: e.target.value })}><option value="">All plans</option>{(plans.data || []).map((p: any) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}</select></Field>
      <Txt label="From" type="date" w={150} v={q.from} on={(v) => setQ({ ...q, from: v })} /><Txt label="To" type="date" w={150} v={q.to} on={(v) => setQ({ ...q, to: v })} />
      <a className="lg-mb-1 lg-btn--ghost lg-contributions-more__small-2" href={api.dcUrl(`reports/${key}/xlsx`, q)}>Excel</a>
      <a className="lg-mb-1 lg-btn--ghost lg-contributions-more__small-2" href={api.dcUrl(`reports/${key}/print`, { ...q, format: 'pdf' })} target="_blank" rel="noreferrer">PDF</a>
      <a className="lg-mb-1 lg-btn--ghost lg-contributions-more__small-2" href={api.dcUrl(`reports/${key}/print`, q)} target="_blank" rel="noreferrer">Print</a>
      <button className="lg-btn--ghost lg-contributions-more__small" onClick={async () => { try { const r = await api.dcPost(`reports/${key}/schedule`, { frequency: 'monthly', dayOfMonth: 1, format: 'xlsx' }); flash.setFlash(`Scheduled. It will be emailed to you on the 1st of each month, first on ${new Date(r.nextRunAt).toLocaleDateString('en-AU')}. Change it in Scheduled Reports.`); } catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); } }}>Email it to me monthly</button>
    </div>
    <div className="lg-fs-sm lg-text-muted lg-contributions-more__margin-sp-2-0-sp-3">Each report is also a published list in the Query Builder, where it can be filtered and saved.</div>
    {err && <div className="lg-err" role="alert">{err}</div>}
    {data && <>
      <div className="lg-fw-700 lg-text-brand">{data.title} <span className="lg-fw-400 lg-text-muted">{data.subtitle}</span></div>
      <div className="lg-contributions-more__overflow-x-auto"><table className="lg-contributions-more__tbl"><thead><tr>{data.columns.map((c: any) => <th key={c.key} className={`lg-contributions-more__th-2 ${(c.money) ? 'lg-contributions-more__th-i9--v1a' : 'lg-contributions-more__th-i9--v1b'}`}>{c.label}</th>)}</tr></thead>
        <tbody>{data.rows.map((r: any, i: number) => <tr key={i}>{data.columns.map((c: any) => <td key={c.key} className={`${((c.money)) ? 'lg-contributions-more__td-i15--v1a' : 'lg-contributions-more__td-i15--v1b'}`}>{c.money ? (r[c.key] == null ? '' : fmtMoney(r[c.key])) : String(r[c.key] ?? '')}</td>)}</tr>)}</tbody>
        {data.totals && <tfoot><tr>{data.columns.map((c: any, i: number) => <td key={c.key} className={`lg-fw-800 lg-contributions-more__td-i16 ${((c.money)) ? 'lg-contributions-more__td-i16--v1a' : 'lg-contributions-more__td-i16--v1b'}`}>{i === 0 ? 'Total' : c.money && data.totals[c.key] != null ? fmtMoney(data.totals[c.key]) : ''}</td>)}</tr></tfoot>}</table></div>
      {!data.rows.length && <div className="lg-text-muted lg-fs-md">Nothing to report for this period and plan.</div>}
      {data.note && <div className="lg-fs-md lg-text-muted lg-mt-2">{data.note}</div>}
    </>}
  </div>);
}

/* ===========================================================================
 * DC-18: THE DEMONSTRATION DATA
 * ========================================================================= */
export function DemoDataCard({ canConfig }: { canConfig: boolean }) {
  const { data, reload } = useLoad<any>(() => api.dcGet('demo'), []);
  const flash = useFlash(); const confirm = useConfirm();
  if (!data || !data.allowed) return null;
  return (<div className="lg-mt-5 lg-pt-3 lg-contributions-more__border-top-1px-solid-page">{flash.flashRegion}{confirm.node}
    <div className="lg-contributions-more__sub">Demonstration data</div>
    {data.loadedAt ? <div className="lg-fs-md lg-text-muted">Loaded on {fmtDate(data.loadedAt)}.</div> : <>
      <div className="lg-fs-md lg-text-muted lg-mb-2">Three plans, twenty developments at different stages, two planning agreements with a bank guarantee, eight projects, three years of receipts and expenditure, and a forecast. Only on the demonstration council, and only once.</div>
      {canConfig && <button className="lg-btn" onClick={async () => { const ok = await confirm.ask({ title: 'Load the demonstration data set?', consequence: 'It adds invented plans, applications, agreements and projects to this council. It cannot be loaded twice.', confirmLabel: 'Load it' }); if (ok === null) return; try { await api.dcPost('demo/load'); flash.setFlash('Loaded.'); reload(); } catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); } }}>Load the demonstration data</button>}
    </>}
  </div>);
}
