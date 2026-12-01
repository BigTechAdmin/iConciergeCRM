/* Screenshots of the new resident functionality: Appointments (request/cancel/
 * add-to-calendar), Permits (apply/view), Waste bookings (book/edit/confirm/
 * cancel + iWasteless noticeboard). Drives the shipped PWA bundle. */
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
const TEST_DB = 'lgerp_shot_parity';
const API_PORT = 3000, WEB_PORT = 4193;
const OUT = path.join(ROOT, 'shots'); fs.mkdirSync(OUT, { recursive: true });
const src = process.env.DATABASE_URL;
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DIST = path.join(ROOT, 'apps', 'mobile', 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
function serveWeb() {
  return http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]); let f = path.join(DIST, p);
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  }).listen(WEB_PORT);
}
let apiProc, webServer, admin, tdb;
async function cleanup() {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (webServer) webServer.close(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(400);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}
(async () => {
  admin = new Pool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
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
  const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
  tdb = new Pool({ connectionString: testUrl.toString() });
  const cust = (await tdb.query(`SELECT id, email FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`)).rows[0];
  const email = cust?.email || 'demo.resident@example.com';
  if (!cust?.email) await tdb.query(`UPDATE property.customer SET email=$1 WHERE id=$2`, [email, cust.id]);
  const prop = (await tdb.query(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`)).rows[0];
  await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true) ON CONFLICT DO NOTHING`, [prop.id, cust.id]);
  // Seed an appointment host + a confirmed appointment, a lodged permit and a waste booking so lists show content.
  const host = (await tdb.query(`INSERT INTO property.appointment_host (name, title, is_active, sort_order) VALUES ('Mayor','Office of the Mayor',true,10) RETURNING id`)).rows[0];
  await tdb.query(`INSERT INTO property.appointment (appointment_number, customer_id, host_id, host_name, subject, start_at, end_at, status) VALUES ('AP0001',$1,$2,'Mayor','Discuss local park upgrade', now()+interval '4 days', now()+interval '4 days'+interval '30 min','confirmed')`, [cust.id, host.id]);
  await fetch(`http://127.0.0.1:${API_PORT}/api/portal/register`, { method: 'POST', headers: H, body: JSON.stringify({ email, password: 'Resident!1', firstName: 'Demo', lastName: 'Resident' }) });
  const tok = (await (await fetch(`http://127.0.0.1:${API_PORT}/api/portal/login`, { method: 'POST', headers: H, body: JSON.stringify({ email, password: 'Resident!1' }) })).json()).token;
  const A = (m, p, b) => fetch(`http://127.0.0.1:${API_PORT}${p}`, { method: m, headers: { ...H, Authorization: 'Bearer ' + tok }, body: b ? JSON.stringify(b) : undefined }).then((r) => r.json());
  // Lodge a permit for the resident.
  const ptype = (await tdb.query(`SELECT id FROM property.permit_type WHERE is_active ORDER BY sort_order LIMIT 1`)).rows[0];
  await A('POST', '/api/portal/permits', { permitTypeId: ptype.id, propertyId: prop.id, description: 'New front fence', location: '9 Poplar Avenue' });
  // Book a waste collection (on an allowed day) so the list + noticeboard show content.
  const wtype = (await tdb.query(`SELECT id FROM property.waste_booking_type WHERE is_active ORDER BY sort_order LIMIT 1`)).rows[0];
  const wf = (await tdb.query(`SELECT field_key, options FROM property.waste_booking_type_field WHERE type_id=$1 AND is_required LIMIT 1`, [wtype.id])).rows[0];
  const cfg = (await tdb.query(`SELECT mon_on,tue_on,wed_on,thu_on,fri_on,sat_on,sun_on FROM property.waste_year_config ORDER BY year DESC LIMIT 1`)).rows[0];
  let wd = new Date(Date.now() + 8 * 864e5);
  if (cfg) { const on = ['sun_on','mon_on','tue_on','wed_on','thu_on','fri_on','sat_on'].map((k) => cfg[k]); for (let i = 0; i < 10 && !on[wd.getDay()]; i++) wd = new Date(wd.getTime() + 864e5); }
  await A('POST', '/api/portal/waste-bookings', { typeId: wtype.id, propertyId: prop.id, collectionDate: wd.toISOString().slice(0, 10), description: 'Two-seater sofa, good condition', items: [{ description: 'Sofa', quantity: 1 }], intakeData: wf ? { [wf.field_key]: String(wf.options || 'Front kerb').split(',')[0] } : {}, iwasteless: true });

  webServer = serveWeb(); await sleep(400);
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 402, height: 860 }, deviceScaleFactor: 2, isMobile: true });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(2500);
  const inputs = page.locator('input');
  await inputs.nth(0).fill(email); await inputs.nth(1).fill('Resident!1');
  await page.getByText('Sign in', { exact: false }).filter({ visible: true }).first().click(); await sleep(3500);
  const shot = async (name) => { await page.screenshot({ path: path.join(OUT, name) }); console.log('  saved', name); };
  const tap = async (label, ms = 1800) => { const l = page.getByText(label, { exact: false }).filter({ visible: true }); if (await l.count()) { await l.first().click(); await sleep(ms); return true; } console.log('  (no control)', label); return false; };
  // Return to a fresh Home each time (reload; re-login if the session dropped).
  const goHome = async () => {
    await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(2200);
    if (await page.getByText('Sign in', { exact: false }).filter({ visible: true }).count()) {
      const ins = page.locator('input'); await ins.nth(0).fill(email); await ins.nth(1).fill('Resident!1');
      await page.getByText('Sign in', { exact: false }).filter({ visible: true }).first().click(); await sleep(3000);
    }
  };

  await shot('70-home.png');

  // ---- Permits ----
  if (await tap('Permits')) { await shot('71-permits-list.png'); if (await tap('Apply for a permit')) { await sleep(600); await shot('72-permit-apply.png'); } }
  await goHome();
  // ---- Waste bookings ----
  if (await tap('Waste Bookings')) {
    await shot('73-waste-list.png');
    if (await tap('Book a collection')) { await sleep(600); await shot('74-waste-book.png'); }
    await goHome(); await tap('Waste Bookings');
    if (await tap('iWasteless Noticeboard')) { await sleep(600); await shot('75-waste-noticeboard.png'); }
  }
  await goHome();
  // ---- Appointments ----
  if (await tap('My Appointments')) {
    await shot('76-appointments-list.png');
    if (await tap('Request an appointment')) { await sleep(600); await shot('77-appointment-request.png'); }
  }

  await browser.close(); await cleanup(); console.log('Done.'); process.exit(0);
})().catch(async (e) => { console.error('parity screenshots failed:', e.message); try { await cleanup(); } catch {} process.exit(1); });
