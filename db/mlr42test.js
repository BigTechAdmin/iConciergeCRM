#!/usr/bin/env node
/* =============================================================================
 * Build 42: Community grants assessment (GRT-01 to GRT-04).
 *
 * A throwaway database, the API started on it. Every /api/community-grants,
 * /api/me/grant-assessments and /api/portal/grants route is called here.
 *
 *  1. The source: migration rules, reuse of the Grants register, AP and AR,
 *     the menu, the role editor, My Workspace, the app and the documents.
 *  2. Programs and rounds: dates, budgets, categories, criteria, eligibility,
 *     the Form Builder form, publishing, the panel.
 *  3. Organisations in the app: members, invitations, eligibility told before
 *     starting, save and resume by another member, documents, submit, withdraw.
 *  4. Assessment: eligibility, assessors, conflict of interest, weighted
 *     scores, reminders, the audit of every score.
 *  5. Moderation, ranking, recommendation and the decision.
 *  6. Funding: the agreement, two milestones paid through AP, a progress
 *     report, an acquittal with money unspent, the AR refund, the budget
 *     reconciles, the journal.
 *  7. Privacy: one organisation never sees another's application.
 *  8. Migration templates: programs, rounds and applications load.
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_DB = 'lgerp_mlr42';
const PORT = 5544;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr42-keyring-${process.pid}.json`);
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
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const msg = (r) => String(r?.body?.message || r?.text || '').slice(0, 300);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n').toString('base64');
const csv = (header, rows) => [header.join(','), ...rows.map((r) => r.map((v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))).join(','))].join('\n') + '\n';

/* ---- 1. THE SOURCE ------------------------------------------------------- */
section('1. The source');
const mig = read('db/migrations/0504_community_grants_42.sql');
ok('0504 drops no table or column and deletes nothing', !/\b(DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE|DELETE\s+FROM)\b/i.test(mig));
ok('Applicant organisations are the stakeholder organisations register, extended', /ALTER TABLE property\.community_organisation ADD COLUMN IF NOT EXISTS abn/.test(mig) && !/CREATE TABLE IF NOT EXISTS property\.cgrant_organisation/.test(mig));
const fund = read('apps/api/src/community-grants/cgrant-funding.service.ts');
ok('A grant given is recorded in the one Grants register, as provided', /this\.grantsRegister\.save\(/.test(fund) && /direction: 'provided'/.test(fund));
ok('…milestones are paid through that register, which raises the AP bill', /this\.grantsRegister\.payProvided\(/.test(fund));
ok('…the organisation becomes an AP supplier and an AR debtor through those modules', /this\.ap\.saveCreditor\(/.test(fund) && /this\.ar\.saveDebtor\(/.test(fund) && /this\.ar\.createInvoiceTx\(/.test(fund));
ok('The agreement is a document template with merge fields', /\{\{organisation\}\}/.test(mig) && /Community grant funding agreement/.test(mig));
const svc = read('apps/api/src/community-grants/cgrant.service.ts');
ok('The application form is a Form Builder form shown to residents, submitted by the Form Builder', /resident_facing/.test(svc) && /this\.lowcode\.submit\(/.test(svc));
ok('Documents are attachments on the application record', /entityCode: 'grant_application'/.test(svc));
ok('Decisions by council link to a governance meeting', /property\.gov_meeting/.test(read('apps/api/src/community-grants/cgrant-assess.service.ts')));
ok('The app reaches grants behind the Community Consultations switch', /assertResidentModule\(c, 'consultations'/.test(read('apps/api/src/community-grants/cgrant.controller.ts')));
const app = read('apps/web/src/App.tsx'); const cw = read('apps/web/src/CommunityWorkspace.tsx');
ok('Community Engagement has the four grant screens', ['Grant Rounds', 'Grant Applications', 'Grant Assessment', 'Grant Funding'].every((l) => cw.includes(`label: '${l}'`)) && /can=\{can\}/.test(app));
ok('The role editor offers the three grant acts', ['community.grants', 'community.grantapprove', 'community.grantpay'].every((p) => read('apps/web/src/UserAdmin.tsx').includes(`'${p}'`)));
ok('My Workspace has Grant Assessments', /key: 'grants', label: 'Grant Assessments'/.test(read('apps/web/src/SelfServiceWorkspace.tsx')));
const mob = read('apps/mobile/src/screens/CommunityGrantsScreen.tsx');
ok('The app has a Community grants screen, reached from Community Consultations', /export function CommunityGrantsScreen/.test(mob) && /navigate\('CommunityGrants'\)/.test(read('apps/mobile/src/screens/ConsultationsScreen.tsx')) && /name="CommunityGrants"/.test(read('apps/mobile/src/navigation/RootNavigator.tsx')));
ok('…whose round questions are the Form Builder form, saved into the draft', /<DynamicForm def=\{form\} initial=/.test(mob) && /onSubmit\?: \(v: Record<string, any>\) => Promise<void>/.test(read('apps/mobile/src/lowcode/DynamicForm.tsx')));
ok('The resident app source and the MobileApp copy are the same', (() => { try { return read('apps/MobileApp/src/screens/CommunityGrantsScreen.tsx') === mob; } catch { return false; } })());
ok('The migration wizard has the three grant steps', /communityGrantLoaders\(\)/.test(read('apps/api/src/migration/loaders.ts')));
const docs = ['MODULE-COVERAGE.md', 'WHATS-NEW.md', 'SYSTEM-STATUS.md', 'docs/manuals/community-grants.md'].map((f) => { try { return read(f); } catch { return ''; } });
ok('MODULE-COVERAGE, WHATS-NEW and SYSTEM-STATUS describe community grants, and it has a manual', docs.every((d) => /[Cc]ommunity grants/.test(d)), docs.map((d, i) => (d ? '' : ['MODULE-COVERAGE', 'WHATS-NEW', 'SYSTEM-STATUS', 'manual'][i])).filter(Boolean).join(', '));
ok('…with no dashes in the manual or the screens', ![docs[3], mob, read('apps/web/src/CommunityGrants.tsx')].some((d) => /[–—]/.test(d)));

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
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
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', LGERP_SECRET_KEY_FILE: KEYRING }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };

  try {
    // gloria administers; robert chairs the panel (Community view and edit only); helen is the delegate; mai, nadia and helen assess.
    await tdb.query(`UPDATE platform.app_role SET permissions = permissions || '{community.view,community.edit}'::text[] WHERE code='general_manager'`);
    await tdb.query(`UPDATE platform.app_role SET permissions = permissions || '{community.view,community.grantapprove}'::text[] WHERE code='report_authoriser'`);
    const login = async (u) => (await api('POST', '/api/auth/login', { username: u, password: 'lgerp' })).body?.token;
    const gloria = await login('gloria'), robert = await login('robert'), helen = await login('helen'), mai = await login('mai'), nadia = await login('nadia');
    ok('Staff sign in', [gloria, robert, helen, mai, nadia].every(Boolean));
    const uid = async (u) => val(`SELECT id FROM platform.app_user WHERE username=$1`, [u]);
    const ROBERT = await uid('robert'), HELEN = await uid('helen'), MAI = await uid('mai'), NADIA = await uid('nadia');
    const custs = (await tdb.query(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 4`)).rows.map((r) => r.id);
    const emails = ['cg.a@example.test', 'cg.b@example.test', 'cg.c@example.test', 'cg.d@example.test'];
    for (let i = 0; i < 4; i++) await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,$2, crypt('CgPass1!x', gen_salt('bf',10)), true, now())`, [custs[i], emails[i]]);
    const ptok = async (e) => (await api('POST', '/api/portal/login', { email: e, password: 'CgPass1!x' })).body?.token;
    const [rA, rB, rC, rD] = [await ptok(emails[0]), await ptok(emails[1]), await ptok(emails[2]), await ptok(emails[3])];
    ok('Four residents sign in to the app', [rA, rB, rC, rD].every(Boolean));
    // The round's questions: a Form Builder form shown to residents.
    const scr = await val(`INSERT INTO meta.screen (key, name, screen_type, is_active, resident_facing) VALUES ('cg_questions', 'Grant questions', 'form', true, true) RETURNING id`);
    await tdb.query(`INSERT INTO meta.screen_version (screen_id, version, layout, rules, state) VALUES ($1, 1, $2::jsonb, '[]'::jsonb, 'published')`,
      [scr, JSON.stringify({ type: 'screen', children: [{ type: 'text', key: 'who_benefits', label: 'Who benefits', required: true }, { type: 'text', key: 'volunteers', label: 'How many volunteers' }] })]);
    await tdb.query(`INSERT INTO meta.screen (key, name, screen_type, is_active, resident_facing) VALUES ('staff_only_q', 'Internal', 'form', true, false)`);

    /* ---- 2. PROGRAMS AND ROUNDS ---------------------------------------- */
    section('2. Programs and rounds');
    let r = await api('GET', '/api/community-grants/lookups', null, gloria);
    ok('The lists load: staff, meetings, templates, resident forms, kinds of organisation and documents', r.status === 200 && r.body.users.length >= 4 && r.body.forms.some((f) => f.key === 'cg_questions') && !r.body.forms.some((f) => f.key === 'staff_only_q') && r.body.templates.some((t) => /Community grant funding agreement/.test(t.name)) && !!r.body.documentTypes.insurance, msg(r));
    r = await api('POST', '/api/community-grants/programs', { name: 'Community Grants' }, robert);
    ok('Only a grants administrator sets up a program', r.status === 403);
    r = await api('POST', '/api/community-grants/programs', { name: 'Community Grants', expenseAccountCode: '5600' }, gloria);
    ok('A grants administrator adds a program', r.status < 300 && !!r.body.id, msg(r));
    const prog = r.body;
    r = await api('GET', '/api/community-grants/programs', null, robert);
    ok('…which Community staff can read', r.status === 200 && r.body.some((p) => p.id === prog.id));
    const opens = new Date(Date.now() - 3600e3).toISOString(), closes = new Date(Date.now() + 2 * 86400e3).toISOString();
    const roundBody = { programId: prog.id, name: 'Community Grants 2027', description: 'Grants for local groups', opensAt: opens, closesAt: closes, access: 'public', totalBudget: 50000, minRequest: 500, maxRequest: 10000,
      eligibility: { requireAbn: true, inLgaOnly: true, noOverdueAcquittals: true, requiredDocuments: ['insurance', 'budget'] }, approvalRoute: 'delegate', scoreMax: 10, spreadFlagPct: 20,
      categories: [{ name: 'Arts and culture', budget: 20000 }, { name: 'Sport and recreation', budget: 30000 }],
      criteria: [{ name: 'Community need', weight: 2, description: 'How strong is the need' }, { name: 'Benefit', weight: 1 }, { name: 'Capacity to deliver', weight: 1 }] };
    r = await api('POST', '/api/community-grants/rounds', { ...roundBody, formKey: 'staff_only_q' }, gloria);
    ok('A round cannot use a form residents are not shown', r.status === 400, msg(r));
    r = await api('POST', '/api/community-grants/rounds', { ...roundBody, minRequest: 20000 }, gloria);
    ok('…or a smallest request above the largest', r.status === 400, msg(r));
    r = await api('POST', '/api/community-grants/rounds', roundBody, gloria);
    ok('A round is set up with its dates, budgets, categories, criteria and eligibility', r.status < 300 && r.body.categories?.length === 2 && r.body.criteria?.length === 3, msg(r));
    let round = r.body;
    r = await api('POST', `/api/community-grants/rounds/${round.id}/action`, { action: 'publish' }, gloria);
    ok('A round applicants see cannot be published without its application form', r.status === 400 && /form/i.test(msg(r)), msg(r));
    r = await api('POST', '/api/community-grants/rounds', { id: round.id, ...roundBody, formKey: 'cg_questions' }, gloria);
    ok('…the form is chosen', r.status < 300 && r.body.formKey === 'cg_questions', msg(r));
    r = await api('POST', `/api/community-grants/rounds/${round.id}/panel`, { members: [{ userId: MAI, role: 'assessor' }, { userId: NADIA, role: 'assessor' }, { userId: HELEN, role: 'assessor' }, { userId: ROBERT, role: 'chair' }, { userId: MAI, role: 'chair' }] }, gloria);
    ok('A panel has one chair', r.status === 400, msg(r));
    r = await api('POST', `/api/community-grants/rounds/${round.id}/panel`, { members: [{ userId: MAI, role: 'assessor' }, { userId: NADIA, role: 'assessor' }, { userId: HELEN, role: 'assessor' }, { userId: ROBERT, role: 'chair' }] }, gloria);
    ok('The panel is set: three assessors and a chair', r.status < 300 && r.body.panel.length === 4, msg(r));
    r = await api('POST', `/api/community-grants/rounds/${round.id}/action`, { action: 'publish' }, gloria);
    ok('The round is published', r.status < 300, msg(r));
    r = await api('GET', `/api/community-grants/rounds/${round.id}`, null, robert);
    ok('…and opens by its own dates', r.status === 200 && r.body.status === 'open', r.body?.status);
    round = r.body;
    r = await api('GET', '/api/community-grants/rounds', null, robert);
    ok('The round list shows the budget, committed and available', r.status === 200 && r.body.some((x) => x.id === round.id && Number(x.totalBudget) === 50000 && Number(x.available) === 50000), msg(r));
    r = await api('POST', `/api/community-grants/rounds/${round.id}/invites`, { organisationIds: [] }, robert);
    ok('Only a grants administrator changes the invitation list', r.status === 403);

    /* ---- 3. ORGANISATIONS AND APPLICATIONS ----------------------------- */
    section('3. Organisations and applications in the app');
    r = await api('GET', '/api/portal/grants', null, rA);
    ok('A resident sees the open round, what it needs, and no organisation yet', r.status === 200 && r.body.rounds.some((x) => x.id === round.id && x.requiredDocuments.length === 2) && r.body.organisations.length === 0, msg(r));
    r = await api('POST', '/api/portal/grants/organisations', { name: 'Riverside Arts Collective', abn: '12 345 678 901', orgType: 'community', inLga: true }, rA);
    ok('An ABN that fails the ATO check is refused', r.status === 400 && /ABN/.test(msg(r)), msg(r));
    r = await api('POST', '/api/portal/grants/organisations', { name: 'Riverside Arts Collective', abn: '51 824 753 556', orgType: 'community', inLga: true, email: 'arts@example.test' }, rA);
    ok('A resident adds their organisation and manages it', r.status < 300 && !!r.body.id, msg(r));
    const orgA = r.body.id;
    r = await api('POST', '/api/portal/grants/organisations', { name: 'Hilltop Social Club', orgType: 'club', inLga: false }, rC);
    const orgC = r.body.id;
    r = await api('POST', '/api/portal/grants/organisations', { name: 'Eastside Junior Netball', abn: '53004085616', orgType: 'club', inLga: true }, rD);
    const orgD = r.body.id;
    ok('Two more organisations are added by other residents', !!orgC && !!orgD);
    r = await api('POST', `/api/portal/grants/organisations/${orgC}`, { phone: '02 5550 1234', abn: '123' }, rC);
    ok('An organisation\'s details are updated by the person who manages it, and a bad ABN still refused', r.status === 400);
    r = await api('POST', `/api/portal/grants/organisations/${orgC}`, { phone: '02 5550 1234' }, rC);
    ok('…and a good change saved', r.status < 300);
    r = await api('POST', `/api/portal/grants/organisations/${orgC}`, { phone: '0' }, rA);
    ok('…but not by anybody else', r.status >= 400);
    r = await api('GET', '/api/community-grants/organisations?q=Hilltop', null, robert);
    ok('Staff find applicant organisations in the stakeholder register', r.status === 200 && r.body.some((o) => o.id === orgC), msg(r));
    r = await api('GET', `/api/portal/grants/rounds/${round.id}/check?organisationId=${orgC}`, null, rC);
    ok('Before starting, an ineligible organisation is told every reason', r.status === 200 && r.body.eligible === false && r.body.reasons.some((x) => /ABN/.test(x)) && r.body.reasons.some((x) => /area/.test(x)), JSON.stringify(r.body));
    r = await api('POST', '/api/portal/grants/applications', { roundId: round.id, organisationId: orgC }, rC);
    ok('…and cannot start', r.status === 400 && /cannot apply/.test(msg(r)), msg(r));
    r = await api('GET', `/api/portal/grants/rounds/${round.id}/check?organisationId=${orgA}`, null, rC);
    ok('A resident cannot check on behalf of somebody else\'s organisation', r.status >= 400);
    r = await api('GET', `/api/portal/grants/rounds/${round.id}/check?organisationId=${orgA}`, null, rA);
    ok('An eligible organisation is told it can apply', r.status === 200 && r.body.eligible === true, JSON.stringify(r.body));
    r = await api('POST', `/api/portal/grants/organisations/${orgA}/members`, { email: 'not an email' }, rA);
    ok('An invitation needs an email address', r.status === 400);
    r = await api('POST', `/api/portal/grants/organisations/${orgA}/members`, { email: emails[1] }, rA);
    ok('The owner invites another member by the email they sign in with', r.status < 300, msg(r));
    r = await api('POST', `/api/portal/grants/organisations/${orgA}/members`, { email: emails[3] }, rC);
    ok('Somebody who does not manage the organisation cannot invite to it', r.status >= 400);
    r = await api('GET', '/api/portal/grants', null, rB);
    const inv = r.body.invitations.find((x) => x.organisation === 'Riverside Arts Collective');
    ok('The invited person sees the invitation', r.status === 200 && !!inv, msg(r));
    r = await api('POST', `/api/portal/grants/invitations/${inv.id}/accept`, {}, rC);
    ok('…which nobody else can accept', r.status === 404);
    r = await api('POST', `/api/portal/grants/invitations/${inv.id}/accept`, {}, rB);
    ok('…and accepts it', r.status < 300 && r.body.organisationId === orgA, msg(r));
    r = await api('GET', '/api/portal/grants', null, rA);
    const oA = r.body.organisations.find((o) => o.id === orgA);
    ok('The owner sees the members they invited, by the email they used', oA.role === 'owner' && oA.members.some((m) => m.who === 'You') && oA.members.some((m) => m.who === emails[1]), JSON.stringify(oA.members));
    r = await api('GET', '/api/portal/grants', null, rB);
    ok('A member sees the organisation but not the member list', r.body.organisations.some((o) => o.id === orgA && o.role === 'member' && o.members.length === 0));

    r = await api('GET', `/api/portal/grants/rounds/${round.id}/form`, null, rA);
    ok('The round\'s Form Builder form is served to the applicant', r.status === 200 && r.body.key === 'cg_questions', msg(r));
    r = await api('POST', '/api/portal/grants/applications', { roundId: round.id, organisationId: orgA, projectTitle: 'Riverside mural', language: 'en' }, rA);
    ok('The application is started as a draft with a reference', r.status < 300 && /^CG-\d{5}$/.test(r.body.reference), msg(r));
    const appA = r.body;
    const cats = round.categories; const arts = cats.find((c) => /Arts/.test(c.name)), sport = cats.find((c) => /Sport/.test(c.name));
    r = await api('POST', `/api/portal/grants/applications/${appA.id}`, { summary: 'A mural on the river walk.', amountRequested: 12000, categoryId: arts.id, answers: { who_benefits: 'Young people' } }, rA);
    ok('The draft is saved as they go', r.status < 300 && r.body.answers.who_benefits === 'Young people', msg(r));
    r = await api('GET', `/api/portal/grants/applications/${appA.id}`, null, rB);
    ok('Another member opens the same draft on another device', r.status === 200 && r.body.summary === 'A mural on the river walk.' && r.body.canEdit === true, msg(r));
    r = await api('POST', `/api/portal/grants/applications/${appA.id}`, { answers: { volunteers: '12' } }, rB);
    ok('…and carries on, and the earlier answer is kept rather than wiped', r.status < 300 && r.body.answers.who_benefits === 'Young people' && r.body.answers.volunteers === '12', JSON.stringify(r.body?.answers));
    const other = (await api('POST', '/api/community-grants/rounds', { programId: prog.id, name: 'Another round', categories: [{ name: 'Elsewhere', budget: 1 }] }, gloria)).body;
    r = await api('POST', `/api/portal/grants/applications/${appA.id}`, { categoryId: other.categories[0].id }, rA);
    ok('A category from another round is refused, and the draft keeps its own', r.status === 400 && (await val(`SELECT category_id FROM property.cgrant_application WHERE id=$1`, [appA.id])) === arts.id, msg(r));
    r = await api('POST', `/api/portal/grants/applications/${appA.id}/submit`, {}, rA);
    ok('It cannot be sent without the documents the round needs', r.status === 400 && /insurance|budget/i.test(msg(r)), msg(r));
    r = await api('POST', `/api/portal/grants/applications/${appA.id}/documents`, { docType: 'insurance', document: { dataBase64: PDF, contentType: 'application/pdf', filename: 'insurance.pdf' } }, rA);
    ok('The applicant adds their insurance certificate', r.status < 300, msg(r));
    r = await api('POST', `/api/portal/grants/applications/${appA.id}/documents`, { docType: 'budget', document: { dataBase64: PDF, contentType: 'application/pdf', filename: 'budget.pdf' } }, rB);
    ok('…and another member adds the budget', r.status < 300, msg(r));
    r = await api('POST', `/api/portal/grants/applications/${appA.id}/documents`, { docType: 'quote', document: { dataBase64: PDF, contentType: 'application/pdf', filename: 'old.pdf' } }, rA);
    const extraDoc = (await api('GET', `/api/portal/grants/applications/${appA.id}`, null, rA)).body.documents.find((d) => d.fileName === 'old.pdf');
    r = await api('POST', `/api/portal/grants/applications/${appA.id}/documents/${extraDoc.id}/remove`, {}, rA);
    ok('A document added by mistake is removed from the draft', r.status < 300 && !(await api('GET', `/api/portal/grants/applications/${appA.id}`, null, rA)).body.documents.some((d) => d.fileName === 'old.pdf'));
    r = await api('POST', `/api/portal/grants/applications/${appA.id}/submit`, {}, rA);
    ok('A request above the round\'s largest is refused', r.status === 400 && /10,?000/.test(msg(r)), msg(r));
    await api('POST', `/api/portal/grants/applications/${appA.id}`, { amountRequested: 8000 }, rA);
    r = await api('POST', `/api/portal/grants/applications/${appA.id}/submit`, {}, rA);
    ok('The application is sent, with a receipt reference', r.status < 300 && new RegExp(appA.reference).test(JSON.stringify(r.body)) && (await val(`SELECT status FROM property.cgrant_application WHERE id=$1`, [appA.id])) === 'submitted', msg(r));
    ok('…and its answers went through the Form Builder', !!(await val(`SELECT form_submission_id FROM property.cgrant_application WHERE id=$1`, [appA.id])));
    r = await api('POST', `/api/portal/grants/applications/${appA.id}`, { summary: 'changed' }, rA);
    ok('A sent application can no longer be changed', r.status === 400);
    // A second application, and a third to withdraw.
    r = await api('POST', '/api/portal/grants/applications', { roundId: round.id, organisationId: orgD, projectTitle: 'Netball bibs' }, rD);
    const appD = r.body;
    await api('POST', `/api/portal/grants/applications/${appD.id}`, { summary: 'New bibs and balls.', amountRequested: 4000, categoryId: sport.id, answers: { who_benefits: 'Junior players' } }, rD);
    for (const k of ['insurance', 'budget']) await api('POST', `/api/portal/grants/applications/${appD.id}/documents`, { docType: k, document: { dataBase64: PDF, contentType: 'application/pdf', filename: `${k}.pdf` } }, rD);
    r = await api('POST', `/api/portal/grants/applications/${appD.id}/submit`, {}, rD);
    ok('A second organisation applies', r.status < 300, msg(r));
    r = await api('POST', '/api/portal/grants/applications', { roundId: round.id, organisationId: orgA, projectTitle: 'Second idea' }, rB);
    const appW = r.body;
    r = await api('POST', `/api/portal/grants/applications/${appW.id}/withdraw`, { reason: 'Changed our minds' }, rB);
    ok('An application is withdrawn before the round closes', r.status < 300 && (await val(`SELECT status FROM property.cgrant_application WHERE id=$1`, [appW.id])) === 'withdrawn', msg(r));
    r = await api('GET', '/api/portal/grants', null, rA);
    ok('The organisation\'s applications are listed for each member', r.body.applications.some((a) => a.id === appA.id) && r.body.applications.some((a) => a.id === appW.id));

    /* ---- 4. ASSESSMENT ------------------------------------------------- */
    section('4. Assessment');
    await tdb.query(`UPDATE property.cgrant_round SET closes_at = now() - interval '1 minute' WHERE id=$1`, [round.id]);
    await api('GET', '/api/portal/grants', null, rA);
    r = await api('GET', `/api/community-grants/rounds/${round.id}`, null, gloria);
    ok('The round closes by itself at its closing time', r.body.status === 'closed', r.body.status);
    r = await api('POST', `/api/portal/grants/applications/${appW.id}/withdraw`, {}, rB);
    ok('Nothing is withdrawn once the round has closed', r.status >= 400);
    r = await api('POST', `/api/community-grants/rounds/${round.id}/action`, { action: 'assess' }, gloria);
    ok('Assessment starts', r.status < 300, msg(r));
    r = await api('GET', `/api/community-grants/applications?roundId=${round.id}`, null, robert);
    ok('Staff see the round\'s applications', r.status === 200 && r.body.some((a) => a.id === appA.id) && r.body.some((a) => a.id === appD.id), msg(r));
    r = await api('GET', `/api/community-grants/applications/${appA.id}`, null, robert);
    ok('An application shows its answers, documents and the system eligibility check', r.status === 200 && r.body.answers.who_benefits === 'Young people' && r.body.documents.length === 2 && r.body.precheck?.eligible === true, msg(r));
    r = await api('POST', '/api/community-grants/applications/assign', { applicationIds: [appA.id], userIds: [MAI] }, robert);
    ok('A submitted application must pass eligibility before it is assessed', r.status === 400, msg(r));
    r = await api('POST', `/api/community-grants/applications/${appD.id}/eligibility`, { eligible: false }, robert);
    ok('Marking an application ineligible needs the reason', r.status === 400);
    for (const id of [appA.id, appD.id]) r = await api('POST', `/api/community-grants/applications/${id}/eligibility`, { eligible: true, note: '' }, robert);
    ok('Both applications are confirmed eligible', r.status < 300 && r.body.status === 'eligible', msg(r));
    r = await api('POST', '/api/community-grants/applications/assign', { applicationIds: [appA.id], userIds: [await uid('gloria')] }, robert);
    ok('Only panel members are given applications', r.status === 400, msg(r));
    const tomorrow = new Date(Date.now() + 86400e3).toISOString().slice(0, 10);
    r = await api('POST', '/api/community-grants/applications/assign', { applicationIds: [appA.id, appD.id], userIds: [MAI, NADIA, HELEN], dueDate: tomorrow }, robert);
    ok('Both are given to three assessors, with a due date', r.status < 300 && r.body.assigned === 6, msg(r));
    ok('…and each assessor is told', Number(await val(`SELECT count(*)::int FROM property.staff_notification WHERE user_id=$1 AND link_kind='cgrant_assignment'`, [MAI])) === 2);
    r = await api('POST', '/api/community-grants/reminders/run', {}, gloria);
    ok('A reminder goes to each assessor with work due within two days', r.status < 300 && Number(r.body.reminded) === 6, msg(r));
    r = await api('POST', '/api/community-grants/reminders/run', {}, gloria);
    ok('…once a day, not on every run', r.status < 300 && Number(r.body.reminded) === 0, msg(r));
    r = await api('POST', '/api/community-grants/reminders/run', {}, robert);
    ok('Only a grants administrator runs reminders by hand', r.status === 403);

    r = await api('GET', '/api/me/grant-assessments', null, mai);
    ok('An assessor sees their assessments in My Workspace, with no Community permission', r.status === 200 && r.body.length === 2, msg(r));
    const sA = (who) => api('GET', '/api/me/grant-assessments', null, who).then((x) => x.body.find((s) => s.applicationId === appA.id || s.reference === appA.reference));
    const maiA = await sA(mai), nadiaA = await sA(nadia), helenA = await sA(helen);
    r = await api('GET', `/api/me/grant-assessments/${maiA.id}`, null, mai);
    ok('Before declaring, the assessor sees only who applied, not the application', r.status === 200 && !r.body.application && r.body.organisation === 'Riverside Arts Collective', msg(r));
    r = await api('POST', `/api/me/grant-assessments/${maiA.id}/scores`, { scores: [] }, mai);
    ok('Scores are refused until the declaration is made', r.status === 400);
    r = await api('POST', `/api/me/grant-assessments/${maiA.id}/declare`, { conflict: true }, mai);
    ok('A conflict must be described', r.status === 400);
    r = await api('POST', `/api/me/grant-assessments/${maiA.id}/declare`, { conflict: true, note: 'My sister is the treasurer' }, mai);
    ok('An assessor declares a conflict of interest', r.status < 300 && r.body.status === 'conflict', msg(r));
    r = await api('GET', `/api/me/grant-assessments/${maiA.id}`, null, mai);
    ok('…and can no longer see the application', r.status === 200 && !r.body.application);
    const docA = (await api('GET', `/api/community-grants/applications/${appA.id}`, null, gloria)).body.documents[0];
    r = await api('GET', `/api/me/grant-assessments/${maiA.id}/documents/${docA.id}`, null, mai);
    ok('…or its documents', r.status >= 400);
    r = await api('POST', `/api/me/grant-assessments/${maiA.id}/scores`, { scores: [{ criterionId: round.criteria[0].id, score: 9 }] }, mai);
    ok('…or score it', r.status === 403);
    r = await api('GET', `/api/me/grant-assessments/${nadiaA.id}`, null, mai);
    ok('An assessor cannot open another assessor\'s assignment', r.status === 404);
    r = await api('POST', `/api/me/grant-assessments/${nadiaA.id}/declare`, { conflict: false }, nadia);
    ok('An assessor with no conflict declares so, and the application opens', r.status < 300 && r.body.application?.answers?.who_benefits === 'Young people', msg(r));
    r = await api('GET', `/api/me/grant-assessments/${nadiaA.id}/documents/${docA.id}`, null, nadia);
    ok('…including its documents', r.status === 200 && /PDF/.test(r.text));
    const [c1, c2, c3] = round.criteria.map((c) => c.id);
    r = await api('POST', `/api/me/grant-assessments/${nadiaA.id}/scores`, { scores: [{ criterionId: c1, score: 11 }] }, nadia);
    ok('A score outside the scale is refused', r.status === 400);
    r = await api('POST', `/api/me/grant-assessments/${nadiaA.id}/scores`, { scores: [{ criterionId: c1, score: 9, comment: 'Clear need' }], submit: true }, nadia);
    ok('Submitting before every criterion is scored is refused', r.status === 400 && /1 of 3/.test(msg(r)), msg(r));
    r = await api('POST', `/api/me/grant-assessments/${nadiaA.id}/scores`, { scores: [{ criterionId: c1, score: 8 }, { criterionId: c2, score: 8 }, { criterionId: c3, score: 8, comment: 'Experienced group' }], overallComment: 'Strong', submit: true }, nadia);
    ok('Scores are submitted with comments, and weighted (8, 8, 8 of 10 is 80%)', r.status < 300 && Number(r.body.weightedScore) === 80, msg(r) || JSON.stringify(r.body?.weightedScore));
    r = await api('POST', `/api/me/grant-assessments/${nadiaA.id}/scores`, { scores: [{ criterionId: c1, score: 9, comment: 'On reflection' }], submit: true }, nadia);
    ok('A score can be changed before the decision (weights 2, 1, 1: 9, 8, 8 is 85%)', r.status < 300 && Number(r.body.weightedScore) === 85, JSON.stringify(r.body?.weightedScore));
    await api('POST', `/api/me/grant-assessments/${helenA.id}/declare`, { conflict: false }, helen);
    r = await api('POST', `/api/me/grant-assessments/${helenA.id}/scores`, { scores: [{ criterionId: c1, score: 5 }, { criterionId: c2, score: 6 }, { criterionId: c3, score: 7 }], submit: true }, helen);
    ok('The third assessor scores lower (5, 6, 7 weighted is 57.5%)', r.status < 300 && Number(r.body.weightedScore) === 57.5, JSON.stringify(r.body?.weightedScore));
    r = await api('GET', `/api/community-grants/applications/${appA.id}`, null, robert);
    ok('The application is assessed once every assessor without a conflict has scored', r.body.status === 'assessed' && Number(r.body.averageScore) === 71.25, `${r.body.status} ${r.body.averageScore}`);
    ok('…and the 27.5 point spread is flagged', r.body.spreadFlagged === true && Number(r.body.spread) === 27.5, `${r.body.spread}`);
    r = await api('GET', `/api/community-grants/applications/${appA.id}/score-history`, null, robert);
    ok('Every score and change is kept, with the old and new value', r.status === 200 && r.body.some((h) => Number(h.oldScore) === 8 && Number(h.newScore) === 9 && h.comment === 'On reflection'), msg(r));
    // Application D: all three, close together.
    for (const [tok, sc] of [[mai, 7], [nadia, 8], [helen, 7]]) {
      const s = (await api('GET', '/api/me/grant-assessments', null, tok)).body.find((x) => x.reference === appD.reference);
      await api('POST', `/api/me/grant-assessments/${s.id}/declare`, { conflict: false }, tok);
      r = await api('POST', `/api/me/grant-assessments/${s.id}/scores`, { scores: [{ criterionId: c1, score: sc }, { criterionId: c2, score: sc }, { criterionId: c3, score: sc }], submit: true }, tok);
    }
    r = await api('GET', `/api/community-grants/applications/${appD.id}`, null, robert);
    ok('The second application is scored by all three, with no flag', r.body.status === 'assessed' && r.body.spreadFlagged === false, `${r.body.status} ${r.body.spread}`);

    /* ---- 5. MODERATION AND THE DECISION -------------------------------- */
    section('5. Moderation and the decision');
    r = await api('GET', `/api/community-grants/rounds/${round.id}/moderation`, null, robert);
    ok('The chair sees every score side by side', r.status === 200 && r.body.applications.length === 2, msg(r));
    const mA = r.body.applications.find((a) => a.id === appA.id);
    ok('…the conflicted assessor shows as a conflict and is left out of the average', mA.assessors.some((s) => s.status === 'conflict' && s.weightedScore == null) && Number(mA.averageScore) === 71.25);
    ok('…ranked by score', r.body.applications[0].position === 1 && r.body.applications[1].position === 2);
    r = await api('GET', `/api/community-grants/rounds/${round.id}/moderation`, null, nadia);
    ok('An assessor who is not the chair cannot moderate', r.status === 403);
    r = await api('POST', `/api/community-grants/applications/${appA.id}/moderate`, { moderatedScore: 75 }, robert);
    ok('A moderated score needs a reason', r.status === 400);
    r = await api('POST', `/api/community-grants/applications/${appA.id}/moderate`, { moderatedScore: 75, reason: 'Panel agreed the need is well evidenced' }, robert);
    ok('The chair records a moderated score with the reason', r.status < 300, msg(r));
    ok('…kept in the audit', Number(await val(`SELECT count(*)::int FROM property.cgrant_event WHERE application_id=$1 AND kind='moderated'`, [appA.id])) === 1);
    r = await api('POST', `/api/community-grants/applications/${appA.id}/recommend`, { recommendation: 'partial', amount: 9000 }, robert);
    ok('Part funding must be less than the request', r.status === 400);
    r = await api('POST', `/api/community-grants/applications/${appA.id}/recommend`, { recommendation: 'partial', amount: 6000, note: 'Scaled to the budget' }, robert);
    ok('The panel recommends part funding', r.status < 300, msg(r));
    r = await api('POST', `/api/community-grants/applications/${appD.id}/recommend`, { recommendation: 'fund' }, robert);
    ok('…and funding in full for the other', r.status < 300, msg(r));
    r = await api('GET', `/api/community-grants/rounds/${round.id}/moderation`, null, robert);
    ok('The recommended total is set against the budget and each category', Number(r.body.budget.recommended) === 10000 && r.body.budget.byCategory.some((c) => /Arts/.test(c.name) && Number(c.recommended) === 6000), JSON.stringify(r.body.budget));
    r = await api('POST', `/api/community-grants/rounds/${round.id}/approve`, {}, robert);
    ok('The chair cannot approve as the delegate', r.status === 403);
    r = await api('POST', `/api/community-grants/rounds/${round.id}/resolution`, { resolutionRef: '27/101' }, gloria);
    ok('A council decision needs the meeting and the resolution number', r.status === 400, msg(r));
    r = await api('POST', `/api/community-grants/rounds/${round.id}/approve`, {}, helen);
    ok('The delegate approves the ranked list', r.status < 300 && r.body.approved === 2, msg(r));
    ok('…the round is decided', (await val(`SELECT status FROM property.cgrant_round WHERE id=$1`, [round.id])) === 'decided');
    r = await api('POST', `/api/me/grant-assessments/${helenA.id}/scores`, { scores: [{ criterionId: c1, score: 9 }] }, helen);
    ok('Scores are closed once the decision is made', r.status === 400);
    r = await api('GET', `/api/portal/grants/applications/${appA.id}`, null, rA);
    ok('The applicant sees the approval, never the scores or the assessors', r.status === 200 && /Approved/.test(r.body.statusLabel) && r.body.assignments === undefined && r.body.averageScore === undefined, JSON.stringify(Object.keys(r.body)));

    /* ---- 6. FUNDING ---------------------------------------------------- */
    section('6. Funding');
    r = await api('GET', `/api/community-grants/awards?roundId=${round.id}`, null, robert);
    ok('Each approved application has an award offer', r.status === 200 && r.body.length === 2, msg(r));
    const awA = r.body.find((w) => w.applicationId === appA.id || w.projectTitle === 'Riverside mural');
    ok('…for the amount approved', Number(awA.amount) === 6000);
    r = await api('GET', `/api/community-grants/rounds/${round.id}/budget`, null, robert);
    ok('The budget shows 10,000 committed and 40,000 available', Number(r.body.committed) === 10000 && Number(r.body.available) === 40000, JSON.stringify(r.body));
    r = await api('POST', `/api/community-grants/awards/${awA.id}/terms`, { milestones: [{ name: 'On signing', amount: 3000 }, { name: 'At the halfway point', amount: 2000, requiresReport: true }] }, robert);
    ok('Milestones that do not add up to the award are refused', r.status === 400, msg(r));
    r = await api('POST', `/api/community-grants/awards/${awA.id}/terms`, { milestones: [{ name: 'On signing', amount: 3000 }, { name: 'At the halfway point', amount: 3000, requiresReport: true }], conditions: 'Acknowledge the council on the mural plaque.', acquittalDue: '2027-12-31' }, robert);
    ok('The terms are set: two milestones, conditions and the acquittal date', r.status < 300 && r.body.milestones.length === 2, msg(r));
    r = await api('POST', `/api/portal/grants/awards/${awA.id}/accept`, {}, rA);
    ok('The agreement cannot be accepted before it is issued', r.status === 400);
    r = await api('POST', `/api/community-grants/awards/${awA.id}/issue`, {}, robert);
    ok('The funding agreement is issued', r.status < 300 && !!r.body.agreementIssuedAt, msg(r));
    const ga = await tdb.query(`SELECT g.direction, g.amount FROM property.grant_award g JOIN property.cgrant_award w ON w.grant_award_id=g.id WHERE w.id=$1`, [awA.id]);
    ok('…and the grant is in the Grants register as provided, for 6,000', ga.rows[0]?.direction === 'provided' && Number(ga.rows[0]?.amount) === 6000, JSON.stringify(ga.rows));
    r = await api('GET', `/api/community-grants/awards/${awA.id}/agreement`, null, robert);
    ok('The agreement is drawn from the template with every field merged', r.status === 200 && /Riverside Arts Collective/.test(r.text) && /6,000\.00/.test(r.text) && /mural plaque/.test(r.text) && /51 ?824 ?753 ?556/.test(r.text) && !/\{\{/.test(r.text));
    r = await api('POST', `/api/community-grants/awards/${awA.id}/terms`, { milestones: [{ name: 'All', amount: 6000 }] }, robert);
    ok('The terms are fixed once the agreement is issued', r.status === 400);
    r = await api('POST', `/api/portal/grants/awards/${awA.id}/accept`, {}, rC);
    ok('Another organisation cannot accept it', r.status === 404);
    r = await api('GET', `/api/portal/grants/applications/${appA.id}`, null, rB);
    ok('A member reads the agreement in the app', r.status === 200 && /Riverside Arts Collective/.test(r.body.award.agreementBody || ''));
    r = await api('POST', `/api/portal/grants/awards/${awA.id}/accept`, {}, rB);
    ok('…and accepts it for the organisation', r.status < 300, msg(r));
    const [m1, m2] = (await api('GET', `/api/community-grants/awards/${awA.id}`, null, gloria)).body.milestones;
    r = await api('POST', `/api/community-grants/milestones/${m1.id}/pay`, {}, robert);
    ok('Paying a grant needs the Pay community grants permission', r.status === 403);
    r = await api('POST', `/api/community-grants/milestones/${m2.id}/pay`, {}, gloria);
    ok('Payments are made in order', r.status === 400, msg(r));
    r = await api('POST', `/api/community-grants/milestones/${m1.id}/pay`, {}, gloria);
    ok('The first milestone is paid through Accounts Payable', r.status < 300 && !!r.body.milestones?.find((m) => m.id === m1.id)?.billNumber, msg(r));
    ok('…to the organisation as a supplier', !!(await val(`SELECT ap_creditor_id FROM property.community_organisation WHERE id=$1`, [orgA])));
    r = await api('POST', `/api/community-grants/milestones/${m1.id}/pay`, {}, gloria);
    ok('A milestone is paid once', r.status === 400);
    r = await api('POST', `/api/community-grants/milestones/${m2.id}/pay`, {}, gloria);
    ok('The second milestone waits for an accepted progress report', r.status === 400 && /report/i.test(msg(r)), msg(r));
    r = await api('POST', `/api/portal/grants/awards/${awA.id}/reports`, { kind: 'progress', body: '' }, rA);
    ok('A report needs words', r.status === 400);
    r = await api('POST', `/api/portal/grants/awards/${awA.id}/reports`, { kind: 'progress', body: 'Design approved, wall primed.' }, rA);
    ok('The organisation sends a progress report from the app', r.status < 300, msg(r));
    r = await api('POST', `/api/portal/grants/awards/${awA.id}/reports`, { kind: 'progress', body: 'again' }, rA);
    ok('…one at a time', r.status === 400);
    let rep = (await api('GET', `/api/community-grants/awards/${awA.id}`, null, gloria)).body.reports[0];
    r = await api('POST', `/api/community-grants/reports/${rep.id}/review`, { decision: 'return' }, robert);
    ok('Returning a report needs the reason', r.status === 400);
    r = await api('POST', `/api/community-grants/reports/${rep.id}/review`, { decision: 'accept', note: 'Good progress' }, robert);
    ok('An officer accepts the report', r.status < 300, msg(r));
    r = await api('POST', `/api/community-grants/milestones/${m2.id}/pay`, {}, gloria);
    ok('The second milestone is paid', r.status < 300 && !!r.body.milestones?.find((m) => m.id === m2.id)?.billNumber, msg(r));
    r = await api('POST', `/api/portal/grants/applications/${appA.id}/documents`, { docType: 'receipt', document: { dataBase64: PDF, contentType: 'application/pdf', filename: 'receipts.pdf' } }, rA);
    ok('The organisation adds its receipts to the funded project', r.status < 300, msg(r));
    r = await api('POST', `/api/portal/grants/awards/${awA.id}/reports`, { kind: 'acquittal', body: 'Mural finished. Paint and scaffold hire.', amountSpent: 5200 }, rA);
    ok('…and sends the acquittal, spending 5,200 of the 6,000', r.status < 300, msg(r));
    rep = (await api('GET', `/api/community-grants/awards/${awA.id}`, null, gloria)).body.reports.find((x) => x.kind === 'acquittal');
    r = await api('POST', `/api/community-grants/reports/${rep.id}/review`, { decision: 'accept' }, robert);
    ok('Raising the refund needs the Pay community grants permission', r.status === 403, msg(r));
    r = await api('POST', `/api/community-grants/reports/${rep.id}/review`, { decision: 'accept', note: 'Receipts checked' }, gloria);
    ok('The acquittal is accepted and the 800 unspent is invoiced back through AR', r.status < 300 && (await api('GET', `/api/community-grants/awards/${awA.id}`, null, gloria)).body.reports.some((x) => x.kind === 'acquittal' && Number(x.unspentAmount) === 800 && !!x.refundInvoiceNumber), msg(r));
    ok('…to the organisation as a debtor', !!(await val(`SELECT ar_debtor_id FROM property.community_organisation WHERE id=$1`, [orgA])) && Number(await val(`SELECT total FROM property.ar_invoice WHERE id=(SELECT refund_invoice_id FROM property.cgrant_report WHERE id=$1)`, [rep.id])) === 800);
    ok('The award is acquitted', (await val(`SELECT status FROM property.cgrant_award WHERE id=$1`, [awA.id])) === 'acquitted');
    r = await api('GET', `/api/community-grants/rounds/${round.id}/budget`, null, robert);
    ok('The budget reconciles: 6,000 paid, 800 refunded, a net cost of 5,200, and it agrees with the Grants register and the bills', r.body.paid === 6000 && r.body.refundsRaised === 800 && r.body.netCost === 5200 && r.body.registerPaid === 6000 && r.body.bills === 6000 && r.body.reconciles === true, JSON.stringify(r.body));
    r = await api('GET', `/api/community-grants/journal?roundId=${round.id}`, null, robert);
    ok('The journal lists both payments and the refund for the finance system', r.status === 200 && (r.text.match(/\n/g) || []).length >= 4 && /800\.00/.test(r.text), r.text.slice(0, 200));
    r = await api('GET', `/api/portal/grants/applications/${appA.id}`, null, rA);
    ok('The organisation sees both payments and the refund', r.body.award.milestones.every((m) => m.status === 'paid') && r.body.award.reports.some((x) => !!x.refundInvoiceNumber));
    const awD = (await api('GET', `/api/community-grants/awards?roundId=${round.id}`, null, robert)).body.find((w) => w.id !== awA.id);
    r = await api('POST', `/api/community-grants/awards/${awD.id}/cancel`, { reason: 'Club folded' }, robert);
    ok('Only a grants administrator cancels an award', r.status === 403);
    r = await api('POST', `/api/community-grants/awards/${awD.id}/cancel`, { reason: 'Club folded' }, gloria);
    ok('An award with nothing paid is cancelled, and returns to the budget', r.status < 300 && (await api('GET', `/api/community-grants/rounds/${round.id}/budget`, null, robert)).body.committed === 6000, msg(r));
    r = await api('POST', `/api/community-grants/rounds/${round.id}/action`, { action: 'finalise' }, gloria);
    ok('The round is finalised', r.status < 300, msg(r));

    /* ---- 7. PRIVACY ---------------------------------------------------- */
    section('7. Privacy');
    r = await api('GET', `/api/portal/grants/applications/${appA.id}`, null, rC);
    ok('Another organisation cannot open the application', r.status === 404);
    r = await api('POST', `/api/portal/grants/applications/${appA.id}/documents`, { docType: 'other', document: { dataBase64: PDF, contentType: 'application/pdf', filename: 'x.pdf' } }, rC);
    ok('…or add to it', r.status === 404);
    r = await api('POST', `/api/portal/grants/awards/${awA.id}/reports`, { kind: 'progress', body: 'x' }, rC);
    ok('…or report on its grant', r.status === 404);
    r = await api('GET', '/api/portal/grants', null, rC);
    ok('…or see it in their list', !r.body.applications.some((a) => a.id === appA.id));
    r = await api('POST', `/api/portal/grants/organisations/${orgA}/members`, { email: 'x@example.test' }, rB);
    ok('A member cannot invite others; only the person who manages the organisation can', r.status >= 400);
    const memB = (await api('GET', '/api/portal/grants', null, rA)).body.organisations.find((o) => o.id === orgA).members.find((m) => m.who === emails[1]);
    r = await api('POST', `/api/portal/grants/organisations/${orgA}/members/${memB.id}/remove`, {}, rA);
    ok('The owner removes a member', r.status < 300);
    r = await api('GET', `/api/portal/grants/applications/${appA.id}`, null, rB);
    ok('…who can then no longer see the organisation\'s applications', r.status === 404);
    r = await api('GET', '/api/community-grants/applications', null, rA);
    ok('A resident cannot reach the staff routes', r.status === 401 || r.status === 403);
    r = await api('GET', `/api/me/grant-assessments/${maiA.id}`, null, gloria);
    ok('Even an administrator cannot open somebody else\'s assessment in My Workspace', r.status === 404);

    /* ---- 8. MIGRATION TEMPLATES ---------------------------------------- */
    section('8. Migration templates');
    const plan = (await api('GET', '/api/migration/plan', null, gloria)).body;
    const steps = ['cgrant_programs', 'cgrant_rounds', 'cgrant_applications'].map((k) => (plan.steps || []).find((s) => s.key === k));
    ok('The wizard offers programs, rounds and applications, under Community Engagement, in order', steps.every((s) => s && s.module === 'community') && steps[0].order < steps[1].order && steps[1].order < steps[2].order);
    for (const k of ['cgrant_programs', 'cgrant_rounds', 'cgrant_applications']) {
      const templ = (await api('GET', `/api/migration/template/${k}`, null, gloria)).text;
      const an = (await api('POST', '/api/migration/analyse', { entity: k, sample: templ }, gloria)).body;
      const bad = [...(an.valueMapping || []).flatMap((vm) => (vm.values || []).filter((v) => !v.matched).map((v) => `${vm.field}="${v.value}"`)), ...(an.columns || []).filter((c) => !c.field).map((c) => `unmapped:${c.header}`)];
      ok(`The ${k} template maps every column with values the loader accepts`, bad.length === 0, bad.join(', '));
    }
    async function runBatch(entity, text) {
      const created = await api('POST', '/api/migration/batches', { entity, fileName: `${entity}.csv`, mode: 'commit', options: { dateFormat: 'DD/MM/YYYY' } }, gloria);
      if (created.status >= 400) return { failedToStart: msg(created) };
      const id = created.body.batchId;
      await api('POST', `/api/migration/batches/${id}/chunk`, { seq: 0, content: text }, gloria);
      await api('POST', `/api/migration/batches/${id}/start`, {}, gloria);
      for (let i = 0; i < 240; i++) { const p = (await api('GET', `/api/migration/batches/${id}`, null, gloria)).body; if (['completed', 'partially_completed', 'failed', 'cancelled', 'reverted'].includes(p.status)) return p; await sleep(250); }
      return { status: 'timed-out' };
    }
    let b = await runBatch('cgrant_programs', csv(['Program Code', 'Program Name', 'Description', 'Expense Account'], [['SEG', 'Small Events Grants', 'Grants for street parties', '5610']]));
    ok('A program loads', b.status === 'completed' && !!(await val(`SELECT 1 FROM property.cgrant_program WHERE code='SEG'`)), JSON.stringify(b).slice(0, 300));
    b = await runBatch('cgrant_rounds', csv(['Round Code', 'Program Code', 'Round Name', 'Opens', 'Closes', 'Total Budget', 'Largest Request'], [['SEG2026', 'SEG', 'Small Events 2026', '01/02/2026', '31/03/2026', '10000', '1000'], ['BAD', 'NOPE', 'No program', '01/02/2026', '31/03/2026', '1', '1']]));
    ok('A past round loads as finalised, and a round naming an unknown program is refused by name', b.status === 'partially_completed' && (await val(`SELECT status FROM property.cgrant_round WHERE code='SEG2026'`)) === 'finalised', JSON.stringify(b).slice(0, 300));
    b = await runBatch('cgrant_applications', csv(['Application Reference', 'Round Code', 'Organisation Name', 'Organisation ABN', 'Project Title', 'Amount Requested', 'Status', 'Submitted On', 'Amount Awarded'],
      [['CG-90001', 'SEG2026', 'Riverside Arts Collective', '51824753556', 'Street party', '900', 'completed', '15/02/2026', '800'], ['', 'SEG2026', 'Brand New Group', '', 'Lantern walk', '500', 'declined', '16/02/2026', '']]));
    ok('Applications load as history, matched to an existing organisation by ABN or added', b.status === 'completed' && (await val(`SELECT organisation_id FROM property.cgrant_application WHERE reference='CG-90001'`)) === orgA && !!(await val(`SELECT 1 FROM property.community_organisation WHERE name='Brand New Group' AND source='migration'`)), JSON.stringify(b).slice(0, 300));
    ok('…marked as migrated, with the amount awarded kept and nothing paid again', (await val(`SELECT channel FROM property.cgrant_application WHERE reference='CG-90001'`)) === 'migrated' && Number(await val(`SELECT awarded_amount FROM property.cgrant_application WHERE reference='CG-90001'`)) === 800 && !(await val(`SELECT 1 FROM property.cgrant_award w JOIN property.cgrant_application a ON a.id=w.application_id WHERE a.reference='CG-90001'`)));
    r = await api('POST', '/api/portal/grants/applications', { roundId: round.id, organisationId: orgA }, rA);
    const nextRef = await val(`SELECT meta.next_ref('seq_cgrant_application','CG-',5)`);
    ok('The next reference the app gives is past the migrated ones', Number(String(nextRef).replace('CG-', '')) > 90001, nextRef);
  } catch (e) {
    ok('The community grants check ran to the end', false, String(e && e.stack || e));
  } finally {
    await cleanup(admin);
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
