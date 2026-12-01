import { useEffect, useState } from 'react';
import { api } from './api';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, emptyState } from './DataGrid';
import { fmtDateTime, StatusChip, useFlash } from './ui';

/* =============================================================================
 * ADMINISTRATION, BACKUPS (build 39, Changes for Claude version 9).
 *
 * Back up this server's database now: the production database on the
 * production server, the Test database on the Test server. It runs the same
 * backup as Backup.bat (backup-windows.ps1), so it is recorded where System
 * Health looks and restored with Restore.bat. The list is every backup this
 * database has recorded, from the screen or from the nightly task.
 * ===========================================================================*/
export function Backups() {
  const [s, setS] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  /* Build 40: a backup that could not start is said beside the button, not as if the list had failed to load. */
  const [runErr, setRunErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /* Build 51 (Changes v14): an administrator takes a record off the list. */
  const [rm, setRm] = useState<{ row: any; deleteFile: boolean; note: string } | null>(null);
  const [rmErr, setRmErr] = useState<string | null>(null);
  const remove = async () => {
    if (!rm) return; setRmErr(null);
    try { const r = await api.backupsRemove(String(rm.row.id), rm.deleteFile, rm.note); setFlash(`The backup record is removed from the list. ${r.note}`); setRm(null); await load(); }
    catch (e: any) { setRmErr(String(e?.message || e)); }
  };
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.backupsStatus().then((r: any) => { setS(r); setErr(null); }).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  useEffect(() => { if (!s?.running) return; const t = setInterval(load, 3000); return () => clearInterval(t); }, [s?.running]);
  const run = async () => {
    setBusy(true); setRunErr(null);
    try { await api.backupsRun(); setFlash('The backup has started. This page shows its progress.'); await load(); }
    catch (e: any) { setRunErr(String(e?.message || e)); } finally { setBusy(false); }
  };
  const cols: GridCol[] = [
    { key: 'finishedAt', label: 'Finished', render: (r) => fmtDateTime(r.finishedAt), value: (r) => r.finishedAt },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={r.status === 'success' ? 'Succeeded' : r.status === 'failed' ? 'Failed' : r.status} tone={r.status === 'success' ? 'good' : r.status === 'failed' ? 'bad' : 'neutral'} />, value: (r) => r.status === 'success' ? 'Succeeded' : r.status === 'failed' ? 'Failed' : r.status },
    { key: 'fileName', label: 'File' },
    { key: 'sizeBytes', label: 'Size', align: 'right', render: (r) => r.sizeBytes ? `${(Number(r.sizeBytes) / 1048576).toFixed(1)} MB` : '' },
    { key: 'attachmentsCovered', label: 'Attachments included', render: (r) => r.attachmentsCovered == null ? '' : r.attachmentsCovered ? 'Yes' : 'No' },
    { key: 'host', label: 'Server', defaultHidden: true },
    { key: 'note', label: 'Note' },
  ];
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Administration', 'Backups')} />
      <div className="lg-p-5">
        {flashRegion}
        {err && <div className="lg-err" role="alert">{err}</div>}
        {s && (
          <div className="lg-backups__panel lg-p-4 lg-mb-4">
            <p className="lg-mt-0">This server is the <b>{s.environment.label}</b> environment, so <b>Back up now</b> backs up <b>{s.database}</b>. It is the same backup as the nightly task (Backup.bat), recorded where System Health looks and restored with {s.environment.isProduction ? 'Restore.bat' : 'Restore-Test.bat'}.</p>
            <p className="lg-hint">The keyring that opens the stored passwords and any encrypted attachments is not put in the backup folder, by design. Keep a copy of it somewhere else safe, as the runbook says.</p>
            <button type="button" className="lg-btn" title={s.running ? 'A backup is running now.' : undefined} disabled={busy || s.running === true} onClick={run}>{s.running ? 'Backing up…' : `Back up ${s.database} now`}</button>
            {s.folder && <p className="lg-hint">A backup from this screen is written to <b>{s.folder}</b>.</p>}
            {s.folderNote && <p className="lg-hint">{s.folderNote}</p>}
            {s.folderWarning && <div className="lg-err" role="alert">{s.folderWarning}</div>}
            {s.folderFix && <details className="lg-backups__fix lg-mt-2" open>
              <summary className="lg-fw-700">How to clear this warning</summary>
              <ol className="lg-mt-2">{s.folderFix.steps.map((t: string, i: number) => <li key={i} className="lg-mb-1">{t}</li>)}</ol>
              <pre className="lg-fs-sm lg-backups__log">{s.folderFix.example}</pre>
            </details>}
            {/* Build 46 (Changes v11): the database server and pg_dump versions, and where the connection comes from. */}
            {s.versions && <div className="lg-hint lg-mt-2">Database server: PostgreSQL {s.versions.server || 'unknown'}. pg_dump on this server: {s.versions.pgDump || 'not found'}. {s.versions.connection}</div>}
            {s.versions?.problem && <div className="lg-err" role="alert">{s.versions.problem}</div>}
            {runErr && <div className="lg-err lg-mt-3" role="alert">{runErr}</div>}
            {s.running && <pre className="lg-mt-3 lg-fs-sm lg-backups__log" aria-live="polite">{s.running.log.join('\n')}</pre>}
            {!s.running && s.last && (
              <div className={`lg-mt-3 ${s.last.ok ? 'lg-text-success' : 'lg-text-danger'}`} role="status">
                <b>{s.last.ok ? 'The last backup from this screen succeeded.' : 'The last backup from this screen FAILED.'}</b> {fmtDateTime(s.last.finishedAt)}
                {!s.last.ok && <pre className="lg-mt-2 lg-fs-sm lg-backups__log">{s.last.log.join('\n')}</pre>}
              </div>
            )}
          </div>
        )}
        {rm && <div className="lg-backups__panel lg-p-4 lg-mb-3" role="dialog" aria-label="Remove a backup record">
          <p className="lg-mt-0"><b>Remove the backup record of {fmtDateTime(rm.row.finishedAt)}</b> ({rm.row.status === 'success' ? 'succeeded' : 'failed'}{rm.row.fileName ? `, ${rm.row.fileName}` : ''}) from this list? The record is kept in the history, marked removed with your name and reason.</p>
          {rm.row.fileName && rm.row.status === 'success' && <label className="lg-flex lg-gap-2 lg-items-center"><input type="checkbox" checked={rm.deleteFile} onChange={(e) => setRm({ ...rm, deleteFile: e.target.checked })} /> Delete the backup file from this server's backup folder too</label>}
          <label className="lg-label lg-mt-2">Reason (optional)<input className="lg-input" value={rm.note} onChange={(e) => setRm({ ...rm, note: e.target.value })} placeholder="For example: test backup before go-live" /></label>
          {rmErr && <div className="lg-err" role="alert">{rmErr}</div>}
          <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn lg-btn--danger" onClick={remove}>Remove</button><button type="button" className="lg-btn--ghost" onClick={() => setRm(null)}>Cancel</button></div>
        </div>}
        <DataGrid gridId="admin:backups" columns={cols} rows={s?.runs || []} error={err}
          actions={[{ label: 'Delete', danger: true, onClick: (r) => { setRmErr(null); setRm({ row: r, deleteFile: false, note: '' }); } }]}
          empty={emptyState('No backup has been recorded yet.', 'Press Back up now, or schedule Backup.bat to run every night.')} />
      </div>
    </div>
  );
}

