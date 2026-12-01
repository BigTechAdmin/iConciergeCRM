/* Focused screenshot harness — captures the new Community Engagement events
 * calendar (month view, agenda view, and an event with its reminders). */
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
const TEST_DB = 'lgerp_shot_events';
const API_PORT = 3000;
const WEB_PORT = 4173;
const OUT = path.join(ROOT, 'shots');
fs.mkdirSync(OUT, { recursive: true });

const src = process.env.DATABASE_URL;
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DIST = path.join(ROOT, 'apps', 'web', 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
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
  console.log('Building a throwaway DB for the events-calendar screenshots…');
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

  webServer = serveWeb();
  await sleep(500);

  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();

  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' });
  await sleep(1000);
  const inputs = page.locator('input');
  await inputs.nth(0).fill('gloria');
  await inputs.nth(1).fill('lgerp');
  await page.getByText('Sign in', { exact: true }).click();
  await sleep(2500); await page.waitForLoadState('networkidle'); await sleep(1000);
  if (await page.getByText('Change your password').count()) {
    const ci = page.locator('input');
    await ci.nth(0).fill('lgerp'); await ci.nth(1).fill('Thistle-Harbour-77'); await ci.nth(2).fill('Thistle-Harbour-77');
    await page.getByText('Change password', { exact: true }).click();
    await sleep(2500); await page.waitForLoadState('networkidle'); await sleep(1200);
  }

  const clickExact = async (label) => {
    const loc = page.getByText(label, { exact: true }).filter({ visible: true });
    if (!(await loc.count())) { console.log('  (no item)', label); return false; }
    await loc.last().click(); return true;
  };

  // Community Engagement → Events Calendar
  await clickExact('Community Engagement'); await sleep(700);
  await clickExact('Events Calendar'); await sleep(1800);
  await page.screenshot({ path: path.join(OUT, '50-events-calendar-month.png') });
  console.log('  saved 50-events-calendar-month.png');

  // Agenda view
  try { await clickExact('Agenda'); await sleep(1200); await page.screenshot({ path: path.join(OUT, '51-events-agenda.png') }); console.log('  saved 51-events-agenda.png'); } catch (e) { console.log('  agenda note', e.message); }

  // Open an event to show its details + reminders
  try {
    await page.getByText('Grants Information Evening', { exact: false }).filter({ visible: true }).first().click({ timeout: 6000 });
    await sleep(1400);
    await page.screenshot({ path: path.join(OUT, '52-event-with-reminders.png') });
    console.log('  saved 52-event-with-reminders.png');
  } catch (e) { console.log('  event drawer note', e.message); }

  await browser.close();
  await cleanup();
  console.log('Done.');
  process.exit(0);
})().catch(async (e) => { console.error('Screenshot run failed:', e.message); try { await cleanup(); } catch {} process.exit(1); });
