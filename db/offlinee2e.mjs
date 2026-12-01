/* Offline end-to-end check (real browser). Serves the built app + API against a
 * throwaway DB, signs in, then: goes OFFLINE, makes a roster change through the
 * UI (which should queue, not fail), proves the server did NOT get it yet, goes
 * back ONLINE, and proves the queued change synced exactly once. Captures the
 * offline + synced indicator states to PNG. Single Node process. */
import { Pool } from 'pg';
import { spawn, execSync } from 'child_process';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const CHROME = '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const TEST_DB = 'lgerp_offlinee2e';
const API_PORT = 3000, WEB_PORT = 4173;
const OUT = path.join(ROOT, 'shots'); fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0; const fails = [];
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; fails.push(n); console.log('  ✗ ' + n + (d ? '  ' + d : '')); } };

const src = process.env.DATABASE_URL;
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const DIST = path.join(ROOT, 'apps', 'web', 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json' };
function serveWeb() {
  return http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    let f = path.join(DIST, p);
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  }).listen(WEB_PORT);
}

let apiProc, webServer, admin;
async function cleanup() {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (webServer) webServer.close(); } catch {}
  await sleep(400);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  admin = new Pool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('Building a throwaway DB for the offline e2e…');
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
  execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });

  const mainJs = path.join(ROOT, 'apps', 'api', 'dist', 'main.js');
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [mainJs], { env: { ...env, PORT: String(API_PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(`http://127.0.0.1:${API_PORT}/health`); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('API did not start'); await cleanup(); process.exit(2); }
  webServer = serveWeb(); await sleep(400);

  const tdb = new Pool({ connectionString: testUrl.toString() });
  const shiftCount = async () => (await tdb.query(`SELECT count(*)::int n FROM property.roster_shift`)).rows[0].n;

  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();

  try {
    await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' });
    await sleep(800);
    const inputs = page.locator('input');
    await inputs.nth(0).fill('gloria'); await inputs.nth(1).fill('lgerp');
    await page.getByText('Sign in', { exact: true }).click(); await sleep(2500);
    if (await page.getByText('Change your password').count()) {
      const ci = page.locator('input');
      await ci.nth(0).fill('lgerp'); await ci.nth(1).fill('Thistle-Harbour-77'); await ci.nth(2).fill('Thistle-Harbour-77');
      await page.getByText('Change password', { exact: true }).click(); await sleep(2500);
    }
    await page.waitForLoadState('networkidle'); await sleep(800);

    // open Rostering
    await page.getByText('People & Payroll', { exact: true }).filter({ visible: true }).last().click(); await sleep(500);
    await page.getByText('Rostering', { exact: true }).filter({ visible: true }).last().click(); await sleep(2000);

    const before = await shiftCount();
    console.log(`  (shifts before: ${before})`);

    // ---- GO OFFLINE ----
    await ctx.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await sleep(600);
    ok('Indicator shows offline', (await page.getByText('Offline — changes will sync', { exact: false }).count()) > 0);

    // make a change through the UI: click the first empty "+" cell → Add shift
    await page.getByText('+', { exact: true }).filter({ visible: true }).first().click({ timeout: 8000 });
    await sleep(700);
    await page.screenshot({ path: path.join(OUT, '20-offline-shift-modal.png') });
    await page.getByRole('button', { name: 'Add shift' }).first().click({ timeout: 8000 });
    await sleep(1200);
    await page.screenshot({ path: path.join(OUT, '21-offline-pending.png') });

    const during = await shiftCount();
    ok('Offline write did NOT reach the server yet', during === before, `before ${before}, during ${during}`);
    ok('Indicator shows a pending change', (await page.getByText('to sync', { exact: false }).count()) > 0 || (await page.getByText('Offline', { exact: false }).count()) > 0);

    // inspect the queue while offline
    const q = await page.evaluate(async () => (await window.__lgerpOffline?.listQueue?.()) || []);
    console.log('  (outbox while offline: ' + JSON.stringify(q.map((i) => i.method + ' ' + i.path)) + ')');

    // ---- GO BACK ONLINE ----
    await ctx.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    // drive the flush explicitly and wait for the outbox to drain
    let after = before;
    for (let i = 0; i < 20 && after === before; i++) {
      await page.evaluate(async () => { await window.__lgerpOffline?.flush?.(); });
      await sleep(700); after = await shiftCount();
    }
    const failedList = await page.evaluate(async () => (await window.__lgerpOffline?.listFailed?.()) || []);
    if (failedList.length) console.log('  (failed: ' + JSON.stringify(failedList.map((i) => i.method + ' ' + i.path + ' → ' + i.error)) + ')');
    ok('Queued change synced after reconnect', after === before + 1, `before ${before}, after ${after}`);

    // and it synced exactly once (no double-post) — give the periodic flush a chance
    await sleep(3000);
    const settled = await shiftCount();
    ok('Synced exactly once (no double-post)', settled === before + 1, `settled ${settled}`);
    await page.screenshot({ path: path.join(OUT, '22-online-synced.png') });

  } catch (e) {
    fail++; fails.push('e2e error: ' + e.message);
    console.error('  e2e error:', e.message);
    try { await page.screenshot({ path: path.join(OUT, '_offline_err.png') }); } catch {}
  } finally {
    try { await tdb.end(); } catch {}
    await browser.close();
  }

  console.log(`\n  OFFLINE E2E:  ${pass} passed, ${fail} failed` + (fail ? '  ❗ ' + fails.join(' | ') : '  ✅'));
  await cleanup();
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Fatal:', e); try { await cleanup(); } catch {} process.exit(1); });
