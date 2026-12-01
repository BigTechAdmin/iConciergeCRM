/* =============================================================================
 * infstagetest.js: statutory enforcement stages for penalty notices, the fee
 * each adds, the notices sent at each, the print run, the Registry lodgement
 * file, the trial balance and the listing with or without the offender
 * (migration 0395; M17 WP13.02 to WP13.07).
 *
 * Routes this suite names:
 *   GET    /api/infringements/adjustments
 *   POST   /api/infringements/:id/adjustments
 *   POST   /api/infringements/adjustments/:id/decision
 *   GET    /api/infringements/prosecutions
 *   POST   /api/infringements/prosecutions
 *   GET    /api/infringements/prosecutions/:id
 *   GET    /api/infringements/prosecutions/:id/documents/:kind
 *   POST   /api/infringements/prosecutions/:id/outcome
 *   GET    /api/infringements/stages
 *   PUT    /api/infringements/stages/settings
 *   POST   /api/infringements/stages
 *   POST   /api/infringements/stages/progress
 *   POST   /api/infringements/stages/mailout
 *   GET    /api/infringements/stages/lodgement.csv
 *   GET    /api/infringements/stages/reports/trial-balance
 *   GET    /api/infringements/stages/reports/listing
 *   GET    /api/infringements/stages/reports/listing.csv
 *   GET    /api/infringements/stages/notice/:id
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_infstagetest';
const PORT = 4301;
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
  console.log('LGERP infringement stages self-test, building a throwaway test database…');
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
    const offences = (await api('GET', '/api/infringements/offences', null, gloria)).body || [];
    const park = offences.find((o) => o.code === 'P_PERMITZONE');
    const dump = offences.find((o) => o.code === 'W_DUMP');
    const now = new Date(); const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 2)).toISOString();
    const addDays = (d, n) => new Date(new Date(d + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10);

    section('1. The stages are the council\'s to set');
    r = await api('GET', '/api/infringements/stages', null, gloria);
    ok('Western Australia is the default, with its three stages', r.body?.jurisdiction === 'WA' && r.body.stages.filter((s) => s.jurisdiction === 'WA').length === 3, JSON.stringify(r.body).slice(0, 200));
    ok('New South Wales is supplied too', r.body.stages.filter((s) => s.jurisdiction === 'NSW').length === 3);
    ok('Notices do not move on by themselves until the council says so', r.body.autoProgress === false);
    ok('A stage needs a status the notice can be in', (await api('POST', '/api/infringements/stages', { jurisdiction: 'WA', code: 'x_stage', name: 'X', seq: 9, statusOnEntry: 'paid' }, gloria)).status === 400);
    ok('A jurisdiction with no stages cannot be chosen', (await api('PUT', '/api/infringements/stages/settings', { jurisdiction: 'VIC' }, gloria)).status === 400);
    r = await api('POST', '/api/infringements/stages', { jurisdiction: 'WA', code: 'final_demand', name: 'Final demand', seq: 2, daysAfter: 28, feeAmount: 26.40, statusOnEntry: 'final_demand', noticeKind: 'final_demand' }, gloria);
    ok('The council changes the final demand fee when the regulations do', r.status < 300 && Number(await val(`SELECT fee_amount FROM property.infringement_stage WHERE jurisdiction='WA' AND code='final_demand'`)) === 26.4, msgOf(r));
    r = await api('POST', '/api/infringements/stages', { jurisdiction: 'WA', code: 'other', name: 'Clash', seq: 2, daysAfter: 1, statusOnEntry: 'served' }, gloria);
    ok('Two stages cannot share a position', r.status === 400, msgOf(r));

    section('2. Notices, one with a resident behind it and one without');
    const reg = await api('POST', '/api/portal/register', { email: 'staged@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Stan', lastName: 'Staged' });
    const tok = reg.body?.token, custId = reg.body?.account?.customerId;
    ok('A resident has an account', !!tok && !!custId);
    const a = (await api('POST', '/api/infringements', { offenceId: park.id, offenceAt: at, plate: 'STG111', plateState: 'WA', customerId: custId, recipientName: 'Stan Staged', recipientAddress: '3 Stage St', locationText: 'Stage St' }, gloria)).body;
    await api('POST', `/api/infringements/${a.id}/issue`, { serviceMethod: 'post' }, gloria);
    const b = (await api('POST', '/api/infringements', { offenceId: dump.id, offenceAt: at, recipientName: 'Dee Dumper', recipientAddress: '9 Lane Rd', locationText: 'The lane' }, gloria)).body;
    await api('POST', `/api/infringements/${b.id}/issue`, { serviceMethod: 'post' }, gloria);
    const c = (await api('POST', '/api/infringements', { offenceId: park.id, offenceAt: at, plate: 'PAID22', plateState: 'WA', recipientName: 'Pat Paid', recipientAddress: '1 Paid Pl' }, gloria)).body;
    await api('POST', `/api/infringements/${c.id}/issue`, { serviceMethod: 'post' }, gloria);
    const chargeC = await val(`SELECT fee_charge_id FROM property.infringement WHERE id=$1`, [c.id]);
    await tdb.query(`UPDATE property.fee_charge SET amount_paid=amount, balance=0, status='paid' WHERE id=$1`, [chargeC]);
    ok('Three notices are served, and one is paid', (await val(`SELECT status FROM property.infringement WHERE id=$1`, [c.id])) === 'paid');
    const due = String(await val(`SELECT due_date::text FROM property.infringement WHERE id=$1`, [a.id]));
    const amtA = Number(await val(`SELECT amount FROM property.infringement WHERE id=$1`, [a.id]));

    section('3. Moving on: final demand');
    r = await api('POST', '/api/infringements/stages/progress', { asAt: addDays(due, 27) }, gloria);
    ok('Nothing moves before the time at the stage has run', r.status < 300 && r.body.moved === 0, JSON.stringify(r.body).slice(0, 200));
    r = await api('POST', '/api/infringements/stages/progress', { asAt: addDays(due, 28), dryRun: true }, gloria);
    ok('A dry run shows the two unpaid notices that would move, not the paid one', r.body?.dryRun && r.body.moves.length === 2 && !r.body.moves.some((m) => m.id === c.id), JSON.stringify(r.body).slice(0, 300));
    ok('…and changes nothing', (await val(`SELECT status FROM property.infringement WHERE id=$1`, [a.id])) === 'served');
    const asAt1 = addDays(due, 28);
    r = await api('POST', '/api/infringements/stages/progress', { asAt: asAt1 }, gloria);
    ok('On the day, both move to final demand', r.status < 300 && r.body.moved === 2, JSON.stringify(r.body).slice(0, 300));
    const rowA = (await tdb.query(`SELECT i.status, i.stage_code, i.additional_fees, fc.amount, fc.balance FROM property.infringement i JOIN property.fee_charge fc ON fc.id=i.fee_charge_id WHERE i.id=$1`, [a.id])).rows[0];
    ok('The notice is at final demand, with the fee added', rowA.status === 'final_demand' && rowA.stage_code === 'final_demand' && near(rowA.additional_fees, 26.4), JSON.stringify(rowA));
    ok('…and what is owed on its charge includes the fee', near(rowA.balance, amtA + 26.4), `${rowA.balance}`);
    ok('The fee is recorded against the notice', Number(await val(`SELECT count(*) FROM property.infringement_fee WHERE infringement_id=$1`, [a.id])) === 1);
    ok('The stage is in the notice\'s history', Number(await val(`SELECT count(*) FROM property.infringement_event WHERE infringement_id=$1 AND kind='stage'`, [a.id])) === 1);
    ok('The final demand went to the resident it is against', Number(await val(`SELECT count(*) FROM property.infringement_event WHERE infringement_id=$1 AND kind='notice_sent'`, [a.id])) === 1);
    ok('…and nothing was sent for the notice with no resident behind it', Number(await val(`SELECT count(*) FROM property.infringement_event WHERE infringement_id=$1 AND kind='notice_sent'`, [b.id])) === 0);
    r = await api('POST', '/api/infringements/stages/progress', { asAt: asAt1 }, gloria);
    ok('Running again the same day moves nothing twice', r.body?.moved === 0);

    section('4. What the resident sees');
    r = await api('GET', '/api/portal/infringements', null, tok);
    ok('The resident sees their own notice, with the fee in what they owe', (r.body || []).length === 1 && near(r.body[0].outstanding, amtA + 26.4), JSON.stringify(r.body).slice(0, 200));

    section('5. The notices themselves');
    r = await api('GET', `/api/infringements/stages/notice/${a.id}?kind=final_demand`, null, gloria);
    ok('The final demand is a printable page with the costs and the amount payable', r.status === 200 && /Final demand/.test(r.text) && /26\.40/.test(r.text) && r.text.includes(a.noticeNumber), r.text.slice(0, 120));
    r = await api('GET', `/api/infringements/stages/notice/${b.id}`, null, gloria);
    ok('The infringement notice prints too', r.status === 200 && /Infringement notice/.test(r.text) && /Dee Dumper/.test(r.text));
    r = await api('POST', '/api/infringements/stages/mailout', { kind: 'final_demand', ids: [a.id, b.id] }, gloria);
    ok('The mail-out sends where it can and prints the rest', r.status < 300 && r.body.sent + r.body.toPrint === 2 && r.body.toPrint >= 1 && /Dee Dumper/.test(r.body.printHtml || ''), JSON.stringify(r.body).slice(0, 160));
    r = await api('POST', '/api/infringements/stages/mailout', { kind: 'final_demand', ids: [a.id], printOnly: true }, gloria);
    ok('A run can be printed without sending', r.body?.toPrint === 1 && r.body.sent === 0);
    ok('A mail-out needs the notices', (await api('POST', '/api/infringements/stages/mailout', { ids: [] }, gloria)).status === 400);

    section('6. Registration with the Fines Enforcement Registry');
    const asAt2 = addDays(asAt1, 28);
    r = await api('POST', '/api/infringements/stages/progress', { asAt: asAt2 }, gloria);
    ok('Twenty-eight days after final demand both are registered', r.body?.moved === 2, JSON.stringify(r.body).slice(0, 200));
    const rowA2 = (await tdb.query(`SELECT i.status, i.additional_fees, fc.balance FROM property.infringement i JOIN property.fee_charge fc ON fc.id=i.fee_charge_id WHERE i.id=$1`, [a.id])).rows[0];
    ok('…with the registration costs added on top', rowA2.status === 'fer_registered' && near(rowA2.additional_fees, 26.4 + 72) && near(rowA2.balance, amtA + 98.4), JSON.stringify(rowA2));
    r = await api('POST', '/api/infringements/stages/progress', { asAt: addDays(asAt2, 400) }, gloria);
    ok('There is no stage after registration, so nothing moves', r.body?.moved === 0);
    r = await api('GET', '/api/infringements/stages/lodgement.csv', null, gloria);
    const lines = r.text.trim().split(/\r\n/);
    ok('The lodgement file lists the registered notices with penalty, costs and balance', r.status === 200 && lines.length === 3 && lines[0].startsWith('Notice number') && r.text.includes(a.noticeNumber) && r.text.includes('98.40'), lines.slice(0, 2).join(' / '));
    ok('…and not the paid one', !r.text.includes(c.noticeNumber));

    section('7. A registered notice is still paid like any other');
    const chargeA = await val(`SELECT fee_charge_id FROM property.infringement WHERE id=$1`, [a.id]);
    await tdb.query(`UPDATE property.fee_charge SET amount_paid=amount, balance=0, status='paid' WHERE id=$1`, [chargeA]);
    ok('Paying it in full marks it paid', (await val(`SELECT status FROM property.infringement WHERE id=$1`, [a.id])) === 'paid');
    await tdb.query(`UPDATE property.fee_charge SET amount_paid=0, balance=amount, status='outstanding' WHERE id=$1`, [chargeA]);
    ok('A reversed payment puts it back at the stage it had reached', (await val(`SELECT status FROM property.infringement WHERE id=$1`, [a.id])) === 'fer_registered');

    section('8. The trial balance and the listing');
    r = await api('GET', '/api/infringements/stages/reports/trial-balance', null, gloria);
    const tb = r.body;
    ok('The trial balance lists the two unpaid notices with their fees', r.status === 200 && tb.totals.notices === 2 && near(tb.totals.additionalFees, 98.4 * 2), JSON.stringify(tb?.totals));
    ok('…by type as well', tb.byType.length === 2 && near(tb.byType.reduce((t, x) => t + x.balance, 0), tb.totals.balance));
    ok('…and penalty plus fees is what is owed', near(tb.totals.amount + tb.totals.additionalFees, tb.totals.balance));
    r = await api('GET', '/api/infringements/stages/reports/listing', null, gloria);
    ok('The listing leaves out who the offender is unless asked', r.status === 200 && r.body.rows.length === 3 && r.body.rows.every((x) => !('personName' in x)), JSON.stringify(r.body.rows[0]));
    r = await api('GET', '/api/infringements/stages/reports/listing?includePerson=true', null, gloria);
    ok('…and includes them when asked', r.body.rows.some((x) => x.personName === 'Dee Dumper' && x.personAddress === '9 Lane Rd'));
    r = await api('GET', `/api/infringements/stages/reports/listing?offenceCode=W_DUMP`, null, gloria);
    ok('It filters by offence', r.body.rows.length === 1 && r.body.rows[0].offenceCode === 'W_DUMP');
    r = await api('GET', '/api/infringements/stages/reports/listing.csv', null, gloria);
    ok('The listing exports without names by default', r.status === 200 && r.text.startsWith('Notice number') && !r.text.includes('Dee Dumper'));
    r = await api('GET', '/api/infringements/stages/reports/listing.csv?includePerson=true', null, gloria);
    ok('…and with them when asked', r.text.includes('Dee Dumper'));
    r = await api('GET', '/api/infringements/summary', null, gloria);
    ok('The register summary counts registered notices as outstanding', r.status === 200 && Number(r.body.outstanding) >= tb.totals.balance - 0.02, JSON.stringify(r.body).slice(0, 200));

    section('8b. Withdrawals and write-offs on approval, and prosecutions (WP13.10 to WP13.12)');
    const decRole = (await api('POST', '/api/roles', { name: 'Infringement decider', permissions: ['infringements.view', 'infringements.edit', 'infringements.decide'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'infdecider', password: 'copper-kettle-marigold-4', displayName: 'Inf Decider', roleId: decRole, mustChangePassword: false }, gloria);
    const dec = (await api('POST', '/api/auth/login', { username: 'infdecider', password: 'copper-kettle-marigold-4' })).body?.token;
    const d = (await api('POST', '/api/infringements', { offenceId: park.id, offenceAt: at, plate: 'ADJ333', plateState: 'WA', recipientName: 'Ada Adjust', recipientAddress: '4 Adjust Ave' }, gloria)).body;
    await api('POST', `/api/infringements/${d.id}/issue`, { serviceMethod: 'post' }, gloria);
    const owingD = Number(await val(`SELECT balance FROM property.fee_charge WHERE id=(SELECT fee_charge_id FROM property.infringement WHERE id=$1)`, [d.id]));
    ok('An adjustment needs a reason', (await api('POST', `/api/infringements/${d.id}/adjustments`, { kind: 'reduce', amount: 10 }, gloria)).status === 400);
    ok('A reduction is less than what is owing', (await api('POST', `/api/infringements/${d.id}/adjustments`, { kind: 'reduce', amount: owingD, reason: 'x' }, gloria)).status === 400);
    r = await api('POST', `/api/infringements/${d.id}/adjustments`, { kind: 'reduce', amount: 20, reason: 'Signage at the site was unclear' }, gloria);
    const adj1 = r.body?.id;
    ok('An officer asks to reduce a notice, and nothing changes until it is decided', r.status < 300 && Number(await val(`SELECT balance FROM property.fee_charge WHERE id=(SELECT fee_charge_id FROM property.infringement WHERE id=$1)`, [d.id])) === owingD);
    ok('…a second request waits for the first', (await api('POST', `/api/infringements/${d.id}/adjustments`, { kind: 'write_off', reason: 'again' }, gloria)).status === 409);
    ok('The officer who asked cannot decide it', (await api('POST', `/api/infringements/adjustments/${adj1}/decision`, { decision: 'approve' }, gloria)).status === 403);
    ok('…someone without the authority to decide cannot either', (await api('POST', `/api/infringements/adjustments/${adj1}/decision`, { decision: 'approve' }, tok)).status >= 400);
    r = await api('POST', `/api/infringements/adjustments/${adj1}/decision`, { decision: 'approve', note: 'Agreed, photos confirm the sign was missing' }, dec);
    ok('A second officer approves it, and the amount owing comes down (WP13.10)', r.status < 300 && Math.abs(Number(await val(`SELECT balance FROM property.fee_charge WHERE id=(SELECT fee_charge_id FROM property.infringement WHERE id=$1)`, [d.id])) - (owingD - 20)) < 0.01, JSON.stringify(r.body));
    r = await api('POST', `/api/infringements/${d.id}/adjustments`, { kind: 'write_off', reason: 'Recipient deceased' }, gloria);
    ok('A declined request needs a reason', (await api('POST', `/api/infringements/adjustments/${r.body.id}/decision`, { decision: 'decline' }, dec)).status === 400);
    await api('POST', `/api/infringements/adjustments/${r.body.id}/decision`, { decision: 'decline', note: 'Ask the estate first' }, dec);
    ok('…and the history of both is kept on the notice', (await api('GET', `/api/infringements/adjustments?infringementId=${d.id}`, null, gloria)).body.length === 2 && Number(await val(`SELECT count(*) FROM property.infringement_event WHERE infringement_id=$1 AND kind IN ('adjustment_requested','adjustment_decided','reduced')`, [d.id])) === 5);

    const e = (await api('POST', '/api/infringements', { offenceId: dump.id, offenceAt: at, customerId: custId, recipientName: 'Stan Staged', recipientAddress: '3 Stage St', locationText: 'Behind the shops' }, gloria)).body;
    await api('POST', `/api/infringements/${e.id}/issue`, { serviceMethod: 'post' }, gloria);
    await api('POST', `/api/infringements/${e.id}/court-election`, { detail: 'Wants to be heard' }, gloria);
    r = await api('POST', '/api/infringements/prosecutions', { infringementId: e.id, court: 'Perth Magistrates Court', hearingAt: new Date(Date.now() + 40 * 86400000).toISOString(), facts: 'Two bags of household rubbish were found with mail addressed to the defendant.' }, gloria);
    const pm = r.body?.id;
    ok('A prosecution is opened from the notice, taking its defendant, charge, date and place', r.status < 300 && /^PM/.test(r.body.matterNumber || '') && (await api('GET', `/api/infringements/prosecutions/${pm}`, null, gloria)).body.defendantName === 'Stan Staged', JSON.stringify(r.body));
    ok('…once', (await api('POST', '/api/infringements/prosecutions', { infringementId: e.id }, gloria)).status === 409);
    r = await api('GET', `/api/infringements/prosecutions/${pm}/documents/court-attendance-notice`, null, gloria);
    ok('The court attendance notice is generated from the matter (WP13.11)', r.status === 200 && /Court attendance notice/.test(r.text) && /Stan Staged/.test(r.text) && /Perth Magistrates Court/.test(r.text));
    r = await api('GET', `/api/infringements/prosecutions/${pm}/documents/statement-of-facts`, null, gloria);
    ok('…and the statement of material facts, with the notice, its service and the officer\'s facts', r.status === 200 && /Statement of material facts/.test(r.text) && /elected to have the matter dealt with by a court/.test(r.text) && /mail addressed to the defendant/.test(r.text));
    ok('Recording the decision needs the authority to decide', (await api('POST', `/api/infringements/prosecutions/${pm}/outcome`, { outcome: 'Convicted' }, tok)).status >= 400);
    r = await api('POST', `/api/infringements/prosecutions/${pm}/outcome`, { outcome: 'Convicted', plea: 'Not guilty', fineAmount: 1500, costsAmount: 650, decidedOn: new Date().toISOString().slice(0, 10) }, gloria);
    ok('The court\'s fine and costs are recorded and an invoice raised to the defendant for them (WP13.12)', r.status < 300 && !!r.body.invoiceId && r.body.owed === 2150 && Math.abs(Number(await val(`SELECT total FROM property.ar_invoice WHERE id=$1`, [r.body.invoiceId])) - 2150) < 0.01, JSON.stringify(r.body));
    ok('…and the matter is final', (await api('POST', `/api/infringements/prosecutions/${pm}/outcome`, { outcome: 'Again' }, gloria)).status === 409 && (await api('GET', '/api/infringements/prosecutions?status=finalised', null, gloria)).body.some((x) => x.id === pm));

    section('9. Who may do this');
    ok('A resident cannot reach any of it', (await api('GET', '/api/infringements/stages/reports/listing', null, tok)).status >= 400 && (await api('POST', '/api/infringements/stages/progress', {}, tok)).status >= 400);
    ok('Nor can nobody', (await api('GET', '/api/infringements/stages', null, null)).status >= 400);
    await api('PUT', '/api/infringements/stages/settings', { autoProgress: true, jurisdiction: 'NSW' }, gloria);
    r = await api('GET', '/api/infringements/stages', null, gloria);
    ok('A council can switch to New South Wales and let notices move on by themselves', r.body.jurisdiction === 'NSW' && r.body.autoProgress === true);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  INFRINGEMENT STAGES RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
