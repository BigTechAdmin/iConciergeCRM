import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtMoney, fmtDate, fmtDateTime, StatusChip } from './ui';
import { ScreenTabs } from './ScreenTabs';
import { FileDocuments } from './FileDocuments';
import { ApprovalDocuments } from './ProcurementDocuments';
import { Drawer } from './Drawer';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';

/* =============================================================================
 * APPROVALS, the one inbox every module that needs a decision sends to.
 *
 * Four tabs:
 *   To decide      what is routed to a seat you can decide in today, with
 *                  approve, decline, return for correction, and many at once.
 *   Raised by me   what you sent, including anything returned for you to fix.
 *   Delegations    hand your approvals to somebody for a date range.
 *   Approval paths each kind's route, its second approver, its days, its
 *                  escalation, and the council's settings.
 *
 * Who may decide is answered by the server from the organisation chart. This
 * screen never decides it: it shows what the server says, including why a
 * request could not be approved by you.
 * ===========================================================================*/

const money = fmtMoney;
const VIA: Record<string, string> = {
  self: 'as position holder',
  position_delegate: 'as acting delegate position',
  acting_delegate: 'as acting staff member',
  planned_delegation: 'under a planned delegation',
  override: 'as an override',
  raiser_with_reason: 'by the raiser, with a reason',
};
const ACTION: Record<string, string> = {
  raised: 'Raised', approved_step: 'First approval', approved: 'Approved', declined: 'Declined',
  returned: 'Returned for correction', resubmitted: 'Resubmitted', withdrawn: 'Withdrawn',
  escalated: 'Escalated', reminded: 'Reminder sent', notified: 'Email sent', held_back: 'Held back',
};

export function ApprovalsWorkspace({ canEdit, canConfigure }: { canEdit: boolean; canConfigure: boolean }) {
  return (
    <div className="lg-p-5">
      <ScreenTabs remember="people.approvals" tabs={[
        { key: 'decide', label: 'To decide', render: () => <ToDecide canEdit={canEdit} /> },
        { key: 'raised', label: 'Raised by me', render: () => <RaisedByMe /> },
        { key: 'delegations', label: 'Delegations', render: () => <Delegations canConfigure={canConfigure} /> },
        { key: 'paths', label: 'Approval paths', render: () => <Paths canConfigure={canConfigure} /> },
      ]} />
    </div>
  );
}

