import { useEffect, useState } from 'react';
import { itsmApi, itsmFormApi } from './api';
import { fmtDateTime, useFlash, StatusChip, type StatusTone } from './ui';
import { DataGrid, GridCol } from './DataGrid';
import { Drawer } from './Drawer';
import { useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { DynamicForm } from './DynamicForm';
import './styles/screens/itsm.css';

/* =============================================================================
 * IT HELP in My Workspace (build 41).
 *
 * Anybody signed in can log an incident (with knowledge suggestions as they
 * type, so a known fix is offered before the incident is logged), order from
 * the IT catalogue (each item's own questions, and the software they need on
 * one of their own devices), follow their records, reply to IT, cancel before
 * work starts, and decide the approvals that are theirs or that they are acting
 * for. Everything here is the signed-in person's own: IT's internal notes are
 * never shown.
 * ===========================================================================*/

const err = (e: any) => String(e?.message || e);
const tone = (r: any): StatusTone => (r.isFinal ? 'neutral' : r.isResolved ? 'good' : r.paused ? 'waiting' : 'progress');

export function MyItHelp() {
  const [rows, setRows] = useState<any[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [approvals, setApprovals] = useState<any[]>([]);
  const [logging, setLogging] = useState(false);
  const [ordering, setOrdering] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => {
    itsmApi.myRecords().then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(err(e)));
    itsmApi.myApprovals().then(setApprovals).catch(() => setApprovals([]));
  };
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'reference', label: 'Reference' }, { key: 'title', label: 'What' },
    { key: 'status', label: 'Status', render: (r: any) => <StatusChip label={r.statusLabel} tone={tone(r)} />, value: (r: any) => r.statusLabel },
    { key: 'assignee', label: 'With' , render: (r: any) => r.assignee || r.group || 'IT' }, { key: 'createdAt', label: 'Logged', render: (r: any) => fmtDateTime(r.createdAt) },
  ];
  return (
    <div>
      {flashRegion}
      <div className="lg-itsm__row lg-mb-3">
        <button type="button" className="lg-btn" onClick={() => setLogging(true)}>Report a problem to IT</button>
        <button type="button" className="lg-btn--ghost" onClick={() => setOrdering(true)}>Order from the IT catalogue</button>
      </div>
      {approvals.length > 0 && <MyApprovals rows={approvals} onDone={(m) => { setFlash(m); load(); }} />}
      <DataGrid gridId="me:it" columns={cols} rows={rows} error={problem} onRowClick={(r) => setOpen(r.id)}
        empty="You have not asked IT for anything yet. Report a problem or order from the catalogue above." />
      {logging && <LogIncident onClose={() => setLogging(false)} onDone={(r) => { setLogging(false); setFlash(`Logged as ${r.reference}. IT will be in touch.`); load(); setOpen(r.id); }} />}
      {ordering && <OrderDrawer onClose={() => setOrdering(false)} onDone={(r) => { setOrdering(false); setFlash(`Ordered as ${r.reference}.`); load(); setOpen(r.id); }} />}
      {open && <MyRecord id={open} onClose={() => setOpen(null)} onChanged={load} />}
    </div>
  );
}

function MyApprovals({ rows, onDone }: { rows: any[]; onDone: (msg: string) => void }) {
  const confirm = useConfirm();
  const [problem, setProblem] = useState<string | null>(null);
  const [view, setView] = useState<string | null>(null);
  const decide = async (a: any, decision: string) => {
    let note: string | null = '';
    if (decision === 'rejected') { note = await confirm.ask({ title: `Reject ${a.reference}?`, consequence: 'The requester is told, with your reason.', confirmLabel: 'Reject', danger: true, reason: { label: 'Why' } }); if (note === null) return; }
    try { await itsmApi.myDecide(a.id, decision, note || undefined); onDone(`${a.reference} ${decision}.`); } catch (e) { setProblem(err(e)); }
  };
  return (
    <div className="lg-itsm__card lg-mb-4">{confirm.node}
      <h3>Waiting for your approval</h3>
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      <ul className="lg-itsm__list">{rows.map((a) => <li key={a.id}><b>{a.reference}</b> {a.title}, asked for by {a.requester}{a.actingFor ? ` (you are acting for ${a.approver})` : ''}.
        <div className="lg-itsm__row lg-mt-1">
          <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => setView(a.recordId)}>See the details</button>
          <button type="button" className="lg-btn" onClick={() => decide(a, 'approved')}>Approve</button>
          <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => decide(a, 'rejected')}>Reject</button>
        </div></li>)}</ul>
      {view && <MyRecord id={view} onClose={() => setView(null)} onChanged={() => undefined} readOnly />}
    </div>
  );
}

