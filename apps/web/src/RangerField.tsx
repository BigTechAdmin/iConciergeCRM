import { useEffect, useState } from 'react';
import { api } from './api';
import { useFlash } from './ui';
import { subscribeOffline, type OfflineStatus } from './offline';
import './styles/screens/batch2.css';

/* =============================================================================
 * RANGER IN THE FIELD (WP13.22)
 *
 * A phone sized screen for issuing a penalty notice, taking a complaint and
 * logging an incident away from the desk. Each is one call that carries the
 * key the phone made, so without coverage it is kept on the phone and sent
 * when it reconnects, and recorded once. The time is when the ranger saw it;
 * the location is read only if the ranger allows it.
 * ========================================================================== */
const CATEGORIES: Record<string, string> = {
  noise: 'Noise', property_maintenance: 'Property maintenance', abandoned_vehicle: 'Abandoned vehicle', illegal_dumping: 'Illegal dumping',
  fire_hazard: 'Fire hazard', animal_nuisance: 'Animal nuisance', other: 'Something else',
};

function position(): Promise<{ latitude: number; longitude: number; accuracy: number } | null> {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ latitude: Math.round(p.coords.latitude * 1e6) / 1e6, longitude: Math.round(p.coords.longitude * 1e6) / 1e6, accuracy: Math.round(p.coords.accuracy) }),
      () => resolve(null), { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
  });
}

