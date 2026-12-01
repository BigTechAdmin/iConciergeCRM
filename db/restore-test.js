/* =============================================================================
 * restore-test.js: prove the newest backup can be restored, and record it
 * (migration 0334; WP18.04, WP18.11, WF-H3, BR-E02).
 *
 *   node db/restore-test.js [--file <dump>] [--dir <backups folder>] [--keep]
 *
 * Reads DATABASE_URL (the live database). Windows: Restore-Test.bat, which
 * loads local-config.ps1 first.
 *
 *  1. Finds the newest production backup in the backups folder (or --file).
 *  2. Restores it with pg_restore into a scratch database on the same server,
 *     timing the restore.
 *  3. Compares the scratch copy with the live database: the tables, the
 *     council, the migrations applied, and the rows in the registers a council
 *     would notice first.
 *  4. Drops the scratch database (unless --keep).
 *  5. Records the result in platform.restore_test in the LIVE database, with
 *     the backup's age against the 24 hour RPO and the restore time against
 *     the 8 hour RTO, so System Health can show the last test and when the
 *     next is due.
 *
 * The live database is only ever read, and written to once, at the end. The
 * scratch database has a name that cannot be the live one.
 * ========================================================================== */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const quietPool = require('./quietpool');
const backupCrypt = require('./backup-crypt');

const RPO_HOURS = Number(process.env.LGERP_RPO_HOURS || 24);
const RTO_HOURS = Number(process.env.LGERP_RTO_HOURS || 8);
const KEY_TABLES = ['property.property', 'property.customer', 'property.rate_assessment', 'property.assessment_transaction',
  'property.gl_journal', 'property.gl_entry', 'property.service_request', 'property.employee', 'platform.app_user'];

function arg(name) { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : null; }
const flag = (name) => process.argv.includes(name);

function findTool(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8' });
  if (which.status === 0 && which.stdout.trim()) return which.stdout.trim().split(/\r?\n/)[0];
  if (process.platform === 'win32') {
    const base = 'C:\\Program Files\\PostgreSQL';
    try {
      for (const v of fs.readdirSync(base).sort().reverse()) {
        const p = path.join(base, v, 'bin', exe);
        if (fs.existsSync(p)) return p;
      }
    } catch { /* not installed there */ }
  }
  return null;
}

/* The newest PRODUCTION backup: lgerp_yyyy-MM-dd_HHmmss.dump. A test
   environment's backup (lgerp_<env>_...) is never what a restore test means. */
