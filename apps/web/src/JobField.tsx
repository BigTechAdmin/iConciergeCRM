import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDateTime, fmtMoney } from './ui';
import { RecordFilesDialog } from './RecordFilesDialog';
import './styles/screens/batch3.css';

/* =============================================================================
 * JOBS IN THE FIELD, FROM REQUESTS AND BY COST (M16)
 *
 * The field screen is built for a phone: one column, big controls. A crew
 * picks the job, takes a photograph with the camera and saves it with where
 * it was taken, or writes a note. The photograph goes on the job's file.
 * ========================================================================== */
const readData = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result || '')); r.onerror = () => rej(r.error); r.readAsDataURL(f); });
const where = () => new Promise<any>((res) => { if (!navigator.geolocation) return res(null); navigator.geolocation.getCurrentPosition((p) => res({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy }), () => res(null), { enableHighAccuracy: true, timeout: 15000 }); });

export function JobFieldScreen({ canEdit }: { canEdit: boolean }) {
  const [jobs, setJobs] = useState<any[]>([]);
  const [job, setJob] = useState('');
  const [records, setRecords] = useState<any[]>([]);
  const [note, setNote] = useState('');
  const [caption, setCaption] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState(false);
  useEffect(() => { api.jobFieldJobs().then(setJobs).catch(() => undefined); }, []);
  const load = async (id = job) => { if (id) setRecords(await api.jobFieldRecords(id)); };
  useEffect(() => { load().catch(() => undefined); }, [job]);
  const run = async (fn: () => Promise<any>, ok: string) => { setBusy(true); setErr(null); setMsg(null); try { await fn(); setMsg(ok); await load(); } catch (e: any) { setErr(String(e.message || e)); } finally { setBusy(false); } };
  const photo = (f: File) => run(async () => {
    const [data, pos] = await Promise.all([readData(f), where()]);
    const a: any = await api.attachmentUpload({ entityCode: 'job', recordId: job, fileName: f.name || 'photo.jpg', contentType: f.type || 'image/jpeg', dataBase64: data, docType: 'Field photograph' });
    await api.jobAddFieldRecord(job, { kind: 'photo', attachmentId: a.id, caption, ...(pos || {}) });
    setCaption('');
  }, 'Photograph saved with its location.');
  const cur = jobs.find((x) => x.id === job);
  return (
    <div className="lg-grid lg-gap-3 lg-job-field__screen-max-w-520">
      {msg && <div role="status" className="lg-fs-lg">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-fs-lg">Job<select className="lg-input lg-job-field__screen-big" value={job} onChange={(e) => setJob(e.target.value)}><option value="">Choose the job…</option>{jobs.map((j) => <option key={j.id} value={j.id}>{j.jobNumber} {j.name}</option>)}</select></label>
      {job && canEdit && <>
        <label className="lg-fs-lg">Caption<input className="lg-input lg-job-field__screen-big" value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="What the photograph shows" /></label>
        <label className="lg-text-center lg-pointer lg-btn lg-job-field__screen-big-2">Take a photograph<input type="file" accept="image/*" capture="environment" className="lg-job-field__input-i1" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) photo(f); e.target.value = ''; }} /></label>
        <label className="lg-fs-lg">Note<textarea className="lg-input lg-job-field__screen-big-3" value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <button type="button" className="lg-btn--ghost lg-job-field__screen-big-4" disabled={busy} onClick={() => run(async () => { const pos = await where(); await api.jobAddFieldRecord(job, { kind: 'note', caption: note, ...(pos || {}) }); setNote(''); }, 'Note saved.')}>Save the note</button>
        <button type="button" className="lg-btn--ghost lg-job-field__screen-big-4" onClick={() => setFiles(true)}>Open the job's file</button>
      </>}
      {job && <div>{records.length === 0 ? <p className="lg-text-muted">Nothing recorded on this job yet.</p> : records.map((r) => <div key={r.id} className="lg-fs-lg lg-job-field__screen-box">
        <div>{r.kind === 'photo' ? `Photograph ${r.fileName || ''}` : 'Note'}{r.caption ? `: ${r.caption}` : ''}</div>
        <div className="lg-text-muted lg-fs-md">{fmtDateTime(r.takenAt)} by {r.recordedBy || 'unknown'}{r.latitude != null ? `, at ${Number(r.latitude).toFixed(5)}, ${Number(r.longitude).toFixed(5)}${r.accuracy ? ` (within ${Math.round(r.accuracy)} m)` : ''}` : ', no location'}</div></div>)}</div>}
      {files && cur && <RecordFilesDialog register="job" recordId={job} canEdit={canEdit} title={`Job ${cur.jobNumber} ${cur.name}`} onClose={() => setFiles(false)} />}
    </div>
  );
}

export function JobCostByPanel() {
  const [by, setBy] = useState('request_type');
  const [rep, setRep] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setErr(null); api.jobCostBy({ by }).then(setRep).catch((e: any) => setErr(e.message)); }, [by]);
  return (
    <div className="lg-job-field__job-cost-by-panel-box-box">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <h3 className="lg-job-field__job-cost-by-panel-h3">What jobs cost</h3>
      <label className="lg-label">Summarised by<select className="lg-input" value={by} onChange={(e) => setBy(e.target.value)}><option value="request_type">Request type</option><option value="request">Request</option><option value="asset">Asset</option><option value="officer">Responsible officer</option></select></label>
      {rep && <table className="lg-table lg-mt-2" ><thead><tr>{['Group', 'Jobs', 'Cost', 'Job numbers'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{rep.rows.map((g: any) => <tr key={g.group}><td className="lg-td">{g.group}</td><td className="lg-td">{g.jobs}</td><td className="lg-td">{fmtMoney(g.cost)}</td><td className="lg-td">{g.jobNumbers.join(', ')}</td></tr>)}
          <tr><td className="lg-td"><strong>Total</strong></td><td className="lg-td"></td><td className="lg-td"><strong>{fmtMoney(rep.total)}</strong></td><td className="lg-td"></td></tr></tbody></table>}
    </div>
  );
}
