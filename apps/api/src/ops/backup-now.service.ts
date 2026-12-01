import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { ActingUser } from '../common/acting-user.decorator';
import { execFileSync, spawn } from 'child_process';
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'fs';
import { sep } from 'path';
import { hostname } from 'os';
import { basename, isAbsolute, join, resolve } from 'path';
import { backupFolder, backupFolderNote, IN_CONTAINER } from './backup-folder';
import { TenantService } from '../database/tenant.service';
import { Council } from '../common/council.decorator';
import { CurrentUser, RequirePermission } from '../auth/auth.decorators';
import { environment } from '../config/environment';
import { CONTACT_SCRAMBLE_SQL, IDENTITY_MASK_SQL } from './refresh-masking';

/* =============================================================================
 * BACK UP NOW (build 39, Changes for Claude version 9).
 *
 * "The System Health screen indicates that backups have not been completed. Is
 * it possible to add a backup option in the administration menu to backup the
 * system and its databases. When in Production it should back up the production
 * database and when in Test it should backup the test database."
 *
 * The nightly backup is backup-windows.ps1 (Backup.bat): pg_dump, the attachment
 * store, encryption when switched on, and a row in platform.backup_run that the
 * System Health check reads. This runs THAT script, so a backup taken from the
 * screen is the same backup as the scheduled one, checked the same way and
 * restored the same way (Restore.bat). Which database it dumps follows the
 * environment this server is running as: production uses local-config.ps1,
 * Test uses local-config-test.ps1, Training uses local-config-training.ps1.
 *
 * On a server that is not Windows, or where the script is not beside the install,
 * it runs pg_dump itself on this server's own database into BACKUP_DIR (or
 * .\backups) and records the run the same way.
 *
 * One backup at a time. The keyring is never copied into the backup folder; see
 * the long note in backup-windows.ps1 for why.
 * ===========================================================================*/

type Run = { startedAt: string; finishedAt: string | null; ok: boolean | null; log: string[]; how: string };

function installRoot(): string {
  let d = resolve(__dirname);
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(d, 'backup-windows.ps1')) || existsSync(join(d, 'Start.bat'))) return d;
    d = resolve(d, '..');
  }
  return process.cwd();
}

/** Where Back up now writes: BACKUP_DIR, or the backups folder beside the install. */
/* Build 60 (Changes v20): the folder is found, not only configured. See backup-folder.ts. */
function backupDir(root: string): string { return backupFolder(root).dir; }
const folderUnsafe = () => IN_CONTAINER && !backupFolder(installRoot()).kept;

function findPgDump(prog: 'pg_dump' | 'pg_restore' = 'pg_dump'): string | null {
  if (prog === 'pg_dump' && process.env.PG_DUMP_PATH && existsSync(process.env.PG_DUMP_PATH)) return process.env.PG_DUMP_PATH;
  /* Build 58: pg_restore sits beside pg_dump. */
  if (prog === 'pg_restore' && process.env.PG_DUMP_PATH) { const p = join(resolve(process.env.PG_DUMP_PATH, '..'), process.platform === 'win32' ? 'pg_restore.exe' : 'pg_restore'); if (existsSync(p)) return p; }
  if (process.platform === 'win32') {
    for (const base of ['C:\\Program Files\\PostgreSQL', 'C:\\Program Files (x86)\\PostgreSQL']) {
      try {
        const vers = readdirSync(base).sort((a, b) => Number(b) - Number(a));
        for (const v of vers) { const p = join(base, v, 'bin', `${prog}.exe`); if (existsSync(p)) return p; }
      } catch { /* not installed there */ }
    }
    return `${prog}.exe`;
  }
  /* Build 46: the newest client installed wins, because a newer pg_dump dumps an older
     server and an older one refuses a newer server outright. Debian and the PostgreSQL
     project's packages keep each version under /usr/lib/postgresql/<n>/bin, Alpine under
     /usr/libexec/postgresql<n>. */
  for (const base of ['/usr/lib/postgresql', '/usr/libexec']) {
    try {
      const vers = readdirSync(base).map((v) => v.replace(/^postgresql/, '')).filter((v) => /^\d+$/.test(v)).sort((a, b) => Number(b) - Number(a));
      for (const v of vers) {
        for (const p of [join(base, v, 'bin', prog), join(base, `postgresql${v}`, prog)]) if (existsSync(p)) return p;
      }
    } catch { /* not there */ }
  }
  return prog;
}

/** The pg_dump client's version, as "16.16", or null when it cannot be run. */
function pgDumpVersion(): string | null {
  try {
    const out = execFileSync(findPgDump() || 'pg_dump', ['--version'], { timeout: 5000, windowsHide: true }).toString();
    return (/(\d+(?:\.\d+)?)/.exec(out) || [])[1] || null;
  } catch { return null; }
}

@Injectable()
export class BackupNowService {
  private readonly log = new Logger('BackupNow');
  private current: Run | null = null;
  private last: Run | null = null;
  constructor(private readonly tenant: TenantService) {}

  private configFile(): string {
    const env = environment();
    if (env.isProduction) return 'local-config.ps1';
    if (/^train/i.test(env.name)) return 'local-config-training.ps1';
    return 'local-config-test.ps1';
  }

