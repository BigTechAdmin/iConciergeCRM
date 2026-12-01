import { IntegrationPointer } from './IntegrationPointer';
import { useEffect, useState } from 'react';
import { fmtDateTime } from './ui';
import { assistantStaff, auth, emailIn, privacyNotices, surveys, webhooks } from './api';
import { ScreenTabs } from './ScreenTabs';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';

/* =============================================================================
 * THE CRM SCREENS, TRANCHE THREE (CRM-10)
 *
 *   Surveys        results, follow ups of low scores, the report by type, team
 *                  and officer, and the settings (questions, sampling, the
 *                  request types left out, each team's leader)
 *   SurveyPanel    the survey on one request
 *   CustomerSurveys the surveys a customer has answered
 * ========================================================================== */

const errOf = (e: any) => e?.body?.message || e?.message || String(e);
const Err = ({ e }: { e: string | null }) => (e ? <div className="lg-err" role="alert">{e}</div> : null);
const Ok = ({ m }: { m: string | null }) => (m ? <div role="status" className="lg-fs-md lg-crm-screens3__ok-tone">{m}</div> : null);
function useBusy() {
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<any>) => { if (busy) return; setBusy(true); try { return await fn(); } finally { setBusy(false); } };
  return { busy, run };
}
const STATUS: Record<string, string> = {
  pending: 'Waiting to send', sent: 'Sent', responded: 'Answered', excluded: 'Left out', not_sampled: 'Not in the sample',
  no_contact: 'No one to ask', expired: 'Link expired', switched_off: 'Surveys off',
};
const score = (v: any) => (v == null ? '' : `${v} out of 5`);
function Answers({ answers, labels }: { answers: any; labels: Record<string, string> }) {
  if (!answers) return null;
  return <div className="lg-fs-md">{Object.entries(answers).map(([k, v]) => <div key={k}><b>{labels?.[k] || k}:</b> {String(v)}</div>)}</div>;
}

export function Surveys({ canEdit, canAdmin }: { canEdit: boolean; canAdmin: boolean }) {
  const tabs = [
    { key: 'results', label: 'Results', render: () => <SurveyResults /> },
    { key: 'followups', label: 'Follow ups', render: () => <SurveyFollowups canEdit={canEdit} /> },
    { key: 'report', label: 'Report', render: () => <SurveyReport /> },
    ...(canAdmin ? [{ key: 'settings', label: 'Settings', render: () => <SurveySettings /> }] : []),
  ];
  return <ScreenTabs remember="sr-surveys" tabs={tabs} />;
}

