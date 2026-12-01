/* EVERY STAFF SCREEN, MEASURED, AND EVERY PLACE SOMETHING CANNOT BE REACHED.
 *
 * WHY THIS EXISTS. Two questions have come back from use that no source read
 * can answer, and the second one is the serious one.
 *
 *   "Is this screen still too long" — answered by the page height in SCREENS
 *   (height divided by a 900px laptop viewport), the same number db/shot-tabs.mjs
 *   reports for the seven screens that pass converted. This walks the whole menu
 *   instead, so the answer is about the product rather than about the screens
 *   somebody already looked at.
 *
 *   "Is there anything here I cannot get to" — the fault reported against the
 *   setup wizard: thirty-two steps in a rail, and the ones past the bottom of
 *   the window unreachable. That is not a long screen. It is a CLIPPED one, and
 *   the two look identical in a screenshot and are completely different faults.
 *   A long screen is a nuisance. A clipped one has content in the DOM, rendered,
 *   that no amount of scrolling will show — and the officer's reasonable
 *   conclusion is that the feature is broken.
 *
 * HOW A CLIP IS DETECTED. For every element on the page: if its scrollHeight
 * exceeds its clientHeight by more than a rounding margin AND its own computed
 * overflow-y is `hidden` or `clip`, then that element's own content is cut off
 * and nothing can scroll it. The same test runs on the horizontal axis, which is
 * how a register that runs off to the right with no way to reach the last column
 * is found. An element that scrolls (`auto`/`scroll`) is fine by definition and
 * is not reported.
 *
 * The margin matters. `overflow: hidden` on a one-pixel rounding difference is
 * everywhere in a real application and reporting it would bury the real ones, so
 * the threshold is 24 CSS pixels, which is bigger than any rounding and smaller
 * than anything a person would call content.
 *
 * Usage:  DATABASE_URL=… node shot-sweep.mjs [suffix]
 *         DATABASE_URL=… node shot-sweep.mjs [suffix] --only "Users & Roles"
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
/* Whichever Chromium the sandbox has: the folder name carries its build number. */
const CHROME = (() => {
  try {
    for (const d of fs.readdirSync('/opt/pw-browsers').filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
      for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) { const p = `/opt/pw-browsers/${d}/${sub}`; if (fs.existsSync(p)) return p; }
    }
  } catch {}
  return '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
})();
const TEST_DB = process.env.SWEEP_DB || 'lgerp_shot_sweep';
const API_PORT = Number(process.env.SWEEP_API_PORT || 3133), WEB_PORT = Number(process.env.SWEEP_WEB_PORT || 4203);
const args = process.argv.slice(2);
const TAG = args.find((a) => !a.startsWith('--')) || 'now';
/** `--width 390` photographs at a phone width (the reflow rules); 1440 by default. */
const NARROW = args.includes('--narrow');
const VIEW_W = (() => { const i = args.indexOf('--width'); return i >= 0 ? Number(args[i + 1]) : 1440; })();
const ONLY = (() => { const i = args.indexOf('--only'); return i >= 0 ? args[i + 1] : null; })();
const SHOOT = args.includes('--shots');
/* One screen, reached by its hash route rather than by hunting the menu. The
   menu's top level expands rather than navigates, so a module's children are
   two clicks away and several screens are only reachable by their route. This
   is how a single reported fault is examined without waiting for the walk. */
const HASH = (() => { const i = args.indexOf('--hash'); return i >= 0 ? args[i + 1] : null; })();
/* Open the FIRST RECORD on a register as well as the register itself. Most of
   the product's content is on a record rather than on the list that finds it —
   the Documents block, for one, is drawn on thirteen record screens and on no
   register — so a sweep that only ever looks at lists is looking at the thin
   half of the application. */
const DRILL = args.includes('--drill');
const OUT = path.join(ROOT, 'shots'); fs.mkdirSync(OUT, { recursive: true });
const DIST = path.join(ROOT, 'apps', 'web', 'dist');
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2' };
function serveWeb() {
  return http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.split('?')[0]);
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
  await sleep(400);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

/* The measurement, run inside the page. Returns the page height and every
   element whose own content it is cutting off. */
