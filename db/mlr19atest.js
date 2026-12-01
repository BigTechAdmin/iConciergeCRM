/* =============================================================================
 * LGERP build 19a: business names and liquor licences.
 *
 *   1. Fees and rules the council confirms.
 *   2. Business names: one live name per key, holders as history, deciding an
 *      application, renewing from the current expiry, lapsing and cancelling.
 *   3. Liquor licences: issuing, nominees, conditions, inspections, breaches
 *      and the council's rule on renewing with one open.
 *   4. The resident's side: only their own; a name check says yes or no.
 *   5. The menu, permissions, erasure, security, the stamp and the wording.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr19a-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr19atest';
const PORT = 4421;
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
  console.log('LGERP 19a self-test, building a throwaway test database…');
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



    const custs = (await tdb.query(`SELECT id, full_name FROM property.customer WHERE is_active ORDER BY created_at LIMIT 3`)).rows;
    const [cA, cB, cC] = custs.map((r) => r.id);
    const nameOf = Object.fromEntries(custs.map((r) => [r.id, r.full_name]));
    const today = plusDays(0);
    const inYears = (n, from = today) => { const [y, m, d] = from.split('-').map(Number); return ymd(new Date(y + n, m - 1, d)); };
    const invCount = async (cust) => Number((await one(`SELECT count(*) AS n FROM property.ar_invoice i JOIN property.ar_debtor d ON d.id = i.debtor_id WHERE d.customer_id=$1`, [cust])).n);

    /* ===================================================================== */
    section('1. Fees and rules the council confirms');
    const f0 = await G('/api/business-names/fees');
    ok('Every fee and rule is there, none confirmed', f0.status === 200 && f0.body.length === 11 && f0.body.every((f) => !f.confirmed));
    const early = await P('/api/business-names', { name: 'Early Bird Cafe', entityType: 'individual', holderCustomerId: cA, registerNow: true });
    ok('A name is not registered until the council confirms its fee', early.status === 400 && /not confirmed the fee for a business name for 3 years/.test(msgOf(early)), msgOf(early));
    ok('A yes or no rule is 1 or 0', (await PUT('/api/business-names/fees/liq_breach_blocks_renewal', { amount: 2 })).status === 400);
    ok('A fee is not negative', (await PUT('/api/business-names/fees/bn:3', { amount: -1 })).status === 400);
    const unconf = await P('/api/business-names/fees/bn:1/confirm', {});
    ok('A fee is set before it is confirmed', unconf.status === 400);
    for (const [c, a] of [['bn:1', 40], ['bn:3', 95], ['bn_holder_change', 25], ['liq:general', 900], ['liq:on_premises', 600], ['liq:packaged', 500], ['liq:club', 400], ['liq:limited', 150], ['liq_nominee_change', 80], ['liq_breach_blocks_renewal', 1]]) {
      await PUT(`/api/business-names/fees/${encodeURIComponent(c)}`, { amount: a }); await P(`/api/business-names/fees/${encodeURIComponent(c)}/confirm`, {});
    }
    ok('The council sets and confirms them (producer left unset)', (await G('/api/business-names/fees')).body.filter((f) => f.confirmed).length === 10);
    await PUT('/api/business-names/fees/bn:1', { amount: 45 });
    ok('Changing a confirmed amount clears the confirmation', (await G('/api/business-names/fees')).body.find((f) => f.code === 'bn:1').confirmed === false);
    await P('/api/business-names/fees/bn:1/confirm', {});

    /* ===================================================================== */
    section('2. Business names');
    const noType = await P('/api/business-names', { name: 'Pine Valley Tours', holderCustomerId: cA, registerNow: true });
    ok('The kind of business is needed', noType.status === 400 && /kind of business/.test(msgOf(noType)));
    const badAbn = await P('/api/business-names', { name: 'Pine Valley Tours', entityType: 'company', abn: '1234', holderCustomerId: cA, registerNow: true });
    ok('An ABN is 11 digits', badAbn.status === 400 && /11 digits/.test(msgOf(badAbn)));
    const badTerm = await P('/api/business-names', { name: 'Pine Valley Tours', entityType: 'company', termYears: 2, holderCustomerId: cA, registerNow: true });
    ok('A name is for 1 or 3 years', badTerm.status === 400);
    const noHolder = await P('/api/business-names', { name: 'Pine Valley Tours', entityType: 'company', registerNow: true });
    ok('Someone holds it', noHolder.status === 400 && /hold the business name/.test(msgOf(noHolder)));
    const inv0 = await invCount(cA);
    const bn = await P('/api/business-names', { name: 'Pine Valley Tours Pty Ltd', entityType: 'company', abn: '12 345 678 901', activity: 'Island tours', holderCustomerId: cA, registerNow: true });
    ok('Registered at the counter, with its own number, renewing in three years, and the fee raised', bn.status < 300 && /^BN\d+$/.test(bn.body.regNumber) && bn.body.status === 'registered' && bn.body.renewBy === inYears(3) && bn.body.abn === '12345678901' && bn.body.holder === nameOf[cA] && (await invCount(cA)) === inv0 + 1, msgOf(bn));
    const B = bn.body.id;
    for (const variant of ['pine valley tours', 'The Pine-Valley Tours', 'PINE VALLEY TOURS LIMITED', 'Pine Valley Tours & Co']) {
      const v = await G(`/api/business-names/available?name=${encodeURIComponent(variant)}`);
      ok(`“${variant}” is not free (case, punctuation, “the”, “and”, Pty Ltd make no difference)`, v.status === 200 && v.body.available === false);
    }
    ok('A different name is free', (await G(`/api/business-names/available?name=${encodeURIComponent('Pine Valley Fishing')}`)).body.available === true);
    const dup = await P('/api/business-names', { name: 'The Pine Valley Tours', entityType: 'individual', holderCustomerId: cB, registerNow: true });
    ok('A name live for one business is refused for another', dup.status === 400 && /already registered, or applied for/.test(msgOf(dup)), msgOf(dup));
    const ren = await P(`/api/business-names/${B}/renew`, { termYears: 1 });
    ok('Renewing early runs from the current renewal date', ren.status < 300 && ren.body.renewedTo === inYears(1, inYears(3)) && ren.body.renewBy === inYears(1, inYears(3)), msgOf(ren));
    const hc = await P(`/api/business-names/${B}/holder`, { holderCustomerId: cB });
    ok('A change of holder ends one and starts the next', hc.status < 300 && hc.body.holder === nameOf[cB] && hc.body.holders.length === 2 && hc.body.holders.filter((h) => h.current).length === 1, msgOf(hc));
    ok('The holder history is kept', hc.body.holders.some((h) => !h.current && h.customerId === cA && h.toDate));
    const cxNo = await P(`/api/business-names/${B}/cancel`, {});
    ok('Cancelling needs a reason', cxNo.status === 400);
    await tdb.query(`UPDATE property.biz_name SET renew_by = current_date - 1 WHERE id=$1`, [B]);
    const run = await P('/api/business-names/run', {});
    ok('Past its renewal date, the nightly run lapses the name', run.status < 300 && run.body.namesLapsed === 1 && (await G(`/api/business-names/${B}`)).body.status === 'lapsed', JSON.stringify(run.body));
    ok('A lapsed name is free for others', (await G(`/api/business-names/available?name=${encodeURIComponent('Pine Valley Tours')}`)).body.available === true);
    const taken = await P('/api/business-names', { name: 'Pine Valley Tours', entityType: 'individual', holderCustomerId: cC, registerNow: true });
    ok('…and another business registers it', taken.status < 300);
    const renLapsed = await P(`/api/business-names/${B}/renew`, { termYears: 3 });
    ok('So the lapsed holder can no longer renew it', renLapsed.status === 400 && /another business has registered it/.test(msgOf(renLapsed)));
    const cx = await P(`/api/business-names/${taken.body.id}/cancel`, { note: 'Holder asked for it to be cancelled' });
    ok('A registered name is cancelled with the reason', cx.status < 300 && cx.body.status === 'cancelled' && cx.body.decisionNote === 'Holder asked for it to be cancelled');
    const renLapsed2 = await P(`/api/business-names/${B}/renew`, { termYears: 3 });
    ok('With the clash gone, the lapsed name is renewed from today', renLapsed2.status < 300 && renLapsed2.body.renewedTo === inYears(3) && renLapsed2.body.status === 'registered', msgOf(renLapsed2));
    ok('The register lists the names; the filter works', (await G('/api/business-names')).body.length === 2 && (await G('/api/business-names?status=cancelled')).body.length === 1);

    /* ===================================================================== */
    section('3. Liquor licences');
    const noNom = await P('/api/liquor-licences', { licenceClass: 'general', premises: 'Burnt Pine Hotel', customerId: cA });
    ok('A licence names its approved manager (nominee)', noNom.status === 400 && /nominee/.test(msgOf(noNom)));
    const noFee = await P('/api/liquor-licences', { licenceClass: 'producer', premises: 'Island Brewery', customerId: cA, nomineeName: 'Sam Brewer' });
    ok('A class whose fee is not confirmed is not issued', noFee.status === 400 && /producer liquor licence/.test(msgOf(noFee)));
    const badCls = await P('/api/liquor-licences', { licenceClass: 'tavern', premises: 'x', customerId: cA, nomineeName: 'x' });
    ok('The class is one of the six', badCls.status === 400);
    const iv1 = await invCount(cA);
    const lic = await P('/api/liquor-licences', { licenceClass: 'general', premises: 'Burnt Pine Hotel', customerId: cA, nomineeName: 'Jo Manager', tradingHours: '10am to midnight', conditions: ['No sale after midnight', 'CCTV at the entrance'] });
    ok('Issued for a year with its own number, its nominee and conditions, and the fee raised', lic.status < 300 && /^LIQ\d+$/.test(lic.body.licenceNumber) && lic.body.expiresOn === inYears(1) && lic.body.nominees.length === 1 && lic.body.conditions.length === 2 && (await invCount(cA)) === iv1 + 1, msgOf(lic));
    const L = lic.body.id;
    const nom = await P(`/api/liquor-licences/${L}/nominee`, { name: 'Alex Manager' });
    ok('A change of nominee ends one and starts the next', nom.status < 300 && nom.body.nominees.length === 2 && nom.body.nominees.filter((n) => n.current).map((n) => n.name).join() === 'Alex Manager');
    const cond = await P(`/api/liquor-licences/${L}/conditions`, { condition: 'Responsible service signage displayed' });
    ok('A condition is added', cond.status < 300 && cond.body.conditions.filter((c) => c.current).length === 3);
    const cId = cond.body.conditions[0].id;
    ok('Removing one needs a reason', (await P(`/api/liquor-licences/conditions/${cId}/remove`, {})).status === 400);
    const rm = await P(`/api/liquor-licences/conditions/${cId}/remove`, { note: 'No longer needed after the refit' });
    ok('…and it is kept as history, not deleted', rm.status < 300 && rm.body.conditions.length === 3 && rm.body.conditions.filter((c) => c.current).length === 2);
    const futInsp = await P(`/api/liquor-licences/${L}/inspections`, { inspectedOn: plusDays(2), inspector: 'Officer Lee', outcome: 'compliant' });
    ok('An inspection is not dated in the future', futInsp.status === 400);
    const vague = await P(`/api/liquor-licences/${L}/inspections`, { inspectedOn: today, inspector: 'Officer Lee', outcome: 'breach' });
    ok('A breach says what was found and the date it is to be put right by', vague.status === 400 && /put right by/.test(msgOf(vague)));
    const okInsp = await P(`/api/liquor-licences/${L}/inspections`, { inspectedOn: plusDays(-30), inspector: 'Officer Lee', outcome: 'compliant' });
    const breach = await P(`/api/liquor-licences/${L}/inspections`, { inspectedOn: plusDays(-3), inspector: 'Officer Lee', outcome: 'breach', findings: 'Signage missing at the bottle shop counter', rectifyBy: plusDays(-1) });
    ok('A compliant inspection and a breach are recorded; the breach is overdue', okInsp.status < 300 && breach.status < 300 && breach.body.inspections.length === 2 && breach.body.inspections.find((i) => i.outcome === 'breach').overdue === true);
    ok('The register counts the open breach', (await G('/api/liquor-licences')).body.find((r) => r.id === L).openBreaches === 1);
    const renBlocked = await P(`/api/liquor-licences/${L}/renew`, {});
    ok('Under the council’s rule, an unrectified breach stops the renewal', renBlocked.status === 400 && /has not been put right/.test(msgOf(renBlocked)), msgOf(renBlocked));
    const insId = breach.body.inspections.find((i) => i.outcome === 'breach').id;
    const fix = await P(`/api/liquor-licences/inspections/${insId}/rectified`, {});
    ok('The breach is marked put right', fix.status < 300 && fix.body.inspections.find((i) => i.id === insId).rectifiedOn === today);
    ok('…not twice', (await P(`/api/liquor-licences/inspections/${insId}/rectified`, {})).status === 400);
    const renL = await P(`/api/liquor-licences/${L}/renew`, {});
    ok('Then it renews from the current expiry', renL.status < 300 && renL.body.renewedTo === inYears(1, inYears(1)), msgOf(renL));
    const susNo = await P(`/api/liquor-licences/${L}/status`, { status: 'suspended' });
    ok('A suspension gives the reason', susNo.status === 400);
    const sus = await P(`/api/liquor-licences/${L}/status`, { status: 'suspended', note: 'Serious breach of trading hours' });
    ok('An officer suspends it with the reason', sus.status < 300 && sus.body.status === 'suspended' && sus.body.statusNote === 'Serious breach of trading hours');
    ok('A suspended licence is not renewed', (await P(`/api/liquor-licences/${L}/renew`, {})).status === 400);
    ok('…and changes no nominee', (await P(`/api/liquor-licences/${L}/nominee`, { name: 'Someone' })).status === 400);
    const back = await P(`/api/liquor-licences/${L}/status`, { status: 'current' });
    ok('Made current again, the reason is cleared', back.status < 300 && back.body.status === 'current' && back.body.statusNote === null);
    const lic2 = await P('/api/liquor-licences', { licenceClass: 'club', premises: 'Bowling Club', licenseeName: 'Island Bowling Club Inc', nomineeName: 'Pat Secretary' });
    await tdb.query(`UPDATE property.liq_licence SET issued_on = current_date - 400, expires_on = current_date - 1 WHERE id=$1`, [lic2.body.id]);
    const run2 = await P('/api/business-names/run', {});
    ok('Past its expiry, the nightly run expires a licence', run2.body.licencesExpired === 1 && (await G(`/api/liquor-licences/${lic2.body.id}`)).body.status === 'expired');
    await PUT('/api/business-names/fees/liq_breach_blocks_renewal', { amount: 0 }); await P('/api/business-names/fees/liq_breach_blocks_renewal/confirm', {});
    await P(`/api/liquor-licences/${lic2.body.id}/inspections`, { inspectedOn: today, inspector: 'Officer Lee', outcome: 'breach', findings: 'Fire exit blocked', rectifyBy: plusDays(7) });
    const ren2 = await P(`/api/liquor-licences/${lic2.body.id}/renew`, {});
    ok('With the rule set to no, an open breach does not stop a renewal, which runs from today', ren2.status < 300 && ren2.body.renewedTo === inYears(1) && ren2.body.status === 'current', msgOf(ren2));
    const dash = await G('/api/business-names/dashboard');
    ok('The dashboard counts names, licences and open breaches', dash.status === 200 && dash.body.names === 1 && dash.body.licences === 2 && dash.body.openBreaches === 1 && dash.body.unconfirmedFees === 1, JSON.stringify(dash.body));

    /* ===================================================================== */
    section('4. The resident\'s side');
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'bn.a@example.test', crypt('BnA1!xxx', gen_salt('bf',10)), true, now()), ($2,'bn.b@example.test', crypt('BnB1!xxx', gen_salt('bf',10)), true, now()), ($3,'bn.c@example.test', crypt('BnC1!xxx', gen_salt('bf',10)), true, now())`, [cA, cB, cC]);
    const tok = async (e, p) => (await api('POST', '/api/portal/login', { email: e, password: p })).body?.token;
    const tA = await tok('bn.a@example.test', 'BnA1!xxx'), tB = await tok('bn.b@example.test', 'BnB1!xxx'), tC = await tok('bn.c@example.test', 'BnC1!xxx');
    const mA = await api('GET', '/api/portal/business', null, tA), mB = await api('GET', '/api/portal/business', null, tB);
    ok('The licensee sees their own liquor licence, nominee, conditions and no name they no longer hold', mA.status === 200 && mA.body.names.length === 0 && mA.body.licences.length === 1 && mA.body.licences[0].nominee === 'Alex Manager' && mA.body.licences[0].conditions.length === 2, JSON.stringify(mA.body).slice(0, 200));
    ok('The current holder sees the business name; no licences', mB.status === 200 && mB.body.names.length === 1 && mB.body.names[0].name === 'Pine Valley Tours Pty Ltd' && mB.body.licences.length === 0);
    const chk = await api('GET', `/api/portal/business/name-available?name=${encodeURIComponent('pine valley tours')}`, null, tC);
    ok('A resident checking a taken name is told only that it is not free, never who holds it', chk.status === 200 && chk.body.available === false && !JSON.stringify(chk.body).includes(nameOf[cB]) && Object.keys(chk.body).sort().join() === 'available,name');
    const apNo = await api('POST', '/api/portal/business/names', { name: 'PINE VALLEY TOURS', entityType: 'individual' }, tC);
    ok('A resident cannot apply for a taken name', apNo.status === 400);
    const ap = await api('POST', '/api/portal/business/names', { name: 'Anson Bay Kayaks', entityType: 'individual', activity: 'Kayak hire', termYears: 1, holderCustomerId: cA, holderName: 'Someone Else' }, tC);
    ok('A resident applies; it waits for an officer, held by them and nobody named in the body', ap.status < 300 && ap.body.status === 'pending' && (await one(`SELECT customer_id FROM property.biz_name_holder WHERE biz_name_id=$1`, [ap.body.id])).customer_id === cC, msgOf(ap));
    const ivC = await invCount(cC);
    ok('No fee is raised until it is registered', ivC === 1, String(ivC));
    const renOther = await api('POST', `/api/portal/business/names/${B}/renew`, { termYears: 1 }, tC);
    ok('A resident cannot renew a name they do not hold', renOther.status === 403);
    const renOtherL = await api('POST', `/api/portal/business/licences/${L}/renew`, {}, tB);
    ok('…or a licence they do not hold', renOtherL.status === 403);
    const pending = (await G('/api/business-names?status=pending')).body;
    ok('The application shows for staff as from the app', pending.length === 1 && pending[0].appliedInApp === true && pending[0].holderCustomerId === cC);
    const refNo = await P(`/api/business-names/${ap.body.id}/decide`, { decision: 'refuse' });
    ok('Refusing needs a reason', refNo.status === 400);
    const dec = await P(`/api/business-names/${ap.body.id}/decide`, { decision: 'register' });
    ok('An officer registers it for the term asked (1 year), and the fee goes to the applicant', dec.status < 300 && dec.body.status === 'registered' && dec.body.renewBy === inYears(1) && (await invCount(cC)) === ivC + 1, msgOf(dec));
    ok('…not twice', (await P(`/api/business-names/${ap.body.id}/decide`, { decision: 'register' })).status === 400);
    const ap2 = await api('POST', '/api/portal/business/names', { name: 'Kingston Gift Shop', entityType: 'partnership' }, tC);
    await P(`/api/business-names/${ap2.body.id}/decide`, { decision: 'refuse', note: 'Too like an existing heritage name' });
    const mC = await api('GET', '/api/portal/business', null, tC);
    ok('The resident sees their names, including the cancelled one and the reason for a refusal', mC.body.names.length === 3 && mC.body.names.some((n) => n.status === 'cancelled') && mC.body.names.find((n) => n.status === 'refused').decisionNote === 'Too like an existing heritage name' && mC.body.names.find((n) => n.status === 'registered').decisionNote === null);
    const rnC = await api('POST', `/api/portal/business/names/${ap.body.id}/renew`, { termYears: 3 }, tC);
    ok('The holder renews in the app', rnC.status < 300 && rnC.body.renewedTo === inYears(3, inYears(1)) && Object.keys(rnC.body).join() === 'renewedTo', msgOf(rnC));
    const rnA = await api('POST', `/api/portal/business/licences/${L}/renew`, {}, tA);
    ok('The licensee renews their licence in the app', rnA.status < 300 && rnA.body.renewedTo === inYears(1, inYears(1, inYears(1))), msgOf(rnA));
    ok('Nobody signed out sees anything', [401, 403].includes((await api('GET', '/api/portal/business')).status) && [401, 403].includes((await api('GET', '/api/portal/business/name-available?name=x')).status));
    const audited = await one(`SELECT count(*)::int AS n FROM audit.audit_log WHERE entity_table IN ('biz_name','liq_licence','liq_inspection') AND changed_by IS NOT NULL`);
    ok('Staff changes are attributed in the audit log', audited.n > 5);

    /* ===================================================================== */
    section('5. The menu, permissions, erasure, security, the stamp and the wording');
    const ctl = read(path.join(API, 'registers-bl', 'registers-bl.controller.ts'));
    ok('Deciding and cancelling a name, and suspending a licence, need the register permission; fees need configuration', /@RequirePermission\('councilsvc\.register'\) @Post\(':id\/decide'\)/.test(ctl) && /@RequirePermission\('councilsvc\.register'\) @Post\(':id\/cancel'\)/.test(ctl) && /@RequirePermission\('councilsvc\.register'\) @Post\(':id\/status'\)/.test(ctl) && /@RequirePermission\('councilsvc\.config'\) @Put\('fees\/:code'\)/.test(ctl));
    const portalCtl = code(path.join(API, 'portal', 'portal.controller.ts'));
    ok('The resident routes take the customer from the session, never the body', /applyMyName[\s\S]{0,400}residentCustomerId: me/.test(portalCtl) && !/applyMyName[\s\S]{0,400}holderCustomerId/.test(portalCtl));
    const ws = read(path.join(WEB, 'CouncilServicesWorkspace.tsx'));
    ok('The menu has Business Names and Liquor Licences, and Registry Fees under Setup and Maintenance', /label: 'Business Names'/.test(ws) && /label: 'Liquor Licences'/.test(ws) && /label: 'Registry Fees'/.test(ws));
    const menuRows = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
    ok('…and the menu record knows them', ['councilsvc:biznames', 'councilsvc:liquor', 'councilsvc:regfees'].every((k) => menuRows.some((r) => r.key === k)));
    const pack = read(path.join(API, 'council-services', 'council-packs.ts'));
    ok('The old generic business name and liquor services are gone from the pack, and named where they are handled', !/NIRC-BUSINESS/.test(pack) && !/NIRC-LIQLIC/.test(pack) && /Business Names/.test(pack) && /Liquor Licences/.test(pack));
    const erasure = read(path.join(API, 'privacy', 'erasure.plan.ts'));
    ok('The erasure plan classifies the registers', ['biz_name_holder', 'liq_licence', 'liq_nominee'].every((t2) => new RegExp(`entity: 'property\\.${t2}'`).test(erasure)));
    const sec = read(path.join(__dirname, 'securitytest.js'));
    ok('The security suite drives the resident business routes', /p: '\/api\/portal\/business', how: 'session'/.test(sec) && /p: '\/api\/portal\/business\/names', how: 'session'/.test(sec));
    for (const dir of [MOB, MOB2]) ok(`The resident app has My business, reached from Utilities & Registry (${path.basename(path.dirname(dir))})`, /navigate\('MyBusiness'\)/.test(read(path.join(dir, 'screens', 'CouncilServicesScreen.tsx'))) && fs.existsSync(path.join(dir, 'screens', 'MyBusinessScreen.tsx')));
    ok('The two resident app folders are identical for the new screen', read(path.join(MOB, 'screens', 'MyBusinessScreen.tsx')) === read(path.join(MOB2, 'screens', 'MyBusinessScreen.tsx')));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-19a', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    ok('What\'s New records this delivery', wn.includes('business names and liquor licences: build crm-2026-11-19a'));
    const words = [read(path.join(WEB, 'RegistersBl.tsx')), read(path.join(MOB, 'screens', 'MyBusinessScreen.tsx')), read(path.join(API, 'registers-bl', 'registers-bl.service.ts')), read(path.join(__dirname, 'migrations', '0479_business_names_liquor_19a.sql')), wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