function newestBackup(dir) {
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((f) => /^lgerp_\d{4}-\d{2}-\d{2}_\d{6}\.dump$/.test(f))
    .map((f) => ({ f, at: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.at - a.at);
  return files.length ? path.join(dir, files[0].f) : null;
}
function takenAt(file) {
  const m = path.basename(file).match(/(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})/);
  if (m) return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`);
  return new Date(fs.statSync(file).mtimeMs);
}

async function counts(pool) {
  const tables = Number((await pool.query(
    `SELECT count(*)::int AS n FROM pg_tables WHERE schemaname IN ('property','platform','audit','meta')`)).rows[0].n);
  const migrations = Number((await pool.query(`SELECT count(*)::int AS n FROM public.schema_migrations`).catch(() => ({ rows: [{ n: 0 }] }))).rows[0].n);
  const council = (await pool.query(`SELECT code, name FROM platform.council ORDER BY created_at LIMIT 1`).catch(() => ({ rows: [] }))).rows[0] || null;
  const rows = {};
  for (const t of KEY_TABLES) {
    rows[t] = (await pool.query(`SELECT count(*)::bigint AS n FROM ${t}`).then((r) => Number(r.rows[0].n)).catch(() => null));
  }
  return { tables, migrations, council, rows };
}

(async () => {
  const url = process.env.DATABASE_URL;
  if (!url) { console.error('DATABASE_URL is not set. On Windows, run Restore-Test.bat, which reads local-config.ps1.'); process.exit(2); }
  const root = path.join(__dirname, '..');
  const file = arg('--file') || newestBackup(arg('--dir') || process.env.BACKUP_DIR || path.join(root, 'backups'));
  if (!file || !fs.existsSync(file)) { console.error('No production backup was found to test. Run Backup.bat first, or pass --file <dump>.'); process.exit(2); }
  const pgRestore = findTool('pg_restore');
  if (!pgRestore) { console.error('pg_restore was not found. It comes with PostgreSQL; add its bin folder to PATH.'); process.exit(2); }

  const live = new URL(url);
  const scratchName = `lgerp_restore_check_${Date.now().toString(36)}`;
  if (scratchName === live.pathname.slice(1)) { console.error('Refusing: the scratch name is the live database name.'); process.exit(2); }
  const adminUrl = new URL(url); adminUrl.pathname = '/postgres';
  const scratchUrl = new URL(url); scratchUrl.pathname = '/' + scratchName;

  const at = takenAt(file);
  const ageHours = Math.max(0, (Date.now() - at.getTime()) / 3_600_000);
  console.log(`Restore test of ${path.basename(file)} (taken ${at.toISOString()}, ${ageHours.toFixed(1)} hours ago)`);

  const admin = quietPool({ connectionString: adminUrl.toString() });
  const livePool = quietPool({ connectionString: url });
  let outcome = 'fail'; let encrypted = false; let minutes = null; let restored = null; let expected = null; const checks = []; let note = '';
  try {
    await admin.query(`CREATE DATABASE ${scratchName}`);
    const t0 = Date.now();
    // An encrypted dump is opened first, with this machine's keyring, and the
    // time it takes counts toward the restore: it is part of getting back.
    let source = file; let plainTemp = null;
    encrypted = backupCrypt.isEncrypted(file);
    if (encrypted) {
      plainTemp = path.join(os.tmpdir(), `lgerp-restore-test-${Date.now().toString(36)}.dump`);
      await backupCrypt.decryptFile(file, plainTemp);
      source = plainTemp;
    }
    const r = spawnSync(pgRestore, ['--no-owner', '--no-privileges', '-d', scratchUrl.toString(), source], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (plainTemp) { try { fs.unlinkSync(plainTemp); } catch { /* gone */ } }
    minutes = (Date.now() - t0) / 60000;
    const scratch = quietPool({ connectionString: scratchUrl.toString() });
    try {
      const got = await counts(scratch);
      const want = await counts(livePool);
      restored = got.tables; expected = want.tables;
      const add = (name, ok, detail) => { checks.push({ name, ok, detail }); console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? `   ${detail}` : ''}`); };
      add('The backup file opened', true, encrypted ? 'encrypted (AES-256-GCM), opened with this machine\'s keyring' : 'not encrypted');
      add('pg_restore finished', r.status === 0 || got.tables > 0, r.status === 0 ? 'no errors' : `exit ${r.status}; ${String(r.stderr || '').split('\n').filter(Boolean).slice(-1)[0] || ''}`);
      add('The tables came back', got.tables >= Math.floor(want.tables * 0.95), `${got.tables} of ${want.tables} tables`);
      add('The council is in it', !!got.council && got.council.code === want.council?.code, got.council ? `${got.council.code} ${got.council.name}` : 'no council row');
      add('It is this system, at this version or one before', got.migrations > 0 && got.migrations <= want.migrations, `${got.migrations} migrations in the backup, ${want.migrations} live`);
      for (const t of KEY_TABLES) {
        const g = got.rows[t]; const w = want.rows[t];
        add(`${t} restored`, g != null && (w == null || w === 0 || g > 0), `${g ?? 'missing'} rows (live ${w ?? 'missing'})`);
      }
      const failed = checks.filter((c) => !c.ok).length;
      outcome = failed === 0 ? 'pass' : (got.tables > 0 ? 'partial' : 'fail');
    } finally { await scratch.end().catch(() => {}); }
  } catch (e) {
    note = e && e.message ? e.message : String(e);
    console.error(`The restore test could not complete: ${note}`);
  } finally {
    if (!flag('--keep')) await admin.query(`DROP DATABASE IF EXISTS ${scratchName} WITH (FORCE)`).catch(() => {});
    else console.log(`Kept the scratch database ${scratchName} for inspection. Drop it when finished.`);
  }
  const rpoMet = ageHours <= RPO_HOURS; const rtoMet = minutes != null && minutes / 60 <= RTO_HOURS;
  try {
    await livePool.query(
      `INSERT INTO platform.restore_test (method, backup_file, backup_taken_at, backup_age_hours, restore_minutes, tables_restored, tables_expected, checks, outcome, rpo_met, rto_met, host, notes)
       VALUES ('scripted',$1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12)`,
      [path.basename(file), at.toISOString(), ageHours.toFixed(2), minutes == null ? null : minutes.toFixed(2), restored, expected,
       JSON.stringify(checks), outcome, rpoMet, rtoMet, os.hostname(), note || null]);
  } catch (e) { console.error(`The result could not be recorded: ${e.message}`); }
  console.log(`\nOutcome: ${outcome.toUpperCase()}. Restore took ${minutes == null ? 'n/a' : minutes.toFixed(1) + ' minutes'} (RTO ${RTO_HOURS} hours: ${rtoMet ? 'met' : 'NOT met'}). `
    + `The backup was ${ageHours.toFixed(1)} hours old (RPO ${RPO_HOURS} hours: ${rpoMet ? 'met' : 'NOT met'}).`);
  await livePool.end().catch(() => {}); await admin.end().catch(() => {});
  process.exit(outcome === 'pass' ? 0 : 1);
})();
