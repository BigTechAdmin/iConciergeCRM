#!/usr/bin/env node
/* =============================================================================
 * Build 44: customer experience surveys and sub-brands (SRV-01, SRV-02,
 * SRV-04, SRV-06 and MKT-06).
 *
 * A throwaway database, the API started on it (with its job worker, so a live
 * mail-out is really sent), an SMTP stand-in that keeps every message, and an
 * AI provider stand-in for sentiment. Every /api/surveys, /api/sub-brands,
 * /api/public/surveys and /api/portal/surveys route is called here.
 *
 *  1. The source.
 *  2. Sub-brands: a gallery, its own list, a gallery administrator who sees
 *     only the gallery, and a gallery-branded newsletter actually sent.
 *  3. The builder: pages, ten question types, logic, piping, translations,
 *     and the rules that keep a survey answerable.
 *  4. Answering: the public link, skip logic, required answers, files and
 *     locations, a one-page layout.
 *  5. Distribution: QR codes, email and SMS invitations, the portal, triggers
 *     with a frequency cap, reminders.
 *  6. Reporting: rates, NPS, filters, sentiment by both engines, exports.
 *  7. Privacy: anonymous means anonymous; residents see only their own.
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const net = require('net');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_DB = 'lgerp_mlr44';
const PORT = 5561, AI_PORT = 5562;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr44-keyring-${process.pid}.json`);
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓  ${n}`); } else { fail++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };
const section = (t) => console.log('\n' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body, tok, extra = {}) {
  const headers = { ...H, ...extra }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t, type: r.headers.get('content-type') || '' };
}
const msg = (r) => String(r?.body?.message || r?.text || '').slice(0, 300);
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n').toString('base64');

/* ---- 1. THE SOURCE ------------------------------------------------------- */
section('1. The source');
const mig = read('db/migrations/0506_surveys_brands_44.sql');
const svc = read('apps/api/src/surveys/surveys.service.ts');
const run = read('apps/api/src/surveys/survey-runtime.service.ts');
const rep = read('apps/api/src/surveys/survey-report.service.ts');
const page = read('apps/api/src/surveys/survey-page.ts');
const brandSvc = read('apps/api/src/subbrands/sub-brands.service.ts');
const comm = read('apps/api/src/community/community.service.ts');
const web = read('apps/web/src/Surveys44.tsx');
const mob = read('apps/mobile/src/screens/SurveysScreen.tsx');
const docs = ['MODULE-COVERAGE.md', 'WHATS-NEW.md', 'SYSTEM-STATUS.md', 'docs/manuals/surveys.md'].map((f) => { try { return read(f); } catch { return ''; } });
ok('The migration only adds: no DROP TABLE, DROP COLUMN, TRUNCATE or DELETE FROM', !/DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE|DELETE\s+FROM/i.test(mig));
ok('…and the triggers arrive off', /triggers_enabled\s+boolean NOT NULL DEFAULT false/.test(mig));
ok('The builder is separate from the post-service survey and the consultation survey, and says so', /NOT the five question survey/.test(svc) && /consultation survey/.test(svc));
ok('Ten question types', /'rating','nps','single','multi','matrix','ranking','text','date','file','location'/.test(mig));
ok('An answered question is retired, never deleted, and its type cannot change', /QUESTIONS THAT HAVE BEEN ANSWERED ARE KEPT/.test(svc) && /its type cannot change/.test(svc));
ok('Anonymous responses never store a customer, and the invitation link is cut at completion', /ANONYMOUS MEANS ANONYMOUS/.test(run) && /invitation_id=CASE WHEN \$2 THEN NULL/.test(run));
ok('Sentiment names its engine and logs AI calls to the AI register', /'survey_sentiment'/.test(rep) && /engine/.test(rep) && /lexiconSentiment/.test(rep));
ok('The AI register lists survey sentiment', /survey_sentiment/.test(read('apps/api/src/ai/ai-governance.service.ts')));
ok('The public page is built for WCAG 2.2 AA: fieldsets, labels, error summary, 44 pixel targets, focus on each page', /<fieldset/.test(page) && /class="summary" role="alert"/.test(page) && /min-width: 44px/.test(page) && /focusPage/.test(page));
ok('Every message goes through the outbound gate', /outboundGateFor\(council, 'sms'/.test(svc) && /this\.email\.send\(/.test(svc));
ok('A scoped brand administrator is limited in the community module too', /assertAudience/.test(comm) && /scopeOf/.test(comm) && /SCOPED ADMINISTRATORS/.test(brandSvc));
ok('The staff screens use the shared grid, drawer and tabs', /DataGrid/.test(web) && /<Drawer/.test(web) && /ScreenTabs/.test(web));
ok('The resident app answers surveys with every question type', ['rating', 'nps', 'single', 'multi', 'matrix', 'ranking', 'text', 'date', 'file', 'location'].every((t) => mob.includes(`'${t}'`)));
ok('MODULE-COVERAGE, WHATS-NEW, SYSTEM-STATUS and the manual describe build 44', docs.every((d) => /surveys?/i.test(d)) && /crm-2026-11-44/.test(docs[0]) && /crm-2026-11-44/.test(docs[2]));
ok('No long dashes in the new screens, manual or migration', ![web, mob, mig, docs[3]].some((t) => /[–—]/.test(t)));

/* ---- Stand-ins ----------------------------------------------------------- */
function startSmtpSink() {
  const messages = [];
  const server = net.createServer((sock) => {
    let inData = false; let buf = '';
    sock.write('220 localhost ESMTP sink\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let progress = true;
      while (progress) {
        progress = false;
        if (inData) {
          const idx = buf.indexOf('\r\n.\r\n');
          if (idx !== -1) { messages.push(buf.slice(0, idx)); buf = buf.slice(idx + 5); inData = false; sock.write('250 OK queued\r\n'); progress = true; }
        } else {
          const nl = buf.indexOf('\r\n');
          if (nl !== -1) {
            const line = buf.slice(0, nl); buf = buf.slice(nl + 2);
            const cmd = line.slice(0, 4).toUpperCase();
            if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250 localhost\r\n');
            else if (cmd === 'DATA') { sock.write('354 End data with <CR><LF>.<CR><LF>\r\n'); inData = true; }
            else if (cmd === 'QUIT') { sock.write('221 Bye\r\n'); sock.end(); }
            else sock.write('250 OK\r\n');
            progress = true;
          }
        }
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, messages, server })));
}
const aiSeen = [];
const aiSrv = http.createServer((rq, res) => {
  const chunks = []; rq.on('data', (c) => chunks.push(c));
  rq.on('end', () => {
    let body = null; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
    aiSeen.push(body);
    const text = String(body?.messages?.[0]?.content || '');
    const n = text.split('\n').filter((l) => /^\d+\./.test(l)).length;
    const items = Array.from({ length: n }, (_, i) => ({ n: i + 1, label: 'negative', score: -0.7, themes: ['Waiting times'] }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ items }) }] }));
  });
});