// ============================================================ TO DECIDE
function ToDecide({ canEdit }: { canEdit: boolean }) {
  const [scope, setScope] = useState('mine');
  const [kind, setKind] = useState('all');
  const [kinds, setKinds] = useState<any[]>([]);
  const [list, setList] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>({ total: 0, overdue: 0, oldestDays: 0, byKind: {} });
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ a: any; mode: 'approve' | 'decline' | 'return'; why?: string } | null>(null);
  const [papers, setPapers] = useState<any | null>(null);
  const [story, setStory] = useState<any | null>(null);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [bulk, setBulk] = useState<{ approved: any[]; held: any[] } | null>(null);

  const load = () => {
    api.approvalsInbox({ scope, kind }).then((r) => { setErr(null); setList(r); setPicked({}); })
      .catch((e: any) => { setErr(`The inbox could not be read, so nothing is listed. That is not the same as nothing waiting. ${e?.message || e}`); setList([]); });
    api.approvalsSummary(scope).then(setSummary).catch((e: any) => setErr(String(e.message || e)));
  };
  useEffect(load, [scope, kind]);
  useEffect(() => { api.approvalKinds().then(setKinds).catch(() => setKinds([])); }, []);

  async function run(a: any, mode: 'approve' | 'decline' | 'return', note?: string) {
    setErr(null); setMsg(null);
    try {
      const r: any = mode === 'approve' ? await api.approve(a.id, note)
        : mode === 'decline' ? await api.decline(a.id, note || '')
        : await api.returnApproval(a.id, note || '');
      setAsking(null);
      setMsg(mode === 'approve'
        ? (r?.status === 'pending' ? `First approval given on ${a.reference}. It has gone to ${r.nextApprover || 'the second approver'}.` : `Approved ${a.reference}${r?.via && VIA[r.via] ? `, ${VIA[r.via]}` : ''}.`)
        : mode === 'decline' ? `Declined ${a.reference}.` : `Returned ${a.reference} for correction.`);
      load();
    } catch (e: any) {
      const text = e?.message || String(e);
      /* The server says when a reason would let it through: an override, or
         a council that lets the raiser approve with one. Ask for it rather
         than leaving the officer to work that out. */
      if (mode === 'approve' && !note && /with a reason|add one/i.test(text)) { setAsking({ a, mode: 'approve', why: text }); return; }
      if (asking) setAsking({ ...asking, why: text }); else setErr(text);
    }
  }

  async function approvePicked() {
    const ids = Object.keys(picked).filter((k) => picked[k]);
    if (!ids.length) { setErr('Tick the requests to approve first.'); return; }
    setErr(null); setMsg(null);
    try { const r = await api.bulkApprove(ids); setBulk(r); load(); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }

  const chips: Array<[string, string]> = [['all', 'All'], ...kinds.filter((k) => k.isActive).map((k) => [k.code, k.label] as [string, string])];
  const kicon = (k: string) => ({ leave: 'LV', purchase: '$', timesheet: 'TS', recruitment: 'REC', higher_duties: 'HD', variation: 'VAR' } as any)[k] || '·';
  const pickedCount = Object.values(picked).filter(Boolean).length;

  return (
    <div>
      {msg && <div className="lg-banner lg-mb-3 lg-approvals-workspace__to-decide-box" role="status">{msg}</div>}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <div className="lg-flex lg-items-center lg-gap-3 lg-mb-4 lg-wrap">
        <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center">Show
          <select className="lg-approvals-workspace__to-decide-select lg-approvals-workspace__select-i1" value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="mine">What I can decide today</option>
            <option value="all">Everything waiting</option>
          </select>
        </label>
        <div className="lg-flex-1" />
        {canEdit && list.length > 0 && <button className="lg-btn--ghost" onClick={approvePicked}>
          {pickedCount ? `Approve ${pickedCount} selected` : 'Approve selected'}</button>}
      </div>

      <div className="lg-flex lg-gap-4 lg-mb-4 lg-wrap">
        {kpi('Waiting', summary.total, scope === 'mine' ? 'for you to decide' : 'across the council')}
        {kpi('Overdue', summary.overdue, 'past due date')}
        {kpi('Oldest', summary.oldestDays ? `${summary.oldestDays}d` : '0', 'waiting longest')}
        {summary.returnedToMe != null && kpi('Returned to me', summary.returnedToMe, 'to correct and resubmit')}
      </div>

      <div className="lg-flex lg-gap-2 lg-mb-3 lg-wrap" aria-label="Filter by kind">
        {chips.map(([k, l]) => (
          <button key={k} onClick={() => setKind(k)} aria-pressed={kind === k}
            className={`lg-fs-md lg-fw-600 lg-pointer lg-approvals-workspace__to-decide-btn ${(kind === k) ? 'lg-approvals-workspace__button-i2--v1a' : 'lg-approvals-workspace__button-i2--v1b'}`}>{l}</button>
        ))}
      </div>

      <div className="lg-approvals-workspace__to-decide-panel">
        {list.length === 0 && !err && <div className="lg-p-6 lg-text-muted lg-fs-md">Nothing waiting. You are all caught up.</div>}
        {list.map((a) => (
          <div key={a.id} className="lg-flex lg-items-center lg-gap-4 lg-wrap lg-approvals-workspace__to-decide-ruled">
            {canEdit && <input type="checkbox" aria-label={`Select ${a.reference}`} checked={!!picked[a.id]} onChange={(e) => setPicked({ ...picked, [a.id]: e.target.checked })} />}
            <span className="lg-text-brand lg-flex lg-items-center lg-justify-center lg-fw-700 lg-shrink-0 lg-fs-sm lg-approvals-workspace__to-decide-text">{kicon(a.kind)}</span>
            <div className="lg-flex-1 lg-approvals-workspace__div-i3">
              <div className="lg-fw-700 lg-fs-base">{a.reference} · {a.title}{a.requesterName ? <span className="lg-fw-400 lg-text-muted"> · {a.requesterName}</span> : ''}</div>
              {a.detail && <div className="lg-fs-md lg-text-muted lg-approvals-workspace__to-decide-box-2">{a.detail}</div>}
              {a.budgetWarning && <div className="lg-err lg-mt-1" role="note"><strong>Over budget:</strong> {a.budgetWarning}</div>}
              {a.isVerification && <div className="lg-fs-md lg-mt-1"><strong>{a.verificationLabel || 'Verification'}:</strong> the approvers have approved this; you are checking it before it is released.</div>}
              {a.change && <ChangeTable change={a.change} />}
              <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-flex lg-gap-3 lg-wrap lg-items-center">
                <span>{a.route}</span>
                {a.stepLabel && <StatusChip label={a.stepLabel} tone="progress" />}
                {a.escalatedAt && <StatusChip label={`Escalated from ${a.escalatedFromTitle || 'the first approver'}`} tone="warning" />}
                {Number(a.timesReturned) > 0 && <StatusChip label={`Returned ${a.timesReturned} time${Number(a.timesReturned) === 1 ? '' : 's'} before`} tone="waiting" />}
                {a.overdue && <StatusChip label="Overdue" tone="bad" />}
                <button type="button" onClick={() => setPapers(a)} className="lg-approvals-workspace__to-decide-link-btn">
                  {Number(a.docCount) > 0 ? `${a.docCount} document${Number(a.docCount) === 1 ? '' : 's'} attached` : 'Documents'}
                </button>
                <button type="button" onClick={() => setStory(a)} className="lg-approvals-workspace__to-decide-link-btn">History</button>
              </div>
            </div>
            {a.amount != null && <div className="lg-text-right lg-fw-700 lg-fs-md lg-approvals-workspace__div-i4">{money(a.amount)}</div>}
            {canEdit && <div className="lg-flex lg-gap-2 lg-wrap">
              <button className="lg-btn" onClick={() => run(a, 'approve')}>Approve</button>
              <button className="lg-btn--ghost" onClick={() => setAsking({ a, mode: 'return' })}>Return</button>
              <button className="lg-btn--ghost" onClick={() => setAsking({ a, mode: 'decline' })}>Decline</button>
            </div>}
          </div>
        ))}
      </div>

      {asking && <ReasonDrawer a={asking.a} mode={asking.mode} why={asking.why} onClose={() => setAsking(null)}
        onSubmit={(note) => run(asking.a, asking.mode, note)} />}
      {story && <HistoryDrawer a={story} onClose={() => setStory(null)} />}
      {papers && (
        <Drawer width={760} onClose={() => setPapers(null)} title={`Documents, ${papers.reference || papers.title || 'approval'}`}>
          {/* Build 59 (Changes v19): the quotes and contracts of the requisition or order
              being decided, attached or linked, with links to open them. */}
          <ApprovalDocuments approvalId={papers.id} />
          <FileDocuments register="hr_approval" recordId={papers.id} title="Everything filed against this approval" />
        </Drawer>
      )}
      {bulk && (
        <Drawer width={620} onClose={() => setBulk(null)} title="Approved together">
          <div className="lg-fs-md lg-mb-3">{bulk.approved.length} approved. {bulk.held.length} held back to look at on their own.</div>
          {bulk.approved.length > 0 && <>
            <div className="lg-approvals-workspace__to-decide-eyebrow">Approved</div>
            <ul className="lg-fs-md lg-mt-2">{bulk.approved.map((x) => <li key={x.id}>{x.reference}{x.status === 'pending' ? ', first approval given, now with the second approver' : ''}</li>)}</ul>
          </>}
          {bulk.held.length > 0 && <>
            <div className="lg-mt-3 lg-approvals-workspace__to-decide-eyebrow">Held back</div>
            <ul className="lg-fs-md lg-mt-2">{bulk.held.map((x) => <li key={x.id}><strong>{x.reference || x.id}</strong>: {x.reason}</li>)}</ul>
          </>}
        </Drawer>
      )}
    </div>
  );
}