function LogIncident({ onClose, onDone }: { onClose: () => void; onDone: (r: any) => void }) {
  const form = useDialogForm();
  const [d, setD] = useState<any>({ impact: 3, urgency: 3 });
  const [busy, setBusy] = useState(false);
  const [hints, setHints] = useState<any[]>([]);
  const [devices, setDevices] = useState<any[]>([]);
  useEffect(() => { itsmApi.myDevices().then(setDevices).catch(() => setDevices([])); }, []);
  useEffect(() => {
    const words = `${d.title || ''} ${d.description || ''}`.trim();
    if (words.length < 4) { setHints([]); return; }
    const t = setTimeout(() => itsmApi.mySuggest(words).then(setHints).catch(() => setHints([])), 400);
    return () => clearTimeout(t);
  }, [d.title, d.description]);
  const save = async () => { setBusy(true); try { onDone(await itsmApi.logIncident({ ...d, ciIds: d.deviceId ? [d.deviceId] : [] })); } catch (e) { form.fail(err(e)); } finally { setBusy(false); } };
  return (
    <Drawer title="Report a problem to IT" onClose={onClose}
      footer={<><button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Sending.' : 'Send to IT'}</button></>}>
      {form.banner}
      <div className="lg-itsm__form">
        <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('title')}>What is wrong, in a line<RequiredMark /></label>
          <input {...form.require('title', 'A line saying what is wrong', d.title)} className="lg-input" value={d.title || ''} onChange={(e) => setD({ ...d, title: e.target.value })} /></div>
        <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('desc')}>More detail</label>
          <textarea id={form.id('desc')} className="lg-input" rows={4} value={d.description || ''} onChange={(e) => setD({ ...d, description: e.target.value })} /></div>
        {hints.length > 0 && <div className="lg-itsm__wide lg-itsm__suggest" role="status"><b>These articles may fix it straight away:</b>
          <ul className="lg-itsm__list">{hints.map((h) => <li key={h.id}><b>{h.title}</b>{h.summary ? `. ${h.summary}` : ''}</li>)}</ul></div>}
        <div><label className="lg-label" htmlFor={form.id('imp')}>How many people does it affect?</label>
          <select id={form.id('imp')} className="lg-input" value={d.impact} onChange={(e) => setD({ ...d, impact: Number(e.target.value) })}><option value={3}>Just me</option><option value={2}>My team</option><option value={1}>Many people or the public</option></select></div>
        <div><label className="lg-label" htmlFor={form.id('urg')}>Can you keep working?</label>
          <select id={form.id('urg')} className="lg-input" value={d.urgency} onChange={(e) => setD({ ...d, urgency: Number(e.target.value) })}><option value={3}>Yes, it is a nuisance</option><option value={2}>Only slowly</option><option value={1}>No, I am stopped</option></select></div>
        {devices.length > 0 && <div><label className="lg-label" htmlFor={form.id('dev')}>Which device?</label>
          <select id={form.id('dev')} className="lg-input" value={d.deviceId || ''} onChange={(e) => setD({ ...d, deviceId: e.target.value })}><option value="">Not about a device</option>{devices.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.ciNumber})</option>)}</select></div>}
        <div><label className="lg-label" htmlFor={form.id('loc')}>Where are you?</label><input id={form.id('loc')} className="lg-input" value={d.location || ''} onChange={(e) => setD({ ...d, location: e.target.value })} /></div>
      </div>
    </Drawer>
  );
}

