/* =============================================================================
 * closingtest.js: one journal process, periods closed module by module, the
 * reconciliation register, module trial balances, GST exceptions, FBT, job
 * costing for capital works only, and purchasing codes by role (migrations
 * 0346 to 0350; M05 WP03.01 to WP03.14).
 *
 * Routes this suite names:
 *   GET   /api/finance/journal-categories
 *   POST  /api/finance/journals
 *   GET   /api/finance/journals
 *   GET   /api/finance/journals/:id/confirmation
 *   GET   /api/closing/module-rules
 *   PATCH /api/closing/module-rules/:module
 *   GET   /api/closing/periods/:id
 *   GET   /api/closing/periods/:id/checklist
 *   GET   /api/closing/periods/:id/log
 *   POST  /api/closing/periods/:id/close
 *   POST  /api/closing/periods/:id/rollover
 *   POST  /api/closing/periods/:id/reopen
 *   POST  /api/closing/auto-close
 *   GET   /api/closing/reconciliations
 *   GET   /api/closing/reconciliations/register
 *   GET   /api/closing/reconciliations/:module
 *   PATCH /api/closing/reconciliations/:module/schedule
 *   POST  /api/closing/reconciliations/:module/prepare
 *   POST  /api/closing/reconciliations/signoffs/:id/sign
 *   GET   /api/closing/trial-balance/:module
 *   GET   /api/closing/trial-balance/:module/csv
 *   GET   /api/tax/gst-exceptions
 *   GET   /api/tax/gst-exceptions/csv
 *   GET   /api/tax/fbt/years
 *   POST  /api/tax/fbt/years
 *   GET   /api/tax/fbt
 *   POST  /api/tax/fbt/benefits
 *   DELETE /api/tax/fbt/benefits/:id
 *   GET   /api/tax/fbt/return/csv
 *   GET   /api/procurement/coding-options
 *   POST  /api/procurement/requisitions
 *   POST  /api/jobs/settings
 *   POST  /api/jobs
 *   GET   /api/ledger-exports
 *   POST  /api/ledger-exports
 *   GET   /api/ledger-exports/:code/file
 *   GET   /api/ledger-exports/:code/runs
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const TEST_DB = 'lgerp_closingtest';
const PORT = 4256;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const TODAY = new Date();
const Y = TODAY.getMonth() >= 6 ? TODAY.getFullYear() : TODAY.getFullYear() - 1;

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
const near = (a, b, e = 0.01) => Math.abs(Number(a) - Number(b)) < e;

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
  console.log('LGERP closing and tax self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' },
      stdio: process.env.CLOSING_API_LOG ? ['ignore', fs.openSync(process.env.CLOSING_API_LOG, 'w'), fs.openSync(process.env.CLOSING_API_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const val = async (q, p = []) => { const r = await one(q, p); return r ? Object.values(r)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const G = (p, t = gloria) => api('GET', p, null, t);
    const P = (p, b, t = gloria) => api('POST', p, b, t);
    const mkUser = async (username, perms) => {
      const role = (await P('/api/roles', { name: `Closing ${username}`, permissions: perms })).body?.id;
      await P('/api/users', { username, password: 'copper-kettle-marigold-4', displayName: username, roleId: role, mustChangePassword: false });
      return { role, tok: (await P('/api/auth/login', { username, password: 'copper-kettle-marigold-4' })).body?.token };
    };

    section('1. One journal process, a category and a reason (WP03.03, WP03.04, WP03.07, WP03.11)');
    let r = await G('/api/finance/journal-categories');
    ok('The journal categories are listed', r.status === 200 && ['general', 'accrual', 'correction', 'plant', 'allocation', 'control'].every((c) => r.body.some((x) => x.code === c)));
    ok('…and only the control category reaches a control account', r.body.filter((x) => x.allowsControl).map((x) => x.code).join() === 'control');
    const lines = [{ accountCode: '5400', debit: 120 }, { accountCode: '1100', credit: 120 }];
    r = await P('/api/finance/journals', { date: `${Y}-09-15`, lines });
    ok('A journal with no reason is refused', r.status === 400 && /reason/i.test(msgOf(r)), msgOf(r));
    r = await P('/api/finance/journals', { narration: '  ', date: `${Y}-09-15`, lines });
    ok('…and so is one whose reason is blank', r.status === 400);
    r = await P('/api/finance/journals', { narration: 'Accrue September electricity', category: 'nonsense', date: `${Y}-09-15`, lines });
    ok('A category that does not exist is refused', r.status === 400);
    r = await P('/api/finance/journals', { narration: 'Accrue September electricity', category: 'accrual', date: `${Y}-09-15`, lines });
    ok('A journal with a reason and a category posts', r.status < 300 && !!r.body?.id, msgOf(r));
    const jid = r.body?.id;
    ok('…holding its category', await val(`SELECT category_code FROM property.gl_journal WHERE id=$1`, [jid]) === 'accrual');
    r = await P('/api/finance/journals', { narration: 'Into the rates control', category: 'general', date: `${Y}-09-15`, lines: [{ accountCode: '1200', debit: 10 }, { accountCode: '1100', credit: 10 }] });
    ok('A general journal cannot reach a control account', r.status === 400 && /control account/.test(msgOf(r)));
    r = await P('/api/finance/journals', { narration: 'Correct the rates control', category: 'control', date: `${Y}-09-15`, lines: [{ accountCode: '1200', debit: 10 }, { accountCode: '1100', credit: 10 }] });
    ok('…and a control account journal can', r.status < 300, msgOf(r));
    await P(`/api/finance/journals/${r.body?.id}/reverse`, {});
    r = await G('/api/finance/journals');
    const listed = (r.body || []).find((x) => x.id === jid);
    ok('The journal register shows the category, the preparer and the approver column', listed?.categoryName === 'Accrual or prepayment' && !!listed.preparedBy && 'approvedBy' in listed);
    r = await G(`/api/finance/journals/${jid}/confirmation`);
    ok('A printable confirmation is produced', r.status === 200 && /Journal confirmation/.test(r.text) && /Accrue September electricity/.test(r.text) && /5400/.test(r.text) && /1100/.test(r.text));
    ok('…naming who prepared it and that no approval was needed', /Prepared by/.test(r.text) && /Not required for this journal/.test(r.text));

    section('2. Periods closed module by module (WP03.05, WP03.06, WP03.14)');
    const periods = (await G('/api/finance/periods')).body || [];
    const target = `${Y}-09-25`;
    const sep = periods.find((p) => String(p.startDate).slice(0, 10) <= target && target <= String(p.endDate).slice(0, 10));
    ok('There is a September period', !!sep);
    r = await G('/api/closing/module-rules');
    const rule = (m) => r.body.find((x) => x.module === m);
    ok('AP, purchasing and GST close with the period', ['ap', 'purchasing', 'gst'].every((m) => rule(m)?.behaviour === 'close_with_period'));
    ok('Debtors, trust, assets and plant stay open until rollover', ['ar', 'trust', 'assets', 'plant'].every((m) => rule(m)?.behaviour === 'open_until_rollover'));
    ok('Infringements and inventory close by themselves', ['infringements', 'inventory'].every((m) => rule(m)?.behaviour === 'auto_close'));
    ok('Finance may post after close into the ledger, assets and plant', ['gl', 'assets', 'plant'].every((m) => rule(m)?.financeAfterClose) && !rule('ap').financeAfterClose);

    /* An imbalance to warn about: a debtor balance the control account does not hold. */
    await tdb.query(`UPDATE property.ar_debtor SET balance = balance + 77.70 WHERE id = (SELECT id FROM property.ar_debtor ORDER BY debtor_number LIMIT 1)`);
    r = await G(`/api/closing/periods/${sep.id}`);
    ok('Each module\'s status in the period follows the period until it is closed module by module', r.status === 200 && r.body.modules.length >= 12 && r.body.modules.every((m) => m.status === 'open'));
    r = await G(`/api/closing/periods/${sep.id}/checklist`);
    ok('The end-of-period checklist runs', r.status === 200 && r.body.items.some((i) => i.key === 'trial_balance'), msgOf(r));
    ok('…and warns that debtors do not reconcile, with the amount', r.body.items.some((i) => i.key === 'recon_ar' && i.state === 'warning' && /77\.70/.test(i.detail)), JSON.stringify(r.body.items.find((i) => i.key === 'recon_ar')));
    const clerk = await mkUser('closeclerk', ['finance.view', 'finance.edit']);
    r = await P(`/api/closing/periods/${sep.id}/close`, {}, clerk.tok);
    ok('Closing a period needs finance.admin', r.status === 403);
    r = await P(`/api/closing/periods/${sep.id}/close`, {});
    ok('The period closes despite the warning', r.status < 300 && r.body.period.status === 'closed' && r.body.warnings >= 1, msgOf(r));
    const ms = (m) => r.body.modules.find((x) => x.module === m);
    ok('…AP is closed and debtors are open', ms('ap').status === 'closed' && ms('ar').status === 'open');
    ok('…and the debtors warning is written on the close', /77\.70/.test(ms('ar').warning || ''));
    r = await P('/api/finance/journals', { narration: 'Into a closed September', date: target, lines: [{ accountCode: '5400', debit: 10 }, { accountCode: '1100', credit: 10 }] }, clerk.tok);
    ok('A clerk cannot journal into the closed ledger', r.status === 400 && /closed/.test(msgOf(r)), msgOf(r));
    r = await P('/api/finance/journals', { narration: 'Finance posting after month end', date: target, lines: [{ accountCode: '5400', debit: 10 }, { accountCode: '1100', credit: 10 }] });
    ok('Finance, holding finance.postclosed, can', r.status < 300, msgOf(r));
    const cred = (await P('/api/ap/creditors', { name: 'Closing Test Supplies', email: 'ap@cts.example', categoryCode: 'CONTRACTOR', termsDays: 30 })).body?.id;
    r = await P('/api/ap/bills', { creditorId: cred, supplierRef: 'CTS-1', invoiceDate: target, description: 'Gravel', lines: [{ description: 'Gravel', amount: 200, taxable: true }] });
    ok('A bill cannot be posted into closed AP, even by Finance', r.status === 400 && /closed/i.test(msgOf(r)), msgOf(r));
    const debtor = (await P('/api/ar/debtors', { name: 'Closing Test Club', email: 'c@club.example', categoryCode: 'HIRE', termsDays: 14 })).body?.id;
    r = await P('/api/ar/invoices', { debtorId: debtor, invoiceDate: target, description: 'Late hall hire', lines: [{ description: 'Hall', quantity: 1, unitPrice: 90, taxable: false }] });
    ok('A backdated debtor invoice still posts into September, debtors being open until rollover', r.status < 300, msgOf(r));
    r = await P(`/api/closing/periods/${sep.id}/rollover`, {});
    ok('Rolling over closes what stayed open', r.status < 300 && r.body.modules.every((m) => m.status === 'closed'), msgOf(r));
    r = await P('/api/ar/invoices', { debtorId: debtor, invoiceDate: target, description: 'Too late', lines: [{ description: 'Hall', quantity: 1, unitPrice: 90, taxable: false }] });
    ok('…after which debtors refuse September too', r.status === 400 && /closed/i.test(msgOf(r)), msgOf(r));
    r = await P(`/api/closing/periods/${sep.id}/reopen`, { module: 'ap' });
    ok('One module can be reopened on its own', r.status < 300 && r.body.modules.find((m) => m.module === 'ap').status === 'open' && r.body.modules.find((m) => m.module === 'ar').status === 'closed');
    r = await P('/api/ap/bills', { creditorId: cred, supplierRef: 'CTS-2', invoiceDate: target, description: 'Gravel', lines: [{ description: 'Gravel', amount: 200, taxable: true }] });
    ok('…and AP takes the bill again', r.status < 300, msgOf(r));
    r = await G(`/api/closing/periods/${sep.id}/log`);
    ok('Every close, rollover and reopening is in the period log', r.status === 200 && ['close', 'rollover', 'reopen'].every((a) => r.body.some((x) => x.action === a)));
    r = await P(`/api/closing/periods/${sep.id}/reopen`, {});
    ok('The whole period reopens', r.status < 300 && r.body.period.status === 'open' && r.body.modules.every((m) => m.status === 'open'));
    r = await P('/api/closing/auto-close', {});
    ok('Modules that close by themselves close for every period that has ended', r.status < 300 && r.body.closed >= 1, JSON.stringify(r.body));
    const past = periods.find((p) => String(p.endDate).slice(0, 10) < TODAY.toISOString().slice(0, 10));
    ok('…inventory among them', !past || await val(`SELECT status FROM property.gl_period_module WHERE period_id=$1 AND module='inventory'`, [past.id]) === 'closed');
    ok('…while the ledger in an ended period stays as it was', !past || (await val(`SELECT count(*) FROM property.gl_period_module WHERE period_id=$1 AND module='gl'`, [past.id])) === '0');
    r = await api('PATCH', '/api/closing/module-rules/plant', { behaviour: 'close_with_period' }, gloria);
    ok('Finance administration can change how a module closes', r.status === 200 && (await G('/api/closing/module-rules')).body.find((x) => x.module === 'plant').behaviour === 'close_with_period');
    r = await api('PATCH', '/api/closing/module-rules/plant', { behaviour: 'whenever' }, gloria);
    ok('…but only to a behaviour that exists', r.status === 400);

    section('3. The reconciliation register (WP03.02, WP03.08)');
    r = await G('/api/closing/reconciliations');
    const mod = (m) => r.body.modules.find((x) => x.module === m);
    ok('Every module has a live position', r.status === 200 && ['rates', 'ar', 'ap', 'payments', 'payroll', 'trust', 'assets', 'reserves'].every((m) => mod(m) && (mod(m).position || mod(m).error)), JSON.stringify(r.body.modules.map((m) => [m.module, m.error])));
    ok('…with its frequency: daily for rates, debtors and creditors, monthly for assets', mod('rates').frequency === 'daily' && mod('ar').frequency === 'daily' && mod('ap').frequency === 'daily' && mod('assets').frequency === 'monthly');
    ok('…and never signed off, so each is shown as overdue', r.body.modules.every((m) => m.overdue));
    ok('Debtors show the difference planted above', near(mod('ar').position.difference, -77.70), String(mod('ar').position.difference));
    ok('Payroll has a native reconciliation', !!mod('payroll').position && 'netWagesPayable' in mod('payroll').position.figures && 'grossPerPayRuns' in mod('payroll').position.figures);
    ok('Trust has a native reconciliation against Bonds and Deposits Held', /2500/.test(mod('trust').position.basis));
    r = await P('/api/closing/reconciliations/ar/prepare', {});
    ok('A reconciliation with a difference cannot be recorded without an explanation', r.status === 400 && /Explain/.test(msgOf(r)));
    r = await P('/api/closing/reconciliations/ar/prepare', { explanation: 'Debtor balance adjusted directly in testing; journal to follow' });
    ok('…and is recorded with one', r.status < 300 && near(r.body.difference, -77.70), msgOf(r));
    const recId = r.body?.id;
    r = await P(`/api/closing/reconciliations/signoffs/${recId}/sign`, {});
    ok('The officer who prepared it cannot sign it off', r.status === 403 && /prepared/.test(msgOf(r)));
    const reviewer = await mkUser('closereviewer', ['finance.view', 'finance.reconcile']);
    r = await P(`/api/closing/reconciliations/signoffs/${recId}/sign`, {}, clerk.tok);
    ok('Signing off needs finance.reconcile', r.status === 403);
    r = await P(`/api/closing/reconciliations/signoffs/${recId}/sign`, {}, reviewer.tok);
    ok('A second officer signs it off', r.status < 300, msgOf(r));
    let bad = null; try { await tdb.query(`UPDATE property.recon_signoff SET signed_off_by=prepared_by WHERE id=$1`, [recId]); } catch (e) { bad = e; }
    ok('The database refuses one person both preparing and signing', !!bad);
    r = await G('/api/closing/reconciliations');
    ok('The register now shows debtors signed off and not overdue', r.body.modules.find((m) => m.module === 'ar').lastSignedOff?.signedOffBy === 'closereviewer' && !r.body.modules.find((m) => m.module === 'ar').overdue);
    r = await G('/api/closing/reconciliations/register?module=ar');
    ok('The sign-off register lists it with both names', r.status === 200 && r.body[0]?.preparedBy && r.body[0]?.signedOffBy === 'closereviewer');
    r = await api('PATCH', '/api/closing/reconciliations/assets/schedule', { frequency: 'quarterly' }, gloria);
    ok('A module\'s frequency can be changed', r.status === 200);
    r = await api('PATCH', '/api/closing/reconciliations/assets/schedule', { frequency: 'hourly' }, gloria);
    ok('…to one of the frequencies there are', r.status === 400);
    r = await G('/api/closing/reconciliations/payroll');
    ok('One module\'s position can be asked for alone', r.status === 200 && r.body.module === 'payroll');

    section('4. A trial balance for every module (WP03.09)');
    for (const m of ['payroll', 'trust', 'infringements', 'ar', 'ap', 'rates', 'assets']) {
      r = await G(`/api/closing/trial-balance/${m}`);
      ok(`${m}: the module's own trial balance`, r.status === 200 && Array.isArray(r.body.rows) && Array.isArray(r.body.columns) && typeof r.body.total === 'number', msgOf(r));
    }
    r = await G('/api/closing/trial-balance/ar');
    ok('The debtors trial balance totals to the debtor balances and shows the ledger beside it', r.body.ledger != null && near(r.body.difference, -77.70, 0.02), JSON.stringify({ t: r.body.total, l: r.body.ledger }));
    r = await G('/api/closing/trial-balance/infringements');
    ok('Infringements have no control account, and say so rather than invent one', r.body.ledger === null);
    r = await G('/api/closing/trial-balance/payroll/csv');
    ok('Each downloads as CSV', r.status === 200 && /Employee/.test(r.text));
    r = await G('/api/closing/trial-balance/nothing');
    ok('A module without one is a 404', r.status === 404);

    section('5. Payroll posts PAYG to PAYG Withholding Payable');
    const src = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'payroll', 'payroll.service.ts'), 'utf8');
    ok('PAYG withheld is credited to 2210, the account the ATO remittance clears, not to Bonds and Deposits Held', /accountCode: '2210', debit: 0, credit: r2\(totals\.payg\)/.test(src) && !/accountCode: '2500'/.test(src));

    section('6. GST exceptions (WP03.12)');
    const crId = cred;
    const bill = await val(`INSERT INTO property.ap_invoice (bill_number, creditor_id, invoice_date, description, subtotal, gst, total, balance, status)
                            VALUES ('CT-GST-1',$1,$2,'Wrong GST',100,15,115,115,'posted') RETURNING id`, [crId, `${Y}-10-02`]);
    await tdb.query(`INSERT INTO property.ap_invoice_line (invoice_id, description, amount, taxable, gst_amount) VALUES ($1,'Taxable at 15',100,true,15), ($1,'GST-free with GST',50,false,5), ($1,'Right',200,true,20)`, [bill]);
    r = await G(`/api/tax/gst-exceptions?from=${Y}-10-01&to=${Y}-10-31`);
    const ex = (r.body?.rows || []).filter((x) => x.reference === 'CT-GST-1');
    ok('A taxable line with GST other than 10% is an exception', ex.some((x) => x.description === 'Taxable at 15' && near(x.expected, 10) && near(x.difference, 5)), JSON.stringify(ex));
    ok('…and so is a GST-free line carrying GST', ex.some((x) => x.description === 'GST-free with GST' && near(x.expected, 0)));
    ok('…and a correct line is not', !ex.some((x) => x.description === 'Right'));
    await P('/api/finance/journals', { narration: 'GST adjustment', category: 'correction', date: `${Y}-10-03`, lines: [{ accountCode: '1300', debit: 7 }, { accountCode: '1100', credit: 7 }] });
    r = await G(`/api/tax/gst-exceptions?from=${Y}-10-01&to=${Y}-10-31`);
    ok('A manual journal to a GST account is listed for review', (r.body?.rows || []).some((x) => x.source === 'Manual journal' && x.description === 'GST adjustment'), msgOf(r));
    r = await G(`/api/tax/gst-exceptions/csv?from=${Y}-10-01&to=${Y}-10-31`);
    ok('The exceptions download as CSV', r.status === 200 && /CT-GST-1/.test(r.text));

    section('7. Fringe benefits tax (WP03.13)');
    r = await G('/api/tax/fbt/years');
    ok('The FBT years carry the ATO rates', r.status === 200 && r.body.some((y) => String(y.yearEnd).slice(0, 10) === '2027-03-31' && Number(y.fbtRate) === 0.47 && Number(y.type1GrossUp) === 2.0802 && Number(y.type2GrossUp) === 1.8868));
    r = await P('/api/tax/fbt/years', { yearEnd: '2027-06-30', fbtRate: 0.47, type1GrossUp: 2.0802, type2GrossUp: 1.8868 });
    ok('An FBT year ends on 31 March', r.status === 400);
    const emp = await one(`SELECT id, employee_number FROM property.employee ORDER BY employee_number LIMIT 1`);
    const emp2 = await one(`SELECT id FROM property.employee ORDER BY employee_number OFFSET 1 LIMIT 1`);
    r = await P('/api/tax/fbt/benefits', { yearEnd: '2027-03-31', employeeId: emp.id, benefitType: 'car', method: 'statutory', description: 'Pool car taken home' });
    ok('A car under the statutory formula needs its base value and days', r.status === 400 && /base value/.test(msgOf(r)), msgOf(r));
    r = await P('/api/tax/fbt/benefits', { yearEnd: '2027-03-31', employeeId: emp.id, benefitType: 'car', method: 'statutory', description: 'Pool car taken home', baseValue: 40000, daysAvailable: 365, employeeContribution: 1000, gstCreditable: true });
    ok('A car benefit is recorded', r.status < 300, msgOf(r));
    await P('/api/tax/fbt/benefits', { yearEnd: '2027-03-31', employeeId: emp.id, benefitType: 'expense_payment', description: 'Gym membership', grossValue: 1100, gstCreditable: false });
    await P('/api/tax/fbt/benefits', { yearEnd: '2027-03-31', employeeId: emp2.id, benefitType: 'entertainment', description: 'Function tickets', grossValue: 500, gstCreditable: true });
    r = await G('/api/tax/fbt?yearEnd=2027-03-31');
    const car = r.body?.benefits?.find((b) => b.benefitType === 'car');
    ok('The car is valued by the statutory formula: base value x 20% x days, less the contribution', near(car?.taxableValue, 40000 * 0.2 * 365 / 365 - 1000), String(car?.taxableValue));
    ok('…grossed up at the type 1 rate', car?.grossUpType === 1 && near(car.grossedUp, 7000 * 2.0802));
    const gym = r.body.benefits.find((b) => b.benefitType === 'expense_payment');
    ok('An expense payment with no GST credit is grossed up at type 2', gym?.grossUpType === 2 && near(gym.grossedUp, 1100 * 1.8868));
    ok('The return totals: type 1 and type 2 aggregates, taxable amount and FBT at 47%',
      near(r.body.return.type1Aggregate, 7500) && near(r.body.return.type2Aggregate, 1100)
      && near(r.body.return.grossedUpTotal, 7500 * 2.0802 + 1100 * 1.8868) && near(r.body.return.fbtPayable, (7500 * 2.0802 + 1100 * 1.8868) * 0.47), JSON.stringify(r.body.return));
    const e1 = r.body.employees.find((e) => e.employeeId === emp.id), e2 = r.body.employees.find((e) => e.employeeId === emp2.id);
    ok('The employee over $2,000 has a reportable amount at the type 2 rate', near(e1?.reportableFringeBenefitsAmount, 8100 * 1.8868));
    ok('…and entertainment is not reportable', e2 && e2.reportableFringeBenefitsAmount === 0);
    r = await G('/api/tax/fbt/return/csv?yearEnd=2027-03-31');
    ok('The return figures download as CSV, with each employee\'s reportable amount', r.status === 200 && /Type 1 aggregate amount/.test(r.text) && new RegExp(emp.employee_number).test(r.text));
    r = await api('DELETE', `/api/tax/fbt/benefits/${gym.id}`, null, gloria);
    ok('A benefit can be removed', r.status === 200);

    section('8. Job costing for capital works only (WP03.01)');
    const opType = await one(`SELECT id FROM property.job_type WHERE NOT is_capital ORDER BY sort_order LIMIT 1`);
    const opJob = await one(`SELECT id, job_number FROM property.job WHERE status NOT IN ('closed','archived') ORDER BY created_at LIMIT 1`);
    r = await P('/api/jobs/settings', { capitalOnly: true });
    ok('A council turns on capital-only job costing', r.status < 300 && r.body.capitalOnly === true, msgOf(r));
    if (opType) {
      r = await P('/api/jobs', { name: 'Mow the oval', jobTypeId: opType.id });
      ok('A new operating job is refused', r.status === 400 && /capital works only/.test(msgOf(r)), msgOf(r));
    }
    if (opJob) {
      r = await P('/api/finance/journals', { narration: 'Cost to an operating job', date: `${Y}-10-05`, lines: [{ accountCode: '5400', debit: 50, jobNumber: opJob.job_number }, { accountCode: '1100', credit: 50 }] });
      ok('No ledger line can carry an operating job', r.status === 400 && /capital job/.test(msgOf(r)), msgOf(r));
      await tdb.query(`UPDATE property.job_type SET is_capital=true WHERE id=(SELECT job_type_id FROM property.job WHERE id=$1)`, [opJob.id]);
      r = await P('/api/finance/journals', { narration: 'Cost to a capital job', date: `${Y}-10-05`, lines: [{ accountCode: '5400', debit: 50, jobNumber: opJob.job_number }, { accountCode: '1100', credit: 50 }] });
      ok('…while a capital job takes its costs', r.status < 300, msgOf(r));
    }
    await P('/api/jobs/settings', { capitalOnly: false });

    section('9. The codes a requisitioning officer is offered (WP03.10)');
    const cc = await one(`SELECT id, code FROM property.gl_cost_centre WHERE is_active ORDER BY code LIMIT 1`);
    const ccOther = await one(`SELECT id, code FROM property.gl_cost_centre WHERE is_active AND left(code, 2) <> left($1, 2) ORDER BY code LIMIT 1`, [cc.code]);
    const buyer = await mkUser('closebuyer', ['procurement.view', 'procurement.edit']);
    await tdb.query(`INSERT INTO platform.role_gl_scope (role_id, code_prefix) VALUES ($1, '54')`, [buyer.role]);
    await tdb.query(`INSERT INTO platform.role_cost_centre_scope (role_id, code_prefix) VALUES ($1, $2)`, [buyer.role, cc.code.slice(0, 2)]);
    r = await G('/api/procurement/coding-options', buyer.tok);
    ok('The buyer is offered only their accounts and cost centres', r.status === 200 && r.body.accounts.length > 0 && r.body.accounts.every((a) => a.code.startsWith('54'))
      && r.body.costCentres.every((x) => x.code.startsWith(cc.code.slice(0, 2))), JSON.stringify(r.body?.limitedAccounts));
    r = await P('/api/procurement/requisitions', { title: 'Road base', costCentreId: cc.id, lines: [{ description: 'Road base', quantity: 1, unitPrice: 100, accountCode: '5400', costCentreId: cc.id }] }, buyer.tok);
    ok('A requisition within their codes is saved', r.status < 300, msgOf(r));
    r = await P('/api/procurement/requisitions', { title: 'Furniture', costCentreId: cc.id, lines: [{ description: 'Desk', quantity: 1, unitPrice: 100, accountCode: '1100', costCentreId: cc.id }] }, buyer.tok);
    ok('One coded to an account outside them is refused', r.status === 403 && /accounts starting 54/.test(msgOf(r)), msgOf(r));
    if (ccOther) {
      r = await P('/api/procurement/requisitions', { title: 'Elsewhere', costCentreId: ccOther.id, lines: [{ description: 'Desk', quantity: 1, unitPrice: 100, accountCode: '5400' }] }, buyer.tok);
      ok('…and one charged to another area\'s cost centre', r.status === 403 && /cost centres starting/.test(msgOf(r)), msgOf(r));
    }
    r = await G('/api/procurement/coding-options');
    ok('An officer whose role is not limited is offered every code', r.status === 200 && r.body.limitedAccounts === null && r.body.limitedCostCentres === null);
    r = await G('/api/roles');
    ok('The role list carries the cost centre ranges', (r.body || []).find((x) => x.id === buyer.role)?.costCentreRanges?.length === 1);


    section('10. Exports for another finance system (BR-E04)');
    r = await G('/api/ledger-exports');
    ok('The TechnologyOne starting layouts are there, for the ledger, debtors and receipts, not yet confirmed',
      r.status === 200 && ['t1_gl', 't1_debtors', 't1_receipts'].every((c) => r.body.profiles.some((p) => p.code === c && p.confirmed === false)), msgOf(r));
    const glFile = await fetch(`${BASE}/api/ledger-exports/t1_gl/file?from=${Y}-09-01&to=${Y}-09-30`, { headers: { ...H, Authorization: 'Bearer ' + gloria } });
    const glText = await glFile.text();
    ok('The ledger exports as a file with the layout\'s headings', glFile.status === 200 && glText.startsWith('Ledger,Account,Cost Centre,Job,Transaction Date,Period,Amount,Description,Reference,Source'), glText.slice(0, 120));
    ok('…dates written dd/mm/yyyy and amounts signed, debit positive', new RegExp(`GL,5400,[^,]*,[^,]*,15/09/${Y},`).test(glText) && /,120(\.00)?,Accrue September electricity,/.test(glText));
    ok('…and the response says how many rows, the total and the file\'s hash', Number(glFile.headers.get('x-export-rows')) > 0 && glFile.headers.get('x-export-total') === '0' && /^[0-9a-f]{64}$/.test(glFile.headers.get('x-export-sha256') || ''), `${glFile.headers.get('x-export-rows')} ${glFile.headers.get('x-export-total')}`);
    ok('…and that the layout is still to be confirmed against the council\'s template', glFile.headers.get('x-export-confirmed') === 'no');
    const again = await fetch(`${BASE}/api/ledger-exports/t1_gl/file?from=${Y}-09-01&to=${Y}-09-30`, { headers: { ...H, Authorization: 'Bearer ' + gloria } });
    await again.text();
    ok('Exporting the same thing again is recognised', !!again.headers.get('x-export-same-as'));
    r = await G('/api/ledger-exports/t1_gl/runs');
    ok('Every export is logged', r.status === 200 && r.body.length === 2);
    const dbt = await fetch(`${BASE}/api/ledger-exports/t1_debtors/file`, { headers: { ...H, Authorization: 'Bearer ' + gloria } });
    ok('The debtor master exports', dbt.status === 200 && (await dbt.text()).startsWith('Debtor Code,Name,ABN'));
    r = await G(`/api/ledger-exports/t1_receipts/file?from=${Y}-01-01`);
    ok('A ledger or receipts export needs its date range', r.status === 400);
    r = await P('/api/ledger-exports', { code: 't1_gl', name: 'TechnologyOne general ledger journal', kind: 'gl', columns: [{ header: 'Bank', field: 'bank_account' }] });
    ok('A layout cannot reach a field the export does not offer', r.status === 400);
    r = await P('/api/ledger-exports', { code: 't1_gl', name: 'TechnologyOne general ledger journal', kind: 'gl', delimiter: '|', confirmed: true,
      columns: [{ header: 'ACCOUNT', field: 'account_code' }, { header: 'DATE', field: 'journal_date', format: 'yyyymmdd' }, { header: 'CENTS', field: 'amount', format: 'cents' }] });
    ok('The council changes the layout to match its template and confirms it', r.status < 300, msgOf(r));
    const t2 = await (await fetch(`${BASE}/api/ledger-exports/t1_gl/file?from=${Y}-09-15&to=${Y}-09-15`, { headers: { ...H, Authorization: 'Bearer ' + gloria } })).text();
    ok('…and the next export follows it', t2.startsWith('ACCOUNT|DATE|CENTS') && new RegExp(`5400\\|${Y}0915\\|12000`).test(t2), t2.slice(0, 80));
    r = await P('/api/ledger-exports', { code: 'x_gl', name: 'x', kind: 'gl', columns: [{ header: 'A', field: 'account_code' }] }, clerk.tok);
    ok('Changing a layout needs finance.admin', r.status === 403);
    ok('Every change is in the audit trail', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table IN ('gl_period_module','recon_signoff','fbt_benefit')`)) >= 5);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  CLOSING AND TAX RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