function ReasonDrawer({ a, mode, why, onClose, onSubmit }: { a: any; mode: 'approve' | 'decline' | 'return'; why?: string; onClose: () => void; onSubmit: (note: string) => void }) {
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const title = mode === 'approve' ? 'Approve with a reason' : mode === 'decline' ? 'Decline' : 'Return for correction';
  const prompt = mode === 'approve' ? 'Why you are approving this (recorded with the decision)'
    : mode === 'decline' ? 'Why it is declined (the requester is told this)' : 'What needs correcting (the requester is told this)';
  return (
    <Drawer width={520} onClose={onClose} title={`${title}, ${a.reference}`}>
      {why && <div className="lg-banner lg-mb-3 lg-approvals-workspace__reason-drawer-box">{why}</div>}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <div className="lg-fs-md lg-mb-3 lg-approvals-workspace__reason-drawer-tone">{a.title}</div>
      <label className="lg-fs-md lg-fw-600 lg-block lg-approvals-workspace__reason-drawer-tone">{prompt}
        <textarea aria-required="true" className="lg-input lg-mt-1 lg-w-full lg-approvals-workspace__reason-drawer-textarea" value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className="lg-flex lg-gap-3 lg-mt-3 lg-justify-end">
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button className="lg-btn" onClick={() => { if (!note.trim()) { setErr('Add the reason first.'); return; } onSubmit(note.trim()); }}>{title}</button>
      </div>
    </Drawer>
  );
}

function HistoryDrawer({ a, onClose }: { a: any; onClose: () => void }) {
  const [h, setH] = useState<{ reference: string; events: any[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.approvalHistory(a.id).then(setH).catch((e: any) => setErr(e?.message || String(e))); }, [a.id]);
  return (
    <Drawer width={620} onClose={onClose} title={`History, ${a.reference}`}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!h && !err && <div className="lg-text-muted lg-fs-md">Loading…</div>}
      {h && <ol className="lg-p-0 lg-m-0 lg-approvals-workspace__history-drawer-list">
        {h.events.map((e, i) => (
          <li key={e.id || i} className="lg-fs-md lg-approvals-workspace__history-drawer-item">
            <div className="lg-fw-700">{ACTION[e.action] || e.action}{e.step && e.action !== 'raised' && e.action !== 'notified' ? ` (step ${e.step})` : ''}</div>
            <div className="lg-text-muted lg-fs-sm">{fmtDateTime(e.at)}{e.actorName ? ` · ${e.actorName}` : ''}{e.positionTitle ? ` · ${e.positionTitle}` : ''}{e.viaWords ? `, ${e.viaWords}` : ''}</div>
            {e.toPositionTitle && <div className="lg-fs-sm">To: {e.toPositionTitle}</div>}
            {e.note && <div className="lg-fs-md lg-mt-1 lg-approvals-workspace__to-decide-box-2">{e.note}</div>}
          </li>
        ))}
      </ol>}
    </Drawer>
  );
}

