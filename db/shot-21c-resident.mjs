/* Resident app screenshots for build 21c. Usage: DATABASE_URL=… node shot-21c-resident.mjs */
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
const CHROME = (() => { for (const d of fs.readdirSync('/opt/pw-browsers').filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) { const p = `/opt/pw-browsers/${d}/${sub}`; if (fs.existsSync(p)) return p; } return null; })();
const TEST_DB = 'lgerp_shot21c_res', API_PORT = 3000, WEB_PORT = 4303;
const OUT = process.env.SHOT_OUT || '/root/shots21c'; fs.mkdirSync(OUT, { recursive: true });
const adminUrl = new URL(process.env.DATABASE_URL); adminUrl.pathname = '/postgres';
const testUrl = new URL(process.env.DATABASE_URL); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DIST = path.join(ROOT, 'apps', 'mobile', 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
const API = `http://127.0.0.1:${API_PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
async function call(method, p, body, tok) { const r = await fetch(API + p, { method, headers: { ...H, ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); try { return JSON.parse(t); } catch { return t; } }
let apiProc, web, admin, browser;
(async () => {
  admin = new Pool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(API_PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]), JOB_WORKER: 'false' }, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(API + '/health')).ok) break; } catch {} await sleep(500); }
  const tok = (await call('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).token;
  const db = new Pool({ connectionString: testUrl.toString() });
  const plus = (n) => { const d = new Date(); const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const pr = (await db.query(`SELECT c.id, c.email FROM property.customer c WHERE c.is_active AND c.email IS NOT NULL ORDER BY c.created_at LIMIT 1`)).rows[0];
  const cust = pr;
  await db.query(`DELETE FROM property.portal_account WHERE lower(email)=lower($1)`, [cust.email]).catch(() => {});
  await db.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,$2, crypt('Resident!1', gen_salt('bf',10)), true, now())`, [cust.id, cust.email]);
  for (const [k, a] of [['speaker_close_hours', 24], ['speaker_max_per_item', 2]]) { await call('PUT', `/api/gov-speakers/rules/${k}`, { amount: a }, tok); await call('POST', `/api/gov-speakers/rules/${k}/confirm`, {}, tok); }
  const ord = (await db.query(`SELECT id FROM property.meeting_type WHERE code='ORD'`)).rows[0].id;
  const M = (await db.query(`INSERT INTO property.gov_meeting (reference, meeting_type_id, title, meeting_date, start_time, location, status, agenda_published_at) VALUES ('M-RSHOT',$1,'Ordinary Council Meeting',current_date+14,'18:30','Council Chambers','agenda_published',now()) RETURNING id`, [ord])).rows[0].id;
  const I1 = (await db.query(`INSERT INTO property.agenda_item (meeting_id, item_no, sort_order, title) VALUES ($1,'8.1',1,'Draft playground strategy'), ($1,'8.2',2,'Footpath renewal program 2027') RETURNING id`, [M])).rows[0].id;
  const s1 = await call('POST', '/api/gov-speakers', { meetingId: M, agendaItemId: I1, customerId: cust.id, position: 'for', summary: 'I support the new playground at the park near my home.' }, tok);
  await call('POST', `/api/gov-speakers/${s1.id}/decide`, { status: 'confirmed', note: 'You have three minutes. Please arrive by 6.15pm.' }, tok);
  const progs = await call('GET', '/api/volunteering/programs', null, tok);
  for (const p of progs.filter((x) => ['BUSHCARE', 'LIBRARY', 'EVENTS'].includes(x.code))) await call('POST', '/api/volunteering/programs', { ...p, isActive: true }, tok);
  const v1 = await call('POST', '/api/volunteering/applications', { programId: progs.find((p) => p.code === 'BUSHCARE').id, customerId: cust.id, availability: 'Saturday mornings' }, tok);
  await call('POST', `/api/volunteering/applications/${v1.id}/decide`, { decision: 'accept', note: 'Welcome! The bushcare group meets at the reserve gate at 8am.' }, tok);
  await call('POST', '/api/plaque-nominations', { kind: 'person', customerId: cust.id, honouring: 'Jane Citizen', citation: 'Ran the Saturday sports program at the park for thirty years and coached hundreds of local children.' }, tok);
  for (const [k, a] of [['impound_release_fee', 90], ['impound_vehicle_release_fee', 250], ['impound_storage_daily', 20]]) { await call('PUT', `/api/impounded/rules/${k}`, { amount: a }, tok); await call('POST', `/api/impounded/rules/${k}/confirm`, {}, tok); }
  const iv = await call('POST', '/api/impounded', { kind: 'vehicle', description: 'Blue Holden Commodore', registration: 'ABC123', foundLocation: 'Example Lane', impoundedOn: plus(-3), heldAt: 'Council depot, 1 Depot Road', disposeAfter: plus(25) }, tok);
  await call('POST', `/api/impounded/${iv.id}/owner`, { customerId: cust.id }, tok);
  const k1 = await call('POST', '/api/council-claims', { kind: 'vehicle_damage', customerId: cust.id, incidentOn: plus(-6), location: 'Outside 40 Example Road', description: 'Hit a deep pothole that had been reported weeks earlier, cracking the front rim.', amountClaimed: 640 }, tok);
  await call('POST', `/api/council-claims/${k1.id}/progress`, { status: 'with_insurer', insurerReference: 'SL-2026-1182' }, tok);
  web = http.createServer((req, res) => { const p = decodeURIComponent(req.url.split('?')[0]); let f = path.join(DIST, p); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res); }).listen(WEB_PORT);

  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 402, height: 860 }, deviceScaleFactor: 2, isMobile: true });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(2500);
  const inputs = page.locator('input'); await inputs.nth(0).fill(cust.email); await inputs.nth(1).fill('Resident!1');
  await page.getByText('Sign in', { exact: false }).filter({ visible: true }).first().click(); await sleep(3500);
  const shot = async (name) => { await sleep(900); await page.screenshot({ path: path.join(OUT, name) }); console.log('shot', name); };
  const tap = async (label, exact = false) => { const l = page.getByText(label, { exact }).filter({ visible: true }); if (await l.count()) { await l.first().click(); await sleep(1600); return true; } console.log('  (no control)', label); return false; };
  const safe = async (n, fn) => { try { await fn(); } catch (e) { console.log('skip', n, String(e).slice(0, 140)); } };

  const openMenu = async (label) => { await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(2500); return tap(label, true); };
  await safe('cons', async () => { if (await openMenu('Community Consultations')) { if (await tap('Speak at a meeting', true)) await shot('10-resident-speak-at-a-meeting.png'); } });
  await safe('reg', async () => { if (await tap('Register to speak', true)) { await shot('11-resident-register-to-speak.png'); await tap('Cancel', true); } });
  await safe('gi', async () => { if (await openMenu('Community Consultations')) { if (await tap('Get involved', true)) await shot('12-resident-get-involved.png'); } });
  await safe('imp', async () => { if (await openMenu('Orders & notices')) { if (await tap('Impounded property and vehicles', true)) await shot('13-resident-impounded-property.png'); } });
  await safe('clm', async () => { if (await openMenu('My Account')) { if (await tap('Claims against the council', true)) await shot('14-resident-claims.png'); } });
  await browser.close(); web.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); web?.close(); apiProc?.kill(); } catch {} process.exit(1); });