  async status(council: string) {
    const env = environment();
    const runs = await this.tenant.query(council,
      `SELECT id, finished_at AS "finishedAt", status, file_name AS "fileName", size_bytes AS "sizeBytes", host, note,
              attachments_covered AS "attachmentsCovered"
         FROM platform.backup_run WHERE removed_at IS NULL ORDER BY finished_at DESC LIMIT 30`).catch(() => []);
    const root = installRoot();
    /* Build 46: which database server and which pg_dump, side by side, because a mismatch
       is the most common reason a Back up now fails on a container server. */
    const [sv] = await this.tenant.query<any>(council, `SELECT current_setting('server_version') AS v`).catch(() => [] as any[]);
    const serverVersion = sv?.v ? String(sv.v).split(' ')[0] : null;
    const clientVersion = process.platform === 'win32' && existsSync(join(root, 'backup-windows.ps1')) ? null : pgDumpVersion();
    const major = (v: string | null) => (v ? Number(String(v).split('.')[0]) : null);
    const tooOld = serverVersion && clientVersion && (major(clientVersion) as number) < (major(serverVersion) as number);
    return {
      environment: { name: env.name, label: env.label, isProduction: env.isProduction },
      versions: { server: serverVersion, pgDump: clientVersion,
        problem: tooOld ? `The database server runs PostgreSQL ${serverVersion} but this server's pg_dump is ${clientVersion}, and pg_dump will not back up a newer server. Rebuild the API image with this build (it installs the PostgreSQL ${major(serverVersion) && (major(serverVersion) as number) > 18 ? major(serverVersion) : 18} client), or set PG_DUMP_PATH to a pg_dump of version ${major(serverVersion)} or later.` : null,
        connection: 'The backup uses the same database connection the API already uses for this council: TENANT_REGISTRY (or DATABASE_URL) in the API\'s environment. There is no separate address to set.' },
      database: env.isProduction ? 'the production database' : `the ${env.label} database`,
      method: process.platform === 'win32' && existsSync(join(root, 'backup-windows.ps1')) ? 'script' : 'pg_dump',
      configFile: this.configFile(),
      /* Build 40: where a Back up now from this screen writes, and a warning when that is
         inside a container with no folder from the server mounted there. */
      folder: process.platform === 'win32' && existsSync(join(root, 'backup-windows.ps1')) ? null : backupDir(root),
      folderNote: backupFolderNote(backupFolder(root)),
      folderWarning: folderUnsafe()
        ? 'This server runs in a container and BACKUP_DIR is not set, so a backup made here would be lost when the container is next replaced. Mount the server\'s backup folder into the API container and set BACKUP_DIR to it (see the administration manual, Backups).'
        : null,
      /* Build 51 (Changes v14): how to clear that warning, step by step, on the screen. */
      folderFix: folderUnsafe() ? {
        steps: [
          'From build 58 the deploy does this for you: deploy-live.bat (and the test and NIRC variants) updates the server\'s release.sh, which mounts the server folder /mnt/lgerp-backups/manual into the API container and sets BACKUP_DIR. Deploy this build and the warning clears. On the server it can also be run on its own: sudo /opt/lgerp/ops/release.sh --backup-folder. The steps below are the same thing by hand.',
          'The docker-compose.yml in this build already does this for the API service: it sets BACKUP_DIR: /backups and mounts ${LGERP_BACKUP_HOST_DIR:-./backups}:/backups. The warning means the API container running now was started without it (an older compose file, or a docker run command).',
          'On the server, choose a folder for the backups outside the container, on a disk that is itself backed up or copied off the machine, for example /mnt/lgerp-backups/manual.',
          'In the .env file beside docker-compose.yml, set LGERP_BACKUP_HOST_DIR=/mnt/lgerp-backups/manual (if the server uses its own compose file, add the volume and BACKUP_DIR shown below to its api service).',
          'Recreate the API container so it reads the change: docker compose up -d api. A plain restart does not pick up new volumes or environment variables.',
          'Open Administration, Backups again: the warning is gone and the folder shows /backups. Press Back up now and check the .dump file appears in the server folder.',
        ],
        example: 'services:\n  api:\n    environment:\n      BACKUP_DIR: /backups\n    volumes:\n      - ${LGERP_BACKUP_HOST_DIR:-./backups}:/backups',
      } : null,
      running: this.current ? { startedAt: this.current.startedAt, log: this.current.log.slice(-12) } : null,
      last: this.last ? { ...this.last, log: this.last.log.slice(-40) } : null,
      runs,
    };
  }

  /** Build 51 (Changes v14): take a backup record off the list. The record is kept,
   *  marked removed with who and why, so the history is still there for an audit;
   *  the dump file is deleted too when asked and it is in this server's backup folder. */
  async remove(council: string, user: string | null, id: string, dto: any = {}) {
    const [r] = await this.tenant.query<any>(council, `SELECT id, status, file_name, removed_at FROM platform.backup_run WHERE id::text=$1`, [id]);
    if (!r || r.removed_at) throw new BadRequestException('There is no such backup record.');
    let fileNote = 'The file was left where it is.';
    if (dto.deleteFile && r.file_name) {
      const dir = backupDir(installRoot());
      const full = isAbsolute(r.file_name) ? r.file_name : join(dir, r.file_name);
      if (!full.startsWith(dir)) fileNote = `The file ${r.file_name} is not in this server's backup folder, so it was left alone.`;
      else if (!existsSync(full)) fileNote = 'There was no file to delete.';
      else { try { unlinkSync(full); fileNote = `The file ${basename(full)} was deleted.`; } catch (e: any) { fileNote = `The file could not be deleted: ${e?.message || e}`; } }
    }
    await this.tenant.query(council, `UPDATE platform.backup_run SET removed_at=now(), removed_by=$2, removed_note=$3 WHERE id=$1`, [r.id, user, `${String(dto.note || '').trim() || 'Removed from the list.'} ${fileNote}`.slice(0, 500)]);
    return { removed: true, note: fileNote };
  }


