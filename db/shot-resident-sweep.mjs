/* EVERY RESIDENT SCREEN, MEASURED, AND NOTHING OF ANYBODY ELSE'S ON ANY OF THEM.
 *
 * WHY THIS EXISTS. The staff app has db/shot-sweep.mjs, which walks every menu
 * destination in a real browser and answers two questions no source read can:
 * how long is this screen, and is there anything on it nobody can reach. The
 * resident app had nothing of the kind. It is the half of the product a hundred
 * thousand people use and the half where a mistake is a privacy incident rather
 * than an inconvenience, so it is the half that most needed one.
 *
 * It asks THREE questions per screen.
 *
 *   1. HOW LONG IS IT, in screens (height ÷ 900 at a phone viewport). A council
 *      app that needs four swipes to reach the button is one people ring the
 *      council instead of using.
 *
 *   2. IS ANYTHING CUT OFF. An element whose own content exceeds its box while
 *      its own overflow is `hidden` or `clip` is content that is rendered and
 *      that no amount of scrolling reaches. That is the fault that stranded
 *      fourteen steps of the staff setup wizard, and it looks identical to a
 *      long screen in a screenshot. Form controls are skipped: an input whose
 *      value is longer than the box scrolls internally, so it is never a hole.
 *
 *   3. IS ANY OF IT SOMEBODY ELSE'S. This is the one that matters.
 *
 * ---- THE PRIVACY SWEEP, AND WHY IT IS NOT A DUPLICATE OF securitytest.js ----
 *
 * db/securitytest.js drives 145 resident-reachable ROUTES as resident B against
 * resident A's objects and walks every response body. It is thorough and it is
 * about the API.
 *
 * This is about the SCREEN. A response can be correctly scoped and the app can
 * still put somebody else's name in front of a resident: a cached list rendered
 * after a sign-out and back in as another person, a duplicate-request panel that
 * names the original reporter, a notification whose body was composed for
 * somebody else, a summary tile counting the whole council. None of those are
 * API faults and none of them would fail that suite.
 *
 * So two residents are created with deliberately unmistakable details — a
 * surname, a street, an email and a request reference that occur nowhere else in
 * the seed — resident B lodges a request, and then resident A signs in and every
 * screen's rendered text is scanned for any of B's tokens. A hit is a failure
 * with the screen named.
 *
 * Usage:  DATABASE_URL=… node shot-resident-sweep.mjs [tag] [--shots]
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
const TEST_DB = 'lgerp_resident_sweep';
const API_PORT = 3141, WEB_PORT = 4211;
const args = process.argv.slice(2);
const TAG = args.find((a) => !a.startsWith('--')) || 'now';
const SHOOT = args.includes('--shots');
const DRILL = args.includes('--drill');
const OUT = path.join(ROOT, 'shots'); fs.mkdirSync(OUT, { recursive: true });
const DIST = path.join(ROOT, 'apps', 'mobile', 'dist');
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0; const fails = [];
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ✓  ${name}${detail ? '   ' + detail : ''}`); }
  else { fail++; fails.push(name); console.log(`  ✗  ${name}${detail ? '   ' + detail : ''}`); }
};

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
function serveWeb() {
  return http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.split('?')[0]);
    let f = path.join(DIST, p);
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

const H = (tok) => ({ 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) });
async function call(method, p, body, tok) {
  const r = await fetch(`http://127.0.0.1:${API_PORT}${p}`, { method, headers: H(tok), body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, raw: t };
}

/* The measurement, run inside the page. Same shape as the staff sweep's, so the
   two report the same thing in the same words about the two halves of the
   product. */
