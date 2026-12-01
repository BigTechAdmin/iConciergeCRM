import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { DataGrid, type GridCol, type GridAction } from './DataGrid';
import { Drawer } from './Drawer';
import { RequiredMark, useDialogForm } from './Dialog';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { ScreenTabs } from './ScreenTabs';
import { StatusChip, fmtDateTime, useFlash } from './ui';
import { PasswordInput } from './PasswordInput';
import { MODULES } from './Modules';
import { holdsPermission } from './permissions';
import './styles/screens/security.css';

/* =============================================================================
 * CRM COMPLIANCE PACK, PARTS 6 AND 7 (build 34).
 *
 *   25  The classification band across the top of every staff screen.
 *   24, 25, 26, 27  Administration, Security Settings: the label and colour
 *       (council wide and by module), malware scanning of uploads, and the row
 *       limit for exports without approval.
 *   27  Export Requests: what is waiting, approving and refusing, downloading.
 *   21  SFTP destinations and every delivery (Integrations).
 *   22  SIEM forwarding (Integrations).
 *   20  The field service mapping (Integrations) and the panel on a request.
 * ===========================================================================*/
const err = (e: any) => String(e?.message || e || 'That did not work.');

/* ---- 25. Which module each menu row belongs to, noted as the menu is drawn ---- */
const navSection = new Map<string, string>();
export function noteNavModule(navKey: string, sectionLabel: string) { navSection.set(navKey, sectionLabel); }
function moduleKeyOf(nav: string): string | null {
  const direct = MODULES.find((m: any) => m.route?.nav === nav);
  if (direct) return direct.key;
  const label = navSection.get(nav) || navSection.get(nav.split(':')[0]);
  const byMenu = label ? MODULES.find((m: any) => m.menu === label || m.name === label) : null;
  return byMenu ? byMenu.key : null;
}

/** Dark text on a light colour, white on a dark one, so the label can always be read. */
function inkFor(hex: string | null): 'light' | 'dark' {
  const h = String(hex || '').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(h)) return 'light';
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? 'dark' : 'light';
}

type Band = { label: string | null; colour: string | null; modules: Record<string, { label: string; colour: string | null }> };
let bandCache: Band | null = null;
const bandListeners = new Set<(b: Band) => void>();
export function refreshClassification() {
  api.secClassification().then((b) => { bandCache = b; bandListeners.forEach((f) => f(b)); }).catch(() => undefined);
}

/**
 * The band. It has no close button, it is part of the page (so it is in every
 * screenshot), and it sits at the top of the main area on every screen and
 * dashboard. It shows the module's own label when the council has set one.
 */
export function ClassificationBand({ nav }: { nav: string }) {
  const [band, setBand] = useState<Band | null>(bandCache);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    bandListeners.add(setBand);
    refreshClassification();
    const t = window.setInterval(refreshClassification, 5 * 60_000);
    return () => { bandListeners.delete(setBand); window.clearInterval(t); };
  }, []);
  const mod = moduleKeyOf(nav);
  const own = mod && band?.modules?.[mod] ? band.modules[mod] : null;
  const label = own?.label || band?.label || null;
  const colour = own ? own.colour || band?.colour || null : band?.colour || null;
  useEffect(() => {
    if (ref.current) {
      if (colour) ref.current.style.setProperty('--lg-classification', colour);
      else ref.current.style.removeProperty('--lg-classification');
    }
  }, [colour, label]);
  if (!label) return null;
  return (
    <div ref={ref} className="lg-classification-band" data-ink={inkFor(colour)} role="note" aria-label={`Security classification: ${label}`} data-classification={label}>
      {label}
    </div>
  );
}

/* =============================================================================
 * ADMINISTRATION, SECURITY SETTINGS
 * ===========================================================================*/
