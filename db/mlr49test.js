/* =============================================================================
 * Build 49: a faster release check, to the same standard.
 *
 *  1. The source: testall builds templates, runs suites side by side where they
 *     share nothing, and keeps the pass rule; run.js copies only when told to.
 *  2. A copy is the same database: the prepared migrated and seeded templates
 *     give a suite the same tables, rows and recorded migrations as building it.
 *  3. A copy keeps what the suite set on its database before migrating.
 *  4. Every case where it must NOT copy falls back to the real migrate or seed:
 *     no state file, a database that is not empty, a different environment,
 *     --clean, a seed whose suite did something in between.
 *  5. The runner keeps apart suites that share a port, a database or the
 *     repository.
 * ===========================================================================*/
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const quietPool = require('./quietpool');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is required'); process.exit(2); }
const adminUrl = new URL(process.env.DATABASE_URL); adminUrl.pathname = '/postgres';
const urlFor = (db) => { const u = new URL(process.env.DATABASE_URL); u.pathname = '/' + db; return u.toString(); };
const TPL_M = 'lgerp_tpl_m_mlr49', TPL_S = 'lgerp_tpl_s_mlr49', A = 'lgerp_mlr49_a', B = 'lgerp_mlr49_b', C = 'lgerp_mlr49_c';
let pass = 0, fail = 0;
const ok = (name, cond, detail) => { if (cond) { pass++; console.log(`  ✓  ${name}`); } else { fail++; console.log(`  ✗  ${name}${detail ? `   ${detail}` : ''}`); } };
const section = (t) => console.log('\n' + t);