const PROBE = `(() => {
  const CLIP = 24;
  const out = { height: document.body.scrollHeight, clips: [], truncated: [] };
  const name = (el) => {
    const id = el.id ? '#' + el.id : '';
    const cls = (el.className && typeof el.className === 'string')
      ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '';
    const role = el.getAttribute && el.getAttribute('role') ? '[role=' + el.getAttribute('role') + ']' : '';
    const aria = el.getAttribute && el.getAttribute('aria-label') ? ' "' + el.getAttribute('aria-label').slice(0, 40) + '"' : '';
    const txt = (el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 44);
    return el.tagName.toLowerCase() + id + cls + role + aria + (txt ? ' :: ' + txt : '');
  };
  for (const el of document.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;            // not laid out
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    /* A FORM CONTROL IS NOT CLIPPED CONTENT. An <input> whose value is longer
       than the box always reports scrollWidth beyond clientWidth, and the
       browser gives it its own internal scrolling: the cursor and the arrow
       keys reach the rest. Reported as a clip it buried the real findings —
       one text field came back as "cut off to the right by 447px" when nothing
       was out of reach at all. */
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') continue;
    const cutY = el.scrollHeight - el.clientHeight;
    const cutX = el.scrollWidth - el.clientWidth;
    const hidY = cs.overflowY === 'hidden' || cs.overflowY === 'clip';
    const hidX = cs.overflowX === 'hidden' || cs.overflowX === 'clip';
    if (cutY > CLIP && hidY) out.clips.push({ axis: 'y', by: cutY, who: name(el) });
    /* ---- TRUNCATION IS NOT THE SAME FAULT AS CLIPPING ---------------------
       A one-line cell that ends in an ellipsis and carries the whole string in
       its own tooltip is a DESIGN: it says it has been shortened and it hands
       the reader the rest. What this sweep exists to catch is text that is cut
       with no sign that it was cut and no way to see the remainder, which is
       what stranded fourteen steps of the setup wizard.
       Reported separately rather than ignored, so the exemption is visible and
       can be argued with. The test is deliberately narrow: the ellipsis must
       be real (computed text-overflow), the tooltip must exist, and it must
       actually CONTAIN the text being shortened — a title saying something
       else is not the rest of the sentence. Never applied on the y axis: there
       is no such thing as a vertical ellipsis telling you what you missed. */
    /* Written \\s, not \s: this code is a template string, and a single
       backslash there turned the pattern into "the letter s". */
    const flat = (t) => String(t || '').replace(/\\s+/g, ' ').trim();
    const squash = (t) => String(t || '').replace(/\\s+/g, '');
    const tip = flat(el.getAttribute && (el.getAttribute('title') || el.getAttribute('aria-label')));
    const whole = flat(el.textContent);
    /* What the person SEES is innerText (a badge and the sentence beside it
       read "due The rent", not "dueThe rent"); a tooltip that carries either
       form carries the rest of the cell. */
    const toldAndReachable = cs.textOverflow === 'ellipsis' && tip.length > 0 && whole.length > 0 && (squash(tip).includes(squash(el.innerText)) || squash(tip).includes(squash(el.textContent)));
    if (cutX > CLIP && hidX) {
      if (toldAndReachable) out.truncated.push({ by: cutX, who: name(el) });
      else out.clips.push({ axis: 'x', by: cutX, who: name(el) });
    }
  }
  /* The same element can be reported by two ancestors in a chain of clips; the
     outermost one is the fault and the rest are consequences of it. Dedupe on
     the description and keep the largest. */
  const seen = new Map();
  for (const c of out.clips) {
    const k = c.axis + '|' + c.who;
    if (!seen.has(k) || seen.get(k).by < c.by) seen.set(k, c);
  }
  out.clips = [...seen.values()].sort((a, b) => b.by - a.by);

  /* ---- HOW MUCH OF THE SCREEN IS PROSE, counted exactly the way the resident
     sweep counts it (db/shot-resident-sweep.mjs), so the two halves of the
     product are measured by one question and the numbers can be compared.

     Height alone cannot answer "is this screen text heavy", and on a register
     it answers the wrong question: a long list of records is a list, not a
     wall of words. What is counted here is text that is NOT the label of
     something you can press, not a heading, and long enough to be a sentence
     rather than a value. The longest single run is reported beside the total,
     because one eight-hundred-character paragraph is a harder screen to read
     than the same characters spread over a form's field hints. */
  let prose = 0, biggest = 0, biggestText = '', putAway = 0;
  /* ---- TEXT BEHIND A CLOSED DISCLOSURE IS NOT ON THE SCREEN ---------------
   *
   * This measure could not tell a wall of text from the same words put away
   * behind a disclosure, which is the commonest way a screen in this
   * product is made less text heavy. Chromium lays out a closed disclosure's
   * children and getBoundingClientRect() returns a real box for them, so the
   * existing width and visibility guards let every hidden word through, and a
   * screen that had just been fixed measured exactly as it had before.
   *
   * A measurement that cannot distinguish its subjects is not a measurement.
   * So text under a closed <details> is counted SEPARATELY and reported as
   * "put away", which is the number that should go UP when a screen is
   * improved, beside the prose figure that should go down. */
  const putAwayIn = (el) => {
    for (let n = el; n; n = n.parentElement) {
      if (n.tagName === 'DETAILS' && !n.hasAttribute('open')) return true;
    }
    return false;
  };
  const interactive = (el) => {
    for (let n = el; n; n = n.parentElement) {
      const rr = n.getAttribute && n.getAttribute('role');
      if (rr === 'button' || rr === 'link' || rr === 'menuitem' || rr === 'tab' || rr === 'switch' || rr === 'checkbox') return true;
      if (n.tagName === 'BUTTON' || n.tagName === 'A' || n.tagName === 'LABEL') return true;
    }
    return false;
  };
  /* ---- A PARAGRAPH WITH A BOLD WORD IN IT IS STILL A PARAGRAPH ----------
   * This counted LEAF elements only, so the moment a screen's lead carried a
   * <b> — which nearly every one of them does — the block had children and was
   * skipped entirely. The measure was blind to exactly the prose it exists to
   * find, and a screen that put a bold-studded wall away measured as though
   * nothing had happened. A block whose children are all INLINE (b, i, em,
   * strong, span, code, a, br) is one paragraph and is counted as one; a block
   * holding another block is still skipped, because its text is counted on the
   * blocks inside it. */
  const INLINE = new Set(['B', 'I', 'EM', 'STRONG', 'SPAN', 'CODE', 'A', 'BR', 'SMALL', 'U', 'ABBR', 'TIME', 'SUP', 'SUB']);
  const isParagraph = (el) => !el.children.length
    || [...el.children].every((c) => INLINE.has(c.tagName) && !c.querySelector('div,p,ul,ol,li,table,details,section'));
  for (const el of document.querySelectorAll('div,span,p,li,td,th')) {
    if (!isParagraph(el)) continue;                   // one paragraph, not a container
    if (el.parentElement && INLINE.has(el.tagName) && isParagraph(el.parentElement)) continue;  // counted on the parent
    const t = (el.textContent || '').trim().replace(/\\s+/g, ' ');
    if (t.length < 45) continue;                      // a value or a label, not a sentence
    const r2 = el.getBoundingClientRect();
    if (r2.width < 2) continue;
    const cs2 = getComputedStyle(el);
    if (cs2.display === 'none' || cs2.visibility === 'hidden') continue;
    if (el.getAttribute('role') === 'heading' || /^H[1-6]$/.test(el.tagName)) continue;
    if (interactive(el)) continue;
    if (putAwayIn(el)) { putAway += t.length; continue; }
    prose += t.length;
    if (t.length > biggest) { biggest = t.length; biggestText = t.slice(0, 90); }
  }
  out.prose = prose; out.biggest = biggest; out.biggestText = biggestText;
  out.putAway = putAway;
  return out;
})()`;

