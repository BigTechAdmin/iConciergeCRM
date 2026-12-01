/* =============================================================================
 * recoverytest.js: getting the council's data back (migration 0334; M03).
 *
 *   1. Encrypted backups: AES-256-GCM from the keyring, refused when altered
 *      or opened with the wrong keyring (WP18.03, BR-E01).
 *   2. The restore test: a real pg_dump, encrypted, restored by
 *      db/restore-test.js into a scratch database, compared and recorded
 *      against the 24 hour RPO and 8 hour RTO (WF-H3, BR-E02, WP18.04).
 *   3. Restore tests on System Health, and one done by hand (WP18.11).
 *   4. The exit export: every table as CSV, every attachment as its file,
 *      the schema, a checksum for every file, credentials left out
 *      (WP18.05, WP18.12, BR-E07).
 *   5. The sign-in log exported for a period (WF-H9).
 *
 * Routes this suite names:
 *   GET   /api/ops/restore-tests
 *   POST  /api/ops/restore-tests
 *   GET   /api/ops/exit-exports
 *   POST  /api/ops/exit-exports
 *   GET   /api/audit-trail/sign-ins.csv
 *   POST  /api/roles
 *   POST  /api/users
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, spawnSync, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const backupCrypt = require('./backup-crypt');

const TEST_DB = 'lgerp_recoverytest';
const PORT = 4183;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);
function findTool(name) {
  const w = spawnSync('which', [name], { encoding: 'utf8' });
  if (w.status === 0 && w.stdout.trim()) return w.stdout.trim();
  for (const v of ['17', '16', '15', '14']) { const p = `/usr/lib/postgresql/${v}/bin/${name}`; if (fs.existsSync(p)) return p; }
  return null;
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-recovery-'));
const keyring = path.join(work, 'secret-keyring.json');
const otherKeyring = path.join(work, 'other-keyring.json');
const exportDir = path.join(work, 'exports');
let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try {
    const left = await admin.query(`SELECT datname FROM pg_database WHERE datname LIKE 'lgerp_restore_check_%'`);
    for (const r of left.rows) await admin.query(`DROP DATABASE IF EXISTS ${r.datname} WITH (FORCE)`);
  } catch {}
  try { await admin.end(); } catch {}
  try { fs.rmSync(work, { recursive: true, force: true }); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  fs.writeFileSync(keyring, JSON.stringify({ keys: [{ key: crypto.randomBytes(32).toString('base64'), createdAt: new Date().toISOString() }] }));
  fs.writeFileSync(otherKeyring, JSON.stringify({ keys: [{ key: crypto.randomBytes(32).toString('base64'), createdAt: new Date().toISOString() }] }));
  const env = { ...process.env, DATABASE_URL: testUrl.toString(), LGERP_SECRET_KEY_FILE: keyring };
  delete env.LGERP_SECRET_KEY;
  console.log('LGERP recovery self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', EXIT_EXPORT_DIR: exportDir },
      stdio: process.env.RC_API_LOG ? ['ignore', fs.openSync(process.env.RC_API_LOG, 'w'), fs.openSync(process.env.RC_API_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const val = async (q, p = []) => { const r = await one(q, p); return r ? Object.values(r)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const plainRole = (await api('POST', '/api/roles', { name: 'RC plain officer', permissions: ['people.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'rc_plain', password: 'copper-kettle-marigold-4', displayName: 'RC Plain', roleId: plainRole, mustChangePassword: false }, gloria);
    const plain = (await api('POST', '/api/auth/login', { username: 'rc_plain', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('An officer without System Health signs in', !!plain);

    // ---------------------------------------------------------------------
    section('1. Encrypted backups (WP18.03, BR-E01)');
    const st = spawnSync('node', [path.join(__dirname, 'backup-crypt.js'), 'self-test'], { encoding: 'utf8' });
    ok('The encryption self-test round-trips and refuses an altered file', st.status === 0 && /self-test ok/.test(st.stdout), (st.stdout + st.stderr).trim());
    const pgDump = findTool('pg_dump');
    ok('pg_dump is available to make a real backup', !!pgDump);
    const backups = path.join(work, 'backups'); fs.mkdirSync(backups);
    const d = new Date(Date.now() - 2 * 3600_000);
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    const dump = path.join(backups, `lgerp_${stamp}.dump`);
    const dr = spawnSync(pgDump, ['--dbname=' + testUrl.toString(), '--format=custom', '--no-owner', '--no-privileges', '--file=' + dump], { encoding: 'utf8' });
    ok('A backup is taken the way Backup.bat takes it', dr.status === 0 && fs.statSync(dump).size > 10000, dr.stderr.slice(0, 200));
    const plainHash = crypto.createHash('sha256').update(fs.readFileSync(dump)).digest('hex');
    ok('An ordinary dump is reported as not encrypted', !backupCrypt.isEncrypted(dump));
    const enc = spawnSync('node', [path.join(__dirname, 'backup-crypt.js'), 'encrypt', dump], { encoding: 'utf8', env });
    ok('It is encrypted in place, keeping its name', enc.status === 0 && fs.existsSync(dump) && backupCrypt.isEncrypted(dump), (enc.stdout + enc.stderr).trim());
    const raw = fs.readFileSync(dump);
    ok('…and the council\'s data cannot be read from the file', !raw.includes(Buffer.from('PGDMP')) && !raw.includes(Buffer.from('gloria')));
    ok('…and nothing else is left beside it', fs.readdirSync(backups).length === 1, fs.readdirSync(backups).join(', '));
    const back = path.join(work, 'back.dump');
    let r0 = spawnSync('node', [path.join(__dirname, 'backup-crypt.js'), 'decrypt', dump, back], { encoding: 'utf8', env });
    ok('With the keyring it opens to exactly the bytes that were dumped', r0.status === 0 && crypto.createHash('sha256').update(fs.readFileSync(back)).digest('hex') === plainHash, (r0.stdout + r0.stderr).trim());
    fs.unlinkSync(back);
    r0 = spawnSync('node', [path.join(__dirname, 'backup-crypt.js'), 'decrypt', dump, back], { encoding: 'utf8', env: { ...env, LGERP_SECRET_KEY_FILE: otherKeyring } });
    ok('With another machine\'s keyring it is refused, naming the key it needs', r0.status !== 0 && /not in the keyring/.test(r0.stderr) && !fs.existsSync(back), r0.stderr.trim());

    // ---------------------------------------------------------------------
    section('2. The restore test (WF-H3, BR-E02, WP18.04)');
    const rt = spawnSync('node', [path.join(__dirname, 'restore-test.js'), '--dir', backups], { encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024 });
    ok('Restore-Test restores the newest backup into a scratch database and passes', rt.status === 0 && /Outcome: PASS/.test(rt.stdout), (rt.stdout + rt.stderr).split('\n').filter((l) => /FAIL|Outcome|could not/i.test(l)).join(' | '));
    const row = await one(`SELECT * FROM platform.restore_test ORDER BY id DESC LIMIT 1`);
    ok('The result is recorded: scripted, the file, passed', row && row.method === 'scripted' && row.backup_file === path.basename(dump) && row.outcome === 'pass');
    ok('…with the age of the backup measured against the 24 hour RPO', row && Number(row.backup_age_hours) >= 1.5 && Number(row.backup_age_hours) < 3 && row.rpo_met === true, `${row?.backup_age_hours} h`);
    ok('…and the restore time against the 8 hour RTO', row && row.restore_minutes != null && row.rto_met === true, `${row?.restore_minutes} min`);
    ok('…and every table came back', row && row.tables_restored === row.tables_expected && row.tables_restored > 100, `${row?.tables_restored} of ${row?.tables_expected}`);
    ok('…and it says the backup was encrypted and opened with the keyring', (row?.checks || []).some((c) => /encrypted/.test(c.detail || '')));
    ok('The scratch database was dropped afterwards',
      Number((await admin.query(`SELECT count(*)::int AS n FROM pg_database WHERE datname LIKE 'lgerp_restore_check_%'`)).rows[0].n) === 0);
    const rtBad = spawnSync('node', [path.join(__dirname, 'restore-test.js'), '--dir', backups], { encoding: 'utf8', env: { ...env, LGERP_SECRET_KEY_FILE: otherKeyring } });
    const badRow = await one(`SELECT * FROM platform.restore_test ORDER BY id DESC LIMIT 1`);
    ok('A backup that cannot be opened is recorded as a failed test, not skipped', rtBad.status !== 0 && badRow?.outcome === 'fail' && /keyring/.test(badRow?.notes || ''), badRow?.notes);
    await tdb.query(`DELETE FROM platform.restore_test WHERE id=$1`, [badRow.id]);

    // ---------------------------------------------------------------------
    section('3. Restore tests on System Health (WP18.11)');
    let r = await api('GET', '/api/ops/restore-tests', null, gloria);
    ok('System Health lists the test and says one is not yet due', r.status === 200 && r.body?.tests?.length >= 1 && r.body.due === false && r.body.daysSinceLastPass === 0, msgOf(r));
    ok('…and states the objectives: RPO 24 hours, RTO 8 hours, every 92 days', r.body?.rpoHours === 24 && r.body?.rtoHours === 8 && r.body?.everyDays === 92);
    r = await api('GET', '/api/ops/restore-tests', null, plain);
    ok('An officer without System Health cannot read them', r.status === 403);
    r = await api('POST', '/api/ops/restore-tests', { outcome: 'pass' }, gloria);
    ok('A test done by hand must say what was done', r.status === 400 && /Describe/.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/ops/restore-tests', { outcome: 'maybe', notes: 'x' }, gloria);
    ok('…and whether it passed', r.status === 400, msgOf(r));
    r = await api('POST', '/api/ops/restore-tests', { outcome: 'pass', testedAt: '2026-06-30', backupAgeHours: 30, restoreMinutes: 95, host: 'DR-SRV-02',
      notes: 'Annual DR exercise: restored the 29 June backup on the standby server, signed in, ran a rates enquiry and a receipt.' }, gloria);
    ok('The yearly DR exercise is recorded by hand', r.status < 300 && !!r.body?.id, msgOf(r));
    const man = await one(`SELECT * FROM platform.restore_test WHERE id=$1`, [r.body?.id]);
    ok('…by whom, as manual, with the RPO missed and the RTO met', man?.method === 'manual' && !!man.recorded_by && man.rpo_met === false && man.rto_met === true);
    ok('…and it is in the audit trail', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='restore_test'`)) >= 1);
    await tdb.query(`UPDATE platform.restore_test SET tested_at = now() - interval '200 days' WHERE method='scripted'`);
    r = await api('GET', '/api/ops/restore-tests', null, gloria);
    ok('When the last passing test is over a quarter old, a test is due', r.body?.due === true, JSON.stringify({ due: r.body?.due, days: r.body?.daysSinceLastPass }));

    // ---------------------------------------------------------------------
    section('4. The exit export (WP18.05, WP18.12, BR-E07)');
    const content = Buffer.from('%PDF-1.4 recovery test attachment ' + crypto.randomBytes(16).toString('hex'));
    const attId = await val(`INSERT INTO property.attachment (entity_code, record_id, file_name, mime_type, byte_size, storage, content)
      VALUES ('property', gen_random_uuid(), 'Pool certificate.pdf', 'application/pdf', $1, 'database', $2) RETURNING id::text`, [content.length, content]).catch(async (e) => {
        ok('An attachment was added to export', false, e.message); return null; });
    r = await api('POST', '/api/ops/exit-exports', {}, plain);
    ok('An officer without system configuration cannot start one', r.status === 403);
    r = await api('POST', '/api/ops/exit-exports', {}, gloria);
    ok('The administrator starts an exit export', r.status < 300 && !!r.body?.id && !!r.body?.folder, msgOf(r));
    const exportId = r.body?.id;
    const r2 = await api('POST', '/api/ops/exit-exports', {}, gloria);
    ok('…and a second cannot start while it runs', r2.status === 400 || (await val(`SELECT status FROM platform.exit_export WHERE id=$1`, [exportId])) !== 'running', msgOf(r2));
    let status = 'running';
    for (let i = 0; i < 240 && status === 'running'; i++) { await sleep(1000); status = await val(`SELECT status FROM platform.exit_export WHERE id=$1`, [exportId]); }
    const ex = await one(`SELECT * FROM platform.exit_export WHERE id=$1`, [exportId]);
    ok('It finishes without problems', status === 'finished', `${status} ${JSON.stringify(ex?.problems || []).slice(0, 300)}`);
    const folder = ex?.folder || '';
    ok('It wrote into the folder the server was given', folder.startsWith(exportDir) && fs.existsSync(folder), folder);
    /* EVERY schema, not a list of them. The export read a fixed list of four
       until 2 November and so did this check, which is how 41 tables in five
       other schemas went missing from every export without a failure. */
    const tableCount = Number(await val(`SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p') AND n.nspname !~ '^(pg_.*|information_schema)$'`));
    const csvs = fs.existsSync(path.join(folder, 'tables')) ? fs.readdirSync(path.join(folder, 'tables')) : [];
    ok('Every table is a CSV file', csvs.length === tableCount && ex.tables === tableCount, `${csvs.length} files, ${tableCount} tables`);
    const custCsv = fs.readFileSync(path.join(folder, 'tables', 'property.customer.csv'), 'utf8');
    const custRows = Number(await val(`SELECT count(*) FROM property.customer`));
    const lines = custCsv.split('\r\n').filter(Boolean);
    ok('The customer register has a header and a line for every customer', /^id,customer_number,full_name/.test(lines[0]) && custCsv.split('\r\n').length - 2 >= custRows, `${custRows} customers`);
    const userHead = fs.readFileSync(path.join(folder, 'tables', 'platform.app_user.csv'), 'utf8').split('\r\n')[0];
    ok('Credentials are left out: no password hash or second factor seed', /username/.test(userHead) && !/password_hash|mfa_secret/.test(userHead), userHead.slice(0, 200));
    const schema = JSON.parse(fs.readFileSync(path.join(folder, 'schema.json'), 'utf8'));
    ok('…and schema.json names what was left out', (schema['platform.app_user']?.credentialColumnsLeftOut || []).includes('password_hash'));
    for (const t of ['disposal.item', 'process.process', 'imports.import_batch', 'reporting.catalogue', 'records.file_parent']) {
      ok(`${t} is in the export, as every schema's tables are`, csvs.includes(`${t}.csv`));
    }
    /* THE NET. Every exported column whose name looks anything like a
       credential must be on the export's own list of columns kept on purpose,
       with the reason. A new secret column that is neither left out nor
       explained fails here, which is the check that was missing while fifteen
       sealed secrets went out in every export. */
    const { EXPORT_KEPT_ON_PURPOSE } = require(path.join(__dirname, '..', 'apps', 'api', 'dist', 'ops', 'exit-export.service.js'));
    const NET = /(secret|passw|token|api_?key|private|credential|certificate$|_cert$|service_account|nonce|_pin$|pin_hash|(^|_)otp)/i;
    const leaked = [];
    for (const [tbl, def] of Object.entries(schema)) {
      for (const col of def.columns) {
        if (!NET.test(col.name) || /^(boolean|integer|bigint|smallint|date|timestamp)/.test(col.type)) continue;
        if (!EXPORT_KEPT_ON_PURPOSE[`${tbl}.${col.name}`]) leaked.push(`${tbl}.${col.name}`);
      }
    }
    ok('No column that looks like a credential is exported unless the export names it as kept on purpose, with the reason', leaked.length === 0, leaked.join(', ') || 'none');
    for (const [tbl, col] of [['property.stp_sbr_settings', 'credential_blob'], ['property.stp_sbr_settings', 'credential_password'],
      ['property.asset_vision_api', 'secret'], ['property.eftpos_terminal', 'secret'], ['property.ticketing_settings', 'apple_certificate'],
      ['property.ticketing_settings', 'google_service_account'], ['property.ticketing_settings', 'external_secret'],
      ['property.messaging_settings', 'sms_api_key'], ['imports.import_credential', 'payload']]) {
      ok(`…${tbl}.${col} is left out and named in schema.json`, (schema[tbl]?.credentialColumnsLeftOut || []).includes(col)
        && !(schema[tbl]?.columns || []).some((c) => c.name === col));
    }
    const logoDir = path.join(folder, 'files', 'platform.council_logo.content');
    const logoRows = Number(await val(`SELECT count(*) FROM platform.council_logo WHERE octet_length(content) > 64`));
    ok('A stored council logo is written out as the file it is', logoRows === 0 || (fs.existsSync(logoDir) && fs.readdirSync(logoDir).length === logoRows), `${logoRows} logo(s)`);
    const empHead = fs.readFileSync(path.join(folder, 'tables', 'property.employee.csv'), 'utf8').split('\r\n')[0];
    ok('Bank details, which are the council\'s data, are included', /bank_account_number/.test(empHead));
    const attDir = path.join(folder, 'files', 'property.attachment.content');
    const attFile = attId && fs.existsSync(attDir) ? fs.readdirSync(attDir).find((f) => f.startsWith(attId)) : null;
    ok('Every attachment is written as the file it was', !!attFile && fs.readFileSync(path.join(attDir, attFile)).equals(content) && /Pool_certificate\.pdf$/.test(attFile), attFile || 'missing');
    const attCsv = fs.readFileSync(path.join(folder, 'tables', 'property.attachment.csv'), 'utf8');
    ok('…and the CSV row points at it rather than holding raw bytes', /\(file, \d+ bytes; see files\/\)/.test(attCsv) && !attCsv.includes('%PDF-1.4 recovery'));
    const manifest = JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8'));
    const entries = Object.entries(manifest.sha256 || {});
    const bad = entries.filter(([rel, h]) => crypto.createHash('sha256').update(fs.readFileSync(path.join(folder, rel))).digest('hex') !== h);
    ok('manifest.json holds a SHA-256 for every file, and each one matches', entries.length >= tableCount + 3 && bad.length === 0, `${entries.length} files, ${bad.length} mismatched`);
    const readme = fs.readFileSync(path.join(folder, 'README.txt'), 'utf8');
    ok('README.txt states the data belongs to the council and what was left out', /belongs to the council/.test(readme) && /LEFT OUT ON PURPOSE/.test(readme));
    r = await api('GET', '/api/ops/exit-exports', null, gloria);
    ok('The run is listed with its counts and who started it', r.status === 200 && r.body?.[0]?.id === exportId && r.body[0].filesWritten >= 1 && !!r.body[0].startedBy, msgOf(r));

    // ---------------------------------------------------------------------
    section('5. The sign-in log for a period (WF-H9)');
    const today = new Date().toISOString().slice(0, 10);
    const res = await fetch(`${BASE}/api/audit-trail/sign-ins.csv?from=${today}&to=${today}`, { headers: { ...H, Authorization: 'Bearer ' + gloria } });
    const csv = await res.text();
    ok('An auditor exports the sign-ins for a period as CSV', res.status === 200 && /text\/csv/.test(res.headers.get('content-type') || '') && /When \(UTC\),Login name,User,Event/.test(csv), String(res.status));
    ok('…and today\'s sign-ins are in it', /,gloria,.*,Sign in,/.test(csv) && /,rc_plain,/.test(csv));
    const res2 = await fetch(`${BASE}/api/audit-trail/sign-ins.csv?from=2020-01-01&to=2020-01-02`, { headers: { ...H, Authorization: 'Bearer ' + gloria } });
    ok('…and a period with none has the header only', !/gloria/.test(await res2.text()));
    ok('The export itself is recorded under Who exported',
      Number(await val(`SELECT count(*) FROM audit.audit_access WHERE kind='signin_export'`)) === 2);
    const res3 = await fetch(`${BASE}/api/audit-trail/sign-ins.csv`, { headers: { ...H, Authorization: 'Bearer ' + plain } });
    ok('An officer without the audit trail cannot export it', res3.status === 403);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  RECOVERY RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
