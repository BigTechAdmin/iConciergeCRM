/* Probe for build 61: Changes v21 and the design brief. */
import { Pool } from 'pg';
import { spawn, execSync } from 'child_process';
import http from 'http';
import fs from 'fs';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import pw from '/opt/node-tools/node_modules/playwright-core/index.js';
const { chromium } = pw;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const CHROME = (() => { for (const d of fs.readdirSync('/opt/pw-browsers').filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) { const p = `/opt/pw-browsers/${d}/${sub}`; if (fs.existsSync(p)) return p; } return null; })();
const TEST_DB = 'lgerp_shot61', API_PORT = Number(process.env.SHOT_API_PORT || 5397), WEB_PORT = 5398, RES_PORT = 5399;
const OUT = process.env.SHOT_OUT || '/root/work61/png'; fs.mkdirSync(OUT, { recursive: true });
const BK = '/root/work61/shotbackups'; fs.mkdirSync(BK, { recursive: true });
const adminUrl = new URL(process.env.DATABASE_URL); adminUrl.pathname = '/postgres';
const testUrl = new URL(process.env.DATABASE_URL); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
const API = `http://127.0.0.1:${API_PORT}`;
async function call(method, p, body, tok) { const r = await fetch(API + p, { method, headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); try { return JSON.parse(t); } catch { return t; } }
const serve = (dir, port) => http.createServer((req, res) => { const p = decodeURIComponent(req.url.split('?')[0]); let f = path.join(dir, p); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(dir, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res); }).listen(port);
let apiProc, web, res, admin, browser, db;
(async () => {
  const net = await import('net');
  admin = new Pool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(API_PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]), JOB_WORKER: 'false', SIEM_FORWARD: 'false', SFTP_DISPATCH: 'false', FIELD_SERVICE_AUTO: 'false', AGENCY_DISPATCH: 'false' }, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(API + '/health')).ok) break; } catch {} await sleep(500); }
  web = serve(path.join(ROOT, 'apps', 'web', 'dist'), WEB_PORT);
  res = serve(path.join(ROOT, 'apps', 'mobile', 'dist'), RES_PORT);
  const tok = (await call('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).token;
  db = new Pool({ connectionString: testUrl.toString() });

  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.addInitScript((u) => { window.__LGERP__ = { apiUrl: u }; }, API);
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(1200);
  { const inputs = page.locator('input'); await inputs.nth(0).fill('gloria'); await inputs.nth(1).fill('lgerp'); }
  await page.getByText('Sign in', { exact: true }).click(); await sleep(3000);
  if (await page.getByText('Change your password').count()) { const ci = page.locator('input'); await ci.nth(0).fill('lgerp'); await ci.nth(1).fill('Thistle-Harbour-77'); await ci.nth(2).fill('Thistle-Harbour-77'); await page.getByText('Change password', { exact: true }).click(); await sleep(2500); }
  const shot = async (name, opts = {}) => { await sleep(1300); await page.screenshot({ path: path.join(OUT, `${name}.png`), ...opts }); console.log('shot', name); };
  const safe = async (name, fn) => { try { await fn(); } catch (e) { console.log('skip', name, String(e).slice(0, 160)); await page.screenshot({ path: path.join(OUT, `skip-${name.replace(/ /g, '-')}.png`) }).catch(() => {}); for (let k = 0; k < 3; k++) { await page.keyboard.press('Escape').catch(() => {}); await sleep(300); } } };
  const go = async (label) => { const box = page.getByPlaceholder('Search menu or records…'); await box.click(); await box.fill(label); await sleep(1200);
    const nav = page.locator('#lg-sidebar').getByRole('button', { name: label, exact: true }).last(); if (await nav.count()) await nav.click(); else await page.keyboard.press('Enter'); await sleep(2500);
    if (await page.getByPlaceholder('Search menu or records…').inputValue().catch(() => '')) { await page.getByPlaceholder('Search menu or records…').fill('').catch(() => {}); } };
  const P = (p, b, t = tok) => call('POST', p, b, t), G = (p) => call('GET', p, null, tok);
  const one = async (q, a = []) => (await db.query(q, a)).rows[0];
  const goKey = async (q, k) => { const box = page.getByPlaceholder('Search menu or records…'); await box.click(); await box.fill(q); await sleep(1200);
    await page.locator(`#lg-sidebar [data-menu-key="${k}"]`).first().click(); await sleep(2500); await box.fill('').catch(() => {}); await sleep(500); };
  await safe('overview', async () => {
    await page.locator('#lg-sidebar').getByRole('button', { name: /^Home$/ }).first().click().catch(() => {}); await sleep(2000);
    await page.locator('[data-dash="overview"]').first().click(); await sleep(2500);
    await shot('01-home-overview', { fullPage: true });
  });
  await safe('migration', async () => { await goKey('Set Up Your Council', 'setup'); await sleep(2000); await shot('02-migration-whole-package'); });
  await safe('grid', async () => {
    await goKey('Receipting', 'ar:receipttypes'); await sleep(1500);
    const boxes = page.locator('tbody input[type="checkbox"]'); await boxes.nth(1).check(); await boxes.nth(2).check();
    await page.locator('tbody tr').nth(4).hover(); await sleep(400);
    await shot('03-grid-hover-and-ticked-rows-action-menu-kept');
    await page.locator('tbody tr').nth(4).locator('button[aria-haspopup], button:has-text("⋯")').first().click().catch(() => {}); await sleep(700);
    await shot('04-grid-row-action-menu-unchanged'); await page.keyboard.press('Escape');
  });
  await safe('dense', async () => {
    await page.evaluate(() => { document.documentElement.dataset.density = 'dense'; }); await sleep(600);
    await shot('05-high-density-view');
    await page.evaluate(() => { document.documentElement.dataset.density = 'comfortable'; }); await sleep(400);
  });
  await safe('account menu', async () => { await page.getByRole('button', { name: /^Hi / }).first().click().catch(() => {}); await page.locator('#lg-sidebar button:has-text("Gloria")').first().click().catch(() => {}); await sleep(800); await shot('06-account-menu-three-densities'); await page.keyboard.press('Escape'); });
  await safe('theme', async () => {
    await goKey('Council Identity', 'councilidentity'); await sleep(1500);
    await page.getByRole('tab', { name: 'Appearance' }).click(); await sleep(2000);
    await page.getByText('Status colours (errors, warnings').first().scrollIntoViewIfNeeded(); await sleep(400);
    await shot('07-theme-status-colours-fixed');
  });
  await safe('property', async () => { await goKey('Search Properties', 'property'); await sleep(2500); await page.locator('tbody tr').first().click(); await sleep(3000); await shot('08-property-summary-cards'); await page.keyboard.press('Escape'); });

  await browser.close(); web.close(); res.close(); apiProc.kill(); await db.end();
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); apiProc?.kill(); } catch {} process.exit(1); });
