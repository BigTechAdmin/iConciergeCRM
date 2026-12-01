/* =============================================================================
 * LGERP build 16a: the staff menu, and applying from the resident app.
 *
 *   1. The staff menu: one heading open at a time, the heading just opened
 *      scrolled into view, a folder that can be closed while you stand in it.
 *   2. Applying in the resident app: an animal, a pool, a pool inspection, a
 *      business and a building, each only for the resident's own properties
 *      and pools, each listed back only to them.
 *   3. The officer's queues in Companion Animals, Pool & Fire Safety and Food
 *      & Health: approving creates the record in that module on the
 *      resident's account; declining needs the reason the resident is shown.
 *   4. Privacy, erasure, the menu record, the stamp and the wording.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr16a-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr16atest';
const PORT = 4416;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'apps', 'web', 'src');
const API = path.join(ROOT, 'apps', 'api', 'src');
const MOB = path.join(ROOT, 'apps', 'mobile', 'src');
const MOB2 = path.join(ROOT, 'apps', 'MobileApp', 'src');
const read = (p) => fs.readFileSync(p, 'utf8');
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok, extra = {}) {
  const headers = { ...H, ...extra }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);
/** A calendar date, built from local components (never toISOString). */
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plusDays = (n) => { const d = new Date(); return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };
const asYmd = (v) => (v instanceof Date ? ymd(v) : String(v || '').slice(0, 10));
/** Source with comment furniture stripped, so a check never passes on a comment. */
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;,{}()])\/\/[^\n]*/gm, '$1');

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP 16a self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false',
      LGERP_SECRET_KEY_FILE: KEYRING, AGENCY_DISPATCH: 'false', TRANSCRIPT_POLL: 'false' }, stdio: process.env.MLR_DEBUG ? 'inherit' : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const login = async (u, p) => (await api('POST', '/api/auth/login', { username: u, password: p })).body?.token;
    const staff = await login('gloria', 'lgerp');
    ok('The administrator signs in', !!staff);
    const P = (p, b, t = staff) => api('POST', p, b, t);
    const G = (p, t = staff) => api('GET', p, null, t);
    const PUT = (p, b, t = staff) => api('PUT', p, b, t);


    /* ===================================================================== */
    section('1. The staff menu');
    const app = read(path.join(WEB, 'App.tsx'));
    ok('Opening a heading closes the other headings (folders and Favourites keep their own state)',
      /const toggle = \(k: string, el\?: HTMLElement \| null\) =>/.test(app) && /* Build 59: and the heading's own folders open closed */ /next\[key\] = key\.startsWith\(`\$\{k\}:`\) \? false : key\.includes\(':'\) \|\| key\.startsWith\('__'\) \? v : false;/.test(app));
    ok('…and the heading just opened is scrolled into view', /el\.scrollIntoView\(\{ block: 'start', behavior: 'smooth' \}\)/.test(app) && (app.match(/onClick=\{\(e\) => toggle\(label, e\.currentTarget\)\}/g) || []).length === 2);
    ok('A folder holding the screen you are on is no longer forced open, so it can be closed',
      !/const gOpen = searching \|\| anyActive/.test(code(path.join(WEB, 'App.tsx'))));
    ok('…and arriving at a screen inside a closed folder still opens it', /const f = folderOf\.current\.get\(activeKey\);/.test(app) && /folderOf\.current\.set\(it\.key, `\$\{label\}:\$\{g\.sub\}`\)/.test(app));
    ok('The arrow that opens a sub-module is a bigger target', /\.lg-app__button-i42 \{[^}]*min-width: 36px; min-height: 32px;/.test(read(path.join(WEB, 'styles', 'screens', 'z-inline.css'))));

    /* ===================================================================== */
    section('2. Applying in the resident app');
    const custs = (await tdb.query(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 2`)).rows.map((r) => r.id);
    const [cA, cB] = custs;
    const props = (await tdb.query(`SELECT id FROM property.property ORDER BY created_at LIMIT 2`)).rows.map((r) => r.id);
    await tdb.query(`DELETE FROM property.property_role WHERE customer_id = ANY($1::uuid[])`, [custs]);
    await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`, [props[0], cA]);
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'app.a@example.test', crypt('AppA1!xx', gen_salt('bf',10)), true, now()), ($2,'app.b@example.test', crypt('AppB1!xx', gen_salt('bf',10)), true, now())`, [cA, cB]);
    const tA = (await api('POST', '/api/portal/login', { email: 'app.a@example.test', password: 'AppA1!xx' })).body?.token;
    const tB = (await api('POST', '/api/portal/login', { email: 'app.b@example.test', password: 'AppB1!xx' })).body?.token;
    ok('Two residents sign in', !!tA && !!tB);
    const RA = '/api/portal/resident-applications';
    const optA = await api('GET', `${RA}/options`, null, tA);
    ok('The property list is only the properties the council\'s records link to the resident', optA.status === 200 && optA.body.properties.length === 1 && optA.body.properties[0].id === props[0], JSON.stringify(optA.body?.properties));
    const notMine = await api('POST', RA, { kind: 'animal', details: { species: 'dog', name: 'Bluey' }, propertyId: props[1] }, tA);
    ok('…a property the council does not link to them is refused (type the address instead)', notMine.status === 403, msgOf(notMine));
    const noName = await api('POST', RA, { kind: 'animal', details: { species: 'dog' }, propertyId: props[0] }, tA);
    ok('An animal needs a name or a microchip number', noName.status === 400 && /name or its microchip/.test(msgOf(noName)));
    const badChip = await api('POST', RA, { kind: 'animal', details: { species: 'dog', microchip: '12AB' }, propertyId: props[0] }, tA);
    ok('…and a microchip number that is not digits is refused', badChip.status === 400 && /microchip number is 15 digits/.test(msgOf(badChip)));
    const noKind = await api('POST', RA, { kind: 'spaceship', details: {} }, tA);
    ok('Something that is not one of the five kinds is refused', noKind.status === 400);
    const dog = await api('POST', RA, { kind: 'animal', details: { species: 'dog', name: 'Bluey', microchip: '900164000099887', breed: 'Kelpie', sex: 'female', desexed: true, dateOfBirth: plusDays(-400) }, propertyId: props[0], customerId: cB }, tA);
    ok('A resident registers a dog, always as themselves whatever the body says', dog.status < 300 && /^APP\d+$|^APP-?\d+$/.test(dog.body.reference) && (await one(`SELECT customer_id FROM property.resident_application WHERE id=$1`, [dog.body.id])).customer_id === cA, JSON.stringify(dog.body));
    ok('…and nothing is put on the animal register until an officer approves it', Number((await one(`SELECT count(*) AS n FROM property.animal WHERE microchip_number='900164000099887'`)).n) === 0);
    const pool = await api('POST', RA, { kind: 'pool', details: { poolKind: 'in_ground', barrierDetail: 'Glass fence, self-closing gate', wantInspection: true }, addressText: '7 Waterside Lane' }, tA);
    ok('A resident adds a pool by typing its address, asking for an inspection too', pool.status < 300, msgOf(pool));
    const biz = await api('POST', RA, { kind: 'premises', details: { tradingName: 'Bluey Bakes', premisesKind: 'food_retail', abn: '51 824 753 556', openedOn: plusDays(-5) }, propertyId: props[0] }, tA);
    ok('A resident registers a food business', biz.status < 300, msgOf(biz));
    const badAbn = await api('POST', RA, { kind: 'premises', details: { tradingName: 'X', premisesKind: 'food_retail', abn: '123' }, propertyId: props[0] }, tA);
    ok('…an ABN that is not 11 digits is refused', badAbn.status === 400 && /11 digits/.test(msgOf(badAbn)));
    const bldg = await api('POST', RA, { kind: 'fire_building', details: { name: 'Harbour View strata', scheduleReference: 'DA-2019-44', scheduleDated: plusDays(-800) }, propertyId: props[0] }, tA);
    ok('A resident adds a building for fire safety statements', bldg.status < 300, msgOf(bldg));
    const insNoPool = await api('POST', RA, { kind: 'pool_inspection', details: {}, poolId: '00000000-0000-0000-0000-000000000000' }, tA);
    ok('An inspection can only be asked for on a pool listed on the resident\'s own account', insNoPool.status === 404);
    const mineA = await api('GET', `${RA}?kinds=animal,pool,premises,fire_building`, null, tA);
    const mineB = await api('GET', `${RA}?kinds=animal,pool,premises,fire_building`, null, tB);
    ok('Each resident sees only their own applications', mineA.status === 200 && mineA.body.length === 4 && mineB.status === 200 && mineB.body.length === 0);
    ok('…filtered to the screen asking (Animals sees only animals)', (await api('GET', `${RA}?kinds=animal`, null, tA)).body.every((a) => a.kind === 'animal'));
    const wB = await api('POST', `${RA}/${dog.body.id}/withdraw`, {}, tB);
    ok('Another resident cannot withdraw it', wB.status === 400 && (await one(`SELECT status FROM property.resident_application WHERE id=$1`, [dog.body.id])).status === 'submitted');
    const anon = await api('GET', RA);
    ok('…and nobody signed out sees any', anon.status === 401 || anon.status === 403);

    /* ===================================================================== */
    section('3. The officer\'s queues');
    const S = '/api/resident-applications';
    const qa = await G(`/api/resident-applications/animals`);
    ok('Companion Animals lists the dog waiting for a decision', qa.status === 200 && qa.body.some((a) => a.id === dog.body.id && a.status === 'submitted' && a.customer));
    const qPools = await G(`/api/resident-applications/poolfire/pools`), qFire = await G(`/api/resident-applications/poolfire/fire`), qPrem = await G(`/api/resident-applications/premises`);
    ok('Pool & Fire Safety lists the pool and the building in their own queues; Food & Health the business',
      qPools.body.some((a) => a.id === pool.body.id) && qFire.body.some((a) => a.id === bldg.body.id) && qPrem.body.some((a) => a.id === biz.body.id) && !qPools.body.some((a) => a.id === bldg.body.id));
    ok('…a typed address is marked as typed by the resident', qPools.body.find((a) => a.id === pool.body.id).councilProperty === false);
    const oneDog = await G(`/api/resident-applications/animals/${dog.body.id}`), onePool = await G(`/api/resident-applications/poolfire/pools/${pool.body.id}`);
    ok('An officer opens one application with the resident\'s answers and contact details', oneDog.status === 200 && oneDog.body.details.microchip === '900164000099887' && !!oneDog.body.customer && onePool.status === 200 && onePool.body.details.wantInspection === true);
    const badQ = await G(`/api/resident-applications/poolfire/rates`);
    ok('…and a queue that is not one of them is refused', badQ.status === 400);
    const wrongQ = await G(`/api/resident-applications/premises/${dog.body.id}`);
    ok('An application cannot be opened from another module\'s queue', wrongQ.status === 404);
    const decl0 = await P(`/api/resident-applications/animals/${dog.body.id}/decline`, {});
    ok('Declining needs the reason the resident is shown', decl0.status === 400 && /Say why/.test(msgOf(decl0)));
    const appr = await P(`/api/resident-applications/animals/${dog.body.id}/approve`, { details: { colour: 'Red' } });
    const animal = await one(`SELECT id, animal_number, customer_id, property_id, name, colour FROM property.animal WHERE microchip_number='900164000099887'`);
    ok('Approving adds the dog to the Animal Register on the resident\'s account, with the officer\'s correction', appr.status < 300 && appr.body.status === 'approved' && !!animal && animal.customer_id === cA && animal.property_id === props[0] && animal.colour === 'Red' && appr.body.createdRecordRef === animal.animal_number, msgOf(appr));
    const myAnimals = await api('GET', '/api/portal/animals', null, tA);
    ok('…so it now shows under Animals in the resident\'s app', myAnimals.status === 200 && JSON.stringify(myAnimals.body).includes('Bluey'));
    const again = await P(`/api/resident-applications/animals/${dog.body.id}/approve`, {});
    ok('…and a decided application cannot be decided again', again.status === 400);
    const pr = await P(`/api/resident-applications/poolfire/pools/${pool.body.id}/approve`, {});
    const poolRow = pr.status < 300 ? await one(`SELECT id, customer_id, address_text FROM property.pool WHERE id=$1`, [pr.body.createdRecordId]) : null;
    ok('Approving the pool adds it to Swimming Pools on the resident\'s account, at the address they typed', !!poolRow && poolRow.customer_id === cA && poolRow.address_text === '7 Waterside Lane', msgOf(pr));
    const ins = await one(`SELECT id, status FROM property.resident_application WHERE kind='pool_inspection' AND pool_id=$1`, [poolRow?.id || '00000000-0000-0000-0000-000000000000']);
    ok('…and the inspection they asked for is waiting in the pools queue', !!ins && ins.status === 'submitted');
    const insNoDay = await P(`/api/resident-applications/poolfire/pools/${ins.id}/approve`, {});
    ok('Booking an inspection needs the day', insNoDay.status === 400 && /Choose the day/.test(msgOf(insNoDay)));
    const insPast = await P(`/api/resident-applications/poolfire/pools/${ins.id}/approve`, { bookedFor: plusDays(-1) });
    ok('…and not a day already gone', insPast.status === 400);
    const insOk = await P(`/api/resident-applications/poolfire/pools/${ins.id}/approve`, { bookedFor: plusDays(9) });
    ok('Booking it records the day, which the resident is shown', insOk.status < 300 && insOk.body.bookedFor === plusDays(9) && (await api('GET', `${RA}?kinds=pool_inspection`, null, tA)).body.some((a) => a.bookedFor === plusDays(9)), msgOf(insOk));
    ok('…and notes it on the pool\'s own file', Number((await one(`SELECT count(*) AS n FROM property.pool_event WHERE pool_id=$1 AND kind='inspection_requested'`, [poolRow.id])).n) === 1);
    const again2 = await api('POST', RA, { kind: 'pool_inspection', details: {}, poolId: poolRow.id }, tA);
    ok('Once the pool is on their account, the resident can ask for another inspection of it', again2.status < 300, msgOf(again2));
    const dupIns = await api('POST', RA, { kind: 'pool_inspection', details: {}, poolId: poolRow.id }, tA);
    ok('…but not a second one while the first is still waiting', dupIns.status === 400 && /already asked/.test(msgOf(dupIns)));
    const fNo = await P(`/api/resident-applications/poolfire/fire/${bldg.body.id}/approve`, {});
    ok('A building needs the source of its fire safety schedule before it is added', fNo.status === 400 && /where the fire safety schedule comes from/i.test(msgOf(fNo)));
    const fOk = await P(`/api/resident-applications/poolfire/fire/${bldg.body.id}/approve`, { scheduleSource: 'development_consent' });
    const b = fOk.status < 300 ? await one(`SELECT customer_id, name FROM property.fire_safety_building WHERE id=$1`, [fOk.body.createdRecordId]) : null;
    ok('…and approving adds it to the Fire Safety Register on the resident\'s account', !!b && b.customer_id === cA && b.name === 'Harbour View strata', msgOf(fOk));
    const bz = await P(`/api/resident-applications/premises/${biz.body.id}/decline`, { reason: 'This address is in a residential zone; please contact the planning team first.' });
    ok('Declining the business records the reason', bz.status < 300 && bz.body.status === 'declined');
    const seen = (await api('GET', `${RA}?kinds=premises`, null, tA)).body.find((a) => a.id === biz.body.id);
    ok('…and the resident sees it in the app', !!seen && seen.status === 'declined' && /residential zone/.test(seen.decisionNote));
    const biz2 = await api('POST', RA, { kind: 'premises', details: { tradingName: 'Socks Salon', premisesKind: 'hairdresser_beauty' }, propertyId: props[0] }, tA);
    const bz2 = await P(`/api/resident-applications/premises/${biz2.body.id}/approve`, {});
    const prem = bz2.status < 300 ? await one(`SELECT customer_id, trading_name FROM property.premises WHERE id=$1`, [bz2.body.createdRecordId]) : null;
    ok('Approving a business adds it to Regulated Premises on the resident\'s account', !!prem && prem.customer_id === cA && prem.trading_name === 'Socks Salon', msgOf(bz2));
    const spa = await api('POST', RA, { kind: 'pool', details: { poolKind: 'portable' }, propertyId: props[0] }, tA);
    const spaNo = await P(`/api/resident-applications/poolfire/pools/${spa.body.id}/decline`, { reason: 'A portable pool under 300mm deep is not a swimming pool under the Act.' });
    ok('A pool application can be declined with its reason', spaNo.status < 300 && spaNo.body.status === 'declined');
    const cat = await api('POST', RA, { kind: 'animal', details: { species: 'cat', name: 'Socks' }, propertyId: props[0] }, tA);
    const wd = await api('POST', `${RA}/${cat.body.id}/withdraw`, {}, tA);
    ok('A resident can withdraw their own application before it is decided', wd.status < 300 && wd.body.status === 'withdrawn');
    const apprW = await P(`/api/resident-applications/animals/${cat.body.id}/approve`, {});
    ok('…and a withdrawn one cannot be approved', apprW.status === 400);
    ok('Every officer decision is attributed to the officer who made it', Number((await one(`SELECT count(*) AS n FROM audit.audit_log WHERE entity_table='resident_application' AND action='update' AND changed_by IS NULL AND (new_data->>'status') IN ('approved','declined')`)).n) === 0);

    /* ===================================================================== */
    section('4. Privacy, erasure, the menu record, the stamp and the wording');
    const erasure = read(path.join(API, 'privacy', 'erasure.plan.ts'));
    ok('The erasure plan covers applications made in the app (answers redacted, decision notes swept)', /entity: 'property\.resident_application', label: 'Applications made in the resident app', action: 'redact'/.test(erasure) && /entity: 'property\.resident_application', label: 'Decision notes on applications made in the resident app', action: 'sweep'/.test(erasure));
    const sec = read(path.join(__dirname, 'securitytest.js'));
    ok('The security suite drives the resident routes, withdrawing at another resident\'s application', /p: '\/api\/portal\/resident-applications\/:id\/withdraw', how: 'idor'/.test(sec) && /p: '\/api\/portal\/resident-applications', how: 'session', body:/.test(sec));
    const pc = read(path.join(API, 'portal', 'portal.controller.ts'));
    ok('Each kind is offered only where the council has switched its module on for residents', /assertResidentModule\(c, KIND_MODULE\[k\]\.key, KIND_MODULE\[k\]\.label\)/.test(pc));
    const menuRows = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
    ok('The menu record has the new queues', ['animals:apps', 'poolfire:poolapps', 'poolfire:fireapps'].every((k) => menuRows.some((r) => r.key === k)));
    for (const [f, k] of [['AnimalsWorkspace.tsx', 'animals'], ['PoolFireWorkspace.tsx', 'pools'], ['PoolFireWorkspace.tsx', 'fire'], ['HealthWorkspace.tsx', 'premises']]) {
      ok(`${f} shows the ${k} queue`, new RegExp(`<ResidentApplicationsPanel queue="${k}"`).test(read(path.join(WEB, f))));
    }
    for (const dir of [MOB, MOB2]) {
      const tag = path.basename(path.dirname(dir));
      const scr = (n) => read(path.join(dir, 'screens', n));
      ok(`Animals, My pool, My premises and Fire safety each start an application and list the resident's own (${tag})`,
        /navigate\('ResidentApply', \{ kind: 'animal' \}\)/.test(scr('MyAnimalsScreen.tsx')) && /<MyApplications kinds=\{\['animal'\]\} \/>/.test(scr('MyAnimalsScreen.tsx'))
        && /navigate\('ResidentApply', \{ kind: 'pool' \}\)/.test(scr('MyPoolScreen.tsx')) && /navigate\('ResidentApply', \{ kind: 'premises' \}\)/.test(scr('MyPremisesScreen.tsx'))
        && /navigate\('ResidentApply', \{ kind: 'fire_building' \}\)/.test(scr('MyFireSafetyScreen.tsx')) && /kind: 'pool_inspection', poolId/.test(scr('MyPoolDetailScreen.tsx')));
    }
    ok('The two resident app folders are identical for the new screen', read(path.join(MOB, 'screens', 'ResidentApplyScreen.tsx')) === read(path.join(MOB2, 'screens', 'ResidentApplyScreen.tsx')));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-16a', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    const top = wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'));
    ok('What\'s New records this delivery', wn.includes('applying from the resident app: build crm-2026-11-16a'));
    const words = [top, read(path.join(WEB, 'ResidentApplicationsPanel.tsx')), read(path.join(MOB, 'screens', 'ResidentApplyScreen.tsx')), read(path.join(API, 'resident-applications', 'resident-applications.service.ts')), read(path.join(__dirname, 'migrations', '0475_resident_applications_16a.sql'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
