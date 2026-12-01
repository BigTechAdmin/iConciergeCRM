/* =============================================================================
 * LGERP module switches self-test.
 *
 * A council does not buy all of this, so every module can be switched off, for
 * the staff app and for the resident app separately. This suite proves the four
 * things that have to be true about such a switch, and the four are deliberately
 * different questions:
 *
 *   1. THE CATALOGUE IS COHERENT. Every dependency names a module that exists,
 *      there are no cycles, every permission module the API actually uses has a
 *      switch, and every module the staff menu draws resolves to one.
 *
 *   2. THE WARNING IS TRUE. What the screen says will go off is what goes off.
 *      It is the same calculation, asked of the server, which is the whole
 *      reason the consequence is computed there and not in the browser.
 *
 *   3. OFF MEANS OFF, NOT HIDDEN. A switched-off module's routes refuse, with a
 *      message that names the module. Hiding a menu entry is a presentation
 *      decision; an officer with a bookmark, an old tab or curl is not bound by
 *      presentation decisions, and neither is anybody who kept the tab open.
 *
 *   4. THE TWO APPS AGREE. A resident front door onto a module the council has
 *      switched off for its own staff is a door into an empty room: a permit
 *      lodged where nobody can open it. Switching the staff module off closes
 *      the resident one, without anybody having to remember to.
 *
 * Run with:  node moduleswitchtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const TEST_DB = 'lgerp_moduleswitchtest';
const PORT = 4139;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}

/* ---- THE CATALOGUE, READ FROM SOURCE ---------------------------------------
 * Parsed rather than imported, because the catalogue is TypeScript and this
 * suite is plain node run straight from db/. The rows are regular enough to
 * parse exactly, and a parse that stops finding rows fails loudly below rather
 * than quietly asserting nothing — which is the failure mode every source-
 * reading check in this project has to defend against. */