const PROBE = `(() => {
  const CLIP = 24;
  const out = { height: document.documentElement.scrollHeight, clips: [], truncated: [], scroller: 'the document', scrollers: 0 };
  const name = (el) => {
    const cls = (el.className && typeof el.className === 'string')
      ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '';
    const role = el.getAttribute && el.getAttribute('role') ? '[role=' + el.getAttribute('role') + ']' : '';
    const txt = (el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 44);
    return el.tagName.toLowerCase() + cls + role + (txt ? ' :: ' + txt : '');
  };
  for (const el of document.querySelectorAll('*')) {
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    /* ---- HOW LONG THE SCREEN IS, in an app that does not scroll the document.
       The staff app scrolls the window, so document height IS screen length
       there. This one is a React Native app: every screen is a full-height flex
       box with a ScrollView inside it, so the document is exactly one viewport
       tall on every screen in the product and measuring it answers nothing. The
       length of the screen is how far the content inside that scroller runs,
       plus whatever fixed chrome sits above it. */
    if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && r.width > innerWidth * 0.6) {
      out.scrollers++;
      const full = Math.max(0, r.top) + el.scrollHeight;
      /* A screen whose content FITS reports the document height, and that is
         right rather than a fallback: one viewport of content is one screen. So
         what is counted above, and asserted on below, is whether the scroller
         was FOUND — not whether it happened to be the taller of the two. */
      if (full > out.height) { out.height = full; out.scroller = name(el); }
    }
    const cutY = el.scrollHeight - el.clientHeight;
    const cutX = el.scrollWidth - el.clientWidth;
    if (cutY > CLIP && (cs.overflowY === 'hidden' || cs.overflowY === 'clip')) out.clips.push({ axis: 'y', by: cutY, who: name(el) });
    /* ---- TRUNCATION IS NOT THE SAME FAULT AS CLIPPING ---------------------
       Kept identical to the staff sweep's rule (db/shot-sweep.mjs), because
       the two halves of the product are measured by one question. A one-line
       cell ending in an ellipsis that carries the whole string in its own
       tooltip has SAID it was shortened and handed the reader the rest; text
       cut with no sign and no remainder is the fault this looks for. Narrow on
       purpose: the ellipsis must be real, the tooltip must exist, and it must
       contain the text being shortened. Never applied on the y axis.
       In this app it should exempt nothing at all — react-native-web does not
       render a title attribute, and that is worth knowing rather than assuming. */
    const flat = (t) => String(t || '').replace(/\s+/g, ' ').trim();
    const tip = flat(el.getAttribute && (el.getAttribute('title') || el.getAttribute('aria-label')));
    const whole = flat(el.textContent);
    const toldAndReachable = cs.textOverflow === 'ellipsis' && tip.length > 0 && whole.length > 0 && tip.includes(whole);
    if (cutX > CLIP && (cs.overflowX === 'hidden' || cs.overflowX === 'clip')) {
      if (toldAndReachable) out.truncated.push({ by: cutX, who: name(el) });
      else out.clips.push({ axis: 'x', by: cutX, who: name(el) });
    }
  }
  const seen = new Map();
  for (const c of out.clips) { const k = c.axis + '|' + c.who; if (!seen.has(k) || seen.get(k).by < c.by) seen.set(k, c); }
  out.clips = [...seen.values()].sort((a, b) => b.by - a.by);
  /* BOTH spellings of the screen's text, and deliberately so. innerText is what
     a person can read. textContent also returns what is in the DOM but hidden:
     a collapsed panel, an aria-hidden node, a row scrolled out of a virtualised
     list. For a privacy scan the hidden copy is the more interesting one,
     because a name that is in the page is a name that a stylesheet change, a
     screen reader or a View Source away from being read. */
  out.text = (document.body.innerText || '') + '\\n' + (document.body.textContent || '');

  /* ---- HOW MUCH OF THE SCREEN IS PROSE ------------------------------------
     Height alone cannot answer "is this screen text heavy", and on a register
     it answers the wrong question entirely: My Service Requests measures 3.8
     screens, and every pixel of that is the resident's own request cards. A
     list of records being long is a list, not a wall of words.

     So prose is counted separately, and counted as what it is: text that is
     NOT the label of something you can press, not a heading, and long enough
     to be a sentence rather than a value. The two numbers that matter are the
     total, and the longest single run — because one eight-hundred-character
     paragraph is a harder screen to read than eight hundred characters spread
     over a form's field hints. */
  let prose = 0, biggest = 0, biggestText = '';
  const interactive = (el) => {
    for (let n = el; n; n = n.parentElement) {
      const r = n.getAttribute && n.getAttribute('role');
      if (r === 'button' || r === 'link' || r === 'menuitem' || r === 'tab' || r === 'switch' || r === 'checkbox') return true;
      if (n.tagName === 'BUTTON' || n.tagName === 'A' || n.tagName === 'LABEL') return true;
    }
    return false;
  };
  for (const el of document.querySelectorAll('div,span,p')) {
    if (el.children.length) continue;                 // leaf text nodes only
    const t = (el.textContent || '').trim().replace(/\\s+/g, ' ');
    if (t.length < 45) continue;                      // a value or a label, not a sentence
    const r = el.getBoundingClientRect();
    if (r.width < 2) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    if (el.getAttribute('role') === 'heading' || /^H[1-6]$/.test(el.tagName)) continue;
    if (interactive(el)) continue;
    prose += t.length;
    if (t.length > biggest) { biggest = t.length; biggestText = t.slice(0, 90); }
  }
  out.prose = prose; out.biggest = biggest; out.biggestText = biggestText;
  return out;
})()`;

