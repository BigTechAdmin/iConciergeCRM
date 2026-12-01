/* =============================================================================
 * bankfiletest.js: bank statement files loaded straight into a reconciliation
 * (OFX, QIF, CAMT.053, BAI2 and the bank's CSV), bank rules that raise the
 * ledger entry for recurring items and match them, and debtor direct debit
 * plans with calculated instalments, runs and the ABA file (migrations 0377,
 * 0378; M08 WP07.05, WP07.12, WP07.14).
 *
 * Routes this suite names:
 *   GET  /api/finance/bank-rules
 *   PUT  /api/finance/bank-rules
 *   POST /api/finance/bank-rec/:id/statement-preview
 *   POST /api/finance/bank-rec/:id/statement-upload
 *   GET  /api/finance/bank-rec/:id/statement-files
 *   POST /api/finance/bank-rec/:id/apply-rules
 *   GET  /api/ar/direct-debit/plans
 *   GET  /api/ar/direct-debit/debtors/:id/calculate
 *   POST /api/ar/direct-debit/debtors/:id/plan
 *   GET  /api/ar/direct-debit/runs
 *   POST /api/ar/direct-debit/runs
 *   GET  /api/ar/direct-debit/runs/:id/aba
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_bankfiletest';
const PORT = 4285;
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
  console.log('LGERP bank file self-test, building a throwaway test database…');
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
    const today = new Date().toISOString().slice(0, 10);
    const d8 = today.replace(/-/g, '');
    const [Y, M, D] = today.split('-');
    const glBal = async (code) => Number(await val(`SELECT COALESCE(sum(e.debit - e.credit),0) FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id JOIN property.gl_journal j ON j.id=e.journal_id AND j.status<>'draft' WHERE a.code=$1`, [code]));
    await tdb.query(`INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order) VALUES ('5610','Bank Fees','expense','debit',false,91), ('4610','Interest on Bank Balances','income','credit',false,92) ON CONFLICT (code) DO NOTHING`);
    const recId = (await api('POST', '/api/finance/bank-rec', { accountCode: '1100', statementDate: today, statementBalance: 0 }, gloria)).body.id;

    section('1. Statement files in each format (WP07.05)');
    const ofx = `OFXHEADER:100\nDATA:OFXSGML\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM><BANKID>062000<ACCTID>10203040<ACCTTYPE>CHECKING</BANKACCTFROM><BANKTRANLIST>
<STMTTRN><TRNTYPE>FEE<DTPOSTED>${d8}<TRNAMT>-15.00<FITID>OFX-1<NAME>MONTHLY ACCOUNT FEE</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>${d8}<TRNAMT>1250.50<FITID>OFX-2<NAME>DEPOSIT<MEMO>COUNTER TAKINGS</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>${d8}<TRNAMT>-88.00<FITID>OFX-3<NAME>MERCHANT FEE<MEMO>CARD SERVICES</STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
    r = await api('POST', `/api/finance/bank-rec/${recId}/statement-preview`, { content: ofx, fileName: 'statement.ofx' }, gloria);
    ok('An OFX file is read: format, account and every transaction', r.status === 200 && r.body.format === 'OFX' && r.body.account === '10203040' && r.body.lines.length === 3 && near(r.body.total, 1147.5), msgOf(r) || JSON.stringify(r.body).slice(0, 200));
    ok('…with money out negative and the bank\'s transaction id kept', r.body.lines[0].amount === -15 && r.body.lines[0].externalId === 'OFX-1');
    ok('Loading a statement needs finance.edit', (await api('POST', `/api/finance/bank-rec/${recId}/statement-upload`, { content: ofx })).status === 401);
    r = await api('POST', `/api/finance/bank-rec/${recId}/statement-upload`, { content: ofx, fileName: 'statement.ofx' }, gloria);
    ok('The OFX file is loaded into the reconciliation', r.status < 300 && r.body.loaded === 3 && r.body.duplicates === 0, msgOf(r));
    r = await api('POST', `/api/finance/bank-rec/${recId}/statement-upload`, { content: ofx, fileName: 'statement.ofx' }, gloria);
    ok('The same file twice is refused', r.status === 400 && /already|loaded on/i.test(msgOf(r)), msgOf(r));
    const overlap = ofx.replace('<FITID>OFX-3<NAME>MERCHANT FEE<MEMO>CARD SERVICES</STMTTRN>', '<FITID>OFX-3<NAME>MERCHANT FEE<MEMO>CARD SERVICES</STMTTRN>\n<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>' + d8 + '<TRNAMT>3.21<FITID>OFX-4<NAME>INTEREST PAID</STMTTRN>');
    r = await api('POST', `/api/finance/bank-rec/${recId}/statement-preview`, { content: overlap }, gloria);
    ok('The preview of an overlapping file marks the lines already loaded', r.body.lines.filter((l) => l.duplicate).length === 3);
    r = await api('POST', `/api/finance/bank-rec/${recId}/statement-upload`, { content: overlap, fileName: 'statement2.ofx' }, gloria);
    ok('…and only the new line is loaded', r.status < 300 && r.body.loaded === 1 && r.body.duplicates === 3, msgOf(r));
    const qif = `!Type:Bank\nD${D}/${M}/${Y}\nT-42.50\nPATO ENERGY\nNCHQ 001234\n^\nD${D}/${M}/${Y}\nT1,000.00\nPGRANT PAYMENT\n^\nDnot a date\nT5\n^\n`;
    r = await api('POST', `/api/finance/bank-rec/${recId}/statement-preview`, { content: qif, fileName: 'export.qif' }, gloria);
    ok('A QIF file is read, with the cheque number, and an unreadable entry is reported not fatal', r.body.format === 'QIF' && r.body.lines.length === 2 && near(r.body.lines[1].amount, 1000) && r.body.lines[0].reference === 'CHQ 001234' && r.body.errors.length === 1, JSON.stringify(r.body).slice(0, 220));
    const camt = `<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt><Acct><Id><Othr><Id>99887766</Id></Othr></Id></Acct>
<Ntry><Amt Ccy="AUD">250.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><BookgDt><Dt>${today}</Dt></BookgDt><AcctSvcrRef>C-1</AcctSvcrRef><NtryDtls><TxDtls><Refs><EndToEndId>INV-9</EndToEndId></Refs><RmtInf><Ustrd>HALL HIRE PAYMENT</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>
<Ntry><Amt Ccy="AUD">19.95</Amt><CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>${today}</Dt></BookgDt><AcctSvcrRef>C-2</AcctSvcrRef><AddtlNtryInf>ACCOUNT KEEPING FEE</AddtlNtryInf></Ntry></Stmt></BkToCstmrStmt></Document>`;
    r = await api('POST', `/api/finance/bank-rec/${recId}/statement-preview`, { content: camt }, gloria);
    ok('A CAMT.053 file is read, credits and debits signed', r.body.format === 'CAMT.053' && r.body.account === '99887766' && r.body.lines.length === 2 && near(r.body.lines[0].amount, 250) && near(r.body.lines[1].amount, -19.95) && r.body.lines[0].reference === 'INV-9', JSON.stringify(r.body).slice(0, 220));
    const bai = `01,BANK,COUNCIL,${d8.slice(2)},0600,1,,,2/\n02,COUNCIL,062000,1,${d8.slice(2)},0600,AUD,2/\n03,10203040,AUD,010,500000,,/\n16,175,50000,0,B-1,REF1,BPAY RECEIPTS/\n88,BATCH 12/\n16,475,1200,0,B-2,,BANK CHARGES/\n49,51200,4/\n98,51200,1,6/\n99,51200,1,8/`;
    r = await api('POST', `/api/finance/bank-rec/${recId}/statement-preview`, { content: bai, fileName: 'day.bai2' }, gloria);
    ok('A BAI2 file is read, with type codes giving the sign and continuations joined', r.body.format === 'BAI2' && r.body.lines.length === 2 && near(r.body.lines[0].amount, 500) && near(r.body.lines[1].amount, -12) && /BATCH 12/.test(r.body.lines[0].description) && r.body.lines[0].date === today, JSON.stringify(r.body).slice(0, 260));
    const csv = `Date,Description,Debit,Credit,Balance\n${D}/${M}/${Y},"SMITH, J RATES",,"1,200.00",5000\n${D}/${M}/${Y},BANK FEE,2.50,,4997.50\n`;
    r = await api('POST', `/api/finance/bank-rec/${recId}/statement-preview`, { content: csv, fileName: 'export.csv' }, gloria);
    ok('A bank CSV with debit and credit columns is read, quoted commas and all', r.body.format === 'CSV' && r.body.lines.length === 2 && near(r.body.lines[0].amount, 1200) && near(r.body.lines[1].amount, -2.5) && r.body.lines[0].description === 'SMITH, J RATES', JSON.stringify(r.body).slice(0, 220));
    r = await api('POST', `/api/finance/bank-rec/${recId}/statement-preview`, { content: `${D}/${M}/${Y},-7.70,SMS ALERT FEE,4990\n` }, gloria);
    ok('A headerless CSV in the common date, amount, description layout is read', r.body.lines.length === 1 && near(r.body.lines[0].amount, -7.7), JSON.stringify(r.body).slice(0, 200));
    r = await api('GET', `/api/finance/bank-rec/${recId}/statement-files`, null, gloria);
    ok('The files loaded are listed with their format and counts', (r.body || []).length === 2 && r.body[1].duplicates === 3);

    section('2. Bank rules raise and match recurring items (WP07.12)');
    ok('A rule needs the text to look for', (await api('PUT', '/api/finance/bank-rules', { name: 'Fees', accountCode: '5610' }, gloria)).status === 400);
    r = await api('PUT', '/api/finance/bank-rules', { name: 'Monthly account fee', matchText: 'account fee', direction: 'out', accountCode: '5610', amountMax: 50 }, gloria);
    ok('A rule for the monthly account fee is saved', r.status < 300 && !!r.body.id, msgOf(r));
    r = await api('PUT', '/api/finance/bank-rules', { name: 'Merchant fees', matchText: 'merchant fee', direction: 'out', accountCode: '5610', gstInclusive: true, bankAccountCode: '1100' }, gloria);
    ok('A rule for merchant fees, which include GST', r.status < 300, msgOf(r));
    await api('PUT', '/api/finance/bank-rules', { name: 'Interest earned', matchText: 'interest paid', direction: 'in', accountCode: '4610' }, gloria);
    ok('The rules are listed', ((await api('GET', '/api/finance/bank-rules', null, gloria)).body || []).length === 3);
    const b0 = await glBal('1100'), f0 = await glBal('5610'), g0 = await glBal('1300'), i0 = await glBal('4610');
    r = await api('POST', `/api/finance/bank-rec/${recId}/apply-rules`, null, gloria);
    ok('Applying the rules raises an entry for the fee, the merchant fee and the interest', r.status === 200 && r.body.applied === 3 && r.body.failed === 0, JSON.stringify(r.body).slice(0, 300));
    ok('…the bank goes down by the fees and up by the interest', near((await glBal('1100')) - b0, -15 - 88 + 3.21));
    ok('…the fees account takes the account fee and the merchant fee without its GST', near((await glBal('5610')) - f0, 15 + 80));
    ok('…GST paid takes the GST on the merchant fee', near((await glBal('1300')) - g0, 8));
    ok('…interest income is credited', near((await glBal('4610')) - i0, -3.21));
    const lines = (await api('GET', `/api/finance/bank-rec/${recId}`, null, gloria)).body.lines;
    ok('…and those statement lines are now matched; the deposit is not', lines.filter((l) => l.isMatched).length === 3 && !lines.find((l) => /DEPOSIT/.test(l.description)).isMatched);
    r = await api('POST', `/api/finance/bank-rec/${recId}/apply-rules`, null, gloria);
    ok('Applying the rules again does nothing to lines already matched', r.body.applied === 0);
    const rec2 = (await api('POST', '/api/finance/bank-rec', { accountCode: '1100', statementDate: today, statementBalance: 0 }, gloria)).body.id;
    r = await api('POST', `/api/finance/bank-rec/${rec2}/statement-upload`, { content: `Date,Description,Amount\n${D}/${M}/${Y},MONTHLY ACCOUNT FEE,-75.00\n${D}/${M}/${Y},MONTHLY ACCOUNT FEE,-10.00\n`, fileName: 'csv.csv', applyRules: true }, gloria);
    ok('Rules can run straight after a file is loaded, and a rule\'s amount limit is respected', r.status < 300 && r.body.rules.applied === 1 && near(r.body.rules.lines[0].amount, -10), JSON.stringify(r.body).slice(0, 300));

    section('3. Debtor direct debit plans (WP07.14)');
    const debtorId = (await api('POST', '/api/ar/debtors', { name: 'Direct Debit Hirer', email: 'dd@hirer.example', categoryCode: 'HIRE', termsDays: 14 }, gloria)).body.id;
    await api('POST', '/api/ar/invoices', { debtorId, invoiceDate: today, description: 'Season hire', lines: [{ description: 'Oval season', quantity: 1, unitPrice: 1000, taxable: false }] }, gloria);
    r = await api('GET', `/api/ar/direct-debit/debtors/${debtorId}/calculate?frequency=fortnightly&instalments=3&firstDueOn=${today}`, null, gloria);
    ok('The instalment is calculated: $1,000 over three fortnights', r.status === 200 && near(r.body.instalmentAmount, 333.34) && near(r.body.lastAmount, 333.32) && r.body.schedule.length === 3, JSON.stringify(r.body).slice(0, 200));
    ok('…the schedule adds up exactly', near(r.body.schedule.reduce((t, s) => t + s.amount, 0), 1000));
    const third = r.body.schedule[2].dueOn;
    r = await api('GET', `/api/ar/direct-debit/debtors/${debtorId}/calculate?frequency=monthly&payOffBy=${third}&firstDueOn=${today}`, null, gloria);
    ok('A pay-off date gives the number of instalments', r.status === 200 && r.body.instalments >= 1 && r.body.payOffOn <= third, JSON.stringify(r.body).slice(0, 200));
    ok('A frequency other than weekly, fortnightly or monthly is refused', (await api('GET', `/api/ar/direct-debit/debtors/${debtorId}/calculate?frequency=yearly&instalments=2&firstDueOn=${today}`, null, gloria)).status === 400);
    ok('A direct debit plan needs the signed authority', (await api('POST', `/api/ar/direct-debit/debtors/${debtorId}/plan`, { frequency: 'weekly', instalments: 4, firstDueOn: today, paymentMethod: 'direct_debit', accountName: 'Hirer', bsb: '062-000', accountNumber: '12345678' }, gloria)).status === 400);
    r = await api('POST', `/api/ar/direct-debit/debtors/${debtorId}/plan`, { frequency: 'weekly', instalments: 4, firstDueOn: today, paymentMethod: 'direct_debit', accountName: 'Direct Debit Hirer', bsb: '062-000', accountNumber: '12345678', authorityRef: 'DDR-2026-14' }, gloria);
    ok('A weekly direct debit plan of four instalments is made', r.status < 300 && r.body.status === 'proposed' && near(r.body.totalAtStart, 1000) && r.body.accountMasked === '*****678', msgOf(r) || JSON.stringify(r.body).slice(0, 200));
    const arrId = r.body.id;
    ok('…at the calculated $250 a week', near(await val(`SELECT instalment_amount FROM property.ar_arrangement WHERE id=$1`, [arrId]), 250) && (await val(`SELECT calculated FROM property.ar_arrangement WHERE id=$1`, [arrId])) === true);
    r = await api('GET', '/api/ar/direct-debit/plans', null, gloria);
    ok('Plans show the account masked, never in full', (r.body || []).some((p) => p.accountMasked === '*****678') && !JSON.stringify(r.body).includes('12345678'));
    r = await api('POST', '/api/ar/direct-debit/runs', { asAt: today, preview: true }, gloria);
    ok('A plan still waiting for approval is not debited', r.status === 200 && r.body.count === 0, JSON.stringify(r.body).slice(0, 200));
    r = await api('POST', `/api/collections/arrangements/${arrId}/decide`, { decision: 'approve', note: 'Signed DDR on file' }, gloria);
    ok('The plan is approved', r.status < 300, msgOf(r));
    r = await api('POST', '/api/ar/direct-debit/runs', { asAt: today, preview: true }, gloria);
    ok('The preview shows the first instalment due', r.body.count === 1 && near(r.body.total, 250) && !JSON.stringify(r.body).includes('12345678'), JSON.stringify(r.body).slice(0, 200));
    ok('A run needs finance.edit', (await api('POST', '/api/ar/direct-debit/runs', { asAt: today })).status === 401);
    r = await api('POST', '/api/ar/direct-debit/runs', { asAt: today }, gloria);
    ok('The run debits and receipts the instalment', r.status === 200 && r.body.processed === 1 && near(r.body.total, 250) && r.body.failed.length === 0, msgOf(r) || JSON.stringify(r.body).slice(0, 200));
    const runId = r.body.id;
    ok('…the debtor now owes $750', near(await val(`SELECT sum(balance) FROM property.ar_invoice WHERE debtor_id=$1`, [debtorId]), 750));
    ok('…the receipt is by direct debit', Number(await val(`SELECT count(*) FROM property.ar_transaction WHERE debtor_id=$1 AND txn_type='receipt' AND method='direct_debit'`, [debtorId])) === 1);
    ok('…and the plan moves on to the next instalment', (await val(`SELECT next_due_on::text FROM property.ar_arrangement WHERE id=$1`, [arrId])) > today && near(await val(`SELECT paid_since_start FROM property.ar_arrangement WHERE id=$1`, [arrId]), 250));
    r = await api('POST', '/api/ar/direct-debit/runs', { asAt: today }, gloria);
    ok('Running again the same day finds nothing due', r.status === 400);
    const res = await fetch(`${BASE}/api/ar/direct-debit/runs/${runId}/aba`, { headers: { ...H, Authorization: 'Bearer ' + gloria } });
    const aba = await res.text();
    const recs = aba.split('\r\n').filter(Boolean);
    ok('The ABA file has a header, one debit and a total, every record 120 characters', res.status === 200 && recs.length === 3 && recs.every((x) => x.length === 120), recs.map((x) => x.length).join(','));
    ok('…the detail is a debit (code 13) of $250 from the debtor\'s account', recs[1].startsWith('1062-000 12345678') && recs[1].slice(18, 20) === '13' && recs[1].slice(20, 30) === '0000025000', recs[1].slice(0, 40));
    ok('…and the total record carries the debit total', recs[2].slice(40, 50) === '0000025000');
    ok('The runs are listed', ((await api('GET', '/api/ar/direct-debit/runs', null, gloria)).body || []).some((x) => x.id === runId && near(x.totalAmount, 250)));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  BANK FILE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