  // ===========================================================================
  //  RESTORE (build 58, Changes for Claude version 18)
  //
  //  "Is it also possible to add a restore option in the Administration menu?"
  //
  //  Administration, Restore lists the backups this server holds (its backup
  //  folder), checks that one opens, and restores it over this environment's
  //  database. Before anything is changed it takes a fresh backup of the database
  //  as it is now (the safety backup), so a restore can itself be undone by
  //  restoring that. If the restore stops part way, the safety backup is put
  //  straight back, so the database is never left half restored.
  //
  //  Asking twice: the person types the environment's name (and, on production,
  //  the words RESTORE PRODUCTION) and gives a reason, which is recorded with who
  //  did it in platform.backup_restore_run after the restore, so the record
  //  survives the restore that would otherwise wind it back.
  //
  //  The attachment store and the keyring are not part of the database backup; a
  //  server that keeps attachments outside the database also needs them put back
  //  (Restore.bat on a Windows install offers to). The screen says so.
  // ===========================================================================
  private restoring: Run | null = null;
  private lastRestore: (Run & { file?: string }) | null = null;

  /** The backup files in this server's backup folder, newest first. */
  private files(): Array<{ name: string; path: string; sizeBytes: number; modifiedAt: string }> {
    const dir = backupDir(installRoot());
    try {
      return readdirSync(dir).filter((f) => /\.(dump|backup)$/i.test(f)).map((f) => {
        const full = join(dir, f); const st = statSync(full);
        return { name: f, path: full, sizeBytes: st.size, modifiedAt: st.mtime.toISOString() };
      }).filter((f) => f.sizeBytes > 0).sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
    } catch { return []; }
  }

  /** Only a file in this server's backup folder can be restored, named by its file name. */
  private pick(name: string) {
    const base = basename(String(name || ''));
    const f = this.files().find((x) => x.name === base);
    if (!f || !resolve(f.path).startsWith(resolve(backupDir(installRoot())) + sep)) throw new BadRequestException('That backup is not in this server\'s backup folder.');
    return f;
  }

  /** Which environment a backup file came from, read from its name. */
  private fileEnvironment(name: string): string | null {
    const m = /^lgerp[-_](production|prod|test|training|train|[a-z]+)[-_]\d{4}/i.exec(name);
    if (m) return /^prod/i.test(m[1]) ? 'production' : /^train/i.test(m[1]) ? 'training' : m[1].toLowerCase();
    if (/^lgerp_\d{4}-\d{2}-\d{2}_\d{6}\.dump$/i.test(name)) return 'production';
    return null;
  }

  async restoreStatus(council: string) {
    const env = environment();
    const files = this.files().map((f) => ({ ...f, environment: this.fileEnvironment(f.name), path: undefined }));
    const runs = await this.tenant.query(council,
      `SELECT id, started_at AS "startedAt", finished_at AS "finishedAt", status, file_name AS "fileName", safety_backup_file AS "safetyBackupFile",
              requested_by_name AS "requestedBy", reason, note
         FROM platform.backup_restore_run ORDER BY started_at DESC LIMIT 30`).catch(() => []);
    let pgRestore: string | null = null;
    try { pgRestore = (/(\d+(?:\.\d+)?)/.exec(execFileSync(findPgDump('pg_restore') || 'pg_restore', ['--version'], { timeout: 5000, windowsHide: true }).toString()) || [])[1] || null; } catch { pgRestore = null; }
    return {
      environment: { name: env.name, label: env.label, isProduction: env.isProduction },
      database: env.isProduction ? 'the production database' : `the ${env.label} database`,
      folder: backupDir(installRoot()),
      folderNote: backupFolderNote(backupFolder(installRoot())),
      folderWarning: folderUnsafe() ? 'This server runs in a container and BACKUP_DIR is not set, so there is no backup folder from the server to restore from. Deploy build 58 or later (see Administration, Backups) and the folder is mounted for you.' : null,
      pgRestore,
      confirmPhrase: env.isProduction ? 'RESTORE PRODUCTION' : env.label,
      files,
      running: this.restoring ? { startedAt: this.restoring.startedAt, log: this.restoring.log.slice(-20) } : null,
      last: this.lastRestore ? { ...this.lastRestore, log: this.lastRestore.log.slice(-60) } : null,
      runs,
    };
  }

  /** Does this backup open? Lists what is in it without changing anything. */
  checkFile(name: string) {
    const f = this.pick(name);
    let out = '';
    try { out = execFileSync(findPgDump('pg_restore') || 'pg_restore', ['--list', f.path], { timeout: 60000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }).toString(); }
    catch (e: any) { return { ok: false, file: f.name, problem: `The backup could not be opened: ${String(e?.stderr || e?.message || e).slice(0, 400)}. An encrypted backup opens only with Restore.bat on the server that has the keyring.` }; }
    const lines = out.split(/\r?\n/).filter((l) => l && !l.startsWith(';'));
    const tables = lines.filter((l) => / TABLE DATA /.test(l)).length;
    const dbName = (/Dbname: (.+)/.exec(out) || [])[1] || null;
    const dumped = (/Archive created at (.+)/.exec(out) || [])[1] || null;
    return { ok: tables > 0, file: f.name, tables, objects: lines.length, database: dbName, createdAt: dumped, environment: this.fileEnvironment(f.name),
      problem: tables > 0 ? null : 'The backup opened but holds no table data, so there is nothing to restore from it.' };
  }

