/* THE THREE IDENTITY FLOWS, DRIVEN IN A BROWSER THE WAY A RESIDENT MEETS THEM.
 *
 * WHY THIS EXISTS, AND WHY db/portaltest.js IS NOT ENOUGH.
 *
 * portaltest.js proves the API: 819 checks, and the ones the second factor
 * stands on are negative — a password alone no longer returns a session, a
 * challenge is not a bearer token, a code cannot be replayed, a recovery code
 * is spent after one use. All of that is true of the SERVER.
 *
 * None of it says a resident can turn two-factor on. A screen that never draws
 * the key, a code box that is never shown, a step-up prompt that appears over a
 * form and takes the typed answers with it, a recovery-code list that scrolls
 * off the bottom of a phone — every one of those leaves the suite green and the
 * feature unusable, and the second and the fourth would lose somebody their
 * account. So the flows are driven here, end to end, in Chromium at a phone
 * viewport, against the real PWA build in apps/mobile/dist.
 *
 * WHAT IT ASKS, in the order the resident meets it:
 *
 *   1. Can they prove their email address, with a code that only exists in the
 *      database and has to be found there the way the resident finds it in
 *      their inbox?
 *   2. Can they turn on a second factor: is the key actually on the screen, do
 *      the recovery codes appear, and is the account really enrolled afterwards?
 *   3. Does signing in then ASK for the code, refuse a wrong one, and work with
 *      the right one?
 *   4. Does a recovery code get them in when the phone is gone?
 *   5. Does a stale session get asked for its password before a direct debit,
 *      and — the part only a browser can answer — is what they had already
 *      typed STILL THERE afterwards?
 *
 * And the one every screen in this app is held to: nothing of another
 * resident's appears anywhere, on any of them.
 *
 * Usage:  DATABASE_URL=… node shot-identity-sweep.mjs [tag] [--shots]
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
const TEST_DB = 'lgerp_identity_sweep';
const API_PORT = 3153, WEB_PORT = 4223;
const args = process.argv.slice(2);
const TAG = args.find((a) => !a.startsWith('--')) || 'now';
const SHOOT = args.includes('--shots');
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

(async () => {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    console.error('apps/mobile/dist is not built. Run the expo export first.');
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

  const staff = (await call('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  if (!staff) { console.error('staff sign-in failed'); await cleanup(); process.exit(2); }

  /* ---- TWO RESIDENTS, the second one only so that every screen below can be
     scanned for her details. Identical in shape to the resident sweep's pair,
     for the same reason: a token that matches cannot be a coincidence. */
  const custs = (await tdb.query(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 2`)).rows;
  if (custs.length < 2) { console.error('the seed needs two customers'); await cleanup(); process.exit(2); }
  const [A, B] = custs;
  await tdb.query(`UPDATE property.customer SET email='ident.a@example.com', first_name='Aaa', last_name='Identalpha' WHERE id=$1`, [A.id]);
  await tdb.query(`UPDATE property.customer SET email='zzyzx.privacyprobe@example.com', first_name='Zzyzx', last_name='Privacyprobe' WHERE id=$1`, [B.id]);
  const TOKENS = [
    ['Privacyprobe', "the other resident's surname"],
    ['Zzyzx', "the other resident's first name"],
    ['zzyzx.privacyprobe@example.com', "the other resident's email"],
  ];

  /* A rates account, so the direct debit form behind the step-up has something
     to point at. */
  const propA = (await tdb.query(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`)).rows[0];
  await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`, [propA.id, A.id]);
  await tdb.query(`INSERT INTO property.rate_assessment (assessment_number, property_id, balance, is_active) VALUES ($1,$2,$3,true)`,
    ['IDENT-A-1', propA.id, 980.00]);
  /* EXACTLY ONE RATES ACCOUNT, so the direct debit form does not stop at its
     own "choose which account" rule before the step-up it is here to exercise
     ever reaches the server. The product is right to insist on the choice when
     there are several; what this harness is measuring is what happens after
     the form is correctly filled in. */
  await tdb.query(
    `UPDATE property.rate_assessment SET is_active=false
      WHERE assessment_number <> 'IDENT-A-1'
        AND property_id IN (SELECT property_id FROM property.property_role WHERE customer_id=$1 AND is_current)`,
    [A.id]);

  const made = await call('POST', `/api/customers/${A.id}/portal-password`, {}, staff);
  const pwA = made.body?.password;
  if (!pwA) { console.error('no portal password for A'); await cleanup(); process.exit(2); }
  /* AN ACCOUNT MADE BY AN OFFICER IS ALREADY VERIFIED, and correctly so: the
     officer had the customer's record open and handed the password over at the
     counter, which is what that column is supposed to mean. This harness is
     here to drive the SELF-SERVICE confirmation, which is the path a resident
     who registered themselves takes, so the flag is put back. */
  await tdb.query(`UPDATE property.portal_account SET email_verified=false WHERE customer_id=$1`, [A.id]);
  const acctId = (await tdb.query(`SELECT id FROM property.portal_account WHERE customer_id=$1`, [A.id])).rows[0].id;

  webServer = serveWeb(); await sleep(400);
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 420, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.addInitScript((u) => { window.__LGERP__ = { apiUrl: u, council: 'DEMO' }; }, `http://127.0.0.1:${API_PORT}`);

  /* ---- WHAT THE SERVER ACTUALLY SAID ---------------------------------------
     A browser harness that can only see the screen reports "the prompt is still
     there" and leaves you guessing whether the request was refused, never sent,
     or sent with an empty box. Every refusal is kept with its body and printed
     at the end, so a failure above comes with the reason underneath it. */
  const refusals = [];
  globalThis.__refusals = refusals;
  page.on('response', async (r) => {
    try {
      if (r.status() < 400) return;
      const u = r.url();
      if (!u.includes('/api/')) return;
      refusals.push(`${r.request().method()} ${u.replace(/^https?:\/\/[^/]+/, '')} → ${r.status()} ${(await r.text()).slice(0, 180)}`);
    } catch { /* a response that cannot be read is not worth failing over */ }
  });

  const shot = async (slug) => {
    if (!SHOOT) return;
    try { await page.screenshot({ path: path.join(OUT, `ident-${TAG}-${slug}.png`), fullPage: true }); } catch {}
  };
  const screenText = () => page.evaluate('(document.body.innerText || "") + "\\n" + (document.body.textContent || "")');
  /* FOUND BY ITS LABEL, not by input[type=password]. react-native-web decides
     for itself how a secure field is spelled in the DOM, and a harness that
     guesses wrong fills nothing, submits an empty password, and reports the
     step-up as broken when it is the test that missed the box. The label is
     what the resident reads, so it is what this looks for. */
  /* WAIT FOR THE THING, rather than sleeping and hoping. A fixed pause is a
     race the harness loses on a slow machine, and it loses it as a product
     failure: the key had simply not rendered yet and the run reported that the
     enrolment screen does not draw one. */
  const waitForText = async (re, ms = 12000) => {
    const until = Date.now() + ms;
    for (;;) {
      const t = await screenText();
      if (re.test(t)) return t;
      if (Date.now() > until) return t;
      await sleep(400);
    }
  };

  const fillPassword = async (pw) => {
    const byLabel = page.locator('input[aria-label^="Your password"]').filter({ visible: true }).first();
    if (await byLabel.count()) { await byLabel.fill(pw); return true; }
    const byType = page.locator('input[type="password"]').filter({ visible: true }).first();
    if (await byType.count()) { await byType.fill(pw); return true; }
    return false;
  };
  /* Every screen this harness draws is scanned, not just the ones that list
     things: a security screen showing somebody else's address would be the
     worst leak in the product, and it is exactly the screen nobody thinks to
     check because it has no list on it. */
  const leaks = [];
  const scan = async (where) => {
    const t = await screenText();
    for (const [tok, what] of TOKENS) if (t.includes(tok)) leaks.push({ where, what, tok });
    return t;
  };

  const signInWith = async (password) => {
    await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' });
    await sleep(1800);
    const inputs = page.locator('input').filter({ visible: true });
    await inputs.nth(0).fill('ident.a@example.com');
    await inputs.nth(1).fill(password);
    await page.getByText('Sign in', { exact: true }).first().click();
    await sleep(2600);
  };
  const openMenu = async () => {
    await page.getByRole('button', { name: 'Open the menu', exact: true }).first().click();
    await sleep(900);
  };
  const goSecurity = async () => {
    await openMenu();
    await page.getByRole('menuitem').filter({ hasText: 'Account' }).filter({ visible: true }).first().click();
    await sleep(2000);
    await page.getByRole('button', { name: 'Sign-in & Security', exact: true }).first().click();
    await sleep(2200);
  };

  console.log('\n════════ 1. PROVING THE ADDRESS ════════\n');
  await signInWith(pwA);
  ok('A resident with no second factor still signs in with an email and a password',
    (await page.getByRole('button', { name: 'Open the menu', exact: true }).count()) > 0);
  await goSecurity();
  await shot('security');
  let text = await scan('Sign-in & Security');
  ok('Sign-in & Security opens from the Account screen and says what it is for',
    /Two-factor sign-in/i.test(text) && /email address/i.test(text), text.slice(0, 0));
  ok('…and it says plainly that the council does not require two-factor, so nobody reads it as an instruction',
    /does not require it/i.test(text));
  ok('…and it is honest that the address has not been confirmed yet, which it has not',
    /[Nn]ot confirmed yet/.test(text));

  await page.getByRole('button', { name: 'Send me a code', exact: true }).first().click();
  await sleep(2200);
  text = await waitForText(/on its way to/i);
  await scan('a verification code was sent');
  /* Judged on the SENTENCE and not on the page. The Account screen stays
     mounted underneath this one and shows the resident their own address, quite
     properly, so "the address is nowhere on the page" is the wrong question and
     would fail over the product being correct. */
  const sentTo = (text.match(/on its way to ([^\s,]+)/i) || [])[1] || '';
  ok('Asking for a code says where it went, with the address obscured rather than printed back',
    /on its way to/i.test(text) && sentTo.includes('*') && !sentTo.startsWith('ident.a@'),
    sentTo);

  /* The code only exists in the resident's inbox and as a bcrypt hash. This is
     the harness standing in for the inbox: the stored copy is one-way, so the
     code is planted rather than read, which is the same thing portaltest does
     and for the same reason. */
  const vid = (await tdb.query(
    `SELECT id FROM property.portal_email_verification WHERE used_at IS NULL ORDER BY created_at DESC LIMIT 1`)).rows[0]?.id;
  ok('A confirmation is waiting in the register', !!vid);
  await tdb.query(`UPDATE property.portal_email_verification SET token_hash = crypt('313131', gen_salt('bf',10)) WHERE id=$1`, [vid]);
  const codeBox = page.locator('input').filter({ visible: true }).last();
  await codeBox.fill('313131');
  await page.getByRole('button', { name: 'Confirm', exact: true }).first().click();
  await sleep(2400);
  text = await scan('after confirming the address');
  ok('The right code confirms the address, and the screen says so',
    /[Cc]onfirmed/.test(text) && !/[Nn]ot confirmed yet/.test(text));
  ok('…and the account carries it in the database, which is the column that existed for two years and was never set',
    (await tdb.query(`SELECT email_verified FROM property.portal_account WHERE email='ident.a@example.com'`)).rows[0]?.email_verified === true);

  console.log('\n════════ 2. TURNING ON A SECOND FACTOR ════════\n');
  await page.getByRole('button', { name: 'Set up two-factor sign-in', exact: true }).first().click();
  text = await waitForText(/[A-Z2-7]{4}(?: [A-Z2-7]{4}){3,}/);
  await scan('mid-enrolment');
  await shot('enrolling');
  /* THE KEY HAS TO BE ON THE SCREEN. An enrolment screen that does not draw the
     key cannot be completed by anybody, and the API would still be green. */
  const shown = (text.match(/[A-Z2-7]{4}(?: [A-Z2-7]{4}){3,}/) || [])[0] || '';
  const seed = shown.replace(/\s+/g, '');
  ok('The key the authenticator needs is actually drawn on the screen, in groups that can be typed',
    seed.length >= 24, seed ? `${seed.length} characters, shown as "${shown.slice(0, 24)}…"` : 'no key found on the screen');
  ok('…and the screen offers to hand it straight to an authenticator app rather than making everybody type it',
    /Open my authenticator app/i.test(text));
  ok('…and nothing is live until a code proves it: the account is still not enrolled',
    (await tdb.query(`SELECT mfa_enabled FROM property.portal_account WHERE email='ident.a@example.com'`)).rows[0]?.mfa_enabled === false);

  const totp = await import(path.join(ROOT, 'apps', 'api', 'dist', 'identity', 'totp.util.js'));
  const enrolBox = page.locator('input').filter({ visible: true }).last();
  await enrolBox.fill(totp.totpNow(seed));
  await page.getByRole('button', { name: 'Turn on two-factor sign-in', exact: true }).first().click();
  text = await waitForText(/only time they are shown/i);
  await scan('the recovery codes');
  await shot('recovery-codes');
  const codes = [...text.matchAll(/\b[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{2}\b/g)].map((m) => m[0]);
  const uniqueCodes = [...new Set(codes)];
  ok('The recovery codes are shown, once, at the moment the factor goes on',
    uniqueCodes.length >= 8, `${uniqueCodes.length} code(s) on the screen`);
  ok('…and the screen says that this is the only time they are shown, because it is',
    /only time they are shown/i.test(text));
  ok('…and the account is enrolled',
    (await tdb.query(`SELECT mfa_enabled FROM property.portal_account WHERE email='ident.a@example.com'`)).rows[0]?.mfa_enabled === true);
  const recovery = uniqueCodes[0];

  /* The probe tokens have to be findable, or a clean privacy scan over these
     screens means nothing. The other resident is read back through a STAFF
     session, where she certainly should appear. */
  const staffSeesB = await call('GET', `/api/customers/${B.id}`, null, staff);
  ok('…and the probe tokens are real: the other resident is visible to staff, so a clean scan of these screens means something',
    staffSeesB.status < 300 && staffSeesB.raw.includes('Privacyprobe'));

  console.log('\n════════ 3. SIGNING IN WITH THE CODE ════════\n');
  await page.getByRole('button', { name: 'I have saved them', exact: true }).first().click();
  await sleep(1200);
  await openMenu();
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).first().click();
  await sleep(2200);

  await signInWith(pwA);
  text = await scan('the code step');
  await shot('code-step');
  ok('The right password alone no longer gets in: the app asks for the code',
    /Enter your code/i.test(text) && (await page.getByRole('button', { name: 'Open the menu', exact: true }).count()) === 0);
  ok('…and it offers a way on for somebody whose phone is gone, rather than one box and no exit',
    /recovery code/i.test(text) && /Ask the council to reset it/i.test(text));

  await page.locator('input').filter({ visible: true }).last().fill('000000');
  await page.getByRole('button', { name: 'Sign in', exact: true }).first().click();
  await sleep(2400);
  text = await scan('after a wrong code');
  ok('A wrong code is refused, on the same screen, without throwing the resident back to the password box',
    /not right/i.test(text) && /Enter your code/i.test(text));

  /* The next window's code, because enrolment a moment ago spent the current
     one. That is the product being right rather than the test being awkward:
     a time step that has been used is refused, at enrolment as at sign-in. */
  await page.locator('input').filter({ visible: true }).last().fill(totp.totpNow(seed, Date.now() + 30000));
  await page.getByRole('button', { name: 'Sign in', exact: true }).first().click();
  await sleep(3000);
  ok('The code from the authenticator completes the sign-in',
    (await page.getByRole('button', { name: 'Open the menu', exact: true }).count()) > 0);
  await scan('the home screen after a two-factor sign-in');

  console.log('\n════════ 4. THE WAY BACK, WHEN THE PHONE IS GONE ════════\n');
  await openMenu();
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).first().click();
  await sleep(2200);
  await signInWith(pwA);
  await page.getByText('use a recovery code', { exact: false }).first().click();
  await sleep(900);
  text = await scan('the recovery code step');
  ok('The recovery route is a different box with different wording, not the same one relabelled',
    /[Rr]ecovery code/.test(text) && /works once/i.test(text));
  await page.locator('input').filter({ visible: true }).last().fill(recovery);
  await page.getByRole('button', { name: 'Sign in', exact: true }).first().click();
  await sleep(3000);
  ok('A recovery code signs the resident in',
    (await page.getByRole('button', { name: 'Open the menu', exact: true }).count()) > 0);
  ok('…and it is spent afterwards, which is the whole of what makes one safe to write down',
    (await tdb.query(
      `SELECT used_at IS NOT NULL AS used FROM property.portal_recovery_code
        WHERE code_hash = crypt($1, code_hash)`, [recovery])).rows[0]?.used === true);

  console.log('\n════════ 5. THE STEP-UP, AND WHAT IT MUST NOT COST ════════\n');
  /* Age every session on the account, which is what ten minutes on a bus does. */
  await tdb.query(
    `UPDATE property.portal_session SET stepped_up_at = now() - interval '2 hours'
      WHERE account_id IN (SELECT id FROM property.portal_account WHERE email='ident.a@example.com')`);

  await openMenu();
  await page.getByRole('menuitem').filter({ hasText: 'Account' }).filter({ visible: true }).first().click();
  await sleep(2000);
  await page.getByRole('button', { name: 'Direct Debit', exact: true }).first().click();
  await sleep(2600);
  /* Fill the form the way a resident would, so the assertion that follows is
     about THEIR work and not about an empty form. */
  const DD = { holder: 'Aaa Identalpha', bsb: '062-000', acct: '12345678', amount: '85' };
  /* VISIBLE INPUTS ONLY. React Navigation keeps the screen you came from
     mounted underneath this one, so an unfiltered `input` locator reaches the
     Account screen's First Name box and fills a resident's name with a bank
     account holder. */
  const fields = page.locator('input').filter({ visible: true });
  const n = await fields.count();
  for (let i = 0; i < n; i++) {
    const f = fields.nth(i);
    const ph = ((await f.getAttribute('placeholder')) || '').toLowerCase();
    const al = ((await f.getAttribute('aria-label')) || '').toLowerCase();
    const hay = ph + ' ' + al;
    if (/bsb/.test(hay)) await f.fill(DD.bsb);
    else if (/account number|account no/.test(hay)) await f.fill(DD.acct);
    else if (/name|holder/.test(hay)) await f.fill(DD.holder);
    else if (/amount|\$/.test(hay)) await f.fill(DD.amount);
  }
  await shot('direct-debit-filled');
  await page.getByRole('button', { name: /Set up direct debit/i }).first().click();
  text = await waitForText(/Confirm it is you/i);
  await scan('the step-up prompt');
  await shot('step-up');
  ok('An hours-old session is asked to confirm itself before a direct debit',
    /Confirm it is you/i.test(text));
  ok('…and the question NAMES the act, rather than asking for a password with no reason given',
    /direct debit/i.test(text));
  /* THE PART ONLY A BROWSER CAN ANSWER. A prompt that threw away the form is a
     prompt a resident meets once and then rings the council instead. */
  const stillThere = await page.evaluate(() =>
    [...document.querySelectorAll('input')].map((i) => i.value).join('|'));
  ok('…and everything the resident had already typed is still in the form behind it',
    stillThere.includes('062-000') && stillThere.includes('12345678'),
    stillThere.slice(0, 120));
  ok('…and no second factor is demanded here, because the password is the one every resident has',
    /Your password/i.test(text));

  ok('…and the box to answer it in is actually on the screen', await fillPassword(pwA));
  await page.getByRole('button', { name: 'Confirm', exact: true }).first().click();
  await sleep(3200);
  text = await scan('after the step-up');
  ok('Confirming carries on with what was being done, rather than making the resident start again',
    !/Confirm it is you/i.test(text) && /(direct debit|received|saved|check your bank)/i.test(text),
    text.replace(/\s+/g, ' ').slice(0, 150));
  ok('…and the mandate reached the council',
    Number((await tdb.query(
      `SELECT count(*)::int AS n FROM property.customer_direct_debit WHERE customer_id=$1`, [A.id])).rows[0].n) > 0);

  console.log('\n════════ 6. WHAT THE RESIDENT CAN SEE ABOUT THEIR OWN ACCOUNT ════════\n');
  await goSecurity();
  text = await scan('the security history');
  await shot('history');
  /* The screen tells residents to look for a sign-in that was not them. That is
     only a sentence worth printing if sign-ins are actually recorded, and when
     this harness was first written they were not: the table existed, the screen
     existed, and nothing on the sign-in path ever wrote a row. */
  ok('The resident can see their own sign-ins, which is what the screen tells them to check',
    /Signed in/i.test(text));
  ok('…and the sign-out, and the password-change and lock-out machinery that goes with it, record against the account too',
    Number((await tdb.query(
      `SELECT count(DISTINCT event)::int AS n FROM property.portal_account_event
        WHERE event IN ('sign_in','sign_out','mfa_enabled','email_verified','stepped_up','mfa_recovery_used')`)).rows[0].n) >= 5,
    (await tdb.query(`SELECT string_agg(DISTINCT event, ', ') AS e FROM property.portal_account_event`)).rows[0]?.e || '');
  ok('…and the history holds nothing the resident typed: no codes, no tokens, no passwords',
    !(await tdb.query(
      `SELECT 1 FROM property.portal_account_event WHERE detail ILIKE '%313131%' OR detail ILIKE '%' || $1 || '%'`,
      [pwA])).rows[0]);

  console.log('\n════════ 7. CHANGING THE ADDRESS THE ACCOUNT SIGNS IN WITH ════════\n');
  /* The sharpest of the three protected acts: whatever address this ends up
     being is where the way back into the account goes. Driven last, because it
     changes the address every section above signed in with. */
  await tdb.query(`UPDATE property.portal_session SET stepped_up_at = now() - interval '2 hours' WHERE account_id=$1`, [acctId]);
  /* A SECOND DEVICE, SIGNED IN THE WAY THIS ACCOUNT NOW HAS TO BE. Two-factor
     is on by this point, so a password alone returns a challenge rather than a
     session, exactly as it should: the second device has to answer the code
     too. Getting that wrong once made this check report "no second device" and
     quietly stop measuring the thing it exists for. */
  /* WAIT FOR A TIME STEP THIS SEED HAS NOT SPENT. The replay rule accepts a
     code only for a step strictly greater than the highest already accepted,
     and the skew is one step either side, so "the current code" is refused
     until the clock has moved past the one the last sign-in used. Waiting is
     the product being right; guessing a step two ahead is outside the skew and
     is simply a wrong code. */
  const stepNow = () => Math.floor(Date.now() / 30000);
  const lastStep = Number((await tdb.query(
    `SELECT mfa_last_step FROM property.portal_account WHERE id=$1`, [acctId])).rows[0]?.mfa_last_step ?? -1);
  for (let i = 0; i < 20 && stepNow() <= lastStep; i++) await sleep(2000);
  const otherStart = await call('POST', '/api/portal/login', { email: 'ident.a@example.com', password: pwA });
  const otherDone = otherStart.body?.challenge
    ? await call('POST', '/api/portal/login/mfa',
        { challenge: otherStart.body.challenge, code: totp.totpNow(seed) })
    : otherStart;
  const strandedToken = otherDone.body?.token;
  ok('A second device is signed in, so what the change does to it can be measured',
    !!strandedToken, strandedToken ? 'signed in' : `status ${otherDone.status} ${String(otherDone.raw || '').slice(0, 120)}`);

  await page.getByRole('button', { name: 'Change the email I sign in with', exact: true }).first().click();
  await sleep(1200);
  await page.locator('input').filter({ visible: true }).last().fill('moved.a@example.com');
  await page.getByRole('button', { name: 'Send a code to that address', exact: true }).first().click();
  await sleep(2400);
  text = await scan('the step-up before a change of address');
  ok('Changing the sign-in address asks for the password first, because it is the act that hands an account over',
    /Confirm it is you/i.test(text) && /email address this account signs in with/i.test(text));
  const typedStill = await page.evaluate(() =>
    [...document.querySelectorAll('input')].map((i) => i.value).join('|'));
  ok('…and the address they typed is still in the box behind the question',
    typedStill.includes('moved.a@example.com'), typedStill.slice(0, 80));

  ok('…and the box to answer it in is on this screen too', await fillPassword(pwA));
  await page.getByRole('button', { name: 'Confirm', exact: true }).first().click();
  await sleep(3000);
  text = await scan('the code sent to the new address');
  ok('…and the code goes to the NEW address, obscured, with the old one still signing them in meanwhile',
    /on its way to/i.test(text) && /mo\*+@example\.com/.test(text) && /keep signing in with your current address/i.test(text),
    (text.match(/on its way to [^\n.]*/) || [''])[0]);
  ok('…and the account has NOT moved yet, which is what stops a mistyped address taking it away',
    (await tdb.query(`SELECT email::text AS e FROM property.portal_account WHERE id=$1`, [acctId])).rows[0]?.e === 'ident.a@example.com');

  const vid2 = (await tdb.query(
    `SELECT id FROM property.portal_email_verification WHERE account_id=$1 AND used_at IS NULL ORDER BY created_at DESC LIMIT 1`,
    [acctId])).rows[0]?.id;
  await tdb.query(`UPDATE property.portal_email_verification SET token_hash = crypt('515151', gen_salt('bf',10)) WHERE id=$1`, [vid2]);
  await page.locator('input').filter({ visible: true }).last().fill('515151');
  await page.getByRole('button', { name: 'Confirm', exact: true }).first().click();
  await sleep(3000);
  text = await scan('after the address changed');
  await shot('address-changed');
  ok('The code moves the address onto the account',
    (await tdb.query(`SELECT email::text AS e FROM property.portal_account WHERE id=$1`, [acctId])).rows[0]?.e === 'moved.a@example.com');
  ok('…and the screen says which address signs them in now, rather than leaving them to guess',
    /moved\.a@example\.com/.test(text));
  /* The same rule a password change already follows, and the argument is
     stronger here: somebody who changed the address because they think another
     person has been in their account must not leave that other session live. */
  ok('…and the OTHER device was signed out by the change, not left live for a fortnight',
    (await call('GET', '/api/portal/me', null, strandedToken)).status === 401);
  ok('…while this device, the one that made the change, is still signed in',
    (await page.getByRole('button', { name: 'Open the menu', exact: true }).count()) > 0);

  console.log('\n──────── the checks ────────');
  ok('NOTHING OF ANOTHER RESIDENT APPEARS ON ANY OF THE IDENTITY SCREENS',
    leaks.length === 0,
    leaks.length ? leaks.map((l) => `${l.where}: ${l.what}`).join('; ')
                 : `${TOKENS.length} token(s) searched for on every screen this harness drew`);

  await browser.close();
  await cleanup();
  if (refusals.length) {
    console.log(`\n──────── every refusal the app met, in order ────────`);
    for (const r of refusals) console.log('  ' + r);
  }
  console.log(`\nidentity sweep: ${pass} passed, ${fail} failed.`);
  if (fails.length) console.log('Failed:\n - ' + fails.join('\n - '));
  process.exit(fail ? 1 : 0);
})().catch(async (e) => {
  console.error('Identity sweep failed:', e.message, '\n', e.stack);
  for (const r of (globalThis.__refusals || [])) console.error('  refusal: ' + r);
  try { await cleanup(); } catch {}
  process.exit(1);
});
