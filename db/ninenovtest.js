/* =============================================================================
 * LGERP: the 9 November delivery.
 *
 *   1. Email that the background sender refused while the settings screen said
 *      it was set up: one database answering to two council codes, and a
 *      stored secret sealed under one of them. Plus the refused emails named,
 *      and sent again on request.
 *   2. TechnologyOne under Administration, Integrations.
 *   3. The staff testing notes: one request form for both doors, a combo box
 *      and "What is your expected result?" on feedback, configurable waste
 *      placement choices, each property's allowance of bookings per calendar
 *      year with the oversized rule, the ABN lookup, and the licence block.
 *   4. The styling migration, packages S1 and S2: the token stylesheet, ui.ts
 *      pointing at it, states, print and the breakpoints.
 *
 * Builds and drops its own throwaway database.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const TEST_DB = 'lgerp_ninenovtest';
const PORT = 4351;
const ABR_PORT = 4352;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'apps', 'web', 'src');
const MOB = path.join(ROOT, 'apps', 'mobile', 'src');
const read = (p) => fs.readFileSync(p, 'utf8');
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

/* A stand-in for the Australian Business Register's JSON service, answering
   the two calls the product makes, in the register's JSONP shape. */
const abrHits = [];
const abr = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  abrHits.push(u.pathname + '?' + u.searchParams.toString());
  const cb = u.searchParams.get('callback') || 'c';
  let body;
  if (u.searchParams.get('guid') !== '11111111-2222-3333-4444-555555555555') body = { Message: 'The GUID entered is not recognised as a Registered Party' };
  else if (/AbnDetails/.test(u.pathname)) {
    body = u.searchParams.get('abn') === '51824753556'
      ? { Abn: '51824753556', AbnStatus: 'Active', EntityName: 'AUSTRALIAN TAXATION OFFICE', BusinessName: ['ATO Shopfront'], Gst: null, AddressState: 'ACT', AddressPostcode: '2600', Message: '' }
      : { Abn: '', Message: 'No records found' };
    if (body.Message === '') delete body.Message;
  } else if (/MatchingNames/.test(u.pathname)) {
    body = { Names: [{ Abn: '51824753556', Name: 'AUSTRALIAN TAXATION OFFICE', NameType: 'Entity Name', State: 'ACT', Postcode: '2600', Score: 100, IsCurrent: true }] };
  } else body = { Message: 'unknown' };
  res.writeHead(200, { 'Content-Type': 'text/javascript' });
  res.end(`${cb}(${JSON.stringify(body)})`);
});

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { abr.close(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP 9 November self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  await new Promise((r) => abr.listen(ABR_PORT, '127.0.0.1', r));
  /* TWO CODES, ONE DATABASE, as on the live server (BTC and DEMO). */
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }, { code: 'BTC', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false', LGERP_ABR_BASE: `http://127.0.0.1:${ABR_PORT}/json` }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const val = async (q, p = []) => { const r = await one(q, p); return r ? Object.values(r)[0] : null; };
    const staff = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!staff);

    /* ===================================================================== */
    section('1. Email: one database under two council codes');
    {
      // The secret is sealed under DEMO through the settings screen…
      let r = await api('PATCH', '/api/email/settings', { provider: 'graph', tenantId: 't-1', clientId: 'c-1', clientSecret: 'graph-secret-xyz', senderUpn: 'notices@council.example', fromEmail: 'notices@council.example', fromName: 'Council' }, staff);
      ok('The Graph app registration saves', r.status < 300 && r.body?.hasClientSecret === true, msgOf(r));
      // …and read back the way the background sender running for the OTHER code reads it.
      process.env.TENANT_REGISTRY = registry;
      const { TenantService } = require(path.join(ROOT, 'apps', 'api', 'dist', 'database', 'tenant.service.js'));
      const { secrets, SECRET } = require(path.join(ROOT, 'apps', 'api', 'dist', 'identity', 'secret-store.js'));
      const tenant = new TenantService();
      const rowId = await val(`SELECT id::text FROM platform.council LIMIT 1`);
      const stored = await val(`SELECT settings->'email'->>'clientSecret' FROM platform.council LIMIT 1`);
      ok('…and it is stored sealed, not as typed', !!stored && stored !== 'graph-secret-xyz');
      ok('The two codes are known to be one council', JSON.stringify(tenant.aliasesOf('BTC')) === '["DEMO"]' && JSON.stringify(tenant.aliasesOf('DEMO')) === '["BTC"]');
      const asBtc = await secrets.readOrNull(tenant, 'BTC', SECRET.emailClientSecret('BTC', rowId), stored);
      ok('The sender running under BTC can read a secret saved under DEMO (it was refused with "Email isn’t set up yet")', asBtc === 'graph-secret-xyz', String(asBtc));
      const asDemo = await secrets.readOrNull(tenant, 'DEMO', SECRET.emailClientSecret('DEMO', rowId), stored);
      ok('…and under DEMO, as before', asDemo === 'graph-secret-xyz');
      // A code on a different database is never tried.
      const other = new URL(testUrl.toString()); other.pathname = '/lgerp_not_this_one';
      process.env.TENANT_REGISTRY = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }, { code: 'ELSE', connectionString: other.toString() }]);
      const t2 = new TenantService();
      ok('A code on another database is not treated as the same council', t2.aliasesOf('ELSE').length === 0 && t2.aliasesOf('DEMO').length === 0);
      await tenant.onModuleDestroy?.(); await t2.onModuleDestroy?.();

      // The refused emails are named and can be sent again.
      await tdb.query(`INSERT INTO platform.job (queue, payload, status, attempts, max_attempts, last_error, finished_at)
                       VALUES ('email', $1::jsonb, 'failed', 5, 5, 'Email isn’t set up yet.', now() - interval '1 hour')`,
        [JSON.stringify({ msg: { to: 'resident@example.com', subject: 'Your booking is confirmed', html: '<p>x</p>' } })]);
      r = await api('GET', '/api/email/activity', null, staff);
      const ev = (r.body?.events || []).find((e) => e.subject === 'Your booking is confirmed');
      ok('A refused queued email now says who it was for and what it was', !!ev && ev.to === 'resident@example.com', JSON.stringify(ev || {}).slice(0, 160));
      ok('…and the screen is told how many can be sent again', r.body?.retryable === 1, String(r.body?.retryable));
      r = await api('POST', '/api/email/retry-failed', {}, staff);
      ok('Sending them again is refused while email is switched off, because they would only be refused again', r.status === 400, msgOf(r));
      await api('PATCH', '/api/email/settings', { enabled: true }, staff);
      r = await api('POST', '/api/email/retry-failed', {}, staff);
      ok('Once it is on, the refused email goes back in the queue', r.status < 300 && r.body?.requeued === 1, msgOf(r));
      ok('…as a fresh job for the background sender', (await val(`SELECT status FROM platform.job WHERE payload#>>'{msg,subject}'='Your booking is confirmed'`)) === 'queued');
      await api('PATCH', '/api/email/settings', { enabled: false }, staff);
      const svc = read(path.join(ROOT, 'apps', 'api', 'src', 'email', 'email.service.ts'));
      ok('No message points at "Administration → GIS Integration → Email" any more', !/GIS Integration → Email/.test(svc) && /Integrations → All Integrations → Email account/.test(svc));
    }

    /* ===================================================================== */
    section('2. TechnologyOne sits with the other integrations');
    {
      const wsSrc = read(path.join(WEB, 'ContributionsWorkspace.tsx'));
      const tabs = wsSrc.slice(wsSrc.indexOf('export const CONTRIB_TABS'), wsSrc.indexOf('];', wsSrc.indexOf('export const CONTRIB_TABS')));
      ok('TechnologyOne is not on the Developer Contributions menu', !/key: 'technologyone'/.test(tabs));
      const app = read(path.join(WEB, 'App.tsx'));
      const integ = app.slice(app.indexOf("sub: 'Integrations'"), app.indexOf("sub: 'Integrations'") + 1400);
      ok('…it is under Administration, Integrations', /key: 'technologyone', label: 'TechnologyOne'/.test(integ));
      ok('…and opens the same panel, with the same permission', /nav === 'technologyone' && \(can\('planning.view'\)/.test(app) && /tab="technologyone"/.test(app));
      const dir = (await api('GET', '/api/integration/directory', null, staff)).body || [];
      const t1 = dir.find((d) => d.key === 't1');
      ok('All Integrations opens TechnologyOne there', t1?.open?.nav === 'technologyone', JSON.stringify(t1?.open));
      ok('ABN Lookup is listed with the integrations', !!dir.find((d) => d.key === 'abr' && d.panel === 'abr'));
    }

    /* ===================================================================== */
    section('3a. Feedback: a combo box and the expected result');
    {
      const cats = (await api('GET', '/api/complaints/config', null, staff)).body;
      let r = await api('POST', '/api/complaints', { kind: 'complaint', subject: 'Bin missed', description: 'Three weeks running.', expectedResult: 'Collect it this week and fix the run sheet.' }, staff);
      ok('A complaint saves with the expected result', r.status < 300 && !!r.body?.id, msgOf(r));
      const got = (await api('GET', `/api/complaints/${r.body.id}`, null, staff)).body;
      ok('…and the officer reads it back', got?.expectedResult === 'Collect it this week and fix the run sheet.', String(got?.expectedResult));
      await api('POST', '/api/portal/register', { email: 'ninenov@example.com', password: 'nine-Nov-2026', firstName: 'Nina', lastName: 'Novak' });
      const rtok = (await api('POST', '/api/portal/login', { email: 'ninenov@example.com', password: 'nine-Nov-2026' })).body?.token;
      r = await api('POST', '/api/portal/complaints', { kind: 'suggestion', subject: 'A crossing', description: 'Outside the school.', expectedResult: 'A pedestrian crossing.' }, rtok);
      ok('A resident sends a suggestion with the expected result', r.status < 300, msgOf(r));
      const mine = (await api('GET', `/api/portal/complaints/${r.body?.id}`, null, rtok)).body;
      ok('…and sees it on their own copy', mine?.expectedResult === 'A pedestrian crossing.', String(mine?.expectedResult));
      const scr = read(path.join(MOB, 'screens', 'NewComplaintScreen.tsx'));
      ok('“What it is about” is a combo box, not a column of cards', /<Select title="What it is about"/.test(scr) && !/accessibilityRole="radio"/.test(scr));
      ok('The form asks “What is your expected result?”', /What is your expected result\?/.test(scr));
      void cats;
    }

    section('3b. One request form for both doors');
    {
      const sr = read(path.join(MOB, 'screens', 'NewServiceRequestScreen.tsx'));
      ok('“Create a Request” draws the same form as “Describe it and we’ll sort it”', !/\{!startWithAi && pickers\}/.test(sr) && !/\{startWithAi && \(\s*<View style=\{styles\.hero\}>/.test(sr) && /title="Describe your request"/.test(sr));
    }

    /* ===================================================================== */
    section('3c. Waste: placement choices, the property allowance and the oversized rule');
    {
      const year = new Date().getUTCFullYear();
      const prop = await val(`SELECT id::text FROM property.property ORDER BY created_at LIMIT 1`);
      const cust = await val(`SELECT id::text FROM property.customer ORDER BY created_at LIMIT 1`);
      const bulky = await val(`SELECT id::text FROM property.waste_booking_type WHERE code='WT_BULKY'`);
      await tdb.query(`UPDATE property.waste_booking SET status='cancelled' WHERE property_id=$1`, [prop]);
      let r = await api('POST', '/api/waste/year-config', { year, propertyEntitlement: 3, oversizedRule: true, oversizedItem: 'Mattress', oversizedMinQty: 2, oversizedCountsAs: 2 }, staff);
      ok('The council sets three bookings per property for the year, and the mattress rule', r.status < 300, msgOf(r));
      const cfg = ((await api('GET', '/api/waste/year-config', null, staff)).body || []).find((c) => c.year === year);
      ok('…and reads them back', cfg?.propertyEntitlement === 3 && cfg?.oversizedRule === true && cfg?.oversizedItem === 'Mattress' && cfg?.oversizedCountsAs === 2, JSON.stringify(cfg || {}).slice(0, 200));
      r = await api('POST', '/api/waste/year-config', { year, propertyEntitlement: -1 }, staff);
      ok('A negative allowance is refused', r.status === 400, msgOf(r));
      const intake = { kerb_location: 'Front kerb' };
      const book = (items, extra = {}) => api('POST', '/api/waste/bookings', { typeId: bulky, customerId: cust, propertyId: prop, items, intakeData: intake, ...extra }, staff);
      r = await book([{ description: 'Sofa', quantity: 1 }]);
      ok('A first booking is taken', r.status < 300, msgOf(r));
      r = await book([{ description: 'Mattress', quantity: 2 }]);
      ok('Two mattresses are taken as one oversized booking', r.status < 300, msgOf(r));
      const ov = await one(`SELECT entitlement_units, oversized FROM property.waste_booking WHERE property_id=$1 AND status<>'cancelled' ORDER BY created_at DESC LIMIT 1`, [prop]);
      ok('…which uses two of the year’s bookings and is marked oversized for the crew', ov?.entitlement_units === 2 && ov?.oversized === true, JSON.stringify(ov));
      const ent = (await api('GET', `/api/waste/entitlement?typeId=${bulky}&propertyId=${prop}`, null, staff)).body;
      ok('The booking form is told the property has used 3 of 3', ent?.property?.limit === 3 && ent?.property?.used === 3 && ent?.property?.remaining === 0, JSON.stringify(ent?.property || {}));
      r = await book([{ description: 'Fridge', quantity: 1 }]);
      ok('A fourth is refused, saying the property has reached the maximum', r.status === 400 && /reached the maximum number of bookings/.test(msgOf(r)), msgOf(r));
      r = await book([{ description: 'Fridge', quantity: 1 }], { asDraft: true });
      ok('A draft is kept, because a draft uses nothing', r.status < 300, msgOf(r));
      const draftId = r.body?.id;
      r = await api('POST', '/api/waste/bookings', { id: draftId, status: 'requested' }, staff);
      ok('…but confirming it is refused while the allowance is used', r.status === 400 && /maximum number of bookings/.test(msgOf(r)), `${r.status} ${msgOf(r)}`);
      await tdb.query(`UPDATE property.waste_booking SET status='cancelled' WHERE property_id=$1 AND entitlement_units=2`, [prop]);
      r = await book([{ description: 'Table', quantity: 1 }]);
      ok('A cancelled booking gives its allowance back', r.status < 300, msgOf(r));
      r = await book([{ description: 'Mattress', quantity: 3 }]);
      ok('With one booking left, an oversized booking (counts as two) is refused and says why', r.status === 400 && /oversized and counts as 2/.test(msgOf(r)), msgOf(r));
      r = await book([{ description: 'Mattress', quantity: 1 }]);
      ok('…and a single mattress is taken', r.status < 300, msgOf(r));
      await api('POST', '/api/waste/year-config', { year, propertyEntitlement: null }, staff);
      r = await book([{ description: 'Chair', quantity: 1 }]);
      ok('A blank allowance means no limit, as before', r.status < 300, msgOf(r));
      const days = (await api('GET', `/api/waste/bookable-days?from=${year}-01-01&to=${year}-12-31`, null, staff)).body?.days || [];
      ok('A full day is still not offered on the calendar', days.every((d) => !(d.configured && d.on && d.booked >= d.max) || d.bookable === false));
      const ww = read(path.join(WEB, 'WasteWorkspace.tsx'));
      ok('The booking type’s choices (where items are placed) are a list to edit, one per line', /<ChoiceList /.test(ww) && /Choices offered for/.test(fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'ChoiceList.tsx'), 'utf8')) && /\+ Add a choice/.test(fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'ChoiceList.tsx'), 'utf8')));
      ok('Annual Parameters sets the bookings per property and the oversized rule', /Each property may make/.test(ww) && /Count an oversized booking as more than one/.test(ww));
      const nw = read(path.join(MOB, 'screens', 'NewWasteBookingScreen.tsx'));
      ok('The resident app says how many bookings the property has left', /portal\.wasteAllowance\(/.test(nw) && /bookings left for this property/.test(nw));
    }

    /* ===================================================================== */
    section('3d. ABN Lookup and the licence block');
    {
      let r = await api('GET', '/api/abr/abn/51%20824%20753%20556', null, staff);
      ok('A valid ABN is recognised with no lookup switched on', r.body?.valid === true && r.body?.configured === false, JSON.stringify(r.body));
      r = await api('GET', '/api/abr/abn/51824753557', null, staff);
      ok('A mistyped ABN is caught by its check digit', r.body?.valid === false && /not a valid ABN/.test(r.body?.message || ''));
      ok('…and the register was not asked for either', abrHits.length === 0);
      r = await api('PATCH', '/api/abr/settings', { isActive: true }, staff);
      ok('Switching the lookup on with no GUID is refused', r.status === 400, msgOf(r));
      r = await api('PATCH', '/api/abr/settings', { guid: 'not-a-guid' }, staff);
      ok('A GUID in the wrong shape is refused', r.status === 400, msgOf(r));
      r = await api('PATCH', '/api/abr/settings', { guid: '11111111-2222-3333-4444-555555555555', isActive: true }, staff);
      ok('The GUID saves and the lookup switches on', r.status < 300 && r.body?.hasGuid && r.body?.isActive, msgOf(r));
      ok('…the GUID is never sent back', !JSON.stringify(r.body).includes('11111111-2222'));
      const sealed = await val(`SELECT guid FROM property.abr_config WHERE id=1`);
      ok('…and is stored sealed', !!sealed && !sealed.includes('11111111-2222'));
      r = await api('GET', '/api/abr/abn/51824753556', null, staff);
      ok('An ABN fills in the entity and trading names from the register', r.body?.found && r.body.entityName === 'AUSTRALIAN TAXATION OFFICE' && r.body.businessName === 'ATO Shopfront', JSON.stringify(r.body).slice(0, 200));
      r = await api('GET', '/api/abr/search?name=Australian%20Taxation', null, staff);
      ok('A company name finds its ABN', r.body?.results?.[0]?.abn === '51 824 753 556', JSON.stringify(r.body).slice(0, 200));
      await api('POST', '/api/portal/register', { email: 'abnres@example.com', password: 'abn-Res-2026', firstName: 'Abe', lastName: 'Bennett' });
      const rtok = (await api('POST', '/api/portal/login', { email: 'abnres@example.com', password: 'abn-Res-2026' })).body?.token;
      r = await api('GET', '/api/portal/abn/51824753556', null, rtok);
      ok('A signed-in resident can look their ABN up', r.body?.entityName === 'AUSTRALIAN TAXATION OFFICE', msgOf(r));
      r = await api('GET', '/api/portal/abn-search?name=Australian%20Taxation', null, rtok);
      ok('…and find it from the company name', r.body?.results?.[0]?.abn === '51 824 753 556', msgOf(r));
      const notMine = await val(`SELECT id::text FROM property.property ORDER BY created_at LIMIT 1`);
      r = await api('GET', `/api/portal/waste-allowance?propertyId=${notMine}`, null, rtok);
      ok('A resident cannot read the booking allowance of a property that is not on their account', r.status === 403, `${r.status} ${msgOf(r)}`);
      r = await api('GET', '/api/portal/abn/51824753556', null, null);
      ok('…and nobody signed out can', r.status === 401 || r.status === 403, String(r.status));
      r = await api('GET', '/api/abr/settings', null, rtok);
      ok('A resident cannot reach the staff settings', r.status === 401 || r.status === 403, String(r.status));
      const lab = await one(`SELECT (SELECT form_label FROM meta.field_definition fd JOIN meta.entity_definition e ON e.id=fd.entity_id WHERE e.code='customer' AND fd.code='drivers_licence_state') AS s,
                                    (SELECT form_label FROM meta.field_definition fd JOIN meta.entity_definition e ON e.id=fd.entity_id WHERE e.code='customer' AND fd.code='drivers_licence_expiry') AS x`);
      ok('The licence block has a State of issue and an Expiry date', lab?.s === 'State of issue' && lab?.x === 'Expiry date', JSON.stringify(lab));
      const acct = read(path.join(MOB, 'screens', 'AccountScreen.tsx'));
      ok('…shown with the licence number from the start, not only once a number is typed', /if \(licField && f\.code === licField\.code\) out\.push/.test(acct));
      ok('The ABN comes before the business or trading name', /\/\^abn\$\/i\.test\(f\.code\) && gstOn[\s\S]{0,700}Business or trading name/.test(acct));
      const cf = read(path.join(WEB, 'CustomerForm.tsx'));
      ok('…on the staff customer form too', cf.indexOf('<AbnField') > 0 && cf.indexOf('<AbnField') < cf.indexOf('label="Business / Trading Name"'));
    }

    /* ===================================================================== */
    section('4. Styling S1 and S2');
    {
      const styles = path.join(WEB, 'styles');
      const files = ['tokens.css', 'base.css', 'components.css', 'states.css', 'utilities.css', 'print.css'];
      ok('The six stylesheets exist', files.every((f) => fs.existsSync(path.join(styles, f))));
      const main = read(path.join(WEB, 'main.tsx'));
      ok('…imported once from main.tsx, tokens first', files.every((f) => main.includes(`import './styles/${f}';`)) && main.indexOf('tokens.css') < main.indexOf('base.css'));
      const tokens = read(path.join(styles, 'tokens.css'));
      const brandTs = read(path.join(WEB, 'brand.ts'));
      const muted = (brandTs.match(/export const MUTED_TEXT\s*=\s*'(#[0-9a-f]{6})'/i) || [])[1];
      ok('--lg-mut is the same grey as brand.ts MUTED_TEXT (one value, not two)', new RegExp(`--lg-mut:\\s*${muted}`, 'i').test(tokens), muted);
      ok('The brand family is NOT redeclared in tokens.css (index.html and applyBranding own it)', !/--lg-brand[\w-]*\s*:/.test(tokens.replace(/\/\*[\s\S]*?\*\//g, '')));
      for (const t of ['--lg-fs-xs: 11px', '--lg-fs-2xl: 22px', '--lg-sp-1: 4px', '--lg-sp-8: 32px', '--lg-r-sm: 4px', '--lg-r-md: 6px', '--lg-r-lg: 10px']) ok(`token ${t}`, tokens.includes(t));
      const ui = read(path.join(WEB, 'ui.ts'));
      ok('ui.ts INK, MUT, BD and FONT read the tokens', /export const INK = 'var\(--lg-ink(, #1f2430)?\)'/.test(ui) && /export const MUT = (`var\(--lg-mut, \$\{MUTED_TEXT\}\)`|'var\(--lg-mut\)')/.test(ui) && /export const BD = 'var\(--lg-bd(, #656b74)?\)'/.test(ui) && /export const FONT = 'var\(--lg-font,/.test(ui));
      ok('…and a chip handed a token still works out a readable pair', /var\\\(\\s\*\(--\[\\w-\]\+\)/.test(ui) || /getPropertyValue\(v\[1\]\)/.test(ui));
      ok('brandHex() is kept for maps, chips and print sheets', /export function brandHex/.test(ui));
      const bdToken = (tokens.match(/--lg-bd:\s*(#[0-9a-f]{6})/i) || [])[1];
      ok('--lg-bd matches the fallback in ui.ts', bdToken === '#656b74');
      const states = read(path.join(styles, 'states.css'));
      ok('states.css gives the lg- classes hover, active and disabled', /\.lg-btn:not\(:disabled\):hover/.test(states) && /\.lg-btn:not\(:disabled\):active/.test(states) && /\.lg-btn:disabled/.test(states));
      ok('…tabs and menu items get the focus ring', /\[role="tab"\], \[role="menuitem"\]/.test(states));
      ok('…and reduced motion is honoured', /prefers-reduced-motion: reduce/.test(states));
      const print = read(path.join(styles, 'print.css'));
      ok('print.css sets A4 and leaves out the menu, tabs, toolbars, filters and pager', /@page \{ size: A4/.test(print) && ['.lg-sidebar', '.lg-open-tabs', '.lg-toolbar', '.lg-pager', '.lg-filterrow'].every((c) => print.includes(c)));
      ok('…and a register prints every row with its header on each sheet', /\.lg-gridwrap \{ max-height: none !important; overflow: visible !important; \}/.test(print) && /display: table-header-group/.test(print));
      const util = read(path.join(styles, 'utilities.css'));
      ok('The three breakpoints are 640, 960 and 1240px', /max-width: 639\.98px/.test(util) && /max-width: 959\.98px/.test(util) && /min-width: 1240px/.test(util));
      ok('The shared register chrome carries the print hooks', /className="lg-filterrow[ "]/.test(read(path.join(WEB, 'GridChrome.tsx'))) && (read(path.join(WEB, 'DataGrid.tsx')).match(/data-noprint=""/g) || []).length >= 2);
      const idx = read(path.join(ROOT, 'apps', 'web', 'index.html'));
      ok('Fonts still load from index.html, from the build, with nothing fetched from outside', /@font-face/.test(idx) && !/fonts\.googleapis|https?:\/\/(?!www\.w3\.org)[^"' )]*\.(woff2?|ttf)/.test(idx));
      const allCss = files.map((f) => read(path.join(styles, f))).join('\n');
      ok('No stylesheet fetches anything from outside the council network', !/url\(\s*['"]?https?:/i.test(allCss) && !/@import/i.test(allCss));
      /* Below 960px the menu is a drawer behind a Menu button, never a block
         stacked above the screen (Gloria, 9 November). */
      const comp = read(path.join(styles, 'components.css'));
      const appSrc = read(path.join(WEB, 'App.tsx'));
      ok('Below 960px the menu is a drawer, not stacked above the screen', /@media \(max-width: 959\.98px\)[\s\S]*\.lg-sidebar \{[\s\S]*position: fixed !important[\s\S]*transform: translateX\(-100%\); visibility: hidden/.test(comp) && !/\.lg-sidebar \{ position: static/.test(idx));
      ok('…opened by a Menu button that says whether it is open and which menu it controls', /className="lg-menu-toggle" aria-expanded=\{navOpen\} aria-controls="lg-sidebar"/.test(appSrc) && /id="lg-sidebar"/.test(appSrc));
      ok('…the button is a 44px target and lives in its own navigation landmark, so an overlay never makes it inert', /\.lg-menu-toggle \{[\s\S]*min-height: 44px; min-width: 44px/.test(comp) && /<nav className="lg-mobilebar"/.test(appSrc));
      ok('…the screen behind an open menu is inert, Escape closes it, focus returns to the button, and choosing a screen closes it', /main\?\.setAttribute\('inert', ''\)/.test(appSrc) && /e\.key === 'Escape'/.test(appSrc) && /menuToggleRef\.current\?\.focus\(\)/.test(appSrc) && /useEffect\(\(\) => \{ setNavOpen\(false\);( applyPendingTheme\(\);)? \}, \[activeKey, viewKey\]\)/.test(appSrc));
      ok('…and the reflow rules use the 960px breakpoint', /@media \(max-width: 959\.98px\)/.test(idx) && !/@media \(max-width: 900px\)/.test(idx));
      ok('No SVG presentation attribute is handed a token reference', !/fill=\{MUT\}/.test(read(path.join(WEB, 'DashKit.tsx'))) && !/fill=\{MUT\}/.test(read(path.join(WEB, 'ProcessDiagram.tsx'))));
    }
  } catch (e) {
    fail++; fails.push('crashed: ' + e.message); console.error(e);
  }
  await cleanup(admin);
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) { console.log('Failed:\n  ' + fails.join('\n  ')); process.exit(1); }
})();
