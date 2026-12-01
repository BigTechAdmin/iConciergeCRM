/* =============================================================================
 * financeaccesstest.js: who may change the chart of accounts, who may close a
 * year, which accounts a role may journal to, receivables on its own,
 * temporary access, and journals approved by somebody other than the person
 * who prepared them (migration 0328; WP04.01 to WP04.05, WP04.18).
 *
 * Routes this suite names:
 *   GET   /api/finance/accounts
 *   POST  /api/finance/accounts
 *   DELETE /api/finance/accounts/:id
 *   POST  /api/finance/cost-centres
 *   POST  /api/finance/code-format
 *   GET   /api/finance/periods
 *   PATCH /api/finance/periods/:id/status
 *   POST  /api/finance/close-year
 *   GET   /api/finance/controls
 *   PATCH /api/finance/controls
 *   POST  /api/finance/journals
 *   GET   /api/finance/journals
 *   GET   /api/finance/journals/:id
 *   POST  /api/finance/journals/:id/withdraw
 *   POST  /api/finance/journals/batch
 *   POST  /api/finance/standing
 *   GET   /api/ar/summary
 *   GET   /api/roles
 *   POST  /api/roles
 *   GET   /api/access-grants
 *   GET   /api/users/:id/access-grants
 *   POST  /api/users/:id/access-grants
 *   POST  /api/access-grants/:id/revoke
 *   GET   /api/audit-trail/reports
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_financeaccesstest';
const PORT = 4178;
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
  console.log('LGERP finance access self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' },
      stdio: process.env.FA_API_LOG ? ['ignore', require('fs').openSync(process.env.FA_API_LOG, 'w'), require('fs').openSync(process.env.FA_API_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const val = async (q, p = []) => { const r = await one(q, p); return r ? Object.values(r)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);

    async function mkRole(name, permissions, extra = {}) {
      const r = await api('POST', '/api/roles', { name, permissions, ...extra }, gloria);
      return r.body?.id || null;
    }
    async function mkUser(username, roleId, employeeNumber) {
      await api('POST', '/api/users', { username, password: 'copper-kettle-marigold-4', displayName: username, roleId, mustChangePassword: false }, gloria);
      const uid = await val(`SELECT id::text FROM platform.app_user WHERE username=$1`, [username]);
      if (employeeNumber) await tdb.query(`UPDATE property.employee SET app_user_id=$1 WHERE employee_number=$2`, [uid, employeeNumber]);
      return { uid, tok: (await api('POST', '/api/auth/login', { username, password: 'copper-kettle-marigold-4' })).body?.token || null };
    }

    // ---------------------------------------------------------------------
    section('1. The upgrade keeps what every role had (WP04.01)');
    const fo = await one(`SELECT permissions FROM platform.app_role WHERE code='finance_officer'`);
    ok('The Finance Officer role, which had add & edit, keeps the chart of accounts as finance.coa', fo && fo.permissions.includes('finance.coa'), JSON.stringify(fo?.permissions));
    ok('…and is not given Finance administration by the upgrade', fo && !fo.permissions.includes('finance.admin'));
    const ro = await one(`SELECT permissions FROM platform.app_role WHERE code='read_only'`);
    ok('A read-only role is given nothing new', ro && !ro.permissions.includes('finance.coa'));

    // ---------------------------------------------------------------------
    section('2. The chart of accounts is its own permission (WP04.01)');
    const clerkRole = await mkRole('FA Accounts officer', ['finance.view', 'finance.edit']);
    const coaRole = await mkRole('FA Chart keeper', ['finance.view', 'finance.edit', 'finance.coa', 'approvals.view', 'approvals.edit']);
    const clerk = await mkUser('fa_clerk', clerkRole, 'E0112');      // Mai, AP Officer
    const keeper = await mkUser('fa_keeper', coaRole, 'E0113');      // Sam, Finance Systems
    let r = await api('POST', '/api/finance/accounts', { code: '5991', name: 'FA test expense', accountType: 'expense' }, clerk.tok);
    ok('An accounts officer with add & edit cannot create a GL account', r.status === 403 && /finance\.coa/.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/finance/accounts', { code: '5991', name: 'FA test expense', accountType: 'expense' }, keeper.tok);
    ok('…an officer with the chart of accounts permission can', r.status < 300, msgOf(r));
    const acctId = r.body?.id || await val(`SELECT id::text FROM property.gl_account WHERE code='5991'`);
    ok('An accounts officer cannot add a cost centre', (await api('POST', '/api/finance/cost-centres', { code: 'FA1', name: 'FA test', kind: 'function' }, clerk.tok)).status === 403);
    ok('…or change the account code format', (await api('POST', '/api/finance/code-format', { separator: '-' }, clerk.tok)).status === 403);
    ok('…or delete an account', (await api('DELETE', `/api/finance/accounts/${acctId}`, null, clerk.tok)).status === 403);
    ok('…and can still read the chart', (await api('GET', '/api/finance/accounts', null, clerk.tok)).status === 200);
    ok('The change is in the audit trail', Number(await val(`SELECT count(*)::int FROM audit.audit_log WHERE entity_table='gl_account' AND record_id=$1`, [acctId])) >= 1);

    // ---------------------------------------------------------------------
    section('3. Year-end close and periods are Finance administration (WP04.03)');
    const periods = (await api('GET', '/api/finance/periods', null, gloria)).body || [];
    const today = new Date().toISOString().slice(0, 10);
    const cur = periods.find((p) => String(p.startDate).slice(0, 10) <= today && today <= String(p.endDate).slice(0, 10)) || periods[0];
    ok('There is a period to try', !!cur, `${periods.length} periods`);
    r = await api('PATCH', `/api/finance/periods/${cur.id}/status`, { status: 'closed' }, keeper.tok);
    ok('Closing a period needs Finance administration, even with add & edit and the chart', r.status === 403 && /finance\.admin/.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/finance/close-year', { financialYearId: cur.financialYearId || '00000000-0000-0000-0000-000000000000' }, keeper.tok);
    ok('…and so does the year-end close', r.status === 403 && /finance\.admin/.test(msgOf(r)), msgOf(r));
    // Senior finance decides journals from the Approvals inbox without any
    // access to staff records: approvals.* set apart from people.*.
    const adminRole = await mkRole('FA Senior finance', ['finance.view', 'finance.edit', 'finance.admin', 'approvals.view', 'approvals.edit']);
    const senior = await mkUser('fa_senior', adminRole, 'E0100');    // Angela, Manager Finance
    r = await api('PATCH', `/api/finance/periods/${cur.id}/status`, { status: 'closed' }, senior.tok);
    ok('A senior finance officer with Finance administration can close the period', r.status < 300, msgOf(r));
    await api('PATCH', `/api/finance/periods/${cur.id}/status`, { status: 'open' }, senior.tok);
    ok('The finance controls can be read by any finance officer', (await api('GET', '/api/finance/controls', null, clerk.tok)).status === 200);
    ok('…but changed only with Finance administration', (await api('PATCH', '/api/finance/controls', { journalApproval: 'all' }, keeper.tok)).status === 403);

    // ---------------------------------------------------------------------
    section('4. A role limited to some accounts (WP04.02)');
    const accts = (await api('GET', '/api/finance/accounts', null, gloria)).body || [];
    const has = (code) => accts.some((a) => a.code === code);
    ok('The demo chart has the accounts this section uses', has('5400') && has('1100') && has('4400'));
    const rangedRole = await mkRole('FA Expenses only', ['finance.view', 'finance.edit'], { accountRanges: ['5', '1100'] });
    const listed = ((await api('GET', '/api/roles', null, gloria)).body || []).find((x) => x.id === rangedRole);
    ok('A role carries its account ranges', JSON.stringify(listed?.accountRanges) === JSON.stringify(['1100', '5']), JSON.stringify(listed?.accountRanges));
    ok('A malformed range is refused with a sentence', (await api('POST', '/api/roles', { name: 'FA bad', permissions: [], accountRanges: ['4 1!'] }, gloria)).status === 400);
    const ranged = await mkUser('fa_ranged', rangedRole, null);
    const ctl = (await api('GET', '/api/finance/controls', null, ranged.tok)).body;
    ok('The officer is told their own ranges', JSON.stringify(ctl?.myAccountRanges) === JSON.stringify(['1100', '5']), JSON.stringify(ctl));
    r = await api('POST', '/api/finance/journals', { narration: 'Inside the range', lines: [{ accountCode: '5400', debit: 50 }, { accountCode: '1100', credit: 50 }] }, ranged.tok);
    ok('A journal inside the ranges posts', r.status < 300 && r.body?.status === 'posted', msgOf(r));
    r = await api('POST', '/api/finance/journals', { narration: 'Outside the range', lines: [{ accountCode: '1100', debit: 50 }, { accountCode: '4400', credit: 50 }] }, ranged.tok);
    ok('A journal touching an account outside them is refused, naming the account', r.status === 403 && /4400/.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/finance/journals/batch', { preview: false, rows: [{ reference: 'B1', accountCode: '1100', debit: 20 }, { reference: 'B1', accountCode: '4400', credit: 20 }] }, ranged.tok);
    ok('…and so is a batch line outside them', r.status === 403, msgOf(r));
    r = await api('POST', '/api/finance/standing', { name: 'FA standing', frequency: 'monthly', lines: [{ accountCode: '1100', debit: 10 }, { accountCode: '4400', credit: 10 }] }, ranged.tok);
    ok('…and a standing journal template outside them', r.status === 403, msgOf(r));
    r = await api('POST', '/api/finance/journals', { narration: 'Unlimited', lines: [{ accountCode: '1100', debit: 50 }, { accountCode: '4400', credit: 50 }] }, clerk.tok);
    ok('A role with no ranges is not limited', r.status < 300, msgOf(r));
    await api('POST', '/api/roles', { id: rangedRole, name: 'FA Expenses only', accountRanges: [] }, gloria);
    r = await api('POST', '/api/finance/journals', { narration: 'Ranges cleared', lines: [{ accountCode: '1100', debit: 5 }, { accountCode: '4400', credit: 5 }] }, ranged.tok);
    ok('Clearing the ranges lifts the limit straight away', r.status < 300, msgOf(r));

    // ---------------------------------------------------------------------
    section('5. Receivables on its own (WP04.05)');
    const finOnly = await mkUser('fa_finonly', await mkRole('FA Finance reader', ['finance.view']), null);
    ok('A role with finance read and no receivables setting reads the debtors, as before', (await api('GET', '/api/ar/summary', null, finOnly.tok)).status === 200);
    const noAr = await mkUser('fa_noar', await mkRole('FA Ledger only', ['finance.view', 'finance.edit', 'receivables.none']), null);
    r = await api('GET', '/api/ar/summary', null, noAr.tok);
    ok('A role set to no receivables access cannot, even with finance add & edit', r.status === 403 && /receivables\.view/.test(msgOf(r)), msgOf(r));
    ok('…while it still reads the ledger', (await api('GET', '/api/finance/accounts', null, noAr.tok)).status === 200);
    const arOnly = await mkUser('fa_aronly', await mkRole('FA Debtors officer', ['receivables.view', 'receivables.edit']), null);
    ok('A debtors officer with receivables and no finance permission reads the debtors', (await api('GET', '/api/ar/summary', null, arOnly.tok)).status === 200);
    ok('…but not the ledger', (await api('GET', '/api/finance/accounts', null, arOnly.tok)).status === 403);
    const arRead = await mkUser('fa_arread', await mkRole('FA Debtors enquiry', ['finance.edit', 'finance.view', 'receivables.view']), null);
    r = await api('POST', '/api/ar/invoices', { customerId: '00000000-0000-0000-0000-000000000000', lines: [] }, arRead.tok);
    ok('Receivables read only cannot process, even with finance add & edit', r.status === 403 && /receivables\.edit/.test(msgOf(r)), msgOf(r));

    // ---------------------------------------------------------------------
    section('6. Temporary access (WP04.05)');
    const gloriaId = await val(`SELECT id::text FROM platform.app_user WHERE username='gloria'`);
    const plusOne = new Date(Date.now() + 86400000 * 7).toISOString().slice(0, 10);
    r = await api('POST', `/api/users/${finOnly.uid}/access-grants`, { roleId: adminRole, startsOn: today, endsOn: plusOne }, gloria);
    ok('Lending a role needs a reason', r.status === 400, msgOf(r));
    r = await api('POST', `/api/users/${gloriaId}/access-grants`, { roleId: adminRole, startsOn: today, endsOn: plusOne, reason: 'Covering myself' }, gloria);
    ok('Nobody can lend a role to themselves', r.status === 403, msgOf(r));
    r = await api('POST', `/api/users/${finOnly.uid}/access-grants`, { roleId: adminRole, startsOn: '2020-01-01', endsOn: plusOne, reason: 'Backdated' }, gloria);
    ok('Access cannot be given backwards', r.status === 400, msgOf(r));
    r = await api('POST', `/api/users/${finOnly.uid}/access-grants`, { roleId: adminRole, startsOn: today, endsOn: '2099-01-01', reason: 'Forever' }, gloria);
    ok('Temporary access is at most a year', r.status === 400, msgOf(r));
    ok('Before the grant, the reader cannot close a period', (await api('PATCH', `/api/finance/periods/${cur.id}/status`, { status: 'open' }, finOnly.tok)).status === 403);
    r = await api('POST', `/api/users/${finOnly.uid}/access-grants`, { roleId: adminRole, startsOn: today, endsOn: plusOne, reason: 'Acting Manager Finance while Angela is on leave' }, gloria);
    ok('An administrator lends Senior finance for a week, with a reason', r.status < 300 && r.body?.state === 'active', msgOf(r));
    const grantId = r.body?.id;
    ok('With the same sign-in, the reader now has Finance administration', (await api('PATCH', `/api/finance/periods/${cur.id}/status`, { status: 'open' }, finOnly.tok)).status < 300);
    ok('…and their own role is unchanged', (await val(`SELECT r.code FROM platform.app_user u JOIN platform.app_role r ON r.id=u.role_id WHERE u.id=$1`, [finOnly.uid])) !== null
      && !(await val(`SELECT r.permissions FROM platform.app_user u JOIN platform.app_role r ON r.id=u.role_id WHERE u.id=$1`, [finOnly.uid])).includes('finance.admin'));
    const users = (await api('GET', '/api/users', null, gloria)).body || [];
    ok('The users list shows the lent role and when it ends', (users.find((u) => u.id === finOnly.uid)?.temporaryRoles || []).some((x) => /FA Senior finance until/.test(x)));
    ok('The review list shows it', ((await api('GET', '/api/access-grants', null, gloria)).body || []).some((g) => g.id === grantId && g.reason.includes('Angela')));
    ok('Only a user administrator sees the list', (await api('GET', '/api/access-grants', null, finOnly.tok)).status === 403);
    r = await api('POST', `/api/access-grants/${grantId}/revoke`, { reason: 'Angela back early' }, gloria);
    ok('It can be ended early, with a reason', r.status < 300 && r.body?.state === 'revoked', msgOf(r));
    ok('…and the access goes with it', (await api('PATCH', `/api/finance/periods/${cur.id}/status`, { status: 'open' }, finOnly.tok)).status === 403);
    await tdb.query(`INSERT INTO platform.access_grant (user_id, role_id, starts_on, ends_on, reason, granted_by)
                     VALUES ($1, $2, current_date - 10, current_date - 1, 'Last week only', $3)`, [finOnly.uid, adminRole, gloriaId]);
    ok('A grant that ended yesterday gives nothing today', (await api('PATCH', `/api/finance/periods/${cur.id}/status`, { status: 'open' }, finOnly.tok)).status === 403);
    const hist = (await api('GET', `/api/users/${finOnly.uid}/access-grants`, null, gloria)).body || [];
    ok('The person\'s history keeps every grant, with its state', hist.length >= 2 && hist.some((g) => g.state === 'revoked') && hist.some((g) => g.state === 'ended'), JSON.stringify(hist.map((g) => g.state)));
    ok('Lending and ending are in the audit trail', Number(await val(`SELECT count(*)::int FROM audit.audit_log WHERE entity_schema='platform' AND entity_table='access_grant' AND record_id=$1`, [grantId])) >= 2);
    ok('…and so are a role\'s account ranges', Number(await val(`SELECT count(*)::int FROM audit.audit_log WHERE entity_table='role_gl_scope'`)) >= 2);

    // ---------------------------------------------------------------------
    section('7. Journals approved by somebody other than the preparer (WP04.04, WP04.18)');
    r = await api('PATCH', '/api/finance/controls', { journalApproval: 'over' }, senior.tok);
    ok('"Over an amount" needs the amount', r.status === 400, msgOf(r));
    r = await api('PATCH', '/api/finance/controls', { journalApproval: 'over', journalApprovalOver: 1000 }, senior.tok);
    ok('Finance administration requires approval for journals of $1,000 or more', r.status < 300 && r.body?.journalApproval === 'over' && r.body?.journalApprovalOver === 1000, msgOf(r));
    r = await api('POST', '/api/finance/journals', { narration: 'Small one', lines: [{ accountCode: '5400', debit: 200 }, { accountCode: '1100', credit: 200 }] }, keeper.tok);
    ok('A journal under the amount posts straight away', r.status < 300 && r.body?.status === 'posted', msgOf(r));
    const balBefore = Number(await val(`SELECT COALESCE(sum(e.debit),0) FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id WHERE a.code='5400' AND j.status<>'draft'`));
    r = await api('POST', '/api/finance/journals', { narration: 'Accrue road base', lines: [{ accountCode: '5400', debit: 4000 }, { accountCode: '1100', credit: 4000 }] }, keeper.tok);
    ok('A journal at or over it is held for approval', r.status < 300 && r.body?.approvalStatus === 'pending' && r.body?.status === 'draft' && /^APR-/.test(r.body?.approvalReference || ''), msgOf(r) || JSON.stringify(r.body));
    const held = r.body;
    const balAfter = Number(await val(`SELECT COALESCE(sum(e.debit),0) FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id WHERE a.code='5400' AND j.status<>'draft'`));
    ok('…and reaches no balance while it waits', balAfter === balBefore, `${balBefore} → ${balAfter}`);
    const req = await one(`SELECT kind, amount::float AS amount, approver_position_id::text AS p, created_by::text AS by FROM property.approval_request WHERE id=$1`, [held.approvalId]);
    const P_MGR_FIN = await val(`SELECT id::text FROM property.position WHERE position_number='P0100'`);
    ok('It is raised as a journal approval at its total, routed up the preparer\'s line by delegation', req?.kind === 'journal' && req?.amount === 4000 && req?.p === P_MGR_FIN, JSON.stringify(req));
    r = await api('POST', `/api/approvals/${held.approvalId}/approve`, {}, clerk.tok);
    ok('An officer with no approvals access is refused by the gate', r.status === 403 && /approvals\.edit/.test(msgOf(r)), msgOf(r));
    ok('The senior officer opens the inbox with no People access at all', (await api('GET', '/api/approvals/inbox?scope=mine', null, senior.tok)).status === 200
      && (await api('GET', '/api/org/positions', null, senior.tok)).status === 403);
    r = await api('POST', `/api/approvals/${held.approvalId}/approve`, { note: 'Mine' }, keeper.tok);
    ok('The preparer cannot approve it', r.status === 403 && /prepared this journal/.test(msgOf(r)), msgOf(r));
    await api('PATCH', '/api/approvals/settings', { raiseAndApprove: 'with_reason' }, gloria);
    r = await api('POST', `/api/approvals/${held.approvalId}/approve`, { note: 'Only one of us today' }, keeper.tok);
    ok('…not even where the council lets one officer raise and approve other things with a reason', r.status === 403, msgOf(r));
    await api('PATCH', '/api/approvals/settings', { raiseAndApprove: 'separate' }, gloria);
    r = await api('POST', `/api/approvals/${held.approvalId}/return`, { note: 'Wrong account' }, senior.tok);
    ok('A journal cannot be returned to be edited, because what was prepared is the record', r.status === 400 && /cannot be sent back/.test(msgOf(r)), msgOf(r));
    r = await api('POST', `/api/approvals/${held.approvalId}/approve`, {}, senior.tok);
    ok('The Manager Finance approves it', r.status < 300 && r.body?.journalsUpdated === 1, msgOf(r) || JSON.stringify(r.body));
    const j1 = (await api('GET', `/api/finance/journals/${held.id}`, null, gloria)).body;
    ok('It posts as prepared, with the preparer and the approver on it', j1?.status === 'posted' && j1?.approvalStatus === 'approved' && j1?.preparedBy === 'fa_keeper' && j1?.approvedBy === 'fa_senior', JSON.stringify({ s: j1?.status, a: j1?.approvalStatus, p: j1?.preparedBy, b: j1?.approvedBy }));
    const balPosted = Number(await val(`SELECT COALESCE(sum(e.debit),0) FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id WHERE a.code='5400' AND j.status<>'draft'`));
    ok('…and now reaches the balance', balPosted === balBefore + 4000, `${balBefore} → ${balPosted}`);
    const listedJ = ((await api('GET', '/api/finance/journals', null, gloria)).body || []).find((x) => x.id === held.id);
    ok('The journals list shows who prepared and who approved it', listedJ?.preparedBy === 'fa_keeper' && listedJ?.approvedBy === 'fa_senior');

    const nextMonth = (() => { const d = new Date(); d.setMonth(d.getMonth() + 1, 1); return d.toISOString().slice(0, 10); })();
    r = await api('POST', '/api/finance/journals', { narration: 'Accrual with reversal', reverseAccrualDate: nextMonth, lines: [{ accountCode: '5400', debit: 1500 }, { accountCode: '1100', credit: 1500 }] }, keeper.tok);
    ok('An accrual and its reversal are held together', r.status < 300 && r.body?.approvalStatus === 'pending' && !!r.body?.reversalJournalNumber, msgOf(r));
    const acc = r.body;
    r = await api('POST', `/api/approvals/${acc.approvalId}/decline`, { note: 'Not this month' }, senior.tok);
    ok('Declining it', r.status < 300 && r.body?.journalsUpdated === 2, msgOf(r) || JSON.stringify(r.body));
    ok('…leaves both unposted and marked declined', Number(await val(`SELECT count(*)::int FROM property.gl_journal WHERE approval_id=$1 AND status='draft' AND approval_status='declined'`, [acc.approvalId])) === 2);

    r = await api('POST', '/api/finance/journals', { narration: 'Keyed by mistake', lines: [{ accountCode: '5400', debit: 2500 }, { accountCode: '1100', credit: 2500 }] }, keeper.tok);
    const mistake = r.body;
    ok('Withdrawing needs a reason', (await api('POST', `/api/finance/journals/${mistake.id}/withdraw`, {}, keeper.tok)).status === 400);
    ok('Somebody else cannot withdraw it without Finance administration', (await api('POST', `/api/finance/journals/${mistake.id}/withdraw`, { reason: 'Not mine' }, clerk.tok)).status === 403);
    r = await api('POST', `/api/finance/journals/${mistake.id}/withdraw`, { reason: 'Keyed to the wrong period' }, keeper.tok);
    ok('The preparer withdraws it', r.status < 300 && r.body?.status === 'withdrawn', msgOf(r));
    ok('…and its request leaves the approver\'s inbox as withdrawn', (await val(`SELECT status FROM property.approval_request WHERE id=$1`, [mistake.approvalId])) === 'withdrawn');
    ok('…with the reason in its history', Number(await val(`SELECT count(*)::int FROM property.approval_event WHERE approval_id=$1 AND action='withdrawn' AND note LIKE '%wrong period%'`, [mistake.approvalId])) === 1);
    ok('A withdrawn journal cannot be approved afterwards', (await api('POST', `/api/approvals/${mistake.approvalId}/approve`, {}, senior.tok)).status === 400);

    r = await api('POST', '/api/finance/journals/batch', { preview: false, rows: [
      { reference: 'Q1', accountCode: '5400', debit: 700 }, { reference: 'Q1', accountCode: '1100', credit: 700 },
      { reference: 'Q2', accountCode: '5400', debit: 800 }, { reference: 'Q2', accountCode: '1100', credit: 800 }] }, keeper.tok);
    ok('A batch over the amount in total is held as one request', r.status < 300 && r.body?.held === 2 && r.body?.posted === 0 && !!r.body?.approvalId, msgOf(r) || JSON.stringify(r.body));
    ok('…for the batch total', Number(await val(`SELECT amount FROM property.approval_request WHERE id=$1`, [r.body?.approvalId])) === 1500);

    const nobody = await mkUser('fa_nobody', coaRole, null);
    r = await api('POST', '/api/finance/journals', { narration: 'No profile', lines: [{ accountCode: '5400', debit: 3000 }, { accountCode: '1100', credit: 3000 }] }, nobody.tok);
    ok('An officer with no staff profile is told why their journal cannot be routed, and nothing is written', r.status === 400 && /staff profile/.test(msgOf(r))
      && Number(await val(`SELECT count(*)::int FROM property.gl_journal WHERE narration='No profile'`)) === 0, msgOf(r));

    r = await api('POST', '/api/finance/journals', { narration: 'Late approval', lines: [{ accountCode: '5400', debit: 1200 }, { accountCode: '1100', credit: 1200 }] }, keeper.tok);
    const late = r.body;
    await api('PATCH', `/api/finance/periods/${cur.id}/status`, { status: 'closed' }, senior.tok);
    r = await api('POST', `/api/approvals/${late.approvalId}/approve`, {}, senior.tok);
    ok('A journal whose period closed while it waited cannot be approved into it, and says so', r.status === 400 && /closed since it was prepared/.test(msgOf(r)), msgOf(r));
    ok('…and nothing was approved', (await val(`SELECT status FROM property.approval_request WHERE id=$1`, [late.approvalId])) === 'pending');
    await api('PATCH', `/api/finance/periods/${cur.id}/status`, { status: 'open' }, senior.tok);

    await api('PATCH', '/api/finance/controls', { journalApproval: 'off' }, senior.tok);
    r = await api('POST', '/api/finance/journals', { narration: 'Off again', lines: [{ accountCode: '5400', debit: 9000 }, { accountCode: '1100', credit: 9000 }] }, keeper.tok);
    ok('Switched off, journals post as they always did', r.status < 300 && r.body?.status === 'posted', msgOf(r));

    // ---------------------------------------------------------------------
    section('8. The audit reports (WP04.04)');
    const reps = (await api('GET', '/api/audit-trail/reports', null, gloria)).body || [];
    ok('There is a journals audit report', reps.some((x) => x.key === 'journals'));
    ok('…and an access and permissions report', reps.some((x) => x.key === 'access'));
  } catch (e) {
    ok('The suite ran to the end without an exception', false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : String(e));
  } finally {
    console.log('\n==================================================');
    console.log(`  FINANCE ACCESS RESULT:  ${pass} passed,  ${fail} failed`);
    if (fails.length) for (const f of fails) console.log('  ❗ ' + f);
    console.log('==================================================');
    await cleanup(admin);
    process.exit(fail ? 1 : 0);
  }
})();
