import { useEffect, useState } from 'react';
import { api, downloadAuditCsv } from './api';
import { useFlash, StatusChip } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, emptyState } from './DataGrid';
import { ScreenTabs } from './ScreenTabs';
import { DateInput } from './DateInput';
import './styles/screens/batch4.css';

/* =============================================================================
 * THE AUDIT TRAIL (migration 0326).
 *
 * Four tabs, one per question an auditor asks:
 *   Enquiry       what changed, by whom, when, across every audited table (WP04.13)
 *   Reports       the formatted AP, purchasing approvals and payroll audit reports (WP04.14 to 16)
 *   Integrity     can the trail be shown not to have been altered (BR-15)
 *   Who exported  every export and every check, with the officer's name (WF-G2)
 *
 * Every export from this screen is recorded by the server before it answers.
 * ========================================================================== */

const ACTION: Record<string, string> = { insert: 'Created', update: 'Changed', delete: 'Deleted' };
const KIND: Record<string, string> = { enquiry_export: 'Exported an enquiry', report_export: 'Exported a report', integrity_check: 'Checked integrity', seal: 'Sealed on demand', signin_export: 'Exported sign-in events' };

const when = (v: any) => (v ? new Date(v).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' }) : '');
const baseCols: GridCol[] = [
  { key: 'changedAt', label: 'When', render: (r) => when(r.changedAt), value: (r) => r.changedAt },
  { key: 'userName', label: 'Who' },
  { key: 'table', label: 'Table' },
  { key: 'recordId', label: 'Record reference', render: (r) => <span className="lg-fs-sm lg-audit-trail__text">{r.recordId}</span> },
  { key: 'action', label: 'Action', render: (r) => ACTION[r.action] || r.action },
  { key: 'change', label: 'What changed', render: (r) => <span className="lg-fs-md">{r.change}{r.redacted ? <span className="lg-text-muted"> (personal details removed under a privacy erasure)</span> : null}</span> },
  { key: 'sealed', label: 'Sealed', render: (r) => r.sealed ? <StatusChip label="Sealed" tone="good" /> : <StatusChip label="Not yet" tone="waiting" />, value: (r) => String(r.sealed) },
];

export function AuditTrail({ canSeal = false }: { canSeal?: boolean }) {
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Administration', 'Audit Trail')} />
      <div className="lg-p-5">
        {flashRegion}
        <div className="lg-fs-md lg-text-muted lg-mb-3 lg-audit-trail__text-2">
          Every change to an audited record: who made it, when, and what it was before and after. The trail cannot be edited or deleted from inside the system,
          and it is sealed in order with a chain of fingerprints so any alteration can be detected. Bank account and tax file numbers are shown as their last three digits.
          Every export from this screen is recorded with your name.
        </div>
        <ScreenTabs remember="admin.audittrail" tabs={[
          { key: 'enquiry', label: 'Enquiry', render: () => <Enquiry onFlash={setFlash} /> },
          { key: 'reports', label: 'Reports', render: () => <Reports onFlash={setFlash} /> },
          { key: 'integrity', label: 'Integrity', render: () => <Integrity canSeal={canSeal} onFlash={setFlash} /> },
          { key: 'access', label: 'Who exported', render: () => <AccessLog /> },
        ]} />
      </div>
    </div>
  );
}

