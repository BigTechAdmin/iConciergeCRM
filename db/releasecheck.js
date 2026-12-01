/* =============================================================================
 * LGERP release check — proves a fresh install works the way Setup.bat runs it,
 * and that re-running is safe. This is the anti-regression gate: it does NOT test
 * business logic (the other suites do that) — it tests the SHIPPED ARTIFACT and
 * the install path, so a package can never regress the "unzip → Setup → Start"
 * promise.
 *
 * It builds a throwaway database and then:
 *   1. runs exactly what Setup.bat runs — `node run.js migrate` then `seed`;
 *   2. runs migrate AGAIN and seed AGAIN — proving both are idempotent, so a
 *      user who re-runs Setup (or installs a newer zip over an older DB) is safe;
 *   3. confirms the pre-built server + website artifacts Setup.bat checks for
 *      are present;
 *   4. boots the pre-built server exactly as Start does and smoke-tests the key
 *      People & Payroll endpoints end to end.
 *
 * Run:  node releasecheck.js   (needs DATABASE_URL, like the other suites)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, spawnSync, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
/* The one shared comment stripper, db/stripcomments.js, for the one place in
   this file that reads JavaScript and concludes something from what is NOT in
   it. See the long note in that file. */
const { code: stripComments } = require('./stripcomments.js');

