import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { fmtDate, StatusChip, type StatusTone, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import './styles/screens/batch1.css';

export const TIME_TABS = [{ key: 'timesheet', label: 'Time & Attendance' }];

/* The award KIND is not a status — a penalty rate is not a failure — so the tone
 * is named here rather than looked up. Ordinary time is the neutral one it
 * already was, overtime the amber, a penalty rate the red. */
const AWARD_TONE: Record<string, StatusTone> = { ordinary: 'neutral', overtime: 'warning', penalty: 'bad' };
function awardChip(kind: string, flag: string) {
  return <StatusChip label={flag} tone={AWARD_TONE[kind] || 'neutral'} />;
}
const hrs = (n: any) => `${(Number(n) || 0).toFixed(2)}h`;
const pad2 = (n: number) => String(n).padStart(2, '0');
const minToTime = (m: any) => m == null ? '' : `${pad2(Math.floor(Number(m) / 60))}:${pad2(Number(m) % 60)}`;
const timeToMin = (s: string) => { if (!s) return null; const [h, mm] = s.split(':').map(Number); return h * 60 + (mm || 0); };
function isoAddDays(iso: string, d: number) { const dt = new Date(iso + 'T00:00:00Z'); dt.setUTCDate(dt.getUTCDate() + d); return dt.toISOString().slice(0, 10); }
function thisSunday() { const now = new Date(); const dow = now.getDay(); const diff = dow === 0 ? 0 : 7 - dow; const dt = new Date(now); dt.setDate(now.getDate() + diff); return dt.toISOString().slice(0, 10); }
const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function dayName(iso: string) { return DAY[new Date(iso + 'T00:00:00Z').getUTCDay()]; }

function fileToPayload(file: File): Promise<any> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res({ filename: file.name, contentType: file.type || 'application/octet-stream', dataBase64: String(r.result).split(',')[1] });
    r.onerror = rej; r.readAsDataURL(file);
  });
}

export function TimeWorkspace({ tab = 'timesheet', canEdit = true }: { tab?: string; canEdit?: boolean }) {
  const label = TIME_TABS.find((x) => x.key === tab)?.label || 'Time & Attendance';
  return (
    <div className="lg-screen lg-app">
      <ScreenTitleBar {...moduleHeader('Time', label)} />
      <Timesheet canEdit={canEdit} />
    </div>
  );
}

