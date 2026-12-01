/* =============================================================================
 * LGERP self-test, CONTRACT MANAGEMENT.
 *
 * ============================== WHY THIS EXISTS ==============================
 *
 * A council's contracts go wrong in ways that are invisible until somebody asks
 * a question nobody can answer:
 *
 *   • A CONTRACT VALUE THAT WAS EDITED. Somebody raises the value when a
 *     variation is approved, and from that moment the awarded figure is gone.
 *     "What did this start at, what is it now, and who approved the difference"
 *     becomes three questions with no answers.
 *   • A VARIATION APPROVED BY SOMEBODY WITHOUT THE DELEGATION, because the
 *     routing was done on the variation's own value rather than on what the
 *     council ends up committed to.
 *   • A RETENTION OR BANK GUARANTEE NEVER GIVEN BACK. Nothing goes wrong when
 *     this is missed except to the contractor, which is exactly why it is
 *     missed.
 *   • A CERTIFICATE THAT WAS NEVER SUPPLIED looking like compliance, because a
 *     report over the documents held cannot see the ones that do not exist.
 *   • A CONTRACT CLOSED OVER THE TOP OF ALL OF IT, with the performance score
 *     nobody recorded and the guarantee still in the safe.
 *   • A DATE THE COUNCIL HAD TO WRITE BY. A term requiring notice either way
 *     renews itself when nobody writes, and the council cannot go to market.
 *
 * So the assertions below are mostly about REFUSALS THAT NAME WHAT IS WRONG, and
 * about one figure that must be derived rather than stored. What is proved:
 *
 *   1. The types, the checklists and the compliance list a council starts with,
 *      and that classifying a contract presents the right checklist.
 *   2. The awarded value is LOCKED once the contract is awarded, and the refusal
 *      says to raise a variation instead.
 *   3. A variation changes nothing until it is approved, is routed on the
 *      contract's new total, and the decision reaches it through the ordinary
 *      approvals inbox. The current value is maintained by trigger.
 *   4. A declined variation leaves the value alone. A withdrawn one withdraws
 *      the approval too.
 *   5. The financial position comes from purchase orders and supplier bills, and
 *      an order that would take the contract over its value is named.
 *   6. Milestones have three outcomes, waiving needs a reason, and a grant-funded
 *      milestone cannot be claimed before it is met or twice after.
 *   7. A part release of a retention leaves the remainder held with its own date.
 *   8. Compliance computes EXPIRED and MISSING, the engagement check refuses
 *      where the council has set it to, and a renewal supersedes rather than
 *      overwrites.
 *   9. A performance comment is not sent to a caller without the permission.
 *  10. Closure names every blocker at once, refuses, and forcing it needs a
 *      reason. The records officer is told, and pending milestones are cancelled.
 *  11. The contract summary document carries every section and the audit trail.
 *  12. Every change carries the name of whoever made it.
 *  13. Nothing in contract management is left unclassified for a resident
 *      erasure.
 *
 * Run with Test.bat or:  node contracttest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_contracttest';
const PORT = 4234;                      // 4234 is unused by every other suite.
const BASE = `http://127.0.0.1:${PORT}`;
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
const plus = (days) => {
  const d = new Date(); d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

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
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP contract management self-test — building a throwaway test database…');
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
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' }, stdio: 'ignore' });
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
  const currentValue = (id) => val(`SELECT current_value FROM property.procurement_contract WHERE id=$1`, [id]);

  try {
    /* ===================================================================== */
    section('1. The types, the checklists and the compliance list');

    const types = (await G('/api/contracts/types')).body || [];
    ok('The install ships the kinds of contract a NSW council enters',
      types.length >= 8 && types.some((t) => t.code === 'CONST') && types.some((t) => t.code === 'LEASE'),
      `${types.length} type(s)`);
    const constType = types.find((t) => t.code === 'CONST');
    ok('…and a construction contract carries a defects liability period, because one written without a period is a mistake rather than a choice',
      n(constType?.defectsMonths) === 12, String(constType?.defectsMonths));
    ok('…and NOT ONE of them carries a retention percentage, because what is withheld is a commercial term of the particular contract',
      types.every((t) => t.retentionPercent == null));
    ok('…nor any contract wording, because that comes from a council\'s lawyers',
      types.every((t) => !t.templateText));
    ok('Every type has BOTH a planning checklist and a closure checklist',
      types.every((t) => n(t.planningItems) > 0 && n(t.closureItems) > 0),
      `construction: ${constType?.planningItems} planning, ${constType?.closureItems} closure`);

    const typeDetail = await G(`/api/contracts/types/${constType.id}`);
    ok('A type opens with its checklist, and every item says WHY it is on the list',
      typeDetail.status === 200 && (typeDetail.body.checklist || []).every((i) => String(i.detail || '').length > 40),
      `${(typeDetail.body?.checklist || []).length} item(s)`);
    ok('…including the construction-specific ones a professional services contract does not have',
      (typeDetail.body.checklist || []).some((i) => /SafeWork/.test(i.label))
      && !((await G(`/api/contracts/types/${types.find((t) => t.code === 'PROF').id}`)).body.checklist || []).some((i) => /SafeWork/.test(i.label)));
    ok('…and the closure list asks about retentions, defects, the performance score and the file',
      ['retentions', 'defects', 'performance', 'archiving'].every((w) =>
        (typeDetail.body.checklist || []).some((i) => i.phase === 'closure' && new RegExp(w, 'i').test(i.label))));
    ok('A type with no code is refused', (await P('/api/contracts/types', { name: 'No code' })).status === 400);
    ok('A council can add its own type',
      (await P('/api/contracts/types', { code: 'ITTEST', name: 'Inventorytest type', noticeDays: 45 })).status < 300);
    const ownType = ((await G('/api/contracts/types')).body || []).find((x) => x.code === 'ITTEST');
    const badItem = await P('/api/contracts/type-checklist', { contractTypeId: ownType.id });
    const ownItem = await P('/api/contracts/type-checklist', {
      contractTypeId: ownType.id, phase: 'planning', label: 'Something this council insists on', detail: 'Because it does.',
    });
    ok('…and its own checklist item on it, where an item with no label is refused',
      badItem.status === 400 && ownItem.status < 300, `HTTP ${badItem.status} / ${ownItem.status}`);
    /* And removing it from the TYPE leaves what is already on a contract alone,
       because a tick is the evidence that the item was done while it was
       required, and withdrawing the procedure should not withdraw the evidence. */
    const removed = await DEL(`/api/contracts/type-checklist/${ownItem.body.id}`);
    ok('A council can remove an item from a type, and the product says that items already on a contract are untouched',
      removed.status < 300 && /already on a contract/i.test(removed.body?.note || ''),
      (removed.body?.note || '').slice(0, 110));
    ok('…and removing one that is not there is a 404 rather than a silent success',
      (await DEL(`/api/contracts/type-checklist/${ownItem.body.id}`)).status === 404);

    const reqs = (await G('/api/contracts/requirements')).body || [];
    ok('The install ships what every contractor must hold, which is what makes MISSING computable',
      reqs.length >= 8 && reqs.some((r) => r.code === 'PLI' && r.isMandatory)
      && reqs.some((r) => r.code === 'WC' && r.isMandatory),
      `${reqs.length} requirement(s), ${reqs.filter((r) => r.isMandatory).length} mandatory`);
    ok('…and professional indemnity is scoped to professional services rather than asked of a civil contractor',
      reqs.find((r) => r.code === 'PI')?.appliesToCategory === 'Professional services',
      String(reqs.find((r) => r.code === 'PI')?.appliesToCategory));
    ok('A requirement with no name is refused', (await P('/api/contracts/requirements', { code: 'X' })).status === 400);

    /* ===================================================================== */
    section('2. The contract record, and the value that may not be edited');

    const creditors = (await G('/api/contracts/creditors')).body || [];
    const civil = creditors.find((c) => /Barunga/.test(c.name));
    const legal = creditors.find((c) => /McPherson/.test(c.name));
    ok('The contractor picker is served by this module, so a contract officer with no finance permission can still use it',
      creditors.length >= 3 && !!civil, `${creditors.length} creditor(s)`);
    ok('…and so are the job, grant, tender and owner pickers',
      (await G('/api/contracts/jobs')).status === 200 && (await G('/api/contracts/grants')).status === 200
      && (await G('/api/contracts/tenders')).status === 200 && (await G('/api/contracts/owners')).status === 200);

    ok('A contract with no title is refused', (await P('/api/contracts/save', {})).status === 400);
    const made = await P('/api/contracts/save', {
      title: 'Contracttest culvert replacement', contractTypeId: constType.id, category: 'Construction',
      creditorId: civil.id, value: 400000, estimatedValue: 420000,
      startDate: today(), endDate: plus(180), procurementStatus: 'draft',
      ownerName: 'T. Oakes', ownerEmail: 'works@demo.council.nsw.gov.au',
    });
    ok('A contract can be created, and the register issues its number',
      made.status < 300 && /^C\d+/.test(made.body?.contractNumber || ''), made.body?.contractNumber);
    const cid = made.body.id;
    ok('…and classifying it PRESENTED the planning and closure checklists, which is what the requirement asks for',
      n(made.body.checklistItemsAdded) === n(constType.planningItems) + n(constType.closureItems),
      `${made.body?.checklistItemsAdded} item(s) brought onto the contract`);
    ok('…and the current value of a contract with no variations is its own value, from the moment it is created',
      near(await currentValue(cid), 400000), String(await currentValue(cid)));

    const counted = await G('/api/contracts/count');
    ok('…and the register can say how many contracts the same filters really match, and what they come to',
      counted.status === 200 && n(counted.body.total) >= 1 && n(counted.body.totalValue) > 0,
      `${counted.body?.total} contract(s), ${counted.body?.totalValue}, cap ${counted.body?.cap}`);

    const opened = await G(`/api/contracts/record/${cid}`);
    ok('The contract opens with its checklist, its financial position and the closure blockers already computed',
      opened.status === 200 && opened.body.checklist.length > 0 && !!opened.body.financials
      && Array.isArray(opened.body.closureBlockers),
      `${opened.body?.checklist?.length} planning item(s), ${opened.body?.closureBlockers?.length} blocker(s)`);
    ok('…and it says how many required planning items are still outstanding',
      n(opened.body.planningOutstanding) > 0, String(opened.body.planningOutstanding));

    /* While the contract is still a draft the value is editable. */
    const stillDraft = await P('/api/contracts/save', { id: cid, title: opened.body.title, value: 410000, procurementStatus: 'evaluating' });
    ok('Before award, the value can still be corrected',
      stillDraft.status < 300 && near(await currentValue(cid), 410000), String(await currentValue(cid)));
    await P('/api/contracts/save', {
      id: cid, title: opened.body.title, value: 410000, procurementStatus: 'in_delivery',
      contractTypeId: constType.id, category: 'Construction', creditorId: civil.id,
      startDate: today(), endDate: plus(180), ownerName: 'T. Oakes',
    });
    const lockedEdit = await P('/api/contracts/save', { id: cid, title: opened.body.title, value: 480000, procurementStatus: 'in_delivery' });
    ok('ONCE AWARDED, the value may not be edited, and the refusal says to raise a variation instead',
      lockedEdit.status === 400 && /variation/i.test(lockedEdit.body?.message || ''),
      (lockedEdit.body?.message || '').slice(0, 130));
    ok('…and the value really did not move', near(await currentValue(cid), 410000), String(await currentValue(cid)));

    const ticked = await P('/api/contracts/checklist', {
      id: opened.body.checklist[0].id, isDone: true, note: 'Confirmed against the instrument of delegation',
    });
    const afterTick = (await G(`/api/contracts/record/${cid}`)).body.checklist.find((i) => i.id === opened.body.checklist[0].id);
    ok('A planning item can be ticked, and the tick carries who did it and when',
      ticked.status < 300 && !!afterTick?.doneByName,
      `HTTP ${ticked.status} ${JSON.stringify(ticked.body)} → ${JSON.stringify(afterTick)}`);
    ok('…and presenting the checklist again adds nothing, rather than doubling it',
      n((await P(`/api/contracts/record/${cid}/apply-checklist`, {})).body?.added) === 0);

    /* ===================================================================== */
    section('3. A variation changes nothing until it is approved');

    ok('A variation with no title is refused', (await P('/api/contracts/variations', { contractId: cid })).status === 400);
    const v1 = await P('/api/contracts/variations', {
      contractId: cid, kind: 'scope', title: 'Additional headwall and apron',
      description: 'Construct a second headwall and a concrete apron on the downstream side.',
      reason: 'Scour found during excavation.', valueChange: 46000, timeChangeDays: 14, revisedEndDate: plus(194),
    });
    ok('A variation can be drafted', v1.status < 300 && /^CV\d+/.test(v1.body?.variationNumber || ''), v1.body?.variationNumber);
    ok('…and a DRAFT changes nothing about the contract',
      near(await currentValue(cid), 410000), String(await currentValue(cid)));

    const vNoDesc = await P('/api/contracts/variations', { contractId: cid, title: 'No description', valueChange: 100 });
    const submitNoDesc = await P(`/api/contracts/variations/${vNoDesc.body.id}/submit`, {});
    ok('A variation with no description cannot be submitted, because "additional works" is not something anybody can approve',
      submitNoDesc.status === 400 && /describ/i.test(submitNoDesc.body?.message || ''),
      (submitNoDesc.body?.message || '').slice(0, 110));

    const whoAmI = await G('/api/contracts/me');
    ok('The module can say who the signed-in officer is as an employee, which is what a variation is routed up from',
      whoAmI.status === 200 && whoAmI.body.employeeId !== undefined,
      JSON.stringify(whoAmI.body).slice(0, 120));
    const employee = await row(`SELECT e.id FROM property.employee e JOIN property."position" p ON p.id = e.position_id
                                 WHERE p.reports_to_id IS NOT NULL ORDER BY e.employee_number LIMIT 1`);
    const submitted = await P(`/api/contracts/variations/${v1.body.id}/submit`, { requesterEmployeeId: employee?.id });
    ok('Submitting it creates an ordinary approval request, in the one inbox this product has',
      submitted.status < 300 && /^APR-/.test(submitted.body?.approvalReference || ''), submitted.body?.approvalReference);
    ok('…and it is routed on the CONTRACT\'S NEW TOTAL rather than on the variation\'s own value, because that is what the delegation question is about',
      near(submitted.body.routedOn, 456000), `routed on ${submitted.body?.routedOn}, the variation is 46000`);
    ok('…and the approval is of kind "variation", which the inbox can filter on',
      (await val(`SELECT kind FROM property.approval_request WHERE id=$1`, [submitted.body.approvalId])) === 'variation');
    ok('…and the amount on the approval is the new total, which is what an approver reads',
      near(await val(`SELECT amount FROM property.approval_request WHERE id=$1`, [submitted.body.approvalId]), 456000));
    const approvalDetail = String(await val(
      `SELECT detail FROM property.approval_request WHERE id=$1`, [submitted.body.approvalId]));
    ok('…and the detail the approver sees carries the old value, the change and the new value',
      ['410000', '46000', '456000'].every((x) => approvalDetail.includes(x)),
      approvalDetail.split('\n').filter((l) => /value/i.test(l)).join(' | '));
    ok('…and the contract is STILL worth what it was, because nothing is approved yet',
      near(await currentValue(cid), 410000), String(await currentValue(cid)));
    ok('A submitted variation cannot be edited, and the refusal says a change to it is a further variation',
      (await P('/api/contracts/variations', { id: v1.body.id, title: 'Changed my mind', valueChange: 1 })).status === 400);
    ok('…and it cannot be submitted twice',
      (await P(`/api/contracts/variations/${v1.body.id}/submit`, {})).status === 400);

    /* The variation was raised by Gloria and is routed to the General Manager
       (the first position whose limit covers the new total). Raising and
       approving are two people (migration 0327), so the GM on the demo chart
       signs in to decide it. */
    const gmTok = await mkUser('ct_gm', 'General Manager (contracts fixture)', ['people.view', 'people.edit', 'contracts.view']);
    await db.query(`UPDATE property.employee SET app_user_id=(SELECT id FROM platform.app_user WHERE username='ct_gm') WHERE employee_number='E0001'`);
    ok('…and it is routed to the General Manager',
      (await val(`SELECT p.position_number FROM property.approval_request a JOIN property.position p ON p.id=a.approver_position_id WHERE a.id=$1`, [submitted.body.approvalId])) === 'P0001');
    const decided = await P(`/api/approvals/${submitted.body.approvalId}/approve`, { note: 'Approved under delegation.' }, gmTok);
    ok('A Director approves it in the approvals inbox, and the decision reaches the variation from there',
      decided.status < 300 && n(decided.body?.variationsUpdated) === 1, JSON.stringify(decided.body));
    ok('…and the contract is NOW worth the original plus the variation, computed by trigger rather than written by a screen',
      near(await currentValue(cid), 456000), String(await currentValue(cid)));
    ok('…and the awarded value is untouched, which is the whole point',
      near(await val(`SELECT value FROM property.procurement_contract WHERE id=$1`, [cid]), 410000));
    ok('…and the variation carries the decision, the date and the approver',
      await (async () => {
        const v = (await G(`/api/contracts/record/${cid}`)).body.variations.find((x) => x.id === v1.body.id);
        return v.state === 'approved' && !!v.decidedAt && !!v.decidedByName && /delegation/i.test(v.decisionNote || '');
      })());

    /* A declined one. */
    const v2 = await P('/api/contracts/variations', {
      contractId: cid, kind: 'cost', title: 'Rock excavation rate',
      description: 'Increase the excavation rate for the rock encountered below reduced level 2.4.',
      valueChange: 88000,
    });
    const sub2 = await P(`/api/contracts/variations/${v2.body.id}/submit`, { requesterEmployeeId: employee?.id });
    const dec2 = await P(`/api/approvals/${sub2.body.approvalId}/decline`, { note: 'Rock was in the geotechnical report.' });
    ok('A DECLINED variation leaves the contract exactly where it was',
      dec2.status < 300 && near(await currentValue(cid), 456000), String(await currentValue(cid)));
    ok('…and it says who declined it and why',
      await (async () => {
        const v = (await G(`/api/contracts/record/${cid}`)).body.variations.find((x) => x.id === v2.body.id);
        return v.state === 'declined' && /geotechnical/i.test(v.decisionNote || '');
      })());

    /* A withdrawn one. */
    const v3 = await P('/api/contracts/variations', {
      contractId: cid, title: 'Withdrawn example', description: 'Something the officer thought better of.', valueChange: 5000,
    });
    const sub3 = await P(`/api/contracts/variations/${v3.body.id}/submit`, { requesterEmployeeId: employee?.id });
    ok('Withdrawing a variation needs a reason',
      (await P(`/api/contracts/variations/${v3.body.id}/withdraw`, {})).status === 400);
    const wd = await P(`/api/contracts/variations/${v3.body.id}/withdraw`, { reason: 'Priced into the next stage instead' });
    ok('…and withdrawing it also withdraws the approval from the Director\'s inbox, rather than leaving it sitting there',
      wd.status < 300
      && (await val(`SELECT status FROM property.approval_request WHERE id=$1`, [sub3.body.approvalId])) === 'withdrawn');
    ok('…and the contract is still worth what it was', near(await currentValue(cid), 456000));
    ok('An omission is an ordinary variation with a negative value', await (async () => {
      const v = await P('/api/contracts/variations', {
        contractId: cid, kind: 'omission', title: 'Omit the gabion wall',
        description: 'The gabion wall is removed from the scope and will be done under the next programme.',
        valueChange: -23000,
      });
      const s2 = await P(`/api/contracts/variations/${v.body.id}/submit`, { requesterEmployeeId: employee?.id });
      await P(`/api/approvals/${s2.body.approvalId}/approve`, { note: 'Approved.' }, gmTok);
      return near(await currentValue(cid), 433000);
    })(), String(await currentValue(cid)));

    /* ===================================================================== */
    section('4. The financial position, and an order that would go over');

    const fin = await G(`/api/contracts/record/${cid}/financials`);
    ok('The financial position separates the awarded value, the approved variations and the current value',
      fin.status === 200 && near(fin.body.originalValue, 410000)
      && near(fin.body.approvedVariations, 23000) && near(fin.body.currentValue, 433000),
      `${fin.body?.originalValue} + ${fin.body?.approvedVariations} = ${fin.body?.currentValue}`);
    ok('…and counts the variations that made it up',
      n(fin.body.approvedVariationCount) === 2, String(fin.body.approvedVariationCount));

    /* An order against the contract, raised through the procurement module so the
       figure comes from the system of record rather than from this module. */
    const po = await P('/api/procurement/orders', {
      creditorId: civil.id, orderDate: today(),
      lines: [{ description: 'Progress claim 1, culvert works', quantity: 1, unitPrice: 180000, taxable: true }],
    });
    ok('A purchase order can be raised and linked to the contract', po.status < 300, `HTTP ${po.status}`);
    await db.query(`UPDATE property.purchase_order SET contract_id=$1 WHERE id=$2`, [cid, po.body.id]);
    const fin2 = await G(`/api/contracts/record/${cid}/financials`);
    ok('…and the contract then reports it as ordered, from purchase_order rather than from a total this module keeps',
      n(fin2.body.orderCount) === 1 && n(fin2.body.ordersRaised) > 0,
      `${fin2.body?.orderCount} order(s), ${fin2.body?.ordersRaised}`);

    const checkUnder = await G(`/api/contracts/record/${cid}/order-check?amount=100000`);
    ok('An order that fits inside the contract is not warned about',
      checkUnder.status === 200 && checkUnder.body.exceeds === false && checkUnder.body.warning === null,
      `headroom ${checkUnder.body?.headroom}`);
    const checkOver = await G(`/api/contracts/record/${cid}/order-check?amount=400000`);
    ok('F: an order that would take the contract over its value IS warned about, with the figures in the sentence',
      checkOver.body.exceeds === true && /over/i.test(checkOver.body.warning || '')
      && checkOver.body.warning.includes('433000.00'),
      (checkOver.body?.warning || '').slice(0, 150));
    ok('…and it is a WARNING rather than a refusal, because a council that is refused raises the order against no contract at all',
      checkOver.status === 200);

    /* ===================================================================== */
    section('5. Milestones have three outcomes, not a tick');

    const grants = (await G('/api/contracts/grants')).body || [];
    const m1 = await P('/api/contracts/milestones', {
      contractId: cid, kind: 'payment', name: 'Culvert in place and backfilled',
      dueDate: plus(40), value: 210000, grantAwardId: grants[0]?.id, claimDueDate: plus(55),
    });
    const m2 = await P('/api/contracts/milestones', {
      contractId: cid, kind: 'notification', name: 'Write to the contractor about the option year',
      detail: 'Sixty days notice either way, or the term extends by default.', dueDate: plus(10),
    });
    const m3 = await P('/api/contracts/milestones', { contractId: cid, kind: 'review', name: 'Superintendent review', dueDate: plus(20) });
    ok('Milestones, reviews and notification dates all go on the contract', m1.status < 300 && m2.status < 300 && m3.status < 300);
    ok('A milestone with no name is refused', (await P('/api/contracts/milestones', { contractId: cid })).status === 400);
    ok('A milestone cannot be waived without a reason, because somebody will ask why the contract was not held to it',
      (await P(`/api/contracts/milestones/${m3.body.id}/decide`, { state: 'waived' })).status === 400);
    ok('A state nothing recognises is refused',
      (await P(`/api/contracts/milestones/${m3.body.id}/decide`, { state: 'sort-of' })).status === 400);
    const missedRes = await P(`/api/contracts/milestones/${m3.body.id}/decide`, { state: 'missed' });
    const missedRow = (await G(`/api/contracts/record/${cid}`)).body.milestones.find((m) => m.id === m3.body.id);
    ok('A milestone can be MISSED, which is a fact about the contractor rather than a late tick',
      missedRes.status < 300 && missedRow?.state === 'missed',
      `HTTP ${missedRes.status} ${JSON.stringify(missedRes.body)} → ${JSON.stringify(missedRow)}`);

    ok('A grant-funded milestone cannot be claimed before it has been met',
      (await P(`/api/contracts/milestones/${m1.body.id}/claim`, {})).status === 400);
    const met = await P(`/api/contracts/milestones/${m1.body.id}/decide`, { state: 'met' });
    ok('…and marking it met SAYS it is now claimable, rather than leaving a council to notice',
      met.status < 300 && met.body.claimable === true);
    const claimed = await P(`/api/contracts/milestones/${m1.body.id}/claim`, {});
    ok('…and the claim to the funding body is recorded',
      claimed.status < 300 && near(claimed.body.claimedAmount, 210000), String(claimed.body?.claimedAmount));
    ok('…and it cannot be claimed twice',
      (await P(`/api/contracts/milestones/${m1.body.id}/claim`, {})).status === 400);
    ok('A milestone that is not grant funded has nobody to claim it from, and says so',
      /not funded by a grant/i.test((await P(`/api/contracts/milestones/${m2.body.id}/claim`, {})).body?.message || ''));
    const finClaims = await G(`/api/contracts/record/${cid}/financials`);
    ok('…and the financial position reports what has been claimed from funders',
      n(finClaims.body.claimsMade) === 1 && near(finClaims.body.claimedFromFunders, 210000),
      `${finClaims.body?.claimsMade} claim(s), ${finClaims.body?.claimedFromFunders}`);

    /* ===================================================================== */
    section('6. Retentions and guarantees: held, and given back');

    ok('A security of nothing is refused',
      (await P('/api/contracts/securities-save', { contractId: cid, kind: 'retention', amount: 0 })).status === 400);
    const ret = await P('/api/contracts/securities-save', {
      contractId: cid, kind: 'retention', reference: 'Retention, 5 per cent',
      amount: 20000, heldFrom: today(), releaseDue: plus(200),
    });
    const bg = await P('/api/contracts/securities-save', {
      contractId: cid, kind: 'bank_guarantee', reference: 'BG-990011', institution: 'Regional Australia Bank',
      amount: 41000, heldFrom: today(), releaseDue: plus(240), expiryDate: plus(210),
    });
    ok('Both can be recorded', ret.status < 300 && bg.status < 300);
    const held = await G('/api/contracts/securities');
    ok('The register says what the council is holding across every contract',
      held.status === 200 && n(held.body.totalHeld) >= 61000, `${held.body?.held?.length} item(s), ${held.body?.totalHeld}`);
    ok('…and NAMES the guarantee that expires on its own terms BEFORE the council is due to release it, which is the one case where doing nothing costs the council',
      (held.body.expiringBeforeRelease || []).some((s) => s.reference === 'BG-990011'),
      `${(held.body?.expiringBeforeRelease || []).length} such`);

    ok('Releasing more than is held is refused',
      (await P(`/api/contracts/securities/${ret.body.id}/release`, { amount: 30000 })).status === 400);
    const part = await P(`/api/contracts/securities/${ret.body.id}/release`, {
      amount: 10000, note: 'Half at practical completion', remainderDue: plus(400),
    });
    ok('A PART release leaves the remainder held, with its own release date',
      part.status < 300 && part.body.partial === true && near(part.body.stillHeld, 10000),
      `released ${part.body?.released}, still held ${part.body?.stillHeld}`);
    ok('…and what is held is still a simple sum over unreleased rows, rather than a part-released state to interpret',
      near(await val(`SELECT COALESCE(sum(amount),0) FROM property.contract_security
                       WHERE contract_id=$1 AND released_at IS NULL`, [cid]), 51000),
      String(await val(`SELECT COALESCE(sum(amount),0) FROM property.contract_security WHERE contract_id=$1 AND released_at IS NULL`, [cid])));
    const full = await P(`/api/contracts/securities/${ret.body.id}/release`, { note: 'Defects liability period expired' });
    ok('The rest can then be released in full', full.status < 300 && full.body.partial === false && near(full.body.released, 10000));
    ok('…and a released security cannot be released again',
      (await P(`/api/contracts/securities/${ret.body.id}/release`, {})).status === 400);
    ok('…nor edited, because the record of what was given back and when is not edited',
      (await P('/api/contracts/securities-save', { id: ret.body.id, amount: 1 })).status === 400);

    /* ===================================================================== */
    section('7. The communication log, and a non-compliance notice');

    ok('A communication with no subject is refused',
      (await P('/api/contracts/communications', { contractId: cid })).status === 400);
    const call = await P('/api/contracts/communications', {
      contractId: cid, kind: 'call', direction: 'out', withWhom: 'Site supervisor',
      subject: 'Programme for the week', detail: 'Agreed the pour would be Thursday.', officer: 'T. Oakes',
    });
    ok('An ordinary communication is logged', call.status < 300);
    const noticeNoDetail = await P('/api/contracts/communications', {
      contractId: cid, kind: 'notice', isNonCompliance: true, subject: 'Traffic control',
    });
    ok('A NON-COMPLIANCE NOTICE with no detail is refused, because that entry is the one read out at a dispute',
      noticeNoDetail.status === 400 && /detail|written down/i.test(noticeNoDetail.body?.message || ''),
      (noticeNoDetail.body?.message || '').slice(0, 110));
    const notice = await P('/api/contracts/communications', {
      contractId: cid, kind: 'notice', isNonCompliance: true, subject: 'Traffic control not as approved',
      detail: 'Signage on the southern approach did not match the approved plan on two occasions. Council requires '
        + 'written confirmation of corrective action.',
      responseDue: plus(5), officer: 'T. Oakes',
    });
    ok('…and one with the detail is recorded, as its own kind of thing rather than a category',
      notice.status < 300
      && (await G(`/api/contracts/record/${cid}`)).body.communications.find((m) => m.id === notice.body.id)?.isNonCompliance === true);
    ok('…and the register counts it as an open notice against the contract',
      n(((await G('/api/contracts/list')).body || []).find((r) => r.id === cid)?.noticesOpen) === 1);
    ok('Closing out a notice needs what the contractor did about it',
      (await P(`/api/contracts/communications/${notice.body.id}/resolve`, {})).status === 400);
    ok('…and then it is closed out, with the notice itself still on the record',
      (await P(`/api/contracts/communications/${notice.body.id}/resolve`, { note: 'Accredited person named and signage corrected.' })).status < 300
      && !!(await G(`/api/contracts/record/${cid}`)).body.communications.find((m) => m.id === notice.body.id)?.resolvedAt);
    ok('An ordinary note cannot be "closed out", because it was never a notice',
      (await P(`/api/contracts/communications/${call.body.id}/resolve`, { note: 'x' })).status === 404);

    /* ===================================================================== */
    section('8. Contractor compliance: expired, and never supplied');

    const compBefore = await G(`/api/contracts/compliance/${civil.id}?category=Construction`);
    ok('The demonstration contractor holds current certificates',
      compBefore.status === 200 && (compBefore.body.documents || []).length >= 3);
    ok('A compliance document with no expiry date is refused, because without one the product cannot tell a council the cover has lapsed',
      (await P('/api/contracts/compliance-docs', { creditorId: civil.id, name: 'No expiry' })).status === 400);

    const pli = reqs.find((r) => r.code === 'PLI');
    const wc = reqs.find((r) => r.code === 'WC');
    const hire = creditors.find((c) => /Northern Tablelands/.test(c.name));
    const hireComp = await G(`/api/contracts/compliance/${hire.id}?category=Plant hire`);
    ok('A contractor with NO workers compensation document at all is reported as MISSING it, which a report over held documents could never see',
      (hireComp.body.missing || []).some((m) => m.code === 'WC'),
      (hireComp.body?.missing || []).map((m) => m.code).join(', '));
    ok('…and that makes them not compliant', hireComp.body.compliant === false, (hireComp.body?.reasons || []).join('; '));
    const legalComp = await G(`/api/contracts/compliance/${legal.id}?category=Professional services`);
    ok('A contractor whose professional indemnity EXPIRED is reported as expired, with the date in the sentence',
      (legalComp.body.expired || []).some((d) => d.requirementCode === 'PI')
      && (legalComp.body.reasons || []).some((r) => /expired on/.test(r)),
      (legalComp.body?.reasons || []).join('; '));

    const reg = await G('/api/contracts/compliance?problemsOnly=true');
    ok('The compliance register finds every engaged contractor with a problem, in one query rather than one per supplier',
      reg.status === 200 && n(reg.body.notCompliant) >= 2,
      `${reg.body?.total} engaged, ${reg.body?.notCompliant} not compliant, ${reg.body?.expiringSoon} expiring soon`);

    const engage = await G(`/api/contracts/engagement-check/${legal.id}`);
    ok('The engagement check answers "may this contractor be engaged or paid" with the reasons attached',
      engage.status === 200 && engage.body.compliant === false && (engage.body.reasons || []).length > 0,
      (engage.body?.message || '').slice(0, 120));
    ok('…and it does NOT block while the council has left the setting off, which is the safer default',
      engage.body.blocked === false);
    await P('/api/contracts/settings', { complianceBlocksOrders: true });
    const engageBlocked = await G(`/api/contracts/engagement-check/${legal.id}`);
    ok('…and it DOES block once a council turns that on, saying the order cannot be raised until the certificate is supplied',
      engageBlocked.body.blocked === true && /cannot be raised/i.test(engageBlocked.body.message || ''),
      (engageBlocked.body?.message || '').slice(0, 140));
    await P('/api/contracts/settings', { complianceBlocksOrders: false });
    ok('A compliant contractor is cleared', (await G(`/api/contracts/engagement-check/${civil.id}?category=Construction`)).body.compliant === true);

    const renewal = await P('/api/contracts/compliance-docs', {
      creditorId: legal.id, requirementId: reqs.find((r) => r.code === 'PI').id,
      name: 'Professional indemnity, $10 million', reference: 'PI-120884-R', issuer: 'Lawcover',
      issuedDate: today(), expiryDate: plus(365), coverAmount: 10000000,
    });
    ok('A renewal can be logged', renewal.status < 300);
    ok('…and it SUPERSEDES the certificate it replaces rather than overwriting it, because "were they covered in March" is asked after an incident',
      n(await val(`SELECT count(*) FROM property.contractor_compliance_doc
                    WHERE creditor_id=$1 AND superseded_by IS NOT NULL`, [legal.id])) === 1);
    const legalAgain = await G(`/api/contracts/engagement-check/${legal.id}?category=Professional services`);
    ok('…and the EXPIRED professional indemnity is no longer among the reasons',
      !(legalAgain.body.reasons || []).some((r) => /indemnity/i.test(r)),
      (legalAgain.body?.reasons || []).join('; '));
    /* And they are still not compliant, for a DIFFERENT reason: this legal panel
       has never supplied a workers compensation document, which is mandatory on
       every contract. That is the product being right rather than the renewal
       failing, and it is worth asserting that the two reasons are kept apart. */
    ok('…while the workers compensation document they have never supplied still makes them not compliant, which is a different question with its own sentence',
      legalAgain.body.compliant === false
      && (legalAgain.body.reasons || []).some((r) => /Workers compensation has never been supplied/i.test(r)),
      (legalAgain.body?.reasons || []).join('; '));
    ok('…while the superseded certificate is still in the table, which is what makes the question answerable',
      n(await val(`SELECT count(*) FROM property.contractor_compliance_doc WHERE creditor_id=$1`, [legal.id])) >= 3);

    /* ===================================================================== */
    section('9. A performance comment is not sent to a caller who may not see it');

    const scored = await P('/api/contracts/performance', {
      creditorId: civil.id, contractId: cid, periodEnd: today(),
      quality: 4, timeliness: 3, safety: 2, costControl: 4, communication: 5,
      wouldEngageAgain: true,
      comment: 'Good work but traffic control has needed chasing twice, and the site supervisor is the weak link.',
    });
    ok('A contractor can be scored, and the overall is computed from the criteria that were scored',
      scored.status < 300 && near(scored.body.overall, 3.6), String(scored.body?.overall));
    ok('A score outside 1 to 5 is refused',
      (await P('/api/contracts/performance', { creditorId: civil.id, quality: 7 })).status === 400);
    ok('A performance record with nothing scored on it is refused, because it says nothing',
      (await P('/api/contracts/performance', { creditorId: civil.id })).status === 400);

    const perfFull = (await G(`/api/contracts/performance?contractId=${cid}`)).body || [];
    ok('A caller holding the performance permission gets the comment',
      perfFull.length === 1 && /weak link/.test(perfFull[0].comment || ''),
      `${perfFull.length} record(s)`);

    const officer = await mkUser('ct_officer', 'Contracttest contract officer',
      ['contracts.view', 'contracts.edit', 'contracts.vary']);
    const reader = await mkUser('ct_reader', 'Contracttest reader', ['contracts.view']);
    ok('Both test users were created', !!officer && !!reader);
    const asOfficerRead = await G(`/api/contracts/record/${cid}`, officer);
    const perfForOfficer = (asOfficerRead.body?.performance || [])[0];
    ok('A contract officer WITHOUT the performance permission can read the contract and the scores',
      asOfficerRead.status === 200 && near(perfForOfficer?.overall, 3.6), String(perfForOfficer?.overall));
    ok('…and the COMMENT is not in the response at all, rather than hidden on screen',
      perfForOfficer && perfForOfficer.comment === undefined && perfForOfficer.commentWithheld === true,
      JSON.stringify(perfForOfficer || {}).slice(0, 160));
    ok('…and the response SAYS a comment exists and why it is not shown, rather than looking like there was none',
      /performance permission/i.test(perfForOfficer?.commentWhy || ''), String(perfForOfficer?.commentWhy));
    ok('…and the performance screen itself is refused outright to that officer',
      (await G('/api/contracts/performance', officer)).status === 403
      && (await G('/api/contracts/performance/summary', officer)).status === 403);
    ok('…and they may not write one either',
      (await P('/api/contracts/performance', { creditorId: civil.id, quality: 3 }, officer)).status === 403);
    const summaryScores = (await G('/api/contracts/performance/summary')).body || [];
    ok('The scorecard averages each contractor and counts the notices they have ever been sent',
      summaryScores.some((r) => r.creditorId === civil.id && n(r.noticesEver) >= 1),
      summaryScores.map((r) => `${r.name}=${r.averageOverall}/${r.noticesEver}`).join(', '));

    /* ===================================================================== */
    section('10. Lessons learned');

    ok('A lesson with no title is refused', (await P('/api/contracts/lessons', { contractId: cid })).status === 400);
    const noChange = await P('/api/contracts/lessons', { contractId: cid, title: 'It went badly' });
    ok('…and one that does not say what to do differently is refused, because an account with no change attached is a complaint',
      noChange.status === 400 && /differently|complaint/i.test(noChange.body?.message || ''),
      (noChange.body?.message || '').slice(0, 110));
    const lesson = await P('/api/contracts/lessons', {
      contractId: cid, category: 'scope', title: 'Scour was not investigated before the contract went out',
      whatHappened: 'Scour found on the downstream side during excavation, variation of 11 per cent.',
      whatToChange: 'Include a provisional sum for scour protection on culvert replacements rather than leaving it to a variation.',
      changesTemplate: true,
    });
    ok('A lesson is recorded against the contract AND its type, so the next person writing one of these reads it',
      lesson.status < 300
      && ((await G(`/api/contracts/lessons?contractTypeId=${constType.id}`)).body || []).some((l) => l.id === lesson.body.id));
    ok('…and it can be found by searching the text rather than only by the contract it came from',
      ((await G('/api/contracts/lessons?q=provisional')).body || []).some((l) => l.id === lesson.body.id));
    ok('…and a lesson that should change the council\'s wording is FLAGGED for somebody to act on, because the product cannot rewrite a contract',
      ((await G('/api/contracts/lessons')).body || []).find((l) => l.id === lesson.body.id)?.changesTemplate === true);

    /* ===================================================================== */
    section('11. Closure refuses with every reason at once');

    const before = await G(`/api/contracts/record/${cid}`);
    ok('The contract knows it cannot be closed, and says why, before anybody presses the button',
      before.body.canClose === false && before.body.closureBlockers.length >= 3,
      `${before.body?.closureBlockers?.length} blocker(s)`);
    ok('…and the securities still held are among the reasons, which is the obligation most often missed',
      before.body.closureBlockers.some((b) => /security still held/i.test(b)),
      before.body.closureBlockers.filter((b) => /security/i.test(b)).join('; '));
    ok('…and so is every required closure item nobody has ticked',
      before.body.closureBlockers.some((b) => /^Closure check outstanding/.test(b)));
    ok('…and a milestone left pending, because a pending milestone on a closed contract is a question nobody can answer',
      before.body.closureBlockers.some((b) => /milestone still pending/i.test(b)));
    const refused = await P(`/api/contracts/record/${cid}/close`, {});
    ok('Closing it is REFUSED, with every reason in the one message rather than one trip each',
      refused.status === 400 && (refused.body?.message || '').split('\n').length >= 4,
      (refused.body?.message || '').split('\n')[0]);

    const forcedNoReason = await P(`/api/contracts/record/${cid}/close`, { force: true });
    ok('Forcing it without a reason is refused, because the record is what somebody reads when they find the retention still held',
      forcedNoReason.status === 400 && /reason/i.test(forcedNoReason.body?.message || ''));

    /* Now clear the blockers properly, which is what the module is for. */
    const full2 = await G(`/api/contracts/record/${cid}`);
    for (const i of full2.body.closureChecklist.filter((x) => x.isRequired && !x.isDone)) {
      await P('/api/contracts/checklist', { id: i.id, isDone: true });
    }
    for (const m of full2.body.milestones.filter((x) => x.state === 'pending')) {
      await P(`/api/contracts/milestones/${m.id}/decide`, { state: 'waived', note: 'Not reached before the works finished.' });
    }
    for (const sec of full2.body.securities.filter((x) => !x.releasedAt)) {
      await P(`/api/contracts/securities/${sec.id}/release`, { note: 'Returned at final completion' });
    }
    const ready = await G(`/api/contracts/record/${cid}`);
    ok('With every item worked through, the contract says it CAN be closed',
      ready.body.canClose === true, JSON.stringify(ready.body.closureBlockers));
    const closed = await P(`/api/contracts/record/${cid}/close`, { note: 'Final account agreed, defects rectified.' });
    ok('…and it closes', closed.status < 300 && closed.body.closed === true, JSON.stringify(closed.body).slice(0, 200));
    ok('…and the records officer is NOT silently skipped: with no address set the product says nobody was told',
      closed.body.recordsNotified === false && /records officer address/i.test(closed.body.recordsNotice || ''),
      (closed.body?.recordsNotice || '').slice(0, 120));
    await P('/api/contracts/settings', { recordsNotifyEmail: 'records@demo.council.nsw.gov.au' });
    const renotified = await P(`/api/contracts/record/${cid}/notify-records`, {});
    ok('…and once the address is set the notice can be sent, which is what the requirement asks for',
      renotified.status < 300 && (renotified.body.sent === true || /could not be sent/i.test(renotified.body.message || '')),
      (renotified.body?.message || '').slice(0, 120));
    ok('A closed contract is not edited, and the refusal says it is the record of what happened',
      (await P('/api/contracts/save', { id: cid, title: 'Renamed after the fact' })).status === 400);
    ok('…nor varied', (await P('/api/contracts/variations', { contractId: cid, title: 'Too late', description: 'x', valueChange: 1 })).status === 400);
    ok('…nor closed twice', (await P(`/api/contracts/record/${cid}/close`, {})).status === 400);
    ok('…and it drops out of the open register but is still there when closed ones are asked for',
      !((await G('/api/contracts/list')).body || []).some((r) => r.id === cid)
      && ((await G('/api/contracts/list?includeClosed=true')).body || []).some((r) => r.id === cid));
    ok('A contract that is not closed has nothing to archive, and says so',
      /not closed/i.test((await P(`/api/contracts/record/${(await G('/api/contracts/list')).body[0].id}/notify-records`, {})).body?.message || ''));

    /* ===================================================================== */
    section('12. The contract summary document');

    const summary = await G(`/api/contracts/record/${cid}/print`);
    ok('The summary comes back', summary.status === 200 && summary.text.length > 2000,
      `HTTP ${summary.status}, ${summary.text.length} bytes: ${summary.text.slice(0, 160)}`);
    for (const heading of ['The contract', 'Financial position', 'Variations',
      'Milestones, reviews and deliverables', 'Securities held', 'Communication log',
      'Planning checklist', 'Closure checklist', 'Contractor performance', 'Lessons learned',
      'Audit trail']) {
      ok(`…and it carries the "${heading}" section`, summary.text.includes(`>${heading}<`));
    }
    ok('…and the audit trail in it has real entries with real names, which is the fixed trail the trigger writes',
      (summary.text.match(/<tr>/g) || []).length > 30 && summary.text.includes('Gloria'),
      `${(summary.text.match(/<tr>/g) || []).length} rows`);
    ok('…and it shows the awarded value AND the current value, which is the whole point of the module',
      summary.text.includes('Original awarded value') && summary.text.includes('Current contract value'));
    const summaryAsOfficer = await G(`/api/contracts/record/${cid}/print`, officer);
    ok('…and the summary produced for an officer without the performance permission says a comment was left out rather than printing it',
      summaryAsOfficer.status === 200 && !/weak link/.test(summaryAsOfficer.text)
      && /not included/.test(summaryAsOfficer.text));

    /* ===================================================================== */
    section('13. The permissions, and the module switch');

    ok('A reader may read the register and the compliance list',
      (await G('/api/contracts/list', reader)).status === 200
      && (await G('/api/contracts/compliance', reader)).status === 200);
    ok('…and may NOT create or edit a contract',
      (await P('/api/contracts/save', { title: 'Not allowed' }, reader)).status === 403);
    ok('A contract officer may draft a variation and submit it', await (async () => {
      const open = (await G('/api/contracts/list')).body[0];
      const v = await P('/api/contracts/variations', {
        contractId: open.id, title: 'Officer draft', description: 'Something the officer can do.', valueChange: 1000,
      }, officer);
      return v.status < 300;
    })());
    ok('…and may NOT change the types, the checklists or the compliance list, which decide what every contract is held to',
      (await P('/api/contracts/types', { code: 'NOPE', name: 'Nope' }, officer)).status === 403
      && (await P('/api/contracts/requirements', { code: 'NOPE', name: 'Nope' }, officer)).status === 403
      && (await P('/api/contracts/settings', { defaultNoticeDays: 1 }, officer)).status === 403);
    ok('A reader may NOT release a retention, because that hands money back',
      (await P(`/api/contracts/securities/${bg.body.id}/release`, {}, reader)).status === 403);
    ok('Nobody reaches the module without a contracts permission',
      (await G('/api/contracts/list', await mkUser('ct_outsider', 'Contracttest outsider', ['property.view']))).status === 403);

    const settings = await G('/api/contracts/settings');
    ok('The settings say how long before a date the owner is told, and how far an order may go over',
      settings.status === 200 && n(settings.body.defaultNoticeDays) > 0 && settings.body.poTolerancePercent != null,
      `${settings.body?.defaultNoticeDays} days, ${settings.body?.poTolerancePercent}% tolerance`);
    const savedSettings = await P('/api/contracts/settings', { defaultNoticeDays: 120, poTolerancePercent: 5 });
    ok('…and they can be changed, read back on the saving transaction rather than assumed',
      savedSettings.status < 300 && n(savedSettings.body.defaultNoticeDays) === 120
      && near(savedSettings.body.poTolerancePercent, 5));
    ok('A negative tolerance is refused', (await P('/api/contracts/settings', { poTolerancePercent: -2 })).status === 400);
    ok('…and the tolerance is actually applied: an order 4 per cent over is no longer a warning', await (async () => {
      const open = (await G('/api/contracts/list')).body.find((r) => n(r.currentValue) > 0);
      const over = n(open.currentValue) * 1.03;
      const chk = await G(`/api/contracts/record/${open.id}/order-check?amount=${Math.round(over)}`);
      return chk.body.exceeds === false && near(chk.body.tolerancePercent, 5);
    })());

    const dash = await G('/api/contracts/dashboard');
    ok('The dashboard answers with what a contract officer and a director both need',
      dash.status === 200 && n(dash.body.open) >= 1 && dash.body.variationsPending !== undefined
      && dash.body.securitiesHeld !== undefined && dash.body.contractorsNotCompliant !== undefined,
      `${dash.body?.open} open, ${dash.body?.expiring} expiring, ${dash.body?.contractorsNotCompliant} contractor(s) not compliant`);
    ok('…and names the contracts whose owner is me, which is what "role-based dashboard" means here',
      Array.isArray(dash.body.mineList));
    ok('…and the ones with no owner and no type, because both make the module silent',
      dash.body.noOwner !== undefined && dash.body.noType !== undefined,
      `${dash.body?.noOwner} with no owner, ${dash.body?.noType} with no type`);
    const regCsv = await G('/api/contracts/register.csv?includeClosed=true');
    ok('The register downloads as a file, with the awarded value and the variations as separate columns',
      regCsv.status === 200 && /Awarded value,Approved variations,Current value/.test(regCsv.text),
      `${regCsv.text.split('\n').length} line(s)`);

    const sw = await PATCH('/api/config/modules', { staff: { contracts: false }, resident: {} });
    ok('Contract management can be switched off', sw.status < 300, `HTTP ${sw.status}`);
    const offRead = await G('/api/contracts/list');
    ok('…and every route in the module answers 403 rather than an empty register', offRead.status === 403);
    ok('…and the refusal NAMES the module, so an officer knows it is a switch rather than a permission',
      /contract/i.test(offRead.body?.message || ''), (offRead.body?.message || '').slice(0, 120));
    ok('…and the STATUTORY REGISTER is still there in procurement, publishable, because switching off the management of a contract cannot switch off a disclosure the Act requires',
      (await G('/api/procurement/contracts')).status === 200,
      `${((await G('/api/procurement/contracts')).body || []).length} contract(s) still in the register`);
    await PATCH('/api/config/modules', { staff: {}, resident: {}, placement: {} });
    ok('…and switching it back on brings everything back where it was',
      (await G('/api/contracts/list?includeClosed=true')).status === 200);

    /* ===================================================================== */
    section('14. Every change carries the name of whoever made it');

    const unattributed = await db.query(
      `SELECT entity_table, count(*)::int AS n FROM audit.audit_log
        WHERE changed_at > $1 AND changed_by IS NULL
          AND (entity_table LIKE 'contract%' OR entity_table LIKE 'contractor%'
               OR entity_table = 'compliance_requirement' OR entity_table = 'procurement_contract')
        GROUP BY 1`, [started]);
    ok('No contract change was recorded with nobody\'s name against it',
      unattributed.rows.length === 0, unattributed.rows.map((r) => `${r.entity_table}×${r.n}`).join(', '));
    ok('…and the audited contract tables really were written to, so the check above is not passing on an empty set',
      n(await val(`SELECT count(DISTINCT entity_table) FROM audit.audit_log
                    WHERE entity_table LIKE 'contract%' OR entity_table LIKE 'contractor%'`)) >= 6,
      String(await val(`SELECT string_agg(DISTINCT entity_table, ', ') FROM audit.audit_log
                         WHERE entity_table LIKE 'contract%' OR entity_table LIKE 'contractor%'`)));
    ok('…and the trail over a variation records the approval as well as the drafting, which is what a fixed audit trail of approvals means',
      n(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='contract_variation'`)) >= 6,
      String(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='contract_variation'`)));

    /* ===================================================================== */
    section('15. Nothing in contract management is left unclassified for a resident erasure');

    const customer = await row(`SELECT id FROM property.customer WHERE kind='person' ORDER BY customer_number LIMIT 1`);
    const erasure = await G(`/api/privacy/preview/${customer.id}`);
    ok('The erasure preview answers', erasure.status === 200, `HTTP ${erasure.status}`);
    const integrity = erasure.body?.planIntegrity || {};
    ok('No contract table references a customer without being classified in the erasure plan',
      Array.isArray(integrity.unclassified) && integrity.unclassified.length === 0,
      JSON.stringify(integrity.unclassified || []).slice(0, 200));
    ok('…and no contract table holds personal information without somebody having decided about it',
      Array.isArray(integrity.unregistered) && integrity.unregistered.length === 0,
      JSON.stringify(integrity.unregistered || []).slice(0, 200));
    const census = (erasure.body?.personalDataRegister || [])
      .filter((t) => t.entity === 'property.procurement_contract' || t.entity === 'property.contract_settings');
    ok('…and both of the tables the census finds carry a reason, not a blank',
      census.length === 2 && census.every((t) => t.disposition !== 'UNCLASSIFIED' && (t.reason || '').length > 40),
      census.map((t) => `${t.entity}=${t.disposition}`).join(', '));
    ok('The contracts register is classified as NOT PERSONAL, because a contract is an agreement with a business and the register is a disclosure the GIPA Act requires',
      census.every((t) => t.disposition === 'not_personal'),
      census.map((t) => `${t.entity}=${t.disposition}`).join(', '));
  } catch (e) {
    console.error('\nA check threw an error:', e.stack || e.message); fail++;
  } finally {
    await db.end().catch(() => {});
  }

  console.log(`\n==================================================`);
  console.log(`  CONTRACT MANAGEMENT RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  A contract\'s value is a calculation, and nothing closes over an obligation nobody met.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Contract self-test could not run:', e.stack || e.message); process.exit(2); });
