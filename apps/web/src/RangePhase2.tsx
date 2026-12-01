import { useEffect, useId, useState } from 'react';
import { api } from './api';
import { BRAND, fmtDateTime, fmtMoney, cssVars, cssPx } from './ui';
import { chip, minToTime, timeToMin, todayIso, DOW, CustomerPicker, Tile, Empty } from './RangeWorkspace';
import { useDialog, useDialogForm, RequiredMark } from './Dialog';
import { ScreenTabs } from './ScreenTabs';
import { DateInput } from './DateInput';
import './styles/screens/batch6.css';

/* =============================================================================
 * EVERY MODAL IN THIS FILE IS A REAL DIALOG NOW.
 *
 * The eighteen panels below (coach editor, availability, lesson booking, program
 * editor and panel, session, enrolment, household member, voucher issue and
 * redeem, promotion, closure, waiting list, device, template, message, order and
 * order panel) were all written the same way: a plain div drawing a backdrop and
 * a second div on top of it. None carried role="dialog" or aria-modal, none took
 * initial focus, none trapped Tab, none closed on Escape and none restored focus
 * afterwards.
 *
 * For a keyboard or screen-reader user that is not a cosmetic problem. Nothing
 * announced that a dialog had opened; focus stayed on the register behind the
 * overlay, so the first Tab went into content that was visually covered; and
 * there was no way at all to dismiss any of them without a mouse. WCAG 4.1.2
 * (Name, Role, Value) and 2.1.1 (Keyboard), both Level A.
 *
 * `useDialog` in Dialog.tsx is the one place that behaviour lives (it also makes
 * the covered page inert, which is what stops the virtual cursor wandering out
 * of the dialog). Drawer.tsx is the reference for how it is wired: the hook's
 * ref and key handler on the panel, the dialog role and aria-modal, and
 * aria-labelledby pointing at the panel's own heading so the dialog is named by
 * the title on screen. The heading is an <h2> with `font: inherit`, so the
 * appearance is unchanged.
 * ===========================================================================*/

function useErr() { const [err, setErr] = useState<string | null>(null); const [msg, setMsg] = useState<string | null>(null); return { err, setErr, msg, setMsg }; }

/** A write launched straight from a row button, with its failure surfaced.
 *
 *  Every caller below used to be written inline as
 *  `onClick={async () => { await api.x(id); setMsg('Done.'); load(); }}` with no
 *  catch anywhere. When the server refused (a permission, a record something
 *  else still refers to, an expired session) the rejection went nowhere: the
 *  banner stayed blank, the list was never reloaded, and the row sat there
 *  unchanged. The officer had pressed Remove and been told nothing at all, so
 *  the reasonable reading was that the button was broken, or worse, that it had
 *  worked and the screen had not caught up.
 *
 *  The success message is set only after the write resolves, and the list is
 *  reloaded either way so the screen shows what the server actually holds. */
async function runWrite(fn: () => Promise<any>, ok: string | null, setErr: (m: string | null) => void, load: () => void, setMsg?: (m: string | null) => void) {
  setErr(null); setMsg?.(null);
  try { await fn(); if (ok) setMsg?.(ok); }
  catch (e: any) { setErr(e.message || String(e)); }
  finally { load(); }
}
function Banner({ err, msg }: { err?: string | null; msg?: string | null }) {
  return <>{msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}{err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}</>;
}
const ageFrom = (dob?: string | null) => { if (!dob) return null; const d = new Date(dob + 'T00:00:00Z'); if (isNaN(d.getTime())) return null; const n = new Date(); let a = n.getUTCFullYear() - d.getUTCFullYear(); const m = n.getUTCMonth() - d.getUTCMonth(); if (m < 0 || (m === 0 && n.getUTCDate() < d.getUTCDate())) a--; return a; };
const dtLocal = (v?: string | null) => v ? String(v).replace(' ', 'T').slice(0, 16) : '';

// =================================================================== DASHBOARD
function ClickTile({ label, value, accent, hint, onClick }: { label: string; value: any; accent?: string; hint?: string; onClick?: () => void }) {
  return (
    <div onClick={onClick} className={`lg-range-phase2__click-tile-card lg-range-phase2__div-i1 ${(onClick) ? 'lg-range-phase2__div-i1--v1a lg-range-phase2__tile--hover' : 'lg-range-phase2__div-i1--v1b'}`}>
      <div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-range-phase2__click-tile-text">{label}</div>
      <div className="lg-fw-800 lg-mt-1 lg-tabular lg-fs-2xl lg-range-phase2__div-i2" style={cssVars({ '--lg-range-phase2-i2-color': cssPx(accent || BRAND) })}>{value}</div>
      {hint && <div className="lg-fs-sm lg-text-muted lg-mt-1">{hint}</div>}
    </div>
  );
}
export function RangeDashboard({ onNavTab }: { canEdit?: boolean; onNavTab?: (key: string) => void }) {
  const [sum, setSum] = useState<any>(null); const [board, setBoard] = useState<any>(null); const [liab, setLiab] = useState<any>(null);
  const { err, setErr } = useErr();
  useEffect(() => {
    api.rangeSummary().then(setSum).catch((e) => setErr(String(e.message || e)));
    // Both were swallowed, so a failure showed the dashboard's bay and liability
    // tiles as zeroes, which reads as a quiet day rather than as data that never
    // arrived.
    api.rangeBoard().then(setBoard).catch((e: any) => setErr(String(e.message || e)));
    api.rangeLiability().then(setLiab).catch((e: any) => setErr(String(e.message || e)));
  }, []);
  const go = (k: string) => onNavTab && onNavTab(k);
  const s = board?.summary || {};
  const alerts: Array<{ text: string; tab: string }> = [];
  if (sum?.coaches?.permitExpired > 0) alerts.push({ text: `${sum.coaches.permitExpired} coach permit${sum.coaches.permitExpired > 1 ? 's' : ''} expired`, tab: 'coaching' });
  if (sum?.devices?.fault > 0) alerts.push({ text: `${sum.devices.fault} device${sum.devices.fault > 1 ? 's' : ''} in fault`, tab: 'devices' });
  if (sum?.devices?.offline > 0) alerts.push({ text: `${sum.devices.offline} device${sum.devices.offline > 1 ? 's' : ''} offline`, tab: 'devices' });
  if (Number(sum?.orders?.outstanding) > 0) alerts.push({ text: `${fmtMoney(sum.orders.outstanding)} in unpaid orders`, tab: 'payments' });
  return (
    <div>
      <Banner err={err} />
      {alerts.length > 0 && (
        <div className="lg-flex lg-gap-2 lg-wrap lg-mb-2">
          {alerts.map((a, i) => (
            <button key={i} onClick={() => go(a.tab)} className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-fw-700 lg-pointer lg-range-phase2__range-dashboard-btn">
              {/* THE FAILING VALUE IS NOWHERE IN THIS LINE. The chevron was
                  'var(--lg-red-650)' on 'var(--lg-danger-wash)', which is 6.409:1, but `opacity: .6` on
                  the span composited it down to 2.917:1 on the screen. An
                  ancestor opacity is invisible in the source and is where a
                  large share of this product's contrast failures live, so the
                  rule here is: do not fade text. Both glyphs are decoration,
                  because the button already says "3 devices in fault" and
                  clicking it is what opens the tab, so they are marked
                  aria-hidden and painted at the same strength as the words
                  beside them. */}
              <span aria-hidden="true" className="lg-fs-base">⚠</span>{a.text}<span aria-hidden="true">›</span>
            </button>
          ))}
        </div>
      )}

      <div className="lg-fs-sm lg-fw-800 lg-text-muted lg-uppercase lg-range-phase2__range-dashboard-text">Today at the range</div>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <ClickTile label="Bays in service" value={board ? `${s.inService ?? 0}/${s.bays ?? 0}` : '…'} onClick={() => go('board')} />
        <ClickTile label="Booked" value={s.booked ?? 0} onClick={() => go('board')} />
        <ClickTile label="Checked in" value={s.checkedIn ?? 0} accent="var(--lg-teal-750)" onClick={() => go('board')} />
        <ClickTile label="No-shows" value={s.noShow ?? 0} accent={s.noShow ? 'var(--lg-red-650)' : undefined} onClick={() => go('bookings')} />
        <ClickTile label="Completed" value={s.completed ?? 0} onClick={() => go('bookings')} />
      </div>

      <div className="lg-fs-sm lg-fw-800 lg-text-muted lg-uppercase lg-range-phase2__range-dashboard-text">Coaching & programs</div>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <ClickTile label="Active coaches" value={sum ? sum.coaches.active : '…'} hint={sum && sum.coaches.permitExpired ? `${sum.coaches.permitExpired} permit expired` : undefined} accent={sum?.coaches?.permitExpired ? 'var(--lg-amber-750)' : undefined} onClick={() => go('coaching')} />
        <ClickTile label="Upcoming lessons" value={sum ? sum.lessons.upcoming : '…'} onClick={() => go('coaching')} />
        <ClickTile label="Open programs" value={sum ? sum.programs.open : '…'} onClick={() => go('programs')} />
      </div>

      <div className="lg-fs-sm lg-fw-800 lg-text-muted lg-uppercase lg-range-phase2__range-dashboard-text">Money & credit</div>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <ClickTile label="Prepaid balls outstanding" value={liab ? Number(liab.balls).toLocaleString() : '…'} hint={liab ? `${fmtMoney(liab.estimatedValue)} liability` : undefined} accent="var(--lg-amber-750)" onClick={() => go('balls')} />
        <ClickTile label="Unpaid orders" value={sum ? fmtMoney(sum.orders.outstanding) : '…'} accent={Number(sum?.orders?.outstanding) > 0 ? 'var(--lg-red-650)' : undefined} onClick={() => go('payments')} />
        <ClickTile label="Active vouchers" value={sum ? sum.vouchers.active : '…'} hint={sum ? `${fmtMoney(sum.vouchers.dollarsOutstanding)} on dollar vouchers` : undefined} onClick={() => go('vouchers')} />
      </div>

      <div className="lg-fs-sm lg-fw-800 lg-text-muted lg-uppercase lg-range-phase2__range-dashboard-text">Equipment</div>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <ClickTile label="Devices online" value={sum ? `${sum.devices.total - sum.devices.fault - sum.devices.offline}/${sum.devices.total}` : '…'} onClick={() => go('devices')} />
        <ClickTile label="In fault" value={sum ? sum.devices.fault : '…'} accent={sum?.devices?.fault ? 'var(--lg-red-650)' : undefined} onClick={() => go('devices')} />
        <ClickTile label="Offline" value={sum ? sum.devices.offline : '…'} accent={sum?.devices?.offline ? 'var(--lg-amber-750)' : undefined} onClick={() => go('devices')} />
      </div>
    </div>
  );
}