function OrderDrawer({ onClose, onDone }: { onClose: () => void; onDone: (r: any) => void }) {
  const form = useDialogForm();
  const [cat, setCat] = useState<any>(null);
  const [item, setItem] = useState<any>(null);
  const [screen, setScreen] = useState<any>(null);
  const [devices, setDevices] = useState<any[]>([]);
  const [d, setD] = useState<any>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => { itsmApi.myCatalogue().then(setCat).catch((e) => form.fail(err(e))); itsmApi.myDevices().then(setDevices).catch(() => setDevices([])); }, []);
  const choose = (it: any) => { setItem(it); setScreen(null); if (it.formKey) itsmFormApi.itemForm(it.id).then(setScreen).catch((e) => form.fail(err(e))); };
  const send = async (answers: Record<string, any> = {}) => {
    setBusy(true);
    try { onDone(await itsmApi.order({ itemId: item.id, answers, softwareId: d.softwareId, deviceCiId: d.deviceCiId, note: d.note })); }
    catch (e) { form.fail(err(e)); throw e; } finally { setBusy(false); }
  };
  const software = item?.itemType === 'software';
  const sw = (cat?.software || []).find((s: any) => s.id === d.softwareId);
  return (
    <Drawer title={item ? `Order: ${item.name}` : 'Order from the IT catalogue'} onClose={onClose} onBack={item ? () => setItem(null) : undefined}
      footer={item && !item.formKey ? <><button type="button" className="lg-btn--ghost" onClick={() => setItem(null)}>Back</button><button type="button" className="lg-btn" title={busy ? 'Sending.' : undefined} disabled={busy} onClick={() => send().catch(() => undefined)}>{busy ? 'Sending.' : 'Send the order'}</button></> : undefined}>
      {form.banner}
      {!cat && <p className="lg-text-muted">Loading the catalogue.</p>}
      {cat && !item && (cat.services || []).map((s: any) => (
        <div key={s.id} className="lg-itsm__section"><h3>{s.name}</h3>{s.description && <p className="lg-fs-md lg-text-muted">{s.description}</p>}
          <div className="lg-itsm__cards">{cat.items.filter((i: any) => i.serviceId === s.id).map((i: any) => (
            <div key={i.id} className="lg-itsm__card"><h3>{i.name}</h3><p className="lg-fs-md">{i.description}</p>
              <p className="lg-fs-sm lg-text-muted">{i.needsApproval ? 'Needs approval first.' : 'No approval needed.'}{i.costNote ? ` ${i.costNote}` : ''}</p>
              <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => choose(i)}>Order this</button></div>))}</div>
        </div>))}
      {item && (
        <div>
          <p className="lg-fs-md">{item.description}</p>
          {software && <div className="lg-itsm__form lg-mb-3">
            <div><label className="lg-label" htmlFor={form.id('sw')}>Software</label>
              <select id={form.id('sw')} className="lg-input" value={d.softwareId || ''} onChange={(e) => setD({ ...d, softwareId: e.target.value })}><option value="">Choose</option>
                {(cat.software || []).map((s: any) => <option key={s.id} value={s.id} disabled={s.available === 0}>{s.name}{s.available === 0 ? ' (no licences left)' : ''}</option>)}</select></div>
            <div><label className="lg-label" htmlFor={form.id('dv')}>On which of your devices?</label>
              <select id={form.id('dv')} className="lg-input" value={d.deviceCiId || ''} onChange={(e) => setD({ ...d, deviceCiId: e.target.value })}><option value="">Choose</option>
                {devices.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.ciNumber})</option>)}</select></div>
            {sw && sw.available != null && <p className="lg-itsm__wide lg-fs-md">{sw.available} of {sw.entitlements} licences free.</p>}
            {!devices.length && <p className="lg-itsm__wide lg-itsm__warn">IT has no device recorded as yours, so software cannot be ordered for one. Report a problem to IT instead and say which device.</p>}
          </div>}
          <label className="lg-label" htmlFor={form.id('note')}>Anything IT should know</label>
          <textarea id={form.id('note')} className="lg-input lg-mb-3" rows={3} value={d.note || ''} onChange={(e) => setD({ ...d, note: e.target.value })} />
          {item.formKey && !screen && <p className="lg-text-muted">Loading the questions.</p>}
          {item.formKey && screen && <DynamicForm layout={screen.layout} rules={screen.rules} screenKey={screen.key} submitLabel="Send the order" onSubmit={(answers) => send(answers)} />}
        </div>
      )}
    </Drawer>
  );
}

