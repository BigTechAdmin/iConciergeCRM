/* Screenshots for build 24 (the rest of a council's forms, staff side).
 * Usage: DATABASE_URL=… node shot-24.mjs */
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
const TEST_DB = 'lgerp_shot24';
const API_PORT = 3204, WEB_PORT = 4306;
const OUT = process.env.SHOT_OUT || '/root/shots24'; fs.mkdirSync(OUT, { recursive: true });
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

  const tok = (await call('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).token;
  const db = new Pool({ connectionString: testUrl.toString() });
  const rule = async (base, code, amount) => { await call('PUT', `${base}/rules/${code}`, { amount }, tok); await call('POST', `${base}/rules/${code}/confirm`, {}, tok); };
  await rule('/api/personal-info', 'pi_request_days', 20); await rule('/api/fire-time', 'fire_extension_max_days', 90); await rule('/api/rating-category-apps', 'rating_category_days', 40);
  await rule('/api/bin-requests', 'waste_extra_bin_annual', 118); await rule('/api/bin-requests', 'waste_bin_delivery_fee', 35); await rule('/api/nature-strip', 'nature_strip_interval_days', 21);
  const custs = (await db.query(`SELECT c.id FROM property.customer c WHERE c.is_active ORDER BY c.created_at LIMIT 6`)).rows.map((r) => r.id);
  const props = (await db.query(`SELECT id FROM property.property ORDER BY created_at LIMIT 6`)).rows.map((r) => r.id);
  // Personal information
  await call('POST', '/api/personal-info', { customerId: custs[0], kind: 'access', detail: 'A copy of everything the council holds about me.' }, tok);
  await call('POST', '/api/personal-info', { customerId: custs[1], kind: 'alteration', detail: 'My postal address on the rates record is my old address.', wantedChange: 'PO Box 12, Example NSW 2000' }, tok);
  await call('POST', '/api/personal-info', { customerId: custs[2], kind: 'suppression', detail: 'For my safety, my address must not appear on public registers.', registers: 'Development consents' }, tok);
  // Fire safety time requests
  const fsb = (await db.query(`INSERT INTO property.fire_safety_building (building_number, name, customer_id, status, property_id, statement_due_on) VALUES ('FSB24S','Example Plaza',$1,'active',$2,current_date+14) RETURNING id`, [custs[0], props[0]])).rows[0].id;
  const offence = (await db.query(`SELECT id FROM property.offence ORDER BY code LIMIT 1`)).rows[0].id;
  const fsb2 = (await db.query(`INSERT INTO property.fire_safety_building (building_number, name, customer_id, status, property_id) VALUES ('FSB24T','Example Arcade',$1,'active',$2) RETURNING id`, [custs[1], props[1]])).rows[0].id;
  const inf = (await db.query(`INSERT INTO property.infringement (notice_number, offence_id, offence_at, status, amount, due_date, customer_id) VALUES ('PN24S',$1,now(),'served',3000,current_date+7,$2) RETURNING id`, [offence, custs[1]])).rows[0].id;
  await db.query(`INSERT INTO property.fire_safety_statement (statement_number, building_id, kind, statement_date, infringement_id) VALUES ('FS24S',$1,'annual',current_date-400,$2)`, [fsb2, inf]);
  await call('POST', '/api/fire-time', { buildingId: fsb, kind: 'extension', reason: 'The accredited practitioner cannot inspect the sprinklers until next month.', works: 'Sprinkler and hydrant service, booked with the practitioner.', untilDate: plus(45) }, tok);
  await call('POST', '/api/fire-time', { buildingId: fsb2, kind: 'stay', infringementId: inf, reason: 'The fire doors are being replaced and the statement follows the work.', works: 'Six fire doors replaced by a licensed contractor.', untilDate: plus(40) }, tok);
  // Final inspections
  const rw = (await db.query(`SELECT id FROM property.permit_type WHERE code='ROAD_WORKS'`)).rows[0].id;
  const vc = (await db.query(`SELECT id FROM property.permit_type WHERE code='VEHICLE_CROSS'`)).rows[0].id;
  const mkPermit = async (num, type, i, desc) => (await db.query(`INSERT INTO property.permit (permit_number, permit_type_id, status, applicant_customer_id, applicant_name, property_id, description) VALUES ($1,$2,'approved',$3,(SELECT full_name FROM property.customer WHERE id=$3),$4,$5) RETURNING id`, [num, type, custs[i], props[i], desc])).rows[0].id;
  const p1 = await mkPermit('PA24001', rw, 0, 'New kerb and gutter, 12 metres'), p2 = await mkPermit('PA24002', vc, 1, 'New driveway crossing'), p3 = await mkPermit('PA24003', vc, 2, 'Widened driveway crossing');
  const i1 = await call('POST', `/api/permit-inspections/permits/${p1}`, { preferredDate: plus(3), note: 'Side gate is unlocked.' }, tok);
  const i2 = await call('POST', `/api/permit-inspections/permits/${p2}`, {}, tok); await call('POST', `/api/permit-inspections/${i2.id}/book`, { scheduledDate: plus(2), officerName: 'Works inspector' }, tok);
  const i3 = await call('POST', `/api/permit-inspections/permits/${p3}`, {}, tok); await call('POST', `/api/permit-inspections/${i3.id}/result`, { outcome: 'pass', officerName: 'Works inspector' }, tok);
  // Rating category
  const asmts = (await db.query(`SELECT a.id FROM property.rate_assessment a WHERE a.is_active ORDER BY a.assessment_number LIMIT 3`)).rows.map((r) => r.id);
  const business = (await db.query(`SELECT id FROM property.rating_category WHERE code='BUSINESS'`)).rows[0].id;
  const farmland = (await db.query(`SELECT id FROM property.rating_category WHERE code='FARMLAND'`)).rows[0].id;
  if (asmts[0]) await call('POST', '/api/rating-category-apps', { assessmentId: asmts[0], customerId: custs[0], requestedCategoryId: business, reasons: 'The ground floor has been a shop for six years and the upstairs is storage for it.' }, tok);
  if (asmts[1]) await call('POST', '/api/rating-category-apps', { assessmentId: asmts[1], customerId: custs[1], requestedCategoryId: farmland, reasons: 'The land runs cattle as a business and has done since 2019.' }, tok);
  // Rebates
  await db.query(`UPDATE property.rate_rebate SET is_active=true, percent=CASE code WHEN 'SENIORS_HEALTH_CARD' THEN 10 ELSE 50 END, max_amount=CASE code WHEN 'SENIORS_HEALTH_CARD' THEN 150 ELSE NULL END WHERE code IN ('SENIORS_HEALTH_CARD','COMMUNITY_ORG')`);
  const rb = await call('GET', '/api/rebate-apps/rebates', null, tok);
  for (const r of rb.filter((x) => ['SENIORS_HEALTH_CARD', 'COMMUNITY_ORG'].includes(x.code))) await call('POST', `/api/rebate-apps/rebates/${r.id}`, { offeredInApp: true }, tok);
  const cshc = rb.find((x) => x.code === 'SENIORS_HEALTH_CARD'), org = rb.find((x) => x.code === 'COMMUNITY_ORG');
  if (asmts[2]) await call('POST', '/api/rebate-apps', { rebateId: cshc.id, assessmentId: asmts[2], customerId: custs[2], cardNumber: '987654321B', cardExpiry: plus(400), declared: true }, tok);
  if (asmts[1]) await call('POST', '/api/rebate-apps', { rebateId: org.id, assessmentId: asmts[1], customerId: custs[3], organisationName: 'Example Community Garden Inc', organisationAbn: '51824753556', organisationPurpose: 'A volunteer-run community garden open to everyone, on land it leases and pays the rates for.', declared: true }, tok);
  // Bins
  const bts = (await db.query(`SELECT id FROM property.waste_bin_type WHERE is_active ORDER BY sort_order LIMIT 3`)).rows.map((r) => r.id);
  const b1 = await call('POST', '/api/bin-requests', { propertyId: props[0], customerId: custs[0], kind: 'additional', binTypeId: bts[0], quantity: 1, reason: 'Six people live here.' }, tok);
  await call('POST', `/api/bin-requests/${b1.id}/approve`, {}, tok); await call('POST', `/api/bin-requests/${b1.id}/deliver`, {}, tok);
  const b2 = await call('POST', '/api/bin-requests', { propertyId: props[1], customerId: custs[1], kind: 'larger', binTypeId: bts[1] || bts[0], sizeLitres: 360, reason: 'Recycling overflows every fortnight.' }, tok);
  await call('POST', `/api/bin-requests/${b2.id}/approve`, {}, tok);
  await call('POST', '/api/bin-requests', { propertyId: props[2], customerId: custs[2], kind: 'additional', binTypeId: bts[2] || bts[0], quantity: 1 }, tok);
  // Nature strip
  const n1 = await call('POST', '/api/nature-strip', { propertyId: props[0], customerId: custs[0], reason: 'I am 88 and use a walking frame.', livesThere: true }, tok);
  await call('POST', `/api/nature-strip/${n1.id}/approve`, { evidenceSighted: true, firstMow: plus(5) }, tok);
  await call('POST', '/api/nature-strip', { propertyId: props[1], customerId: custs[1], reason: 'Recovering from a knee replacement for several months.', livesThere: true }, tok);
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const login = async (ctx, user, pass) => {
    const page = await ctx.newPage();
    await page.addInitScript((u) => { window.__LGERP__ = { apiUrl: u }; }, API);
    await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(1200);
    const inputs = page.locator('input'); await inputs.nth(0).fill(user); await inputs.nth(1).fill(pass);
    await page.getByText('Sign in', { exact: true }).click(); await sleep(3000);
    if (await page.getByText('Change your password').count()) {
      const ci = page.locator('input'); await ci.nth(0).fill(pass); await ci.nth(1).fill('Thistle-Harbour-77'); await ci.nth(2).fill('Thistle-Harbour-77');
      await page.getByText('Change password', { exact: true }).click(); await sleep(2500);
    }
    return page;
  };
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  let page = await login(ctx, 'gloria', 'lgerp');
  const shot = async (name, opts = {}) => { await sleep(1500); await page.screenshot({ path: path.join(OUT, `${name}.png`), ...opts }); console.log('shot', name); };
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
  const safe = async (name, fn) => { try { await fn(); } catch (e) { console.log('skip', name, String(e).slice(0, 160)); for (let k = 0; k < 3; k++) { await page.keyboard.press('Escape').catch(() => {}); await sleep(300); } const c = page.getByRole('button', { name: 'Close', exact: true }); if (await c.count()) await c.last().click().catch(() => {}); } };

  await safe('pi', async () => { await menu('Privacy & Erasure', 'Erasure Requests'); await page.getByRole('tab', { name: 'Personal Information Requests' }).click(); await sleep(1800); await shot('01-personal-information-requests');
    await page.locator('td', { hasText: 'See my information' }).first().click(); await sleep(1200); await page.getByRole('button', { name: 'Answer…' }).click(); await sleep(600); await page.getByRole('button', { name: 'Start from what the council holds' }).click(); await sleep(1500); await shot('02-answering-from-what-the-council-holds'); await page.getByRole('button', { name: 'Back', exact: true }).click(); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(600); });
  await safe('ft', async () => { await menu('Pool & Fire Safety', 'Fire Safety Time Requests'); await shot('03-fire-safety-time-requests', { fullPage: true });
    await page.locator('td', { hasText: 'Stay of notice' }).first().click(); await sleep(1200); await shot('04-a-stay-of-a-penalty-notice'); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(600); });
  await safe('fi', async () => { await menu('Permits & Approvals', 'Final Inspections'); await page.getByRole('button', { name: 'All', exact: true }).click(); await sleep(1500); await shot('05-final-inspections', { fullPage: true });
    await page.locator('td', { hasText: 'PA24002' }).first().click(); await sleep(1200); await page.getByRole('button', { name: 'Passed…', exact: true }).click(); await sleep(600); await shot('06-recording-a-pass'); await page.getByRole('button', { name: 'Back', exact: true }).click(); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(600); });
  await safe('rc', async () => { await menu('Rates', 'Rating Classification Requests', 'Day to day'); await shot('07-rating-classification-requests', { fullPage: true });
    await page.locator('td', { hasText: 'to Business' }).first().click(); await sleep(1200); await page.getByRole('button', { name: 'Uphold…' }).click(); await sleep(600); await shot('08-upholding-a-category-change'); await page.getByRole('button', { name: 'Back', exact: true }).click(); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(600); });
  await safe('ra', async () => { await menu('Rates', 'Rebate Applications', 'Day to day'); await shot('09-rebate-applications', { fullPage: true }); });
  await safe('br', async () => { await menu('Waste Bookings', 'Bin Service Requests'); await page.getByRole('button', { name: /Show the extra bins/ }).click(); await sleep(1200); await shot('10-bin-service-requests', { fullPage: true }); });
  await safe('ns', async () => { await menu('Job Costing', 'Nature Strip Help'); await shot('11-nature-strip-help', { fullPage: true }); });
  await safe('types', async () => { await menu('Permits & Approvals', 'Configure Permit Types'); await sleep(1500); await page.getByText('Standing plant on a road or footpath', { exact: false }).first().scrollIntoViewIfNeeded(); await shot('12-new-approval-types'); });
  await browser.close(); web.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); } catch {} try { web?.close(); apiProc?.kill(); } catch {} process.exit(1); });
