/* =============================================================================
 * manualstest.js: user manuals and FAQs for every module, and the reader in
 * the staff app (WP18.07, WP18.13).
 *
 * Routes this suite names:
 *   GET /api/manuals
 *   GET /api/manuals/search
 *   GET /api/manuals/:key
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const TEST_DB = 'lgerp_manualstest';
const PORT = 4194;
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
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;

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
  console.log('LGERP user manuals self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' },
      stdio: process.env.MANUALS_API_LOG ? ['ignore', fs.openSync(process.env.MANUALS_API_LOG, 'w'), fs.openSync(process.env.MANUALS_API_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);

    section('1. A manual for every module, in one shape');
    const dir = path.join(__dirname, '..', 'docs', 'manuals');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
    const MODULES = ['customers', 'property', 'requests', 'rates', 'jobs', 'plant', 'stores', 'contracts', 'registers', 'water', 'waste', 'venue',
      'permits', 'parking', 'animals', 'infringements', 'orders', 'health', 'poolfire', 'planning', 'appointments', 'community', 'governance',
      'assets', 'kb', 'people', 'finance', 'procurement', 'process', 'notifications', 'messaging', 'audit', 'privacy', 'disposal', 'lowcode'];
    const missing = MODULES.filter((k) => !files.includes(`${k}.md`));
    ok('Every staff module has a manual', missing.length === 0, missing.join(', '));
    ok('…plus administration, and a start-here index', files.includes('administration.md') && files.includes('index.md'));
    const bad = [];
    for (const f of files.filter((x) => x !== 'index.md')) {
      const t = fs.readFileSync(path.join(dir, f), 'utf8');
      const need = ['## Getting there', '## Everyday tasks', '## Rules the system enforces', '## For administrators', '## Frequently asked questions'];
      const lack = need.filter((h) => !t.includes(h));
      const faqs = (t.match(/^\*\*Q:/gm) || []).length;
      if (!/^# .+: user manual$/m.test(t) || lack.length || faqs < 8) bad.push(`${f} (${[...lack, faqs < 8 ? `${faqs} FAQs` : ''].filter(Boolean).join(', ')})`);
    }
    ok('Each has its title, the five sections and at least eight FAQs', bad.length === 0, bad.join('; '));
    const dashes = files.filter((f) => /[\u2013\u2014]/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
    ok('No manual uses a long dash', dashes.length === 0, dashes.join(', '));
    const us = files.filter((f) => /\b(organization|color|license fee|center|canceled|behavior)\b/i.test(fs.readFileSync(path.join(dir, f), 'utf8')));
    ok('They are written in Australian English', us.length === 0, us.join(', '));
    const broken = [];
    for (const f of files) for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/\]\(([a-z0-9-]+\.md)(#[^)]*)?\)/g)) if (!files.includes(m[1])) broken.push(`${f} -> ${m[1]}`);
    ok('Every link from one manual to another goes somewhere', broken.length === 0, broken.join(', '));
    const leaks = files.filter((f) => /apps\/(api|web)\/|\.tsx\b|SELECT .* FROM|\/api\/[a-z]/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
    ok('No manual talks in source files, SQL or API routes', leaks.length === 0, leaks.join(', '));

    section('2. In the staff app');
    let r = await api('GET', '/api/manuals', null, gloria);
    ok('Signed-in staff get the list of manuals, the index first', r.status === 200 && r.body.length === files.length && r.body[0].key === 'index', `${r.body?.length} vs ${files.length}`);
    ok('Each is listed by its title, with how many questions it answers', r.body.some((m) => m.key === 'rates' && m.title === 'Rates' && m.faqs >= 8));
    r = await api('GET', '/api/manuals/finance', null, gloria);
    ok('A manual opens with its full text', r.status === 200 && r.body.title === 'Financials' && /## Frequently asked questions/.test(r.body.text));
    r = await api('GET', '/api/manuals/search?q=drill%20figure', null, gloria);
    ok('Search finds lines across every manual', r.status === 200 && r.body.length > 0 && r.body.every((h) => /drill/i.test(h.line) && /figure/i.test(h.line)));
    r = await api('GET', '/api/manuals/search?q=password', null, gloria);
    ok('…with the answers to frequently asked questions first', r.body.length > 0 && (r.body[0].faq === true || r.body.every((h) => !h.faq)));
    r = await api('GET', '/api/manuals/nothing-here', null, gloria);
    ok('A manual that does not exist is not found', r.status === 404);
    r = await api('GET', '/api/manuals/..%2F..%2Fpackage', null, gloria);
    ok('A path cannot be used to read another file', r.status === 404);
    const plainRole = (await api('POST', '/api/roles', { name: 'Manual reader', permissions: ['customers.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'man_reader', password: 'copper-kettle-marigold-4', displayName: 'Manual Reader', roleId: plainRole, mustChangePassword: false }, gloria);
    const plain = (await api('POST', '/api/auth/login', { username: 'man_reader', password: 'copper-kettle-marigold-4' })).body?.token;
    r = await api('GET', '/api/manuals', null, plain);
    ok('Any officer may read them, whatever their role', r.status === 200 && r.body.length === files.length);
    r = await api('GET', '/api/manuals', null, null);
    ok('Nobody signed out can', r.status === 401);
    const app = fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'App.tsx'), 'utf8');
    ok('They open from the account menu', /menuItem\('User manuals and FAQs', onManuals\)/.test(app));
    const viewer = fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'UserManuals.tsx'), 'utf8');
    ok('The reader draws text as elements, never as HTML', !/dangerouslySetInnerHTML|innerHTML/.test(viewer));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  USER MANUALS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