let apiProc = null, tdb = null, sink = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { aiSrv.close(); } catch {}
  try { sink?.server.close(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema or sample data failed:', e.message); await cleanup(admin); process.exit(2); }
  sink = await startSmtpSink();
  await new Promise((r) => aiSrv.listen(AI_PORT, '127.0.0.1', r));
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', ALLOW_PRIVATE_URL_FETCH: 'true', LGERP_TEST_ALLOW_HOSTS: '127.0.0.1', LGERP_SECRET_KEY_FILE: KEYRING, PUBLIC_API_URL: BASE }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
  const waitFor = async (fn, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(300); } return false; };

  try {
    const login = async (u) => (await api('POST', '/api/auth/login', { username: u, password: 'lgerp' })).body?.token;
    // mai looks after the gallery: Community Engagement with surveys and sending, but not setting brands up.
    await tdb.query(`UPDATE platform.app_role SET permissions = permissions || '{community.view,community.edit,community.send,community.surveys}'::text[] WHERE id=(SELECT role_id FROM platform.app_user WHERE username='mai')`);
    const gloria = await login('gloria'), mai = await login('mai');
    ok('Staff sign in', [gloria, mai].every(Boolean));
    const MAI = await val(`SELECT id FROM platform.app_user WHERE username='mai'`);
    const GLORIA = await val(`SELECT id FROM platform.app_user WHERE username='gloria'`);
    await api('PATCH', '/api/email/settings', { enabled: true, provider: 'smtp', host: '127.0.0.1', port: sink.port, secure: false, fromEmail: 'council@demo.example', fromName: 'DEMO Council' }, gloria);
    const custs = (await tdb.query(`SELECT id FROM property.customer WHERE is_active AND erased_at IS NULL ORDER BY created_at LIMIT 3`)).rows.map((r) => r.id);
    const emails = ['sv.a@example.test', 'sv.b@example.test', 'sv.c@example.test'];
    for (let i = 0; i < 3; i++) {
      await tdb.query(`UPDATE property.customer SET email=$2, mobile='0491570111' WHERE id=$1`, [custs[i], emails[i]]);
      await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,$2, crypt('SvPass1!x', gen_salt('bf',10)), true, now()) ON CONFLICT DO NOTHING`, [custs[i], emails[i]]);
    }
    const ptok = async (e) => (await api('POST', '/api/portal/login', { email: e, password: 'SvPass1!x' })).body?.token;
    const [rA, rB] = [await ptok(emails[0]), await ptok(emails[1])];
    ok('Two residents sign in to the app', [rA, rB].every(Boolean));

    /* ---- 2. SUB-BRANDS ------------------------------------------------- */
    section('2. Sub-brands');
    let r = await api('GET', '/api/sub-brands', null, gloria);
    ok('No brand to begin with, and the council officer is not scoped', r.status === 200 && r.body.scoped === false && r.body.brands.length === 0, msg(r));
    r = await api('POST', '/api/sub-brands', { name: 'The Gallery', code: 'GALLERY', senderAddress: 'not an address' }, gloria);
    ok('A sender address has to be an email address', r.status === 400, msg(r));
    r = await api('POST', '/api/sub-brands', { name: 'The Gallery', code: 'GALLERY', primaryColour: '#1F4D78', accentColour: '#F06842', senderName: 'The Gallery', senderAddress: 'gallery@demo.example', replyTo: 'bookings@gallery.example',
      emailHeader: '<p>Gallery news<script>alert(1)</script></p><img src="https://tracker.example/x.png">', emailFooter: '<p onclick="x()">The Gallery, 1 Main Street</p>', templates: [{ name: 'Monthly', subject: 'This month at the Gallery', body: 'Hello' }] }, gloria);
    ok('The council sets up the gallery as a sub-brand', r.status < 300 && !!r.body.id, msg(r));
    const GALLERY = r.body.id;
    const brandRow = (await tdb.query(`SELECT email_header, email_footer, templates FROM property.sub_brand WHERE id=$1`, [GALLERY])).rows[0];
    ok('Scripts, event handlers and remote pictures are taken out of its header and footer', !/script|onclick|<img/i.test(brandRow.email_header + brandRow.email_footer) && /Gallery news/.test(brandRow.email_header), JSON.stringify(brandRow));
    ok('…and its templates are kept', brandRow.templates.length === 1 && brandRow.templates[0].subject === 'This month at the Gallery');
    r = await api('POST', `/api/sub-brands/${GALLERY}/logo`, { contentType: 'image/svg+xml', dataBase64: Buffer.from('<svg onload="x()"></svg>').toString('base64') }, gloria);
    ok('An SVG logo with a script in it is refused', r.status === 400, msg(r));
    r = await api('POST', `/api/sub-brands/${GALLERY}/logo`, { contentType: 'image/png', dataBase64: PNG }, gloria);
    ok('The gallery logo is uploaded', r.status < 300 && r.body.hasLogo === true, msg(r));
    const logoRes = await fetch(`${BASE}/api/sub-brands/${GALLERY}/logo`, { headers: { ...H, Authorization: `Bearer ${gloria}` } });
    ok('…and read back as the picture', logoRes.status === 200 && /image\/png/.test(logoRes.headers.get('content-type') || ''));
    r = await api('POST', '/api/sub-brands', { name: 'Not allowed' }, mai);
    ok('An officer without the brands permission cannot add a brand', r.status === 403);
    r = await api('POST', `/api/sub-brands/${GALLERY}/admins`, { userIds: [GLORIA] }, gloria);
    ok('An officer cannot limit themselves to one brand', r.status === 400 && /yourself/.test(msg(r)), msg(r));
    r = await api('GET', '/api/sub-brands/staff', null, gloria);
    ok('The staff list is offered for choosing managers', r.status === 200 && r.body.some((u) => u.id === MAI));
    r = await api('POST', `/api/sub-brands/${GALLERY}/admins`, { userIds: [MAI] }, gloria);
    ok('mai is made the gallery\'s only manager', r.status < 300 && r.body.admins === 1, msg(r));

    // A corporate list and a gallery list, each with a contact who agreed to email.
    r = await api('POST', '/api/community/segments', { name: 'Ratepayers newsletter', grouping: 'Council' }, gloria);
    const CORP = r.body.id;
    r = await api('POST', '/api/community/segments', { name: 'Gallery friends', grouping: 'Gallery', subBrandId: GALLERY }, gloria);
    const GSEG = r.body.id;
    const ct = async (first, email, seg) => {
      const id = (await tdb.query(`INSERT INTO property.community_contact (first_name, surname, email, consent_email, preferred_channel) VALUES ($1,'Test',$2,true,'email') RETURNING id`, [first, email])).rows[0].id;
      await tdb.query(`INSERT INTO property.community_contact_segment (contact_id, segment_id) VALUES ($1,$2)`, [id, seg]); return id;
    };
    await ct('Corporate', 'corporate.reader@example.test', CORP);
    await ct('Gallery', 'gallery.friend@example.test', GSEG);
    r = await api('GET', '/api/community/segments', null, mai);
    ok('The gallery administrator sees the gallery\'s list and not the council\'s corporate list', r.status === 200 && r.body.some((s) => s.id === GSEG) && !r.body.some((s) => s.id === CORP), JSON.stringify((r.body || []).map((s) => s.name)));
    r = await api('GET', '/api/community/segments', null, gloria);
    ok('…while an officer who manages every brand sees both, with the brand named', r.body.some((s) => s.id === CORP) && r.body.some((s) => s.id === GSEG && s.brand === 'The Gallery'));
    r = await api('GET', '/api/sub-brands', null, mai);
    ok('The gallery administrator is told they are scoped, and sees only the gallery', r.body.scoped === true && r.body.brands.length === 1 && r.body.brands[0].id === GALLERY);
    r = await api('POST', '/api/community/campaigns', { name: 'Corporate news', channel: 'email', subject: 'Council news', body: 'Hello', audience: { segmentIds: [CORP] } }, gloria);
    const CORP_CAMP = r.body.id;
    r = await api('GET', '/api/community/campaigns', null, mai);
    ok('…and does not see the council\'s mail-outs', r.status === 200 && !r.body.some((c) => c.id === CORP_CAMP));
    r = await api('GET', `/api/community/campaigns/${CORP_CAMP}`, null, mai);
    ok('…not even by its address', r.status === 404);
    r = await api('POST', '/api/community/campaigns', { name: 'Sneaky', channel: 'email', subject: 'x', body: 'x', audience: { segmentIds: [CORP] } }, mai);
    ok('A gallery mail-out cannot be aimed at the corporate list', r.status === 404, msg(r));
    r = await api('POST', '/api/community/audience/preview', { audience: {}, channel: 'email' }, mai);
    ok('…nor at the whole register', r.status === 400 && /your brand/.test(msg(r)), msg(r));
    r = await api('POST', '/api/community/campaigns', { name: 'November newsletter', kind: 'newsletter', channel: 'email', subject: 'This month at the Gallery', body: 'Our new exhibition opens on Friday.\n\nCome along.', audience: { segmentIds: [GSEG] } }, mai);
    ok('The gallery administrator writes a newsletter to the gallery list', r.status < 300, msg(r));
    const NEWS = r.body.id;
    ok('…and it goes into the gallery brand without being asked', (await val(`SELECT sub_brand_id FROM property.community_campaign WHERE id=$1`, [NEWS])) === GALLERY && (await val(`SELECT kind FROM property.community_campaign WHERE id=$1`, [NEWS])) === 'newsletter');
    r = await api('POST', '/api/community/audience/preview', { audience: { segmentIds: [GSEG] }, channel: 'email' }, mai);
    ok('The audience is the gallery friend', r.status < 300 && r.body.eligibleCount === 1, msg(r));
    await api('POST', '/api/community/settings', { gatewayMode: 'live', emailFromAddress: 'community@demo-council.nsw.gov.au', emailFromName: 'DEMO Community' }, gloria);
    const before = sink.messages.length;
    r = await api('POST', `/api/community/campaigns/${NEWS}/send`, {}, mai);
    ok('Live, the newsletter is queued, one email per recipient', r.status < 300 && r.body.live === true && r.body.queued === 1, msg(r));
    /* Build 49: wait for the newsletter itself, not for any email. */
    const arrived = await waitFor(async () => sink.messages.slice(before).some((m) => /gallery\.friend@example\.test/.test(m)));
    const mail = sink.messages.slice(before).join('\n');
    ok('The email arrives', arrived);
    ok('…from the gallery\'s own sender, with replies to the gallery', /From: "?The Gallery"? <gallery@demo\.example>/i.test(mail) && /Reply-To: bookings@gallery\.example/i.test(mail), mail.slice(0, 400));
    ok('…to the gallery friend only, in the gallery\'s livery with its logo', /gallery\.friend@example\.test/.test(mail) && !/corporate\.reader/.test(mail) && /cid:subbrand-logo/.test(mail.replace(/=\r?\n/g, '')) && /Gallery news/.test(mail.replace(/=\r?\n/g, '')));
    ok('The recipient row says sent and the newsletter counts it delivered', await waitFor(async () => (await val(`SELECT delivered_count FROM property.community_campaign WHERE id=$1`, [NEWS])) === 1) && (await val(`SELECT status FROM property.community_campaign_recipient WHERE campaign_id=$1`, [NEWS])) === 'sent');
    r = await api('POST', '/api/community/campaigns', { name: 'Council update', channel: 'email', subject: 'Council update', body: 'Hello', audience: { segmentIds: [CORP] } }, gloria);
    const CAMP2 = r.body.id; const b2 = sink.messages.length;
    await api('POST', `/api/community/campaigns/${CAMP2}/send`, {}, gloria);
    await waitFor(async () => sink.messages.slice(b2).some((m) => /Council update/.test(m)));
    ok('A council mail-out with no brand goes from the Community Engagement sender', /From: "?DEMO Community"? <community@demo-council\.nsw\.gov\.au>/i.test(sink.messages.slice(b2).join('\n')));
    await api('POST', '/api/community/settings', { gatewayMode: 'simulator' }, gloria);

    /* ---- 3. THE BUILDER ------------------------------------------------- */
    section('3. The builder');
    r = await api('GET', '/api/surveys/library', null, gloria);
    ok('A starting question library is there', r.status === 200 && r.body.length >= 6 && r.body.some((q) => q.qtype === 'nps'), msg(r));
    r = await api('POST', '/api/surveys/library', { category: 'Facilities', qtype: 'single', prompt: 'Which centre did you visit?', options: ['North', 'South'] }, gloria);
    ok('A question is added to the library', r.status < 300, msg(r));
    r = await api('POST', '/api/surveys/library', { qtype: 'single', prompt: 'Only one answer', options: ['One'] }, gloria);
    ok('…a choice question needs two answers', r.status === 400);
    r = await api('POST', '/api/surveys', { title: 'Customer experience 2026', intro: 'Tell us how we did.', languages: ['zh'], layout: 'paged', responseMode: 'anonymous', inPortal: true, inApp: true }, gloria);
    ok('A survey is created as a draft with one page', r.status < 300 && /^SVY-/.test(r.body.reference), msg(r));
    const S1 = r.body.id;
    let s1 = (await api('GET', `/api/surveys/${S1}`, null, gloria)).body;
    ok('…with its public link and the ten question types', s1.pages.length === 1 && s1.qtypes.length === 10 && /\/api\/public\/surveys\/DEMO\/[0-9a-f-]+\/page$/.test(s1.publicLink));
    const P1 = s1.pages[0].id;
    const structure = (over = {}) => ({ pages: [
      { id: P1, title: 'Your visit', skipRules: [{ when: { all: [{ q: 'NPS', op: 'gte', value: '9' }] }, goto: 'p3' }], translations: { zh: { title: '您的访问' } }, questions: [
        { code: 'NPS', qtype: 'nps', prompt: 'How likely are you to recommend us?', required: true, lowLabel: 'Not likely', highLabel: 'Very likely', translations: { zh: { prompt: '您推荐我们的可能性有多大？' } } },
        { code: 'SAT', qtype: 'rating', prompt: 'How satisfied were you?', scaleMax: 5 },
        { code: 'AGE', section: 'About you', qtype: 'single', prompt: 'Your age group', options: ['Under 35', '35 to 64', '65 and over'], translations: { zh: { options: ['35岁以下', '35至64岁', '65岁及以上'] } } },
      ] },
      { key: 'p2', title: 'What went wrong', questions: [
        { code: 'WHY', qtype: 'text', prompt: 'Why did you give a score of {{NPS}}?', showIf: { all: [{ q: 'NPS', op: 'lte', value: '6' }] } },
        { code: 'GRID', qtype: 'matrix', prompt: 'Rate each part', options: ['Poor', 'Good'], matrixRows: ['Staff', 'Speed'] },
        { code: 'RANK', qtype: 'ranking', prompt: 'Put these in order', options: ['Speed', 'Courtesy', 'Outcome'] },
      ] },
      { key: 'p3', title: 'Last few', questions: [
        { code: 'USED', qtype: 'multi', prompt: 'Which did you use?', options: ['Phone', 'Online', 'Counter'] },
        { code: 'WHEN', qtype: 'date', prompt: 'When did you contact us?' },
        { code: 'PIC', qtype: 'file', prompt: 'A photo, if it helps' },
        { code: 'WHERE', qtype: 'location', prompt: 'Where was it?' },
      ] },
    ], ...over });
    let bad = structure(); bad.pages[0].questions[0].showIf = { all: [{ q: 'WHY', op: 'answered' }] };
    r = await api('POST', `/api/surveys/${S1}/structure`, bad, gloria);
    ok('A question cannot depend on one asked after it', r.status === 400 && /earlier/.test(msg(r)), msg(r));
    bad = structure(); bad.pages[1].skipRules = [{ when: { all: [{ q: 'NPS', op: 'answered' }] }, goto: P1 }];
    r = await api('POST', `/api/surveys/${S1}/structure`, bad, gloria);
    ok('A skip rule cannot send the respondent back', r.status === 400 && /forward/.test(msg(r)), msg(r));
    bad = structure(); bad.pages[2].questions[0].code = 'NPS';
    r = await api('POST', `/api/surveys/${S1}/structure`, bad, gloria);
    ok('Two questions cannot share a code', r.status === 400 && /code NPS/.test(msg(r)), msg(r));
    r = await api('POST', `/api/surveys/${S1}/structure`, structure(), gloria);
    ok('The survey is built: three pages, ten questions of ten types', r.status < 300 && r.body.questions === 10, msg(r));
    s1 = (await api('GET', `/api/surveys/${S1}`, null, gloria)).body;
    const P3 = s1.pages[2].id;
    ok('The skip rule points at the page it named', s1.pages[0].skipRules[0].goto === P3);
    r = await api('POST', `/api/surveys/${S1}/status`, { action: 'open' }, gloria);
    ok('The survey opens', r.status < 300 && r.body.status === 'open', msg(r));

    /* ---- 4. ANSWERING ----------------------------------------------------- */
    section('4. Answering');
    const T1 = s1.publicToken;
    const pageRes = await fetch(`${BASE}/api/public/surveys/DEMO/${T1}/page`);
    const html = await pageRes.text();
    ok('The public link opens a page in English, with its script from the same origin', pageRes.status === 200 && /<html lang="en">/.test(html) && /src="\/api\/public\/surveys\/survey\.js"/.test(html));
    r = await api('GET', '/api/public/surveys/survey.js');
    ok('…and the script', r.status === 200 && /function render/.test(r.text), `${r.status} ${r.type} ${String(r.text).slice(0, 120)}`);
    r = await api('GET', `/api/public/surveys/DEMO/${T1}`);
    ok('The questions are served with no sign in', r.status === 200 && r.body.pages.length === 3 && r.body.survey.title === 'Customer experience 2026', msg(r));
    r = await api('GET', `/api/public/surveys/DEMO/${T1}?lang=zh`);
    ok('In Chinese, translated wording is used and the answers keep their English values', r.body.survey.language === 'zh' && r.body.pages[0].questions[0].prompt === '您推荐我们的可能性有多大？' && r.body.pages[0].questions[2].options[0].label === '35岁以下' && r.body.pages[0].questions[2].options[0].value === 'Under 35');
    r = await api('POST', `/api/public/surveys/DEMO/${T1}/start`, { lang: 'en', channel: 'qr' });
    ok('A response starts', r.status < 300 && !!r.body.resumeToken && r.body.currentPage === P1, msg(r));
    const R1 = r.body.resumeToken;
    r = await api('POST', `/api/public/surveys/DEMO/r/${R1}/page`, { pageId: P1, answers: { SAT: 9 } });
    ok('A required question left out, and a rating off the scale, are both explained', r.status < 300 && r.body.ok === false && /needs an answer/.test(r.body.errors.NPS) && /1 to 5/.test(r.body.errors.SAT), JSON.stringify(r.body));
    r = await api('POST', `/api/public/surveys/DEMO/r/${R1}/page`, { pageId: P1, answers: { NPS: 10, SAT: 5, AGE: 'Under 35' } });
    ok('A promoter skips the "what went wrong" page', r.body.ok === true && r.body.nextPage === P3, JSON.stringify(r.body));
    r = await api('POST', `/api/public/surveys/DEMO/r/${R1}/page`, { pageId: s1.pages[1].id, answers: { WHY: 'x' } });
    ok('…and cannot answer it by naming it', r.status === 400 && /not on your way/.test(msg(r)), msg(r));
    r = await api('POST', `/api/public/surveys/DEMO/r/${R1}/page`, { pageId: P3, answers: { USED: ['Online', 'Nowhere'] } });
    ok('A choice that is not offered is refused', r.body.ok === false && !!r.body.errors.USED);
    r = await api('POST', `/api/public/surveys/DEMO/r/${R1}/page`, { pageId: P3, answers: { USED: ['Online'], WHEN: '2026-11-20', PIC: { name: 'fence.pdf', type: 'application/pdf', dataBase64: PDF }, WHERE: { lat: -35.22, lng: 146.71, address: 'Main Street' } } });
    ok('The last page is sent with a file and a location, and the response is complete', r.body.ok === true && r.body.done === true && /Thank you/.test(r.body.thanks), JSON.stringify(r.body));
    r = await api('GET', `/api/public/surveys/DEMO/r/${R1}`);
    ok('The response says it is complete and keeps exactly what was asked', r.body.status === 'complete' && r.body.answers.NPS === 10 && !('WHY' in r.body.answers) && r.body.answers.WHERE.address === 'Main Street');
    r = await api('POST', `/api/public/surveys/DEMO/r/${R1}/page`, { pageId: P3, answers: {} });
    ok('A complete response cannot be sent again', r.status === 400);
    ok('Nobody is stored against an anonymous response', (await val(`SELECT count(*)::int FROM property.svy_response WHERE survey_id=$1 AND customer_id IS NOT NULL`, [S1])) === 0);
    // A detractor goes through page two, with the score piped into the next question.
    r = await api('POST', `/api/public/surveys/DEMO/${T1}/start`, {});
    const R2 = r.body.resumeToken;
    r = await api('POST', `/api/public/surveys/DEMO/r/${R2}/page`, { pageId: P1, answers: { NPS: 3, SAT: 2, AGE: '65 and over' } });
    ok('A detractor goes on to "what went wrong"', r.body.nextPage === s1.pages[1].id);
    r = await api('POST', `/api/public/surveys/DEMO/r/${R2}/page`, { pageId: s1.pages[1].id, answers: { WHY: 'The staff were rude and I waited three weeks, very slow.', GRID: { Staff: 'Poor', Speed: 'Poor' }, RANK: ['Outcome', 'Speed', 'Courtesy'] } });
    ok('…answers it, with the matrix and the ranking', r.body.ok === true && r.body.nextPage === P3, JSON.stringify(r.body));
    r = await api('POST', `/api/public/surveys/DEMO/r/${R2}/page`, { pageId: P3, answers: { WHEN: 'not a date' } });
    ok('A date that is not a date is refused', r.body.ok === false && !!r.body.errors.WHEN);
    r = await api('POST', `/api/public/surveys/DEMO/r/${R2}/page`, { pageId: P3, answers: { USED: ['Phone'] } });
    ok('…and finishes', r.body.done === true);
    r = await api('POST', `/api/surveys/${S1}/status`, { action: 'draft' }, gloria);
    ok('A survey with responses cannot go back to draft', r.status === 400 && /Close it instead/.test(msg(r)), msg(r));
    s1 = (await api('GET', `/api/surveys/${S1}`, null, gloria)).body;
    const withIds = { pages: s1.pages.map((p) => ({ id: p.id, title: p.title, skipRules: p.skipRules.map((x) => ({ ...x })), translations: p.translations, questions: s1.questions.filter((q) => q.pageId === p.id && q.isActive) })) };
    const changed = JSON.parse(JSON.stringify(withIds)); changed.pages[0].questions[1].qtype = 'date';
    r = await api('POST', `/api/surveys/${S1}/structure`, changed, gloria);
    ok('An answered question\'s type cannot change', r.status === 400 && /cannot change/.test(msg(r)), msg(r));
    const minus = JSON.parse(JSON.stringify(withIds)); minus.pages[0].questions = minus.pages[0].questions.filter((q) => q.code !== 'SAT');
    r = await api('POST', `/api/surveys/${S1}/structure`, minus, gloria);
    ok('Taking out an answered question retires it, and its answers stay', r.status < 300 && r.body.retired === 1 && (await val(`SELECT count(*)::int FROM property.svy_answer a JOIN property.svy_question q ON q.id=a.question_id WHERE q.prompt='How satisfied were you?'`)) === 2, msg(r));
    r = await api('POST', `/api/surveys/${S1}/copy`, {}, gloria);
    ok('A survey is copied as a new draft with its active questions', r.status < 300 && (await val(`SELECT count(*)::int FROM property.svy_question WHERE survey_id=$1 AND is_active`, [r.body.id])) === 9, msg(r));
    // A one page survey, answered all at once.
    r = await api('POST', '/api/surveys', { title: 'Quick poll', layout: 'single', responseMode: 'anonymous', subBrandId: GALLERY }, gloria);
    const S2 = r.body.id; let s2 = (await api('GET', `/api/surveys/${S2}`, null, gloria)).body;
    await api('POST', `/api/surveys/${S2}/structure`, { pages: [{ id: s2.pages[0].id, questions: [{ code: 'Q1', qtype: 'rating', prompt: 'Rate the exhibition', required: true }, { code: 'Q2', qtype: 'text', prompt: 'Anything else?' }] }] }, gloria);
    await api('POST', `/api/surveys/${S2}/status`, { action: 'open' }, gloria);
    s2 = (await api('GET', `/api/surveys/${S2}`, null, gloria)).body;
    r = await api('POST', `/api/public/surveys/DEMO/${s2.publicToken}/start`, {});
    r = await api('POST', `/api/public/surveys/DEMO/r/${r.body.resumeToken}/page`, { pageId: 'all', answers: { Q1: 4, Q2: 'Lovely, friendly staff and a clean space.' } });
    ok('A one page survey is answered all at once', r.body.done === true, JSON.stringify(r.body));
    const logo = await fetch(`${BASE}/api/public/surveys/DEMO/${s2.publicToken}/logo`);
    ok('A survey in a brand shows the brand\'s logo on its public page', logo.status === 200);
    r = await api('GET', '/api/surveys', null, mai);
    ok('The gallery administrator sees the gallery survey and not the council\'s', r.body.some((s) => s.id === S2) && !r.body.some((s) => s.id === S1));
    r = await api('GET', `/api/surveys/${S1}`, null, mai);
    ok('…not even by its address', r.status === 404);

    /* ---- 5. DISTRIBUTION -------------------------------------------------- */
    section('5. Distribution');
    r = await api('GET', `/api/surveys/${S1}/distribution`, null, gloria);
    ok('The link, the QR link and the embed code', r.status === 200 && /\?c=qr$/.test(r.body.qrLink) && /<iframe/.test(r.body.embed), msg(r));
    r = await api('GET', `/api/surveys/${S1}/qr?format=png`, null, gloria);
    ok('The QR code downloads as a PNG', r.status === 200 && Buffer.from(r.body.contentBase64, 'base64').slice(1, 4).toString() === 'PNG');
    r = await api('GET', `/api/surveys/${S1}/qr?format=svg`, null, gloria);
    ok('…and as an SVG for print', /<svg/.test(Buffer.from(r.body.contentBase64, 'base64').toString()) && r.body.contentType === 'image/svg+xml');
    const b3 = sink.messages.length;
    r = await api('POST', `/api/surveys/${S1}/invite`, { channel: 'email', segmentIds: [CORP], addresses: ['typed.person@example.test', 'not-an-address'] }, gloria);
    ok('Email invitations go to the list and to a typed address; a bad address is skipped', r.status < 300 && r.body.sent === 2 && r.body.skipped === 1, JSON.stringify(r.body));
    await waitFor(async () => { const t = sink.messages.slice(b3).join('\n'); return /corporate\.reader@example\.test/.test(t) && /typed\.person@example\.test/.test(t); });
    const invMail = sink.messages.slice(b3).join('\n').replace(/=\r?\n/g, '').replace(/=3D/g, '=');
    const invTok = (/\/api\/public\/surveys\/DEMO\/i\/([0-9a-f-]{36})/.exec(invMail) || [])[1];
    ok('Each invitation carries the person\'s own link', !!invTok && /corporate\.reader@example\.test/.test(invMail));
    r = await api('POST', `/api/surveys/${S1}/invite`, { channel: 'email', addresses: ['typed.person@example.test'] }, gloria);
    ok('Somebody already invited is not invited again', r.body.sent === 0 && r.body.skipped === 1);
    r = await api('POST', `/api/surveys/${S1}/invite`, { channel: 'sms', addresses: ['0491570222'] }, gloria);
    ok('An SMS invitation with texts in simulator mode is recorded as withheld, with the reason', r.body.withheld === 1 && /simulator/.test(await val(`SELECT error FROM property.svy_invitation WHERE channel='sms'`)), JSON.stringify(r.body));
    r = await api('POST', `/api/surveys/${S1}/invite`, { channel: 'email', segmentIds: [GSEG] }, mai);
    ok('The gallery administrator cannot send the council\'s survey', r.status === 404);
    const invPage = await fetch(`${BASE}/api/public/surveys/DEMO/i/${invTok}`);
    ok('The invitation link opens the survey page', invPage.status === 200 && /data-mode="invite"/.test(await invPage.text()));
    r = await api('GET', `/api/public/surveys/DEMO/i/${invTok}/data`);
    ok('…with the questions', r.status === 200 && r.body.pages.length >= 2);
    r = await api('POST', `/api/public/surveys/DEMO/i/${invTok}/start`, {});
    const R3 = r.body.resumeToken;
    ok('The invitation is linked while it is being answered', !!(await val(`SELECT invitation_id FROM property.svy_response WHERE resume_token=$1`, [R3])));
    await api('POST', `/api/public/surveys/DEMO/r/${R3}/page`, { pageId: P1, answers: { NPS: 9, AGE: '35 to 64' } });
    r = await api('POST', `/api/public/surveys/DEMO/r/${R3}/page`, { pageId: P3, answers: { USED: ['Counter'] } });
    ok('…answered', r.body.done === true);
    ok('On an anonymous survey the link to the invitation is cut at completion, and the invitation is marked answered', (await val(`SELECT invitation_id FROM property.svy_response WHERE resume_token=$1`, [R3])) === null && (await val(`SELECT status FROM property.svy_invitation WHERE token=$1`, [invTok])) === 'responded');
    r = await api('GET', `/api/public/surveys/DEMO/i/${invTok}/data`);
    ok('Opening the invitation again says it has been answered', /already answered/.test(r.body.closed || ''));
    // A signed-in survey in the portal and the app.
    r = await api('POST', '/api/surveys', { title: 'Your experience with us', responseMode: 'authenticated', inPortal: true, inApp: true }, gloria);
    const S3 = r.body.id; let s3 = (await api('GET', `/api/surveys/${S3}`, null, gloria)).body;
    await api('POST', `/api/surveys/${S3}/structure`, { pages: [{ id: s3.pages[0].id, questions: [{ code: 'OVERALL', qtype: 'rating', prompt: 'Overall, how did we do?', required: true }, { code: 'COMMENT', qtype: 'text', prompt: 'Tell us more' }] }] }, gloria);
    await api('POST', `/api/surveys/${S3}/status`, { action: 'open' }, gloria);
    s3 = (await api('GET', `/api/surveys/${S3}`, null, gloria)).body;
    r = await api('GET', `/api/public/surveys/DEMO/${s3.publicToken}`);
    ok('A signed-in survey\'s public link shows no questions, only how to answer', r.body.requiresSignIn === true && r.body.pages.length === 0);
    r = await api('GET', '/api/portal/surveys', null, rA);
    ok('The resident sees the surveys offered in the app', r.status === 200 && r.body.surveys.some((s) => s.id === S3) && r.body.surveys.some((s) => s.id === S1), msg(r));
    r = await api('POST', `/api/portal/surveys/${S3}/start`, {}, rA);
    const RA = r.body.resumeToken;
    ok('Resident A starts it', r.status < 300 && !!RA, msg(r));
    r = await api('GET', `/api/portal/surveys/responses/${RA}`, null, rB);
    ok('Resident B cannot open A\'s response', r.status === 404);
    r = await api('POST', `/api/portal/surveys/responses/${RA}/page`, { pageId: s3.pages[0].id, answers: { OVERALL: 1 } }, rB);
    ok('…nor answer it', r.status === 404);
    r = await api('GET', `/api/portal/surveys/responses/${RA}`, null, rA);
    ok('A opens their own', r.status === 200 && r.body.currentPage === s3.pages[0].id);
    r = await api('POST', `/api/portal/surveys/responses/${RA}/page`, { pageId: s3.pages[0].id, answers: { OVERALL: 2, COMMENT: 'It took too long and nobody called me back.' } }, rA);
    ok('…and finishes it', r.body.done === true, JSON.stringify(r.body));
    ok('A signed-in response is kept with the resident', (await val(`SELECT customer_id FROM property.svy_response WHERE resume_token=$1`, [RA])) === custs[0]);
    r = await api('GET', '/api/portal/surveys', null, rA);
    ok('The app then shows it as answered', r.body.surveys.find((s) => s.id === S3)?.answered === true);
    r = await api('POST', `/api/portal/surveys/${S3}/start`, {}, rA);
    ok('…and it cannot be answered twice', r.status === 400 && /already answered/.test(msg(r)));
    r = await api('POST', `/api/portal/surveys/${S1}/start`, {}, rB);
    ok('An anonymous survey started in the app stores nobody', r.status < 300 && (await val(`SELECT customer_id FROM property.svy_response WHERE resume_token=$1`, [r.body.resumeToken])) === null);
    // Triggers.
    r = await api('GET', '/api/surveys/trigger-choices', null, gloria);
    ok('Trigger choices list request types, venues, permit types and forms', r.status === 200 && Array.isArray(r.body.request_finalised) && !!r.body.events.permit_issued, msg(r));
    r = await api('POST', `/api/surveys/${S3}/triggers`, { event: 'request_finalised', channel: 'email', samplePercent: 100, capDays: 90 }, gloria);
    ok('A trigger is added for finalised requests', r.status < 300, msg(r));
    r = await api('GET', `/api/surveys/${S3}/triggers`, null, gloria);
    ok('…and listed', r.body.length === 1 && r.body[0].eventLabel === 'A service request is finalised');
    const reqs = (await tdb.query(`SELECT id, reference_number FROM property.service_request WHERE deleted_at IS NULL ORDER BY created_at LIMIT 2`)).rows;
    await tdb.query(`UPDATE property.service_request SET customer_id=$2, is_anonymous=false, is_draft=false, finalised_date=current_date WHERE id=$1`, [reqs[0].id, custs[1]]);
    r = await api('POST', '/api/surveys/run-triggers', {}, gloria);
    ok('With triggers switched off nothing is looked at', r.status < 300 && r.body.checked === 0, msg(r));
    r = await api('POST', '/api/surveys/settings', { triggersEnabled: true, reminderDays: 7, maxReminders: 1, wards: [{ suburb: 'Lockhart', ward: 'North Ward' }] }, gloria);
    ok('Triggers are switched on, with reminders and a ward list', r.status < 300 && r.body.triggersEnabled === true && r.body.wards.length === 1, msg(r));
    const b4 = sink.messages.length;
    r = await api('POST', '/api/surveys/run-triggers', {}, gloria);
    ok('The finalised request\'s customer is invited', r.status < 300 && r.body.invited === 1, JSON.stringify(r.body));
    ok('…by email', await waitFor(async () => sink.messages.slice(b4).some((m) => /sv\.b@example\.test/.test(m))));
    r = await api('POST', '/api/surveys/run-triggers', {}, gloria);
    ok('The same request is not invited twice', r.body.invited === 0);
    await tdb.query(`UPDATE property.service_request SET customer_id=$2, is_anonymous=false, is_draft=false, finalised_date=current_date WHERE id=$1`, [reqs[1].id, custs[1]]);
    r = await api('POST', '/api/surveys/run-triggers', {}, gloria);
    ok('A second request for the same person inside the cap is not invited', r.body.invited === 0 && r.body.capped === 1, JSON.stringify(r.body));
    const trigInv = (await tdb.query(`SELECT token FROM property.svy_invitation WHERE trigger_id IS NOT NULL`)).rows[0].token;
    r = await api('POST', `/api/portal/surveys/invitations/${trigInv}/start`, {}, rA);
    ok('Resident A cannot start B\'s invitation', r.status === 404);
    r = await api('POST', `/api/portal/surveys/invitations/${trigInv}/start`, {}, rB);
    ok('B starts their own invitation in the app', r.status < 300, msg(r));
    r = await api('POST', `/api/portal/surveys/responses/${r.body.resumeToken}/page`, { pageId: s3.pages[0].id, answers: { OVERALL: 5, COMMENT: 'Fixed quickly, thank you.' } }, rB);
    ok('…and answers it', r.body.done === true);
    // Reminders.
    await tdb.query(`UPDATE property.svy_invitation SET sent_at = now() - interval '8 days' WHERE status='sent' AND channel='email'`);
    r = await api('POST', '/api/surveys/send-reminders', {}, gloria);
    ok('People who have not answered are reminded once', r.status < 300 && r.body.reminded >= 1, JSON.stringify(r.body));
    r = await api('POST', '/api/surveys/send-reminders', {}, gloria);
    ok('…and not again', r.body.reminded === 0);
    r = await api('GET', `/api/surveys/${S1}/invitations`, null, gloria);
    ok('The invitations list masks every address', r.status === 200 && r.body.length >= 3 && r.body.every((i) => !i.to || /\*\*\*/.test(i.to)), JSON.stringify(r.body.map((i) => i.to)));

    /* ---- 6. REPORTING ------------------------------------------------------ */
    section('6. Reporting');
    r = await api('GET', `/api/surveys/${S1}/dashboard`, null, gloria);
    const d1 = r.body;
    ok('The dashboard counts complete responses and the response rate from invitations', r.status === 200 && d1.counts?.complete === 3 && d1.counts.invited >= 2 && d1.counts.responseRate != null, JSON.stringify(d1?.counts) + msg(r));
    ok('The NPS is promoters less detractors: two of 9 or 10 and one 3 make 33', d1.nps === 33, String(d1.nps));
    const nq = d1.questions.find((q) => q.code === 'NPS');
    ok('…with promoters, passives and detractors, and a distribution of 0 to 10', nq.promoters === 2 && nq.detractors === 1 && nq.distribution.length === 11);
    ok('A retired question still reports its answers', d1.questions.some((q) => q.retired && q.answered === 2));
    ok('The matrix and the ranking are summarised', d1.questions.find((q) => q.code === 'GRID').grid[0].cells.find((c) => c.col === 'Poor').count === 1 && d1.questions.find((q) => q.code === 'RANK').distribution[0].label === 'Outcome');
    ok('Responses are counted by channel', d1.byChannel.some((c) => c.label === 'qr' && c.count === 1) && d1.byChannel.some((c) => c.label === 'email'));
    r = await api('GET', `/api/surveys/${S1}/dashboard?channel=qr`, null, gloria);
    ok('A channel filter narrows every number', r.body.counts.complete === 1 && r.body.nps === 100);
    r = await api('GET', `/api/surveys/${S1}/dashboard?demoCode=AGE&demoValue=65%20and%20over`, null, gloria);
    ok('A demographic filter narrows to those who gave that answer', r.body.counts.complete === 1 && r.body.nps === -100);
    r = await api('GET', `/api/surveys/${S3}/dashboard?service=Service%20requests`, null, gloria);
    ok('A response from a trigger carries the service it was about, and can be filtered by it', r.body.counts.complete === 1, JSON.stringify(r.body.counts));
    r = await api('GET', `/api/surveys/${S3}/responses`, null, gloria);
    ok('On a signed-in survey a response links to the request it was about, and names the respondent', r.body.rows.some((x) => x.sourceRef === reqs[0].reference_number && !!x.respondent), JSON.stringify(r.body.rows));
    r = await api('GET', `/api/surveys/${S1}/responses`, null, gloria);
    ok('On an anonymous survey nobody is named and no record is linked', r.body.responseMode === 'anonymous' && r.body.rows.every((x) => !x.respondent && !x.sourceRef));
    const withFile = r.body.rows.find((x) => x.channel === 'qr');
    r = await api('GET', `/api/surveys/${S1}/responses/${withFile.id}`, null, gloria);
    ok('One response opens with every answer', r.status === 200 && r.body.answers.some((a) => a.code === 'PIC' && a.fileName === 'fence.pdf'));
    const picAnswer = r.body.answers.find((a) => a.code === 'PIC');
    r = await api('GET', `/api/surveys/${S1}/files/${picAnswer.id}`, null, gloria);
    ok('…and the uploaded file downloads', r.status === 200 && Buffer.from(r.body.contentBase64, 'base64').slice(0, 4).toString() === '%PDF');
    // Sentiment: the lexicon with AI off.
    r = await api('POST', `/api/surveys/${S1}/analyse`, {}, gloria);
    ok('With the AI provider off, the on-platform lexicon scores the comments, and says so', r.status < 300 && r.body.lexicon === 1 && r.body.ai === 0 && /lexicon/.test(r.body.note), JSON.stringify(r.body));
    const why = d1.questions.find((q) => q.code === 'WHY');
    r = await api('GET', `/api/surveys/${S1}/text/${why.id}`, null, gloria);
    ok('"Rude, waited three weeks, very slow" is negative, with staff and timeliness themes, scored by the lexicon', r.body.rows[0].sentiment === 'negative' && r.body.rows[0].engine === 'lexicon' && r.body.themes.some((t) => t.theme === 'Staff and courtesy') && r.body.themes.some((t) => t.theme === 'Timeliness'), JSON.stringify(r.body));
    r = await api('POST', `/api/surveys/${S2}/analyse`, {}, gloria);
    r = await api('GET', `/api/surveys/${S2}/dashboard`, null, gloria);
    ok('"Lovely, friendly staff and a clean space" is positive', r.body.questions.find((q) => q.code === 'Q2').sentiment.positive === 1);
    // Sentiment: the council's AI provider.
    await api('POST', '/api/sr/ai/config', { enabled: true, provider: 'anthropic', endpoint: `http://127.0.0.1:${AI_PORT}/v1/messages`, model: 'claude-haiku-5-5', apiKey: 'sk-test-44' }, gloria);
    const aiBefore = aiSeen.length;
    r = await api('POST', `/api/surveys/${S3}/analyse`, {}, gloria);
    ok('With the AI provider on, it scores the comments, and the result says so', r.status < 300 && r.body.ai === 2 && r.body.lexicon === 0, JSON.stringify(r.body));
    const sent = JSON.stringify(aiSeen.slice(aiBefore));
    ok('…and only the comments are sent: no name, no survey title', /nobody called me back/.test(sent) && !/Your experience with us/.test(sent) && !/sv\.a@example/.test(sent));
    ok('The call is written to the AI log, which feeds the AI use register', (await val(`SELECT count(*)::int FROM property.ai_audit_log WHERE feature='survey_sentiment'`)) >= 1);
    r = await api('GET', `/api/surveys/${S3}/text/${s3.questions.find((q) => q.code === 'COMMENT').id}`, null, gloria);
    ok('Each comment records the AI engine and its model', r.body.rows.every((x) => x.engine === 'ai' && x.model === 'claude-haiku-5-5'), JSON.stringify(r.body.rows));
    r = await api('GET', '/api/ai/governance', null, gloria);
    ok('The AI use register lists survey sentiment', r.status === 200 && JSON.stringify(r.body).includes('survey_sentiment'), msg(r));
    // Australian data only.
    await tdb.query(`UPDATE property.sr_ai_config SET require_australia=true, data_region='overseas' WHERE id=1`);
    await api('POST', '/api/sr/ai/config', { ...(await api('GET', '/api/sr/ai/config', null, gloria)).body }, gloria);
    r = await api('POST', `/api/public/surveys/DEMO/${s2.publicToken}/start`, {});
    await api('POST', `/api/public/surveys/DEMO/r/${r.body.resumeToken}/page`, { pageId: 'all', answers: { Q1: 3, Q2: 'Too noisy.' } });
    const aiCount = aiSeen.length;
    r = await api('POST', `/api/surveys/${S2}/analyse`, {}, gloria);
    ok('With "Australian data only" on and the provider elsewhere, nothing is sent and the lexicon scores it', r.body.lexicon === 1 && aiSeen.length === aiCount, JSON.stringify(r.body));
    r = await api('GET', '/api/surveys/across', null, gloria);
    ok('Every survey side by side, with NPS and response rate', r.status === 200 && r.body.surveys.some((s) => s.id === S1 && s.nps === 33), msg(r));
    r = await api('GET', '/api/surveys/across', null, mai);
    ok('…and the gallery administrator sees only the gallery\'s', r.body.surveys.length >= 1 && r.body.surveys.every((s) => s.brand === 'The Gallery'));
    r = await api('GET', `/api/surveys/${S1}/export?format=xlsx`, null, gloria);
    ok('Responses export to Excel', r.status === 200 && /\.xlsx$/.test(r.body.filename) && Buffer.from(r.body.contentBase64, 'base64').slice(0, 2).toString() === 'PK');
    r = await api('GET', `/api/surveys/${S1}/export?format=csv`, null, gloria);
    const csv = Buffer.from(r.body.contentBase64, 'base64').toString('utf8');
    ok('…and to CSV, one column per question, with the sentiment of free text', /NPS: How likely/.test(csv) && /WHY sentiment/.test(csv) && /negative/.test(csv));
    const view = await val(`SELECT count(*)::int FROM reporting.svy_answer WHERE question_code='WHY' AND value_text IS NOT NULL`);
    ok('The Power BI view of answers carries no free text, only its sentiment', view === 0 && (await val(`SELECT count(*)::int FROM reporting.svy_answer WHERE question_code='WHY' AND sentiment='negative'`)) === 1);

    /* ---- 7. PRIVACY AND SETTINGS ------------------------------------------ */
    section('7. Privacy and settings');
    r = await api('GET', '/api/surveys/settings', null, gloria);
    ok('The settings read back', r.status === 200 && r.body.reminderDays === 7 && r.body.wards[0].ward === 'North Ward');
    r = await api('GET', `/api/surveys/${S3}/dashboard?ward=North%20Ward`, null, gloria);
    ok('The ward filter works from the suburb list', r.status === 200);
    const plan = read('apps/api/src/privacy/erasure.plan.ts');
    ok('Erasure clears survey invitations and de-identifies signed-in responses', /property\.svy_invitation/.test(plan) && /property\.svy_response/.test(plan));
    ok('No portal response names another person', !JSON.stringify((await api('GET', '/api/portal/surveys', null, rB)).body).includes('sv.a@example'));
    r = await api('GET', '/api/sub-brands/options', null, gloria);
    ok('Brand options for pickers', r.status === 200 && r.body.brands.some((b) => b.id === GALLERY));
  } catch (e) {
    fail++; console.log('  ✗  The suite stopped with an error: ' + (e?.stack || e));
  }
  console.log(`\n==================================================\n  SURVEYS AND SUB-BRANDS RESULT:  ${pass} passed,  ${fail} failed\n  ${fail ? '❌  Build 44 has failures.' : '✅  Surveys and sub-brands are working.'}\n==================================================`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
