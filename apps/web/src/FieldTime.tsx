import { useEffect, useState } from 'react';
import { api } from './api';
import { useFlash } from './ui';
import { subscribeOffline, type OfflineStatus } from './offline';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';

/* =============================================================================
 * IN THE FIELD (WP12.08, WF-C6, WF-C7)
 *
 * A phone-sized screen for recording the day without going back to base:
 * clock on and off (with the location if the person allows it), and a docket
 * line with the hours, the job, the request number and the plant. Without
 * coverage the call is queued on the device with the key it was made with and
 * sent when the phone reconnects; the server records it once. A call the
 * server refuses on arrival (the week already submitted, a job number that does
 * not exist) is set aside on the device for the person to see.
 *
 * What the device holds belongs to the person signed in: signing out clears
 * what was read, and signing in as somebody else removes the previous person's
 * queued entries rather than sending them under the wrong name.
 * ========================================================================== */
const pad = (n: number) => String(n).padStart(2, '0');
const localNow = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const localDate = () => localNow().slice(0, 10);

function position(): Promise<{ latitude: number; longitude: number; accuracy: number } | null> {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ latitude: Math.round(p.coords.latitude * 1e6) / 1e6, longitude: Math.round(p.coords.longitude * 1e6) / 1e6, accuracy: Math.round(p.coords.accuracy) }),
      () => resolve(null), { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
  });
}

