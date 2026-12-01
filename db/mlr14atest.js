/* =============================================================================
 * LGERP build 14a: Changes for Claude v4 and the 13 November testing.
 *
 *   1. Possible duplicate customers: the report, "not the same customer", and
 *      merging the groups ticked into the record chosen to keep.
 *   2. Council services (Utilities, Registry & Enterprises since 15a): the pack, the
 *      council confirming a type before it is used, licences with terms and
 *      renewals, bookings with daily places, accounts with readings and a
 *      billing run, and the resident's own side.
 *   3. Venue bookings: the next booking first, a held-for-payment booking
 *      listed with the tentative holds, the multi-space booking checked before
 *      anything is booked and its fees shown whole.
 *   4. The staff screens from the 13 November list, checked in the source.
 *   5. The menu folders, the logo, the build stamp and the wording.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr14a-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr14atest';
const PORT = 4414;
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
  console.log('LGERP 14a self-test, building a throwaway test database…');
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
    section('1. Possible duplicate customers');
    const mk = async (n, name, email, mobile) => (await one(
      `INSERT INTO property.customer (customer_number, full_name, first_name, last_name, kind, email, mobile, is_active)
       VALUES ($1,$2,split_part($2,' ',1),split_part($2,' ',2),'person',$3,$4,true) RETURNING id`, [n, name, email, mobile])).id;
    const A = await mk('DUP0001', 'Dana Dupe', 'dana.dupe@example.test', '0400 111 222');
    const B = await mk('DUP0002', 'Dana Dupe', 'DANA.DUPE@example.test', '0400 333 444');
    const C = await mk('DUP0003', 'D Dupe', 'other@example.test', '+61 400 333 444');
    const D = await mk('DUP0004', 'Una Unique', 'una@example.test', '0499 999 999');
    const prop = await one(`SELECT id FROM property.property ORDER BY created_at LIMIT 1`);
    await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'occupier',true)`, [prop.id, C]);
    const rep = await G('/api/customers/duplicates/report');
    const grp = (rep.body?.groups || []).find((g) => g.customers.some((c) => c.id === A));
    ok('The report finds the records that share an email or a mobile, joined into one group', rep.status === 200 && !!grp && [A, B, C].every((id) => grp.customers.some((c) => c.id === id)), msgOf(rep));
    ok('…says why (the same email, the same mobile by its last nine digits)', grp && grp.reasons.includes('Same email address') && grp.reasons.includes('Same mobile number'), JSON.stringify(grp?.reasons));
    ok('…rates how alike they are, and leaves out a record that shares nothing', grp && grp.score >= 35 && !grp.customers.some((c) => c.id === D));
    ok('…and suggests keeping the record with the most attached to it', grp && grp.suggestedKeepId === C, String(grp?.suggestedKeepId));
    const high = await G('/api/customers/duplicates/report?minScore=99');
    ok('Asking for high likelihood only narrows the report', high.status === 200 && (high.body.groups || []).every((g) => g.score >= 99));
    const noTwo = await P('/api/customers/duplicates/not-duplicates', { ids: [A] });
    ok('"Not the same customer" needs at least two records', noTwo.status === 400 && /at least two/.test(msgOf(noTwo)));
    const nd = await P('/api/customers/duplicates/not-duplicates', { ids: [A, B], reason: 'Mother and daughter share an inbox' });
    ok('Saying two records are not the same customer is recorded once, in order', nd.status < 300 && nd.body.recorded === 1
      && Number((await one(`SELECT count(*) AS n FROM property.customer_not_duplicate WHERE first_id=LEAST($1::uuid,$2::uuid) AND second_id=GREATEST($1::uuid,$2::uuid)`, [A, B])).n) === 1);
    const again = await P('/api/customers/duplicates/not-duplicates', { ids: [B, A] });
    ok('…and saying it again, the other way round, adds nothing', again.status < 300 && again.body.recorded === 0);
    const rep2 = await G('/api/customers/duplicates/report');
    const g2 = (rep2.body?.groups || []).find((g) => g.customers.some((c) => c.id === B));
    ok('After that the pair is never joined again: A drops out, B and C stay together', !!g2 && !g2.customers.some((c) => c.id === A) && g2.customers.some((c) => c.id === C));
    const nothing = await P('/api/customers/duplicates/merge', { groups: [] });
    ok('Merging nothing is refused in a sentence', nothing.status === 400 && /Tick at least one group/.test(msgOf(nothing)));
    const noTok = await api('POST', '/api/customers/duplicates/merge', { groups: [{ survivorId: C, sourceIds: [B] }] });
    ok('…and merging needs a signed-in officer', noTok.status === 401 || noTok.status === 403);
    const mg = await P('/api/customers/duplicates/merge', { groups: [{ survivorId: C, sourceIds: [B] }, { survivorId: D, sourceIds: [] }] });
    ok('The ticked group merges into the record chosen to keep, and a group with nothing to merge says why', mg.status < 300 && mg.body.mergedGroups === 1 && mg.body.mergedRecords === 1
      && mg.body.results.some((r) => !r.ok && /Choose the record to keep/.test(r.error)), JSON.stringify(mg.body));
    ok('…the merged record is no longer active', (await one(`SELECT is_active FROM property.customer WHERE id=$1`, [B])).is_active === false);
    const rep3 = await G('/api/customers/duplicates/report');
    ok('…and the group is gone from the report', !(rep3.body?.groups || []).some((g) => g.customers.some((c) => c.id === B)));

    /* ===================================================================== */
    section('2. Council services');
    {
      const cat = read(path.join(API, 'config', 'modules.catalogue.ts'));
      ok('The module is a staff module and a resident module, each with its own switch', /key: 'councilsvc', side: 'staff'/.test(cat) && /key: 'council_services', side: 'resident'/.test(cat));
      const packs = await G(`/api/council-services/packs`);
      const nf = (packs.body || []).find((p) => p.code === 'norfolk');
      ok('One service pack is offered (15a: the Lockhart pack was withdrawn), read off the council\'s own website', packs.status === 200 && packs.body.length === 1 && nf && /council's website/.test(nf.source));
      ok('…holding electricity, telephone and internet, liquor, registry and licensing, cargo and the airport',
        ['Electricity Supply Account (metered)', 'Telephone and Internet Service Account'].every((n) => nf.names.some((x) => x.name === n)));
      const load1 = await P(`/api/council-services/packs/norfolk/load`, {});
      ok('Loading the pack adds every one of its services', load1.status < 300 && load1.body.added === nf.types, JSON.stringify(load1.body));
      const load2 = await P(`/api/council-services/packs/norfolk/load`, {});
      ok('…loading it again adds nothing and leaves the council\'s own changes alone', load2.status < 300 && load2.body.added === 0 && load2.body.alreadyThere === nf.types);
      const bad = await P(`/api/council-services/packs/atlantis/load`, {});
      ok('…and a pack that does not exist is refused', bad.status === 404);
      const packTypes = (await G(`/api/council-services/types`)).body || [];
      ok('Every loaded service arrives unconfirmed, with no fee, and says what the council must check', packTypes.length === nf.types && packTypes.every((t) => !t.confirmed && t.feeAmount == null && t.checkNote && t.checkNote.length > 20));
      /* The services the checks below exercise (a season pass, a road permit, a
         bus with seats each day, a membership not offered) were in the Lockhart
         pack until 15a. The shapes are what is tested, so the test adds them as
         a council would, on the Service Types screen. */
      const yesQ = (key, label) => ({ key, label, type: 'yesno' });
      for (const body of [
        { code: 'LSC-POOLPASS', name: 'Swimming pool season pass', category: 'Recreation and pools', kind: 'membership', numberPrefix: 'POOL', requiresApproval: false, residentOnline: true, termMonths: 6, feeLabel: 'Season pass', checkNote: 'Confirm the pass prices for each kind of pass and the dates of the season.',
          fields: [{ key: 'pool', label: 'Pool', type: 'select', options: ['Lockhart', 'The Rock'], required: true }, { key: 'pass', label: 'Pass', type: 'select', options: ['Adult', 'Child', 'Family', 'Concession'], required: true }, { key: 'holders', label: 'Names of everyone on the pass', type: 'textarea', required: true }] },
        { code: 'LSC-ROADOPEN', name: 'Road opening permit', category: 'Roads and traffic', kind: 'licence', numberPrefix: 'ROP', requiresApproval: true, residentOnline: true, termMonths: 3, feeLabel: 'Permit and restoration fee', checkNote: 'Confirm the fee and restoration charges.',
          fields: [{ key: 'location', label: 'Location of the works', type: 'text', required: true }, { key: 'purpose', label: 'What the works are', type: 'textarea', required: true }, { key: 'from', label: 'Start date', type: 'date', required: true }, { key: 'to', label: 'Finish date', type: 'date', required: true }, yesQ('tcp', 'A traffic control plan is attached')] },
        { code: 'LSC-BUS', name: 'Community services bus seat', category: 'Community services', kind: 'booking', numberPrefix: 'BUS', requiresApproval: false, residentOnline: true, unitLabel: 'seat', feeLabel: 'Fare per seat', checkNote: 'Confirm the fares and the seats on the bus.',
          fields: [{ key: 'pickup', label: 'Pick-up address', type: 'text', required: true }, { key: 'destination', label: 'Going to', type: 'text', required: true }, yesQ('return', 'Return trip needed')] },
        { code: 'LSC-LIBRARY', name: 'Library membership', category: 'Library and information', kind: 'membership', numberPrefix: 'LIB', requiresApproval: false, residentOnline: true, termMonths: 36, checkNote: 'Confirm the branches and the membership term.',
          fields: [{ key: 'branch', label: 'Library', type: 'select', options: ['Lockhart', 'The Rock'], required: true }] },
      ]) { const made = await P(`/api/council-services/types`, body); if (made.status >= 300) console.log('could not add', body.code, msgOf(made)); }
      const types = (await G(`/api/council-services/types`)).body || [];
      const T = (codeName) => types.find((t) => t.code === codeName);
      const cust = (await one(`SELECT id FROM property.customer WHERE is_active AND customer_number LIKE 'C%' ORDER BY created_at LIMIT 1`)) || { id: D };
      const early = await P(`/api/council-services/records`, { typeId: T('LSC-POOLPASS').id, customerId: cust.id, details: { pool: 'Lockhart', pass: 'Family', holders: 'The Citizens' } });
      ok('Nothing can be lodged against a service the council has not confirmed', early.status === 400 && /not been confirmed/.test(msgOf(early)), msgOf(early));

      const pool = T('LSC-POOLPASS');
      const upd = await PUT(`/api/council-services/types/${pool.id}`, { ...pool, feeAmount: 120, feeTaxable: true });
      ok('The council sets the fee', upd.status < 300, msgOf(upd));
      const conf = await P(`/api/council-services/types/${pool.id}/confirm`, {});
      ok('…and confirms the service', conf.status < 300 && conf.body.confirmed === true);
      const miss = await P(`/api/council-services/records`, { typeId: pool.id, customerId: cust.id, details: { pool: 'Lockhart' } });
      ok('A required question left empty is named', miss.status === 400 && /“Pass” is required/.test(msgOf(miss)), msgOf(miss));
      const wrong = await P(`/api/council-services/records`, { typeId: pool.id, customerId: cust.id, details: { pool: 'Atlantis', pass: 'Family', holders: 'x' } });
      ok('…and an answer that is not one of the choices is refused', wrong.status === 400 && /Choose one of the answers/.test(msgOf(wrong)));
      const rec = await P(`/api/council-services/records`, { typeId: pool.id, customerId: cust.id, details: { pool: 'Lockhart', pass: 'Family', holders: 'The Citizens' } });
      ok('A season pass, which needs no decision, is live straight away with its own reference', rec.status < 300 && rec.body.status === 'active' && /^POOL-\d+$/.test(rec.body.reference), JSON.stringify(rec.body));
      const r1 = (await G(`/api/council-services/records/${rec.body.id}`)).body;
      ok('…runs for its term (six months, ending the day before)', r1.startsOn === plusDays(0) && !!r1.expiresOn && r1.expiresOn > plusDays(170) && r1.expiresOn < plusDays(190), `${r1.startsOn} to ${r1.expiresOn}`);
      ok('…and its fee is raised on the customer\'s own account, GST included', !!r1.feeInvoiceId && Math.abs(Number(r1.invoiceTotal) - 120) < 0.02, `${r1.invoiceNumber} ${r1.invoiceTotal}`);
      const feeAgain = await P(`/api/council-services/records/${rec.body.id}/fee`, {});
      ok('…and is never raised twice', feeAgain.status < 300 && feeAgain.body.already === true);
      const cleared = await PUT(`/api/council-services/types/${pool.id}`, { ...pool, feeAmount: 130, feeTaxable: true });
      ok('Changing the fee of a confirmed service clears the confirmation until it is checked again', cleared.status < 300 && cleared.body.confirmationCleared === true
        && (await one(`SELECT confirmed_at FROM property.csvc_type WHERE id=$1`, [pool.id])).confirmed_at === null);
      await P(`/api/council-services/types/${pool.id}/confirm`, {});
      const ren = await P(`/api/council-services/records/${rec.body.id}/renew`, {});
      const rr = ren.status < 300 ? (await G(`/api/council-services/records/${ren.body.id}`)).body : null;
      ok('Renewing starts the next term the day after this one ends, with its own fee', !!rr && rr.status === 'active' && rr.startsOn > r1.expiresOn && Math.abs(Number(rr.invoiceTotal) - 130) < 0.02, msgOf(ren));

      // A road opening permit: decided by an officer.
      const rop = T('LSC-ROADOPEN');
      await PUT(`/api/council-services/types/${rop.id}`, { ...rop, feeAmount: 250, feeTaxable: false });
      await P(`/api/council-services/types/${rop.id}/confirm`, {});
      const app = await P(`/api/council-services/records`, { typeId: rop.id, customerId: cust.id, details: { location: 'Green Street', purpose: 'Water connection', from: plusDays(7), to: plusDays(9), tcp: 'Yes' } });
      ok('A road opening permit waits for a decision', app.status < 300 && app.body.status === 'applied');
      const dec0 = await P(`/api/council-services/records/${app.body.id}/decide`, { decision: 'decline' });
      ok('…declining needs a reason the applicant is told', dec0.status === 400 && /Say why/.test(msgOf(dec0)));
      const dec = await P(`/api/council-services/records/${app.body.id}/decide`, { decision: 'approve' });
      ok('…approving starts its three month term and raises its fee (no GST, as the council set it)', dec.status < 300 && dec.body.status === 'active' && !!dec.body.expiresOn && Math.abs(Number(dec.body.invoiceTotal) - 250) < 0.02, JSON.stringify({ s: dec.body?.status, t: dec.body?.invoiceTotal }));
      const dec2 = await P(`/api/council-services/records/${app.body.id}/decide`, { decision: 'approve' });
      ok('…and a decided application cannot be decided again', dec2.status === 400);
      const sus = await P(`/api/council-services/records/${app.body.id}/status`, { status: 'suspended', note: 'Works stopped' });
      ok('A live permit can be suspended', sus.status < 300 && sus.body.status === 'suspended');
      const badMove = await P(`/api/council-services/records/${app.body.id}/status`, { status: 'completed' });
      ok('…but a suspended one cannot be marked completed', badMove.status === 400);

      // The community bus: a booking with a number of places each day.
      const bus = T('LSC-BUS');
      await PUT(`/api/council-services/types/${bus.id}`, { ...bus, dailyCapacity: 12 });
      await P(`/api/council-services/types/${bus.id}/confirm`, {});
      const day = plusDays(3);
      const b1 = await P(`/api/council-services/records`, { typeId: bus.id, customerId: cust.id, bookedFor: day, quantity: 11, details: { pickup: '1 Green St', destination: 'Wagga Wagga' } });
      ok('Eleven seats on the community bus are booked', b1.status < 300 && b1.body.status === 'active', msgOf(b1));
      const b2 = await P(`/api/council-services/records`, { typeId: bus.id, customerId: cust.id, bookedFor: day, quantity: 2, details: { pickup: '1 Green St', destination: 'Wagga Wagga' } });
      ok('…two more, when one is left, are refused and the screen says how many are left', b2.status === 400 && /full on that date \(1 of 12 left\)/.test(msgOf(b2)), msgOf(b2));
      const b3 = await P(`/api/council-services/records`, { typeId: bus.id, customerId: cust.id, quantity: 1, details: { pickup: 'x', destination: 'y' } });
      ok('…and a booking with no date is refused', b3.status === 400 && /Choose the date/.test(msgOf(b3)));

      // Electricity: an account with meter readings and a billing run.
      const elec = ((await G(`/api/council-services/types`)).body || []).find((t) => t.code === 'NIRC-ELEC');
      const noFee = await P(`/api/council-services/types/${elec.id}/confirm`, {});
      ok('An account cannot be confirmed with no charge set', noFee.status === 400 && /Set the charge/.test(msgOf(noFee)));
      await PUT(`/api/council-services/types/${elec.id}`, { ...elec, feeAmount: 55, unitRate: 0.4, feeTaxable: false });
      await P(`/api/council-services/types/${elec.id}/confirm`, {});
      const acc = await P(`/api/council-services/records`, { typeId: elec.id, customerId: cust.id, details: { connection: 'Take over the account at a connected premises', occupancy: 'Owner', from: plusDays(-60), meter: 'M-1001', tariff: 'Domestic', solar: 'No' } });
      await P(`/api/council-services/records/${acc.body.id}/decide`, { decision: 'approve', startsOn: plusDays(-60) });
      const rd1 = await P(`/api/council-services/records/${acc.body.id}/readings`, { readOn: plusDays(-50), reading: 1000 });
      const rd2 = await P(`/api/council-services/records/${acc.body.id}/readings`, { readOn: plusDays(-1), reading: 1250 });
      ok('Two meter readings give the units used between them', rd1.status < 300 && rd2.status < 300 && rd2.body.readings[0].usage === 250, msgOf(rd2));
      const rdBack = await P(`/api/council-services/records/${acc.body.id}/readings`, { readOn: plusDays(0), reading: 900 });
      ok('…a reading lower than the last is refused unless the meter was replaced', rdBack.status === 400 && /meter was replaced/.test(msgOf(rdBack)));
      const pv = await P(`/api/council-services/runs/preview`, { typeId: elec.id, periodFrom: plusDays(-60), periodTo: plusDays(0) });
      const line = (pv.body?.lines || []).find((l) => l.recordId === acc.body.id);
      ok('The billing run preview charges the supply for the period plus each kWh used', pv.status < 300 && !!line && line.supply === 55 && line.usageCharge === 100 && line.amount === 155, JSON.stringify(line));
      const run = await P(`/api/council-services/runs`, { typeId: elec.id, periodFrom: plusDays(-60), periodTo: plusDays(0) });
      ok('…the run raises one invoice per account', run.status < 300 && run.body.accounts >= 1 && Math.abs(run.body.total - 155) < 0.02, JSON.stringify(run.body));
      const acc2 = (await G(`/api/council-services/records/${acc.body.id}`)).body;
      ok('…marks the readings billed and records the charge against the account', acc2.readings.every((r) => r.billed) && acc2.charges.length === 1 && acc2.charges[0].amount === 155);
      const twice = await P(`/api/council-services/runs`, { typeId: elec.id, periodFrom: plusDays(-60), periodTo: plusDays(0) });
      ok('…and a service is billed for a period once', twice.status === 400 && /already been billed/.test(msgOf(twice)), msgOf(twice));
      const runs = await G(`/api/council-services/runs`);
      ok('The runs so far are listed', runs.status === 200 && runs.body.some((r) => r.typeName === 'Electricity Supply Account (metered)'));
      const dash = await G(`/api/council-services/dashboard`);
      ok('The dashboard counts what is waiting, live and due, and the services not yet confirmed', dash.status === 200 && dash.body.active >= 3 && dash.body.unconfirmedTypes >= 2, JSON.stringify(dash.body));
      ok('Every write is attributed to the officer who made it', Number((await one(`SELECT count(*) AS n FROM audit.audit_log WHERE entity_table='csvc_record' AND changed_by IS NULL`)).n) === 0);
      await tdb.query(`UPDATE property.csvc_record SET expires_on = current_date + 5 WHERE id=$1`, [rec.body.id]);
      const due = await G(`/api/council-services/due?days=30`);
      ok('A season pass ending in five days is due for renewal', due.status === 200 && due.body.some((r) => r.id === rec.body.id));
      const list = await G(`/api/council-services/records?typeId=${pool.id}&status=active`);
      ok('The records filter by service and status', list.status === 200 && list.body.length >= 1 && list.body.every((r) => r.typeName === 'Swimming pool season pass' && r.status === 'active'));

      // A type added by the council itself.
      const own = await P(`/api/council-services/types`, { code: 'OWN-HALLKEY', name: 'Hall key bond', kind: 'licence', feeAmount: 50, fields: [{ key: 'hall', label: 'Hall', type: 'select', options: ['Lockhart', 'The Rock'], required: true }, { key: 'bad key!', label: '' }] });
      const ownT = own.status < 300 ? ((await G(`/api/council-services/types`)).body || []).find((t) => t.code === 'OWN-HALLKEY') : null;
      ok('The council can add a service of its own, and a question with no label is dropped', !!ownT && ownT.fields.length === 1 && ownT.fields[0].options.length === 2, msgOf(own));
      const dupCode = await P(`/api/council-services/types`, { code: 'OWN-HALLKEY', name: 'Again', kind: 'licence' });
      ok('…two services cannot share a code', dupCode.status === 400 && /already a service with the code/.test(msgOf(dupCode)));
      const noCycle = await P(`/api/council-services/types`, { code: 'OWN-X', name: 'X', kind: 'account' });
      ok('…and an account needs to say how often it is billed', noCycle.status === 400 && /how often/.test(msgOf(noCycle)));

      // The resident's own side.
      const c1 = cust.id, c2 = D;
      await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'svc.one@example.test', crypt('SvcOne1!', gen_salt('bf',10)), true, now()), ($2,'svc.two@example.test', crypt('SvcTwo1!', gen_salt('bf',10)), true, now())`, [c1, c2]);
      const r1t = (await api('POST', '/api/portal/login', { email: 'svc.one@example.test', password: 'SvcOne1!' })).body?.token;
      const r2t = (await api('POST', '/api/portal/login', { email: 'svc.two@example.test', password: 'SvcTwo1!' })).body?.token;
      ok('Two residents sign in to the app', !!r1t && !!r2t);
      const offered = await api('GET', '/api/portal/council-services/types', null, r1t);
      ok('The app offers only confirmed services the council lets residents apply for', offered.status === 200 && offered.body.some((t) => t.name === 'Swimming pool season pass') && !offered.body.some((t) => t.name === 'Library membership'), msgOf(offered));
      ok('…and nothing an officer alone should see (no check note, no revenue account, no pack)', offered.body.every((t) => !('checkNote' in t) && !('revenueAccount' in t) && !('pack' in t)));
      const av = await api('GET', `/api/portal/council-services/types/${bus.id}/availability`, null, r1t);
      ok('The bus shows the places left on each day, the booked day with one left', av.status === 200 && av.body.find((d) => d.date === day)?.left === 1, JSON.stringify(av.body?.slice(0, 4)));
      const avNo = await api('GET', `/api/portal/council-services/types/${T('LSC-LIBRARY').id}/availability`, null, r1t);
      ok('…and a service not offered in the app is not there at all', avNo.status === 404);
      const ap = await api('POST', '/api/portal/council-services/apply', { typeId: pool.id, customerId: c2, details: { pool: 'The Rock', pass: 'Adult', holders: 'Me' } }, r1t);
      ok('A resident applies for a pool pass in the app, always as themselves whatever the body says', ap.status < 300 && (await one(`SELECT customer_id, lodged_by FROM property.csvc_record WHERE id=$1`, [ap.body.id])).customer_id === c1, msgOf(ap));
      ok('…and it is recorded as lodged by the resident', (await one(`SELECT lodged_by FROM property.csvc_record WHERE id=$1`, [ap.body.id])).lodged_by === 'resident');
      const notOff = await api('POST', '/api/portal/council-services/apply', { typeId: T('LSC-LIBRARY').id, details: { branch: 'Lockhart' } }, r1t);
      ok('…a service the council has not confirmed cannot be applied for', notOff.status === 400);
      const past = await api('POST', '/api/portal/council-services/apply', { typeId: bus.id, bookedFor: plusDays(-2), quantity: 1, details: { pickup: 'x', destination: 'y' } }, r1t);
      ok('…nor a booking for a day already gone', past.status === 400 && /from today on/.test(msgOf(past)));
      const mine1 = await api('GET', '/api/portal/council-services/mine', null, r1t);
      const mine2 = await api('GET', '/api/portal/council-services/mine', null, r2t);
      ok('Each resident sees only their own services', mine1.status === 200 && mine1.body.some((m) => m.id === ap.body.id) && mine2.status === 200 && !mine2.body.some((m) => m.id === ap.body.id));
      ok('…with what is owing on each, to pay in My invoices', mine1.body.some((m) => m.invoiceNumber && m.invoiceBalance != null));
      const anon = await api('GET', '/api/portal/council-services/mine');
      ok('…and nobody signed out sees anyone\'s', anon.status === 401 || anon.status === 403);
    }

    /* ===================================================================== */
    section('3. Venue bookings');
    {
      const list = await G('/api/venue/bookings');
      const rows = list.body || [];
      const now = Date.now();
      const firstPast = rows.findIndex((r) => new Date(r.endAt).getTime() < now);
      const upcoming = firstPast < 0 ? rows : rows.slice(0, firstPast);
      const sorted = upcoming.every((r, i) => i === 0 || new Date(upcoming[i - 1].startAt) <= new Date(r.startAt));
      const pastAfter = firstPast < 0 || rows.slice(firstPast).every((r) => new Date(r.endAt).getTime() < now);
      ok('The bookings register lists the next booking first, then further out, then past bookings', list.status === 200 && sorted && pastAfter, `${upcoming.length} upcoming, ${rows.length} in all`);
      const vs = code(path.join(API, 'venue', 'venue.service.ts'));
      ok('…in one ORDER BY, the same for the staff register and the resident\'s list', /ORDER BY \(b\.end_at < now\(\)\) ASC, CASE WHEN b\.end_at >= now\(\) THEN b\.start_at END ASC, b\.start_at DESC/.test(vs));
      ok('A booking of several spaces checks every space before booking any, so nothing is booked and then cancelled', /const pre: any = await this\.quoteCart\(council, dto\)/.test(vs) && /Nothing has been booked/.test(vs));
      const ps = code(path.join(API, 'portal', 'portal.service.ts'));
      ok('…its fees screen shows every space\'s lines with the whole booking\'s total and balance', /SELECT cart_id AS "cartId" FROM property\.venue_booking WHERE id=\$1/.test(ps) && /label: `\$\{l\.label\} \(\$\{sp\.venue\}\)`/.test(ps));
      ok('…and a space released when the rest could not be booked is not listed as the resident\'s cancelled booking', /The multi-space booking % could not be completed/.test(ps));
      ok('A "pay within 2 hours" booking not yet paid is marked held for payment', /payment_option='within_2h' AND pay_by IS NOT NULL AND pay_by > now\(\)/.test(ps) && /b\.heldForPayment = held\.has\(b\.id\)/.test(ps));
      const vbs = code(path.join(MOB, 'screens', 'VenueBookingsScreen.tsx'));
      ok('…and the app lists it with the tentative holds', /b\.status === 'tentative' \|\| \(b as any\)\.heldForPayment === true/.test(vbs));
      const nvb = code(path.join(MOB, 'screens', 'NewVenueBookingScreen.tsx'));
      ok('The header back arrow steps back one step in the booking wizard instead of leaving it', (nvb.match(/onBack=\{back\}/g) || []).length === 3);
      ok('…the header honours that (Screen passes onBack to AppHeader)', /onBack \? onBack\(\) : nav\.goBack\(\)/.test(code(path.join(MOB, 'components', 'AppHeader.tsx'))) && /onBack=\{onBack\}/.test(code(path.join(MOB, 'components', 'Screen.tsx'))));
      ok('Every step shows the same three numbers: fees, refundable bond, total fee', /Refundable bond/.test(nvb) && /Total fee/.test(nvb) && /step === 'extras'\) previewFor\(\)/.test(nvb));
      ok('The two "later" options say how they differ in their first words', /Book now, pay within 2 hours/.test(nvb) && /not booked yet/.test(nvb) && !/Hold this booking while I decide/.test(nvb));
      const cal = code(path.join(MOB, 'components', 'Calendar.tsx'));
      ok('The year grid runs earliest first, and offers no past years where past dates cannot be chosen', /for \(let y = allowPast \? 1900 : thisYear; y <= thisYear \+ 30; y\+\+\)/.test(cal));
      ok('A child\'s date of birth says it is the date of birth', /Date of birth \(of the person you are registering\)/.test(code(path.join(MOB, 'screens', 'ProgramsScreens.tsx'))));
      const vw = code(path.join(WEB, 'VenueWorkspace.tsx'));
      ok('Staff: the Tentative tile opens the tentative holds, Halls and Parks open their own venues', /onGo\('bookings', \{ status: 'tentative' \}\)/.test(vw) && /onGo\('browse', \{ group: 'halls' \}\)/.test(vw) && /onGo\('browse', \{ group: 'parks' \}\)/.test(vw));
      ok('…Create a Booking opens the booking form, not the list', /onGo\('bookings', \{ create: true \}\)/.test(vw) && /if \(opts\?\.create\) \{ setBookFor\(\{\}\); return; \}/.test(vw));
      ok('…a master venue offers its bookable spaces to choose from', /venue\.isBookable === false && \(/.test(vw) && /v\.parentId === venue\.id && v\.isBookable !== false/.test(vw));
      ok('…copying fees from another venue says it is optional, and no standing "Still needed" line sits beside it', /If you would like to copy fees from another venue, select it here/.test(vw) && !/\{copyFeeForm\.whyDisabled\}/.test(vw) && !/\{copyForm\.whyDisabled\}/.test(vw));
      ok('…the map without the internet draws the venues on a plain plan with a short line; the technical reason sits folded away for IT, not in front of the officer', /function OfflinePlan/.test(vw) && /The street map is not available on this computer/.test(vw) && /<details className="lg-offline-plan__why"><summary>For your IT team<\/summary>\{LEAFLET_UNREACHABLE\}<\/details>/.test(vw));
      ok('…the week calendar has a New booking button and a + on each day', /\+ New booking/.test(vw) && /className="lg-cal-add"/.test(vw));
      ok('…the fee table says the bond is held, not charged, before the payment is taken', /Less the refundable bond \(held, not charged\)/.test(vw) && /Payable for the booking/.test(vw));
      ok('…and the one Excel export is the grid\'s own, with Received shown', !/function exportBookingsCsv/.test(vw) && /key: 'createdAt', label: 'Received', render: \(r\) => fmtDateTime\(r\.createdAt\) \}/.test(vw));
      const xl = await P('/api/export/table', { format: 'xlsx', title: 'Venue Bookings', columns: ['Reference', 'Start'], rows: [['VH0001', '13/11/2026, 10:00 am']] });
      ok('Excel exports size each column to what is in it, so dates are never "########"', xl.status < 300 && xl.body.filename.endsWith('.xlsx') && /Math\.max\(10, h\.length \+ 4, \.\.\.rows\.slice\(0, 500\)/.test(code(path.join(API, 'reporting', 'table-file.ts'))));
    }

    /* ===================================================================== */
    section('4. The other staff screens from the 13 November list');
    {
      ok('A list that floats over a form keeps the focus in its box, so a request type can be chosen and the list scrolled', /if \(!t\.closest\('input, textarea, select'\)\) e\.preventDefault\(\)/.test(code(path.join(WEB, 'FloatList.tsx'))));
      ok('The service requests dashboard opens the draft requests', /\{ label: 'Draft Requests', icon: 'file', onClick: \(\) => onGo\('drafts'\) \}/.test(code(path.join(WEB, 'ServiceRequestsWorkspace.tsx'))));
      const app = code(path.join(WEB, 'App.tsx'));
      ok('An open tab named with a short prefix (sr:, plan:) opens its module, not a blank page', /TAB_PREFIX: Record<string, string> = \{ sr: 'servicerequests', cr: 'councillorrequests', plan: 'planning', contrib: 'contributions', inf: 'infringements' \}/.test(app));
      ok('…and a tab is never named "..." while its screen loads', /\/\^\[\.\\u2026\\s\]\*\$\/\.test\(parts\[0\]\)/.test(app));
      ok('The customer opens beside the service request, and the request list stays', /const \{ openCustomer: openCustomerHere, customerDrawer \} = useCustomerOpener\(\)/.test(code(path.join(WEB, 'ServiceRequestsWorkspace.tsx'))));
      const css = read(path.join(WEB, 'styles', 'components.css'));
      ok('A drawer opens above the window it was opened from (Refer to another authority)', /\.lg-overlay\.lg-drawer-layer, \.lg-overlay-content\.lg-drawer-layer \{ z-index: 1000; \}/.test(css) && /lg-drawer-layer/.test(code(path.join(WEB, 'Drawer.tsx'))));
      ok('Certificate buttons wrap in a narrow panel instead of running off it', /lg-cert-actions/.test(code(path.join(WEB, 'CertificatesPanel.tsx'))) && /\.lg-cert-actions \{ white-space: normal;/.test(css));
      ok('The sundry debt on the customer 360 view opens onto the invoices it is made of', /openInvoices/.test(code(path.join(API, 'customers', 'customers.service.ts'))) && /See what it is for/.test(code(path.join(WEB, 'CustomerView.tsx'))));
      const pd = code(path.join(WEB, 'PropertyDrawer.tsx'));
      ok('A property\'s Details stay where they were while another tab is open, and the tab says they are not saved', /<div hidden=\{tab !== 'Details'\}>/.test(pd) && /\(not saved\)/.test(pd));
      ok('The knowledge base Favourites button sits in the title bar', /<ScreenTitleBar \{\.\.\.moduleHeader\('Knowledge Base', label\)\}><KbQuickFavorites \/><\/ScreenTitleBar>/.test(code(path.join(WEB, 'KbWorkspace.tsx'))) && !/KbQuickFavorites/.test(app));
    }

    /* ===================================================================== */
    section('5. The menu, the logo, the wording');
    {
      const app = code(path.join(WEB, 'App.tsx'));
      ok('Every menu section keeps its everyday screens first and its upkeep in two folders', /const SETUP_FOLDER = 'Setup and Maintenance', PROC_FOLDER = 'Processing';/.test(app) && /const split = splitByUse\(label, arrIn\);/.test(app));
      /* Build 59 (Changes v19): every folder starts closed now, not only these two. */
      ok('…the folders start closed', (app.match(/const gOpen = searching \|\| open\[gk\] === true;/g) || []).length === 2);
      ok('…the module sections split their sub-modules the same way', /const sp = splitByUse\(g\.sub, g\.items\);/.test(app));
      ok('The footer shows iConciergeCRM as a picture, not typed words', /src="\/brand\/iconciergecrm-white\.svg" alt="iConciergeCRM"/.test(app) && fs.existsSync(path.join(ROOT, 'apps', 'web', 'public', 'brand', 'iconciergecrm-white.svg')));
      const br = code(path.join(WEB, 'branding.tsx'));
      ok('The council logo is centred by what is drawn: its empty margin is trimmed', /setTrimmed\(out\.toDataURL\('image\/png'\)\)/.test(br) && /src=\{trimmed \|\| src\}/.test(br));
      const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
      // Later builds move the stamp on; this delivery stays recorded.
      ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-14a', ver);
      const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
      ok('What\'s New records this delivery', /Latest update/.test(wn) && wn.indexOf('crm-2026-11-14a') > -1);
      const doc = read(path.join(ROOT, 'docs', 'lgerp-council-services.md'));
      ok('The council services document maps every service of both councils to where it is handled', /Lockhart Shire Council/.test(doc) && /Norfolk Island Regional Council/.test(doc) && /Rawson Hall/.test(doc) && /Magnolia Lodge/.test(doc));
      const words = [read(path.join(WEB, 'CouncilServicesWorkspace.tsx')), read(path.join(WEB, 'DuplicateCustomers.tsx')), read(path.join(MOB, 'screens', 'CouncilServicesScreen.tsx')), doc, wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update', wn.indexOf('## Latest update') + 10))].join('\n');
      ok('No long dashes in the new screens, the document or What\'s New', !/[–—]/.test(words));
      ok('The two resident app folders are identical for the new screen', read(path.join(MOB, 'screens', 'CouncilServicesScreen.tsx')) === read(path.join(MOB2, 'screens', 'CouncilServicesScreen.tsx')));
    }
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
