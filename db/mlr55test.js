#!/usr/bin/env node
/* =============================================================================
 * Build 55: styling fixes (Gloria, 29 November).
 *
 *   1  Requisition lines: names over their own boxes, one height, the UI font,
 *      top aligned, Fund / Reserve and Work type spanning the boxes, a read-only
 *      look for a submitted requisition with its edit buttons hidden, Qty and
 *      Unit price right aligned, Unit price as currency, a set account width
 *   2  Venues & Fields dashboard: the content area fills the window, the legend
 *      is a wrapping row, a segment name that does not fit is hidden, KPI tiles
 *      top aligned, the menu settling on whole rows, an icon on every item
 *   3  Service Requests settings: the one checkbox (Org Structure)
 *   4  Timeframes: the one form row, set widths, a people picker
 *   5  The global pieces: one form row, one checkbox, one read-only style, one
 *      height and one font, a full-height content area
 *
 * A throwaway database and the API started on it, for the saving the people
 * picker relies on. Email stays off.
 * ============================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_DB = 'lgerp_mlr55';
const PORT = 5586;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr55-keyring-${process.pid}.json`);
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓  ${n}`); } else { fail++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };
const section = (t) => console.log('\n' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const msg = (r) => String(r?.body?.message || r?.text || '').slice(0, 300);
const noComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  if (!process.env.MLR55_KEEP) { try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {} }
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}

const WEB = 'apps/web/src';
const forms = read(`${WEB}/styles/forms55.css`);
const formsNc = forms.replace(/\/\*[\s\S]*?\*\//g, '');
const tokens = read(`${WEB}/styles/tokens.css`);
const states = read(`${WEB}/styles/states.css`);
const main = read(`${WEB}/main.tsx`);
const formRow = read(`${WEB}/FormRow.tsx`);
const acct = read(`${WEB}/AccountCode4.tsx`);
const acctCss = read(`${WEB}/styles/screens/account-code4.css`);
const proc = read(`${WEB}/ProcurementWorkspace.tsx`);
const dash = read(`${WEB}/DashKit.tsx`);
const b6 = read(`${WEB}/styles/screens/batch6.css`);
const crm = read(`${WEB}/CrmScreens.tsx`);
const sr = read(`${WEB}/ServiceRequestsWorkspace.tsx`);
const icons = read(`${WEB}/MenuIcons.tsx`);

/* ---- 5 first: the shared pieces everything else uses ------------------------ */
section('1. The global pieces');
{
  ok('One stylesheet for form controls, loaded straight after states.css', /import '\.\/styles\/states\.css';\nimport '\.\/styles\/forms55\.css';/.test(main));
  ok('Tokens: one control height, one checkbox size and gap, the label column, the read-only colours', ['--lg-control-h: 36px', '--lg-check-size: 16px', '--lg-check-gap: 8px', '--lg-form-label-w: 180px', '--lg-disabled-bg:', '--lg-disabled-ink:', '--lg-disabled-bd:'].every((t) => tokens.includes(t)));
  ok('One font in every form field, whatever a screen\'s own class says (no monospace)', /input, select, textarea, button \{ font-family: var\(--lg-font\) !important; \}/.test(formsNc));
  ok('…digits that should line up get tabular figures instead', /font-variant-numeric: tabular-nums/.test(formsNc));
  ok('One height for every input and select', /select\.lg-input \{ min-height: var\(--lg-control-h\); \}/.test(formsNc));
  ok('One checkbox: 16px, the theme colour, the box on the first line of its words', /input\[type="checkbox"\] \{[^}]*width: var\(--lg-check-size\);[^}]*height: var\(--lg-check-size\);[^}]*accent-color: var\(--lg-brand\)/.test(formsNc) && /\.lg-check \{[^}]*grid-template-columns: var\(--lg-check-size\) minmax\(0, 1fr\);[^}]*column-gap: var\(--lg-check-gap\);[^}]*align-items: start/.test(formsNc));
  ok('…and the existing "checkbox then words" rows get the same alignment', /label\.lg-flex:not\(\.lg-items-center\):has\(> input\[type="checkbox"\]:first-child\)/.test(formsNc));
  ok('One read-only style for every input, select and textarea (grey wash, muted text, not faded)', /select, textarea\):disabled,/.test(formsNc) && /background: var\(--lg-disabled-bg\);[^}]*color: var\(--lg-disabled-ink\);[^}]*opacity: 1/.test(formsNc));
  ok('…the old faded field is gone (a button still fades)', /\.lg-btn:disabled \{ opacity: \.45/.test(states) && !/\.lg-input:disabled \{ opacity/.test(states.replace(/\/\*[\s\S]*?\*\//g, '')));
  ok('Edit actions are hidden, not greyed, inside a record that cannot be changed', /fieldset:disabled \[data-edit-action\],\s*\[data-readonly="true"\] \[data-edit-action\] \{ display: none !important; \}/.test(formsNc));
  ok('One form row: a label column at least 180px wide that does not wrap', /\.lg-form-grid \{[^}]*grid-template-columns: minmax\(var\(--lg-form-label-w\), max-content\) minmax\(0, 1fr\)/.test(formsNc) && /\.lg-form-row__label \{ white-space: nowrap;/.test(formsNc));
  ok('…with set widths for a number (80px) and a unit (180px)', /\.lg-form-num \{ width: 80px/.test(formsNc) && /\.lg-form-unit \{ width: 180px/.test(formsNc));
  ok('The content area fills the window (and a record opened as a page too), with no rule across it', /#lg-main\.lg-focus \{ background: var\(--lg-white\); min-height: 100vh; \}/.test(formsNc) && /border-bottom: none !important/.test(formsNc) && /\.lg-content-overlay > \.lg-screen-chrome__card--full \{ min-height: 100%/.test(formsNc));
  ok('FormGrid, FormRow, Check and PeoplePicker are the shared components', ['export function FormGrid', 'export function FormRow', 'export function Check', 'export function PeoplePicker'].every((t) => formRow.includes(t)));
  ok('…the people picker keeps a list of email addresses, chosen by name, from the staff list', /api\.srOfficers\(\)/.test(formRow) && /onChange\(\[\.\.\.chosen, email\]\)/.test(formRow) && /Choose a person from the list, or type a full email address\./.test(formRow));
  ok('…its remove buttons are named for the person', /aria-label=\{`Remove \$\{nameOf\(c\)\}`\}/.test(formRow));
  /* No form field anywhere is given a monospace face by a screen's own class
     that the global rule would not override: the rule is !important on the
     element, so this checks the rule is still there AND that the account
     boxes, the one the screenshot showed, no longer ask for one. */
  ok('The account boxes ask for the UI font, not a monospace one', /\.lg-acct4__part \{[^}]*font-family: var\(--lg-font\);[^}]*font-variant-numeric: tabular-nums/.test(acctCss) && !/\.lg-acct4__part \{[^}]*monospace/.test(acctCss));
}

section('2. Requisition lines');
{
  ok('Each name sits over its own box in one grid (box, hyphen, box...), left aligned on one line', /grid-template-columns: var\(--lg-acct4-w\) 14px var\(--lg-acct4-w\) 14px var\(--lg-acct4-w\) 14px var\(--lg-acct4-w\)/.test(acctCss) && /\.lg-acct4__name \{[^}]*text-align: left; white-space: nowrap;/.test(acctCss));
  ok('…the boxes are the one control height', /\.lg-acct4__part \{[^}]*height: var\(--lg-control-h\)/.test(acctCss));
  ok('…the hyphen has a column of its own, so it is not cramped', /<span className="lg-acct4__dash" aria-hidden="true">-<\/span>/.test(acct) && /\.lg-acct4__dash \{[^}]*text-align: center/.test(acctCss));
  ok('The four names are the column heading over the lines (AccountCode4Legend), so every line\'s boxes line up', /export function AccountCode4Legend/.test(acct) && /<AccountCode4Legend className="lg-lines__legend" \/>/.test(proc) && /<AccountCode4 compact label=\{`Line \$\{i \+ 1\} account`\}/.test(proc));
  ok('Every column is top aligned; the account column has a set width and Description takes the spare space', /\.lg-lines__row \{ display: grid; grid-template-columns: minmax\(180px, 1fr\) 76px 120px var\(--lg-lines-acct\) 112px 36px;[^}]*align-items: start;/.test(acctCss));
  ok('Fund / Reserve and Work type are equal width, spanning the boxes, labelled like the segment names', /\.lg-lines__acct \.lg-trk \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);[^}]*width: 100%/.test(acctCss) && /\.lg-lines__acct \.lg-trk__label, \.lg-lines__acct \.lg-trk--compact \.lg-trk__label \{ font-size: var\(--lg-fs-sm\); font-weight: 600; color: var\(--lg-mut\); \}/.test(acctCss));
  ok('…every line input, select and box is the one height', /\.lg-lines__input \{[^}]*height: var\(--lg-control-h\)/.test(acctCss) && /\.lg-lines__acct \.lg-trk__select \{[^}]*height: var\(--lg-control-h\)/.test(acctCss));
  ok('Qty and Unit price are right aligned, and Unit price shows as currency', /aria-label=\{`Line \$\{i \+ 1\} quantity`\} type="number"/.test(proc) && /className="lg-lines__input lg-text-right"/.test(proc) && /function MoneyInput/.test(proc) && /fmtMoney\(n\)/.test(proc));
  ok('A submitted requisition hands its lines the read-only state', /<LineEditor readOnly=\{readOnly\} lines=/.test(proc) && /data-readonly=\{readOnly \? 'true' : undefined\}/.test(proc));
  ok('…and its remove and Add line buttons are not drawn at all', /\{readOnly \? <span \/> : <button type="button" data-edit-action="remove-line"/.test(proc) && /\{!readOnly && <button type="button" data-edit-action="add-line"/.test(proc));
  ok('…its tracking selects are disabled with it', /<TrackingFields compact disabled=\{readOnly\}/.test(proc));
  ok('Every "+ Add line" button in the app is marked as an edit action', ['ProcurementWorkspace.tsx', 'ApWorkspace.tsx', 'ArWorkspace.tsx', 'FinanceWorkspace.tsx'].every((f) => { const s = read(`${WEB}/${f}`); return (s.match(/\+ Add line<\/button>/g) || []).length === (s.match(/data-edit-action="add-line"/g) || []).length; }));
}

section('3. Venues & Fields dashboard and the menu');
{
  ok('The legend is a wrapping row: colour dot, name, then share and count, with a set gap', /<ul className="lg-split-legend">/.test(dash) && /\.lg-split-legend \{ display: flex; flex-wrap: wrap; column-gap: var\(--lg-sp-4\);/.test(b6) && /\.lg-split-legend__item \{[^}]*white-space: nowrap/.test(b6));
  ok('A segment name is measured and hidden when it would be cut off, leaving it to the legend', /t\.scrollWidth > seg\.clientWidth - 16/.test(dash) && /lg-split__text--hidden/.test(dash) && /\.lg-split__text--hidden \{ visibility: hidden; \}/.test(b6) && /new ResizeObserver\(fit\)/.test(dash));
  ok('KPI tiles are a column from the top, with or without a sparkline', /\.lg-dash-kit__div-i39, \.lg-dash-kit__button-i40 \{ display: flex; flex-direction: column; justify-content: flex-start;/.test(b6));
  ok('The menu settles on whole rows, so no heading is left half hidden at the top', /#lg-sidebar \.lg-navlist \{ scroll-snap-type: y proximity;/.test(formsNc) && /#lg-sidebar \.lg-navlist \.lg-nav-item \{ scroll-snap-align: start; \}/.test(formsNc));
  ok('No menu item is drawn with a bare dot: the four in the screenshot have icons, anything else gets the page icon', (() => {
    const m = noComments(icons);
    return /\[\/ticket\/i, 'ticket'\]/.test(m) && /\[\/hire\|pricing\|resources\/i, 'tag'\]/.test(m) && /\[\/\\broom\/i, 'building'\]/.test(m) && /\[\/season\|sport\/i, 'flag'\]/.test(m)
      && /return ITEM_ICON_FALLBACK;/.test(m) && /ITEM_ICON_FALLBACK = 'document'/.test(m);
  })());
  /* Run the word table itself on the four names from the screenshot. */
  const table = [...noComments(icons).matchAll(/\[\/(.+?)\/(i?)\s*,\s*'([a-z-]+)'\]/g)].map((x) => [new RegExp(x[1], x[2]), x[3]]);
  const pick = (l) => (table.find(([re]) => re.test(l)) || [null, 'document'])[1];
  const got = ['Hire Terms, Pricing & Resources', 'Internal Rooms', 'Sportsground Seasons', 'Ticketing'].map(pick);
  ok('…Hire Terms, Internal Rooms, Sportsground Seasons and Ticketing each get a proper icon', got.every((g) => g && g !== 'dot'), JSON.stringify(got));
}

section('4. Service Requests settings');
{
  ok('Org Structure uses the one checkbox for both options', /<Check className="lg-mt-2" checked=\{!!srStruct\.restrictVisibility\}/.test(sr) && /<Check checked=\{srStruct\.notifyOfficer !== false\}/.test(sr));
  const tfBlock = crm.slice(crm.indexOf('function ComplaintSettings'), crm.indexOf('<Card title="Stages"'));
  ok('Timeframes: one form row per timeframe, the number 80px and the unit 180px', /<FormRow label=\{label\} htmlFor=\{`cs-\$\{a\}`\}>/.test(tfBlock) && /lg-form-num/.test(tfBlock) && /lg-form-unit/.test(tfBlock) && /<FormGrid>/.test(tfBlock));
  ok('…Acknowledge automatically sits in the control column, with the one checkbox', /<FormRow><Check checked=\{!!s\.autoAcknowledge\}/.test(tfBlock));
  ok('…Tell these people uses the same label column, with a people picker', /<FormRow label="Tell these people when a timeframe is missed" htmlFor="cs-breach">\s*<PeoplePicker/.test(tfBlock));
  ok('The same fix on Service Levels: the response settings and the policy form', /<FormRow label="Warn the officer at" htmlFor="sla-warn">/.test(crm) && /<FormRow label="Respond in" htmlFor="slp-resp">/.test(crm) && /<FormRow label="Resolve in" htmlFor="slp-res">/.test(crm));
  ok('…the Service Levels checkboxes are the one checkbox, disabled (not just read-only) for a reader', /<Check checked=\{!!s\[k\]\} disabled=\{!canAdmin\}/.test(crm));
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema or sample data failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false', LGERP_SECRET_KEY_FILE: KEYRING, PUBLIC_API_URL: BASE },
      stdio: process.env.MLR55_LOG ? ['ignore', fs.openSync(process.env.MLR55_LOG, 'w'), fs.openSync(process.env.MLR55_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  try {
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('Staff sign in', !!gloria);

    section('5. What the people picker relies on');
    const staff = await api('GET', '/api/sr/officers', null, gloria);
    ok('The staff list has a name and an email for each person', staff.status === 200 && Array.isArray(staff.body) && staff.body.length > 0 && staff.body.every((s) => 'name' in s && 'email' in s), msg(staff));
    const people = staff.body.filter((s) => s.email).slice(0, 2).map((s) => s.email);
    let r = await api('POST', '/api/complaints/config/settings', { ackAmount: 2, ackUnit: 'business_days', resolveAmount: 20, resolveUnit: 'business_days', breachEmails: people }, gloria);
    ok('Timeframes save with the people chosen', r.status < 300, msg(r));
    const cfg = (await api('GET', '/api/complaints/config', null, gloria)).body;
    const back = cfg?.settings?.breachEmails;
    ok('…and read back as the same list of addresses', Array.isArray(back) && people.every((p) => back.includes(p)), JSON.stringify(back));
    r = await api('POST', '/api/complaints/config/settings', { breachEmails: [] }, gloria);
    const cleared = (await api('GET', '/api/complaints/config', null, gloria)).body?.settings?.breachEmails;
    ok('…and an empty list clears them', r.status < 300 && Array.isArray(cleared) && cleared.length === 0, JSON.stringify(cleared));

    section('6. The submitted requisition the screenshot showed');
    const rq = (await api('GET', '/api/procurement/requisitions', null, gloria)).body;
    const sub = Array.isArray(rq) ? rq.find((x) => x.status === 'submitted') : null;
    ok('A submitted requisition reads back with its lines (the line grid draws it read-only)', !!sub && (await api('GET', `/api/procurement/requisitions/${sub.id}`, null, gloria)).body?.lines?.length > 0);
    const health = (await api('GET', '/health')).body;
    ok('The build is stamped', /crm-2026-11-(5[5-9]|[6-9][0-9])/.test(JSON.stringify(health)), JSON.stringify(health).slice(0, 160));
  } catch (e) { fail++; console.log(`  ✗  The test stopped: ${e?.stack || e}`); }
  console.log(`\nBuild 55: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