  /** Restore a backup over this environment's database. Returns at once; restoreStatus() says how it went. */
  async startRestore(council: string, user: string | null, userName: string | null, dto: any) {
    if (this.restoring || this.current) throw new ConflictException('A backup or a restore is already running. Wait for it to finish.');
    const env = environment();
    const f = this.pick(dto?.file);
    const phrase = env.isProduction ? 'RESTORE PRODUCTION' : env.label;
    if (String(dto?.confirm || '').trim().toLowerCase() !== phrase.toLowerCase()) throw new BadRequestException(`Type ${phrase} to confirm the restore.`);
    const reason = String(dto?.reason || '').trim();
    if (reason.length < 5) throw new BadRequestException('Say why the database is being restored. It is recorded with your name.');
    const fileEnv = this.fileEnvironment(f.name);
    if (fileEnv && fileEnv !== env.name.toLowerCase() && !(fileEnv === 'production' && env.isProduction) && !dto?.otherEnvironment)
      throw new BadRequestException(`This backup was taken from ${fileEnv}, and this server is ${env.label}. Tick that you mean to restore a ${fileEnv} backup here.`);
    const check = this.checkFile(f.name);
    if (!check.ok) throw new BadRequestException(check.problem || 'The backup could not be opened.');
    let url: string | null = null;
    try { url = this.tenant.connectionStringFor(council); } catch { url = process.env.DATABASE_URL || null; }
    if (!url) throw new BadRequestException('This server has no database connection configured for this council, so there is nothing to restore into.');
    if (!userName && user) userName = (await this.tenant.query<any>(council, `SELECT display_name FROM platform.app_user WHERE id::text=$1`, [user]).catch(() => [] as any[]))[0]?.display_name || null;
    if (this.restoring || this.current) throw new ConflictException('A backup or a restore is already running. Wait for it to finish.');
    const run: Run & { file?: string } = { startedAt: new Date().toISOString(), finishedAt: null, ok: null, log: [], how: 'pg_restore', file: f.name };
    this.restoring = run;
    const push = (chunk: any) => { for (const l of String(chunk).split(/\r?\n/)) if (l.trim()) { run.log.push(l.slice(0, 300)); if (run.log.length > 400) run.log.shift(); } };
    const dir = backupDir(installRoot());
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const safety = join(dir, `lgerp-${env.name}-${stamp}-before-restore.dump`);
    const record = async (ok: boolean, note: string) => {
      run.ok = ok; run.finishedAt = new Date().toISOString(); push(note);
      await this.tenant.query(council,
        `INSERT INTO platform.backup_restore_run (started_at, finished_at, status, file_name, safety_backup_file, environment, host, requested_by, requested_by_name, reason, note)
         VALUES ($1, now(), $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [run.startedAt, ok ? 'success' : 'failed', f.name, existsSync(safety) ? safety : null, env.name, hostname(), user, userName, reason.slice(0, 500), note.slice(0, 500)]).catch((e) => push(`Could not record the restore: ${e?.message || e}`));
      if (existsSync(safety)) {
        let size = 0; try { size = statSync(safety).size; } catch { /* none */ }
        await this.tenant.query(council, `INSERT INTO platform.backup_run (finished_at, status, file_name, size_bytes, host, note) VALUES (now(), 'success', $1, $2, $3, $4)`,
          [safety, size, hostname(), `Safety backup taken before restoring ${f.name}.`]).catch(() => undefined);
      }
      this.lastRestore = run; this.restoring = null;
    };
    push(`Taking a safety backup of ${env.isProduction ? 'the production database' : `the ${env.label} database`} first: ${safety}.`);
    this.restoreInto(url, f, safety, push, record,
      `Restored ${f.name}. Everyone should sign in again. If attachments are kept outside the database, put them back from the same night's copy too.`);
    this.log.warn(`Restore of ${f.name} started by ${userName || user || 'unknown'}: ${reason}`);
    return { started: true, file: f.name, safetyBackup: safety };
  }

  /* ===========================================================================
   * Build 66: ADMINISTRATION, SYSTEM HEALTH AND MAINTENANCE, REFRESH TEST FROM LIVE.
   * ===========================================================================
   * Gloria, 1 December 2026: "add a new menu item to refresh the Test database from
   * the Live database". It runs on the TEST (or Training) system and fills that
   * system's own database from a backup of Live. It never connects to Live: Live's
   * backups are read from a folder Live writes to and Test may only read
   * (LIVE_BACKUP_DIR, mounted read-only by the release script on a server; on a
   * single Windows machine both systems share one backups folder, and only files
   * Live wrote are offered). On Live itself the screen only explains, and offers a
   * fresh backup for Test to use.
   *
   * The direction cannot be reversed from here: a production server refuses, and so
   * does a database stamped production. The rest is Restore's own path (a safety
   * backup of Test first, put straight back if the restore stops), then the steps
   * Refresh-Test.bat takes: re-stamp the copy as this environment, keep or scramble
   * the contact details (the same SQL, see refresh-masking.ts), and record it.
   * ========================================================================= */

  /** Where Live's backups are read from, and whether a server said so. */
  private liveSource(): { dirs: string[]; configured: boolean } {
    const v = String(process.env.LIVE_BACKUP_DIR || '').trim();
    if (v) return { dirs: v.split(/[;,]/).map((x) => x.trim()).filter(Boolean), configured: true };
    return { dirs: [backupDir(installRoot())], configured: false };
  }

  /** Live's backup files, newest first. Each has an id that names its folder and file, nothing more. */
  private liveFiles(): Array<{ id: string; name: string; path: string; sizeBytes: number; modifiedAt: string; folder: string }> {
    const src = this.liveSource();
    const out: Array<{ id: string; name: string; path: string; sizeBytes: number; modifiedAt: string; folder: string }> = [];
    src.dirs.forEach((dir, i) => {
      const walk = (d: string, rel: string, depth: number) => {
        let names: string[] = [];
        try { names = readdirSync(d); } catch { return; }
        for (const n of names) {
          const full = join(d, n);
          let st; try { st = statSync(full); } catch { continue; }
          if (st.isDirectory()) { if (depth < 1) walk(full, rel ? `${rel}/${n}` : n, depth + 1); continue; }
          if (!/\.(dump|backup)$/i.test(n) || st.size <= 0) continue;
          const env = this.fileEnvironment(n);
          // Only what Live wrote: a file that names another environment never, and in a
          // shared folder only a file that names production.
          if (env && env !== 'production') continue;
          if (!src.configured && env !== 'production') continue;
          if (/-before-restore\.dump$/i.test(n)) continue;
          out.push({ id: `${i}:${rel ? `${rel}/` : ''}${n}`, name: n, path: full, sizeBytes: st.size, modifiedAt: st.mtime.toISOString(), folder: rel || '.' });
        }
      };
      walk(dir, '', 0);
    });
    return out.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  }

  private pickLive(id: string) {
    const f = this.liveFiles().find((x) => x.id === String(id || ''));
    if (!f) throw new BadRequestException('That backup is not in Live\'s backups folder.');
    return f;
  }

  /** The newest database change a database, or a backup of one, carries ("0518_..."). */
  private static newestChange(lines: string): string | null {
    let best: string | null = null;
    for (const m of lines.matchAll(/migrate:(\d{4}[a-z]?_[^\s\t]+?\.sql)/g)) if (!best || m[1] > best) best = m[1];
    return best;
  }
  private async databaseNewestChange(council: string): Promise<string | null> {
    const rows = await this.tenant.query<any>(council, `SELECT filename FROM public.schema_migrations WHERE filename LIKE 'migrate:%'`).catch(() => [] as any[]);
    return BackupNowService.newestChange(rows.map((r: any) => r.filename).join('\n'));
  }
  private backupNewestChange(path: string): string | null {
    try {
      const out = execFileSync(findPgDump('pg_restore') || 'pg_restore', ['--data-only', '--table=schema_migrations', '-f', '-', path], { timeout: 120000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }).toString();
      return BackupNowService.newestChange(out);
    } catch { return null; }
  }

  /** The database this server would refresh, named for the screen without its password. */
  private targetLabel(council: string): string {
    let url: string | null = null;
    try { url = this.tenant.connectionStringFor(council); } catch { url = process.env.DATABASE_URL || null; }
    if (!url) return 'no database configured';
    try { const u = new URL(url); return `${decodeURIComponent(u.pathname.replace(/^\//, '')) || '(default)'} on ${u.hostname}${u.port ? `:${u.port}` : ''}`; } catch { return 'this server\'s database'; }
  }

  async refreshStatus(council: string) {
    const env = environment();
    const src = this.liveSource();
    const stamp = (await this.tenant.query<any>(council, `SELECT environment FROM platform.environment_stamp WHERE superseded_at IS NULL LIMIT 1`).catch(() => [] as any[]))[0]?.environment || null;
    const history = await this.tenant.query<any>(council,
      `SELECT started_at AS "startedAt", finished_at AS "finishedAt", backup_file AS "file", contact_handling AS "contacts", outcome, detail
         FROM platform.environment_refresh ORDER BY started_at DESC LIMIT 10`).catch(() => [] as any[]);
    return {
      environment: { name: env.name, label: env.label, isProduction: env.isProduction },
      allowed: !env.isProduction && String(stamp || '').toLowerCase() !== 'production',
      refusal: env.isProduction
        ? 'This is the Live system. Test is refreshed from the Test system\'s own Administration menu, from a backup of Live. Take a backup here for Test to use.'
        : String(stamp || '').toLowerCase() === 'production'
          ? 'The database this server uses is stamped as PRODUCTION, so it may be Live\'s own database. Nothing will be restored over it from here.'
          : null,
      target: this.targetLabel(council),
      databaseStamp: stamp,
      databaseNewestChange: await this.databaseNewestChange(council),
      liveFolder: src.dirs.join(', '),
      liveFolderConfigured: src.configured,
      liveFolderNote: src.configured
        ? 'Live\'s backups, read-only. A new backup appears here when Live takes one (each night, or Back up now on Live).'
        : 'No folder of Live\'s backups is set for this server (LIVE_BACKUP_DIR), so only backups Live wrote into this server\'s own backups folder are offered. On a server, deploy build 66 or later to Test and the folder is set for you.',
      confirmPhrase: `REFRESH ${env.label.toUpperCase()}`,
      files: env.isProduction ? [] : this.liveFiles().slice(0, 50).map((f) => ({ ...f, path: undefined })),
      running: this.restoring ? { startedAt: this.restoring.startedAt, log: this.restoring.log.slice(-20) } : null,
      last: this.lastRestore ? { ...this.lastRestore, log: this.lastRestore.log.slice(-60) } : null,
      history,
    };
  }

  /** Does this Live backup open, and is it on the same database version as this system? */
  async checkLive(council: string, id: string) {
    if (environment().isProduction) throw new ForbiddenException('This is the Live system. Refresh Test from the Test system.');
    const f = this.pickLive(id);
    let out = '';
    try { out = execFileSync(findPgDump('pg_restore') || 'pg_restore', ['--list', f.path], { timeout: 60000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }).toString(); }
    catch (e: any) { return { ok: false, id: f.id, file: f.name, problem: `The backup could not be opened: ${String(e?.stderr || e?.message || e).slice(0, 400)}.` }; }
    const lines = out.split(/\r?\n/).filter((l) => l && !l.startsWith(';'));
    const tables = lines.filter((l) => / TABLE DATA /.test(l)).length;
    const backupChange = this.backupNewestChange(f.path);
    const here = await this.databaseNewestChange(council);
    const behind = !!(backupChange && here && backupChange < here);
    return {
      ok: tables > 0, id: f.id, file: f.name, tables,
      database: (/Dbname: (.+)/.exec(out) || [])[1] || null,
      createdAt: (/Archive created at (.+)/.exec(out) || [])[1] || null,
      backupNewestChange: backupChange, databaseNewestChange: here, behind,
      behindNote: behind
        ? `Live's backup is on an older version of the database (its newest change is ${backupChange}; this system has ${here}). After the refresh this system needs this build's database changes again: run the Test deploy again with -All (for NIRC, deploy-nirc-test.bat -All). Or deploy this build to Live first and take a new backup there.`
        : null,
      problem: tables > 0 ? null : 'The backup opened but holds no table data, so there is nothing to restore from it.',
    };
  }

  /** Refresh this Test (or Training) database from a backup of Live. Returns at once. */
  async startRefresh(council: string, user: string | null, dto: any) {
    if (this.restoring || this.current) throw new ConflictException('A backup, restore or refresh is already running. Wait for it to finish.');
    const env = environment();
    if (env.isProduction) throw new ForbiddenException('This is the Live system. Test is refreshed from the Test system, never the other way.');
    const st = await this.refreshStatus(council);
    if (!st.allowed) throw new ForbiddenException(st.refusal || 'This database cannot be refreshed from here.');
    const phrase = st.confirmPhrase;
    if (String(dto?.confirm || '').trim().toLowerCase() !== phrase.toLowerCase()) throw new BadRequestException(`Type ${phrase} to confirm.`);
    const contacts = String(dto?.contacts || '').toLowerCase();
    if (contacts !== 'keep' && contacts !== 'scramble') throw new BadRequestException('Choose whether to keep or scramble residents\' contact details.');
    const point = ['year_end', 'rate_strike', 'revaluation', 'as_needed'].includes(String(dto?.point)) ? String(dto.point) : 'as_needed';
    const reason = String(dto?.reason || '').trim();
    if (reason.length < 5) throw new BadRequestException('Say why Test is being refreshed. It is recorded with your name.');
    const check = await this.checkLive(council, dto?.id);
    if (!check.ok) throw new BadRequestException(check.problem || 'The backup could not be opened.');
    if (check.behind && !dto?.acceptBehind) throw new BadRequestException(check.behindNote || 'Live\'s backup is on an older version of the database.');
    const f = this.pickLive(dto?.id);
    let url: string | null = null;
    try { url = this.tenant.connectionStringFor(council); } catch { url = process.env.DATABASE_URL || null; }
    if (!url) throw new BadRequestException('This server has no database connection configured for this council, so there is nothing to refresh.');
    const userName = user ? (await this.tenant.query<any>(council, `SELECT display_name FROM platform.app_user WHERE id::text=$1`, [user]).catch(() => [] as any[]))[0]?.display_name || null : null;
    if (this.restoring || this.current) throw new ConflictException('A backup, restore or refresh is already running. Wait for it to finish.');

    const run: Run & { file?: string } = { startedAt: new Date().toISOString(), finishedAt: null, ok: null, log: [], how: 'refresh', file: f.name };
    this.restoring = run;
    const push = (chunk: any) => { for (const l of String(chunk).split(/\r?\n/)) if (l.trim()) { run.log.push(l.slice(0, 300)); if (run.log.length > 400) run.log.shift(); } };
    const dir = backupDir(installRoot());
    try { mkdirSync(dir, { recursive: true }); } catch { /* the safety backup reports it */ }
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const safety = join(dir, `lgerp-${env.name}-${stamp}-before-restore.dump`);
    const envName = env.name.toLowerCase().replace(/[^a-z0-9 _-]/g, '').slice(0, 32) || 'test';
    const handling = contacts === 'scramble' ? 'scrambled' : 'kept';
    const note = `Refreshed from Live backup ${f.name}, contact details ${handling}, by ${userName || user || 'unknown'}: ${reason}`.slice(0, 500);
    let stamped = false;
    const record = async (ok: boolean, msg: string) => {
      run.ok = ok; run.finishedAt = new Date().toISOString(); push(msg);
      // Written AFTER the restore, so the record survives the restore that would otherwise wind it back.
      await this.tenant.query(council,
        `INSERT INTO platform.backup_restore_run (started_at, finished_at, status, file_name, safety_backup_file, environment, host, requested_by, requested_by_name, reason, note)
         VALUES ($1, now(), $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [run.startedAt, ok ? 'success' : 'failed', `Live: ${f.name}`, existsSync(safety) ? safety : null, env.name, hostname(), user, userName, `Refresh ${env.label} from Live: ${reason}`.slice(0, 500), msg.slice(0, 500)]).catch(() => undefined);
      if (stamped) {
        await this.tenant.query(council,
          `INSERT INTO platform.environment_refresh (started_at, finished_at, source_label, backup_file, contact_handling, refresh_point, outcome, detail)
           VALUES ($1, now(), 'Live', $2, $3, $4, $5, $6)`,
          [run.startedAt, f.name, handling, point, ok ? 'ok' : 'failed', msg.slice(0, 500)]).catch((e) => push(`Could not record the refresh: ${e?.message || e}`));
      }
      this.lastRestore = run; this.restoring = null;
    };
    const after = async (): Promise<string | null> => {
      const pool = this.tenant.getPool(council);
      const c = await pool.connect();
      try {
        await c.query(`SET statement_timeout = 0`);
        // 1. Re-stamp first: until this runs the copy carries Live's stamp.
        push(`Marking the copy as the ${env.label} environment.`);
        await c.query('BEGIN');
        await c.query(`UPDATE platform.environment_stamp SET superseded_at = now() WHERE superseded_at IS NULL`);
        await c.query(`INSERT INTO platform.environment_stamp (environment, stamped_by, note) VALUES ($1, $2, $3)`, [envName, 'refresh-from-live', note]);
        await c.query('COMMIT');
        stamped = true;
        // 2. Contact details, as chosen.
        if (contacts === 'scramble') {
          push('Scrambling contact details, names, postal addresses and identity numbers.');
          try { await c.query(CONTACT_SCRAMBLE_SQL); } catch (e: any) { await c.query('ROLLBACK').catch(() => undefined); return `The copy is restored and marked ${env.label}, but SCRAMBLING CONTACT DETAILS FAILED (${e?.message || e}), so it still holds real contact details. Nothing can be sent from it, but do not show it to anybody outside the council until this is sorted out.`; }
          try { await c.query(IDENTITY_MASK_SQL); } catch (e: any) { await c.query('ROLLBACK').catch(() => undefined); return `The copy is restored and contact details scrambled, but NAME AND ADDRESS MASKING FAILED (${e?.message || e}), so it still holds real names. Do not show it to anybody outside the council until this is sorted out.`; }
        } else {
          push('Contact details kept, unchanged. Nothing can be sent from this environment.');
        }
        return null;
      } catch (e: any) {
        await c.query('ROLLBACK').catch(() => undefined);
        return `The copy is restored but could not be marked as ${env.label} (${e?.message || e}). DO NOT USE IT until it is: it still carries Live's own stamp.`;
      } finally {
        await c.query('RESET statement_timeout').catch(() => undefined);
        c.release();
      }
    };
    push(`Refreshing ${st.target} from Live's backup ${f.name}. Taking a safety backup of the ${env.label} database first: ${safety}.`);
    this.restoreInto(url, f, safety, push, record,
      `${env.label} now holds a copy of Live from ${f.name} (contact details ${handling}). Everyone signs in again with their Live password.${check.behind ? ' Run the Test deploy again with -All now, to bring the database up to this build.' : ''}`,
      after);
    this.log.warn(`Refresh of ${env.label} from Live backup ${f.name} started by ${userName || user || 'unknown'}: ${reason}`);
    return { started: true, file: f.name, safetyBackup: safety, contacts: handling };
  }

  /* Build 66: the restore itself, shared by Restore and Refresh Test from Live. A
     safety backup of this database first; then the restore, object by object; if it
     stops, the safety backup is put straight back. `after` runs once it is in. */
  private restoreInto(url: string, f: { name: string; path: string }, safety: string, push: (chunk: any) => void,
    record: (ok: boolean, note: string) => Promise<void>, okNote: string, after?: () => Promise<string | null>) {
    const dump = spawn(findPgDump() || 'pg_dump', ['-Fc', '--no-owner', '-f', safety, url], { windowsHide: true });
    dump.stderr.on('data', push);
    dump.on('error', (e) => { void record(false, `The safety backup could not be started (${e.message}), so nothing was restored.`); });
    dump.on('close', (code) => {
      let size = 0; try { size = statSync(safety).size; } catch { /* none */ }
      if (code !== 0 || !size) { void record(false, `The safety backup FAILED (pg_dump exit code ${code}), so nothing was restored. The database is as it was.`); return; }
      push(`Safety backup taken (${Math.round(size / 1024)} KB). Restoring ${f.name} in one transaction.`);
      /* Not one transaction: a whole database in one transaction needs more locks than
         PostgreSQL allows by default (max_locks_per_transaction), and fails with "out of
         shared memory" on any real council's database. So the restore runs object by
         object, stops at the first real error, and if it does stop, the safety backup
         is put straight back the same way, so the database is never left half restored. */
      const restoreArgs = (file: string) => ['--clean', '--if-exists', '--no-owner', '--no-privileges', '--exit-on-error', '-d', url as string, file];
      const p = spawn(findPgDump('pg_restore') || 'pg_restore', restoreArgs(f.path), { windowsHide: true });
      p.stderr.on('data', push);
      p.on('error', (e) => { void record(false, `pg_restore could not be started (${e.message}). Nothing was restored; the database is as it was.`); });
      p.on('close', (rc) => {
        if (rc === 0) {
          if (!after) { void record(true, okNote); return; }
          /* Build 66: what a refresh does to the copy once it is in (re-stamp, mask,
             record). A step that fails says so; the restored data stays. */
          after().then((problem) => record(!problem, problem || okNote), (e) => record(false, `The copy is restored but the steps after it failed: ${e?.message || e}`));
          return;
        }
        push(`The restore stopped (pg_restore exit code ${rc}). Putting the safety backup back, so the database is as it was before.`);
        const back = spawn(findPgDump('pg_restore') || 'pg_restore', restoreArgs(safety), { windowsHide: true });
        back.stderr.on('data', push);
        back.on('error', (e) => { void record(false, `The restore FAILED and the safety backup could not be put back automatically (${e.message}). Restore ${safety} with Restore.bat or from this screen now.`); });
        back.on('close', (rc2) => {
          if (rc2 === 0) void record(false, `The restore FAILED part way (exit code ${rc}); the safety backup was put back, so the database is as it was before. Read the lines above.`);
          else void record(false, `The restore FAILED and putting the safety backup back also failed (exit code ${rc2}). Restore ${safety} with Restore.bat now.`);
        });
      });
    });
  }

  /** Start a backup of this server's database. Returns at once; status() says how it went. */
  start(council: string) {
    if (this.current || this.restoring) throw new ConflictException('A backup or a restore is already running. Wait for it to finish.');
    const root = installRoot();
    const run: Run = { startedAt: new Date().toISOString(), finishedAt: null, ok: null, log: [], how: '' };
    this.current = run;
    const push = (chunk: any) => { for (const l of String(chunk).split(/\r?\n/)) if (l.trim()) { run.log.push(l.slice(0, 300)); if (run.log.length > 400) run.log.shift(); } };
    const finish = async (ok: boolean, note: string, file?: string, size?: number) => {
      run.ok = ok; run.finishedAt = new Date().toISOString(); push(note);
      if (run.how === 'pg_dump') {
        await this.tenant.query(council,
          `INSERT INTO platform.backup_run (finished_at, status, file_name, size_bytes, host, note) VALUES (now(), $1, $2, $3, $4, $5)`,
          [ok ? 'success' : 'failed', file || null, size || null, hostname(), `Backed up from Administration, Backups. ${note}`.slice(0, 500)]).catch((e) => push(`Could not record the backup: ${e?.message || e}`));
      }
      this.last = run; this.current = null;
    };
    const script = join(root, 'backup-windows.ps1');
    if (process.platform === 'win32' && existsSync(script)) {
      run.how = 'script';
      push(`Running Backup.bat's script for ${this.configFile()}.`);
      const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-ConfigFile', this.configFile()], { cwd: root, windowsHide: true });
      p.stdout.on('data', push); p.stderr.on('data', push);
      p.on('error', (e) => finish(false, `The backup could not be started: ${e.message}`));
      p.on('close', (code) => finish(code === 0, code === 0 ? 'The backup finished and was recorded.' : `The backup FAILED (exit code ${code}). Read the lines above.`));
      return { started: true, how: 'script' };
    }
    run.how = 'pg_dump';
    /* Build 40 (Changes for Claude version 10): "This server has no DATABASE_URL". A server
       can be told its database three ways, and the container on a council's server uses
       TENANT_REGISTRY, not DATABASE_URL. The backup now uses the very connection this
       server uses for the council, however it was set. */
    let url: string | null = null;
    try { url = this.tenant.connectionStringFor(council); } catch { url = process.env.DATABASE_URL || null; }
    if (!url) { this.current = null; throw new BadRequestException('This server has no database connection configured for this council, so there is nothing to back up from here.'); }
    const dir = backupDir(root);
    try { mkdirSync(dir, { recursive: true }); } catch (e: any) { this.current = null; throw new BadRequestException(`The backup folder ${dir} cannot be created: ${e?.message || e}`); }
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const file = join(dir, `lgerp-${environment().name}-${stamp}.dump`);
    push(`Dumping ${environment().isProduction ? 'the production database' : `the ${environment().label} database`} to ${file}.`);
    const p = spawn(findPgDump() || 'pg_dump', ['-Fc', '--no-owner', '-f', file, url], { windowsHide: true });
    p.stderr.on('data', push);
    p.on('error', (e) => finish(false, `pg_dump could not be started (${e.message}). It is PostgreSQL's backup program: install the PostgreSQL client tools on this server (the API image from build 40 includes them), or set PG_DUMP_PATH in the environment file to where pg_dump is.`));
    p.on('close', (code) => {
      if (run.log.some((l) => /server version mismatch/i.test(l))) push(`The database server is newer than this server's pg_dump${pgDumpVersion() ? ` (${pgDumpVersion()})` : ''}. Rebuild the API image with build 46 or later, which carries the PostgreSQL 18 client, or set PG_DUMP_PATH to a newer pg_dump.`);
      let size = 0; try { size = statSync(file).size; } catch { /* no file */ }
      finish(code === 0 && size > 0, code === 0 && size > 0 ? `The backup finished: ${Math.round(size / 1024)} KB.` : `The backup FAILED (pg_dump exit code ${code}).`, file, size);
    });
    return { started: true, how: 'pg_dump' };
  }
}

/** Administration, Backups. admin.health, as the rest of System Health. */
@Controller('api/ops/backups')
export class BackupNowController {
  constructor(private readonly svc: BackupNowService) {}
  @Get() @RequirePermission('admin.health') status(@Council() c: string) { return this.svc.status(c); }
  @Post('run') @RequirePermission('admin.health') run(@Council() c: string) { return this.svc.start(c); }
  /* Build 58 (Changes v18): Administration, Restore. */
  @Get('restore') @RequirePermission('admin.config') restoreStatus(@Council() c: string) { return this.svc.restoreStatus(c); }
  @Post('restore/check') @RequirePermission('admin.config') check(@Body() b: any) { return this.svc.checkFile(b?.file); }
  @Post('restore') @RequirePermission('admin.config') restore(@Council() c: string, @CurrentUser() user: any, @Body() b: any) { return this.svc.startRestore(c, user?.id || user?.sub || null, null, b || {}); }
  /* Build 66: Refresh Test from Live. */
  @Get('refresh') @RequirePermission('admin.config') refreshStatus(@Council() c: string) { return this.svc.refreshStatus(c); }
  @Post('refresh/check') @RequirePermission('admin.config') refreshCheck(@Council() c: string, @Body() b: any) { return this.svc.checkLive(c, b?.id); }
  @Post('refresh') @RequirePermission('admin.config') refresh(@Council() c: string, @CurrentUser() user: any, @Body() b: any) { return this.svc.startRefresh(c, user?.id || user?.sub || null, b || {}); }
  @Delete(':id') @RequirePermission('admin.config') remove(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.remove(c, u, id, b || {}); }
}
