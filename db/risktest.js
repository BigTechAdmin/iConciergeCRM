/* =============================================================================
 * LGERP RISK REGISTER SELF-TEST (WP09.03; migration 0430)
 *
 *   GET    /api/risks
 *   GET    /api/risks/matrix
 *   GET    /api/risks/appetite
 *   POST   /api/risks/appetite
 *   GET    /api/risks/:id
 *   POST   /api/risks
 *   POST   /api/risks/:id/treatments
 *   POST   /api/risks/treatments/:tid
 *   POST   /api/risks/:id/review
 *   POST   /api/risks/:id/close
 *   POST   /api/risks/:id/reopen
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_risktest';
const PORT = 4309;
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
  console.log('LGERP risk register self-test, building a throwaway test database…');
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
    const val = async (q, p = []) => { const x = (await tdb.query(q, p)).rows[0]; return x ? Object.values(x)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const P = (p, b, t = gloria) => api('POST', p, b, t), G = (p, t = gloria) => api('GET', p, null, t);
    const mkUser = async (username, permissions) => {
      const role = (await P('/api/roles', { name: `Role ${username}`, permissions })).body?.id;
      await P('/api/users', { username, password: 'copper-kettle-marigold-4', displayName: username, roleId: role, mustChangePassword: false });
      return (await api('POST', '/api/auth/login', { username, password: 'copper-kettle-marigold-4' })).body?.token;
    };
    const today = new Date().toISOString().slice(0, 10);
    const addD = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
    const unit = await val(`SELECT id FROM property.org_unit ORDER BY name LIMIT 1`);
    const me = await val(`SELECT id FROM platform.app_user WHERE username='gloria'`);

    section('1. Identify and assess (AS ISO 31000)');
    let r = await P('/api/risks', { category: 'financial', inherentLikelihood: 3, inherentConsequence: 3 });
    ok('A risk needs a title', r.status === 400, msgOf(r));
    r = await P('/api/risks', { title: 'X', category: 'gossip', inherentLikelihood: 3, inherentConsequence: 3 });
    ok('A category that is not one is refused', r.status === 400, msgOf(r));
    r = await P('/api/risks', { title: 'X', category: 'financial', inherentLikelihood: 6, inherentConsequence: 3 });
    ok('A likelihood outside 1 to 5 is refused', r.status === 400, msgOf(r));
    r = await P('/api/risks', { title: 'X', category: 'financial', inherentLikelihood: 2, inherentConsequence: 2, residualLikelihood: 4, residualConsequence: 4 });
    ok('A risk cannot rate higher with its controls than without them', r.status === 400, msgOf(r));
    r = await P('/api/risks', { title: 'X', category: 'financial', inherentLikelihood: 2, inherentConsequence: 2, targetLikelihood: 1 });
    ok('A target needs both halves', r.status === 400, msgOf(r));
    const cyber = await P('/api/risks', {
      title: 'A ransomware attack takes the corporate systems offline', category: 'technology', riskLevel: 'organisational', orgUnitId: unit, ownerUserId: me,
      causes: 'Phishing; unpatched systems', consequences: 'Services unavailable for days; data exposed',
      inherentLikelihood: 4, inherentConsequence: 5, existingControls: 'Backups, filtering, training', controlEffectiveness: 'partly_effective',
      residualLikelihood: 3, residualConsequence: 5, targetLikelihood: 2, targetConsequence: 4, reviewMonths: 3,
    });
    ok('A risk is recorded with its causes, consequences, owner, and its rating before controls, with them and as targeted', cyber.status < 300 && /^RSK/.test(cyber.body?.riskNumber || ''), JSON.stringify(cyber.body));
    let k = (await G(`/api/risks/${cyber.body.id}`)).body;
    ok('The ratings are the product of likelihood and consequence, banded on the matrix',
      k.inherentRating === 20 && k.inherentBand === 'extreme' && k.residualRating === 15 && k.residualBand === 'extreme' && k.targetBand === 'medium',
      `${k.inherentRating} ${k.inherentBand}, ${k.residualRating} ${k.residualBand}, target ${k.targetBand}`);
    ok('…and the first review falls a cycle on', k.nextReviewOn > today && k.nextReviewOn <= addD(today, 93), k.nextReviewOn);
    const pool = await P('/api/risks', { title: 'Pool chemical store leaks', category: 'whs', inherentLikelihood: 2, inherentConsequence: 4, residualLikelihood: 1, residualConsequence: 4 });
    ok('A second, operational risk', pool.status < 300);

    section('2. Appetite');
    ok('Until the council sets an appetite, no risk is called above it', (await G('/api/risks')).body.every((x) => x.aboveAppetite === false && x.appetite === null));
    r = await P('/api/risks/appetite', { category: 'technology', maxBand: 'fearless' });
    ok('An appetite must be one of the bands', r.status === 400, msgOf(r));
    r = await P('/api/risks/appetite', { category: 'technology', maxBand: 'medium', statement: 'Low tolerance for loss of service' });
    ok('The council sets its appetite for a category', r.status < 300);
    ok('…and the appetite list shows every category, set or not', (await G('/api/risks/appetite')).body.length === 10 && (await G('/api/risks/appetite')).body.find((a) => a.category === 'technology').maxBand === 'medium');
    { const o = await G('/api/risks/owners'); ok('the owners list gives the active staff a risk can be given to', o.status === 200 && Array.isArray(o.body) && o.body.length > 0 && o.body.every((u) => u.id && 'displayName' in u)); }
    let list = (await G('/api/risks')).body;
    ok('A risk whose residual band is above the appetite for its category is drawn out', list.find((x) => x.id === cyber.body.id)?.aboveAppetite === true && list.find((x) => x.id === pool.body.id)?.aboveAppetite === false);
    ok('…and the needs attention view lists it', ((await G('/api/risks?attention=true')).body || []).some((x) => x.id === cyber.body.id));

    section('3. Treat');
    r = await P(`/api/risks/${cyber.body.id}/treatments`, { dueOn: addD(today, 30) });
    ok('A treatment needs an action', r.status === 400);
    const t1 = await P(`/api/risks/${cyber.body.id}/treatments`, { action: 'Multi-factor sign-in for every account', ownerUserId: me, dueOn: addD(today, -3) });
    const t2 = await P(`/api/risks/${cyber.body.id}/treatments`, { action: 'Test restoring from backup each quarter', dueOn: addD(today, 60) });
    ok('Treatments are added with an owner and a due date', t1.status < 300 && t2.status < 300);
    k = (await G(`/api/risks/${cyber.body.id}`)).body;
    ok('A treatment past its due date is overdue, and counted on the risk', k.treatments.find((x) => x.id === t1.body.id)?.overdue === true && k.overdueTreatments === 1 && k.openTreatments === 2);
    r = await P(`/api/risks/treatments/${t2.body.id}`, { status: 'cancelled' });
    ok('Cancelling a treatment needs a reason', r.status === 400, msgOf(r));
    r = await P(`/api/risks/treatments/${t1.body.id}`, { status: 'done' });
    ok('A treatment is completed, dated today unless another date is given', r.status < 300 && (await val(`SELECT completed_on::text FROM property.risk_treatment WHERE id=$1`, [t1.body.id])) === today);

    section('4. Monitor: reviews and the heat map');
    r = await P(`/api/risks/${cyber.body.id}/review`, { residualLikelihood: 2, residualConsequence: 5 });
    ok('A review needs what it found', r.status === 400, msgOf(r));
    r = await P(`/api/risks/${cyber.body.id}/review`, { residualLikelihood: 2, residualConsequence: 5, comment: 'x', reviewedOn: addD(today, 5) });
    ok('A review cannot be dated in the future', r.status === 400);
    r = await P(`/api/risks/${cyber.body.id}/review`, { residualLikelihood: 2, residualConsequence: 4, controlEffectiveness: 'effective', comment: 'MFA in place across the organisation' });
    ok('A review records the rating it found and sets the next review a cycle on', r.status < 300 && r.body.residualBand === 'medium' && r.body.nextReviewOn > today, JSON.stringify(r.body));
    k = (await G(`/api/risks/${cyber.body.id}`)).body;
    ok('…the risk takes the reviewed rating, and is now within the appetite', k.residualRating === 8 && k.aboveAppetite === false && k.controlEffectiveness === 'effective');
    ok('…and the review history keeps what each review found', k.reviews.length === 1 && k.reviews[0].band === 'medium' && /MFA/.test(k.reviews[0].comment));
    await tdb.query(`UPDATE property.risk SET next_review_on=$2::date WHERE id=$1`, [pool.body.id, addD(today, -1)]);
    ok('A risk past its review date is overdue', ((await G('/api/risks')).body || []).find((x) => x.id === pool.body.id)?.reviewOverdue === true);
    const m = (await G('/api/risks/matrix')).body;
    const cell = (l, c) => m.cells.find((x) => x.likelihood === l && x.consequence === c);
    ok('The heat map places each open risk by its residual likelihood and consequence', m.cells.length === 25 && cell(2, 4).count >= 1 && cell(1, 4).count >= 1 && cell(2, 4).band === 'medium' && cell(5, 5).band === 'extreme');
    ok('…and counts by band, above appetite and overdue reviews', m.open === 2 && m.byBand.medium === 1 && m.byBand.low === 1 && m.reviewOverdue === 1, JSON.stringify({ o: m.open, b: m.byBand, r: m.reviewOverdue }));

    section('5. Close and reopen');
    r = await P(`/api/risks/${pool.body.id}/close`, {});
    ok('Closing a risk needs a reason', r.status === 400);
    r = await P(`/api/risks/${pool.body.id}/close`, { reason: 'The pool has been decommissioned' });
    ok('A risk is closed with its reason, and leaves the open register', r.status < 300 && !((await G('/api/risks')).body || []).some((x) => x.id === pool.body.id) && ((await G('/api/risks?status=closed')).body || []).some((x) => x.id === pool.body.id));
    ok('A closed risk takes no new treatment or review', (await P(`/api/risks/${pool.body.id}/treatments`, { action: 'x' })).status === 400 && (await P(`/api/risks/${pool.body.id}/review`, { residualLikelihood: 1, residualConsequence: 1, comment: 'x' })).status === 400);
    r = await P(`/api/risks/${pool.body.id}/reopen`, { reason: 'Pool recommissioned for summer' });
    ok('Reopening needs a reason, and is recorded in the review history', r.status < 300 && ((await G(`/api/risks/${pool.body.id}`)).body.reviews || []).some((v) => /Reopened/.test(v.comment)));

    section('6. Who can see and change it');
    const reader = await mkUser('riskreader', ['people.view']);
    const finance = await mkUser('riskfinance', ['finance.view']);
    ok('Someone who can read People can read the register', (await G('/api/risks', reader)).status === 200);
    ok('…but not change it', (await P('/api/risks', { title: 'X', category: 'financial', inherentLikelihood: 1, inherentConsequence: 1 }, reader)).status === 403
      && (await P(`/api/risks/${cyber.body.id}/review`, { residualLikelihood: 1, residualConsequence: 1, comment: 'x' }, reader)).status === 403);
    ok('Someone without the People module sees none of it', (await G('/api/risks', finance)).status === 403);
    const res = await api('POST', '/api/portal/register', { email: 'risk.resident@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Rae', lastName: 'Resident' });
    ok('A resident cannot reach it', !!res.body?.token && (await G('/api/risks', res.body.token)).status === 401);
    ok('Every change is in the audit trail', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_schema='property' AND entity_table IN ('risk','risk_treatment','risk_review','risk_appetite')`)) >= 8);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  RISK REGISTER RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
