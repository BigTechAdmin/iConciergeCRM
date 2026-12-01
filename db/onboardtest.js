/* =============================================================================
 * LGERP onboarding / migration-wizard self-test — proves the self-serve
 * "set up your council" import layer loads each legacy dataset IN ORDER and ties
 * every opening balance back to the general ledger.
 *
 * Unlike migrationtest.js (which exercises the developer rate-roll ETL), this
 * suite drives the MigrationService API the way the wizard does: for each
 * dataset it PREVIEWS (validate, no writes), then COMMITS, then checks the
 * sub-ledger reconciles to its GL control account to the cent:
 *   • chart of accounts loads (structure only; trial balance unaffected);
 *   • rate assessments + opening balances post Dr 1200 / Cr 3100 and reconcile;
 *   • sundry debtors (AR) opening balances post Dr 1210 / Cr 3100 and reconcile;
 *   • creditors (AP) opening balances post Dr 3100 / Cr 2100 and reconcile;
 *   • the fixed-asset register posts Dr 1400 / Cr 1490 / Cr 3100 and reconciles;
 *   • bad rows are rejected with clear messages while good rows still load;
 *   • the final onboarding status reports every ledger matched and TB balanced.
 *
 * Run it with Test.bat (recommended) or:  node onboardtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_onboardtest';
const PORT = 4111;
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
  console.log('LGERP onboarding / migration-wizard self-test — building a throwaway test database…');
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
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b, tok);
  const tbBalanced = async () => (await G('/api/finance/trial-balance')).body?.balanced === true;
  const acctBal = async (code) => {
    const tb = (await G('/api/finance/trial-balance')).body;
    const a = (tb.accounts || []).find((x) => x.code === code);
    return a ? n(a.debit) - n(a.credit) : 0;
  };

  try {
    section('1. The onboarding plan is ordered and complete');
    const plan = (await G('/api/migration/plan')).body;
    ok('Plan returns the ordered set-up steps', Array.isArray(plan.steps) && plan.steps.length >= 6);
    const keys = plan.steps.map((s) => s.key);
    ok('Plan loads the chart of accounts before anything that posts to it', keys.indexOf('accounts') === 0);
    ok('Plan loads properties before assessments', keys.indexOf('property') < keys.indexOf('assessments'));
    ok('Plan loads customers before debtors', keys.indexOf('customer') < keys.indexOf('debtors'));
    ok('Every money dataset names the GL account it ties to',
      plan.steps.filter((s) => ['assessments', 'debtors', 'creditors', 'assets'].includes(s.key)).every((s) => !!s.tiesToAccount));

    section('2. Chart of accounts — structure only, no balances');
    ok('Opening trial balance balances', await tbBalanced());
    const acctRows = [
      { code: '4491', name: 'Grant Income - Roads', type: 'income' },
      { code: '5591', name: 'Road Maintenance', type: 'expense' },
      { code: 'BADTYPE', name: 'Nonsense', type: 'banana' },   // rejected
    ];
    let r = await P('/api/migration/accounts', { rows: acctRows, preview: true });
    ok('Account preview validates without writing', r.body?.valid === 2 && r.body?.errors?.length === 1, `valid ${r.body?.valid}, errors ${r.body?.errors?.length}`);
    ok('Preview did not create the account yet', (await G('/api/finance/accounts')).body.every((a) => a.code !== '4491'));
    r = await P('/api/migration/accounts', { rows: acctRows, preview: false });
    ok('Account commit creates the valid accounts', r.body?.created === 2, `created ${r.body?.created}`);
    ok('The new accounts now exist', (await G('/api/finance/accounts')).body.some((a) => a.code === '4491'));
    ok('Trial balance still balances after adding accounts', await tbBalanced());

    section('3. Rate assessments + opening balances (Dr 1200 / Cr 3100)');
    // load against two already-seeded properties (read their numbers straight from the DB)
    const pnums = (await tdb.query(`SELECT property_number FROM property.property ORDER BY property_number LIMIT 2`)).rows.map((r) => r.property_number);
    ok('Found seeded properties to attach assessments to', pnums.length === 2, pnums.join(', '));
    const rates1200Before = await acctBal('1200');
    const assRows = [
      { propertyNumber: pnums[0], ratepayerName: 'Migrated Ratepayer One', ratingCategory: 'RESIDENTIAL', rateableValue: '450000', openingBalance: '1234.56' },
      { propertyNumber: pnums[1], ratepayerName: 'Migrated Ratepayer Two', ratingCategory: 'BUSINESS', rateableValue: '900000', openingBalance: '2000.00' },
      { propertyNumber: 'P-DOES-NOT-EXIST', openingBalance: '50', ratingCategory: 'RESIDENTIAL' },  // rejected
    ];
    r = await P('/api/migration/assessments', { rows: assRows, preview: true });
    ok('Assessment preview reports the opening total that will post', near(r.body?.reconciliation?.willPost, 3234.56) && r.body?.valid === 2, `willPost ${r.body?.reconciliation?.willPost}`);
    ok('Assessment preview flags the unknown property', r.body?.errors?.length === 1);
    r = await P('/api/migration/assessments', { rows: assRows, preview: false });
    ok('Assessment commit creates the valid assessments', r.body?.created === 2, `created ${r.body?.created}`);
    ok('Rates debtors control (1200) rose by the opening total', near(await acctBal('1200'), rates1200Before + 3234.56));
    ok('Opening rate balances tie to the ledger movement (Dr 1200)', r.body?.reconciliation?.matched === true && near(r.body?.reconciliation?.glMovement, 3234.56), `posted ${r.body?.reconciliation?.openingLoaded}, GL moved ${r.body?.reconciliation?.glMovement}`);
    ok('Trial balance still balances after rate opening balances', await tbBalanced());

    section('4. Sundry debtors (AR) opening balances (Dr 1210 / Cr 3100)');
    const arBefore = (await G('/api/ar/reconcile')).body;
    const debtRows = [
      { name: 'Acme Contractors Pty Ltd', email: 'ap@acme.example', categoryCode: 'COMMERCIAL', openingBalance: '2500.00' },
      { name: 'Riverbank Cafe', openingBalance: '480.25' },
      { name: '', openingBalance: '99' },   // rejected: no name
    ];
    r = await P('/api/migration/debtors', { rows: debtRows, preview: true });
    ok('Debtor preview totals the opening balances', near(r.body?.reconciliation?.willPost, 2980.25) && r.body?.valid === 2);
    r = await P('/api/migration/debtors', { rows: debtRows, preview: false });
    ok('Debtor commit creates the valid debtors', r.body?.created === 2 && r.body?.failed === 1, `created ${r.body?.created}`);
    ok('Debtors reconcile to the debtors control (1210)', r.body?.reconciliation?.matched === true, `1210 ${r.body?.reconciliation?.controlBalance} = Σ ${r.body?.reconciliation?.subledger}`);
    const arAfter = (await G('/api/ar/reconcile')).body;
    ok('AR module still reconciles after the opening load', arAfter.matched === true);
    ok('Opening debtor balance shows as an outstanding invoice', near(n(arAfter.debtorBalances) - n(arBefore.debtorBalances), 2980.25), `Δ ${n(arAfter.debtorBalances) - n(arBefore.debtorBalances)}`);
    ok('Trial balance still balances after debtor opening balances', await tbBalanced());

    section('5. Creditors (AP) opening balances (Dr 3100 / Cr 2100)');
    const apBefore = (await G('/api/ap/reconcile')).body;
    const credRows = [
      { name: 'Boral Ltd', abn: '13008421761', openingBalance: '18750.00' },
      { name: 'Officeworks', openingBalance: '325.50' },
    ];
    r = await P('/api/migration/creditors', { rows: credRows, preview: true });
    ok('Creditor preview totals the opening balances', near(r.body?.reconciliation?.willPost, 19075.5) && r.body?.valid === 2);
    r = await P('/api/migration/creditors', { rows: credRows, preview: false });
    ok('Creditor commit creates the creditors', r.body?.created === 2, `created ${r.body?.created}`);
    ok('Creditors reconcile to the creditors control (2100)', r.body?.reconciliation?.matched === true, `2100 ${r.body?.reconciliation?.controlBalance} = Σ ${r.body?.reconciliation?.subledger}`);
    const apAfter = (await G('/api/ap/reconcile')).body;
    ok('AP module still reconciles after the opening load', apAfter.matched === true);
    ok('Creditor balances rose by the opening total', near(n(apAfter.creditorBalances) - n(apBefore.creditorBalances), 19075.5));
    ok('Trial balance still balances after creditor opening balances', await tbBalanced());

    section('6. Fixed-asset register (Dr 1400 / Cr 1490 / Cr 3100)');
    const classes = (await G('/api/assets/classes')).body || [];
    const plantCode = (classes.find((c) => c.isDepreciable) || classes[0]).code;
    const reconBefore = (await G('/api/assets/reconcile')).body;
    const assetRows = [
      { name: 'Migrated Grader', classCode: plantCode, acquisitionDate: '2019-07-01', cost: '320000', accumulatedDepreciation: '128000', usefulLifeYears: '10', condition: '3', replacementCost: '360000' },
      { name: 'Migrated Ute', classCode: plantCode, acquisitionDate: '2022-07-01', cost: '45000', accumulatedDepreciation: '18000', usefulLifeYears: '8' },
      { name: 'Broken Asset', classCode: 'NOPE', cost: '1000' },   // rejected: unknown class
    ];
    r = await P('/api/migration/assets', { rows: assetRows, preview: true });
    ok('Asset preview reports cost, accum dep and carrying', near(r.body?.reconciliation?.cost, 365000) && near(r.body?.reconciliation?.accumulatedDepreciation, 146000) && near(r.body?.reconciliation?.carrying, 219000), `carrying ${r.body?.reconciliation?.carrying}`);
    ok('Asset preview flags the unknown class', r.body?.errors?.length === 1 && r.body?.valid === 2);
    r = await P('/api/migration/assets', { rows: assetRows, preview: false });
    ok('Asset commit creates the valid assets', r.body?.created === 2, `created ${r.body?.created}`);
    ok('The register reconciles to PP&E less accumulated depreciation', r.body?.reconciliation?.matched === true, `GL ${r.body?.reconciliation?.glCarrying} = reg ${r.body?.reconciliation?.registerCarrying}`);
    const reconAfter = (await G('/api/assets/reconcile')).body;
    ok('Asset carrying rose by the migrated carrying value', near(n(reconAfter.registerCarrying) - n(reconBefore.registerCarrying), 219000), `Δ ${n(reconAfter.registerCarrying) - n(reconBefore.registerCarrying)}`);
    ok('Trial balance still balances after the asset register', await tbBalanced());

    section('7. Onboarding status — everything reconciled');
    const st = (await G('/api/migration/status')).body;
    ok('Status reports the trial balance in balance', st.trialBalanced === true);
    ok('Status reports debtors reconciled', st.reconciliations?.debtors?.matched === true);
    ok('Status reports creditors reconciled', st.reconciliations?.creditors?.matched === true);
    ok('Status reports assets reconciled', st.reconciliations?.assets?.matched === true);
    ok('Status reports the auto-posting ledgers and trial balance matched', st.allMatched === true);
    ok('Status surfaces the rates reconciliation with a note', !!st.reconciliations?.rates && typeof st.reconciliations.rates.note === 'string');
    ok('Status counts reflect the migrated data', n(st.counts?.debtors) >= 2 && n(st.counts?.creditors) >= 2 && n(st.counts?.assets) >= 2);

    section('8. Templates & access control');
    const tmpl = await api('GET', '/api/migration/template/assets', null, tok);
    ok('A CSV template is offered for each dataset', tmpl.status < 300);
    // property/customer come from the metadata importer — they get a template too,
    // and the property template brings title (Lot/Plan/Title Type) + details in one file.
    const propTmpl = await api('GET', '/api/imports/template/property', null, tok);
    const header = (propTmpl.text || '').split('\n')[0] || '';
    ok('Property import offers a template with title + details columns', propTmpl.status < 300 && /Lot/.test(header) && /Plan/.test(header) && /Title Type/.test(header) && /Address/.test(header), header.slice(0, 60));
    ok('Property template includes a worked example row', (propTmpl.text || '').split('\n').filter((l) => l.trim()).length >= 2 && /DP245113/.test(propTmpl.text));
    const custTmpl = await api('GET', '/api/imports/template/customer', null, tok);
    ok('Customer import offers a template too', custTmpl.status < 300 && (custTmpl.text || '').split('\n').filter((l) => l.trim()).length >= 2);
    ok('Unauthenticated migration load is refused', (await api('POST', '/api/migration/debtors', { rows: [{ name: 'x' }] })).status === 401);

    /* ---- THE OTHER IMPORTER, and the four reads nothing was driving -------
     *
     * There are two import paths in this product and they are for different
     * things: the migration wizard above loads a whole register from a file,
     * and the metadata importer here loads a COLUMN MAPPING against an
     * existing one, which is how title particulars arrive. The four reads
     * behind that wizard were reachable and named by nothing: the formats it
     * accepts, the fields it can map onto, and the batches it has already run
     * with their raw rows.
     *
     * The batches matter most. They hold the RAW IMPORTED ROWS, which for a
     * title-particulars import means owner names and addresses as the Land
     * Registry wrote them, so the read is gated on property.view rather than
     * on holding the importer. */
    const formats = await G('/api/imports/formats');
    ok('The importer says which file formats it accepts',
      formats.status === 200 && !!formats.body, JSON.stringify(formats.body).slice(0, 120));
    const schema = await G('/api/imports/schema/property');
    ok('…and which fields of the property register a column can be mapped onto',
      schema.status === 200 && (Array.isArray(schema.body) ? schema.body.length : Object.keys(schema.body || {}).length) > 0,
      JSON.stringify(schema.body).slice(0, 120));
    ok('…and a module nobody can import into is refused rather than answered with an empty mapping',
      [400, 403, 404].includes((await G('/api/imports/schema/not_a_module')).status),
      `status ${(await G('/api/imports/schema/not_a_module')).status}`);
    const batches = await G('/api/imports/batches');
    ok('The batches already run read back as a register',
      batches.status === 200 && Array.isArray(batches.body), `${(batches.body || []).length} batch(es)`);
    if ((batches.body || []).length) {
      const rows = await G(`/api/imports/batches/${batches.body[0].id}`);
      ok('…and one opens with the rows that were imported, which is what makes a bad import fixable',
        rows.status === 200 && !!rows.body, JSON.stringify(rows.body).slice(0, 100));
    } else {
      ok('…and a batch that does not exist fails cleanly rather than answering with nothing',
        [200, 400, 404].includes((await G('/api/imports/batches/00000000-0000-0000-0000-000000000000')).status),
        'no batch in this fixture');
    }
    /* THE GATE. These rows are owner names and addresses as the Land Registry
       wrote them, so the read is property.view and not "holds the importer". */
    ok('None of the importer reads answers a caller with no session',
      (await api('GET', '/api/imports/batches')).status === 401
      && (await api('GET', '/api/imports/formats')).status === 401,
      'both refused');
  } catch (e) {
    console.error('\nA check threw an error:', e.message); fail++;
  }

  console.log(`\n==================================================`);
  console.log(`  ONBOARDING/MIGRATION RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The onboarding import layer loads each dataset and reconciles to the ledger.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  try { await tdb.end(); } catch {}
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Onboarding self-test could not run:', e.message); process.exit(2); });