export function FieldTime() {
  const [day, setDay] = useState<any | null>(null);
  const [off, setOff] = useState<OfflineStatus | null>(null);
  const [useLocation, setUseLocation] = useState(true);
  const [breakMin, setBreakMin] = useState('30');
  const [f, setF] = useState<any>({ workDate: localDate(), start: '07:00', finish: '15:30', breakMin: '30', jobNumber: '', requestNumber: '', plantNumber: '', plantHours: '', note: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.meFieldToday().then((r) => { setDay(r); setErr(null); }).catch((e: any) => setErr(e.message));
  useEffect(() => { load(); return subscribeOffline(setOff); }, []);

  async function clock(event: 'on' | 'off') {
    if (busy) return;
    setBusy(true);
    try {
      const where = useLocation ? await position() : null;
      const r = await api.meFieldClock({ event, localTime: localNow(), deviceAt: new Date().toISOString(), breakMin: event === 'off' ? Number(breakMin) || 0 : undefined, ...(where || {}) });
      if (r?.queued) setFlash(`No coverage. Your clock ${event} at ${localNow().slice(11)} is saved on this phone and will be sent when it reconnects.`);
      else if (event === 'on') setFlash(`Clocked on at ${r.at.slice(11)}${r.located ? ', with your location' : ''}.`);
      else setFlash(`Clocked off at ${r.at.slice(11)}. ${r.start} to ${r.finish}, ${r.hours} hours, is on your timesheet for the week ending ${r.weekEnding}.`);
      setErr(null); load();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }

  async function addEntry() {
    if (busy) return;
    if (!f.jobNumber && (f.plantNumber || f.plantHours)) { setErr('Plant use is charged to a job. Give the job number as well.'); return; }
    setBusy(true);
    try {
      const r = await api.meFieldEntry({ ...f, breakMin: Number(f.breakMin) || 0, plantHours: f.plantHours === '' ? null : Number(f.plantHours) });
      if (r?.queued) setFlash('No coverage. The entry is saved on this phone and will be sent when it reconnects.');
      else setFlash(`${r.hours} hours on ${f.workDate} added to your timesheet for the week ending ${r.weekEnding}${r.jobLinked ? ', on the job' : ''}${r.plantLineId ? ', with the plant' : ''}${f.requestNumber && !r.requestLinked ? '. The request number was kept as typed; it does not match a request in iConciergeCRM' : ''}.`);
      setF({ ...f, requestNumber: '', plantNumber: '', plantHours: '', note: '' });
      setErr(null); load();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }

  return (
    <div className="lg-field-time__box">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {off && (!off.online || off.pending > 0 || off.failed > 0) && (
        <div role="status" className="lg-fs-md lg-mb-3 lg-field-time__panel">
          {!off.online ? 'No coverage. What you record is kept on this phone and sent when it reconnects. ' : ''}
          {off.pending > 0 ? `${off.pending} waiting to be sent. Do not sign out until they have gone. ` : ''}
          {off.failed > 0 ? `${off.failed} could not be recorded when they arrived; open the sync status at the top of the screen to see why.` : ''}
        </div>
      )}

      <section aria-labelledby="field-clock" className="lg-p-4 lg-mb-4 lg-field-time__section">
        <h2 id="field-clock" className="lg-fs-lg lg-text-brand lg-field-time__heading">Clock on and off</h2>
        <div className="lg-fs-base lg-mb-3">{day?.clockedOn ? <>Clocked on since <b>{day.clockedOn.since.slice(11)}</b> on {day.clockedOn.since.slice(0, 10)}.</> : 'Not clocked on.'}</div>
        {day?.clockedOn
          ? <>
              <label className="lg-label">Break taken (minutes)<input className="lg-input" inputMode="numeric" value={breakMin} onChange={(e) => setBreakMin(e.target.value)} /></label>
              <button className="lg-mt-2 lg-btn lg-field-time__big" onClick={() => clock('off')} aria-busy={busy}>Clock off now</button>
            </>
          : <button className="lg-btn lg-field-time__big" onClick={() => clock('on')} aria-busy={busy}>Clock on now</button>}
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-3">
          <input type="checkbox" checked={useLocation} onChange={(e) => setUseLocation(e.target.checked)} /> Record where I am when I clock on or off
        </label>
        <div className="lg-hint">The time is your phone's. Your location is read only when you clock on or off, and only if you allow it.</div>
      </section>

      <section aria-labelledby="field-entry" className="lg-p-4 lg-mb-4 lg-field-time__section">
        <h2 id="field-entry" className="lg-fs-lg lg-text-brand lg-field-time__heading">Add a docket line</h2>
        <label className="lg-label">Date<DateInput type="date" className="lg-input" value={f.workDate} onChange={(e) => setF({ ...f, workDate: e.target.value })} /></label>
        <div className="lg-flex lg-gap-2">
          <label className="lg-label lg-flex-1" >Start<input type="time" className="lg-input" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></label>
          <label className="lg-label lg-flex-1" >Finish<input type="time" className="lg-input" value={f.finish} onChange={(e) => setF({ ...f, finish: e.target.value })} /></label>
          <label className="lg-label lg-flex-1" >Break (min)<input className="lg-input" inputMode="numeric" value={f.breakMin} onChange={(e) => setF({ ...f, breakMin: e.target.value })} /></label>
        </div>
        <label className="lg-label">Job number<input className="lg-input" value={f.jobNumber} onChange={(e) => setF({ ...f, jobNumber: e.target.value })} autoCapitalize="characters" /></label>
        <label className="lg-label">Customer request number<input className="lg-input" value={f.requestNumber} onChange={(e) => setF({ ...f, requestNumber: e.target.value })} autoCapitalize="characters" /></label>
        <div className="lg-flex lg-gap-2">
          <label className="lg-label lg-flex-2" >Plant number<input className="lg-input" value={f.plantNumber} onChange={(e) => setF({ ...f, plantNumber: e.target.value })} autoCapitalize="characters" /></label>
          <label className="lg-label lg-flex-1" >Plant hours or km<input className="lg-input" inputMode="decimal" value={f.plantHours} onChange={(e) => setF({ ...f, plantHours: e.target.value })} /></label>
        </div>
        <label className="lg-label">Note<input className="lg-input" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
        <button className="lg-mt-3 lg-btn lg-field-time__big" onClick={addEntry} aria-busy={busy}>Add to my timesheet</button>
      </section>

      {day && (
        <section aria-labelledby="field-week" className="lg-fs-md">
          <h2 id="field-week" className="lg-fs-lg lg-text-brand lg-field-time__heading">This week, ending {day.weekEnding}{day.timesheetStatus ? `, ${day.timesheetStatus}` : ''}</h2>
          {(day.lines || []).map((l: any) => (
            <div key={l.id} className="lg-field-time__ruled">
              <b>{l.workDate}</b> {l.start} to {l.finish}{l.breakMin ? `, ${l.breakMin} min break` : ''}
              <div className="lg-text-muted">{[l.jobNumber && `Job ${l.jobNumber}`, l.requestNumber && `Request ${l.requestNumber}`, l.plant && `Plant ${l.plant}`, l.note].filter(Boolean).join(', ')}</div>
            </div>
          ))}
          {!(day.lines || []).length && <div className="lg-text-muted">Nothing on this week's timesheet yet. Clock on, or add a docket line above.</div>}
        </section>
      )}
    </div>
  );
}
