/* Brand-verification screenshots — the staff app under a NON-teal council.
 *
 * The Waste and Venue screens carried a second, self-consistent Tailwind-teal
 * accent (`#0f766e`, `#f0fdfa`, `#99f6e4`, `#5eead4`, `#134e4a`, `#0d756c`)
 * that predated the token set. It was invisible in review for the obvious
 * reason: on the shipped teal council it looks exactly right. The only way to
 * SEE it is to look at those screens under a colour that is not teal — which is
 * what this script does. The iWasteless heading and the noticeboard's
 * placeholder photo tile are the two worst offenders and are captured first.
 *
 * Usage:  DATABASE_URL=… node shot-brand.mjs
 *         BRAND=#7b1d3a  a different colour to prove it with
 *         REUSE_DB=1     skip migrate/seed and keep the database afterwards
 *
 * Writes shots/verify-brand-*.png.
 */
import { Pool } from 'pg';
import { spawn, execSync } from 'child_process';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import pw from '/opt/node-tools/node_modules/playwright-core/index.js';
const { chromium } = pw;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const CHROME = '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const TEST_DB = 'lgerp_shot_brand';
const API_PORT = 3107, WEB_PORT = 4182;
// A deep maroon: nowhere near teal in hue, and dark enough that the derived
// tokens and the correction leave it alone, so what appears on screen is the
// colour a council actually chose.
const BRAND = process.env.BRAND || '#7b1d3a';
const REUSE = process.env.REUSE_DB === '1';
const OUT = path.join(ROOT, 'shots'); fs.mkdirSync(OUT, { recursive: true });
const src = process.env.DATABASE_URL;
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DIST = path.join(ROOT, 'apps', 'web', 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2' };
function serveWeb() {
  return http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.split('?')[0]); let f = path.join(DIST, p);
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  }).listen(WEB_PORT);
}
let apiProc, webServer, admin;
async function cleanup() {
  try { if (apiProc) apiProc.kill(); } catch { /* ignore */ }
  try { if (webServer) webServer.close(); } catch { /* ignore */ }
  await sleep(400);
  if (!REUSE) { try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch { /* ignore */ } }
  try { await admin.end(); } catch { /* ignore */ }
}
(async () => {
  admin = new Pool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  const exists = (await admin.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [TEST_DB])).rowCount;
  if (!(REUSE && exists)) {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  }
  const mainJs = path.join(ROOT, 'apps', 'api', 'dist', 'main.js');
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [mainJs], { env: { ...env, PORT: String(API_PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(`http://127.0.0.1:${API_PORT}/health`); if (r.ok) up = true; } catch { /* retry */ } if (!up) await sleep(500); }
  if (!up) { console.error('API did not start'); await cleanup(); process.exit(2); }

  webServer = serveWeb(); await sleep(400);
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 980 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  // The same runtime hook `/lgerp-config.js` uses in a real install — the config
  // object is read at module scope in branding.tsx, so the derived tokens are on
  // :root before the first brand-coloured pixel is laid out.
  await page.addInitScript(({ apiUrl, brand }) => {
    window.__LGERP__ = { apiUrl, brandColour: brand, councilName: 'Riverina Shire Council', councilShortName: 'Riverina' };
  }, { apiUrl: `http://127.0.0.1:${API_PORT}`, brand: BRAND });
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(1200);
  const inputs = page.locator('input');
  await inputs.nth(0).fill('gloria'); await inputs.nth(1).fill('lgerp');
  await page.getByText('Sign in', { exact: true }).click(); await sleep(2500); await page.waitForLoadState('networkidle'); await sleep(800);
  if (await page.getByText('Change your password').count()) {
    const ci = page.locator('input'); await ci.nth(0).fill('lgerp'); await ci.nth(1).fill('Thistle-Harbour-77'); await ci.nth(2).fill('Thistle-Harbour-77');
    await page.getByText('Change password', { exact: true }).click(); await sleep(2500); await page.waitForLoadState('networkidle'); await sleep(1000);
  }
  const search = page.getByPlaceholder(/Search menu/i).first();
  const navSearch = async (label) => {
    try { await search.fill(''); await sleep(200); await search.fill(label); } catch (e) { console.log('  search note', e.message); return false; }
    await sleep(800);
    const item = page.getByText(label, { exact: true }).filter({ visible: true });
    if (!(await item.count())) { console.log('  (no result)', label); return false; }
    await item.first().click(); await sleep(2400); return true;
  };
  const shot = async (name) => {
    const f = path.join(OUT, `verify-brand-${name}.png`);
    await page.screenshot({ path: f });
    console.log('  saved', path.basename(f));
  };

  const screens = [
    ['iWasteless Noticeboard', 'waste-iwasteless-noticeboard'],
    ['Master Venues & Fields', 'venue-master-venues'],
    ['Browse Venues & Fields', 'venue-browse'],
  ];
  for (const [label, name] of screens) {
    if (await navSearch(label)) { await sleep(1000); await shot(name); }
  }

  // The venue BOOKING screen is where the rest of the cluster lived — the
  // tentative-hold banner (wash + edge + brand text) and the "Place tentative
  // hold" ghost button. Open a booking rather than settling for the register.
  if (await navSearch('Bookings Calendar')) { await sleep(1200); await shot('venue-bookings-calendar'); }
  if (await navSearch('Browse Venues & Fields')) {
    await sleep(1200);
    try {
      await page.getByText('Book', { exact: true }).filter({ visible: true }).first().click({ timeout: 6000 });
      await sleep(2000); await shot('venue-new-booking');
    } catch (e) { console.log('  booking form note:', e.message); }
  }

  await browser.close(); await cleanup(); console.log('Done.'); process.exit(0);
})().catch(async (e) => { console.error('Brand screenshot failed:', e.message); try { await cleanup(); } catch { /* ignore */ } process.exit(1); });
