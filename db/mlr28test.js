/* =============================================================================
 * LGERP build 28: why the AI did not read a photo, said plainly; Test the AI;
 * a model for photos; and the photo's findings directly under the button.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr28-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr28test';
const PORT = 4435;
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
/** A calendar date, built from local components (never toISOString). */
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plusDays = (n) => { const d = new Date(); return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };
const plusDaysFrom = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); };
const asYmd = (v) => (v instanceof Date ? ymd(v) : String(v || '').slice(0, 10));
/** Source with comment furniture stripped, so a check never passes on a comment. */
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;,{}()])\/\/[^\n]*/gm, '$1');

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP 28 self-test, building a throwaway test database…');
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
    ok('The administrator signs in', !!staff);
    const P = (p, b, t = staff) => api('POST', p, b, t);
    const G = (p, t = staff) => api('GET', p, null, t);
    const PUT = (p, b, t = staff) => api('PUT', p, b, t);
    const plain = Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xff, 0xd9]).toString('base64');
    const cfgSet = async (sql, params = []) => { await tdb.query(sql, params); await api('POST', '/api/sr/ai/config', { ...(await G('/api/sr/ai/config')).body }, staff).catch(() => {}); };
    const test = async () => (await P('/api/sr/ai/test', {})).body;
    const why = (r) => (r?.steps || [])[0]?.detail || '';

    /* ===================================================================== */
    section('1. Test the AI says exactly why it is not working');
    await tdb.query(`UPDATE property.sr_ai_config SET enabled=false WHERE id=1`);
    await P('/api/sr/ai/config', { enabled: false, provider: 'anthropic', endpoint: 'https://api.anthropic.com/v1/messages', model: 'claude-3-5-haiku-latest' });
    let r = await test();
    ok('AI switched off says so', r && r.ok === false && /switched off/.test(why(r)), JSON.stringify(r).slice(0, 200));
    await P('/api/sr/ai/config', { enabled: true, provider: 'builtin' });
    r = await test();
    ok('A provider of Built-in says so', /set to Built-in/.test(why(r)), why(r));
    await P('/api/sr/ai/config', { enabled: true, provider: 'anthropic', endpoint: 'https://api.anthropic.com/v1/messages', model: 'claude-3-5-haiku-latest' });
    await tdb.query(`UPDATE property.sr_ai_config SET api_key=NULL WHERE id=1`);
    r = await test();
    ok('No key, or a key sealed on another server, says so and says what to do', /No API key can be read on this server/.test(why(r)) && /Enter the key again/.test(why(r)), why(r));
    const hasRegion = !!(await one(`SELECT 1 x FROM information_schema.columns WHERE table_schema='property' AND table_name='sr_ai_config' AND column_name='require_australia'`));
    if (hasRegion) {
      await tdb.query(`UPDATE property.sr_ai_config SET require_australia=true, data_region='overseas' WHERE id=1`);
      await P('/api/sr/ai/config', { ...(await G('/api/sr/ai/config')).body });
      r = await test();
      ok('Australian-hosted only, with a provider that is not, says so', /only an Australian-hosted provider/.test(why(r)), why(r));
      await tdb.query(`UPDATE property.sr_ai_config SET require_australia=false WHERE id=1`);
    }
    // A key, and a provider address that cannot be reached: the failure is named.
    await P('/api/sr/ai/config', { enabled: true, provider: 'anthropic', endpoint: 'https://ai-provider.invalid/v1/messages', model: 'claude-3-5-haiku-latest', apiKey: 'sk-test-not-real' });
    r = await test();
    ok('With a key stored, the settings pass and the model a photo is read with is named (a text-only model is swapped for one that reads images)', r?.steps?.[0]?.ok === true && /photos read with claude-haiku-5-5/.test(r.steps[0].detail), JSON.stringify(r?.steps?.[0] || {}));
    ok('A sentence that cannot be sent says why, in words', r?.steps?.[1]?.ok === false && /could not be reached|did not answer|refused/.test(r.steps[1].detail), r?.steps?.[1]?.detail);
    ok('…and so does a photo, with what to do about it', r?.steps?.[2]?.ok === false && /Model for reading photos/.test(r.steps[2].detail), r?.steps?.[2]?.detail);
    ok('Test the AI is for administrators only', (await api('POST', '/api/sr/ai/test', {}, null)).status >= 400);

    /* ===================================================================== */
    section('2. A photo model of the council\'s own');
    await P('/api/sr/ai/config', { ...(await G('/api/sr/ai/config')).body, photoModel: 'claude-sonnet-5-5' });
    const cfg = (await G('/api/sr/ai/config')).body;
    ok('A photo model is saved and read back', cfg.photoModel === 'claude-sonnet-5-5', JSON.stringify(cfg));
    r = await test();
    ok('…and it is the one photos are read with', /photos read with claude-sonnet-5-5/.test(r?.steps?.[0]?.detail || ''), r?.steps?.[0]?.detail);
    const kept = (await G('/api/sr/ai/config')).body;
    ok('Saving without a new key keeps the stored key and the photo model', kept.hasKey === true && kept.photoModel === 'claude-sonnet-5-5');

    /* ===================================================================== */
    section('3. The photo read says why the AI did not read it');
    const staffRead = (await P('/api/sr/ai/photo-read', { image: { dataBase64: plain, contentType: 'image/jpeg' } })).body;
    ok('Staff are told the reason the AI did not read the photo', staffRead?.engine === 'none' && /The AI (could not|did not) read this photo: /.test(staffRead.aiNote || ''), staffRead?.aiNote);
    const pr = (await tdb.query(`SELECT r.customer_id FROM property.property_role r WHERE r.is_current AND r.customer_id IS NOT NULL ORDER BY r.created_at LIMIT 1`)).rows[0];
    await tdb.query(`DELETE FROM property.portal_account WHERE lower(email)='pr.b@example.test'`);
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'pr.b@example.test', crypt('PrB1!xxx', gen_salt('bf',10)), true, now())`, [pr.customer_id]);
    const tR = (await api('POST', '/api/portal/login', { email: 'pr.b@example.test', password: 'PrB1!xxx' })).body?.token;
    const resRead = (await api('POST', '/api/portal/service-requests/photo-read', { image: { dataBase64: plain, contentType: 'image/jpeg' } }, tR)).body;
    ok('A resident is told plainly to choose the type, without the technical reason', /could not read this photo/.test(resRead?.aiNote || '') && !/HTTP|API key|provider|reached/.test(resRead?.aiNote || ''), resRead?.aiNote);
    await tdb.query(`UPDATE property.sr_ai_config SET enabled=false WHERE id=1`);
    await P('/api/sr/ai/config', { ...(await G('/api/sr/ai/config')).body, enabled: false });
    const offRead = (await P('/api/sr/ai/photo-read', { image: { dataBase64: plain, contentType: 'image/jpeg' } })).body;
    ok('With AI switched off, staff are told that, not "not set up"', /switched off in AI Intake Settings/.test(offRead?.aiNote || '') && !/not set up/.test(offRead?.aiNote || ''), offRead?.aiNote);

    /* ===================================================================== */
    section('4. The photo\'s findings directly under the button');
    for (const m of [MOB, MOB2]) {
      const sc = read(path.join(m, 'screens', 'NewServiceRequestScreen.tsx'));
      const btn = sc.indexOf("'Report from a photo'}</Text>"), card = sc.indexOf('What we found in your photo'), desc = sc.indexOf('ref={descRef}');
      ok(`The card sits between the button and the description box (${m.includes('MobileApp') ? 'MobileApp' : 'mobile'})`, btn > 0 && card > btn && desc > card);
      ok('…with the problem, what it shows, the urgency and where', /label="Problem"/.test(sc) && /label="What it shows"/.test(sc) && /label="Urgency"/.test(sc) && /label="Where"/.test(sc));
      ok('…and, with no location in the photo, the iPhone tip and Use where I am now', /tap Options at the top and turn on Location/.test(sc) && /'Use where I am now'/.test(sc));
      ok('…and the old cards further down are gone', !/From your photo/.test(sc) && !/Urgency \(from your photo\)/.test(sc) && /!!aiReading && !photoReading/.test(sc));
    }
    const sw = read(path.join(WEB, 'ServiceRequestsWorkspace.tsx'));
    ok('AI Intake Settings has a photo model and Test the AI', /Model for reading photos/.test(sw) && /Test the AI<\/button>|'Test the AI'/.test(sw) && /api\.srAiTest\(\)/.test(sw));

    /* ===================================================================== */
    section('5. The stamp and the wording');
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-28', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    ok('What\'s New records this delivery', wn.includes('build crm-2026-11-28'));
    ok('No long dashes in anything written for this build', !/[–—]/.test(wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'))));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
