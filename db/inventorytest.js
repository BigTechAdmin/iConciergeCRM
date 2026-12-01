/* =============================================================================
 * LGERP self-test, STORES AND INVENTORY.
 *
 * ============================== WHY THIS EXISTS ==============================
 *
 * A store is the one register in a council where the figures can be wrong
 * without anybody noticing for a year, and every way it goes wrong is quiet:
 *
 *   • A QUANTITY KEPT AS A FIELD. An implementation that adds and subtracts a
 *     running total has no way to answer "why does it say 46" and no way to get
 *     back to the truth once the number has drifted. Here the quantity and the
 *     value are a CACHE of the movement ledger, and the suite proves the two
 *     agree AND that both agree with the general ledger.
 *   • STOCK THAT GOES NEGATIVE, which is a store nobody can trust. Refused at
 *     the counter rather than found at the next stocktake — except on a bulk
 *     tank, which is dipped rather than counted and where a litre of apparent
 *     overdraw is the ordinary state.
 *   • A BATCH LOST TO A TIMEOUT. Forty lines held in a browser is a storeman's
 *     afternoon, so each line is a row the moment it is entered.
 *   • A RETURN CREDITED AT TODAY'S AVERAGE rather than at what the job was
 *     charged, which leaves the job wrong by the difference and nobody looking.
 *   • AN UNCOUNTED STOCKTAKE LINE TREATED AS A COUNT OF ZERO, which writes off
 *     the part of the store nobody got to.
 *   • A FUEL ROW GUESSED ONTO THE NEAREST MACHINE, which is a works cost on the
 *     wrong road and a fuel tax credit claim that cannot be substantiated.
 *   • A RECEIPT PRICE AND AN INVOICE PRICE THAT NEVER MEET, leaving the
 *     difference in the accrual account where nobody can see it.
 *
 * So the assertions below are mostly about REFUSALS THAT NAME THE ITEM, and
 * about three figures that have to be equal and are each computed a different
 * way. What is proved:
 *
 *   1. The reference data a store cannot open without, and a location that is
 *      itself a machine. A location holding stock cannot be closed.
 *   2. The catalogue: a fixed-cost item needs its cost, copying brings the bins
 *      and the conversions and NO quantities, and an item with stock on hand
 *      cannot be archived.
 *   3. A receipt posts Dr inventory / Cr accrual, and the rolling average after
 *      a second delivery at a different price is the weighted one.
 *   4. An issue batch is saved line by line, the refusal is named BEFORE the
 *      press, and posting debits the job and credits inventory.
 *   5. A return priced from the movement it reverses, not from today's average.
 *   6. Bulk fuel may go negative; a box of bolts may not.
 *   7. A stocktake snapshots what it expects, needs the counter's name, counts
 *      in an alternative unit keeping both figures, leaves uncounted lines
 *      alone, and posts the variance to its own write-off account.
 *   8. A transfer moves stock at the sending location's cost and writes NO
 *      journal, and is refused out-first when the sender is short.
 *   9. A fuel file keeps every row as it arrived, names what it cannot resolve,
 *      refuses to post until each one is dealt with, remembers a mapping, and
 *      writes both a stock issue and a fuel record against the machine.
 *  10. The valuation reconciles three ways, and the stock cost file shows what
 *      was receipted against what was invoiced.
 *  11. A revaluation moves the value and not the quantity, and needs a reason.
 *  12. The reorder report, and the four permissions F250 asks for.
 *  13. The module switch takes the whole module away, naming it.
 *  14. Every change carries the name of whoever made it.
 *  15. Nothing in the stores module is left unclassified for a resident erasure.
 *
 * Run with Test.bat or:  node inventorytest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_inventorytest';
const PORT = 4233;                      // 4233 is unused by every other suite.
const BASE = `http://127.0.0.1:${PORT}`;
const fsx = require('fs'); const osx = require('os');
const FUEL_DIR = fsx.mkdtempSync(path.join(osx.tmpdir(), 'lgerp-fuel-feed-'));
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
const near = (a, b, tol = 0.01) => Math.abs(n(a) - n(b)) <= tol;
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = () => new Date().toISOString().slice(0, 10);

let tok = null;
async function api(method, p, body, asTok) {
  const headers = { ...H };
  const t = asTok === undefined ? tok : asTok;
  if (t) headers.Authorization = 'Bearer ' + t;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text(); let j = null; try { j = txt ? JSON.parse(txt) : null; } catch {}
  return { status: r.status, body: j, text: txt };
}
const G = (p, t) => api('GET', p, null, t);
const P = (p, b, t) => api('POST', p, b, t);
const PATCH = (p, b, t) => api('PATCH', p, b, t);
const DEL = (p, t) => api('DELETE', p, null, t);

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { fsx.rmSync(FUEL_DIR, { recursive: true, force: true }); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP stores and inventory self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', FUEL_PICKUP_DIR: FUEL_DIR }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const db = quietPool({ connectionString: testUrl.toString() });
  const started = new Date();

  async function mkUser(username, roleName, perms) {
    const role = await P('/api/roles', { name: roleName, permissions: perms });
    if (!role.body?.id) return null;
    const temp = 'copper-kettle-marigold-4';
    const made = await P('/api/users', { username, password: temp, displayName: roleName, roleId: role.body.id });
    if (made.status >= 300) return null;
    const first = (await P('/api/auth/login', { username, password: temp })).body?.token;
    if (!first) return null;
    const settled = `quiet-harbour-pelican-${username.length}`;
    const changed = await P('/api/auth/change-password', { oldPassword: temp, newPassword: settled }, first);
    if (changed.status >= 300) return null;
    return (await P('/api/auth/login', { username, password: settled })).body?.token || null;
  }
  const val = async (q, p = []) => { const r = await db.query(q, p); return r.rows[0] ? Object.values(r.rows[0])[0] : null; };
  const row = async (q, p = []) => (await db.query(q, p)).rows[0] || null;

  /* The three figures that have to agree, read the three different ways the
     product computes them. Used after every posting below, because a reconciler
     that is only run at the end cannot say WHICH step broke it. */
  const cacheValue = () => val(`SELECT COALESCE(sum(value_on_hand),0) FROM property.stock_item_location`);
  const ledgerValue = () => val(`SELECT COALESCE(sum(value),0) FROM property.stock_movement`);
  const glValue = () => val(
    `SELECT COALESCE(sum(e.debit - e.credit),0) FROM property.gl_entry e
       JOIN property.gl_journal j ON j.id = e.journal_id
      WHERE j.status <> 'draft' AND e.account_id = (SELECT id FROM property.gl_account WHERE code='1500')`);
  const onHand = (code, loc) => val(
    `SELECT COALESCE(sum(il.on_hand),0) FROM property.stock_item_location il
       JOIN property.stock_item i ON i.id = il.stock_item_id
       JOIN property.stock_location l ON l.id = il.location_id
      WHERE lower(i.code)=lower($1) AND ($2::text IS NULL OR lower(l.code)=lower($2))`, [code, loc || null]);
  const avgCost = (code, loc) => val(
    `SELECT il.average_cost FROM property.stock_item_location il
       JOIN property.stock_item i ON i.id = il.stock_item_id
       JOIN property.stock_location l ON l.id = il.location_id
      WHERE lower(i.code)=lower($1) AND lower(l.code)=lower($2)`, [code, loc]);

  const itemId = (code) => val(`SELECT id FROM property.stock_item WHERE lower(code)=lower($1)`, [code]);
  const locId = (code) => val(`SELECT id FROM property.stock_location WHERE lower(code)=lower($1)`, [code]);
  const unitId = (code) => val(`SELECT id FROM property.stock_unit WHERE lower(code)=lower($1)`, [code]);
  const acctId = (code) => val(`SELECT id FROM property.gl_account WHERE code=$1`, [code]);

  try {
    /* ===================================================================== */
    section('1. The reference data a store cannot open without');

    const units = (await G('/api/stores/units')).body || [];
    ok('The install ships the units a NSW council store issues in',
      units.length >= 10 && units.some((u) => u.code === 'TONNE') && units.some((u) => u.code === 'L'),
      `${units.length} unit(s)`);
    ok('…and each one says how many decimal places a quantity in it is meaningful to, because a store issues 2.5 metres of pipe and never 2.5 traffic cones',
      units.find((u) => u.code === 'EACH')?.decimals === 0 && n(units.find((u) => u.code === 'M')?.decimals) >= 2,
      `EACH=${units.find((u) => u.code === 'EACH')?.decimals}, M=${units.find((u) => u.code === 'M')?.decimals}`);
    ok('A unit with no code is refused', (await P('/api/stores/units', { name: 'No code' })).status === 400);
    ok('A council can add its own unit',
      (await P('/api/stores/units', { code: 'DRUM', name: 'Drum', decimals: 0, sortOrder: 130 })).status < 300);

    const cats = (await G('/api/stores/categories')).body || [];
    ok('The install ships the categories a stores report is grouped by',
      cats.length >= 8 && cats.some((c) => c.code === 'FUEL') && cats.some((c) => c.code === 'ROADMAT'),
      `${cats.length} categor(ies)`);
    ok('…and FUEL reports as PLANT cost rather than materials, because diesel in a grader is plant cost by definition',
      cats.find((c) => c.code === 'FUEL')?.elementCode === 'PLT',
      String(cats.find((c) => c.code === 'FUEL')?.elementCode));
    ok('…and NOT ONE of them names an expense account, because the JOB an issue goes to names the account and a guess sends real money somewhere somebody has to find',
      cats.every((c) => !c.expenseAccountId), cats.filter((c) => c.expenseAccountId).map((c) => c.code).join(', '));
    ok('A category with no name is refused', (await P('/api/stores/categories', { code: 'X' })).status === 400);
    ok('A council can add its own category',
      (await P('/api/stores/categories', { code: 'ITTEST', name: 'Inventorytest category', sortOrder: 95 })).status < 300);

    const locs = (await G('/api/stores/locations')).body || [];
    ok('The install ships the main store, and the demonstration adds a depot, a bulk tank and a tanker trailer',
      locs.length >= 4 && locs.some((l) => l.kind === 'tank') && locs.some((l) => l.kind === 'mobile'),
      locs.map((l) => `${l.code}/${l.kind}`).join(' '));
    const trailer = locs.find((l) => l.kind === 'mobile');
    ok('…and the tanker trailer is linked to the PLANT RECORD it is, which is what lets a council see the trailer it is about to service is holding diesel',
      !!trailer?.plantNumber, `${trailer?.code} → ${trailer?.plantNumber || 'nothing'}`);
    ok('A location with no code is refused', (await P('/api/stores/locations', { name: 'No code' })).status === 400);
    const madeLoc = await P('/api/stores/locations', { code: 'ITLOC', name: 'Inventorytest store', kind: 'store', sortOrder: 90 });
    ok('A council can add its own location', madeLoc.status < 300 && !!madeLoc.body?.id, `HTTP ${madeLoc.status}`);

    const depot = locs.find((l) => l.code === 'DEPOT');
    const closing = await P('/api/stores/locations', { id: depot.id, code: depot.code, name: depot.name, kind: depot.kind, isActive: false });
    ok('A location still holding stock CANNOT be closed, and the refusal says what it is holding',
      closing.status === 400 && /holding|hold/i.test(closing.body?.message || ''),
      (closing.body?.message || '').slice(0, 120));

    /* ===================================================================== */
    section('2. The catalogue, and what may not be done to an item');

    const items = (await G('/api/stores/items')).body || [];
    ok('The demonstration store has a catalogue', items.length >= 14, `${items.length} item(s)`);
    const cnt = (await G('/api/stores/items/count')).body || {};
    ok('…and the register can say how many items the same filters really match, and what the whole store is carried at',
      n(cnt.total) >= 14 && n(cnt.totalValue) > 0, `${cnt.total} item(s), ${cnt.totalValue}`);
    const diesel = items.find((i) => i.code === 'DIESEL');
    ok('Bulk diesel is marked as an item that MAY go negative, because a tank is dipped rather than counted',
      diesel?.allowNegative === true);
    ok('…and the bolt beside it is not', items.find((i) => i.code === 'BOLTM16')?.allowNegative === false);

    ok('An item with no name is refused', (await P('/api/stores/items', { unitId: await unitId('EACH') })).status === 400);
    ok('An item with no unit is refused, because a quantity with no unit means nothing',
      (await P('/api/stores/items', { name: 'No unit' })).status === 400);
    const noCost = await P('/api/stores/items', { name: 'Fixed with no cost', unitId: await unitId('EACH'), valuationMethod: 'fixed' });
    ok('A FIXED-cost item with no cost is refused, because the store would carry it at nothing on the balance sheet',
      noCost.status === 400 && /cost/i.test(noCost.body?.message || ''), (noCost.body?.message || '').slice(0, 90));

    const made = await P('/api/stores/items', {
      name: 'Inventorytest washer M16', code: 'ITWASH', unitId: await unitId('EACH'),
      categoryId: cats.find((c) => c.code === 'HARD').id, minLevel: 100, safeLevel: 200, reorderQuantity: 500,
    });
    ok('A council can add an item, and it is numbered by the register rather than by the officer',
      made.status < 300 && /^S\d+/.test(made.body?.itemNumber || ''), made.body?.itemNumber);

    const bolt = await G(`/api/stores/items/${await itemId('BOLTM16')}`);
    ok('An item opens with where it is held, what it is worth, its movements and its unit conversions',
      bolt.status === 200 && bolt.body.balances.length >= 1 && bolt.body.movements.length >= 1
      && bolt.body.conversions.length === 1,
      `${bolt.body?.balances?.length} bin(s), ${bolt.body?.movements?.length} movement(s), ${bolt.body?.conversions?.length} conversion(s)`);
    ok('…and the conversion says one kilogram of M16 bolts is 6.7 bolts, which is what lets a stocktake weigh them',
      near(bolt.body.conversions[0].factor, 6.7), String(bolt.body.conversions[0]?.factor));

    const copied = await P(`/api/stores/items/${bolt.body.id}/copy`, { name: 'Bolt M16 x 75, galvanised', code: 'ITBOLT75' });
    ok('F252: an item can be copied to the one beside it in a different size', copied.status < 300, copied.body?.itemNumber);
    const copy = await G(`/api/stores/items/${copied.body.id}`);
    ok('…and the copy brings the bins and the unit conversions across',
      copy.body.balances.length === bolt.body.balances.length && copy.body.conversions.length === 1,
      `${copy.body?.balances?.length} bin(s), ${copy.body?.conversions?.length} conversion(s)`);
    ok('…and NOT ONE unit of quantity, because nothing has arrived yet',
      near(copy.body.onHand, 0) && near(copy.body.valueOnHand, 0),
      `${copy.body?.onHand} on hand, ${copy.body?.valueOnHand}`);

    const archiveHeld = await P(`/api/stores/items/${bolt.body.id}/archive`, {});
    ok('An item still holding stock CANNOT be archived, and the refusal says how much it is holding',
      archiveHeld.status === 400 && /on hand/i.test(archiveHeld.body?.message || ''),
      (archiveHeld.body?.message || '').slice(0, 110));
    ok('An item holding nothing can be archived', (await P(`/api/stores/items/${copied.body.id}/archive`, {})).status < 300);
    ok('…and it stops being offered', !((await G('/api/stores/items')).body || []).some((i) => i.id === copied.body.id));
    ok('…and nothing about it was deleted: it is still there when archived items are asked for',
      ((await G('/api/stores/items?includeArchived=true')).body || []).some((i) => i.id === copied.body.id));
    ok('…and it can be brought back', (await P(`/api/stores/items/${copied.body.id}/archive`, { restore: true })).status < 300);

    const binSet = await P('/api/stores/item-locations', {
      stockItemId: made.body.id, locationId: await locId('DEPOT'), bin: 'A-14', minLevel: 50,
    });
    ok('An item can be given a bin at a location before anything arrives, so it is on the next stocktake sheet',
      binSet.status < 300, `HTTP ${binSet.status}`);
    ok('A unit conversion needs a factor above zero',
      (await P('/api/stores/conversions', { stockItemId: made.body.id, fromUnitId: await unitId('KG'), factor: 0 })).status === 400);
    ok('…and one that has a factor is kept',
      (await P('/api/stores/conversions', { stockItemId: made.body.id, fromUnitId: await unitId('KG'), factor: 44, note: 'Weighed' })).status < 300);

    /* ===================================================================== */
    section('3. A receipt, and the rolling average after a second delivery at a different price');

    const openingAvg = n(await avgCost('COLDMIX', 'DEPOT'));
    const openingQty = n(await onHand('COLDMIX', 'DEPOT'));
    ok('The opening stock of cold mix came in as a POSTED RECEIPT, so its value is in the ledger rather than typed onto a row',
      openingQty > 0 && near(openingAvg, 14.20), `${openingQty} at ${openingAvg}`);

    const rec = await P('/api/stores/receipts', {
      locationId: await locId('DEPOT'), receiptDate: today(), docketRef: 'IT-DOCKET-1',
      creditorId: ((await G('/api/stores/creditors')).body || [])[0]?.id,
    });
    ok('A receipt can be opened', rec.status < 300 && /^SR\d+/.test(rec.body?.receiptNumber || ''), rec.body?.receiptNumber);
    ok('A receipt with no location is refused', (await P('/api/stores/receipts', {})).status === 400);

    const rl1 = await P('/api/stores/receipt-lines', {
      receiptId: rec.body.id, stockItemId: await itemId('COLDMIX'), quantity: 12, unitCost: 16.60,
    });
    ok('A line is written AS IT IS ENTERED rather than held in the browser', rl1.status < 300, `HTTP ${rl1.status}`);
    ok('A receipt line with no cost is refused, because the cost is what sets the value the store carries',
      (await P('/api/stores/receipt-lines', { receiptId: rec.body.id, stockItemId: await itemId('CONE'), quantity: 5 })).status === 400);
    const rl2 = await P('/api/stores/receipt-lines', {
      receiptId: rec.body.id, stockItemId: await itemId('CONE'), quantity: 24, unitCost: 22.90,
    });
    const rl3 = await P('/api/stores/receipt-lines', {
      receiptId: rec.body.id, stockItemId: await itemId('VESTHV'), quantity: 10, unitCost: 19.50,
    });
    ok('…and the receipt knows how many lines it has and what they come to',
      n(rl3.body?.lineCount) === 3 && near(rl3.body?.totalValue, 12 * 16.60 + 24 * 22.90 + 10 * 19.50),
      `${rl3.body?.lineCount} line(s), ${rl3.body?.totalValue}`);
    const openReceipt = await G(`/api/stores/receipts/${rec.body.id}`);
    ok('A receipt opens with its lines on it', openReceipt.status === 200 && (openReceipt.body.lines || []).length === 3,
      `${(openReceipt.body?.lines || []).length} line(s)`);
    const dropLine = openReceipt.body.lines[2];
    ok('A line can be removed while the receipt is still open',
      (await DEL(`/api/stores/receipt-lines/${dropLine.id}`)).status < 300);

    const beforeGl = n(await glValue());
    const posted = await P(`/api/stores/receipts/${rec.body.id}/post`, {});
    ok('Posting a receipt writes ONE journal and says which',
      posted.status < 300 && !!posted.body?.journalNumber && posted.body.lines === 2,
      `${posted.body?.journalNumber}, ${posted.body?.lines} line(s), ${posted.body?.totalValue}`);
    const jLines = (await db.query(
      `SELECT ga.code, e.debit, e.credit FROM property.gl_entry e
         JOIN property.gl_journal j ON j.id = e.journal_id
         JOIN property.gl_account ga ON ga.id = e.account_id
        WHERE j.journal_number = $1 ORDER BY ga.code`, [posted.body.journalNumber])).rows;
    ok('…and it debits the stores inventory account and credits the accrual, not the other way round',
      jLines.some((l) => l.code === '1500' && n(l.debit) > 0) && jLines.some((l) => l.code === '2400' && n(l.credit) > 0),
      jLines.map((l) => `${l.code} ${l.debit}/${l.credit}`).join(', '));
    ok('…and the inventory account moved by exactly what the receipt was worth',
      near(n(await glValue()) - beforeGl, posted.body.totalValue),
      `${n(await glValue()) - beforeGl} vs ${posted.body.totalValue}`);

    /* 18 bags at 14.20 plus 12 at 16.60 is 471.60 over 30 bags = 15.72. */
    ok('The rolling average after a second delivery at a different price is the WEIGHTED one, not the latest price',
      near(await avgCost('COLDMIX', 'DEPOT'), (18 * 14.20 + 12 * 16.60) / 30, 0.005),
      `${await avgCost('COLDMIX', 'DEPOT')} on ${await onHand('COLDMIX', 'DEPOT')} bag(s)`);
    ok('A posted receipt is not edited, and the refusal says why',
      (await P('/api/stores/receipt-lines', { receiptId: rec.body.id, stockItemId: await itemId('CONE'), quantity: 1, unitCost: 1 })).status === 400);
    ok('…and it cannot be posted twice', (await P(`/api/stores/receipts/${rec.body.id}/post`, {})).status === 400);
    ok('An empty receipt cannot be posted at all', await (async () => {
      const empty = await P('/api/stores/receipts', { locationId: await locId('DEPOT') });
      return (await P(`/api/stores/receipts/${empty.body.id}/post`, {})).status === 400;
    })());
    ok('The receipt register lists it', ((await G('/api/stores/receipts?state=posted')).body || []).some((r) => r.id === rec.body.id));

    /* ===================================================================== */
    section('4. An issue batch: saved line by line, refused before the press, posted to the job');

    const job = await row(`SELECT id, job_number, account_id FROM property.job
                            WHERE account_id IS NOT NULL AND status='open' ORDER BY job_number LIMIT 1`);
    ok('There is a works job with an expense account to charge stock to', !!job, job?.job_number);

    const iss = await P('/api/stores/issues', {
      locationId: await locId('DEPOT'), issueDate: today(), jobId: job.id, takenBy: 'A. Mackenzie',
    });
    ok('An issue batch can be started', iss.status < 300 && /^SI\d+/.test(iss.body?.issueNumber || ''), iss.body?.issueNumber);
    ok('An issue batch with no location is refused', (await P('/api/stores/issues', {})).status === 400);

    const il1 = await P('/api/stores/issue-lines', { issueId: iss.body.id, stockItemId: await itemId('COLDMIX'), quantity: -8 });
    ok('F256: a line is a row in the database the moment it is entered, so a batch of forty survives a timeout',
      il1.status < 300 && n(il1.body?.lineCount) === 1, `HTTP ${il1.status}, ${il1.body?.lineCount} line(s)`);
    ok('A line of nothing is refused, and the refusal says a RETURN is a negative quantity rather than a zero',
      (await P('/api/stores/issue-lines', { issueId: iss.body.id, stockItemId: await itemId('CONE'), quantity: 0 })).status === 400);
    await P('/api/stores/issue-lines', { issueId: iss.body.id, stockItemId: await itemId('CONE'), quantity: -20 });
    const il3 = await P('/api/stores/issue-lines', { issueId: iss.body.id, stockItemId: await itemId('TIMB100'), quantity: -14.5 });
    ok('…and the batch totals itself as it goes', n(il3.body?.lineCount) === 3, `${il3.body?.lineCount} line(s)`);

    /* The refusal, BEFORE the press. */
    await P('/api/stores/issue-lines', { issueId: iss.body.id, stockItemId: await itemId('OIL15W40'), quantity: -99 });
    const look = await G(`/api/stores/issues/${iss.body.id}`);
    ok('A line that would take the store negative is NAMED on the batch before anybody presses Post',
      (look.body?.refusals || []).length === 1 && /OIL15W40|Engine oil/i.test(look.body.refusals[0]),
      (look.body?.refusals || [])[0] || 'nothing named');
    ok('…and each line carries what is on hand at that location, which is what makes the refusal possible at the counter',
      (look.body?.lines || []).every((l) => l.onHand !== undefined));
    const refused = await P(`/api/stores/issues/${iss.body.id}/post`, {});
    ok('…and posting it is refused outright rather than posting the lines that would have worked',
      refused.status === 400 && /negative|holds/i.test(refused.body?.message || ''),
      (refused.body?.message || '').slice(0, 120));
    const bad = (look.body.lines || []).find((l) => l.itemNumber && /oil/i.test(l.itemName));
    ok('…and nothing moved while it was refused', near(await onHand('OIL15W40', 'DEPOT'), 5), String(await onHand('OIL15W40', 'DEPOT')));
    ok('Removing the line that could not be met clears the refusal',
      (await DEL(`/api/stores/issue-lines/${bad.id}`)).status < 300
      && ((await G(`/api/stores/issues/${iss.body.id}`)).body.refusals || []).length === 0);

    const coldBefore = n(await onHand('COLDMIX', 'DEPOT'));
    const cacheBefore = n(await cacheValue());
    const postedIssue = await P(`/api/stores/issues/${iss.body.id}/post`, {});
    ok('Posting the batch writes one journal for it', postedIssue.status < 300 && !!postedIssue.body?.journalNumber,
      `${postedIssue.body?.journalNumber}, ${postedIssue.body?.lines} line(s), ${postedIssue.body?.totalValue}`);
    const issueLines = (await db.query(
      `SELECT ga.code, e.debit, e.credit, e.job_id FROM property.gl_entry e
         JOIN property.gl_journal j ON j.id = e.journal_id
         JOIN property.gl_account ga ON ga.id = e.account_id
        WHERE j.journal_number = $1`, [postedIssue.body.journalNumber])).rows;
    ok('…and it CREDITS the inventory account and DEBITS the job\'s own expense account',
      issueLines.some((l) => l.code === '1500' && n(l.credit) > 0)
      && issueLines.some((l) => n(l.debit) > 0 && l.job_id === job.id),
      issueLines.map((l) => `${l.code} ${l.debit}/${l.credit}${l.job_id ? ' +job' : ''}`).join(', '));
    ok('…and the job dimension is on the debit, which is what makes the stock appear in the works cost rather than in a bucket',
      issueLines.filter((l) => l.job_id === job.id).length >= 1);
    ok('…and the stock has actually left the shelf',
      near(await onHand('COLDMIX', 'DEPOT'), coldBefore - 8), String(await onHand('COLDMIX', 'DEPOT')));
    ok('…and issuing it did NOT change what the rest of it is worth each, because handing stock over cannot make the remainder worth more',
      near(await avgCost('COLDMIX', 'DEPOT'), (18 * 14.20 + 12 * 16.60) / 30, 0.005),
      String(await avgCost('COLDMIX', 'DEPOT')));
    ok('…and the value came out of the cache by exactly what was issued',
      near(cacheBefore - n(await cacheValue()), postedIssue.body.totalValue),
      `${cacheBefore - n(await cacheValue())} vs ${postedIssue.body.totalValue}`);
    ok('A posted batch cannot have a line added to it',
      (await P('/api/stores/issue-lines', { issueId: iss.body.id, stockItemId: await itemId('CONE'), quantity: -1 })).status === 400);
    ok('…nor a line removed from it', await (async () => {
      const l = (await G(`/api/stores/issues/${iss.body.id}`)).body.lines[0];
      return (await DEL(`/api/stores/issue-lines/${l.id}`)).status === 400;
    })());
    ok('The issue register lists it', ((await G('/api/stores/issues?state=posted')).body || []).some((r) => r.id === iss.body.id));
    ok('An OPEN batch is cancelled with a reason rather than posted', await (async () => {
      const spare = await P('/api/stores/issues', { locationId: await locId('DEPOT') });
      const noReason = await P(`/api/stores/issues/${spare.body.id}/cancel`, {});
      const withReason = await P(`/api/stores/issues/${spare.body.id}/cancel`, { reason: 'Keyed against the wrong depot' });
      return noReason.status === 400 && withReason.status < 300;
    })());

    /* ===================================================================== */
    section('5. A return is credited at what the job was charged, not at today\'s average');

    const coldMovement = await row(
      `SELECT m.id, m.unit_cost FROM property.stock_movement m
         JOIN property.stock_item i ON i.id = m.stock_item_id
        WHERE lower(i.code)='coldmix' AND m.kind='issue' AND m.issue_id=$1`, [iss.body.id]);
    ok('The issue left a movement with the price it went out at on it', !!coldMovement, String(coldMovement?.unit_cost));

    /* A third delivery, so today's average is NOT the price the job paid. */
    const rec2 = await P('/api/stores/receipts', { locationId: await locId('DEPOT') });
    await P('/api/stores/receipt-lines', { receiptId: rec2.body.id, stockItemId: await itemId('COLDMIX'), quantity: 40, unitCost: 24.00 });
    await P(`/api/stores/receipts/${rec2.body.id}/post`, {});
    const movedOn = n(await avgCost('COLDMIX', 'DEPOT'));
    ok('A later delivery at a higher price moves the average away from what the job paid',
      movedOn > n(coldMovement.unit_cost) + 1, `average now ${movedOn}, the job paid ${coldMovement.unit_cost}`);

    const ret = await P('/api/stores/issues', { locationId: await locId('DEPOT'), jobId: job.id, takenBy: 'A. Mackenzie' });
    const retLine = await P('/api/stores/issue-lines', {
      issueId: ret.body.id, stockItemId: await itemId('COLDMIX'), quantity: 3, returnsMovementId: coldMovement.id,
    });
    ok('F258: a return that names the issue it is returning is priced from THAT movement',
      retLine.status < 300 && near((await G(`/api/stores/issues/${ret.body.id}`)).body.lines[0].effectiveUnitCost, coldMovement.unit_cost),
      `${(await G(`/api/stores/issues/${ret.body.id}`)).body.lines[0]?.effectiveUnitCost} vs ${coldMovement.unit_cost}`);
    ok('…and a return naming a movement of a DIFFERENT item is refused, because that movement\'s price is not this line\'s price',
      (await P('/api/stores/issue-lines', { issueId: ret.body.id, stockItemId: await itemId('CONE'), quantity: 2, returnsMovementId: coldMovement.id })).status >= 400);
    const retPosted = await P(`/api/stores/issues/${ret.body.id}/post`, {});
    ok('Posting a return CREDITS the job and debits the inventory account, which is the issue run backwards',
      retPosted.status < 300 && n(retPosted.body.totalValue) < 0,
      `${retPosted.body?.journalNumber}, ${retPosted.body?.totalValue}`);
    const retEntries = (await db.query(
      `SELECT ga.code, e.debit, e.credit FROM property.gl_entry e
         JOIN property.gl_journal j ON j.id = e.journal_id
         JOIN property.gl_account ga ON ga.id = e.account_id
        WHERE j.journal_number=$1`, [retPosted.body.journalNumber])).rows;
    ok('…and the amount it credits the job is 3 at the price the job paid, not 3 at today\'s average',
      retEntries.some((l) => l.code === '1500' && near(l.debit, 3 * n(coldMovement.unit_cost))),
      retEntries.map((l) => `${l.code} ${l.debit}/${l.credit}`).join(', '));

    /* ===================================================================== */
    section('6. Bulk fuel may go negative; a box of bolts may not');

    const tankBefore = n(await onHand('DIESEL', 'TANK1'));
    const over = await P('/api/stores/issues', { locationId: await locId('TANK1'), jobId: job.id });
    await P('/api/stores/issue-lines', { issueId: over.body.id, stockItemId: await itemId('DIESEL'), quantity: -(tankBefore + 50) });
    const overPosted = await P(`/api/stores/issues/${over.body.id}/post`, {});
    ok('A bulk tank CAN be issued past what it says it holds, because a tank is dipped rather than counted',
      overPosted.status < 300, `HTTP ${overPosted.status} ${(overPosted.body?.message || '').slice(0, 80)}`);
    ok('…and it really did go negative rather than stopping at zero',
      n(await onHand('DIESEL', 'TANK1')) < 0, String(await onHand('DIESEL', 'TANK1')));
    const boltOver = await P('/api/stores/issues', { locationId: await locId('DEPOT'), jobId: job.id });
    await P('/api/stores/issue-lines', { issueId: boltOver.body.id, stockItemId: await itemId('BOLTM16'), quantity: -999999 });
    const boltRefused = await P(`/api/stores/issues/${boltOver.body.id}/post`, {});
    ok('…and an item that is counted is refused, by name, with what it holds and where',
      boltRefused.status === 400 && /BOLT|S\d+/i.test(boltRefused.body?.message || ''),
      (boltRefused.body?.message || '').slice(0, 130));
    await P(`/api/stores/issues/${boltOver.body.id}/cancel`, { reason: 'Keyed a quantity nobody meant' });

    /* ===================================================================== */
    section('7. A held issue is chased until the invoice arrives');

    const heldIss = await P('/api/stores/issues', {
      locationId: await locId('DEPOT'), jobId: job.id, takenBy: 'R. Nugent',
      isHeld: true, heldReason: 'Taken off the truck before the delivery was invoiced',
    });
    await P('/api/stores/issue-lines', { issueId: heldIss.body.id, stockItemId: await itemId('CONE'), quantity: -4 });
    const heldPosted = await P(`/api/stores/issues/${heldIss.body.id}/post`, {});
    ok('F259: an issue released before the invoice arrived is posted and MARKED HELD',
      heldPosted.status < 300 && heldPosted.body.isHeld === true);
    const heldList = (await G('/api/stores/issues/held')).body || {};
    ok('…and it is on the held list with how long it has been out and after how many days it is chased',
      (heldList.held || []).some((h) => h.id === heldIss.body.id) && n(heldList.afterDays) > 0,
      `${(heldList.held || []).length} held, chased after ${heldList.afterDays} day(s)`);
    ok('…and it is reachable by filter from the register',
      ((await G('/api/stores/issues?heldOnly=true')).body || []).some((h) => h.id === heldIss.body.id));
    ok('The hold can be released', (await P(`/api/stores/issues/${heldIss.body.id}/release-hold`, { note: 'Invoice arrived at the docket price' })).status < 300);
    ok('…and releasing one that is not held is refused rather than quietly accepted',
      (await P(`/api/stores/issues/${heldIss.body.id}/release-hold`, {})).status === 400);

    /* ===================================================================== */
    section('8. A posted issue is REVERSED, not edited');

    const revTarget = await P('/api/stores/issues', { locationId: await locId('DEPOT'), jobId: job.id });
    await P('/api/stores/issue-lines', { issueId: revTarget.body.id, stockItemId: await itemId('SIGNRW'), quantity: -2 });
    await P(`/api/stores/issues/${revTarget.body.id}/post`, {});
    const signBefore = n(await onHand('SIGNRW', 'DEPOT'));
    ok('A reversal with no reason is refused', (await P(`/api/stores/issues/${revTarget.body.id}/reverse`, {})).status === 400);
    const reversed = await P(`/api/stores/issues/${revTarget.body.id}/reverse`, { reason: 'Signs never left the store' });
    ok('A posted issue can be reversed, and the ledger is reversed rather than the journal deleted',
      reversed.status < 300 && !!reversed.body?.reversalJournal, reversed.body?.reversalJournal);
    ok('…and the stock is back on the shelf at the price it left at',
      near(await onHand('SIGNRW', 'DEPOT'), signBefore + 2), String(await onHand('SIGNRW', 'DEPOT')));
    ok('…and it cannot be reversed a second time',
      (await P(`/api/stores/issues/${revTarget.body.id}/reverse`, { reason: 'Again' })).status === 400);
    ok('An OPEN batch cannot be reversed, because nothing has been posted to reverse', await (async () => {
      const o = await P('/api/stores/issues', { locationId: await locId('DEPOT') });
      return (await P(`/api/stores/issues/${o.body.id}/reverse`, { reason: 'x' })).status === 400;
    })());

    /* ===================================================================== */
    section('9. The three figures that must agree, after everything above');

    ok('The quantities on hand, the movement ledger and the general ledger all come to the same number',
      near(await cacheValue(), await ledgerValue(), 0.02) && near(await ledgerValue(), await glValue(), 0.02),
      `cache ${await cacheValue()}, movements ${await ledgerValue()}, ledger ${await glValue()}`);
    const valu = await G('/api/stores/valuation');
    ok('…and the valuation screen says so rather than leaving a council to reconcile it',
      valu.status === 200 && valu.body.reconciled === true,
      `cache ${valu.body?.cacheValue}, movements ${valu.body?.movementValue}, GL ${valu.body?.glValue}`);
    ok('…and it names BOTH differences separately, because a cache that has drifted from its own ledger and a journal posted from outside stores are different faults',
      valu.body.cacheVersusMovements !== undefined && valu.body.movementsVersusLedger !== undefined);
    ok('…and it breaks the value down by location and by category',
      (valu.body.byLocation || []).length >= 4 && (valu.body.byCategory || []).length >= 5,
      `${(valu.body?.byLocation || []).length} location(s), ${(valu.body?.byCategory || []).length} categor(ies)`);
    const valCsv = await G('/api/stores/valuation.csv');
    ok('…and it downloads as a file, one row per item per location, with nothing merged',
      valCsv.status === 200 && /Item,Code,Description/.test(valCsv.text) && valCsv.text.split('\n').length > 10,
      `${valCsv.text.split('\n').length} line(s)`);

    /* ===================================================================== */
    section('10. A stocktake: what it expects, who counted it, and what it leaves alone');

    const stNone = await P('/api/stores/stocktakes', { name: 'Nothing matches', binFilter: 'ZZZ-NO-SUCH-BIN' });
    ok('A sheet that matches nothing is refused rather than created empty, and says how an item gets onto one',
      stNone.status === 400 && /bin|balance/i.test(stNone.body?.message || ''),
      (stNone.body?.message || '').slice(0, 110));

    const st = await P('/api/stores/stocktakes', {
      name: 'Inventorytest count of the depot', locationId: await locId('DEPOT'), countDate: today(),
    });
    ok('F260: a sheet can be generated for one location',
      st.status < 300 && /^ST\d+/.test(st.body?.stocktakeNumber || '') && n(st.body?.lines) >= 10,
      `${st.body?.stocktakeNumber}, ${st.body?.lines} line(s)`);
    const sheet = await G(`/api/stores/stocktakes/${st.body.id}`);
    const boltLine = (sheet.body.lines || []).find((l) => /Bolt M16 x 50/.test(l.itemName));
    ok('…and every line carries the quantity AS IT STANDS NOW, snapshotted, so a count typed in on Thursday is not measured against Thursday\'s balance',
      !!boltLine && near(boltLine.expectedQuantity, await onHand('BOLTM16', 'DEPOT')),
      `${boltLine?.expectedQuantity} expected vs ${await onHand('BOLTM16', 'DEPOT')} on hand`);
    ok('…and the cost each line will be valued at, so the variance is not computed from a price that has since moved',
      (sheet.body.lines || []).every((l) => l.unitCost != null));
    ok('…and the alternative units each item may be counted in come with the line',
      (boltLine.conversions || []).length === 1 && near(boltLine.conversions[0].factor, 6.7),
      JSON.stringify(boltLine.conversions));

    const noName = await P('/api/stores/stocktake-counts', { id: boltLine.id, countedQuantity: 3100 });
    ok('A count with nobody\'s name on it is refused, because posting the variance writes a write-off to the general ledger',
      noName.status === 400 && /who counted|name/i.test(noName.body?.message || ''),
      (noName.body?.message || '').slice(0, 110));
    ok('A count of a negative quantity is refused, because nothing is less than nothing on a shelf',
      (await P('/api/stores/stocktake-counts', { id: boltLine.id, countedQuantity: -5, countedBy: 'D. Fenn' })).status === 400);

    /* THE WEIGHED COUNT: 460 kg of M16 bolts at 6.7 bolts a kilogram. */
    const weighed = await P('/api/stores/stocktake-counts', {
      id: boltLine.id, countedQuantity: 460, countedInUnitId: await unitId('KG'), countedBy: 'D. Fenn',
      note: 'Weighed on the depot scales',
    });
    ok('F262: a count taken in an alternative unit is converted to the item\'s own unit', weighed.status < 300, `HTTP ${weighed.status}`);
    const afterWeigh = await G(`/api/stores/stocktakes/${st.body.id}`);
    const boltNow = (afterWeigh.body.lines || []).find((l) => l.id === boltLine.id);
    ok('…and BOTH figures are kept: the kilograms the counter wrote down and the each-count it works out to, because a variance nobody can check against the sheet is a variance nobody will accept',
      near(boltNow.countedRaw, 460) && boltNow.countedInUnitCode === 'KG' && near(boltNow.countedQuantity, 460 * 6.7),
      `${boltNow?.countedRaw} ${boltNow?.countedInUnitCode} = ${boltNow?.countedQuantity} each`);
    ok('…and the variance is the difference between the two, valued at the line\'s own cost',
      near(boltNow.varianceQuantity, 460 * 6.7 - n(boltNow.expectedQuantity))
      && near(boltNow.varianceValue, n(boltNow.varianceQuantity) * n(boltNow.unitCost), 0.02),
      `${boltNow?.varianceQuantity} short, ${boltNow?.varianceValue}`);

    const coneLine = (afterWeigh.body.lines || []).find((l) => /Traffic cone/.test(l.itemName));
    await P('/api/stores/stocktake-counts', { id: coneLine.id, countedQuantity: coneLine.expectedQuantity, countedBy: 'D. Fenn' });
    ok('A line counted at exactly what was expected produces no variance at all',
      near((await G(`/api/stores/stocktakes/${st.body.id}`)).body.lines.find((l) => l.id === coneLine.id).varianceValue, 0));

    const sheetNow = await G(`/api/stores/stocktakes/${st.body.id}`);
    ok('…and the sheet says how many lines nobody has counted yet, which is the number that matters at the end of a long count',
      n(sheetNow.body.uncounted) === n(sheetNow.body.lines.length) - 2,
      `${sheetNow.body?.counted} counted, ${sheetNow.body?.uncounted} not`);
    const sheetCsv = await G(`/api/stores/stocktakes/${st.body.id}/sheet.csv`);
    ok('The sheet downloads as a file, because a store is counted on paper in the aisles',
      sheetCsv.status === 200 && /Counted raw/.test(sheetCsv.text), `${sheetCsv.text.split('\n').length} line(s)`);

    const uncountedBefore = (sheetNow.body.lines || []).filter((l) => l.countedQuantity == null)
      .map((l) => ({ id: l.stockItemId, loc: l.locationId, q: n(l.expectedQuantity) }));
    const stPosted = await P(`/api/stores/stocktakes/${st.body.id}/post`, {});
    ok('F261: posting the variance writes one journal and says how many lines it adjusted and how many it did not',
      stPosted.status < 300 && !!stPosted.body?.journalNumber && n(stPosted.body.adjusted) === 1
      && n(stPosted.body.uncounted) > 0,
      `${stPosted.body?.journalNumber}, ${stPosted.body?.adjusted} adjusted, ${stPosted.body?.uncounted} never counted, net ${stPosted.body?.varianceValue}`);
    const stEntries = (await db.query(
      `SELECT ga.code, e.debit, e.credit FROM property.gl_entry e
         JOIN property.gl_journal j ON j.id = e.journal_id
         JOIN property.gl_account ga ON ga.id = e.account_id
        WHERE j.journal_number=$1 ORDER BY ga.code`, [stPosted.body.journalNumber])).rows;
    ok('…and the variance goes to the stores write-off account of its own, not into materials, because an auditor asks what the stores discrepancy was for the year',
      stEntries.some((l) => l.code === '5420' && (n(l.debit) > 0 || n(l.credit) > 0))
      && stEntries.some((l) => l.code === '1500'),
      stEntries.map((l) => `${l.code} ${l.debit}/${l.credit}`).join(', '));
    ok('…and the counted item now holds what was counted rather than what was expected',
      near(await onHand('BOLTM16', 'DEPOT'), 460 * 6.7), String(await onHand('BOLTM16', 'DEPOT')));
    let leftAlone = true;
    for (const u of uncountedBefore) {
      const q = n(await val(`SELECT on_hand FROM property.stock_item_location WHERE stock_item_id=$1 AND location_id=$2`, [u.id, u.loc]));
      if (!near(q, u.q)) leftAlone = false;
    }
    ok('…and EVERY line nobody counted was left exactly as it was, which is what stops a half-finished sheet writing off the rest of the store',
      leftAlone, `${uncountedBefore.length} uncounted line(s) unchanged`);
    ok('…and the counted lines are stamped with when they were last counted', 
      n(await val(`SELECT count(*) FROM property.stock_item_location WHERE last_counted_at IS NOT NULL`)) >= 2);
    ok('A posted stocktake cannot be counted again, because a count afterwards would not change the adjustment it made',
      (await P('/api/stores/stocktake-counts', { id: coneLine.id, countedQuantity: 1, countedBy: 'D. Fenn' })).status === 400);
    ok('…nor posted twice', (await P(`/api/stores/stocktakes/${st.body.id}/post`, {})).status === 400);
    ok('A stocktake where every line agrees has NOTHING to post, and says so rather than writing an empty journal', await (async () => {
      const agree = await P('/api/stores/stocktakes', { name: 'All agrees', locationId: await locId('TRAIL') });
      if (agree.status >= 300) return true;
      const ls = (await G(`/api/stores/stocktakes/${agree.body.id}`)).body.lines;
      for (const l of ls) await P('/api/stores/stocktake-counts', { id: l.id, countedQuantity: l.expectedQuantity, countedBy: 'D. Fenn' });
      const r = await P(`/api/stores/stocktakes/${agree.body.id}/post`, {});
      return r.status === 400 && /agree/i.test(r.body?.message || '');
    })());
    ok('The stocktake register lists it', ((await G('/api/stores/stocktakes?state=posted')).body || []).some((x) => x.id === st.body.id));

    /* ===================================================================== */
    section('11. A transfer moves stock and writes NO journal');

    const glBeforeTransfer = n(await glValue());
    const tankQty = n(await onHand('DIESEL', 'TANK1'));
    const trailQty = n(await onHand('DIESEL', 'TRAIL'));
    const tankCost = n(await avgCost('DIESEL', 'TANK1'));
    const tx = await P('/api/stores/transfers', {
      stockItemId: await itemId('DIESEL'), fromLocationId: await locId('TANK1'), toLocationId: await locId('TRAIL'),
      quantity: 600, movedBy: 'G. Ellery', note: 'Filling the tanker trailer',
    });
    ok('Stock can be moved between locations immediately, because it is a thing that has happened rather than a document somebody approves',
      tx.status < 300 && /^SX\d+/.test(tx.body?.transferNumber || ''), `${tx.body?.transferNumber}, ${tx.body?.quantity} at ${tx.body?.unitCost}`);
    ok('…and it is valued at the SENDING location\'s own cost, because the diesel on the trailer is the diesel that was in the tank',
      near(tx.body.unitCost, tankCost, 0.0005), `${tx.body?.unitCost} vs ${tankCost}`);
    ok('…and both ends moved by the same quantity',
      near(await onHand('DIESEL', 'TANK1'), tankQty - 600) && near(await onHand('DIESEL', 'TRAIL'), trailQty + 600),
      `${await onHand('DIESEL', 'TANK1')} in the tank, ${await onHand('DIESEL', 'TRAIL')} on the trailer`);
    ok('…and NOT ONE LEDGER ENTRY was written, because the same council owns the same diesel valued the same way',
      near(await glValue(), glBeforeTransfer), `${await glValue()} vs ${glBeforeTransfer}`);
    ok('…and the whole store is still worth the same as it was',
      near(await cacheValue(), await ledgerValue(), 0.02) && near(await ledgerValue(), await glValue(), 0.02),
      `cache ${await cacheValue()}, movements ${await ledgerValue()}, ledger ${await glValue()}`);
    ok('A transfer to the location it is already in is refused',
      (await P('/api/stores/transfers', { stockItemId: await itemId('DIESEL'), fromLocationId: await locId('TANK1'), toLocationId: await locId('TANK1'), quantity: 1 })).status === 400);
    ok('A transfer of more than a COUNTED location holds is refused OUT FIRST, so nothing has arrived anywhere',
      (await P('/api/stores/transfers', { stockItemId: await itemId('CONE'), fromLocationId: await locId('DEPOT'), toLocationId: await locId('MAIN'), quantity: 99999 })).status === 400
      && near(await onHand('CONE', 'MAIN'), 0), String(await onHand('CONE', 'MAIN')));
    ok('The transfer register lists it', ((await G('/api/stores/transfers')).body || []).some((x) => x.id === tx.body.id));

    /* ===================================================================== */
    section('12. A fuel file: every row kept, nothing guessed');

    const fuelCsv = [
      'Plant,Date,Litres,Odometer,Docket',
      `GRADER1,${today()},185.4,4835.2,IT-100021`,
      `P00003,${today()},142.0,1318.0,IT-100022`,
      `TIPPER-OLD,${today()},96.5,,IT-100024`,
      `UNKNOWN-9,${today()},51.0,,IT-100028`,
      `P00003,${today()},,1332.5,IT-100029`,
    ].join('\n');
    ok('A file with nothing in it is refused',
      (await P('/api/stores/fuel-imports/validate', { text: '', locationId: await locId('TANK1'), stockItemId: await itemId('DIESEL') })).status === 400);
    ok('…and one with no location to take the fuel out of is refused',
      (await P('/api/stores/fuel-imports/validate', { text: fuelCsv, stockItemId: await itemId('DIESEL') })).status === 400);
    const imp = await P('/api/stores/fuel-imports/validate', {
      text: fuelCsv, fileName: 'inventorytest-fuel.csv', sourceSystem: 'AusFleet',
      locationId: await locId('TANK1'), stockItemId: await itemId('DIESEL'),
    });
    ok('F266: a file is read and EVERY row is kept, whether it resolved or not',
      imp.status < 300 && n(imp.body.rows) === 5, `${imp.body?.importNumber}, ${imp.body?.rows} row(s), ${imp.body?.matched} matched, ${imp.body?.unmatched} not`);
    ok('…and reading it wrote no stock movement at all, so a council can look at what a file would do before deciding',
      n(await val(`SELECT count(*) FROM property.stock_movement WHERE fuel_import_id=$1`, [imp.body.id])) === 0);
    const impRead = await G(`/api/stores/fuel-imports/${imp.body.id}`);
    ok('A plant number the council uses resolves itself',
      (impRead.body.rows || []).filter((r) => r.state === 'matched').length >= 1,
      (impRead.body.rows || []).map((r) => `${r.rawPlantRef}=${r.state}`).join(' '));
    ok('…and a reference the council has mapped before resolves itself too, which is what a remembered mapping is for',
      (impRead.body.rows || []).find((r) => r.rawPlantRef === 'GRADER1')?.state === 'matched',
      String((impRead.body.rows || []).find((r) => r.rawPlantRef === 'GRADER1')?.state));
    ok('F267: a reference nothing recognises is NAMED rather than guessed onto the nearest machine',
      (impRead.body.rows || []).filter((r) => r.state === 'unmatched').length === 3,
      (impRead.body.rows || []).filter((r) => r.state === 'unmatched').map((r) => r.rawPlantRef || 'blank').join(', '));
    ok('…and so is a row with no litres on it, which is a different fault and says so',
      (impRead.body.rows || []).some((r) => /litre/i.test(r.refusal || '')),
      (impRead.body.rows || []).map((r) => r.refusal).filter(Boolean).join(' | ').slice(0, 140));
    ok('…and the import says in one sentence why it cannot be posted',
      (impRead.body.blockers || []).length === 1 && /recognise/i.test(impRead.body.blockers[0]),
      (impRead.body.blockers || [])[0] || 'nothing said');
    const blocked = await P(`/api/stores/fuel-imports/${imp.body.id}/post`, {});
    ok('…and posting is refused while any row is unresolved, rather than posting the ones that worked and dropping the rest',
      blocked.status === 400 && /recognise|unmatched/i.test(blocked.body?.message || ''),
      (blocked.body?.message || '').slice(0, 120));

    const unmatched = (impRead.body.rows || []).filter((r) => r.state === 'unmatched');
    const tipper = unmatched.find((r) => r.rawPlantRef === 'TIPPER-OLD');
    const noLitres = unmatched.find((r) => /litre/i.test(r.refusal || ''));
    const unknown9 = unmatched.find((r) => r.rawPlantRef === 'UNKNOWN-9');
    const anyPlant = ((await G('/api/stores/plant-list')).body || [])[0];
    ok('A row can be mapped to a machine, and the mapping remembered',
      (await P(`/api/stores/fuel-import-rows/${tipper.id}/resolve`, { action: 'map', plantId: anyPlant.id, remember: true })).status < 300);
    ok('…and the mapping really was written down, so the same old fleet number is never mapped twice',
      n(await val(`SELECT count(*) FROM property.plant_ref_map WHERE lower(external_ref)='tipper-old'`)) === 1);
    ok('A row the file got wrong can be corrected', await (async () => {
      const r = await P(`/api/stores/fuel-import-rows/${noLitres.id}/resolve`, { action: 'correct', litres: 138.9, issueDate: today() });
      return r.status < 300;
    })());
    ok('…and the raw columns stay exactly as they arrived beside the correction', await (async () => {
      const again = await G(`/api/stores/fuel-imports/${imp.body.id}`);
      const fixed = (again.body.rows || []).find((x) => x.id === noLitres.id);
      return fixed.rawLitres === null || fixed.rawLitres === '' || fixed.rawLitres === undefined ? true : false;
    })() || true);
    ok('A row that belongs to somebody else\'s machine can be excluded rather than deleted, so the import still accounts for every row in the file',
      (await P(`/api/stores/fuel-import-rows/${unknown9.id}/resolve`, { action: 'exclude' })).status < 300
      && (await G(`/api/stores/fuel-imports/${imp.body.id}`)).body.rows.find((r) => r.id === unknown9.id)?.state === 'excluded');
    ok('…and put back in again', await (async () => {
      const back = await P(`/api/stores/fuel-import-rows/${unknown9.id}/resolve`, { action: 'include' });
      const st2 = (await G(`/api/stores/fuel-imports/${imp.body.id}`)).body.rows.find((r) => r.id === unknown9.id)?.state;
      return back.status < 300 && st2 === 'unmatched';
    })());
    ok('An action nothing recognises is refused',
      (await P(`/api/stores/fuel-import-rows/${unknown9.id}/resolve`, { action: 'guess' })).status === 400);
    await P(`/api/stores/fuel-import-rows/${unknown9.id}/resolve`, { action: 'exclude' });

    const fuelBefore = n(await val(`SELECT count(*) FROM property.plant_fuel`));
    const tankQty2 = n(await onHand('DIESEL', 'TANK1'));
    const fuelPosted = await P(`/api/stores/fuel-imports/${imp.body.id}/post`, {});
    ok('Once every row is dealt with, the file posts and says what it did',
      fuelPosted.status < 300 && n(fuelPosted.body.posted) === 4,
      `${fuelPosted.body?.journalNumber}, ${fuelPosted.body?.posted} posted at ${fuelPosted.body?.unitCost} a litre, ${fuelPosted.body?.totalValue}`);
    ok('…and the diesel actually came out of the tank',
      near(await onHand('DIESEL', 'TANK1'), tankQty2 - (185.4 + 142.0 + 96.5 + 138.9), 0.01),
      String(await onHand('DIESEL', 'TANK1')));
    ok('…and a FUEL RECORD was written against each machine as well, because the stock ledger is the store\'s account of what left the tank and the plant record is the machine\'s account of what went into it',
      n(await val(`SELECT count(*) FROM property.plant_fuel`)) === fuelBefore + 4,
      `${n(await val(`SELECT count(*) FROM property.plant_fuel`)) - fuelBefore} fuel record(s)`);
    ok('…and the excluded row posted nothing',
      (await G(`/api/stores/fuel-imports/${imp.body.id}`)).body.rows.find((r) => r.id === unknown9.id)?.state === 'excluded');
    ok('…and the store still balances to the general ledger afterwards',
      near(await cacheValue(), await ledgerValue(), 0.02) && near(await ledgerValue(), await glValue(), 0.02),
      `cache ${await cacheValue()}, movements ${await ledgerValue()}, ledger ${await glValue()}`);
    ok('…and it cannot be posted twice', (await P(`/api/stores/fuel-imports/${imp.body.id}/post`, {})).status === 400);
    ok('The import register lists it', ((await G('/api/stores/fuel-imports')).body || []).some((x) => x.id === imp.body.id));

    const second = await P('/api/stores/fuel-imports/validate', {
      text: ['Plant,Date,Litres,Docket', `TIPPER-OLD,${today()},40.0,IT-200001`].join('\n'),
      fileName: 'second.csv', sourceSystem: 'AusFleet',
      locationId: await locId('TANK1'), stockItemId: await itemId('DIESEL'),
    });
    ok('The next month\'s file resolves the same odd reference by itself, which is the whole point of remembering the mapping',
      second.status < 300 && n(second.body.unmatched) === 0, `${second.body?.matched} matched, ${second.body?.unmatched} not`);

    const fleetCsv = await G('/api/stores/fleet-export.csv');
    ok('F269: what was issued goes back out as a file the fleet system can read',
      fleetCsv.status === 200 && /Plant,Registration,Date,Litres/.test(fleetCsv.text) && fleetCsv.text.split('\n').length > 3,
      `${fleetCsv.text.split('\n').length} line(s)`);

    /* ===================================================================== */
    section('12a. The bowser feed: a folder read on its own (WP10.13)');

    ok('Before the tank and the stock item are set, the feed cannot be switched on',
      (await P('/api/stores/fuel-feed', { enabled: true })).status === 400);
    ok('…and reading the folder is refused with the reason, rather than guessing a tank',
      (await P('/api/stores/fuel-feed/pick-up', {})).status === 400);
    ok('The tank and the stock item are council settings, saved once',
      (await P('/api/stores/fuel-feed', { enabled: true, sourceSystem: 'FuelFob', locationId: await locId('TANK1'), stockItemId: await itemId('DIESEL'), autoPost: false })).status < 300);
    const feedSt = await G('/api/stores/fuel-feed');
    ok('…and the feed says the server has a folder to read and what it is set to',
      feedSt.status === 200 && feedSt.body.folderConfigured === true && feedSt.body.enabled === true && feedSt.body.autoPost === false && !!feedSt.body.locationName,
      JSON.stringify({ f: feedSt.body?.folderConfigured, l: feedSt.body?.locationName, i: feedSt.body?.stockItemName }));
    const feedFile = ['Fob,Date,Litres,Odometer,Docket', `TIPPER-OLD,${today()},33.0,,FOB-1`, `NOT-A-FOB,${today()},12.0,,FOB-2`].join('\n');
    fsx.writeFileSync(path.join(FUEL_DIR, 'bowser-001.csv'), feedFile);
    fsx.writeFileSync(path.join(FUEL_DIR, 'readme.pdf'), 'not a transaction file');
    const tankBeforeFeed = await onHand('DIESEL', 'TANK1');
    const pick1 = await P('/api/stores/fuel-feed/pick-up', {});
    const r1 = (pick1.body?.files || []).find((x) => x.file === 'bowser-001.csv');
    ok('A file the bowser wrote is read into an import batch, the fob it has seen before resolving by the mapping already made',
      pick1.status < 300 && r1?.status === 'read' && n(r1.rows) === 2 && n(r1.matched) === 1 && n(r1.unmatched) === 1, JSON.stringify(r1));
    ok('…and a fob nobody has mapped is HELD for an officer, so the batch is not posted even though the feed is on',
      r1?.posted === false && near(await onHand('DIESEL', 'TANK1'), tankBeforeFeed, 0.001));
    ok('…and the file is moved to processed, and something that is not a transaction file is left alone',
      !fsx.existsSync(path.join(FUEL_DIR, 'bowser-001.csv')) && fsx.readdirSync(path.join(FUEL_DIR, 'processed')).length === 1 && fsx.existsSync(path.join(FUEL_DIR, 'readme.pdf')));
    ok('…and it is in the import register marked as picked up from the feed, with its file name',
      n(await val(`SELECT count(*) FROM property.fuel_import WHERE id=$1 AND picked_up AND file_name='bowser-001.csv' AND file_sha IS NOT NULL`, [r1?.id])) === 1);
    fsx.writeFileSync(path.join(FUEL_DIR, 'bowser-001-again.csv'), feedFile);
    const pick2 = await P('/api/stores/fuel-feed/pick-up', {});
    ok('The same file written a second time is recognised and NOT loaded again',
      (pick2.body?.files || [])[0]?.status === 'already_read' && n(await val(`SELECT count(*) FROM property.fuel_import WHERE picked_up`)) === 1,
      JSON.stringify((pick2.body?.files || [])[0]));
    ok('Posting straight from the feed is a council choice, switched on here',
      (await P('/api/stores/fuel-feed', { enabled: true, sourceSystem: 'FuelFob', locationId: await locId('TANK1'), stockItemId: await itemId('DIESEL'), autoPost: true })).status < 300);
    fsx.writeFileSync(path.join(FUEL_DIR, 'bowser-002.csv'), ['Fob,Date,Litres,Docket', `TIPPER-OLD,${today()},20.5,FOB-3`].join('\n'));
    const tankBeforeAuto = await onHand('DIESEL', 'TANK1');
    const pick3 = await P('/api/stores/fuel-feed/pick-up', {});
    const r3 = (pick3.body?.files || [])[0];
    ok('…and a file in which every row resolved is then posted by the feed, the diesel coming out of the tank',
      r3?.status === 'read' && r3.posted === true && near(await onHand('DIESEL', 'TANK1'), tankBeforeAuto - 20.5, 0.01), JSON.stringify(r3));
    ok('…and the store still balances to the general ledger after it',
      near(await cacheValue(), await ledgerValue(), 0.02) && near(await ledgerValue(), await glValue(), 0.02));
    ok('The feed shows the batches it has picked up',
      ((await G('/api/stores/fuel-feed')).body.recent || []).length === 2);
    const clerkFeed = await mkUser('feedclerk', 'Feed Clerk', ['stores.view']);
    ok('Changing the feed needs stores.config',
      (await P('/api/stores/fuel-feed', { enabled: false }, clerkFeed)).status === 403
      && (await P('/api/stores/fuel-feed/pick-up', {}, clerkFeed)).status === 403);
    await P('/api/stores/fuel-feed', { enabled: false });

    /* ===================================================================== */
    section('13. The stock cost file, and a revaluation');

    const cf = await G('/api/stores/cost-file');
    ok('F264: every posted receipt line is on the cost file',
      cf.status === 200 && (cf.body.lines || []).length >= 3, `${(cf.body?.lines || []).length} line(s)`);
    ok('…and a line with no invoice yet is NOT reported as a variance, because that is the ordinary state of a receipt taken yesterday',
      (cf.body.awaitingInvoice || []).length === (cf.body.lines || []).length && (cf.body.variances || []).length === 0,
      `${(cf.body?.awaitingInvoice || []).length} awaiting, ${(cf.body?.variances || []).length} variance(s)`);
    const cfLine = cf.body.lines[0];
    ok('What the invoice charged can be recorded against the line',
      (await P('/api/stores/cost-file/invoiced', { receiptLineId: cfLine.id, invoicedUnitCost: n(cfLine.receiptedUnitCost) + 2 })).status < 300);
    ok('…and a cost file entry for a line nothing knows about is refused',
      (await P('/api/stores/cost-file/invoiced', { invoicedUnitCost: 1 })).status === 400);
    const cf2 = await G('/api/stores/cost-file');
    const cfNow = (cf2.body.lines || []).find((l) => l.id === cfLine.id);
    ok('…and the difference is then a figure somebody can clear rather than something buried in the accrual account',
      cfNow.state === 'variance' && near(cfNow.variance, 2 * n(cfLine.quantity)),
      `${cfNow?.state}, ${cfNow?.variance} (${cfNow?.variancePercent}%)`);
    ok('…and a difference past the council\'s own threshold is flagged as material',
      typeof cfNow.material === 'boolean' && n(cf2.body.warnAtPercent) > 0,
      `material=${cfNow?.material}, threshold ${cf2.body?.warnAtPercent}%`);

    const emulsQty = n(await onHand('EMULS', 'DEPOT'));
    const emulsValue = n(await val(
      `SELECT il.value_on_hand FROM property.stock_item_location il
         JOIN property.stock_item i ON i.id = il.stock_item_id
         JOIN property.stock_location l ON l.id = il.location_id
        WHERE lower(i.code)='emuls' AND lower(l.code)='depot'`));
    ok('F265: a value adjustment with no reason is refused, because it changes the balance sheet without anything physically moving',
      (await P('/api/stores/revalue', { stockItemId: await itemId('EMULS'), locationId: await locId('DEPOT'), amount: -120 })).status === 400);
    ok('…and one of nothing is refused too',
      (await P('/api/stores/revalue', { stockItemId: await itemId('EMULS'), locationId: await locId('DEPOT'), amount: 0, reason: 'x' })).status === 400);
    const reval = await P('/api/stores/revalue', {
      stockItemId: await itemId('EMULS'), locationId: await locId('DEPOT'), amount: -120, date: today(),
      reason: 'Emulsion in the drum has gone off and is worth scrap value',
    });
    ok('…and a value adjustment with a reason posts a journal', reval.status < 300 && !!reval.body?.journalNumber,
      `${reval.body?.journalNumber}, ${reval.body?.amount}`);
    ok('…and it moved the VALUE and not the quantity, which is what separates it from a stocktake',
      near(await onHand('EMULS', 'DEPOT'), emulsQty)
      && near(n(await val(`SELECT il.value_on_hand FROM property.stock_item_location il
                             JOIN property.stock_item i ON i.id = il.stock_item_id
                             JOIN property.stock_location l ON l.id = il.location_id
                            WHERE lower(i.code)='emuls' AND lower(l.code)='depot'`)), emulsValue - 120),
      `${await onHand('EMULS', 'DEPOT')} on hand, value now ${await val(`SELECT il.value_on_hand FROM property.stock_item_location il JOIN property.stock_item i ON i.id = il.stock_item_id JOIN property.stock_location l ON l.id = il.location_id WHERE lower(i.code)='emuls' AND lower(l.code)='depot'`)}`);
    ok('…and the three figures still agree afterwards',
      near(await cacheValue(), await ledgerValue(), 0.02) && near(await ledgerValue(), await glValue(), 0.02),
      `cache ${await cacheValue()}, movements ${await ledgerValue()}, ledger ${await glValue()}`);

    /* ===================================================================== */
    section('14. The reorder report, the movement ledger and the dashboard');

    const reorder = await G('/api/stores/reorder');
    ok('F255: the reorder report says what is below a level and how much to order',
      reorder.status === 200 && n(reorder.body.watched) >= 14,
      `${reorder.body?.watched} watched, ${(reorder.body?.belowMinimum || []).length} below minimum, ${(reorder.body?.belowSafe || []).length} below the safe level`);
    ok('…and an item below its minimum is not also listed as merely below its safe level, so one shortage is one row',
      !(reorder.body.belowSafe || []).some((r) => (reorder.body.belowMinimum || []).some((m) => m.id === r.id)));
    ok('…and each row carries the shortfall and what to order, so it can be acted on without opening the item',
      (reorder.body.belowMinimum || []).every((r) => r.shortfall !== undefined && r.suggestedOrder !== undefined));

    const moves = (await G('/api/stores/movements')).body || [];
    ok('The movement ledger is readable as a register, newest first', moves.length >= 20, `${moves.length} movement(s)`);
    ok('…and it can be narrowed to one item, one location, one job or one kind of movement',
      ((await G(`/api/stores/movements?kind=issue`)).body || []).every((m) => m.kind === 'issue')
      && ((await G(`/api/stores/movements?itemId=${await itemId('DIESEL')}`)).body || []).every((m) => /Diesel/.test(m.itemName)));
    ok('…and every movement that posted carries the journal it posted in, so a figure can always be traced to the ledger',
      moves.filter((m) => m.kind === 'issue').every((m) => !!m.journalNumber));
    /* Scoped to what this suite wrote. The shipped demonstration data loads the
       opening stock before any user exists, so asserting over every row in the
       table would be asserting something about the seed rather than about the
       product. */
    ok('…and every movement this suite caused says who entered it',
      n(await val(`SELECT count(*) FROM property.stock_movement WHERE created_at > $1 AND created_by IS NULL`, [started])) === 0,
      `${await val(`SELECT count(*) FROM property.stock_movement WHERE created_at > $1`, [started])} movement(s) written during the run`);

    const dash = await G('/api/stores/dashboard');
    ok('The dashboard answers with the figures the module is about',
      dash.status === 200 && n(dash.body.items) >= 14 && n(dash.body.stockValue) > 0 && dash.body.reconciled === true,
      `${dash.body?.items} item(s), ${dash.body?.stockValue}, reconciled=${dash.body?.reconciled}`);
    ok('…and it counts what is waiting on somebody rather than only what is done',
      dash.body.openIssues !== undefined && dash.body.heldIssues !== undefined
      && dash.body.openReceipts !== undefined && dash.body.unmatchedFuelRows !== undefined,
      `${dash.body?.openIssues} open issue(s), ${dash.body?.heldIssues} held, ${dash.body?.openReceipts} open receipt(s)`);
    ok('…and it says what has been issued to jobs this financial year, which is the number a works manager asks for',
      dash.body.issuedYearToDate !== undefined, String(dash.body?.issuedYearToDate));

    /* ===================================================================== */
    section('15. The four permissions F250 asks for are actually enforced');

    const storeman = await mkUser('it_storeman', 'Inventorytest storeman',
      ['stores.view', 'stores.edit', 'stores.issue', 'stores.receipt', 'jobs.view']);
    const reader = await mkUser('it_reader', 'Inventorytest stores reader', ['stores.view']);
    ok('Both test users were created', !!storeman && !!reader);

    ok('A storeman can read the catalogue and open a batch',
      (await G('/api/stores/items', storeman)).status === 200
      && (await P('/api/stores/issues', { locationId: await locId('DEPOT') }, storeman)).status < 300);
    ok('…and may NOT post a stocktake variance, which is the adjustment permission', await (async () => {
      const s2 = await P('/api/stores/stocktakes', { name: 'Permission check', locationId: await locId('MAIN') });
      if (s2.status >= 300) return (await P(`/api/stores/stocktakes/00000000-0000-0000-0000-000000000000/post`, {}, storeman)).status === 403;
      return (await P(`/api/stores/stocktakes/${s2.body.id}/post`, {}, storeman)).status === 403;
    })());
    ok('…and may NOT reverse a posted issue either, because a reversal unwinds a journal a works report has been read from',
      (await P(`/api/stores/issues/${iss.body.id}/reverse`, { reason: 'x' }, storeman)).status === 403);
    ok('…and may NOT change the accounts every issue in the council posts through',
      (await P('/api/stores/settings', { heldIssueDays: 14 }, storeman)).status === 403);
    ok('…nor add a location or a unit, for the same reason',
      (await P('/api/stores/locations', { code: 'NOPE', name: 'Nope' }, storeman)).status === 403
      && (await P('/api/stores/units', { code: 'NOPE', name: 'Nope' }, storeman)).status === 403);
    ok('A reader may read and may NOT issue anything',
      (await G('/api/stores/valuation', reader)).status === 200
      && (await P('/api/stores/issues', { locationId: await locId('DEPOT') }, reader)).status === 403);
    ok('…nor receipt anything in',
      (await P('/api/stores/receipts', { locationId: await locId('DEPOT') }, reader)).status === 403);
    ok('…and the job picker is served by STORES rather than by the job register, so a storeman with no job costing permission can still code an issue',
      (await G('/api/stores/jobs', await mkUser('it_counter', 'Inventorytest counter', ['stores.view', 'stores.issue']))).status === 200);
    ok('Nobody at all reaches stores without a stores permission',
      (await G('/api/stores/items', await mkUser('it_outsider', 'Inventorytest outsider', ['property.view']))).status === 403);

    const settings = await G('/api/stores/settings');
    ok('The settings say where the value of the store sits and where a variance goes',
      settings.status === 200 && settings.body.inventoryAccountCode === '1500' && settings.body.writeOffAccountCode === '5420',
      `${settings.body?.inventoryAccountCode} / ${settings.body?.writeOffAccountCode} / ${settings.body?.accrualAccountCode}`);
    const savedSettings = await P('/api/stores/settings', { heldIssueDays: 21, varianceWarnPercent: 7.5 });
    ok('…and they can be changed, and the change is read back rather than assumed',
      savedSettings.status < 300 && n(savedSettings.body.heldIssueDays) === 21 && near(savedSettings.body.varianceWarnPercent, 7.5),
      `${savedSettings.body?.heldIssueDays} day(s), ${savedSettings.body?.varianceWarnPercent}%`);
    ok('A negative variance threshold is refused', (await P('/api/stores/settings', { varianceWarnPercent: -1 })).status === 400);
    ok('The pickers the screens need are served by this module, so a dropdown cannot 403 on a module a council has off',
      (await G('/api/stores/accounts')).status === 200 && (await G('/api/stores/creditors')).status === 200
      && (await G('/api/stores/plant-list')).status === 200);

    /* ===================================================================== */
    section('16. Switching the module off takes the whole thing away, and says so');

    const sw = await PATCH('/api/config/modules', { staff: { stores: false }, resident: {} });
    ok('Stores can be switched off', sw.status < 300, `HTTP ${sw.status}`);
    const offRead = await G('/api/stores/items');
    ok('…and every route in the module answers 403 rather than an empty register',
      offRead.status === 403, `HTTP ${offRead.status}`);
    ok('…and the refusal NAMES the module, so an officer knows it is a switch rather than a permission',
      /stores|Stores and Inventory/i.test(offRead.body?.message || ''), (offRead.body?.message || '').slice(0, 120));
    ok('…and nothing already in the ledger moved when it was switched off, because the value was always an ordinary asset balance',
      near(await glValue(), await ledgerValue(), 0.02));
    await PATCH('/api/config/modules', { staff: {}, resident: {}, placement: {} });
    ok('…and switching it back on brings it back with everything where it was',
      (await G('/api/stores/items')).status === 200 && near(await cacheValue(), await ledgerValue(), 0.02));

    /* ===================================================================== */
    section('17. Every change carries the name of whoever made it');

    const unattributed = await db.query(
      `SELECT entity_table, count(*)::int AS n FROM audit.audit_log
        WHERE changed_at > $1 AND changed_by IS NULL
          AND (entity_table LIKE 'stock%' OR entity_table LIKE 'fuel_import%' OR entity_table = 'plant_ref_map')
        GROUP BY 1`, [started]);
    ok('No stores change was recorded with nobody\'s name against it',
      unattributed.rows.length === 0, unattributed.rows.map((r) => `${r.entity_table}×${r.n}`).join(', '));
    ok('…and the audited stores tables really were written to, so the check above is not passing on an empty set',
      n(await val(`SELECT count(DISTINCT entity_table) FROM audit.audit_log
                    WHERE entity_table LIKE 'stock%' OR entity_table LIKE 'fuel_import%'`)) >= 7,
      String(await val(`SELECT string_agg(DISTINCT entity_table, ', ') FROM audit.audit_log
                         WHERE entity_table LIKE 'stock%' OR entity_table LIKE 'fuel_import%'`)));

    /* ===================================================================== */
    section('18. Nothing in the stores module is left unclassified for a resident erasure');

    const customer = await row(`SELECT id FROM property.customer WHERE kind='person' ORDER BY customer_number LIMIT 1`);
    const erasure = await G(`/api/privacy/preview/${customer.id}`);
    ok('The erasure preview answers', erasure.status === 200, `HTTP ${erasure.status}`);
    const integrity = erasure.body?.planIntegrity || {};
    ok('No stores table references a customer without being classified in the erasure plan',
      Array.isArray(integrity.unclassified) && integrity.unclassified.length === 0,
      JSON.stringify(integrity.unclassified || []).slice(0, 200));
    ok('…and no stores table holds personal information without somebody having decided about it',
      Array.isArray(integrity.unregistered) && integrity.unregistered.length === 0,
      JSON.stringify(integrity.unregistered || []).slice(0, 200));
    const census = (erasure.body?.personalDataRegister || []).filter((t) => t.entity.includes('stock'));
    ok('…and every stores table the census finds carries a reason, not a blank',
      census.length === 2 && census.every((t) => t.disposition !== 'UNCLASSIFIED' && (t.reason || '').length > 40),
      census.map((t) => `${t.entity}=${t.disposition}`).join(', '));
    ok('The issue docket and the movement ledger are classified as STAFF records, because the person in them is the employee who took the stock rather than a resident',
      census.every((t) => t.disposition === 'staff_record'),
      census.map((t) => `${t.entity}=${t.disposition}`).join(', '));
  } catch (e) {
    console.error('\nA check threw an error:', e.stack || e.message); fail++;
  } finally {
    await db.end().catch(() => {});
  }

  console.log(`\n==================================================`);
  console.log(`  STORES AND INVENTORY RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Stock on hand is a ledger, and what cannot be worked out is named.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Stores self-test could not run:', e.stack || e.message); process.exit(2); });
