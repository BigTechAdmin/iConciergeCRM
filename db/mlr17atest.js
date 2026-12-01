/* =============================================================================
 * LGERP build 17a: the land titles register.
 *
 *   1. Fees: nothing is lodged until the council confirms the fee.
 *   2. Opening a title, with shares that add up to the whole.
 *   3. Dealings: lodged, requisitioned, registered in the order lodged; a
 *      transfer ends the old holding and starts the new; a mortgage and its
 *      discharge; a caveat that holds back a transfer until consent is
 *      recorded; a lease with its end date; rejection with a reason.
 *   4. Searches and their certificates.
 *   5. The resident's side: only their own titles, lodging on their own
 *      title only, and a search certificate shown only for their own title.
 *   6. The menu, the permissions, erasure, the stamp and the wording.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr17a-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr17atest';
const PORT = 4417;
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
  console.log('LGERP 17a self-test, building a throwaway test database…');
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



    const LT = '/api/land-titles';
    const custs = (await tdb.query(`SELECT id, full_name FROM property.customer WHERE is_active ORDER BY created_at LIMIT 3`)).rows;
    const [cA, cB, cC] = custs.map((r) => r.id);
    const props = (await tdb.query(`SELECT id FROM property.property ORDER BY created_at LIMIT 3`)).rows.map((r) => r.id);

    /* ===================================================================== */
    section('1. Fees the council confirms');
    const fees0 = await G(`/api/land-titles/fees`);
    ok('Every kind of dealing and a search has a fee row, none confirmed and none set', fees0.status === 200 && fees0.body.length === 12 && fees0.body.every((f) => !f.confirmed && f.amount == null));
    const t0 = await P(`/api/land-titles/titles`, { titleRef: 'Portion 1a', landDescription: 'Portion 1a, Cascade Road', proprietors: [{ name: 'A Holder', customerId: cA }], propertyId: props[0] });
    ok('A title can be opened before any fee is set', t0.status < 300, msgOf(t0));
    const early = await P(`/api/land-titles/dealings`, { titleId: t0.body.id, kind: 'mortgage', partyName: 'Island Bank', lodgerName: 'Smith Lawyers' });
    ok('…but nothing is lodged in a kind whose fee the council has not confirmed', early.status === 400 && /not confirmed the fee for a mortgage/.test(msgOf(early)), msgOf(early));
    const noAmt = await P(`/api/land-titles/fees/mortgage/confirm`, {});
    ok('A fee cannot be confirmed before it is set', noAmt.status === 400);
    for (const [k, amt] of [['transfer', 150], ['transmission', 100], ['mortgage', 120], ['discharge_of_mortgage', 80], ['lease', 120], ['caveat', 90], ['withdrawal_of_caveat', 40], ['search', 25]]) {
      await PUT(`/api/land-titles/fees/${k}`, { amount: amt, taxable: false }); await P(`/api/land-titles/fees/${k}/confirm`, {});
    }
    const fees1 = (await G(`/api/land-titles/fees`)).body;
    ok('The council sets and confirms its fees', fees1.find((f) => f.kind === 'transfer').confirmed && fees1.find((f) => f.kind === 'transfer').amount === 150);
    await PUT(`/api/land-titles/fees/search`, { amount: 30, taxable: false });
    ok('Changing a confirmed fee clears its confirmation', (await G(`/api/land-titles/fees`)).body.find((f) => f.kind === 'search').confirmed === false);
    await P(`/api/land-titles/fees/search/confirm`, {});

    /* ===================================================================== */
    section('2. Opening titles');
    const dup = await P(`/api/land-titles/titles`, { titleRef: 'portion 1A', landDescription: 'x', proprietors: [{ name: 'X' }] });
    ok('Two titles cannot share a reference (whatever the capitals)', dup.status === 400 && /already a title/.test(msgOf(dup)));
    const noOne = await P(`/api/land-titles/titles`, { titleRef: 'Portion 2', landDescription: 'x', proprietors: [] });
    ok('A title needs someone to hold it', noOne.status === 400);
    const badShares = await P(`/api/land-titles/titles`, { titleRef: 'Portion 2', landDescription: 'x', proprietors: [{ name: 'P', shareNum: 1, shareDen: 2 }, { name: 'Q', shareNum: 1, shareDen: 3 }] });
    ok('Shares that do not add up to the whole are refused, saying what they add up to', badShares.status === 400 && /add up to 5\/6/.test(msgOf(badShares)), msgOf(badShares));
    const common = await P(`/api/land-titles/titles`, { titleRef: 'Portion 2', landDescription: 'Portion 2, Queen Elizabeth Avenue', proprietors: [{ name: 'P Common', shareNum: 2, shareDen: 3 }, { name: 'Q Common', shareNum: 1, shareDen: 3 }] });
    const t2 = (await G(`/api/land-titles/titles/${common.body.id}`)).body;
    ok('Shares of 2/3 and 1/3 are held as tenants in common', common.status < 300 && t2.proprietors.every((p) => p.tenancy === 'common') && t2.proprietors.some((p) => p.share === '2/3'));
    const joint = await P(`/api/land-titles/titles`, { titleRef: 'Portion 3', landDescription: 'Portion 3, Taylors Road', proprietors: [{ name: 'J One' }, { name: 'J Two' }] });
    ok('Two proprietors with no shares hold as joint tenants', joint.status < 300 && (await G(`/api/land-titles/titles/${joint.body.id}`)).body.proprietors.every((p) => p.tenancy === 'joint'));

    /* ===================================================================== */
    section('3. Dealings');
    const T1 = t0.body.id;
    const mort = await P(`/api/land-titles/dealings`, { titleId: T1, kind: 'mortgage', partyName: 'Island Bank', lodgedByCustomerId: cA, details: 'Securing a home loan' });
    ok('A mortgage is lodged with its own number, and its fee raised on the lodger\'s account', mort.status < 300 && /^D\d+$/.test(mort.body.dealingNumber) && !!mort.body.invoiceNumber, JSON.stringify({ n: mort.body?.dealingNumber, i: mort.body?.invoiceNumber, m: msgOf(mort) }));
    const xfer = await P(`/api/land-titles/dealings`, { titleId: T1, kind: 'transfer', proprietors: [{ name: 'B Buyer', customerId: cB }], lodgerName: 'Jones Conveyancing', consideration: 650000 });
    ok('A transfer lodged after it', xfer.status < 300);
    const tooSoon = await P(`/api/land-titles/dealings/${xfer.body.id}/register`, {});
    ok('…cannot be registered before the mortgage lodged first', tooSoon.status === 400 && new RegExp(`${mort.body.dealingNumber} was lodged on this title first`).test(msgOf(tooSoon)), msgOf(tooSoon));
    ok('…and says so when it is opened', (await G(`/api/land-titles/dealings/${xfer.body.id}`)).body.waitingBehind.some((w) => w.dealingNumber === mort.body.dealingNumber));
    const req0 = await P(`/api/land-titles/dealings/${mort.body.id}/requisition`, {});
    ok('A requisition says what must be put right', req0.status === 400);
    const req = await P(`/api/land-titles/dealings/${mort.body.id}/requisition`, { note: 'The mortgagee has not signed page 3.' });
    ok('…and holds the dealing in its place in the queue', req.status < 300 && req.body.status === 'requisitioned');
    const regReq = await P(`/api/land-titles/dealings/${mort.body.id}/register`, {});
    ok('A requisitioned dealing is not registered until the requisition is answered', regReq.status === 400 && /not been answered/.test(msgOf(regReq)));
    await P(`/api/land-titles/dealings/${mort.body.id}/answered`, {});
    const regM = await P(`/api/land-titles/dealings/${mort.body.id}/register`, {});
    const tm = (await G(`/api/land-titles/titles/${T1}`)).body;
    ok('Registering the mortgage puts it on the title', regM.status < 300 && regM.body.status === 'registered' && tm.interests.some((i) => i.kind === 'mortgage' && i.partyName === 'Island Bank' && i.current && i.registeredBy === mort.body.dealingNumber), msgOf(regM));
    const regX = await P(`/api/land-titles/dealings/${xfer.body.id}/register`, {});
    const tx = (await G(`/api/land-titles/titles/${T1}`)).body;
    ok('Registering the transfer ends the old holding and starts the new one', regX.status < 300 && tx.proprietors.some((p) => p.name === 'B Buyer' && p.current && p.fromDealing === xfer.body.dealingNumber) && tx.proprietors.some((p) => p.name === 'A Holder' && !p.current && p.endedBy === xfer.body.dealingNumber), msgOf(regX));
    ok('…the old proprietor is still in the history, never edited away', tx.proprietors.length === 2);
    const again = await P(`/api/land-titles/dealings/${xfer.body.id}/register`, {});
    ok('A registered dealing cannot be registered again', again.status === 400);
    const badDis = await P(`/api/land-titles/dealings`, { titleId: T1, kind: 'discharge_of_mortgage', lodgerName: 'Island Bank' });
    ok('A discharge has to name the mortgage on the title it ends', badDis.status === 400 && /Choose the mortgage/.test(msgOf(badDis)));
    const mortId = tx.interests.find((i) => i.kind === 'mortgage').id;
    const cav = await P(`/api/land-titles/dealings`, { titleId: T1, kind: 'caveat', partyName: 'C Claimant', lodgedByCustomerId: cC, details: 'Claims an interest under a contract of sale' });
    await P(`/api/land-titles/dealings/${cav.body.id}/register`, {});
    const dis = await P(`/api/land-titles/dealings`, { titleId: T1, kind: 'discharge_of_mortgage', targetInterestId: mortId, lodgerName: 'Island Bank' });
    const disNo = await P(`/api/land-titles/dealings/${dis.body.id}/register`, {});
    ok('With a caveat on the title, a dealing is held back until the caveator\'s consent is recorded', disNo.status === 400 && /caveat by C Claimant/.test(msgOf(disNo)), msgOf(disNo));
    const disOk = await P(`/api/land-titles/dealings/${dis.body.id}/register`, { caveatConsent: true });
    const td = (await G(`/api/land-titles/titles/${T1}`)).body;
    ok('…and with it recorded, the discharge ends the mortgage', disOk.status < 300 && disOk.body.caveatConsent === true && td.interests.find((i) => i.id === mortId).current === false && td.interests.find((i) => i.id === mortId).dischargedBy === dis.body.dealingNumber);
    const cavId = td.interests.find((i) => i.kind === 'caveat' && i.current).id;
    const wd = await P(`/api/land-titles/dealings`, { titleId: T1, kind: 'withdrawal_of_caveat', targetInterestId: cavId, lodgerName: 'C Claimant' });
    const wdOk = await P(`/api/land-titles/dealings/${wd.body.id}/register`, {});
    ok('A withdrawal of the caveat registers without consent, and ends it', wdOk.status < 300 && (await G(`/api/land-titles/titles/${T1}`)).body.interests.find((i) => i.id === cavId).current === false);
    const leaseNoEnd = await P(`/api/land-titles/dealings`, { titleId: T1, kind: 'lease', partyName: 'Tenant Pty Ltd', lodgerName: 'x' });
    ok('A lease needs its end date', leaseNoEnd.status === 400 && /date the lease ends/.test(msgOf(leaseNoEnd)));
    const lease = await P(`/api/land-titles/dealings`, { titleId: T1, kind: 'lease', partyName: 'Tenant Pty Ltd', termTo: plusDays(365 * 5), lodgerName: 'x' });
    const rej0 = await P(`/api/land-titles/dealings/${lease.body.id}/reject`, {});
    ok('Rejecting needs the reason the lodger is told', rej0.status === 400);
    const rej = await P(`/api/land-titles/dealings/${lease.body.id}/reject`, { note: 'The lease plan is missing.' });
    ok('…and a rejected dealing changes nothing on the title', rej.status < 300 && rej.body.status === 'rejected' && !(await G(`/api/land-titles/titles/${T1}`)).body.interests.some((i) => i.kind === 'lease'));
    const pend = await G(`/api/land-titles/dealings?status=pending`);
    ok('The queue of dealings waiting is empty once all are decided', pend.status === 200 && !pend.body.some((d) => d.titleId === T1));
    const can = await P(`/api/land-titles/titles/${common.body.id}/status`, { status: 'cancelled' });
    ok('Cancelling a title needs the reason', can.status === 400);
    const xt = await P(`/api/land-titles/dealings`, { titleId: common.body.id, kind: 'transfer', proprietors: [{ name: 'R New' }], lodgerName: 'x' });
    const canPend = await P(`/api/land-titles/titles/${common.body.id}/status`, { status: 'cancelled', note: 'Subdivided into Portions 2a and 2b.' });
    ok('…and a title with a dealing waiting cannot be cancelled', canPend.status === 400);
    await P(`/api/land-titles/dealings/${xt.body.id}/withdraw`, {});
    const canOk = await P(`/api/land-titles/titles/${common.body.id}/status`, { status: 'cancelled', note: 'Subdivided into Portions 2a and 2b.' });
    const onCancelled = await P(`/api/land-titles/dealings`, { titleId: common.body.id, kind: 'mortgage', partyName: 'x', lodgerName: 'x' });
    ok('Once cancelled, nothing more can be lodged on it', canOk.status < 300 && onCancelled.status === 400 && /cancelled/.test(msgOf(onCancelled)));

    /* ===================================================================== */
    section('4. Searches');
    const s1 = await P(`/api/land-titles/searches`, { titleRef: 'portion 1a', requesterName: 'Due Diligence Ltd', issueNow: true });
    ok('An officer\'s search is issued at once as a certificate of the register at that moment', s1.status < 300 && s1.body.status === 'issued' && s1.body.certificate.proprietors.map((p) => p.name).join() === 'B Buyer' && s1.body.certificate.interests.length === 0, msgOf(s1));
    const s2 = await P(`/api/land-titles/searches`, { titleRef: 'Portion 99', requesterName: 'X', issueNow: true });
    ok('A search for a title not on the register is recorded, and waits to be refused', s2.status < 300 && s2.body.status === 'requested');
    const s2i = await P(`/api/land-titles/searches/${s2.body.id}/issue`, {});
    ok('…it cannot be issued', s2i.status === 400 && /no title Portion 99/.test(msgOf(s2i)));
    const s2r = await P(`/api/land-titles/searches/${s2.body.id}/refuse`, { note: 'There is no Portion 99.' });
    ok('…and is refused with the reason', s2r.status < 300 && s2r.body.status === 'refused');
    const dash = await G(`/api/land-titles/dashboard`);
    ok('The dashboard counts titles, dealings waiting, registered and searches waiting', dash.status === 200 && dash.body.titles >= 2 && dash.body.registered30 >= 4 && typeof dash.body.unconfirmedFees === 'number', JSON.stringify(dash.body));
    ok('The searches are listed', (await G(`/api/land-titles/searches`)).body.length >= 2 && (await G(`/api/land-titles/searches/${s1.body.id}`)).status === 200);

    /* ===================================================================== */
    section('5. The resident\'s side');
    await tdb.query(`DELETE FROM property.property_role WHERE customer_id = ANY($1::uuid[])`, [[cA, cB, cC]]);
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'lt.b@example.test', crypt('LtB1!xxx', gen_salt('bf',10)), true, now()), ($2,'lt.c@example.test', crypt('LtC1!xxx', gen_salt('bf',10)), true, now())`, [cB, cC]);
    const tB = (await api('POST', '/api/portal/login', { email: 'lt.b@example.test', password: 'LtB1!xxx' })).body?.token;
    const tC = (await api('POST', '/api/portal/login', { email: 'lt.c@example.test', password: 'LtC1!xxx' })).body?.token;
    const PL = '/api/portal/land-titles';
    const mineB = await api('GET', `/api/portal/land-titles/mine`, null, tB), mineC = await api('GET', `/api/portal/land-titles/mine`, null, tC);
    ok('A registered proprietor sees their own title in the app', mineB.status === 200 && mineB.body.length === 1 && mineB.body[0].titleRef === 'Portion 1a', JSON.stringify(mineB.body?.map((t) => t.titleRef)));
    ok('…and someone with no title linked to them sees none, not even one they once lodged a caveat on', mineC.status === 200 && mineC.body.length === 0);
    const lodgeC = await api('POST', `/api/portal/land-titles/dealings`, { titleId: T1, kind: 'caveat', partyName: 'C Claimant' }, tC);
    ok('A resident cannot lodge on a title that is not theirs', lodgeC.status === 403);
    const lodgeB = await api('POST', `/api/portal/land-titles/dealings`, { titleId: T1, kind: 'mortgage', partyName: 'Island Credit Union', lodgedByCustomerId: cC }, tB);
    ok('A resident lodges a mortgage on their own title, always as themselves', lodgeB.status < 300 && (await one(`SELECT lodged_by_customer_id, lodged_in_app FROM property.land_dealing WHERE id=$1`, [lodgeB.body.id])).lodged_by_customer_id === cB, msgOf(lodgeB));
    const dB = await api('GET', `/api/portal/land-titles/dealings`, null, tB), dC = await api('GET', `/api/portal/land-titles/dealings`, null, tC);
    ok('Each resident sees only the dealings they lodged', dB.body.some((d) => d.id === lodgeB.body.id) && !dC.body.some((d) => d.id === lodgeB.body.id));
    const wC = await api('POST', `/api/portal/land-titles/dealings/${lodgeB.body.id}/withdraw`, {}, tC);
    ok('…and only the lodger can withdraw it', wC.status === 404);
    const wB = await api('POST', `/api/portal/land-titles/dealings/${lodgeB.body.id}/withdraw`, {}, tB);
    ok('The lodger can withdraw it before it is decided', wB.status < 300 && wB.body.status === 'withdrawn');
    const sOwn = await api('POST', `/api/portal/land-titles/searches`, { titleRef: 'Portion 1a' }, tB);
    const sOther = await api('POST', `/api/portal/land-titles/searches`, { titleRef: 'Portion 3' }, tB);
    ok('A resident asks for searches, which wait for an officer', sOwn.status < 300 && sOther.status < 300 && sOwn.body.status === 'requested');
    await P(`/api/land-titles/searches/${sOwn.body.id}/issue`, {}); await P(`/api/land-titles/searches/${sOther.body.id}/issue`, {});
    const sB = (await api('GET', `/api/portal/land-titles/searches`, null, tB)).body;
    const own = sB.find((s) => s.id === sOwn.body.id), other = sB.find((s) => s.id === sOther.body.id);
    ok('The certificate for their own title is shown in the app', !!own && !!own.certificate && own.certificate.titleRef === 'Portion 1a');
    ok('…but for someone else\'s title it is not: the council sends it, and no other proprietor\'s name reaches the app', !!other && other.certificate === null && other.sentByCouncil === true && !JSON.stringify(sB).includes('J One'));
    const feesR = await api('GET', `/api/portal/land-titles/fees`, null, tB);
    ok('The app shows only the fees the council has confirmed', feesR.status === 200 && feesR.body.every((f) => typeof f.amount === 'number') && !feesR.body.some((f) => f.kind === 'covenant'));
    const anon = await api('GET', `/api/portal/land-titles/mine`);
    ok('Nobody signed out sees any title', anon.status === 401 || anon.status === 403);

    /* ===================================================================== */
    section('6. The menu, the permissions, erasure, the stamp and the wording');
    ok('Every write to the register is attributed to the officer who made it', Number((await one(`SELECT count(*) AS n FROM audit.audit_log WHERE entity_table IN ('land_title_proprietor','land_title_interest') AND changed_by IS NULL`)).n) === 0);
    const ctl = read(path.join(API, 'land-titles', 'land-titles.controller.ts'));
    ok('Registering, requisitioning and rejecting need their own permission; fees need configuration', /@RequirePermission\('councilsvc\.register'\) @Post\('dealings\/:id\/register'\)/.test(ctl) && /@RequirePermission\('councilsvc\.register'\) @Post\('dealings\/:id\/reject'\)/.test(ctl) && /@RequirePermission\('councilsvc\.config'\) @Put\('fees\/:kind'\)/.test(ctl));
    ok('The permission screen offers the register permission', /'councilsvc\.register'/.test(read(path.join(WEB, 'UserAdmin.tsx'))));
    const ws = read(path.join(WEB, 'CouncilServicesWorkspace.tsx'));
    ok('The menu has Land Titles Register, Dealings and Title Searches, and Land Title Fees under Setup and Maintenance', /label: 'Land Titles Register'/.test(ws) && /label: 'Land Dealings'/.test(ws) && /label: 'Title Searches'/.test(ws) && /label: 'Land Title Fees'/.test(ws));
    const menuRows = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
    ok('…and the menu record knows them', ['councilsvc:titles', 'councilsvc:dealings', 'councilsvc:searches', 'councilsvc:ltfees'].every((k) => menuRows.some((r) => r.key === k)));
    const pack = read(path.join(API, 'council-services', 'council-packs.ts'));
    ok('The old generic land titles service is gone from the pack, and the register is named where it is handled', !/NIRC-LANDTITLE/.test(pack) && /Land title dealing or title search', where: 'Utilities, Registry & Enterprises, Land Titles Register/.test(pack));
    const erasure = read(path.join(API, 'privacy', 'erasure.plan.ts'));
    ok('The erasure plan classifies the register (a public record of title, kept) ', /entity: 'property\.land_title_proprietor'/.test(erasure) && /entity: 'property\.land_dealing'/.test(erasure) && /entity: 'property\.land_title_search'/.test(erasure) && /entity: 'property\.land_title_interest'/.test(erasure));
    const sec = read(path.join(__dirname, 'securitytest.js'));
    ok('The security suite drives the resident land title routes', /p: '\/api\/portal\/land-titles\/dealings\/:id\/withdraw', how: 'idor'/.test(sec) && /p: '\/api\/portal\/land-titles\/mine', how: 'session'/.test(sec));
    for (const dir of [MOB, MOB2]) ok(`The resident app has My land titles, reached from Utilities & Registry (${path.basename(path.dirname(dir))})`, /navigate\('LandTitles'\)/.test(read(path.join(dir, 'screens', 'CouncilServicesScreen.tsx'))) && fs.existsSync(path.join(dir, 'screens', 'LandTitlesScreen.tsx')));
    ok('The two resident app folders are identical for the new screen', read(path.join(MOB, 'screens', 'LandTitlesScreen.tsx')) === read(path.join(MOB2, 'screens', 'LandTitlesScreen.tsx')));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-17a', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    const top = wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'));
    ok('What\'s New records this delivery', wn.includes('the land titles register: build crm-2026-11-17a'));
    const words = [top, read(path.join(WEB, 'LandTitles.tsx')), read(path.join(MOB, 'screens', 'LandTitlesScreen.tsx')), read(path.join(API, 'land-titles', 'land-titles.service.ts')), read(path.join(__dirname, 'migrations', '0476_land_titles_17a.sql')), read(path.join(ROOT, 'docs', 'lgerp-council-services.md'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