section('1. The source');
{
  const t = read('db/testall.js'), r = read('db/run.js');
  ok('The runner builds the test databases once and lets suites copy them', /buildTemplates\(\)/.test(t) && /LGERP_TEMPLATE_STATE/.test(t) && /templateShortcut/.test(r));
  ok('…refreshes them so the sample data stays current, and drops them at the end', /10 \* 60_000/.test(t) && /function dropTemplates/.test(t));
  ok('Suites run side by side, never two that share a port, a database or the repository', /function footprint/.test(t) && /held\.has\(r\)/.test(t) && /alone/.test(t));
  ok('The fresh-install release check always runs the real migrations', /NO_TEMPLATE = new Set\(\['releasecheck\.js'/.test(t));
  ok('The pass rule is unchanged: every suite must exit 0', /s\.ok = code === 0/.test(t) && /process\.exit\(anyFail \? 1 : 0\)/.test(t));
  ok('It can still run the old way', /LGERP_TEST_JOBS/.test(t) && /LGERP_TEST_TEMPLATES !== '0'/.test(t));
  ok('A copy is only ever made of a local lgerp_ database', /isLocalDatabase\(url\)/.test(r) && /\^lgerp_\[a-z0-9_\]\+\$/.test(r));
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-mlr49-'));
  const state = path.join(tmp, 'state.json');
  /* The runner may have given this suite its own template settings; every call
     here states its own, so they are taken off first. */
  const base = { ...process.env }; delete base.LGERP_TEMPLATE_STATE; delete base.LGERP_TEMPLATE_SEED;
  const runJs = (db, cmd, env = {}, args = []) => spawnSync('node', ['run.js', cmd, ...args], { cwd: __dirname, encoding: 'utf8', env: { ...base, DATABASE_URL: urlFor(db), ...env } });
  const fresh = async (db) => { await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${db}`); };
  const count = async (db, sql) => { const p = quietPool({ connectionString: urlFor(db) }); try { return Number(Object.values((await p.query(sql)).rows[0])[0]); } finally { await p.end(); } };
  try {
    /* The templates, built the way the runner builds them. */
    await fresh(TPL_M);
    const clean = base;
    let r = spawnSync('node', ['run.js', 'migrate'], { cwd: __dirname, encoding: 'utf8', env: { ...clean, DATABASE_URL: urlFor(TPL_M) } });
    ok('The migrated template is built by the real migrations', r.status === 0, (r.stderr || '').slice(-200));
    await admin.query(`DROP DATABASE IF EXISTS ${TPL_S} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TPL_S} TEMPLATE ${TPL_M}`);
    r = spawnSync('node', ['run.js', 'seed'], { cwd: __dirname, encoding: 'utf8', env: { ...clean, DATABASE_URL: urlFor(TPL_S) } });
    ok('…and the seeded one by the real seeds', r.status === 0, (r.stderr || '').slice(-200));
    const key = `${String(process.env.LGERP_ENVIRONMENT || '').trim().toLowerCase()}|${process.env.LGERP_SEED_PROFILE || ''}`;
    fs.writeFileSync(state, JSON.stringify({ key, migrated: TPL_M, seeded: TPL_S }));
    const T = { LGERP_TEMPLATE_STATE: state, LGERP_TEMPLATE_SEED: '1' };

    section('2. A copy is the same database');
    await fresh(A);
    await admin.query(`ALTER DATABASE ${A} SET track_functions = 'all'`);
    await admin.query(`COMMENT ON DATABASE ${A} IS 'a suite''s own note'`);
    r = runJs(A, 'migrate', T);
    ok('An empty database is given a copy of the migrated template', r.status === 0 && /copied the prepared migrated/.test(r.stdout), r.stdout.slice(-200));
    r = runJs(A, 'seed', T);
    ok('…and its seed is a copy of the seeded template', r.status === 0 && /copied the prepared seeded/.test(r.stdout), r.stdout.slice(-200));
    const tablesQ = `SELECT count(*) FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema')`;
    ok('It has every table the real thing has', await count(A, tablesQ) === await count(TPL_S, tablesQ));
    const appliedQ = `SELECT count(*) FROM public.schema_migrations`;
    ok('…every migration and seed recorded as applied', await count(A, appliedQ) === await count(TPL_S, appliedQ) && await count(A, appliedQ) > 500);
    const custQ = `SELECT count(*) FROM property.customer`;
    ok('…and the sample data', await count(A, custQ) === await count(TPL_S, custQ) && await count(A, custQ) > 0);
    r = runJs(A, 'migrate', T);
    ok('Migrating it again applies nothing and copies nothing', r.status === 0 && !/copied/.test(r.stdout) && !/\bapply\b/.test(r.stdout));

    section('3. What the suite set on its database is kept');
    const setting = (await admin.query(`SELECT array_to_string(s.setconfig, ',') AS c FROM pg_db_role_setting s JOIN pg_database d ON d.oid=s.setdatabase WHERE d.datname=$1`, [A])).rows[0]?.c || '';
    ok('A setting the suite put on the database before migrating survives the copy', /track_functions=all/.test(setting), setting);
    ok('…and so does its comment', (await admin.query(`SELECT shobj_description(oid, 'pg_database') AS c FROM pg_database WHERE datname=$1`, [A])).rows[0]?.c === "a suite's own note");

    section('4. When it must not copy, the real thing runs');
    await fresh(B);
    r = runJs(B, 'migrate', {});
    ok('Without the runner\'s state file, the real migrations run', r.status === 0 && !/copied/.test(r.stdout) && /apply /.test(r.stdout));
    r = runJs(B, 'seed', T);
    ok('A seed on a database that was not copied runs the real seeds', r.status === 0 && !/copied/.test(r.stdout) && /apply /.test(r.stdout));
    await fresh(C);
    const p = quietPool({ connectionString: urlFor(C) }); await p.query(`CREATE TABLE public.suite_made_this (x int)`); await p.end();
    r = runJs(C, 'migrate', T);
    ok('A database that is not empty is migrated for real, keeping what is in it', r.status === 0 && !/copied/.test(r.stdout) && await count(C, `SELECT count(*) FROM information_schema.tables WHERE table_name='suite_made_this'`) === 1);
    await fresh(C);
    r = runJs(C, 'migrate', { ...T, LGERP_ENVIRONMENT: 'somewhere-else' });
    ok('A different environment is migrated for real', r.status === 0 && !/copied/.test(r.stdout));
    await fresh(C);
    r = runJs(C, 'migrate', T);
    r = runJs(C, 'seed', { ...T, LGERP_TEMPLATE_SEED: '0' });
    ok('A seed the runner has not cleared (the suite does something in between) runs for real', r.status === 0 && !/copied/.test(r.stdout) && /apply /.test(r.stdout));
    await fresh(C);
    r = runJs(C, 'migrate', T);
    r = runJs(C, 'seed', T, ['--clean']);
    ok('A clean seed runs for real', r.status === 0 && !/copied/.test(r.stdout) && /CLEAN/.test(r.stdout));

    section('5. Suites that could trip over each other are kept apart');
    const t = read('db/testall.js');
    const fp = new Function('fs', 'path', '__dirname', 'ALONE', `${t.slice(t.indexOf('function footprint'), t.indexOf('/* ---- the templates'))}; return footprint;`)(fs, path, __dirname, new Set(['releasecheck.js', 'appsmoketest.js', 'upgradetest.js', 'loadtest150k.js']));
    const a = fp('approvalstest.js'), c = fp('civicatest.js');
    ok('Two suites that use the same port are seen to share it', a.res.some((x) => c.res.includes(x)), JSON.stringify([a.res.filter((x) => x.startsWith('port')), c.res.filter((x) => x.startsWith('port'))]));
    ok('A suite that builds or generates files runs alone', fp('mlr22test.js').alone === true && fp('releasecheck.js').alone === true);
    ok('A suite whose migrate and seed are side by side may have its seed copied', fp('mlr47test.js').seedSafe === true);
  } catch (e) { fail++; console.log(`  ✗  The test stopped: ${e?.stack || e}`); }
  for (const db of [A, B, C, TPL_S, TPL_M]) await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`).catch(() => {});
  await admin.end();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  console.log(`\nBuild 49: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
