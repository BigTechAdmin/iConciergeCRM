/* =============================================================================
 * LGERP: 12 November 2026 (Gloria). Ask iConcierge, the staff assistant;
 * the Rate Notice Template screen; deploying to a test copy on the server.
 *
 *   1. Ask iConcierge picks a screen for any task from the screens the officer
 *      can open, gives steps, flags runs that change many records, and suggests
 *      values for the open form. It never saves, and it is staff only.
 *   2. The Rate Notice Template: read, save (rates.config only), preview on a
 *      real notice, merge fields filled in and escaped.
 *   3. Static: the assistant in the sidebar, the menu row, the deploy-to-test
 *      option.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const TEST_DB = 'lgerp_twelvenovtest';
const PORT = 4371;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'apps', 'web', 'src');
const MOB = path.join(ROOT, 'apps', 'mobile', 'src');
const MOB2 = path.join(ROOT, 'apps', 'MobileApp', 'src');
const read = (p) => fs.readFileSync(p, 'utf8');
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok, extra = {}) {
  const headers = { ...H, ...extra }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP 12 November self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }, { code: 'BTC', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false',
      LGERP_TEST_STAFF_URL: 'https://staff-test.council.example', LGERP_TRAINING_STAFF_URL: 'javascript:alert(1)' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const login = await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' });
    const staff = login.body?.token;
    ok('The administrator signs in', !!staff);
    // Make sure no AI provider is set, so the built-in task library answers.
    await tdb.query(`UPDATE property.sr_ai_config SET enabled = false`).catch(() => {});

    /* ===================================================================== */
    section('1. Ask iConcierge');
    // The real staff menu (every row an administrator sees on the demo council).
    const screens = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
    ok('The menu the assistant chooses from is the whole staff menu', screens.length > 400, `${screens.length} rows`);
    const plan = (message, extra = {}) => api('POST', '/api/assistant/staff/plan', { message, screens, ...extra }, staff);
    const cases = [
      ['set up a new property at 12 Smith Street', 'Properties > Search Properties', 'create'],
      ['add a new customer John Citizen', 'Customers > Create Customer', 'create'],
      ['create a new venue called Riverside Hall', 'Venues & Fields > Master Venues & Fields', 'create'],
      ['hire an oval for Saturday', 'Venues & Fields > Bookings', 'create'],
      ['add a hall hire fee of $85', 'Fees & Charges > Fees', 'create'],
      ['add a new waste booking type', 'Waste Bookings > Booking Types', 'configure'],
      ['book a hard waste collection for 3 Poplar Ave', 'Waste Bookings > Bookings', 'create'],
      ['log a pothole service request', 'Service Requests > Create', 'create'],
      ['raise an invoice for a debtor', 'Financials > Invoices', 'create'],
      ['pay a supplier invoice', 'Financials > Bills', 'create'],
      ['add a new supplier', 'Financials > Creditors', 'create'],
      ['create a purchase order', 'Procurement > Purchase Orders', 'create'],
      ['add a new employee', 'People & Payroll > Employees', 'create'],
      ['issue a parking permit', 'Parking Permits > Parking Permits', 'create'],
      ['issue a 10.7 certificate', 'Certificates > Issue a Certificate', 'create'],
      ['section 603 certificate', 'Certificates > Section 603 Certificates', 'create'],
      ['register a dog', 'Companion Animals > Animal Register', 'create'],
      ['record a receipt payment', 'Financials > Receipting', 'create'],
      ['build a report of overdue rates', 'Reporting > Query Builder', 'report'],
      ['give Sam access to rates', 'Administration > Users & Roles', 'configure'],
      ['change the wording on the rate notice template', 'Rates > Rate Notice Template', null],
      ['add a GL account to the chart of accounts', 'Financials > Chart of Accounts', null],
      ['bank reconciliation', 'Financials > Bank Reconciliation', null],
      ['journal entry', 'Financials > Journal Entry', null],
      ['development application', 'Building & Planning > Development Applications', null],
      ['cemetery burial', 'Registers > Cemetery', null],
      ['change the council logo', 'Administration > Council Identity', null],
      ['pensioner concession', 'Rates > Hardship & Remission', null],
      ['timesheet', 'People & Payroll > Time & Attendance', null],
      ['GST', 'Financials > BAS / GST', null],
      ['privacy request', 'Privacy & Erasure > Erasure Requests', null],
      ['add a new street', 'Suburbs > Search Suburbs', null],
      ['swimming pool inspection', 'Pool & Fire Safety > Swimming Pools', null],
      ['records management document', 'Information Management > Records & Classification', null],
      ['public holidays', 'Administration > Public Holidays', null],
    ];
    const where = (b) => { const s = screens.find((x) => x.key === b?.screenKey); return s ? `${s.section} > ${s.label}` : null; };
    for (const [m, want, intent] of cases) {
      const r = await plan(m);
      ok(`"${m}" goes to ${want}`, r.status < 300 && where(r.body) === want && (!intent || r.body?.intent === intent) && (r.body?.steps || []).length >= 2,
        `${where(r.body)} / ${r.body?.intent}`);
    }
    {
      const r = await plan('levy the rates for 2027');
      ok('A levy goes to Rates, Levy Run and is marked as changing many records', where(r.body) === 'Rates > Levy Run' && !!r.body?.caution && r.body?.intent === 'run', msgOf(r));
      const i = await plan('run the interest run');
      ok('…and so is an interest run', /Interest Run$/.test(where(i.body) || '') && !!i.body?.caution, `${i.body?.screenLabel} ${msgOf(i)}`);
      const g = await plan('fly me to the moon');
      ok('Something with no screen gets an honest "could not match", not a guess', g.status < 300 && g.body?.screenKey === null && /could not/i.test(g.body?.reply || ''), JSON.stringify(g.body).slice(0, 160));
      const only = await api('POST', '/api/assistant/staff/plan', { message: 'set up a new property', screens: [{ key: 'fees', label: 'Fees', section: 'Fees & Charges' }] }, staff);
      ok('It only ever offers a screen the officer was shown (never one they cannot open)', only.body?.screenKey === null || only.body?.screenKey === 'fees', JSON.stringify(only.body).slice(0, 160));
      const e = await api('POST', '/api/assistant/staff/plan', { message: '   ', screens }, staff);
      ok('An empty request is refused politely', e.status === 400, `HTTP ${e.status}`);
      const anon = await api('POST', '/api/assistant/staff/plan', { message: 'new property', screens }, null);
      ok('The staff assistant refuses anyone not signed in as staff', anon.status === 401 || anon.status === 403, `HTTP ${anon.status}`);
      const anonFill = await api('POST', '/api/assistant/staff/fill', { message: 'x', fields: [{ id: 'a', label: 'Name' }] }, null);
      ok('…and so does filling a form', anonFill.status === 401 || anonFill.status === 403, `HTTP ${anonFill.status}`);
    }
    {
      const fields = [
        { id: 'n', label: 'Venue name', type: 'text' }, { id: 'e', label: 'Email', type: 'email' }, { id: 'p', label: 'Mobile', type: 'tel' },
        { id: 'a', label: 'Address', type: 'text' }, { id: 'f', label: 'Fee amount ($)', type: 'number' }, { id: 'd', label: 'Start date', type: 'date' },
        { id: 't', label: 'Type', type: 'select', options: ['Hall', 'Oval', 'Park'] }, { id: 'x', label: 'Notes', type: 'textarea' },
      ];
      const r = await api('POST', '/api/assistant/staff/fill', { message: 'A new venue called Riverside Hall at 12 Smith Street, type is hall, contact jo@example.com or 0412 345 678, fee $85.50, from 1/7/2027', fields }, staff);
      const v = r.body?.values || {};
      ok('Fill: the name, address, email, mobile, amount and date come from what was said', v.n === 'Riverside Hall' && v.a === '12 Smith Street' && v.e === 'jo@example.com' && /0412/.test(v.p || '') && v.f === '85.50' && v.d === '01/07/2027', JSON.stringify(v));
      ok('…a choice is answered with one of the choices offered, exactly', v.t === 'Hall', JSON.stringify(v));
      ok('…and a box nobody mentioned is left alone', !('x' in v));
      ok('…and it says it did this without an AI provider', r.body?.ai === false);
      const fee = await api('POST', '/api/assistant/staff/fill', { message: 'add a hall hire fee of $85 called Weekend hall hire', fields: [{ id: 'name', label: 'Fee name', type: 'text' }, { id: 'amt', label: 'Amount ex GST', type: 'number' }] }, staff);
      ok('A "Fee name" box gets the name, not the amount', fee.body?.values?.name === 'Weekend hall hire' && fee.body?.values?.amt === '85', JSON.stringify(fee.body?.values));
    }

    /* ===================================================================== */
    section('2. The Rate Notice Template');
    {
      const asmt = await one(`SELECT id::text AS id FROM property.rate_assessment WHERE is_active ORDER BY assessment_number LIMIT 1`);
      const fy = await one(`SELECT id::text AS id FROM property.financial_year ORDER BY start_date DESC LIMIT 1`);
      const notice = await one(`INSERT INTO property.rate_notice (assessment_id, financial_year_id, notice_number, notice_type, amount, issued_date, status)
                                VALUES ($1,$2,'TN-0001','annual',1234.56,current_date,'issued') RETURNING id::text AS id`, [asmt.id, fy.id]);
      const before = await fetch(`${BASE}/api/rates/notices/${notice.id}/print`, { headers: { ...H, Authorization: 'Bearer ' + staff } }).then((r) => r.text());
      ok('With no template saved, the notice is the standard one', /Important information/.test(before) && !/How to pay/.test(before));
      const g = await api('GET', '/api/rates/notice-template', null, staff);
      const fields = (g.body?.mergeFields || []).map((f) => f.key || f.field || f);
      ok('The template screen reads the standard wording and the merge fields', g.status === 200 && !!g.body?.defaults?.backTitle && fields.length >= 10, msgOf(g));
      const tpl = { banner: 'Rates notice for {{financialYear}}', frontMessage: 'Dear {{ratepayerName}}, please pay **{{totalDue}}** by {{dueDate}}. <script>alert(1)</script>',
        backTitle: 'How to pay', backSections: [{ heading: 'BPAY', body: 'Use your assessment number {{assessmentNumber}}.' }], footer: 'Thank you from {{councilName}}' };
      const p = await fetch(BASE + '/api/rates/notice-template/preview', { method: 'POST', headers: { ...H, Authorization: 'Bearer ' + staff }, body: JSON.stringify({ template: tpl }) });
      const html = await p.text();
      const hasNotice = !/no rate notices yet/.test(html);
      ok('Preview answers with a page (a real notice, or a friendly note when there are none yet)', p.status < 300 && /<html/i.test(html), `HTTP ${p.status}`);
      ok('…on a real notice', hasNotice);
      if (hasNotice) {
        ok('…with the wording being edited, the merge fields filled in', html.includes('How to pay') && html.includes('Thank you from') && !html.includes('{{ratepayerName}}') && !html.includes('{{councilName}}'));
        ok('…bold shown as bold', /<(strong|b)>[^<]*\$?[\d,.]+/.test(html) || /<strong>/.test(html));
        ok('…and anything typed as HTML shown as text, never run', !html.includes('<script>alert(1)</script>'));
      }
      const s = await api('PUT', '/api/rates/notice-template', tpl, staff);
      ok('An administrator saves the template', s.status < 300, msgOf(s));
      const g2 = await api('GET', '/api/rates/notice-template', null, staff);
      ok('…and it reads back as saved', g2.body?.template?.backTitle === 'How to pay' && g2.body?.template?.backSections?.[0]?.heading === 'BPAY', JSON.stringify(g2.body?.template || {}).slice(0, 160));
      const row = await one(`SELECT updated_by FROM property.rate_notice_template WHERE id = 1`);
      ok('…recording who saved it', !!row?.updated_by, JSON.stringify(row));
      const after = await fetch(`${BASE}/api/rates/notices/${notice.id}/print`, { headers: { ...H, Authorization: 'Bearer ' + staff } }).then((r) => r.text());
      ok('Once saved, printed notices use the council\'s wording', after.includes('How to pay') && after.includes('BPAY') && !after.includes('{{'));
      const anon = await api('PUT', '/api/rates/notice-template', tpl, null);
      ok('Saving needs a signed-in officer', anon.status === 401 || anon.status === 403, `HTTP ${anon.status}`);
    }

    /* ===================================================================== */
    section('3. Static checks: the sidebar, the menu, deploying to test');
    {
      const app = read(path.join(WEB, 'App.tsx'));
      const sa = read(path.join(WEB, 'StaffAssistant.tsx'));
      ok('Ask iConcierge sits in the sidebar header and every menu row registers itself with it', /lg-nav-assist/.test(app) && /<StaffAssistant /.test(app) && /registerAssistantScreen\(/.test(app));
      ok('The assistant never presses Save, Run, Issue, Delete, Submit, Approve, Pay, Levy, Lodge or Book', /NEVER_PRESS = \/\\b\(save\|run\|issue\|post\|delete/.test(sa) && /levy/.test(sa) && /lodge\|book/.test(sa));
      ok('…and never presses anything for a run marked as changing many records', /caution/.test(sa));
      ok('It knows every menu row, including rows under a collapsed heading', (app.match(/registerAssistantScreen\(it\.key, it\.label, label, it\.onClick\)/g) || []).length >= 2);
      ok('It stays usable while a form is open (an open drawer does not make it inert), and details go into that form', /KEEP_LIVE = '\[data-lg-assistant\]'/.test(read(path.join(WEB, 'Dialog.tsx'))) && /data-lg-assistant/.test(sa) && /formIsOpen\(\) && looksLikeDetails\(message\)/.test(sa));
      ok('It is drawn on the page body, above any screen header or drawer', /createPortal\(/.test(sa));
      const mods = read(path.join(WEB, 'Modules.ts'));
      ok('Rates has a Rate Notice Template menu row', /menu: 'Rate Notice Template'/.test(mods) && /nav: 'ratenotice'/.test(mods) && /nav === 'ratenotice'/.test(app));
      const rnt = read(path.join(WEB, 'RateNoticeTemplate.tsx'));
      ok('The preview runs in a sandboxed frame', /sandbox=""/.test(rnt));
      const mig = read(path.join(ROOT, 'db', 'migrations', '0467_rate_notice_template_12_november.sql'));
      ok('Migration 0467 adds the rate notice template table', /rate_notice_template/.test(mig));
      ok('deploy-test.bat sends the build to the test copy', /-Test %\*/.test(read(path.join(ROOT, 'deploy', 'deploy-test.bat'))));
    }
  } catch (e) {
    ok('The suite ran to the end', false, e.stack || String(e));
  }
  await cleanup(admin);
  console.log(`\n  12 NOVEMBER RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail) { console.log('Failed:\n  ' + fails.join('\n  ')); process.exit(1); }
})();
