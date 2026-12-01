import { useEffect, useId, useState } from 'react';
import { api } from './api';
import { BRAND, BRAND_EDGE, fmtDate, StatusChip, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { useDialog } from './Dialog';
import { DateInput } from './DateInput';
import './styles/screens/batch4.css';

// ---- helpers ---------------------------------------------------------------
const pad2 = (n: number) => String(n).padStart(2, '0');
const minToTime = (m: any) => m == null ? '' : `${pad2(Math.floor(Number(m) / 60))}:${pad2(Number(m) % 60)}`;
const timeToMin = (s: string) => { if (!s) return null; const [h, mm] = s.split(':').map(Number); return h * 60 + (mm || 0); };
const hrs = (n: any) => `${(Number(n) || 0).toFixed(2)}h`;
function isoAddDays(iso: string, d: number) { const dt = new Date(iso + 'T00:00:00Z'); dt.setUTCDate(dt.getUTCDate() + d); return dt.toISOString().slice(0, 10); }
function todayIso() { return new Date().toISOString().slice(0, 10); }
const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function dowOf(iso: string) { return new Date(iso + 'T00:00:00Z').getUTCDay(); }
function isWeekend(iso: string) { const d = dowOf(iso); return d === 0 || d === 6; }
/* A roster column heading. The weekday stays — a roster column without one is
   unreadable — but the date beside it used to be this file's own "5/9": unpadded,
   no year, and a fifth date format in a product that now has one. The day itself
   is fmtDate, so a shift on the 5th of September reads the same here as it does
   on a timesheet, a pay run and a public-holiday register. */
function fmtDay(iso: string) { return `${DOW_SHORT[dowOf(iso)]} ${fmtDate(iso)}`; }

export function RosterWorkspace({ canEdit = true }: { canEdit?: boolean }) {
  return (
    <div className="lg-screen lg-app">
      <ScreenTitleBar {...moduleHeader('Rostering', 'Roster & Scheduling')} />
      <Roster canEdit={canEdit} />
      <RosterPlanning canEdit={canEdit} />
    </div>
  );
}

function Roster({ canEdit }: { canEdit: boolean }) {
  const [weekStart, setWeekStart] = useState<string>('');
  const [unitId, setUnitId] = useState<string>('');
  const [units, setUnits] = useState<any[]>([]);
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  // Kept apart from `err` on purpose: `load` clears `err` every time the week
  // changes, which would wipe a filter failure the officer had not read yet.
  const [unitsErr, setUnitsErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [editing, setEditing] = useState<any | null>(null);   // shift dto being edited/created
  const [busy, setBusy] = useState(false);

  // The business-unit filter's options. Swallowed before, so a refused or failed
  // load left the filter offering "All business units" and nothing else, and the
  // roster silently could not be narrowed to a depot or a team.
  useEffect(() => { api.orgUnits().then((u: any) => setUnits(Array.isArray(u) ? u : (u?.units || []))).catch((e: any) => setUnitsErr(String(e.message || e))); }, []);

  const load = () => {
    setLoading(true); setErr(null);
    api.rosterWeek(weekStart || undefined, unitId || undefined)
      .then((d) => { setData(d); setWeekStart(d.weekStart); setLoading(false); })
      .catch((e) => { setErr(String(e.message || e)); setLoading(false); });
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [unitId]);
  useEffect(() => { if (weekStart) load(); /* eslint-disable-next-line */ }, [weekStart]);

  function gotoWeek(deltaDays: number) { setWeekStart((w) => isoAddDays(w || todayIso(), deltaDays)); }
  function gotoToday() { setWeekStart(''); setTimeout(load, 0); }

  async function publish() {
    if (!data) return;
    setBusy(true); setErr(null); setMsg(null);
    try { const r = await api.rosterPublishWeek(data.weekStart, unitId || undefined); setMsg(`Published ${r.published} shift${r.published === 1 ? '' : 's'}.`); load(); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }

  async function saveShift(dto: any) {
    setBusy(true); setErr(null); setMsg(null);
    try { await api.rosterSaveShift(dto); setEditing(null); setMsg(dto.id ? 'Shift updated.' : 'Shift added.'); load(); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  async function deleteShift(id: string) {
    setBusy(true); setErr(null); setMsg(null);
    try { await api.rosterDeleteShift(id); setEditing(null); setMsg('Shift removed.'); load(); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }

  const days: string[] = data?.days || [];
  const employees: any[] = data?.employees || [];
  const openShifts: any[] = data?.openShifts || [];
  const coverage: any[] = data?.coverage || [];
  const totals = data?.totals || {};

  function newShift(employeeId: string | null, workDate: string) {
    setEditing({ employeeId, workDate, startMin: 480, endMin: 960, breakMin: 30, role: '', location: '', note: '' });
  }

  return (
    <div>
      {/* Week nav + unit filter + publish. Ruled: what sits under it is a
          metric strip and a roster grid, not a register header band, so this
          strip has to draw its own boundary. */}
      <div className="lg-toolbar--ruled">
        <div className="lg-flex lg-items-center lg-gap-2">
          <button className="lg-btn--ghost" onClick={() => gotoWeek(-7)}>‹ Prev</button>
          <button className="lg-btn--ghost" onClick={gotoToday}>This week</button>
          <button className="lg-btn--ghost" onClick={() => gotoWeek(7)}>Next ›</button>
          <div className="lg-fw-700 lg-ml-2 lg-fs-base">
            {data ? `Week of ${fmtDay(data.weekStart)} – ${fmtDay(data.weekEnd)}` : '…'}
          </div>
        </div>
        <div className="lg-flex lg-items-center lg-gap-2">
          <select aria-label="Filter by business unit" className="lg-filter-input lg-roster-workspace__w220" value={unitId} onChange={(e) => setUnitId(e.target.value)}>
            <option value="">All business units</option>
            {units.map((u) => <option key={u.id} value={u.id}>{' '.repeat((u.depth || 0) * 2)}{u.name}</option>)}
          </select>
          {/* LEFT DEAD DELIBERATELY: what it is waiting for is DRAFT SHIFTS on the roster
              below, counted in the tiles above it, not a field. Publishing a roster with
              nothing drafted would tell the staff nothing had changed. */}
          {canEdit && <button className={`lg-btn ${(busy) ? 'lg-roster-workspace__button-i1--v1a' : 'lg-roster-workspace__button-i1--v1b'}`} title="There are no draft shifts on this week to publish." disabled={busy || !(totals.draftCount > 0)} onClick={publish}>
            Publish week{totals.draftCount ? ` (${totals.draftCount})` : ''}
          </button>}
        </div>
      </div>

      {msg && <div className="lg-banner lg-roster-workspace__roster-box" role="status">{msg}</div>}
      {err && <div className="lg-err lg-roster-workspace__roster-box" role="alert">{err}</div>}
      {unitsErr && <div className="lg-err lg-roster-workspace__roster-box" role="alert">Business units could not be loaded, so the filter is empty. {unitsErr}</div>}

      {/* coverage strip */}
      {data && (
        <div className="lg-flex lg-gap-3 lg-wrap lg-roster-workspace__roster-box-2">
          <Metric label="Shifts" value={totals.shifts ?? 0} />
          <Metric label="Rostered hours" value={hrs(totals.hours)} />
          <Metric label="Open shifts" value={totals.open ?? 0} accent={totals.open ? 'var(--lg-red-650)' : undefined} />
          <Metric label="Draft (unpublished)" value={totals.draftCount ?? 0} accent={totals.draftCount ? 'var(--lg-amber-750)' : undefined} />
          <Metric label="Status" value={totals.published ? 'Published' : (totals.shifts ? 'Draft' : 'Empty')} />
        </div>
      )}

      {loading ? <div className="lg-p-6 lg-text-muted">Loading roster…</div> : (
        <div className="lg-roster-workspace__roster-box-3">
          <table className="lg-table lg-roster-workspace__table-i2">
            <thead>
              <tr>
                <th className="lg-th--last lg-roster-workspace__roster-head-cell lg-roster-workspace__th-i3">Employee</th>
                {days.map((d) => (
                  <th key={d} className={`lg-th--last lg-text-center ${(isWeekend(d)) ? 'lg-roster-workspace__th-i4--v1a' : 'lg-roster-workspace__th-i4--v1b'}`}>
                    {fmtDay(d)}{isWeekend(d) && <div className="lg-mt-1"><StatusChip label="weekend" tone="warning" /></div>}
                  </th>
                ))}
                <th className="lg-th--last lg-text-right" >Hours</th>
              </tr>
            </thead>
            <tbody>
              {employees.length === 0 && (
                <tr><td className="lg-td lg-text-muted" colSpan={days.length + 2}>No employees to roster for this selection.</td></tr>
              )}
              {employees.map((e) => (
                <tr key={e.id}>
                  <td className="lg-td lg-roster-workspace__roster-cell lg-roster-workspace__td-i5">
                    <div className="lg-fw-600">{e.name || '—'}</div>
                    <div className="lg-fs-sm lg-text-muted">{e.positionTitle || ''}{e.unitName ? ` · ${e.unitName}` : ''}</div>
                  </td>
                  {days.map((d) => {
                    const cell = (e.shifts || []).filter((s: any) => s.workDate === d);
                    return (
                      /* The cell keeps its own onClick so a mouse can still drop
                         a shift anywhere in it. The "+" is now a real button, so
                         adding a shift is reachable from the keyboard at all:
                         a `<td onClick>` is not focusable and has no key
                         handling (WCAG 2.1.1 Keyboard, Level A). role="button"
                         on the cell itself would have been wrong, a cell with a
                         button role stops being a cell. */
                      <td key={d} className={`lg-td lg-text-center lg-roster-workspace__roster-cell-2 ${(isWeekend(d)) ? 'lg-roster-workspace__td-i6--v1a' : 'lg-roster-workspace__td-i6--v1b'} ${(canEdit) ? 'lg-roster-workspace__td-i6--v2a' : 'lg-roster-workspace__td-i6--v2b'}`}
                        onClick={() => { if (canEdit && cell.length === 0) newShift(e.id, d); }}>
                        {cell.map((s: any) => <ShiftPill key={s.id} s={s} onClick={() => canEdit && setEditing({ ...s })} />)}
                        {/* THE "+" IS THE ONLY VISIBLE AFFORDANCE IN AN EMPTY CELL.
                            It was 'var(--lg-grey-200)', which measured 1.584:1 to 1.610:1
                            across 105 nodes on this one screen. The button is
                            correctly NAMED, so a screen reader was always fine;
                            this was a low-vision barrier — the thing you have to
                            see to know the cell can be filled. MUT is 5.78:1 on
                            the white cell and 5.69:1 on the weekend's 'var(--lg-grey-25-5)'. */}
                        {cell.length === 0 && canEdit && (
                          <button type="button" aria-label={`Add a shift for ${e.name || 'this employee'} on ${fmtDay(d)}`} title="Add shift"
                            onClick={(ev) => { ev.stopPropagation(); newShift(e.id, d); }}
                            className="lg-p-0 lg-text-muted lg-fs-xl lg-pointer lg-roster-workspace__roster-button">+</button>
                        )}
                      </td>
                    );
                  })}
                  <td className="lg-td lg-text-right lg-fw-700 lg-tabular" >{hrs(e.totalHours)}</td>
                </tr>
              ))}
              {/* open shifts row */}
              <tr>
                <td className="lg-td lg-fw-700 lg-roster-workspace__roster-cell-3 lg-roster-workspace__td-i5">Open shifts</td>
                {days.map((d) => {
                  const cell = openShifts.filter((s: any) => s.workDate === d);
                  return (
                    <td key={d} className={`lg-td lg-text-center lg-roster-workspace__roster-cell-2 ${(canEdit) ? 'lg-roster-workspace__td-i8--v1a' : 'lg-roster-workspace__td-i8--v1b'}`}
                      onClick={() => { if (canEdit && cell.length === 0) newShift(null, d); }}>
                      {cell.map((s: any) => <ShiftPill key={s.id} s={s} open onClick={() => canEdit && setEditing({ ...s })} />)}
                      {cell.length === 0 && canEdit && (
                        <button type="button" aria-label={`Add an open shift on ${fmtDay(d)}`} title="Add open shift"
                          onClick={(ev) => { ev.stopPropagation(); newShift(null, d); }}
                          className="lg-p-0 lg-text-muted lg-fs-xl lg-pointer lg-roster-workspace__roster-button">+</button>
                      )}
                    </td>
                  );
                })}
                <td className="lg-td"></td>
              </tr>
            </tbody>
            <tfoot>
              <tr>
                <td className="lg-td lg-fw-700 lg-roster-workspace__roster-cell-4 lg-roster-workspace__td-i5">Coverage</td>
                {coverage.map((cv) => (
                  <td key={cv.date} className="lg-td lg-text-center lg-roster-workspace__roster-cell-5">
                    <div className="lg-fw-700">{cv.headcount}</div>
                    <div className="lg-fs-xs lg-text-muted">{hrs(cv.hours)}</div>
                    {cv.open > 0 && <div className="lg-mt-1"><StatusChip label={`${cv.open} open`} tone="bad" /></div>}
                  </td>
                ))}
                <td className="lg-td lg-roster-workspace__roster-cell-5"></td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {editing && (
        <ShiftModal shift={editing} employees={employees} onClose={() => setEditing(null)} onSave={saveShift} onDelete={deleteShift} busy={busy} error={err} />
      )}
    </div>
  );
}

function Metric({ label, value, accent }: { label: string; value: any; accent?: string }) {
  return (
    <div className="lg-roster-workspace__metric-card lg-roster-workspace__div-i10">
      <div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-roster-workspace__metric-text">{label}</div>
      <div className="lg-fs-xl lg-fw-800 lg-mt-1 lg-tabular lg-roster-workspace__div-i11" style={cssVars({ '--lg-roster-workspace-i11-color': cssPx(accent || BRAND) })}>{value}</div>
    </div>
  );
}

function ShiftPill({ s, open, onClick }: { s: any; open?: boolean; onClick?: () => void }) {
  const weekend = isWeekend(s.workDate);
  const fg = open ? 'var(--lg-red-650)' : (weekend ? 'var(--lg-amber-750)' : BRAND);
  const bg = open ? 'var(--lg-danger-wash)' : (weekend ? 'var(--lg-warning-wash)' : 'var(--lg-brand-chip)');
  // The border was written as `${fg}22` — an 8-digit hex, which only works when
  // `fg` is a literal colour. BRAND is a var() reference now, and a var() with
  // "22" stuck on the end is not a colour at all: the declaration is dropped and
  // the pill loses its outline entirely. The two semantic branches still carry a
  // real hex and keep the suffix; the brand branch uses the token that IS this
  // tint, derived from the council's colour (brandEdge = 12% over white).
  const bd = open ? 'color-mix(in srgb, var(--lg-red-650) 13%, transparent)' : (weekend ? 'color-mix(in srgb, var(--lg-amber-750) 13%, transparent)' : BRAND_EDGE);
  // A `<div onClick>` before this: opening a rostered shift to edit it was
  // mouse-only, WCAG 2.1.1 Keyboard, Level A. A flush-styled <button> is
  // identical on screen and focusable, with Enter and Space for nothing.
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); onClick && onClick(); }}
      className="lg-block lg-w-full lg-pointer lg-text-left lg-roster-workspace__shift-pill-button lg-roster-workspace__button-i12" style={cssVars({ '--lg-roster-workspace-i12-background': cssPx(bg), '--lg-roster-workspace-i12-color': cssPx(fg), '--lg-roster-workspace-i12-border': cssPx(`1px solid ${bd}`) })}>
      <span className="lg-block lg-fw-700 lg-fs-sm">{minToTime(s.startMin)}–{minToTime(s.endMin)}</span>
      {s.role && <span className="lg-block lg-fs-xs">{s.role}</span>}
      {/* The hours and the "draft" flag carried `opacity: .85`, which is the
          ancestor-opacity pattern that hides a contrast failure from the source:
          the weekend pill's 'var(--lg-amber-750)' on 'var(--lg-warning-wash)' is 5.082:1 written down and
          3.789:1 composited. Nothing on a shift pill is decoration, least of all
          the word that says the shift is only a draft, so the fade is gone. */}
      <span className="lg-block lg-fs-xs">{hrs(s.hours)}{s.status === 'draft' ? ' · draft' : ''}</span>
    </button>
  );
}

/* The shift editor, as a real dialog.
 *
 * It was a plain div over a backdrop: no role="dialog", no aria-modal, no
 * initial focus, no focus trap, no Escape and no focus restore, so opening it
 * announced nothing, left focus on the roster behind it and let Tab walk out
 * into a grid the overlay was covering. `useDialog` is the one place that is
 * fixed; Drawer.tsx is the reference.
 *
 * It also takes `error` now. Save and delete both keep the modal open when the
 * server refuses, and the only place the refusal was shown was a banner on the
 * roster BEHIND the overlay, so the officer saw the form sitting there with no
 * explanation and no saved shift. The message belongs inside the dialog that is
 * still asking for the work. */
function ShiftModal({ shift, employees, onClose, onSave, onDelete, busy, error }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [f, setF] = useState<any>({
    id: shift.id, employeeId: shift.employeeId || '', workDate: shift.workDate,
    startTime: minToTime(shift.startMin), endTime: minToTime(shift.endMin), breakMin: shift.breakMin ?? 30,
    role: shift.role || '', location: shift.location || '', note: shift.note || '',
  });
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));

  function submit() {
    const startMin = timeToMin(f.startTime), endMin = timeToMin(f.endTime);
    onSave({ id: f.id, employeeId: f.employeeId || null, workDate: f.workDate, startMin, endMin, breakMin: Number(f.breakMin) || 0, role: f.role || null, location: f.location || null, note: f.note || null });
  }

  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-roster-workspace__shift-modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head">
          <h2 id={titleId} className="lg-m-0 lg-roster-workspace__shift-modal-heading">{f.id ? 'Edit shift' : 'Add shift'}</h2>
          <button className="lg-close-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="lg-drawer-body">
          {error && <div className="lg-err" role="alert">{error}</div>}
          <div className="lg-field">
            <label className="lg-label">Employee</label>
            <select aria-label="Employee" className="lg-input" value={f.employeeId} onChange={(e) => set('employeeId', e.target.value)}>
              <option value="">Open shift (unassigned)</option>
              {employees.filter((e: any) => e.id).map((e: any) => <option key={e.id} value={e.id}>{e.name}{e.positionTitle ? ` — ${e.positionTitle}` : ''}</option>)}
            </select>
          </div>
          <div className="lg-field">
            <label className="lg-label">Date</label>
            <DateInput aria-label="Date" type="date" className="lg-input" value={f.workDate} onChange={(e) => set('workDate', e.target.value)} />
          </div>
          <div className="lg-flex lg-gap-3">
            <div className="lg-field lg-flex-1" >
              <label className="lg-label">Start</label>
              <input aria-label="Start" type="time" className="lg-input" value={f.startTime} onChange={(e) => set('startTime', e.target.value)} />
            </div>
            <div className="lg-field lg-flex-1" >
              <label className="lg-label">Finish</label>
              <input aria-label="Finish" type="time" className="lg-input" value={f.endTime} onChange={(e) => set('endTime', e.target.value)} />
            </div>
            <div className="lg-field lg-roster-workspace__w110">
              <label className="lg-label">Break (min)</label>
              <input aria-label="Break (min)" type="number" className="lg-input" value={f.breakMin} onChange={(e) => set('breakMin', e.target.value)} />
            </div>
          </div>
          <div className="lg-field">
            <label className="lg-label">Role / task</label>
            <input aria-label="Role / task" className="lg-input" value={f.role} placeholder="e.g. Outdoor crew" onChange={(e) => set('role', e.target.value)} />
          </div>
          <div className="lg-field">
            <label className="lg-label">Location</label>
            <input aria-label="Location" className="lg-input" value={f.location} placeholder="e.g. Depot" onChange={(e) => set('location', e.target.value)} />
          </div>
          <div className="lg-field">
            <label className="lg-label">Note</label>
            <input aria-label="Note" className="lg-input" value={f.note} onChange={(e) => set('note', e.target.value)} />
          </div>
          {f.workDate && isWeekend(f.workDate) && (
            <div className="lg-banner lg-roster-workspace__shift-modal-panel" role="status">
              Weekend shift — award penalty / overtime rates apply for staff whose ordinary days are Mon–Fri.
            </div>
          )}
        </div>
        <div className="lg-drawer-foot">
          {f.id && <button className="lg-btn--ghost lg-roster-workspace__shift-modal-button" disabled={busy} onClick={() => onDelete(f.id)}>Remove</button>}
          <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
          <button className={`lg-btn ${(busy) ? 'lg-roster-workspace__button-i13--v1a' : 'lg-roster-workspace__button-i13--v1b'}`} disabled={busy} onClick={submit}>{f.id ? 'Save shift' : 'Add shift'}</button>
        </div>
      </div>
    </div>
  );
}

/* WP09.01: what the checks find on the week, recurring patterns, availability
   and the break rules. */
const DOW_ISO = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
function RosterPlanning({ canEdit }: { canEdit: boolean }) {
  const [week, setWeek] = useState(() => { const d = new Date(); const g = d.getUTCDay(); d.setUTCDate(d.getUTCDate() + (g === 0 ? -6 : 1 - g)); return d.toISOString().slice(0, 10); });
  const [checks, setChecks] = useState<any>(null); const [pats, setPats] = useState<any[]>([]); const [av, setAv] = useState<any[]>([]); const [rules, setRules] = useState<any[]>([]);
  const [emps, setEmps] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [ok, setOk] = useState<string | null>(null);
  const [np, setNp] = useState<any>(null); const [apply, setApply] = useState<any>(null); const [na, setNa] = useState<any>({ employeeId: '', kind: 'unavailable', dow: '', fromDate: '', toDate: '', note: '' });
  const load = () => {
    api.rosterChecks(week).then(setChecks).catch((e: any) => setErr(e.message));
    api.rosterPatterns().then(setPats).catch(() => undefined); api.rosterAvailability().then(setAv).catch(() => undefined); api.rosterRules().then(setRules).catch(() => undefined);
    api.rosterWeek(week).then((w: any) => setEmps(w.employees || [])).catch(() => undefined);
  };
  useEffect(load, [week]);
  const act = async (fn: () => Promise<any>, msg: (r: any) => string) => { setErr(null); setOk(null); try { const r = await fn(); setOk(msg(r)); load(); return r; } catch (e: any) { setErr(e.message); return null; } };
  return (
    <div>
      {err && <div className="lg-err lg-roster-workspace__roster-planning-box" role="alert">{err}</div>}
      {ok && <div className="lg-banner lg-roster-workspace__roster-planning-box" role="status">{ok}</div>}
      <div className="lg-p-4 lg-roster-workspace__roster-planning-card">
        <div className="lg-flex lg-gap-2 lg-items-end"><div className="lg-fw-700">Checks for the week of</div><DateInput type="date" aria-label="Week to check" className="lg-input" wrapClassName="lg-date-input--fill lg-roster-workspace__dateinput-wrap-i7" value={week} onChange={(e) => setWeek(e.target.value)} /></div>
        {checks && (checks.issues.length ? checks.issues.map((i: any, n: number) => <div key={n} className="lg-fs-md lg-mt-1 lg-roster-workspace__roster-planning-box-2">{i.problem}</div>) : <div className="lg-fs-md lg-text-muted lg-mt-1">Nothing found: breaks, shift lengths, rest, availability, leave and overlaps are all in order.</div>)}
      </div>
      <div className="lg-p-4 lg-roster-workspace__roster-planning-card">
        <div className="lg-fw-700 lg-mb-2">Recurring patterns</div>
        {pats.map((p) => <div key={p.id} className="lg-fs-md lg-mb-2">
          <b>{p.name}</b> ({p.cycleWeeks} week cycle{p.unitName ? `, ${p.unitName}` : ''}): {p.shifts.map((s: any) => `week ${s.weekNo} ${DOW_ISO[s.dow]} ${minToTime(s.startMin)} to ${minToTime(s.endMin)}${s.employeeName ? ` ${s.employeeName}` : ' open'}`).join('; ')}
          {canEdit && <> <button type="button" className="lg-btn--ghost" onClick={() => setApply({ id: p.id, fromDate: week, weeks: 4, startWeekNo: 1 })}>Lay it down</button></>}
        </div>)}
        {apply && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">From the week of<DateInput type="date" className="lg-input" value={apply.fromDate} onChange={(e) => setApply({ ...apply, fromDate: e.target.value })} /></label>
          <label className="lg-label">For weeks<input type="number" className="lg-input lg-roster-workspace__w80" value={apply.weeks} onChange={(e) => setApply({ ...apply, weeks: e.target.value })} /></label>
          <label className="lg-label">Starting at week of the cycle<input type="number" className="lg-input lg-roster-workspace__w80" value={apply.startWeekNo} onChange={(e) => setApply({ ...apply, startWeekNo: e.target.value })} /></label>
          <button type="button" className="lg-btn" onClick={async () => { if (await act(() => api.rosterApplyPattern(apply.id, { fromDate: apply.fromDate, weeks: Number(apply.weeks), startWeekNo: Number(apply.startWeekNo) }), (r) => `${r.added} draft shift(s) laid down${r.skipped ? `, ${r.skipped} already there` : ''}.`)) setApply(null); }}>Lay down as drafts</button>
          <button type="button" className="lg-btn--ghost" onClick={() => setApply(null)}>Cancel</button>
        </div>}
        {canEdit && !np && <button type="button" className="lg-btn--ghost" onClick={() => setNp({ name: '', cycleWeeks: 1, shifts: [{ weekNo: 1, dow: 1, start: '07:00', end: '15:30', breakMin: 30, employeeId: '', role: '' }] })}>New pattern</button>}
        {np && <div className="lg-mt-2">
          <div className="lg-flex lg-gap-2 lg-items-end">
            <label className="lg-label">Name<input className="lg-input" value={np.name} onChange={(e) => setNp({ ...np, name: e.target.value })} /></label>
            <label className="lg-label">Repeats every (weeks)<input type="number" className="lg-input lg-roster-workspace__w80" value={np.cycleWeeks} onChange={(e) => setNp({ ...np, cycleWeeks: e.target.value })} /></label>
          </div>
          {np.shifts.map((x: any, i: number) => { const set = (p: any) => setNp({ ...np, shifts: np.shifts.map((y: any, j: number) => (j === i ? { ...y, ...p } : y)) }); return <div key={i} className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-1">
            <label className="lg-label">Week<input type="number" className="lg-input lg-roster-workspace__w60" value={x.weekNo} onChange={(e) => set({ weekNo: e.target.value })} /></label>
            <label className="lg-label">Day<select className="lg-input" value={x.dow} onChange={(e) => set({ dow: e.target.value })}>{[1, 2, 3, 4, 5, 6, 7].map((d) => <option key={d} value={d}>{DOW_ISO[d]}</option>)}</select></label>
            <label className="lg-label">From<input type="time" className="lg-input" value={x.start} onChange={(e) => set({ start: e.target.value })} /></label>
            <label className="lg-label">To<input type="time" className="lg-input" value={x.end} onChange={(e) => set({ end: e.target.value })} /></label>
            <label className="lg-label">Break (min)<input type="number" className="lg-input lg-roster-workspace__w70" value={x.breakMin} onChange={(e) => set({ breakMin: e.target.value })} /></label>
            <label className="lg-label">Who<select className="lg-input" value={x.employeeId} onChange={(e) => set({ employeeId: e.target.value })}><option value="">Open shift</option>{emps.map((m: any) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
            <label className="lg-label">Role<input className="lg-input" value={x.role} onChange={(e) => set({ role: e.target.value })} /></label>
          </div>; })}
          <div className="lg-flex lg-gap-2 lg-mt-2">
            <button type="button" className="lg-btn--ghost" onClick={() => setNp({ ...np, shifts: [...np.shifts, { ...np.shifts[np.shifts.length - 1] }] })}>Add a shift</button>
            <button type="button" className="lg-btn" onClick={async () => { if (await act(() => api.rosterSavePattern({ name: np.name, cycleWeeks: Number(np.cycleWeeks), shifts: np.shifts.map((x: any) => ({ weekNo: Number(x.weekNo), dow: Number(x.dow), startMin: timeToMin(x.start), endMin: timeToMin(x.end), breakMin: Number(x.breakMin || 0), employeeId: x.employeeId || null, role: x.role || null })) }), () => 'Pattern saved.')) setNp(null); }}>Save the pattern</button>
            <button type="button" className="lg-btn--ghost" onClick={() => setNp(null)}>Cancel</button>
          </div>
        </div>}
      </div>
      <div className="lg-p-4 lg-roster-workspace__roster-planning-card">
        <div className="lg-fw-700 lg-mb-2">Availability</div>
        {av.map((a) => <div key={a.id} className="lg-fs-md">{a.employeeName}: {a.kind === 'preferred' ? 'prefers' : 'not available'} {a.dow ? `every ${DOW_ISO[a.dow]}` : `${fmtDate(a.fromDate)}${a.toDate ? ` to ${fmtDate(a.toDate)}` : ''}`}{a.startMin != null ? ` ${minToTime(a.startMin)} to ${minToTime(a.endMin)}` : ''}{a.note ? ` (${a.note})` : ''} {canEdit && <button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-roster-workspace__roster-planning-button" onClick={() => act(() => api.rosterRemoveAvailability(a.id), () => 'Removed.')}>remove</button>}</div>)}
        {canEdit && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
          <label className="lg-label">Who<select className="lg-input" value={na.employeeId} onChange={(e) => setNa({ ...na, employeeId: e.target.value })}><option value="">Choose</option>{emps.map((m: any) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
          <label className="lg-label">Kind<select className="lg-input" value={na.kind} onChange={(e) => setNa({ ...na, kind: e.target.value })}><option value="unavailable">Not available</option><option value="preferred">Prefers</option></select></label>
          <label className="lg-label">Every<select className="lg-input" value={na.dow} onChange={(e) => setNa({ ...na, dow: e.target.value })}><option value="">(dates instead)</option>{[1, 2, 3, 4, 5, 6, 7].map((d) => <option key={d} value={d}>{DOW_ISO[d]}</option>)}</select></label>
          <label className="lg-label">From<DateInput type="date" className="lg-input" value={na.fromDate} onChange={(e) => setNa({ ...na, fromDate: e.target.value })} /></label>
          <label className="lg-label">To<DateInput type="date" className="lg-input" value={na.toDate} onChange={(e) => setNa({ ...na, toDate: e.target.value })} /></label>
          <label className="lg-label">Note<input className="lg-input" value={na.note} onChange={(e) => setNa({ ...na, note: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" onClick={() => act(() => api.rosterSaveAvailability({ ...na, dow: na.dow || null, fromDate: na.fromDate || null, toDate: na.toDate || null }), () => 'Availability recorded.')}>Add</button>
        </div>}
      </div>
      <div className="lg-p-4 lg-roster-workspace__roster-planning-card">
        <div className="lg-fw-700 lg-mb-2">Break and rest rules</div>
        {rules.map((r) => <div key={r.code} className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-1">
          <span className="lg-flex-1">{r.label}</span>
          <input type="number" aria-label={r.label} className="lg-input lg-mb-0 lg-roster-workspace__w80" defaultValue={r.value} readOnly={!canEdit} onBlur={(e) => { if (canEdit && Number(e.target.value) !== r.value) act(() => api.rosterSaveRule(r.code, { value: Number(e.target.value) }), () => 'Rule updated.'); }} />
        </div>)}
      </div>
    </div>
  );
}