function MyRecord({ id, onClose, onChanged, readOnly }: { id: string; onClose: () => void; onChanged: () => void; readOnly?: boolean }) {
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const [r, setR] = useState<any>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [reply, setReply] = useState('');
  useEffect(() => { itsmApi.myRecord(id).then(setR).catch((e) => setProblem(err(e))); }, [id]);
  const run = async (fn: () => Promise<any>, msg: string) => { try { setR(await fn()); setFlash(msg); onChanged(); } catch (e) { setProblem(err(e)); } };
  const cancel = async () => {
    const why = await confirm.ask({ title: `Cancel ${r.reference}?`, consequence: 'IT stops work on it.', confirmLabel: 'Cancel it', danger: true, reason: { label: 'Why', required: false } });
    if (why !== null) await run(() => itsmApi.myCancel(r.id, why), 'Cancelled.');
  };
  const noReply = !reply.trim();
  return (
    <Drawer title={r ? `${r.reference}: ${r.title}` : 'Your IT record'} onClose={onClose} guided={false}>
      {flashRegion}{confirm.node}
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      {r && <>
        <p className="lg-fs-md"><StatusChip label={r.statusLabel} tone={tone(r)} /> {r.assignee ? `With ${r.assignee}.` : r.group ? `With ${r.group}.` : ''} {r.resolutionDue && !r.isResolved && !r.isFinal ? `IT aims to resolve it by ${fmtDateTime(r.resolutionDue)}.` : ''}</p>
        {r.description && <p className="lg-itsm__note">{r.description}</p>}
        {r.resolutionNotes && <div className="lg-itsm__section"><h3>How it was resolved</h3><p className="lg-itsm__note">{r.resolutionNotes}</p></div>}
        {r.approvals.length > 0 && <div className="lg-itsm__section"><h3>Approvals</h3><ul className="lg-itsm__list">{r.approvals.map((a: any) => <li key={a.id}>{a.approver}: {a.status}</li>)}</ul></div>}
        {r.tasks.length > 0 && <div className="lg-itsm__section"><h3>Progress</h3><ul className="lg-itsm__list">{r.tasks.map((t: any) => <li key={t.id}>{t.title}: {t.status}</li>)}</ul></div>}
        <div className="lg-itsm__section"><h3>Messages</h3>
          <ul className="lg-itsm__list">{r.comments.map((c: any) => <li key={c.id}><div className="lg-itsm__public"><b>{c.author}</b> {fmtDateTime(c.createdAt)}<div className="lg-itsm__note">{c.body}</div></div></li>)}{!r.comments.length && <li>No messages yet.</li>}</ul>
          {!readOnly && !r.isFinal && <><textarea aria-label="Reply to IT" className="lg-input lg-mt-2" rows={3} value={reply} onChange={(e) => setReply(e.target.value)} />
            <div className="lg-itsm__row lg-mt-2"><button type="button" className="lg-btn--ghost lg-btn--sm" title={noReply ? 'Write your reply first.' : undefined} disabled={noReply} onClick={() => run(() => itsmApi.myComment(r.id, reply), 'Sent to IT.').then(() => setReply(''))}>Send reply</button>
              {r.canCancel && <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={cancel}>Cancel this</button>}</div></>}
        </div>
      </>}
    </Drawer>
  );
}
