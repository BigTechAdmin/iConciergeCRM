/* Document-migration wizard screenshots.
 *
 * Drives the new "Scanned Documents & Files" step of Administration → Set Up
 * Your Council in a real browser, against a real API with a real document folder
 * declared, and captures the four states that matter:
 *
 *   docmig-nosource   nothing declared — the honest empty state that names the
 *                     setting an administrator has to change, instead of a file
 *                     picker that would 400 later.
 *   docmig-source     the declared folders, with the one that is a system
 *                     directory shown as refused. There is no text box, which is
 *                     the whole security design of this step.
 *   docmig-preview    the dry run: what it would add, how many gigabytes it will
 *                     move and WHERE, and the rows whose files are not there.
 *   docmig-loaded     the committed load, its reconciliation sentence, and Undo.
 *   docmig-failures   the per-row failures, close up.
 *
 * Usage:  DATABASE_URL=… node shot-docmig.mjs
 */
import { Pool } from 'pg';
import { spawn, execSync } from 'child_process';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
// playwright-core is CommonJS and outside this repo's module tree — imported by
// absolute path (default export) so nothing is symlinked into db/node_modules,
// which package.sh would reject.
import pw from '/opt/node-tools/node_modules/playwright-core/index.js';
const { chromium } = pw;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const CHROME = '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const TEST_DB = 'lgerp_shot_docmig';
const API_PORT = 3107, WEB_PORT = 4179;
const OUT = path.join(ROOT, 'shots'); fs.mkdirSync(OUT, { recursive: true });
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-shotdoc-'));
const SOURCE = path.join(SCRATCH, 'records-export');
const ARCHIVE = path.join(SCRATCH, 'archive-2004');
const FS_DIR = path.join(SCRATCH, 'attachments');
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

