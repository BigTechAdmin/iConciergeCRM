import { useEffect, useId, useState } from 'react';
import { api } from './api';
import { BRAND, fmtDate, fmtMoney, useFlash, StatusChip, type StatusTone, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { useDialog, useConfirm } from './Dialog';
import { ScreenTabs, rememberedTab } from './ScreenTabs';
import { FieldTime } from './FieldTime';
import { MyPoolVehicles } from './PoolVehicles';
import { DateInput } from './DateInput';
import { MyItHelp } from './ItsmSelfService';
import { MyGrantAssessments } from './CommunityGrants';
import { MyRoomBookings } from './Bookings43';
import { DocumentsToSign } from './Signing45';
import { ExportRequestsScreen } from './SecurityControls';
import './styles/screens/batch5.css';

/* =============================================================================
 * MY WORKSPACE, and the four bespoke modals it raises.
 *
 * The shift editor, the payslip viewer, the new-request form and the review
 * panel were all plain divs over a backdrop. None of them carried role="dialog"
 * or aria-modal, none took initial focus, none trapped Tab, none closed on
 * Escape and none restored focus on the way out. To a keyboard or screen-reader
 * user that means a dialog that never announces itself, focus left behind on the
 * page underneath, Tab walking out into content the overlay covers, and no way
 * out without a mouse. WCAG 4.1.2 and 2.1.1, both Level A. Every one now goes
 * through `useDialog` (see Dialog.tsx), wired the way Drawer.tsx wires it.
 * ===========================================================================*/

// ---- helpers ---------------------------------------------------------------
const pad2 = (n: number) => String(n).padStart(2, '0');
const minToTime = (m: any) => m == null ? '' : `${pad2(Math.floor(Number(m) / 60))}:${pad2(Number(m) % 60)}`;
const hrs = (n: any) => `${(Number(n) || 0).toFixed(2)}h`;
/* Both of these were this file's own. `money` took the WORKSTATION's locale for
   the grouping and the decimal mark, on a staff member's own payslip; `fmtDate`
   wrote an unpadded "Fri 5/9/2026", which was one more of the five date formats
   this product used to show. fmtMoney and fmtDate in ui.ts are the whole product's
   answer to both, and a payslip now reads the same here as it does in Payroll. */
const money = fmtMoney;
/* Six of these nine words statusTone already knows. `self` and `manager` say
 * whose turn a review is at, which is a wait and a progress rather than anything
 * good or bad, so they are named; everything else comes off the word. The nine
 * colour pairs that were here were this file's private copy of two greys, a
 * teal, a green, a red and an amber. */
const MY_TONE: Record<string, StatusTone> = { self: 'waiting', manager: 'progress' };
function statusChip(status: string) {
  return <StatusChip status={status} tone={MY_TONE[status]} />;
}

const SS_TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'roster', label: 'My Roster' },
  { key: 'quick', label: 'Quick entry' },
  { key: 'field', label: 'In the Field' },
  { key: 'pool', label: 'Pool Vehicles' },
  { key: 'timesheets', label: 'My Timesheets' },
  { key: 'payslips', label: 'My Payslips' },
  { key: 'forms', label: 'My Forms & Leave' },
  { key: 'reviews', label: 'My Reviews' },
  // Build 41: IT help for everybody, and the exports a person asked for (reachable without the Reporting permissions).
  { key: 'it', label: 'IT Help' },
  // Build 42: grant applications given to this person to assess.
  { key: 'grants', label: 'Grant Assessments' },
  // Build 43: the council's own meeting rooms.
  { key: 'rooms', label: 'Book a Room' },
  // Build 45: documents waiting for this person's signature.
  { key: 'sign', label: 'Documents to Sign' },
  { key: 'exports', label: 'My Export Requests' },
];

export function SelfServiceWorkspace() {
  const [tab, setTab] = useState(() => rememberedTab('myworkspace', SS_TABS.map((x) => x.key)));
  const [profile, setProfile] = useState<any>(null);
  // Swallowed before: if the profile call failed the whole screen said "Loading…"
  // for ever with no explanation of why the officer's own details never arrived.
  const [profileErr, setProfileErr] = useState<string | null>(null);
  useEffect(() => { api.meProfile().then((r) => setProfile(r.employee || false)).catch((e: any) => setProfileErr(String(e.message || e))); }, []);

  /* ---- A GREETING IS NOT A HEADING -----------------------------------------
   * The tab argument here was `Hi, <first name>`, so this screen's only <h1>
   * said "Hi, Gloria" and the document title said "Hi, Gloria, My Workspace,
   * LGERP". A heading is how a screen-reader user finds out where they are, and
   * that one answers a different question: it changes with whoever signed in,
   * it reads differently for every officer, and it names none of the six panels
   * it sits above. WCAG 2.4.6 Headings and Labels (AA), and 2.4.2 Page Titled
   * (A) for the browser tab text composed from it.
   *
   * So the heading is the panel you are on, read from SS_TABS, the same list
   * the tab strip below draws, and the greeting stays exactly where it was
   * drawn, in the same bar, as ordinary text rather than as the screen's name.
   */
  const label = (SS_TABS.find((x) => x.key === tab) || SS_TABS[0]).label;
  const panel = (key: string) => {
    if (key === 'roster') return <MyRoster />;
    if (key === 'quick') return <QuickEntry />;
    if (key === 'field') return <FieldTime />;
    if (key === 'pool') return <MyPoolVehicles />;
    if (key === 'timesheets') return <><MyFlexi /><MyCrewEntries /><MyTimesheets /></>;
    if (key === 'payslips') return <MyPayslips />;
    if (key === 'forms') return <><MyLeave /><MyForms /></>;
    if (key === 'reviews') return <MyReviews />;
    if (key === 'it') return <MyItHelp />;
    if (key === 'grants') return <MyGrantAssessments />;
    if (key === 'rooms') return <MyRoomBookings />;
    if (key === 'sign') return <DocumentsToSign />;
    if (key === 'exports') return <ExportRequestsScreen embedded />;
    /* The overview's own cards navigate between the panels — "3 timesheets to
       submit" opens Timesheets — which is why the strip is CONTROLLED here. A
       strip holding its own selection would have been left pointing at the
       overview while another panel was on the screen. */
    return <Overview profile={profile} onGo={setTab} />;
  };
  const greeting = profile?.name ? `Hi, ${profile.preferredName || profile.name.split(' ')[0]}` : '';

  return (
    <div className="lg-screen lg-app">
      <ScreenTitleBar {...moduleHeader('My Workspace', label)}>
        {greeting && <span className="lg-fs-base lg-fw-600 lg-self-service-workspace__text">{greeting}</span>}
      </ScreenTitleBar>
      <div className="lg-p-5">
        {profileErr && <div className="lg-err lg-mb-3" role="alert">Your staff profile could not be loaded. {profileErr}</div>}
        {/* No linked staff record (crm-2026-11-05c). `false` rather than null,
            so "not linked" is told apart from "still loading". */}
        {profile === false && <div className="lg-p-4 lg-mb-3 lg-fs-base lg-self-service-workspace__box" role="status">
          <b>Your sign-in is not linked to a staff record yet.</b> My Workspace shows your own payslips, leave, roster and reviews once it is.
          An administrator can link it in Administration &gt; Users &amp; Roles, by editing your user and choosing your Staff record.</div>}
        {/* The shared tab strip rather than a row of plain buttons. CONTROLLED,
            because the overview's own cards navigate here ("3 timesheets to
            submit" opens Timesheets) and a strip that held its own selection
            would have been left pointing at the overview while another panel
            was on the screen. */}
        <ScreenTabs remember="myworkspace" value={tab} onChange={setTab}
          tabs={SS_TABS.map((x) => ({ key: x.key, label: x.label, render: () => panel(x.key) }))} />
      </div>
    </div>
  );
}

