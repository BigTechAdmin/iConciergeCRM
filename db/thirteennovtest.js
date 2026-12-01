/* =============================================================================
 * LGERP: 13 November 2026 (Gloria). Changes for Claude v3, and what the
 * Lockhart Shire demonstration asked for.
 *
 *   1. The logo on a server with two councils; the menu's icons; the copyright
 *      line and Powered by iConciergeCRM.
 *   2. Rates: interest holds, part of the land exempt, linked assessments and
 *      one payment shared across them, splitting an assessment.
 *   3. Finance: accounts in funds and automatic interfund lines; the payment
 *      type on every payment; eWAY (Bendigo Bank) against a local server that
 *      speaks eWAY's Rapid API.
 *   4. Assets: road and linear detail, valuation by unit rate, revaluing a class
 *      from a spreadsheet.
 *   5. Ask iConcierge: walkthroughs, and the new functions.
 *   6. Static: the menu (width, levels, icons), the top three bars, drag and drop.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const BANK_PORT = 4382, BANK = `http://127.0.0.1:${BANK_PORT}`;
const PUBLIC = 'https://lgerp.example.test';
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-thirteennov-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_thirteennovtest';
const PORT = 4381;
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

let apiProc = null, tdb = null, bankServer = null;
/* ---- A bank that speaks eWAY's Rapid API (Responsive Shared Page) ---------- */
const eway = { seen: [], codes: new Map(), n: 0, tamper: false };
const EWAY_AUTH = 'Basic ' + Buffer.from('ewaykey:ewaypass').toString('base64');
function startEway() {
  return http.createServer((rq, res) => {
    let raw = ''; rq.on('data', (c) => (raw += c));
    rq.on('end', () => {
      const u = new URL(rq.url, BANK); let body = null; try { body = raw ? JSON.parse(raw) : null; } catch {}
      eway.seen.push({ method: rq.method, path: u.pathname, auth: rq.headers.authorization, body });
      const json = (s, o) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (rq.headers.authorization !== EWAY_AUTH) return json(401, { Errors: 'V6010' });
      if (rq.method === 'POST' && u.pathname === '/AccessCodesShared') {
        const code = `AC${(++eway.n).toString().padStart(8, '0')}xyz`;
        eway.codes.set(code, body);
        return json(200, { AccessCode: code, SharedPaymentUrl: `${BANK}/sharedpage/${code}`, Errors: '' });
      }
      const m = u.pathname.match(/^\/AccessCode\/(.+)$/);
      if (rq.method === 'GET' && m) {
        const b = eway.codes.get(decodeURIComponent(m[1]));
        if (!b) return json(404, { Errors: 'V6021' });
        return json(200, { AccessCode: m[1], TransactionID: 12345678, TransactionStatus: true, ResponseCode: '00', ResponseMessage: 'A2000', AuthorisationCode: '123456',
          TotalAmount: eway.tamper ? b.Payment.TotalAmount + 100 : b.Payment.TotalAmount, InvoiceReference: b.Payment.InvoiceReference, InvoiceNumber: b.Payment.InvoiceNumber, Errors: '' });
      }
      return json(404, { Errors: 'no route' });
    });
  }).listen(BANK_PORT, '127.0.0.1');
}
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (bankServer) bankServer.close(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP 13 November self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }, { code: 'BTC', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false',
      ALLOW_PRIVATE_URL_FETCH: 'true', LGERP_SECRET_KEY_FILE: KEYRING }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  bankServer = startEway();

  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const login = await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' });
    const staff = login.body?.token;
    ok('The administrator signs in', !!staff);
    const P = (p, b) => api('POST', p, b, staff);
    const G = (p) => api('GET', p, null, staff);

    /* ===================================================================== */
    section('1. The logo, the menu icons, the copyright line');
    {
      // A one-pixel PNG.
      const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      const up = await P('/api/config/council-brand/logo', { fileName: 'logo.png', dataBase64: png });
      ok('A logo is uploaded for the DEMO council', up.status < 300, msgOf(up));
      const b = await api('GET', '/api/brand');
      ok('The logo link names its council, because an image cannot send the council header', /^\/api\/brand\/logo\?v=\d+&c=DEMO$/.test(b.body?.logoUrl || ''), b.body?.logoUrl);
      let r = await fetch(BASE + b.body.logoUrl);
      ok('On a server with two councils the image loads with no header at all (it showed broken on live)', r.status === 200 && /^image\/png/.test(r.headers.get('content-type') || ''), `HTTP ${r.status}`);
      r = await fetch(BASE + '/api/brand/logo?v=1');
      ok('…and without the council named it still cannot guess whose logo to send', r.status >= 400, `HTTP ${r.status}`);
      r = await fetch(BASE + '/api/brand?c=BTC');
      ok('Naming a council in the address works for the logo only, not for anything else', r.status === 400, `HTTP ${r.status}`);

      const lay = await api('PUT', '/api/menu-layout', { sections: { Rates: { icon: 'home' } }, groups: { 'Rates:Certificates': { icon: 'certificate', label: 'Certificates' } }, items: { 'rates:levy': { icon: 'dollar' }, 'rates:bad': { icon: 'not an icon!' }, 'x:y': { label: 'ignored' } } }, staff);
      const saved = lay.body || {};
      ok('Menu Layout keeps a chosen icon for a heading, a sub heading and a menu item', saved.sections?.Rates?.icon === 'home' && saved.groups?.['Rates:Certificates']?.icon === 'certificate' && saved.items?.['rates:levy']?.icon === 'dollar', JSON.stringify(saved).slice(0, 200));
      ok('…drops an icon name that is not a name, and keeps nothing but an icon for an item', !saved.items?.['rates:bad'] && !saved.items?.['x:y']);

      const before = (await api('GET', '/api/brand')).body;
      ok('Powered by iConciergeCRM is shown unless the council turns it off', before?.poweredBy === true);
      const off2 = await api('PATCH', '/api/config/council-brand', { colour: before.colour || '#0d5c63', shortName: 'Demo', poweredBy: false }, staff);
      ok('…and the council can turn it off on Council Identity', off2.status < 300 && (await api('GET', '/api/brand')).body?.poweredBy === false, msgOf(off2));
      const br = read(path.join(WEB, 'branding.tsx'));
      ok('The copyright year is always this year ({year}, or a year typed in it)', /export function currentYearCopyright/.test(br) && /\{year\}/.test(br) && /Copyright © \$\{year\}/.test(br));
    }

    /* ===================================================================== */
    section('2. Rates: interest holds, part exempt, linked assessments, splitting');
    const fy = await one(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`);
    const asmts = (await tdb.query(`SELECT ra.id, ra.assessment_number AS n, ra.balance, ra.rateable_value AS v, ra.property_id FROM property.rate_assessment ra WHERE ra.status='active' AND ra.rating_category_id IS NOT NULL ORDER BY ra.balance DESC, ra.assessment_number`)).rows;
    {
      // Something overdue, to charge interest on: an old instalment on the first.
      const a0 = asmts[0];
      await tdb.query(`UPDATE property.rate_assessment SET interest_accrued_to = NULL WHERE id = $1`, [a0.id]);
      let prev = await P('/api/rates/interest-run', { asAt: '2099-06-30', preview: true });
      const charged = (prev.body?.details || []).find((d) => d.assessmentId === a0.id);
      ok('Before any hold, the interest run would charge this assessment', !!charged, JSON.stringify(prev.body).slice(0, 160));
      let h = await P('/api/rates/interest-holds', { assessmentId: a0.id, fromDate: '1990-01-01', toDate: '2100-12-31', reason: 'Split from the VG supplementary list' });
      ok('An officer switches interest off on the assessment, with a reason', h.status < 300 && !!h.body?.id, msgOf(h));
      prev = await P('/api/rates/interest-run', { asAt: '2099-06-30', preview: true });
      ok('…and the interest run leaves it out', !(prev.body?.details || []).some((d) => d.assessmentId === a0.id));
      const list = await G(`/api/rates/interest-holds?assessmentId=${a0.id}`);
      ok('The hold is listed on the assessment, with who set it and why', (list.body || []).some((x) => x.id === h.body.id && /VG supplementary/.test(x.reason)));
      const c = await P(`/api/rates/interest-holds/${h.body.id}/cancel`, {});
      prev = await P('/api/rates/interest-run', { asAt: '2099-06-30', preview: true });
      ok('Cancelling the hold brings the interest back', c.status < 300 && (prev.body?.details || []).some((d) => d.assessmentId === a0.id));
      const partial = await P('/api/rates/interest-holds', { assessmentId: a0.id, fromDate: charged ? '2099-05-01' : '2099-05-01', days: 30, reason: 'Thirty more days to pay' });
      prev = await P('/api/rates/interest-run', { asAt: '2099-06-30', preview: true });
      const after = (prev.body?.details || []).find((d) => d.assessmentId === a0.id);
      ok('A 30 day hold takes 30 days out of the days charged', partial.status < 300 && after && charged && after.days === charged.days - 30, `${charged?.days} then ${after?.days}`);
      await P(`/api/rates/interest-holds/${partial.body.id}/cancel`, {});
      const all = await P('/api/rates/interest-holds', { allAssessments: true, fromDate: '1990-01-01', toDate: '2100-12-31', reason: 'Council resolution: no interest' });
      prev = await P('/api/rates/interest-run', { asAt: '2099-06-30', preview: true });
      ok('An interest free period for every assessment stops interest on all of them', all.status < 300 && Number(prev.body?.assessmentsCharged) === 0, `${prev.body?.assessmentsCharged} charged`);
      await P(`/api/rates/interest-holds/${all.body.id}/cancel`, {});
      const bad = await P('/api/rates/interest-holds', { assessmentId: a0.id, days: 30, reason: '' });
      ok('A hold with no reason is refused', bad.status === 400);
      const back = await P('/api/rates/interest-holds', { assessmentId: a0.id, fromDate: '2027-02-01', toDate: '2027-01-01', reason: 'x' });
      ok('…and one that ends before it starts', back.status === 400);
    }
    {
      const a1 = asmts[1];
      const r = await api('PUT', `/api/rates/assessments/${a1.id}/part-exempt`, { basis: 'conservation_agreement', areaHa: 40, totalAreaHa: 100, reference: 'CA-2026-07' }, staff);
      ok('Part of the land is recorded as exempt under a conservation agreement (40 of 100 ha)', r.status < 300 && Number(r.body?.percent) === 40, msgOf(r));
      ok('…and the rate is on the other 60%', Math.abs(Number(r.body?.valueRated) - Number(a1.v) * 0.6) < 0.02, `${r.body?.valueRated} of ${a1.v}`);
      const col = await one(`SELECT part_exempt_percent AS p FROM property.rate_assessment WHERE id=$1`, [a1.id]);
      ok('…stored on the assessment the levy reads', Number(col?.p) === 40);
      const svc = read(path.join(ROOT, 'apps', 'api', 'src', 'rates', 'rates.service.ts'));
      ok('The levy and the single raise both charge the ad valorem rate on the part not exempt', /const partShare = Number\(a\.part_exempt_percent\)/.test(svc) && (svc.match(/ra\.part_exempt_percent/g) || []).length >= 3);
      const raised = await P(`/api/rates/assessments/${a1.id}/raise`, { financialYearId: fy.id });
      ok('Charges can still be raised on it', raised.status < 300 || /past|closed|No rate configuration/i.test(msgOf(raised)), msgOf(raised));
      const nope = await api('PUT', `/api/rates/assessments/${a1.id}/part-exempt`, { percent: 120 }, staff);
      ok('A share of 100% or more is refused (that is a full exemption, recorded as one)', nope.status === 400);
      const clr = await api('PUT', `/api/rates/assessments/${a1.id}/part-exempt`, { clear: true }, staff);
      ok('…and the record can be removed', clr.status < 300 && clr.body?.percent == null);
    }
    {
      const [x, y] = [asmts[2], asmts[3]];
      const g = await P('/api/rates/assessment-groups', { name: 'Smith family farms', allocation: 'proportional', assessmentIds: [x.id, y.id] });
      ok('Two assessments in different names are linked as one group', g.status < 300 && g.body?.members?.length === 2, msgOf(g));
      const dup = await P('/api/rates/assessment-groups', { name: 'Another', assessmentIds: [x.id, asmts[4].id] });
      ok('An assessment can be in one group only', dup.status === 400 && /already linked/.test(msgOf(dup)), msgOf(dup));
      const fr = await G(`/api/rates/assessment-groups/for/${x.id}`);
      const listed = await G('/api/rates/assessment-groups');
      const one1 = await G(`/api/rates/assessment-groups/${g.body.id}`);
      ok('Groups are listed, and each opens with its members and what they owe', (listed.body || []).some((r) => r.id === g.body.id && r.members === 2) && one1.body?.members?.length === 2);
      ok('The assessment shows the group it is in', fr.body?.id === g.body.id);
      const bx = Number((await one(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [x.id])).balance);
      const by = Number((await one(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [y.id])).balance);
      const amount = Math.min(50, Math.max(1, Math.floor((bx + by) / 2)));
      const plan = await P(`/api/rates/assessment-groups/${g.body.id}/plan`, { amount });
      const sum = (plan.body?.lines || []).reduce((t, l) => t + l.amount, 0);
      ok('One payment is shared across them, to the cent', plan.status < 300 && Math.abs(sum - amount) < 0.005, `${sum} of ${amount}`);
      const pay = await P(`/api/rates/assessment-groups/${g.body.id}/pay`, { amount, tenderType: 'eftpos', reference: 'SMITH-1' });
      ok('Receipting it makes one receipt on each assessment it pays', pay.status < 300 && (pay.body?.receipts || []).length === (plan.body?.lines || []).length && pay.body.receipts.every((r) => r.receiptNumber), msgOf(pay));
      const bx2 = Number((await one(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [x.id])).balance);
      const by2 = Number((await one(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [y.id])).balance);
      ok('…and the balances fall by exactly the payment', Math.abs((bx + by) - (bx2 + by2) - amount) < 0.005, `${bx + by} to ${bx2 + by2}`);
      const del = await api('DELETE', `/api/rates/assessment-groups/${g.body.id}`, null, staff);
      ok('The group can be unlinked', del.status < 300 && (await G(`/api/rates/assessment-groups/for/${x.id}`)).body?.none === true);
      const anon = await api('POST', `/api/rates/assessment-groups/${g.body.id}/pay`, { amount: 1 }, null);
      ok('Nobody signed out can receipt to a group', anon.status === 401 || anon.status === 403);
    }
    {
      const s = asmts[4];
      const base = await one(`SELECT pc.* FROM property.property_parcel pp JOIN property.parcel pc ON pc.id=pp.parcel_id WHERE pp.property_id=$1 LIMIT 1`, [s.property_id]);
      const extra = await one(`INSERT INTO property.parcel (parcel_number, parcel_type_id, title_type_id, title_fields, land_area, jurisdiction) VALUES ($1,$2,$3,$4,$5,'NSW') RETURNING id`,
        ['SPLIT-TEST-2', base?.parcel_type_id || null, base?.title_type_id || null, JSON.stringify({ lot: '99', plan: '123456' }), base?.land_area || null]);
      await tdb.query(`INSERT INTO property.property_parcel (property_id, parcel_id, relationship) VALUES ($1,$2,'part')`, [s.property_id, extra.id]);
      const pv = await G(`/api/rates/assessments/${s.id}/split`);
      ok('The split screen lists the assessment\'s parcels', (pv.body?.parcels || []).length >= 2, msgOf(pv));
      const all = await P(`/api/rates/assessments/${s.id}/split`, { parcelIds: pv.body.parcels.map((p) => p.id) });
      ok('Moving every parcel is refused: at least one stays', all.status === 400);
      const v = Number(s.v || 0);
      const r = await P(`/api/rates/assessments/${s.id}/split`, { parcelIds: [extra.id], newRateableValue: Math.round(v / 4), holdInterestDays: 30, reason: 'VG supplementary list' });
      ok('One parcel moves to a new assessment', r.status < 300 && !!r.body?.newAssessmentNumber, msgOf(r));
      const na = await one(`SELECT rateable_value AS v, property_id FROM property.rate_assessment WHERE id=$1`, [r.body?.newAssessmentId]);
      const oa = await one(`SELECT rateable_value AS v FROM property.rate_assessment WHERE id=$1`, [s.id]);
      ok('…with its share of the rateable value, and the two add up to the whole', Math.abs(Number(na?.v) + Number(oa?.v) - v) < 0.02, `${na?.v} + ${oa?.v} = ${v}`);
      ok('…the parcel is on the new property', !!(await one(`SELECT 1 FROM property.property_parcel WHERE property_id=$1 AND parcel_id=$2`, [na?.property_id, extra.id])));
      const holds = await one(`SELECT count(*)::int AS n FROM property.rate_interest_hold WHERE assessment_id = ANY($1::uuid[]) AND cancelled_at IS NULL AND to_date - from_date = 29`, [[s.id, r.body?.newAssessmentId]]);
      ok('…and interest is off on both for 30 days', holds?.n === 2, JSON.stringify(holds));
    }

    /* ===================================================================== */
    section('3. Finance: interfund, the payment type, eWAY');
    {
      const accs = await G('/api/finance/accounts');
      ok('Every account says which fund it is in (none yet)', Array.isArray(accs.body) && accs.body.length > 0 && accs.body.every((a) => 'fund' in a));
      const mk = async (code, name, type) => (await P('/api/finance/accounts', { code, name, accountType: type })).body?.id;
      const sewerIncome = await mk('4990', 'Sewer charges income', 'income');
      const dueFromSewer = await mk('1890', 'Interfund, Sewer Fund (in the General Fund)', 'asset');
      const dueToGeneral = await mk('2890', 'Interfund, General Fund (in the Sewer Fund)', 'liability');
      await P('/api/finance/accounts', { id: sewerIncome, code: '4990', name: 'Sewer charges income', accountType: 'income', fund: 'sewer' });
      const bank = (accs.body || []).find((a) => a.code === '1100');
      const noCfg = await P('/api/finance/journals', { narration: 'Sewer income banked in the General Fund', lines: [{ accountId: bank.id, debit: 100, credit: 0 }, { accountId: sewerIncome, debit: 0, credit: 100 }] });
      ok('A journal across funds is refused until the interfund accounts are set, saying where to set them', noCfg.status === 400 && /interfund/i.test(msgOf(noCfg)), msgOf(noCfg));
      const cfg = await P('/api/finance/interfund', { fund: 'sewer', fundAccountId: dueToGeneral, generalAccountId: dueFromSewer });
      ok('The sewer fund\'s interfund accounts are set', cfg.status < 300, msgOf(cfg));
      const j = await P('/api/finance/journals', { narration: 'Sewer income banked in the General Fund', lines: [{ accountId: bank.id, debit: 100, credit: 0 }, { accountId: sewerIncome, debit: 0, credit: 100 }] });
      ok('The same journal now posts', j.status < 300, msgOf(j));
      const lines = (await tdb.query(`SELECT a.code, e.debit, e.credit, e.fund FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id JOIN property.gl_journal g ON g.id=e.journal_id WHERE g.narration='Sewer income banked in the General Fund'`)).rows;
      // The General Fund holds the Sewer Fund's cash: the Sewer Fund is owed it (Dr, its side) and the General Fund owes it (Cr, its side).
      ok('…with the interfund pair added: the Sewer Fund is owed the cash and the General Fund owes it', lines.some((l) => l.code === '2890' && Number(l.debit) === 100 && l.fund === 'sewer') && lines.some((l) => l.code === '1890' && Number(l.credit) === 100 && l.fund === 'general'), JSON.stringify(lines));
      const tbS = await G('/api/finance/trial-balance?fund=sewer');
      const tbG = await G('/api/finance/trial-balance?fund=general');
      ok('…and each fund balances on its own', tbS.body?.balanced === true && tbG.body?.balanced === true, `${tbS.body?.totalDebit}/${tbS.body?.totalCredit} and ${tbG.body?.totalDebit}/${tbG.body?.totalCredit}`);
      const ifd = await G('/api/finance/interfund');
      ok('The interfund accounts are listed under Funds', (ifd.body?.interfund || []).some((x) => x.fund === 'sewer' && x.fundAccountCode === '2890'));
      const plain = await P('/api/finance/journals', { narration: 'An ordinary general journal', lines: [{ accountId: bank.id, debit: 10, credit: 0 }, { accountId: dueFromSewer, debit: 0, credit: 10 }] });
      const pl = (await tdb.query(`SELECT count(*)::int AS n FROM property.gl_entry e JOIN property.gl_journal g ON g.id=e.journal_id WHERE g.narration='An ordinary general journal'`)).rows[0];
      ok('A journal within one fund is unchanged: two lines, nothing added', plain.status < 300 && pl.n === 2, `${pl.n} lines`);
    }
    {
      const t = await one(`INSERT INTO property.payment_transaction (council_receipt, amount, module_code, method) VALUES ('T-PT-1', 25, 'animals', 'card') RETURNING payment_type`);
      ok('Every payment is given its payment type (here, from its module)', t?.payment_type === 'ANIMALS', JSON.stringify(t));
      const fee = await one(`SELECT f.id, f.fee_code FROM property.fee f LIMIT 1`);
      if (fee) {
        const fc = await one(`INSERT INTO property.fee_charge (fee_id, amount) VALUES ($1, 10) RETURNING id`, [fee.id]).catch(() => null);
        if (fc) {
          const t2 = await one(`INSERT INTO property.payment_transaction (council_receipt, amount, fee_charge_id, method) VALUES ('T-PT-2', 10, $1, 'card') RETURNING payment_type`, [fc.id]);
          ok('…and a fee payment is typed by the fee\'s code', t2?.payment_type === String(fee.fee_code).toUpperCase(), JSON.stringify(t2));
        }
      }
      const bt = await G('/api/payments/transactions/by-type');
      ok('Takings are summarised by payment type for the bank reconciliation', bt.status === 200 && (bt.body?.rows || []).some((r) => r.paymentType === 'ANIMALS'), msgOf(bt));
      const lt = await G('/api/payments/transactions?paymentType=animals');
      ok('…and the register can be filtered by it', lt.status === 200 && (lt.body || []).length >= 1 && lt.body.every((r) => r.paymentType === 'ANIMALS'));
    }
    {
      const cat = (await G('/api/payments/gateways/catalogue')).body || [];
      const ew = cat.find((d) => d.code === 'EWAY');
      ok('eWAY (Bendigo Bank) is offered, with the card on eWAY\'s own page', ew?.capture === 'hosted-page' && /SAQ A/.test(ew.pciScope || '') && /Bendigo/.test(ew.bank || ''));
      ok('…in the narrowest scope group, before NAB Transact', cat.findIndex((d) => d.code === 'EWAY') < cat.findIndex((d) => d.code === 'NABTRANSACT'));
      let r = await P('/api/payments/gateways', { code: 'EWAY', name: 'eWAY payment page', mode: 'live', isActive: true, isDefault: false, username: 'ewaykey', secret: 'ewaypass', apiUrl: BANK, publicBaseUrl: PUBLIC });
      ok('eWAY is set up, live, with the council\'s API key', r.status < 300, msgOf(r));
      r = await P('/api/payments/requests', { gateway: 'EWAY', amount: 12.5, purpose: 'rates', moduleCode: 'rates', reference: 'A100001', paymentType: 'RATES' });
      const plan = r.body?.plan;
      ok('A payment opens eWAY\'s own page', r.status < 300 && String(plan?.pageUrl || '').startsWith(`${BANK}/sharedpage/AC`), msgOf(r));
      const sent = eway.seen.find((x) => x.path === '/AccessCodesShared')?.body;
      ok('eWAY was asked for this payment: cents, our reference, where to come back, with the API key', sent?.Payment?.TotalAmount === 1250 && sent.Payment.InvoiceReference === r.body.reference
        && sent.RedirectUrl === `${PUBLIC}/api/payments/eway-result/DEMO/${r.body.reference}` && eway.seen[0].auth === EWAY_AUTH, JSON.stringify(sent));
      ok('…and the payment type goes to the bank with it', /^RATES A100001/.test(sent?.Payment?.InvoiceDescription || ''), sent?.Payment?.InvoiceDescription);
      const code = String(plan.pageUrl).split('/').pop();
      let page = await fetch(`${BASE}/api/payments/eway-result/DEMO/${r.body.reference}?AccessCode=${code}`);
      let html = await page.text();
      ok('Coming back from eWAY, the result is asked of eWAY itself and the payment is approved', page.status === 200 && /approved/i.test(html) && eway.seen.some((x) => x.method === 'GET' && x.path === `/AccessCode/${code}`), html.slice(0, 160));
      const gr = await one(`SELECT status, payment_type FROM property.gateway_request WHERE reference=$1`, [r.body.reference]);
      ok('…recorded against the request, which carries its payment type', /approved|completed|authorised/.test(gr?.status || '') && gr?.payment_type === 'RATES', JSON.stringify(gr));
      const r2 = await P('/api/payments/requests', { gateway: 'EWAY', amount: 30, purpose: 'rates', moduleCode: 'rates' });
      eway.tamper = true;
      page = await fetch(`${BASE}/api/payments/eway-result/DEMO/${r2.body.reference}?AccessCode=${String(r2.body.plan.pageUrl).split('/').pop()}`);
      html = await page.text(); eway.tamper = false;
      const gr2 = await one(`SELECT status FROM property.gateway_request WHERE reference=$1`, [r2.body.reference]);
      ok('A result for a different amount is refused, and nothing is approved', !/Payment approved/.test(html) && !/approved/.test(gr2?.status || ''), `${gr2?.status}`);
      page = await fetch(`${BASE}/api/payments/eway-result/DEMO/${r2.body.reference}?cancelled=1`);
      ok('Cancelling on eWAY\'s page charges nothing', /cancelled/i.test(await page.text()));
      page = await fetch(`${BASE}/api/payments/eway-result/NOPE/LG123?AccessCode=x`);
      ok('A made-up return link is refused', page.status === 400);
    }

    /* ===================================================================== */
    section('4. Assets: road detail, unit rates, revaluing a class from a sheet');
    {
      const asset = await one(`SELECT a.id, a.asset_number, a.class_id, round((a.acquisition_cost - a.accumulated_depreciation)::numeric,2) AS carrying FROM property.asset a WHERE a.status='active' AND a.class_id IS NOT NULL ORDER BY a.asset_number LIMIT 1`);
      let r = await api('PUT', `/api/assets/${asset.id}/linear`, { roadHierarchy: 'Local Access', surfaceType: 'Sealed', lengthM: 100, widthM: 6, unitRate: 50, unitRateBasis: 'm2', startLat: -35.22, startLng: 146.71, startDescription: 'Green St' }, staff);
      ok('A road is given its length, width, surface, start and a rate per square metre', r.status < 300 && Number(r.body?.areaM2) === 600, msgOf(r));
      ok('…and its replacement cost is the area times the rate', Number(r.body?.replacementCost) === 30000, String(r.body?.replacementCost));
      r = await api('PUT', `/api/assets/${asset.id}/linear`, { startLat: 120 }, staff);
      ok('A latitude off the earth is refused', r.status === 400);
      r = await api('PUT', `/api/assets/${asset.id}/linear`, { unitRate: 50 }, staff);
      ok('A unit rate needs to say what it is per', r.status === 400);
      const sheet = await fetch(`${BASE}/api/assets/classes/${asset.class_id}/revaluation-sheet`, { headers: { ...H, Authorization: 'Bearer ' + staff } });
      const csv = await sheet.text();
      ok('The class\'s revaluation sheet downloads as a spreadsheet with the asset in it', sheet.status === 200 && /^Asset Number,/.test(csv) && csv.includes(asset.asset_number), csv.slice(0, 120));
      const lines = csv.trim().split(/\r?\n/);
      const head = lines[0].split(',');
      const iNum = head.indexOf('Asset Number'), iNew = head.indexOf('New Fair Value');
      const row = lines.find((l) => l.split(',')[iNum] === asset.asset_number || l.includes(asset.asset_number)).split(',');
      const newFair = Math.round(Number(asset.carrying) * 1.1 * 100) / 100 || 1000;
      row[iNew] = String(newFair);
      const filled = [lines[0], row.join(',')].join('\r\n');
      const pv = await P('/api/assets/revaluation-import', { csv: filled, preview: true, date: '2026-11-13' });
      ok('Loading it back previews the change first and changes nothing', pv.status < 300 && pv.body?.preview === true && pv.body?.revalued === 1, msgOf(pv));
      const still = await one(`SELECT fair_value FROM property.asset WHERE id=$1`, [asset.id]);
      ok('…the asset is untouched by the preview', Number(still?.fair_value || 0) !== newFair);
      const go = await P('/api/assets/revaluation-import', { csv: filled, preview: false, date: '2026-11-13' });
      const after = await one(`SELECT fair_value FROM property.asset WHERE id=$1`, [asset.id]);
      ok('Then it revalues the asset, through the ordinary revaluation', go.status < 300 && go.body?.revalued === 1 && Number(after?.fair_value) === newFair, msgOf(go));
      const rv = await one(`SELECT batch, gl_journal_id FROM property.asset_revaluation WHERE asset_id=$1 ORDER BY created_at DESC LIMIT 1`, [asset.id]);
      ok('…recorded against the batch it came from', !!rv?.batch && rv.batch === go.body.batch, JSON.stringify(rv));
      const junk = await P('/api/assets/revaluation-import', { csv: 'nothing,here\n1,2', preview: true });
      ok('A sheet that is not a revaluation sheet is refused', junk.status === 400);
    }

    /* ===================================================================== */
    section('5. Ask iConcierge: walkthroughs and the new functions');
    {
      const screens = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
      const plan = (message) => P('/api/assistant/staff/plan', { message, screens });
      let r = await plan('walk me through an order to payment');
      const st = (r.body?.stages || []).map((s) => s.screenLabel);
      ok('"Walk me through an order to payment" gives the stages in order, each with its screen', st.join(' > ') === 'Requisitions > Approvals Inbox > Purchase Orders > Bills > Match Invoices > Payment Run', st.join(' > '));
      r = await plan('walk me through a timesheet to a pay run');
      ok('…and a timesheet to a pay run', (r.body?.stages || []).map((s) => s.screenLabel).join(' > ') === 'Time & Attendance > Approvals > Payroll > Single Touch Payroll');
      const where = (b) => { const s = screens.find((x) => x.key === b?.screenKey); return s ? `${s.section} > ${s.label}` : null; };
      for (const [m, want] of [['turn interest off on an assessment', 'Rates > Assessments'], ['split an assessment', 'Rates > Assessments'], ['link assessments for a farmer', 'Rates > Assessments'],
        ['conservation agreement', 'Rates > Assessments'], ['set up the interfund accounts', 'Financials > Funds'], ['Bendigo Bank eWAY', 'Administration > Payment Gateways'],
        ['revalue a class from a spreadsheet', 'Assets > Asset Classes'], ['road asset unit rates', 'Assets > Asset Register']]) {
        r = await plan(m);
        ok(`"${m}" goes to ${want}`, where(r.body) === want, String(where(r.body)));
      }
    }

    /* ===================================================================== */
    section('6. Static: the menu, the top three bars, drag and drop');
    {
      const z = read(path.join(WEB, 'styles', 'screens', 'z-inline.css'));
      const comp = read(path.join(WEB, 'styles', 'components.css'));
      /* Build 59 (Changes v19) widened the menu again, to 350px. */
      ok('The left menu is 350px wide', /\.lg-app__nav-i29 \{ width: 350px;/.test(z));
      ok('…and what sits beside it moved with it', /left: 350px;/.test(comp) && /left: 350px;/.test(read(path.join(WEB, 'styles', 'screens', 'batch1.css'))));
      ok('Main headings are UPPERCASE and bold; sub headings Title Case, bold, indented; items normal weight, indented further', /#lg-sidebar \.lg-app__button-i38 \{ text-transform: uppercase; font-weight: 700;/.test(comp)
        && /#lg-sidebar \.lg-nav-group \{ text-transform: none;/.test(comp) && /\.lg-nav-item--nested \{ padding-left: 62px; \}/.test(comp));
      const app = read(path.join(WEB, 'App.tsx'));
      ok('Sub headings carry an indicator icon and every item an icon, both changeable on Menu Layout', /groupIcon\(label, g\.sub\)/.test(app) && /<MenuIcon name=\{menuPrefs\.layout\.items\?\.\[it\.key\]\?\.icon\}/.test(app)
        && /MenuIconPicker/.test(read(path.join(WEB, 'MenuLayoutScreen.tsx'))));
      ok('Certificates is a first level heading of its own', /inMenu\('certificates'\) && \{ label: menu\('certificates'\), el: section\(/.test(app));
      ok('The copyright is centred, with Powered by iConciergeCRM', /\.lg-nav-copyright \{[^}]*text-align: center;/.test(comp) && /lg-nav-powered/.test(app));
      ok('The environment chip is centred', /#lg-sidebar \.lg-env-chip__wrap \{ align-items: center; \}/.test(comp));
      ok('Production is said at the foot of the menu beside the build; any other state stays at the top', /envChip\.state === 'production' \|\| envChip\.state === 'checking'\) && <EnvironmentChip className="lg-nav-env"/.test(app)
        && /envChip\.state !== 'production' && envChip\.state !== 'checking' && <ChipView/.test(app));
      ok('The tabs, the screen header and the bar under it stay at the top, the header only where the page itself scrolls', /\.lg-open-tabs--pinned \{ position: sticky;/.test(comp)
        && /lg-titlebar--under-tabs/.test(read(path.join(WEB, 'ScreenChrome.tsx'))) && /function scrollsInOwnBox/.test(read(path.join(WEB, 'ScreenChrome.tsx'))) && /lg-sticky-under-title/.test(read(path.join(WEB, 'HomeDashboards.tsx'))));
      ok('A document can be dragged onto any record that holds documents', /onDrop: \(e: any\)/.test(read(path.join(WEB, 'Attachments.tsx'))) && /or drag files here/.test(read(path.join(WEB, 'Attachments.tsx'))));
      ok('Rating zones are offered as subcategories', /'Subcategories \/ Zones'/.test(read(path.join(WEB, 'RateSetup.tsx'))));
      const mig = read(path.join(ROOT, 'db', 'migrations', '0468_lockhart_demo_and_changes_v3.sql'));
      ok('Migration 0468 adds holds, part exempt land, linked assessments, funds, payment types and road detail', ['rate_interest_hold', 'part_exempt_percent', 'rate_assessment_group', 'gl_interfund', 'payment_type', 'unit_rate'].every((k) => mig.includes(k)));
    }
  } catch (e) {
    ok('The suite ran to the end', false, e.stack || String(e));
  }
  await cleanup(admin);
  console.log(`\n  13 NOVEMBER RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail) { console.log('Failed:\n  ' + fails.join('\n  ')); process.exit(1); }
})();
