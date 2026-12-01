import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { BRAND, fmtDateTime, StatusChip, type StatusTone, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, emptyState, EmptyStateLink } from './DataGrid';
/* THE INCIDENT'S FILE. `GET /api/records/file/whs_incident/:id` has always
 * answered, and this screen listed only `property.hr_document` rows attached to
 * the incident itself — with no classification and no retention beside them. A
 * WHS incident is one of the longest-retained records a council holds; the file
 * view is what says so on the incident. One component draws every register's
 * file; see FileDocuments.tsx. */
import { FileDocuments } from './FileDocuments';
import './styles/screens/batch2.css';

export const WHS_TABS = [
  { key: 'report', label: 'Report Incident' },
  { key: 'register', label: 'WHS Register' },
];

const API_BASE = (import.meta as any).env?.VITE_API_BASE ?? 'http://localhost:3000';

const KINDS = [
  { key: 'injury', label: 'Injury', hint: 'Someone was hurt' },
  { key: 'near_miss', label: 'Near miss', hint: 'Almost went wrong' },
  { key: 'hazard', label: 'Hazard', hint: 'Something unsafe' },
  { key: 'property', label: 'Property', hint: 'Plant / damage' },
];
const SEVERITIES = [
  { key: 'minor', label: 'Minor', hint: 'First aid or none' },
  { key: 'medical', label: 'Medical treatment', hint: 'Saw a doctor' },
  { key: 'serious', label: 'Serious — notifiable', hint: 'Regulator must be told' },
];

const kindLabel = (k: string) => KINDS.find((x) => x.key === k)?.label || k;
/* SEVERITY is not a status either: "minor" is not a success and "serious" is not
 * a failure, they are a scale. The tone is named here so the scale keeps reading
 * as one (green, amber, red) instead of being guessed at from the word. */
const SEVERITY_TONE: Record<string, StatusTone> = { minor: 'good', medical: 'warning', serious: 'bad' };
const sevChip = (s: string) => (
  <StatusChip label={SEVERITIES.find((x) => x.key === s)?.label || s} tone={SEVERITY_TONE[s] || 'good'} />
);
const statChip = (s: string) => <StatusChip status={s} label={s} />;
// Was `toLocaleString([], ...)` - an empty locale list is also the workstation's.
const fmtDate = (d: any) => fmtDateTime(d);

function fileToPayload(file: File): Promise<any> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res({ filename: file.name, contentType: file.type || 'application/octet-stream', dataBase64: String(r.result).split(',')[1] });
    r.onerror = rej; r.readAsDataURL(file);
  });
}

export function WhsWorkspace({ tab = 'report', canEdit = true }: { tab?: string; canEdit?: boolean }) {
  const [t, setT] = useState(tab);
  useEffect(() => setT(tab), [tab]);
  const label = WHS_TABS.find((x) => x.key === t)?.label || 'WHS';
  return (
    <div className="lg-screen lg-app">
      <ScreenTitleBar {...moduleHeader('WHS', label)} />
      {t === 'report' && <ReportIncident canEdit={canEdit} />}
      {/* The register's empty state names the WHS Report screen, which is the
          sibling tab here, so it is handed this workspace's own tab setter —
          and only when `canEdit` holds, because reporting an incident WRITES
          and an officer without people.edit would land on a form that refuses
          to save. Without it they still read the sentence. */}
      {t === 'register' && <Register onGoReport={canEdit ? () => setT('report') : null} />}
    </div>
  );
}