const CAT_FILE = path.join(ROOT, 'apps/api/src/config/modules.catalogue.ts');
const catSrc = fs.readFileSync(CAT_FILE, 'utf8');
function parseCatalogue() {
  const body = catSrc.slice(catSrc.indexOf('export const MODULE_SWITCHES'), catSrc.indexOf('/* ---- Lookups'));
  const rows = [];
  /* ---- A LEADING COMMENT IS PART OF A ROW, NOT THE END OF ONE -------------
     This matched `{` followed by optional whitespace and then `key:`, so any
     catalogue entry that opened with a comment explaining itself was invisible
     to every assertion below — including the one that exists to catch a module
     arriving with no switch. The entry most likely to carry a long comment is
     exactly the one most likely to be new and most worth checking, which is
     how parking fell through it the day it was added.

     The fix is to allow a comment between the brace and the key, and the
     assertion on `rows.length` below is what stops a future change to this
     pattern from silently matching nothing again. */
  for (const m of body.matchAll(/\{\s*(?:\/\*[\s\S]*?\*\/\s*|\/\/[^\n]*\n\s*)*key:\s*'([a-z0-9_]+)',\s*side:\s*'(staff|resident)',[\s\S]*?needs:\s*\[([^\]]*)\]/g)) {
    const needs = [...m[3].matchAll(/qual\('(staff|resident)',\s*'([a-z0-9_]+)'\)/g)].map((q) => `${q[1]}:${q[2]}`);
    rows.push({ key: m[1], side: m[2], needs, alwaysOn: /alwaysOn:\s*true/.test(m[0]) });
  }
  return rows;
}

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(600);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP module switch self-test — building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  const tok = (await call('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const G = (p) => call('GET', p, null, tok);
  const P = (p, b) => call('POST', p, b, tok);
  const PATCH = (p, b) => call('PATCH', p, b, tok);
  /** Put the switches back the way a fresh council has them. */
  const allOn = () => PATCH('/api/config/modules', { staff: {}, resident: {}, placement: {} });

  try {
    /* ===================================================================== */
    section('1. The catalogue is coherent');
    const rows = parseCatalogue();
    const keys = new Set(rows.map((r) => `${r.side}:${r.key}`));
    ok('The catalogue parses, and it is not a handful of rows a broken regex happened to find',
      rows.length >= 30 && rows.filter((r) => r.side === 'staff').length >= 20
      && rows.filter((r) => r.side === 'resident').length >= 12,
      `${rows.length} rows, ${rows.filter((r) => r.side === 'staff').length} staff and ${rows.filter((r) => r.side === 'resident').length} resident`);

    const unknown = rows.flatMap((r) => r.needs.filter((n) => !keys.has(n)).map((n) => `${r.side}:${r.key} needs ${n}`));
    ok('Every dependency names a module that exists, so nothing depends on a key somebody renamed', unknown.length === 0, unknown.join('; '));

    /* A CYCLE WOULD NOT HANG THE SERVER — the settle loop is bounded — but it
       would make the switches inexplicable: two modules each holding the other
       off, neither of which can be switched back on. Found by walking rather
       than by trusting the bound. */
    const cycles = [];
    for (const r of rows) {
      const start = `${r.side}:${r.key}`;
      const seen = new Set(); const stack = [...r.needs];
      while (stack.length) {
        const q = stack.pop();
        if (q === start) { cycles.push(start); break; }
        if (seen.has(q)) continue; seen.add(q);
        const next = rows.find((x) => `${x.side}:${x.key}` === q);
        if (next) stack.push(...next.needs);
      }
    }
    ok('No module depends on itself, directly or round a chain', cycles.length === 0, cycles.join(', '));

    /* EVERY PERMISSION MODULE THE API USES HAS A SWITCH. This is the ratchet
       that matters: a new module arriving with a @PermModule nobody added a
       switch row for would be a module a council cannot switch off, silently,
       and nobody would notice until a council asked for it. */
    const apiSrc = path.join(ROOT, 'apps/api/src');
    const permMods = new Set();
    (function walk(dir) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== 'node_modules') walk(full); continue; }
        if (!e.name.endsWith('.ts')) continue;
        for (const m of fs.readFileSync(full, 'utf8').matchAll(/@PermModule\('([a-z]+)'\)/g)) permMods.add(m[1]);
      }
    })(apiSrc);
    const staffKeys = new Set(rows.filter((r) => r.side === 'staff').map((r) => r.key));
    const missing = [...permMods].filter((m) => !staffKeys.has(m));
    ok('Every permission module the API actually uses is a switch a council can reach',
      permMods.size >= 20 && missing.length === 0, `${permMods.size} permission modules, missing: ${missing.join(', ') || 'none'}`);

    /* AND THE OTHER DIRECTION, for the staff app's menu: every module the menu
       draws resolves to a switch, or to one of the two that deliberately have
       none. `admin` must never be switchable — the switch screen is itself an
       administration screen — and My Workspace carries no permission at all. */
    const modsSrc = fs.readFileSync(path.join(ROOT, 'apps/web/src/Modules.ts'), 'utf8');
    const menuRows = [...modsSrc.matchAll(/key:\s*'([a-z]+)',\s*menu:[^\n]*\n[\s\S]{0,400}?perm:\s*\[([^\]]*)\]/g)]
      .map((m) => ({ key: m[1], first: (m[2].match(/'([a-z]+)\./) || [])[1] || '' }));
    ok('The staff module table was read, rather than a regex quietly matching nothing', menuRows.length >= 30, `${menuRows.length} rows`);
    /* A permission family declared with @PermScope (receivables, approvals)
       belongs to its parent's switch: the debtors screens are switched off with
       Financials. The parent is read from the server's own table of them. */
    const decor = fs.readFileSync(path.join(ROOT, 'apps/api/src/auth/auth.decorators.ts'), 'utf8');
    const followsSrc = (decor.match(/const FOLLOWS[^=]*=\s*\{([^}]*)\}/) || [])[1] || '';
    const FOLLOWS = Object.fromEntries([...followsSrc.matchAll(/([a-z]+):\s*'([a-z]+)'/g)].map((m) => [m[1], m[2]]));
    ok('…and the permission families that follow another were read from the server', FOLLOWS.receivables === 'finance', JSON.stringify(FOLLOWS));
    const switchOf = (p) => FOLLOWS[p] || p;
    const unswitchable = menuRows.filter((r) => r.first && r.first !== 'admin' && !staffKeys.has(switchOf(r.first)));
    ok('Every module in the staff menu resolves to a switch, apart from Administration and My Workspace which must not have one',
      unswitchable.length === 0, unswitchable.map((r) => `${r.key}→${r.first}`).join(', '));
    ok('Administration itself is NOT switchable, so a council cannot switch off the screen that switches things back on',
      !staffKeys.has('admin'));

    /* ===================================================================== */
    section('2. A fresh council has everything on, and says so');
    const fresh = (await G('/api/config/modules')).body;
    ok('The catalogue is served to the screen rather than written out again in it',
      Array.isArray(fresh?.staff) && Array.isArray(fresh?.resident)
      && fresh.staff.every((r) => r.label && r.blurb), `${fresh?.staff?.length} staff rows carry a label and a description`);
    ok('Everything is on before anybody has switched anything',
      [...fresh.staff, ...fresh.resident].every((r) => r.on && r.switchedOn));
    ok('Customers is marked as always on and carries no switch, because everything else is attached to it',
      fresh.staff.find((r) => r.key === 'customers')?.alwaysOn === true);
    /* My Account is NOT always on, and that is not an oversight: it is the one
       switch that takes a tile off the home screen and leaves the endpoints
       behind it open, so a resident can always correct the address their rates
       notices are going to. */
    ok('My Account is switchable, and switching it off is a tile decision rather than a door closing',
      fresh.resident.find((r) => r.key === 'account')?.alwaysOn === false
      && (fresh.resident.find((r) => r.key === 'account')?.needs || []).length === 0);
    ok('A staff row says which menu entries it governs, so "finance" reads as what a person calls it',
      (fresh.staff.find((r) => r.key === 'finance')?.covers || []).includes('Fees & Charges'));
    ok('The switch screen is not readable by an officer without admin.config',
      (await call('GET', '/api/config/modules', null, null)).status === 401);

    /* ===================================================================== */
    section('3. The warning says what will actually happen');
    const fin = fresh.staff.find((r) => r.key === 'finance');
    ok('Switching Financials off is declared to take the modules that bill for things with it',
      fin.alsoOff.includes('Permits and Approvals') && fin.alsoOff.includes('Venues and Fields')
      && fin.alsoOff.includes('Rates'), fin.alsoOff.join(', '));
    ok('…including the resident doors onto them, named as resident doors',
      fin.alsoOff.some((x) => /Apply for a Permit \(resident app\)/.test(x))
      && fin.alsoOff.some((x) => /Rates \(resident app\)/.test(x)), fin.alsoOff.filter((x) => /resident app/.test(x)).join(', '));

    /* THE WARNING IS NOT A SEPARATE OPINION. Whatever it listed is exactly what
       is off afterwards — the point of computing it on the server with the same
       code that enforces it. */
    const promised = fin.alsoOff.slice().sort();
    const after = (await PATCH('/api/config/modules', { staff: { finance: false }, resident: {} })).body;
    const nowOff = [...after.staff, ...after.resident]
      .filter((r) => !r.on && r.key !== 'finance')
      .map((r) => (r.side === 'resident' ? `${r.label} (resident app)` : r.label)).sort();
    ok('What the warning promised is exactly what went off — not a near-miss, the same list',
      JSON.stringify(promised) === JSON.stringify(nowOff),
      `promised ${promised.length}, went off ${nowOff.length}`);
    ok('A module held off by its dependency says WHICH one, rather than looking as though somebody switched it off',
      (after.staff.find((r) => r.key === 'permits')?.offBecause || []).includes('Financials')
      && after.staff.find((r) => r.key === 'permits')?.switchedOn === true);

    /* ===================================================================== */
    section('4. Off means off, not hidden');
    ok('A route in a switched-off module refuses',
      (await G('/api/permits/list')).status === 403);
    const msg = (await G('/api/permits/list')).body?.message || '';
    ok('…and the refusal names the module and says who can switch it back on, rather than saying "forbidden"',
      /Permits and Approvals/.test(msg) && /Administration/.test(msg), msg);
    ok('A module left alone still answers, so the switch is narrow rather than a general outage',
      (await G('/api/customers/dashboard')).status === 200);
    ok('The officer\'s own menu map says which modules are off, and is readable without admin.config',
      (await G('/api/config/modules/enabled')).body?.staff?.permits === false);

    /* THE PREVIEW CHANGES NOTHING. It is the one place the product computes a
       consequence without causing it, which is exactly the sort of endpoint that
       quietly starts writing one day. */
    const beforePreview = (await G('/api/config/modules')).body;
    await P('/api/config/modules/preview', { staff: { finance: false, venue: false, kb: false }, resident: {} });
    const afterPreview = (await G('/api/config/modules')).body;
    ok('Asking what a switch WOULD do changes nothing',
      JSON.stringify(beforePreview) === JSON.stringify(afterPreview));
    const prev = (await P('/api/config/modules/preview', { staff: { finance: false, venue: false }, resident: {} })).body;
    ok('…and answers for the switches as they are being edited, not only for the saved ones',
      prev.staff.find((r) => r.key === 'venue')?.on === false
      && prev.staff.find((r) => r.key === 'kb')?.on === true);

    await allOn();
    ok('Switching everything back on returns the module, which is what "nothing is deleted" has to mean',
      (await G('/api/permits/list')).status === 200);

    /* ===================================================================== */
    section('5. The resident app cannot offer what the council does not run');
    /* A resident session of its own. /api/portal/app-config deliberately needs
       one — the resident app's switches are not public — so this suite cannot
       read it with a staff token, and asserting the resident outcome from the
       administrator's own screen would be asserting the calculation rather than
       what a resident's app is actually told. */
    const resTok = (await call('POST', '/api/portal/register',
      { email: 'switches@example.com', password: 'copper-lantern-47' })).body?.token;
    const RG = (p) => call('GET', p, null, resTok);
    ok('A resident can sign in, so what follows is read through a resident\'s own session', !!resTok);
    await PATCH('/api/config/modules', { staff: { venue: false }, resident: {} });
    const cfg = (await RG('/api/portal/app-config')).body;
    ok('A staff module switched off closes the resident door onto it, with nobody having to remember to',
      cfg?.modules?.venue_bookings === false, JSON.stringify(cfg?.modules?.venue_bookings));
    ok('…and leaves the resident doors onto other modules alone',
      cfg?.modules?.service_requests !== false && cfg?.modules?.rates !== false);

    await PATCH('/api/config/modules', { staff: {}, resident: { venue_bookings: false } });
    ok('The resident switch still works on its own: a council can run venues at the counter and keep them off the app',
      (await RG('/api/portal/app-config')).body?.modules?.venue_bookings === false
      && (await G('/api/venue/venues')).status === 200);

    await allOn();
    ok('And back on again', (await RG('/api/portal/app-config')).body?.modules?.venue_bookings !== false);

    /* ===================================================================== */
    section('5b. Where a resident module appears, which is not whether it is on');
    /* A council with fourteen resident modules has a home screen nobody can
       scan. The three or four things a resident does every month belong there;
       the ones they do once belong in the menu. This is PRESENTATION, and the
       whole of what is asserted here is that it stays presentation: a module
       taken off the home screen must still work from the menu, from a
       notification and from a deep link, because a layout decision that closed
       a door would be a switch nobody meant to flip. */
    const freshPlace = (await G('/api/config/modules')).body;
    ok('Every resident module starts in both places, because a council upgrading into this must not wake up to an empty home screen',
      freshPlace.resident.every((r) => r.placement?.home === true && r.placement?.menu === true));
    ok('…and nothing is reported as unreachable', freshPlace.resident.every((r) => r.unreachable === false));

    /* THE ROW HAS TO NAME THE TILE IT MOVES. The catalogue describes a service
       and the app titles a tile, and the two are not always the same words. An
       administrator asked to move "Concierge" has to be able to find the row. */
    const shown = freshPlace.resident.filter((r) => r.shownAs);
    ok('A resident module whose tile is called something else says so, so the row can be found by the name on the phone',
      shown.length >= 5 && shown.every((r) => typeof r.shownAs === 'string' && r.shownAs !== r.label),
      shown.map((r) => `${r.label} → ${r.shownAs}`).join(', '));
    ok('…and a module whose two names already agree says nothing, rather than printing the same name twice',
      freshPlace.resident.some((r) => r.shownAs === null)
      && freshPlace.resident.every((r) => r.shownAs === null || r.shownAs !== r.label));
    ok('No staff row carries one: the staff app has one menu and the label on it is the label here',
      freshPlace.staff.every((r) => r.shownAs === null));

    await PATCH('/api/config/modules', {
      staff: {}, resident: {},
      placement: { rates: { home: false, menu: true }, permits: { home: true, menu: false } },
    });
    const placed = (await G('/api/config/modules')).body;
    ok('A module can be taken off the home screen and left in the menu',
      placed.resident.find((r) => r.key === 'rates')?.placement?.home === false
      && placed.resident.find((r) => r.key === 'rates')?.placement?.menu === true);
    ok('…and the other way round',
      placed.resident.find((r) => r.key === 'permits')?.placement?.menu === false
      && placed.resident.find((r) => r.key === 'permits')?.placement?.home === true);
    ok('…and BOTH are still ON, because where a thing appears is not whether it exists',
      placed.resident.find((r) => r.key === 'rates')?.on === true
      && placed.resident.find((r) => r.key === 'permits')?.on === true);

    /* THE PART THAT MATTERS. A module off the home screen is reached from the
       menu, so every endpoint behind it must still answer. If placement ever
       starts gating a route, this is what says so. */
    ok('A module taken off the home screen still ANSWERS, so the layout decision closed no door',
      (await G('/api/rates/assessments')).status === 200 && (await G('/api/permits/list')).status === 200);
    const residentCfg = (await RG('/api/portal/app-config')).body;
    ok('The resident app is told where to draw each module, beside being told which are on',
      residentCfg?.placement?.rates?.home === false && residentCfg?.placement?.rates?.menu === true
      && residentCfg?.placement?.permits?.menu === false);
    ok('…and the module map the ENDPOINTS are gated on still says both are on, which is the whole point of two maps',
      residentCfg?.modules?.rates !== false && residentCfg?.modules?.permits !== false);

    /* NEITHER IS NOT ALLOWED TO BE SILENT. The screen refuses to leave a module
       there; the server reports it, so a council that reached the state some
       other way is told rather than left with a module nobody can find. */
    const nowhere = (await P('/api/config/modules/preview', {
      staff: {}, resident: {}, placement: { waste_bookings: { home: false, menu: false } },
    })).body;
    ok('A module in neither place is reported as unreachable rather than looking like an ordinary On',
      nowhere.resident.find((r) => r.key === 'waste_bookings')?.unreachable === true
      && nowhere.resident.find((r) => r.key === 'waste_bookings')?.on === true);
    ok('…and a module that IS somewhere is not', nowhere.resident.find((r) => r.key === 'rates')?.unreachable === false);
    await allOn();
    ok('Clearing the switches clears the placement with them',
      (await G('/api/config/modules')).body.resident.every((r) => r.placement?.home && r.placement?.menu));

    /* ===================================================================== */
    section('6. An unknown switch is kept, not quietly dropped');
    /* A council that stored a switch an older build offered must not have it
       silently discarded by a newer one saving the screen: the switch would come
       back ON and nobody would be told. */
    await PATCH('/api/config/modules', { staff: {}, resident: { some_future_module: false } });
    ok('A key this build does not know about survives a save of the screen',
      (await RG('/api/portal/app-config')).body?.modules?.some_future_module === false);
    await allOn();
  } catch (e) {
    fail++; fails.push('threw: ' + e.message);
    console.log('  ✗  threw: ' + e.message);
  }

  await cleanup(admin);
  console.log(`\n==================================================`);
  console.log(`  MODULE SWITCH RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail) { console.log('  ❗ ' + fails.join(' | ')); console.log('=================================================='); process.exit(1); }
  console.log('  ✅  A council can switch a module off, is told what that costs, and it is actually off.');
  console.log('==================================================');
})();