function Enquiry({ onFlash }: { onFlash: (m: string) => void }) {
  const [tables, setTables] = useState<any[]>([]);
  const [users, setUsers] = useState<any[]>([]);
  const [f, setF] = useState<Record<string, string>>({ tables: '', userId: '', action: '', from: '', to: '', recordId: '', q: '' });
  const [res, setRes] = useState<{ rows: any[]; total: number; offset: number; limit: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.auditTables().then(setTables).catch(() => setTables([])); api.auditUsers().then(setUsers).catch(() => setUsers([])); }, []);
  const clean = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v));
  const run = (offset = 0) => {
    setBusy(true);
    api.auditEntries({ ...clean(f), limit: '100', offset: String(offset) })
      .then((r) => { setRes(r); setErr(null); })
      .catch((e: any) => { setRes(null); setErr(`The audit trail could not be searched, so nothing is listed. This is not the same as there being no changes. ${e?.message || String(e)}`); })
      .finally(() => setBusy(false));
  };
  useEffect(() => { run(0); /* eslint-disable-next-line */ }, []);
  const exportCsv = async () => {
    try { await downloadAuditCsv('entries.csv', clean(f), 'audit-trail.csv'); onFlash('Exported. The export is recorded under Who exported.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  };
  const set = (k: string, v: string) => setF((s) => ({ ...s, [k]: v }));
  return (
    <>
      <div className="lg-grid lg-gap-3 lg-mb-3 lg-audit-trail__enquiry-box lg-audit-trail__div-i1">
        <label className="lg-label">Table<select className="lg-input" value={f.tables} onChange={(e) => set('tables', e.target.value)}><option value="">Every table</option>{tables.map((t) => <option key={t.table} value={t.table}>{t.table} ({t.rows})</option>)}</select></label>
        <label className="lg-label">Who<select className="lg-input" value={f.userId} onChange={(e) => set('userId', e.target.value)}><option value="">Anybody</option><option value="system">The system (no user)</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
        <label className="lg-label">Action<select className="lg-input" value={f.action} onChange={(e) => set('action', e.target.value)}><option value="">Any</option><option value="insert">Created</option><option value="update">Changed</option><option value="delete">Deleted</option></select></label>
        <label className="lg-label">From<DateInput type="date" className="lg-input" value={f.from} onChange={(e) => set('from', e.target.value)} /></label>
        <label className="lg-label">To<DateInput type="date" className="lg-input" value={f.to} onChange={(e) => set('to', e.target.value)} /></label>
        <label className="lg-label">Record reference<input className="lg-input" value={f.recordId} onChange={(e) => set('recordId', e.target.value)} placeholder="The record's id" /></label>
        <label className="lg-label">Containing<input className="lg-input" value={f.q} onChange={(e) => set('q', e.target.value)} placeholder="Any text in the record" /></label>
      </div>
      <div className="lg-flex lg-gap-2 lg-mb-3">
        <button className="lg-btn" disabled={busy} onClick={() => run(0)}>{busy ? 'Searching…' : 'Search'}</button>
        <button className="lg-btn--ghost" onClick={exportCsv}>Export to CSV</button>
        {res && <span className="lg-fs-md lg-text-muted lg-audit-trail__enquiry-text">{res.total.toLocaleString()} change{res.total === 1 ? '' : 's'} match. Showing {res.rows.length ? res.offset + 1 : 0} to {res.offset + res.rows.length}.</span>}
      </div>
      <DataGrid gridId="audit_trail_enquiry" columns={baseCols} rows={res?.rows || []} error={err}
        empty={emptyState('No changes match these filters.', 'Every change to an audited record appears here, newest first. Widen the dates or clear a filter to see more.')} />
      {res && res.total > res.offset + res.rows.length && (
        <div className="lg-mt-3 lg-flex lg-gap-2">
          {res.offset > 0 && <button className="lg-btn--ghost" onClick={() => run(Math.max(0, res.offset - res.limit))}>Previous 100</button>}
          <button className="lg-btn--ghost" onClick={() => run(res.offset + res.limit)}>Next 100</button>
        </div>
      )}
    </>
  );
}

function Reports({ onFlash }: { onFlash: (m: string) => void }) {
  const [list, setList] = useState<any[]>([]);
  const [key, setKey] = useState('ap');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [rep, setRep] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.auditReports().then(setList).catch(() => setList([])); }, []);
  const q = () => Object.fromEntries(Object.entries({ from, to }).filter(([, v]) => v));
  const run = () => api.auditReport(key, q()).then((r) => { setRep(r); setErr(null); })
    .catch((e: any) => { setRep(null); setErr(`The report could not be run, so nothing is listed. ${e?.message || String(e)}`); });
  useEffect(() => { run(); /* eslint-disable-next-line */ }, [key]);
  const exportCsv = async () => {
    try { await downloadAuditCsv(`reports/${key}/csv`, q(), `${key}-audit-report.csv`); onFlash('Exported. The export is recorded under Who exported.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  };
  const exportSignIns = async (privileged: boolean) => {
    try { await downloadAuditCsv('sign-ins.csv', privileged ? { ...q(), privileged: '1' } : q(), privileged ? 'privileged-sign-ins.csv' : 'sign-in-events.csv'); onFlash('Sign-in events exported. The export is recorded under Who exported.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  };
  return (
    <>
      <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-mb-3">
        <label className="lg-label">Report<select className="lg-input" value={key} onChange={(e) => setKey(e.target.value)}>{list.map((r) => <option key={r.key} value={r.key}>{r.title}</option>)}</select></label>
        <label className="lg-label">From<DateInput type="date" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="lg-label">To<DateInput type="date" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button className="lg-btn" onClick={run}>Run</button>
        <button className="lg-btn--ghost" onClick={exportCsv}>Export to CSV</button>
        <button className="lg-btn--ghost" title="Every sign in, sign out and failed sign in between the dates" onClick={() => exportSignIns(false)}>Export sign-in events</button>
        <button className="lg-btn--ghost" title="Sign-ins of accounts holding administration permissions only" onClick={() => exportSignIns(true)}>Privileged sign-ins</button>
      </div>
      {rep && <div className="lg-fs-md lg-text-muted lg-mb-3 lg-audit-trail__reports-box"><b className="lg-text-brand">{rep.title}.</b> Covers {rep.covers.charAt(0).toLowerCase() + rep.covers.slice(1)} {rep.total.toLocaleString()} change{rep.total === 1 ? '' : 's'} in the period{rep.total > rep.rows.length ? `; the newest ${rep.rows.length} are shown and the export holds them all` : ''}.</div>}
      <DataGrid gridId="audit_trail_report" columns={baseCols} rows={rep?.rows || []} error={err}
        empty={emptyState('No changes in this report for the period.', 'The report lists every change to the records it covers, newest first. Widen the dates to see more.')} />
    </>
  );
}

function Integrity({ canSeal, onFlash }: { canSeal: boolean; onFlash: (m: string) => void }) {
  const [r, setR] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const check = () => { setBusy(true); api.auditIntegrity().then((x) => { setR(x); setErr(null); }).catch((e: any) => setErr(e?.message || String(e))).finally(() => setBusy(false)); };
  const seal = async () => { try { const x = await api.auditSeal(); onFlash(`${x.sealed} change${x.sealed === 1 ? '' : 's'} sealed.`); check(); } catch (e: any) { setErr(e?.message || String(e)); } };
  return (
    <div className="lg-audit-trail__reports-box">
      <div className="lg-fs-md lg-mb-3 lg-audit-trail__integrity-text">
        Each change is sealed in order, usually within a minute of being made, with a fingerprint that depends on the one before it.
        The check below walks the whole trail and recomputes every fingerprint. It shows whether anything has been altered, removed out of order or inserted,
        and separately lists rows whose personal details were removed under a privacy erasure, which is lawful and expected.
        Rows removed under the council's retention period leave their fingerprint behind, so the chain can still be checked across them.
        This protects the trail from anybody short of a database administrator. To protect it from them too, write down the latest fingerprint shown below from time to time and keep it outside the system.
      </div>
      <div className="lg-flex lg-gap-2 lg-mb-4">
        <button className="lg-btn" disabled={busy} onClick={check}>{busy ? 'Checking…' : 'Check the trail now'}</button>
        {canSeal && <button className="lg-btn--ghost" onClick={seal}>Seal now</button>}
      </div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {r && <>
        <div className={`lg-p-4 lg-mb-3 lg-fs-base lg-audit-trail__integrity-box ${(r.ok) ? 'lg-audit-trail__div-i2--v1a' : 'lg-audit-trail__div-i2--v1b'}`}>
          <b>{r.ok ? 'The trail is intact.' : 'The trail shows signs of alteration.'}</b>{' '}
          {Number(r.liveRows).toLocaleString()} sealed changes checked{Number(r.purgedRows) ? `, and ${Number(r.purgedRows).toLocaleString()} removed under retention whose fingerprints still link` : ''}.
          {Number(r.redactedRows) ? ` ${Number(r.redactedRows).toLocaleString()} had personal details removed under a privacy erasure.` : ''}
          {Number(r.unsealedRows) ? ` ${Number(r.unsealedRows).toLocaleString()} recent change${Number(r.unsealedRows) === 1 ? ' is' : 's are'} not sealed yet.` : ''}
        </div>
        {(r.breaks || []).length > 0 && <div className="lg-mb-3"><b>Breaks in the chain</b>{r.breaks.map((b: any, i: number) => <div key={i} className="lg-fs-md">Sequence {b.seq}{b.table ? `, ${b.table}` : ''}: {b.problem}</div>)}</div>}
        {(r.altered || []).length > 0 && <div className="lg-mb-3"><b>Changed content with no erasure behind it</b>{r.altered.map((b: any, i: number) => <div key={i} className="lg-fs-md">Sequence {b.seq}, {b.table} record {b.recordId}</div>)}</div>}
        <div className="lg-fs-md">Latest fingerprint (sequence {r.lastSeq ?? 'none'}): <code className="lg-audit-trail__integrity-code">{r.headHash || 'nothing sealed yet'}</code></div>
        <div className="lg-fs-sm lg-text-muted lg-mt-1">Checked {when(r.checkedAt)}. This check is recorded under Who exported.</div>
      </>}
    </div>
  );
}

function AccessLog() {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.auditAccessLog().then((r) => { setRows(r); setErr(null); }).catch((e: any) => setErr(`The record of exports could not be read. ${e?.message || String(e)}`)); }, []);
  const cols: GridCol[] = [
    { key: 'at', label: 'When', render: (r) => when(r.at), value: (r) => r.at },
    { key: 'userName', label: 'Who', render: (r) => r.userName || 'The system' },
    { key: 'kind', label: 'What', render: (r) => KIND[r.kind] || r.kind },
    { key: 'detail', label: 'Filter or report', render: (r) => <span className="lg-fs-sm">{r.detail?.report || (r.detail?.filter ? Object.entries(r.detail.filter).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(', ') || 'everything' : '')}</span> },
    { key: 'rowCount', label: 'Rows', render: (r) => r.rowCount ?? '' },
  ];
  return <DataGrid gridId="audit_trail_access" columns={cols} rows={rows} error={err}
    empty={emptyState('Nobody has exported or checked the audit trail yet.', 'Each export from the Enquiry or Reports tab, and each integrity check, is listed here with the officer who made it.')} />;
}
