import { BreachReasonsAdmin } from './SrRelatedPanels';
import { Check, FormGrid, FormRow, PeoplePicker } from './FormRow';
import { ContentManagerDocuments } from './ContentManagerDocuments';
import { useEffect, useMemo, useState } from 'react';
import { fmtDate, fmtDateTime, StatusChip } from './ui';
import { Drawer } from './Drawer';
import { ScreenTabs } from './ScreenTabs';
import { SuggestedReply } from './CrmScreens2';
import { api, sla, complaints, letters, recordViews } from './api';
import { DateInput } from './DateInput';
import './styles/screens/batch6.css';

/* =============================================================================
 * THE CRM SCREENS (CRM-03, CRM-02, CRM-13, CRM-05)
 *
 *   ServiceLevelsAdmin   business hours, closure days, policies per request
 *                        type and priority, what counts as a response, stop the
 *                        clock, escalation rules, and the service level report
 *   SlaPanel             one request's response and resolution targets, and
 *                        every warning, breach and escalation on it
 *   ComplaintsWorkspace  the Complaints and Feedback register, lodging, the
 *                        report, and the council's settings for it
 *   LetterTemplates      correspondence templates with merge fields, versions
 *   SendLetter           a letter or templated email from a record
 *   WhoViewed            who opened a record
 *   RecordViewsReport    the cross-record report for a privacy officer
 *
 * Every button does something when pressed. A busy button says so through
 * aria-busy and ignores a second press; nothing is silently disabled.
 * ========================================================================== */

const UNIT_LABEL: Record<string, string> = {
  business_hours: 'business hours', business_days: 'business days', calendar_hours: 'calendar hours', calendar_days: 'calendar days',
};
const UNITS = Object.keys(UNIT_LABEL);
const DOW = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const errOf = (e: any) => e?.body?.message || e?.message || String(e);

function useBusy() {
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<any>) => { if (busy) return; setBusy(true); try { return await fn(); } finally { setBusy(false); } };
  return { busy, run };
}

function Card({ title, hint, children, actions }: { title: string; hint?: string; children: any; actions?: any }) {
  return (
    <section className="lg-p-4 lg-mb-4 lg-crm-screens__card-section">
      <div className="lg-flex lg-items-baseline lg-gap-3 lg-mb-2">
        <h3 className="lg-m-0 lg-fs-lg">{title}</h3>
        <div className="lg-ml-auto">{actions}</div>
      </div>
      {hint && <div className="lg-fs-md lg-text-muted lg-mb-3">{hint}</div>}
      {children}
    </section>
  );
}

function Table({ head, rows, empty }: { head: string[]; rows: any[][]; empty?: string }) {
  return (
    <table className="lg-table">
      <thead><tr>{head.map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
      <tbody>
        {rows.length ? rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className="lg-td">{c}</td>)}</tr>)
          : <tr><td className="lg-td lg-text-muted" colSpan={head.length}>{empty || 'Nothing here yet.'}</td></tr>}
      </tbody>
    </table>
  );
}

const Err = ({ e }: { e: string | null }) => (e ? <div className="lg-err" role="alert">{e}</div> : null);
const Ok = ({ m }: { m: string | null }) => (m ? <div role="status" className="lg-fs-md lg-crm-screens__ok-block">{m}</div> : null);

// =============================================================================
//  SERVICE LEVELS
// =============================================================================
export function ServiceLevelsAdmin({ canAdmin }: { canAdmin: boolean }) {
  const [cfg, setCfg] = useState<any>(null);
  const [types, setTypes] = useState<any[]>([]);
  const [groups, setGroups] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, run } = useBusy();
  const load = () => sla.config().then((c) => { setCfg(c); setErr(null); }).catch((e) => setErr(errOf(e)));
  useEffect(() => { load(); api.srTypes(undefined, {}).then(setTypes).catch(() => setTypes([])); api.srActionGroups().then(setGroups).catch(() => setGroups([])); }, []);
  const act = (fn: () => Promise<any>, done: string) => run(async () => {
    try { await fn(); setMsg(done); setErr(null); await load(); } catch (e) { setErr(errOf(e)); setMsg(null); }
  });
  if (!cfg) return <div>{err ? <Err e={err} /> : <span className="lg-text-muted">Loading</span>}</div>;
  const cal = cfg.calendars.find((c: any) => c.isDefault) || cfg.calendars[0];
  return (
    <div>
      <Err e={err} /><Ok m={msg} />
      {!canAdmin && <div className="lg-hint lg-mb-3" >You can read these settings. Changing them needs Service Requests configuration access.</div>}
      <CalendarCard cal={cal} cfg={cfg} canAdmin={canAdmin} busy={busy} act={act} />
      <PoliciesCard cfg={cfg} types={types} canAdmin={canAdmin} busy={busy} act={act} />
      <ResponseCard cfg={cfg} canAdmin={canAdmin} busy={busy} act={act} />
      <RulesCard cfg={cfg} types={types} groups={groups} canAdmin={canAdmin} busy={busy} act={act} />
      {/* Build 33 (item 15): breach reasons, and whether one is needed. */}
      <BreachReasonsAdmin canAdmin={canAdmin} mode={cfg.settings?.breachReasonMode || 'optional'}
        onMode={(m) => act(() => sla.saveSettings({ breachReasonMode: m }), m === 'required' ? 'A breach reason is now required.' : m === 'off' ? 'Breach reasons are no longer asked for.' : 'A breach reason is now asked for but optional.')} />
      <SlaReport />
    </div>
  );
}

function CalendarCard({ cal, cfg, canAdmin, busy, act }: any) {
  const [hours, setHours] = useState<any[]>(() => [1, 2, 3, 4, 5, 6, 7].map((d) => {
    const h = cal?.hours?.find((x: any) => x.isodow === d);
    return { isodow: d, open: !!h, opens: h?.opens || '08:30', closes: h?.closes || '17:00' };
  }));
  const [closure, setClosure] = useState({ date: '', name: '' });
  const set = (i: number, k: string, v: any) => setHours((hs) => hs.map((h, j) => (j === i ? { ...h, [k]: v } : h)));
  return (
    <Card title="Business hours" hint={`Service levels count only the hours the council is open. Public holidays come from the council's state (${cfg.jurisdiction || 'not set'}), the same holidays payroll and meeting notices use. Times are in ${cfg.timezone}.`}
      actions={canAdmin && <button className="lg-btn" aria-busy={busy} onClick={() => act(() => sla.saveCalendar({ id: cal.id, name: cal.name, isDefault: true, hours: hours.filter((h) => h.open).map(({ isodow, opens, closes }) => ({ isodow, opens, closes })) }), 'Business hours saved.')}>Save hours</button>}>
      <Table head={['Day', 'Open', 'Opens', 'Closes']} rows={hours.map((h, i) => [
        DOW[h.isodow],
        <input type="checkbox" aria-label={`Open on ${DOW[h.isodow]}`} checked={h.open} readOnly={!canAdmin} onChange={(e) => canAdmin && set(i, 'open', e.target.checked)} />,
        <input className="lg-input lg-crm-screens__calendar-card-input" aria-label={`${DOW[h.isodow]} opens`} value={h.opens} readOnly={!canAdmin || !h.open} onChange={(e) => set(i, 'opens', e.target.value)} />,
        <input className="lg-input lg-crm-screens__calendar-card-input" aria-label={`${DOW[h.isodow]} closes`} value={h.closes} readOnly={!canAdmin || !h.open} onChange={(e) => set(i, 'closes', e.target.value)} />,
      ])} />
      <h4 className="lg-fs-md lg-crm-screens__calendar-card-heading">Closure days</h4>
      <div className="lg-fs-md lg-text-muted lg-mb-2">Days the council is closed that are not public holidays, such as the Christmas shutdown.</div>
      <Table head={['Date', 'Why', '']} empty="No closure days." rows={(cal.closures || []).map((x: any) => [fmtDate(x.date), x.name,
        canAdmin ? <button className="lg-btn--ghost" aria-busy={busy} onClick={() => act(() => sla.deleteClosure(x.id), 'Closure day removed.')}>Remove</button> : null])} />
      {canAdmin && (
        <div className="lg-flex lg-gap-2 lg-mt-2 lg-wrap">
          <DateInput type="date" className="lg-input" aria-label="Closure date" value={closure.date} onChange={(e) => setClosure({ ...closure, date: e.target.value })} />
          <input className="lg-input" aria-label="Why the council is closed" placeholder="Why, for example Christmas shutdown" value={closure.name} onChange={(e) => setClosure({ ...closure, name: e.target.value })} />
          <button className="lg-btn" aria-busy={busy} onClick={() => act(() => sla.addClosure(cal.id, closure).then(() => setClosure({ date: '', name: '' })), 'Closure day added.')}>Add closure day</button>
        </div>
      )}
    </Card>
  );
}

