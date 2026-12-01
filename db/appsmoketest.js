/* =============================================================================
 * LGERP: both apps actually START in a browser.
 *
 * Every other suite reads source or calls the API. None of them loads the
 * built apps, so a fault that only shows when the bundle runs (a module that
 * reads something before it is defined, a hook called outside a component)
 * passed every check and shipped as a blank resident app. This suite loads the
 * BUILT staff app (apps/web/dist) and the BUILT resident app (apps/mobile/dist)
 * in Chromium against a throwaway database, fails on any uncaught page error,
 * signs in to each, and opens the screens the council theme lives on.
 *
 * Playwright is BTC's test tool; it is not part of the council install.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

function loadPlaywright() {
  for (const p of ['playwright', '/opt/node-tools/node_modules/playwright']) { try { return require(p); } catch { /* next */ } }
  return null;
}

const TEST_DB = 'lgerp_appsmoketest';
const API_PORT = 4371, WEB_PORT = 4372, RES_PORT = 4373;
const API = `http://127.0.0.1:${API_PORT}`;
const ROOT = path.join(__dirname, '..');
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
function serve(dist, port) {
  return http.createServer((req, res) => {
    let f = path.join(dist, decodeURIComponent(req.url.split('?')[0]));
    if (!f.startsWith(dist) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(dist, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  }).listen(port);
}

let apiProc = null, servers = [], browser = null;
async function cleanup(admin) {
  try { if (browser) await browser.close(); } catch {}
  try { if (apiProc) apiProc.kill(); } catch {}
  for (const s of servers) { try { s.close(); } catch {} }
  await sleep(600);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const pw = loadPlaywright();
  if (!pw) { console.error('Playwright is not installed here, so the built apps cannot be loaded. This suite does not pass by skipping.'); process.exit(1); }
  for (const d of ['apps/web/dist/index.html', 'apps/mobile/dist/index.html']) {
    if (!fs.existsSync(path.join(ROOT, d))) { console.error(`${d} is missing: build the app first.`); process.exit(1); }
  }
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('Building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(API_PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, JOB_WORKER: 'false' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { if ((await fetch(API + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  servers.push(serve(path.join(ROOT, 'apps', 'web', 'dist'), WEB_PORT), serve(path.join(ROOT, 'apps', 'mobile', 'dist'), RES_PORT));
  const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
  await fetch(API + '/api/portal/register', { method: 'POST', headers: H, body: JSON.stringify({ email: 'smoke@example.com', password: 'Copper-Lantern-2026', firstName: 'Sam', lastName: 'Smoke' }) });

  try {
    browser = await pw.chromium.launch();

    console.log('\n1. The resident app');
    {
      const ctx = await browser.newContext({ viewport: { width: 420, height: 900 } });
      // The resident app reads its server address from window.__LGERP__, which
      // serve.cjs writes into /lgerp-config.js on a real install.
      const page = await ctx.newPage();
      await page.addInitScript((u) => { window.__LGERP__ = { apiUrl: u, councilCode: 'DEMO' }; }, API);
      const errors = []; page.on('pageerror', (e) => errors.push(String(e.message || e)));
      await page.goto(`http://127.0.0.1:${RES_PORT}/`, { waitUntil: 'networkidle' }); await sleep(2500);
      const text = await page.evaluate(() => document.body.innerText || '');
      ok('The built resident app starts with no uncaught error', errors.length === 0, errors.slice(0, 3).join(' | '));
      ok('…and draws its sign-in screen', /sign in/i.test(text) && text.trim().length > 40, text.slice(0, 80).replace(/\n/g, ' '));
      const inputs = page.locator('input:visible');
      if (await inputs.count() >= 2) {
        await inputs.nth(0).fill('smoke@example.com'); await inputs.nth(1).fill('Copper-Lantern-2026');
        await page.getByText('Sign in', { exact: true }).first().click(); await sleep(4000);
      }
      const home = await page.evaluate(() => document.body.innerText || '');
      ok('A resident signs in and the home screen draws', errors.length === 0 && /Service Requests|My Account|Rates|Waste/i.test(home), errors.slice(0, 2).join(' | ') || home.slice(0, 80).replace(/\n/g, ' '));
      await ctx.close();
    }

    console.log('\n2. The staff app');
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const page = await ctx.newPage();
      await page.addInitScript((u) => { window.__LGERP__ = { apiUrl: u }; }, API);
      const errors = []; page.on('pageerror', (e) => errors.push(String(e.message || e)));
      await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(1200);
      ok('The built staff app starts with no uncaught error', errors.length === 0, errors.slice(0, 3).join(' | '));
      const inputs = page.locator('input');
      await inputs.nth(0).fill('gloria'); await inputs.nth(1).fill('lgerp');
      await page.getByText('Sign in', { exact: true }).click(); await sleep(3000);
      ok('Staff sign in and the menu draws', await page.locator('#lg-sidebar').count() === 1);
      await page.locator('#lg-sidebar').getByText('Administration', { exact: true }).first().click(); await sleep(800);
      await page.locator('#lg-sidebar').getByText('Council Identity', { exact: true }).first().click(); await sleep(2000);
      await page.getByRole('tab', { name: 'Appearance' }).click(); await sleep(2000);
      const body = await page.evaluate(() => document.body.innerText || '');
      ok('Council Identity, Appearance opens the theme editor', /Start a new draft/.test(body) && /Same in both/.test(body), body.slice(0, 80).replace(/\n/g, ' '));
      ok('…with no uncaught error anywhere on the way', errors.length === 0, errors.slice(0, 3).join(' | '));
      await ctx.close();
    }
  } catch (e) {
    fail++; fails.push('crashed: ' + e.message); console.error(e);
  }
  await cleanup(admin);
  console.log(`\n  APP SMOKE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail) { console.log('Failed:\n  ' + fails.join('\n  ')); process.exit(1); }
})();