// ============================================================= OVERVIEW
// Acting Details — nominate a colleague to act in your place for a date range.
function ActingCard({ profile }: { profile: any }) {
  const [cols, setCols] = useState<any[]>([]);
  const [f, setF] = useState<any>({ actingEmployeeId: '', actingFrom: '', actingTo: '' });
  const [editing, setEditing] = useState(false);
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     Five panels on this one screen each held their own `msg`; the acting-officer
     panel timed it at 3 seconds, the only 3 in the product and the shortest of
     the nine different lengths of time the same kind of sentence was shown for.
     The other four cleared it never at all, so a green sentence outlived the
     save it described for the rest of the session. */
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-2');
  // The colleague picker. Swallowed before, so a failure left the list showing
  // only "— None —" and it read as the council having nobody to nominate.
  useEffect(() => { api.meColleagues().then(setCols).catch((e: any) => setErr(String(e.message || e))); }, []);
  useEffect(() => { if (profile) setF({ actingEmployeeId: profile.actingEmployeeId || '', actingFrom: (profile.actingFrom || '').slice(0, 10), actingTo: (profile.actingTo || '').slice(0, 10) }); }, [profile]);
  const current = profile?.actingEmployeeId ? { name: profile.actingName, from: profile.actingFrom, to: profile.actingTo } : null;
  async function save() {
    setBusy(true); setErr(null);
    try { await api.meSetActing(f); setFlash('Acting details saved.'); setEditing(false); if (profile) { profile.actingEmployeeId = f.actingEmployeeId || null; profile.actingName = cols.find((c) => c.id === f.actingEmployeeId)?.name || null; profile.actingFrom = f.actingFrom || null; profile.actingTo = f.actingTo || null; } }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <div className="lg-mt-5 lg-p-4 lg-self-service-workspace__acting-card-box">
      <div className="lg-flex lg-items-center lg-justify-between lg-mb-2">
        <div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-self-service-workspace__acting-card-box-2">Acting details</div>
        {!editing && <button className="lg-btn--sm" onClick={() => setEditing(true)}>{current ? 'Change' : 'Set acting staff member'}</button>}
      </div>
      {flashRegion}
      {err && <div className="lg-err lg-mb-2" role="alert">{err}</div>}
      {!editing ? (
        current
          ? <div className="lg-fs-base"><b>{current.name}</b> is acting for you{current.from || current.to ? ` from ${current.from ? fmtDate(current.from) : '—'} to ${current.to ? fmtDate(current.to) : '—'}` : ''}.</div>
          : <div className="lg-fs-md lg-text-muted">No acting staff member nominated. Set one to have a colleague cover for you (e.g. while you're on leave).</div>
      ) : (
        <div>
          <div className="lg-flex lg-gap-3 lg-wrap">
            <div className="lg-self-service-workspace__div-i1"><label className="lg-block lg-self-service-workspace__acting-card-lbl">Acting staff member</label>
              <select aria-label="Acting staff member" className="lg-input" value={f.actingEmployeeId} onChange={(e) => setF({ ...f, actingEmployeeId: e.target.value })}>
                <option value="">— None —</option>
                {cols.map((c) => <option key={c.id} value={c.id}>{c.name}{c.positionTitle ? ` · ${c.positionTitle}` : ''}</option>)}
              </select>
            </div>
            <div className="lg-self-service-workspace__acting-card-box-3"><label className="lg-block lg-self-service-workspace__acting-card-lbl">Acting from</label><DateInput aria-label="Acting from" type="date" className="lg-input" value={f.actingFrom} disabled={!f.actingEmployeeId} onChange={(e) => setF({ ...f, actingFrom: e.target.value })} /></div>
            <div className="lg-self-service-workspace__acting-card-box-3"><label className="lg-block lg-self-service-workspace__acting-card-lbl">Acting to</label><DateInput aria-label="Acting to" type="date" className="lg-input" value={f.actingTo} disabled={!f.actingEmployeeId} onChange={(e) => setF({ ...f, actingTo: e.target.value })} /></div>
          </div>
          <div className="lg-flex lg-gap-2 lg-mt-3">
            <button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
            <button className="lg-btn--ghost" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

function Overview({ profile, onGo }: { profile: any; onGo: (t: string) => void }) {
  const [sum, setSum] = useState<any>(null);
  // Swallowed before: every tile fell back to an em dash and looked like a staff
  // member with no shifts, no payslips and no reviews rather than a failed load.
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.meSummary().then(setSum).catch((e: any) => setErr(String(e.message || e))); }, []);
  return (
    <div>
      {err && <div className="lg-err lg-mb-3" role="alert">Your summary could not be loaded, so the counts below are not showing. {err}</div>}
      {/* profile card */}
      <div className="lg-flex lg-gap-4 lg-items-center lg-p-5 lg-mb-5 lg-self-service-workspace__overview-box">
        <div className="lg-text-white lg-flex lg-items-center lg-justify-center lg-fs-2xl lg-fw-800 lg-self-service-workspace__overview-box-2">
          {(profile?.name || '?').split(' ').map((s: string) => s[0]).slice(0, 2).join('').toUpperCase()}
        </div>
        <div className="lg-flex-1">
          <div className="lg-fs-xl lg-fw-800">{profile === false ? 'No staff record linked' : (profile?.name || 'Loading…')}</div>
          <div className="lg-text-muted lg-fs-base">{profile?.positionTitle || ''}{profile?.unitName ? ` · ${profile.unitName}` : ''}</div>
          <div className="lg-text-muted lg-fs-md lg-mt-1">
            {profile?.employeeNumber ? `#${profile.employeeNumber}` : ''}
            {profile?.grade ? ` · ${/grade/i.test(String(profile.grade)) ? '' : 'Grade '}${profile.grade}${profile.step ? ` Step ${profile.step}` : ''}` : ''}
            {profile?.managerName ? ` · Reports to ${profile.managerName}` : (profile?.managerPosition ? ` · Reports to ${profile.managerPosition}` : '')}
          </div>
        </div>
        <div className="lg-text-right lg-fs-md lg-text-muted">
          {profile?.email && <div>{profile.email}</div>}
          {profile?.phone && <div>{profile.phone}</div>}
          {profile?.startDate && <div>Started {fmtDate(profile.startDate)}</div>}
        </div>
      </div>

      {/* stat tiles */}
      <div className="lg-grid lg-gap-3 lg-self-service-workspace__div-i2">
        <Tile label="Upcoming shifts" value={sum?.upcomingShifts ?? '—'} onClick={() => onGo('roster')} />
        <Tile label="Payslips" value={sum?.payslips ?? '—'} onClick={() => onGo('payslips')} />
        <Tile label="Open forms / leave" value={sum?.openForms ?? '—'} accent={sum?.openForms ? 'var(--lg-amber-750)' : undefined} onClick={() => onGo('forms')} />
        <Tile label="Performance reviews" value={sum?.reviews ?? '—'} onClick={() => onGo('reviews')} />
      </div>

      {profile !== false && <ActingCard profile={profile} />}

      {sum?.nextShift && (
        <div className="lg-mt-5 lg-p-4 lg-self-service-workspace__acting-card-box">
          <div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-mb-2 lg-self-service-workspace__acting-card-box-2">Your next shift</div>
          <div className="lg-fs-lg lg-fw-700">
            {fmtDate(sum.nextShift.workDate)} · {minToTime(sum.nextShift.startMin)}–{minToTime(sum.nextShift.endMin)}
          </div>
          <div className="lg-text-muted lg-fs-md lg-mt-1">{sum.nextShift.role || ''}{sum.nextShift.location ? ` · ${sum.nextShift.location}` : ''}</div>
        </div>
      )}
    </div>
  );
}

/** A clickable tile was a `<div onClick>`, so the four shortcuts into My Roster,
 *  My Payslips, My Forms and My Reviews were mouse-only (WCAG 2.1.1, Level A).
 *  A flush <button> when it does something, a plain div when it does not. */
function Tile({ label, value, accent, onClick }: { label: string; value: any; accent?: string; onClick?: () => void }) {
  const inner = <>
    <span className="lg-block lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-self-service-workspace__acting-card-box-2">{label}</span>
    <span className="lg-block lg-fw-800 lg-mt-1 lg-tabular lg-self-service-workspace__tile-text lg-self-service-workspace__span-i3" style={cssVars({ '--lg-self-service-workspace-i3-color': cssPx(accent || BRAND) })}>{value}</span>
  </>;
  if (!onClick) return <div className="lg-block lg-self-service-workspace__tile-box lg-self-service-workspace__tile-box-2">{inner}</div>;
  return <button type="button" onClick={onClick} className="lg-pointer lg-block lg-self-service-workspace__tile-box lg-self-service-workspace__tile-btn">{inner}</button>;
}

// ============================================================= MY ROSTER
const timeToMin = (s: string) => { if (!s) return null; const [h, m] = s.split(':').map(Number); return h * 60 + (m || 0); };
function MyRoster() {
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [editing, setEditing] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const { ask, node: confirmNode } = useConfirm();
  const load = () => api.meRoster().then(setData).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  async function save(dto: any) {
    setBusy(true); setErr(null);
    try { await api.meSaveShift(dto); setEditing(null); setFlash(dto.id ? 'Shift updated.' : 'Shift added.'); load(); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  async function remove(id: string) {
    if (await ask({
      title: 'Remove this shift?',
      consequence: 'The draft shift is deleted from your roster and your manager will not see it. You can add it again, but the times, role, location and note you typed are not kept.',
      confirmLabel: 'Remove the shift',
      danger: true,
    }) === null) return;
    setBusy(true); setErr(null);
    try { await api.meDeleteShift(id); setFlash('Shift removed.'); load(); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  const shifts: any[] = data?.shifts || [];
  return (
    <div>
      {confirmNode}
      <div className="lg-flex lg-items-center lg-mb-3">
        <div className="lg-fs-md lg-text-muted">Add or adjust your own shifts. New shifts are saved as <b>draft</b> for your manager to publish; shifts your manager has published are read-only.</div>
        <button className="lg-btn lg-ml-auto" onClick={() => setEditing({ workDate: new Date().toISOString().slice(0, 10), startMin: 480, endMin: 960, breakMin: 30, role: '', location: '', note: '' })}>+ Add shift</button>
      </div>
      {flashRegion}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {!data ? <div className="lg-text-muted">Loading…</div> : shifts.length === 0 ? <Empty text="No shifts yet — add one to get started." /> : (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Time</th><th className="lg-th--last">Hours</th><th className="lg-th--last">Role</th><th className="lg-th--last">Location</th><th className="lg-th--last">Status</th><th className="lg-th--last"></th></tr></thead>
          <tbody>
            {shifts.map((s) => (
              <tr key={s.id}>
                <td className="lg-td">{fmtDate(s.workDate)}</td>
                <td className="lg-td">{minToTime(s.startMin)}–{minToTime(s.endMin)}</td>
                <td className="lg-td lg-tabular">{hrs(s.hours)}</td>
                <td className="lg-td">{s.role || '—'}</td>
                <td className="lg-td">{s.location || '—'}</td>
                <td className="lg-td">{statusChip(s.status)}</td>
                <td className="lg-td lg-text-right lg-nowrap">
                  {s.status === 'draft'
                    ? <>
                        <button className="lg-btn--ghost" onClick={() => setEditing({ ...s })}>Edit</button>
                        <button className="lg-btn--ghost lg-ml-2 lg-self-service-workspace__button-i4" disabled={busy} onClick={() => remove(s.id)}>Remove</button>
                      </>
                    : <span className="lg-text-muted lg-fs-sm">published</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editing && <ShiftEditor shift={editing} busy={busy} onClose={() => setEditing(null)} onSave={save} error={err} />}
    </div>
  );
}
/* `error` is passed in because a refused save keeps this editor OPEN, and the
   only place the refusal was rendered was a banner on My Roster BEHIND the
   overlay: the staff member pressed Save, nothing visible happened, and the
   shift was never written. The message belongs in the dialog still asking. */
function ShiftEditor({ shift, busy, onClose, onSave, error }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [f, setF] = useState<any>({ id: shift.id, workDate: shift.workDate, startTime: minToTime(shift.startMin), endTime: minToTime(shift.endMin), breakMin: shift.breakMin ?? 30, role: shift.role || '', location: shift.location || '', note: shift.note || '' });
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-self-service-workspace__shift-editor-box" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-self-service-workspace__shift-editor-heading">{f.id ? 'Edit shift' : 'Add shift'}</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
        <div className="lg-drawer-body">
          {error && <div className="lg-err lg-mb-3" role="alert">{error}</div>}
          <div className="lg-field"><label className="lg-block lg-self-service-workspace__acting-card-lbl">Date</label><DateInput aria-label="Date" type="date" className="lg-input" value={f.workDate} onChange={(e) => set('workDate', e.target.value)} /></div>
          <div className="lg-flex lg-gap-3">
            <div className="lg-field lg-flex-1"><label className="lg-block lg-self-service-workspace__acting-card-lbl">Start</label><input aria-label="Start" type="time" className="lg-input" value={f.startTime} onChange={(e) => set('startTime', e.target.value)} /></div>
            <div className="lg-field lg-flex-1"><label className="lg-block lg-self-service-workspace__acting-card-lbl">Finish</label><input aria-label="Finish" type="time" className="lg-input" value={f.endTime} onChange={(e) => set('endTime', e.target.value)} /></div>
            <div className="lg-field lg-self-service-workspace__shift-editor-box-2"><label className="lg-block lg-self-service-workspace__acting-card-lbl">Break (min)</label><input aria-label="Break (min)" type="number" className="lg-input" value={f.breakMin} onChange={(e) => set('breakMin', e.target.value)} /></div>
          </div>
          <div className="lg-field"><label className="lg-block lg-self-service-workspace__acting-card-lbl">Role / task</label><input aria-label="Role / task" className="lg-input" value={f.role} onChange={(e) => set('role', e.target.value)} /></div>
          <div className="lg-field"><label className="lg-block lg-self-service-workspace__acting-card-lbl">Location</label><input aria-label="Location" className="lg-input" value={f.location} onChange={(e) => set('location', e.target.value)} /></div>
          <div className="lg-field"><label className="lg-block lg-self-service-workspace__acting-card-lbl">Note</label><input aria-label="Note" className="lg-input" value={f.note} onChange={(e) => set('note', e.target.value)} /></div>
        </div>
        <div className="lg-drawer-foot">
          <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
          <button className={`lg-btn ${(busy) ? 'lg-self-service-workspace__button-i5--v1a' : 'lg-self-service-workspace__button-i5--v1b'}`} disabled={busy} onClick={() => onSave({ id: f.id, workDate: f.workDate, startMin: timeToMin(f.startTime), endMin: timeToMin(f.endTime), breakMin: Number(f.breakMin) || 0, role: f.role || null, location: f.location || null, note: f.note || null })}>{f.id ? 'Save shift' : 'Add shift'}</button>
        </div>
      </div>
    </div>
  );
}

// ============================================================= MY TIMESHEETS
function MyTimesheets() {
  const [list, setList] = useState<any[] | null>(null);
  const [selId, setSelId] = useState<string | null>(null);
  const [sheet, setSheet] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [busy, setBusy] = useState(false);
  const { ask, node: confirmNode } = useConfirm();
  const loadList = (keep?: string) => api.meTimesheets().then((rs) => { setList(rs); setSelId((cur) => keep || (cur && rs.some((r) => r.id === cur) ? cur : (rs[0]?.id || null))); }).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { loadList(); }, []);
  useEffect(() => { if (selId) api.meTimesheet(selId).then(setSheet).catch((e) => setErr(String(e.message || e))); else setSheet(null); }, [selId]);
  function sunday() { const d = new Date(); const diff = d.getDay() === 0 ? 0 : 7 - d.getDay(); d.setDate(d.getDate() + diff); return d.toISOString().slice(0, 10); }
  async function startWeek() {
    setBusy(true); setErr(null);
    try { const r = await api.meCreateTimesheet({ weekEnding: sunday() }); await loadList(r.id); setFlash('Timesheet started for this week.'); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  async function saveEntry(dto: any) {
    if (!selId) return; setBusy(true); setErr(null);
    try { await api.meSaveEntry(selId, dto); const s = await api.meTimesheet(selId); setSheet(s); loadList(selId); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  async function submit() {
    if (!selId) return;
    if (await ask({
      title: 'Submit this timesheet for approval?',
      consequence: 'The week goes to your manager and the hours become read-only, so you cannot change an entry while it sits with them. If they send it back you can edit it and submit it again.',
      confirmLabel: 'Submit the timesheet',
    }) === null) return;
    setBusy(true); setErr(null);
    try { await api.meSubmitTimesheet(selId); const s = await api.meTimesheet(selId); setSheet(s); loadList(selId); setFlash('Timesheet submitted for approval.'); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  const editable = sheet && (sheet.status === 'draft' || sheet.status === 'rejected');
  return (
    <div>
      {confirmNode}
      <div className="lg-flex lg-items-center lg-gap-3 lg-mb-3 lg-wrap">
        {list && list.length > 0 && (
          <select aria-label="Timesheet week" className="lg-input lg-mb-0 lg-self-service-workspace__my-timesheets-select" value={selId || ''} onChange={(e) => setSelId(e.target.value)}>
            {list.map((t) => <option key={t.id} value={t.id}>Week ending {fmtDate(t.weekEnding)} — {t.status}</option>)}
          </select>
        )}
        <button className="lg-btn lg-ml-auto" disabled={busy} onClick={startWeek}>+ Start this week</button>
      </div>
      {flashRegion}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {/* The `&& !msg` that used to be here suppressed the empty state whenever a
          confirmation was showing, and this panel's confirmation was never
          cleared, so one action hid "No timesheets yet" for the rest of the
          session. An empty list is an empty list; the sentence says so. */}
      {list && list.length === 0 && <Empty text="No timesheets yet — start this week to record your hours." />}
      {sheet && (
        <div>
          <div className="lg-flex lg-items-center lg-mb-2">
            <div className="lg-fw-700">Week ending {fmtDate(sheet.weekEnding)} {statusChip(sheet.status)}</div>
            <div className="lg-ml-auto lg-flex lg-gap-2">
              {editable && <button className="lg-btn--ghost" disabled={busy} onClick={() => saveEntry({ workDate: sheet.weekEnding, startMin: 540, endMin: 1020, breakMin: 30 })}>+ Add day</button>}
              {editable && <button className="lg-btn" disabled={busy} onClick={submit}>Submit for approval</button>}
            </div>
          </div>
          {/* This delete had NO catch. A refused removal (an already-submitted
              timesheet, a lost session) threw into an unhandled rejection: the
              row stayed on screen, nothing was said, and the staff member was
              left believing the day had been removed. */}
          <TimesheetEntries sheet={sheet} editable={!!editable} busy={busy} onSave={saveEntry} onDelete={async (eid: string) => {
            if (!selId) return;
            setBusy(true); setErr(null);
            try { await api.meDeleteEntry(selId, eid); const s = await api.meTimesheet(selId); setSheet(s); loadList(selId); }
            catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
          }} />
        </div>
      )}
    </div>
  );
}
function TimesheetEntries({ sheet, editable, busy, onSave, onDelete }: any) {
  const entries: any[] = sheet.entries || [];
  if (entries.length === 0) return <Empty text={editable ? 'No days recorded yet — use “Add day”.' : 'No days recorded.'} />;
  return (
    <table className="lg-table">
      <thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Start</th><th className="lg-th--last">Finish</th><th className="lg-th--last">Break</th><th className="lg-th--last">Note</th>{editable && <th className="lg-th--last"></th>}</tr></thead>
      <tbody>
        {entries.map((e) => <EntryRow key={e.id} entry={e} editable={editable} busy={busy} onSave={onSave} onDelete={onDelete} />)}
      </tbody>
    </table>
  );
}
function EntryRow({ entry, editable, busy, onSave, onDelete }: any) {
  const [st, setSt] = useState(minToTime(entry.startMin));
  const [en, setEn] = useState(minToTime(entry.endMin));
  const [br, setBr] = useState(entry.breakMin ?? 30);
  const [note, setNote] = useState(entry.note || '');
  useEffect(() => { setSt(minToTime(entry.startMin)); setEn(minToTime(entry.endMin)); setBr(entry.breakMin ?? 30); setNote(entry.note || ''); }, [entry.id]);
  const commit = () => onSave({ id: entry.id, workDate: entry.workDate, startMin: timeToMin(st), endMin: timeToMin(en), breakMin: Number(br) || 0, note });
  if (!editable) return (
    <tr><td className="lg-td">{fmtDate(entry.workDate)}</td><td className="lg-td">{minToTime(entry.startMin)}</td><td className="lg-td">{minToTime(entry.endMin)}</td><td className="lg-td">{entry.breakMin || 0}m</td><td className="lg-td">{entry.note || ''}</td></tr>
  );
  return (
    <tr>
      <td className="lg-td">{fmtDate(entry.workDate)}</td>
      <td className="lg-td"><input type="time" aria-label={`Start, ${fmtDate(entry.workDate)}`} className="lg-input lg-self-service-workspace__entry-row-inp" value={st} onChange={(e) => setSt(e.target.value)} onBlur={commit} /></td>
      <td className="lg-td"><input type="time" aria-label={`Finish, ${fmtDate(entry.workDate)}`} className="lg-input lg-self-service-workspace__entry-row-inp" value={en} onChange={(e) => setEn(e.target.value)} onBlur={commit} /></td>
      <td className="lg-td"><input type="number" aria-label={`Break minutes, ${fmtDate(entry.workDate)}`} className="lg-input lg-self-service-workspace__entry-row-inp lg-self-service-workspace__entry-row-input" value={br} onChange={(e) => setBr(e.target.value)} onBlur={commit} /></td>
      <td className="lg-td"><input aria-label={`Note, ${fmtDate(entry.workDate)}`} className="lg-input lg-self-service-workspace__entry-row-inp lg-self-service-workspace__entry-row-input-2" value={note} onChange={(e) => setNote(e.target.value)} onBlur={commit} placeholder="—" /></td>
      <td className="lg-text-right lg-td"><button className="lg-btn--ghost lg-self-service-workspace__button-i4" disabled={busy} onClick={() => onDelete(entry.id)}>Remove</button></td>
    </tr>
  );
}

// ============================================================= MY PAYSLIPS
function MyPayslips() {
  const [list, setList] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<any | null>(null);
  const [portal, setPortal] = useState<any>(null);
  useEffect(() => { api.mePayslips().then((r) => setList(r.payslips || [])).catch((e) => setErr(String(e.message || e))); api.mePayslipPortal().then(setPortal).catch(() => undefined); }, []);
  /* WF-A8: when pay is calculated in another system, payslips live there. */
  if (portal?.external) return <div className="lg-fs-base">Your pay is calculated in {portal.system || 'the council\'s payroll system'}.{portal.url ? <> Your payslips are in its portal: <a href={portal.url} target="_blank" rel="noopener noreferrer">open your payslips</a>.</> : ' Ask the payroll team where to find your payslips.'}</div>;
  if (err) return <div className="lg-err" role="alert">{err}</div>;
  if (!list) return <div className="lg-text-muted">Loading…</div>;
  if (list.length === 0) return <Empty text="No payslips yet. They appear here once a pay run that includes you is approved." />;
  return (
    <>
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Pay period</th><th className="lg-th--last">Reference</th><th className="lg-th--last lg-text-right">Gross</th><th className="lg-th--last lg-text-right">Tax</th><th className="lg-th--last lg-text-right">Super</th><th className="lg-th--last lg-text-right">Net</th><th className="lg-th--last"></th></tr></thead>
        <tbody>
          {list.map((p) => (
            <tr key={p.id}>
              <td className="lg-td">{fmtDate(p.periodStart)} – {fmtDate(p.periodEnd)}</td>
              <td className="lg-td">{p.reference || '—'}</td>
              <td className="lg-td lg-text-right lg-tabular">{money(p.gross)}</td>
              <td className="lg-td lg-text-right lg-tabular">{money(p.deductions)}</td>
              <td className="lg-td lg-text-right lg-tabular">{money(p.superAmount)}</td>
              <td className="lg-td lg-text-right lg-fw-700 lg-tabular">{money(p.net)}</td>
              <td className="lg-td"><button className="lg-btn--ghost" onClick={() => setOpen(p)}>View</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      {open && <PayslipModal id={open.id} head={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function PayslipModal({ id, head, onClose }: { id: string; head: any; onClose: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [slip, setSlip] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.mePayslip(id).then((r) => setSlip(r.payslip)).catch((e) => setErr(String(e.message || e))); }, [id]);
  const lines: any[] = slip?.lines || [];
  const earnings = lines.filter((l) => l.category === 'earning');
  const deds = lines.filter((l) => l.category === 'deduction');
  const supers = lines.filter((l) => l.category === 'super');
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-self-service-workspace__payslip-modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-self-service-workspace__shift-editor-heading">Payslip · {head.reference || ''}</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
        <div className="lg-drawer-body">
          {err && <div className="lg-err" role="alert">{err}</div>}
          <div className="lg-text-muted lg-mb-4">{fmtDate(head.periodStart)} – {fmtDate(head.periodEnd)}</div>
          {!slip && !err && <div className="lg-text-muted">Loading…</div>}
          {slip && (
            <>
              <LineGroup title="Earnings" lines={earnings} />
              {deds.length > 0 && <LineGroup title="Deductions / tax" lines={deds} />}
              {supers.length > 0 && <LineGroup title="Superannuation" lines={supers} />}
              <div className="lg-mt-3 lg-pt-3 lg-flex lg-justify-between lg-fs-lg lg-fw-800 lg-self-service-workspace__payslip-modal-box-2">
                <span>Net pay</span><span className="lg-text-brand">{money(slip.net)}</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
function LineGroup({ title, lines }: { title: string; lines: any[] }) {
  return (
    <div className="lg-mb-4">
      <div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-mb-2 lg-self-service-workspace__acting-card-box-2">{title}</div>
      <table className="lg-w-full lg-fs-base">
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td className="lg-self-service-workspace__line-group-cell">{l.description}{l.detail ? <span className="lg-text-muted"> — {l.detail}</span> : ''}{l.awardClause ? <StatusChip label={l.awardClause} tone="progress" className="lg-ml-2" /> : ''}</td>
              <td className="lg-text-right lg-tabular lg-self-service-workspace__line-group-cell">{money(l.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
// ============================================================= MY FORMS

/* WF-C5 AND WF-C1: A FIELD-FRIENDLY ENTRY SCREEN. Big controls, short pick
   lists and one column on a phone: today's hours in three taps, the pay period
   at a glance and submitted in one, and a day's leave. Each save is one small
   request, so it works on a slow connection. */

function QuickEntry() {
  const today = new Date().toISOString().slice(0, 10);
  const [date, setDate] = useState(today);
  const [start, setStart] = useState('07:00');
  const [finish, setFinish] = useState('15:30');
  const [brk, setBrk] = useState('30');
  const [period, setPeriod] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.mePayPeriod(date).then(setPeriod).catch((e: any) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, [date]);
  const toMin = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + (m || 0); };
  const run = async (fn: () => Promise<any>, ok: (r: any) => string) => { setBusy(true); setErr(null); setMsg(null); try { const r = await fn(); setMsg(ok(r)); await load(); } catch (e: any) { setErr(String(e.message || e)); } finally { setBusy(false); } };
  const save = () => run(async () => {
    const d = new Date(date + 'T00:00:00Z');
    const we = new Date(d.getTime() + ((7 - d.getUTCDay()) % 7) * 86400000).toISOString().slice(0, 10);
    const t: any = await api.meCreateTimesheet({ weekEnding: we });
    return api.meSaveEntry(t.id, { workDate: date, startMin: toMin(start), endMin: toMin(finish), breakMin: Number(brk) });
  }, () => 'Saved.');
  return (
    <div className="lg-grid lg-gap-3 lg-self-service-workspace__quick-entry-box">
      {msg && <div role="status" className="lg-fs-lg">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-fs-lg">Day<DateInput type="date" className="lg-input lg-self-service-workspace__dateinput-i6" wrapClassName="lg-date-input--fill lg-self-service-workspace__dateinput-wrap-i6" value={date} onChange={(e) => setDate(e.target.value)} /></label>
      <div className="lg-grid lg-gap-3 lg-self-service-workspace__div-i7">
        <label className="lg-fs-lg">Start<input type="time" className="lg-input lg-self-service-workspace__big" value={start} onChange={(e) => setStart(e.target.value)} /></label>
        <label className="lg-fs-lg">Finish<input type="time" className="lg-input lg-self-service-workspace__big" value={finish} onChange={(e) => setFinish(e.target.value)} /></label>
      </div>
      <label className="lg-fs-lg">Break<select className="lg-input lg-self-service-workspace__big" value={brk} onChange={(e) => setBrk(e.target.value)}>{['0', '15', '30', '45', '60'].map((m) => <option key={m} value={m}>{m === '0' ? 'No break' : `${m} minutes`}</option>)}</select></label>
      <button type="button" className="lg-btn lg-self-service-workspace__big" disabled={busy} onClick={save}>Save the day</button>
      {period && <div className="lg-p-3 lg-self-service-workspace__quick-entry-box-2">
        <div className="lg-fs-lg lg-fw-600">Pay period {fmtDate(period.from)} to {fmtDate(period.to)}{period.payDate ? `, paid ${fmtDate(period.payDate)}` : ''}</div>
        {period.weeks.map((w: any) => <div key={w.weekEnding} className="lg-fs-lg lg-self-service-workspace__quick-entry-box-3">Week ending {fmtDate(w.weekEnding)}: {w.hours} hours, {w.status}</div>)}
        <div className="lg-fs-lg lg-self-service-workspace__quick-entry-box-4">Total {period.totalHours} hours</div>
        {period.locked ? <div className="lg-text-muted">This period has gone to payroll.</div> :
          <button type="button" className="lg-btn lg-self-service-workspace__big" disabled={busy} onClick={() => run(() => api.meSubmitPayPeriod(date), (r) => r.results.map((x: any) => `Week ending ${fmtDate(x.weekEnding)}: ${x.result}${x.reason ? ` (${x.reason})` : ''}`).join('. '))}>Submit the pay period</button>}
      </div>}
    </div>
  );
}

/* WF-B6: my flexi balance. */
function MyFlexi() {
  const [b, setB] = useState<any>(null);
  useEffect(() => { api.meFlexi().then(setB).catch(() => undefined); }, []);
  if (!b?.onScheme) return null;
  return (
    <section className="lg-mb-4 lg-fs-base" aria-label="My flexi">
      <h2 className="lg-fs-lg lg-self-service-workspace__my-flexi-heading">My flexi</h2>
      <div><strong>{b.balance} hours</strong> at {fmtDate(b.asAt)}, in the period {fmtDate(b.period.start)} to {fmtDate(b.period.end)}. Worked {b.worked} of {b.expected} hours expected, opening {b.opening}.</div>
      <div className="lg-text-muted">Hours count between {b.bandwidth}. Core hours are {b.coreHours}{b.coreMissed.length ? `; missed on ${b.coreMissed.map((d: string) => fmtDate(d)).join(', ')}` : ''}. Flexi days taken {b.flexiDaysTaken} of {b.flexiDaysAllowed}. Up to {b.carryOverMax} hours carry over.</div>
    </section>
  );
}

/* WF-C4: hours a supervisor entered for me, to confirm or dispute. */
function MyCrewEntries() {
  const [list, setList] = useState<any[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.meCrewEntries().then(setList).catch(() => undefined);
  useEffect(() => { load(); }, []);
  const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const answer = async (id: string, response: string) => { setErr(null); try { await api.meCrewResponse(id, { response, note: notes[id] || '' }); await load(); } catch (e: any) { setErr(String(e.message || e)); } };
  if (!list.length) return null;
  return (
    <section className="lg-mb-5" aria-label="Hours entered for you">
      <h2 className="lg-fs-lg lg-self-service-workspace__my-flexi-heading">Hours entered for you</h2>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <table className="lg-table"><thead><tr>{['Date', 'Hours', 'Work', 'Entered by', 'Your answer', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{list.map((x) => <tr key={x.id}><td className="lg-td">{fmtDate(x.workDate)}</td><td className="lg-td">{hm(x.startMin)} to {hm(x.endMin)}</td><td className="lg-td">{x.workType || ''} {x.location || ''}</td><td className="lg-td">{x.enteredBy || ''}</td>
          <td className="lg-td">{x.response || 'Not answered'}{x.note ? ` (${x.note})` : ''}</td>
          <td className="lg-td"><button type="button" className="lg-btn--ghost" onClick={() => answer(x.id, 'confirmed')}>Confirm</button>{' '}
            <input aria-label="What is wrong" placeholder="What is wrong" className="lg-input lg-self-service-workspace__my-crew-entries-input" value={notes[x.id] || ''} onChange={(e) => setNotes({ ...notes, [x.id]: e.target.value })} />{' '}
            <button type="button" className="lg-btn--ghost" onClick={() => answer(x.id, 'disputed')}>Dispute</button></td></tr>)}</tbody></table>
    </section>
  );
}

/* WP08.18: a real leave request against a balance. Approving it moves the
   balance and the pay run pays it; the form-based requests below stay for
   anything that is not leave. */
function MyLeave() {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [f, setF] = useState<any>({ leaveTypeId: '', startDate: '', endDate: '', hours: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-2');
  const load = () => api.meLeave().then(setD).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  /* WF-D6: the balance projected to the start of the leave, with the accruals still to come. */
  const [proj, setProj] = useState<any>(null);
  useEffect(() => { if (!f.leaveTypeId || !f.startDate) { setProj(null); return; } api.meLeaveProjection(f.leaveTypeId, f.startDate).then(setProj).catch(() => setProj(null)); }, [f.leaveTypeId, f.startDate]);
  const run = async (fn: () => Promise<any>, ok: string) => { setBusy(true); setErr(null); try { await fn(); setFlash(ok); await load(); } catch (e: any) { setErr(String(e.message || e)); } finally { setBusy(false); } };
  if (!d) return err ? <div className="lg-err" role="alert">{err}</div> : null;
  if (!d.employeeId) return null;
  return (
    <section className="lg-mb-6" aria-label="My leave">
      <h2 className="lg-fs-lg lg-self-service-workspace__my-flexi-heading">My leave</h2>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <table className="lg-table"><thead><tr>{['Leave', 'Balance (hours)', 'As at'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{d.balances.filter((b: any) => Number(b.balanceHours) !== 0 || b.isLiability).map((b: any) => <tr key={b.leaveTypeId}><td className="lg-td">{b.name}</td><td className="lg-td">{Number(b.balanceHours).toFixed(2)}</td><td className="lg-td">{b.asAt ? fmtDate(b.asAt) : ''}</td></tr>)}</tbody></table>
      <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-3">
        <label className="lg-label">Leave type<select className="lg-input" value={f.leaveTypeId} onChange={(e) => setF({ ...f, leaveTypeId: e.target.value })}><option value="">Choose…</option>{d.types.filter((t: any) => t.isActive !== false).map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
        <label className="lg-label">From<DateInput type="date" className="lg-input" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></label>
        <label className="lg-label">To<DateInput type="date" className="lg-input" value={f.endDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></label>
        <label className="lg-label">Hours<input type="number" className="lg-input lg-self-service-workspace__my-leave-input" value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value })} /></label>
        <label className="lg-label">Reason<input className="lg-input" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>
        <button type="button" className="lg-btn" disabled={busy} onClick={() => run(() => api.meRequestLeave({ ...f, hours: Number(f.hours) }), 'Leave request sent for approval.')}>Request leave</button>
      </div>
      {proj && <div className="lg-fs-md lg-text-muted lg-mt-2">By {fmtDate(proj.date)} your {proj.leaveType} balance will be about {proj.projected.toFixed(2)} hours{proj.accrualsToCome.length ? `, with ${proj.accrualsToCome.length} more month(s) of accrual` : ''}{proj.pendingHours ? `, or ${proj.projectedIfPendingApproved.toFixed(2)} if the requests still waiting are approved` : ''}.</div>}
      {d.requests.length > 0 && <table className="lg-table lg-mt-3"><thead><tr>{['Reference', 'Leave', 'Dates', 'Hours', 'Status', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{d.requests.map((r: any) => <tr key={r.id}><td className="lg-td">{r.reference}</td><td className="lg-td">{r.leaveTypeName || r.leaveType || ''}</td><td className="lg-td">{fmtDate(r.startDate)} to {fmtDate(r.endDate)}</td><td className="lg-td">{r.hours}</td><td className="lg-td">{r.status}</td>
          <td className="lg-td">{r.status === 'submitted' && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => run(() => api.meWithdrawLeave(r.id), 'Leave request withdrawn.')}>Withdraw</button>}</td></tr>)}</tbody></table>}
    </section>
  );
}

function MyForms() {
  const [list, setList] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const { ask, node: confirmNode } = useConfirm();
  const load = () => api.meForms().then((r) => setList(r.forms || [])).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  async function withdraw(id: string) {
    if (await ask({
      title: 'Withdraw this request?',
      consequence: 'The request is taken back from your manager and will not be approved. It stays on your list as withdrawn, and if you still need it you have to submit a new request.',
      confirmLabel: 'Withdraw the request',
      danger: true,
    }) === null) return;
    setBusy(true); setErr(null);
    try { await api.meWithdrawForm(id); setFlash('Request withdrawn.'); load(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <div>
      {confirmNode}
      <div className="lg-flex lg-items-center lg-mb-3">
        <div className="lg-fs-md lg-text-muted">Submit a leave request or HR form; it routes to your manager for approval.</div>
        <button className="lg-btn lg-ml-auto" onClick={() => setCreating(true)}>+ New request</button>
      </div>
      {flashRegion}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {!list ? <div className="lg-text-muted">Loading…</div> : list.length === 0 ? <Empty text="No forms or leave requests yet." /> : (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Form</th><th className="lg-th--last">Reference</th><th className="lg-th--last">Submitted</th><th className="lg-th--last">Status</th><th className="lg-th--last"></th></tr></thead>
          <tbody>
            {list.map((f) => (
              <tr key={f.id}>
                <td className="lg-td">{f.formType || '—'}</td>
                <td className="lg-td">{f.reference || '—'}</td>
                <td className="lg-td">{f.createdAt ? fmtDate(String(f.createdAt).slice(0, 10)) : '—'}</td>
                <td className="lg-td">{statusChip(f.status)}</td>
                <td className="lg-td lg-text-right">{f.status === 'submitted' && <button className="lg-btn--ghost lg-self-service-workspace__button-i4" disabled={busy} onClick={() => withdraw(f.id)}>Withdraw</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {creating && <FormRequestModal onClose={() => setCreating(false)} onSaved={() => { setCreating(false); setFlash('Request submitted.'); load(); }} />}
    </div>
  );
}
function FormRequestModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [types, setTypes] = useState<any[]>([]);
  const [typeId, setTypeId] = useState('');
  const [data, setData] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Swallowed before, and this is the list of things you can ask for. A failure
  // left "— Select —" alone in the dropdown and no way to tell that leave types
  // exist but could not be fetched.
  useEffect(() => { api.meFormTypes().then(setTypes).catch((e: any) => setErr(String(e.message || e))); }, []);
  const type = types.find((t) => t.id === typeId);
  const fields: any[] = type?.fields || [];
  async function submit() {
    if (!typeId) { setErr('Choose a form.'); return; }
    for (const f of fields) if (f.required && !data[f.key]) { setErr(`${f.label} is required.`); return; }
    setBusy(true); setErr(null);
    try { await api.meSubmitForm({ formTypeId: typeId, data }); onSaved(); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-self-service-workspace__form-request-modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-self-service-workspace__shift-editor-heading">New request</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
        <div className="lg-drawer-body">
          {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
          <div className="lg-field"><label className="lg-block lg-self-service-workspace__acting-card-lbl">Form / leave type</label>
            <select aria-label="Form / leave type" className="lg-input" value={typeId} onChange={(e) => { setTypeId(e.target.value); setData({}); }}>
              <option value="">— Select —</option>
              {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </div>
          {type?.description && <div className="lg-fs-sm lg-text-muted lg-mb-3">{type.description}</div>}
          {fields.map((f) => (
            <div key={f.key} className="lg-field">
              <label className="lg-block lg-self-service-workspace__acting-card-lbl">{f.label}{f.required && <span className="lg-text-danger"> *</span>}</label>
              {f.type === 'textarea' ? <textarea aria-label={f.label} aria-required={f.required || undefined} className="lg-input lg-self-service-workspace__form-request-modal-textarea" value={data[f.key] || ''} onChange={(e) => setData((d) => ({ ...d, [f.key]: e.target.value }))} />
                : f.type === 'select' ? <select aria-label={f.label} aria-required={f.required || undefined} className="lg-input" value={data[f.key] || ''} onChange={(e) => setData((d) => ({ ...d, [f.key]: e.target.value }))}><option value="">Not set</option>{(f.options || []).map((o: string) => <option key={o} value={o}>{o}</option>)}</select>
                : <input aria-label={f.label} aria-required={f.required || undefined} type={f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text'} className="lg-input" value={data[f.key] || ''} onChange={(e) => setData((d) => ({ ...d, [f.key]: e.target.value }))} />}
            </div>
          ))}
        </div>
        <div className="lg-drawer-foot">
          <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
          <button className={`lg-btn ${(busy) ? 'lg-self-service-workspace__button-i9--v1a' : 'lg-self-service-workspace__button-i9--v1b'}`} disabled={busy} onClick={submit}>Submit request</button>
        </div>
      </div>
    </div>
  );
}

// ============================================================= MY REVIEWS
function MyReviews() {
  const [list, setList] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const load = () => api.meReviews().then((r) => setList(r.reviews || [])).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  if (err) return <div className="lg-err" role="alert">{err}</div>;
  if (!list) return <div className="lg-text-muted">Loading…</div>;
  if (list.length === 0) return <Empty text="No performance reviews yet." />;
  return (
    <div>
      <div className="lg-fs-md lg-text-muted lg-mb-3">Open a review to add your self-assessment, rate your capabilities, update goal progress and sign off.</div>
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Cycle</th><th className="lg-th--last">Type</th><th className="lg-th--last">Rating</th><th className="lg-th--last">Status</th><th className="lg-th--last"></th></tr></thead>
        <tbody>
          {list.map((r) => (
            <tr key={r.id}>
              <td className="lg-td">{r.cycleName || '—'}</td>
              <td className="lg-td">{r.cycleKind ? String(r.cycleKind).replace('_', '-') : '—'}</td>
              <td className="lg-td lg-tabular">{r.overallRating != null ? r.overallRating : '—'}</td>
              <td className="lg-td">{statusChip(r.status)}</td>
              <td className="lg-td lg-text-right"><button className="lg-btn--ghost" onClick={() => setOpenId(r.id)}>Open</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      {openId && <ReviewModal id={openId} onClose={() => setOpenId(null)} onChanged={load} />}
    </div>
  );
}
function ReviewModal({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [rev, setRev] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [selfComment, setSelfComment] = useState('');
  const [busy, setBusy] = useState(false);
  const { ask, node: confirmNode } = useConfirm();
  const load = () => api.meReview(id).then((r) => { setRev(r); setSelfComment(r.selfComment || ''); }).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, [id]);
  const signed = rev?.status === 'signed';
  async function saveSelf() { setBusy(true); setErr(null); try { await api.meSaveReview(id, { selfComment }); setFlash('Self-assessment saved.'); onChanged(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  async function rate(capId: string, rating: number) { try { await api.meSaveCapability(id, { id: capId, rating }); load(); onChanged(); } catch (e: any) { setErr(e.message || String(e)); } }
  async function progress(goalId: string, title: string, p: number) { try { await api.meSaveGoal(id, { id: goalId, title, progress: p }); load(); } catch (e: any) { setErr(e.message || String(e)); } }
  async function sign() {
    if (await ask({
      title: 'Sign off this review?',
      consequence: 'Your signature is recorded against the review and it is locked. Your self-assessment, capability ratings and goal progress can no longer be changed, by you or by your manager.',
      confirmLabel: 'Sign off the review',
      danger: true,
    }) === null) return;
    setBusy(true); try { await api.meSignReview(id); setFlash('Review signed.'); load(); onChanged(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-self-service-workspace__payslip-modal-box" onClick={(e) => e.stopPropagation()}>
        {confirmNode}
        <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-self-service-workspace__shift-editor-heading">My review — {rev?.cycleName || ''} {rev && statusChip(rev.status)}</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
        <div className="lg-drawer-body">
          {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
          {flashRegion}
          {!rev ? <div className="lg-text-muted">Loading…</div> : (
            <>
              {rev.managerComment && <div className="lg-mb-4"><div className="lg-block lg-self-service-workspace__acting-card-lbl">Manager comment</div><div className="lg-fs-md lg-p-3 lg-self-service-workspace__review-modal-box">{rev.managerComment}</div></div>}
              <div className="lg-field"><label className="lg-block lg-self-service-workspace__acting-card-lbl">My self-assessment</label>
                <textarea aria-label="My self-assessment" className="lg-input lg-self-service-workspace__review-modal-textarea" value={selfComment} disabled={signed} onChange={(e) => setSelfComment(e.target.value)} placeholder="Reflect on your year — achievements, challenges, development goals…" />
                {!signed && <button className="lg-btn lg-mt-2" disabled={busy} onClick={saveSelf}>Save self-assessment</button>}
              </div>
              {(rev.capabilities || []).length > 0 && (
                <div className="lg-mt-2">
                  <div className="lg-block lg-self-service-workspace__acting-card-lbl">Capabilities — my rating</div>
                  {rev.capabilities.map((c: any) => (
                    <div key={c.id} className="lg-flex lg-items-center lg-gap-2 lg-self-service-workspace__review-modal-box-2">
                      <div className="lg-flex-1 lg-fs-md">{c.name}</div>
                      {[1, 2, 3, 4, 5].map((n) => (
                        <button key={n} disabled={signed} onClick={() => rate(c.id, n)}
                          className={`lg-fw-700 lg-fs-sm lg-self-service-workspace__review-modal-btn lg-self-service-workspace__button-i10 ${(signed) ? 'lg-self-service-workspace__button-i10--v1a' : 'lg-self-service-workspace__button-i10--v1b'} ${(c.rating >= n) ? 'lg-self-service-workspace__button-i10--v2a' : 'lg-self-service-workspace__button-i10--v2b'}`} style={cssVars({ '--lg-self-service-workspace-i10-border': cssPx('1px solid ' + (c.rating >= n ? BRAND : 'var(--lg-grey-150-2)')) })}>{n}</button>
                      ))}
                    </div>
                  ))}
                </div>
              )}
              {(rev.goals || []).length > 0 && (
                <div className="lg-mt-4">
                  <div className="lg-block lg-self-service-workspace__acting-card-lbl">Goals — my progress</div>
                  {rev.goals.map((g: any) => (
                    <div key={g.id} className="lg-self-service-workspace__review-modal-box-2">
                      <div className="lg-fs-md lg-fw-600">{g.title}</div>
                      {g.detail && <div className="lg-fs-sm lg-text-muted">{g.detail}</div>}
                      <div className="lg-flex lg-items-center lg-gap-3 lg-mt-1">
                        <input type="range" aria-label={`Progress, ${g.title}`} min={0} max={100} defaultValue={g.progress || 0} disabled={signed} onMouseUp={(e: any) => progress(g.id, g.title, Number(e.target.value))} onTouchEnd={(e: any) => progress(g.id, g.title, Number(e.target.value))}
                          /* A keyboard user moves the slider with the arrow keys and never releases a mouse button, so the value was never saved. */
                          onKeyUp={(e: any) => { if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) progress(g.id, g.title, Number(e.target.value)); }} className="lg-flex-1"/>
                        <span className="lg-fs-sm lg-tabular lg-self-service-workspace__review-modal-text">{g.progress || 0}%</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
        <div className="lg-drawer-foot">
          <button className="lg-btn--ghost" onClick={onClose}>Close</button>
          {rev && !signed && <button className="lg-btn" disabled={busy} onClick={sign}>Sign off my review</button>}
          {signed && <span className="lg-fs-md lg-fw-700 lg-self-service-workspace__review-modal-text-2">✓ Signed {rev.employeeSignedAt ? fmtDate(String(rev.employeeSignedAt).slice(0, 10)) : ''}</span>}
        </div>
      </div>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="lg-p-7 lg-text-center lg-text-muted lg-italic">{text}</div>;
}