function PoliciesCard({ cfg, types, canAdmin, busy, act }: any) {
  const blank = { typeId: '', priority: '', responseAmount: '', responseUnit: 'business_hours', resolutionAmount: '', resolutionUnit: 'business_days' };
  const [f, setF] = useState<any>(blank);
  const [pv, setPv] = useState<any>(null);
  const [pvErr, setPvErr] = useState<string | null>(null);
  const target = (a: any, u: any) => (a == null ? 'Not set' : `${a} ${UNIT_LABEL[u] || u}`);
  return (
    <Card title="Service level policies" hint="A response target and a resolution target for a request type at a priority. The most specific policy applies: type and priority, then type, then priority, then the policy for all request types. A type with no policy keeps the minutes set on the type, on the calendar.">
      <Table head={['Request type', 'Priority', 'Respond within', 'Resolve within', '']} empty="No policies yet. Every request type uses the minutes set on the type."
        rows={cfg.policies.map((p: any) => [p.typeName || 'All request types', p.priority || 'Any', target(p.responseAmount, p.responseUnit), target(p.resolutionAmount, p.resolutionUnit),
          canAdmin ? <button className="lg-btn--ghost" aria-busy={busy} onClick={() => act(() => sla.deletePolicy(p.id), 'Policy removed.')}>Remove</button> : null])} />
      {canAdmin && (
        <>
        {/* Build 55: the one form row, so the two targets line up with fixed
            number and unit widths instead of the units stretching the card. */}
        <FormGrid className="lg-mt-3">
          <FormRow label="Request type" htmlFor="slp-type">
            <select id="slp-type" className="lg-input lg-form-wide" value={f.typeId} onChange={(e) => setF({ ...f, typeId: e.target.value })}>
              <option value="">All request types</option>
              {types.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </FormRow>
          <FormRow label="Priority" htmlFor="slp-pri">
            <select id="slp-pri" className="lg-input lg-form-unit" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>
              <option value="">Any priority</option>{PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </FormRow>
          <FormRow label="Respond in" htmlFor="slp-resp">
            <input id="slp-resp" className="lg-input lg-form-num lg-text-right" inputMode="numeric" value={f.responseAmount} onChange={(e) => setF({ ...f, responseAmount: e.target.value })} />
            <select className="lg-input lg-form-unit" aria-label="Response unit" value={f.responseUnit} onChange={(e) => setF({ ...f, responseUnit: e.target.value })}>{UNITS.map((u) => <option key={u} value={u}>{UNIT_LABEL[u]}</option>)}</select>
          </FormRow>
          <FormRow label="Resolve in" htmlFor="slp-res">
            <input id="slp-res" className="lg-input lg-form-num lg-text-right" inputMode="numeric" value={f.resolutionAmount} onChange={(e) => setF({ ...f, resolutionAmount: e.target.value })} />
            <select className="lg-input lg-form-unit" aria-label="Resolution unit" value={f.resolutionUnit} onChange={(e) => setF({ ...f, resolutionUnit: e.target.value })}>{UNITS.map((u) => <option key={u} value={u}>{UNIT_LABEL[u]}</option>)}</select>
          </FormRow>
        </FormGrid>
        <div className="lg-flex lg-gap-2 lg-mt-3 lg-wrap lg-items-center">
          <button className="lg-btn" aria-busy={busy} onClick={() => act(() => sla.savePolicy({
            typeId: f.typeId || null, priority: f.priority || null,
            responseAmount: f.responseAmount === '' ? null : f.responseAmount, responseUnit: f.responseUnit,
            resolutionAmount: f.resolutionAmount === '' ? null : f.resolutionAmount, resolutionUnit: f.resolutionUnit,
          }).then(() => setF(blank)), 'Policy saved.')}>Add policy</button>
          <button className="lg-btn--ghost" onClick={() => {
            if (!f.typeId) { setPvErr('Choose a request type to preview.'); return; }
            sla.preview({ typeId: f.typeId, priority: f.priority || 'normal' }).then((x) => { setPv(x); setPvErr(null); }).catch((e) => setPvErr(errOf(e)));
          }}>Preview for a request lodged now</button>
        </div>
        </>
      )}
      <Err e={pvErr} />
      {pv && <div className="lg-fs-md lg-mt-2">Lodged now: response due <b>{pv.responseDue ? fmtDateTime(pv.responseDue) : 'not set'}</b>, resolution due <b>{pv.resolutionDue ? fmtDateTime(pv.resolutionDue) : 'not set'}</b>{pv.business ? ', on business hours.' : ', on the calendar.'}</div>}
    </Card>
  );
}

function ResponseCard({ cfg, canAdmin, busy, act }: any) {
  const [s, setS] = useState<any>(cfg.settings);
  /* Build 55: the one checkbox and the one form row (FormRow.tsx). */
  const box = (k: string, label: string) => (
    <Check checked={!!s[k]} disabled={!canAdmin} onChange={(v) => setS({ ...s, [k]: v })}>{label}</Check>
  );
  return (
    <Card title="Responses, warnings and stopping the clock"
      hint="The response target is met by the first of these that happens. A status that stops the clock pauses both targets, and moves them on by the business time spent there when the request leaves it."
      actions={canAdmin && <button className="lg-btn" aria-busy={busy} onClick={() => act(() => sla.saveSettings(s), 'Settings saved.')}>Save</button>}>
      {box('responseOnAssignment', 'Assigning the request to an officer')}
      {box('responseOnStatusChange', 'Moving the request to another status')}
      {box('responseOnPublicComment', 'A comment the customer can see')}
      <FormGrid className="lg-mt-3">
        <FormRow label="Warn the officer at" htmlFor="sla-warn">
          <input id="sla-warn" className="lg-input lg-form-num lg-text-right" inputMode="numeric" value={s.warnPercent ?? ''} readOnly={!canAdmin} onChange={(e) => setS({ ...s, warnPercent: Number(e.target.value) || '' })} /><span className="lg-fs-md">% of the time</span>
        </FormRow>
        <FormRow label="Escalate" htmlFor="sla-esc">
          <input id="sla-esc" className="lg-input lg-form-num lg-text-right" inputMode="numeric" value={s.escalateAfterHours ?? ''} readOnly={!canAdmin} onChange={(e) => setS({ ...s, escalateAfterHours: e.target.value })} /><span className="lg-fs-md">hours after a breach</span>
        </FormRow>
        <FormRow>{box('isEnabled', 'Send warnings, breaches and escalations')}</FormRow>
      </FormGrid>
      <h4 className="lg-fs-md lg-crm-screens__response-card-heading">Statuses that stop the clock</h4>
      <Table head={['Status', 'Stops the clock']} rows={cfg.statuses.filter((x: any) => !x.isFinal).map((x: any) => [x.name,
        <input type="checkbox" aria-label={`${x.name} stops the clock`} checked={x.stopsClock} readOnly={!canAdmin}
          onChange={(e) => canAdmin && act(() => sla.stopsClock(x.id, e.target.checked), `${x.name} updated.`)} />])} />
    </Card>
  );
}

function RulesCard({ cfg, types, canAdmin, busy, act }: any) {
  /* Build 48 (Changes v12): a rule is limited to a unit of the Org Structure
     (People & Payroll), and by default a breach is told to the officer's
     manager and the unit's manager, and an escalation goes to the manager
     above, all by the Org Structure. The email boxes add people on top. */
  const blank = { name: '', typeId: '', structureUnitId: '', warnPercent: '', leaderEmails: '', managerEmails: '', escalateAfterHours: '', raisePriority: false, followStructure: true };
  const [f, setF] = useState<any>(blank);
  const [units, setUnits] = useState<any[]>([]);
  const [unitsErr, setUnitsErr] = useState<string | null>(null);
  useEffect(() => { api.srOrgUnits().then((u) => { setUnits(u || []); setUnitsErr(null); }).catch((e: any) => { setUnits([]); setUnitsErr(String(e?.message || e)); }); }, []);
  const appliesTo = (r: any) => [r.typeName, r.structurePath || r.structureUnitName, r.actionGroupName].filter(Boolean).join(' · ') || 'Every request';
  return (
    <Card title="Escalation" hint="Who is told, by the Org Structure in People & Payroll. The officer is warned. At a breach the officer's manager and the manager of the request's unit are told, with any team leader emails added. A further period after that it is escalated to the manager above them, with any manager emails added, and the priority can be raised. The most specific rule applies: request type, then team, then unit of the Org Structure, then the council-wide rule.">
      <Table head={['Rule', 'Applies to', 'Told at a breach', 'Escalated to', 'Escalate after', 'Raises priority', '']} empty="No escalation rules. Breaches go to the officer, their manager and the unit's manager in the Org Structure, and the team's mailbox."
        rows={cfg.rules.map((r: any) => [`${r.name}${r.isActive === false ? ' (switched off)' : ''}`, appliesTo(r),
          [r.followStructure !== false ? "The officer's manager and the unit's manager" : '', (r.leaderEmails || []).join(', ')].filter(Boolean).join('; ') || 'Team mailbox',
          [r.followStructure !== false ? 'The manager above, in the Org Structure' : '', (r.managerEmails || []).join(', ')].filter(Boolean).join('; ') || 'Team leader',
          r.escalateAfterHours == null ? `${cfg.settings.escalateAfterHours} hours` : `${r.escalateAfterHours} hours`, r.raisePriority ? 'Yes' : 'No',
          canAdmin ? <button className="lg-btn--ghost" aria-busy={busy} onClick={() => act(() => sla.deleteRule(r.id), 'Rule removed.')}>Remove</button> : null])} />
      {canAdmin && (
        <div className="lg-flex lg-gap-2 lg-mt-3 lg-wrap lg-items-center">
          {unitsErr && <div className="lg-err" role="alert">{`The Org Structure could not be read, so the unit list is empty. ${unitsErr}`}</div>}
          <input className="lg-input" aria-label="Rule name" placeholder="Rule name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          <select className="lg-input" aria-label="Request type" value={f.typeId} onChange={(e) => setF({ ...f, typeId: e.target.value })}>
            <option value="">Any request type</option>{types.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <select className="lg-input" aria-label="Unit of the Org Structure" value={f.structureUnitId} onChange={(e) => setF({ ...f, structureUnitId: e.target.value })}>
            <option value="">Anywhere in the Org Structure</option>{units.map((u: any) => <option key={u.id} value={u.id}>{u.path || u.name}</option>)}
          </select>
          <label className="lg-fs-md"><input type="checkbox" checked={f.followStructure} onChange={(e) => setF({ ...f, followStructure: e.target.checked })} /> Tell the managers above, by the Org Structure</label>
          <input className="lg-input" aria-label="Team leader emails" placeholder="Also tell at a breach (emails, optional)" value={f.leaderEmails} onChange={(e) => setF({ ...f, leaderEmails: e.target.value })} />
          <input className="lg-input" aria-label="Manager emails" placeholder="Also tell on escalation (emails, optional)" value={f.managerEmails} onChange={(e) => setF({ ...f, managerEmails: e.target.value })} />
          <input className="lg-input lg-crm-screens__rules-card-input" aria-label="Escalate after hours" placeholder="Hours" value={f.escalateAfterHours} onChange={(e) => setF({ ...f, escalateAfterHours: e.target.value })} />
          <label className="lg-fs-md"><input type="checkbox" checked={f.raisePriority} onChange={(e) => setF({ ...f, raisePriority: e.target.checked })} /> Raise priority</label>
          <button className="lg-btn" aria-busy={busy} onClick={() => act(() => sla.saveRule({ ...f, typeId: f.typeId || null, structureUnitId: f.structureUnitId || null, escalateAfterHours: f.escalateAfterHours === '' ? null : f.escalateAfterHours }).then(() => setF(blank)), 'Escalation rule saved.')}>Add rule</button>
        </div>
      )}
    </Card>
  );
}

function SlaReport() {
  const [by, setBy] = useState('type');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => sla.report({ by, from, to }).then((x) => { setR(x); setErr(null); }).catch((e) => setErr(errOf(e)));
  useEffect(() => { load(); }, [by]);
  const pct = (v: any) => (v == null ? 'No targets' : `${v}%`);
  const hrs = (v: any) => (v == null ? '' : `${v} h`);
  const row = (x: any, name: string) => [name, x.requests, x.finalised, pct(x.responseMetPercent), pct(x.resolutionMetPercent), x.resolutionBreached, x.escalations, hrs(x.avgResponseHours), hrs(x.avgResolutionHours)];
  return (
    <Card title="Service level report" hint="Met percentages count requests whose target has been met or missed. Times are in business hours for requests on business hours and calendar hours otherwise.">
      <div className="lg-flex lg-gap-2 lg-wrap lg-mb-3">
        <select className="lg-input" aria-label="Group by" value={by} onChange={(e) => setBy(e.target.value)}>
          <option value="type">By request type</option><option value="team">By team</option><option value="officer">By officer</option>
        </select>
        <DateInput type="date" className="lg-input" aria-label="Received from" value={from} onChange={(e) => setFrom(e.target.value)} />
        <DateInput type="date" className="lg-input" aria-label="Received to" value={to} onChange={(e) => setTo(e.target.value)} />
        <button className="lg-btn" onClick={load}>Run</button>
      </div>
      <Err e={err} />
      {r && <Table head={['', 'Requests', 'Finalised', 'Response met', 'Resolution met', 'Breached', 'Escalated', 'Average response', 'Average resolution']}
        rows={[...r.rows.map((x: any) => row(x, x.name)), row(r.total, 'Total').map((c, i) => (i === 0 ? <b>{c}</b> : <b>{c}</b>))]} />}
      {r?.reasons?.length > 0 && <>
        <h4 className="lg-fs-md lg-crm-screens__response-card-heading">Why targets were missed</h4>
        <Table head={[by === 'team' ? 'Team' : by === 'officer' ? 'Officer' : 'Request type', 'Breach reason', 'Requests']} rows={r.reasons.map((x: any) => [x.name, x.reason, x.requests])} />
      </>}
    </Card>
  );
}

/** One request's service level, for the request screen. */
export function SlaPanel({ id }: { id: string }) {
  const [s, setS] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { sla.forRequest(id).then(setS).catch((e) => setErr(errOf(e))); }, [id]);
  if (err) return <Err e={err} />;
  if (!s) return null;
  const line = (label: string, due: any, done: any, met: boolean) => (
    <div className="lg-fs-md lg-crm-screens__response-card-label">{label}: {due ? <b>{fmtDateTime(due)}</b> : 'no target'}
      {done ? <> , done {fmtDateTime(done)} <StatusChip label={met ? 'Met' : 'Missed'} tone={met ? 'good' : 'bad'} /></> : due && new Date(due) < new Date() && !s.pausedAt ? <> <StatusChip label="Overdue" tone="bad" /></> : null}
    </div>
  );
  const KIND: Record<string, string> = { warning: 'Warning', breach: 'Breached', escalation: 'Escalated' };
  return (
    <div className="lg-p-3 lg-crm-screens__sla-panel-box">
      <div className="lg-fw-700 lg-fs-md lg-mb-1">Service level{s.policy ? `: ${s.policy}` : ''}{s.business ? ` on ${s.calendar || 'business hours'}` : ', on the calendar'}</div>
      {line('Response due', s.responseDue, s.respondedAt, s.responseMet)}
      {line('Resolution due', s.resolutionDue, s.finalisedDate, s.resolutionMet)}
      {s.pausedAt && <div className="lg-fs-md lg-crm-screens__sla-panel-block">The clock is stopped, since {fmtDateTime(s.pausedAt)}.</div>}
      {s.pausedMinutes > 0 && <div className="lg-fs-sm lg-text-muted">Paused for {Math.round(s.pausedMinutes)} minutes in all.</div>}
      {s.events?.length > 0 && <ul className="lg-pl-5 lg-fs-md lg-crm-screens__sla-panel-list">
        {s.events.map((e: any) => <li key={e.id}>{fmtDateTime(e.firedAt)}: {KIND[e.kind]} ({e.target}){e.recipients?.length ? `, told ${e.recipients.join(', ')}` : ''}{e.priorityTo ? `, priority raised to ${e.priorityTo}` : ''}</li>)}
      </ul>}
    </div>
  );
}

// =============================================================================
//  COMPLAINTS AND FEEDBACK
// =============================================================================
const KIND_LABEL: Record<string, string> = { complaint: 'Complaint', compliment: 'Compliment', suggestion: 'Suggestion' };
const stageTone = (r: any): any => (r.closedAt ? 'good' : r.overdue || r.ackOverdue ? 'bad' : r.stage === 'internal_review' || r.stage === 'referred' ? 'warning' : 'progress');

export function ComplaintsWorkspace({ canEdit, canAdmin, canRestricted }: { canEdit: boolean; canAdmin: boolean; canRestricted: boolean }) {
  const [cfg, setCfg] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState('register');
  const loadCfg = () => complaints.config().then(setCfg).catch((e) => setErr(errOf(e)));
  useEffect(() => { loadCfg(); }, []);
  if (!cfg) return err ? <Err e={err} /> : <span className="lg-text-muted">Loading</span>;
  const tabs = [
    { key: 'register', label: 'Register', render: () => <ComplaintRegister cfg={cfg} canEdit={canEdit} canRestricted={canRestricted} /> },
    ...(canEdit ? [{ key: 'lodge', label: 'Lodge', render: () => <LodgeComplaint cfg={cfg} onDone={() => setTab('register')} /> }] : []),
    { key: 'report', label: 'Dashboard and report', render: () => <ComplaintReport /> },
    ...(canAdmin ? [{ key: 'settings', label: 'Settings', render: () => <ComplaintSettings cfg={cfg} onChanged={loadCfg} /> }] : []),
  ];
  return <ScreenTabs remember="complaints" tabs={tabs} value={tab} onChange={setTab} />;
}

function ComplaintRegister({ cfg, canEdit, canRestricted }: any) {
  const [q, setQ] = useState<any>({ scope: 'open' });
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = () => complaints.list(q).then((r) => { setRows(r.rows); setErr(null); }).catch((e) => { setErr(errOf(e)); setRows([]); });
  useEffect(() => { const t = setTimeout(load, 300); return () => clearTimeout(t); }, [q.scope, q.kind, q.stage, q.categoryId, q.q]);
  return (
    <div>
      <div className="lg-flex lg-gap-2 lg-wrap lg-mb-3">
        <select className="lg-input" aria-label="Which" value={q.scope || ''} onChange={(e) => setQ({ ...q, scope: e.target.value })}>
          <option value="open">Open</option><option value="overdue">Overdue</option><option value="mine">Assigned to me</option><option value="">All</option>
        </select>
        <select className="lg-input" aria-label="Kind" value={q.kind || ''} onChange={(e) => setQ({ ...q, kind: e.target.value })}>
          <option value="">Complaints, compliments and suggestions</option>{Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}s</option>)}
        </select>
        <select className="lg-input" aria-label="Stage" value={q.stage || ''} onChange={(e) => setQ({ ...q, stage: e.target.value })}>
          <option value="">Any stage</option>{cfg.stages.map((s: any) => <option key={s.code} value={s.code}>{s.name}</option>)}
        </select>
        <select className="lg-input" aria-label="Category" value={q.categoryId || ''} onChange={(e) => setQ({ ...q, categoryId: e.target.value })}>
          <option value="">Any category</option>{cfg.categories.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <input className="lg-input" aria-label="Search" placeholder="Reference, subject or customer" value={q.q || ''} onChange={(e) => setQ({ ...q, q: e.target.value })} />
      </div>
      <Err e={err} />
      {!canRestricted && <div className="lg-fs-md lg-text-muted lg-mb-2">Complaints about staff conduct and privacy are restricted, and are listed here only for a Complaints Officer, the handling officer and the managers named on them.</div>}
      <Table head={['Reference', 'Kind', 'Subject', 'Customer', 'Category', 'Stage', 'Respond by', '']} empty={rows ? 'Nothing matches.' : 'Loading'}
        rows={(rows || []).map((r) => [<b>{r.reference}</b>, KIND_LABEL[r.kind], <span>{r.isRestricted && <StatusChip label="Restricted" tone="warning" />} {r.subject}</span>, r.customerName || '', r.categoryName || '',
          <StatusChip label={r.stageName} tone={stageTone(r)} />, r.dueAt ? <span className={`${(r.overdue) ? 'lg-crm-screens__span-i1--v1a' : ''}`}>{fmtDate(r.dueAt)}{r.overdue ? ', overdue' : ''}</span> : '',
          <button className="lg-btn--ghost" onClick={() => setOpen(r.id)}>Open</button>])} />
      {open && <ComplaintDrawer id={open} cfg={cfg} canEdit={canEdit} canRestricted={canRestricted} onClose={() => { setOpen(null); load(); }} onOpen={setOpen} />}
    </div>
  );
}

function LodgeComplaint({ cfg, onDone }: any) {
  const [f, setF] = useState<any>({ kind: 'complaint', channel: 'phone' });
  const [staff, setStaff] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<any>(null);
  const { busy, run } = useBusy();
  useEffect(() => { complaints.staff().then(setStaff).catch(() => setStaff([])); }, []);
  const cats = cfg.categories.filter((c: any) => c.isActive && (c.appliesTo || []).includes(f.kind));
  const field = (label: string, el: any) => <label className="lg-block lg-crm-screens__lodge-complaint-label"><div className="lg-label">{label}</div>{el}</label>;
  if (done) return <div><Ok m={`Lodged as ${done.reference}${done.acknowledged ? ' and acknowledged' : ''}.`} /><button className="lg-btn" onClick={onDone}>Back to the register</button></div>;
  return (
    <div className="lg-crm-screens__lodge-complaint-col">
      {field('What it is', <select className="lg-input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value, categoryId: '' })}>{Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>)}
      {field('Category', <select className="lg-input" value={f.categoryId || ''} onChange={(e) => setF({ ...f, categoryId: e.target.value })}><option value="">Choose</option>{cats.map((c: any) => <option key={c.id} value={c.id}>{c.name}{c.isRestricted ? ' (restricted)' : ''}</option>)}</select>)}
      {field('How it came in', <select className="lg-input" value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}>{['phone', 'email', 'counter', 'letter', 'webform'].map((c) => <option key={c} value={c}>{c}</option>)}</select>)}
      {field('Subject', <input className="lg-input" value={f.subject || ''} onChange={(e) => setF({ ...f, subject: e.target.value })} />)}
      {field('What the customer told us', <textarea className="lg-input lg-crm-screens__lodge-complaint-textarea" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} />)}
      {field('What is their expected result?', <textarea className="lg-input lg-crm-screens__lodge-complaint-textarea-2" value={f.expectedResult || ''} onChange={(e) => setF({ ...f, expectedResult: e.target.value })} />)}
      {field('Customer id (from the customer record)', <input className="lg-input" value={f.customerId || ''} onChange={(e) => setF({ ...f, customerId: e.target.value.trim() })} placeholder="Leave empty if anonymous" />)}
      {field('Contact name, email and phone, if there is no customer record', <div className="lg-flex lg-gap-2">
        <input className="lg-input" aria-label="Contact name" value={f.contactName || ''} onChange={(e) => setF({ ...f, contactName: e.target.value })} />
        <input className="lg-input" aria-label="Contact email" value={f.contactEmail || ''} onChange={(e) => setF({ ...f, contactEmail: e.target.value })} />
        <input className="lg-input" aria-label="Contact phone" value={f.contactPhone || ''} onChange={(e) => setF({ ...f, contactPhone: e.target.value })} /></div>)}
      {field('Staff member it is about, if any', <select className="lg-input" value={f.staffUserId || ''} onChange={(e) => setF({ ...f, staffUserId: e.target.value })}><option value="">Nobody in particular</option>{staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>)}
      {field('Handling officer', <select className="lg-input" value={f.officerUserId || ''} onChange={(e) => setF({ ...f, officerUserId: e.target.value })}><option value="">Not yet assigned</option>{staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>)}
      <Err e={err} />
      <button className="lg-btn" aria-busy={busy} onClick={() => run(async () => {
        try { setDone(await complaints.create({ ...f, categoryId: f.categoryId || null, customerId: f.customerId || null })); setErr(null); } catch (e) { setErr(errOf(e)); }
      })}>Lodge</button>
    </div>
  );
}

function ComplaintDrawer({ id, cfg, canEdit, canRestricted, onClose, onOpen }: any) {
  const [c, setC] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [staff, setStaff] = useState<any[]>([]);
  const [note, setNote] = useState({ body: '', isInternal: true });
  const [oc, setOc] = useState<any>({});
  const [action, setAction] = useState<any>({ description: '', ownerName: '', dueDate: '' });
  const [refer, setRefer] = useState<any>({ bodyId: '', note: '' });
  const [grant, setGrant] = useState('');
  const { busy, run } = useBusy();
  const load = () => complaints.get(id).then((x) => { setC(x); setOc({ outcome: x.outcome || '', findings: x.findings || '', remedy: x.remedy || '', rootCause: x.rootCause || '' }); setErr(null); }).catch((e) => setErr(errOf(e)));
  useEffect(() => { load(); complaints.staff().then(setStaff).catch(() => setStaff([])); }, [id]);
  const act = (fn: () => Promise<any>, done: string) => run(async () => { try { await fn(); setMsg(done); setErr(null); await load(); } catch (e) { setErr(errOf(e)); setMsg(null); } });
  if (!c) return <Drawer title="Complaint" onClose={onClose}>{err ? <Err e={err} /> : <span className="lg-text-muted">Loading</span>}</Drawer>;
  const stages = cfg.stages.filter((s: any) => s.isActive && !['internal_review', 'referred'].includes(s.code) && s.code !== c.stage);
  const sec = (t: string) => <h4 className="lg-fs-base lg-crm-screens__calendar-card-heading">{t}</h4>;
  return (
    <Drawer title={`${c.reference}: ${c.subject}`} subtitle={`${KIND_LABEL[c.kind]}${c.isReview ? ', internal review' : ''}${c.isRestricted ? ', restricted' : ''}`} onClose={onClose} width={720}>
      <Err e={err} /><Ok m={msg} />
      <div className="lg-flex lg-gap-2 lg-wrap lg-items-center">
        <StatusChip label={c.stageName} tone={stageTone(c)} />
        {c.categoryName && <span className="lg-fs-md">{c.categoryName}</span>}
        <span className="lg-fs-md lg-text-muted">Received {fmtDateTime(c.receivedAt)} by {c.channel}</span>
      </div>
      <div className="lg-fs-md lg-mt-2">
        Acknowledge by {c.ackDueAt ? fmtDateTime(c.ackDueAt) : 'not set'}{c.acknowledgedAt ? `, acknowledged ${fmtDateTime(c.acknowledgedAt)}` : c.ackOverdue ? ', overdue' : ''}.
        {' '}Respond by {c.dueAt ? fmtDateTime(c.dueAt) : 'no deadline'}{c.overdue ? ', overdue' : ''}.
      </div>
      {c.description && <p className="lg-pre-wrap lg-fs-base">{c.description}</p>}
      {c.expectedResult && <div className="lg-fs-base lg-crm-screens__complaint-drawer-block"><b>Expected result: </b><span className="lg-pre-wrap">{c.expectedResult}</span></div>}
      <div className="lg-fs-md">
        {c.customerName && <div>Customer: <b>{c.customerName}</b></div>}
        {!c.customerName && c.contactName && <div>Contact: {c.contactName} {c.contactEmail} {c.contactPhone}</div>}
        {c.propertyAddress && <div>Property: {c.propertyAddress}</div>}
        {c.serviceRequestReference && <div>Service request: {c.serviceRequestReference}</div>}
        {c.staffName && <div>About: {c.staffName}</div>}
        {c.parentReference && <div>Review of: <button className="lg-btn--ghost" onClick={() => onOpen(c.parentId)}>{c.parentReference}</button></div>}
        {c.referredBodyName && <div>Referred to {c.referredBodyName} on {fmtDate(c.referredAt)}{c.referralNote ? `: ${c.referralNote}` : ''}</div>}
      </div>
      {canEdit && <>
        {sec('Handling')}
        <div className="lg-flex lg-gap-2 lg-wrap">
          <select className="lg-input" aria-label="Handling officer" value={c.officerUserId || ''} onChange={(e) => act(() => complaints.update(id, { officerUserId: e.target.value || null }), 'Handling officer updated.')}>
            <option value="">No handling officer</option>{staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
          {!c.acknowledgedAt && <button className="lg-btn" aria-busy={busy} onClick={() => act(() => complaints.acknowledge(id), 'Acknowledged, and the customer told.')}>Acknowledge</button>}
          {stages.map((s: any) => <button key={s.code} className="lg-btn--ghost" aria-busy={busy} onClick={() => act(() => complaints.stage(id, { stage: s.code }), `Moved to ${s.name}.`)}>Move to {s.name}</button>)}
        </div>
        {sec('Outcome')}
        <div className="lg-grid lg-gap-2">
          <select className="lg-input" aria-label="Outcome" value={oc.outcome} onChange={(e) => setOc({ ...oc, outcome: e.target.value })}><option value="">Choose the outcome</option>{cfg.outcomes.map((o: any) => <option key={o.code} value={o.code}>{o.name}</option>)}</select>
          <textarea className="lg-input lg-crm-screens__complaint-drawer-textarea" aria-label="Findings" placeholder="Findings: what was looked at and what was found" value={oc.findings} onChange={(e) => setOc({ ...oc, findings: e.target.value })} />
          <textarea className="lg-input lg-crm-screens__complaint-drawer-textarea-2" aria-label="Remedy offered" placeholder="Remedy offered" value={oc.remedy} onChange={(e) => setOc({ ...oc, remedy: e.target.value })} />
          <input className="lg-input" aria-label="Root cause" placeholder="Root cause" value={oc.rootCause} onChange={(e) => setOc({ ...oc, rootCause: e.target.value })} />
          <div className="lg-flex lg-gap-2 lg-wrap">
            <button className="lg-btn" aria-busy={busy} onClick={() => act(() => complaints.outcome(id, oc), 'Outcome recorded.')}>Record the outcome</button>
            {c.outcome && <button className="lg-btn--ghost" aria-busy={busy} onClick={() => act(() => complaints.sendOutcome(id), 'Outcome sent to the customer.')}>{c.outcomeSentAt ? 'Send the outcome again' : 'Send the outcome to the customer'}</button>}
            {c.kind === 'complaint' && !c.isReview && c.outcome && <button className="lg-btn--ghost" aria-busy={busy} onClick={() => run(async () => { try { const r = await complaints.review(id, { reason: 'Review requested' }); setMsg(`Internal review ${r.reference} opened.`); setErr(null); await load(); } catch (e) { setErr(errOf(e)); } })}>Start an internal review</button>}
          </div>
          {c.outcomeSentAt && <div className="lg-fs-md lg-text-muted">Sent to the customer {fmtDateTime(c.outcomeSentAt)}.</div>}
        </div>
        {sec('Refer to an external body')}
        <div className="lg-flex lg-gap-2 lg-wrap">
          <select className="lg-input" aria-label="External body" value={refer.bodyId} onChange={(e) => setRefer({ ...refer, bodyId: e.target.value })}><option value="">Choose the body</option>{cfg.bodies.filter((b: any) => b.isActive).map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
          <input className="lg-input" aria-label="Referral note" placeholder="Note" value={refer.note} onChange={(e) => setRefer({ ...refer, note: e.target.value })} />
          <button className="lg-btn--ghost" aria-busy={busy} onClick={() => act(() => complaints.refer(id, refer), 'Referral recorded.')}>Record the referral</button>
        </div>
      </>}
      {sec('Notes')}
      <ul className="lg-pl-5 lg-fs-md">
        {c.notes.map((n: any) => <li key={n.id} className="lg-crm-screens__response-card-label"><b>{n.authorKind === 'customer' ? 'Customer' : n.authorName || 'Council'}</b> {fmtDateTime(n.createdAt)} {n.isInternal ? <StatusChip label="Internal" tone="neutral" /> : <StatusChip label="Shared with the customer" tone="progress" />}<div className="lg-pre-wrap">{n.body}</div></li>)}
        {!c.notes.length && <li className="lg-text-muted">No notes yet.</li>}
      </ul>
      {canEdit && <SuggestedReply entity="complaint" id={id} onUse={(t) => setNote({ body: t, isInternal: false })} />}
      {canEdit && <div className="lg-flex lg-gap-2 lg-wrap">
        <textarea className="lg-input lg-flex-1 lg-crm-screens__complaint-drawer-textarea-2" aria-label="Note" value={note.body} onChange={(e) => setNote({ ...note, body: e.target.value })} />
        <label className="lg-fs-md"><input type="checkbox" checked={!note.isInternal} onChange={(e) => setNote({ ...note, isInternal: !e.target.checked })} /> Share with the customer</label>
        <button className="lg-btn" aria-busy={busy} onClick={() => act(() => complaints.note(id, note).then(() => setNote({ body: '', isInternal: true })), 'Note added.')}>Add note</button>
      </div>}
      {sec('Improvement actions')}
      <Table head={['Action', 'Owner', 'Due', 'Done']} empty="No improvement actions."
        rows={c.actions.map((a: any) => [a.description, a.ownerName || '', a.dueDate ? fmtDate(a.dueDate) : '',
          canEdit ? <input type="checkbox" aria-label="Done" checked={!!a.doneAt} onChange={(e) => act(() => complaints.action(id, { actionId: a.id, description: a.description, ownerName: a.ownerName, ownerUserId: a.ownerUserId, dueDate: a.dueDate, done: e.target.checked }), 'Action updated.')} /> : (a.doneAt ? 'Yes' : 'No')])} />
      {canEdit && <div className="lg-flex lg-gap-2 lg-wrap lg-mt-2">
        <input className="lg-input lg-flex-1" aria-label="Improvement action" placeholder="What will change" value={action.description} onChange={(e) => setAction({ ...action, description: e.target.value })} />
        <input className="lg-input" aria-label="Owner" placeholder="Owner" value={action.ownerName} onChange={(e) => setAction({ ...action, ownerName: e.target.value })} />
        <DateInput type="date" className="lg-input" aria-label="Due date" value={action.dueDate} onChange={(e) => setAction({ ...action, dueDate: e.target.value })} />
        <button className="lg-btn--ghost" aria-busy={busy} onClick={() => act(() => complaints.action(id, action).then(() => setAction({ description: '', ownerName: '', dueDate: '' })), 'Action added.')}>Add action</button>
      </div>}
      {c.reviews?.length > 0 && <>{sec('Internal reviews')}<Table head={['Reference', 'Stage', 'Outcome', 'Due']} rows={c.reviews.map((r: any) => [<button className="lg-btn--ghost" onClick={() => onOpen(r.id)}>{r.reference}</button>, r.stage, r.outcome || '', fmtDate(r.dueAt)])} /></>}
      {c.isRestricted && <>
        {sec('Who may see this restricted complaint')}
        <div className="lg-fs-md">Complaints Officers, the handling officer, and: {c.access.length ? c.access.map((a: any) => a.name).join(', ') : 'nobody else yet'}.</div>
        {canRestricted && <div className="lg-flex lg-gap-2 lg-mt-2">
          <select className="lg-input" aria-label="Manager to name" value={grant} onChange={(e) => setGrant(e.target.value)}><option value="">Choose a manager</option>{staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
          <button className="lg-btn--ghost" aria-busy={busy} onClick={() => act(() => complaints.access(id, grant, true), 'Manager named.')}>Name this manager</button>
          {c.access.map((a: any) => <button key={a.userId} className="lg-btn--ghost" aria-busy={busy} onClick={() => act(() => complaints.access(id, a.userId, false), 'Manager removed.')}>Remove {a.name}</button>)}
        </div>}
      </>}
      {canEdit && <>{sec('Correspondence')}<SendLetter entity="complaint" recordId={id} onSent={load} /></>}
      <ContentManagerDocuments kind="complaint" id={id} />
      {sec('Communications')}
      <Table head={['When', 'Kind', 'Subject', 'Detail']} empty="Nothing sent yet." rows={c.communications.map((m: any) => [fmtDateTime(m.occurredAt), m.kind, m.subject || '', m.body || ''])} />
      {sec('History')}
      <ul className="lg-pl-5 lg-fs-md">{c.history.map((h: any, i: number) => <li key={i}>{fmtDateTime(h.changedAt)}: {h.toStage}{h.note ? `, ${h.note}` : ''}{h.changedBy ? ` (${h.changedBy})` : ''}</li>)}</ul>
      {c.events?.length > 0 && <div className="lg-fs-md lg-crm-screens__complaint-drawer-block-2">{c.events.map((e: any, i: number) => <div key={i}>{e.kind === 'ack_breach' ? 'Not acknowledged in time' : 'Past its resolution timeframe'}, recorded {fmtDateTime(e.firedAt)}</div>)}</div>}
      <WhoViewed entity="complaint" recordId={id} />
    </Drawer>
  );
}

function ComplaintReport() {
  const [r, setR] = useState<any>(null);
  const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const load = () => complaints.report({ from, to }).then((x) => { setR(x); setErr(null); }).catch((e) => setErr(errOf(e)));
  useEffect(() => { load(); }, []);
  const tile = (label: string, v: any, bad = false) => <div className="lg-crm-screens__complaint-report-box lg-crm-screens__div-i2"><div className="lg-fs-sm lg-text-muted">{label}</div><div className={`lg-fs-2xl lg-fw-700 ${(bad && v) ? 'lg-crm-screens__div-i3--v1a' : ''}`}>{v ?? 0}</div></div>;
  const grp = (rows: any[], label = 'name') => rows.map((x) => [x[label] || x.label, x.count, x.complaints, x.compliments, x.suggestions, x.onTime, x.late]);
  return (
    <div>
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-wrap">
        <DateInput type="date" className="lg-input" aria-label="Received from" value={from} onChange={(e) => setFrom(e.target.value)} />
        <DateInput type="date" className="lg-input" aria-label="Received to" value={to} onChange={(e) => setTo(e.target.value)} />
        <button className="lg-btn" onClick={load}>Run</button>
      </div>
      <Err e={err} />
      {r && <>
        <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
          {tile('Complaints', r.totals.complaints)}{tile('Compliments', r.totals.compliments)}{tile('Suggestions', r.totals.suggestions)}
          {tile('Open', r.totals.open)}{tile('Overdue', r.totals.overdue, true)}
          {tile('Acknowledged on time', r.totals.ackOnTimePercent == null ? 'None due' : `${r.totals.ackOnTimePercent}%`)}
          {tile('Resolved on time', r.totals.resolvedOnTimePercent == null ? 'None due' : `${r.totals.resolvedOnTimePercent}%`)}
          {tile('Internal reviews', r.totals.internalReviews)}{tile('External referrals', r.totals.externalReferrals)}
          {tile('Improvement actions open', r.actions.total - r.actions.done)}{tile('Actions overdue', r.actions.overdue, true)}
        </div>
        <Card title="By category"><Table head={['Category', 'All', 'Complaints', 'Compliments', 'Suggestions', 'On time', 'Late']} rows={grp(r.byCategory)} /></Card>
        <Card title="By service area"><Table head={['Service area', 'All', 'Complaints', 'Compliments', 'Suggestions', 'On time', 'Late']} rows={grp(r.byServiceArea)} /></Card>
        <Card title="Outcomes"><Table head={['Outcome', 'Count']} rows={r.byOutcome.map((x: any) => [x.name, x.count])} empty="No outcomes yet." /></Card>
        <Card title="External referrals"><Table head={['Body', 'Count']} rows={r.byReferral.map((x: any) => [x.name, x.count])} empty="None referred." /></Card>
      </>}
    </div>
  );
}

function ComplaintSettings({ cfg, onChanged }: any) {
  const [s, setS] = useState<any>(cfg.settings);
  const [cat, setCat] = useState<any>({ name: '', appliesTo: ['complaint'], isRestricted: false });
  const [body, setBody] = useState<any>({ name: '', jurisdiction: '', website: '' });
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, run } = useBusy();
  const act = (fn: () => Promise<any>, done: string) => run(async () => { try { await fn(); setMsg(done); setErr(null); onChanged(); } catch (e) { setErr(errOf(e)); setMsg(null); } });
  /* Build 55 (styling fixes): one FormRow per timeframe, so the three number
     boxes start in the same place; the number box is 80px and the unit 180px
     rather than the full width of the card. */
  const tf = (label: string, a: string, u: string) => (
    <FormRow label={label} htmlFor={`cs-${a}`}>
      <input id={`cs-${a}`} className="lg-input lg-form-num lg-text-right" inputMode="numeric" value={s[a] ?? ''} onChange={(e) => setS({ ...s, [a]: e.target.value })} />
      <select className="lg-input lg-form-unit" aria-label={`${label}, unit`} value={s[u]} onChange={(e) => setS({ ...s, [u]: e.target.value })}>{UNITS.map((x) => <option key={x} value={x}>{UNIT_LABEL[x]}</option>)}</select>
    </FormRow>
  );
  return (
    <div>
      <Err e={err} /><Ok m={msg} />
      <Card title="Timeframes" hint="On the business hours calendar set under Service Levels, so weekends, public holidays and closure days are not counted." actions={<button className="lg-btn" aria-busy={busy} onClick={() => act(() => complaints.saveSettings(s), 'Timeframes saved.')}>Save</button>}>
        <FormGrid>
          {tf('Acknowledge within', 'ackAmount', 'ackUnit')}{tf('Resolve within', 'resolveAmount', 'resolveUnit')}{tf('Internal review within', 'reviewAmount', 'reviewUnit')}
          <FormRow><Check checked={!!s.autoAcknowledge} onChange={(v) => setS({ ...s, autoAcknowledge: v })}>Acknowledge automatically when lodged</Check></FormRow>
          <FormRow label="Tell these people when a timeframe is missed" htmlFor="cs-breach">
            <PeoplePicker id="cs-breach" label="Tell these people when a timeframe is missed" value={Array.isArray(s.breachEmails) ? s.breachEmails : String(s.breachEmails || '').split(/[,;\s]+/).filter(Boolean)} onChange={(v) => setS({ ...s, breachEmails: v })} />
          </FormRow>
        </FormGrid>
      </Card>
      <Card title="Stages" hint="The names staff and customers see. Internal review and Referred to external body can be switched off.">
        <Table head={['Stage', 'Staff see', 'Customers see', 'In use']} rows={cfg.stages.map((x: any) => [x.code, x.name, x.publicName,
          x.isOptional ? <input type="checkbox" aria-label={`${x.name} in use`} checked={x.isActive} onChange={(e) => act(() => complaints.saveStage(x.code, { isActive: e.target.checked }), 'Stage updated.')} /> : 'Always'])} />
      </Card>
      <Card title="Categories" hint="A restricted category makes every complaint in it visible only to Complaints Officers, the handling officer and named managers.">
        <Table head={['Category', 'Used for', 'Restricted', 'Offered in the app']} rows={cfg.categories.map((x: any) => [x.name, (x.appliesTo || []).join(', '), x.isRestricted ? 'Yes' : 'No', x.isPublic ? 'Yes' : 'No'])} />
        <div className="lg-flex lg-gap-2 lg-mt-2 lg-wrap lg-items-center">
          <input className="lg-input" aria-label="Category name" placeholder="New category" value={cat.name} onChange={(e) => setCat({ ...cat, name: e.target.value })} />
          {Object.keys(KIND_LABEL).map((k) => <label key={k} className="lg-fs-md"><input type="checkbox" checked={cat.appliesTo.includes(k)} onChange={(e) => setCat({ ...cat, appliesTo: e.target.checked ? [...cat.appliesTo, k] : cat.appliesTo.filter((x: string) => x !== k) })} /> {KIND_LABEL[k]}s</label>)}
          <label className="lg-fs-md"><input type="checkbox" checked={cat.isRestricted} onChange={(e) => setCat({ ...cat, isRestricted: e.target.checked })} /> Restricted</label>
          <button className="lg-btn" aria-busy={busy} onClick={() => act(() => complaints.saveCategory(cat).then(() => setCat({ name: '', appliesTo: ['complaint'], isRestricted: false })), 'Category added.')}>Add category</button>
        </div>
      </Card>
      <Card title="External bodies" hint="Where a complaint can be referred, for example the Ombudsman or the privacy regulator.">
        <Table head={['Body', 'State', 'Website']} rows={cfg.bodies.map((b: any) => [b.name, b.jurisdiction || '', b.website || ''])} />
        <div className="lg-flex lg-gap-2 lg-mt-2 lg-wrap">
          <input className="lg-input" aria-label="Body name" placeholder="Name" value={body.name} onChange={(e) => setBody({ ...body, name: e.target.value })} />
          <input className="lg-input lg-crm-screens__rules-card-input" aria-label="State" placeholder="State" value={body.jurisdiction} onChange={(e) => setBody({ ...body, jurisdiction: e.target.value })} />
          <input className="lg-input" aria-label="Website" placeholder="Website" value={body.website} onChange={(e) => setBody({ ...body, website: e.target.value })} />
          <button className="lg-btn" aria-busy={busy} onClick={() => act(() => complaints.saveBody(body).then(() => setBody({ name: '', jurisdiction: '', website: '' })), 'External body added.')}>Add body</button>
        </div>
      </Card>
    </div>
  );
}

// =============================================================================
//  CORRESPONDENCE
// =============================================================================
const ENTITY_LABEL: Record<string, string> = { service_request: 'Service requests', complaint: 'Complaints and feedback', customer: 'Customers', venue_booking: 'Venue bookings' };

export function LetterTemplates({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any>(null);
  const [fields, setFields] = useState<any>(null);
  const [versions, setVersions] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, run } = useBusy();
  const load = () => letters.templates().then((r) => { setRows(r); setErr(null); }).catch((e) => setErr(errOf(e)));
  useEffect(() => { load(); }, []);
  useEffect(() => { if (edit?.entity) letters.fields(edit.entity).then(setFields).catch(() => setFields(null)); if (edit?.id) letters.versions(edit.id).then(setVersions).catch(() => setVersions([])); else setVersions([]); }, [edit?.entity, edit?.id]);
  return (
    <div>
      <Err e={err} /><Ok m={msg} />
      <div className="lg-fs-md lg-text-muted lg-mb-3">Templates for letters and emails sent from a service request, a complaint or a customer. Merge fields are written like {'{{customer.salutation}}'}. Every saved change is kept as a new version.</div>
      {canEdit && <button className="lg-btn lg-mb-3" onClick={() => setEdit({ name: '', entity: 'complaint', subject: '', bodyHtml: '<p></p>' })}>New template</button>}
      <Table head={['Template', 'For', 'Subject', 'Version', '']} rows={rows.map((t) => [t.name, ENTITY_LABEL[t.entity], t.subject, t.version, <button className="lg-btn--ghost" onClick={() => setEdit({ ...t })}>{canEdit ? 'Edit' : 'View'}</button>])} />
      {edit && <Drawer title={edit.id ? edit.name : 'New template'} onClose={() => setEdit(null)} width={760}>
        <label className="lg-block lg-crm-screens__lodge-complaint-label"><div className="lg-label">Name</div><input className="lg-input" value={edit.name} readOnly={!canEdit} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
        <label className="lg-block lg-crm-screens__lodge-complaint-label"><div className="lg-label">For</div><select className="lg-input" value={edit.entity} onChange={(e) => canEdit && setEdit({ ...edit, entity: e.target.value })}>{Object.entries(ENTITY_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="lg-block lg-crm-screens__lodge-complaint-label"><div className="lg-label">Subject</div><input className="lg-input" value={edit.subject} readOnly={!canEdit} onChange={(e) => setEdit({ ...edit, subject: e.target.value })} /></label>
        <label className="lg-block lg-crm-screens__lodge-complaint-label"><div className="lg-label">Body (HTML, with merge fields)</div><textarea className="lg-input lg-fs-md lg-crm-screens__letter-templates-textarea" value={edit.bodyHtml} readOnly={!canEdit} onChange={(e) => setEdit({ ...edit, bodyHtml: e.target.value })} /></label>
        <label className="lg-fs-md"><input type="checkbox" checked={!!edit.isLocked} onChange={(e) => canEdit && setEdit({ ...edit, isLocked: e.target.checked })} /> Locked: an officer cannot change the wording before sending</label>
        {fields && <div className="lg-fs-sm lg-text-muted lg-mt-2">Fields: {[...fields.common, ...fields.specific].map((f: any) => <code key={f.key} className="lg-mr-2" title={f.label}>{`{{${f.key}}}`}</code>)}</div>}
        <Err e={err} />
        {canEdit && <button className="lg-btn lg-mt-3" aria-busy={busy} onClick={() => run(async () => { try { const r = await letters.save(edit); setMsg(`Saved as version ${r.version}.`); setErr(null); setEdit(null); load(); } catch (e) { setErr(errOf(e)); } })}>Save template</button>}
        {versions.length > 0 && <><h4 className="lg-fs-md">Versions</h4><Table head={['Version', 'Saved', 'By']} rows={versions.map((v) => [v.version, fmtDateTime(v.createdAt), v.createdBy || ''])} /></>}
      </Drawer>}
    </div>
  );
}

/** Send a letter or templated email from a record. */
export function SendLetter({ entity, recordId, onSent }: { entity: 'service_request' | 'complaint' | 'customer' | 'venue_booking'; recordId: string; onSent?: () => void }) {
  const [list, setList] = useState<any[]>([]);
  const [tid, setTid] = useState('');
  const [pv, setPv] = useState<any>(null);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [to, setTo] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [sent, setSent] = useState<any[]>([]);
  const { busy, run } = useBusy();
  const loadSent = () => letters.sent(entity, recordId).then(setSent).catch(() => setSent([]));
  useEffect(() => { letters.templates(entity).then((r) => setList(r.filter((t: any) => t.isActive))).catch(() => setList([])); loadSent(); }, [entity, recordId]);
  const preview = (id: string) => { setTid(id); setPv(null); if (!id) return; letters.preview({ entity, recordId, templateId: id }).then((x) => { setPv(x); setSubject(x.subject); setBody(x.bodyHtml); setTo(x.to || ''); setErr(null); }).catch((e) => setErr(errOf(e))); };
  const send = (channel: 'email' | 'pdf' | 'signature') => run(async () => {
    try {
      const edited = pv && (subject !== pv.subject || body !== pv.bodyHtml);
      const r = await letters.send({ entity, recordId, templateId: tid, channel, to: channel === 'email' ? to : undefined, ...(edited ? { subject, bodyHtml: body } : {}) });
      setMsg(channel === 'signature' ? `Sent for signature as ${r.reference}. The signed copy is filed on this record when everyone has signed.` : channel === 'email' ? `Emailed to ${r.to}. A PDF copy is on the record.` : 'PDF letter produced and saved on the record.'); setErr(null); setPv(null); setTid(''); loadSent(); onSent?.();
    } catch (e) { setErr(errOf(e)); setMsg(null); }
  });
  const srcDoc = useMemo(() => `<!doctype html><meta charset="utf-8"><style>body{font:14px Arial,sans-serif;margin:16px}</style><body>${body}</body>`, [body]);
  return (
    <div>
      <Ok m={msg} />
      <select className="lg-input" aria-label="Template" value={tid} onChange={(e) => preview(e.target.value)}>
        <option value="">Send a letter or email from a template</option>{list.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
      <Err e={err} />
      {pv && <div className="lg-mt-2">
        {pv.missing.length > 0 && <div className="lg-err" role="alert">Missing: {pv.missing.map((m: any) => m.label).join(', ')}. {pv.isLocked ? 'This template is locked, so fill these in on the record first.' : 'Fill them in below or take them out before sending.'}</div>}
        <label className="lg-block lg-crm-screens__lodge-complaint-label"><div className="lg-label">Subject</div><input className="lg-input" value={subject} readOnly={pv.isLocked} onChange={(e) => setSubject(e.target.value)} /></label>
        <iframe title="Letter preview" sandbox="" srcDoc={srcDoc} className="lg-w-full lg-crm-screens__send-letter-frame" />
        {!pv.isLocked && <label className="lg-block lg-crm-screens__lodge-complaint-label"><div className="lg-label">Wording (HTML)</div><textarea className="lg-input lg-fs-sm lg-crm-screens__send-letter-textarea" value={body} onChange={(e) => setBody(e.target.value)} /></label>}
        <div className="lg-flex lg-gap-2 lg-items-center lg-wrap">
          <input className="lg-input lg-crm-screens__send-letter-input" aria-label="Email to" value={to} placeholder="Email address" onChange={(e) => setTo(e.target.value)} />
          <button className="lg-btn" aria-busy={busy} onClick={() => send('email')}>Send by email</button>
          <button className="lg-btn--ghost" aria-busy={busy} onClick={() => send('pdf')}>Produce a PDF letter</button>
          {entity !== 'customer' && <button className="lg-btn--ghost" aria-busy={busy} onClick={() => send('signature')} title="The resident on the record signs first, then you. Signing is set up under Correspondence Templates.">Send for signature</button>}
        </div>
      </div>}
      {sent.length > 0 && <div className="lg-mt-2"><Table head={['Sent', 'Template', 'How', 'To', 'By']} rows={sent.map((s) => [fmtDateTime(s.sentAt), `${s.templateName || ''} v${s.templateVersion}${s.wasEdited ? ', edited' : ''}`, s.channel === 'email' ? 'Email' : s.channel === 'signature' ? 'For signature' : 'PDF letter', s.to || '', s.sentBy || ''])} /></div>}
    </div>
  );
}

// =============================================================================
//  WHO VIEWED
// =============================================================================
export function WhoViewed({ entity, recordId }: { entity: string; recordId: string }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [show, setShow] = useState(false);
  useEffect(() => { if (show) recordViews.forRecord(entity, recordId).then(setRows).catch((e) => setErr(errOf(e))); }, [show, entity, recordId]);
  return (
    <div className="lg-mt-4">
      <button className="lg-btn--ghost" aria-expanded={show} onClick={() => setShow(!show)}>{show ? 'Hide who viewed this record' : 'Who viewed this record'}</button>
      {show && (err ? <Err e={/403|permission/i.test(err) ? 'Seeing who viewed a record needs the Audit Trail permission.' : err} />
        : <Table head={['When', 'Who', 'From']} empty={rows ? 'Nobody has opened it since view logging began.' : 'Loading'} rows={(rows || []).map((r) => [fmtDateTime(r.viewedAt), r.userName, r.via === 'screen' ? (r.screen || 'A screen') : 'The API'])} />)}
    </div>
  );
}

export function RecordViewsReport({ canEdit }: { canEdit: boolean }) {
  const [q, setQ] = useState<any>({});
  const [r, setR] = useState<any>(null);
  const [st, setSt] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, run } = useBusy();
  const load = () => recordViews.report(q).then((x) => { setR(x); setErr(null); }).catch((e) => setErr(errOf(e)));
  useEffect(() => { load(); recordViews.settings().then(setSt).catch(() => setSt(null)); }, []);
  return (
    <div>
      <div className="lg-fs-md lg-text-muted lg-mb-3">Every time a member of staff opened a customer record, a service request, a complaint or a document. The log cannot be changed or deleted from; it is purged only after the retention period.</div>
      <div className="lg-flex lg-gap-2 lg-wrap lg-mb-3">
        <select className="lg-input" aria-label="Kind of record" value={q.entity || ''} onChange={(e) => setQ({ ...q, entity: e.target.value })}><option value="">Every kind of record</option>{(st?.kinds || []).map((k: any) => <option key={k.entity} value={k.entity}>{k.label}</option>)}</select>
        <DateInput type="date" className="lg-input" aria-label="From" value={q.from || ''} onChange={(e) => setQ({ ...q, from: e.target.value })} />
        <DateInput type="date" className="lg-input" aria-label="To" value={q.to || ''} onChange={(e) => setQ({ ...q, to: e.target.value })} />
        <button className="lg-btn" onClick={load}>Run</button>
      </div>
      <Err e={err} /><Ok m={msg} />
      {r && <Table head={['When', 'Who', 'Record', 'Kind', 'From']} empty="No views in that period." rows={r.rows.map((x: any) => [fmtDateTime(x.viewedAt), x.userName, x.recordLabel || x.recordId, x.entityLabel || x.entity, x.via === 'screen' ? (x.screen || 'A screen') : 'The API'])} />}
      {r && r.rows.length >= r.cap && <div className="lg-fs-md lg-text-muted">Showing the latest {r.cap}. Narrow the dates to see more.</div>}
      {st && <Card title="What is logged" actions={canEdit && <button className="lg-btn" aria-busy={busy} onClick={() => run(async () => { try { await recordViews.saveSettings(st); setMsg('Saved.'); setErr(null); } catch (e) { setErr(errOf(e)); } })}>Save</button>}>
        {st.kinds.map((k: any, i: number) => <label key={k.entity} className="lg-block lg-fs-md"><input type="checkbox" checked={k.isLogged} onChange={(e) => canEdit && setSt({ ...st, kinds: st.kinds.map((x: any, j: number) => (j === i ? { ...x, isLogged: e.target.checked } : x)) })} /> {k.label}</label>)}
        <label className="lg-fs-md">Keep views for <input className="lg-input lg-crm-screens__rules-card-input" value={st.retentionDays} onChange={(e) => canEdit && setSt({ ...st, retentionDays: Number(e.target.value) || '' })} /> days</label>
      </Card>}
    </div>
  );
}
