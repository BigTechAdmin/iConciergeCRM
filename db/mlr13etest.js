/* =============================================================================
 * LGERP: the Market Leadership Requirements, fourth delivery (build 13e).
 *
 *   1. AI governance (ML-44): the AI use register, a review of each use, where
 *      the provider keeps the data and the switch that sends nothing unless it
 *      is Australia, and triage accuracy from the officers' own decisions.
 *   2. A one hour recovery point (ML-43): what the database says about
 *      continuous archiving, on System Health, and the script that turns it on.
 *   3. The load test harness (ML-40), run at a small size to prove it works,
 *      and the index the full size run asked for.
 *   4. The sidebar logo and the form fields (Gloria, 13 November): any logo
 *      drawn in a fixed slot, and the form field class not redefined.
 *   5. Ask iConcierge and the wording.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr13e-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr13etest';
const PORT = 4396;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'apps', 'web', 'src');
const API = path.join(ROOT, 'apps', 'api', 'src');
const MOB = path.join(ROOT, 'apps', 'mobile', 'src');
const MOB2 = path.join(ROOT, 'apps', 'MobileApp', 'src');
const read = (p) => fs.readFileSync(p, 'utf8');
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok, extra = {}) {
  const headers = { ...H, ...extra }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);


let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP Market Leadership 13e self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false',
      LGERP_SECRET_KEY_FILE: KEYRING, AGENCY_DISPATCH: 'false', TRANSCRIPT_POLL: 'false' }, stdio: process.env.MLR_DEBUG ? 'inherit' : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const login = async (u, p) => (await api('POST', '/api/auth/login', { username: u, password: p })).body?.token;
    const staff = await login('gloria', 'lgerp');
    const nadia = await login('nadia', 'lgerp');
    const mai = await login('mai', 'lgerp');
    ok('The administrator signs in', !!staff);
    const P = (p, b, t = staff) => api('POST', p, b, t);
    const G = (p, t = staff) => api('GET', p, null, t);
    const PUT = (p, b, t = staff) => api('PUT', p, b, t);

    section('1. AI governance (ML-44)');
    const AG = '/api/ai/governance'; // GET /api/ai/governance, the register
    {
      const r0 = await G(AG);
      ok('The AI use register lists every place AI is used', r0.status === 200 && r0.body.uses.length >= 8 && ['triage', 'resident_intake', 'minutes_draft', 'staff_assist'].every((k) => r0.body.uses.some((u) => u.key === k)), msgOf(r0));
      ok('…each saying what is sent and how a person checks what comes back', r0.body.uses.every((u) => u.sent.length > 20 && u.humanReview.length > 20));
      ok('…with no provider, it says every feature works without one, and nothing is in use', /No AI provider is set up/.test(r0.body.provider.text) && r0.body.uses.every((u) => !u.active));
      ok('…and every use shows its review as due', r0.body.uses.every((u) => u.reviewDue));
      const noName = await P(`${AG}/uses/triage/review`, { reviewedOn: '2026-11-01', risk: 'low' });
      ok('A review without the reviewer\'s name is refused in a sentence', noName.status === 400 && /name of the person/.test(msgOf(noName)));
      const badRisk = await P(`${AG}/uses/triage/review`, { reviewedName: 'Ari Audit', reviewedOn: '2026-11-01', risk: 'extreme' });
      ok('…and a risk that is not low, medium or high', badRisk.status === 400 && /low, medium or high/.test(msgOf(badRisk)));
      const nope = await P(`${AG}/uses/mind_reading/review`, { reviewedName: 'x', reviewedOn: '2026-11-01', risk: 'low' });
      ok('…and a use that does not exist', nope.status === 404);
      const rv = await P('/api/ai/governance/uses/triage/review', { reviewedName: 'Ari Audit', reviewedRole: 'Governance Officer', reviewedOn: '2026-11-10', risk: 'medium', note: 'Officer decides every suggestion.' });
      const t = rv.body?.uses?.find((u) => u.key === 'triage');
      ok('The review of triage is recorded: who, role, date, risk', rv.status === 200 && t.review.reviewedName === 'Ari Audit' && t.review.risk === 'medium' && !t.reviewDue && rv.body.reviewed === 1);
      ok('…and is in the audit trail with the officer who recorded it', Number((await one(`SELECT count(*) AS n FROM audit.audit_log WHERE entity_table='ai_use_review' AND changed_by IS NOT NULL`)).n) >= 1);

      const auNoEndpoint = await PUT('/api/ai/governance/residency', { dataRegion: 'au' });
      ok('Australia cannot be declared for a provider at its default public address', auNoEndpoint.status === 400 && /own address/.test(msgOf(auNoEndpoint)));
      await tdb.query(`UPDATE property.sr_ai_config SET enabled=true, provider='azure', endpoint='https://example-ae.openai.azure.com/openai/deployments/x/chat/completions?api-version=2024-02-01', model='gpt-4o-mini' WHERE id=1`);
      const ov = await PUT('/api/ai/governance/residency', { dataRegion: 'overseas', requireAustralia: true });
      ok('With "Australian-hosted only" on and the provider overseas, nothing is sent', ov.status === 200 && ov.body.provider.blocked === true && /nothing is sent/.test(ov.body.provider.text) && ov.body.uses.every((u) => !u.active), msgOf(ov));
      const au = await PUT('/api/ai/governance/residency', { dataRegion: 'au', requireAustralia: true, regionNote: 'Azure OpenAI, Australia East.' });
      ok('Declared as Australian, with its own address, the provider may be used', au.status === 200 && au.body.provider.blocked === false && au.body.provider.dataRegion === 'au' && au.body.uses.find((u) => u.key === 'triage').active === true, msgOf(au));
      const svc = read(path.join(API, 'ai', 'ai.service.ts'));
      ok('Every AI call checks the switch before anything is sent, and so does "is AI set up"', (svc.match(/requireAustralia === true && cfg\.dataRegion !== 'au'\) return (null|false)/g) || []).length === 2);
      ok('Azure OpenAI is sent its key the way it expects (api-key)', /provider === 'azure' \? \{ 'Content-Type': 'application\/json', 'api-key': apiKey \}/.test(svc));
      await tdb.query(`UPDATE property.sr_ai_config SET enabled=false, provider='builtin', endpoint=NULL, require_australia=false, data_region='unknown' WHERE id=1`);

      // Triage accuracy from the officers' decisions.
      const reqs = (await tdb.query(`SELECT id FROM property.service_request WHERE deleted_at IS NULL ORDER BY created_at LIMIT 6`)).rows;
      const mk = async (id, source, accepted) => tdb.query(`INSERT INTO property.sr_triage (request_id, source, decided_at, accepted) VALUES ($1,$2, now(), $3)
        ON CONFLICT (request_id) DO UPDATE SET source=EXCLUDED.source, decided_at=EXCLUDED.decided_at, accepted=EXCLUDED.accepted`, [id, source, JSON.stringify(accepted)]);
      await mk(reqs[0].id, 'ai', { priority: 'accepted', type: 'accepted', hazard: 'kept' });
      await mk(reqs[1].id, 'ai', { priority: 'accepted', type: 'changed', hazard: 'accepted' });
      await mk(reqs[2].id, 'ai', { priority: 'changed', type: 'accepted', hazard: 'kept' });
      await mk(reqs[3].id, 'on_device', { priority: 'changed', type: 'accepted', hazard: 'kept' });
      await mk(reqs[4].id, 'on_device', { priority: 'changed', type: 'changed', hazard: 'kept' });
      const acc = await G('/api/ai/governance/triage-accuracy?days=30');
      ok('Triage accuracy counts what the officers accepted and changed, model against rules', acc.status === 200 && acc.body.bySource.ai.priority.accepted === 2 && acc.body.bySource.ai.priority.changed === 1 && acc.body.bySource.ai.priority.acceptedRate === 66.7, JSON.stringify(acc.body?.bySource?.ai?.priority));
      ok('…the on-device rules are measured the same way', acc.body.bySource.onDevice.priority.acceptedRate === 0 && acc.body.bySource.onDevice.type.acceptedRate === 50);
      ok('…and "kept" (left as lodged) does not count against either', acc.body.bySource.ai.hazard.accepted === 1 && acc.body.bySource.ai.hazard.kept === 2 && acc.body.bySource.ai.hazard.acceptedRate === 100);
      const m = await G(AG, mai);
      ok('Only an administrator sees the AI governance screen', m.status === 403);
    }

    /* ===================================================================== */
    section('2. A one hour recovery point (ML-43)');
    {
      const r = await G('/api/ops/restore-tests');
      ok('Restore tests now say what the database says about continuous archiving', r.status === 200 && r.body.continuous && typeof r.body.continuous.on === 'boolean' && r.body.continuous.objectiveMinutes === 60, msgOf(r));
      ok('…on this test server it is off, and it says how to switch it on', r.body.continuous.on === false && r.body.continuous.met === false && /lgerp-wal-archiving\.sh/.test(r.body.continuous.text));
      ok('…and the nightly backup objective is stated as before', r.body.rpoHours === 24 && r.body.rtoHours === 8);
      const sh = read(path.join(ROOT, 'deploy', 'lgerp-wal-archiving.sh'));
      ok('The script switches archiving on with a five minute timeout and never overwrites a segment', /archive_mode = 'on'/.test(sh) && /archive_timeout = '5min'/.test(sh) && /test ! -f \$WAL_DIR\/%f/.test(sh));
      ok('…asks before restarting the database, and never prunes the newest base backup', /Type yes/.test(sh) && /! -name "\$newest"/.test(sh));
      ok('RUNBOOK says how to restore to a point in time', /### 7\.4a A one hour recovery point/.test(read(path.join(ROOT, 'RUNBOOK.md'))));
      const rec = read(path.join(API, 'ops', 'recovery.service.ts'));
      ok('The objective is met only when archiving is on, frequent, recent and not failing', /on && secs > 0 && secs <= CONTINUOUS_RPO_MINUTES \* 60 && minsSince !== null && minsSince <= CONTINUOUS_RPO_MINUTES && !failedSince/.test(rec));
    }

    /* ===================================================================== */
    section('3. The load test harness (ML-40)');
    {
      const idx = await one(`SELECT indexdef FROM pg_indexes WHERE indexname='idx_rate_assessment_number_trgm'`);
      ok('Finding an assessment by part of its number is indexed (the full size run found it slowest)', !!idx && /gin_trgm_ops/.test(idx.indexdef));
      process.env.SCALE = '1500'; process.env.STAFF = '3'; process.env.RESIDENTS = '6'; process.env.SECONDS = '5';
      process.env.LOAD_DB = 'lgerp_mlr13eload'; process.env.LOAD_PORT = '4397';
      const outDir = path.join(os.tmpdir(), `lgerp-mlr13e-load-${process.pid}`); process.env.OUT_DIR = outDir;
      delete require.cache[require.resolve('./loadtest150k')];
      let r = null;
      try { r = await require('./loadtest150k').run(); } catch (e) { console.log('     ' + e.message); }
      ok('The harness builds a loaded database, runs the levy and the mixed load, and judges the result', !!r && r.assessments >= 1500 && r.levy?.status < 300 && (r.endpoints || []).length >= 10, r ? JSON.stringify({ a: r.assessments, levy: r.levy, n: r.endpoints?.length }) : 'did not run');
      ok('…with no errors, at this small size every target met', !!r && r.totalErrors === 0 && r.met === true, r ? JSON.stringify((r.endpoints || []).filter((e) => !e.met)) : '');
      const md = r ? read(path.join(outDir, 'LOADTEST-RESULTS-1500.md')) : '';
      ok('…and writes the report, with the machine it ran on', /# Load test at 1,500 assessments \(ML-40\)/.test(md) && /Machine: \d+ cores/.test(md) && /## Levy run/.test(md));
      ok('…and drops the database it made', !(await admin.query(`SELECT 1 FROM pg_database WHERE datname='lgerp_mlr13eload'`)).rowCount);
      try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {}
      const lt = read(path.join(ROOT, 'LOADTEST.md'));
      ok('LOADTEST.md records the run at 150,000 assessments and its targets', /150,000 assessments/.test(lt) && /95th percentile/.test(lt));
    }

    /* ===================================================================== */
    section('4. The sidebar logo and the form fields');
    {
      const css = read(path.join(WEB, 'styles', 'components.css'));
      ok('The form field class is declared once, and never centred or narrowed by another screen', (css.match(/^\.lg-field \{/gm) || []).length === 1 && !/^\.lg-field \{ max-width: 720px/m.test(css));
      ok('Field Inspections uses its own class names', /className="lg-p-5 lg-fieldapp"/.test(read(path.join(WEB, 'FieldInspections.tsx'))) && /^\.lg-fieldapp \{/m.test(css));
      const br = read(path.join(WEB, 'branding.tsx'));
      ok('Any logo sits in a fixed slot the width of the menu, scaled to fit and never cropped or stretched', /lg-sidebar-logo-slot/.test(br) && /\.lg-sidebar-logo-slot \{[^}]*height: 64px/.test(css) && /\.lg-sidebar-logo \{[^}]*max-height: 100%[^}]*object-fit: contain/.test(css));
      ok('…a light logo on a transparent background is drawn straight onto the menu colour', /useLogoTone/.test(br) && /\.lg-sidebar-logo-slot--bare \{[^}]*background: transparent/.test(css));
      const ci = read(path.join(WEB, 'CouncilIdentity.tsx'));
      ok('The Council Identity headings have no long dashes', !/How the council is contacted —|How ratepayers pay —/.test(ci));
    }

    /* ===================================================================== */
    section('5. Ask iConcierge and the wording');
    {
      const screens = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
      const where = (b) => { const s = screens.find((x) => x.key === b?.screenKey); return s ? `${s.section} > ${s.label}` : null; };
      for (const [m, want] of [['show me the ai use register', 'Service Requests > AI Intake Settings'], ['only use an australian hosted ai provider', 'Service Requests > AI Intake Settings'],
        ['what is our recovery point objective', 'Administration > System Health']]) {
        const r = await P('/api/assistant/staff/plan', { message: m, screens });
        ok(`"${m}" goes to ${want}`, where(r.body) === want, String(where(r.body)));
      }
      const files = [path.join(API, 'ai', 'ai-governance.service.ts'), path.join(WEB, 'AiGovernance.tsx'), path.join(ROOT, 'deploy', 'lgerp-wal-archiving.sh'),
        path.join(ROOT, 'db', 'loadtest150k.js'), path.join(ROOT, 'db', 'migrations', '0472_ai_governance_and_scale_13e.sql'), path.join(ROOT, 'LOADTEST.md')];
      const dashes = files.filter((f) => /[–—]/.test(read(f)));
      ok('No long dashes in what was written for this build', !dashes.length, dashes.join(', '));
      const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
      const cov = read(path.join(ROOT, 'MODULE-COVERAGE.md'));
      ok(`The coverage record names this build (${ver}) and the new work`, cov.includes(`This record matches build ${ver}.`) && /AI governance \(since build crm-2026-11-13e\)/.test(cov));
      const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
      const top = wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'));
      ok('What\'s New leads with this build without long dashes', top.includes(ver) && !/[–—]/.test(top));
    }
  } catch (e) {
    fail++; fails.push('unexpected error'); console.log('  ✗  unexpected error: ' + (e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed: ' + fails.join('; '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
