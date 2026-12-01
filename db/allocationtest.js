/* =============================================================================
 * LGERP Cost Allocation (Full Cost Attribution) self-test.
 *
 * Builds a throwaway database, then proves overhead cost allocation end to end:
 *   • the demo pools + groups (one % basis, one driver basis) are seeded;
 *   • preview computes each destination's share correctly (% and by driver qty);
 *   • running the allocation posts a BALANCED GL journal that drains each pool to
 *     its destinations, so a fully-allocated pool nets to nil;
 *   • the run is recorded with its lines; driver values + groups can be maintained.
 *
 * Run it with Test.bat (recommended) or:  node allocationtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_alloctest';
const PORT = 4116;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
const near = (a, b, eps = 0.01) => Math.abs(n(a) - n(b)) <= eps;
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP Cost Allocation self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const tdb = quietPool({ connectionString: testUrl.toString() });
  const bal = async (code) => Number((await tdb.query(`SELECT COALESCE(SUM(e.debit-e.credit),0) b FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id WHERE a.code=$1`, [code])).rows[0].b);
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b, tok);

  try {
    section('1. Seeded drivers, groups and funded pools');
    const drivers = (await G('/api/cost-allocation/drivers')).body || [];
    ok('Cost drivers are seeded (headcount, PCs)', drivers.length >= 2 && drivers.some((d) => d.code === 'PCS'));
    const groups = (await G('/api/cost-allocation/groups')).body || [];
    const corp = groups.find((g) => g.code === 'CORP_OH'); const it = groups.find((g) => g.code === 'IT_OH');
    ok('Allocation groups are seeded (percentage + driver)', !!corp && corp.basis === 'percentage' && !!it && it.basis === 'driver');
    ok('Group pool balances reflect the seeded overhead', near(corp.poolBalance, 100000) && near(it.poolBalance, 40000), `corp ${corp.poolBalance} it ${it.poolBalance}`);

    section('2. Preview computes each destination’s share');
    const prev = (await G('/api/cost-allocation/preview')).body;
    ok('Preview returns both groups + a total to allocate', prev.groups.length === 2 && near(prev.totalToAllocate, 140000));
    const pc = prev.groups.find((g) => g.code === 'CORP_OH');
    const line = (g, code) => g.lines.find((l) => l.code === code)?.amount;
    ok('Percentage split: 40/25/20/15 of 100,000', near(line(pc, '5810'), 40000) && near(line(pc, '5820'), 25000) && near(line(pc, '5830'), 20000) && near(line(pc, '5840'), 15000));
    ok('Percentage lines sum exactly to the pool', near(pc.lines.reduce((s, l) => s + n(l.amount), 0), 100000));
    const pi = prev.groups.find((g) => g.code === 'IT_OH');
    ok('Driver split by PC count (30/20/15/35 of 40,000)', near(line(pi, '5810'), 12000) && near(line(pi, '5820'), 8000) && near(line(pi, '5830'), 6000) && near(line(pi, '5840'), 14000));

    section('3. Run the allocation → balanced GL journal, pools drained');
    const before5810 = await bal('5810');
    let r = await P('/api/cost-allocation/run', { periodLabel: 'June' });
    ok('The allocation run posts a journal', r.status < 300 && !!r.body.journalNumber && near(r.body.totalAllocated, 140000), `run ${r.body?.runNumber}`);
    ok('Corporate Overhead pool (5910) nets to nil after allocation', near(await bal('5910'), 0), `now ${await bal('5910')}`);
    ok('IT Services pool (5920) nets to nil after allocation', near(await bal('5920'), 0));
    ok('Roads (5810) received corp 40k + IT 12k = 52k', near(await bal('5810') - before5810, 52000), `delta ${await bal('5810') - before5810}`);
    // the allocation journal balances
    const jbal = Number((await tdb.query(`SELECT SUM(e.debit)-SUM(e.credit) d FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id WHERE j.source='allocation'`)).rows[0].d);
    ok('The allocation journal is balanced (Dr = Cr)', near(jbal, 0));
    // whole ledger still balances (integrity)
    const integ = (await G('/api/finance/integrity')).body;
    ok('The ledger still balances after the allocation', integ.checks.find((c) => c.key === 'ledger_balanced').ok === true);

    section('4. Runs are recorded with their lines');
    const runs = (await G('/api/cost-allocation/runs')).body || [];
    ok('The run appears in the history', runs.length >= 1 && near(runs[0].totalAllocated, 140000));
    const detail = (await G(`/api/cost-allocation/runs/${runs[0].id}`)).body;
    ok('Run detail lists the allocation lines', (detail.lines || []).length >= 8);

    section('5. Maintain drivers, values and groups');
    const pcs = drivers.find((d) => d.code === 'PCS');
    let vals = (await G(`/api/cost-allocation/drivers/${pcs.id}/values`)).body || [];
    ok('Driver values list per account', vals.some((v) => v.code === '5810' && near(v.quantity, 30)));
    const road = vals.find((v) => v.code === '5810');
    r = await P(`/api/cost-allocation/drivers/${pcs.id}/values`, { items: [{ accountId: road.accountId, quantity: 45 }] });
    ok('Driver values can be edited', r.status < 300 && r.body.saved === 1);
    r = await P('/api/cost-allocation/groups', { name: 'Fleet & Plant', basis: 'percentage', sources: [{ accountId: '5910' }], targets: [{ accountId: '5810', percent: 60 }, { accountId: '5820', percent: 40 }] });
    ok('A new allocation group can be created', r.status < 300 && !!r.body.id);
    ok('A percentage group with no targets is rejected', (await P('/api/cost-allocation/groups', { name: 'Bad', basis: 'percentage', sources: [{ accountId: '5910' }], targets: [] })).status >= 400);

    section('6. Deleting never destroys the record of what was allocated');
    // CORP_OH produced the run posted in section 3. Its run lines are the only
    // explanation of a figure that is already in the ledger and cannot be taken
    // back, so the group behind them is not deletable at all — the Active tick in
    // the group editor is what stops it being used from now on.
    const D = (p) => api('DELETE', p, null, tok);
    let corp2 = ((await G('/api/cost-allocation/groups')).body || []).find((g) => g.code === 'CORP_OH');
    ok('A group that has been run says so on the list', corp2.runCount >= 1 && /Active/.test(corp2.deleteBlockedBy || ''), JSON.stringify({ runCount: corp2.runCount }));
    r = await D(`/api/cost-allocation/groups/${corp2.id}`);
    ok('Deleting a group that produced a run is refused', r.status === 400 && /posted allocation run/.test(r.body?.message || ''), `status ${r.status} ${r.text}`);
    ok('The group is still there', Number((await tdb.query(`SELECT count(*)::int n FROM property.allocation_group WHERE id=$1`, [corp2.id])).rows[0].n) === 1);
    const linked = Number((await tdb.query(`SELECT count(*)::int n FROM property.allocation_run_line WHERE group_id=$1`, [corp2.id])).rows[0].n);
    ok('Its run lines still point at it (not set to NULL)', linked >= 4, `${linked} lines`);
    // and the database refuses the same delete on its own, with the guard bypassed
    let dbRefused = false;
    try { await tdb.query(`DELETE FROM property.allocation_group WHERE id=$1`, [corp2.id]); } catch { dbRefused = true; }
    ok('The database refuses it too (0247 RESTRICT)', dbRefused);
    // the group created in section 5 has never been run, so it is genuinely disposable
    const fleet = ((await G('/api/cost-allocation/groups')).body || []).find((g) => g.name === 'Fleet & Plant');
    ok('A group nothing has been run from is offered for deletion', !!fleet && fleet.runCount === 0 && fleet.deleteBlockedBy === null, JSON.stringify({ runCount: fleet?.runCount }));
    r = await D(`/api/cost-allocation/groups/${fleet.id}`);
    ok('A group that has never been run can be deleted', r.status < 300 && Number((await tdb.query(`SELECT count(*)::int n FROM property.allocation_group WHERE id=$1`, [fleet.id])).rows[0].n) === 0, `status ${r.status}`);

    section('7. A cost driver can be retired, and an unused one removed');
    const pcs2 = ((await G('/api/cost-allocation/drivers')).body || []).find((d) => d.code === 'PCS');
    ok('A driver in use says why it cannot be deleted', pcs2.usedByGroups >= 1 && /Active/.test(pcs2.deleteBlockedBy || ''), JSON.stringify({ groups: pcs2.usedByGroups, qty: pcs2.recordedQuantities }));
    r = await D(`/api/cost-allocation/drivers/${pcs2.id}`);
    ok('Deleting a driver an allocation group splits by is refused', r.status === 400 && /allocation group/.test(r.body?.message || ''), `status ${r.status}`);
    // the Active tick is the path that was missing from the screen entirely
    r = await P('/api/cost-allocation/drivers', { id: pcs2.id, name: pcs2.name, unitLabel: pcs2.unitLabel, description: pcs2.description, isActive: false });
    ok('A driver in use can be retired instead', r.status < 300 && ((await G('/api/cost-allocation/drivers')).body.find((d) => d.code === 'PCS').isActive === false));
    r = await P('/api/cost-allocation/drivers', { id: pcs2.id, name: pcs2.name, unitLabel: pcs2.unitLabel, description: pcs2.description, isActive: true });
    ok('And brought back', r.status < 300 && ((await G('/api/cost-allocation/drivers')).body.find((d) => d.code === 'PCS').isActive === true));
    // a driver keyed in error: a modelling register entry nothing refers to
    const spare = (await P('/api/cost-allocation/drivers', { name: 'Keyed In Error', unitLabel: 'each' })).body.id;
    ok('A driver nothing uses is offered for deletion', ((await G('/api/cost-allocation/drivers')).body.find((d) => d.id === spare) || {}).deleteBlockedBy === null);
    r = await D(`/api/cost-allocation/drivers/${spare}`);
    ok('An unused driver can be deleted', r.status < 300 && Number((await tdb.query(`SELECT count(*)::int n FROM property.cost_driver WHERE id=$1`, [spare])).rows[0].n) === 0, `status ${r.status}`);
    // recorded quantities are the measured basis a past allocation was justified
    // by, and cost_driver_value used to CASCADE, so one quantity is enough to stop it
    const measured = (await P('/api/cost-allocation/drivers', { name: 'Measured Only', unitLabel: 'each' })).body.id;
    const firstAcc = ((await G(`/api/cost-allocation/drivers/${measured}/values`)).body || [])[0];
    await P(`/api/cost-allocation/drivers/${measured}/values`, { items: [{ accountId: firstAcc.accountId, quantity: 7 }] });
    r = await D(`/api/cost-allocation/drivers/${measured}`);
    ok('A driver with a recorded quantity is refused', r.status === 400 && /recorded quantit/.test(r.body?.message || ''), `status ${r.status}`);
    ok('The quantity is still there', Number((await tdb.query(`SELECT count(*)::int n FROM property.cost_driver_value WHERE cost_driver_id=$1`, [measured])).rows[0].n) === 1);

    section('8. Access control');
    ok('Unauthenticated access is refused', (await api('GET', '/api/cost-allocation/groups')).status === 401);

  } catch (e) {
    console.error('\nA check threw an error:', e.message); fail++;
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  COST ALLOCATION RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Cost allocation works and reconciles to the ledger.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Cost Allocation self-test could not run:', e.message); process.exit(2); });