function SurveyResults() {
  const [status, setStatus] = useState('responded');
  const [low, setLow] = useState(false);
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { surveys.list({ status, low: low ? 'true' : undefined }).then(setR).catch((e) => setErr(errOf(e))); }, [status, low]);
  return (
    <div>
      <Err e={err} />
      <div className="lg-flex lg-gap-3 lg-items-center lg-mb-3 lg-wrap">
        <label className="lg-fs-md">Show <select className="lg-input" aria-label="Survey status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Every survey</option>{Object.entries(STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="lg-fs-md"><input type="checkbox" checked={low} aria-checked={low} onChange={(e) => setLow(e.target.checked)} /> Low scores only</label>
      </div>
      <table className="lg-table"><thead><tr>{['Request', 'Type', 'Team', 'Officer', 'Status', 'Score', 'Answers', 'When'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{(r?.rows || []).map((x: any) => <tr key={x.id}>
          <td className="lg-td"><b>{x.reference}</b></td><td className="lg-td">{x.type}</td><td className="lg-td">{x.team || ''}</td><td className="lg-td">{x.officer || ''}</td>
          <td className="lg-td">{STATUS[x.status] || x.status}{x.reason ? <div className="lg-fs-sm lg-text-muted">{x.reason}</div> : null}</td>
          <td className="lg-td">{score(x.score)}{x.isLow ? <div className="lg-fs-sm lg-crm-screens3__survey-results-tone">Low</div> : null}</td>
          <td className="lg-td"><Answers answers={x.answers} labels={r.labels} /></td>
          <td className="lg-td">{fmtDateTime(x.respondedAt || x.sentAt || x.createdAt)}</td></tr>)}
          {r && !r.rows.length && <tr><td className="lg-td lg-text-muted" colSpan={8}>No surveys to show.</td></tr>}
        </tbody></table>
    </div>
  );
}

function SurveyFollowups({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [all, setAll] = useState(false);
  const [note, setNote] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, run } = useBusy();
  const load = () => surveys.followups(all ? 'all' : undefined).then(setRows).catch((e) => setErr(errOf(e)));
  useEffect(() => { load(); }, [all]);
  return (
    <div>
      <Err e={err} /><Ok m={msg} />
      <div className="lg-fs-md lg-text-muted lg-mb-2">A low score in a survey becomes a follow up for the team leader, due within the council's follow up time.</div>
      <label className="lg-fs-md"><input type="checkbox" checked={all} aria-checked={all} onChange={(e) => setAll(e.target.checked)} /> Include finished follow ups</label>
      <table className="lg-table"><thead><tr>{['Request', 'Type', 'Team', 'Leader', 'Score', 'Due', 'What was done', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{(rows || []).map((x) => <tr key={x.id}>
          <td className="lg-td"><b>{x.reference}</b></td><td className="lg-td">{x.type}</td><td className="lg-td">{x.team || ''}</td><td className="lg-td">{x.assignee || 'No leader set'}</td>
          <td className="lg-td">{score(x.score)}{x.answers?.comments ? <div className="lg-fs-sm">"{x.answers.comments}"</div> : null}</td>
          <td className={`lg-td ${(x.overdue) ? 'lg-crm-screens3__td-i1--v1a' : ''}`}>{fmtDateTime(x.dueAt)}{x.overdue ? ' (overdue)' : ''}</td>
          <td className="lg-td">{x.status === 'done' ? x.note : canEdit
            ? <input className="lg-input" aria-label={`What was done for ${x.reference}`} value={note[x.id] || ''} onChange={(e) => setNote({ ...note, [x.id]: e.target.value })} />
            : ''}</td>
          <td className="lg-td">{x.status === 'open' && canEdit && <button className="lg-btn--ghost" aria-busy={busy} onClick={() => run(async () => {
            if (!(note[x.id] || '').trim()) { setErr('Say what was done to follow it up.'); return; }
            try { await surveys.followupDone(x.id, note[x.id]); setMsg(`${x.reference} followed up.`); setErr(null); await load(); } catch (e) { setErr(errOf(e)); }
          })}>Mark done</button>}</td></tr>)}
          {rows && !rows.length && <tr><td className="lg-td lg-text-muted" colSpan={8}>No follow ups open.</td></tr>}
        </tbody></table>
    </div>
  );
}

function SurveyReport() {
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  useEffect(() => { surveys.report({ from, to }).then(setR).catch((e) => setErr(errOf(e))); }, [from, to]);
  const Table = ({ title, rows }: { title: string; rows: any[] }) => (
    <div className="lg-mt-4"><h4 className="lg-crm-screens3__table-heading">{title}</h4>
      <table className="lg-table"><thead><tr>{['', 'Sent', 'Answered', 'Average score', 'Low scores'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{rows.map((x) => <tr key={x.name}><td className="lg-td">{x.name}</td><td className="lg-td">{x.sent}</td><td className="lg-td">{x.responded}</td><td className="lg-td">{x.averageScore ?? ''}</td><td className="lg-td">{x.low}</td></tr>)}
          {!rows.length && <tr><td className="lg-td lg-text-muted" colSpan={5}>No surveys in this period.</td></tr>}</tbody></table></div>
  );
  return (
    <div>
      <Err e={err} />
      <div className="lg-flex lg-gap-3 lg-fs-md lg-items-center">
        <label>From <DateInput type="date" className="lg-input" value={from || r?.from || ''} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>To <DateInput type="date" className="lg-input" value={to || r?.to || ''} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      {r && <>
        <div className="lg-fs-base lg-crm-screens3__survey-report-box">{r.total.sent} sent, {r.total.responded} answered{r.total.responseRatePercent != null ? ` (${r.total.responseRatePercent}%)` : ''}, average score {r.total.averageScore ?? 'not yet known'}, {r.total.low} low scores.</div>
        <Table title="By request type" rows={r.byType} /><Table title="By team" rows={r.byTeam} /><Table title="By officer" rows={r.byOfficer} />
      </>}
    </div>
  );
}

function SurveySettings() {
  const [cfg, setCfg] = useState<any>(null);
  const [staff, setStaff] = useState<any[]>([]);
  const [q, setQ] = useState<any>({ label: '', kind: 'scale', isRequired: false });
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, run } = useBusy();
  const load = () => surveys.config().then(setCfg).catch((e) => setErr(errOf(e)));
  useEffect(() => { load(); auth.users().then((u: any) => setStaff(Array.isArray(u) ? u : u?.rows || [])).catch(() => setStaff([])); }, []);
  if (!cfg) return err ? <Err e={err} /> : <span className="lg-text-muted">Loading</span>;
  const s = cfg.settings;
  const set = (k: string, v: any) => setCfg({ ...cfg, settings: { ...s, [k]: v } });
  const act = (fn: () => Promise<any>, done: string) => run(async () => { try { await fn(); setMsg(done); setErr(null); await load(); } catch (e) { setErr(errOf(e)); } });
  const activeCount = cfg.questions.filter((x: any) => x.isActive).length;
  return (
    <div>
      <Err e={err} /><Ok m={msg} />
      <h4 className="lg-crm-screens3__survey-settings-heading">When a survey is sent</h4>
      <div className="lg-grid lg-gap-3 lg-fs-md lg-crm-screens3__div-i2">
        <label><input type="checkbox" checked={s.isEnabled} aria-checked={s.isEnabled} onChange={(e) => set('isEnabled', e.target.checked)} /> Send a survey when a request is finalised</label>
        <label>Ask about this percentage of finished requests<input className="lg-input" type="number" min={0} max={100} value={s.samplePercent} onChange={(e) => set('samplePercent', e.target.value)} /></label>
        <label>Wait this many minutes before sending<input className="lg-input" type="number" min={0} value={s.delayMinutes} onChange={(e) => set('delayMinutes', e.target.value)} /></label>
        <label>The link lasts this many days<input className="lg-input" type="number" min={1} max={90} value={s.expiresDays} onChange={(e) => set('expiresDays', e.target.value)} /></label>
        <label>A score at or below this is low<input className="lg-input" type="number" min={1} max={5} step={0.5} value={s.lowScore} onChange={(e) => set('lowScore', e.target.value)} /></label>
        <label>Business days to follow up a low score<input className="lg-input" type="number" min={0} max={30} value={s.followupDays} onChange={(e) => set('followupDays', e.target.value)} /></label>
      </div>
      <label className="lg-block lg-fs-md lg-mt-2">The opening line of the survey<textarea className="lg-input lg-w-full lg-crm-screens3__survey-settings-textarea" value={s.intro} onChange={(e) => set('intro', e.target.value)} /></label>
      <button className="lg-btn" aria-busy={busy} onClick={() => act(() => surveys.saveSettings(s), 'Survey settings saved.')}>Save settings</button>

      <h4 className="lg-crm-screens3__survey-settings-heading-2">Questions ({activeCount} of {cfg.maxQuestions} in use)</h4>
      <table className="lg-table"><thead><tr>{['Question', 'Answer', 'Required', 'In use', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{cfg.questions.map((x: any) => <tr key={x.id}>
          <td className="lg-td">{x.label}</td><td className="lg-td">{x.kind === 'scale' ? '1 to 5' : x.kind === 'yesno' ? 'Yes or no' : 'Comment'}</td>
          <td className="lg-td">{x.isRequired ? 'Yes' : 'No'}</td><td className="lg-td">{x.isActive ? 'Yes' : 'No'}</td>
          <td className="lg-td"><button className="lg-btn--ghost" aria-busy={busy} onClick={() => act(() => surveys.saveQuestion({ ...x, isActive: !x.isActive }), x.isActive ? 'Question switched off.' : 'Question switched on.')}>{x.isActive ? 'Switch off' : 'Switch on'}</button></td></tr>)}</tbody></table>
      <div className="lg-flex lg-gap-2 lg-mt-2 lg-wrap lg-items-center">
        <input className="lg-input lg-crm-screens3__input-i3" aria-label="New question" placeholder="A new question" value={q.label} onChange={(e) => setQ({ ...q, label: e.target.value })} />
        <select className="lg-input" aria-label="Answer kind" value={q.kind} onChange={(e) => setQ({ ...q, kind: e.target.value })}><option value="scale">1 to 5</option><option value="yesno">Yes or no</option><option value="text">Comment</option></select>
        <label className="lg-fs-md"><input type="checkbox" checked={q.isRequired} aria-checked={q.isRequired} onChange={(e) => setQ({ ...q, isRequired: e.target.checked })} /> Required</label>
        <button className="lg-btn--ghost" aria-busy={busy} onClick={() => act(async () => { await surveys.saveQuestion(q); setQ({ label: '', kind: 'scale', isRequired: false }); }, 'Question added.')}>Add question</button>
      </div>

      <h4 className="lg-crm-screens3__survey-settings-heading-2">Request types</h4>
      <div className="lg-fs-md lg-text-muted">Leave out a sensitive type, or sample one at its own rate. A blank rate uses the council's.</div>
      <table className="lg-table"><thead><tr>{['Type', 'Left out', 'Sample %', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{cfg.types.map((t: any, i: number) => <tr key={t.id}>
          <td className="lg-td">{t.name}</td>
          <td className="lg-td"><input type="checkbox" aria-label={`Leave out ${t.name}`} checked={t.isExcluded} aria-checked={t.isExcluded} onChange={(e) => { const types = [...cfg.types]; types[i] = { ...t, isExcluded: e.target.checked }; setCfg({ ...cfg, types }); }} /></td>
          <td className="lg-td"><input className="lg-input lg-crm-screens3__survey-settings-w-70" aria-label={`Sample for ${t.name}`} value={t.samplePercent ?? ''} onChange={(e) => { const types = [...cfg.types]; types[i] = { ...t, samplePercent: e.target.value }; setCfg({ ...cfg, types }); }} /></td>
          <td className="lg-td"><button className="lg-btn--ghost" aria-busy={busy} onClick={() => act(() => surveys.saveType(t.id, { isExcluded: t.isExcluded, samplePercent: t.samplePercent }), `${t.name} saved.`)}>Save</button></td></tr>)}</tbody></table>

      <h4 className="lg-crm-screens3__survey-settings-heading-2">Team leaders</h4>
      <div className="lg-fs-md lg-text-muted">A low score goes to the leader of the team that handled the request. With no leader, it goes to the team's mailbox.</div>
      <table className="lg-table"><thead><tr>{['Team', 'Leader'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{cfg.teams.map((g: any) => <tr key={g.id}><td className="lg-td">{g.name}</td>
          <td className="lg-td"><select className="lg-input" aria-label={`Leader of ${g.name}`} value={g.leaderUserId || ''} onChange={(e) => act(() => surveys.setLeader(g.id, e.target.value || null), `Leader of ${g.name} saved.`)}>
            <option value="">No leader</option>{staff.map((u: any) => <option key={u.id} value={u.id}>{u.displayName || u.display_name || u.username}</option>)}</select></td></tr>)}</tbody></table>
    </div>
  );
}

export function SurveyPanel({ requestId, canEdit }: { requestId: string; canEdit: boolean }) {
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const { busy, run } = useBusy();
  const load = () => surveys.forRequest(requestId).then(setR).catch((e) => setErr(errOf(e)));
  useEffect(() => { load(); }, [requestId]);
  if (!r) return err ? <Err e={err} /> : null;
  const s = r.survey;
  return (
    <div className="lg-p-3 lg-mt-3 lg-crm-screens3__survey-panel-box">
      <h4 className="lg-crm-screens3__table-heading">Customer survey</h4>
      <Err e={err} />
      {!s ? <div className="lg-fs-md lg-text-muted">A survey is decided when the request is finalised.</div> : <div className="lg-fs-md">
        <div>{STATUS[s.status] || s.status}{s.reason ? `: ${s.reason}` : ''}{s.sentAt ? `. Sent ${fmtDateTime(s.sentAt)}` : ''}{s.respondedAt ? `, answered ${fmtDateTime(s.respondedAt)}` : ''}.</div>
        {s.score != null && <div className="lg-crm-screens3__survey-settings-heading"><b>Score {score(s.score)}</b>{s.isLow ? <span className="lg-crm-screens3__survey-results-tone"> (low)</span> : null}</div>}
        <Answers answers={s.answers} labels={r.labels} />
        {r.followup && <div className="lg-mt-2">Follow up {r.followup.status === 'done' ? `done: ${r.followup.note}` : `open, due ${fmtDateTime(r.followup.dueAt)}`}</div>}
        {s.status === 'pending' && canEdit && <button className="lg-btn--ghost lg-mt-2" aria-busy={busy} onClick={() => run(async () => { try { setR(await surveys.sendNow(requestId)); } catch (e) { setErr(errOf(e)); } })}>Send it now</button>}
      </div>}
    </div>
  );
}

export function CustomerSurveys({ customerId }: { customerId: string }) {
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => { surveys.forCustomer(customerId).then(setRows).catch(() => setRows([])); }, [customerId]);
  if (!rows || !rows.length) return null;
  return (
    <div className="lg-mt-3"><h4 className="lg-crm-screens3__table-heading">Surveys answered</h4>
      <table className="lg-table"><thead><tr>{['Request', 'Type', 'Score', 'Comment', 'When'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{rows.map((x) => <tr key={x.id}><td className="lg-td">{x.reference}</td><td className="lg-td">{x.type}</td><td className="lg-td">{score(x.score)}</td>
          <td className="lg-td">{x.answers?.comments || ''}</td><td className="lg-td">{fmtDateTime(x.respondedAt)}</td></tr>)}</tbody></table></div>
  );
}

/* =============================================================================
 * OUTBOUND WEBHOOKS (CRM-16): subscriptions, the secret shown once, and the
 * delivery log with a redeliver button.
 * ========================================================================== */
export function Webhooks() {
  const [r, setR] = useState<any>(null);
  const [log, setLog] = useState<any[]>([]);
  const [form, setForm] = useState<any>({ name: '', url: 'https://', events: ['request.status_changed'] });
  const [shown, setShown] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, run } = useBusy();
  const load = () => Promise.all([webhooks.list(), webhooks.deliveries()]).then(([a, b]) => { setR(a); setLog(b); setErr(null); }).catch((e) => setErr(errOf(e)));
  useEffect(() => { load(); }, []);
  const act = (fn: () => Promise<any>, done: string) => run(async () => { try { await fn(); setMsg(done); setErr(null); await load(); } catch (e) { setErr(errOf(e)); } });
  if (!r) return err ? <Err e={err} /> : <span className="lg-text-muted">Loading</span>;
  const toggle = (k: string) => setForm({ ...form, events: form.events.includes(k) ? form.events.filter((x: string) => x !== k) : [...form.events, k] });
  return (
    <div>
      <Err e={err} /><Ok m={msg} />
      <p className="lg-fs-md lg-text-muted lg-mt-0">Tell another system the moment something happens. Each event is signed with the subscription's secret (header X-iConcierge-Signature, HMAC SHA-256 of the timestamp and the body), and is tried again with longer waits if the other system does not answer. Events carry record ids and references, never a resident's name or contact details.</p>
      {shown && <div role="status" className="lg-p-3 lg-fs-md lg-mb-3 lg-crm-screens3__webhooks-panel">
        Signing secret for <b>{shown.name}</b>: <code>{shown.secret}</code>. Copy it now. It is not shown again. <button className="lg-btn--ghost" onClick={() => setShown(null)}>I have copied it</button></div>}
      <table className="lg-table"><thead><tr>{['Subscription', 'Address', 'Events', 'Delivered', 'Waiting', 'Given up', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{r.subscriptions.map((s: any) => <tr key={s.id}>
          <td className="lg-td"><b>{s.name}</b>{s.isActive ? '' : <div className="lg-fs-sm lg-text-muted">Switched off</div>}</td><td className="lg-td">{s.url}</td>
          <td className="lg-td">{s.events.join(', ')}</td><td className="lg-td">{s.delivered}</td><td className="lg-td">{s.waiting}</td><td className="lg-td">{s.gaveUp}</td>
          <td className="lg-td"><div className="lg-flex lg-gap-2 lg-wrap">
            <button className="lg-btn--ghost" aria-busy={busy} onClick={() => act(() => webhooks.ping(s.id), `Test event sent to ${s.name}.`)}>Send a test</button>
            <button className="lg-btn--ghost" aria-busy={busy} onClick={() => act(() => webhooks.save({ id: s.id, isActive: !s.isActive }), s.isActive ? `${s.name} switched off.` : `${s.name} switched on.`)}>{s.isActive ? 'Switch off' : 'Switch on'}</button>
            <button className="lg-btn--ghost" aria-busy={busy} onClick={() => act(async () => setShown(await webhooks.save({ id: s.id, replaceSecret: true })), `A new secret was made for ${s.name}.`)}>New secret</button>
            <button className="lg-btn--ghost" aria-busy={busy} onClick={() => act(() => webhooks.remove(s.id), `${s.name} removed.`)}>Remove</button>
          </div></td></tr>)}
          {!r.subscriptions.length && <tr><td className="lg-td lg-text-muted" colSpan={7}>No subscriptions yet.</td></tr>}
        </tbody></table>
      <h4 className="lg-crm-screens3__webhooks-heading">Subscribe a system</h4>
      <div className="lg-flex lg-gap-2 lg-wrap lg-items-center">
        <input className="lg-input" aria-label="Subscription name" placeholder="Name, for example Asset system" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <input className="lg-input lg-crm-screens3__input-i3" aria-label="Address" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
      </div>
      <div className="lg-flex lg-gap-3 lg-wrap lg-fs-md lg-crm-screens3__webhooks-box">{r.events.map((e: any) => <label key={e.key}><input type="checkbox" checked={form.events.includes(e.key)} aria-checked={form.events.includes(e.key)} onChange={() => toggle(e.key)} /> {e.label}</label>)}</div>
      <button className="lg-btn" aria-busy={busy} onClick={() => act(async () => { setShown(await webhooks.save(form)); setForm({ name: '', url: 'https://', events: ['request.status_changed'] }); }, 'Subscription added.')}>Add subscription</button>
      <h4 className="lg-crm-screens3__webhooks-heading-2">Delivery log</h4>
      <table className="lg-table"><thead><tr>{['When', 'Subscription', 'Event', 'Status', 'Tries', 'Last answer', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{log.map((d) => <tr key={d.id}>
          <td className="lg-td">{fmtDateTime(d.createdAt)}</td><td className="lg-td">{d.subscription}</td><td className="lg-td">{d.event}{d.payload?.data?.reference ? ` (${d.payload.data.reference})` : ''}</td>
          <td className="lg-td">{d.status === 'gave_up' ? 'Given up' : d.status === 'failed' ? `Failed, next try ${fmtDateTime(d.nextAttemptAt)}` : d.status === 'delivered' ? 'Delivered' : 'Waiting'}</td>
          <td className="lg-td">{d.attempts}</td><td className="lg-td">{d.lastStatus ?? ''}{d.lastError ? <div className="lg-fs-sm lg-crm-screens3__survey-results-tone">{d.lastError}</div> : null}</td>
          <td className="lg-td">{d.status !== 'delivered' && <button className="lg-btn--ghost" aria-busy={busy} onClick={() => act(() => webhooks.redeliver(d.id), 'Tried again.')}>Try again</button>}</td></tr>)}
          {!log.length && <tr><td className="lg-td lg-text-muted" colSpan={7}>Nothing sent yet.</td></tr>}
        </tbody></table>
    </div>
  );
}

/* =============================================================================
 * EMAIL IN (CRM-09): what came into the shared mailboxes and what became of
 * it, the mailboxes, the protections, and replying from the mailbox.
 * ========================================================================== */
const OUTCOME: Record<string, string> = {
  request_created: 'New request', request_updated: 'Added to a request', complaint_created: 'New complaint', complaint_updated: 'Added to a complaint',
  auto_reply: 'Automatic reply, set aside', loop: 'Mail loop, set aside', error: 'Could not be handled',
};
export function EmailIn({ canAdmin }: { canAdmin: boolean }) {
  const tabs = [
    { key: 'log', label: 'Received', render: () => <EmailInLog /> },
  ];
  return <><IntegrationPointer integration="emailin" name="Email in (the mailboxes read and their protections)" /><ScreenTabs remember="sr-email-in" tabs={tabs} /></>;
}
function EmailInLog() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [outcome, setOutcome] = useState('');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { emailIn.log(outcome).then(setRows).catch((e) => setErr(errOf(e))); }, [outcome]);
  return (
    <div>
      <Err e={err} />
      <label className="lg-fs-md">Show <select className="lg-input" aria-label="Outcome" value={outcome} onChange={(e) => setOutcome(e.target.value)}>
        <option value="">Every email</option>{Object.entries(OUTCOME).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      <table className="lg-table"><thead><tr>{['Received', 'Mailbox', 'From', 'Subject', 'What happened', 'Attachments'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{(rows || []).map((x) => <tr key={x.id}>
          <td className="lg-td">{fmtDateTime(x.receivedAt || x.createdAt)}</td><td className="lg-td">{x.mailbox}</td><td className="lg-td">{x.fromName ? `${x.fromName} ` : ''}{x.fromAddress}</td>
          <td className="lg-td">{x.subject}</td>
          <td className="lg-td">{OUTCOME[x.outcome] || x.outcome}{x.requestReference ? ` (${x.requestReference})` : ''}{x.reason ? <div className="lg-fs-sm lg-text-muted">{x.reason}</div> : null}</td>
          <td className="lg-td">{x.attachmentsKept || 0} kept{x.attachmentsRefused?.length ? <div className="lg-fs-sm lg-crm-screens3__survey-results-tone">{x.attachmentsRefused.map((a: any) => `${a.name}: ${a.why}`).join('; ')}</div> : null}</td></tr>)}
          {rows && !rows.length && <tr><td className="lg-td lg-text-muted" colSpan={6}>No email received yet.</td></tr>}
        </tbody></table>
    </div>
  );
}
export function EmailInSettings() {
  const [cfg, setCfg] = useState<any>(null);
  const [nb, setNb] = useState<any>({ address: '', purpose: 'requests', defaultTypeId: '' });
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, run } = useBusy();
  const load = () => emailIn.config().then(setCfg).catch((e) => setErr(errOf(e)));
  useEffect(() => { load(); }, []);
  const act = (fn: () => Promise<any>, done: string) => run(async () => { try { await fn(); setMsg(done); setErr(null); await load(); } catch (e) { setErr(errOf(e)); } });
  if (!cfg) return err ? <Err e={err} /> : <span className="lg-text-muted">Loading</span>;
  const s = cfg.settings;
  return (
    <div>
      <Err e={err} /><Ok m={msg} />
      <p className="lg-fs-md lg-text-muted lg-mt-0">Shared mailboxes are read through the Microsoft 365 connection in the email settings, every minute. Give the app registration Mail.ReadWrite and Mail.Send, and limit it to these mailboxes with an Exchange application access policy.</p>
      <table className="lg-table"><thead><tr>{['Mailbox', 'Becomes', 'Starts as', 'Last read', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{cfg.mailboxes.map((m: any) => <tr key={m.id}>
          <td className="lg-td">{m.address}{m.isActive ? '' : <div className="lg-fs-sm lg-text-muted">Switched off</div>}</td>
          <td className="lg-td">{m.purpose === 'complaints' ? 'Complaints' : m.purpose === 'invoices' ? 'Supplier invoices (capture queue)' : 'Service requests'}</td><td className="lg-td">{m.defaultType || ''}</td>
          <td className="lg-td">{m.lastPolledAt ? fmtDateTime(m.lastPolledAt) : 'Not yet'}{m.lastError ? <div className="lg-fs-sm lg-crm-screens3__survey-results-tone">{m.lastError}</div> : null}</td>
          <td className="lg-td"><button className="lg-btn--ghost" aria-busy={busy} onClick={() => act(() => emailIn.saveMailbox({ id: m.id, isActive: !m.isActive }), m.isActive ? 'Mailbox switched off.' : 'Mailbox switched on.')}>{m.isActive ? 'Switch off' : 'Switch on'}</button></td></tr>)}
          {!cfg.mailboxes.length && <tr><td className="lg-td lg-text-muted" colSpan={5}>No mailboxes yet.</td></tr>}</tbody></table>
      <div className="lg-flex lg-gap-2 lg-wrap lg-items-center lg-mt-2">
        <input className="lg-input lg-crm-screens3__input-i5" aria-label="Shared mailbox address" placeholder="requests@council.nsw.gov.au" value={nb.address} onChange={(e) => setNb({ ...nb, address: e.target.value })} />
        <select className="lg-input" aria-label="Becomes" value={nb.purpose} onChange={(e) => setNb({ ...nb, purpose: e.target.value })}><option value="requests">Service requests</option><option value="complaints">Complaints</option><option value="invoices">Supplier invoices (capture queue)</option></select>
        {nb.purpose === 'requests' && <select className="lg-input" aria-label="Starts as" value={nb.defaultTypeId} onChange={(e) => setNb({ ...nb, defaultTypeId: e.target.value })}>
          <option value="">Choose the request type a new email starts as</option>{cfg.types.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}
        <button className="lg-btn" aria-busy={busy} onClick={() => act(async () => { await emailIn.saveMailbox(nb); setNb({ address: '', purpose: 'requests', defaultTypeId: '' }); }, 'Mailbox added.')}>Add mailbox</button>
        <button className="lg-btn--ghost" aria-busy={busy} onClick={() => act(() => emailIn.poll(), 'Mailboxes read.')}>Read the mailboxes now</button>
      </div>
      <h4 className="lg-crm-screens3__webhooks-heading-2">Protections</h4>
      <div className="lg-grid lg-gap-3 lg-fs-md lg-crm-screens3__div-i6">
        <label>Largest attachment kept (MB)<input className="lg-input" type="number" min={1} max={15} value={s.maxAttachmentMb} onChange={(e) => setCfg({ ...cfg, settings: { ...s, maxAttachmentMb: e.target.value } })} /></label>
        <label>Emails from one sender in an hour before it is treated as a loop<input className="lg-input" type="number" min={1} max={200} value={s.loopLimitPerHour} onChange={(e) => setCfg({ ...cfg, settings: { ...s, loopLimitPerHour: e.target.value } })} /></label>
        <label>File types never kept<input className="lg-input" value={(s.blockedExtensions || []).join(', ')} onChange={(e) => setCfg({ ...cfg, settings: { ...s, blockedExtensions: e.target.value.split(/[,\s]+/).filter(Boolean) } })} /></label>
      </div>
      <button className="lg-btn lg-mt-2" aria-busy={busy} onClick={() => act(() => emailIn.saveSettings(s), 'Protections saved.')}>Save protections</button>
      <p className="lg-fs-md lg-text-muted">Automatic replies, out of office messages, bounces and mailing lists are always set aside and never become requests.</p>
    </div>
  );
}

/** Reply to the customer from the shared mailbox, with the reference in the subject. */
export function EmailReply({ requestId }: { requestId: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, run } = useBusy();
  if (!open) return <button className="lg-btn--ghost lg-mb-3" onClick={() => setOpen(true)}>Reply by email from the shared mailbox</button>;
  return (
    <div className="lg-p-3 lg-mb-3 lg-crm-screens3__survey-panel-box">
      <Err e={err} /><Ok m={msg} />
      <textarea className="lg-input lg-w-full lg-crm-screens3__email-reply-textarea" aria-label="Reply" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="lg-flex lg-gap-2 lg-mt-2">
        <button className="lg-btn" aria-busy={busy} onClick={() => run(async () => {
          if (!text.trim()) { setErr('Write the reply.'); return; }
          try { const r = await emailIn.reply(requestId, text); setMsg(`Sent from ${r.from} to ${r.to}.`); setErr(null); setText(''); } catch (e) { setErr(errOf(e)); }
        })}>Send</button>
        <button className="lg-btn--ghost" onClick={() => setOpen(false)}>Close</button>
      </div>
    </div>
  );
}

/* =============================================================================
 * COLLECTION NOTICES (CRM-12): what a resident reads where the app or portal
 * collects something about them. Blank uses the default for the council's
 * state, which names that state's privacy law.
 * ========================================================================== */
const NOTICE_LABEL: Record<string, string> = { registration: 'Registering for the app', request: 'Reporting a problem or asking for a service', complaint: 'Making a complaint, compliment or suggestion' };
export function CollectionNotices({ canEdit }: { canEdit: boolean }) {
  const [r, setR] = useState<any>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, run } = useBusy();
  const load = () => privacyNotices.list().then((x) => { setR(x); setDraft(Object.fromEntries(x.notices.map((n: any) => [n.context, n.body || '']))); }).catch((e) => setErr(errOf(e)));
  useEffect(() => { load(); }, []);
  if (!r) return err ? <Err e={err} /> : <span className="lg-text-muted">Loading</span>;
  return (
    <div>
      <Err e={err} /><Ok m={msg} />
      <p className="lg-fs-md lg-text-muted lg-mt-0">Residents read these in the app and portal before they give the council information. Leave one blank to use the default for {r.state || 'your state'}, shown underneath; have the privacy officer read whichever is used.</p>
      {r.notices.map((n: any) => <div key={n.context} className="lg-mb-4">
        <h4 className="lg-crm-screens3__collection-notices-heading">{NOTICE_LABEL[n.context] || n.context}</h4>
        <textarea className="lg-input lg-w-full lg-crm-screens3__email-reply-textarea" aria-label={NOTICE_LABEL[n.context]} readOnly={!canEdit} placeholder="Blank uses the default below" value={draft[n.context] || ''} onChange={(e) => setDraft({ ...draft, [n.context]: e.target.value })} />
        <div className="lg-fs-md lg-text-muted lg-crm-screens3__survey-settings-heading">Default: {n.defaultBody}</div>
        {canEdit && <button className="lg-btn--ghost" aria-busy={busy} onClick={() => run(async () => { try { await privacyNotices.save(n.context, draft[n.context] || ''); setMsg('Notice saved.'); setErr(null); await load(); } catch (e) { setErr(errOf(e)); } })}>Save</button>}
      </div>)}
    </div>
  );
}

/* =============================================================================
 * THE ASSISTANT, STAFF SIDE (CRM-15): conversations residents asked to hand
 * to a person, and a summary of a customer's history and open items.
 * ========================================================================== */
export function AssistantHandoffs({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [note, setNote] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, run } = useBusy();
  const load = () => assistantStaff.handoffs().then(setRows).catch((e) => setErr(errOf(e)));
  useEffect(() => { load(); }, []);
  return (
    <div>
      <Err e={err} /><Ok m={msg} />
      <p className="lg-fs-md lg-text-muted lg-mt-0">Residents who asked the app's assistant for a person. Read the conversation, contact them, and say what was done.</p>
      {(rows || []).map((c) => <div key={c.id} className="lg-p-3 lg-mb-3 lg-crm-screens3__survey-panel-box">
        <div className="lg-fs-base"><b>{c.customerName || 'A resident'}</b> asked at {fmtDateTime(c.requestedAt)}</div>
        <div className="lg-fs-md lg-crm-screens3__webhooks-box">{(c.messages || []).map((m: any, i: number) => <div key={i}><b>{m.role === 'resident' ? 'Resident' : m.role === 'assistant' ? 'Assistant (automated)' : 'Staff'}:</b> {m.text}</div>)}</div>
        {canEdit && <div className="lg-flex lg-gap-2">
          <input className="lg-input lg-flex-1" aria-label="What was done" placeholder="What was done" value={note[c.id] || ''} onChange={(e) => setNote({ ...note, [c.id]: e.target.value })} />
          <button className="lg-btn--ghost" aria-busy={busy} onClick={() => run(async () => {
            if (!(note[c.id] || '').trim()) { setErr('Say what was done.'); return; }
            try { await assistantStaff.handled(c.id, note[c.id]); setMsg('Marked as handled.'); setErr(null); await load(); } catch (e) { setErr(errOf(e)); }
          })}>Mark handled</button></div>}
      </div>)}
      {rows && !rows.length && <div className="lg-text-muted lg-fs-md">Nobody is waiting for a person.</div>}
    </div>
  );
}

export function CustomerSummary({ customerId }: { customerId: string }) {
  const [r, setR] = useState<any>(null);
  useEffect(() => { assistantStaff.summary(customerId).then(setR).catch(() => setR(null)); }, [customerId]);
  if (!r) return null;
  return (
    <div className="lg-p-3 lg-mb-3 lg-crm-screens3__customer-summary-panel">
      <div className="lg-fs-sm lg-text-muted lg-mb-1">Summary, from the records</div>
      <div className="lg-fs-base">{r.summary}</div>
    </div>
  );
}