export function RangerField({ canEdit }: { canEdit: boolean }) {
  const [mode, setMode] = useState<'notice' | 'complaint' | 'incident'>('notice');
  const [offences, setOffences] = useState<any[]>([]);
  const [off, setOff] = useState<OfflineStatus | null>(null);
  const [useLocation, setUseLocation] = useState(true);
  const [n, setN] = useState<any>({ offenceCode: '', locationText: '', plate: '', plateState: 'NSW', vehicleMake: '', recipientName: '', recipientAddress: '', serviceMethod: 'in_person', notes: '' });
  const [r, setR] = useState<any>({ category: 'other', locationText: '', description: '', subjectName: '', complainantName: '', complainantPhone: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash();
  useEffect(() => {
    api.rangerFieldOffences().then(setOffences).catch((e: any) => setErr(e.message));
    return subscribeOffline(setOff);
  }, []);
  const isVehicle = !!offences.find((o) => o.code === n.offenceCode)?.isVehicle;

  async function send() {
    if (busy) return;
    if (mode === 'notice' && !n.offenceCode) { setErr('Choose the offence.'); return; }
    if (mode !== 'notice' && !r.description.trim()) { setErr(mode === 'complaint' ? 'Say what the complaint is.' : 'Say what you found.'); return; }
    setBusy(true);
    try {
      const where = useLocation ? await position() : null;
      const observedAt = new Date().toISOString();
      if (mode === 'notice') {
        const out = await api.rangerFieldNotice({ ...n, observedAt, ...(where || {}) });
        if (out?.queued) setFlash('No coverage. The notice is saved on this phone and will be issued when it reconnects, at the time you recorded it.');
        else if (out.issued) setFlash(`Penalty notice ${out.noticeNumber} issued${out.serviceMethod === 'on_vehicle' ? ', left on the vehicle' : ''}.`);
        else setFlash(`${out.noticeNumber || 'The notice'} is saved as a draft to finish at the desk: ${out.keptAsDraft}`);
        setN({ ...n, plate: '', vehicleMake: '', recipientName: '', recipientAddress: '', notes: '' });
      } else {
        const out = await api.rangerFieldReport({ ...r, kind: mode, observedAt, ...(where || {}) });
        if (out?.queued) setFlash(`No coverage. The ${mode} is saved on this phone and will be sent when it reconnects.`);
        else setFlash(`Case ${out.caseNumber} opened.`);
        setR({ ...r, description: '', subjectName: '', complainantName: '', complainantPhone: '' });
      }
      setErr(null);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }

  if (!canEdit) return <div className="lg-empty">Recording in the field needs permission to change Orders & Notices.</div>;
  return (
    <div className="lg-ranger-field__box">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {off && (!off.online || off.pending > 0 || off.failed > 0) && (
        <div role="status" className="lg-fs-md lg-mb-3 lg-ranger-field__card">
          {!off.online ? 'No coverage. What you record is kept on this phone and sent when it reconnects. ' : ''}
          {off.pending > 0 ? `${off.pending} waiting to be sent. Do not sign out until they have gone. ` : ''}
          {off.failed > 0 ? `${off.failed} could not be recorded when they arrived; open the sync status at the top of the screen to see why.` : ''}
        </div>
      )}
      <div role="radiogroup" aria-label="What are you recording" className="lg-flex lg-gap-2 lg-mb-3">
        {([['notice', 'Penalty notice'], ['complaint', 'Complaint'], ['incident', 'Incident']] as const).map(([k, l]) => (
          <button key={k} role="radio" aria-checked={mode === k} className={`${mode === k ? 'lg-btn' : 'lg-btn--ghost'} lg-flex-1 lg-ranger-field__button-i1`} onClick={() => { setMode(k); setErr(null); }}>{l}</button>
        ))}
      </div>

      {mode === 'notice' && (
        <section aria-labelledby="rf-notice" className="lg-ranger-field__card-2">
          <h2 id="rf-notice" className="lg-fs-lg lg-text-brand lg-ranger-field__margin-0-0-sp-2">Issue a penalty notice</h2>
          <label className="lg-label">Offence<select className="lg-input" value={n.offenceCode} onChange={(e) => setN({ ...n, offenceCode: e.target.value, serviceMethod: offences.find((o) => o.code === e.target.value)?.isVehicle ? 'on_vehicle' : 'in_person' })}>
            <option value="">Choose the offence</option>
            {offences.map((o) => <option key={o.id} value={o.code}>{o.code} {o.shortTitle}</option>)}
          </select></label>
          <label className="lg-label">Where<input className="lg-input" value={n.locationText} onChange={(e) => setN({ ...n, locationText: e.target.value })} placeholder="Street and nearest number, or leave it to the phone's location" /></label>
          {isVehicle && <div className="lg-flex lg-gap-2">
            <label className="lg-label lg-flex-2" >Registration<input className="lg-input" value={n.plate} autoCapitalize="characters" onChange={(e) => setN({ ...n, plate: e.target.value })} /></label>
            <label className="lg-label lg-flex-1" >State<input className="lg-input" value={n.plateState} autoCapitalize="characters" onChange={(e) => setN({ ...n, plateState: e.target.value })} /></label>
            <label className="lg-label lg-flex-2" >Make<input className="lg-input" value={n.vehicleMake} onChange={(e) => setN({ ...n, vehicleMake: e.target.value })} /></label>
          </div>}
          <label className="lg-label">Person or company it is against<input className="lg-input" value={n.recipientName} onChange={(e) => setN({ ...n, recipientName: e.target.value })} /></label>
          <label className="lg-label">Their address<input className="lg-input" value={n.recipientAddress} onChange={(e) => setN({ ...n, recipientAddress: e.target.value })} /></label>
          <label className="lg-label">Served<select className="lg-input" value={n.serviceMethod} onChange={(e) => setN({ ...n, serviceMethod: e.target.value })}>
            <option value="in_person">Handed to the person</option><option value="on_vehicle">Left on the vehicle</option><option value="post">To be posted</option>
          </select></label>
          <label className="lg-label">What you saw<textarea className="lg-input lg-ranger-field__min-height-60px" value={n.notes} onChange={(e) => setN({ ...n, notes: e.target.value })} /></label>
          <button className="lg-btn lg-ranger-field__big" onClick={send} aria-busy={busy}>Issue the notice</button>
          <div className="lg-hint">If it cannot be issued as it stands, it is kept as a draft with the reason, to finish at the desk.</div>
        </section>
      )}

      {mode !== 'notice' && (
        <section aria-labelledby="rf-report" className="lg-ranger-field__card-2">
          <h2 id="rf-report" className="lg-fs-lg lg-text-brand lg-ranger-field__margin-0-0-sp-2">{mode === 'complaint' ? 'Take a complaint' : 'Log an incident'}</h2>
          <label className="lg-label">Kind<select className="lg-input" value={r.category} onChange={(e) => setR({ ...r, category: e.target.value })}>
            {Object.entries(CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select></label>
          <label className="lg-label">Where<input className="lg-input" value={r.locationText} onChange={(e) => setR({ ...r, locationText: e.target.value })} placeholder="Or leave it to the phone's location" /></label>
          <label className="lg-label">{mode === 'complaint' ? 'The complaint' : 'What you found'}<textarea className="lg-input lg-ranger-field__min-height-70px" value={r.description} onChange={(e) => setR({ ...r, description: e.target.value })} /></label>
          <label className="lg-label">Who it is about, if known<input className="lg-input" value={r.subjectName} onChange={(e) => setR({ ...r, subjectName: e.target.value })} /></label>
          {mode === 'complaint' && <>
            <label className="lg-label">Complainant<input className="lg-input" value={r.complainantName} onChange={(e) => setR({ ...r, complainantName: e.target.value })} /></label>
            <label className="lg-label">Their phone<input className="lg-input" inputMode="tel" value={r.complainantPhone} onChange={(e) => setR({ ...r, complainantPhone: e.target.value })} /></label>
            <div className="lg-hint">The complainant's details are kept on the case for officers and are never shown to the person complained about.</div>
          </>}
          <button className="lg-btn lg-ranger-field__big" onClick={send} aria-busy={busy}>{mode === 'complaint' ? 'Open a case for the complaint' : 'Open a case for the incident'}</button>
        </section>
      )}

      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md">
        <input type="checkbox" checked={useLocation} onChange={(e) => setUseLocation(e.target.checked)} /> Record where I am
      </label>
      <div className="lg-hint lg-text-muted" >The location is read only when you send, and only if you allow it.</div>
    </div>
  );
}
