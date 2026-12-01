import { useEffect, useState } from 'react';
import { field } from './api';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';

/* =============================================================================
 * FIELD INSPECTIONS (ML-27): capture on a phone or tablet with no signal.
 *
 * The work list is downloaded while there is a connection and kept on the
 * device (the app's read cache keeps the last copy). Each visit is captured
 * here, with photographs and the device's location, and kept in the device's
 * own storage (IndexedDB, not the browser's small local storage, because
 * photographs are large). When the device is online the captures are sent;
 * each carries its own id, so a batch the connection cut off half way is sent
 * again safely and filed once. A capture the council's system refuses stays
 * here with the reason until the officer deals with it.
 * ===========================================================================*/
type Capture = { clientId: string; module: string; recordId: string; title: string; result: string; notes: string; capturedAt: string; lat?: number | null; lng?: number | null; photos: Array<{ name: string; dataUrl: string }>; answers?: any; state: 'waiting' | 'sent' | 'filed' | 'received' | 'rejected'; error?: string | null };
const DB = 'lgerp-field', STORE = 'captures';
function db(): Promise<IDBDatabase> {
  return new Promise((res, rej) => { const r = indexedDB.open(DB, 1); r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE, { keyPath: 'clientId' }); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
async function all(): Promise<Capture[]> { const d = await db(); return new Promise((res, rej) => { const q = d.transaction(STORE, 'readonly').objectStore(STORE).getAll(); q.onsuccess = () => res((q.result as Capture[]).sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))); q.onerror = () => rej(q.error); }); }
async function put(c: Capture) { const d = await db(); return new Promise<void>((res, rej) => { const t = d.transaction(STORE, 'readwrite'); t.objectStore(STORE).put(c); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); }
async function remove(id: string) { const d = await db(); return new Promise<void>((res, rej) => { const t = d.transaction(STORE, 'readwrite'); t.objectStore(STORE).delete(id); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); }
const newId = () => `fc${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const MODULE_LABEL: Record<string, string> = { building: 'Building inspection', ranger: 'Ranger inspection', health: 'Food premises', pool: 'Pool barrier', firesafety: 'Fire safety' };
const STATE_LABEL: Record<string, string> = { waiting: 'Waiting for a connection', sent: 'Sending', filed: 'Filed', received: 'Received, to finish in the office', rejected: 'Refused' };
/** A photograph made smaller on the device before it is kept, so a batch of
 *  them fits on a phone and goes over a weak connection. */
function shrink(file: File): Promise<string> {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => {
      const img = new Image();
      img.onload = () => { const k = Math.min(1, 1600 / Math.max(img.width, img.height)); const cv = document.createElement('canvas'); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k); cv.getContext('2d')!.drawImage(img, 0, 0, cv.width, cv.height); res(cv.toDataURL('image/jpeg', 0.8)); };
      img.onerror = () => rej(new Error('That file is not a photograph this device can read.'));
      img.src = String(fr.result);
    };
    fr.onerror = () => rej(fr.error); fr.readAsDataURL(file);
  });
}

export function FieldInspections() {
  const [work, setWork] = useState<any | null>(null);
  const [caps, setCaps] = useState<Capture[]>([]);
  const [online, setOnline] = useState<boolean>(typeof navigator === 'undefined' ? true : navigator.onLine);
  const [open, setOpen] = useState<any | null>(null);
  const [draft, setDraft] = useState<Capture | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = async () => { try { setCaps(await all()); } catch { setMsg('This device will not let the app keep captures. Check the browser is not in private mode.'); } };
  const loadWork = () => field.worklist().then(setWork).catch((e) => setMsg(`The work list could not be fetched${navigator.onLine ? '' : ' with no connection'}: ${e?.message || e}`));
  useEffect(() => {
    loadWork(); refresh();
    const on = () => { setOnline(true); void send(); }, off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  const start = (item: any) => {
    setOpen(item);
    setDraft({ clientId: newId(), module: item.module, recordId: item.recordId, title: item.title, result: '', notes: '', capturedAt: new Date().toISOString(), photos: [], state: 'waiting' });
    if (navigator.geolocation) navigator.geolocation.getCurrentPosition((p) => setDraft((d) => d ? { ...d, lat: p.coords.latitude, lng: p.coords.longitude } : d), () => undefined, { timeout: 8000 });
  };
  const keep = async () => {
    if (!draft) return;
    if (!draft.result) { setMsg('Choose the result first.'); return; }
    await put({ ...draft, capturedAt: new Date().toISOString() }); setDraft(null); setOpen(null); await refresh();
    setMsg(navigator.onLine ? 'Kept on this device. Sending now.' : 'Kept on this device. It is sent when the device is back online.');
    if (navigator.onLine) void send();
  };
  async function send() {
    const waiting = (await all()).filter((c) => c.state === 'waiting' || c.state === 'sent');
    if (!waiting.length) return;
    setBusy(true);
    try {
      for (let i = 0; i < waiting.length; i += 5) {
        const batch = waiting.slice(i, i + 5);
        for (const c of batch) await put({ ...c, state: 'sent' });
        const r = await field.sync({ captures: batch.map(({ state, error, title, ...c }) => c) });
        for (const res of r.results) {
          const c = batch.find((x) => x.clientId === res.clientId);
          if (c) await put({ ...c, state: res.status === 'rejected' ? 'rejected' : res.status, error: res.error || null, photos: res.status === 'rejected' ? c.photos : [] });
        }
      }
      setMsg('Sent.'); loadWork();
    } catch (e: any) {
      for (const c of waiting) { const cur = (await all()).find((x) => x.clientId === c.clientId); if (cur && cur.state === 'sent') await put({ ...cur, state: 'waiting' }); }
      setMsg(`Not sent yet: ${e?.message || e}. They stay on this device and are sent when the connection is back.`);
    } finally { setBusy(false); await refresh(); }
  }
  const waitingCount = caps.filter((c) => c.state === 'waiting' || c.state === 'sent').length;
  const results: Array<[string, string]> = draft && work?.results ? work.results[draft.module] || [] : [];
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Field Inspections', 'Field Inspections')} />
      <div className="lg-p-5 lg-fieldapp">
        <div className={`lg-fieldapp__status ${online ? 'lg-fieldapp__status--on' : 'lg-fieldapp__status--off'}`} role="status">
          {online ? 'Online.' : 'No connection. Keep working: captures are kept on this device.'} {waitingCount ? `${waitingCount} capture${waitingCount === 1 ? '' : 's'} waiting to send.` : 'Nothing waiting to send.'}
        </div>
        {msg && <div className="lg-fs-md lg-mt-2" role="status">{msg}</div>}
        <div className="lg-flex lg-gap-2 lg-wrap lg-mt-3">
          <button type="button" className="lg-btn lg-btn--ghost" onClick={loadWork}>Refresh the work list</button>
          {waitingCount > 0 && <button type="button" className="lg-btn" onClick={() => void send()} title={busy ? 'Sending.' : !online ? 'There is no connection.' : undefined} disabled={busy === true || !online}>Send now</button>}
        </div>
        {!draft && (
          <>
            <div className="lg-group-head lg-mt-4">My inspections{work?.generatedAt ? ` (list from ${new Date(work.generatedAt).toLocaleString('en-AU')})` : ''}</div>
            {!work ? <div className="lg-fs-md">Loading…</div> : !work.items.length ? <div className="lg-fs-md">Nothing is due in the next fortnight.</div> : work.items.map((it: any) => (
              <button key={`${it.module}:${it.recordId}`} type="button" className="lg-fieldapp__item" onClick={() => start(it)}>
                <span className="lg-block lg-fw-600">{it.title}</span>
                <span className="lg-block lg-fs-sm lg-text-muted">{MODULE_LABEL[it.module]}{it.address ? `, ${it.address}` : ''}{it.due ? `, due ${new Date(it.due + 'T00:00:00').toLocaleDateString('en-AU')}` : ''}</span>
              </button>
            ))}
          </>
        )}
        {draft && open && (
          <div className="lg-rx-form lg-mt-4">
            <div className="lg-rx-form__wide lg-fw-600">{open.title}</div>
            <div className="lg-rx-form__wide lg-fs-sm lg-text-muted">{MODULE_LABEL[draft.module]}{open.address ? `, ${open.address}` : ''}. {draft.lat != null ? 'Location recorded.' : 'Location not recorded (allow location to add it).'}</div>
            <label className="lg-label lg-rx-form__wide">Result<select className="lg-input" value={draft.result} onChange={(e) => setDraft({ ...draft, result: e.target.value })}><option value="">Choose</option>{results.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label className="lg-label lg-rx-form__wide">What was found<textarea className="lg-input" rows={5} value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} /></label>
            <label className="lg-label lg-rx-form__wide">Photographs ({draft.photos.length} of 8)<input type="file" accept="image/*" capture="environment" multiple className="lg-input" onChange={async (e) => {
              const files = Array.from(e.target.files || []).slice(0, 8 - draft.photos.length);
              try { const add = await Promise.all(files.map(async (f) => ({ name: f.name, dataUrl: await shrink(f) }))); setDraft((d) => d ? { ...d, photos: [...d.photos, ...add] } : d); } catch (er: any) { setMsg(String(er?.message || er)); }
              e.target.value = '';
            }} /></label>
            {draft.photos.length > 0 && <div className="lg-rx-form__wide lg-fieldapp__thumbs">{draft.photos.map((p, i) => <img key={i} src={p.dataUrl} alt={`Photograph ${i + 1}`} className="lg-fieldapp__thumb" />)}</div>}
            <div className="lg-rx-form__wide lg-flex lg-gap-2"><button type="button" className="lg-btn" onClick={keep}>Keep this inspection</button><button type="button" className="lg-btn lg-btn--ghost" onClick={() => { setDraft(null); setOpen(null); }}>Cancel</button></div>
          </div>
        )}
        <div className="lg-group-head lg-mt-5">Captured on this device</div>
        {!caps.length ? <div className="lg-fs-md lg-text-muted">Nothing captured on this device yet.</div> : caps.map((c) => (
          <div key={c.clientId} className="lg-fieldapp__cap">
            <div><span className="lg-fw-600">{c.title}</span> <span className="lg-fs-sm">{new Date(c.capturedAt).toLocaleString('en-AU')}</span></div>
            <div className="lg-fs-sm">{STATE_LABEL[c.state]}{c.error ? `: ${c.error}` : ''}</div>
            {(c.state === 'filed' || c.state === 'received' || c.state === 'rejected') && <button type="button" className="lg-btn--sm" onClick={async () => { await remove(c.clientId); await refresh(); }}>Remove from this device</button>}
          </div>
        ))}
      </div>
    </div>
  );
}

/** The office side: captures waiting to be finished in their module's own screen. */
export function FieldCapturesPanel() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => field.captures('received').then(setRows).catch((e) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Field Inspections', 'Field Captures')} />
      <div className="lg-p-5">
      <p className="lg-fs-md lg-text-muted">Food, pool and fire safety visits captured in the field. Open the premises or certificate in its own screen, record the inspection there, then mark the capture finished. Building and ranger visits file themselves and do not appear here.</p>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!rows ? <div className="lg-fs-md">Loading…</div> : <>
      {!rows.length ? <div className="lg-fs-md lg-text-muted">No field captures are waiting.</div> : (
        <table className="lg-rx-table"><thead><tr><th>Captured</th><th>Officer</th><th>Kind</th><th>Result</th><th>What was found</th><th>Photos</th><th></th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}><td>{new Date(r.capturedAt).toLocaleString('en-AU')}</td><td>{r.officer}</td><td>{MODULE_LABEL[r.module]}</td><td>{r.result}</td><td>{r.notes}</td>
              <td>{Array.from({ length: r.photos }).map((_, i) => <a key={i} className="lg-text-brand lg-mr-2" href={field.photoUrl(r.id, i)} target="_blank" rel="noreferrer">{i + 1}</a>)}</td>
              <td><button type="button" className="lg-btn--sm" onClick={async () => { try { await field.markFiled(r.id); load(); } catch (e: any) { setErr(String(e?.message || e)); } }}>Finished in its own screen</button></td></tr>
          ))}</tbody></table>
      )}
      </>}
      </div>
    </div>
  );
}
