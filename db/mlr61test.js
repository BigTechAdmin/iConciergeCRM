#!/usr/bin/env node
/* =============================================================================
 * Build 61: Changes for Claude version 21, and the design brief.
 *
 *   Migration  one zip with every Set Up Your Council step's export, in load order, with
 *              a READ ME and a manifest, made from the loader registry each time so it
 *              keeps up with every new step and column
 *   Deploy     the release script works on the copy it sits in, so the test copy's
 *              script can never release to live again; the PC refuses a test deploy
 *              unless the server says it is the test copy, and keeps a wrapper's
 *              settings in release.env when it updates the script
 *   Design     cards, primary and secondary buttons, semantic chips, grid hover and
 *              selected rows, empty states, a third density, 44px phone targets,
 *              fixed status colours in the theme, and an Overview tab on Home; every
 *              grid keeps its row action menu
 *
 * A throwaway database and the API started on it.
 * ============================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_DB = 'lgerp_mlr61';
const PORT = 5592;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr61-keyring-${process.pid}.json`);
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const urlFor = (db) => { const u = new URL(src); u.pathname = '/' + db; return u.toString(); };
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓  ${n}`); } else { fail++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };
const section = (t) => console.log('\n' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body, tok) {
  const headers = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
  if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body == null ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const msg = (r) => String(r?.body?.message || r?.text || '').slice(0, 300);

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  if (!process.env.MLR61_KEEP) { try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {} }
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}

const zlib = require('zlib');
/** The files in a zip, by name, inflated. */
function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return null;
  const n = buf.readUInt16LE(eocd + 10); let p = buf.readUInt32LE(eocd + 16);
  const out = {};
  for (let k = 0; k < n; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), loc = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    const lnl = buf.readUInt16LE(loc + 26), lxl = buf.readUInt16LE(loc + 28);
    const data = buf.slice(loc + 30 + lnl + lxl, loc + 30 + lnl + lxl + csize);
    out[name] = method === 8 ? zlib.inflateRawSync(data) : data;
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

