/* =============================================================================
 * hirerdebttest.js: debtor rules on future bookings (migration 0379; M08
 * BR-05). The threshold in days and amount, flag, hold and cancel-after-warning
 * actions, the hold stopping a new booking, overrides with a reason and expiry
 * (audited), clearing once paid, and the run report.
 *
 * Routes this suite names:
 *   GET  /api/venue/debtor-rules/settings
 *   PUT  /api/venue/debtor-rules/settings
 *   GET  /api/venue/debtor-rules/hirers
 *   POST /api/venue/debtor-rules/overrides
 *   POST /api/venue/debtor-rules/overrides/:id/revoke
 *   GET  /api/venue/debtor-rules/runs
 *   GET  /api/venue/debtor-rules/runs/:id
 *   POST /api/venue/debtor-rules/run
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_hirerdebttest';
const PORT = 4286;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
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
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.02;

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP hirer debtor rules self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });


  try {
    let r;
    const val = async (q, p = []) => { const x = (await tdb.query(q, p)).rows[0]; return x ? Object.values(x)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    const venueId = await val(`SELECT id FROM property.venue WHERE is_bookable IS NOT FALSE ORDER BY name LIMIT 1`);
    const custs = (await tdb.query(`SELECT id, full_name FROM property.customer ORDER BY full_name LIMIT 3`)).rows;
    const [A, B] = custs;
    const mkDebtor = async (cust) => (await api('POST', '/api/ar/debtors', { name: cust.full_name, customerId: cust.id, categoryCode: 'HIRE', termsDays: 14 }, gloria)).body.id;
    const dA = await mkDebtor(A), dB = await mkDebtor(B);
    const invA = (await api('POST', '/api/ar/invoices', { debtorId: dA, invoiceDate: '2026-07-10', description: 'Hall hire', lines: [{ description: 'Hall', quantity: 1, unitPrice: 400, taxable: false }] }, gloria)).body;
    await api('POST', '/api/ar/invoices', { debtorId: dB, invoiceDate: '2026-07-10', description: 'Hall hire', lines: [{ description: 'Hall', quantity: 1, unitPrice: 30, taxable: false }] }, gloria);
    const due = String(await val(`SELECT due_date::text FROM property.ar_invoice WHERE id=$1`, [invA.id]));
    let n = 0;
    const book = async (cust, start) => val(`INSERT INTO property.venue_booking (booking_number, venue_id, customer_id, status, start_at, end_at, event_name) VALUES ($1,$2,$3,'confirmed',$4::timestamptz,$4::timestamptz + interval '3 hours','Club night') RETURNING id`, [`HDT-${++n}`, venueId, cust.id, start]);
    const bA1 = await book(A, '2027-03-01T08:00:00Z'), bA2 = await book(A, '2027-04-01T08:00:00Z');
    await book(B, '2027-03-02T08:00:00Z');

    section('1. Settings');
    ok('The rules start switched off, flagging only', (await api('GET', '/api/venue/debtor-rules/settings', null, gloria)).body.enabled === false);
    ok('Days overdue must be a whole number of at least one', (await api('PUT', '/api/venue/debtor-rules/settings', { enabled: true, overdueDays: 0, action: 'flag' }, gloria)).status === 400);
    r = await api('PUT', '/api/venue/debtor-rules/settings', { enabled: true, overdueDays: 60, minAmount: 50, action: 'flag', warningDays: 7 }, gloria);
    ok('A 60 day, $50 threshold is set to flag for review', r.status < 300 && r.body.overdueDays === 60 && r.body.minAmount === 50, JSON.stringify(r.body));

    section('2. Flag');
    r = await api('POST', '/api/venue/debtor-rules/run', { asAt: addDays(due, 60) }, gloria);
    ok('At 60 days overdue nobody is actioned', r.status === 200 && r.body.items.filter((i) => i.outcome !== 'cleared').length === 0, JSON.stringify(r.body.items));
    r = await api('POST', '/api/venue/debtor-rules/run', { asAt: addDays(due, 61) }, gloria);
    ok('At 61 days the hirer owing $400 is flagged', r.body.items.some((i) => i.customerId === A.id && i.outcome === 'flagged'), JSON.stringify(r.body.items));
    ok('…and the hirer owing $30, under the smallest amount, is not', !r.body.items.some((i) => i.customerId === B.id));
    ok('The flagged hirer is listed for review with their future bookings', ((await api('GET', '/api/venue/debtor-rules/hirers', null, gloria)).body || []).some((h) => h.customerId === A.id && h.state === 'flagged' && h.futureBookings === 2));

    section('3. Hold');
    await api('PUT', '/api/venue/debtor-rules/settings', { enabled: true, overdueDays: 60, minAmount: 50, action: 'hold', warningDays: 7 }, gloria);
    r = await api('POST', '/api/venue/debtor-rules/run', { asAt: addDays(due, 62) }, gloria);
    ok('With hold set, the hirer is held', r.body.items.some((i) => i.customerId === A.id && i.outcome === 'held'));
    r = await api('POST', '/api/venue/bookings', { venueId, customerId: A.id, startAt: '2027-05-01T08:00:00Z', endAt: '2027-05-01T11:00:00Z', eventName: 'Another night' }, gloria);
    ok('A new booking for the held hirer is refused', r.status === 400 && /on hold/i.test(msgOf(r)), msgOf(r));
    ok('An override needs a reason', (await api('POST', '/api/venue/debtor-rules/overrides', { customerId: A.id, expiresOn: addDays(due, 120) }, gloria)).status === 400);
    const today = new Date().toISOString().slice(0, 10);
    r = await api('POST', '/api/venue/debtor-rules/overrides', { customerId: A.id, reason: 'Paying by arrangement from next week', expiresOn: addDays(today, 30) }, gloria);
    ok('An officer overrides the hold with a reason and an expiry', r.status < 300 && !!r.body.id, msgOf(r));
    const ovId = r.body.id;
    ok('…and the override is in the audit log', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='venue_hirer_override' OR entity_table='property.venue_hirer_override'`)) >= 1);
    r = await api('POST', '/api/venue/bookings', { venueId, customerId: A.id, startAt: '2027-05-01T08:00:00Z', endAt: '2027-05-01T11:00:00Z', eventName: 'Another night' }, gloria);
    ok('With the override in force the booking is not stopped by the hold', !(r.status === 400 && /on hold/i.test(msgOf(r))), msgOf(r));
    r = await api('POST', '/api/venue/debtor-rules/run', { asAt: addDays(due, 63) }, gloria);
    ok('An overridden hirer is skipped by the run', r.body.items.some((i) => i.customerId === A.id && i.outcome === 'skipped'));
    r = await api('POST', `/api/venue/debtor-rules/overrides/${ovId}/revoke`, null, gloria);
    ok('The override can be revoked', r.status === 200);

    section('4. Cancel after a warning');
    await api('PUT', '/api/venue/debtor-rules/settings', { enabled: true, overdueDays: 60, minAmount: 50, action: 'cancel', warningDays: 7 }, gloria);
    await tdb.query(`DELETE FROM property.venue_hirer_debt_status`);
    const n0 = Number(await val(`SELECT count(*) FROM property.notification_delivery WHERE customer_id=$1`, [A.id]).catch(() => 0));
    r = await api('POST', '/api/venue/debtor-rules/run', { asAt: addDays(due, 70) }, gloria);
    const warned = r.body.items.find((i) => i.customerId === A.id);
    ok('The hirer is warned first, with the date bookings will be cancelled', warned?.outcome === 'warned' && warned.detail.includes(addDays(due, 77)), JSON.stringify(warned));
    ok('…a warning is sent to the hirer', Number(await val(`SELECT count(*) FROM property.notification_delivery WHERE customer_id=$1`, [A.id]).catch(() => 0)) > n0);
    ok('…and nothing is cancelled yet', (await val(`SELECT status FROM property.venue_booking WHERE id=$1`, [bA1])) === 'confirmed');
    r = await api('POST', '/api/venue/debtor-rules/run', { asAt: addDays(due, 74) }, gloria);
    ok('Inside the warning period the run waits', r.body.items.some((i) => i.customerId === A.id && i.outcome === 'waiting'));
    r = await api('POST', '/api/venue/debtor-rules/run', { asAt: addDays(due, 77) }, gloria);
    ok('When the warning period has run, the future bookings are cancelled', r.body.bookingsCancelled >= 2 && r.body.items.filter((i) => i.customerId === A.id && i.outcome === 'booking_cancelled').length >= 2, JSON.stringify(r.body).slice(0, 300));
    ok('…with the reason on the booking', /debtor rules/.test(await val(`SELECT cancel_reason FROM property.venue_booking WHERE id=$1`, [bA2])));
    const runId = r.body.id;

    section('5. The report, and clearing once paid');
    r = await api('GET', '/api/venue/debtor-rules/runs', null, gloria);
    ok('Every run is listed with how many hirers and bookings it acted on', (r.body || []).length >= 7 && r.body.some((x) => x.id === runId && x.bookingsCancelled >= 2));
    r = await api('GET', `/api/venue/debtor-rules/runs/${runId}`, null, gloria);
    ok('A run lists the hirers and the bookings it cancelled', (r.body || []).some((x) => x.bookingNumber === 'HDT-1' && x.outcome === 'booking_cancelled'));
    await api('POST', '/api/ar/receipts', { debtorId: dA, amount: 400, method: 'eft' }, gloria);
    await book(A, '2027-06-01T08:00:00Z');
    r = await api('POST', '/api/venue/debtor-rules/run', { asAt: addDays(due, 80) }, gloria);
    ok('Once the hirer has paid, the next run clears them', r.body.items.some((i) => i.customerId === A.id && i.outcome === 'cleared'));
    ok('…and they are no longer held', !((await api('GET', '/api/venue/debtor-rules/hirers', null, gloria)).body || []).some((h) => h.customerId === A.id));
    ok('Changing the settings needs admin.config', (await api('PUT', '/api/venue/debtor-rules/settings', { enabled: false, overdueDays: 60, action: 'flag' })).status === 401);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  HIRER DEBTOR RULES RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
