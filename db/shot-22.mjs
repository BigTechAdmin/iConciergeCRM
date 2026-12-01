/* Screenshots for build 22 (multilingual).
 *   CAPTURE=1 node shot-22.mjs   records the product phrases each screen asks for
 *                                (to /root/work21/i18n/shot-keys.json)
 *   node shot-22.mjs             loads the reviewed Arabic and Vietnamese wording
 *                                for those phrases (/root/work21/i18n/shot-tr.json)
 *                                into the screenshot database and takes the pictures
 * Nothing here calls an AI provider: the wording shown was written for the
 * pictures and loaded as corrections, exactly as a council's reviewer would. */
import { Pool } from 'pg';
import { spawn, execSync } from 'child_process';
import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import pw from '/opt/node-tools/node_modules/playwright-core/index.js';
const { chromium } = pw;
const require = createRequire(import.meta.url);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const CAPTURE = process.env.CAPTURE === '1';
const KEYS = '/root/work21/i18n/shot-keys.json', TR = '/root/work21/i18n/shot-tr.json';
const CHROME = (() => {
  for (const d of fs.readdirSync('/opt/pw-browsers').filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
    for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) { const p = `/opt/pw-browsers/${d}/${sub}`; if (fs.existsSync(p)) return p; }
  }
  return null;
})();
const TEST_DB = 'lgerp_shot22';
const API_PORT = 3000, WEB_PORT = 4304, RES_PORT = 4305;
const OUT = process.env.SHOT_OUT || '/root/shots22'; fs.mkdirSync(OUT, { recursive: true });
const DIST = path.join(ROOT, 'apps', 'web', 'dist'), RDIST = path.join(ROOT, 'apps', 'mobile', 'dist');
const adminUrl = new URL(process.env.DATABASE_URL); adminUrl.pathname = '/postgres';
const testUrl = new URL(process.env.DATABASE_URL); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.ico': 'image/x-icon' };
const API = `http://127.0.0.1:${API_PORT}`;
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 32);
async function call(method, p, body, tok) {
  const r = await fetch(API + p, { method, headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); try { return JSON.parse(t); } catch { return t; }
}
const serve = (dir, port) => http.createServer((req, res) => { const p = decodeURIComponent(req.url.split('?')[0]); let f = path.join(dir, p); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(dir, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res); }).listen(port);

// The product's own matcher, so a captured text maps to the catalogue phrase it is.
const { I18nService } = require(path.join(ROOT, 'apps', 'api', 'dist', 'i18n', 'i18n.service.js'));
const matcher = new I18nService(null, null); matcher.onModuleInit();

let apiProc, web, rweb, admin, browser;
(async () => {
  admin = new Pool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  const db = new Pool({ connectionString: testUrl.toString() });
  await db.query(`UPDATE property.i18n_language SET is_enabled=true WHERE code IN ('ar','vi','zh-Hans','el','it')`).catch(() => db.query(`UPDATE property.i18n_language SET is_enabled=true WHERE code IN ('ar','vi')`));
  if (!CAPTURE) {
    const tr = JSON.parse(fs.readFileSync(TR, 'utf8'));
    for (const lang of Object.keys(tr)) for (const [src, t] of Object.entries(tr[lang])) {
      await db.query(`INSERT INTO property.i18n_translation (lang, source_hash, source_text, translated, origin, reviewed) VALUES ($1,$2,$3,$4,'manual',true) ON CONFLICT (lang, source_hash) DO UPDATE SET translated=EXCLUDED.translated`, [lang, hash(src), src, t]);
    }
    await db.query(`UPDATE property.i18n_language SET reviewed_at=now() WHERE code IN ('ar','vi')`).catch(() => {});
  }
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(API_PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]), JOB_WORKER: 'false', I18N_RATE_LIMIT: '100000' }, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(API + '/health')).ok) break; } catch {} await sleep(500); }
  const tok = (await call('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).token;
  web = serve(DIST, WEB_PORT); rweb = serve(RDIST, RES_PORT);

  // A resident, signed up for the app.
  const cust = (await db.query(`SELECT r.customer_id AS id, c.email FROM property.property_role r JOIN property.customer c ON c.id=r.customer_id WHERE r.is_current AND c.email IS NOT NULL AND c.is_active ORDER BY r.created_at LIMIT 1`)).rows[0];
  await db.query(`DELETE FROM property.portal_account WHERE lower(email)=lower($1)`, [cust.email]).catch(() => {});
  await db.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,$2, crypt('Resident!1', gen_salt('bf',10)), true, now())`, [cust.id, cust.email]);

  const seen = { ar: new Set(), vi: new Set() };
  const record = (page, lang) => page.on('request', (r) => { if (r.url().includes('/api/i18n/translate') && r.method() === 'POST') { try { for (const t of r.postDataJSON()?.texts || []) seen[lang].add(t); } catch {} } });

  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const safe = async (name, fn) => { try { await fn(); } catch (e) { console.log('skip', name, String(e).slice(0, 160)); } };

  // ---- staff, in Arabic -------------------------------------------------------------
  await call('PUT', '/api/i18n/me', { language: 'ar' }, tok);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript((u) => { window.__LGERP__ = { apiUrl: u }; try { localStorage.setItem('lg.i18n.DEMO.lang', 'ar'); } catch {} }, API);
  let page = await ctx.newPage(); record(page, 'ar');
  const shot = async (name, opts = {}) => { await sleep(2500); await page.screenshot({ path: path.join(OUT, `${name}.png`), ...opts }); console.log('shot', name); };
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(2500);
  await shot('01-staff-sign-in-in-arabic');
  const inputs = page.locator('input'); await inputs.nth(0).fill('gloria'); await inputs.nth(1).fill('lgerp');
  await page.locator('button[type="submit"], button.lg-btn').first().click(); await sleep(3500);
  if (await page.locator('input[type="password"]').count() >= 3) {
    const ci = page.locator('input[type="password"]'); await ci.nth(0).fill('lgerp'); await ci.nth(1).fill('Thistle-Harbour-77'); await ci.nth(2).fill('Thistle-Harbour-77');
    await page.locator('button.lg-btn').first().click(); await sleep(2500);
  }
  await safe('home', async () => { await sleep(3000); await shot('02-staff-home-in-arabic'); });
  await safe('lang', async () => {
    await page.evaluate(() => { const b = [...document.querySelectorAll('#lg-sidebar button')].find((e) => /administration|الإدارة/i.test(e.textContent || '')); b?.click(); }); await sleep(800);
    await page.evaluate(() => { const b = [...document.querySelectorAll('#lg-sidebar button')].find((e) => (e.textContent || '').trim() === 'Languages' || (e.textContent || '').trim() === 'اللغات'); b?.click(); }); await sleep(3000);
    await shot('03-languages-screen-in-arabic');
  });

  // ---- resident, in Vietnamese -------------------------------------------------------
  const rctx = await browser.newContext({ viewport: { width: 402, height: 860 }, deviceScaleFactor: 2, isMobile: true });
  await rctx.addInitScript(() => { try { localStorage.setItem('lg.i18n.DEMO.lang', 'vi'); } catch {} });
  page = await rctx.newPage(); record(page, 'vi');
  await page.goto(`http://127.0.0.1:${RES_PORT}/`, { waitUntil: 'networkidle' }); await sleep(4000);
  await shot('04-resident-sign-in-in-vietnamese');
  const rin = page.locator('input'); await rin.nth(0).fill(cust.email); await rin.nth(1).fill('Resident!1');
  await page.getByText(/^(Sign in|Đăng nhập)$/).filter({ visible: true }).last().click(); await sleep(5000);
  await shot('05-resident-home-in-vietnamese');
  await safe('acct', async () => {
    const l = page.getByText(/^(Account|Tài khoản|My Account|Tài khoản của tôi)$/).filter({ visible: true });
    if (await l.count()) { await l.first().click(); await sleep(3000); const pill = page.getByText(/^(Change Password|Đổi mật khẩu)$/).filter({ visible: true }); if (await pill.count()) await pill.first().evaluate((e) => e.scrollIntoView({ block: 'center' })); await shot('06-resident-choosing-a-language'); }
  });

  if (CAPTURE) {
    const out = {};
    for (const lang of Object.keys(seen)) { const keys = new Set(); for (const t of seen[lang]) { const m = matcher.match(t); if (m) keys.add(m.key); } out[lang] = [...keys].sort(); }
    fs.writeFileSync(KEYS, JSON.stringify(out, null, 1)); console.log('captured', Object.entries(out).map(([k, v]) => `${k}:${v.length}`).join(' '));
  }
  await browser.close(); web.close(); rweb.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); web?.close(); rweb?.close(); apiProc?.kill(); } catch {} process.exit(1); });