// =================================================================== COACHING
export function Coaching({ canEdit }: { canEdit: boolean }) {
  /* The shared tab strip rather than two plain buttons. Two tabs is still a tab
     strip: it is one stop in the keyboard tab order with the arrows moving
     between them, and the panel below is announced as belonging to the tab. */
  return (
    <ScreenTabs remember="range.coaching" tabs={[
      { key: 'coaches', label: 'Coaches', render: () => <Coaches canEdit={canEdit} /> },
      { key: 'lessons', label: 'Lessons', render: () => <Lessons canEdit={canEdit} /> },
    ]} />
  );
}
const COACH_STATE: Record<string, [string, string, string]> = { active: ['var(--lg-teal-750)', 'var(--lg-success-wash)', 'Active'], suspended: ['var(--lg-amber-750)', 'var(--lg-warning-wash)', 'Suspended'], retired: ['var(--lg-grey-600)', 'var(--lg-row-rule)', 'Retired'] };
function Coaches({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null); const [edit, setEdit] = useState<any | null>(null); const [openId, setOpenId] = useState<string | null>(null);
  const { err, setErr } = useErr();
  const load = () => api.rangeCoaches().then(setRows).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  return (
    <div>
      <div className="lg-flex lg-items-center lg-mb-3">
        <div className="lg-fs-md lg-text-muted">Accredited coaches, their permits and lesson activity. Coaches with an expired permit are flagged.</div>
        {canEdit && <button className="lg-btn lg-ml-auto" onClick={() => setEdit({ status: 'active' })}>+ Add coach</button>}
      </div>
      <Banner err={err} />
      {!rows ? <div className="lg-text-muted">Loading…</div> : rows.length === 0 ? <Empty text="No coaches yet." /> : (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Coach</th><th className="lg-th--last">Permit</th><th className="lg-th--last">Fee arrangement</th><th className="lg-th--last">Lessons</th><th className="lg-th--last">Status</th><th className="lg-th--last"></th></tr></thead>
          <tbody>{rows.map((c) => (
            <tr key={c.id}>
              <td className="lg-td lg-fw-600" >{c.fullName}<div className="lg-fs-sm lg-text-muted">{c.email || ''}{c.phone ? ` · ${c.phone}` : ''}</div></td>
              <td className="lg-td">{c.permitNumber || '—'}{c.permitExpiry && <div className="lg-fs-sm"><span {...chip(...(c.permitExpired ? ['var(--lg-red-650)', 'var(--lg-danger-wash)'] : ['var(--lg-blue-650)', 'var(--lg-grey-50-4)']) as [string, string])}>{c.permitExpired ? 'Expired ' : 'Valid to '}{c.permitExpiry}</span></div>}</td>
              <td className="lg-td lg-fs-md lg-text-muted lg-range-phase2__coaches-cell">{c.feeArrangement || '—'}</td>
              <td className="lg-td lg-tabular" >{c.lessonCount}</td>
              <td className="lg-td"><span {...chip(...(COACH_STATE[c.status] || COACH_STATE.active).slice(0, 2) as [string, string])}>{(COACH_STATE[c.status] || COACH_STATE.active)[2]}</span></td>
              <td className="lg-td lg-text-right lg-nowrap" ><button className="lg-btn--ghost" onClick={() => setOpenId(c.id)}>Availability</button>{canEdit && <button className="lg-btn--ghost" onClick={() => setEdit(c)}>Edit</button>}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {edit && <CoachEditor coach={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
      {openId && <AvailabilityPanel coachId={openId} coach={rows?.find((c) => c.id === openId)} canEdit={canEdit} onClose={() => setOpenId(null)} />}
    </div>
  );
}
function CoachEditor({ coach, onClose, onSaved }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [f, setF] = useState<any>({ ...coach }); const { err, setErr } = useErr(); const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  async function save() { setBusy(true); setErr(null); try { await api.rangeSaveCoach(f); onSaved(); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); } }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-phase2__coach-editor-col" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-phase2__coach-editor-heading">{f.id ? 'Edit coach' : 'Add coach'}</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body"><Banner err={err} />
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Full name</label><input className="lg-input" value={f.fullName || ''} onChange={(e) => set('fullName', e.target.value)} /></div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Email</label><input className="lg-input" value={f.email || ''} onChange={(e) => set('email', e.target.value)} /></div>
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Phone</label><input className="lg-input" value={f.phone || ''} onChange={(e) => set('phone', e.target.value)} /></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Permit / accreditation no.</label><input className="lg-input" value={f.permitNumber || ''} onChange={(e) => set('permitNumber', e.target.value)} /></div>
          <div className="lg-field lg-range-phase2__coach-editor-col-2"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Permit expiry</label><DateInput type="date" className="lg-input" value={f.permitExpiry || ''} onChange={(e) => set('permitExpiry', e.target.value)} /></div>
        </div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Credentials</label><input className="lg-input" value={f.credentials || ''} onChange={(e) => set('credentials', e.target.value)} placeholder="e.g. PGA Australia — Vocational" /></div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Fee arrangement</label><input className="lg-input" value={f.feeArrangement || ''} onChange={(e) => set('feeArrangement', e.target.value)} placeholder="e.g. Council retains 20% of lesson fee" /></div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Bio</label><textarea className="lg-input lg-range-phase2__coach-editor-textarea" value={f.bio || ''} onChange={(e) => set('bio', e.target.value)} /></div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Status</label><select className="lg-input" value={f.status || 'active'} onChange={(e) => set('status', e.target.value)}><option value="active">Active</option><option value="suspended">Suspended</option><option value="retired">Retired</option></select></div>
      </div>
      <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={save}>Save coach</button></div>
    </div></div>
  );
}
function AvailabilityPanel({ coachId, coach, canEdit, onClose }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [rows, setRows] = useState<any[] | null>(null); const [bays, setBays] = useState<any[]>([]);
  const [f, setF] = useState<any>({ weekday: 1, start: '09:00', end: '12:00', bayId: '' }); const { err, setErr } = useErr(); const [busy, setBusy] = useState(false);
  const load = () => api.rangeAvailability(coachId).then(setRows).catch((e) => setErr(String(e.message || e)));
  // The bay picker for an availability window. Swallowed before, so a failure
  // left "Any bay" as the only choice with nothing said.
  useEffect(() => { load(); api.rangeBays().then((b) => setBays(b.filter((x: any) => x.status === 'in_service'))).catch((e: any) => setErr(String(e.message || e))); /* eslint-disable-next-line */ }, [coachId]);
  async function add() { setBusy(true); setErr(null); try { await api.rangeSaveAvailability({ coachId, weekday: Number(f.weekday), startMin: timeToMin(f.start), endMin: timeToMin(f.end), bayId: f.bayId || null }); load(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  async function del(id: string) { runWrite(() => api.rangeDeleteAvailability(id), null, setErr, load); }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-phase2__availability-panel-col" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-phase2__coach-editor-heading">Availability — {coach?.fullName}</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body"><Banner err={err} />
        <div className="lg-fs-md lg-text-muted">Weekly windows the coach is available. Lessons can only be booked inside one of these windows.</div>
        {!rows ? <div className="lg-text-muted lg-mt-3">Loading…</div> : rows.length === 0 ? <div className="lg-mt-3 lg-fs-md lg-text-muted">No availability set — add a window below.</div> : (
          <table className="lg-table lg-mt-3" >
            <thead><tr><th className="lg-th--last">Day</th><th className="lg-th--last">From</th><th className="lg-th--last">To</th><th className="lg-th--last">Bay</th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
            <tbody>{rows.map((a) => (
              <tr key={a.id}><td className="lg-td lg-fw-600" >{DOW[a.weekday]}</td><td className="lg-td">{minToTime(a.startMin)}</td><td className="lg-td">{minToTime(a.endMin)}</td><td className="lg-td">{a.bayNumber ? `Bay ${a.bayNumber}` : 'Any'}</td>{canEdit && <td className="lg-td lg-text-right" ><button className="lg-pointer lg-fs-sm lg-fw-700 lg-text-brand lg-range-phase2__availability-panel-btn" onClick={() => del(a.id)}>Remove</button></td>}</tr>
            ))}</tbody>
          </table>
        )}
        {canEdit && (
          <div className="lg-p-3 lg-mt-3 lg-flex lg-gap-2 lg-items-end lg-wrap lg-range-phase2__availability-panel-box">
            <div><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Day</label><select className="lg-input lg-mb-0 lg-range-phase2__availability-panel-select" value={f.weekday} onChange={(e) => setF({ ...f, weekday: e.target.value })}>{DOW.map((d, i) => <option key={i} value={i}>{d}</option>)}</select></div>
            <div><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">From</label><input type="time" className="lg-input lg-mb-0 lg-range-phase2__availability-panel-input" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></div>
            <div><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">To</label><input type="time" className="lg-input lg-mb-0 lg-range-phase2__availability-panel-input" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></div>
            <div><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Bay</label><select className="lg-input lg-mb-0 lg-range-phase2__availability-panel-select-2" value={f.bayId} onChange={(e) => setF({ ...f, bayId: e.target.value })}><option value="">Any</option>{bays.map((b) => <option key={b.id} value={b.id}>Bay {b.bayNumber}</option>)}</select></div>
            <button className="lg-btn" disabled={busy} onClick={add}>Add window</button>
          </div>
        )}
      </div>
    </div></div>
  );
}

const LESSON_STATE: Record<string, [string, string, string]> = { booked: ['var(--lg-brand)', 'var(--lg-brand-chip)', 'Booked'], completed: ['var(--lg-teal-750)', 'var(--lg-success-wash)', 'Completed'], cancelled: ['var(--lg-grey-600)', 'var(--lg-row-rule)', 'Cancelled'], no_show: ['var(--lg-red-650)', 'var(--lg-danger-wash)', 'No-show'] };
function Lessons({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null); const [creating, setCreating] = useState(false);
  const { err, setErr, msg, setMsg } = useErr(); const [busy, setBusy] = useState(false);
  const load = () => api.rangeLessons().then(setRows).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  async function act(fn: () => Promise<any>, m: string) { setBusy(true); setErr(null); try { await fn(); setMsg(m); load(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <div>
      <div className="lg-flex lg-items-center lg-mb-3">
        <div className="lg-fs-md lg-text-muted">One-on-one and group lessons. Bookings respect each coach's availability and prevent bay/coach clashes.</div>
        {canEdit && <button className="lg-btn lg-ml-auto" onClick={() => setCreating(true)}>+ Book lesson</button>}
      </div>
      <Banner err={err} msg={msg} />
      {!rows ? <div className="lg-text-muted">Loading…</div> : rows.length === 0 ? <Empty text="No lessons booked yet." /> : (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Ref</th><th className="lg-th--last">Date / time</th><th className="lg-th--last">Coach</th><th className="lg-th--last">Customer</th><th className="lg-th--last">Type</th><th className="lg-th--last lg-text-right" >Price</th><th className="lg-th--last">Status</th><th className="lg-th--last"></th></tr></thead>
          <tbody>{rows.map((l) => (
            <tr key={l.id}>
              <td className="lg-td lg-fs-sm lg-range-phase2__lessons-cell">{l.reference}</td>
              <td className="lg-td">{l.lessonDate}<div className="lg-fs-md lg-text-muted">{minToTime(l.startMin)} · {l.durationMin}min · {l.bayNumber ? `Bay ${l.bayNumber}` : '—'}</div></td>
              <td className="lg-td">{l.coachName || '—'}</td>
              <td className="lg-td">{l.customerName || <span className="lg-fs-md lg-text-muted">Group</span>}</td>
              <td className="lg-td lg-capitalize" >{l.lessonType}</td>
              <td className="lg-td lg-text-right lg-tabular" >{fmtMoney(l.price)}</td>
              <td className="lg-td"><span {...chip(...(LESSON_STATE[l.status] || LESSON_STATE.booked).slice(0, 2) as [string, string])}>{(LESSON_STATE[l.status] || LESSON_STATE.booked)[2]}</span></td>
              <td className="lg-td lg-text-right lg-nowrap" >{canEdit && l.status === 'booked' && (<>
                <button className="lg-pointer lg-fs-sm lg-fw-700 lg-text-brand lg-range-phase2__availability-panel-btn" disabled={busy} onClick={() => act(() => api.rangeCompleteLesson(l.id, 'attended'), 'Lesson completed.')}>Complete</button>{' '}
                <button className="lg-pointer lg-fs-sm lg-fw-700 lg-text-brand lg-range-phase2__availability-panel-btn" disabled={busy} onClick={() => act(() => api.rangeNoShowLesson(l.id), 'Marked no-show.')}>No-show</button>{' '}
                <button className="lg-pointer lg-fs-sm lg-fw-700 lg-range-phase2__lessons-btn" disabled={busy} onClick={() => act(() => api.rangeCancelLesson(l.id), 'Lesson cancelled.')}>Cancel</button>
              </>)}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {creating && <LessonModal onClose={() => setCreating(false)} onSaved={() => { setCreating(false); setMsg('Lesson booked.'); load(); }} />}
    </div>
  );
}
function LessonModal({ onClose, onSaved }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [coaches, setCoaches] = useState<any[]>([]); const [bays, setBays] = useState<any[]>([]);
  const [cust, setCust] = useState<{ id: string; name: string } | null>(null);
  const [f, setF] = useState<any>({ coachId: '', bayId: '', lessonType: 'individual', lessonDate: todayIso(), start: '10:00', durationMin: 60, price: 95 });
  const { err, setErr } = useErr(); const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  // The coach and bay pickers. Both swallowed before, so a failed load left the
  // lesson form unfillable with no explanation of why nobody could be chosen.
  useEffect(() => { api.rangeCoaches().then((c) => setCoaches(c.filter((x: any) => x.status === 'active'))).catch((e: any) => setErr(String(e.message || e))); api.rangeBays().then((b) => setBays(b.filter((x: any) => x.status === 'in_service'))).catch((e: any) => setErr(String(e.message || e))); }, []);
  const form = useDialogForm();
  async function save() { setBusy(true); setErr(null); try { await api.rangeCreateLesson({ coachId: f.coachId, customerId: cust?.id || null, bayId: f.bayId || null, lessonType: f.lessonType, lessonDate: f.lessonDate, startMin: timeToMin(f.start), durationMin: Number(f.durationMin), price: Number(f.price) }); onSaved(); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); } }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-phase2__coach-editor-col" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-phase2__coach-editor-heading">Book a lesson</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body"><Banner err={err} />
        {form.banner}
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label" htmlFor={form.id('coachId')}>Coach<RequiredMark /></label><select {...form.require('coachId', 'Coach', f.coachId)} className="lg-input" value={f.coachId} onChange={(e) => set('coachId', e.target.value)}><option value="">— Select —</option>{coaches.map((c) => <option key={c.id} value={c.id}>{c.fullName}</option>)}</select></div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Customer {f.lessonType !== 'individual' && <span className="lg-fs-md lg-text-muted">(optional for group)</span>}</label><CustomerPicker value={cust} onPick={setCust} /></div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Type</label><select className="lg-input" value={f.lessonType} onChange={(e) => set('lessonType', e.target.value)}><option value="individual">Individual</option><option value="group">Group</option><option value="clinic">Clinic</option></select></div>
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Bay</label><select className="lg-input" value={f.bayId} onChange={(e) => set('bayId', e.target.value)}><option value="">Coach's bay</option>{bays.map((b) => <option key={b.id} value={b.id}>Bay {b.bayNumber}</option>)}</select></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Date</label><DateInput type="date" className="lg-input" value={f.lessonDate} onChange={(e) => set('lessonDate', e.target.value)} /></div>
          <div className="lg-field lg-range-phase2__availability-panel-input"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Start</label><input type="time" className="lg-input" value={f.start} onChange={(e) => set('start', e.target.value)} /></div>
          <div className="lg-field lg-range-phase2__lesson-modal-col"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Mins</label><input type="number" className="lg-input" value={f.durationMin} onChange={(e) => set('durationMin', e.target.value)} /></div>
        </div>
        <div className="lg-field lg-range-phase2__lesson-modal-col-2"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Price</label><input type="number" step="0.01" className="lg-input" value={f.price} onChange={(e) => set('price', e.target.value)} /></div>
      </div>
      <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">Book lesson</button></div>
    </div></div>
  );
}

// =================================================================== PROGRAMS
const PROG_STATE: Record<string, [string, string, string]> = { open: ['var(--lg-teal-750)', 'var(--lg-success-wash)', 'Open'], closed: ['var(--lg-amber-750)', 'var(--lg-warning-wash)', 'Closed'], archived: ['var(--lg-grey-600)', 'var(--lg-row-rule)', 'Archived'] };
export function Programs({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null); const [edit, setEdit] = useState<any | null>(null); const [openId, setOpenId] = useState<string | null>(null);
  const { err, setErr } = useErr();
  const load = () => api.rangePrograms().then(setRows).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  const TYPE: Record<string, string> = { kids_club: 'Kids Club', clinic: 'Clinic', camp: 'Camp', league: 'League' };
  return (
    <div>
      <div className="lg-flex lg-items-center lg-mb-3">
        <div className="lg-fs-md lg-text-muted">Kids Club, clinics, camps and leagues — with sessions, capacity and enrolments (junior age rules enforced).</div>
        {canEdit && <button className="lg-btn lg-ml-auto" onClick={() => setEdit({ programType: 'kids_club', status: 'open', capacity: 12 })}>+ Add program</button>}
      </div>
      <Banner err={err} />
      {!rows ? <div className="lg-text-muted">Loading…</div> : rows.length === 0 ? <Empty text="No programs yet." /> : (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Program</th><th className="lg-th--last">Type</th><th className="lg-th--last">Ages</th><th className="lg-th--last">Enrolled</th><th className="lg-th--last">Waitlist</th><th className="lg-th--last">Sessions</th><th className="lg-th--last lg-text-right" >Price</th><th className="lg-th--last">Status</th><th className="lg-th--last"></th></tr></thead>
          <tbody>{rows.map((p) => (
            <tr key={p.id}>
              <td className="lg-td lg-fw-600" >{p.name}</td>
              <td className="lg-td">{TYPE[p.programType] || p.programType}</td>
              <td className="lg-td">{p.ageMin != null || p.ageMax != null ? `${p.ageMin ?? ''}–${p.ageMax ?? ''}` : 'Any'}</td>
              <td className="lg-td lg-tabular" >{p.enrolled}/{p.capacity}</td>
              <td className="lg-td lg-tabular" >{p.waitlisted || '—'}</td>
              <td className="lg-td lg-tabular" >{p.sessions}</td>
              <td className="lg-td lg-text-right lg-tabular" >{fmtMoney(p.price)}</td>
              <td className="lg-td"><span {...chip(...(PROG_STATE[p.status] || PROG_STATE.open).slice(0, 2) as [string, string])}>{(PROG_STATE[p.status] || PROG_STATE.open)[2]}</span></td>
              <td className="lg-td lg-text-right lg-nowrap" ><button className="lg-btn--ghost" onClick={() => setOpenId(p.id)}>Open</button>{canEdit && <button className="lg-btn--ghost" onClick={() => setEdit(p)}>Edit</button>}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {edit && <ProgramEditor program={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
      {openId && <ProgramPanel programId={openId} canEdit={canEdit} onClose={() => setOpenId(null)} onChanged={load} />}
    </div>
  );
}
function ProgramEditor({ program, onClose, onSaved }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [f, setF] = useState<any>({ ...program }); const { err, setErr } = useErr(); const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  async function save() { setBusy(true); setErr(null); try { await api.rangeSaveProgram(f); onSaved(); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); } }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-phase2__coach-editor-col" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-phase2__coach-editor-heading">{f.id ? 'Edit program' : 'Add program'}</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body"><Banner err={err} />
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Name</label><input className="lg-input" value={f.name || ''} onChange={(e) => set('name', e.target.value)} /></div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Type</label><select className="lg-input" value={f.programType} onChange={(e) => set('programType', e.target.value)}><option value="kids_club">Kids Club</option><option value="clinic">Clinic</option><option value="camp">Camp</option><option value="league">League</option></select></div>
          <div className="lg-field lg-range-phase2__availability-panel-input"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Capacity</label><input type="number" className="lg-input" value={f.capacity ?? 12} onChange={(e) => set('capacity', e.target.value)} /></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-range-phase2__program-editor-col"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Min age</label><input type="number" className="lg-input" value={f.ageMin ?? ''} onChange={(e) => set('ageMin', e.target.value)} /></div>
          <div className="lg-field lg-range-phase2__program-editor-col"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Max age</label><input type="number" className="lg-input" value={f.ageMax ?? ''} onChange={(e) => set('ageMax', e.target.value)} /></div>
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Price</label><input type="number" step="0.01" className="lg-input" value={f.price ?? 0} onChange={(e) => set('price', e.target.value)} /></div>
        </div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Inclusions</label><textarea className="lg-input lg-range-phase2__coach-editor-textarea" value={f.inclusions || ''} onChange={(e) => set('inclusions', e.target.value)} /></div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Status</label><select className="lg-input" value={f.status || 'open'} onChange={(e) => set('status', e.target.value)}><option value="open">Open</option><option value="closed">Closed</option><option value="archived">Archived</option></select></div>
      </div>
      <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={save}>Save program</button></div>
    </div></div>
  );
}
const ENROL_STATE: Record<string, [string, string, string]> = { enrolled: ['var(--lg-teal-750)', 'var(--lg-success-wash)', 'Enrolled'], waitlisted: ['var(--lg-amber-750)', 'var(--lg-warning-wash)', 'Waitlisted'], cancelled: ['var(--lg-grey-600)', 'var(--lg-row-rule)', 'Cancelled'], completed: ['var(--lg-blue-650)', 'var(--lg-grey-50-4)', 'Completed'] };
function ProgramPanel({ programId, canEdit, onClose, onChanged }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [data, setData] = useState<any>(null); const [enrolling, setEnrolling] = useState(false); const [addingSession, setAddingSession] = useState(false);
  const { err, setErr, msg, setMsg } = useErr(); const [busy, setBusy] = useState(false);
  const load = () => api.rangeProgram(programId).then(setData).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [programId]);
  async function act(fn: () => Promise<any>, m: string) { setBusy(true); setErr(null); try { await fn(); setMsg(m); load(); onChanged && onChanged(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  const p = data?.program;
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-phase2__program-panel-col" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-phase2__coach-editor-heading">{p ? p.name : 'Program'}</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body"><Banner err={err} msg={msg} />
        {!data ? <div className="lg-text-muted">Loading…</div> : (<>
          <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
            <Tile label="Enrolled" value={`${data.enrolments.filter((e: any) => e.status === 'enrolled').length}/${p.capacity}`} />
            <Tile label="Waitlisted" value={data.enrolments.filter((e: any) => e.status === 'waitlisted').length} accent="var(--lg-amber-750)" />
            <Tile label="Sessions" value={data.sessions.length} />
            <Tile label="Price" value={fmtMoney(p.price)} />
          </div>
          <div className="lg-flex lg-items-center lg-mb-2">
            <div className="lg-fw-700 lg-text-brand">Sessions</div>
            {canEdit && <button className="lg-btn--sm lg-ml-auto" onClick={() => setAddingSession(true)}>+ Session</button>}
          </div>
          {data.sessions.length === 0 ? <div className="lg-fs-md lg-text-muted">No sessions scheduled.</div> : (
            <table className="lg-table lg-mb-4" ><thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Time</th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
              <tbody>{data.sessions.map((s: any) => (<tr key={s.id}><td className="lg-td">{s.sessionDate}</td><td className="lg-td">{s.startMin != null ? `${minToTime(s.startMin)}–${minToTime(s.endMin)}` : '—'}</td>{canEdit && <td className="lg-td lg-text-right" ><button className="lg-pointer lg-fs-sm lg-fw-700 lg-text-brand lg-range-phase2__availability-panel-btn" onClick={() => act(() => api.rangeDeleteSession(s.id), 'Session removed.')}>Remove</button></td>}</tr>))}</tbody>
            </table>
          )}
          <div className="lg-flex lg-items-center lg-mb-2">
            <div className="lg-fw-700 lg-text-brand">Enrolments</div>
            {canEdit && <button className="lg-btn--sm lg-ml-auto" onClick={() => setEnrolling(true)}>+ Enrol</button>}
          </div>
          {data.enrolments.length === 0 ? <div className="lg-fs-md lg-text-muted">No enrolments yet.</div> : (
            <table className="lg-table"><thead><tr><th className="lg-th--last">Participant</th><th className="lg-th--last">Age</th><th className="lg-th--last">Account</th><th className="lg-th--last">Status</th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
              <tbody>{data.enrolments.map((e: any) => { const age = ageFrom(e.memberDob); return (
                <tr key={e.id}><td className="lg-td lg-fw-600" >{e.participantName || e.memberName}<div className="lg-fs-md lg-text-muted">{e.reference}</div></td>
                  <td className="lg-td">{age != null ? age : '—'}</td>
                  <td className="lg-td">{e.customerName || '—'}</td>
                  <td className="lg-td"><span {...chip(...(ENROL_STATE[e.status] || ENROL_STATE.enrolled).slice(0, 2) as [string, string])}>{(ENROL_STATE[e.status] || ENROL_STATE.enrolled)[2]}</span></td>
                  {canEdit && <td className="lg-td lg-text-right lg-nowrap" >
                    {e.status === 'waitlisted' && <button className="lg-pointer lg-fs-sm lg-fw-700 lg-text-brand lg-range-phase2__availability-panel-btn" disabled={busy} onClick={() => act(() => api.rangeEnrolStatus(e.id, 'enrolled'), 'Promoted from waitlist.')}>Promote</button>}{' '}
                    {e.status === 'enrolled' && <button className="lg-pointer lg-fs-sm lg-fw-700 lg-text-brand lg-range-phase2__availability-panel-btn" disabled={busy} onClick={() => act(() => api.rangeEnrolStatus(e.id, 'completed'), 'Marked completed.')}>Complete</button>}{' '}
                    {e.status !== 'cancelled' && <button className="lg-pointer lg-fs-sm lg-fw-700 lg-range-phase2__lessons-btn" disabled={busy} onClick={() => act(() => api.rangeEnrolStatus(e.id, 'cancelled'), 'Enrolment cancelled.')}>Cancel</button>}
                  </td>}
                </tr>
              ); })}</tbody>
            </table>
          )}
        </>)}
      </div>
      {enrolling && <EnrolModal programId={programId} onClose={() => setEnrolling(false)} onSaved={(m: string) => { setEnrolling(false); setMsg(m); load(); onChanged && onChanged(); }} />}
      {addingSession && <SessionModal programId={programId} onClose={() => setAddingSession(false)} onSaved={() => { setAddingSession(false); setMsg('Session added.'); load(); }} />}
    </div></div>
  );
}
function SessionModal({ programId, onClose, onSaved }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [f, setF] = useState<any>({ sessionDate: todayIso(), start: '10:00', end: '11:00' }); const { err, setErr } = useErr(); const [busy, setBusy] = useState(false);
  async function save() { setBusy(true); setErr(null); try { await api.rangeSaveSession({ programId, sessionDate: f.sessionDate, startMin: timeToMin(f.start), endMin: timeToMin(f.end) }); onSaved(); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); } }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-phase2__session-modal-col" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-phase2__coach-editor-heading">Add session</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body"><Banner err={err} />
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Date</label><DateInput type="date" className="lg-input" value={f.sessionDate} onChange={(e) => setF({ ...f, sessionDate: e.target.value })} /></div>
        <div className="lg-flex lg-gap-3"><div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">From</label><input type="time" className="lg-input" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></div><div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">To</label><input type="time" className="lg-input" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></div></div>
      </div>
      <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={save}>Add</button></div>
    </div></div>
  );
}
function EnrolModal({ programId, onClose, onSaved }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [cust, setCust] = useState<{ id: string; name: string } | null>(null); const [members, setMembers] = useState<any[]>([]);
  const [memberId, setMemberId] = useState(''); const [participantName, setParticipantName] = useState('');
  const { err, setErr } = useErr(); const [busy, setBusy] = useState(false);
  // The household members of the chosen customer. Swallowed before, so a failed
  // load looked exactly like a customer with no children on the account, and the
  // enrolment was made against the wrong participant.
  useEffect(() => { if (cust) api.rangeMembers(cust.id).then(setMembers).catch((e: any) => { setMembers([]); setErr(String(e.message || e)); }); else { setMembers([]); setMemberId(''); } }, [cust]);
  async function save() { setBusy(true); setErr(null); try { const r = await api.rangeEnrol({ programId, customerId: cust?.id || null, memberId: memberId || null, participantName: participantName || null }); onSaved(r.status === 'waitlisted' ? 'Program full — added to the waitlist.' : 'Enrolled.'); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); } }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-phase2__enrol-modal-col" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-phase2__coach-editor-heading">Enrol a participant</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body"><Banner err={err} />
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Account / parent</label><CustomerPicker value={cust} onPick={setCust} /></div>
        {members.length > 0 && <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Household member (junior)</label><select className="lg-input" value={memberId} onChange={(e) => { setMemberId(e.target.value); const m = members.find((x) => x.id === e.target.value); if (m) setParticipantName(m.fullName); }}><option value="">— The account holder —</option>{members.map((m) => <option key={m.id} value={m.id}>{m.fullName}{m.dateOfBirth ? ` (age ${ageFrom(m.dateOfBirth)})` : ''}</option>)}</select></div>}
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Participant name</label><input className="lg-input" value={participantName} onChange={(e) => setParticipantName(e.target.value)} placeholder="Who is attending" /></div>
        <div className="lg-fs-md lg-text-muted">If the program has an age range, a junior outside it is rejected. Beyond capacity, the enrolment is waitlisted automatically.</div>
      </div>
      <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={save}>Enrol</button></div>
    </div></div>
  );
}

// =================================================================== HOUSEHOLDS
export function Households({ canEdit }: { canEdit: boolean }) {
  const [cust, setCust] = useState<{ id: string; name: string } | null>(null); const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null); const { err, setErr } = useErr();
  const load = () => { if (cust) api.rangeMembers(cust.id).then(setRows).catch((e) => setErr(String(e.message || e))); };
  useEffect(() => { if (cust) load(); else setRows([]); /* eslint-disable-next-line */ }, [cust]);
  return (
    <div>
      <div className="lg-mb-3 lg-fs-md lg-text-muted">Dependants linked to a customer account — used for junior participation, emergency contacts and medical notes.</div>
      <div className="lg-mb-4 lg-range-phase2__households-col"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Customer account</label><CustomerPicker value={cust} onPick={setCust} /></div>
      <Banner err={err} />
      {cust && (<>
        <div className="lg-flex lg-items-center lg-mb-3">
          <div className="lg-fw-700 lg-text-brand">Household members — {cust.name}</div>
          {canEdit && <button className="lg-btn lg-ml-auto" onClick={() => setEdit({ customerId: cust.id })}>+ Add member</button>}
        </div>
        {rows.length === 0 ? <Empty text="No household members recorded for this account." /> : (
          <table className="lg-table">
            <thead><tr><th className="lg-th--last">Name</th><th className="lg-th--last">Age</th><th className="lg-th--last">Emergency contact</th><th className="lg-th--last">Medical notes</th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
            <tbody>{rows.map((m) => (
              <tr key={m.id}><td className="lg-td lg-fw-600" >{m.fullName}<div className="lg-fs-md lg-text-muted">{m.dateOfBirth || ''}</div></td>
                <td className="lg-td">{ageFrom(m.dateOfBirth) ?? '—'}</td>
                <td className="lg-td">{m.emergencyContact || '—'}</td>
                <td className="lg-td lg-fs-md lg-text-muted lg-range-phase2__households-cell">{m.medicalNotes || '—'}</td>
                {canEdit && <td className="lg-td lg-text-right lg-nowrap" ><button className="lg-btn--ghost" onClick={() => setEdit(m)}>Edit</button><button className="lg-pointer lg-fs-sm lg-fw-700 lg-text-brand lg-range-phase2__availability-panel-btn" onClick={() => runWrite(() => api.rangeDeleteMember(m.id), null, setErr, load)}>Remove</button></td>}
              </tr>
            ))}</tbody>
          </table>
        )}
      </>)}
      {edit && <MemberEditor member={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}
function MemberEditor({ member, onClose, onSaved }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [f, setF] = useState<any>({ ...member }); const { err, setErr } = useErr(); const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  async function save() { setBusy(true); setErr(null); try { await api.rangeSaveMember(f); onSaved(); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); } }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-phase2__enrol-modal-col" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-phase2__coach-editor-heading">{f.id ? 'Edit member' : 'Add household member'}</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body"><Banner err={err} />
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Full name</label><input className="lg-input" value={f.fullName || ''} onChange={(e) => set('fullName', e.target.value)} /></div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Date of birth</label><DateInput type="date" className="lg-input" value={f.dateOfBirth || ''} onChange={(e) => set('dateOfBirth', e.target.value)} /></div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Emergency contact</label><input className="lg-input" value={f.emergencyContact || ''} onChange={(e) => set('emergencyContact', e.target.value)} /></div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Medical notes</label><textarea className="lg-input lg-range-phase2__coach-editor-textarea" value={f.medicalNotes || ''} onChange={(e) => set('medicalNotes', e.target.value)} /></div>
      </div>
      <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={save}>Save member</button></div>
    </div></div>
  );
}

// =================================================================== VOUCHERS + PROMOTIONS
export function Vouchers({ canEdit }: { canEdit: boolean }) {
  return (
    <ScreenTabs remember="range.vouchers" tabs={[
      { key: 'vouchers', label: 'Gift vouchers', render: () => <VoucherList canEdit={canEdit} /> },
      { key: 'promotions', label: 'Promotions', render: () => <Promotions canEdit={canEdit} /> },
    ]} />
  );
}
const VOUCHER_STATE: Record<string, [string, string, string]> = { active: ['var(--lg-teal-750)', 'var(--lg-success-wash)', 'Active'], redeemed: ['var(--lg-blue-650)', 'var(--lg-grey-50-4)', 'Redeemed'], expired: ['var(--lg-red-650)', 'var(--lg-danger-wash)', 'Expired'], cancelled: ['var(--lg-grey-600)', 'var(--lg-row-rule)', 'Cancelled'] };
function VoucherList({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null); const [issuing, setIssuing] = useState(false); const [redeeming, setRedeeming] = useState(false);
  const { err, setErr, msg, setMsg } = useErr();
  const load = () => api.rangeVouchers().then(setRows).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  return (
    <div>
      <div className="lg-flex lg-items-center lg-mb-3 lg-gap-2">
        <div className="lg-fs-md lg-text-muted">Gift vouchers (dollar or product). Expiry is held to at least 3 years, per the ACL.</div>
        {canEdit && <button className="lg-btn--ghost lg-ml-auto" onClick={() => setRedeeming(true)}>Redeem</button>}
        {canEdit && <button className="lg-btn" onClick={() => setIssuing(true)}>+ Issue voucher</button>}
      </div>
      <Banner err={err} msg={msg} />
      {!rows ? <div className="lg-text-muted">Loading…</div> : rows.length === 0 ? <Empty text="No vouchers issued." /> : (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Code</th><th className="lg-th--last">Type</th><th className="lg-th--last lg-text-right" >Value</th><th className="lg-th--last lg-text-right" >Remaining</th><th className="lg-th--last">Expires</th><th className="lg-th--last">Status</th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
          <tbody>{rows.map((v) => (
            <tr key={v.id}>
              <td className="lg-td lg-fw-700 lg-range-phase2__lessons-cell">{v.code}</td>
              <td className="lg-td">{v.voucherType === 'product' ? `Product${v.productName ? ` · ${v.productName}` : ''}` : 'Dollar'}</td>
              <td className="lg-td lg-text-right lg-tabular" >{v.voucherType === 'dollar' ? fmtMoney(v.value) : v.value}</td>
              <td className="lg-td lg-text-right lg-tabular lg-fw-700" >{v.voucherType === 'dollar' ? fmtMoney(v.remaining) : v.remaining}</td>
              <td className="lg-td">{v.expiresOn || '—'}</td>
              <td className="lg-td"><span {...chip(...(VOUCHER_STATE[v.status] || VOUCHER_STATE.active).slice(0, 2) as [string, string])}>{(VOUCHER_STATE[v.status] || VOUCHER_STATE.active)[2]}</span></td>
              {canEdit && <td className="lg-td lg-text-right" >{v.status === 'active' && <button className="lg-pointer lg-fs-sm lg-fw-700 lg-range-phase2__lessons-btn" onClick={() => runWrite(() => api.rangeVoidVoucher(v.id), 'Voucher cancelled.', setErr, load, setMsg)}>Void</button>}</td>}
            </tr>
          ))}</tbody>
        </table>
      )}
      {issuing && <IssueVoucherModal onClose={() => setIssuing(false)} onSaved={(code: string) => { setIssuing(false); setMsg(`Voucher ${code} issued.`); load(); }} />}
      {redeeming && <RedeemVoucherModal onClose={() => setRedeeming(false)} onDone={(m: string) => { setRedeeming(false); setMsg(m); load(); }} />}
    </div>
  );
}
function IssueVoucherModal({ onClose, onSaved }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [products, setProducts] = useState<any[]>([]);
  const [f, setF] = useState<any>({ voucherType: 'dollar', value: 50, productId: '', recipientName: '', expiresOn: '' });
  const { err, setErr } = useErr(); const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  // The products a voucher can be issued against. Swallowed before.
  useEffect(() => { api.rangeProducts().then(setProducts).catch((e: any) => setErr(String(e.message || e))); }, []);
  async function save() { setBusy(true); setErr(null); try { const r = await api.rangeIssueVoucher(f); onSaved(r.code); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); } }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-phase2__issue-voucher-modal-col" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-phase2__coach-editor-heading">Issue a gift voucher</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body"><Banner err={err} />
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Type</label><select className="lg-input" value={f.voucherType} onChange={(e) => set('voucherType', e.target.value)}><option value="dollar">Dollar value</option><option value="product">Product (e.g. buckets)</option></select></div>
        {f.voucherType === 'product' && <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Product</label><select className="lg-input" value={f.productId} onChange={(e) => set('productId', e.target.value)}><option value="">— Select —</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>}
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">{f.voucherType === 'dollar' ? 'Dollar value' : 'Quantity'}</label><input type="number" step="0.01" className="lg-input" value={f.value} onChange={(e) => set('value', e.target.value)} /></div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Recipient name</label><input className="lg-input" value={f.recipientName} onChange={(e) => set('recipientName', e.target.value)} /></div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Expiry (optional — min 3 years enforced)</label><DateInput type="date" className="lg-input" value={f.expiresOn} onChange={(e) => set('expiresOn', e.target.value)} /></div>
      </div>
      <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={save}>Issue voucher</button></div>
    </div></div>
  );
}
function RedeemVoucherModal({ onClose, onDone }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [code, setCode] = useState(''); const [amount, setAmount] = useState(''); const { err, setErr } = useErr(); const [busy, setBusy] = useState(false);
  const form = useDialogForm();
  async function go() { setBusy(true); setErr(null); try { const r = await api.rangeRedeemVoucher({ code, amount: Number(amount) }); onDone(`Redeemed. ${r.status === 'redeemed' ? 'Voucher fully spent.' : `${r.remaining} remaining.`}`); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); } }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-phase2__session-modal-col" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-phase2__coach-editor-heading">Redeem a voucher</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body"><Banner err={err} />
        {form.banner}
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label" htmlFor={form.id('code')}>Voucher code<RequiredMark /></label><input {...form.require('code', 'Voucher code', code)} className="lg-input lg-range-phase2__lessons-cell" value={code} onChange={(e) => setCode(e.target.value)} /></div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Amount / quantity to redeem</label><input type="number" step="0.01" className="lg-input" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
      </div>
      <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(go, { busy })} className="lg-btn">Redeem</button></div>
    </div></div>
  );
}
function Promotions({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null); const [edit, setEdit] = useState<any | null>(null); const { err, setErr, msg, setMsg } = useErr();
  const load = () => api.rangePromotions().then(setRows).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  return (
    <div>
      <div className="lg-flex lg-items-center lg-mb-3">
        <div className="lg-fs-md lg-text-muted">Discount codes and concessions applied at the counter or online checkout.</div>
        {canEdit && <button className="lg-btn lg-ml-auto" onClick={() => setEdit({ discountType: 'percent', isActive: true })}>+ Add promotion</button>}
      </div>
      <Banner err={err} msg={msg} />
      {!rows ? <div className="lg-text-muted">Loading…</div> : rows.length === 0 ? <Empty text="No promotions yet." /> : (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Code</th><th className="lg-th--last">Name</th><th className="lg-th--last">Discount</th><th className="lg-th--last">Window</th><th className="lg-th--last">Uses</th><th className="lg-th--last">Active</th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
          <tbody>{rows.map((p) => (
            <tr key={p.id}>
              <td className="lg-td lg-fw-700 lg-range-phase2__lessons-cell">{p.code}</td>
              <td className="lg-td">{p.name}</td>
              <td className="lg-td">{p.discountType === 'percent' ? `${p.discountValue}%` : fmtMoney(p.discountValue)}</td>
              <td className="lg-td lg-fs-md lg-text-muted">{p.startsOn || '—'} → {p.endsOn || '—'}</td>
              <td className="lg-td lg-tabular" >{p.uses}{p.maxUses ? `/${p.maxUses}` : ''}</td>
              <td className="lg-td"><span {...chip(...(p.isActive ? ['var(--lg-teal-750)', 'var(--lg-success-wash)'] : ['var(--lg-grey-600)', 'var(--lg-row-rule)']) as [string, string])}>{p.isActive ? 'Active' : 'Off'}</span></td>
              {canEdit && <td className="lg-td lg-text-right lg-nowrap" ><button className="lg-pointer lg-fs-sm lg-fw-700 lg-text-brand lg-range-phase2__availability-panel-btn" onClick={() => runWrite(() => api.rangeTogglePromotion(p.id, !p.isActive), 'Updated.', setErr, load, setMsg)}>{p.isActive ? 'Disable' : 'Enable'}</button><button className="lg-btn--ghost" onClick={() => setEdit(p)}>Edit</button></td>}
            </tr>
          ))}</tbody>
        </table>
      )}
      {edit && <PromotionEditor promo={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setMsg('Promotion saved.'); load(); }} />}
    </div>
  );
}
function PromotionEditor({ promo, onClose, onSaved }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [f, setF] = useState<any>({ ...promo }); const { err, setErr } = useErr(); const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  async function save() { setBusy(true); setErr(null); try { await api.rangeSavePromotion(f); onSaved(); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); } }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-phase2__enrol-modal-col" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-phase2__coach-editor-heading">{f.id ? 'Edit promotion' : 'Add promotion'}</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body"><Banner err={err} />
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-range-phase2__promotion-editor-col"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Code</label><input className="lg-input lg-range-phase2__lessons-cell" value={f.code || ''} onChange={(e) => set('code', e.target.value)} /></div>
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Name</label><input className="lg-input" value={f.name || ''} onChange={(e) => set('name', e.target.value)} /></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Discount type</label><select className="lg-input" value={f.discountType} onChange={(e) => set('discountType', e.target.value)}><option value="percent">Percent</option><option value="amount">Dollar amount</option></select></div>
          <div className="lg-field lg-range-phase2__availability-panel-select-2"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Value</label><input type="number" step="0.01" className="lg-input" value={f.discountValue ?? 0} onChange={(e) => set('discountValue', e.target.value)} /></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Starts</label><DateInput type="date" className="lg-input" value={f.startsOn || ''} onChange={(e) => set('startsOn', e.target.value)} /></div>
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Ends</label><DateInput type="date" className="lg-input" value={f.endsOn || ''} onChange={(e) => set('endsOn', e.target.value)} /></div>
          <div className="lg-field lg-range-phase2__program-editor-col"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Max uses</label><input type="number" className="lg-input" value={f.maxUses ?? ''} onChange={(e) => set('maxUses', e.target.value)} /></div>
        </div>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={f.isActive !== false} onChange={(e) => set('isActive', e.target.checked)} /> Active</label>
      </div>
      <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={save}>Save promotion</button></div>
    </div></div>
  );
}

// =================================================================== CLOSURES + WAITLIST
export function Closures({ canEdit }: { canEdit: boolean }) {
  return (
    <ScreenTabs remember="range.closures" tabs={[
      { key: 'closures', label: 'Closures', render: () => <ClosureList canEdit={canEdit} /> },
      { key: 'waitlist', label: 'Waiting list', render: () => <Waitlist canEdit={canEdit} /> },
    ]} />
  );
}
function ClosureList({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null); const [creating, setCreating] = useState(false); const { err, setErr, msg, setMsg } = useErr();
  const load = () => api.rangeClosures().then(setRows).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  return (
    <div>
      <div className="lg-flex lg-items-center lg-mb-3">
        <div className="lg-fs-md lg-text-muted">Weather or maintenance closures. Creating one cancels the bookings it covers and applies the chosen refund treatment.</div>
        {canEdit && <button className="lg-btn lg-ml-auto" onClick={() => setCreating(true)}>+ New closure</button>}
      </div>
      <Banner err={err} msg={msg} />
      {!rows ? <div className="lg-text-muted">Loading…</div> : rows.length === 0 ? <Empty text="No closures recorded." /> : (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Scope</th><th className="lg-th--last">From</th><th className="lg-th--last">To</th><th className="lg-th--last">Reason</th><th className="lg-th--last">Refund</th><th className="lg-th--last"></th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
          <tbody>{rows.map((c) => (
            <tr key={c.id}>
              <td className="lg-td lg-fw-600" >{c.scope === 'bay' ? `Bay ${c.bayNumber}` : 'Whole range'}</td>
              <td className="lg-td">{fmtDateTime(c.startsAt)}</td>
              <td className="lg-td">{fmtDateTime(c.endsAt)}</td>
              <td className="lg-td">{c.reason}</td>
              <td className="lg-td lg-capitalize" >{String(c.refundTreatment).replace('_', ' ')}</td>
              <td className="lg-td">{c.active && <span {...chip('var(--lg-red-650)', 'var(--lg-danger-wash)')}>Active</span>}</td>
              {canEdit && <td className="lg-td lg-text-right" ><button className="lg-pointer lg-fs-sm lg-fw-700 lg-text-brand lg-range-phase2__availability-panel-btn" onClick={() => runWrite(() => api.rangeDeleteClosure(c.id), 'Closure removed.', setErr, load, setMsg)}>Remove</button></td>}
            </tr>
          ))}</tbody>
        </table>
      )}
      {creating && <ClosureModal onClose={() => setCreating(false)} onSaved={(m: string) => { setCreating(false); setMsg(m); load(); }} />}
    </div>
  );
}
function ClosureModal({ onClose, onSaved }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [bays, setBays] = useState<any[]>([]);
  const [f, setF] = useState<any>({ scope: 'range', bayId: '', startsAt: '', endsAt: '', reason: '', publicMessage: '', refundTreatment: 'full_refund' });
  const { err, setErr } = useErr(); const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  // The bay picker for a bay-scoped closure. Swallowed before.
  useEffect(() => { api.rangeBays().then(setBays).catch((e: any) => setErr(String(e.message || e))); }, []);
  async function save() { setBusy(true); setErr(null); try { const r = await api.rangeCreateClosure(f); onSaved(`Closure saved. ${r.cancelled} booking(s) cancelled${r.refundedBalls ? `, ${r.refundedBalls} balls refunded` : ''}.`); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); } }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-phase2__coach-editor-col" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-phase2__coach-editor-heading">New closure</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body"><Banner err={err} />
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Scope</label><select className="lg-input" value={f.scope} onChange={(e) => set('scope', e.target.value)}><option value="range">Whole range</option><option value="bay">Single bay</option></select></div>
          {f.scope === 'bay' && <div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Bay</label><select className="lg-input" value={f.bayId} onChange={(e) => set('bayId', e.target.value)}><option value="">— Select —</option>{bays.map((b) => <option key={b.id} value={b.id}>Bay {b.bayNumber}</option>)}</select></div>}
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">From</label><input type="datetime-local" className="lg-input" value={f.startsAt} onChange={(e) => set('startsAt', e.target.value)} /></div>
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">To</label><input type="datetime-local" className="lg-input" value={f.endsAt} onChange={(e) => set('endsAt', e.target.value)} /></div>
        </div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Reason</label><input className="lg-input" value={f.reason} onChange={(e) => set('reason', e.target.value)} placeholder="e.g. Severe weather" /></div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Public message (optional)</label><textarea className="lg-input lg-range-phase2__closure-modal-textarea" value={f.publicMessage} onChange={(e) => set('publicMessage', e.target.value)} /></div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Refund treatment</label><select className="lg-input" value={f.refundTreatment} onChange={(e) => set('refundTreatment', e.target.value)}><option value="full_refund">Full refund (credit balls back)</option><option value="credit">Account credit</option><option value="none">No refund</option></select></div>
      </div>
      <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={save}>Save closure</button></div>
    </div></div>
  );
}
const WAIT_STATE: Record<string, [string, string, string]> = { waiting: ['var(--lg-brand)', 'var(--lg-brand-chip)', 'Waiting'], offered: ['var(--lg-amber-750)', 'var(--lg-warning-wash)', 'Offered'], claimed: ['var(--lg-teal-750)', 'var(--lg-success-wash)', 'Claimed'], expired: ['var(--lg-grey-600)', 'var(--lg-row-rule)', 'Expired'], cancelled: ['var(--lg-grey-600)', 'var(--lg-row-rule)', 'Cancelled'] };
function Waitlist({ canEdit }: { canEdit: boolean }) {
  const [date, setDate] = useState(todayIso()); const [rows, setRows] = useState<any[] | null>(null); const [joining, setJoining] = useState(false);
  const { err, setErr, msg, setMsg } = useErr(); const [busy, setBusy] = useState(false);
  const load = () => api.rangeWaitlist(date).then(setRows).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [date]);
  async function act(fn: () => Promise<any>, m: string) { setBusy(true); setErr(null); try { await fn(); setMsg(m); load(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <div>
      <div className="lg-flex lg-items-center lg-gap-2 lg-mb-3">
        <label className="lg-fs-md lg-text-muted">Date</label><DateInput type="date" className="lg-input" wrapClassName="lg-date-input--fill lg-range-phase2__dateinput-wrap-i4" value={date} onChange={(e) => setDate(e.target.value)} />
        {canEdit && <button className="lg-btn lg-ml-auto" onClick={() => setJoining(true)}>+ Add to waitlist</button>}
      </div>
      <Banner err={err} msg={msg} />
      {!rows ? <div className="lg-text-muted">Loading…</div> : rows.length === 0 ? <Empty text="Nobody on the waiting list for this date." /> : (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Customer</th><th className="lg-th--last">Preferred time</th><th className="lg-th--last">Status</th><th className="lg-th--last">Claim by</th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
          <tbody>{rows.map((w) => (
            <tr key={w.id}>
              <td className="lg-td lg-fw-600" >{w.customerName || '—'}</td>
              <td className="lg-td">{w.startMin != null ? minToTime(w.startMin) : 'Any'}</td>
              <td className="lg-td"><span {...chip(...(WAIT_STATE[w.status] || WAIT_STATE.waiting).slice(0, 2) as [string, string])}>{(WAIT_STATE[w.status] || WAIT_STATE.waiting)[2]}</span></td>
              <td className="lg-td lg-fs-md lg-text-muted">{fmtDateTime(w.claimBy)}</td>
              {canEdit && <td className="lg-td lg-text-right lg-nowrap" >
                {w.status === 'waiting' && <button className="lg-pointer lg-fs-sm lg-fw-700 lg-text-brand lg-range-phase2__availability-panel-btn" disabled={busy} onClick={() => act(() => api.rangeOfferWaitlist(w.id, 4), 'Slot offered (4-hour claim window).')}>Offer</button>}{' '}
                {w.status === 'offered' && <button className="lg-pointer lg-fs-sm lg-fw-700 lg-text-brand lg-range-phase2__availability-panel-btn" disabled={busy} onClick={() => act(() => api.rangeWaitlistStatus(w.id, 'claimed'), 'Marked claimed.')}>Claim</button>}{' '}
                {['waiting', 'offered'].includes(w.status) && <button className="lg-pointer lg-fs-sm lg-fw-700 lg-range-phase2__lessons-btn" disabled={busy} onClick={() => act(() => api.rangeWaitlistStatus(w.id, 'cancelled'), 'Removed.')}>Remove</button>}
              </td>}
            </tr>
          ))}</tbody>
        </table>
      )}
      {joining && <WaitlistModal date={date} onClose={() => setJoining(false)} onSaved={() => { setJoining(false); setMsg('Added to the waitlist.'); load(); }} />}
    </div>
  );
}
function WaitlistModal({ date, onClose, onSaved }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [cust, setCust] = useState<{ id: string; name: string } | null>(null); const [waitDate, setWaitDate] = useState(date); const [start, setStart] = useState('');
  const { err, setErr } = useErr(); const [busy, setBusy] = useState(false);
  async function save() { if (!cust) { setErr('Choose a customer.'); return; } setBusy(true); setErr(null); try { await api.rangeJoinWaitlist({ customerId: cust.id, waitDate, startMin: start ? timeToMin(start) : null }); onSaved(); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); } }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-phase2__issue-voucher-modal-col" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-phase2__coach-editor-heading">Add to waiting list</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body"><Banner err={err} />
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Customer</label><CustomerPicker value={cust} onPick={setCust} /></div>
        <div className="lg-flex lg-gap-3"><div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Date</label><DateInput type="date" className="lg-input" value={waitDate} onChange={(e) => setWaitDate(e.target.value)} /></div><div className="lg-field lg-range-phase2__availability-panel-select"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Preferred time</label><input type="time" className="lg-input" value={start} onChange={(e) => setStart(e.target.value)} /></div></div>
      </div>
      <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={save}>Add</button></div>
    </div></div>
  );
}

// =================================================================== DEVICES
const DEV_STATE: Record<string, [string, string, string]> = { online: ['var(--lg-teal-750)', 'var(--lg-success-wash)', 'Online'], offline: ['var(--lg-grey-600)', 'var(--lg-row-rule)', 'Offline'], fault: ['var(--lg-red-650)', 'var(--lg-danger-wash)', 'Fault'] };
export function Devices({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null); const [edit, setEdit] = useState<any | null>(null); const { err, setErr, msg, setMsg } = useErr();
  const load = () => api.rangeDevices().then(setRows).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  const TYPE: Record<string, string> = { dispenser: 'Ball dispenser', kiosk: 'Self-serve kiosk', terminal: 'POS terminal' };
  return (
    <div>
      <div className="lg-flex lg-items-center lg-mb-3">
        <div className="lg-fs-md lg-text-muted">Ball dispensers, self-serve kiosks and POS terminals — status, firmware and last check-in. A device offline for over 10 minutes is flagged stale.</div>
        {canEdit && <button className="lg-btn lg-ml-auto" onClick={() => setEdit({ deviceType: 'dispenser' })}>+ Register device</button>}
      </div>
      <Banner err={err} msg={msg} />
      {!rows ? <div className="lg-text-muted">Loading…</div> : rows.length === 0 ? <Empty text="No devices registered." /> : (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Device</th><th className="lg-th--last">Type</th><th className="lg-th--last">Bay</th><th className="lg-th--last">Firmware</th><th className="lg-th--last">Last seen</th><th className="lg-th--last">Health</th><th className="lg-th--last">Status</th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
          <tbody>{rows.map((d) => (
            <tr key={d.id}>
              <td className="lg-td lg-fw-700 lg-range-phase2__lessons-cell">{d.identifier}</td>
              <td className="lg-td">{TYPE[d.deviceType] || d.deviceType}</td>
              <td className="lg-td">{d.bayNumber ? `Bay ${d.bayNumber}` : '—'}</td>
              <td className="lg-td lg-fs-md lg-text-muted">{d.firmware || '—'}</td>
              <td className="lg-td lg-fs-md lg-text-muted">{d.lastSeen ? fmtDateTime(d.lastSeen) : 'never'}{d.stale && <span {...chip('var(--lg-red-650)', 'var(--lg-danger-wash)', 'lg-range-phase2__chip-ml6')}>stale</span>}</td>
              <td className="lg-td lg-fs-md lg-text-muted">{d.health || '—'}</td>
              <td className="lg-td"><span {...chip(...(DEV_STATE[d.status] || DEV_STATE.offline).slice(0, 2) as [string, string])}>{(DEV_STATE[d.status] || DEV_STATE.offline)[2]}</span></td>
              {canEdit && <td className="lg-td lg-text-right lg-nowrap" >
                <button className="lg-pointer lg-fs-sm lg-fw-700 lg-text-brand lg-range-phase2__availability-panel-btn" onClick={() => runWrite(() => api.rangeHeartbeat({ identifier: d.identifier, status: 'online', health: d.health || 'OK' }), `${d.identifier} pinged online.`, setErr, load, setMsg)}>Ping</button>
                <button className="lg-pointer lg-fs-sm lg-fw-700 lg-range-phase2__lessons-btn" onClick={() => runWrite(() => api.rangeDeleteDevice(d.id), 'Device removed.', setErr, load, setMsg)}>Remove</button>
              </td>}
            </tr>
          ))}</tbody>
        </table>
      )}
      {edit && <DeviceEditor device={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}
function DeviceEditor({ device, onClose, onSaved }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [f, setF] = useState<any>({ ...device }); const [bays, setBays] = useState<any[]>([]); const { err, setErr } = useErr(); const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  // The bay a device is fitted to. Swallowed before, so a failure left the
  // picker empty and the device could only be registered with no bay at all.
  useEffect(() => { api.rangeBays().then(setBays).catch((e: any) => setErr(String(e.message || e))); }, []);
  async function save() { setBusy(true); setErr(null); try { await api.rangeSaveDevice(f); onSaved(); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); } }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-phase2__device-editor-col" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-phase2__coach-editor-heading">{f.id ? 'Edit device' : 'Register device'}</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body"><Banner err={err} />
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Identifier</label><input className="lg-input lg-range-phase2__lessons-cell" value={f.identifier || ''} onChange={(e) => set('identifier', e.target.value)} placeholder="e.g. DSP-07" /></div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Type</label><select className="lg-input" value={f.deviceType} onChange={(e) => set('deviceType', e.target.value)}><option value="dispenser">Ball dispenser</option><option value="kiosk">Self-serve kiosk</option><option value="terminal">POS terminal</option></select></div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Bay (dispensers)</label><select className="lg-input" value={f.bayId || ''} onChange={(e) => set('bayId', e.target.value)}><option value="">— None —</option>{bays.map((b) => <option key={b.id} value={b.id}>Bay {b.bayNumber}</option>)}</select></div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Firmware</label><input className="lg-input" value={f.firmware || ''} onChange={(e) => set('firmware', e.target.value)} /></div>
      </div>
      <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={save}>Save device</button></div>
    </div></div>
  );
}

// =================================================================== NOTIFICATIONS
export function Notifications({ canEdit }: { canEdit: boolean }) {
  return (
    <ScreenTabs remember="range.notifications" tabs={[
      { key: 'templates', label: 'Templates', render: () => <Templates canEdit={canEdit} /> },
      { key: 'log', label: 'Sent log', render: () => <NotificationLog canEdit={canEdit} /> },
    ]} />
  );
}
function Templates({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null); const [edit, setEdit] = useState<any | null>(null); const { err, setErr, msg, setMsg } = useErr();
  const load = () => api.rangeTemplates().then(setRows).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  const CH: Record<string, [string, string]> = { email: ['var(--lg-brand)', 'var(--lg-brand-chip)'], sms: ['var(--lg-amber-750)', 'var(--lg-warning-wash)'], push: ['var(--lg-blue-650)', 'var(--lg-grey-50-4)'] };
  return (
    <div>
      <div className="lg-flex lg-items-center lg-mb-3">
        <div className="lg-fs-md lg-text-muted">Message templates for confirmations, reminders and notices. Use {'{name}'}, {'{reference}'}, {'{date}'} etc. as merge fields.</div>
        {canEdit && <button className="lg-btn lg-ml-auto" onClick={() => setEdit({ channel: 'email', isActive: true })}>+ Add template</button>}
      </div>
      <Banner err={err} msg={msg} />
      {!rows ? <div className="lg-text-muted">Loading…</div> : rows.length === 0 ? <Empty text="No templates." /> : (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Code</th><th className="lg-th--last">Name</th><th className="lg-th--last">Channel</th><th className="lg-th--last">Subject</th><th className="lg-th--last">Active</th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
          <tbody>{rows.map((t) => (
            <tr key={t.id}>
              <td className="lg-td lg-fs-sm lg-range-phase2__lessons-cell">{t.code}</td>
              <td className="lg-td">{t.name}</td>
              <td className="lg-td"><span {...chip(...(CH[t.channel] || CH.email))}>{t.channel}</span></td>
              <td className="lg-td lg-fs-md lg-text-muted lg-range-phase2__templates-cell">{t.subject || '—'}</td>
              <td className="lg-td">{t.isActive ? 'Yes' : 'No'}</td>
              {canEdit && <td className="lg-td lg-text-right" ><button className="lg-btn--ghost" onClick={() => setEdit(t)}>Edit</button></td>}
            </tr>
          ))}</tbody>
        </table>
      )}
      {edit && <TemplateEditor tpl={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setMsg('Template saved.'); load(); }} />}
    </div>
  );
}
function TemplateEditor({ tpl, onClose, onSaved }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [f, setF] = useState<any>({ ...tpl }); const { err, setErr } = useErr(); const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  async function save() { setBusy(true); setErr(null); try { await api.rangeSaveTemplate(f); onSaved(); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); } }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-phase2__template-editor-col" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-phase2__coach-editor-heading">{f.id ? 'Edit template' : 'Add template'}</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body"><Banner err={err} />
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Code</label><input className="lg-input lg-range-phase2__lessons-cell" value={f.code || ''} disabled={!!f.id} onChange={(e) => set('code', e.target.value)} /></div>
          <div className="lg-field lg-range-phase2__availability-panel-select"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Channel</label><select className="lg-input" value={f.channel} onChange={(e) => set('channel', e.target.value)}><option value="email">Email</option><option value="sms">SMS</option><option value="push">Push</option></select></div>
        </div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Name</label><input className="lg-input" value={f.name || ''} onChange={(e) => set('name', e.target.value)} /></div>
        {f.channel === 'email' && <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Subject</label><input className="lg-input" value={f.subject || ''} onChange={(e) => set('subject', e.target.value)} /></div>}
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Body</label><textarea className="lg-input lg-range-phase2__template-editor-textarea" value={f.body || ''} onChange={(e) => set('body', e.target.value)} /></div>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={f.isActive !== false} onChange={(e) => set('isActive', e.target.checked)} /> Active</label>
      </div>
      <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={save}>Save template</button></div>
    </div></div>
  );
}
function NotificationLog({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null); const [sending, setSending] = useState(false); const { err, setErr, msg, setMsg } = useErr();
  const load = () => api.rangeNotifications(200).then(setRows).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  return (
    <div>
      <div className="lg-flex lg-items-center lg-mb-3">
        <div className="lg-fs-md lg-text-muted">Every message sent from the range, with its rendered content.</div>
        {canEdit && <button className="lg-btn lg-ml-auto" onClick={() => setSending(true)}>+ Send message</button>}
      </div>
      <Banner err={err} msg={msg} />
      {!rows ? <div className="lg-text-muted">Loading…</div> : rows.length === 0 ? <Empty text="No messages sent yet." /> : (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">When</th><th className="lg-th--last">Channel</th><th className="lg-th--last">Recipient</th><th className="lg-th--last">Message</th><th className="lg-th--last">Status</th></tr></thead>
          <tbody>{rows.map((n) => (
            <tr key={n.id}>
              <td className="lg-nowrap lg-td lg-fs-md lg-text-muted">{fmtDateTime(n.createdAt)}</td>
              <td className="lg-td lg-uppercase lg-fs-xs" >{n.channel}</td>
              <td className="lg-td">{n.customerName || n.recipient || '—'}</td>
              <td className="lg-td lg-range-phase2__notification-log-cell">{n.subject && <div className="lg-fw-600">{n.subject}</div>}<div className="lg-fs-md lg-text-muted">{n.body}</div></td>
              <td className="lg-td"><span {...chip(...(n.status === 'sent' ? ['var(--lg-teal-750)', 'var(--lg-success-wash)'] : n.status === 'failed' ? ['var(--lg-red-650)', 'var(--lg-danger-wash)'] : ['var(--lg-amber-750)', 'var(--lg-warning-wash)']) as [string, string])}>{n.status}</span></td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {sending && <SendMessageModal onClose={() => setSending(false)} onSent={() => { setSending(false); setMsg('Message sent.'); load(); }} />}
    </div>
  );
}
function SendMessageModal({ onClose, onSent }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [templates, setTemplates] = useState<any[]>([]); const [cust, setCust] = useState<{ id: string; name: string } | null>(null);
  const [code, setCode] = useState(''); const [recipient, setRecipient] = useState(''); const { err, setErr } = useErr(); const [busy, setBusy] = useState(false);
  // The message templates. Swallowed before, so a failure left the send form
  // offering no template and looking as though none had been configured.
  useEffect(() => { api.rangeTemplates().then((t) => { setTemplates(t); }).catch((e: any) => setErr(String(e.message || e))); }, []);
  const form = useDialogForm();
  async function send() { setBusy(true); setErr(null); try { await api.rangeSendNotification({ templateCode: code || undefined, customerId: cust?.id || null, recipient: recipient || undefined, vars: { name: cust?.name || 'Customer' } }); onSent(); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); } }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-phase2__enrol-modal-col" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-phase2__coach-editor-heading">Send a message</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body"><Banner err={err} />
        {form.banner}
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label" htmlFor={form.id('code')}>Template<RequiredMark /></label><select {...form.require('code', 'Template', code)} className="lg-input" value={code} onChange={(e) => setCode(e.target.value)}><option value="">— Select —</option>{templates.map((t) => <option key={t.id} value={t.code}>{t.name} ({t.channel})</option>)}</select></div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Customer (optional)</label><CustomerPicker value={cust} onPick={setCust} /></div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Or recipient address</label><input className="lg-input" value={recipient} onChange={(e) => setRecipient(e.target.value)} placeholder="email or phone" /></div>
        <div className="lg-fs-md lg-text-muted">Merge fields in the template are filled from the customer where available.</div>
      </div>
      <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(send, { busy })} className="lg-btn">Send</button></div>
    </div></div>
  );
}

// =================================================================== PAYMENTS
const ORDER_STATE: Record<string, [string, string, string]> = { unpaid: ['var(--lg-red-650)', 'var(--lg-danger-wash)', 'Unpaid'], part_paid: ['var(--lg-amber-750)', 'var(--lg-warning-wash)', 'Part paid'], paid: ['var(--lg-teal-750)', 'var(--lg-success-wash)', 'Paid'], refunded: ['var(--lg-blue-650)', 'var(--lg-grey-50-4)', 'Refunded'], cancelled: ['var(--lg-grey-600)', 'var(--lg-row-rule)', 'Cancelled'] };
export function Payments({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null); const [creating, setCreating] = useState(false); const [openId, setOpenId] = useState<string | null>(null);
  const { err, setErr, msg, setMsg } = useErr();
  const load = () => api.rangeOrders().then(setRows).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  return (
    <div>
      <div className="lg-flex lg-items-center lg-mb-3">
        <div className="lg-fs-md lg-text-muted">Counter orders and the payments taken against them — part payments, voucher redemption and refunds.</div>
        {canEdit && <button className="lg-btn lg-ml-auto" onClick={() => setCreating(true)}>+ New order</button>}
      </div>
      <Banner err={err} msg={msg} />
      {!rows ? <div className="lg-text-muted">Loading…</div> : rows.length === 0 ? <Empty text="No orders yet." /> : (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Ref</th><th className="lg-th--last">Customer</th><th className="lg-th--last">Description</th><th className="lg-th--last lg-text-right" >Total</th><th className="lg-th--last lg-text-right" >Paid</th><th className="lg-th--last lg-text-right" >Due</th><th className="lg-th--last">Status</th><th className="lg-th--last"></th></tr></thead>
          <tbody>{rows.map((o) => (
            <tr key={o.id}>
              <td className="lg-td lg-fs-sm lg-range-phase2__lessons-cell">{o.reference}</td>
              <td className="lg-td">{o.customerName || 'Walk-up'}</td>
              <td className="lg-td lg-fs-md lg-text-muted lg-range-phase2__payments-cell">{o.description || '—'}</td>
              <td className="lg-td lg-text-right lg-tabular" >{fmtMoney(o.total)}</td>
              <td className="lg-td lg-text-right lg-tabular" >{fmtMoney(o.amountPaid)}</td>
              <td className="lg-td lg-text-right lg-tabular lg-fw-700" >{fmtMoney(o.balanceDue)}</td>
              <td className="lg-td"><span {...chip(...(ORDER_STATE[o.status] || ORDER_STATE.unpaid).slice(0, 2) as [string, string])}>{(ORDER_STATE[o.status] || ORDER_STATE.unpaid)[2]}</span></td>
              <td className="lg-td lg-text-right" ><button className="lg-btn--ghost" onClick={() => setOpenId(o.id)}>Open</button></td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {creating && <OrderModal onClose={() => setCreating(false)} onSaved={() => { setCreating(false); setMsg('Order created.'); load(); }} />}
      {openId && <OrderPanel orderId={openId} canEdit={canEdit} onClose={() => setOpenId(null)} onChanged={() => { load(); }} />}
    </div>
  );
}
function OrderModal({ onClose, onSaved }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [cust, setCust] = useState<{ id: string; name: string } | null>(null);
  const [f, setF] = useState<any>({ description: '', total: '', gstAmount: '' }); const { err, setErr } = useErr(); const [busy, setBusy] = useState(false);
  async function save() { setBusy(true); setErr(null); try { await api.rangeCreateOrder({ customerId: cust?.id || null, description: f.description, total: Number(f.total), gstAmount: f.gstAmount ? Number(f.gstAmount) : 0 }); onSaved(); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); } }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-phase2__issue-voucher-modal-col" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-phase2__coach-editor-heading">New order</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body"><Banner err={err} />
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Customer (optional)</label><CustomerPicker value={cust} onPick={setCust} /></div>
        <div className="lg-field"><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Description</label><input className="lg-input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="e.g. Large bucket + club hire" /></div>
        <div className="lg-flex lg-gap-3"><div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">Total</label><input type="number" step="0.01" className="lg-input" value={f.total} onChange={(e) => setF({ ...f, total: e.target.value })} /></div><div className="lg-field lg-flex-1" ><label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label">GST (incl.)</label><input type="number" step="0.01" className="lg-input" value={f.gstAmount} onChange={(e) => setF({ ...f, gstAmount: e.target.value })} /></div></div>
      </div>
      <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={save}>Create order</button></div>
    </div></div>
  );
}
function OrderPanel({ orderId, canEdit, onClose, onChanged }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [data, setData] = useState<any>(null); const { err, setErr, msg, setMsg } = useErr(); const [busy, setBusy] = useState(false);
  const [amount, setAmount] = useState(''); const [method, setMethod] = useState('card'); const [voucherCode, setVoucherCode] = useState('');
  const payForm = useDialogForm();
  const load = () => api.rangeOrder(orderId).then(setData).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [orderId]);
  const o = data?.order;
  async function pay() { setBusy(true); setErr(null); try { await api.rangePayOrder(orderId, { amount: Number(amount), method, voucherCode: method === 'voucher' ? voucherCode : undefined }); setMsg('Payment taken.'); setAmount(''); setVoucherCode(''); load(); onChanged(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  async function act(fn: () => Promise<any>, m: string) { setBusy(true); setErr(null); try { await fn(); setMsg(m); load(); onChanged(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-phase2__order-panel-col" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-phase2__coach-editor-heading">Order {o?.reference || ''}</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body"><Banner err={err} msg={msg} />
        {!data ? <div className="lg-text-muted">Loading…</div> : (<>
          <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
            <Tile label="Total" value={fmtMoney(o.total)} />
            <Tile label="Paid" value={fmtMoney(o.amountPaid)} accent="var(--lg-teal-750)" />
            <Tile label="Balance due" value={fmtMoney(o.balanceDue)} accent={o.balanceDue > 0 ? 'var(--lg-red-650)' : undefined} />
          </div>
          <div className="lg-mb-1 lg-fs-md lg-text-muted">{o.customerName || 'Walk-up'} · {o.description || ''}</div>
          <div className="lg-mb-1"><span {...chip(...(ORDER_STATE[o.status] || ORDER_STATE.unpaid).slice(0, 2) as [string, string])}>{(ORDER_STATE[o.status] || ORDER_STATE.unpaid)[2]}</span></div>
          {canEdit && ['unpaid', 'part_paid'].includes(o.status) && (
            <div className="lg-p-3 lg-range-phase2__order-panel-box">
              <label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-range-phase2__coach-editor-label" htmlFor={payForm.id('amount')}>Take a payment<RequiredMark /></label>
              <div className="lg-flex lg-gap-2 lg-wrap lg-items-center">
                <input {...payForm.require('amount', 'Amount', amount)} type="number" step="0.01" className="lg-input lg-mb-0 lg-range-phase2__availability-panel-input" placeholder="Amount *" value={amount} onChange={(e) => setAmount(e.target.value)} />
                <select className="lg-input lg-mb-0 lg-range-phase2__availability-panel-select-2" value={method} onChange={(e) => setMethod(e.target.value)}><option value="card">Card</option><option value="cash">Cash</option><option value="eftpos">EFTPOS</option><option value="voucher">Voucher</option><option value="online">Online</option></select>
                {method === 'voucher' && <input className="lg-input lg-mb-0 lg-range-phase2__order-panel-input" placeholder="Voucher code" value={voucherCode} onChange={(e) => setVoucherCode(e.target.value)} />}
                <button {...payForm.saveButton(pay, { busy })} className="lg-btn">Take payment</button>
                {payForm.whyDisabled}
              </div>
              {payForm.banner}
            </div>
          )}
          <div className="lg-fw-700 lg-text-brand lg-range-phase2__order-panel-block">Payments</div>
          {data.payments.length === 0 ? <div className="lg-fs-md lg-text-muted">No payments yet.</div> : (
            <table className="lg-table"><thead><tr><th className="lg-th--last">When</th><th className="lg-th--last">Method</th><th className="lg-th--last lg-text-right" >Amount</th><th className="lg-th--last">Status</th></tr></thead>
              <tbody>{data.payments.map((p: any) => (<tr key={p.id}><td className="lg-td lg-fs-md lg-text-muted">{fmtDateTime(p.createdAt)}</td><td className="lg-td lg-capitalize" >{p.method}{p.gatewayRef ? ` · ${p.gatewayRef}` : ''}</td><td className={`lg-td lg-text-right lg-tabular ${(p.amount < 0) ? 'lg-range-phase2__td-i3--v1a' : ''}`}>{fmtMoney(p.amount)}</td><td className="lg-td">{p.status}</td></tr>))}</tbody>
            </table>
          )}
          {canEdit && (
            <div className="lg-flex lg-gap-2 lg-mt-4">
              {['paid', 'part_paid'].includes(o.status) && <button className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.rangeRefundOrder(orderId), 'Order refunded.')}>Refund</button>}
              {o.status === 'unpaid' && <button className="lg-btn--ghost lg-range-phase2__order-panel-btn" disabled={busy} onClick={() => act(() => api.rangeCancelOrder(orderId), 'Order cancelled.')}>Cancel order</button>}
            </div>
          )}
        </>)}
      </div>
    </div></div>
  );
}