let apiProc, webServer, admin, browser;
async function stopApi() { try { if (apiProc) apiProc.kill(); } catch { /* ignore */ } apiProc = null; await sleep(700); }
async function startApi(env, extra) {
  await stopApi();
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')], {
    env: { ...env, PORT: String(API_PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, ...extra }, stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${API_PORT}/health`)).ok) return true; } catch { /* retry */ } await sleep(500); }
  return false;
}
async function cleanup() {
  try { if (browser) await browser.close(); } catch { /* ignore */ }
  await stopApi();
  try { if (webServer) webServer.close(); } catch { /* ignore */ }
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch { /* ignore */ }
  try { await admin.end(); } catch { /* ignore */ }
  try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch { /* ignore */ }
}

(async () => {
  admin = new Pool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
  execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });

  // A council's export, as it would sit on a records share.
  const pdf = (t) => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from(t), Buffer.alloc(40 * 1024, 0x20)]);
  const put = (rel, buf) => { const f = path.join(SOURCE, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); };
  fs.mkdirSync(ARCHIVE, { recursive: true });
  fs.mkdirSync(FS_DIR, { recursive: true });

  const db = new Pool({ connectionString: testUrl.toString() });
  const props = (await db.query(`SELECT property_number AS v FROM property.property ORDER BY property_number LIMIT 40`)).rows.map((r) => r.v);
  const custs = (await db.query(`SELECT customer_number AS v FROM property.customer ORDER BY customer_number LIMIT 12`)).rows.map((r) => r.v);
  const assess = (await db.query(`SELECT assessment_number AS v FROM property.rate_assessment ORDER BY assessment_number LIMIT 12`)).rows.map((r) => r.v);
  await db.end();

  const rows = [];
  const cell = (v) => (/["\n\r,]/.test(String(v ?? '')) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v ?? ''));
  props.forEach((p, i) => {
    put(`certificates/2019/${p}-s107.pdf`, pdf(`s10.7 certificate for ${p}`));
    rows.push([`certificates/2019/${p}-s107.pdf`, 'property', p, 'Section 10.7 Planning Certificate', 'Certificate', '14/03/2019', 'Authority']);
  });
  assess.forEach((a, i) => {
    put(`notices/2021/${a}.pdf`, pdf(`rate notice ${a}`));
    rows.push([`notices/2021/${a}.pdf`, 'assessment', a, 'Rate notice 2021/22', 'Rate Notice', '01/07/2021', 'Authority']);
  });
  custs.forEach((c, i) => {
    put(`correspondence/${c}-letter.pdf`, pdf(`letter to ${c}`));
    rows.push([`correspondence/${c}-letter.pdf`, 'customer', c, 'Hardship correspondence', 'Correspondence', '09/11/2020', 'TRIM']);
  });
  // The rows a real export index always has: files that were deleted years ago,
  // a failed scan, and something that is not a document at all.
  put('certificates/2019/EMPTY-scan.pdf', Buffer.alloc(0));
  put('archive/index.exe', Buffer.from('MZ'));
  rows.push(['certificates/2011/missing-scan.pdf', 'property', props[0], 'Certificate (archived)', 'Certificate', '', 'Authority']);
  rows.push(['certificates/2019/EMPTY-scan.pdf', 'property', props[1], 'Certificate (re-scan needed)', 'Certificate', '', 'Authority']);
  rows.push(['archive/index.exe', 'property', props[2], 'Old index', '', '', 'Authority']);
  rows.push(['certificates/2019/' + props[3] + '-s107.pdf', 'property', 'P-CLOSED-2016', 'Certificate for a consolidated property', 'Certificate', '', 'Authority']);

  const manifest = path.join(SCRATCH, 'document-index.csv');
  fs.writeFileSync(manifest,
    ['File Path,Record Type,Record Number,Document Title,Document Type,Document Date,Source System',
      ...rows.map((r) => r.map(cell).join(','))].join('\n') + '\n');

  webServer = serveWeb(); await sleep(300);
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 980 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.addInitScript((p) => { window.__LGERP__ = { apiUrl: p }; }, `http://127.0.0.1:${API_PORT}`);

  const shot = async (name) => {
    const f = path.join(OUT, `docmig-${name}.png`);
    await page.screenshot({ path: f });
    console.log('  saved', path.basename(f));
  };
  const signIn = async () => {
    await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(1500);
    // The API is restarted between shots. Whether that signs this browser out
    // depends on how the token was minted, so ask the page rather than assume.
    if (!(await page.locator('input[type=password]').count())) return;
    const inputs = page.locator('input');
    await inputs.nth(0).fill('gloria'); await inputs.nth(1).fill('lgerp');
    await page.getByText('Sign in', { exact: true }).click(); await sleep(2500);
    await page.waitForLoadState('networkidle'); await sleep(600);
    if (await page.getByText('Change your password').count()) {
      const ci = page.locator('input'); await ci.nth(0).fill('lgerp'); await ci.nth(1).fill('Thistle-Harbour-77'); await ci.nth(2).fill('Thistle-Harbour-77');
      await page.getByText('Change password', { exact: true }).click(); await sleep(2500);
      await page.waitForLoadState('networkidle'); await sleep(800);
    }
  };
  const openStep = async () => {
    const search = page.getByPlaceholder(/Search menu/i).first();
    await search.fill(''); await sleep(200); await search.fill('Set Up Your Council'); await sleep(900);
    await page.getByText('Set Up Your Council', { exact: true }).filter({ visible: true }).first().click();
    await sleep(2500);
    // The menu search leaves a click-away backdrop over the page; dismiss it, or
    // every click below lands on the overlay instead of the step rail.
    await page.keyboard.press('Escape'); await sleep(400);
    await page.mouse.click(1200, 940); await sleep(500);
    await page.getByText('Scanned Documents & Files', { exact: true }).filter({ visible: true }).first()
      .click({ force: true });
    await sleep(1500);
  };

  // ---- 1. Nothing declared -------------------------------------------------
  if (!await startApi(env, { ATTACHMENT_STORAGE: 'filesystem', ATTACHMENT_DIR: FS_DIR })) throw new Error('API did not start');
  await signIn(); await openStep();
  await shot('nosource');

  // ---- 2. Folders declared -------------------------------------------------
  if (!await startApi(env, {
    ATTACHMENT_STORAGE: 'filesystem', ATTACHMENT_DIR: FS_DIR, ATTACHMENT_ENCRYPTION: 'on',
    LGERP_SECRET_KEY_FILE: path.join(SCRATCH, 'keyring.json'),
    MIGRATION_DOCUMENT_ROOTS: [SOURCE, ARCHIVE, '/etc'].join(';'),
  })) throw new Error('API did not restart');
  await signIn(); await openStep();
  await shot('source');

  // ---- 3. The dry run ------------------------------------------------------
  // Choose the export folder first. There are two usable ones here, so the step
  // deliberately does not choose for you.
  await page.locator('input[type=radio][name="lg-doc-source"]').first().check({ force: true });
  await sleep(400);
  await page.locator('input[type=file]').first().setInputFiles(manifest);
  await sleep(2500);
  // Column mapping → value mapping → preview.
  const next = page.getByText('Next: match the values', { exact: false }).first();
  if (await next.count()) { await next.dispatchEvent('click'); await sleep(900); }
  const prev = page.getByText('Preview this file', { exact: false }).first();
  if (await prev.count()) { await prev.dispatchEvent('click'); }
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    if (await page.getByText('Load it for real', { exact: false }).count()) break;
  }
  await sleep(800);
  await shot('preview');

  // ---- 4. The commit -------------------------------------------------------
  const commit = page.getByText('Load it for real', { exact: false }).first();
  await commit.dispatchEvent('click');
  for (let i = 0; i < 90; i++) {
    await sleep(1000);
    if (await page.getByText('Undo this load', { exact: false }).count()) break;
  }
  await sleep(1000);
  await shot('loaded');

  // ---- 5. The failures, close up ------------------------------------------
  // The step body scrolls inside its own container, so scrolling the window
  // does nothing — find the scroll box and move it to the failures table.
  const failures = page.getByText('Rows that did not load', { exact: false }).first();
  if (await failures.count()) {
    // The app shell is a fixed-height frame with the step body scrolling inside
    // it, so a taller window is what shows the whole verdict — the counts, the
    // checks and every rejected row — in one image.
    await page.setViewportSize({ width: 1440, height: 2200 });
    await sleep(1200);
    await shot('failures');
  }

  await cleanup(); console.log('Done.'); process.exit(0);
})().catch(async (e) => { console.error('Document-migration screenshots failed:', e.message); try { await cleanup(); } catch { /* ignore */ } process.exit(1); });
