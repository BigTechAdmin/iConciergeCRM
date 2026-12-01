/* Screenshots for build 21c.
 * Usage: DATABASE_URL=… node shot-21c.mjs */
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
const CHROME = (() => {
  for (const d of fs.readdirSync('/opt/pw-browsers').filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
    for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) { const p = `/opt/pw-browsers/${d}/${sub}`; if (fs.existsSync(p)) return p; }
  }
  return null;
})();
const TEST_DB = 'lgerp_shot21c';
const API_PORT = 3201, WEB_PORT = 4301;
const OUT = process.env.SHOT_OUT || '/root/shots21c'; fs.mkdirSync(OUT, { recursive: true });
const DIST = path.join(ROOT, 'apps', 'web', 'dist');
const adminUrl = new URL(process.env.DATABASE_URL); adminUrl.pathname = '/postgres';
const testUrl = new URL(process.env.DATABASE_URL); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2' };
const API = `http://127.0.0.1:${API_PORT}`;
async function call(method, p, body, tok) {
  const r = await fetch(API + p, { method, headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); try { return JSON.parse(t); } catch { return t; }
}
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plus = (n) => { const d = new Date(); return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };

let apiProc, web, admin, browser;
(async () => {
  admin = new Pool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(API_PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]), JOB_WORKER: 'false' }, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(API + '/health')).ok) break; } catch {} await sleep(500); }
  web = http.createServer((req, res) => { const p = decodeURIComponent(req.url.split('?')[0]); let f = path.join(DIST, p); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res); }).listen(WEB_PORT);

  // Data for the pictures.
  const tok = (await call('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).token;
  const db = new Pool({ connectionString: testUrl.toString() });
  const custs = (await db.query(`SELECT id, full_name FROM property.customer WHERE is_active ORDER BY created_at LIMIT 4`)).rows;
  for (const [k, a] of [['speaker_close_hours', 24], ['speaker_max_per_item', 2]]) { await call('PUT', `/api/gov-speakers/rules/${k}`, { amount: a }, tok); await call('POST', `/api/gov-speakers/rules/${k}/confirm`, {}, tok); }
  for (const [k, a] of [['impound_release_fee', 90], ['impound_vehicle_release_fee', 250], ['impound_storage_daily', 20]]) { await call('PUT', `/api/impounded/rules/${k}`, { amount: a }, tok); await call('POST', `/api/impounded/rules/${k}/confirm`, {}, tok); }
  const ord = (await db.query(`SELECT id FROM property.meeting_type WHERE code='ORD'`)).rows[0].id;
  const M = (await db.query(`INSERT INTO property.gov_meeting (reference, meeting_type_id, title, meeting_date, start_time, location, status, agenda_published_at) VALUES ('M-SHOT',$1,'Ordinary Council Meeting',current_date+14,'18:30','Council Chambers','agenda_published',now()) RETURNING id`, [ord])).rows[0].id;
  const I1 = (await db.query(`INSERT INTO property.agenda_item (meeting_id, item_no, sort_order, title) VALUES ($1,'8.1',1,'Draft playground strategy'), ($1,'8.2',2,'Footpath renewal program 2027') RETURNING id`, [M])).rows[0].id;
  for (const [i, pos, sum] of [[0, 'for', 'I support the new playground at the park near my home.'], [1, 'against', 'Concerned about noise and parking near the playground.'], [2, 'neutral', 'A question about shade over the play equipment.']]) await call('POST', '/api/gov-speakers', { meetingId: M, agendaItemId: I1, customerId: custs[i].id, position: pos, summary: sum }, tok);
  await call('POST', '/api/gov-speakers', { meetingId: M, customerId: custs[3].id, position: 'neutral', summary: 'Street lighting in Example Lane.' }, tok);
  const k1 = await call('POST', '/api/council-claims', { kind: 'vehicle_damage', customerId: custs[0].id, incidentOn: plus(-6), location: 'Outside 40 Example Road', description: 'Hit a deep pothole that had been reported weeks earlier, cracking the front rim.', amountClaimed: 640 }, tok);
  await call('POST', `/api/council-claims/${k1.id}/progress`, { status: 'with_insurer', insurerReference: 'SL-2026-1182' }, tok);
  await call('POST', '/api/council-claims', { kind: 'personal_injury', customerId: custs[1].id, incidentOn: plus(-12), location: 'Example Park path', description: 'Tripped on a lifted footpath slab near the playground and sprained an ankle.' }, tok);
  await call('POST', '/api/council-claims', { kind: 'property_damage', customerId: custs[2].id, incidentOn: plus(-20), location: '7 Example Street', description: 'A council tree branch fell in the storm and damaged the front fence.', amountClaimed: 1850 }, tok);
  const progs = await call('GET', '/api/volunteering/programs', null, tok);
  for (const p of progs.filter((x) => ['BUSHCARE', 'LIBRARY', 'EVENTS'].includes(x.code))) await call('POST', '/api/volunteering/programs', { ...p, isActive: true }, tok);
  for (const [i, code, av] of [[0, 'BUSHCARE', 'Saturday mornings'], [1, 'LIBRARY', 'Weekday afternoons'], [2, 'EVENTS', 'Weekends']]) await call('POST', '/api/volunteering/applications', { programId: progs.find((p) => p.code === code).id, customerId: custs[i].id, availability: av }, tok);
  const n1 = await call('POST', '/api/plaque-nominations', { kind: 'person', customerId: custs[0].id, honouring: 'Jane Citizen', proposedLocation: 'Example Park rotunda', citation: 'Ran the Saturday sports program at the park for thirty years and coached hundreds of local children.' }, tok);
  await call('POST', `/api/plaque-nominations/${n1.id}/decide`, { status: 'assessing' }, tok);
  await call('POST', '/api/plaque-nominations', { kind: 'event', customerId: custs[1].id, honouring: 'The 1921 flood', citation: 'The flood that reshaped the town centre and led to the levee that protects it today.' }, tok);
  const iv = await call('POST', '/api/impounded', { kind: 'vehicle', description: 'Blue Holden Commodore', registration: 'ABC123', foundLocation: 'Example Lane, left for six weeks', impoundedOn: plus(-5), heldAt: 'Council depot, 1 Depot Road', disposeAfter: plus(23) }, tok);
  await call('POST', `/api/impounded/${iv.id}/owner`, { customerId: custs[0].id }, tok);
  await call('POST', `/api/impounded/${iv.id}/claim`, { detail: 'Will bring the registration papers.' }, tok);
  await call('POST', '/api/impounded', { kind: 'shopping_trolley', description: 'Supermarket trolley', foundLocation: 'Creek bank', disposeAfter: plus(5) }, tok);
  await call('POST', '/api/impounded', { kind: 'sign', description: 'Real estate sign', foundLocation: 'Footpath, Main Street', disposeAfter: plus(10) }, tok);
  const vs = await call('POST', '/api/impounded/surrenders', { customerId: custs[2].id, registration: 'XYZ789', makeModel: 'Toyota Corolla 2004', location: '12 Example Street driveway', isRegisteredOwner: true, notes: 'Keys in the letterbox' }, tok);
  await call('POST', `/api/impounded/surrenders/${vs.id}/decide`, { status: 'accepted', collectionOn: plus(3) }, tok);
  await call('POST', '/api/impounded/surrenders', { customerId: custs[3].id, registration: 'QQQ111', makeModel: 'Ford Falcon 1999', location: 'Rear lane of 3 Example Avenue', isRegisteredOwner: true }, tok);
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.addInitScript((u) => { window.__LGERP__ = { apiUrl: u }; }, API);
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(1200);
  const inputs = page.locator('input'); await inputs.nth(0).fill('gloria'); await inputs.nth(1).fill('lgerp');
  await page.getByText('Sign in', { exact: true }).click(); await sleep(3000);
  if (await page.getByText('Change your password').count()) {
    const ci = page.locator('input'); await ci.nth(0).fill('lgerp'); await ci.nth(1).fill('Thistle-Harbour-77'); await ci.nth(2).fill('Thistle-Harbour-77');
    await page.getByText('Change password', { exact: true }).click(); await sleep(2500);
  }
  const shot = async (name, opts = {}) => { await sleep(1200); await page.screenshot({ path: path.join(OUT, `${name}.png`), ...opts }); console.log('shot', name); };
  const sectionBox = async (section) => {
    const nav = page.locator('#lg-sidebar');
    const sec = nav.getByRole('button', { name: new RegExp(`^\\s*${section}`, 'i') }).first();
    if ((await sec.getAttribute('aria-expanded')) !== 'true') { await sec.click(); await sleep(500); }
    return sec.locator('xpath=..');
  };
  const menu = async (section, item, folder) => {
    const box = await sectionBox(section);
    if (folder) { const f = box.getByRole('button', { name: new RegExp(folder) }).first(); if ((await f.getAttribute('aria-expanded')) !== 'true') { await f.click(); await sleep(500); } }
    if (item) { await box.getByRole('button', { name: item, exact: true }).first().click(); await sleep(2200); }
  };
  const safe = async (name, fn) => { try { await fn(); } catch (e) { console.log('skip', name, String(e).slice(0, 160)); } };

  await safe('spk', async () => { await menu('Council Meetings', 'Public Speakers'); await shot('01-public-speakers', { fullPage: true }); });
  await safe('spkd', async () => { await page.locator('td', { hasText: 'SP000002' }).first().click(); await sleep(1500); await page.getByRole('button', { name: 'Confirm…' }).click(); await sleep(800); await shot('02-confirming-a-speaker'); await page.getByRole('button', { name: 'Back', exact: true }).click(); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await safe('claims', async () => { try { await menu('People & Payroll', 'Claims Against Council'); } catch { await menu('People & Payroll', 'Claims Against Council', 'Organisation'); } await shot('03-claims-against-council'); });
  await safe('claimd', async () => { await page.locator('td', { hasText: 'Damage to a vehicle' }).first().click(); await sleep(1500); await page.getByRole('button', { name: 'Decide…' }).click(); await sleep(800); await shot('04-deciding-a-claim'); await page.getByRole('button', { name: 'Back', exact: true }).click(); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await safe('vol', async () => { await menu('Community Engagement', 'Volunteer Applications'); await shot('05-volunteer-applications', { fullPage: true }); });
  await safe('plq', async () => { await menu('Community Engagement', 'Plaque Nominations'); await shot('06-plaque-nominations'); });
  await safe('imp', async () => { await menu('Orders & Notices', 'Impounded Goods'); await shot('07-impounded-goods', { fullPage: true }); });
  await safe('impd', async () => { await page.locator('td', { hasText: 'Blue Holden Commodore' }).first().click(); await sleep(1500); await page.getByRole('button', { name: 'Approve release…' }).click(); await sleep(800); await shot('08-approving-a-release'); await page.getByRole('button', { name: 'Back', exact: true }).click(); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await safe('vs', async () => { await menu('Orders & Notices', 'Vehicle Surrenders'); await shot('09-vehicle-surrenders'); });
  await browser.close(); web.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); } catch {} try { web?.close(); apiProc?.kill(); } catch {} process.exit(1); });