/* ---- 1. The source -------------------------------------------------------------- */
section('1. The source');
{
  const rel = read('deploy/release.sh');
  ok('The release script works on the copy it sits in when no wrapper says otherwise', /SELF_ROOT="\$\(cd "\$\(dirname "\$SELF"\)\/\.\." 2>\/dev\/null && pwd \|\| true\)"/.test(rel) && /\[ -z "\$\{LGERP_ROOT:-\}" \] && \[ -n "\$SELF_ROOT" \]/.test(rel));
  ok('…reads the copy\'s own settings from release.env', /\[ -f "\$ROOT\/ops\/release\.env" \] && \. "\$ROOT\/ops\/release\.env"/.test(rel));
  ok('…gives a copy that is not live its own image, lock, log and backup, never live\'s', /: "\$\{LGERP_IMAGE:=lgerp-api-\$COPY\}"/.test(rel) && /: "\$\{LGERP_LOCK:=\/var\/lock\/lgerp-\$COPY-release\.lock\}"/.test(rel) && /: "\$\{LGERP_BACKUP_SCRIPT:=\/usr\/local\/sbin\/lgerp-\$COPY-backup\.sh\}"/.test(rel));
  ok('…checks a copy with no address of its own from inside its container, and calls no live address for it', /if \[ "\$READY_URL" !?= "local" \]/.test(rel) && /\[ -z "\$STAFF_URL" \] \|\|/.test(rel));
  ok('…and says which copy it works on', /"release_script": (6[1-9]|[7-9][0-9])/.test(rel) && /"root": os\.environ\.get\("LGERP_STATUS_ROOT"/.test(rel));
  ok('…with Unix line endings', !fs.readFileSync(path.join(ROOT, 'deploy/release.sh')).includes(13));
  const ps = read('deploy/Deploy-LGERP.ps1');
  ok('The PC refuses a test deploy unless the server says it is the test copy', /The server's test release script is working on LIVE/.test(ps) && /\$serverCopyRoot = \[string\]\$server\.root/.test(ps));
  ok('…keeps an old wrapper\'s settings in release.env before it updates the script, and never overwrites one there', /grep '\^export LGERP_' \$ServerScript \| sudo -n tee \$serverOpsDir\/release\.env/.test(ps) && /! sudo -n test -e \$serverOpsDir\/release\.env/.test(ps));
  ok('…and asks the server again after updating it', /The server's release\.sh is now build (6[1-9]|[7-9][0-9])\. Asking the server again/.test(ps) && (ps.match(/\$server = Get-ServerStatus/g) || []).length === 2);
  ok('…and stops a test deploy when the script cannot be updated, rather than guessing', /Could not update the test copy's release\.sh/.test(ps));
  ok('The test settings file ships, and the readme explains what happened and the fix', fs.existsSync(path.join(ROOT, 'deploy/release-test.env')) && /export LGERP_IMAGE=lgerp-api-test/.test(read('deploy/release-test.env')) && /-All released to live, not test/.test(read('deploy/README.txt')));

  const mw = read('apps/web/src/MigrationWizard.tsx');
  ok('Before You Start offers the whole migration package', /<MigrationPackageCard canRun=\{canRun\}/.test(mw) && /Download the whole migration package \(zip\)/.test(mw));
  const ms = read('apps/api/src/migration/migration.service.ts');
  ok('…made from the loader registry and each step\'s own export, so it keeps up with the schema', /async exportPackage\(/.test(ms) && /loadOrder\(all\.filter/.test(ms) && /await this\.exportCurrent\(council, d\.key\)/.test(ms));

  const css = read('apps/web/src/styles/design61.css');
  ok('Design: cards, primary and secondary buttons and the semantic chips are classes from the tokens', ['.lg-card ', '.lg-card--muted', '.lg-card__title', '.lg-btn--primary', '.lg-btn--secondary', '.lg-chip--success', '.lg-chip--warning', '.lg-chip--danger', '.lg-chip--info', '.lg-chip--neutral'].every((c) => css.includes(c)) && !/#[0-9a-f]{3,6}\b/i.test(css.replace(/\/\*[\s\S]*?\*\//g, '')));
  ok('…loaded after the existing sheets', /import '\.\/styles\/forms55\.css';\s*import '\.\/styles\/design61\.css';/.test(read('apps/web/src/main.tsx')));
  ok('…grid rows show hover and a ticked row, changing only the background', /\.lg-gridwrap \.lg-row:hover > td/.test(css) && /\.lg-row--selected > td/.test(css) && /lg-row--selected/.test(read('apps/web/src/DataGrid.tsx')));
  const dg = read('apps/web/src/DataGrid.tsx');
  ok('…and every grid still has its row action menu, with View, Edit, Delete and the rest as before', /<RowCog actions=\{allActions\.filter\(\(a\) => !a\.hide\?\.\(row\)\)/.test(dg) && /const deleteAction: GridAction\[\]/.test(dg) && /actions\?: GridAction\[\]/.test(dg));
  ok('…a third density, High density, from the account menu', /'comfortable' \| 'compact' \| 'dense'/.test(read('apps/web/src/density.ts')) && /DENSITIES\.filter/.test(read('apps/web/src/App.tsx')) && /:root\[data-density="dense"\]/.test(css));
  ok('…44px targets for the primary actions on the staff phone screens', /\.lg-staffm \.lg-btn[^{]*\{ min-height: 44px; \}/.test(css));
  ok('…status colours fixed in the theme, said on the editor and refused by the server', /PROTECTED_SEMANTIC/.test(read('apps/api/src/theme/theme.schema.ts')) && /Status colours \(errors, warnings, success and information\) are fixed/.test(read('apps/web/src/ThemeEditor.tsx')) && /PROTECTED\.test\(name\)/.test(read('apps/web/src/theme.ts')));
  const hd = read('apps/web/src/HomeDashboards.tsx');
  ok('…and an Overview tab first on Home, without changing which dashboard an officer lands on', /key: 'overview', label: 'Overview'/.test(hd) && /Number\(b\.key === 'overview'\) - Number\(a\.key === 'overview'\)/.test(hd) && /const editable = shown\.find/.test(hd));
  ok('STYLING.md documents the classes and the theme rule', /## Build 61 component classes/.test(read('STYLING.md')) && /What a council theme can and cannot change/.test(read('STYLING.md')));
  ok('The build is stamped 61 or later', /crm-2026-1[12]-(6[1-9]|[7-9][0-9])/.test(read('apps/api/src/version.ts')));
}

/* ---- 2. The release script, run ------------------------------------------------- */
section('2. The release script, run where a test copy keeps it');
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-mlr61-'));
  const copy = path.join(tmp, 'lgerp-test');
  fs.mkdirSync(path.join(copy, 'ops'), { recursive: true }); fs.mkdirSync(path.join(copy, 'lgerp', 'db', 'migrations'), { recursive: true }); fs.mkdirSync(path.join(copy, 'releases'), { recursive: true });
  fs.writeFileSync(path.join(copy, 'lgerp', 'db', 'migrations', '0518_x.sql'), '');
  fs.copyFileSync(path.join(ROOT, 'deploy/release.sh'), path.join(copy, 'ops', 'release.sh'));
  const status = (env = {}) => { const t = execSync(`bash "${path.join(copy, 'ops', 'release.sh')}" --status`, { env: { PATH: process.env.PATH, ...env } }).toString(); return JSON.parse(t.split('LGERP-STATE-BEGIN')[1].split('LGERP-STATE-END')[0]); };
  let st = status();
  ok('Installed in a test copy\'s folder, the script works on that copy, with the test image', st.root === copy && st.copy === 'test' && st.image === 'lgerp-api-test' && st.release_script >= 61, JSON.stringify(st));
  fs.writeFileSync(path.join(copy, 'ops', 'release.env'), 'export LGERP_IMAGE=lgerp-api-nirc-test\n');
  st = status();
  ok('…and the copy\'s release.env settings are used', st.image === 'lgerp-api-nirc-test', JSON.stringify(st));
  st = status({ LGERP_ROOT: copy });
  ok('A wrapper that sets LGERP_ROOT still works as before', st.root === copy && st.copy === 'test');
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

/* ---- 3. On the API -------------------------------------------------------------- */
(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
    execSync('node run.js migrate', { cwd: __dirname, env: { ...process.env, DATABASE_URL: urlFor(TEST_DB) }, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env: { ...process.env, DATABASE_URL: urlFor(TEST_DB) }, stdio: 'ignore' });
  } catch (e) { console.error('Could not prepare the test database:', e.message); await cleanup(admin); process.exit(2); }
  const tdb = quietPool({ connectionString: urlFor(TEST_DB) });
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...process.env, DATABASE_URL: urlFor(TEST_DB), PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: JSON.stringify([{ code: 'DEMO', connectionString: urlFor(TEST_DB) }]),
        MAINTENANCE: 'false', JOB_WORKER: 'false', LGERP_SECRET_KEY_FILE: KEYRING, PUBLIC_API_URL: BASE, LGERP_ENVIRONMENT: 'test' },
      stdio: process.env.MLR61_LOG ? ['ignore', fs.openSync(process.env.MLR61_LOG, 'w'), fs.openSync(process.env.MLR61_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await tdb.end().catch(() => {}); await cleanup(admin); process.exit(2); }
  try {
    await tdb.query(`UPDATE platform.app_role SET permissions = '{requests.view,requests.edit,customers.view}'::text[] WHERE id=(SELECT role_id FROM platform.app_user WHERE username='nadia')`);
    const login = async (u) => (await api('POST', '/api/auth/login', { username: u, password: 'lgerp' })).body?.token;
    const gloria = await login('gloria'), nadia = await login('nadia');
    ok('Staff sign in', !!gloria && !!nadia);

    section('3. The whole migration package');
    const res = await fetch(BASE + '/api/migration/export-package', { headers: { 'X-Council-Code': 'DEMO', Authorization: 'Bearer ' + gloria } });
    const buf = Buffer.from(await res.arrayBuffer());
    const files = res.ok ? unzip(buf) : null;
    const plan = (await api('GET', '/api/migration/plan', null, gloria)).body;
    const steps = plan?.steps || [];
    const names = files ? Object.keys(files) : [];
    ok('The package downloads as a zip', res.status === 200 && /application\/zip/.test(res.headers.get('content-type') || '') && !!files, `${res.status} ${buf.length}`);
    ok('…with one CSV for every step the council runs, plus a READ ME and a manifest', names.filter((n) => n.endsWith('.csv')).length === steps.length && names.includes('00 READ ME.txt') && names.includes('manifest.json'), `${names.length} files, ${steps.length} steps`);
    const width = String(steps.length).length;
    ok('…numbered in load order, the same order as the steps', steps.every((s, i) => names.includes(`${String(i + 1).padStart(width, '0')} ${String(s.label).replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)}.csv`)), names.slice(0, 4).join(' | '));
    const man = files ? JSON.parse(files['manifest.json'].toString()) : null;
    ok('…every step exported without a problem', res.headers.get('x-problem-count') === '0' && man?.steps?.every((x) => !x.problem), (man?.steps || []).filter((x) => x.problem).map((x) => `${x.key}: ${x.problem}`).slice(0, 3).join(' | '));
    const sub = steps.find((s) => s.key === 'suburbs');
    const subFile = sub && names.find((n) => / Suburbs\.csv$/.test(n));
    const tmpl = await fetch(BASE + '/api/migration/template/suburbs', { headers: { 'X-Council-Code': 'DEMO', Authorization: 'Bearer ' + gloria } }).then((r) => r.text());
    const head1 = (t) => String(t).replace(/^﻿/, '').split(/\r?\n/)[0];
    ok('…each file starts with the headings that step\'s own template has, and holds what is already loaded', !!subFile && head1(files[subFile].toString()) === head1(tmpl) && files[subFile].toString().split(/\r?\n/).filter(Boolean).length > 1, subFile);
    ok('…and the READ ME lists the load order', files && /Step  File  \(loads after\)/.test(files['00 READ ME.txt'].toString()));
    ok('Making the package needs the data migration permission', (await api('GET', '/api/migration/export-package', null, nadia)).status === 403);

    section('4. The Overview on Home');
    let r = await api('GET', '/api/overview', null, gloria);
    const keys = (r.body?.cards || []).map((c) => c.key);
    ok('An officer with every permission sees the four figures', r.status === 200 && ['rates', 'collected', 'requests', 'receivables'].every((k) => keys.includes(k)), JSON.stringify(keys));
    ok('…the requests by status, a six-month trend and their own recent changes', Array.isArray(r.body?.requestsByStatus) && r.body.requestsByStatus.length > 0 && r.body?.trend?.months?.length === 6 && Array.isArray(r.body?.recent));
    r = await api('GET', '/api/overview', null, nadia);
    const nk = (r.body?.cards || []).map((c) => c.key);
    ok('An officer without rates or receivables sees no rates or debtor figure at all, not a zero', r.status === 200 && nk.includes('requests') && !nk.includes('rates') && !nk.includes('collected') && !nk.includes('receivables') && r.body.trend === null, JSON.stringify(nk));
    const nadiaId = (await tdb.query(`SELECT id FROM platform.app_user WHERE username='nadia'`)).rows[0].id;
    ok('…and their recent changes are only their own', (r.body?.recent || []).length <= Number((await tdb.query(`SELECT count(*) FROM audit.audit_log WHERE changed_by=$1`, [nadiaId])).rows[0].count));

    section('5. The theme keeps the status colours');
    r = await api('POST', '/api/theme/admin/validate', { tokens: { staff: { '--lg-danger': '#0b5e56' }, resident: { 'colors.success': '#cc0000' } } }, gloria);
    ok('A theme that changes a status colour is refused, in either app', (r.body?.errors || []).filter((e) => /is a status colour/.test(e)).length === 2, JSON.stringify(r.body?.errors));
    r = await api('GET', '/api/theme/admin/schema', null, gloria);
    ok('…and the editor is told which rows are fixed', (r.body?.concepts || []).filter((c) => c.fixed).length === 8 && (r.body?.concepts || []).length >= 15);

    const health = (await api('GET', '/health')).body;
    ok('The build is stamped', /crm-2026-1[12]-(6[1-9]|[7-9][0-9])/.test(JSON.stringify(health)), JSON.stringify(health).slice(0, 120));
  } catch (e) { fail++; console.log(`  ✗  The test stopped: ${e?.stack || e}`); }
  try { await tdb.end(); } catch {}
  console.log(`\nBuild 61: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