function Timesheet({ canEdit }: { canEdit: boolean }) {
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const [list, setList] = useState<any[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selId, setSelId] = useState<string | null>(null);
  const [sheet, setSheet] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /* ---- Why a WRITE failure needed its own state --------------------------
     Every write on this screen put its failure into `msg`, and `msg` renders in
     the GREEN success banner with role="status". So a refused save, a refused
     submission and a refused certificate upload were all announced to the
     officer in the same green box that says a thing worked, politely, as a
     status rather than an alert. That is the worst shape this defect takes: not
     a silent failure but a failure reported as a success. Write failures now go
     here and render in the red alert banner. */
  const [writeErr, setWriteErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const loadList = (keep?: string) => api.timeSheets(scope).then((rs) => {
    setList(rs); setLoaded(true);
    setSelId((cur) => keep || (cur && rs.some((r) => r.id === cur) ? cur : (rs[0]?.id || null)));
  }).catch((e) => { setErr(String(e.message || e)); setLoaded(true); });
  useEffect(() => { setLoaded(false); loadList(); }, [scope]);
  const loadSheet = () => { if (selId) api.timeSheet(selId).then(setSheet).catch((e) => setErr(String(e.message || e))); else setSheet(null); };
  useEffect(() => { setSheet(null); loadSheet(); }, [selId]);

  async function startWeek() {
    setBusy(true); setErr(null);
    setWriteErr(null); setMsg(null);
    try { const r = await api.timeCreate({ weekEnding: thisSunday() }); await loadList(r.id); setMsg('New timesheet started for this week.'); }
    catch (e: any) { setWriteErr(e.message || String(e)); } finally { setBusy(false); }
  }
  async function saveRow(workDate: string, entryId: string | undefined, p: { startMin: number | null; endMin: number | null; breakMin: number; note: string; isAbsent: boolean }) {
    setWriteErr(null);
    try {
      const empty = !p.isAbsent && p.startMin == null && p.endMin == null && !p.note.trim();
      if (empty) { if (entryId) { await api.timeDeleteEntry(selId!, entryId); loadSheet(); loadList(selId!); } return; }
      await api.timeSaveEntry(selId!, { id: entryId, workDate, startMin: p.startMin, endMin: p.endMin, breakMin: p.breakMin, note: p.note, isAbsent: p.isAbsent });
      loadSheet(); loadList(selId!);
    } catch (e: any) { setWriteErr(e.message || String(e)); }
  }
  /* WF-C3, WF-C10: fill from the roster, the previous week or the standard week. */
  async function prefill(from: string) {
    setWriteErr(null); setMsg(null);
    try {
      if (from === 'save-template') { const r: any = await api.timeSaveTemplate(selId!); setMsg(`Saved ${r.days} day(s) as the standard week.`); return; }
      const r: any = await api.timePrefill(selId!, from);
      setMsg(`${r.added} day(s) filled in${r.skipped.length ? `; ${r.skipped.length} left alone (${[...new Set(r.skipped.map((x: any) => x.why))].join('; ')})` : ''}.`);
      loadSheet(); loadList(selId!);
    } catch (e: any) { setWriteErr(e.message || String(e)); }
  }
  async function submit() {
    setWriteErr(null); setMsg(null);
    try { await api.timeSubmit(selId!); setMsg('Timesheet submitted for approval.'); loadSheet(); loadList(selId!); }
    catch (e: any) { setWriteErr(e.message || String(e)); }
  }
  async function upload(e: any) {
    const f = e.target.files?.[0]; if (!f) return; setBusy(true); setWriteErr(null);
    try { await api.timeAddDocument(selId!, { ...(await fileToPayload(f)), docType: 'medical_certificate' }); loadSheet(); }
    catch (err: any) { setWriteErr(err.message || String(err)); }
    finally { setBusy(false); if (fileRef.current) fileRef.current.value = ''; }
  }

  if (err) return <div className="lg-err lg-m-4" role="alert">{err}</div>;

  return (
    <div className="lg-p-5">
      {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
      {writeErr && <div className="lg-err lg-mb-3" role="alert">{writeErr}</div>}

      {/* scope + selector + new week */}
      <div className="lg-flex lg-items-center lg-gap-3 lg-mb-4 lg-wrap">
        <div className="lg-flex lg-gap-2">
          <button className={`${((scope === 'mine')) ? 'lg-time-workspace__button-i3--v1a' : 'lg-time-workspace__button-i3--v1b'}`} onClick={() => setScope('mine')}>My timesheets</button>
          <button className={`${((scope === 'all')) ? 'lg-time-workspace__button-i9--v1a' : 'lg-time-workspace__button-i9--v1b'}`} onClick={() => setScope('all')}>All staff</button>
        </div>
        {/* THE ONE UNNAMED CONTROL ON AN ORDINARY MENU DESTINATION. It had no
            label, no aria-label and no placeholder, so Chromium computed an
            empty name and a screen reader said "combo box" with nothing to say
            which timesheet or which week was on show. It is also the control
            that a 900 millisecond sweep never saw, because it only renders once
            `list` has arrived — hence `{list.length > 0 && …}` above. The name
            changes with the scope, because in "All staff" the chooser is
            picking a person as well as a week. */}
        {list.length > 0 && (
          <select aria-label={scope === 'all' ? 'Whose timesheet and which week to show' : 'Which week to show'} value={selId || ''} onChange={(e) => setSelId(e.target.value)} className="lg-input lg-mb-0 lg-time-workspace__select-w-auto">
            {list.map((r) => <option key={r.id} value={r.id}>{r.employeeName} · week ending {fmtDate(r.weekEnding)} · {statusText(r.status)}</option>)}
          </select>
        )}
        <div className="lg-ml-auto" />
        {canEdit && <button className="lg-btn" disabled={busy} onClick={startWeek}>+ New week (this week)</button>}
      </div>

      {!loaded && <div className="lg-p-5 lg-text-muted">Loading…</div>}
      {loaded && list.length === 0 && (
        <div className="lg-p-8 lg-text-center lg-time-workspace__box-bg-white-bordered">
          <div className="lg-fs-lg lg-fw-700 lg-mb-2">No timesheet yet</div>
          <div className="lg-fs-md lg-text-muted lg-mb-4">{scope === 'mine' ? 'Start a timesheet to record your hours for the week — the award engine interprets it automatically.' : 'No staff timesheets in this view yet.'}</div>
          {canEdit && scope === 'mine' && <button className="lg-btn" disabled={busy} onClick={startWeek}>Start this week&rsquo;s timesheet</button>}
        </div>
      )}
      {loaded && list.length > 0 && !sheet && <div className="lg-p-5 lg-text-muted">Loading…</div>}
      {sheet && <Sheet sheet={sheet} canEdit={canEdit} onSaveRow={saveRow} onSubmit={submit} onPrefill={prefill} onUpload={upload} fileRef={fileRef} busy={busy} />}
      {sheet && sheet.status === 'draft' && <SheetChecks sheet={sheet} />}
      {sheet && <LineFiles sheet={sheet} canEdit={canEdit} onChanged={loadSheet} onError={setWriteErr} />}
      {sheet && <LineRequests sheet={sheet} canEdit={canEdit && sheet.status === 'draft'} onChanged={loadSheet} onError={setWriteErr} onMessage={setMsg} />}
      {sheet && <LineInstruments sheet={sheet} canEdit={canEdit && sheet.status === 'draft'} onChanged={() => { loadSheet(); }} onError={setWriteErr} />}
    </div>
  );
}

/** WP12.07, WP12.14: the request each line was for, and stores or fuel issued
 *  from the line, so nothing is keyed twice. */
function LineRequests({ sheet, canEdit, onChanged, onError, onMessage }: { sheet: any; canEdit: boolean; onChanged: () => void; onError: (m: string) => void; onMessage: (m: string) => void }) {
  const [locs, setLocs] = useState<any[]>([]); const [loc, setLoc] = useState('');
  useEffect(() => { api.stkLocations().then((l) => { setLocs(l || []); if ((l || []).length) setLoc(l[0].id); }).catch(() => setLocs([])); }, []);
  const lines = (sheet.entries || []).filter((e: any) => !e.isAbsent && e.startMin != null);
  if (!lines.length) return null;
  const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
  const saveReq = async (e: any, v: string) => {
    if ((e.requestNumber || '') === v.trim()) return;
    try { await api.timeSaveEntry(sheet.id, { id: e.id, workDate: String(e.workDate).slice(0, 10), startMin: e.startMin, endMin: e.endMin, breakMin: e.breakMin, note: e.note || '', isAbsent: false, kind: e.lineKind || 'work', workType: e.workType, location: e.location, jobId: e.jobId, costCentreCode: e.costCentreCode, higherDuties: e.higherDuties, requestNumber: v.trim() || null }); onChanged(); }
    catch (x: any) { onError(x.message || String(x)); }
  };
  const issue = async (e: any) => {
    if (!loc) { onError('Choose the store or tank the stock comes from.'); return; }
    try { const r: any = await api.stkSaveIssue({ locationId: loc, timesheetEntryId: e.id }); onMessage(`Issue ${r.issueNumber} started for ${fmtDate(e.workDate)}. Add the items in Stores and post it.`); onChanged(); }
    catch (x: any) { onError(x.message || String(x)); }
  };
  return (
    <div className="lg-p-4 lg-mt-4 lg-time-workspace__box-bordered-rounded">
      <div className="lg-fw-600 lg-mb-1">Request numbers, stores and fuel</div>
      {locs.length > 0 && canEdit && <label className="lg-fs-md">Issue from <select aria-label="Store or tank to issue from" className="lg-input lg-mb-0 lg-time-workspace__select-w-auto" value={loc} onChange={(e) => setLoc(e.target.value)}>{locs.map((l: any) => <option key={l.id} value={l.id}>{l.code} {l.name}</option>)}</select></label>}
      {lines.map((e: any) => (
        <div key={e.id} className="lg-flex lg-gap-3 lg-items-center lg-fs-md lg-mt-1 lg-wrap">
          <span className="lg-time-workspace__text-w150">{fmtDate(e.workDate)} {hm(e.startMin)}</span>
          <input aria-label={`Request number for ${fmtDate(e.workDate)}`} placeholder="Request number" className="lg-input lg-mb-0 lg-time-workspace__text-w150" defaultValue={e.requestNumber || ''} readOnly={!canEdit} onBlur={(ev) => { if (canEdit) saveReq(e, ev.target.value); }} />
          {(e.stockIssues || []).map((i: any) => <span key={i.issueNumber} className="lg-text-muted">{i.issueNumber} ({i.state})</span>)}
          {canEdit && locs.length > 0 && <button type="button" className="lg-btn--ghost lg-time-workspace__btn-padded" onClick={() => issue(e)}>Issue stores or fuel</button>}
        </div>
      ))}
    </div>
  );
}

/** WF-C9: a docket, call-out note or photo for the line it supports. */
function LineFiles({ sheet, canEdit, onChanged, onError }: { sheet: any; canEdit: boolean; onChanged: () => void; onError: (m: string) => void }) {
  const [entryId, setEntryId] = useState(''); const [kind, setKind] = useState('docket'); const [busy, setBusy] = useState(false);
  const lines = (sheet.entries || []).filter((e: any) => !e.isAbsent && (e.startMin != null || e.lineKind === 'standby'));
  const files = (sheet.documents || []).filter((d: any) => d.entryId);
  const apiBase = (import.meta as any).env?.VITE_API_BASE ?? 'http://localhost:3000';
  if (!lines.length) return null;
  const label = (e: any) => `${fmtDate(e.workDate)}${e.startMin != null ? ` ${Math.floor(e.startMin / 60)}:${String(e.startMin % 60).padStart(2, '0')}` : ''}${e.lineKind && e.lineKind !== 'work' ? ` (${e.lineKind})` : ''}`;
  const attach = async (f: File | undefined) => {
    if (!f) return;
    if (!entryId) { onError('Choose the line the file is for.'); return; }
    setBusy(true);
    try { await api.timeAddDocument(sheet.id, { ...(await fileToPayload(f)), docType: kind, entryId }); onChanged(); }
    catch (x: any) { onError(x.message || String(x)); } finally { setBusy(false); }
  };
  return (
    <div className="lg-p-4 lg-mt-4 lg-time-workspace__box-bordered-rounded">
      <div className="lg-fw-600 lg-mb-1">Dockets, call-out notes and photos for a line</div>
      {files.map((d: any) => { const e = lines.find((x: any) => x.id === d.entryId); return <div key={d.id} className="lg-fs-md"><a href={`${apiBase}${d.url}`} target="_blank" rel="noreferrer">{d.filename}</a> ({String(d.docType || 'file').replace('_', ' ')}){e ? `, ${label(e)}` : ''}</div>; })}
      {canEdit && <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-mt-2">
        <select aria-label="Which line the file is for" className="lg-input lg-mb-0 lg-time-workspace__select-w-auto" value={entryId} onChange={(e) => setEntryId(e.target.value)}><option value="">Choose the line</option>{lines.map((e: any) => <option key={e.id} value={e.id}>{label(e)}</option>)}</select>
        <select aria-label="What the file is" className="lg-input lg-mb-0 lg-time-workspace__select-w-auto" value={kind} onChange={(e) => setKind(e.target.value)}><option value="docket">Docket</option><option value="callout_note">Call-out note</option><option value="photo">Photo</option><option value="other">Other</option></select>
        <input type="file" aria-label="File to attach to the line" accept="image/*,application/pdf" disabled={busy} onChange={(e) => attach(e.target.files?.[0])} />
      </div>}
    </div>
  );
}

/** WF-B13: what the council's checks find on this timesheet, before it is submitted. */
function SheetChecks({ sheet }: { sheet: any }) {
  const [r, setR] = useState<any>(null);
  useEffect(() => { api.timeChecks(sheet.id).then(setR).catch(() => setR(null)); }, [sheet]);
  if (!r || (!r.blocks?.length && !r.warnings?.length)) return null;
  return (
    <div className="lg-p-4 lg-mt-4 lg-time-workspace__box-bordered-rounded">
      <div className="lg-fw-600 lg-mb-1">Checks</div>
      {r.blocks.map((b: any, i: number) => <div key={'b' + i} role="alert" className="lg-fs-md lg-time-workspace__box-red-700-4">Must be fixed before submitting: {b.problem}</div>)}
      {r.warnings.map((w: any, i: number) => <div key={'w' + i} className="lg-fs-md lg-time-workspace__box-amber-750-2">Check: {w.problem}</div>)}
    </div>
  );
}

/** WP08.04: for an employee covered by more than one instrument, which one
 *  each day's hours were worked under. Shown only where there is a choice. */
function LineInstruments({ sheet, canEdit, onChanged, onError }: { sheet: any; canEdit: boolean; onChanged: () => void; onError: (m: string) => void }) {
  const [inst, setInst] = useState<any[]>([]);
  useEffect(() => { setInst([]); if (sheet?.employeeId) api.aeEmployeeInstruments(sheet.employeeId).then((r) => setInst((r || []).filter((i: any) => !i.toDate || i.toDate >= String(sheet.weekEnding).slice(0, 10)))).catch(() => undefined); }, [sheet?.employeeId, sheet?.weekEnding]);
  if (inst.length < 2) return null;
  const primary = inst.find((i) => i.isPrimary);
  const lines = (sheet.entries || []).filter((e: any) => !e.isAbsent && e.startMin != null);
  const set = async (e: any, instrumentId: string) => {
    try { await api.timeSaveEntry(sheet.id, { id: e.id, workDate: String(e.workDate).slice(0, 10), startMin: e.startMin, endMin: e.endMin, breakMin: e.breakMin, note: e.note || '', isAbsent: false, kind: e.lineKind || 'work', workType: e.workType, location: e.location, jobId: e.jobId, costCentreCode: e.costCentreCode, higherDuties: e.higherDuties, instrumentId: instrumentId || null }); onChanged(); }
    catch (x: any) { onError(x.message || String(x)); }
  };
  return (
    <div className="lg-p-4 lg-mt-4 lg-time-workspace__box-bordered-rounded">
      <div className="lg-fw-600 lg-mb-1">Which instrument the hours were worked under</div>
      <div className="lg-fs-md lg-text-muted lg-mb-2">This employee is covered by more than one award or agreement. Hours not marked otherwise are under {primary ? primary.instrument : 'the primary instrument'}.</div>
      {lines.map((e: any) => (
        <div key={e.id} className="lg-flex lg-gap-3 lg-items-center lg-fs-md lg-mb-1">
          <span className="lg-time-workspace__text-w160">{fmtDate(e.workDate)} {e.hours != null ? `${e.hours}h` : ''}</span>
          <select aria-label={`Instrument for ${fmtDate(e.workDate)}`} className="lg-input lg-mb-0 lg-time-workspace__select-w-auto" value={e.instrumentId || ''} onChange={(ev) => { if (canEdit) set(e, ev.target.value); }}>
            <option value="">{primary ? primary.instrument : 'Primary instrument'}</option>
            {inst.filter((i) => !i.isPrimary).map((i) => <option key={i.id} value={i.id}>{i.instrument}{i.roleTitle ? ` (${i.roleTitle})` : ''}</option>)}
          </select>
        </div>
      ))}
    </div>
  );
}

function Sheet({ sheet, canEdit, onSaveRow, onSubmit, onPrefill, onUpload, fileRef, busy }: any) {
  const sm = sheet.summary || { ordinaryHours: 0, overtimeHours: 0, penaltyHours: 0 };
  const editable = canEdit && sheet.status === 'draft';
  const entries: any[] = sheet.entries || [];
  const docs: any[] = sheet.documents || [];
  const apiBase = (import.meta as any).env?.VITE_API_BASE ?? 'http://localhost:3000';
  const byDate = new Map<string, any>(entries.map((e) => [e.workDate, e]));
  /* Build 46 (demo P1): a fortnightly sheet shows both weeks. */
  const span = Math.max(1, Number(sheet.periodDays || 7));
  const week = Array.from({ length: span }, (_, i) => isoAddDays(sheet.weekEnding, -(span - 1) + i));

  return (
    <>
      <div className="lg-flex lg-items-end lg-gap-4 lg-mb-4 lg-wrap">
        <div className="lg-flex-1 lg-time-workspace__div-i1">
          <div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-time-workspace__box-tracked">Timesheet</div>
          <div className="lg-fs-2xl lg-fw-800 lg-mt-1 lg-time-workspace__box-tracked-2">
            {sheet.employeeName || 'Employee'} <span className="lg-ml-3"><StatusChip status={sheet.status} /></span>
          </div>
          <div className="lg-fs-md lg-text-muted lg-mt-1">
            {sheet.positionTitle ? `${sheet.positionTitle} · ` : ''}{span > 7 ? `${span} days, ${fmtDate(sheet.periodStart)} to ${fmtDate(sheet.weekEnding)}` : `Week ending ${fmtDate(sheet.weekEnding)}`}
            {sheet.capturedFrom === 'scan' ? ` · from a scanned sheet${sheet.supervisorSigned ? ', signed by the supervisor' : ''}` : ''}{sheet.verifiedAt ? ` · verified by payroll ${fmtDate(sheet.verifiedAt)}` : ''}
          </div>
        </div>
        {editable && <div className="lg-flex lg-gap-2 lg-wrap lg-items-center">
          <select className="lg-input lg-time-workspace__select-w-auto" aria-label="Fill this timesheet" value="" onChange={(e) => { if (e.target.value) onPrefill(e.target.value); }}>
            <option value="">Fill in from…</option><option value="roster">the published roster</option><option value="previous">the previous timesheet</option><option value="template">my standard week</option><option value="save-template">Save this week as my standard week</option>
          </select>
          <button className="lg-btn" onClick={onSubmit}>Submit for approval</button>
        </div>}
      </div>

      <div className="lg-flex lg-gap-4 lg-mb-4 lg-wrap">
        {kpi('Ordinary', hrs(sm.ordinaryHours), 'at ordinary rate')}
        {kpi('Overtime', hrs(sm.overtimeHours), 'x1.5 / x2 beyond 38h')}
        {kpi('Penalties', hrs(sm.penaltyHours), 'weekend / holiday loadings')}
        {kpi('Total', hrs(sheet.totalHours), 'this week')}
      </div>

      <div className="lg-time-workspace__box-bg-white-bordered-2">
        <div className="lg-fw-700 lg-fs-base lg-time-workspace__box-rule-bottom-padded">
          {editable ? 'Enter your hours' : 'This week'}
        </div>
        <table className="lg-table">
          <thead>
            <tr>
              <th className="lg-th--last">Day</th>
              <th className="lg-th--last lg-text-center" >Not in</th>
              <th className="lg-th--last">Clock in</th>
              <th className="lg-th--last">Clock out</th>
              <th className="lg-th--last lg-text-right" >Break</th>
              <th className="lg-th--last">Comment</th>
              <th className="lg-th--last lg-text-right" >Hours</th>
              <th className="lg-th--last">Award flag</th>
            </tr>
          </thead>
          <tbody>
            {week.map((d) => <DayRow key={d} date={d} entry={byDate.get(d)} editable={editable} onSave={onSaveRow} />)}
          </tbody>
        </table>
        <div className="lg-fs-sm lg-text-muted lg-time-workspace__box-bg-brand-wash-rule-top">
          The award engine interprets each clocking under the Local Government (State) Award: weekday work is ordinary to 38h then
          overtime ({awardChip('overtime', 'first 2h x1.5')} then {awardChip('overtime', 'x2')}); for a Mon-Fri worker weekend work is
          overtime ({awardChip('penalty', 'Saturday')} {awardChip('penalty', 'Sunday x2')}). Ordinary time is {awardChip('ordinary', 'teal')}.
        </div>
      </div>

      {/* medical certificate area */}
      <div className="lg-mt-4 lg-time-workspace__box-bg-white-bordered-3">
        <div className="lg-flex lg-items-center lg-justify-between lg-mb-3">
          <span className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-time-workspace__box-tracked">Attach a medical certificate</span>
          {canEdit && <span className="lg-fs-sm lg-fw-600 lg-text-brand lg-pointer" onClick={() => fileRef.current?.click()}>+ Add</span>}
        </div>
        <input ref={fileRef} type="file" className="lg-time-workspace__input-i2" onChange={onUpload} />
        <div className="lg-flex lg-col lg-gap-2">
          {docs.map((d: any) => (
            <a key={d.id} href={`${apiBase}${d.url}`} target="_blank" rel="noreferrer" className="lg-flex lg-items-center lg-gap-3 lg-text-ink lg-time-workspace__link-bordered-rounded">
              <span className="lg-text-brand lg-flex lg-items-center lg-justify-center lg-shrink-0 lg-time-workspace__text-w30-h30">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6" /></svg>
              </span>
              <div className="lg-flex-1 lg-time-workspace__div-i1">
                <div className="lg-fs-md lg-fw-600 lg-nowrap lg-time-workspace__box-clip-ellipsis" title={d.filename}>{d.filename}</div>
                <div className="lg-fs-xs lg-text-muted">{d.docType || 'document'}{d.uploadedBy ? ` · ${d.uploadedBy}` : ''}</div>
              </div>
            </a>
          ))}
          {canEdit && (
            /* ---- The drop zone, and the button that makes it reachable ----
               The real <input type="file"> is display:none and the only thing
               that opened it was this `<div onClick>`. Neither is focusable, so
               attaching a medical certificate to a timesheet could not be done
               from a keyboard at all: WCAG 2.1.1, Level A. The zone is unchanged
               for the mouse; the button inside it performs the same click. */
            <div onClick={() => fileRef.current?.click()} className="lg-p-3 lg-text-center lg-pointer lg-time-workspace__box-bg-brand-wash-bordered">
              <div className="lg-fs-md lg-fw-600 lg-time-workspace__box-blue-750">{busy ? 'Uploading…' : <>Drop a certificate here, or
                <button type="button" onClick={(e) => { e.stopPropagation(); fileRef.current?.click(); }}
                  className="lg-text-brand lg-pointer lg-time-workspace__btn-bg-none-borderless">choose a file</button></>}</div>
              <div className="lg-fs-xs lg-text-muted lg-mt-1">Attach a medical certificate for an absence · up to 10&nbsp;MB</div>
            </div>
          )}
          {!canEdit && docs.length === 0 && <div className="lg-fs-md lg-text-muted">No certificates attached.</div>}
        </div>
      </div>
    </>
  );
}

function DayRow({ date, entry, editable, onSave }: { date: string; entry: any; editable: boolean; onSave: any }) {
  const [start, setStart] = useState(minToTime(entry?.startMin));
  const [end, setEnd] = useState(minToTime(entry?.endMin));
  const [brk, setBrk] = useState(entry?.breakMin != null ? String(entry.breakMin) : '');
  const [note, setNote] = useState(entry?.note || '');
  const [away, setAway] = useState(!!entry?.isAbsent);
  useEffect(() => {
    setStart(minToTime(entry?.startMin)); setEnd(minToTime(entry?.endMin));
    setBrk(entry?.breakMin != null ? String(entry.breakMin) : ''); setNote(entry?.note || ''); setAway(!!entry?.isAbsent);
  }, [entry?.startMin, entry?.endMin, entry?.breakMin, entry?.note, entry?.isAbsent]);
  const save = (over?: Partial<{ start: string; end: string; brk: string; note: string; away: boolean }>) => {
    const s = { start, end, brk, note, away, ...over };
    onSave(date, entry?.id, { startMin: s.away ? null : timeToMin(s.start), endMin: s.away ? null : timeToMin(s.end), breakMin: s.away ? 0 : (Number(s.brk) || 0), note: s.note, isAbsent: s.away });
  };
  const toggleAway = (v: boolean) => { setAway(v); if (v) { setStart(''); setEnd(''); setBrk(''); } save({ away: v, start: '', end: '', brk: '' }); };
  const isWeekend = [0, 6].includes(new Date(date + 'T00:00:00Z').getUTCDay());

  return (
    <tr className="lg-time-workspace__tr-i10" style={cssVars({ '--lg-time-workspace-i10-background': cssPx((away) ? ('var(--lg-grey-50-2)') : ((isWeekend) ? ('var(--lg-grey-25)') : (undefined))) })}>
      <td className="lg-td">
        <div className="lg-fw-600 lg-fs-md">{dayName(date)}</div>
        {/* The day's date, which was printed as the raw 2026-09-26 the row is
            keyed on. Display only: `date` itself stays ISO, because it is what
            the save is sent with and what the entry map is keyed by. */}
        <div className="lg-fs-sm lg-text-muted lg-tabular lg-time-workspace__box-font-feature-settings">{fmtDate(date)}</div>
      </td>
      {editable ? (
        <>
          <td className="lg-td lg-text-center" ><input type="checkbox" aria-label={`Not in, ${dayName(date)} ${fmtDate(date)}`} checked={away} onChange={(e) => toggleAway(e.target.checked)} title="Not in this day" /></td>
          <td className="lg-td"><input type="time" aria-label={`Clock in, ${dayName(date)} ${fmtDate(date)}`} value={start} disabled={away} onChange={(e) => setStart(e.target.value)} onBlur={() => save()} className={`lg-fs-md lg-tabular lg-text-ink lg-time-workspace__input-bordered-rounded ${(away) ? 'lg-time-workspace__input-i4--v1a' : 'lg-time-workspace__input-i4--v1b'}`} /></td>
          <td className="lg-td"><input type="time" aria-label={`Clock out, ${dayName(date)} ${fmtDate(date)}`} value={end} disabled={away} onChange={(e) => setEnd(e.target.value)} onBlur={() => save()} className={`lg-fs-md lg-tabular lg-text-ink lg-time-workspace__input-bordered-rounded ${(away) ? 'lg-time-workspace__input-i5--v1a' : 'lg-time-workspace__input-i5--v1b'}`} /></td>
          <td className="lg-td lg-text-right" ><input aria-label={`Break minutes, ${dayName(date)} ${fmtDate(date)}`} value={brk} disabled={away} onChange={(e) => setBrk(e.target.value)} onBlur={() => save()} placeholder="0" className={`lg-text-right lg-fs-md lg-tabular lg-text-ink lg-time-workspace__input-w56-bordered ${(away) ? 'lg-time-workspace__input-i6--v1a' : 'lg-time-workspace__input-i6--v1b'}`} /></td>
          <td className="lg-td"><input aria-label={`Comment, ${dayName(date)} ${fmtDate(date)}`} value={note} onChange={(e) => setNote(e.target.value)} onBlur={() => save()} placeholder={away ? 'Reason (leave, sick, RDO…)' : 'Comment'} className="lg-w-full lg-fs-md lg-tabular lg-text-ink lg-time-workspace__input-bordered-rounded lg-time-workspace__input-i7" /></td>
        </>
      ) : (
        <>
          <td className="lg-td lg-text-center" >{entry?.isAbsent ? 'Away' : ''}</td>
          <td className="lg-td lg-tabular lg-time-workspace__box-font-feature-settings">{entry && !entry.isAbsent ? clock(entry.startMin) : '—'}</td>
          <td className="lg-td lg-tabular lg-time-workspace__box-font-feature-settings">{entry && !entry.isAbsent ? clock(entry.endMin) : '—'}</td>
          <td className="lg-td lg-text-right lg-tabular lg-time-workspace__box-font-feature-settings">{entry?.breakMin ? `${entry.breakMin}m` : '—'}</td>
          <td className="lg-td lg-fs-sm lg-text-muted" >{entry?.note || ''}</td>
        </>
      )}
      <td className="lg-td lg-text-right lg-fw-700 lg-tabular lg-time-workspace__box-font-feature-settings">{entry && !entry.isAbsent ? Number(entry.hours).toFixed(2) : '—'}</td>
      {/* The dash standing for "nothing recorded" in a timesheet cell was
          'var(--lg-grey-200)', measured at 1.555:1 to 1.616:1 on seven nodes. It is real
          information — it is what distinguishes a day with no entry from one
          whose award chip has yet to arrive — so it is painted in the
          muted-text token, which is 5.78:1 on the white cell. */}
      <td className="lg-td">{entry ? (entry.isAbsent ? <StatusChip label={entry.flag} tone="warning" /> : awardChip(entry.kind, entry.flag)) : <span className="lg-text-muted lg-fs-sm">—</span>}</td>
    </tr>
  );
}

function clock(min: any) {
  if (min == null) return '—';
  const h = Math.floor(Number(min) / 60), m = Number(min) % 60;
  return `${h % 12 || 12}:${pad2(m)}${h < 12 ? 'a' : 'p'}`;
}
function statusText(s: string) { return s === 'verifying' ? 'Approved, waiting for payroll to verify' : s.charAt(0).toUpperCase() + s.slice(1); }
function kpi(label: string, value: any, sub: string) {
  return <div className="lg-flex-1 lg-time-workspace__box-bg-white-bordered-4 lg-time-workspace__div-i8"><div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-time-workspace__box-tracked">{label}</div><div className="lg-fw-800 lg-mt-1 lg-tabular lg-time-workspace__box-tracked-fs26">{value}</div><div className="lg-fs-sm lg-text-muted">{sub}</div></div>;
}
