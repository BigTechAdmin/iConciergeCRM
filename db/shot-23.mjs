/* Screenshots for build 23 (works scheduling and My Jobs).
 * Usage: DATABASE_URL=… node shot-23.mjs */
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
const TEST_DB = 'lgerp_shot23';
const API_PORT = 3203, WEB_PORT = 4303;
const OUT = process.env.SHOT_OUT || '/root/shots23'; fs.mkdirSync(OUT, { recursive: true });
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
  // Field staff, with Job Costing to view only.
  const role = (await db.query(`INSERT INTO platform.app_role (code, name, permissions) VALUES ('FIELD_OFFICER','Field officer',$1) ON CONFLICT (code) DO UPDATE SET permissions=EXCLUDED.permissions RETURNING id`, [['jobs.view']])).rows[0].id;
  const people = [['sam.field', 'Sam Field'], ['priya.works', 'Priya Works'], ['tom.grader', 'Tom Grader'], ['lee.parks', 'Lee Parks']];
  const ids = {};
  for (const [u, n] of people) {
    await db.query(`INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password) VALUES ($1::text, $1::text || '@council.example', $2, crypt('Field-pass-2026!', gen_salt('bf', 8)), $3, true, false) ON CONFLICT (username) DO NOTHING`, [u, n, role]);
    ids[u] = (await db.query(`SELECT id FROM platform.app_user WHERE username=$1`, [u])).rows[0].id;
  }
  const crews = await call('POST', '/api/jobs/schedule/crews', { name: 'Roads North', leaderUserId: ids['priya.works'], memberIds: [ids['tom.grader'], ids['sam.field']] }, tok);
  const crew = crews.find((c) => c.name === 'Roads North');
  await call('POST', '/api/jobs/schedule/crews', { name: 'Parks and Reserves', leaderUserId: ids['lee.parks'], memberIds: [] }, tok);
  // Work to do.
  const mkJob = async (name, descr) => (await db.query(`INSERT INTO property.job (job_number, name, description, level, job_type_id, status, activity_code_id, start_date)
      SELECT meta.next_sequence_value('JOB_NUMBER'), $1, $2, 'job', job_type_id, 'open', activity_code_id, current_date FROM property.job WHERE level='job' AND status='open' ORDER BY job_number LIMIT 1 RETURNING id`, [name, descr])).rows[0].id;
  const J = {
    pothole: await mkJob('Pothole repair, Example Street', 'Three potholes reported outside numbers 12 to 18.'),
    sign: await mkJob('Replace damaged give way sign', 'Sign knocked over at the roundabout.'),
    drain: await mkJob('Clear blocked stormwater pit', 'Pit full of leaves, water pooling across the footpath.'),
    footpath: await mkJob('Footpath trip hazard grinding', 'Lifted slab near the bus stop.'),
    mow: await mkJob('Reserve mowing, Example Park', 'Fortnightly mow and edge.'),
    tree: await mkJob('Fallen branch removal', 'Branch across the shared path after the storm.'),
    line: await mkJob('Line marking refresh, school zone', 'Faded pedestrian crossing.'),
  };
  await mkJob('Kerb and gutter replacement', 'Cracked kerb, 20 metres.');
  await mkJob('Bus shelter glass replacement', 'One panel broken.');
  const today = plus(0);
  const V = async (job, who, date, start, dur, lat, lng, extra = {}) => call('POST', '/api/jobs/schedule/visits', { jobId: job, ...who, scheduledDate: date, startTime: start, durationMinutes: dur, latitude: lat, longitude: lng, ...extra }, tok);
  const s1 = await V(J.pothole, { assignedUserId: ids['sam.field'] }, today, '07:30', 90, -33.8150, 151.0030, { priority: 'high', instructions: 'Cone off the kerbside lane first. Cold mix is in the truck.' });
  const s2 = await V(J.sign, { assignedUserId: ids['sam.field'] }, today, '09:30', 45, -33.8105, 151.0120);
  const s3 = await V(J.drain, { assignedUserId: ids['sam.field'] }, today, '11:00', 60, -33.8190, 151.0180);
  await V(J.footpath, { assignedUserId: ids['sam.field'] }, today, '13:30', 120, -33.8235, 151.0075);
  await V(J.tree, { assignedUserId: ids['priya.works'], crewId: crew.id }, today, '08:00', 180, -33.8060, 150.9960, { priority: 'urgent' });
  await V(J.mow, { assignedUserId: ids['lee.parks'] }, today, '07:00', 240, -33.8280, 150.9990);
  await V(J.line, { assignedUserId: ids['tom.grader'] }, plus(1), '06:30', 180, -33.8120, 150.9900);
  await V(J.drain, { assignedUserId: ids['sam.field'] }, plus(2), '10:00', 60, -33.8190, 151.0180, { instructions: 'Return visit with the vacuum truck.' });
  await V(J.footpath, { assignedUserId: ids['sam.field'] }, plus(1), '13:00', 60, -33.8235, 151.0075);
  // Sam has done the first one and is on the way to the second.
  const samTok = (await call('POST', '/api/auth/login', { username: 'sam.field', password: 'Field-pass-2026!' })).token;
  await call('POST', `/api/jobs/schedule/visits/${s1.id}/status`, { action: 'arrive' }, samTok);
  await db.query(`UPDATE property.job_visit SET arrived_at = now() - interval '70 minutes' WHERE id=$1`, [s1.id]);
  await call('POST', `/api/jobs/schedule/visits/${s1.id}/status`, { action: 'complete', note: 'Three potholes filled with cold mix and rolled. Area swept.' }, samTok);
  await call('POST', `/api/jobs/schedule/visits/${s2.id}/status`, { action: 'en_route' }, samTok);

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
  const safe = async (name, fn) => { try { await fn(); } catch (e) { console.log('skip', name, String(e).slice(0, 160)); } };

  await safe('board', async () => { await menu('Job Costing', 'Works Scheduling'); await sleep(1500); await shot('01-works-scheduling-board', { fullPage: true }); });
  await safe('daymap', async () => { await page.locator('th button').first().click(); await sleep(9000); await page.evaluate(() => { const h = [...document.querySelectorAll('h3')].find((e) => e.textContent.startsWith('Visits on')); h?.scrollIntoView({ block: 'start' }); window.scrollBy(0, -20); }); await shot('02-the-days-visits-on-a-map'); });
  await safe('sched', async () => { await page.getByRole('button', { name: 'Schedule…' }).first().click(); await sleep(1200); await shot('03-scheduling-a-visit'); await page.getByRole('button', { name: 'Cancel', exact: true }).last().click(); await sleep(800); });
  await safe('visit', async () => { await page.locator('.lg-works-board__visit', { hasText: 'Fallen branch' }).first().click(); await sleep(9000); await shot('04-a-visit'); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await safe('crews', async () => { await page.getByRole('button', { name: 'Crews…' }).click(); await sleep(1200); await shot('05-crews'); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });

  const phone = await browser.newContext({ viewport: { width: 400, height: 860 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  page = await login(phone, 'sam.field', 'Field-pass-2026!');
  await safe('my', async () => {
    const want = page.getByRole('button', { name: 'My Jobs', exact: true });
    if (!(await want.count())) { const burger = page.getByRole('button', { name: /menu/i }).first(); if (await burger.count()) { await burger.click(); await sleep(800); } }
    await menu('Job Costing', 'My Jobs'); await sleep(9000); await shot('06-my-jobs-on-a-phone');
    await page.locator('.lg-my-jobs__card').nth(2).evaluate((e) => e.scrollIntoView({ block: 'start' })); await shot('07-my-jobs-the-list');
  });
  await browser.close(); web.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); } catch {} try { web?.close(); apiProc?.kill(); } catch {} process.exit(1); });