// ============================================================ RAISED BY ME
function RaisedByMe() {
  const [list, setList] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [story, setStory] = useState<any | null>(null);
  const load = () => api.approvalsInbox({ scope: 'raised', status: 'all' })
    .then((r) => { setList(r.slice().reverse()); setErr(null); })
    .catch((e: any) => { setList([]); setErr(`Could not be read, so nothing is listed. ${e?.message || e}`); });
  useEffect(() => { load(); }, []);
  async function resubmit(a: any) {
    setErr(null); setMsg(null);
    try { await api.resubmitApproval(a.id); setMsg(`${a.reference} has gone back to its approver.`); load(); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  const [withdrawing, setWithdrawing] = useState<any | null>(null);
  const [why, setWhy] = useState('');
  async function withdraw() {
    setErr(null); setMsg(null);
    try { await api.withdrawApproval(withdrawing.id, why); setMsg(`${withdrawing.reference} was withdrawn. Nothing it was holding has been changed.`); setWithdrawing(null); setWhy(''); load(); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <div>
      {msg && <div className="lg-banner lg-mb-3 lg-approvals-workspace__to-decide-box" role="status">{msg}</div>}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <div className="lg-approvals-workspace__to-decide-panel">
        {list.length === 0 && !err && <div className="lg-p-6 lg-text-muted lg-fs-md">Nothing raised by you, or for you.</div>}
        {list.map((a) => (
          <div key={a.id} className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-approvals-workspace__raised-by-me-ruled">
            <div className="lg-flex-1 lg-approvals-workspace__div-i3">
              <div className="lg-fw-700 lg-fs-base">{a.reference} · {a.title}</div>
              <div className="lg-fs-sm lg-text-muted">{a.kindLabel || a.kind} · raised {fmtDate(a.createdAt)} · {a.route}</div>
              {a.status === 'returned' && a.returnReason && <div className="lg-fs-md lg-mt-1"><strong>What needs correcting:</strong> {a.returnReason}</div>}
              {a.decisionNote && a.status !== 'pending' && a.status !== 'returned' && <div className="lg-fs-md lg-mt-1">Note: {a.decisionNote}</div>}
            </div>
            <StatusChip status={a.status} label={a.status === 'pending' && a.stepLabel ? `Pending, ${a.stepLabel.toLowerCase()}` : a.status} />
            <button type="button" className="lg-approvals-workspace__to-decide-link-btn" onClick={() => setStory(a)}>History</button>
            {a.status === 'returned' && a.kind !== 'timesheet' && <button className="lg-btn" onClick={() => resubmit(a)}>Resubmit</button>}
            {a.status === 'returned' && a.kind === 'timesheet' && <span className="lg-fs-sm lg-text-muted">Fix it on the timesheet and submit it again.</span>}
            {(a.status === 'pending' || a.status === 'returned') && a.kind !== 'timesheet' && <button type="button" className="lg-approvals-workspace__to-decide-link-btn" onClick={() => { setWithdrawing(a); setWhy(''); }}>Withdraw</button>}
            {a.change && <div className="lg-approvals-workspace__raised-by-me-box"><ChangeTable change={a.change} /></div>}
          </div>
        ))}
      </div>
      {withdrawing && (
        <div className="lg-banner lg-mt-3" >
          <label className="lg-fs-md lg-fw-600" htmlFor="withdraw-why">Why is {withdrawing.reference} being withdrawn?</label>
          <input id="withdraw-why" className="lg-input lg-mt-2" value={why} onChange={(e) => setWhy(e.target.value)} placeholder="For example, keyed in error" />
          <div className="lg-flex lg-gap-2"><button className="lg-btn--ghost" onClick={() => setWithdrawing(null)}>Keep it</button><button className="lg-btn" onClick={withdraw}>Withdraw it</button></div>
        </div>
      )}
      {story && <HistoryDrawer a={story} onClose={() => setStory(null)} />}
    </div>
  );
}

// ============================================================ DELEGATIONS
function Delegations({ canConfigure }: { canConfigure: boolean }) {
  const [list, setList] = useState<any[]>([]);
  const [people, setPeople] = useState<any[]>([]);
  const [kinds, setKinds] = useState<any[]>([]);
  const [all, setAll] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [f, setF] = useState<any>({ fromEmployeeId: '', toEmployeeId: '', startsOn: '', endsOn: '', kinds: [] as string[], maxAmount: '', reason: '' });
  const load = () => api.approvalDelegations(all ? 'all' : undefined).then((r) => { setList(r); setErr(null); })
    .catch((e: any) => { setList([]); setErr(`Could not be read. ${e?.message || e}`); });
  useEffect(() => { load(); }, [all]);
  useEffect(() => {
    api.orgPeople().then(setPeople).catch(() => setPeople([]));
    api.approvalKinds().then(setKinds).catch(() => setKinds([]));
  }, []);
  async function save() {
    setErr(null); setMsg(null);
    if (!f.toEmployeeId) { setErr('Choose who will decide the approvals.'); return; }
    if (!f.startsOn || !f.endsOn) { setErr('Give the first and last day.'); return; }
    try {
      await api.addApprovalDelegation({ ...f, fromEmployeeId: f.fromEmployeeId || undefined, kinds: f.kinds.length ? f.kinds : null, maxAmount: f.maxAmount === '' ? null : f.maxAmount });
      setMsg('Delegation saved. From its first day, requests routed to the delegating position also appear in the delegate\'s inbox.');
      setF({ fromEmployeeId: '', toEmployeeId: '', startsOn: '', endsOn: '', kinds: [], maxAmount: '', reason: '' });
      load();
    } catch (e: any) { setErr(e?.message || String(e)); }
  }
  async function revoke(d: any) {
    setErr(null); setMsg(null);
    try { await api.revokeApprovalDelegation(d.id); setMsg('Delegation ended.'); load(); } catch (e: any) { setErr(e?.message || String(e)); }
  }
  const toggleKind = (code: string) => setF({ ...f, kinds: f.kinds.includes(code) ? f.kinds.filter((k: string) => k !== code) : [...f.kinds, code] });
  return (
    <div className="lg-grid lg-gap-5 lg-items-start lg-approvals-workspace__div-i6">
      <div className="lg-approvals-workspace__delegations-card">
        <div className="lg-fw-700 lg-mb-2">Delegate approvals</div>
        <div className="lg-fs-md lg-text-muted lg-mb-3 lg-approvals-workspace__delegations-box">
          For when you are away. The person you choose can decide what is routed to your position between these dates,
          alongside you. Leave the kinds blank for all of them, and the ceiling blank for your own limit.
        </div>
        {canConfigure && <label className="lg-block lg-approvals-workspace__delegations-lab-label">On behalf of
          <select className="lg-approvals-workspace__to-decide-select lg-approvals-workspace__select-i1" value={f.fromEmployeeId} onChange={(e) => setF({ ...f, fromEmployeeId: e.target.value })}>
            <option value="">Me</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.positionTitle ? `, ${p.positionTitle}` : ''}</option>)}
          </select></label>}
        <label className="lg-block lg-approvals-workspace__delegations-lab-label">Delegate to
          <select aria-required="true" className="lg-approvals-workspace__to-decide-select lg-approvals-workspace__select-i1" value={f.toEmployeeId} onChange={(e) => setF({ ...f, toEmployeeId: e.target.value })}>
            <option value="">Choose a person</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.positionTitle ? `, ${p.positionTitle}` : ''}</option>)}
          </select></label>
        <div className="lg-flex lg-gap-3">
          <label className="lg-flex-1 lg-block lg-approvals-workspace__delegations-lab-label">First day<DateInput aria-required="true" type="date" className="lg-approvals-workspace__dateinput-i5" wrapClassName="lg-date-input--fill lg-approvals-workspace__dateinput-wrap-i5" value={f.startsOn} onChange={(e) => setF({ ...f, startsOn: e.target.value })} /></label>
          <label className="lg-flex-1 lg-block lg-approvals-workspace__delegations-lab-label">Last day<DateInput aria-required="true" type="date" className="lg-approvals-workspace__dateinput-i5" wrapClassName="lg-date-input--fill lg-approvals-workspace__dateinput-wrap-i7" value={f.endsOn} onChange={(e) => setF({ ...f, endsOn: e.target.value })} /></label>
        </div>
        <fieldset className="lg-p-0 lg-approvals-workspace__delegations-fieldset">
          <legend className="lg-fs-md lg-fw-600 lg-approvals-workspace__reason-drawer-tone">Only these kinds</legend>
          <div className="lg-flex lg-wrap lg-gap-2 lg-mt-1">
            {kinds.filter((k) => k.isActive).map((k) => (
              <label key={k.code} className="lg-fs-md lg-flex lg-gap-1 lg-items-center">
                <input type="checkbox" checked={f.kinds.includes(k.code)} onChange={() => toggleKind(k.code)} />{k.label}</label>
            ))}
          </div>
        </fieldset>
        <label className="lg-block lg-approvals-workspace__delegations-lab-label">Up to (dollars)<input inputMode="decimal" className="lg-approvals-workspace__delegations-inp-input" value={f.maxAmount} onChange={(e) => setF({ ...f, maxAmount: e.target.value })} /></label>
        <label className="lg-block lg-approvals-workspace__delegations-lab-label">Reason<input className="lg-approvals-workspace__delegations-inp-input" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>
        <button className="lg-btn lg-w-full" onClick={save}>Save delegation</button>
      </div>
      <div>
        {msg && <div className="lg-banner lg-mb-3 lg-approvals-workspace__to-decide-box" role="status">{msg}</div>}
        {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
        {canConfigure && <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-mb-3">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Show everybody's delegations</label>}
        <div className="lg-approvals-workspace__to-decide-panel">
          {list.length === 0 && !err && <div className="lg-p-6 lg-text-muted lg-fs-md">No delegations.</div>}
          {list.map((d) => (
            <div key={d.id} className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-approvals-workspace__delegations-ruled">
              <div className="lg-flex-1 lg-fs-md lg-approvals-workspace__div-i3">
                <div className="lg-fw-700">{d.fromName}{d.fromPosition ? ` (${d.fromPosition})` : ''} to {d.toName}</div>
                <div className="lg-text-muted lg-fs-sm">{fmtDate(d.startsOn)} to {fmtDate(d.endsOn)}
                  {d.kinds?.length ? ` · ${d.kinds.join(', ')}` : ' · all kinds'}{d.maxAmount != null ? ` · up to ${money(d.maxAmount)}` : ''}{d.reason ? ` · ${d.reason}` : ''}</div>
              </div>
              <StatusChip label={({ in_force: 'In force', planned: 'Planned', ended: 'Ended', revoked: 'Ended early' } as any)[d.state] || d.state}
                tone={d.state === 'in_force' ? 'good' : d.state === 'planned' ? 'progress' : 'neutral'} />
              {(d.state === 'in_force' || d.state === 'planned') && <button className="lg-btn--ghost" onClick={() => revoke(d)}>End now</button>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ============================================================ APPROVAL PATHS
function Paths({ canConfigure }: { canConfigure: boolean }) {
  const [kinds, setKinds] = useState<any[]>([]);
  const [positions, setPositions] = useState<any[]>([]);
  const [settings, setSettings] = useState<any>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = () => {
    api.approvalKinds().then((r) => { setKinds(r); setErr(null); }).catch((e: any) => setErr(`Could not be read. ${e?.message || e}`));
    api.approvalSettings().then(setSettings).catch(() => setSettings(null));
  };
  useEffect(() => { load(); api.orgPositionPicker().then(setPositions).catch(() => setPositions([])); }, []);
  async function saveSettings(patch: any) {
    setErr(null); setMsg(null);
    try { setSettings(await api.saveApprovalSettings(patch)); setMsg('Settings saved.'); } catch (e: any) { setErr(e?.message || String(e)); }
  }
  const route = (k: any) => k.routeRule === 'position' ? (k.routePositionTitle || 'a named position') : k.routeRule === 'purchase_limit' ? 'first position up the line whose limit covers it' : 'the requester\'s manager';
  return (
    <div>
      {msg && <div className="lg-banner lg-mb-3 lg-approvals-workspace__to-decide-box" role="status">{msg}</div>}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {settings && <div className="lg-mb-4 lg-approvals-workspace__delegations-card">
        <div className="lg-fw-700 lg-mb-2">Settings</div>
        <div className="lg-flex lg-gap-5 lg-wrap">
          <label className="lg-block lg-approvals-workspace__delegations-lab-label lg-approvals-workspace__label-i10">Raising and approving
            <select className="lg-approvals-workspace__to-decide-select lg-approvals-workspace__select-i1" value={settings.raiseAndApprove} onChange={(e) => canConfigure && saveSettings({ raiseAndApprove: e.target.value })} aria-disabled={!canConfigure}>
              <option value="separate">Two people: whoever raised it cannot approve it</option>
              <option value="with_reason">One officer may do both, with a recorded reason</option>
            </select></label>
          <label className="lg-block lg-approvals-workspace__delegations-lab-label lg-approvals-workspace__label-i10">Purchase delegation limits
            <select className="lg-approvals-workspace__to-decide-select lg-approvals-workspace__select-i1" value={settings.delegationLimits} onChange={(e) => canConfigure && saveSettings({ delegationLimits: e.target.value })} aria-disabled={!canConfigure}>
              <option value="enforce">Refuse an approver whose limit does not cover the value</option>
              <option value="warn">Warn, and record it, but allow</option>
            </select></label>
          <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center">
            <input type="checkbox" checked={!!settings.notifyByEmail} onChange={(e) => canConfigure && saveSettings({ notifyByEmail: e.target.checked })} aria-disabled={!canConfigure} />
            Email approvers and requesters</label>
        </div>
        {/* CHANGES HELD FOR APPROVAL (migration 0329). Each one off until the
            council decides; switched on, the change is kept and applied only
            when somebody else approves it. */}
        <div className="lg-fw-700 lg-approvals-workspace__paths-box">Changes approved before they are made</div>
        <div className="lg-fs-md lg-text-muted lg-mb-2">Switched on, the change an officer saves is kept, with what the record says now beside what it would say, and made only when somebody else approves it here.</div>
        {([['payrollChange', 'An employee\'s bank details, salary, pay basis or super fund'], ['positionChange', 'Any change to an existing position (FTE, funding, grade and step, reporting line, delegation)'], ['supplierBank', 'A supplier\'s bank details'], ['capitalisation', 'Capitalising work in progress, as a reviewed month-end step']] as Array<[string, string]>).map(([k, l]) => (
          <label key={k} className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-mb-1">
            <input type="checkbox" checked={!!settings.hold?.[k]} onChange={(e) => canConfigure && saveSettings({ hold: { [k]: e.target.checked } })} aria-disabled={!canConfigure} /> {l}</label>
        ))}
        <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-wrap">
          <input type="checkbox" checked={settings.hold?.writeOffOver != null} onChange={(e) => canConfigure && saveSettings({ hold: { writeOffOver: e.target.checked ? 0 : null } })} aria-disabled={!canConfigure} />
          Debt write-offs at or over
          <input type="number" min="0" aria-label="Write-offs at or over this amount are approved first" className="lg-input lg-mb-0 lg-approvals-workspace__paths-w-120" disabled={settings.hold?.writeOffOver == null || !canConfigure}
            defaultValue={settings.hold?.writeOffOver ?? ''} key={String(settings.hold?.writeOffOver)} onBlur={(e) => canConfigure && settings.hold?.writeOffOver != null && saveSettings({ hold: { writeOffOver: e.target.value === '' ? 0 : Number(e.target.value) } })} />
          <span className="lg-text-muted">(0 means every write-off)</span></label>
        {/* WP04.23, WP04.19 and WF-E2 (migration 0330). */}
        <div className="lg-fw-700 lg-approvals-workspace__paths-box">Pay runs, access reviews and timesheet reminders</div>
        <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-mb-1">
          <input type="checkbox" checked={!!settings.payRunDelegation} onChange={(e) => canConfigure && saveSettings({ payRunDelegation: e.target.checked })} aria-disabled={!canConfigure} />
          Pay runs are approved by the Pay run approval path, not by the pay run permission alone</label>
        <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-wrap lg-mb-1">
          <input type="checkbox" checked={settings.accessReviewEveryDays != null} onChange={(e) => canConfigure && saveSettings({ accessReviewEveryDays: e.target.checked ? 90 : null })} aria-disabled={!canConfigure} />
          Each person&rsquo;s manager confirms their access every
          <input type="number" min="7" max="730" aria-label="Days between access reviews" className="lg-input lg-mb-0 lg-approvals-workspace__paths-w-90" disabled={settings.accessReviewEveryDays == null || !canConfigure}
            defaultValue={settings.accessReviewEveryDays ?? ''} key={`ar${settings.accessReviewEveryDays}`} onBlur={(e) => canConfigure && settings.accessReviewEveryDays != null && e.target.value && saveSettings({ accessReviewEveryDays: Number(e.target.value) })} />
          days <span className="lg-text-muted">(a role or position change is reviewed straight away, whatever this says)</span></label>
        <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-wrap">
          <input type="checkbox" checked={settings.timesheetReminder != null} onChange={(e) => canConfigure && saveSettings({ timesheetReminder: e.target.checked ? { weekEndsOn: 0, hoursBefore: 24 } : null })} aria-disabled={!canConfigure} />
          Email staff who have not submitted their timesheet
          <input type="number" min="1" max="168" aria-label="Hours before the week ends" className="lg-input lg-mb-0 lg-approvals-workspace__paths-w-80" disabled={settings.timesheetReminder == null || !canConfigure}
            defaultValue={settings.timesheetReminder?.hoursBefore ?? ''} key={`th${settings.timesheetReminder?.hoursBefore}`} onBlur={(e) => canConfigure && settings.timesheetReminder && saveSettings({ timesheetReminder: { ...settings.timesheetReminder, hoursBefore: Number(e.target.value) || 24 } })} />
          hours before the week ends on
          <select aria-label="Day the timesheet week ends" className="lg-approvals-workspace__paths-select lg-approvals-workspace__select-i1" disabled={settings.timesheetReminder == null || !canConfigure} value={settings.timesheetReminder?.weekEndsOn ?? 0}
            onChange={(e) => canConfigure && settings.timesheetReminder && saveSettings({ timesheetReminder: { ...settings.timesheetReminder, weekEndsOn: Number(e.target.value) } })}>
            {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, i) => <option key={d} value={i}>{d}</option>)}
          </select></label>
        {!canConfigure && <div className="lg-fs-sm lg-text-muted lg-mt-2">Changing these needs the approval paths permission.</div>}
      </div>}
      <div className="lg-flex lg-items-center lg-mb-3">
        <div className="lg-fw-700">Kinds of approval</div>
        <div className="lg-flex-1" />
        {canConfigure && <button className="lg-btn--ghost lg-mr-2" onClick={async () => { setErr(null); setMsg(null); try { const r = await api.runApprovalSweep(); setMsg(`Reminders and escalation run now: ${r.reminded} reminded, ${r.escalated} escalated. They also run on their own every few minutes.`); load(); } catch (e: any) { setErr(e?.message || String(e)); }
        }}>Run reminders and escalation now</button>}
        {canConfigure && <button className="lg-btn" onClick={() => setEdit({ code: '', label: '', isActive: true, routeRule: 'manager', secondRule: 'next_level', escalateRule: 'next_level', dueDays: 3, remindBeforeHours: 24, isNew: true })}>Add a kind</button>}
      </div>
      <div className="lg-approvals-workspace__to-decide-panel">
        {kinds.map((k) => (
          <div key={k.code} className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-fs-md lg-approvals-workspace__delegations-ruled">
            <div className="lg-flex-1 lg-approvals-workspace__div-i15">
              <div className="lg-fw-700">{k.label} <span className="lg-text-muted lg-fw-400">({k.code})</span></div>
              <div className="lg-text-muted lg-fs-sm lg-approvals-workspace__delegations-box">
                Goes to {route(k)}.{k.secondOver != null ? ` Over ${money(k.secondOver)} a second approval by ${k.secondRule === 'position' ? (k.secondPositionTitle || 'a named position') : 'the next level up'}.` : ''}
                {' '}{k.dueDays} day{k.dueDays === 1 ? '' : 's'} to decide, reminder {k.remindBeforeHours} hours before.
                {k.escalateAfterDays != null ? ` Escalates ${k.escalateAfterDays} day${k.escalateAfterDays === 1 ? '' : 's'} after due to ${k.escalateRule === 'position' ? (k.escalatePositionTitle || 'a named position') : 'the next level up'}.` : ' Does not escalate.'}
                {k.bulkHoldOver != null ? ` Bulk approval holds back ${money(k.bulkHoldOver)} and over.` : ''}
                {k.structureName ? ` Follows the ${k.structureName} structure.` : ''}{k.allowNominate ? ' The person raising it may nominate the approver.' : ''}{k.finalPositionId ? ` Ends with ${k.finalLabel || 'verification'} by ${k.finalPositionTitle || 'a named position'}.` : ''}
              </div>
            </div>
            {k.pending > 0 && <StatusChip label={`${k.pending} waiting`} tone="progress" />}
            <StatusChip label={k.isActive ? 'In use' : 'Switched off'} tone={k.isActive ? 'good' : 'neutral'} />
            {canConfigure && <button className="lg-btn--ghost" onClick={() => setEdit({ ...k })}>Edit</button>}
          </div>
        ))}
      </div>
      {edit && <KindDrawer k={edit} positions={positions} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setMsg('Saved. New requests of this kind follow it from now; ones already raised keep their route.'); load(); }} />}
    </div>
  );
}

function KindDrawer({ k, positions, onClose, onSaved }: { k: any; positions: any[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>({ ...k });
  const [err, setErr] = useState<string | null>(null);
  const set = (key: string, v: any) => setF({ ...f, [key]: v });
  async function save() {
    setErr(null);
    if (!f.code || !f.label) { setErr('A kind needs a code and a name.'); return; }
    try { await api.saveApprovalKind(f); onSaved(); } catch (e: any) { setErr(e?.message || String(e)); }
  }
  const posSelect = (key: string) => (
    <select className="lg-approvals-workspace__to-decide-select lg-approvals-workspace__select-i1" value={f[key] || ''} onChange={(e) => set(key, e.target.value || null)}>
      <option value="">Choose a position</option>
      {positions.map((p) => <option key={p.id} value={p.id}>{p.label || p.title || p.name}</option>)}
    </select>
  );
  return (
    <Drawer width={600} onClose={onClose} title={f.isNew ? 'Add a kind of approval' : `Edit ${k.label}`}>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3">
        <label className="lg-flex-1 lg-block lg-approvals-workspace__delegations-lab-label">Code<input aria-required="true" className="lg-approvals-workspace__delegations-inp-input" value={f.code} readOnly={!f.isNew} onChange={(e) => set('code', e.target.value)} placeholder="plant_requisition" /></label>
        <label className="lg-flex-2 lg-block lg-approvals-workspace__delegations-lab-label">Name<input aria-required="true" className="lg-approvals-workspace__delegations-inp-input" value={f.label} onChange={(e) => set('label', e.target.value)} /></label>
      </div>
      <label className="lg-block lg-approvals-workspace__delegations-lab-label">First approver
        <select className="lg-approvals-workspace__to-decide-select lg-approvals-workspace__select-i1" value={f.routeRule} onChange={(e) => set('routeRule', e.target.value)}>
          <option value="manager">The requester's manager</option>
          <option value="purchase_limit">The first position up the line whose purchase limit covers the amount</option>
          <option value="position">A named position</option>
        </select></label>
      {f.routeRule === 'position' && <label className="lg-block lg-approvals-workspace__delegations-lab-label">Position{posSelect('routePositionId')}</label>}
      <div className="lg-flex lg-gap-3">
        <label className="lg-flex-1 lg-block lg-approvals-workspace__delegations-lab-label">Second approval over (dollars, blank for never)<input inputMode="decimal" className="lg-approvals-workspace__delegations-inp-input" value={f.secondOver ?? ''} onChange={(e) => set('secondOver', e.target.value)} /></label>
        <label className="lg-flex-1 lg-block lg-approvals-workspace__delegations-lab-label">Second approver
          <select className="lg-approvals-workspace__to-decide-select lg-approvals-workspace__select-i1" value={f.secondRule} onChange={(e) => set('secondRule', e.target.value)}>
            <option value="next_level">The next level up</option>
            <option value="position">A named position</option>
          </select></label>
      </div>
      {f.secondRule === 'position' && <label className="lg-block lg-approvals-workspace__delegations-lab-label">Second approval position{posSelect('secondPositionId')}</label>}
      <div className="lg-flex lg-gap-3">
        <label className="lg-flex-1 lg-block lg-approvals-workspace__delegations-lab-label">Days to decide<input inputMode="numeric" className="lg-approvals-workspace__delegations-inp-input" value={f.dueDays ?? ''} onChange={(e) => set('dueDays', e.target.value)} /></label>
        <label className="lg-flex-1 lg-block lg-approvals-workspace__delegations-lab-label">Reminder, hours before due<input inputMode="numeric" className="lg-approvals-workspace__delegations-inp-input" value={f.remindBeforeHours ?? ''} onChange={(e) => set('remindBeforeHours', e.target.value)} /></label>
      </div>
      <div className="lg-flex lg-gap-3">
        <label className="lg-flex-1 lg-block lg-approvals-workspace__delegations-lab-label">Escalate, days after due (blank for never)<input inputMode="numeric" className="lg-approvals-workspace__delegations-inp-input" value={f.escalateAfterDays ?? ''} onChange={(e) => set('escalateAfterDays', e.target.value)} /></label>
        <label className="lg-flex-1 lg-block lg-approvals-workspace__delegations-lab-label">Escalate to
          <select className="lg-approvals-workspace__to-decide-select lg-approvals-workspace__select-i1" value={f.escalateRule} onChange={(e) => set('escalateRule', e.target.value)}>
            <option value="next_level">The next level up</option>
            <option value="position">A named position</option>
          </select></label>
      </div>
      {f.escalateRule === 'position' && <label className="lg-block lg-approvals-workspace__delegations-lab-label">Escalation position{posSelect('escalatePositionId')}</label>}
      <label className="lg-block lg-approvals-workspace__delegations-lab-label">Bulk approval holds back at or over (dollars, blank for no limit)<input inputMode="decimal" className="lg-approvals-workspace__delegations-inp-input" value={f.bulkHoldOver ?? ''} onChange={(e) => set('bulkHoldOver', e.target.value)} /></label>
      {/* Build 46 (Changes v11): the structure the path follows, a nominated approver, and a verification step. */}
      <KindStructureFields f={f} set={set} posSelect={posSelect} />
      <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-approvals-workspace__kind-drawer-label">
        <input type="checkbox" checked={f.isActive !== false} onChange={(e) => set('isActive', e.target.checked)} />In use</label>
      <button className="lg-btn lg-w-full" onClick={save}>Save</button>
    </Drawer>
  );
}

// ---- little style helpers ----
function kpi(label: string, value: any, sub: string) {
  return <div className="lg-flex-1 lg-approvals-workspace__panel lg-approvals-workspace__div-i20"><div className="lg-approvals-workspace__to-decide-eyebrow">{label}</div><div className="lg-fw-800 lg-mt-1 lg-approvals-workspace__box">{value}</div><div className="lg-fs-sm lg-text-muted">{sub}</div></div>;
}

/* What a held change would do: each field, what it says now, what it would
   say. Bank numbers arrive masked from the server. */
const FIELD_WORDS: Record<string, string> = {
  superFund: 'Super fund', payBasis: 'Pay basis', annualSalary: 'Annual salary', bankBsb: 'BSB', bankAccountNumber: 'Account number',
  bankAccountName: 'Account name', bankAccount: 'Account number', balance: 'Invoice balance', amount: 'Amount to write off',
  status: 'Status', cost: 'Cost to date', date: 'Date', usefulLifeYears: 'Useful life (years)', condition: 'Condition', reason: 'Reason',
};
function ChangeTable({ change }: { change: any }) {
  const before = change.before || {};
  const after = change.after?._display || change.after || {};
  const keys = Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).filter((k) => !k.startsWith('_') && k !== 'invoiceId');
  const show = (v: any) => (v === null || v === undefined || v === '' ? 'Not set' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v));
  if (!keys.length) return null;
  return (
    <table className="lg-collapse lg-fs-md lg-mt-2">
      <thead><tr><th className="lg-text-left lg-text-muted lg-approvals-workspace__change-table-head-cell">{change.recordLabel || 'Field'}</th><th className="lg-text-left lg-text-muted lg-approvals-workspace__change-table-head-cell-2">Now</th><th className="lg-text-left lg-text-muted lg-approvals-workspace__change-table-head-cell-2">Would be</th></tr></thead>
      <tbody>{keys.map((k) => (
        <tr key={k}><td className="lg-approvals-workspace__change-table-head-cell">{FIELD_WORDS[k] || k}</td><td className="lg-approvals-workspace__change-table-head-cell-2">{k in before ? show(before[k]) : ''}</td><td className="lg-fw-600 lg-approvals-workspace__change-table-head-cell-2">{k in after ? show(after[k]) : ''}</td></tr>
      ))}</tbody>
    </table>
  );
}

/* Build 46 (Changes v11): an approval path can follow any organisation structure, not only the
   operational one; the person raising can nominate the approver; and a last step can verify it
   (payroll after the manager on a timesheet). */
function KindStructureFields({ f, set, posSelect }: { f: any; set: (k: string, v: any) => void; posSelect: (k: string) => any }) {
  const [structures, setStructures] = useState<any[]>([]);
  useEffect(() => { api.orgStructures().then(setStructures).catch(() => setStructures([])); }, []);
  return (<>
    <label className="lg-block lg-approvals-workspace__delegations-lab-label">Organisation structure it follows
      <select className="lg-approvals-workspace__to-decide-select lg-approvals-workspace__select-i1" value={f.structureId || ''} onChange={(e) => set('structureId', e.target.value || null)}>
        <option value="">The operational structure (the default)</option>
        {structures.filter((s: any) => !s.isOperational).map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select></label>
    <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-approvals-workspace__kind-drawer-label">
      <input type="checkbox" checked={!!f.allowNominate} onChange={(e) => set('allowNominate', e.target.checked)} />The person raising it may nominate the approver (over the nominee's purchase limit it still goes up to someone whose limit covers it)</label>
    <label className="lg-block lg-approvals-workspace__delegations-lab-label">Verification after the approvers (blank for none){posSelect('finalPositionId')}</label>
    {f.finalPositionId && <label className="lg-block lg-approvals-workspace__delegations-lab-label">What the verification step is called<input className="lg-approvals-workspace__delegations-inp-input" value={f.finalLabel || ''} placeholder="Payroll verification" onChange={(e) => set('finalLabel', e.target.value)} /></label>}
  </>);
}