export function SecuritySettingsScreen() {
  const [data, setData] = useState<any | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.secSettings().then((d) => { setProblem(null); setData(d); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  const saved = (m: string) => { setFlash(m); load(); refreshClassification(); };
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Administration', 'Security Settings')} />
      {flashRegion}
      <div className="lg-p-5">
        {problem && <div className="lg-err" role="alert">{problem}</div>}
        {!data ? <div className="lg-text-muted">Loading the security settings.</div> : (
          <ScreenTabs remember="security-settings" tabs={[
            { key: 'classification', label: 'Classification', render: () => <ClassificationPanel s={data.settings} onSaved={saved} /> },
            { key: 'scanning', label: 'Malware scanning', render: () => <ScanningPanel s={data.settings} events={data.events} onSaved={saved} /> },
            { key: 'exports', label: 'Export approval', render: () => <ExportLimitPanel s={data.settings} onSaved={saved} /> },
          ]} />
        )}
      </div>
    </div>
  );
}

function ClassificationPanel({ s, onSaved }: { s: any; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [label, setLabel] = useState(s.classificationLabel || '');
  /* The starting colour is the theme's danger token, so no colour is written in code. */
  const tokenColour = () => { const v = (typeof document !== 'undefined' ? getComputedStyle(document.documentElement).getPropertyValue('--lg-danger') : '').trim().toUpperCase(); return /^#[0-9A-F]{6}$/.test(v) ? v : ''; };
  const [colour, setColour] = useState<string>(s.classificationColour || tokenColour());
  const [mods, setMods] = useState<Array<{ key: string; label: string; colour: string }>>(
    Object.entries<any>(s.classificationModules || {}).map(([key, v]) => ({ key, label: v.label, colour: v.colour || '' })));
  const [busy, setBusy] = useState(false);
  const save = async (clear = false) => {
    setBusy(true); form.clear();
    try {
      await api.secSave({
        classificationLabel: clear ? '' : label, classificationColour: clear ? '' : colour,
        classificationModules: clear ? {} : Object.fromEntries(mods.filter((m) => m.key && m.label.trim()).map((m) => [m.key, { label: m.label, colour: m.colour || null }])),
      });
      if (clear) { setLabel(''); setMods([]); }
      onSaved(clear ? 'The classification is cleared. The band no longer shows and exports are no longer marked.' : 'The classification is saved. The band shows on every staff screen and the label is printed on every export.');
    } catch (e) { form.fail(err(e)); } finally { setBusy(false); }
  };
  const used = new Set(mods.map((m) => m.key));
  const choices = MODULES.filter((m: any) => m.menu);
  return (
    <section className="lg-security__card" aria-labelledby="sec-class-h">
      <h2 id="sec-class-h" className="lg-fs-lg">Security classification</h2>
      <p className="lg-fs-md lg-text-muted">A label such as OFFICIAL: Sensitive, shown as a band across the top of every staff screen and dashboard, and printed in the header and footer of every PDF, Word and Excel export, printed report and scheduled report. The band cannot be closed. Leave the label blank for no band and no marking.</p>
      {form.banner}
      <div className="lg-security__row">
        <label className="lg-label" htmlFor={form.id('label')}>Label</label>
        <input id={form.id('label')} className="lg-input" value={label} maxLength={80} placeholder="e.g. OFFICIAL: Sensitive" onChange={(e) => setLabel(e.target.value)} />
        <label className="lg-label" htmlFor={form.id('colour')}>Colour</label>
        <input id={form.id('colour')} type="color" className="lg-security__colour" value={colour} onChange={(e) => setColour(e.target.value.toUpperCase())} />
        <span className="lg-fs-sm lg-text-muted">{colour}</span>
      </div>
      <h3 className="lg-fs-md lg-mt-4">A different label for some modules (optional)</h3>
      <p className="lg-fs-sm lg-text-muted">For example PROTECTED on People &amp; Payroll. Modules not listed show the label above. Exports carry the label above.</p>
      {!mods.length && <div className="lg-fs-sm lg-text-muted lg-mb-2">No module has its own label. Press Add a module label to give one.</div>}
      {mods.map((m, i) => (
        <div key={i} className="lg-security__row">
          <select aria-label="Module" className="lg-input" value={m.key} onChange={(e) => setMods(mods.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))}>
            <option value="">Choose a module</option>
            {choices.filter((c: any) => c.key === m.key || !used.has(c.key)).map((c: any) => <option key={c.key} value={c.key}>{c.menu}</option>)}
          </select>
          <input aria-label="Label for this module" className="lg-input" value={m.label} maxLength={80} onChange={(e) => setMods(mods.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
          <input aria-label="Colour for this module" type="color" className="lg-security__colour" value={m.colour || colour} onChange={(e) => setMods(mods.map((x, j) => (j === i ? { ...x, colour: e.target.value.toUpperCase() } : x)))} />
          <button type="button" className="lg-btn--ghost" onClick={() => setMods(mods.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setMods([...mods, { key: '', label: '', colour: '' }])}>Add a module label</button>
      <div className="lg-flex lg-gap-2 lg-mt-4">
        <button type="button" className="lg-btn" onClick={() => save(false)} title={busy ? 'Saving.' : undefined} disabled={busy}>Save</button>
        {s.classificationLabel && <button type="button" className="lg-btn--ghost" onClick={() => save(true)} title={busy ? 'Saving.' : undefined} disabled={busy}>Clear the classification</button>}
      </div>
    </section>
  );
}

function ScanningPanel({ s, events, onSaved }: { s: any; events: any[]; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [d, setD] = useState({ scanEnabled: !!s.scanEnabled, scanHost: s.scanHost || '', scanPort: s.scanPort || 3310 });
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const save = async () => { setBusy(true); form.clear(); try { await api.secSave(d); onSaved(d.scanEnabled ? 'Scanning is on. Every upload is checked before it is kept.' : 'Scanning is off.'); } catch (e) { form.fail(err(e)); } finally { setBusy(false); } };
  const check = async () => { setBusy(true); setTest(null); try { setTest(await api.secScannerTest(d)); } catch (e) { setTest({ ok: false, message: err(e) }); } finally { setBusy(false); } };
  const cols: GridCol[] = [
    { key: 'at', label: 'When', render: (r: any) => fmtDateTime(r.at) },
    { key: 'kind', label: 'What happened', render: (r: any) => (r.kind === 'infected' ? <StatusChip label="Harmful file refused" tone="bad" /> : <StatusChip label="Held: scanner unavailable" tone="warning" />), value: (r: any) => r.kind },
    { key: 'fileName', label: 'File' }, { key: 'signature', label: 'Found' }, { key: 'source', label: 'Where' }, { key: 'userName', label: 'Who' },
  ];
  return (
    <section className="lg-security__card" aria-labelledby="sec-scan-h">
      <h2 id="sec-scan-h" className="lg-fs-lg">Malware scanning of uploads</h2>
      <p className="lg-fs-md lg-text-muted">Every file uploaded by staff, residents, email in and integrations is checked by a ClamAV scanner running beside the server before it is kept or shown. A harmful file is refused and the person is told in plain words; administrators are told and it is listed below. While scanning is on and the scanner cannot be reached, uploads are held rather than accepted unchecked, and System Health shows it.</p>
      {form.banner}
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mb-3"><input type="checkbox" checked={d.scanEnabled} onChange={(e) => setD({ ...d, scanEnabled: e.target.checked })} /> Scan every upload</label>
      <div className="lg-security__row">
        <label className="lg-label" htmlFor={form.id('host')}>Scanner host</label>
        <input id={form.id('host')} className="lg-input" value={d.scanHost} placeholder="localhost" onChange={(e) => setD({ ...d, scanHost: e.target.value })} />
        <label className="lg-label" htmlFor={form.id('port')}>Port</label>
        <input id={form.id('port')} type="number" className="lg-input lg-security__narrow" value={d.scanPort} onChange={(e) => setD({ ...d, scanPort: Number(e.target.value) })} />
      </div>
      <div className="lg-flex lg-gap-2 lg-mt-3">
        <button type="button" className="lg-btn" onClick={save} title={busy ? 'Saving.' : undefined} disabled={busy}>Save</button>
        <button type="button" className="lg-btn--ghost" onClick={check} title={busy ? 'Checking.' : undefined} disabled={busy}>Check the scanner</button>
      </div>
      {test && <div className={test.ok ? 'lg-banner lg-mt-2' : 'lg-err lg-mt-2'} role="status">{test.message}</div>}
      <h3 className="lg-fs-md lg-mt-5">Refused and held uploads</h3>
      <DataGrid gridId="security:malware-events" columns={cols} rows={events || []} error={null}
        empty="No upload has been refused or held. Each one is listed here, with who sent it and where, as soon as it happens." />
    </section>
  );
}

function ExportLimitPanel({ s, onSaved }: { s: any; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [limit, setLimit] = useState<string>(s.exportThreshold == null ? '' : String(s.exportThreshold));
  const [full, setFull] = useState<boolean>(s.exportFullRegister !== false);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); form.clear();
    try { await api.secSave({ exportThreshold: limit.trim() === '' ? null : Number(limit), exportFullRegister: full }); onSaved(limit.trim() ? 'Exports over the limit now wait for approval.' : 'Exports no longer need approval.'); }
    catch (e) { form.fail(err(e)); } finally { setBusy(false); }
  };
  return (
    <section className="lg-security__card" aria-labelledby="sec-exp-h">
      <h2 id="sec-exp-h" className="lg-fs-lg">Approval for bulk exports</h2>
      <p className="lg-fs-md lg-text-muted">Exports above this number of rows wait for approval by someone with the Approve exports permission. A scheduled report over the limit runs once it has been approved. Requests, approvals and downloads are logged and forwarded to the SIEM. Leave it blank for no approval.</p>
      {form.banner}
      <div className="lg-security__row">
        <label className="lg-label" htmlFor={form.id('limit')}>Rows allowed without approval</label>
        <input id={form.id('limit')} type="number" min={1} className="lg-input lg-security__narrow" value={limit} placeholder="No limit" onChange={(e) => setLimit(e.target.value)} />
      </div>
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-2"><input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} /> An export of a whole register, with nothing filtered, always needs approval</label>
      <div className="lg-mt-3"><button type="button" className="lg-btn" onClick={save} title={busy ? 'Saving.' : undefined} disabled={busy}>Save</button></div>
    </section>
  );
}

/* =============================================================================
 * 27. EXPORT REQUESTS
 * ===========================================================================*/
/* `embedded` (build 41): the same screen as a tab of My Workspace, so the
   officer who asked for an export can collect it without holding the Reporting
   permissions. The API already returns only their own requests to them. */
export function ExportRequestsScreen({ embedded }: { embedded?: boolean } = {}) {
  const [data, setData] = useState<any | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [refusing, setRefusing] = useState<any | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.exportRequests().then((d) => { setProblem(null); setData(d); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  const act = async (fn: () => Promise<any>, msg: string) => { try { await fn(); setFlash(msg); load(); } catch (e) { setProblem(err(e)); } };
  const download = async (r: any) => {
    try {
      const file = await api.exportDownload(r.id);
      const bin = atob(file.contentBase64); const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: file.contentType }));
      const a = document.createElement('a'); a.href = url; a.download = file.filename; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      load();
    } catch (e) { setProblem(err(e)); }
  };
  const STATUS: Record<string, [string, any]> = { pending: ['Waiting for approval', 'waiting'], approved: ['Approved', 'good'], refused: ['Refused', 'bad'], expired: ['Expired', 'neutral'] };
  const cols: GridCol[] = [
    { key: 'title', label: 'Export' }, { key: 'format', label: 'Format', render: (r: any) => ({ xlsx: 'Excel', docx: 'Word', pdf: 'PDF', csv: 'CSV' } as any)[r.format] || r.format },
    { key: 'rowCount', label: 'Rows', align: 'right' }, { key: 'requestedBy', label: 'Asked by' }, { key: 'requestedAt', label: 'Asked', render: (r: any) => fmtDateTime(r.requestedAt) },
    { key: 'reason', label: 'Why it needs approval' },
    { key: 'status', label: 'Status', render: (r: any) => <StatusChip label={(STATUS[r.status] || [r.status])[0]} tone={(STATUS[r.status] || [0, 'neutral'])[1]} />, value: (r: any) => r.status },
    { key: 'decidedBy', label: 'Decided by', render: (r: any) => (r.decidedBy ? `${r.decidedBy}${r.decisionNote ? `: ${r.decisionNote}` : ''}` : '') },
  ];
  const actions: GridAction[] = [
    { label: 'Download', onClick: download, hide: (r: any) => !(r.mine && r.status === 'approved') },
    { label: 'Approve', onClick: (r: any) => act(() => api.exportApprove(r.id), 'Approved. The person who asked can now download it.'), hide: (r: any) => !(data?.approver && r.status === 'pending' && !r.mine) },
    { label: 'Refuse', danger: true, onClick: (r: any) => setRefusing(r), hide: (r: any) => !(data?.approver && r.status === 'pending' && !r.mine) },
  ];
  return (
    <div className={embedded ? undefined : 'lg-app'}>
      {!embedded && <ScreenTitleBar {...moduleHeader('Reports', 'Export Requests')} />}
      {flashRegion}
      <div className={embedded ? undefined : 'lg-p-5'}>
        <p className="lg-fs-md lg-text-muted">Exports larger than the council allows without approval wait here. {data?.approver ? 'You can approve or refuse other people\'s requests.' : 'Someone with the Approve exports permission decides each one.'} An approved export can be downloaded by the person who asked for {data?.keepDays ?? 7} days.</p>
        {problem && <div className="lg-err" role="alert">{problem}</div>}
        <DataGrid gridId="security:export-requests" columns={cols} rows={data?.rows || []} actions={actions} error={null}
          empty="No export has needed approval. When an export is over the council's limit it is listed here instead of downloading." />
      </div>
      {refusing && <RefuseDrawer row={refusing} onClose={() => setRefusing(null)} onDone={() => { setRefusing(null); setFlash('Refused. The person who asked has been told why.'); load(); }} />}
    </div>
  );
}

function RefuseDrawer({ row, onClose, onDone }: { row: any; onClose: () => void; onDone: () => void }) {
  const form = useDialogForm();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); try { await api.exportRefuse(row.id, note); onDone(); } catch (e) { form.fail(err(e)); } finally { setBusy(false); } };
  return (
    <Drawer title={`Refuse: ${row.title}`} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(go, { busy })} className="lg-btn">{busy ? 'Refusing…' : 'Refuse'}</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('note')}>Why<RequiredMark /></label>
      <textarea {...form.require('note', 'A reason', note)} className="lg-input" rows={4} value={note} onChange={(e) => setNote(e.target.value)} />
    </Drawer>
  );
}

/* =============================================================================
 * 21. SFTP DESTINATIONS (Integrations)
 * ===========================================================================*/
export function SftpPanel({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [deliveries, setDeliveries] = useState<any[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const load = async () => {
    try { setRows(await api.sftpDestinations()); setDeliveries(await api.sftpDeliveries()); setProblem(null); } catch (e) { setProblem(err(e)); }
  };
  useEffect(() => { load(); }, []);
  const STATUS: Record<string, [string, any]> = { queued: ['Waiting to send', 'waiting'], failed: ['Will try again', 'warning'], delivered: ['Delivered', 'good'], gave_up: ['Gave up', 'bad'] };
  const cols: GridCol[] = [
    { key: 'name', label: 'Destination' }, { key: 'host', label: 'Server', render: (r: any) => `${r.username}@${r.host}:${r.port}` }, { key: 'folder', label: 'Folder' },
    { key: 'namePattern', label: 'File name' }, { key: 'isActive', label: 'Switched on', render: (r: any) => (r.isActive ? 'Yes' : 'No') },
    { key: 'delivered', label: 'Delivered', align: 'right' }, { key: 'problems', label: 'Given up', align: 'right' },
  ];
  const dcols: GridCol[] = [
    { key: 'createdAt', label: 'Queued', render: (r: any) => fmtDateTime(r.createdAt) }, { key: 'destinationName', label: 'Destination' }, { key: 'fileName', label: 'File' },
    { key: 'source', label: 'From' },
    { key: 'status', label: 'Result', render: (r: any) => <StatusChip label={(STATUS[r.status] || [r.status])[0]} tone={(STATUS[r.status] || [0, 'neutral'])[1]} />, value: (r: any) => r.status },
    { key: 'lastError', label: 'Reason' }, { key: 'deliveredAt', label: 'Delivered', render: (r: any) => fmtDateTime(r.deliveredAt) },
  ];
  const test = async (r: any) => { setNote(null); try { setNote((await api.sftpTest(r.code)).message); } catch (e) { setNote(err(e)); } };
  return (
    <div className="lg-security__panel">
      <p className="lg-fs-md lg-text-muted">Scheduled reports and integration files can be pushed to an SFTP server. The private key is kept sealed in the key vault, the server's host key is checked every time, and every delivery is logged below. A failed delivery is tried again after 30 seconds, 2, 10 and 30 minutes, 2 and 6 hours, and administrators are told.</p>
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      {note && <div className="lg-banner" role="status">{note}</div>}
      <DataGrid gridId="security:sftp" columns={cols} rows={rows} error={null}
        actions={canConfig ? [{ label: 'Send a test file', onClick: test }] : undefined}
        createLabel={canConfig ? 'Add a destination' : undefined} onCreate={canConfig ? () => setEdit({ port: 22, folder: '/', namePattern: '{name} {date}.{ext}', isActive: true }) : undefined}
        onRowClick={canConfig ? (r: any) => setEdit(r) : undefined}
        empty={canConfig ? 'No SFTP destination is set up. Press Add a destination to enter the server, the key and the folder.' : 'No SFTP destination is set up. An administrator adds them here.'} />
      <h3 className="lg-fs-md lg-mt-4">Deliveries</h3>
      <DataGrid gridId="security:sftp-deliveries" columns={dcols} rows={deliveries} error={null}
        actions={[{ label: 'Send again', onClick: async (r: any) => { try { await api.sftpRetry(r.id); load(); } catch (e) { setProblem(err(e)); } }, hide: (r: any) => !['failed', 'gave_up'].includes(r.status) }]}
        empty="Nothing has been delivered yet. Each file is listed here with its result as soon as it is queued." />
      {edit && <SftpDrawer row={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}

function SftpDrawer({ row, onClose, onSaved }: { row: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [d, setD] = useState<any>({ code: '', name: '', host: '', port: 22, username: '', hostKey: '', folder: '/', namePattern: '{name} {date}.{ext}', isActive: true, ...row, privateKey: '' });
  const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); try { await api.sftpSave(d); onSaved(); } catch (e) { form.fail(err(e)); } finally { setBusy(false); } };
  const text = (k: string, label: string, req = false, ph = '') => (<>
    <label className="lg-label" htmlFor={form.id(k)}>{label}{req && <RequiredMark />}</label>
    <input {...(req ? form.require(k, label, String(d[k] ?? '')) : { id: form.id(k) })} className="lg-input lg-mb-3" value={d[k] ?? ''} placeholder={ph} onChange={(e) => setD({ ...d, [k]: e.target.value })} />
  </>);
  return (
    <Drawer title={row.id ? `SFTP destination: ${row.name}` : 'Add an SFTP destination'} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button></>}>
      {form.banner}
      {text('name', 'Name', true, 'e.g. Finance drop folder')}
      <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
      <input {...form.require('code', 'A code', d.code)} className="lg-input lg-mb-3" value={d.code} readOnly={!!row.id} onChange={(e) => setD({ ...d, code: e.target.value.toLowerCase() })} placeholder="e.g. finance-drop" />
      {text('host', 'Server', true, 'sftp.example.org')}
      {text('port', 'Port', false, '22')}
      {text('username', 'User name', true)}
      <label className="lg-label" htmlFor={form.id('key')}>Private key{row.hasKey ? ' (one is saved; leave blank to keep it)' : ''}</label>
      <textarea id={form.id('key')} className="lg-input lg-mb-3 lg-security__mono" rows={4} autoComplete="off" spellCheck={false} value={d.privateKey} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" onChange={(e) => setD({ ...d, privateKey: e.target.value })} />
      {text('hostKey', 'Server host key', true, 'ssh-ed25519 AAAAC3...')}
      <div className="lg-fs-sm lg-text-muted lg-mb-3">The server's administrator can give you its host key, or run ssh-keyscan against it. Nothing is sent to a server whose key does not match.</div>
      {text('folder', 'Folder on the server', false, '/incoming')}
      {text('namePattern', 'File name pattern', false, '{name} {date}.{ext}')}
      <div className="lg-fs-sm lg-text-muted lg-mb-3">{'{name}'} is the report or message, {'{date}'} the date, {'{time}'} the time and {'{ext}'} the file type.</div>
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={d.isActive !== false} onChange={(e) => setD({ ...d, isActive: e.target.checked })} /> Switched on</label>
    </Drawer>
  );
}

/* =============================================================================
 * 22. SIEM FORWARDING (Integrations)
 * ===========================================================================*/
const EVENT_LABEL: Record<string, string> = { signin: 'Sign-in', access: 'Access and exports', permission: 'Permission changes', admin: 'Administrator changes', security: 'Security (harmful files)' };
export function SiemPanel({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [types, setTypes] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const load = () => api.siemDestinations().then((d) => { setProblem(null); setRows(d.rows); setTypes(d.eventTypes); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'name', label: 'Destination' }, { key: 'kind', label: 'Route', render: (r: any) => (r.kind === 'sentinel' ? 'Microsoft Sentinel' : 'Syslog over TLS (CEF)') },
    { key: 'eventTypes', label: 'Events sent', render: (r: any) => (r.eventTypes || []).map((t: string) => EVENT_LABEL[t] || t).join(', ') },
    { key: 'isActive', label: 'Switched on', render: (r: any) => (r.isActive ? 'Yes' : 'No') },
    { key: 'lastSentAt', label: 'Last sent', render: (r: any) => fmtDateTime(r.lastSentAt) }, { key: 'sentCount', label: 'Sent', align: 'right' },
    { key: 'lastError', label: 'Problem', render: (r: any) => (r.lastError ? <StatusChip label={r.lastError} tone="bad" /> : '') },
  ];
  const test = async (r: any) => { setNote(null); try { setNote((await api.siemTest(r.code)).message); } catch (e) { setNote(err(e)); } };
  return (
    <div className="lg-security__panel">
      <p className="lg-fs-md lg-text-muted">Sign-in, access, permission change, administrator and security events are forwarded to the council's SIEM every fifteen seconds, by syslog over TLS in CEF or to Microsoft Sentinel through the Logs Ingestion API. Each destination starts from the moment it is switched on, sends each event once, and carries on from where it stopped after a break. Delivery problems show on System Health.</p>
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      {note && <div className="lg-banner" role="status">{note}</div>}
      <DataGrid gridId="security:siem" columns={cols} rows={rows} error={null}
        actions={canConfig ? [{ label: 'Send a test event', onClick: test }] : undefined}
        createLabel={canConfig ? 'Add a destination' : undefined} onCreate={canConfig ? () => setEdit({ kind: 'syslog', port: 6514, useTls: true, eventTypes: types, isActive: true }) : undefined}
        onRowClick={canConfig ? (r: any) => setEdit(r) : undefined}
        empty={canConfig ? 'No SIEM destination is set up. Press Add a destination to send events to a syslog receiver or to Microsoft Sentinel.' : 'No SIEM destination is set up. An administrator adds them here.'} />
      {edit && <SiemDrawer row={edit} types={types} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}

function SiemDrawer({ row, types, onClose, onSaved }: { row: any; types: string[]; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [d, setD] = useState<any>({ code: '', name: '', kind: 'syslog', host: '', port: 6514, useTls: true, caCert: '', tenantId: '', clientId: '', endpoint: '', dcrId: '', stream: '', eventTypes: types, isActive: true, ...row, clientSecret: '' });
  const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); try { await api.siemSave(d); onSaved(); } catch (e) { form.fail(err(e)); } finally { setBusy(false); } };
  const text = (k: string, label: string, ph = '') => (<>
    <label className="lg-label" htmlFor={form.id(k)}>{label}</label>
    <input id={form.id(k)} className="lg-input lg-mb-3" value={d[k] ?? ''} placeholder={ph} onChange={(e) => setD({ ...d, [k]: e.target.value })} />
  </>);
  return (
    <Drawer title={row.id ? `SIEM destination: ${row.name}` : 'Add a SIEM destination'} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
      <input {...form.require('name', 'A name', d.name)} className="lg-input lg-mb-3" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="e.g. Security operations centre" />
      <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
      <input {...form.require('code', 'A code', d.code)} className="lg-input lg-mb-3" value={d.code} readOnly={!!row.id} onChange={(e) => setD({ ...d, code: e.target.value.toLowerCase() })} placeholder="e.g. soc" />
      <label className="lg-label" htmlFor={form.id('kind')}>Route</label>
      <select id={form.id('kind')} className="lg-input lg-mb-3" value={d.kind} onChange={(e) => setD({ ...d, kind: e.target.value })}>
        <option value="syslog">Syslog over TLS, in CEF</option><option value="sentinel">Microsoft Sentinel (Logs Ingestion API)</option>
      </select>
      {d.kind === 'syslog' ? <>
        {text('host', 'Receiver host', 'siem.example.org')}
        {text('port', 'Port', '6514')}
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mb-3"><input type="checkbox" checked={d.useTls !== false} onChange={(e) => setD({ ...d, useTls: e.target.checked })} /> Use TLS (leave on except for a test receiver)</label>
        <label className="lg-label" htmlFor={form.id('ca')}>Certificate authority (if the receiver's certificate is not from a public one)</label>
        <textarea id={form.id('ca')} className="lg-input lg-mb-3 lg-security__mono" rows={3} value={d.caCert || ''} placeholder="-----BEGIN CERTIFICATE-----" onChange={(e) => setD({ ...d, caCert: e.target.value })} />
      </> : <>
        {text('tenantId', 'Entra tenant id')}
        {text('clientId', 'App registration client id')}
        <label className="lg-label" htmlFor={form.id('secret')}>Client secret{row.hasClientSecret ? ' (one is saved; leave blank to keep it)' : ''}</label>
        <PasswordInput id={form.id('secret')} aria-label="Client secret" autoComplete="new-password" className="lg-input" wrapClassName="lg-mb-3" value={d.clientSecret} onChange={(e) => setD({ ...d, clientSecret: e.target.value })} />
        {text('endpoint', 'Data collection endpoint', 'https://my-dce.australiaeast-1.ingest.monitor.azure.com')}
        {text('dcrId', 'Data collection rule immutable id', 'dcr-...')}
        {text('stream', 'Stream', 'Custom-iConciergeCRM_CL')}
      </>}
      <fieldset className="lg-security__fieldset">
        <legend className="lg-label">Events to send</legend>
        {types.map((t) => (
          <label key={t} className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={(d.eventTypes || []).includes(t)}
            onChange={(e) => setD({ ...d, eventTypes: e.target.checked ? [...(d.eventTypes || []), t] : (d.eventTypes || []).filter((x: string) => x !== t) })} /> {EVENT_LABEL[t] || t}</label>
        ))}
      </fieldset>
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-3"><input type="checkbox" checked={d.isActive !== false} onChange={(e) => setD({ ...d, isActive: e.target.checked })} /> Switched on</label>
    </Drawer>
  );
}

/* =============================================================================
 * 20. FIELD SERVICE: the mapping, and the panel on a request
 * ===========================================================================*/
const MAP_KIND: Record<string, string> = { type: 'Request type', priority: 'Priority', field: 'Field name', status_in: 'Returned status' };
export function FieldServiceMapping({ canConfig }: { canConfig: boolean }) {
  const [m, setM] = useState<any | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const load = () => api.fsMapping().then((x) => { setProblem(null); setM(x); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  const label = (r: any) => {
    if (r.kind === 'type') return m?.types.find((t: any) => t.code === r.localValue)?.name || r.localValue;
    return r.localValue;
  };
  const target = (r: any) => (r.kind === 'status_in' ? m?.statuses.find((s: any) => s.code === r.remoteValue)?.name || r.remoteValue : r.remoteValue);
  const cols: GridCol[] = [
    { key: 'kind', label: 'What', render: (r: any) => MAP_KIND[r.kind] || r.kind, value: (r: any) => MAP_KIND[r.kind] },
    { key: 'localValue', label: 'In iConciergeCRM, or as the other system sends it', render: label },
    { key: 'remoteValue', label: 'Becomes', render: target },
  ];
  return (
    <div className="lg-mt-4">
      <div className="lg-group-head">Mapping</div>
      <p className="lg-fs-sm lg-text-muted">Request types, priorities and field names as the other system knows them, and what each status it sends back means here. Only mapped request types are sent automatically. A status that is not mapped is noted on the request without changing it.</p>
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      <DataGrid gridId="security:field-service-map" columns={cols} rows={m?.rows || []} error={null}
        createLabel={canConfig ? 'Add a mapping' : undefined} onCreate={canConfig ? () => setEdit({ kind: 'type', localValue: '', remoteValue: '' }) : undefined}
        onRowClick={canConfig ? (r: any) => setEdit(r) : undefined}
        empty="Nothing is mapped yet. Press Add a mapping to give the other system's name for a request type, a priority, a field or a returned status." />
      {edit && m && <MappingDrawer row={edit} m={m} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}

function MappingDrawer({ row, m, onClose, onSaved }: { row: any; m: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [d, setD] = useState<any>({ ...row });
  const [busy, setBusy] = useState(false);
  const save = async (remove = false) => { setBusy(true); try { await api.fsSaveMapping({ ...d, remoteValue: remove ? '' : d.remoteValue }); onSaved(); } catch (e) { form.fail(err(e)); } finally { setBusy(false); } };
  return (
    <Drawer title={row.id ? 'Change a mapping' : 'Add a mapping'} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {row.id && <button className="lg-btn--ghost" onClick={() => save(true)} title={busy ? 'Saving.' : undefined} disabled={busy}>Remove it</button>}
        {form.whyDisabled}<button {...form.saveButton(() => save(false), { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('kind')}>What</label>
      <select id={form.id('kind')} className="lg-input lg-mb-3" value={d.kind} disabled={!!row.id} title={row.id ? 'Remove the mapping and add a new one to change what it maps.' : undefined} onChange={(e) => setD({ ...d, kind: e.target.value, localValue: '', remoteValue: '' })}>
        {Object.entries(MAP_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
      <label className="lg-label" htmlFor={form.id('local')}>{d.kind === 'status_in' ? 'Status as the other system sends it' : 'In iConciergeCRM'}<RequiredMark /></label>
      {d.kind === 'type' ? (
        <select {...form.require('local', 'A request type', d.localValue)} className="lg-input lg-mb-3" value={d.localValue} onChange={(e) => setD({ ...d, localValue: e.target.value })}>
          <option value="">Choose a request type</option>{m.types.map((t: any) => <option key={t.code} value={t.code}>{t.name}</option>)}
        </select>
      ) : d.kind === 'field' ? (
        <select {...form.require('local', 'A field', d.localValue)} className="lg-input lg-mb-3" value={d.localValue} onChange={(e) => setD({ ...d, localValue: e.target.value })}>
          <option value="">Choose a field</option>{m.fields.map((f: string) => <option key={f} value={f}>{f}</option>)}
        </select>
      ) : d.kind === 'priority' ? (
        <select {...form.require('local', 'A priority', d.localValue)} className="lg-input lg-mb-3" value={d.localValue} onChange={(e) => setD({ ...d, localValue: e.target.value })}>
          <option value="">Choose a priority</option>{m.priorities.map((p: string) => <option key={p} value={p}>{p}</option>)}
        </select>
      ) : (
        <input {...form.require('local', 'The status', d.localValue)} className="lg-input lg-mb-3" value={d.localValue} placeholder="e.g. COMPLETE" onChange={(e) => setD({ ...d, localValue: e.target.value })} />
      )}
      <label className="lg-label" htmlFor={form.id('remote')}>{d.kind === 'status_in' ? 'Status in iConciergeCRM' : 'In the other system'}<RequiredMark /></label>
      {d.kind === 'status_in' ? (
        <select {...form.require('remote', 'A status', d.remoteValue)} className="lg-input lg-mb-3" value={d.remoteValue} onChange={(e) => setD({ ...d, remoteValue: e.target.value })}>
          <option value="">Choose a status</option>{m.statuses.map((s: any) => <option key={s.code} value={s.code}>{s.name}</option>)}
        </select>
      ) : (
        <input {...form.require('remote', 'The other system\'s value', d.remoteValue)} className="lg-input lg-mb-3" value={d.remoteValue} onChange={(e) => setD({ ...d, remoteValue: e.target.value })} />
      )}
    </Drawer>
  );
}

/** On a request: its work order, and sending it to the field service system. */
export function FieldServicePanel({ requestId, canEdit }: { requestId: string; canEdit: boolean }) {
  const [d, setD] = useState<any | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.fsForRequest(requestId).then((x) => { setProblem(null); setD(x); }).catch(() => setD(null));
  useEffect(() => { load(); }, [requestId]);
  if (!d || (!d.on && !d.messages.length)) return null;
  const send = async (again: boolean) => { setBusy(true); setProblem(null); try { await api.fsSend(requestId, again); await load(); } catch (e) { setProblem(err(e)); } finally { setBusy(false); } };
  const last = d.messages[0];
  return (
    <section className="lg-security__card lg-mt-3" aria-labelledby={`fs-${requestId}`}>
      <h3 id={`fs-${requestId}`} className="lg-fs-md">Field service</h3>
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      <div className="lg-fs-md">
        {d.workOrder ? `Work order ${d.workOrder}.` : last ? `Last sent ${fmtDateTime(last.createdAt)}: ${last.status === 'accepted' ? 'accepted' : last.status === 'failed' ? 'will be tried again' : last.status === 'queued' ? 'waiting to send' : last.lastError || last.status}.` : 'Not sent to the field service system.'}
      </div>
      {canEdit && d.on && <div className="lg-flex lg-gap-2 lg-mt-2">
        {!d.messages.length
          ? <button type="button" className="lg-btn" onClick={() => send(false)} title={busy ? 'Sending.' : undefined} disabled={busy}>Send as a work order</button>
          : <button type="button" className="lg-btn--ghost" onClick={() => send(true)} title={busy ? 'Sending.' : undefined} disabled={busy}>Send again</button>}
      </div>}
    </section>
  );
}

/** For an approver: is anything waiting? Used on the menu. */
export function canApproveExports() { return holdsPermission('exports.approve'); }