/* =============================================================================
 * ADMINISTRATION, RESTORE (build 58, Changes for Claude version 18).
 *
 * "Is it also possible to add a restore option in the Administration menu?"
 *
 * The backups this server holds, a check that one opens, and a restore over this
 * environment's database. A safety backup of the database as it is now is taken
 * first (and put back automatically if the restore stops part way),
 * and who did it and why is recorded. The person types the environment's name
 * (RESTORE PRODUCTION on production) to confirm.
 * ===========================================================================*/
export function BackupRestore() {
  const [s, setS] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pick, setPick] = useState<any | null>(null);
  const [check, setCheck] = useState<any | null>(null);
  const [checking, setChecking] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [reason, setReason] = useState('');
  const [other, setOther] = useState(false);
  const [busy, setBusy] = useState(false);
  const [runErr, setRunErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.restoreStatus().then((r: any) => { setS(r); setErr(null); }).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  useEffect(() => { if (!s?.running) return; const t = setInterval(load, 3000); return () => clearInterval(t); }, [s?.running]);
  const choose = async (f: any) => {
    setPick(f); setCheck(null); setConfirm(''); setReason(''); setOther(false); setRunErr(null); setChecking(true);
    try { setCheck(await api.restoreCheck(f.name)); } catch (e: any) { setCheck({ ok: false, problem: String(e?.message || e) }); } finally { setChecking(false); }
  };
  const start = async () => {
    if (!pick) return; setBusy(true); setRunErr(null);
    try { await api.restoreStart({ file: pick.name, confirm, reason, otherEnvironment: other }); setFlash('The restore has started. A safety backup is taken first; this page shows the progress.'); setPick(null); await load(); }
    catch (e: any) { setRunErr(String(e?.message || e)); } finally { setBusy(false); }
  };
  const envMismatch = pick?.environment && s && pick.environment !== String(s.environment.name).toLowerCase() && !(pick.environment === 'production' && s.environment.isProduction);
  const ready = !!pick && check?.ok && confirm.trim().toLowerCase() === String(s?.confirmPhrase || '').toLowerCase() && reason.trim().length >= 5 && (!envMismatch || other) && !s?.running;
  const why = !pick ? 'Choose a backup first.' : !check?.ok ? 'The backup has not been checked, or it does not open.' : reason.trim().length < 5 ? 'Say why the database is being restored.'
    : confirm.trim().toLowerCase() !== String(s?.confirmPhrase || '').toLowerCase() ? `Type ${s?.confirmPhrase} to confirm.` : envMismatch && !other ? 'Tick that you mean to restore a backup from another environment.' : s?.running ? 'A restore is running now.' : undefined;
  const cols: GridCol[] = [
    { key: 'modifiedAt', label: 'Taken', render: (r) => fmtDateTime(r.modifiedAt), value: (r) => r.modifiedAt },
    { key: 'name', label: 'File' },
    { key: 'environment', label: 'From', render: (r) => r.environment ? r.environment[0].toUpperCase() + r.environment.slice(1) : 'Not known' },
    { key: 'sizeBytes', label: 'Size', align: 'right', render: (r) => `${(Number(r.sizeBytes) / 1048576).toFixed(1)} MB` },
  ];
  const runCols: GridCol[] = [
    { key: 'startedAt', label: 'Started', render: (r) => fmtDateTime(r.startedAt), value: (r) => r.startedAt },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={r.status === 'success' ? 'Restored' : r.status === 'failed' ? 'Failed' : 'Running'} tone={r.status === 'success' ? 'good' : r.status === 'failed' ? 'bad' : 'neutral'} />, value: (r) => r.status },
    { key: 'fileName', label: 'Backup restored' },
    { key: 'requestedBy', label: 'By' },
    { key: 'reason', label: 'Reason' },
    { key: 'safetyBackupFile', label: 'Safety backup', defaultHidden: true },
    { key: 'note', label: 'Note' },
  ];
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Administration', 'Restore')} />
      <div className="lg-p-5">
        {flashRegion}
        {err && <div className="lg-err" role="alert">{err}</div>}
        {s && (
          <div className="lg-backups__panel lg-p-4 lg-mb-4">
            <p className="lg-mt-0">This server is the <b>{s.environment.label}</b> environment, so a restore here replaces <b>{s.database}</b> with the backup you choose. Before anything changes, a safety backup of the database as it is now is taken, so the restore can itself be undone by restoring that. If the restore stops part way, the safety backup is put straight back, so the database is never left half restored. While it runs (usually a minute or two) the system is slow or does not answer, so choose a quiet time.</p>
            <p className="lg-hint">Everyone signed in should sign in again afterwards. Attachments kept outside the database and the keyring are not part of a database backup; put them back from the same night's copy if they are kept separately (Restore.bat on a Windows server offers to). An encrypted backup opens only with Restore.bat on the server that holds the keyring.</p>
            <p className="lg-hint">Backups are read from <b>{s.folder}</b>. {s.pgRestore ? `pg_restore ${s.pgRestore} is on this server.` : 'pg_restore was not found on this server, so a restore cannot run from here.'}</p>
            {s.folderNote && <p className="lg-hint">{s.folderNote}</p>}
            {s.folderWarning && <div className="lg-err" role="alert">{s.folderWarning}</div>}
            {s.running && <pre className="lg-mt-3 lg-fs-sm lg-backups__log" aria-live="polite">{s.running.log.join('\n')}</pre>}
            {!s.running && s.last && (
              <div className={`lg-mt-3 ${s.last.ok ? 'lg-text-success' : 'lg-text-danger'}`} role="status">
                <b>{s.last.ok ? `The last restore (${s.last.file}) succeeded.` : `The last restore (${s.last.file}) FAILED. Read what happened below.`}</b> {fmtDateTime(s.last.finishedAt)}
                <pre className="lg-mt-2 lg-fs-sm lg-backups__log">{s.last.log.join('\n')}</pre>
              </div>
            )}
          </div>
        )}
        {pick && <div className="lg-backups__panel lg-p-4 lg-mb-4" role="dialog" aria-label="Restore a backup">
          <p className="lg-mt-0"><b>Restore {pick.name}</b> (taken {fmtDateTime(pick.modifiedAt)}) over {s?.database}?</p>
          {checking && <p className="lg-hint">Checking that the backup opens…</p>}
          {check && (check.ok
            ? <p className="lg-text-success">The backup opens: {check.tables} tables{check.createdAt ? `, made ${check.createdAt}` : ''}{check.database ? ` from database ${check.database}` : ''}.</p>
            : <div className="lg-err" role="alert">{check.problem}</div>)}
          {envMismatch && <label className="lg-flex lg-gap-2 lg-items-center lg-mb-2"><input type="checkbox" checked={other} onChange={(e) => setOther(e.target.checked)} /> This backup was taken from {pick.environment}, not {s.environment.label}. I mean to restore it here.</label>}
          <label className="lg-label">Why are you restoring?<input className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: undo the bulk change made at 2pm" /></label>
          <label className="lg-label lg-mt-2">Type <b>{s?.confirmPhrase}</b> to confirm<input className="lg-input" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" /></label>
          {runErr && <div className="lg-err lg-mt-2" role="alert">{runErr}</div>}
          <div className="lg-flex lg-gap-2 lg-mt-3">
            <button type="button" className="lg-btn lg-btn--danger" title={why} disabled={busy} onClick={() => (ready ? start() : setRunErr(why || 'Not ready to restore.'))}>{busy ? 'Starting…' : 'Restore this backup'}</button>
            <button type="button" className="lg-btn--ghost" onClick={() => setPick(null)}>Cancel</button>
          </div>
        </div>}
        <h3 className="lg-fs-md">Backups on this server</h3>
        <DataGrid gridId="admin:restore-files" columns={cols} rows={s?.files || []} error={err}
          actions={[{ label: 'Restore…', onClick: (r) => { void choose(r); } }]}
          empty={emptyState('There are no backups in this server\'s backup folder.', 'Take one on Administration, Backups, or copy a backup file into the folder shown above.')} />
        <h3 className="lg-fs-md lg-mt-4">Restores done</h3>
        <DataGrid gridId="admin:restore-runs" columns={runCols} rows={s?.runs || []} error={null}
          empty={emptyState('No restore has been done from this screen.', 'Each restore is listed here with who did it and why.')} />
      </div>
    </div>
  );
}