/* For one screen under the microscope: every box whose content is taller than
   it is, and what if anything is able to scroll it. "Cannot be reached" is not
   a property of the box alone — a box with hidden overflow inside a scrolling
   parent is fine, and a box with visible overflow whose ancestors all clip is
   not — so the chain is walked and named. */
const DEEP = `(() => {
  const out = [];
  const name = (el) => {
    const cls = (el.className && typeof el.className === 'string')
      ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '';
    const aria = el.getAttribute && el.getAttribute('aria-label') ? ' "' + el.getAttribute('aria-label').slice(0, 30) + '"' : '';
    return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + cls + aria;
  };
  for (const el of document.querySelectorAll('*')) {
    const over = el.scrollHeight - el.clientHeight;
    if (over < 40) continue;
    const r = el.getBoundingClientRect();
    if (r.height < 40) continue;
    let p = el.parentElement, scroller = 'none — the window itself';
    while (p) {
      const ov = getComputedStyle(p).overflowY;
      if ((ov === 'auto' || ov === 'scroll') && p.scrollHeight > p.clientHeight + 8) { scroller = name(p); break; }
      if (ov === 'hidden' || ov === 'clip') { scroller = 'BLOCKED by ' + name(p); break; }
      p = p.parentElement;
    }
    out.push({ who: name(el), scrollH: el.scrollHeight, clientH: el.clientHeight, ov: getComputedStyle(el).overflowY, inline: el.style && el.style.overflowY ? el.style.overflowY : '(none inline)', pos: getComputedStyle(el).position, scroller });
  }
  return out.sort((a, b) => (b.scrollH - b.clientH) - (a.scrollH - a.clientH)).slice(0, 12);
})()`;

