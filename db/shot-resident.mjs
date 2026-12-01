/* Screenshots of the restyled resident app (Expo web PWA) — home + the new
 * Direct Debit / Hardship / Add-a-property screens, in the teal theme. */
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
const TEST_DB = 'lgerp_shot_res';
const API_PORT = 3000;         // the PWA bundle targets localhost:3000
const WEB_PORT = 4185;
const OUT = path.join(ROOT, 'shots');
fs.mkdirSync(OUT, { recursive: true });

const src = process.env.DATABASE_URL;
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DIST = path.join(ROOT, 'apps', 'mobile', 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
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
  await sleep(500);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  admin = new Pool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('Building a throwaway DB for the resident screenshots…');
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

  // Link a resident login to the first seeded customer (so they have a property).
  const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
  const cust = (await new Pool({ connectionString: testUrl.toString() }).query(`SELECT email, full_name FROM property.customer WHERE is_active AND email IS NOT NULL ORDER BY created_at LIMIT 1`)).rows[0];
  const email = cust?.email || 'demo.resident@example.com';
  await fetch(`http://127.0.0.1:${API_PORT}/api/portal/register`, { method: 'POST', headers: H, body: JSON.stringify({ email, password: 'Resident!1', firstName: 'Demo', lastName: 'Resident' }) });

  webServer = serveWeb();
  await sleep(500);

  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 402, height: 860 }, deviceScaleFactor: 2, isMobile: true });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' });
  await sleep(2500);

  // Sign in
  const inputs = page.locator('input');
  try {
    await inputs.nth(0).fill(email);
    await inputs.nth(1).fill('Resident!1');
    await page.getByText('Sign in', { exact: false }).filter({ visible: true }).first().click();
    await sleep(3000);
  } catch (e) { console.log('  sign-in note', e.message); }

  const shot = async (name) => { await page.screenshot({ path: path.join(OUT, name) }); console.log('  saved', name); };
  const tap = async (label) => {
    const l = page.getByText(label, { exact: false }).filter({ visible: true });
    if (await l.count()) { await l.first().click(); await sleep(1600); return true; }
    console.log('  (no control)', label); return false;
  };

  await sleep(1000);
  await shot('53-resident-home.png');

  // Account → Direct Debit
  if (await tap('Account')) {
    await sleep(800); await shot('54-resident-account.png');
    if (await tap('Direct Debit')) await shot('55-resident-direct-debit.png');
    await tap('Account'); await sleep(600);
    if (await tap('Hardship')) await shot('56-resident-hardship.png');
  }
  // Home → Properties → Add a Property
  await tap('Home'); await sleep(600);
  if (await tap('Properties')) { await sleep(800); if (await tap('Add a Property')) await shot('57-resident-add-property.png'); }

  await browser.close();
  await cleanup();
  console.log('Done.');
  process.exit(0);
})().catch(async (e) => { console.error('Resident screenshot run failed:', e.message); try { await cleanup(); } catch {} process.exit(1); });