/* =============================================================================
 * ADMINISTRATION, SYSTEM HEALTH AND MAINTENANCE, REFRESH TEST FROM LIVE (build 66).
 *
 * Gloria, 1 December 2026. On the Test (or Training) system it fills this
 * system's database with a copy of Live, from a backup Live took: a safety backup
 * of Test first, the restore, then the copy is marked as Test and the residents'
 * contact details are kept or scrambled, as chosen. On Live it only explains, and
 * offers a fresh backup for Test to use. It never changes Live.
 * ===========================================================================*/
export function RefreshTestFromLive() {
  const [s, setS] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pick, setPick] = useState<any | null>(null);
  const [check, setCheck] = useState<any | null>(null);
  const [checking, setChecking] = useState(false);
  const [contacts, setContacts] = useState<'' | 'keep' | 'scramble'>('');
  const [point, setPoint] = useState('as_needed');
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState('');
  const [acceptBehind, setAcceptBehind] = useState(false);
  const [busy, setBusy] = useState(false);
  const [runErr, setRunErr] = useState<string | null>(null);
  const [backupMsg, setBackupMsg] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.refreshStatus().then((r: any) => { setS(r); setErr(null); }).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  useEffect(() => { if (!s?.running) return; const t = setInterval(load, 3000); return () => clearInterval(t); }, [s?.running]);
  const choose = async (f: any) => {
    setPick(f); setCheck(null); setContacts(''); setReason(''); setConfirm(''); setAcceptBehind(false); setRunErr(null); setChecking(true);
    try { setCheck(await api.refreshCheck(f.id)); } catch (e: any) { setCheck({ ok: false, problem: String(e?.message || e) }); } finally { setChecking(false); }
  };
  const start = async () => {
    if (!pick || !contacts) return; setBusy(true); setRunErr(null);
    try {
      await api.refreshStart({ id: pick.id, confirm, reason, contacts, point, acceptBehind });
      setFlash('The refresh has started. A safety backup of this database is taken first; this page shows the progress.'); setPick(null); await load();
    } catch (e: any) { setRunErr(String(e?.message || e)); } finally { setBusy(false); }
  };
  const backupForTest = async () => {
    setBackupMsg(null);
    try { await api.backupsRun(); setBackupMsg('A backup of Live has started. When it finishes (see Administration, Backups) it can be used from the Test system.'); }
    catch (e: any) { setBackupMsg(String(e?.message || e)); }
  };
  const phrase = String(s?.confirmPhrase || '');
  const ready = !!pick && check?.ok && !!contacts && reason.trim().length >= 5 && confirm.trim().toLowerCase() === phrase.toLowerCase() && (!check?.behind || acceptBehind) && !s?.running;
  const why = !pick ? 'Choose a backup of Live first.' : !check?.ok ? 'The backup has not been checked, or it does not open.' : !contacts ? 'Choose whether to keep or scramble contact details.'
    : check?.behind && !acceptBehind ? 'Tick that you will run the Test deploy again afterwards.' : reason.trim().length < 5 ? 'Say why Test is being refreshed.'
    : confirm.trim().toLowerCase() !== phrase.toLowerCase() ? `Type ${phrase} to confirm.` : s?.running ? 'A refresh or restore is running now.' : undefined;
  const cols: GridCol[] = [
    { key: 'modifiedAt', label: 'Taken', render: (r) => fmtDateTime(r.modifiedAt), value: (r) => r.modifiedAt },
    { key: 'name', label: 'Backup of Live' },
    { key: 'folder', label: 'Folder', defaultHidden: true },
    { key: 'sizeBytes', label: 'Size', align: 'right', render: (r) => `${(Number(r.sizeBytes) / 1048576).toFixed(1)} MB` },
  ];
  const histCols: GridCol[] = [
    { key: 'startedAt', label: 'Started', render: (r) => fmtDateTime(r.startedAt), value: (r) => r.startedAt },
    { key: 'outcome', label: 'Result', render: (r) => <StatusChip label={r.outcome === 'ok' ? 'Refreshed' : r.outcome ? 'Failed' : 'Running'} tone={r.outcome === 'ok' ? 'good' : r.outcome ? 'bad' : 'neutral'} />, value: (r) => r.outcome || '' },
    { key: 'file', label: 'Backup used' },
    { key: 'contacts', label: 'Contact details', render: (r) => r.contacts === 'scrambled' ? 'Scrambled' : r.contacts === 'kept' ? 'Kept' : '' },
    { key: 'detail', label: 'Note' },
  ];
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Administration', 'Refresh Test from Live')} />
      <div className="lg-p-5">
        {flashRegion}
        {err && <div className="lg-err" role="alert">{err}</div>}
        {s && s.environment.isProduction && (
          <div className="lg-backups__panel lg-p-4 lg-mb-4">
            <p className="lg-mt-0">This is the <b>Live</b> system, so nothing is refreshed here, and nothing on this screen changes Live's data. Test is refreshed from the <b>Test</b> system's own Administration menu (System Health and Maintenance, Refresh Test from Live), using a backup of Live.</p>
            <p className="lg-hint">Live is backed up each night. To give Test a copy of Live as it is right now, take a backup here first, then refresh from the Test system.</p>
            <button type="button" className="lg-btn lg-btn--primary" onClick={backupForTest}>Take a backup of Live for Test</button>
            {backupMsg && <p className="lg-hint lg-mt-2" role="status">{backupMsg}</p>}
          </div>
        )}
        {s && !s.environment.isProduction && (
          <div className="lg-backups__panel lg-p-4 lg-mb-4">
            <p className="lg-mt-0">This server is the <b>{s.environment.label}</b> system. A refresh replaces its database, <b>{s.target}</b>, with a copy of Live from the backup you choose. Live is only read, never changed. Before anything changes, a safety backup of the {s.environment.label} database is taken; if the restore stops part way, it is put straight back. Afterwards the copy is marked as {s.environment.label}, so nothing can be sent from it to a real person, and everyone signs in with their Live password.</p>
            <p className="lg-hint">Attachments kept outside the database are not part of the copy, and values encrypted with Live's keyring (such as integration passwords) do not open on {s.environment.label}. While it runs (usually a few minutes) {s.environment.label} is slow or does not answer.</p>
            <p className="lg-hint">Backups of Live are read from <b>{s.liveFolder}</b>. {s.liveFolderNote}</p>
            {s.refusal && <div className="lg-err" role="alert">{s.refusal}</div>}
            {s.running && <pre className="lg-mt-3 lg-fs-sm lg-backups__log" aria-live="polite">{s.running.log.join('\n')}</pre>}
            {!s.running && s.last && (
              <div className={`lg-mt-3 ${s.last.ok ? 'lg-text-success' : 'lg-text-danger'}`} role="status">
                <b>{s.last.ok ? `The last ${s.last.how === 'refresh' ? 'refresh' : 'restore'} (${s.last.file}) succeeded.` : `The last ${s.last.how === 'refresh' ? 'refresh' : 'restore'} (${s.last.file}) FAILED. Read what happened below.`}</b> {fmtDateTime(s.last.finishedAt)}
                <pre className="lg-mt-2 lg-fs-sm lg-backups__log">{s.last.log.join('\n')}</pre>
              </div>
            )}
          </div>
        )}
        {pick && s && <div className="lg-backups__panel lg-p-4 lg-mb-4" role="dialog" aria-label="Refresh from a backup of Live">
          <p className="lg-mt-0"><b>Refresh {s.environment.label} from {pick.name}</b> (taken {fmtDateTime(pick.modifiedAt)})?</p>
          {checking && <p className="lg-hint">Checking that the backup opens…</p>}
          {check && (check.ok
            ? <p className="lg-text-success">The backup opens: {check.tables} tables{check.createdAt ? `, made ${check.createdAt}` : ''}{check.database ? ` from database ${check.database}` : ''}.</p>
            : <div className="lg-err" role="alert">{check.problem}</div>)}
          {check?.behind && <div className="lg-err" role="alert">{check.behindNote}</div>}
          {check?.behind && <label className="lg-flex lg-gap-2 lg-items-center lg-mb-2"><input type="checkbox" checked={acceptBehind} onChange={(e) => setAcceptBehind(e.target.checked)} /> I will run the Test deploy again with -All straight after the refresh.</label>}
          <fieldset className="lg-mb-2">
            <legend className="lg-label">Residents' contact details in the copy</legend>
            <label className="lg-flex lg-gap-2 lg-items-center"><input type="radio" name="lg-refresh-contacts" checked={contacts === 'keep'} onChange={() => setContacts('keep')} /> Keep them. Test holds the real contact register; nothing can be sent from Test, so treat access to Test like access to Live.</label>
            <label className="lg-flex lg-gap-2 lg-items-center"><input type="radio" name="lg-refresh-contacts" checked={contacts === 'scramble'} onChange={() => setContacts('scramble')} /> Scramble them. Email addresses, mobile numbers, names, postal addresses and identity numbers are replaced with invented ones. Choose this when anyone outside the council will use Test.</label>
          </fieldset>
          <label className="lg-label">The copy is of Live
            <select className="lg-input" value={point} onChange={(e) => setPoint(e.target.value)}>
              <option value="as_needed">As it is now</option>
              <option value="year_end">At year end</option>
              <option value="rate_strike">After the rate strike</option>
              <option value="revaluation">After the revaluation</option>
            </select>
          </label>
          <label className="lg-label lg-mt-2">Why are you refreshing?<input className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: test this month's changes against real data" /></label>
          <label className="lg-label lg-mt-2">Type <b>{phrase}</b> to confirm<input className="lg-input" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" /></label>
          {runErr && <div className="lg-err lg-mt-2" role="alert">{runErr}</div>}
          <div className="lg-flex lg-gap-2 lg-mt-3">
            <button type="button" className="lg-btn lg-btn--danger" title={why} disabled={busy} onClick={() => (ready ? start() : setRunErr(why || 'Not ready to refresh.'))}>{busy ? 'Starting…' : `Refresh ${s.environment.label} from this backup`}</button>
            <button type="button" className="lg-btn--ghost" onClick={() => setPick(null)}>Cancel</button>
          </div>
        </div>}
        {s && !s.environment.isProduction && <>
          <h3 className="lg-fs-md">Backups of Live</h3>
          <DataGrid gridId="admin:refresh-live-files" columns={cols} rows={s.files || []} error={err}
            actions={s.allowed ? [{ label: 'Refresh from this backup…', onClick: (r) => { void choose(r); } }] : []}
            empty={emptyState('There are no backups of Live to refresh from.', 'Take one on the Live system (Administration, System Health and Maintenance, Refresh Test from Live, or Backups), then come back.')} />
          <h3 className="lg-fs-md lg-mt-4">Refreshes done</h3>
          <DataGrid gridId="admin:refresh-runs" columns={histCols} rows={s.history || []} error={null}
            empty={emptyState('This copy has no refresh recorded.', 'Each refresh is listed here, with the backup it used and what happened to contact details.')} />
        </>}
      </div>
    </div>
  );
}