(async () => {
  admin = new Pool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
  /* ---- THE INSTALL A REAL COUNCIL GETS -----------------------------------
     `LGERP_SWEEP_CLEAN=1` sweeps the CLEAN profile instead of the demonstration
     one: the catalogue, and not one invented record. It is the install a
     council actually goes live on, and it is the one where an empty register,
     a dashboard dividing by a count of zero or a chart with no rows shows up.
     Everything else in this file is identical, deliberately, so the two runs
     are comparable. */
  const CLEAN = process.env.LGERP_SWEEP_CLEAN === '1';
  execSync(`node run.js seed${CLEAN ? ' --clean' : ''}`, { cwd: __dirname, env, stdio: 'ignore' });
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(API_PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(`http://127.0.0.1:${API_PORT}/health`); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('API did not start'); await cleanup(); process.exit(2); }

  webServer = serveWeb(); await sleep(400);
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: VIEW_W, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.addInitScript((u) => { window.__LGERP__ = { apiUrl: u }; }, `http://127.0.0.1:${API_PORT}`);
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(1200);
  const inputs = page.locator('input');
  await inputs.nth(0).fill('gloria'); await inputs.nth(1).fill('lgerp');
  await page.getByText('Sign in', { exact: true }).click(); await sleep(2500);
  await page.waitForLoadState('networkidle'); await sleep(1000);
  /* ---- THE PASSWORD THIS WALK CHOOSES HAS TO PASS THE POLICY ------------
     It used to type "Lgerp!2026", which the policy REFUSES ("that is built
     from the council's own name"), so on any install where the change is
     forced — which is every CLEAN install, the one a real council goes live
     on — this walk never got past the change-password screen and reported
     "0 destination(s) in the menu" as though the app had no menu. */
  if (await page.getByText('Change your password').count()) {
    const ci = page.locator('input'); await ci.nth(0).fill('lgerp'); await ci.nth(1).fill('Thistle-Harbour-77'); await ci.nth(2).fill('Thistle-Harbour-77');
    await page.getByText('Change password', { exact: true }).click(); await sleep(2500);
    await page.waitForLoadState('networkidle'); await sleep(1200);
  }

  /* EVERY ENTRY THE MENU ACTUALLY OFFERS, read off the running app rather than
     from a list in this file. A list here would go stale the first time a module
     is added, and a sweep that silently stops covering a screen is worse than no
     sweep. */
  if (HASH) {
    await page.goto(`http://127.0.0.1:${WEB_PORT}/${HASH}`, { waitUntil: 'networkidle' });
    await sleep(3000);
    const probe = await page.evaluate(PROBE);
    const deep = await page.evaluate(DEEP);
    console.log(`\n  ${HASH}  —  body ${probe.height}px (${(probe.height / 900).toFixed(1)} screens)`);
    console.log(`  ${probe.clips.length} clipped region(s):`);
    for (const c of probe.clips) console.log(`      ${c.axis} by ${Math.round(c.by)}px: ${c.who}`);
    console.log('\n  the tall boxes on this screen, and whether anything can scroll them:');
    for (const d of deep) console.log(`      ${d.who}\n         content ${d.scrollH}px in a ${d.clientH}px box | own overflow-y ${d.ov} | nearest scrolling ancestor: ${d.scroller}`);
    if (SHOOT) await page.screenshot({ path: path.join(OUT, `sweep-${TAG}-hash.png`), fullPage: false });
    await browser.close(); await cleanup(); process.exit(0);
  }

  /* =======================================================================
   * OPENING THE WHOLE MENU ONCE, AND NEVER TOUCHING THE SEARCH BOX AGAIN.
   *
   * THREE EARLIER VERSIONS OF THIS WALK FAILED, all for the same reason, and it
   * is worth writing down because the failure was silent: the sweep reported
   * fourteen screens out of a hundred and read like a clean bill of health.
   *
   * The staff menu is sections of items. A section header is a `.lg-nav-item`
   * button carrying `aria-expanded`; an item is a `.lg-nav-item` button without
   * one. The search box filters ITEM labels, and `section()` in App.tsx returns
   * null for a section with no matching items. So typing a section's own name
   * into the search box — "Administration", "Customers" — matches no item
   * anywhere and empties the entire menu. Every entry after that reported "no
   * menu entry found", and the walk had no way to know it was looking at an
   * empty list rather than at a product with nothing in it.
   *
   * So: the search box is not used at all. Every section is expanded once, with
   * the box empty, and then every item is clicked where it sits. Playwright
   * scrolls a row into view before clicking it, so the length of the menu is
   * not this walk's problem.
   * ===================================================================== */
  const expandEverything = async () => {
    const box = page.getByPlaceholder(/Search menu/i).first();
    if (await box.count()) { try { await box.fill(''); await sleep(400); } catch {} }
    /* Several passes: opening a module reveals sub-module toggles that were not
       in the page a moment ago. It settles in two or three, and the cap is there
       so a toggle that refuses to stay open cannot spin. */
    for (let pass = 0; pass < 4; pass++) {
      const shut = page.locator('.lg-nav-item[aria-expanded="false"], button[aria-expanded="false"][aria-label^="Expand"]');
      const n = await shut.count();
      if (!n) break;
      for (let i = 0; i < n; i++) {
        try { await shut.nth(i).click({ timeout: 4000 }); await sleep(120); } catch { /* moved under us; the next pass gets it */ }
      }
      await sleep(400);
    }
  };
  await expandEverything();

  /* EVERY DESTINATION, read off the running app. A destination is a BUTTON with
     the nav class and no `aria-expanded` — that last part is what separates an
     item from the section header above it, and it is the distinction the first
     three versions of this walk did not make. */
  const destinations = async () => page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('button.lg-nav-item')) {
      if (el.hasAttribute('aria-expanded')) continue;          // a section header
      if (el.disabled) continue;                               // drawn, deliberately inert
      const t = (el.textContent || '').trim().replace(/\s+/g, ' ');
      if (t && t.length < 70 && !out.includes(t)) out.push(t);
    }
    return out;
  });

  /* The account chip and the sign-out row are not screens, and the first
     version of this walk typed the chip's label into the search box, which is
     how it poisoned every iteration after the first. */
  const NOT_A_SCREEN = /^GJ|Hi Gloria|Sign out|System Administrator/i;
  const all = (await destinations()).filter((e) => !NOT_A_SCREEN.test(e));
  const queue = ONLY ? all.filter((e) => e.toLowerCase().includes(ONLY.toLowerCase())) : all;
  console.log(`${all.length} destination(s) in the menu; measuring ${queue.length}.\n`);

  const rows = [];
  const allClips = [];