// ============================================================ REPORT INCIDENT
function ReportIncident({ canEdit }: { canEdit: boolean }) {
  const [kind, setKind] = useState('injury');
  const [severity, setSeverity] = useState('minor');
  const [occurredAt, setOccurredAt] = useState('');
  const [location, setLocation] = useState('');
  const [description, setDescription] = useState('');
  const [bodyPart, setBodyPart] = useState('');
  const [treatment, setTreatment] = useState('');
  const [reporterEmployeeId, setReporter] = useState('');
  const [injuredEmployeeId, setInjured] = useState('');
  const [people, setPeople] = useState<any[]>([]);
  // Swallowed before. These two dropdowns are how an incident is tied to the
  // person who reported it and the person who was hurt, so a failed load meant
  // a report filed against nobody, and nothing on screen said why the lists were
  // empty.
  const [peopleErr, setPeopleErr] = useState<string | null>(null);
  useEffect(() => { api.orgPeople().then(setPeople).catch((e: any) => setPeopleErr(String(e.message || e))); }, []);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const isInjury = kind === 'injury' || kind === 'property';

  function pick(e: any) { const list = Array.from(e.target.files || []) as File[]; if (list.length) setFiles((f) => [...f, ...list]); if (fileRef.current) fileRef.current.value = ''; }
  function removeFile(i: number) { setFiles((f) => f.filter((_, ix) => ix !== i)); }

  async function submit() {
    setErr(null); setMsg(null);
    if (!description.trim()) { setErr('Please describe what happened.'); return; }
    setBusy(true);
    try {
      const r = await api.whsCreateIncident({ kind, severity, occurredAt: occurredAt || undefined, location, description, bodyPart, treatment, reporterEmployeeId: reporterEmployeeId || undefined, injuredEmployeeId: injuredEmployeeId || undefined });
      /* The incident itself is saved by this point, so a photo that will not
         upload must NOT lose the report: keep going through the rest. What was
         wrong was saying nothing at all, the officer was thanked for a report
         whose photographs had silently not been attached. Failed names are
         collected and named in the confirmation instead. */
      const failedFiles: string[] = [];
      for (const f of files) { try { await api.whsAddDocument(r.id, await fileToPayload(f)); } catch { failedFiles.push(f.name); } }
      setMsg(`Thanks — logged as ${r.reference}. ${r.notifiable ? 'This is notifiable; the WHS team will contact the regulator.' : 'The WHS team has been notified.'}`);
      if (failedFiles.length) setErr(`The report was logged, but ${failedFiles.length === 1 ? 'this file could not be attached' : 'these files could not be attached'}: ${failedFiles.join(', ')}. Open the incident in the register and add ${failedFiles.length === 1 ? 'it' : 'them'} again.`);
      setKind('injury'); setSeverity('minor'); setOccurredAt(''); setLocation(''); setDescription(''); setBodyPart(''); setTreatment(''); setReporter(''); setInjured(''); setFiles([]);
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }

  const field = (labelText: string, node: any) => (
    <div className="lg-mb-4">
      <label className="lg-fs-md lg-fw-600 lg-block lg-mb-1 lg-whs-workspace__color-blue-750">{labelText}</label>
      {node}
    </div>
  );

  return (
    <div className="lg-grid lg-gap-5 lg-p-5 lg-items-start lg-whs-workspace__div-i1">
      <div className="lg-flex lg-col lg-gap-4">
        <div className="lg-flex lg-items-center lg-gap-3 lg-fs-base lg-fw-600 lg-whs-workspace__report-incident-card">
          <span>If anyone is seriously hurt, call <b>000</b> first — then come back and log it here.</span>
        </div>

        {msg && <div className="lg-banner" role="status">{msg}</div>}
        {err && <div className="lg-err lg-mb-0" role="alert">{err}</div>}
        {peopleErr && <div className="lg-err lg-mb-0" role="alert">The employee list could not be loaded, so the two "who" questions below have no names to choose from. {peopleErr}</div>}

        <div className="lg-whs-workspace__report-incident-card-2">
          {field('What kind of event was it?',
            <div className="lg-grid lg-gap-3 lg-whs-workspace__div-i2">
              {KINDS.map((k) => {
                const on = kind === k.key;
                return (
                  <div key={k.key} onClick={() => setKind(k.key)} className={`lg-pointer lg-text-center lg-whs-workspace__report-incident-box lg-whs-workspace__div-i3 ${(on) ? 'lg-whs-workspace__div-i3--v1a' : 'lg-whs-workspace__div-i3--v1b'}`} style={cssVars({ '--lg-whs-workspace-i3-border': cssPx(`${on ? 2 : 1}px solid ${on ? BRAND : 'var(--lg-line)'}`) })}>
                    <div className={`lg-fs-base lg-fw-700 ${(on) ? 'lg-whs-workspace__div-i4--v1a' : 'lg-whs-workspace__div-i4--v1b'}`}>{k.label}</div>
                    <div className="lg-fs-xs lg-text-muted lg-mt-1">{k.hint}</div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="lg-grid lg-gap-4 lg-whs-workspace__div-i5">
            {field('When did it happen?', <input type="datetime-local" className="lg-input" value={occurredAt} onChange={(e) => setOccurredAt(e.target.value)} />)}
            {field('Where did it happen?', <input className="lg-input" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="e.g. Depot — workshop bay 3" />)}
          </div>

          {field('What happened?', <textarea className="lg-input lg-whs-workspace__min-height-96px" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Tell us what happened in your own words — what was going on, what went wrong…" />)}

          <div className="lg-grid lg-gap-4 lg-whs-workspace__div-i5">
            {field('Who reported it?',
              <select className="lg-input" value={reporterEmployeeId} onChange={(e) => setReporter(e.target.value)}>
                <option value="">— Select an employee —</option>
                {people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.employeeNumber})</option>)}
              </select>)}
            {field('Who was involved / injured?',
              <select className="lg-input" value={injuredEmployeeId} onChange={(e) => setInjured(e.target.value)}>
                <option value="">— Select an employee —</option>
                {people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.employeeNumber})</option>)}
              </select>)}
          </div>

          {isInjury && (
            <div className="lg-mb-1 lg-whs-workspace__report-incident-card-3">
              <div className="lg-mb-3 lg-whs-workspace__eyebrow">Injury details</div>
              <div className="lg-grid lg-gap-4 lg-whs-workspace__div-i5">
                {field('Body part affected', <input className="lg-input" value={bodyPart} onChange={(e) => setBodyPart(e.target.value)} placeholder="e.g. Right ankle" />)}
                {field('Treatment given', <input className="lg-input" value={treatment} onChange={(e) => setTreatment(e.target.value)} placeholder="e.g. First aid on site" />)}
              </div>
            </div>
          )}
        </div>

        <div className="lg-whs-workspace__report-incident-card-2">
          {field('How serious was it?',
            <div className="lg-grid lg-gap-3 lg-whs-workspace__div-i8">
              {SEVERITIES.map((s) => {
                const on = severity === s.key;
                const danger = s.key === 'serious';
                return (
                  <div key={s.key} onClick={() => setSeverity(s.key)} className="lg-pointer lg-whs-workspace__report-incident-box-2 lg-whs-workspace__div-i9" style={cssVars({ '--lg-whs-workspace-i9-border': cssPx(`${on ? 2 : 1}px solid ${on ? (danger ? 'var(--lg-red-650)' : BRAND) : 'var(--lg-line)'}`), '--lg-whs-workspace-i9-background': cssPx(on ? (danger ? 'var(--lg-danger-wash)' : 'var(--lg-brand-chip)') : 'var(--lg-white)') })}>
                    <div className="lg-fs-base lg-fw-700 lg-whs-workspace__div-i10" style={cssVars({ '--lg-whs-workspace-i10-color': cssPx(on ? (danger ? 'var(--lg-red-650)' : BRAND) : 'var(--lg-ink)') })}>{s.label}</div>
                    <div className="lg-fs-sm lg-text-muted lg-mt-1">{s.hint}</div>
                  </div>
                );
              })}
            </div>
          )}
          {severity === 'serious' && <div className="lg-fs-md lg-whs-workspace__report-incident-band">A serious incident is <b>notifiable</b> — SafeWork must be told without delay. Logging it here flags it for the WHS team immediately.</div>}
        </div>

        <div className="lg-whs-workspace__report-incident-card-2">
          <div className="lg-mb-3 lg-whs-workspace__eyebrow">Photos &amp; documents</div>
          <input ref={fileRef} type="file" multiple className="lg-whs-workspace__input-i11" onChange={pick} />
          <div className="lg-flex lg-col lg-gap-2">
            {files.map((f, i) => (
              <div key={i} className="lg-flex lg-items-center lg-gap-3 lg-whs-workspace__report-incident-card-4">
                <span className="lg-flex lg-whs-workspace__doc-icon-style"><FileGlyph /></span>
                <div className="lg-flex-1 lg-whs-workspace__div-i12"><div className="lg-fs-md lg-fw-600 lg-nowrap lg-whs-workspace__report-incident-box-3" title={f.name}>{f.name}</div><div className="lg-fs-xs lg-text-muted">{Math.max(1, Math.round(f.size / 1024))} KB</div></div>
                {/* A `<span onClick>` before this: a DESTRUCTIVE control with no
                    tab stop, no role and no Enter or Space, so a keyboard user
                    could attach a file and then had no way to take it off again.
                    WCAG 2.1.1 Keyboard, Level A. The name says which file. */}
                <button type="button" aria-label={`Remove ${f.name}`} onClick={() => removeFile(i)}
                  className="lg-p-0 lg-fs-sm lg-pointer lg-fw-600 lg-whs-workspace__report-incident-btn">Remove</button>
              </div>
            ))}
            {/* ---- The drop zone, and the button that makes it reachable ----
                The real <input type="file"> above is display:none, and the only
                thing that opened it was this `<div onClick>`. Neither is
                focusable, so attaching a photograph to a WHS report was
                impossible from a keyboard: WCAG 2.1.1, Level A. The zone stays
                exactly as it is for the mouse, and a real button inside it does
                the same click, so both ways in work. */}
            <div onClick={() => fileRef.current?.click()} className="lg-p-4 lg-text-center lg-pointer lg-whs-workspace__report-incident-card-5">
              <div className="lg-fs-md lg-fw-600 lg-whs-workspace__color-blue-750">Drop photos here, or
                <button type="button" onClick={(e) => { e.stopPropagation(); fileRef.current?.click(); }}
                  className="lg-text-brand lg-pointer lg-whs-workspace__report-incident-btn-2">choose a file</button>
              </div>
              <div className="lg-fs-sm lg-text-muted lg-mt-1">Photos of the scene, medical notes · up to 12&nbsp;MB each</div>
            </div>
          </div>
        </div>

        {canEdit && (
          <div className="lg-flex lg-justify-end lg-gap-3">
            <button className="lg-btn lg-fs-base lg-whs-workspace__padding-sp-3-sp-6" disabled={busy} onClick={submit}>{busy ? 'Submitting…' : 'Submit report'}</button>
          </div>
        )}
      </div>

      {/* triage panel */}
      <div className="lg-whs-workspace__report-incident-card-6">
        <div className="lg-mb-1 lg-whs-workspace__eyebrow">What happens when you submit</div>
        <div className="lg-fs-md lg-text-muted lg-mb-4">You don't have to chase anyone — the system routes it for you.</div>
        {[
          ['Your supervisor is notified', 'They see it in their approvals inbox straight away.'],
          ['The WHS team is notified', 'They review every report and can start an investigation.'],
          ['Notifiability is checked', severity === 'serious' ? 'Flagged notifiable — the regulator must be told.' : 'Auto-checked from severity; serious events are notifiable.'],
          ['An investigation is created', 'The incident opens in the register as “reported”.'],
          ['Corrective actions are tracked', 'Follow-up actions are logged and chased to done.'],
        ].map(([title, sub], i) => (
          <div key={i} className={`lg-flex lg-gap-3 lg-whs-workspace__padding-sp-3-0 ${(i < 4) ? 'lg-whs-workspace__div-i13--v1a' : 'lg-whs-workspace__div-i13--v1b'}`}>
            <span className="lg-text-brand lg-fs-xs lg-fw-800 lg-flex lg-items-center lg-justify-center lg-shrink-0 lg-whs-workspace__report-incident-dot">{i + 1}</span>
            <div><div className="lg-fs-md lg-fw-600">{title}</div><div className="lg-fs-sm lg-text-muted lg-mt-0">{sub}</div></div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ============================================================ REGISTER
function Register({ onGoReport }: { onGoReport: (() => void) | null }) {
  const [rows, setRows] = useState<any[]>([]);
  const [detail, setDetail] = useState<string | null>(null);
  // Swallowed before: a refused or failed load emptied the register and left
  // "No incidents reported yet." on screen, which is the most misleading
  // sentence this product could show a WHS officer. DataGrid takes an `error`
  // and renders it in place of the empty row, in a role="alert" cell.
  const [err, setErr] = useState<string | null>(null);
  const load = () => { api.whsIncidents().then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); }); };
  useEffect(load, []);
  const cols = [
    { key: 'reference', label: 'Reference', width: 90 },
    { key: 'kind', label: 'Type', render: (r: any) => kindLabel(r.kind) },
    { key: 'injuredName', label: 'Person', render: (r: any) => r.injuredName || <span className="lg-text-muted">—</span> },
    { key: 'severity', label: 'Severity', render: (r: any) => sevChip(r.severity) },
    { key: 'status', label: 'Status', render: (r: any) => statChip(r.status) },
    { key: 'location', label: 'Location', render: (r: any) => r.location || '—' },
    // `value` keeps the raw timestamp under the column, so the filter box and the
    // sort still work on the ISO value rather than on "26/09/2026 14:05".
    { key: 'occurredAt', label: 'When', render: (r: any) => fmtDate(r.occurredAt), value: (r: any) => r.occurredAt },
    { key: 'openActionCount', label: 'Open actions', align: 'right' as const, render: (r: any) => Number(r.openActionCount) > 0 ? <StatusChip label={r.openActionCount} tone="warning" /> : '—' },
  ];
  return (
    <div className="lg-p-5">
      <DataGrid gridId="whs:register" columns={cols as any} rows={rows} error={err} onRowClick={(r) => setDetail(r.id)} empty={emptyState('No incidents reported yet.', <>An incident is an injury, a near miss or a hazard at work. Report one under People &amp; Payroll, <EmptyStateLink onGo={onGoReport} label="Open the WHS Report screen">WHS Report</EmptyStateLink>, and it lands on this register, which is what a SafeWork inspector asks for.</>)} />
      {detail && (
        <div className="lg-flex lg-justify-end lg-whs-workspace__register-layer" onClick={() => setDetail(null)}>
          <div className="lg-p-4 lg-whs-workspace__register-band" onClick={(e) => e.stopPropagation()}>
            <div className="lg-flex lg-justify-end lg-mb-2"><button className="lg-btn--ghost" onClick={() => setDetail(null)}>Close</button></div>
            <IncidentDetail id={detail} onChanged={load} />
          </div>
        </div>
      )}
    </div>
  );
}

function IncidentDetail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [actErr, setActErr] = useState<string | null>(null);
  const [inc, setInc] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [newAction, setNewAction] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  // Swallowed before: a failed load left the panel saying "Loading…" for ever.
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.whsIncident(id).then((r) => { setLoadErr(null); setInc(r); }).catch((e: any) => { setLoadErr(String(e.message || e)); setInc(null); });
  useEffect(() => { setInc(null); load(); }, [id]);
  if (!inc) return <div className={`lg-p-6 lg-whs-workspace__incident-detail-card ${(loadErr) ? 'lg-whs-workspace__div-i14--v1a' : 'lg-whs-workspace__div-i14--v1b'}`} role={loadErr ? 'alert' : undefined}>{loadErr ? `This incident could not be loaded. ${loadErr}` : 'Loading…'}</div>;

  async function addAction() {
    if (!newAction.trim()) return; setBusy(true);
    try { await api.whsAddAction(id, { title: newAction.trim() }); setNewAction(''); load(); onChanged(); } catch (e: any) { setActErr(e?.message || String(e)); } finally { setBusy(false); }
  }
  async function setStatus(status: string) {
    setBusy(true);
    try { await api.whsSetStatus(id, status); load(); onChanged(); } catch (e: any) { setActErr(e?.message || String(e)); } finally { setBusy(false); }
  }
  async function upload(e: any) {
    const f = e.target.files?.[0]; if (!f) return; setBusy(true);
    try { await api.whsAddDocument(id, await fileToPayload(f)); load(); } catch (e: any) { setActErr(e?.message || String(e)); } finally { setBusy(false); if (fileRef.current) fileRef.current.value = ''; }
  }
  const row = (k: string, v: any) => <div className="lg-flex lg-justify-between lg-fs-md lg-whs-workspace__incident-detail-box"><span className="lg-text-muted">{k}</span><span className="lg-fw-600 lg-text-right">{v || '—'}</span></div>;

  return (
    <div className="lg-flex lg-col lg-gap-4">
      {actErr && <div className="lg-err" role="alert">{actErr}</div>}
      <div className="lg-whs-workspace__incident-detail-card-2">
        <div className="lg-whs-workspace__incident-detail-panel">
          <div className="lg-flex lg-items-center lg-gap-2"><div className="lg-whs-workspace__eyebrow">{inc.reference}</div>{inc.notifiable && <StatusChip label="Notifiable" tone="bad" />}</div>
          <div className="lg-fs-xl lg-fw-800 lg-mt-1">{kindLabel(inc.kind)}</div>
          <div className="lg-flex lg-gap-2 lg-mt-2">{sevChip(inc.severity)}{statChip(inc.status)}</div>
        </div>
        <div className="lg-whs-workspace__padding-sp-2-sp-5">
          {row('When', fmtDate(inc.occurredAt))}
          {row('Where', inc.location)}
          {row('Reported by', inc.reporterName)}
          {row('Injured person', inc.injuredName)}
          {row('Body part', inc.bodyPart)}
          {row('Treatment', inc.treatment)}
          {row('Classification', inc.classification)}
        </div>
        <div className="lg-whs-workspace__padding-sp-1-sp-5-sp-4">
          <div className="lg-whs-workspace__eyebrow-2">Description</div>
          <div className="lg-fs-md lg-whs-workspace__incident-detail-box-2">{inc.description || '—'}</div>
        </div>
      </div>

      <div className="lg-whs-workspace__incident-detail-card-3">
        <div className="lg-flex lg-items-center lg-justify-between lg-mb-3">
          <span className="lg-whs-workspace__eyebrow">Status</span>
          <div className="lg-flex lg-gap-2">
            {['reported', 'investigating', 'closed'].map((s) => (
              <button key={s} disabled={busy} onClick={() => setStatus(s)} className={`lg-fs-sm lg-fw-600 lg-pointer lg-whs-workspace__incident-detail-btn ${(inc.status === s) ? 'lg-whs-workspace__button-i15--v1a' : 'lg-whs-workspace__button-i15--v1b'}`}>{s}</button>
            ))}
          </div>
        </div>
      </div>

      <div className="lg-whs-workspace__incident-detail-card-3">
        <div className="lg-mb-3 lg-whs-workspace__eyebrow">Corrective actions</div>
        <div className="lg-flex lg-col lg-gap-2">
          {(inc.actions || []).map((a: any) => (
            <div key={a.id} className="lg-flex lg-items-center lg-gap-3 lg-whs-workspace__report-incident-card-4">
              <span className={`lg-text-white lg-fs-sm lg-fw-800 lg-flex lg-items-center lg-justify-center lg-shrink-0 lg-whs-workspace__incident-detail-dot lg-whs-workspace__span-i16 ${(a.status === 'done') ? 'lg-whs-workspace__span-i16--v1a' : 'lg-whs-workspace__span-i16--v1b'}`} style={cssVars({ '--lg-whs-workspace-i16-border': cssPx(`1.5px solid ${a.status === 'done' ? 'var(--lg-teal-750)' : 'var(--lg-grey-200)'}`) })}>{a.status === 'done' ? '✓' : ''}</span>
              <div className="lg-flex-1 lg-whs-workspace__div-i12"><div className="lg-fs-md lg-fw-600">{a.title}</div><div className="lg-fs-xs lg-text-muted">{a.assignedTo || 'Unassigned'}{a.dueOn ? ` · due ${a.dueOn}` : ''}</div></div>
              {a.status === 'open' ? <StatusChip label="open" tone="warning" /> : <StatusChip label="done" tone="good" />}
            </div>
          ))}
          {(inc.actions || []).length === 0 && <div className="lg-fs-md lg-text-muted">No actions yet.</div>}
          <div className="lg-flex lg-gap-2 lg-mt-1">
            <input className="lg-input lg-mb-0" value={newAction} onChange={(e) => setNewAction(e.target.value)} placeholder="Add a corrective action…" onKeyDown={(e) => { if (e.key === 'Enter') addAction(); }} />
            <button className="lg-btn" disabled={busy} onClick={addAction}>Add</button>
          </div>
        </div>
      </div>

      <div className="lg-whs-workspace__incident-detail-card-3">
        <div className="lg-flex lg-items-center lg-justify-between lg-mb-3">
          <span className="lg-whs-workspace__eyebrow">Documents</span>
          {/* A `<span onClick>`: the only way to reach the hidden file input, and
              not focusable, so adding a document to an incident was mouse-only.
              WCAG 2.1.1, Level A. */}
          <button type="button" onClick={() => fileRef.current?.click()} className="lg-p-0 lg-fs-sm lg-fw-600 lg-text-brand lg-pointer lg-whs-workspace__incident-detail-btn-2">+ Add a document</button>
        </div>
        <input ref={fileRef} type="file" className="lg-whs-workspace__input-i11" onChange={upload} />
        <div className="lg-flex lg-col lg-gap-2">
          {(inc.documents || []).map((d: any) => (
            <a key={d.id} href={`${API_BASE}${d.url}`} target="_blank" rel="noreferrer" className="lg-flex lg-items-center lg-gap-3 lg-text-ink lg-whs-workspace__incident-detail-card-4">
              <span className="lg-flex lg-whs-workspace__doc-icon-style"><FileGlyph /></span>
              <div className="lg-flex-1 lg-whs-workspace__div-i12"><div className="lg-fs-md lg-fw-600 lg-nowrap lg-whs-workspace__report-incident-box-3" title={d.filename}>{d.filename}</div><div className="lg-fs-xs lg-text-muted">{d.docType || 'document'}{d.uploadedBy ? ` · ${d.uploadedBy}` : ''}</div></div>
            </a>
          ))}
          {/* The drop zone keeps its click for the mouse; the "+ Add a document"
              button above is the keyboard path to the same hidden input, so the
              zone itself does not need to be a second tab stop. */}
          {(inc.documents || []).length === 0 && <div onClick={() => fileRef.current?.click()} className="lg-p-3 lg-text-center lg-pointer lg-fs-md lg-whs-workspace__incident-detail-card-5">{busy ? 'Uploading…' : 'Drop a file here, or use "Add a document" above.'}</div>}
        </div>
      </div>

      {/* ---- THE FILE, WITH WHAT EACH DOCUMENT IS FILED UNDER --------------
          The card above is this screen's own uploader and its own list. This is
          the file: the same documents with their records classification and the
          retention they carry, plus anything raised on the incident. `canEdit`
          is deliberately not passed — the server answers `file.canFile` from the
          same map the uploader enforces, and a screen guessing is what made a
          rate assessment able to show documents and not receive them. */}
      <div className="lg-whs-workspace__incident-detail-card-3">
        <FileDocuments register="whs_incident" recordId={id} title="Everything on this incident file" />
      </div>
    </div>
  );
}

function FileGlyph() { return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6" /></svg>; }
