#!/usr/bin/env node
/* =============================================================================
 * Build 58: Changes for Claude version 18.
 *
 *   Backups    the BACKUP_DIR warning is cleared by the deploy (release.sh mounts the
 *              server's backup folder into the API container), and Administration has
 *              a Restore screen: a check that a backup opens, a safety backup first,
 *              one transaction, asked twice, recorded with who and why
 *   Languages  French, Japanese, German and Portuguese; translation packs travel
 *              with the build, so no server has to translate everything itself;
 *              export and import a language's translations; every offered language
 *              translated in one press
 *   Receipting receipt types each council configures (loaded from a CSV file);
 *              over the counter receipts with several lines and several tenders,
 *              printed (slip or A4) and emailed; counted once in the cashier's
 *              session; the close-off report, the banking reconciliation, and a
 *              receipt enquiry across every ledger
 *   Structures Structures and Org Structure are one screen; each structure has its
 *              own, unique level names, used wherever the structure is (Cost Centres)
 *
 * A throwaway database and the API started on it.
 * ============================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_DB = 'lgerp_mlr58';
const PORT = 5589;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr58-keyring-${process.pid}.json`);
const BACKUPS = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-mlr58-backups-'));
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const urlFor = (db) => { const u = new URL(src); u.pathname = '/' + db; return u.toString(); };
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓  ${n}`); } else { fail++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };
const section = (t) => console.log('\n' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body, tok) {
  const headers = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
  if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body == null ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const msg = (r) => String(r?.body?.message || r?.text || '').slice(0, 300);

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  if (!process.env.MLR58_KEEP) { try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {} }
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  try { fs.rmSync(BACKUPS, { recursive: true, force: true }); } catch {}
}

/* ---- 1. The source -------------------------------------------------------------- */
section('1. The source');
{
  const mig = read('db/migrations/0517_receipt_types_restore_languages_structure_levels_58.sql').replace(/--[^\n]*/g, '');
  ok('The migration drops, truncates and deletes nothing', !/\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i.test(mig));
  ok('…and adds French, Japanese, German and Portuguese', ['fr', 'ja', 'de', 'pt'].every((c) => new RegExp(`\\('${c}', '`).test(mig)));
  const rel = read('deploy/release.sh');
  ok('Backups: release.sh gives the API container the server\'s backup folder and BACKUP_DIR', /ensure_backup_mount\(\)/.test(rel) && /BACKUP_DIR: \/backups/.test(rel) && /docker-compose\.override\.yml/.test(rel) && /ensure_backup_mount\n\s+say "Recreating the API/.test(rel));
  ok('…never changes an override file the council already has', /already exists, so it was not changed/.test(rel));
  ok('…can be run on its own, and reports itself as build 58 or later', /--backup-folder/.test(rel) && /"release_script": (5[8-9]|[6-9][0-9])/.test(rel));
  const dep = read('deploy/Deploy-LGERP.ps1');
  ok('…and the deploy puts the new release.sh on the server without waiting for a password', /(release_script -lt (5[8-9]|[6-9][0-9])|\$scriptVer -lt (5[8-9]|[6-9][0-9]))/.test(dep) && /sudo -n install/.test(dep));
  const bk = read('apps/api/src/ops/backup-now.service.ts');
  ok('Restore: a safety backup first, and put back automatically if the restore stops part way', /before-restore\.dump/.test(bk) && /'--exit-on-error'/.test(bk) && /restoreArgs\(safety\)/.test(bk) && !/'--single-transaction'/.test(bk));
  ok('…asked twice, and RESTORE PRODUCTION on production', /RESTORE PRODUCTION/.test(bk) && /Say why the database is being restored/.test(bk));
  ok('…only from this server\'s own backup folder', /That backup is not in this server\\?'s backup folder/.test(bk));
  const app = read('apps/web/src/App.tsx');
  ok('…and Restore is in the Administration menu', /key: 'restore', label: 'Restore'/.test(app) && /<BackupRestore/.test(app));
  for (const f of ['fr', 'jp', 'de', 'pt']) ok(`Languages: the flag ${f} is carried`, fs.existsSync(path.join(ROOT, 'apps/web/public/flags', `${f}.svg`)));
  const lang = read('apps/web/src/LanguagesAdmin.tsx');
  ok('…and the Languages screen exports and imports translations, and translates every offered language at once', /Export translations/.test(lang) && /Import translations/.test(lang) && /Translate every offered language now/.test(lang));
  ok('…with the packs inside the API, where the container carries them', ['fr', 'ja', 'de', 'pt'].every((c) => fs.existsSync(path.join(ROOT, 'apps/api/i18n/packs', `${c}.json`))) && /COPY --from=build \/app\/i18n \.\/i18n/.test(read('apps/api/Dockerfile')));
  const ar = read('apps/web/src/ArWorkspace.tsx');
  ok('Receipting: receipt types, the enquiry and the reconciliation are Accounts Receivable tabs', /key: 'receipttypes'/.test(ar) && /key: 'receiptenquiry'/.test(ar) && /key: 'reconcile'/.test(ar));
  ok('…and Receipting takes over the counter receipts as well as debtor receipts', /Over the counter \(receipting codes\)/.test(ar) && /Against a debtor's invoices/.test(ar));
  const cr = read('apps/web/src/CounterReceipting.tsx');
  ok('…printed on a slip printer or A4, and emailed, either or both', /size: 80mm auto/.test(cr) && /size: A4/.test(cr) && /Email the receipt/.test(cr) && /Print the receipt/.test(cr));
  const org = read('apps/web/src/OrganisationWorkspace.tsx');
  ok('Structures: one Org Structure screen with tabs, and no separate Structures menu item', /function OrgStructureScreen/.test(org) && /label: 'Who is in them'/.test(org) && !/\{ key: 'structures', label: 'Structures' \}/.test(org));
  ok('…the toolbar buttons are one size, in one row', /lg-org-toolbar/.test(org) && !/structure-mini-btn" onClick=\{\(\) => setEditStructure/.test(org));
  const est = read('apps/web/src/EstablishmentWorkspace.tsx');
  ok('…and each structure has its own level names', /function StructureLevelsDrawer/.test(est) && /orgSaveLevels\(names\.map\(\(l\) => \(\{ kind: l\.kind, name: l\.name \}\)\), structureId\)/.test(read('apps/web/src/OrgStructurePanels.tsx')));
  const msgt = read('db/messagingtest.js');
  ok('The receipt email is declared as resident-facing, and catalogued', /'cashier\/counter-receipts\.service\.ts': 'resident'/.test(msgt) && /receipting\.receipt_sent/.test(read('apps/api/src/cashier/counter-receipts.service.ts')));
}

/* ---- 2. On the API -------------------------------------------------------------- */
(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
    execSync('node run.js migrate', { cwd: __dirname, env: { ...process.env, DATABASE_URL: urlFor(TEST_DB) }, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env: { ...process.env, DATABASE_URL: urlFor(TEST_DB) }, stdio: 'ignore' });
  } catch (e) { console.error('Could not prepare the test database:', e.message); await cleanup(admin); process.exit(2); }
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...process.env, DATABASE_URL: urlFor(TEST_DB), PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: JSON.stringify([{ code: 'DEMO', connectionString: urlFor(TEST_DB) }]),
        MAINTENANCE: 'false', JOB_WORKER: 'false', LGERP_SECRET_KEY_FILE: KEYRING, PUBLIC_API_URL: BASE, LGERP_ENVIRONMENT: 'test', BACKUP_DIR: BACKUPS },
      stdio: process.env.MLR58_LOG ? ['ignore', fs.openSync(process.env.MLR58_LOG, 'w'), fs.openSync(process.env.MLR58_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  const tdb = quietPool({ connectionString: urlFor(TEST_DB) });
  const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
  try {
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('Staff sign in', !!gloria);

    section('3. Receipt types');
    let r = await api('GET', '/api/receipting/types?all=true', null, gloria);
    ok('The sample receipt types are loaded, each council\'s own', r.status === 200 && r.body.length >= 290 && r.body.some((t) => t.code === '601' && t.description === 'Domestic Waste Bin 55L' && Number(t.defaultAmount) === 22.62), `${r.status} ${r.body?.length}`);
    ok('…those described as not to be used are not in use', r.body.filter((t) => /DO NOT USE/i.test(t.description)).every((t) => !t.isActive));
    ok('…and an account that is not in the chart of accounts is flagged', r.body.some((t) => t.glAccount && t.accountKnown === false));
    ok('The counter only offers types in use', ((await api('GET', '/api/receipting/types', null, gloria)).body || []).every((t) => t.isActive));
    ok('Destinations and GST codes are listed', ((await api('GET', '/api/receipting/destinations', null, gloria)).body || []).some((d) => d.code === 'RT' && d.behaviour === 'rates') && ((await api('GET', '/api/receipting/gst-codes', null, gloria)).body || []).some((g) => g.code === '21' && Number(g.rate) === 10));
    r = await api('PUT', '/api/receipting/destinations', { code: 'BK', name: 'Bookings', behaviour: 'ledger', referenceLabel: 'Booking number' }, gloria);
    ok('A council adds its own destination', r.status < 300 && r.body.some((d) => d.code === 'BK'), msg(r));
    r = await api('PUT', '/api/receipting/gst-codes', { code: '27', name: 'Input taxed', rate: 0 }, gloria);
    ok('…and its own GST code', r.status < 300 && r.body.some((g) => g.code === '27'), msg(r));
    r = await api('POST', '/api/receipting/types', { code: 'T58', description: 'Hall key bond (build 58)', destinationCode: 'GL', glAccount: '4400', defaultAmount: 50, gstCode: '21' }, gloria);
    const t58 = r.body?.id;
    ok('A council adds a receipt type', r.status < 300 && !!t58, msg(r));
    ok('…each code once', (await api('POST', '/api/receipting/types', { code: 'T58', description: 'Again' }, gloria)).status === 400);
    r = await api('POST', '/api/receipting/types/import', { csv: 'ReceiptType,ReceiptTypeDescription,DestinationModule,GL Number,DefaultAmount,GSTCode\n9001,"Bin, extra lid",GL,4400,12.5,21\n9002,DO NOT USE,GL,NULL,NULL,25\n601,Domestic Waste Bin 55L,GL,241.1168,23.10,25\n' }, gloria);
    ok('A list loads from a CSV file: new codes added, a known code updated, nothing removed', r.status < 300 && r.body?.added === 2 && r.body?.updated === 1 && r.body?.markedNotInUse === 1, JSON.stringify(r.body));
    ok('…a quoted description with a comma is read whole', await val(`SELECT description FROM property.receipt_type WHERE code='9001'`) === 'Bin, extra lid');
    r = await api('PUT', '/api/receipting/settings', { defaultFormat: 'slip', printByDefault: true, emailByDefault: false, bankAccountCode: '1100', gstAccountCode: '2200', suspenseAccountCode: '4400', receiptFooter: 'Thank you for paying at the counter.' }, gloria);
    ok('Receipt settings are saved', r.status < 300 && r.body?.receiptFooter === 'Thank you for paying at the counter.', msg(r));
    ok('…and refuse an account that is not in the chart', (await api('PUT', '/api/receipting/settings', { bankAccountCode: '99999', gstAccountCode: '2200', suspenseAccountCode: '4400' }, gloria)).status === 400);

    section('4. A counter receipt: several lines, several tenders');
    /* Build 59: who pays is a customer record, always (Changes v19). */
    const sam58 = (await api('POST', '/api/customers', { kind: 'person', first_name: 'Sam', last_name: 'Citizen', email: 'sam58@example.com', consentGiven: true }, gloria)).body?.id;
    const pat58 = (await api('POST', '/api/customers', { kind: 'person', first_name: 'Pat', last_name: 'Ratepayer', email: 'pat58@example.com', consentGiven: true }, gloria)).body?.id;
    ok('The payers are customer records', !!sam58 && !!pat58);
    const bin = (await api('GET', '/api/receipting/types', null, gloria)).body.find((t) => t.code === '602');
    r = await api('POST', '/api/receipting/receipts', { customerId: sam58, payerName: 'Sam Citizen', payerEmail: 'sam58@example.com', email: true,
      lines: [{ receiptTypeId: bin.id, quantity: 2, amount: 189.48 }, { receiptTypeId: t58, amount: 50, reference: 'Hall key 7' }],
      tenders: [{ tender: 'cash', amount: 100 }, { tender: 'eftpos', amount: 140, cardLast4: '4417' }] }, gloria);
    const cr1 = r.body;
    ok('A receipt for two receipt types, paid part cash and part EFTPOS, is taken', r.status < 300 && /^CR\d{6}$/.test(cr1?.receiptNumber || '') && Number(cr1.total) === 239.48, `${r.status} ${msg(r)}`);
    ok('…change is given from the cash', Number(cr1?.change) === 0.52);
    ok('…GST is split out of the GST inclusive line (the hall key bond at 10%), and the bins (GST free) carry none', Number(cr1?.gstTotal) === 4.55, String(cr1?.gstTotal));
    ok('…a type whose account is not in the chart posts to suspense, and says so', cr1?.lines?.find((l) => l.receiptTypeCode === '602')?.postedAccount?.startsWith('4400 (suspense: 241.1168)'), JSON.stringify(cr1?.lines?.[0]));
    const bal = (await tdb.query(`SELECT sum(e.debit) AS d, sum(e.credit) AS c FROM property.gl_entry e JOIN property.counter_receipt r ON r.gl_journal_id=e.journal_id WHERE r.id=$1`, [cr1?.id])).rows[0];
    ok('…the journal balances: the bank debited with the whole receipt', Number(bal?.d) === 239.48 && Number(bal?.c) === 239.48, JSON.stringify(bal));
    ok('…the test environment does not email anybody, and the receipt says so instead of pretending', cr1?.emailed && cr1.emailed.sent === false && !!cr1.emailed.reason, JSON.stringify(cr1?.emailed));
    ok('Cheque, EFTPOS and card cannot come to more than the receipt (change is only from cash)',
      (await api('POST', '/api/receipting/receipts', { customerId: sam58, lines: [{ receiptTypeId: t58, amount: 50 }], tenders: [{ tender: 'eftpos', amount: 60 }] }, gloria)).status === 400);
    ok('…a receipt must be paid in full', (await api('POST', '/api/receipting/receipts', { customerId: sam58, lines: [{ receiptTypeId: t58, amount: 50 }], tenders: [{ tender: 'cash', amount: 20 }] }, gloria)).status === 400);
    ok('…a cheque needs its number', (await api('POST', '/api/receipting/receipts', { customerId: sam58, lines: [{ receiptTypeId: t58, amount: 50 }], tenders: [{ tender: 'cheque', amount: 50 }] }, gloria)).status === 400);
    const notInUse = await val(`SELECT id FROM property.receipt_type WHERE NOT is_active LIMIT 1`);
    ok('…and a type not in use cannot be receipted', (await api('POST', '/api/receipting/receipts', { customerId: sam58, lines: [{ receiptTypeId: notInUse, amount: 5 }], tenders: [{ tender: 'cash', amount: 5 }] }, gloria)).status === 400);

    const assess = await val(`SELECT assessment_number FROM property.rate_assessment ORDER BY assessment_number LIMIT 1`);
    const debtor = await val(`SELECT debtor_number FROM property.ar_debtor WHERE is_active ORDER BY debtor_number LIMIT 1`);
    const rates = (await api('GET', '/api/receipting/types', null, gloria)).body.find((t) => t.code === '1');
    const dr = (await api('GET', '/api/receipting/types', null, gloria)).body.find((t) => t.code === '500');
    r = await api('POST', '/api/receipting/receipts', { customerId: pat58, payerName: 'Pat Ratepayer',
      lines: [{ receiptTypeId: rates.id, amount: 300, assessmentNumber: assess }, { receiptTypeId: dr.id, amount: 80, debtorNumber: debtor }, { receiptTypeId: t58, amount: 50 }],
      tenders: [{ tender: 'cheque', amount: 430, chequeNumber: '000958', drawer: 'P Ratepayer', bankBsb: '062-000' }] }, gloria);
    const cr2 = r.body;
    ok('One receipt pays rates, a debtor and a fee, by cheque', r.status < 300 && Number(cr2?.total) === 430 && !(cr2?.problems || []).length, `${r.status} ${msg(r)} ${JSON.stringify(cr2?.problems)}`);
    ok('…the rates and debtor lines became receipts in their own ledgers, tied to the counter receipt', cr2?.lines?.filter((l) => l.linkedReceiptNumber).length === 2
      && Number(await val(`SELECT count(*) FROM property.rate_receipt WHERE counter_receipt_id=$1`, [cr2?.id])) === 1 && Number(await val(`SELECT count(*) FROM property.ar_transaction WHERE counter_receipt_id=$1`, [cr2?.id])) === 1);
    ok('…and only the fee is in the counter receipt\'s own journal (the ledgers post theirs)', Number(await val(`SELECT sum(e.debit) FROM property.gl_entry e JOIN property.counter_receipt r ON r.gl_journal_id=e.journal_id WHERE r.id=$1`, [cr2?.id])) === 50);
    ok('A rates line needs an assessment that exists', (await api('POST', '/api/receipting/receipts', { customerId: sam58, lines: [{ receiptTypeId: rates.id, amount: 10, assessmentNumber: 'NO-SUCH' }], tenders: [{ tender: 'cash', amount: 10 }] }, gloria)).status === 400);

    r = await api('GET', `/api/receipting/receipts/${cr1?.id}`, null, gloria);
    ok('A receipt can be read back for printing: lines, tenders, the council and the footer', r.status === 200 && r.body.lines.length === 2 && r.body.tenders.length === 2 && !!r.body.council?.name && r.body.footer === 'Thank you for paying at the counter.');
    ok('…a print is counted, so a reprint says Copy', (await api('POST', `/api/receipting/receipts/${cr1?.id}/printed`, {}, gloria)).status < 300 && Number(await val(`SELECT print_count FROM property.counter_receipt WHERE id=$1`, [cr1?.id])) === 1);
    r = await api('POST', `/api/receipting/receipts/${cr1?.id}/email`, { to: 'sam58@example.com' }, gloria);
    ok('…and emailing it again says plainly why it was not sent here', r.status < 300 && r.body?.sent === false && !!r.body?.reason, JSON.stringify(r.body));
    ok('…an email address is checked', (await api('POST', `/api/receipting/receipts/${cr1?.id}/email`, { to: 'not-an-address' }, gloria)).status === 400);

    section('5. Counted once in the session, and the reports');
    r = await api('GET', '/api/cashier/session', null, gloria);
    ok('The cashier\'s session counts the counter receipts by tender, less change, and the linked rates and debtor receipts once', r.status === 200 && r.body.open === true
      && Number(r.body.byTender?.cash) === 99.48 && Number(r.body.byTender?.eftpos) === 140 && Number(r.body.byTender?.cheque) === 430, JSON.stringify(r.body?.byTender));
    const sessionId = r.body?.id;
    r = await api('GET', '/api/cashier/end-of-day', null, gloria);
    ok('The end of day report lists counter receipts as their own type, counted once', r.status === 200 && r.body.rows.some((x) => x.type === 'Counter receipts') && Number(r.body.total) === 669.48, `${r.body?.total}`);
    r = await api('POST', '/api/cashier/close', { counted: { cash: 99.48, eftpos: 140, cheque: 425 }, note: 'Cheque 000958 short by $5 at the bank' }, gloria);
    ok('Closing off compares what was counted with what the receipts say', r.status < 300 && Number(r.body?.variance) === -5, msg(r));
    r = await api('GET', `/api/receipting/sessions/${sessionId}/report`, null, gloria);
    ok('The close-off report lists every receipt, the cheques to bank and the count by tender', r.status === 200 && r.body.receipts.length >= 2 && r.body.cheques.some((c) => c.chequeNumber === '000958') && r.body.tenders.some((t) => t.tender === 'cheque' && t.difference === -5), JSON.stringify(r.body?.tenders));
    r = await api('GET', `/api/receipting/reconciliation?date=${new Date().toISOString().slice(0, 10)}`, null, gloria);
    ok('The banking reconciliation: each session, the cheques for the deposit slip, and the receipt types by account', r.status === 200 && r.body.sessions.length >= 1 && r.body.chequeTotal === 430
      && r.body.bankDeposit === 524.48 && r.body.byAccount.some((a) => /suspense/.test(a.account)) && r.body.warnings.some((w) => /suspense/.test(w)), JSON.stringify({ d: r.body?.bankDeposit, w: r.body?.warnings }));

    section('6. Finding a receipt, wherever it was taken');
    r = await api('GET', `/api/receipting/enquiry?q=${cr1?.receiptNumber}`, null, gloria);
    ok('The enquiry finds a counter receipt by its number', r.status === 200 && r.body.some((x) => x.kind === 'counter' && x.number === cr1?.receiptNumber));
    r = await api('GET', `/api/receipting/enquiry?kind=rates&q=${assess}`, null, gloria);
    ok('…and a rates receipt, saying which counter receipt it was part of', r.body.some((x) => x.kind === 'rates' && x.partOf === cr2?.receiptNumber), JSON.stringify(r.body?.slice(0, 2)));
    r = await api('GET', `/api/receipting/enquiry?receiptTypeId=${t58}`, null, gloria);
    ok('…by receipt type', r.body.length >= 2 && r.body.every((x) => x.kind === 'counter'));
    r = await api('GET', '/api/receipting/enquiry?tender=cheque&amount=430', null, gloria);
    ok('…and by tender and amount', r.body.some((x) => x.number === cr2?.receiptNumber));
    r = await api('GET', '/api/receipting/enquiry?q=Sam', null, gloria);
    ok('…and by who paid', r.body.some((x) => x.payer === 'Sam Citizen'));

    section('7. Reversing a receipt taken in error');
    ok('A reversal needs a reason', (await api('POST', `/api/receipting/receipts/${cr1?.id}/reverse`, {}, gloria)).status === 400);
    r = await api('POST', `/api/receipting/receipts/${cr1?.id}/reverse`, { reason: 'Keyed twice' }, gloria);
    ok('…reverses the journal and marks the receipt reversed', r.status < 300 && r.body?.status === 'reversed'
      && Number(await val(`SELECT sum(e.debit) - sum(e.credit) FROM property.gl_entry e JOIN property.counter_receipt r ON r.reversal_journal_id=e.journal_id WHERE r.id=$1`, [cr1?.id])) === 0
      && Number(await val(`SELECT sum(e.credit) FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id JOIN property.counter_receipt r ON r.reversal_journal_id=e.journal_id WHERE r.id=$1 AND a.code='1100'`, [cr1?.id])) === 239.48, msg(r));
    ok('…a receipt that paid a debtor is reversed in Receivables first', (await api('POST', `/api/receipting/receipts/${cr2?.id}/reverse`, { reason: 'Wrong debtor' }, gloria)).status === 400);

    section('8. Structures: one screen, level names for each structure');
    const structs = (await api('GET', '/api/org/structures', null, gloria)).body || [];
    const cc = structs.find((s) => s.code === 'COSTCENTRE'), op = structs.find((s) => s.isOperational);
    r = await api('GET', `/api/org/levels?structureId=${cc?.id}`, null, gloria);
    ok('The cost centre structure has its own level names', r.status === 200 && r.body.find((l) => l.kind === 'branch')?.name === 'Program' && r.body.find((l) => l.kind === 'directorate')?.name === 'Fund', JSON.stringify(r.body).slice(0, 200));
    ok('…while the operational structure keeps its own', ((await api('GET', `/api/org/levels?structureId=${op?.id}`, null, gloria)).body || []).find((l) => l.kind === 'branch')?.name === 'Department');
    ok('…and the structures list says which levels each one uses', Array.isArray(cc?.levelsInUse) && cc.levelsInUse.includes('Program'), JSON.stringify(cc?.levelsInUse));
    r = await api('POST', '/api/org/levels', { structureId: cc?.id, levels: [{ kind: 'section', name: 'Program' }] }, gloria);
    ok('Two levels of one structure cannot have the same name', r.status === 400 && /same name/.test(msg(r)), `${r.status} ${msg(r)}`);
    r = await api('POST', '/api/org/levels', { structureId: cc?.id, levels: [{ kind: 'branch', name: 'Service' }] }, gloria);
    ok('…a structure\'s level is renamed for that structure only', r.status < 300 && r.body.find((l) => l.kind === 'branch')?.name === 'Service'
      && ((await api('GET', '/api/org/levels', null, gloria)).body || []).find((l) => l.kind === 'branch')?.name === 'Department', msg(r));
    ok('…and the same name can be used by two different structures', (await api('POST', '/api/org/levels', { structureId: cc?.id, levels: [{ kind: 'section', name: 'Section' }] }, gloria)).status < 300);
    const units = (await api('GET', '/api/org/units', null, gloria)).body || [];
    ok('Units show the level name of their own structure', units.some((u) => u.structureId === cc?.id && u.levelName === 'Service') && units.some((u) => u.structureId === op?.id && u.levelName === 'Department'));
    await tdb.query(`UPDATE property.gl_cost_centre SET org_unit_id=(SELECT id FROM property.org_unit WHERE code='CC-OPS') WHERE id=(SELECT id FROM property.gl_cost_centre ORDER BY code LIMIT 1)`);
    r = await api('GET', '/api/finance/cost-centres', null, gloria);
    ok('Cost Centres show the unit\'s level in its structure\'s names', r.status === 200 && r.body.some((c) => c.orgUnitLevel === 'Service' && c.orgStructure === 'Cost centre structure'), `${r.status} ${JSON.stringify((r.body || []).filter((c) => c.orgUnitId).slice(0, 2))}`);
    r = await api('POST', '/api/org/structures', { name: 'WHS zones (58)', purpose: 'Wardens by building' }, gloria);
    const newSid = r.body?.id || await val(`SELECT id FROM property.org_structure WHERE name='WHS zones (58)'`);
    ok('A new structure starts with the council\'s level names, ready to rename', ((await api('GET', `/api/org/levels?structureId=${newSid}`, null, gloria)).body || []).length === 8, `${r.status} ${msg(r)}`);

    section('9. Languages');
    r = await api('GET', '/api/i18n/admin/languages', null, gloria);
    const fr = (r.body || []).find((l) => l.code === 'fr');
    ok('French, Japanese, German and Portuguese are offered to switch on, with their flags', ['fr', 'ja', 'de', 'pt'].every((c) => (r.body || []).some((l) => l.code === c && l.flagCode)), JSON.stringify((r.body || []).map((l) => l.code)));
    ok('…each starts with the translations that came with this release', fr && fr.fromPack > 300 && fr.translated >= fr.fromPack, JSON.stringify(fr));
    await api('PUT', '/api/i18n/admin/languages/fr', { isEnabled: true }, gloria);
    r = await api('POST', '/api/i18n/translate', { lang: 'fr', texts: ['Accounts Receivable', 'Receipt Types'] });
    ok('…so a screen is in French without the AI provider being asked', r.status < 300 && r.body?.translations?.['Accounts Receivable'] && r.body.translations['Accounts Receivable'] !== 'Accounts Receivable', JSON.stringify(r.body));
    r = await api('GET', '/api/i18n/admin/languages/fr/pack', null, gloria);
    ok('A language\'s translations export as a file, as pairs', r.status === 200 && r.body.lang === 'fr' && Array.isArray(r.body.entries) && r.body.entries.length === r.body.count && r.body.entries.every((e) => typeof e.source === 'string' && typeof e.translation === 'string'));
    r = await api('POST', '/api/i18n/admin/languages/ja/pack', { lang: 'ja', entries: [{ source: 'Accounts Receivable', translation: '売掛金（輸入）' }, { source: 'Not a phrase of the product at all 58', translation: 'x' }] }, gloria);
    ok('…and import on another server: only the product\'s own wording is taken', r.status < 300 && r.body?.imported === 1, msg(r));
    await tdb.query(`INSERT INTO property.i18n_translation (lang, source_hash, source_text, translated, origin) SELECT 'ja', t.source_hash, 'Accounts Payable', '買掛金（人）', 'manual' FROM (SELECT substr(encode(sha256('Accounts Payable'::bytea), 'hex'), 1, 32) AS source_hash) t ON CONFLICT (lang, source_hash) DO UPDATE SET translated=EXCLUDED.translated, origin='manual'`);
    r = await api('POST', '/api/i18n/admin/languages/ja/pack', { lang: 'ja', entries: [{ source: 'Accounts Payable', translation: '上書き' }] }, gloria);
    ok('…never over a correction a person typed', r.status < 300 && await val(`SELECT translated FROM property.i18n_translation WHERE lang='ja' AND source_text='Accounts Payable'`) === '買掛金（人）');
    ok('…and a file for another language is refused', (await api('POST', '/api/i18n/admin/languages/de/pack', { lang: 'pt', entries: [{ source: 'Accounts Payable', translation: 'x' }] }, gloria)).status === 400);
    r = await api('POST', '/api/i18n/admin/prefill-all', {}, gloria);
    ok('Every offered language can be set translating in one press', r.status < 300 && Array.isArray(r.body?.queued) && r.body.queued.includes('fr'), msg(r));

    section('10. Restore');
    r = await api('GET', '/api/ops/backups', null, gloria);
    ok('With the backup folder set, the BACKUP_DIR warning is gone', r.status === 200 && !r.body.folderWarning && r.body.folder === BACKUPS, JSON.stringify({ f: r.body?.folder, w: r.body?.folderWarning }));
    r = await api('POST', '/api/ops/backups/run', {}, gloria);
    let st = null;
    for (let i = 0; i < 240; i++) { st = (await api('GET', '/api/ops/backups', null, gloria)).body; if (!st?.running) break; await sleep(500); }
    ok('A backup is taken into the folder', st?.last?.ok === true, JSON.stringify(st?.last?.log?.slice(-3)));
    await tdb.query(`INSERT INTO property.receipt_type (code, description) VALUES ('AFTER-BACKUP-58', 'Made after the backup')`);
    r = await api('GET', '/api/ops/backups/restore', null, gloria);
    const file = r.body?.files?.[0];
    ok('Administration, Restore lists the backups on this server, and what to type to confirm', r.status === 200 && !!file && file.environment === 'test' && r.body.confirmPhrase === 'Test', JSON.stringify(r.body).slice(0, 300));
    r = await api('POST', '/api/ops/backups/restore/check', { file: file?.name }, gloria);
    ok('…a backup is checked before anything changes: it opens and holds the tables', r.status < 300 && r.body?.ok === true && r.body.tables > 100, JSON.stringify(r.body).slice(0, 200));
    ok('…only a file in the backup folder', (await api('POST', '/api/ops/backups/restore/check', { file: '../../etc/passwd' }, gloria)).status === 400);
    ok('…a restore needs the environment typed', (await api('POST', '/api/ops/backups/restore', { file: file?.name, confirm: 'yes', reason: 'Testing the restore' }, gloria)).status === 400);
    ok('…and a reason', (await api('POST', '/api/ops/backups/restore', { file: file?.name, confirm: 'Test', reason: '' }, gloria)).status === 400);
    r = await api('POST', '/api/ops/backups/restore', { file: file?.name, confirm: 'Test', reason: 'Undo the change made after the backup' }, gloria);
    ok('…then the restore starts, with a safety backup first', r.status < 300 && /before-restore\.dump$/.test(r.body?.safetyBackup || ''), msg(r));
    /* While pg_restore replaces the tables the API may not answer (or answer an error); wait for a proper answer with nothing running. */
    for (let i = 0; i < 600; i++) { const x = await api('GET', '/api/ops/backups/restore', null, gloria).catch(() => null); st = x?.status === 200 ? x.body : null; if (st && Array.isArray(st.files) && !st.running) break; await sleep(500); }
    ok('The restore succeeds', st?.last?.ok === true, JSON.stringify(st?.last?.log?.slice(-4)));
    ok('…the database is as it was at the backup: what was made afterwards is gone', Number(await val(`SELECT count(*) FROM property.receipt_type WHERE code='AFTER-BACKUP-58'`)) === 0);
    ok('…the safety backup is in the folder, so the restore itself can be undone', fs.readdirSync(BACKUPS).some((f) => /before-restore\.dump$/.test(f)));
    ok('…and the restore is recorded with who did it and why, after the restore', st?.runs?.some((x) => x.status === 'success' && x.reason === 'Undo the change made after the backup' && x.requestedBy), JSON.stringify(st?.runs?.[0]));

    const health = (await api('GET', '/health')).body;
    ok('The build is stamped', /crm-2026-11-(5[8-9]|[6-9][0-9])/.test(JSON.stringify(health)), JSON.stringify(health).slice(0, 120));
  } catch (e) { fail++; console.log(`  ✗  The test stopped: ${e?.stack || e}`); }
  try { await tdb.end(); } catch {}
  console.log(`\nBuild 58: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