const brokenScreens = [];
  const allTruncated = [];
  const unreachable = [];
  const cappedRecords = [];
  const done = new Set();
  let lastTitle = await (async () => {
    const h = page.locator('h1'); const c = await h.count();
    return c ? ((await h.nth(c - 1).textContent()) || '').trim() : '';
  })();

  const titleNow = async () => {
    const h = page.locator('h1'); const c = await h.count();
    return c ? ((await h.nth(c - 1).textContent()) || '').trim() : '';
  };

  for (const label of queue) {
    if (done.has(label)) continue;
    done.add(label);

    let item = page.locator('button.lg-nav-item').filter({ hasText: new RegExp(`^\\s*${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`) }).filter({ visible: true });
    if (!(await item.count())) item = page.getByRole('button', { name: label, exact: true }).filter({ visible: true });
    if (!(await item.count())) {
      /* A module that was open a moment ago may have closed itself when another
         opened. Re-open everything and try once more before giving up, so a
         "not found" in the output means the entry is genuinely unreachable
         rather than that the menu moved. */
      await expandEverything();
      item = page.locator('button.lg-nav-item').filter({ hasText: new RegExp(`^\\s*${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`) }).filter({ visible: true });
    }
    if (!(await item.count())) { console.log(`  --   ${label}: no menu entry found`); continue; }

    /* ---- A STUCK OVERLAY USED TO END THE WALK, QUIETLY ---------------------
       Previous runs reported 165 screens and then "click failed" for every
       entry after it, 86 in a row. The entries were fine. Something a record
       screen opened — a drawer, a modal, a full-page record with no Escape —
       was covering the menu and intercepting the pointer, and clicking Home
       could not clear it because Home was underneath it too.

       So a failed click is no longer a verdict about the entry. It is a signal
       that the page is in a state this walk cannot steer out of, and the answer
       to that is to reload the app, which no overlay survives, re-expand the
       menu and try the same entry once more. Only a second failure is
       reported, and then as what it is. */
    let clicked = false;
    try { await item.first().click({ timeout: 8000 }); clicked = true; } catch {}
    if (!clicked) {
      try {
        await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'domcontentloaded' });
        await sleep(2200);
        await expandEverything();
        let again = page.locator('button.lg-nav-item').filter({ hasText: new RegExp(`^\\s*${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`) }).filter({ visible: true });
        if (!(await again.count())) again = page.getByRole('button', { name: label, exact: true }).filter({ visible: true });
        if (await again.count()) { await again.first().click({ timeout: 8000 }); clicked = true; }
        lastTitle = '';
      } catch {}
    }
    if (!clicked) { console.log(`  --   ${label}: click failed, and failed again after reloading the app`); unreachable.push(label); continue; }
    await sleep(1700);

    const title = await titleNow();
    if (!title) { console.log(`  --   ${label}: no heading on the screen it opened`); continue; }
    if (title === lastTitle) { console.log(`  ==   ${label}: opened the same screen as the entry before it ("${title.slice(0, 32)}")`); continue; }
    lastTitle = title;

    const probe = await page.evaluate(PROBE);
    /* ---- A SCREEN THAT BROKE SAYS SO ------------------------------------
       The walk measured how tall and how wordy each screen was and never
       asked the first question: did it come up at all. On the CLEAN profile
       especially (no demonstration records anywhere) a dashboard dividing by
       a count of zero, or a chart handed an empty array, fails in the one
       install a council actually goes live on, and the sweep would have
       reported it as a short screen with very little prose. */
    const broke = await page.evaluate(() => {
      const t = (document.querySelector('main') || document.body).innerText || '';
      const m = t.match(/Something went wrong[^\n]*|Unexpected error[^\n]*|TypeError[^\n]*|is not a function[^\n]*|Cannot read propert[^\n]*|NaN[^\n]*|Infinity[^\n]*|undefined is not[^\n]*/);
      return m ? m[0].slice(0, 120) : null;
    });
    if (broke) { console.log(`  !!   ${label}: ${broke}`); brokenScreens.push({ label, what: broke }); }
    const screens = probe.height / 900;
    rows.push({ label, title, screens, clips: probe.clips.length,
      prose: probe.prose, biggest: probe.biggest, biggestText: probe.biggestText, putAway: probe.putAway });
    console.log(`  ${screens.toFixed(1).padStart(4)} ${String(probe.prose).padStart(5)}ch ${label} ("${title.slice(0, 32)}")${probe.clips.length ? `  ** ${probe.clips.length} CLIPPED` : ''}`);
    for (const c of probe.clips) {
      console.log(`        ${c.axis === 'y' ? 'cut off below' : 'cut off to the right'} by ${Math.round(c.by)}px: ${c.who}`);
      allClips.push({ label, ...c });
    }
    for (const t of probe.truncated || []) allTruncated.push({ label, ...t });
    const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 34);
    if (SHOOT || probe.clips.length) {
      try { await page.screenshot({ path: path.join(OUT, `sweep-${TAG}-${slug}.png`) }); } catch {}
      // `--narrow`: the same screen at a phone width too, for the reflow rules.
      if (NARROW) {
        try { await page.setViewportSize({ width: 390, height: 900 }); await page.waitForTimeout(250); await page.screenshot({ path: path.join(OUT, `sweep-${TAG}-${slug}-narrow.png`), fullPage: true }); } catch {}
        try { await page.setViewportSize({ width: VIEW_W, height: 900 }); await page.waitForTimeout(150); } catch {}
      }
    }

    /* ---- AND THE FIRST RECORD ON IT ---------------------------------------
       Most of this product's content is on a record rather than on the list
       that finds it: the documents block alone is drawn on thirteen record
       screens and on no register. A sweep that only ever opens lists is looking
       at the thin half of the application. */
    if (DRILL) {
      const opener = page.locator('tbody tr td a, tbody tr td button').filter({ visible: true }).first();
      if (await opener.count()) {
        try {
          await opener.click({ timeout: 6000 });
          await sleep(2200);
          /* A record opens either as a screen with its own <h1> or as a drawer
             with a dialog heading, and both are destinations. */
          const dh = page.locator('[role="dialog"] h2, [role="dialog"] h1');
          const rt = (await dh.count())
            ? ((await dh.first().textContent()) || '').trim()
            : await titleNow();
          if (rt && rt !== title) {
            /* ---- EVERY TAB ON THE RECORD, NOT THE FIRST ------------------
               This is where most of the product's content lives, and until now
               the drill measured ONE panel of it. It clicked the Documents tab
               if there was one and measured that, so a record with fourteen
               tabs contributed a single number and the thirteen other panels
               were never looked at. The previous delivery said so and called
               finishing it "a bigger harness than this one". It is not: a
               record's tab strip is the ScreenTabs component, every tab in it
               carries role="tab", and the panels are reached by clicking them.

               Capped at TAB_CAP per record. The cap exists so that one record
               with a very long strip cannot turn a sweep of the product into a
               sweep of that record, and it is REPORTED when it bites rather
               than applied quietly, because a cap nobody is told about is the
               same silence as no sweep at all. */
            const TAB_CAP = 16;
            const tabStrip = page.getByRole('tab').filter({ visible: true });
            const tabNames = [];
            try {
              const n = await tabStrip.count();
              for (let i = 0; i < n; i++) {
                const nm = ((await tabStrip.nth(i).getAttribute('aria-label'))
                  || (await tabStrip.nth(i).textContent()) || '').trim().replace(/\s+/g, ' ');
                /* A tab's own label often carries a count badge after it, so
                   the name is matched on by index rather than by text. */
                if (nm) tabNames.push(nm.slice(0, 40));
              }
            } catch {}
            if (tabNames.length > TAB_CAP) {
              console.log(`        (${tabNames.length} tabs on this record; measuring the first ${TAB_CAP})`);
              cappedRecords.push({ label, title: rt, tabs: tabNames.length });
            }

            /* The panel as it opens, before any tab is pressed: that is what an
               officer actually meets, and on a record with no strip at all it is
               the only measurement there is. */
            const measureRecord = async (suffix) => {
              const rp = await page.evaluate(PROBE);
              const name = `${label} → record${suffix ? ` → ${suffix}` : ''}`;
              rows.push({ label: name, title: rt, screens: rp.height / 900, clips: rp.clips.length,
                prose: rp.prose, biggest: rp.biggest, biggestText: rp.biggestText, putAway: rp.putAway });
              console.log(`  ${(rp.height / 900).toFixed(1).padStart(4)} ${String(rp.prose).padStart(5)}ch ${name} ("${rt.slice(0, 24)}")${rp.clips.length ? `  ** ${rp.clips.length} CLIPPED` : ''}`);
              for (const c of rp.clips) {
                console.log(`        ${c.axis === 'y' ? 'cut off below' : 'cut off to the right'} by ${Math.round(c.by)}px: ${c.who}`);
                allClips.push({ label: name, ...c });
              }
              for (const t of rp.truncated || []) allTruncated.push({ label: name, ...t });
              if (SHOOT || rp.clips.length) {
                const sfx = suffix ? '-' + suffix.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24) : '';
                try { await page.screenshot({ path: path.join(OUT, `sweep-${TAG}-${slug}-record${sfx}.png`) }); } catch {}
              }
            };

            await measureRecord('');
            for (let i = 0; i < Math.min(tabNames.length, TAB_CAP); i++) {
              try {
                const tab = page.getByRole('tab').filter({ visible: true }).nth(i);
                if (!(await tab.count())) break;
                if ((await tab.getAttribute('aria-selected')) === 'true') continue;  // already measured
                await tab.click({ timeout: 4000 });
                await sleep(1300);
                await measureRecord(tabNames[i]);
              } catch { /* a tab that will not open is reported by its absence from the count */ }
            }
          }
        } catch { /* a register whose first row does not open is not this sweep's business */ }
        /* ---- AND BACK TO A KNOWN PLACE, PROPERLY -------------------------
           Pressing Escape was not enough, and the failure was loud once it
           started: a record that opens as a full page rather than a dialog has
           no Escape, so the walk carried on with that record still open and
           from then on every menu click timed out on an intercepted pointer.
           52 entries in a row reported "click failed" — the walk was still
           running and had quietly stopped measuring anything, which is the same
           silence this sweep exists to break.
           So it Escapes anything dismissable AND then clicks Home, which is
           always in the menu and always navigates. */
        try { await page.keyboard.press('Escape'); await sleep(400); } catch {}
        try {
          const home = page.locator('button.lg-nav-item').filter({ hasText: /^\s*Home\s*$/ }).filter({ visible: true }).first();
          if (await home.count()) { await home.click({ timeout: 5000 }); await sleep(900); }
        } catch { /* the next entry's own click will say if this mattered */ }
        lastTitle = '';
      }
    }
  }

  console.log(`\n──────── screens that did not come up cleanly: ${brokenScreens.length} ────────`);
  for (const b of brokenScreens) console.log(`  ${b.label}: ${b.what}`);

  console.log('\n──────── the longest screens ────────');
  for (const r of [...rows].sort((a, b) => b.screens - a.screens).slice(0, 14)) {
    console.log(`  ${r.screens.toFixed(1)}  ${r.label}`);
  }
  console.log('\n──────── the most prose, which is the different question ────────');
  for (const r of [...rows].sort((a, b) => (b.prose || 0) - (a.prose || 0)).slice(0, 20)) {
    console.log(`  ${String(r.prose || 0).padStart(5)}ch  (longest run ${String(r.biggest || 0).padStart(4)}ch`
      + `${r.putAway ? `, ${r.putAway}ch put away` : ''})  ${r.label}`);
    if ((r.biggest || 0) >= 260) console.log(`             "${r.biggestText}…"`);
  }
  /* SAID OUT LOUD. An exemption nobody can see is an exemption nobody can
     argue with, and this one is the difference between "cut off" and
     "shortened, and it says so". If this number is large the rule is being
     leaned on and is worth looking at. */
  console.log(`\n──────── shortened with the whole of it in a tooltip, which is not a hole: ${allTruncated.length} ────────`);
  for (const t of allTruncated.slice(0, 12)) console.log(`  ${t.label}: ${Math.round(t.by)}px — ${t.who}`);
  if (allTruncated.length > 12) console.log(`  …and ${allTruncated.length - 12} more`);

  console.log(`\n──────── content that cannot be reached: ${allClips.length} ────────`);
  for (const c of allClips) console.log(`  ${c.label}: ${c.axis} by ${Math.round(c.by)}px — ${c.who}`);

  await browser.close();
  await cleanup();
  console.log(`\n${rows.length} screen(s) measured, ${allClips.length} clipped region(s).`);

  /* ---- THE WALK MUST SAY WHEN IT STOPPED WALKING ---------------------------
     A run that reached 166 of 252 destinations and then failed on every one of
     the remaining 86 printed 166 clean screens and exited zero. The output read
     like a measurement of the product. A sweep that silently stops covering a
     third of the app is worse than no sweep, so a run that cannot reach its
     entries now says so in one line and fails. */
  if (unreachable.length) {
    console.log(`\n──────── ${unreachable.length} destination(s) the walk could not reach, even after reloading ────────`);
    for (const u of unreachable) console.log(`  ${u}`);
  }
  const reach = all.length ? rows.length / all.length : 1;
  console.log(`\nreach: ${rows.length} measured of ${all.length} destination(s) found (${(reach * 100).toFixed(0)}%), ${unreachable.length} unreachable.`);

  /* The cap said out loud. A record whose strip is longer than TAB_CAP has
     panels this run did not look at, and the only honest thing to do with that
     is name the record rather than let the reach figure imply completeness. */
  if (cappedRecords.length) {
    console.log(`\n──────── ${cappedRecords.length} record(s) with more tabs than the cap, so not every panel was measured ────────`);
    for (const c of cappedRecords) console.log(`  ${c.label} ("${c.title.slice(0, 34)}"): ${c.tabs} tabs`);
  }
  /* Non-zero on either fault: content nobody can reach, or a walk that could
     not reach the product. */
  process.exit(allClips.length || unreachable.length ? 1 : 0);
})().catch(async (e) => { console.error('Sweep failed:', e.message, '\n', e.stack); try { await cleanup(); } catch {} process.exit(1); });