const TEST_DB = 'lgerp_releasecheck';
// A second throwaway database, used only by the clean-install section. It has to
// be separate: the point of that section is what a database looks like when the
// demonstration seeds were never applied, and TEST_DB has them.
const CLEAN_DB = 'lgerp_releasecheck_clean';
const PORT = 4149;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const cleanUrl = new URL(src); cleanUrl.pathname = '/' + CLEAN_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j };
}

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(600);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.query(`DROP DATABASE IF EXISTS ${CLEAN_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const dbDir = __dirname, root = path.join(dbDir, '..');
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };

  console.log('LGERP release check — simulating a fresh Setup.bat install…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }

  const migrate = () => { try { return { code: 0, out: execSync('node run.js migrate', { cwd: dbDir, env }).toString() }; } catch (e) { return { code: e.status || 1, out: (e.stdout || '').toString() + (e.stderr || '').toString() }; } };
  const seed = () => { try { return { code: 0, out: execSync('node run.js seed', { cwd: dbDir, env }).toString() }; } catch (e) { return { code: e.status || 1, out: (e.stdout || '').toString() + (e.stderr || '').toString() }; } };

  try {
    // -----------------------------------------------------------------------
    section('1. Fresh install — exactly what Setup.bat runs');
    let m1 = migrate();
    ok('First migrate succeeds', m1.code === 0, `exit ${m1.code}`);
    ok('First migrate applied migrations', /apply|applied|ok/i.test(m1.out) || m1.code === 0);
    let s1 = seed();
    ok('First seed succeeds', s1.code === 0, `exit ${s1.code}`);

    // -----------------------------------------------------------------------
    section('2. Re-running Setup is safe (idempotency)');
    let m2 = migrate();
    ok('Second migrate succeeds', m2.code === 0, `exit ${m2.code}`);
    ok('Second migrate re-applies nothing (all skipped)', /already applied|skip/i.test(m2.out) && !/error/i.test(m2.out), m2.out.split('\n').slice(-3).join(' '));
    let s2 = seed();
    ok('Second seed succeeds (idempotent)', s2.code === 0, `exit ${s2.code}`);

    // every migration AND seed file on disk is recorded as applied (run.js tracks
    // both in schema_migrations), so nothing was silently skipped or dropped
    const tdb = quietPool({ connectionString: testUrl.toString() });
    const migCount = fs.readdirSync(path.join(dbDir, 'migrations')).filter((f) => f.endsWith('.sql')).length;
    const seedCount = fs.readdirSync(path.join(dbDir, 'seed')).filter((f) => f.endsWith('.sql')).length;
    const applied = (await tdb.query(`SELECT count(*)::int AS n FROM public.schema_migrations`)).rows[0].n;
    ok(`All ${migCount} migrations + ${seedCount} seeds recorded as applied`, applied === migCount + seedCount, `applied ${applied}, expected ${migCount + seedCount}`);
    // the payroll foundation tables exist (guards against a dropped migration)
    for (const t of ['org_unit', 'position', 'employee', 'timesheet', 'pay_run', 'payg_coefficient', 'award_rule', 'stp_pay_event', 'roster_shift']) {
      const ex = (await tdb.query(`SELECT to_regclass('property.${t}') IS NOT NULL AS e`)).rows[0].e;
      ok(`Table property.${t} exists`, ex === true);
    }
    // offline-safe writes: the idempotency store (platform schema)
    ok('Table platform.idempotency_key exists', (await tdb.query(`SELECT to_regclass('platform.idempotency_key') IS NOT NULL AS e`)).rows[0].e === true);
    // Scale-hardening objects (migration 0179). These carry the background job
    // queue and the cross-instance cache invalidation signal, so a delivery that
    // silently lost the migration would boot fine and then quietly stop doing
    // background work — worth catching here rather than in production.
    ok('Table platform.job exists (background job queue)', (await tdb.query(`SELECT to_regclass('platform.job') IS NOT NULL AS e`)).rows[0].e === true);
    ok('Table platform.cache_signal exists (cross-instance cache invalidation)', (await tdb.query(`SELECT to_regclass('platform.cache_signal') IS NOT NULL AS e`)).rows[0].e === true);
    ok('Function meta.next_ref exists (concurrency-safe reference numbers)',
       (await tdb.query(`SELECT count(*)::int n FROM pg_proc p JOIN pg_namespace ns ON ns.oid=p.pronamespace WHERE ns.nspname='meta' AND p.proname='next_ref'`)).rows[0].n >= 1);
    ok('Service-request attachments can record where their bytes are stored',
       (await tdb.query(`SELECT count(*)::int n FROM information_schema.columns WHERE table_schema='property' AND table_name='sr_attachment' AND column_name IN ('storage','storage_key')`)).rows[0].n === 2);
    ok('Service requests carry a row_version for optimistic locking',
       (await tdb.query(`SELECT count(*)::int n FROM information_schema.columns WHERE table_schema='property' AND table_name='service_request' AND column_name='row_version'`)).rows[0].n === 1);
    ok('Table property.permit_type_field exists', (await tdb.query(`SELECT to_regclass('property.permit_type_field') IS NOT NULL AS e`)).rows[0].e === true);
    ok('Table property.dangerous_dog exists', (await tdb.query(`SELECT to_regclass('property.dangerous_dog') IS NOT NULL AS e`)).rows[0].e === true);
    ok('Table platform.login_event exists', (await tdb.query(`SELECT to_regclass('platform.login_event') IS NOT NULL AS e`)).rows[0].e === true);
    ok('Table property.public_holiday exists', (await tdb.query(`SELECT to_regclass('property.public_holiday') IS NOT NULL AS e`)).rows[0].e === true);
    ok('Table property.community_event exists', (await tdb.query(`SELECT to_regclass('property.community_event') IS NOT NULL AS e`)).rows[0].e === true);
    ok('community_reminder has an event_id link', (await tdb.query(`SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='property' AND table_name='community_reminder' AND column_name='event_id') AS e`)).rows[0].e === true);
    ok('Table property.portal_property_claim exists', (await tdb.query(`SELECT to_regclass('property.portal_property_claim') IS NOT NULL AS e`)).rows[0].e === true);
    ok('Table property.portal_feedback exists', (await tdb.query(`SELECT to_regclass('property.portal_feedback') IS NOT NULL AS e`)).rows[0].e === true);
    for (const t of ['range_bay', 'range_product', 'range_ball_balance', 'range_ball_movement', 'range_booking', 'range_config',
                     'range_coach', 'range_lesson', 'range_program', 'range_enrolment', 'range_voucher', 'range_promotion',
                     'range_closure', 'range_waitlist', 'range_device', 'range_notification', 'range_order', 'range_payment']) {
      ok(`Table property.${t} exists`, (await tdb.query(`SELECT to_regclass('property.${t}') IS NOT NULL AS e`)).rows[0].e === true);
    }
    await tdb.end();

    // -----------------------------------------------------------------------
    section('3. Shipped artifacts present (what Setup.bat checks for)');
    const mainJs = path.join(root, 'apps', 'api', 'dist', 'main.js');
    const webIndex = path.join(root, 'apps', 'web', 'dist', 'index.html');
    ok('Pre-built server apps/api/dist/main.js present', fs.existsSync(mainJs));
    ok('Pre-built website apps/web/dist/index.html present', fs.existsSync(webIndex));

    // -----------------------------------------------------------------------
    section('4. Pre-built server boots and serves (as Start.bat runs it)');
    const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
    apiProc = spawn('node', [mainJs], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
    let up = false;
    for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
    ok('Server answers /health', up);
    if (up) {
      const lr = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) });
      const lb = await lr.json();
      ok('Sign in as gloria works', !!lb?.token);
      if (lb?.token) H['Authorization'] = 'Bearer ' + lb.token;
      const tree = await api('GET', '/api/org/tree');
      ok('Organisation tree serves', tree.status === 200 && !!tree.body?.gm, `status ${tree.status}`);
      const runs = await api('GET', '/api/payroll/runs');
      ok('Payroll runs serve', runs.status === 200 && Array.isArray(runs.body), `status ${runs.status}`);
      const rules = await api('GET', '/api/payroll/award-rules');
      ok('Award rules serve', rules.status === 200 && Array.isArray(rules.body?.groups) && rules.body.groups.length > 0, `status ${rules.status}`);
      const stp = await api('GET', '/api/stp/events');
      ok('STP register serves', stp.status === 200 && Array.isArray(stp.body), `status ${stp.status}`);
      const roster = await api('GET', '/api/roster/week');
      ok('Roster week serves', roster.status === 200 && Array.isArray(roster.body?.days), `status ${roster.status}`);
      const mine = await api('GET', '/api/me/profile');
      ok('My Workspace (self-service) serves', mine.status === 200 && !!mine.body, `status ${mine.status}`);
    }

    // -----------------------------------------------------------------------
    /* 4b. The strategy .env.example documents, with nothing else set.
     *
     * `.env.example` lists DATABASE_URL as one of three tenant-resolution
     * strategies, and on the request path it is one. But it names no council,
     * and TenantService.councils() — the list the JOB WORKER and the MAINTENANCE
     * SWEEP iterate — used to come back empty without TENANT_REGISTRY or
     * DEFAULT_COUNCIL. The result was a system that answered every request and
     * reported healthy while doing no background work at all: migration loads
     * queued for ever, no notification ever sent, no retention sweep ever run.
     * Shipped installs escaped it because setup-windows.ps1 writes both
     * variables — so the only person it reached was somebody following the
     * documentation.
     *
     * /ready is the honest place to assert it: it reports the councils this
     * process knows about WITHOUT being told by a request, which is exactly the
     * list the background work iterates, and it answers 503 when there are none. */
    {
      const SOLO_PORT = 4159;
      const soloEnv = { ...env, PORT: String(SOLO_PORT) };
      delete soloEnv.TENANT_REGISTRY;
      delete soloEnv.DEFAULT_COUNCIL;
      delete soloEnv.DATABASE_URL_TEMPLATE;
      const solo = spawn('node', [mainJs], { env: soloEnv, stdio: 'ignore' });
      try {
        let ready = null;
        for (let i = 0; i < 40; i++) {
          await sleep(500);
          try {
            const r = await fetch(`http://127.0.0.1:${SOLO_PORT}/ready`);
            ready = await r.json();
            if (Array.isArray(ready?.councils) && ready.councils.length) break;
          } catch { /* still starting */ }
        }
        ok('With only DATABASE_URL set, the API still knows which council its background work is for',
          Array.isArray(ready?.councils) && ready.councils.length === 1,
          JSON.stringify(ready?.councils ?? null));
        ok('…and it is the code the DATABASE itself carries rather than a guess — the council code keys every stored secret',
          ready?.councils?.[0]?.council === 'DEMO' && ready?.councils?.[0]?.ok === true,
          JSON.stringify(ready?.councils?.[0] ?? null));
        ok('…so the instance reports ready instead of serving requests while silently running no jobs',
          ready?.status === 'ready', String(ready?.status));
      } finally {
        try { solo.kill('SIGKILL'); } catch { /* ignore */ }
        await sleep(400);
      }
    }

    // -----------------------------------------------------------------------
    // The launchers must survive being closed and re-run.
    //
    // Closing the console window does not reliably stop what it started —
    // Start-Resident-App.bat opens a SEPARATE window, and Expo spawns its own
    // children — so a Node process is often still listening on 8081 the next
    // time. Before the port guard, that meant either EADDRINUSE or, worse, an
    // interactive "Use port 8082 instead? (Y/n)" inside a double-clicked window
    // nobody is watching. It looked like a broken app; it was yesterday's
    // process.
    {
      // 0. Every launcher script must at least PARSE.
      //
      // This exists because of a real escape. The API and the staff web app are
      // compiled by the gate, so a syntax error in either is impossible to ship.
      // The launcher scripts are plain files that nothing compiles and no suite
      // executes — they only run on the user's machine, when they double-click
      // the shortcut. A duplicate `const port` in scripts/start.js therefore went
      // out in a green build and the resident app would not start at all:
      // "SyntaxError: Identifier 'port' has already been declared", in a window
      // that then closed. A parse check is cheap and closes the whole class.
      const LAUNCHERS = [
        ['apps', 'mobile', 'scripts', 'start.js'],
        ['apps', 'mobile', 'serve.cjs'],
        ['apps', 'mobile', 'port-guard.cjs'],
        // The service worker and its registration script belong in this list for
        // exactly the same reason: nothing compiles them, no suite executes them,
        // and they only run in a resident's browser. A syntax error in sw.js
        // would ship green and then silently disable offline support for
        // everybody, with the error visible only in a phone's dev console.
        ['apps', 'mobile', 'pwa', 'sw.js'],
        ['apps', 'mobile', 'pwa', 'register.js'],
        // The icon generator, for the same reason once more: serve.cjs require()s
        // it inside a try/catch so a missing file degrades to the shipped teal
        // PNGs rather than taking the server down — which means a SYNTAX error in
        // it would be swallowed too, and every council that had chosen a colour
        // would quietly get the supplier's icons back with nothing said.
        ['apps', 'mobile', 'pwa', 'icon-render.cjs'],
        ['apps', 'web', 'port-guard.cjs'],
        ['apps', 'web', 'serve.cjs'],
      ];
      for (const parts of LAUNCHERS) {
        const file = path.join(__dirname, '..', ...parts);
        if (!fs.existsSync(file)) continue;
        const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
        ok(`Launcher parses: ${parts.slice(1).join('/')}`, r.status === 0,
          (r.stderr || '').split('\n').find((l) => /Error/.test(l)) || '');
      }

      // 0b. The launcher must wait for the SERVER, not just the website.
      //
      // Start.bat launches both at once. The website serves pre-built files and
      // answers almost immediately; the API has to boot and reach the database,
      // which takes several seconds longer. Opening the browser on the website
      // alone put the sign-in page in front of the user while the API was still
      // starting, so the first two or three sign-in attempts failed with a
      // connection error that read like a broken app.
      {
        const ps = fs.readFileSync(path.join(__dirname, '..', 'start-windows.ps1'), 'utf8');
        const healthIdx = ps.indexOf('/health');
        const openIdx = ps.indexOf('Start-Process $url');
        ok('Start.bat waits for the API’s /health before opening the browser', healthIdx > -1 && openIdx > healthIdx,
          `health at ${healthIdx}, browser opens at ${openIdx}`);
        // It must never hang forever on a server that will not start.
        ok('…and gives up rather than hanging if the server never answers', /\$apiReady/.test(ps) && /Opening the app anyway/i.test(ps));
      }

      // 0c. "You're offline" must not be the answer to "the server is starting".
      // A person staring at a working browser being told they are offline is the
      // kind of message that makes a working product feel broken.
      {
        const apiTs = fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'api.ts'), 'utf8');
        ok('The web app can tell "offline" from "the server isn’t answering"',
          /navigator\.onLine === false/.test(apiTs) && /isn’t answering yet|isn't answering yet/.test(apiTs));
        ok('…and waits for the server rather than failing a first sign-in', /waitForApi\(/.test(apiTs));
        const loginTsx = fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'Login.tsx'), 'utf8');
        ok('The sign-in screen says the server is starting instead of letting the click fail',
          /waitForApi|apiReachable/.test(loginTsx) && /Waiting for the (LGERP|iConciergeCRM) server/.test(loginTsx));
      }

      // 0d. The API address must be a RUNTIME value, not a build constant.
      //
      // Both front ends used to compile `http://localhost:3000` into the bundle.
      // On the council's own PC that works; on a resident's phone `localhost` is
      // the phone, so the shipped resident app could not reach the council's
      // server from anywhere else at all — and changing it meant re-running the
      // Expo export, which needs a toolchain and an internet connection the
      // council does not have. This is the check that stops it being baked in
      // again, because the failure is completely invisible until somebody tries
      // the app on a phone.
      {
        const root = path.join(__dirname, '..');
        for (const [label, file] of [
          ['resident app', path.join(root, 'apps', 'mobile', 'src', 'apiBase.ts')],
          ['staff website', path.join(root, 'apps', 'web', 'src', 'api.ts')],
        ]) {
          const src = fs.readFileSync(file, 'utf8');
          ok(`The ${label} resolves the API address when it runs, not when it was built`,
            /__LGERP__/.test(src) && /location/.test(src));
        }
        for (const [label, file] of [
          ['resident app', path.join(root, 'apps', 'mobile', 'serve.cjs')],
          ['staff website', path.join(root, 'apps', 'web', 'serve.cjs')],
        ]) {
          const src = fs.readFileSync(file, 'utf8');
          ok(`The ${label}'s server hands the page its API address from the environment`,
            /lgerp-config\.js/.test(src) && /LGERP_API_URL/.test(src) && /withRuntimeConfig/.test(src));
        }
      }

      // 0e. A council must be able to take a backup and get it back.
      //
      // There was no backup story at all until this build — and attachments live
      // IN the database by default, so resident photos, certificates and
      // documents were all inside the one thing nothing was protecting.
      {
        const root = path.join(__dirname, '..');
        for (const f of ['Backup.bat', 'Restore.bat', 'backup-windows.ps1', 'restore-windows.ps1']) {
          ok(`Shipped: ${f}`, fs.existsSync(path.join(root, f)));
        }
        const restore = fs.readFileSync(path.join(root, 'restore-windows.ps1'), 'utf8');
        ok('Restoring over the live database asks for confirmation before it destroys anything',
          /Type the database name to confirm/.test(restore) && /RESTORE/.test(restore));
        ok('…and a backup can be restored somewhere else to test it, without touching the live one',
          /-Into/.test(restore));
        const runJs = fs.readFileSync(path.join(root, 'db', 'run.js'), 'utf8');
        ok('`run.js reset` refuses to wipe a database unless it is told to in as many words',
          /Refusing to reset/.test(runJs) && /--yes/.test(runJs));
      }

      // 0f. The resident app must actually be installable in the SHIPPED folder.
      //
      // This checks the artifact, not the source tree. The PWA's assets are the
      // one part of the resident app that `expo export` does NOT produce — they
      // live in apps/mobile/pwa and are served alongside dist — so nothing in
      // the build would notice if they failed to be packaged. Without them a
      // council unzips LGERP and gets a web page: Android never offers to
      // install it, iOS "Add to Home Screen" makes an unnamed iconless shortcut,
      // and a resident out of signal gets the browser's error page.
      {
        const root = path.join(__dirname, '..');
        const pwa = path.join(root, 'apps', 'mobile', 'pwa');
        for (const f of [
          'sw.js', 'register.js', 'manifest.webmanifest', 'favicon.ico',
          'icons/icon-192.png', 'icons/icon-512.png',
          'icons/icon-maskable-192.png', 'icons/icon-maskable-512.png',
          'icons/apple-touch-icon-180.png',
        ]) {
          ok(`Shipped: apps/mobile/pwa/${f}`, fs.existsSync(path.join(pwa, f.replace('/', path.sep))));
        }

        // ------------------------------------------------------------------
        // THE PRIVACY RULE, PINNED AT THE PACKAGE BOUNDARY.
        //
        // A service worker that caches /api keeps a copy of a resident's own
        // record — their requests, their rates, their address — inside a browser
        // profile that outlives their session and may not be theirs alone. That
        // is a privacy defect, not a caching preference, and it must fail the
        // BUILD rather than be found in a review. It is repeated here, in the
        // artifact gate, deliberately: db/residentmoduletest.js checks the same
        // rule against the source, and this one checks that what actually ships
        // still obeys it.
        // ------------------------------------------------------------------
        const sw = fs.existsSync(path.join(pwa, 'sw.js')) ? fs.readFileSync(path.join(pwa, 'sw.js'), 'utf8') : '';
        ok('The shipped service worker refuses to cache anything under /api (PRIVACY — a cached resident record outlives the session)',
          /p === '\/api' \|\| p\.startsWith\('\/api\/'\)/.test(sw) && /isNeverCacheable/.test(sw));
        ok('…and refuses to cache the API liveness probe and the runtime API address as well',
          /p === '\/health'/.test(sw) && /lgerp-config\.js/.test(sw));
        ok('…and never names the content-hashed app bundle in its precache list (it changes on every export)',
          !!sw && !/index-[0-9a-f]{8}/.test((sw.match(/const SHELL = \[[\s\S]*?\];/) || [''])[0]));

        // The manifest must survive as valid JSON with both icon purposes: a
        // manifest Chrome cannot parse is the same as no manifest at all, and a
        // missing `maskable` icon is what makes an Android launcher draw the
        // icon shrunk inside a white blob.
        let mf = null;
        try { mf = JSON.parse(fs.readFileSync(path.join(pwa, 'manifest.webmanifest'), 'utf8')); } catch { /* reported next */ }
        const icons = (mf && Array.isArray(mf.icons)) ? mf.icons : [];
        ok('The shipped manifest is valid JSON and asks to open standalone',
          !!mf && mf.display === 'standalone' && !!mf.name && !!mf.short_name && !!mf.start_url && !!mf.id);
        ok('…and declares both a normal and a maskable 512px icon',
          icons.some((i) => /maskable/.test(i.purpose || '') && i.sizes === '512x512')
          && icons.some((i) => !/maskable/.test(i.purpose || '') && i.sizes === '512x512'));

        // serve.cjs is the only thing that puts the manifest, the iOS tags and
        // the worker in front of a browser. The exported index.html has none of
        // them and never will, because the next export would delete them.
        const serve = fs.readFileSync(path.join(root, 'apps', 'mobile', 'serve.cjs'), 'utf8');
        ok('The resident-app server serves the worker from the ROOT path (a worker in a subfolder controls only that subfolder)',
          /SW_PATH = '\/sw\.js'/.test(serve));
        ok('…and injects the manifest, theme colour, iOS tags and registration at serve time, so a re-export cannot drop them',
          /rel="manifest"/.test(serve) && /apple-mobile-web-app-capable/.test(serve)
          && /apple-touch-icon/.test(serve) && /lgerp-pwa\.js/.test(serve));
        // Do not fake it: a council on http://192.168.1.5:8081 gets no service
        // worker at all, and the startup output has to say so.
        ok('…and says plainly at startup whether offline support is actually active',
          /Offline support/.test(serve) && /localhost/.test(serve));

        const distIndex = path.join(root, 'apps', 'mobile', 'dist', 'index.html');
        ok('The exported index.html has NOT been hand-edited with the PWA tags (the next export would delete them)',
          !fs.existsSync(distIndex) || !/rel="manifest"|lgerp-pwa\.js/.test(fs.readFileSync(distIndex, 'utf8')));
      }

      // 0f. The PowerShell is the whole install and operate story, and until now
      // nothing had ever parsed a line of it.
      //
      // This matters because the identical class of bug has already shipped in
      // this project once: `apps/mobile/scripts/start.js` went out in a GREEN
      // build with two `const port` declarations, so the resident app could not
      // start at all. The API and web app are compiled by the gate, so a syntax
      // error in either is impossible to ship — the launchers are plain files
      // nothing compiles. `node --check` closed that for the .js launchers. The
      // 1,875 lines of PowerShell had no equivalent, and they are what a council
      // actually runs: Setup, the certificate, the front door, backup, restore.
      //
      // Two checks, because the real one needs a tool this container has not got:
      //   1. A structural check in plain Node that always runs.
      //   2. A true parse via `pwsh`, when a machine has it — and which SAYS SO
      //      when it does not, rather than passing silently. A check that skips
      //      quietly is worse than no check, because it reads as a tick.
      {
        const root = path.join(__dirname, '..');
        const psFiles = fs.readdirSync(root).filter((f) => f.endsWith('.ps1')).sort();
        ok('The PowerShell launchers are all present', psFiles.length >= 11, `${psFiles.length} found`);

        // Structural fallback, for a machine with no PowerShell: here-strings only.
        //
        // It is deliberately NARROW. The first version of this also counted
        // braces, and immediately reported two extra in configure-network.ps1
        // that are not there — a `#` inside a string reads as a comment, and a
        // brace inside a string reads as code. The real parser (below) said the
        // file was fine, and it was right. Half-parsing a language in regex
        // produces exactly that: a failure nobody can act on, in a gate whose
        // whole value is that a red result means something. So this checks the
        // one thing a regex CAN settle, and leaves the rest to the parser.
        //
        // An unterminated here-string is worth this on its own: it swallows the
        // remainder of the file and fails at run time, on the council's machine,
        // pointing at the wrong line.
        const structural = [];
        for (const f of psFiles) {
          const src = fs.readFileSync(path.join(root, f), 'utf8');
          const hereOpen = (src.match(/@["']\r?\n/g) || []).length;
          const hereClose = (src.match(/\n["']@/g) || []).length;
          if (hereOpen !== hereClose) structural.push(`${f}: ${hereOpen} here-string(s) opened, ${hereClose} closed`);
        }
        ok('Every PowerShell here-string is closed', structural.length === 0, structural.join(' | '));

        // The real parse, when the machine can do it.
        // `/opt/pwsh/pwsh` is in the list because PowerShell on Linux is a
        // tarball, not a package: it unpacks wherever you put it and never
        // reaches PATH. Leaving it off the list is how a build machine that HAS
        // a parser goes on printing "SKIPPED" for a year. The absolute path
        // costs one failed spawn on a machine that does not have it, and the
        // skip message below is still the honest answer there.
        const pwsh = ['pwsh', 'powershell', '/opt/pwsh/pwsh'].find((exe) => spawnSync(exe, ['-NoLogo', '-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8' }).status === 0);
        if (!pwsh) {
          console.log('  ⚠  PowerShell parse check SKIPPED — no pwsh on this machine.');
          console.log('     The .ps1 files were NOT parsed by this run. Run the gate on a machine');
          console.log('     with PowerShell (any Windows box, or `pwsh` on Linux) before a release.');
        } else {
          const r = spawnSync(pwsh, ['-NoLogo', '-NoProfile', '-Command', `
            $bad = @()
            foreach ($f in (Get-ChildItem -Path '${root.replace(/\\/g, '/')}' -Filter *.ps1)) {
              $t = $null; $e = $null
              [void][System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$t, [ref]$e)
              if ($e -and $e.Count) { $bad += ($f.Name + ' line ' + $e[0].Extent.StartLineNumber + ': ' + $e[0].Message) }
            }
            if ($bad.Count) { $bad -join ' | ' } else { 'OK' }
          `], { encoding: 'utf8' });
          const out = (r.stdout || '').trim();
          ok('Every PowerShell file parses', out === 'OK', out.slice(0, 300));
        }
      }

      const { claimPort, listenersOn } = require(path.join(__dirname, '..', 'apps', 'mobile', 'port-guard.cjs'));
      const GUARD_PORT = 8399;
      const serveDir = path.join(__dirname, '..', 'apps', 'mobile');

      // 1. A stale run of OURS must be reclaimed.
      const stale = spawn(process.execPath, [path.join(serveDir, 'serve.cjs')], {
        env: { ...process.env, PORT: String(GUARD_PORT) }, cwd: serveDir, stdio: 'ignore', detached: false,
      });
      await sleep(1500);
      ok('A resident-app server starts on its port', listenersOn(GUARD_PORT).length > 0);
      const reclaimed = claimPort(GUARD_PORT, serveDir, 'resident app');
      ok('Restarting reclaims the port a previous run left behind', reclaimed === GUARD_PORT, `got ${reclaimed}`);
      ok('…and the stale process is actually gone', listenersOn(GUARD_PORT).length === 0);
      try { stale.kill(); } catch { /* already stopped */ }

      // 2. Somebody ELSE's program on the port must be left strictly alone.
      //    It has to be a genuinely separate PROCESS — the guard deliberately
      //    ignores its own pid, so a listener opened inside this test would look
      //    like a free port. Launched with -e and no LGERP path in its command
      //    line, so nothing about it can be mistaken for ours.
      const foreign = spawn(process.execPath, ['-e',
        `require('net').createServer(()=>{}).listen(${GUARD_PORT},'127.0.0.1'); setTimeout(()=>process.exit(0), 30000);`],
        { cwd: require('os').tmpdir(), stdio: 'ignore' });
      await sleep(1200);
      ok('A non-LGERP program can hold the port', listenersOn(GUARD_PORT).length > 0);
      const moved = claimPort(GUARD_PORT, serveDir, 'resident app');
      ok('Another program on the port is not killed — we step aside', moved !== GUARD_PORT, `chose ${moved}`);
      ok('…and that program is still listening', listenersOn(GUARD_PORT).length > 0);
      try { foreign.kill(); } catch { /* already stopped */ }
    }

    // -----------------------------------------------------------------------
    section('5. The package installs with no internet connection');
    // A council's rates PC is usually the one that is NOT allowed on the
    // internet, and until this build Setup ran `npm install` three times — so on
    // exactly the machine the product is for, Setup failed at step one. Worse, it
    // DELETED package-lock.json first, so the versions that landed were whatever
    // the registry served that morning: the zip that passed this gate and the
    // system a council ran were, in general, different software. The package now
    // ships the production dependency trees and Setup installs nothing. These
    // checks exist so that can never quietly go back.
    {
      const root = path.join(__dirname, '..');
      const rd = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
      // `service` was a third vendored tree until the boot-time install was
      // rebuilt on schtasks.exe. It held one package, node-windows, and section
      // 5f below is the whole story of why it is not here any more.
      const VENDORED = ['db', path.join('apps', 'api')];

      // 5a. The premise: every production dependency is pure JavaScript.
      //
      // Vendoring a tree built on the build machine only works because nothing in
      // it is compiled FOR that machine. This reads the lock files rather than the
      // installed folders, so it is true of the tree that ships, not merely of
      // whatever happens to be on disk here. The day somebody adds a dependency
      // with a native addon, this fails and the whole offline story gets revisited
      // deliberately instead of a council discovering it as "not a valid Win32
      // application".
      for (const rel of VENDORED) {
        const lock = JSON.parse(rd(rel, 'package-lock.json'));
        const constrained = Object.entries(lock.packages || {})
          .filter(([, v]) => !v.dev && !v.optional && (v.os || v.cpu || v.libc))
          .map(([k]) => k);
        ok(`Nothing in ${rel} is built for one operating system (${Object.keys(lock.packages || {}).length} locked packages)`,
          constrained.length === 0, constrained.join(', '));
      }
      for (const rel of VENDORED) {
        const nm = path.join(root, rel, 'node_modules');
        if (!fs.existsSync(nm)) continue;   // not installed here; 5a already covers the lock
        const native = [];
        (function walk(d, depth) {
          if (depth > 6 || native.length) return;
          for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            if (native.length) return;
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p, depth + 1);
            else if (/\.(node|gyp)$/.test(e.name) || e.name === 'binding.gyp') native.push(p);
          }
        })(nm, 0);
        ok(`…and ${rel}/node_modules contains no compiled addon or build descriptor`, native.length === 0, native[0] || '');
      }

      // 5b. The lock files ship. Without them there is no such thing as "the tree
      // we tested" — and `npm ci`, which both the packaging step and the online
      // fallback use, refuses to run without one.
      for (const rel of VENDORED) {
        ok(`Shipped: ${rel}/package-lock.json (the record of which versions passed this gate)`,
          fs.existsSync(path.join(root, rel, 'package-lock.json')));
      }

      // 5c. Packaging builds those trees itself rather than zipping whatever is
      // lying around, omits development dependencies, and deletes node_modules/.bin
      // (npm fills it with symlinks, and a symlink inside a zip does not survive a
      // Windows extract).
      const pkgSh = rd('package.sh');
      ok('package.sh builds the production trees from the lock files (npm ci --omit=dev)',
        /npm ci --omit=dev/.test(pkgSh));
      ok('…and deletes node_modules/.bin, so no symlink is ever put in the archive',
        /rm -rf "\$dst\/node_modules\/\.bin"/.test(pkgSh) && /node_modules\/\\\.bin\//.test(pkgSh));
      ok('…and refuses to package a tree containing a native binary or a symlink',
        /verify_pure_js/.test(pkgSh) && /-name '\*\.node'/.test(pkgSh) && /-type l/.test(pkgSh));
      ok('…and fails the build if a development dependency leaks into the archive',
        /node_modules\/typescript\//.test(pkgSh) && /node_modules\/@nestjs\/cli\//.test(pkgSh));
      ok('…and writes a manifest Setup can check the extracted copy against',
        /vendor-manifest\.json/.test(pkgSh));
      // node_modules nests, Windows' classic path limit is 260 characters, and
      // long-path support is off by default on plenty of council SOEs. An extract
      // that silently drops the deepest files is exactly the failure the manifest
      // check is there to catch — better still not to ship one that can.
      ok('…and refuses to ship a path long enough to break a Windows extract',
        /LONGEST_LEN/.test(pkgSh) && /-le 180/.test(pkgSh));

      // 5d. Setup itself: no network on the happy path, and the lock file stays.
      const setup = rd('setup-windows.ps1');
      ok('Setup no longer deletes package-lock.json (that is how the delivered zip and the installed system stopped matching)',
        !/Remove-Item[^\n]*package-lock\.json/.test(setup));
      // Every mention of npm in Setup must sit inside Install-DepsOnline — the one
      // function that exists to say "this needs the internet" out loud. An `npm`
      // anywhere else is Setup reaching for the network on the happy path again.
      const npmLines = setup.split('\n')
        .map((l, i) => [i, l])
        .filter(([, l]) => /(^|\s)npm (ci|install)\b/.test(l));
      const fnStart = setup.split('\n').findIndex((l) => /^function Install-DepsOnline/.test(l));
      const fnEnd = setup.split('\n').findIndex((l, i) => i > fnStart && /^}/.test(l));
      const strays = npmLines.filter(([i]) => i < fnStart || i > fnEnd).map(([i, l]) => `line ${i + 1}: ${l.trim()}`);
      ok('Setup uses the shipped modules and only downloads if they are genuinely missing',
        /vendor-manifest\.json/.test(setup) && /Test-VendoredTree/.test(setup) && strays.length === 0,
        strays.join(' | '));
      ok('…and says plainly, when it does fall back, that that step needs the internet',
        /Install-DepsOnline/.test(setup) && /needs? an internet connection|from the internet/i.test(setup));
      ok('…and checks the extracted copy is complete before it touches the database',
        setup.indexOf('Test-VendoredTree $t.path') > -1
        && setup.indexOf('Test-VendoredTree $t.path') < setup.indexOf('node createdb.js'));
      ok('…and any online fallback still installs the LOCKED versions (npm ci), not today’s newest',
        /npm ci --omit=dev/.test(setup));

      // 5e. The boot-time install downloads nothing either — and now it cannot,
      // because there is nothing left for it to download.
      const svc = rd('Install-Service.bat');
      ok('Install-Service.bat installs with no internet connection and no npm at all',
        !/npm (ci|install)/.test(svc));
      ok('…and refuses to run without administrator rights rather than failing obscurely',
        /net session/.test(svc) && /Run as administrator/i.test(svc));

      // ---------------------------------------------------------------------
      // 5f. THE PACKAGE SHIPS NO WINDOWS EXECUTABLES.
      //
      // A council downloaded LGERP.zip and Windows Defender classified the
      // archive as Trojan:Win32/MalUri.A!cl, severity Severe, and DELETED it.
      // Nothing in it was malicious: the npm package `node-windows`, used by
      // the old service installer, vendors winsw.exe (a wrapper that runs an
      // arbitrary executable as a Windows service) and sudo.exe plus
      // Sudowin.Common.dll (a privilege-elevation tool). A low-prevalence zip
      // containing that pair is the exact shape the heuristic is for, and no
      // council IT department whitelists a Severe detection to evaluate a
      // product. The delivery simply did not arrive.
      //
      // So the rule is absolute: LGERP ships JavaScript, SQL, documents and
      // images, and not one executable or library for Windows. package.sh fails
      // the build if one is in the archive; these checks fail the gate if the
      // dependency or the code that needed it comes back, which is the earlier
      // of the two warnings.
      //
      // The realistic way it returns is not somebody adding an .exe on purpose.
      // It is somebody adding an ordinary npm dependency that vendors a binary,
      // long after everyone has forgotten this happened.
      // ---------------------------------------------------------------------
      ok('service/ has no dependencies at all — no package.json, so nothing can vendor a binary into it',
        !fs.existsSync(path.join(root, 'service', 'package.json'))
        && !fs.existsSync(path.join(root, 'service', 'package-lock.json')));

      const nwHits = [];
      for (const rel of ['service/run-service.js', 'service/install-service.js',
                         'service/uninstall-service.js', 'Install-Service.bat',
                         'Uninstall-Service.bat', 'package.sh', 'setup-windows.ps1']) {
        const txt = rd(...rel.split('/'));
        // A mention inside a comment explaining why it was removed is the point
        // of this change and must stay readable. What must not come back is a
        // `require('node-windows')` or an npm command naming it.
        if (/require\(\s*['"]node-windows['"]\s*\)/.test(txt)
            || /npm +(ci|install)[^\n]*\bnode-windows\b/.test(txt)) nwHits.push(rel);
      }
      ok('…and nothing shipped requires or installs node-windows any more', nwHits.length === 0, nwHits.join(', '));

      // package.sh is the check that actually reads the finished archive. If
      // that assertion is ever deleted, the next dependency that vendors a
      // binary ships silently.
      ok('package.sh fails the build if any Windows executable is in the archive',
        /WINDOWS_BINARIES/.test(pkgSh)
        && /exe\|dll\|node\|scr\|com\|msi/.test(pkgSh)
        && /MalUri/.test(pkgSh));

      // 5g. What replaced it must be honest about what it is. A scheduled task
      // is not a Windows service — it does not appear in services.msc, the SCM
      // knows nothing about it, and an operator told otherwise will look in the
      // wrong place during an incident.
      ok('Install-Service.bat says plainly that these are scheduled tasks, not Windows services',
        /SCHEDULED TASKS?, not (a )?Windows services?/i.test(svc));
      const inst = rd('service', 'install-service.js');
      /* THE ONE COMMENT STRIPPER, db/stripcomments.js, rather than the private
         `replace(/\/\*…\*\//g, '')` that used to sit on this line — the
         twenty-fourth copy of a helper that had already been consolidated
         twenty-three times. It was the worse half of the pair as well: it took
         out block comments only, so the line comment above the schtasks call
         explaining why node-windows was removed was still read, and it did not
         know what a string literal is, so a Windows path or an XML fragment in
         this installer containing the two characters of a block-comment opener
         would have blanked everything to the next closer.
         The claim being made is a NEGATIVE — nothing here requires the vendored
         module any more — and the paragraph above it in that file names the
         module while saying so, which is exactly why the comments have to go and
         exactly what a check with no floor under it cannot tell you. */
      const instCode = stripComments(inst);
      ok('the installer was really read before anything was concluded from what is absent from it',
        instCode.length > 2000 && instCode.length < inst.length,
        `${instCode.length} bytes of code out of ${inst.length} bytes of file`);
      ok('…and the installer uses schtasks.exe, which is part of Windows and needs nothing vendored',
        /schtasks/i.test(instCode) && !/node-windows/.test(instCode));
      ok('…and registers the task with no execution time limit, so Windows does not kill it after 72 hours',
        /<ExecutionTimeLimit>PT0S<\/ExecutionTimeLimit>/.test(inst));
      ok('…and starts at boot as SYSTEM, so it survives a reboot with nobody logged in',
        /<BootTrigger>/.test(inst) && /S-1-5-18/.test(inst));
      const uninst = rd('service', 'uninstall-service.js');
      ok('Uninstall-Service.bat removes the tasks AND any real service left by an older build',
        /schtasks/i.test(uninst) && /sc\.exe/.test(uninst) && /delete/.test(uninst));
    }

    // -----------------------------------------------------------------------
    section('6. A council can install without demonstration data');
    // Setup used to run the demonstration seeds unconditionally, so a real
    // council's property register began life holding ten invented Armidale
    // properties, their invented ratepayers, forty invented service requests and
    // a resident portal account whose password is printed in the documentation.
    // `node run.js seed --clean` is the install a council actually wants, and
    // this section proves it produces empty registers, a full reference
    // catalogue, and a system that still works.
    {
      const root = path.join(__dirname, '..');
      const seedDir = path.join(dbDir, 'seed');

      // 6a. Every fence in every seed file is well formed, and stripping it never
      // cuts a `DO $$ … END $$;` block in half. This is a lint, not a database
      // test, so it names the offending file rather than surfacing later as a
      // Postgres syntax error against a line nobody wrote.
      let fenced = 0, malformed = [];
      for (const f of fs.readdirSync(seedDir).filter((x) => x.endsWith('.sql'))) {
        const lines = fs.readFileSync(path.join(seedDir, f), 'utf8').split('\n');
        let inDemo = false, blocks = 0; const kept = [];
        for (const line of lines) {
          if (line.startsWith('-- @demo-begin')) { if (inDemo) malformed.push(`${f}: nested begin`); inDemo = true; blocks++; continue; }
          if (line.startsWith('-- @demo-end')) { if (!inDemo) malformed.push(`${f}: end without begin`); inDemo = false; continue; }
          if (!inDemo) kept.push(line);
        }
        if (inDemo) malformed.push(`${f}: unclosed @demo-begin`);
        if (blocks) {
          fenced++;
          if ((kept.join('\n').match(/\$\$/g) || []).length % 2) malformed.push(`${f}: fence splits a DO $$ block`);
        }
      }
      ok(`Every demonstration fence in db/seed is well formed (${fenced} files carry one)`, malformed.length === 0, malformed.join(' | '));
      const runJs = fs.readFileSync(path.join(dbDir, 'run.js'), 'utf8');
      ok('run.js offers the clean profile and refuses a fence that would break the SQL',
        /--clean/.test(runJs) && /unbalanced \$\$ dollar quote/.test(runJs));

      // 6b. Setup offers the choice, and says which one the operator got. Nobody
      // should have to go and count rows to find out whether the register they
      // are about to load real data into already has fiction in it.
      const setup = fs.readFileSync(path.join(root, 'setup-windows.ps1'), 'utf8');
      ok('Setup asks whether this is an evaluation or a real council install',
        /\$Clean/.test(setup) && /\$Demo/.test(setup) && /Real council use/.test(setup));
      ok('…and prints which kind of install it just did', /Install type: \$profileName/.test(setup));
      ok('…and warns a clean install that the published administrator password must be replaced',
        /published password is/.test(setup) && /choose a new one/.test(setup));
      // The warning is a courtesy. The mechanism is that seed 0082 only clears
      // must_change_password inside a demonstration fence, so a clean install
      // never clears it at all and AuthGuard holds that first session on the
      // change-password screen. 6d below proves that end to end.
      const seed82 = fs.readFileSync(path.join(dbDir, 'seed', '0082_first_run_administrator.sql'), 'utf8');
      ok('…and the shipped credential is only unlocked for a DEMONSTRATION install',
        /-- @demo-begin/.test(seed82) && /-- @demo-end/.test(seed82)
        && seed82.indexOf('must_change_password = false') > seed82.lastIndexOf('-- @demo-begin')
        && seed82.indexOf('must_change_password = false') < seed82.lastIndexOf('-- @demo-end'));
      ok('…and an install that already exists is reached by a migration, since an applied seed never re-runs',
        fs.existsSync(path.join(dbDir, 'migrations', '0250_shipped_credential_must_change.sql')));
      // A real council install is handed over called "Demo Regional Council"
      // unless somebody asks. That name is printed on every rate notice,
      // certificate, invoice, letter and receipt the system produces, and it is
      // the first item on the go-live checklist. Setup asks; the code is
      // deliberately NOT asked for, because it is the tenant key rather than a
      // label — see apps/api/src/config/council-identity.service.ts.
      ok('…and asks a real council what it is called, rather than shipping the demonstration name',
        /\$councilName/.test(setup) && /set-council-name\.js/.test(setup)
        && fs.existsSync(path.join(dbDir, 'set-council-name.js')));

      // 6c. The real test: build a database the way a council would.
      const cleanEnv = { ...process.env, DATABASE_URL: cleanUrl.toString() };
      await admin.query(`DROP DATABASE IF EXISTS ${CLEAN_DB} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${CLEAN_DB}`);
      const runClean = (args) => { try { return { code: 0, out: execSync(`node run.js ${args}`, { cwd: dbDir, env: cleanEnv }).toString() }; } catch (e) { return { code: e.status || 1, out: (e.stdout || '').toString() + (e.stderr || '').toString() }; } };
      const cm = runClean('migrate');
      ok('A clean install migrates', cm.code === 0, cm.out.split('\n').slice(-3).join(' '));
      const cs = runClean('seed --clean');
      ok('A clean install seeds', cs.code === 0, cs.out.split('\n').slice(-3).join(' '));
      ok('…and says out loud that it is the CLEAN profile', /Seed profile: CLEAN/.test(cs.out));
      const cs2 = runClean('seed --clean');
      ok('…and re-running it is safe (idempotent)', cs2.code === 0 && /already applied|skip/.test(cs2.out));

      const cdb = quietPool({ connectionString: cleanUrl.toString() });
      // Every register that would otherwise hold invented people, places or money.
      const EMPTY = ['customer', 'portal_account', 'property', 'parcel', 'property_role', 'street', 'suburb',
        'rate_assessment', 'assessment_charge', 'service_request', 'employee', 'position', 'org_unit',
        'timesheet', 'roster_shift', 'venue', 'asset', 'permit', 'da_application', 'community_contact',
        'community_organisation', 'range_booking', 'waste_booking', 'dangerous_dog', 'gl_entry',
        'ar_debtor', 'ap_creditor', 'purchase_order', 'notification_message', 'investment', 'borrowing'];
      const populated = [];
      for (const t of EMPTY) {
        const n = (await cdb.query(`SELECT count(*)::int n FROM property.${t}`)).rows[0].n;
        if (n) populated.push(`${t}=${n}`);
      }
      ok(`A clean install leaves all ${EMPTY.length} record registers empty — no invented ratepayers, no published resident login`,
        populated.length === 0, populated.join(', '));

      // …and the reference catalogue a council cannot work without is all there.
      const REFERENCE = ['sr_request_type', 'sr_category', 'sr_status', 'permit_type', 'fee', 'fee_schedule',
        'rating_category', 'financial_year', 'rate_config', 'gl_account', 'payg_coefficient', 'award_rule',
        'public_holiday', 'hr_form_type', 'onboarding_task_template', 'da_status', 'da_application_type',
        'da_checklist_template', 'venue_fee_section', 'venue_fee_component', 'waste_booking_type',
        'notification_topic', 'asset_class', 'level_type', 'title_type'];
      const missing = [];
      for (const t of REFERENCE) {
        const n = (await cdb.query(`SELECT count(*)::int n FROM property.${t}`)).rows[0].n;
        if (!n) missing.push(t);
      }
      ok(`…while all ${REFERENCE.length} reference catalogues are loaded, so the system is usable on day one`,
        missing.length === 0, missing.join(', '));
      // The meta layer drives every screen; an empty one is a blank product.
      for (const [label, q] of [
        ['field definitions', 'SELECT count(*)::int n FROM meta.field_definition'],
        ['grid views', 'SELECT count(*)::int n FROM meta.grid_view'],
        ['lookup values', 'SELECT count(*)::int n FROM meta.lookup_value'],
      ]) ok(`…including the ${label} the screens are built from`, (await cdb.query(q)).rows[0].n > 0);

      // Somebody has to be able to sign in. `gloria` comes from migration 0055,
      // not a seed, so no profile removes it — which is the point. On this
      // profile it arrives with must_change_password still set, so the first
      // thing it can do is choose a password that is not in the documentation.
      const users = (await cdb.query(`SELECT username FROM platform.app_user ORDER BY username`)).rows.map((r) => r.username);
      ok('…and a council administrator account still exists to sign in with',
        users.includes('gloria'), users.join(', '));
      await cdb.end();

      // 6d. Finally: the pre-built server boots against that clean database and
      // serves. An empty register is only good news if the product still runs.
      const cleanPort = PORT + 1;
      const cleanProc = spawn('node', [path.join(root, 'apps', 'api', 'dist', 'main.js')], {
        env: { ...cleanEnv, PORT: String(cleanPort), DEFAULT_COUNCIL: 'DEMO',
               TENANT_REGISTRY: JSON.stringify([{ code: 'DEMO', connectionString: cleanUrl.toString() }]) },
        stdio: 'ignore',
      });
      try {
        let cleanUp = false;
        for (let i = 0; i < 40 && !cleanUp; i++) {
          try { const r = await fetch(`http://127.0.0.1:${cleanPort}/health`); if (r.ok) cleanUp = true; } catch {}
          if (!cleanUp) await sleep(500);
        }
        ok('The server boots against a clean database and answers /health', cleanUp);
        if (cleanUp) {
          const CH = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
          const lr = await fetch(`http://127.0.0.1:${cleanPort}/api/auth/login`, { method: 'POST', headers: CH, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) });
          const lb = await lr.json();
          ok('…a council administrator can sign in', !!lb?.token);
          // THE FIRST MINUTE OF A REAL COUNCIL INSTALL, walked exactly as the
          // operator walks it. The published password gets them in and no
          // further: the session reaches the change-password route and nothing
          // else, because seed 0082 did not clear must_change_password on this
          // profile. That is what stops a council running production on a
          // password printed in its own documentation, and it is worth proving
          // against a real server on a real clean database rather than in a
          // unit test, because it is the one path every council takes once.
          if (lb?.token) {
            const first = { ...CH, Authorization: 'Bearer ' + lb.token };
            const gated = await fetch(`http://127.0.0.1:${cleanPort}/api/properties`, { headers: first });
            ok('…but the published password on its own opens nothing', gated.status === 403, `-> ${gated.status}`);
            const cp = await fetch(`http://127.0.0.1:${cleanPort}/api/auth/change-password`, {
              method: 'POST', headers: first,
              body: JSON.stringify({ oldPassword: 'lgerp', newPassword: 'Kempsey-Ridge-41' }) });
            ok('…and the one thing it CAN do is set a password of the council\'s own', cp.status < 300, `-> ${cp.status}`);
            const lr2 = await fetch(`http://127.0.0.1:${cleanPort}/api/auth/login`, {
              method: 'POST', headers: CH,
              body: JSON.stringify({ username: 'gloria', password: 'Kempsey-Ridge-41' }) });
            const lb2 = await lr2.json();
            ok('…after which they sign in normally', !!lb2?.token);
            const auth = { ...CH, Authorization: 'Bearer ' + (lb2?.token || lb.token) };
            for (const [label, p] of [
              ['the property register opens (empty, with its columns)', '/api/properties'],
              ['residents can be offered the service-request catalogue', '/api/sr/types'],
              ['the permit types are there to lodge against', '/api/permits/types'],
              ['payroll knows the award before a single employee exists', '/api/payroll/award-rules'],
            ]) {
              const r = await fetch(`http://127.0.0.1:${cleanPort}${p}`, { headers: auth });
              ok(`…and ${label}`, r.status === 200, `${p} -> ${r.status}`);
            }
          }
        }
      } finally { try { cleanProc.kill(); } catch {} }
    }

    // -----------------------------------------------------------------------
    section('7. The secure front door ships and is wired safely');
    // TLS is not optional for a council: without HTTPS, staff tokens and
    // resident passwords cross the LAN in clear AND the resident app gets no
    // service worker, because a service worker requires a secure context. So
    // the proxy, its launchers and its certificate helper are required contents,
    // and the two settings that make it safe must stay paired.
    {
      const P = (f) => path.join(root, f);
      for (const f of ['proxy/proxy.cjs', 'proxy/tls-material.cjs', 'proxy/pages.cjs',
                       'Start-Secure.bat', 'start-secure-windows.ps1',
                       'Configure-Network.bat', 'configure-network.ps1', 'certificate-helper.ps1']) {
        ok(`Shipped: ${f}`, fs.existsSync(P(f)));
      }
      for (const f of ['proxy/proxy.cjs', 'proxy/tls-material.cjs', 'proxy/pages.cjs']) {
        ok(`Parses: ${f}`, spawnSync(process.execPath, ['--check', P(f)]).status === 0);
      }
      const proxySrc = fs.readFileSync(P('proxy/proxy.cjs'), 'utf8');
      // The proxy must not acquire dependencies: it is the one component that has
      // to start before anything else does, on a machine with no internet.
      const nonCore = [...proxySrc.matchAll(/require\('([^']+)'\)/g)]
        .map((m) => m[1])
        .filter((r) => !r.startsWith('node:') && !r.startsWith('./') && !r.startsWith('../')
                       && !['http', 'https', 'fs', 'path', 'tls', 'crypto', 'net', 'url', 'os', 'zlib'].includes(r));
      ok('The front door has no npm dependencies', nonCore.length === 0, nonCore.join(', '));

      // Rather than serve something insecure, it refuses to start.
      const noCert = spawnSync(process.execPath, [P('proxy/proxy.cjs')], {
        env: { ...process.env, LGERP_TLS_PFX: '', LGERP_TLS_CERT: '', LGERP_TLS_KEY: '' },
        encoding: 'utf8', timeout: 20000,
      });
      ok('With no certificate it refuses to start and says how to get one',
        noCert.status === 1 && /Configure-Network/.test((noCert.stdout || '') + (noCert.stderr || '')));

      // THE forwarding rule. A proxy that APPENDS to an inbound X-Forwarded-For
      // rather than replacing it lets any client forge its own IP — and the API
      // trusts that header whenever TRUST_PROXY is set, so a regression here
      // silently reopens rate-limit evasion for every login and payment endpoint.
      ok('The front door overwrites X-Forwarded-For rather than appending to it',
        /out\['x-forwarded-for'\]\s*=\s*clientIp/.test(proxySrc));
      ok('…and strips whatever forwarding headers the client sent',
        /key === 'x-forwarded-for'[\s\S]{0,300}continue;/.test(proxySrc));

      // TRUST_PROXY is only safe when the API is unreachable except through the
      // proxy. The two must be set together, by the secure launcher, and never
      // written into a settings file that plain Start.bat also loads.
      // Match the ASSIGNMENT, not the word: both files discuss TRUST_PROXY at
      // length in comments, and a check that forbids mentioning it would push
      // the next person to delete the explanation rather than keep the rule.
      const ASSIGN_TRUST = /\$env:TRUST_PROXY\s*=/;
      const ASSIGN_HOST = /\$env:HOST\s*=\s*'127\.0\.0\.1'/;
      ok('TRUST_PROXY is never written into the saved network settings',
        !ASSIGN_TRUST.test(fs.readFileSync(P('configure-network.ps1'), 'utf8')));
      const secure = fs.readFileSync(P('start-secure-windows.ps1'), 'utf8');
      const trustAt = secure.search(ASSIGN_TRUST), hostAt = secure.search(ASSIGN_HOST);
      ok('The secure launcher sets TRUST_PROXY and the loopback bind together',
        trustAt > 0 && hostAt > 0 && Math.abs(trustAt - hostAt) < 400,
        `TRUST_PROXY at ${trustAt}, HOST at ${hostAt}`);
      // And plain Start.bat must set NEITHER — TRUST_PROXY without the proxy in
      // front is what lets a client forge its own IP past the rate limits.
      const plain = fs.readFileSync(P('start-windows.ps1'), 'utf8');
      ok('The ordinary launcher sets neither, so there is no way to get the unsafe half alone',
        !ASSIGN_TRUST.test(plain) && !/\$env:HOST\s*=/.test(plain));
      for (const [label, file] of [['API', path.join(root, 'apps', 'api', 'src', 'main.ts')],
                                   ['staff website', path.join(root, 'apps', 'web', 'serve.cjs')],
                                   ['resident app', path.join(root, 'apps', 'mobile', 'serve.cjs')]]) {
        ok(`The ${label} can be bound to localhost only`,
          /process\.env\.HOST/.test(fs.readFileSync(file, 'utf8')));
      }

      // The staff service worker cached every same-origin GET. That was safe only
      // while the API lived on a different port; behind the front door it shares
      // the origin, and the rule would have written resident personal information
      // into a persistent cache on a shared workstation and served stale lists
      // ahead of the network. It is a privacy rule, not a caching preference.
      const staffSw = fs.readFileSync(path.join(root, 'apps', 'web', 'public', 'sw.js'), 'utf8');
      ok('The staff service worker never caches the API, whatever origin it is on',
        /startsWith\(\s*['"]\/api/.test(staffSw));
      const built = path.join(root, 'apps', 'web', 'dist', 'sw.js');
      ok('…and the BUILT worker in the package has that rule too',
        fs.existsSync(built) && /startsWith\(\s*['"]\/api/.test(fs.readFileSync(built, 'utf8')));
    }

    // -----------------------------------------------------------------------
    section('8. The delivered package can prove which tree it came from');
    // ---------------------------------------------------------------------
    // THE FAILURE THIS SECTION EXISTS TO END.
    //
    // A delivered LGERP.zip carried setup-windows.ps1 at 543 lines, with two
    // -LiteralPath uses and no Node or PostgreSQL version floors. The tree it
    // was supposedly built from had 733 lines, sixteen -LiteralPath uses and
    // both floors. BOTH STAMPED `powershell-parsed-2026-09-12b`. So the
    // square-bracket install dead end and the missing version floors were still
    // in the deliverable, /api/health said everything was fine, and nothing in
    // package.sh or in this file hashed or compared the package to the tree.
    //
    // APP_BUILD is typed by a person, which makes it a statement of intent
    // rather than a property of the artefact. The fix is a second identifier
    // that is DERIVED: build-manifest.txt (one `<sha256>  <path>` line per
    // shipped file) and build-id.json (the SHA-256 of that manifest, shortened
    // to twelve characters), both written by packaging into the archive and
    // into the repo. See db/buildid.js.
    // ---------------------------------------------------------------------
    {
      const P = (f) => path.join(root, f);
      const rd = (f) => fs.readFileSync(P(f), 'utf8');
      const buildid = require('./buildid.js');
      const { createHash } = require('crypto');

      ok('Shipped: db/buildid.js (the tool that reads and re-checks a package identity)',
        fs.existsSync(P('db/buildid.js')));
      ok('Parses: db/buildid.js', spawnSync(process.execPath, ['--check', P('db/buildid.js')]).status === 0);
      // It runs on a council's PC, offline, possibly before anything has been
      // installed. It may never acquire a dependency, for the same reason the
      // front door may not.
      const bidSrc = rd('db/buildid.js');
      const bidDeps = [...bidSrc.matchAll(/require\('([^']+)'\)/g)].map((m) => m[1])
        .filter((r) => !r.startsWith('node:') && !r.startsWith('./') && !r.startsWith('../'));
      ok('…and has no npm dependencies, so it works on an offline council PC', bidDeps.length === 0, bidDeps.join(', '));

      // The assertions must stay in package.sh. This is the same pattern as 5c:
      // the gate cannot re-run packaging, so it proves the checks are still there.
      const pkgSh = rd('package.sh');
      ok('package.sh derives a content identity from the files that actually shipped',
        /buildid\.js" --write/.test(pkgSh) && /zip_names/.test(pkgSh) && /identity-files\.txt/.test(pkgSh));
      ok('…and holds out only what it writes itself, so two builds of an unchanged tree agree',
        /grep -vxF 'SBOM\.json'/.test(pkgSh)
        && /grep -vxF 'vendor-manifest\.json'/.test(pkgSh)
        && /grep -vxF 'build-id\.json'/.test(pkgSh)
        && /grep -vxF 'build-manifest\.txt'/.test(pkgSh));
      ok('…and puts build-id.json and build-manifest.txt in the archive, not just in the repo',
        /zip -q "\$OUT" "\$FOLDER\/build-id\.json" "\$FOLDER\/build-manifest\.txt"/.test(pkgSh));
      ok('…and compares the finished archive against the tree, file by file, before it will ship it',
        /buildid\.js" --verify "\$REPO_DIR"/.test(pkgSh));
      ok('…and deletes LGERP.zip rather than leave a package it has just refused',
        /rm -f "\$OUT"[\s\S]{0,200}cannot be delivered by mistake/.test(pkgSh));

      // The stamp-collision guard: the exact failure above, refused at the point
      // it would be created.
      ok('Packaging refuses to build a package whose content changed while APP_BUILD did not',
        /previous\.id !== ident\.id && previous\.apiBuild === apiBuild/.test(bidSrc)
        && /indistinguishable/i.test(bidSrc));

      // Determinism, proven rather than asserted. Hash the same file list twice:
      // if the walk, the sort or the format were unstable, two runs over one
      // unchanged tree would give two identities and the number would be useless.
      const sample = ['package.sh', 'setup-windows.ps1', 'db/buildid.js', 'apps/api/src/version.ts']
        .filter((f) => fs.existsSync(P(f)));
      const first = buildid.identityOf(buildid.manifestFor(root, sample));
      const again = buildid.identityOf(buildid.manifestFor(root, sample.slice().reverse()));
      ok('The identity is deterministic: the same files in any order give the same id',
        first.id === again.id && /^[0-9a-f]{12}$/.test(first.id), `${first.id} vs ${again.id}`);

      // /health is where this project settles arguments, so that is where the
      // identity has to be. Both halves are checked: the payload in the source,
      // and the answer from the server section 4 booted out of the shipped dist.
      const appMod = rd('apps/api/src/app.module.ts');
      ok('/health reports the derived identity beside the typed build stamp',
        /packageIdentity\(\)/.test(appMod) && /build: APP_BUILD/.test(appMod));
      if (up) {
        const h = await (await fetch(BASE + '/health')).json();
        ok('…and the running server actually answers with it',
          Object.prototype.hasOwnProperty.call(h, 'packageId')
          && typeof h.packageCheck === 'string'
          && (h.packageId === null || /^[0-9a-f]{12}$/.test(h.packageId)),
          JSON.stringify({ packageId: h.packageId, packageCheck: h.packageCheck }));
      }

      // ---------------------------------------------------------------------
      // AND THE ONE THAT WOULD HAVE CAUGHT IT: is the zip on disk this tree?
      //
      // WHY THIS IS A HARD FAILURE ONLY WHEN THE STAMPS AGREE, AND A WARNING
      // OTHERWISE. release-check.sh runs in the order build, suite, package. So
      // during a gate run that followed a source change, the zip on disk is
      // ALWAYS the previous one and always differs. Failing on that alone would
      // deadlock the gate permanently: the suite would stop before the step that
      // rebuilds the zip, so the zip could never be refreshed.
      //
      // The condition that is genuinely unsafe is narrower and is exactly the
      // reported failure: the package and the tree hold DIFFERENT CONTENT under
      // THE SAME APP_BUILD. Then the two are indistinguishable to anybody
      // holding a screenshot, and that must stop the release. A package that
      // differs under a different stamp is simply the previous delivery, which
      // is what it is supposed to be at this point in the gate, so it is
      // reported and the run continues. packaging then refuses it too, on its
      // own terms, if the stamp still has not moved.
      // ---------------------------------------------------------------------
      const zipPath = path.join(root, '..', 'LGERP.zip');
      const treeStamp = (rd('apps/api/src/version.ts').match(/APP_BUILD = '([^']*)'/) || [])[1] || '';
      let zipCard = null, zipManifest = null;
      if (fs.existsSync(zipPath)) {
        const one = (entry) => spawnSync('unzip', ['-p', zipPath, 'lgerp/' + entry], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
        const cardOut = one('build-id.json');
        if (cardOut.status === 0 && cardOut.stdout.trim()) { try { zipCard = JSON.parse(cardOut.stdout); } catch { zipCard = null; } }
        const manOut = one('build-manifest.txt');
        if (manOut.status === 0 && manOut.stdout) zipManifest = manOut.stdout;
      }
      ok('The delivered LGERP.zip carries its own content identity',
        !!zipCard && /^[0-9a-f]{12}$/.test(String(zipCard.id)) && !!zipManifest,
        fs.existsSync(zipPath) ? 'LGERP.zip has no build-id.json, so repackage with bash package.sh' : 'no LGERP.zip on disk yet');
      if (zipCard && zipManifest) {
        ok('…and its identity card and its manifest agree with each other',
          buildid.identityOf(zipManifest).id === zipCard.id,
          `card ${zipCard.id}, manifest hashes to ${buildid.identityOf(zipManifest).id}`);

        // Re-hash, in the TREE, every file the zip says it shipped.
        const drift = [];
        for (const e of buildid.parseManifest(zipManifest)) {
          let buf;
          try { buf = fs.readFileSync(P(e.path)); } catch { drift.push(e.path + ' (gone from the tree)'); continue; }
          if (createHash('sha256').update(buf).digest('hex') !== e.sha256) drift.push(e.path);
        }
        const sameStamp = String(zipCard.apiBuild || '') === treeStamp;
        ok('The delivered package and this tree are not two different things wearing one stamp',
          drift.length === 0 || !sameStamp,
          `${drift.length} file(s) differ under the same stamp ${treeStamp}: ${drift.slice(0, 8).join(', ')}`);
        if (drift.length && !sameStamp) {
          console.log(`     (note: LGERP.zip is ${zipCard.id} stamped ${zipCard.apiBuild} and this tree has moved on`);
          console.log(`      in ${drift.length} file(s) under the new stamp ${treeStamp}. package.sh will refresh it.)`);
        }
      }
    }

  } catch (e) {
    console.error('\nUnexpected error during release check:', e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  }

  console.log(`\n==================================================`);
  console.log(`  RELEASE CHECK RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  A fresh install works and re-running is safe.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Fatal:', e); process.exit(2); });
