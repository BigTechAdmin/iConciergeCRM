/* =============================================================================
 * LGERP build 20a: council enterprise sales from stock (the bonded liquor store
 * and the treated timber plant).
 *
 *   1. Each outlet's store in Stores and Inventory, and prices confirmed.
 *   2. Trade accounts: the liquor licence at the bonded store, credit limits,
 *      and sales that issue the stock out of the store.
 *   3. The monthly statement, and sales charged straight away.
 *   4. Orders for collection: made up, collected and charged, or cancelled.
 *   5. The resident's side: the catalogue (in stock or not, never how many),
 *      ordering, cancelling, applying for an account, and only their own.
 *   6. The menu, permissions, erasure, security, the stamp and the wording.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr20a-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr20atest';
const PORT = 4423;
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
  console.log('LGERP 20a self-test, building a throwaway test database…');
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
    const today = plusDays(0);
    const month = today.slice(0, 7);
    const invCount = async (cust) => Number((await one(`SELECT count(*) AS n FROM property.ar_invoice i JOIN property.ar_debtor d ON d.id = i.debtor_id WHERE d.customer_id=$1`, [cust])).n);
    const onHand = async (item, loc) => Number((await one(`SELECT on_hand FROM property.stock_item_location WHERE stock_item_id=$1 AND location_id=$2`, [item, loc])).on_hand);

    /* Stock in Stores and Inventory: a bonded store and a timber yard, each with items received from a supplier. */
    const unit = (await one(`SELECT id FROM property.stock_unit WHERE lower(code)='each'`)).id;
    const cogs = (await one(`SELECT id FROM property.gl_account WHERE code='5420'`)).id;
    const mkLoc = async (code, name) => (await P('/api/stores/locations', { code, name, kind: 'store' })).body.id;
    const BOND = await mkLoc('BOND20A', 'Bonded store'), YARD = await mkLoc('YARD20A', 'Timber yard');
    const mkItem = async (name, code) => { const r = await P('/api/stores/items', { name, code, unitId: unit }); await tdb.query(`UPDATE property.stock_item SET expense_account_id=$2 WHERE id=$1`, [r.body.id, cogs]); return r.body.id; };
    const RUM = await mkItem('Island rum 700ml', 'RUM700'), WINE = await mkItem('Red wine 750ml', 'WINE750'), POST = await mkItem('Treated pine post 100x100 2.4m', 'POST24'), RAIL = await mkItem('Treated pine rail 75x50 4.8m', 'RAIL48');
    const receive = async (loc, lines) => { const r = await P('/api/stores/receipts', { locationId: loc, receiptDate: today }); for (const [item, q, cost] of lines) await P('/api/stores/receipt-lines', { receiptId: r.body.id, stockItemId: item, quantity: q, unitCost: cost }); return P(`/api/stores/receipts/${r.body.id}/post`, {}); };
    const rc1 = await receive(BOND, [[RUM, 24, 18], [WINE, 12, 9]]), rc2 = await receive(YARD, [[POST, 40, 12], [RAIL, 30, 15]]);
    ok('Stock is received into the two stores through Stores and Inventory', rc1.status < 300 && rc2.status < 300 && (await onHand(RUM, BOND)) === 24 && (await onHand(POST, YARD)) === 40, msgOf(rc1) + msgOf(rc2));

    /* ===================================================================== */
    section('1. Outlets and prices');
    const o0 = await G('/api/enterprise-sales/outlets');
    ok('The two enterprises are there, with no store set yet', o0.status === 200 && o0.body.length === 2 && o0.body.every((o) => !o.stockLocationId));
    ok('With no store, there is nothing on the price list', (await G('/api/enterprise-sales/outlets/bonded_store/prices')).body.length === 0);
    const noStoreSale = await P('/api/enterprise-sales/outlets/bonded_store/sales', { customerId: cA, lines: [{ stockItemId: RUM, quantity: 1 }] });
    ok('…and nothing to sell', noStoreSale.status === 400);
    ok('A store must be one in Stores and Inventory', (await PUT('/api/enterprise-sales/outlets/bonded_store', { stockLocationId: cA })).status === 400);
    await PUT('/api/enterprise-sales/outlets/bonded_store', { stockLocationId: BOND, statementTermsDays: 14 });
    await PUT('/api/enterprise-sales/outlets/timber_plant', { stockLocationId: YARD });
    const pl = await G('/api/enterprise-sales/outlets/bonded_store/prices');
    ok('The price list holds what the store holds, unpriced', pl.body.length === 2 && pl.body.every((p) => p.unitPrice == null) && pl.body.find((p) => p.stockItemId === RUM).onHand === 24);
    const unpriced = await P('/api/enterprise-sales/outlets/bonded_store/sales', { customerId: cA, lines: [{ stockItemId: RUM, quantity: 1 }] });
    ok('Nothing is sold at a price not confirmed', unpriced.status === 400 && /not confirmed a price for Island rum/.test(msgOf(unpriced)), msgOf(unpriced));
    ok('A price is not negative', (await PUT(`/api/enterprise-sales/outlets/bonded_store/prices/${RUM}`, { unitPrice: -1 })).status === 400);
    await PUT(`/api/enterprise-sales/outlets/bonded_store/prices/${RUM}`, { unitPrice: 30, tradeOnly: true }); await P(`/api/enterprise-sales/outlets/bonded_store/prices/${RUM}/confirm`, {});
    await PUT(`/api/enterprise-sales/outlets/bonded_store/prices/${WINE}`, { unitPrice: 15 }); await P(`/api/enterprise-sales/outlets/bonded_store/prices/${WINE}/confirm`, {});
    for (const [it, pr] of [[POST, 22], [RAIL, 27.5]]) { await PUT(`/api/enterprise-sales/outlets/timber_plant/prices/${it}`, { unitPrice: pr }); await P(`/api/enterprise-sales/outlets/timber_plant/prices/${it}/confirm`, {}); }
    await PUT(`/api/enterprise-sales/outlets/timber_plant/prices/${RAIL}`, { unitPrice: 28 });
    ok('Changing a confirmed price clears the confirmation', (await G('/api/enterprise-sales/outlets/timber_plant/prices')).body.find((p) => p.stockItemId === RAIL).confirmed === false);
    await P(`/api/enterprise-sales/outlets/timber_plant/prices/${RAIL}/confirm`, {});

    /* ===================================================================== */
    section('2. Trade accounts and sales');
    const noLic = await P('/api/enterprise-sales/accounts', { outletCode: 'bonded_store', customerId: cA, businessName: 'Burnt Pine Hotel' });
    ok('A bonded store account names the business\'s liquor licence', noLic.status === 400 && /liquor licence/.test(msgOf(noLic)));
    const lic = (await one(`INSERT INTO property.liq_licence (licence_number, licence_class, customer_id, licensee_name, premises, expires_on) VALUES ('LIQ20A1','general',$1,'Burnt Pine Hotel','Burnt Pine Hotel',current_date + 300) RETURNING id`, [cA])).id;
    const acc = await P('/api/enterprise-sales/accounts', { outletCode: 'bonded_store', customerId: cA, businessName: 'Burnt Pine Hotel', liqLicenceId: lic, creditLimit: 500 });
    ok('An account is opened with its licence and limit', acc.status < 300 && /^TA\d+$/.test(acc.body.accountNumber) && acc.body.status === 'open' && acc.body.licenceNumber === 'LIQ20A1' && acc.body.creditLimit === 500, msgOf(acc));
    const A = acc.body.id;
    ok('…one live account for each customer at each enterprise', (await P('/api/enterprise-sales/accounts', { outletCode: 'bonded_store', customerId: cA, liqLicenceId: lic })).status === 400);
    const tradeOnly = await P('/api/enterprise-sales/outlets/bonded_store/sales', { customerId: cB, lines: [{ stockItemId: RUM, quantity: 1 }] });
    ok('A trade only item is not sold without a trade account', tradeOnly.status === 400 && /only on a trade account/.test(msgOf(tradeOnly)));
    const tooMuch = await P('/api/enterprise-sales/outlets/bonded_store/sales', { tradeAccountId: A, lines: [{ stockItemId: RUM, quantity: 20 }] });
    ok('A sale that would pass the credit limit is refused', tooMuch.status === 400 && /credit limit of \$500\.00/.test(msgOf(tooMuch)), msgOf(tooMuch));
    const inv0 = await invCount(cA);
    const s1 = await P('/api/enterprise-sales/outlets/bonded_store/sales', { tradeAccountId: A, lines: [{ stockItemId: RUM, quantity: 6 }, { stockItemId: WINE, quantity: 6 }] });
    ok('A sale on the account (6 rum at 30 and 6 wine at 15, plus GST: 297) waits for the statement', s1.status < 300 && s1.body.total === 297 && !s1.body.invoiceNumber && (await invCount(cA)) === inv0, msgOf(s1));
    ok('…and the stock is issued out of the bonded store through Stores and Inventory', (await onHand(RUM, BOND)) === 18 && (await onHand(WINE, BOND)) === 6 && /\S/.test(s1.body.issueNumber || '') && (await one(`SELECT state FROM property.stock_issue WHERE id=$1`, [s1.body.stockIssueId])).state === 'posted');
    const s2 = await P('/api/enterprise-sales/outlets/bonded_store/sales', { tradeAccountId: A, lines: [{ stockItemId: RUM, quantity: 4 }] });
    ok('A second sale adds to the next statement', s2.status < 300 && (await G(`/api/enterprise-sales/accounts/${A}`)).body.unbilled === 429);
    const over = await P('/api/enterprise-sales/outlets/bonded_store/sales', { tradeAccountId: A, lines: [{ stockItemId: WINE, quantity: 7 }] });
    ok('More than the store holds is refused by Stores and Inventory, and nothing is left behind', over.status === 400 && (await onHand(WINE, BOND)) === 6 && Number((await one(`SELECT count(*) AS n FROM property.ent_sale WHERE trade_account_id=$1`, [A])).n) === 2, msgOf(over));
    await tdb.query(`UPDATE property.liq_licence SET status='suspended' WHERE id=$1`, [lic]);
    const susp = await P('/api/enterprise-sales/outlets/bonded_store/sales', { tradeAccountId: A, lines: [{ stockItemId: WINE, quantity: 1 }] });
    ok('While the liquor licence is not current, nothing is sold on the account', susp.status === 400 && /liquor licence on trade account .* is suspended/.test(msgOf(susp)), msgOf(susp));
    await tdb.query(`UPDATE property.liq_licence SET status='current' WHERE id=$1`, [lic]);
    const ivB = await invCount(cB);
    const cash = await P('/api/enterprise-sales/outlets/timber_plant/sales', { customerId: cB, lines: [{ stockItemId: POST, quantity: 5 }] });
    ok('A sale with no account is charged straight away (5 posts at 22 plus GST)', cash.status < 300 && cash.body.total === 121 && !!cash.body.invoiceNumber && (await invCount(cB)) === ivB + 1 && (await onHand(POST, YARD)) === 35, msgOf(cash));
    ok('A sale needs a customer or an account', (await P('/api/enterprise-sales/outlets/timber_plant/sales', { lines: [{ stockItemId: POST, quantity: 1 }] })).status === 400);
    ok('An account at one enterprise is not used at another', (await P('/api/enterprise-sales/outlets/timber_plant/sales', { tradeAccountId: A, lines: [{ stockItemId: POST, quantity: 1 }] })).status === 400);
    const closeEarly = await P(`/api/enterprise-sales/accounts/${A}/status`, { status: 'closed', note: 'Sold the hotel' });
    ok('An account with sales waiting is not closed before its statement', closeEarly.status === 400 && /Run the statement first/.test(msgOf(closeEarly)));

    /* ===================================================================== */
    section('3. Statements');
    ok('A statement month is written like 2026-11', (await P('/api/enterprise-sales/statements', { month: '11/2026' })).status === 400);
    const st = await P('/api/enterprise-sales/statements', { month });
    ok('The statement charges everything waiting on one invoice', st.status < 300 && st.body.statements === 1 && st.body.total === 429 && (await invCount(cA)) === inv0 + 1, JSON.stringify(st.body));
    const inv = await one(`SELECT i.total, i.due_date FROM property.ar_invoice i JOIN property.ar_debtor d ON d.id=i.debtor_id WHERE d.customer_id=$1 AND i.description LIKE 'Bonded liquor store statement%'`, [cA]);
    ok('…for the total, due on the enterprise\'s terms after the month ends', Number(inv.total) === 429 && ymd(new Date(inv.due_date)) === plusDaysFrom(`${month}-${String(new Date(+month.slice(0, 4), +month.slice(5, 7), 0).getDate()).padStart(2, '0')}`, 14), JSON.stringify(inv));
    ok('Running it again charges nothing twice', (await P('/api/enterprise-sales/statements', { month })).body.statements === 0);
    const afterSt = await G(`/api/enterprise-sales/accounts/${A}`);
    ok('The account shows the sales on the statement and nothing waiting', afterSt.body.unbilled === 0 && afterSt.body.sales.every((s) => s.statementMonth === month));

    /* ===================================================================== */
    section('4. Orders for collection');
    ok('The bonded store does not take orders', (await P('/api/enterprise-sales/orders', { outletCode: 'bonded_store', customerId: cB, lines: [{ stockItemId: WINE, quantity: 1 }] })).status === 400);
    ok('A date wanted is not in the past', (await P('/api/enterprise-sales/orders', { outletCode: 'timber_plant', customerId: cB, wantedBy: plusDays(-1), lines: [{ stockItemId: POST, quantity: 1 }] })).status === 400);
    const ord = await P('/api/enterprise-sales/orders', { outletCode: 'timber_plant', customerId: cC, wantedBy: plusDays(5), lines: [{ stockItemId: POST, quantity: 10 }, { stockItemId: RAIL, quantity: 8 }] });
    ok('An order is placed with an estimate (10 x 22 + 8 x 28, plus GST: 488.40), and nothing leaves the store', ord.status < 300 && /^ORD\d+$/.test(ord.body.orderNumber) && ord.body.estimate === 488.4 && ord.body.status === 'placed' && (await onHand(POST, YARD)) === 35, msgOf(ord));
    const O = ord.body.id;
    ok('An order opens with its lines', (await G(`/api/enterprise-sales/orders/${O}`)).body.lines.length === 2);
    ok('An order is not collected before it is made up', (await P(`/api/enterprise-sales/orders/${O}/collect`, {})).status === 400);
    const big = await P('/api/enterprise-sales/orders', { outletCode: 'timber_plant', customerId: cC, lines: [{ stockItemId: RAIL, quantity: 100 }] });
    const bigReady = await P(`/api/enterprise-sales/orders/${big.body.id}/ready`, {});
    ok('An order the store cannot fill is not marked ready', bigReady.status === 400 && /does not hold 100/.test(msgOf(bigReady)));
    ok('Cancelling needs a reason', (await P(`/api/enterprise-sales/orders/${big.body.id}/cancel`, {})).status === 400);
    const bigC = await P(`/api/enterprise-sales/orders/${big.body.id}/cancel`, { note: 'We cannot get that many rails this season' });
    ok('…and records it', bigC.status < 300 && bigC.body.status === 'cancelled');
    const rd = await P(`/api/enterprise-sales/orders/${O}/ready`, { note: 'Collect from the plant gate, Taylors Road' });
    ok('The order is made up and ready to collect', rd.status < 300 && rd.body.status === 'ready');
    const ivC = await invCount(cC);
    const col = await P(`/api/enterprise-sales/orders/${O}/collect`, {});
    ok('Collected: the stock is issued and the order charged', col.status < 300 && col.body.status === 'collected' && !!col.body.saleId && (await onHand(POST, YARD)) === 25 && (await onHand(RAIL, YARD)) === 22 && (await invCount(cC)) === ivC + 1, msgOf(col));
    ok('…once', (await P(`/api/enterprise-sales/orders/${O}/collect`, {})).status === 400);
    const dash = await G('/api/enterprise-sales/dashboard');
    ok('The dashboard counts accounts, orders and prices', dash.status === 200 && dash.body.accounts === 1 && dash.body.ordersPlaced === 0 && dash.body.unconfirmedPrices === 0 && dash.body.outletsWithoutStore === 0, JSON.stringify(dash.body));
    ok('The sales and orders lists work', (await G('/api/enterprise-sales/sales?outlet=bonded_store')).body.length === 2 && (await G('/api/enterprise-sales/orders?status=collected')).body.length === 1 && (await G(`/api/enterprise-sales/sales/${s1.body.id}`)).body.lines.length === 2);

    /* ===================================================================== */
    section('5. The resident\'s side');
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'en.a@example.test', crypt('EnA1!xxx', gen_salt('bf',10)), true, now()), ($2,'en.b@example.test', crypt('EnB1!xxx', gen_salt('bf',10)), true, now()), ($3,'en.c@example.test', crypt('EnC1!xxx', gen_salt('bf',10)), true, now())`, [cA, cB, cC]);
    const tok = async (e, p) => (await api('POST', '/api/portal/login', { email: e, password: p })).body?.token;
    const tA = await tok('en.a@example.test', 'EnA1!xxx'), tB = await tok('en.b@example.test', 'EnB1!xxx'), tC = await tok('en.c@example.test', 'EnC1!xxx');
    const catB = await api('GET', '/api/portal/enterprises/timber_plant/catalogue', null, tB);
    ok('The timber catalogue shows prices with GST and whether in stock, never how many', catB.status === 200 && catB.body.items.length === 2 && catB.body.items.find((i) => i.stockItemId === POST).unitPrice === 24.2 && catB.body.items.every((i) => typeof i.inStock === 'boolean' && !('onHand' in i)) && !JSON.stringify(catB.body).includes('"25"'));
    const bondB = await api('GET', '/api/portal/enterprises/bonded_store/catalogue', null, tB), bondA = await api('GET', '/api/portal/enterprises/bonded_store/catalogue', null, tA);
    ok('Trade only items are shown only to a resident with an open account', bondB.body.items.length === 1 && bondA.body.items.length === 2);
    const po = await api('POST', '/api/portal/enterprises/orders', { outletCode: 'timber_plant', lines: [{ stockItemId: POST, quantity: 3 }], wantedBy: plusDays(3), customerId: cC }, tB);
    ok('A resident orders timber, as themselves whatever the body says', po.status < 300 && po.body.estimate === 72.6 && (await one(`SELECT customer_id, placed_in_app FROM property.ent_order WHERE id=$1`, [po.body.id])).customer_id === cB, msgOf(po));
    const poTrade = await api('POST', '/api/portal/enterprises/orders', { outletCode: 'timber_plant', tradeAccountId: A, lines: [{ stockItemId: POST, quantity: 1 }] }, tB);
    ok('…and cannot order on someone else\'s trade account', poTrade.status === 403);
    const cxOther = await api('POST', `/api/portal/enterprises/orders/${po.body.id}/cancel`, {}, tC);
    ok('A resident cannot cancel another\'s order', cxOther.status === 403);
    const cx = await api('POST', `/api/portal/enterprises/orders/${po.body.id}/cancel`, {}, tB);
    ok('…but cancels their own while it is still with the council', cx.status < 300 && cx.body.status === 'cancelled');
    const mC = await api('GET', '/api/portal/enterprises', null, tC);
    ok('A resident sees only their own orders, with the reason a cancelled one was cancelled', mC.status === 200 && mC.body.orders.length === 2 && mC.body.orders.some((o) => o.status === 'cancelled' && /rails this season/.test(o.statusNote)) && mC.body.accounts.length === 0 && !JSON.stringify(mC.body).includes('Burnt Pine'));
    const mA = await api('GET', '/api/portal/enterprises', null, tA);
    ok('The account holder sees their account, its sales and statement, and their licence', mA.body.accounts.length === 1 && mA.body.accounts[0].sales.length === 2 && mA.body.accounts[0].sales.every((s) => s.statementMonth === month) && mA.body.licences.length === 1);
    const lic2 = (await one(`INSERT INTO property.liq_licence (licence_number, licence_class, customer_id, licensee_name, premises, expires_on) VALUES ('LIQ20A2','club',$1,'Bowls Club','Bowls Club',current_date + 300) RETURNING id`, [cB])).id;
    const apOther = await api('POST', '/api/portal/enterprises/accounts', { outletCode: 'bonded_store', liqLicenceId: lic }, tB);
    ok('A resident cannot apply on someone else\'s liquor licence', apOther.status === 403);
    const ap = await api('POST', '/api/portal/enterprises/accounts', { outletCode: 'bonded_store', liqLicenceId: lic2, businessName: 'Island Bowls Club', creditLimit: 99999 }, tB);
    ok('A licence holder applies for a bonded store account; it waits for an officer, with no limit of their choosing', ap.status < 300 && ap.body.status === 'pending' && (await one(`SELECT credit_limit, applied_in_app FROM property.ent_trade_account WHERE id=$1`, [ap.body.id])).credit_limit === null, msgOf(ap));
    const refNo = await P(`/api/enterprise-sales/accounts/${ap.body.id}/status`, { status: 'refused' });
    ok('Refusing an application needs a reason', refNo.status === 400);
    const okd = await P(`/api/enterprise-sales/accounts/${ap.body.id}/status`, { status: 'open', creditLimit: 300 });
    ok('An officer opens it with a limit', okd.status < 300 && okd.body.status === 'open' && okd.body.creditLimit === 300 && !!okd.body.openedOn);
    ok('Nobody signed out sees anything', [401, 403].includes((await api('GET', '/api/portal/enterprises')).status));
    const audited = await one(`SELECT count(*)::int AS n FROM audit.audit_log WHERE entity_table IN ('ent_sale','ent_trade_account','ent_order','ent_price') AND changed_by IS NOT NULL`);
    ok('Staff changes are attributed in the audit log', audited.n > 5);

    /* ===================================================================== */
    section('6. The menu, permissions, erasure, security, the stamp and the wording');
    const ctl = read(path.join(API, 'enterprise-sales', 'enterprise-sales.controller.ts'));
    ok('Account status needs the register permission; stores and prices need configuration', /@RequirePermission\('councilsvc\.register'\) @Post\('accounts\/:id\/status'\)/.test(ctl) && /@RequirePermission\('councilsvc\.config'\) @Put\('outlets\/:code\/prices\/:item'\)/.test(ctl) && /@RequirePermission\('councilsvc\.config'\) @Put\('outlets\/:code'\)/.test(ctl));
    const svc = read(path.join(API, 'enterprise-sales', 'enterprise-sales.service.ts'));
    ok('Sales go through Stores and Inventory rather than moving stock themselves', /this\.stores\.postIssue/.test(svc) && !/UPDATE property\.stock_item_location/.test(svc));
    const portalCtl = code(path.join(API, 'portal', 'portal.controller.ts'));
    ok('The resident routes take the customer from the session', /placeMyOrder[\s\S]{0,400}residentCustomerId: me/.test(portalCtl) && /applyTradeAccount[\s\S]{0,400}residentCustomerId: me/.test(portalCtl));
    const ws = read(path.join(WEB, 'CouncilServicesWorkspace.tsx'));
    ok('The menu has both enterprises, trade accounts and orders, and the price lists under Setup and Maintenance', ['Bonded Liquor Store', 'Treated Timber Plant', 'Trade Accounts', 'Orders for Collection', 'Enterprise Price Lists'].every((l) => ws.includes(`label: '${l}'`)));
    const menuRows = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
    ok('…and the menu record knows them', ['councilsvc:bonded', 'councilsvc:timber', 'councilsvc:entaccounts', 'councilsvc:entorders', 'councilsvc:entprices'].every((k) => menuRows.some((r) => r.key === k)));
    const pack = read(path.join(API, 'council-services', 'council-packs.ts'));
    ok('The old generic bonded store and timber services are gone from the pack, and named where they are handled', !/NIRC-LIQBOND/.test(pack) && !/NIRC-TANALITH/.test(pack) && /Bonded Liquor Store/.test(pack) && /Treated Timber Plant/.test(pack));
    const erasure = read(path.join(API, 'privacy', 'erasure.plan.ts'));
    ok('The erasure plan classifies the accounts, orders and sales', ['ent_trade_account', 'ent_order', 'ent_sale'].every((t2) => new RegExp(`entity: 'property\\.${t2}'`).test(erasure)));
    const sec = read(path.join(__dirname, 'securitytest.js'));
    ok('The security suite drives the resident enterprise routes', /p: '\/api\/portal\/enterprises', how: 'session'/.test(sec) && /p: '\/api\/portal\/enterprises\/orders\/:id\/cancel', how: 'idor'/.test(sec));
    for (const dir of [MOB, MOB2]) ok(`The resident app has Timber and trade accounts, reached from Utilities & Registry (${path.basename(path.dirname(dir))})`, /navigate\('MyEnterprises'\)/.test(read(path.join(dir, 'screens', 'CouncilServicesScreen.tsx'))) && fs.existsSync(path.join(dir, 'screens', 'MyEnterprisesScreen.tsx')));
    ok('The two resident app folders are identical for the new screen', read(path.join(MOB, 'screens', 'MyEnterprisesScreen.tsx')) === read(path.join(MOB2, 'screens', 'MyEnterprisesScreen.tsx')));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-20a', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    ok('What\'s New records this delivery', wn.includes('council enterprise sales: build crm-2026-11-20a'));
    const words = [read(path.join(WEB, 'EnterpriseSales.tsx')), read(path.join(MOB, 'screens', 'MyEnterprisesScreen.tsx')), svc, read(path.join(__dirname, 'migrations', '0481_enterprise_sales_20a.sql')), wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