(async () => {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    console.error('apps/mobile/dist is not exported. Run the expo export first.');
    process.exit(2);
  }
  admin = new Pool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
  execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(API_PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(`http://127.0.0.1:${API_PORT}/health`); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('API did not start'); await cleanup(); process.exit(2); }
  tdb = new Pool({ connectionString: testUrl.toString() });

  /* ---- TWO RESIDENTS, AND B's DETAILS ARE DELIBERATELY UNMISTAKABLE -------
     Every token below is chosen so that a match anywhere on A's screen cannot
     be a coincidence or a seeded value: a surname, a street, an email and a
     request reference that occur nowhere else in the demonstration data. */
  const staff = (await call('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  if (!staff) { console.error('staff sign-in failed'); await cleanup(); process.exit(2); }

  const custs = (await tdb.query(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 2`)).rows;
  if (custs.length < 2) { console.error('the seed needs two customers'); await cleanup(); process.exit(2); }
  const [A, B] = custs;
  await tdb.query(`UPDATE property.customer SET email='sweep.a@example.com', first_name='Aaa', last_name='Sweepalpha' WHERE id=$1`, [A.id]);
  await tdb.query(`UPDATE property.customer SET email='zzyzx.privacyprobe@example.com', first_name='Zzyzx', last_name='Privacyprobe' WHERE id=$1`, [B.id]);

  /* B's own property, with a street name that exists nowhere else. */
  const propB = (await tdb.query(
    `SELECT id FROM property.property ORDER BY property_number DESC LIMIT 1`)).rows[0];
  await tdb.query(`UPDATE property.property SET formatted_address='88 Quincunx Parade, Privacyprobeville NSW 2999' WHERE id=$1`, [propB.id]);
  await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`, [propB.id, B.id]);

  /* A's own property, so A's screens have something real of their own. */
  const propA = (await tdb.query(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`)).rows[0];
  await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`, [propA.id, A.id]);
  await tdb.query(`INSERT INTO property.rate_assessment (assessment_number, property_id, balance, is_active) VALUES ($1,$2,$3,true)`,
    ['SWEEP-A-1', propA.id, 742.19]);

  /* A REQUEST THAT IS B's, lodged at B's address, with a reference A must never
     see. This is the row most likely to leak: a duplicate check, a "previously
     reported" panel or a noticeboard are all places another reporter's details
     have surfaced in products of this kind. */
  const srType = (await tdb.query(
    `SELECT id FROM property.sr_request_type WHERE is_public AND is_active ORDER BY code LIMIT 1`)).rows[0];
  const srB = (await tdb.query(
    `INSERT INTO property.service_request (reference_number, type_id, customer_id, property_id, description, status_id)
     VALUES ('SWEEPB-9001', $1, $2, $3, 'Quincunx Parade streetlight reported by Privacyprobe',
             (SELECT id FROM property.sr_status ORDER BY sort_order LIMIT 1)) RETURNING id`,
    [srType.id, B.id, propB.id])).rows[0];

  const TOKENS = [
    ['Privacyprobe', "B's surname"],
    ['Zzyzx', "B's first name"],
    ['zzyzx.privacyprobe@example.com', "B's email"],
    ['Quincunx Parade', "B's street"],
    ['SWEEPB-9001', "B's request reference"],
  ];

  /* Portal accounts, made the way an officer makes one: from the customer
     record, with the password relayed once. The customer's email was set above
     and that is the address the account is created against, so the order
     matters and is not interchangeable. */
  const madeA = await call('POST', `/api/customers/${A.id}/portal-password`, {}, staff);
  const pwA = madeA.body?.password;
  if (!pwA) { console.error('no portal password for A:', madeA.status, madeA.raw.slice(0, 200)); await cleanup(); process.exit(2); }
  const loginA = await call('POST', '/api/portal/login', { email: 'sweep.a@example.com', password: pwA });
  if (!loginA.body?.token) { console.error('resident A could not sign in:', loginA.raw.slice(0, 200)); await cleanup(); process.exit(2); }

  webServer = serveWeb(); await sleep(400);
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 420, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.addInitScript((u) => { window.__LGERP__ = { apiUrl: u, council: 'DEMO' }; }, `http://127.0.0.1:${API_PORT}`);
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' });
  await sleep(1600);
  const inputs = page.locator('input');
  await inputs.nth(0).fill('sweep.a@example.com');
  await inputs.nth(1).fill(pwA);
  await page.getByText('Sign in', { exact: true }).first().click();
  await sleep(3000);
  if (!(await page.getByRole('button', { name: 'Open the menu', exact: true }).count())) {
    console.error('resident A did not get past the sign-in screen. What is on it:\n'
      + (await page.evaluate('document.body.innerText')).slice(0, 600));
    await browser.close(); await cleanup(); process.exit(2);
  }

  const home = async () => {
    try {
      await page.getByRole('button', { name: 'Open the menu', exact: true }).first().click();
      await sleep(900);
      await page.getByRole('menuitem', { name: 'Home', exact: true }).first().click();
      await sleep(1400);
    } catch { /* already there */ }
  };

  /* The screen's own heading, read out of the DOM rather than through a role
     query: react-native-web renders accessibilityRole="header" as an <h1> on
     some elements and role="heading" on others, and a sweep that silently
     found no heading would report every screen as landing on the one before
     it. Both spellings are asked for, and the drawer's own heading is excluded
     because it is not a screen title. */
  const titleNow = () => page.evaluate(`(() => {
    const els = [...document.querySelectorAll('h1,h2,h3,h4,[role="heading"]')];
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const t = (el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ');
      if (t && t.length < 70) return t;
    }
    return '';
  })()`);

  /* Close the drawer by its scrim, which is what a finger does. Escape is not
     a reliable close on a react-native-web Modal. */
  const shutMenu = async () => {
    try { await page.mouse.click(400, 500); } catch {}
    await sleep(600);
  };

  /* EVERY DESTINATION THE APP OFFERS, read off the running app rather than from
     a list here: a list would go stale the first time a module is added, and a
     sweep that silently stops covering a screen is worse than no sweep. */
  await page.getByRole('button', { name: 'Open the menu', exact: true }).first().click();
  await sleep(1000);
  const menu = await page.evaluate(() => [...document.querySelectorAll('[role="menuitem"]')]
    .map((el) => (el.getAttribute('aria-label') || el.textContent || '').trim())
    .filter((t) => t && t !== 'Sign out'));
  await shutMenu();

  console.log(`\n${menu.length} destination(s) in the resident menu.\n`);

  const rows = [];
  const clips = [];
  const truncated = [];
  const leaks = [];
  let seenTitles = new Set();

  /* One screen: measure it, report it, keep it. Used for the menu destinations
     and again for the record screen each register drills into, so a record
     screen is held to exactly the same two questions as a register. */
  const measure = async (label) => {
    const title = await titleNow();
    const probe = await page.evaluate(PROBE);
    const screens = probe.height / 900;
    rows.push({ label, title, screens, clips: probe.clips.length, scrollers: probe.scrollers,
      prose: probe.prose, biggest: probe.biggest, biggestText: probe.biggestText });
    const hits = TOKENS.filter(([t]) => probe.text.includes(t));
    const flag = `${probe.clips.length ? `  ** ${probe.clips.length} CLIPPED` : ''}${hits.length ? `  ** ${hits.length} PRIVACY` : ''}`;
    console.log(`  ${screens.toFixed(1).padStart(4)} ${String(probe.prose).padStart(5)}ch ${label} ("${title.slice(0, 28)}")${flag}`);
    for (const c of probe.clips) {
      console.log(`        ${c.axis === 'y' ? 'cut off below' : 'cut off to the right'} by ${Math.round(c.by)}px: ${c.who}`);
      clips.push({ label, ...c });
    }
    for (const t of probe.truncated || []) truncated.push({ label, ...t });
    for (const [t, what] of hits) {
      console.log(`        LEAK: ${what} ("${t}") is on this screen`);
      leaks.push({ label, token: t, what });
    }
    if (SHOOT || probe.clips.length || hits.length) {
      const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 34);
      try { await page.screenshot({ path: path.join(OUT, `res-${TAG}-${slug}.png`), fullPage: true }); } catch {}
    }
    return probe;
  };

  /* The walk, as a function, because it is run twice: once as an ordinary
     resident and once as a councillor. See the councillor pass below. */
  const walkMenu = async (labels, prefix = '') => {
  for (const label of labels) {
    await home();
    try {
      await page.getByRole('button', { name: 'Open the menu', exact: true }).first().click();
      await sleep(800);
      const item = page.getByRole('menuitem', { name: label, exact: true }).filter({ visible: true }).first();
      if (!(await item.count())) { console.log(`  --   ${label}: not in the menu`); await shutMenu(); continue; }
      await item.click({ timeout: 6000 });
      await sleep(2000);
    } catch { console.log(`  --   ${label}: could not be opened`); continue; }

    await measure(prefix + label);

    /* ---- AND THE RECORD BEHIND IT ------------------------------------------
       A register is a list of one-line summaries. The screen where a resident's
       own information is actually shown at length, and therefore the screen
       where somebody else's could appear, is the one behind the first row. The
       drill is what takes this sweep from the seventeen screens in the menu to
       the screens the product is mostly made of. */
    if (DRILL) {
      try {
        const rowBtn = page.locator('[role="button"], button').filter({ visible: true });
        const n = await rowBtn.count();
        let opened = '';
        for (let i = 0; i < n && !opened; i++) {
          const b = rowBtn.nth(i);
          const nm = ((await b.getAttribute('aria-label')) || (await b.textContent()) || '').trim();
          /* Not the chrome, and not anything that lodges, pays or deletes: this
             walk must not transact as a resident. */
          if (!nm || nm.length > 90) continue;
          if (/^(Open the menu|Back|Go back|Sign out|Home)$/i.test(nm)) continue;
          if (/\b(pay|lodge|submit|apply|new|book|report|delete|cancel|change|add)\b/i.test(nm)) continue;
          const before = await titleNow();
          await b.click({ timeout: 4000 });
          await sleep(1800);
          const after = await titleNow();
          if (after && after !== before) opened = nm;
        }
        if (opened) await measure(`${prefix}${label} › ${opened.slice(0, 40)}`);
      } catch { /* nothing to drill into on this register */ }
    }
  }
  };

  await walkMenu(menu);

  /* ---- THE SCREENS THAT ARE NOT IN THE MENU --------------------------------
   *
   * This sweep's claim is "every resident screen", and until now what it
   * actually walked was every MENU DESTINATION, which is not the same list. A
   * screen reached by pressing a button on another screen was invisible to it:
   * not measured, not scanned for the other resident's details, and — worst of
   * the three — not reported as missing. A sweep that cannot see a screen
   * reports a clean run over it.
   *
   * It stopped being an abstract gap when Sign-in & Security arrived. That one
   * screen shows the resident's email address, whether their second factor is
   * on, and their own sign-in history, which makes it the single most sensitive
   * screen in the resident app, and it is reached from a pill on Account and
   * from nowhere else. Change Password has always been in the same position.
   *
   * Listed rather than discovered, and each one ASSERTED to have been reached
   * below, so a button that is renamed or a screen that stops being offered
   * fails this rather than quietly shrinking the sweep.
   */
  const INNER = [
    { from: 'Account', press: 'Change Password' },
    { from: 'Account', press: 'Sign-in & Security' },
  ];
  const innerReached = [];
  for (const step of INNER) {
    const label = `${step.from} › ${step.press}`;
    await home();
    try {
      await page.getByRole('button', { name: 'Open the menu', exact: true }).first().click();
      await sleep(800);
      /* Matched on a substring because the menu's wording belongs to the
         council: `account` carries a label a council may override, and a sweep
         that hard-coded "Account Details" would report this screen missing on
         any council that renamed it. */
      const entry = page.getByRole('menuitem').filter({ hasText: step.from }).filter({ visible: true }).first();
      if (!(await entry.count())) { console.log(`  --   ${label}: "${step.from}" is not in the menu`); await shutMenu(); continue; }
      await entry.click({ timeout: 6000 });
      await sleep(2000);
      const btn = page.getByRole('button', { name: step.press, exact: true }).filter({ visible: true }).first();
      if (!(await btn.count())) { console.log(`  --   ${label}: no "${step.press}" button on ${step.from}`); continue; }
      await btn.click({ timeout: 6000 });
      await sleep(2200);
    } catch { console.log(`  --   ${label}: could not be opened`); continue; }
    await measure(label);
    innerReached.push(label);
  }

  /* ---- EVERY RESIDENT RESPONSE, SCANNED FOR THE SAME TOKENS ---------------
     Different question from the screens above, and from securitytest.js. That
     suite asks whether a route is scoped: can B reach A's object. This asks
     whether a correctly scoped response CONTAINS somebody else's details — a
     summary tile counting the whole council, a notification body composed for
     another person, a duplicate panel naming the original reporter. A token in
     a response body is a leak whether or not the app draws it today, because
     the next version of the screen might.

     check-duplicates is given B's own request type and B's own address on
     purpose: that is the single endpoint whose entire job is to tell a resident
     about somebody else's report. */
  const tokA = loginA.body.token;
  const RESIDENT_READS = [
    /* Every resident GET that takes no path parameter, read off
       apps/api/src/portal/portal.controller.ts. Listed rather than discovered
       so that a route ADDED to the controller and not added here shows up as a
       gap in the count below rather than as silence. */
    ...[
      'me', 'summary', 'app-config', 'nav', 'account', 'account/fields',
      'screens', 'properties', 'property-claims', 'notifications',
      'notifications/count', 'notification-preferences', 'assessments',
      'rates-payment-options', 'rates-receipts', 'rates-receipts/count',
      'direct-debits', 'hardship-options', 'hardship',
      /* Sign-in and security. Three reads that answer about the signed-in
         resident and take no identifier, which is exactly why they belong in
         this scan: a security screen is a natural place for a shared query to
         grow a column that names somebody. */
      'mfa', 'step-up', 'security-history',
      'service-requests', 'service-requests/drafts', 'service-request-types',
      'location-types', 'councillor-request-types', 'councillor-requests',
      'venue-lookups', 'venues', 'venue-fee-categories',
      'appointments', 'appointment-hosts', 'venue-bookings',
      'permit-types', 'permits', 'planning/lodgement',
      'development-applications', 'waste-types', 'waste-bookable-days',
      'waste-noticeboard', 'waste-bookings', 'consultations',
    ].map((r) => ['GET', '/api/portal/' + r]),
    /* AND THE ONE ENDPOINT WHOSE ENTIRE JOB IS TO TELL A RESIDENT ABOUT
       SOMEBODY ELSE'S REPORT. It is given the other resident's own request
       type at the other resident's own address, which is the input most likely
       to produce a leak and the one a kinder test would never send. */
    ['POST', '/api/portal/service-requests/check-duplicates',
      { typeId: srType.id, location: '88 Quincunx Parade, Privacyprobeville NSW 2999' }],
  ];
  const apiLeaks = [];
  /* RUN TWICE, AS BOTH ROLES, and the reason is a result this sweep produced
     and nearly swallowed. The councillor pass above sets is_councillor on the
     signed-in customer, and the two councillor endpoints that refuse an
     ordinary resident with 403 then answer. Scanned once, after that flag was
     set, the sweep reported "41 of 41 endpoints scanned" and looked like better
     coverage. It was not the same test: it had stopped being a scan of what a
     RESIDENT can read.
     So the resident scan runs before the flag is set and is allowed to collect
     its two refusals, because those refusals are the product being right, and
     the councillor scan runs after and reaches the two extra endpoints. Both
     are scanned for the same five tokens, and the councillor one matters more,
     because a councillor screen is the one place in this app whose job is to
     show work that came from other people. */
  const scanApi = async (who) => {
    let read = 0, refused = 0;
    for (const [m, p, b] of RESIDENT_READS) {
      const r = await call(m, p, b, tokA);
      if (r.status >= 400) { refused++; console.log(`  --   as ${who}, ${m} ${p}: HTTP ${r.status}, not scanned`); continue; }
      read++;
      for (const [t, what] of TOKENS) {
        /* The street is the one token that can appear innocently: it is the
           address of a PROPERTY, and the duplicate check is allowed to echo the
           location the resident typed back to them. What it may never do is
           attach it to the other person's match. */
        if (r.raw.includes(t)) {
          if (t === 'Quincunx Parade' && m === 'POST') continue;
          apiLeaks.push({ p: `${p} (as ${who})`, what, t });
          console.log(`  LEAK in ${m} ${p} as ${who}: ${what} ("${t}")`);
        }
      }
    }
    return { read, refused };
  };

  const residentScan = await scanApi('a resident');

  /* =======================================================================
   * AND AGAIN AS A COUNCILLOR, WHICH NOBODY HAD EVER MEASURED
   *
   * `property.customer.is_councillor` is set by staff on the Customer 360
   * screen, and the server resolves it on every portal request: Councillor
   * Requests are an elected member's channel into the organisation, not a
   * resident service. So a councillor's drawer carries entries an ordinary
   * resident's does not, and until now the sweep signed in as one resident and
   * every one of those screens went unmeasured and unscanned.
   *
   * It is also the pass where a leak is most likely, which is the better reason
   * to do it. A councillor screen is the one place in the resident app whose
   * job is to show work that came from OTHER people, so the five tokens are
   * worth more here than anywhere else in this file.
   *
   * Only the entries that are NEW are walked. The ones a councillor shares with
   * a resident were just measured, and measuring them twice would pad the
   * numbers while telling nobody anything.
   * ===================================================================== */
  await tdb.query(`UPDATE property.customer SET is_councillor=true WHERE id=$1`, [A.id]);
  await page.reload({ waitUntil: 'networkidle' });
  await sleep(2600);
  await page.getByRole('button', { name: 'Open the menu', exact: true }).first().click();
  await sleep(1100);
  const asCouncillor = await page.evaluate(() => [...document.querySelectorAll('[role="menuitem"]')]
    .map((el) => (el.getAttribute('aria-label') || el.textContent || '').trim())
    .filter((t) => t && t !== 'Sign out'));
  await shutMenu();
  const extra = asCouncillor.filter((t) => !menu.includes(t));
  console.log(`\n${asCouncillor.length} destination(s) as a councillor, ${extra.length} of them new.\n`);
  if (extra.length) await walkMenu(extra, 'councillor: ');

  const councillorScan = await scanApi('a councillor');

  console.log('\n──────── the longest resident screens ────────');
  for (const r of [...rows].sort((a, b) => b.screens - a.screens).slice(0, 10)) {
    console.log(`  ${r.screens.toFixed(1)}  ${r.label}`);
  }
  console.log('\n──────── the most prose, which is the different question ────────');
  for (const r of [...rows].sort((a, b) => b.prose - a.prose).slice(0, 12)) {
    console.log(`  ${String(r.prose).padStart(5)}ch  (longest run ${String(r.biggest).padStart(4)}ch)  ${r.label}`);
    if (r.biggest >= 200) console.log(`             "${r.biggestText}…"`);
  }

  console.log('\n──────── the checks ────────');
  ok(`Every destination in the resident menu was opened and measured`,
    rows.length >= Math.max(8, menu.length - 2), `${rows.length} of ${menu.length}`);
  ok('…and each one drew a screen with a heading of its own, rather than landing on the one before it',
    new Set(rows.map((r) => r.title)).size >= Math.max(6, Math.floor(rows.length * 0.7)),
    `${new Set(rows.map((r) => r.title)).size} distinct heading(s)`);
  ok('Every resident screen that is reached from inside another screen, rather than from the menu, was opened and measured too',
    innerReached.length === INNER.length,
    innerReached.length === INNER.length
      ? innerReached.join('; ')
      : `only ${innerReached.length} of ${INNER.length} reached: ${innerReached.join('; ') || 'none'}`);
  /* Reported rather than ignored, and expected to be ZERO here: react-native-web
     does not render a title attribute, so nothing in this app can earn the
     exemption. A number above zero means the resident app has grown a tooltip
     mechanism, which is worth noticing rather than quietly allowing. */
  console.log(`  shortened with the whole of it in a tooltip, which is not a hole: ${truncated.length}`);
  for (const t of truncated.slice(0, 8)) console.log(`     ${t.label}: ${Math.round(t.by)}px — ${t.who}`);
  ok('Nothing on any resident screen is cut off with no way to reach it',
    clips.length === 0, clips.length ? clips.map((c) => `${c.label}: ${c.axis} by ${Math.round(c.by)}px`).join('; ') : 'no clipped region on any screen');

  /* ---- THE CONTROL THAT WOULD HAVE CAUGHT THE FIRST VERSION OF THIS SWEEP --
     The first run of this harness measured every screen in the product at
     exactly 1.0 and reported a clean bill of health. It was not measuring the
     product: it measured document height, and in a React Native app the
     document is one viewport tall on every screen there is. A measurement that
     cannot tell seventeen different screens apart is not a measurement, so it
     is now asserted that it can. */
  const distinct = new Set(rows.map((r) => r.screens.toFixed(1)));
  ok('The height measurement discriminates between screens, rather than reporting one number for all of them',
    distinct.size >= 4, `${distinct.size} distinct height(s) across ${rows.length} screen(s)`);
  ok('…and it found the scroll container each screen actually scrolls, so a short screen is short rather than unmeasured',
    rows.filter((r) => r.scrollers > 0).length >= rows.length - 1,
    `${rows.filter((r) => r.scrollers > 0).length} of ${rows.length} screen(s) had a scroller the probe could see`);

  /* THE TOKENS HAVE TO BE FINDABLE AT ALL, or the privacy result above is a
     scan that matched nothing because it was looking for nothing. B's request
     is read back through a STAFF session, where it certainly should appear. */
  const staffSees = await call('GET', `/api/sr/requests/${srB.id}`, null, staff);
  ok('…and the probe tokens are real: the other resident\'s request is visible to staff, so a clean resident sweep means something',
    staffSees.status < 300 && JSON.stringify(staffSees.body || {}).includes('SWEEPB-9001'),
    `staff read of ${'SWEEPB-9001'} returned HTTP ${staffSees.status}`);

  ok('NO RESIDENT SCREEN SHOWS ANOTHER RESIDENT\'S NAME, ADDRESS, EMAIL OR REFERENCE',
    leaks.length === 0,
    leaks.length ? leaks.map((l) => `${l.label}: ${l.what}`).join('; ') : `${TOKENS.length} token(s) searched for on ${rows.length} screen(s)`);

  ok('…and no API response carries them either, as a resident OR as a councillor, the duplicate check at the other resident\'s own address included',
    apiLeaks.length === 0,
    apiLeaks.length
      ? apiLeaks.map((l) => `${l.p}: ${l.what}`).join('; ')
      : `${residentScan.read + councillorScan.read} response(s) across two roles, scanned for ${TOKENS.length} token(s) each`);

  /* A scan of thirteen endpoints out of forty-one reads exactly like a scan of
     forty-one. The counts are asserted so that a route whose name changed shows
     up as a smaller sweep rather than as an unbroken row of ticks. */
  ok('…and both scans actually reached the API, rather than collecting four hundreds',
    residentScan.read >= RESIDENT_READS.length - 3 && councillorScan.read >= RESIDENT_READS.length - 1,
    `${residentScan.read} of ${RESIDENT_READS.length} as a resident, ${councillorScan.read} of ${RESIDENT_READS.length} as a councillor`);

  /* AND THE RESIDENT SCAN WAS NOT QUIETLY A COUNCILLOR SCAN. The councillor
     endpoints must refuse an ordinary resident, and if they stop doing so this
     sweep's resident pass becomes a bigger number and a weaker test. */
  ok('…and the councillor endpoints refused the resident and answered the councillor, so the two scans are genuinely two roles',
    residentScan.refused > 0 && councillorScan.refused < residentScan.refused,
    `${residentScan.refused} endpoint(s) refused a resident, ${councillorScan.refused} refused a councillor`);

  /* ---- THE COUNCILLOR PASS HAPPENED, AND FOUND A DIFFERENT MENU ----------
     Two assertions rather than one, because the pass could fail in two ways
     that both look like success. It could not run at all, and the sweep would
     print the resident numbers and a clean privacy result; or it could run
     against a drawer that never changed, and the walk would report that a
     councillor sees exactly what a resident sees, which would be a fault in
     the product being reported as coverage. */
  ok('The sweep also walked the app as a councillor, which is a different drawer and had never been measured',
    asCouncillor.length > 0, `${asCouncillor.length} destination(s) in the councillor drawer`);
  ok('…and the councillor flag genuinely changed what the app offers, so that pass measured screens the resident pass could not reach',
    extra.length > 0,
    extra.length ? `${extra.length} entr${extra.length === 1 ? 'y' : 'ies'} a resident does not get: ${extra.join(', ')}` : 'the councillor drawer is identical to the resident one, which means either the flag did not take or the entries are no longer gated');

  await browser.close();
  await cleanup();
  console.log(`\nresident sweep: ${pass} passed, ${fail} failed.`);
  if (fails.length) console.log('Failed:\n - ' + fails.join('\n - '));
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Resident sweep failed:', e.message, '\n', e.stack); try { await cleanup(); } catch {} process.exit(1); });
