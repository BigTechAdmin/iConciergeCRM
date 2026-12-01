/* =============================================================================
 * LGERP build 21d: animals and other services (from the review of a council's
 * forms), each in the module that owns its subject.
 *
 *   1. Animal changes: a move to the owner's own property done at once, any
 *      other address checked; a new owner accepting in the app (never seeing
 *      the old owner); a microchip verified by an officer.
 *   2. Annual permits renewed in the app within the council's window, then paid.
 *   3. Assisted bin services: only for the resident's own property, approved
 *      for the review period, declined or ended with reasons.
 *   4. The mobility parking bay approval type, and the preschool waitlist on
 *      the programs that already exist.
 *   5. The menu, permissions, erasure, security, the stamp and the wording.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr21d-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr21dtest';
const PORT = 4428;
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
const plusDaysFrom = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); };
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
  console.log('LGERP 21d self-test, building a throwaway test database…');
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



    const today = plusDays(0);
    const pr = (await tdb.query(`SELECT r.customer_id, r.property_id FROM property.property_role r WHERE r.is_current AND r.customer_id IS NOT NULL ORDER BY r.created_at LIMIT 1`)).rows[0];
    const cA = pr.customer_id, propA = pr.property_id;
    const cB = (await one(`SELECT id FROM property.customer c WHERE is_active AND id <> $1 ORDER BY created_at LIMIT 1`, [cA])).id;
    const cC = (await one(`SELECT id FROM property.customer c WHERE is_active AND id NOT IN ($1,$2) ORDER BY created_at LIMIT 1`, [cA, cB])).id;
    const otherProp = (await one(`SELECT id FROM property.property p WHERE NOT EXISTS (SELECT 1 FROM property.resident_property_access a WHERE a.customer_id=$1 AND a.property_id=p.id) ORDER BY created_at LIMIT 1`, [cA])).id;
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'an.a@example.test', crypt('AnA1!xxx', gen_salt('bf',10)), true, now()), ($2,'an.b@example.test', crypt('AnB1!xxx', gen_salt('bf',10)), true, now())`, [cA, cB]);
    const tok = async (e, p) => (await api('POST', '/api/portal/login', { email: e, password: p })).body?.token;
    const tA = await tok('an.a@example.test', 'AnA1!xxx'), tB = await tok('an.b@example.test', 'AnB1!xxx');
    ok('Two residents sign in to the app', !!tA && !!tB);
    const RA = (m, p, b) => api(m, p, b, tA), RB = (m, p, b) => api(m, p, b, tB);
    const ownerName = (await one(`SELECT full_name FROM property.customer WHERE id=$1`, [cA])).full_name;
    const mkAnimal = async (num, name, species = 'dog') => (await one(`INSERT INTO property.animal (animal_number, species, name, breed, customer_id, status) VALUES ($1,$2,$3,'Kelpie',$4,'active') RETURNING id`, [num, species, name, cA])).id;
    const rex = await mkAnimal('AN21D1', 'Rex'), tom = await mkAnimal('AN21D2', 'Tom', 'cat'), bella = await mkAnimal('AN21D3', 'Bella');

    /* ===================================================================== */
    section('1. Animal changes');
    ok('Only the owner can ask for a change', (await RB('POST', `/api/portal/animals/${rex}/requests`, { kind: 'change_address', newPropertyId: propA })).status === 403);
    ok('A property not on the owner\'s account cannot be chosen', (await RA('POST', `/api/portal/animals/${rex}/requests`, { kind: 'change_address', newPropertyId: otherProp })).status === 403);
    const mv = await RA('POST', `/api/portal/animals/${rex}/requests`, { kind: 'change_address', newPropertyId: propA });
    ok('A move to another of the owner\'s own properties is done at once', mv.status < 300 && mv.body.status === 'completed' && (await one(`SELECT property_id FROM property.animal WHERE id=$1`, [rex])).property_id === propA, msgOf(mv));
    const mv2 = await RA('POST', `/api/portal/animals/${rex}/requests`, { kind: 'change_address', newAddress: '4 Example Road, Example NSW' });
    ok('Any other address waits for an officer', mv2.body?.status === 'lodged');
    ok('…once at a time', (await RA('POST', `/api/portal/animals/${rex}/requests`, { kind: 'change_address', newAddress: '5 Example Road' })).status === 400);
    ok('A microchip is 15 digits', (await RA('POST', `/api/portal/animals/${tom}/requests`, { kind: 'microchip', microchipNumber: '12345' })).status === 400);
    const mc = await RA('POST', `/api/portal/animals/${tom}/requests`, { kind: 'microchip', microchipNumber: '956 000 099 887 766', microchipImplanter: 'Example Vet', microchipImplantedOn: plusDays(-30) });
    ok('The owner gives a microchip, and nothing changes until an officer verifies it', mc.body?.status === 'lodged' && (await one(`SELECT microchip_number FROM property.animal WHERE id=$1`, [tom])).microchip_number == null, msgOf(mc));
    ok('A new owner is named by a real email', (await RA('POST', `/api/portal/animals/${bella}/requests`, { kind: 'change_owner', newOwnerEmail: 'nope' })).status === 400);
    const tr = await RA('POST', `/api/portal/animals/${bella}/requests`, { kind: 'change_owner', newOwnerEmail: 'AN.B@example.test' });
    ok('A transfer to someone with the app waits for them to accept', tr.body?.status === 'awaiting_new_owner', msgOf(tr));
    const incoming = (await RB('GET', '/api/portal/animal-requests')).body.incoming;
    ok('The new owner sees the animal, never the current owner\'s name', incoming.length === 1 && incoming[0].animalName === 'Bella' && !JSON.stringify(incoming).includes(ownerName));
    ok('Nobody else can accept it, and the owner cannot accept their own', (await RA('POST', `/api/portal/animal-requests/${tr.body.id}/accept`, {})).status === 403);
    const acc = await RB('POST', `/api/portal/animal-requests/${tr.body.id}/accept`, {});
    ok('The new owner accepts in the app and the animal moves to them, through the Animals transfer', acc.body?.status === 'completed' && (await one(`SELECT customer_id FROM property.animal WHERE id=$1`, [bella])).customer_id === cB, msgOf(acc));
    ok('…with the transfer in the animal\'s history', !!(await one(`SELECT 1 FROM property.animal_event WHERE animal_id=$1 AND kind='transferred'`, [bella])));
    ok('The old owner no longer reaches the animal', (await RA('GET', `/api/portal/animals/${bella}`)).status === 404);
    const tr2 = await RA('POST', `/api/portal/animals/${rex}/requests`, { kind: 'change_owner', newOwnerEmail: 'neighbour@example.test' });
    ok('A transfer to someone without the app goes to an officer', tr2.body?.status === 'lodged');
    const staffList = (await G('/api/animal-requests?status=open')).body;
    ok('Staff see the open changes with the owner\'s name', staffList.length === 3 && staffList.some((q) => q.ownerName === ownerName));
    ok('Staff complete a transfer only to a customer they choose', (await P(`/api/animal-requests/${tr2.body.id}/complete`, {})).status === 400);
    ok('…and do', (await P(`/api/animal-requests/${tr2.body.id}/complete`, { customerId: cC, note: 'New owner came to the counter.' })).body?.status === 'completed' && (await one(`SELECT customer_id FROM property.animal WHERE id=$1`, [rex])).customer_id === cC);
    const vc = await P(`/api/animal-requests/${mc.body.id}/complete`, { note: 'Scanned at the counter.' });
    ok('Staff verify the microchip and it is recorded', vc.body?.status === 'completed' && (await one(`SELECT microchip_number FROM property.animal WHERE id=$1`, [tom])).microchip_number === '956000099887766', msgOf(vc));
    const dup = (await one(`SELECT microchip_number FROM property.animal WHERE microchip_number IS NOT NULL AND id<>$1 LIMIT 1`, [tom]))?.microchip_number;
    if (dup) { const mcd = await P(`/api/animal-requests/animals/${tom}`, { kind: 'microchip', microchipNumber: dup }); ok('A microchip already on another animal is caught before it is recorded', (await P(`/api/animal-requests/${mcd.body.id}/complete`, {})).status === 400); await P(`/api/animal-requests/${mcd.body.id}/decline`, { note: 'Number belongs to another animal.' }); }
    ok('A decline needs the reason', (await P(`/api/animal-requests/${mv2.body.id}/decline`, {})).status === 400 && (await P(`/api/animal-requests/${mv2.body.id}/decline`, { note: 'The animal moved with the old owner; ask the new council.' })).body?.status === 'declined');

    /* ===================================================================== */
    section('2. Annual permits renewed in the app');
    const fee = await one(`SELECT f.id FROM property.fee f WHERE f.fee_code='CA_PERMIT_CAT_ENTIRE'`);
    const reg = (await one(`INSERT INTO property.animal_registration (animal_id, kind, category_code, fee_id, amount, starts_on, expires_on) VALUES ($1,'annual_permit','cat_not_desexed',$2,0,current_date-345,current_date+20) RETURNING id`, [tom, fee?.id || null])).id;
    let rn = (await RA('GET', `/api/portal/animals/${tom}/permit-renewal`)).body;
    ok('Until the council confirms its renewal window, the app says so', rn.hasPermit === true && rn.canRenew === false && /does not take/.test(rn.reason || ''), JSON.stringify(rn));
    await PUT('/api/animal-requests/rules/animal_permit_renew_days', { amount: 14 }); await P('/api/animal-requests/rules/animal_permit_renew_days/confirm', {});
    rn = (await RA('GET', `/api/portal/animals/${tom}/permit-renewal`)).body;
    ok('Outside the window it says when renewal opens', rn.canRenew === false && /14 days before/.test(rn.reason || ''), rn.reason);
    await PUT('/api/animal-requests/rules/animal_permit_renew_days', { amount: 30 }); await P('/api/animal-requests/rules/animal_permit_renew_days/confirm', {});
    rn = (await RA('GET', `/api/portal/animals/${tom}/permit-renewal`)).body;
    ok('Inside the window the owner can renew', rn.canRenew === true, JSON.stringify(rn));
    ok('Nobody else can', (await RB('POST', `/api/portal/animals/${tom}/permit-renewal`, {})).status === 403);
    const rw = await RA('POST', `/api/portal/animals/${tom}/permit-renewal`, {});
    ok('The owner renews it through the Animals renewal, from where the old one ends', rw.status < 300 && rw.body.expiresOn > plusDays(300), msgOf(rw));
    const fees = (await RA('GET', `/api/portal/animals/${tom}/fees`)).body;
    ok('Any fee is then owing on the animal, to pay on the same screen', rw.body.amount > 0 ? fees.canPay === true && fees.outstanding > 0 : fees.canPay === false, `${rw.body.amount} ${fees.outstanding}`);
    ok('…and it cannot be renewed twice', (await RA('POST', `/api/portal/animals/${tom}/permit-renewal`, {})).status === 400);
    ok('An animal with no annual permit says so', (await RA('GET', `/api/portal/animals/${tom}/permit-renewal`)).status === 200 && (await api('GET', `/api/portal/animals/${bella}/permit-renewal`, null, tB)).body?.hasPermit === false);

    /* ===================================================================== */
    section('3. Assisted bin services');
    ok('Only for the resident\'s own property', (await RA('POST', '/api/portal/assisted-bins', { propertyId: otherProp, reason: 'I use a walking frame and cannot pull the bins.' })).status === 403);
    ok('The reason is given', (await RA('POST', '/api/portal/assisted-bins', { propertyId: propA, reason: 'Hard' })).status === 400);
    const ab = await RA('POST', '/api/portal/assisted-bins', { propertyId: propA, reason: 'I use a walking frame and the driveway is steep.', noOneElse: true, binLocation: 'Beside the side gate' });
    ok('A resident asks for an assisted service', ab.status < 300 && /^AB\d+$/.test(ab.body.requestNumber), msgOf(ab));
    ok('…once per property', (await RA('POST', '/api/portal/assisted-bins', { propertyId: propA, reason: 'Asking a second time for the same house.' })).status === 400);
    ok('Somebody else cannot withdraw it', (await RB('POST', `/api/portal/assisted-bins/${ab.body.id}/withdraw`, {})).status === 403);
    ok('Approval waits for the council\'s review period', (await P(`/api/assisted-bins/${ab.body.id}/decide`, { status: 'approved' })).status === 400);
    await PUT('/api/assisted-bins/rules/assisted_bin_review_months', { amount: 24 }); await P('/api/assisted-bins/rules/assisted_bin_review_months/confirm', {});
    const ap = await P(`/api/assisted-bins/${ab.body.id}/decide`, { status: 'approved', startsOn: today });
    const d = new Date(); const expectReview = `${d.getFullYear() + 2}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    ok('Staff approve it, with the review date the period gives', ap.body?.status === 'approved' && ap.body?.reviewOn === expectReview, `${ap.body?.reviewOn} vs ${expectReview}`);
    const mine = (await RA('GET', '/api/portal/assisted-bins')).body.services[0];
    ok('The resident sees it approved with its review date', mine.status === 'approved' && mine.reviewOn === expectReview && !('customerId' in mine));
    ok('Ending it needs the reason', (await P(`/api/assisted-bins/${ab.body.id}/decide`, { status: 'ended' })).status === 400 && (await P(`/api/assisted-bins/${ab.body.id}/decide`, { status: 'ended', note: 'Reviewed: a family member now lives at the house.' })).body?.status === 'ended');
    const ab2 = await P('/api/assisted-bins', { propertyId: otherProp, applicantName: 'A neighbour who rang', reason: 'Recovering from surgery for three months.' });
    ok('Staff record one that came by phone, and decline it with the reason', ab2.status < 300 && (await P(`/api/assisted-bins/${ab2.body.id}/decide`, { status: 'declined', note: 'A short recovery is covered by the temporary help list instead.' })).body?.status === 'declined');
    ok('The resident was told at each step', Number((await one(`SELECT count(*) AS n FROM property.notification_message WHERE customer_id=$1 AND link_screen IN ('MyAnimals','AssistedBins')`, [cA])).n) >= 4);

    /* ===================================================================== */
    section('4. Mobility parking bays and the preschool waitlist');
    const types = (await G('/api/permits/types')).body;
    const mob = types.find((t) => t.code === 'MOBILITY_BAY');
    ok('A mobility parking bay is an approval type, switched off with no fee, asking for the permit details', !!mob && mob.isActive === false && Number(mob.defaultFee) === 0 && (await G(`/api/permits/types/${mob.id}/fields`)).body.some((f) => f.code === 'mobility_permit_number' && f.required));
    await P('/api/permits/types', { ...mob, isActive: true });
    ok('Once switched on it is offered in the app', (await RA('GET', '/api/portal/permit-types')).body.some((t) => t.id === mob.id));
    const vp = read(path.join(API, 'portal', 'portal.controller.ts'));
    ok('Programs already take a waitlist and offers in the app, which is the preschool waitlist', /program-registrations\/:id\/accept/.test(vp) && /waitlist/i.test(read(path.join(API, 'portal', 'portal.service.ts'))));

    /* ===================================================================== */
    section('4b. The staff side, end to end');
    ok('Staff read the settings and open a request', (await G('/api/animal-requests/rules')).body.length === 1 && (await G('/api/assisted-bins/rules')).body.length === 1 && (await G(`/api/animal-requests/${mc.body.id}`)).body?.status === 'completed' && (await G(`/api/assisted-bins/${ab.body.id}`)).body?.status === 'ended' && (await G('/api/assisted-bins')).body.length === 2);
    const sq = await P(`/api/animal-requests/animals/${tom}`, { kind: 'change_address', newAddress: '9 Example Lane' });
    ok('Staff record a change told at the counter, and withdraw it', sq.status < 300 && (await P(`/api/animal-requests/${sq.body.id}/withdraw`, {})).body?.status === 'withdrawn', msgOf(sq));
    const ab3 = await P('/api/assisted-bins', { propertyId: otherProp, applicantName: 'Another household', reason: 'Both residents use wheelchairs.' });
    ok('…and withdraw an assisted service at the household\'s request', (await P(`/api/assisted-bins/${ab3.body.id}/withdraw`, {})).body?.status === 'withdrawn');

    /* ===================================================================== */
    section('5. The menu, permissions, erasure, security, the stamp and the wording');
    const ctl = read(path.join(API, 'resident-services', 'resident-services.controller.ts'));
    ok('Each lives under its existing module: animals and waste', /@Controller\('api\/animal-requests'\)\n@PermModule\('animals'\)/.test(ctl) && /@Controller\('api\/assisted-bins'\)\n@PermModule\('waste'\)/.test(ctl));
    ok('The renewal window needs animals.config', /@RequirePermission\('animals\.config'\) @Put\('rules\/:code'\)/.test(ctl));
    const svc = read(path.join(API, 'resident-services', 'resident-services.service.ts'));
    ok('A transfer and a renewal go through the Animals module, not around it', /this\.animals\.transfer\(/.test(svc) && /this\.animals\.renewPermit\(/.test(svc) && !/INSERT INTO property\.animal_registration/.test(svc));
    const aw = read(path.join(WEB, 'AnimalsWorkspace.tsx')), ww = read(path.join(WEB, 'WasteWorkspace.tsx'));
    ok('No new menu heading: tabs of Companion Animals and Waste', /label: 'Changes from the App'/.test(aw) && /label: 'Assisted Bin Services'/.test(ww));
    const menuRows = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
    ok('…and the menu record knows them', ['animals:changes', 'waste:assisted'].every((k) => menuRows.some((r) => r.key === k)));
    ok('No new resident module: the animal screens and Waste Bookings carry them', /AnimalChangesPanel/.test(read(path.join(MOB, 'screens', 'MyAnimalScreen.tsx'))) && /AnimalTransfersPanel/.test(read(path.join(MOB, 'screens', 'MyAnimalsScreen.tsx'))) && /navigate\('AssistedBins'\)/.test(read(path.join(MOB, 'screens', 'WasteBookingsScreen.tsx'))));
    const erasure = read(path.join(API, 'privacy', 'erasure.plan.ts'));
    ok('The erasure plan classifies both new tables', ['animal_request', 'waste_assisted_service'].every((t2) => new RegExp(`entity: 'property\\.${t2}'`).test(erasure)));
    const sec = read(path.join(__dirname, 'securitytest.js'));
    ok('The security suite drives the resident routes', ['/api/portal/animals/:id/requests', '/api/portal/animal-requests/:id/accept', '/api/portal/animals/:id/permit-renewal', '/api/portal/assisted-bins/:id/withdraw'].every((p) => sec.includes(`p: '${p}', how: 'idor'`)));
    ok('The two resident app folders are identical for the new screens', ['AnimalChangesPanel.tsx', 'AnimalTransfersPanel.tsx', 'AssistedBinsScreen.tsx'].every((f) => read(path.join(MOB, 'screens', f)) === read(path.join(MOB2, 'screens', f))));
    const cov = read(path.join(ROOT, 'docs', 'lgerp-resident-forms-coverage.md'));
    ok('The forms coverage record has nothing left to build', (cov.match(/^\|.*\| Done \(21d\) \|$/gm) || []).length === 7 && !/\| 21[a-d] \|/.test(cov));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-21d', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    ok('What\'s New records this delivery', wn.includes('animals and other services: build crm-2026-11-21d'));
    const words = [read(path.join(WEB, 'ResidentServices.tsx')), ...['AnimalChangesPanel.tsx', 'AnimalTransfersPanel.tsx', 'AssistedBinsScreen.tsx'].map((f) => read(path.join(MOB, 'screens', f))), svc, read(path.join(__dirname, 'migrations', '0486_animals_bins_mobility_21d.sql')), cov, wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
