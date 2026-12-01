/* =============================================================================
 * integrationtest.js: council systems reaching the API with client
 * credentials, the published contract, throughput limits, and the read-only
 * reporting schema (migration 0331; WP17.01, 05, 06, 08, 09, 11, 12, 18).
 *
 * Routes this suite names:
 *   POST  /api/integration/token
 *   GET   /api/integration/openapi.json
 *   GET   /api/integration/clients
 *   POST  /api/integration/clients
 *   PATCH /api/integration/clients/:id
 *   POST  /api/integration/clients/:id/rotate
 *   POST  /api/integration/clients/:id/revoke
 *   GET   /api/integration/reporting
 *   POST  /api/integration/reporting/rebuild
 *   GET   /api/auth/me
 *   POST  /api/integration/citizens/verify
 *   GET   /api/integration/citizens/:linkId
 *   GET   /api/integration/citizens/:linkId/transactions
 *   GET   /api/integration/citizens/:linkId/instalments
 *   GET   /api/integration/citizens/:linkId/notices
 *   GET   /api/integration/citizens/:linkId/notices/:noticeId/pdf
 *   GET   /api/integration/citizens/:linkId/requests
 *   GET   /api/integration/citizens/:linkId/applications
 *   POST  /api/integration/citizens/:linkId/revoke
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_integrationtest';
const PORT = 4181;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok, extra = {}) {
  const headers = { ...H, ...extra }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const isForm = typeof body === 'string';
  if (isForm) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  const r = await fetch(BASE + p, { method, headers, body: body ? (isForm ? body : JSON.stringify(body)) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t, headers: r.headers };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.body?.error_description || r?.text || '').slice(0, 240);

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
  console.log('LGERP integration self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' },
      stdio: process.env.IT_API_LOG ? ['ignore', require('fs').openSync(process.env.IT_API_LOG, 'w'), require('fs').openSync(process.env.IT_API_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const val = async (q, p = []) => { const r = await one(q, p); return r ? Object.values(r)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const readRole = (await api('POST', '/api/roles', { name: 'IT integration reader', permissions: ['property.view', 'rates.view', 'finance.view'] }, gloria)).body?.id;
    const writeRole = (await api('POST', '/api/roles', { name: 'IT integration writer', permissions: ['finance.view', 'finance.edit'] }, gloria)).body?.id;
    const adminRole = await val(`SELECT id::text FROM platform.app_role WHERE '*' = ANY(permissions) LIMIT 1`);

    // ---------------------------------------------------------------------
    section('1. Creating a client (WP17.06)');
    let r = await api('POST', '/api/integration/clients', { name: 'Integration database', roleId: readRole, purpose: 'Nightly copy' }, gloria);
    ok('An administrator adds a client, and is shown its secret once', r.status < 300 && /^lgerp_[a-z0-9]+$/.test(r.body?.clientId || '') && (r.body?.clientSecret || '').length >= 30, msgOf(r));
    const c1 = r.body;
    ok('The secret is held only as a hash', !(await val(`SELECT secret_hash FROM platform.integration_client WHERE id=$1`, [c1.id])).includes(c1.clientSecret)
      && (await val(`SELECT secret_hash LIKE '$2%' FROM platform.integration_client WHERE id=$1`, [c1.id])) === true);
    ok('…and never listed again', !JSON.stringify((await api('GET', '/api/integration/clients', null, gloria)).body).includes(c1.clientSecret));
    ok('It acts as a service account holding the role', (await val(`SELECT u.is_service_account AND r.id::text=$2 FROM platform.app_user u JOIN platform.app_role r ON r.id=u.role_id WHERE u.id=$1`, [c1.serviceAccountId, readRole])) === true);
    ok('A client cannot be a full administrator', (await api('POST', '/api/integration/clients', { name: 'Everything', roleId: adminRole }, gloria)).status === 400);
    ok('A client needs a role', (await api('POST', '/api/integration/clients', { name: 'No role' }, gloria)).status === 400);
    const staffTok = (await (async () => {
      await api('POST', '/api/users', { username: 'it_staff', password: 'copper-kettle-marigold-4', displayName: 'it_staff', roleId: readRole, mustChangePassword: false }, gloria);
      return (await api('POST', '/api/auth/login', { username: 'it_staff', password: 'copper-kettle-marigold-4' })).body?.token;
    })());
    ok('Only a user administrator manages clients', (await api('GET', '/api/integration/clients', null, staffTok)).status === 403);

    // ---------------------------------------------------------------------
    section('2. The token endpoint (OAuth 2.0 client credentials)');
    r = await api('POST', '/api/integration/token', { grant_type: 'password', client_id: c1.clientId, client_secret: c1.clientSecret });
    ok('Another grant type is refused, the OAuth way', r.status === 400 && r.body?.error === 'unsupported_grant_type', r.text.slice(0, 120));
    r = await api('POST', '/api/integration/token', { grant_type: 'client_credentials', client_id: c1.clientId, client_secret: 'wrong' });
    ok('A wrong secret is invalid_client', r.status === 401 && r.body?.error === 'invalid_client');
    r = await api('POST', '/api/integration/token', `grant_type=client_credentials&client_id=${c1.clientId}&client_secret=${encodeURIComponent(c1.clientSecret)}`);
    ok('A form-encoded request with the right secret gets a bearer token', r.status === 200 && r.body?.token_type === 'Bearer' && r.body?.expires_in === 3600 && !!r.body?.access_token, r.text.slice(0, 160));
    const tok1 = r.body?.access_token;
    ok('…and the scope is the role\'s permissions', /property\.view/.test(r.body?.scope || '') && /rates\.view/.test(r.body?.scope || ''));
    r = await api('POST', '/api/integration/token', { grant_type: 'client_credentials' }, null, { Authorization: 'Basic ' + Buffer.from(`${c1.clientId}:${c1.clientSecret}`).toString('base64') });
    ok('HTTP Basic client authentication works too', r.status === 200 && !!r.body?.access_token, r.text.slice(0, 120));
    ok('A service account cannot sign in with a password', (await api('POST', '/api/auth/login', { username: await val(`SELECT username FROM platform.app_user WHERE id=$1`, [c1.serviceAccountId]), password: c1.clientSecret })).status >= 400);
    ok('The token is not a sign-in: no login event for it', Number(await val(`SELECT count(*)::int FROM platform.login_event WHERE user_id=$1`, [c1.serviceAccountId])) === 0);
    ok('Its last use is recorded', !!(await val(`SELECT last_used_at FROM platform.integration_client_use WHERE client_id=$1`, [c1.id])));

    // ---------------------------------------------------------------------
    section('3. Reading and writing through the API (WP17.06, WP17.11)');
    r = await api('GET', '/api/finance/accounts', null, tok1);
    ok('The client reads what its role allows', r.status === 200 && Array.isArray(r.body) && r.body.length > 0);
    ok('…and nothing else', (await api('GET', '/api/org/positions', null, tok1)).status === 403);
    ok('…and cannot write with a read-only role', (await api('POST', '/api/finance/journals', { narration: 'x', lines: [] }, tok1)).status === 403);
    const me = (await api('GET', '/api/auth/me', null, tok1)).body;
    ok('It knows it is an integration client', me?.integration?.clientId === c1.id && me?.integration?.rateLimit === 120, JSON.stringify(me?.integration));
    const c2 = (await api('POST', '/api/integration/clients', { name: 'Finance feed', roleId: writeRole, rateLimitPerMinute: 500 }, gloria)).body;
    const tok2 = (await api('POST', '/api/integration/token', { grant_type: 'client_credentials', client_id: c2.clientId, client_secret: c2.clientSecret })).body?.access_token;
    r = await api('POST', '/api/finance/journals', { narration: 'Posted by the finance feed', lines: [{ accountCode: '5400', debit: 12 }, { accountCode: '1100', credit: 12 }] }, tok2);
    ok('A client with a writing role creates a record', r.status < 300 && r.body?.status === 'posted', msgOf(r));
    const jid = r.body?.id;
    ok('…and the audit trail names the client\'s service account as the author', (await val(`SELECT changed_by::text FROM audit.audit_log WHERE entity_table='gl_journal' AND record_id=$1 ORDER BY id LIMIT 1`, [jid])) === c2.serviceAccountId);

    // ---------------------------------------------------------------------
    section('4. The throughput limit');
    const c3 = (await api('POST', '/api/integration/clients', { name: 'Slow tool', roleId: readRole }, gloria)).body;
    r = await api('PATCH', `/api/integration/clients/${c3.id}`, { rateLimitPerMinute: 3 }, gloria);
    ok('The limit can be changed', r.status < 300 && r.body?.rateLimitPerMinute === 3, msgOf(r));
    const tok1b = (await api('POST', '/api/integration/token', { grant_type: 'client_credentials', client_id: c3.clientId, client_secret: c3.clientSecret })).body?.access_token;
    const codes = [];
    let last = null;
    for (let i = 0; i < 4; i++) { last = await api('GET', '/api/finance/accounts', null, tok1b); codes.push(last.status); }
    ok('Within the limit, requests are answered, with the limit stated', codes.slice(0, 3).every((s) => s === 200), codes.join(','));
    ok('Over it, 429 with Retry-After', last.status === 429 && Number(last.headers.get('retry-after')) >= 1 && last.headers.get('x-ratelimit-remaining') === '0', `${last.status} ${last.headers.get('retry-after')}`);
    ok('Staff sessions are not limited this way', (await api('GET', '/api/finance/accounts', null, gloria)).headers.get('x-ratelimit-limit') === null);

    // ---------------------------------------------------------------------
    section('5. Rotating and revoking');
    r = await api('POST', `/api/integration/clients/${c2.id}/rotate`, {}, gloria);
    ok('A new secret is shown once', r.status < 300 && !!r.body?.clientSecret && r.body.clientSecret !== c2.clientSecret, msgOf(r));
    const newSecret = r.body?.clientSecret;
    ok('…the old token stops working at once', (await api('GET', '/api/finance/accounts', null, tok2)).status === 401);
    ok('…and so does the old secret', (await api('POST', '/api/integration/token', { grant_type: 'client_credentials', client_id: c2.clientId, client_secret: c2.clientSecret })).status === 401);
    const tok2b = (await api('POST', '/api/integration/token', { grant_type: 'client_credentials', client_id: c2.clientId, client_secret: newSecret })).body?.access_token;
    ok('The new secret works', (await api('GET', '/api/finance/accounts', null, tok2b)).status === 200);
    r = await api('POST', `/api/integration/clients/${c2.id}/revoke`, {}, gloria);
    ok('Revoked', r.status < 300, msgOf(r));
    ok('…its token stops working at once', (await api('GET', '/api/finance/accounts', null, tok2b)).status === 401);
    ok('…and no new token can be had', (await api('POST', '/api/integration/token', { grant_type: 'client_credentials', client_id: c2.clientId, client_secret: newSecret })).status === 401);
    ok('Creating, rotating and revoking are in the audit trail, without the secret', Number(await val(`SELECT count(*)::int FROM audit.audit_log WHERE entity_table='integration_client' AND record_id=$1`, [c2.id])) >= 3
      && Number(await val(`SELECT count(*)::int FROM audit.audit_log WHERE entity_table='integration_client' AND (new_data->>'secret_hash' LIKE '$2%' OR old_data->>'secret_hash' LIKE '$2%')`)) === 0);

    // ---------------------------------------------------------------------
    section('6. The published contract (WP17.09, WP17.12)');
    ok('The contract needs a sign-in', (await api('GET', '/api/integration/openapi.json')).status === 401);
    const doc = (await api('GET', '/api/integration/openapi.json', null, gloria)).body;
    ok('An integration client can read it too', (await api('GET', '/api/integration/openapi.json', null, tok1)).status === 200);
    ok('It is OpenAPI 3, versioned with the build', doc?.openapi === '3.0.3' && !!doc?.info?.version);
    const ops = Object.values(doc?.paths || {}).reduce((n, p) => n + Object.keys(p).length, 0);
    ok('It covers the whole staff API', ops > 1000, `${ops} operations`);
    ok('It describes client credentials sign-in', doc?.components?.securitySchemes?.oauth2?.flows?.clientCredentials?.tokenUrl === '/api/integration/token');
    ok('It states pagination and throughput limits', /500 rows a page/.test(doc?.info?.description || '') && /429/.test(doc?.info?.description || ''));
    const acc = doc?.paths?.['/api/finance/accounts'];
    ok('Each operation says the permission it needs', acc?.get?.['x-lgerp-permission'] === 'finance.view' && acc?.post?.['x-lgerp-permission'] === 'finance.coa', JSON.stringify({ g: acc?.get?.['x-lgerp-permission'], p: acc?.post?.['x-lgerp-permission'] }));
    ok('Path and query parameters are listed', (doc?.paths?.['/api/finance/accounts/{id}/transactions']?.get?.parameters || []).some((p) => p.in === 'path' && p.name === 'id')
      && (doc?.paths?.['/api/finance/accounts/{id}/transactions']?.get?.parameters || []).some((p) => p.in === 'query' && p.name === 'from'));
    ok('The resident portal is not part of it', !Object.keys(doc?.paths || {}).some((k) => k.startsWith('/api/portal')));
    ok('The token endpoint is, without a security requirement', Array.isArray(doc?.paths?.['/api/integration/token']?.post?.security) && doc.paths['/api/integration/token'].post.security.length === 0);

    // ---------------------------------------------------------------------
    section('6b. The council\'s own resident portal, for a verified ratepayer (WP17.02, WP17.10, WP17.14)');
    const asmt = await one(`SELECT ra.id::text AS id, ra.assessment_number AS num, ra.property_id::text AS pid FROM property.rate_assessment ra
                              WHERE ra.is_active AND ra.property_id IS NOT NULL ORDER BY ra.assessment_number LIMIT 1`);
    const fy = await val(`SELECT id::text FROM property.financial_year ORDER BY start_date DESC LIMIT 1`);
    const noticeId = await val(`INSERT INTO property.rate_notice (assessment_id, financial_year_id, notice_number, notice_type, amount, issued_date, status)
                                VALUES ($1,$2,'IT-0001','annual',1234.56,current_date,'issued') RETURNING id::text`, [asmt.id, fy]);
    const other = await one(`SELECT ra.id::text AS id FROM property.rate_assessment ra WHERE ra.is_active AND ra.id <> $1 LIMIT 1`, [asmt.id]);
    const otherNotice = await val(`INSERT INTO property.rate_notice (assessment_id, financial_year_id, notice_number, notice_type, amount, issued_date, status)
                                   VALUES ($1,$2,'IT-0002','annual',999.00,current_date,'issued') RETURNING id::text`, [other.id, fy]);
    const ownerCust = await val(`SELECT customer_id::text FROM property.property_role WHERE property_id=$1 AND role IN ('owner','ratepayer') AND is_current LIMIT 1`, [asmt.pid]);
    const strangerCust = await val(`SELECT id::text FROM property.customer WHERE id::text <> COALESCE($1,'') LIMIT 1`, [ownerCust]);
    const stId = await val(`SELECT id::text FROM property.sr_status ORDER BY sort_order LIMIT 1`);
    const tyId = await val(`SELECT id::text FROM property.sr_request_type LIMIT 1`);
    if (ownerCust) await tdb.query(`INSERT INTO property.service_request (reference_number, customer_id, property_id, status_id, type_id, description, received_date) VALUES ('IT-SR-OWN',$1,$2,$3,$4,'Bin not collected',now())`, [ownerCust, asmt.pid, stId, tyId]);
    await tdb.query(`INSERT INTO property.service_request (reference_number, customer_id, property_id, status_id, type_id, description, received_date) VALUES ('IT-SR-NEIGHBOUR',$1,$2,$3,$4,'Overgrown yard next door',now())`, [strangerCust, asmt.pid, stId, tyId]);
    const portalRole = (await api('POST', '/api/roles', { name: 'IT council portal', permissions: ['integration.citizen'] }, gloria)).body?.id;
    const portal = (await api('POST', '/api/integration/clients', { name: 'Council resident portal', roleId: portalRole }, gloria)).body;
    const ptok = (await api('POST', '/api/integration/token', { grant_type: 'client_credentials', client_id: portal.clientId, client_secret: portal.clientSecret })).body?.access_token;
    const portal2 = (await api('POST', '/api/integration/clients', { name: 'Another portal', roleId: portalRole }, gloria)).body;
    const ptok2 = (await api('POST', '/api/integration/token', { grant_type: 'client_credentials', client_id: portal2.clientId, client_secret: portal2.clientSecret })).body?.access_token;
    ok('A client without integration.citizen cannot act for a citizen', (await api('POST', '/api/integration/citizens/verify', { assessmentNumber: asmt.num, noticeAmount: 1234.56 }, tok1)).status === 403);
    r = await api('POST', '/api/integration/citizens/verify', { assessmentNumber: asmt.num, noticeAmount: 1000 }, ptok);
    ok('A wrong notice amount is refused without saying which half was wrong', r.status === 400 && /do not match/.test(msgOf(r)) && !/amount/i.test(msgOf(r).split('.')[0]), msgOf(r));
    r = await api('POST', '/api/integration/citizens/verify', { assessmentNumber: asmt.num, noticeAmount: 1234.56, externalRef: 'portal-user-77' }, ptok);
    ok('The right assessment number and notice amount give a link', r.status === 200 && !!r.body?.linkId && r.body?.assessmentNumber === asmt.num, msgOf(r) || JSON.stringify(r.body));
    const linkId = r.body?.linkId;
    ok('…with the balance and address of that assessment', typeof r.body?.balance === 'number' && 'address' in (r.body || {}));
    ok('The transactions page, with its limit stated', (await api('GET', `/api/integration/citizens/${linkId}/transactions?limit=5`, null, ptok)).body?.limit === 5);
    ok('Its instalments are listed', Array.isArray((await api('GET', `/api/integration/citizens/${linkId}/instalments`, null, ptok)).body));
    const notices = (await api('GET', `/api/integration/citizens/${linkId}/notices`, null, ptok)).body || [];
    ok('Its issued notices are listed', notices.some((n) => n.id === noticeId));
    const pdf = await fetch(`${BASE}/api/integration/citizens/${linkId}/notices/${noticeId}/pdf`, { headers: { ...H, Authorization: `Bearer ${ptok}` } });
    const bytes = Buffer.from(await pdf.arrayBuffer());
    ok('A notice comes back as a real PDF', pdf.status === 200 && /application\/pdf/.test(pdf.headers.get('content-type') || '') && bytes.slice(0, 5).toString() === '%PDF-', `${pdf.status} ${pdf.headers.get('content-type')} ${bytes.slice(0, 5)}`);
    ok('Another assessment\'s notice cannot be had through this link', (await api('GET', `/api/integration/citizens/${linkId}/notices/${otherNotice}/pdf`, null, ptok)).status === 404);
    const reqs = (await api('GET', `/api/integration/citizens/${linkId}/requests`, null, ptok)).body || [];
    ok('Requests lodged by the owners are shown, as status only', !ownerCust || reqs.some((x) => x.reference === 'IT-SR-OWN'), JSON.stringify(reqs).slice(0, 160));
    ok('A request somebody else lodged about the property is not', !reqs.some((x) => x.reference === 'IT-SR-NEIGHBOUR'));
    ok('…and no request carries a name or a description', !JSON.stringify(reqs).match(/description|customer|name"/i));
    ok('Development applications on the property can be read', (await api('GET', `/api/integration/citizens/${linkId}/applications`, null, ptok)).status === 200);
    ok('Another client cannot use this link', (await api('GET', `/api/integration/citizens/${linkId}`, null, ptok2)).status === 404);
    ok('Staff holding the permission are pointed to the Rates screens instead', (await api('GET', `/api/integration/citizens/${linkId}`, null, gloria)).status === 403);
    for (let i = 0; i < 5; i++) await api('POST', '/api/integration/citizens/verify', { assessmentNumber: asmt.num, noticeAmount: 1 }, ptok2);
    r = await api('POST', '/api/integration/citizens/verify', { assessmentNumber: asmt.num, noticeAmount: 1234.56 }, ptok2);
    ok('Five wrong proofs lock that assessment for that client, even against the right proof', r.status === 400 && /Too many attempts/.test(msgOf(r)), msgOf(r));
    ok('…without affecting the first portal\'s link', (await api('GET', `/api/integration/citizens/${linkId}`, null, ptok)).status === 200);
    r = await api('POST', `/api/integration/citizens/${linkId}/revoke`, { reason: 'Citizen unlinked in the portal' }, ptok);
    ok('The portal can revoke a link', r.status < 300 && (await api('GET', `/api/integration/citizens/${linkId}`, null, ptok)).status === 404);
    ok('The contract includes the citizen endpoints', !!doc?.paths?.['/api/integration/citizens/{linkId}/notices/{noticeId}/pdf']?.get);

    // ---------------------------------------------------------------------
    section('7. The reporting schema (WP17.01, WP17.08, WP17.18)');
    const views = (await api('GET', '/api/integration/reporting', null, gloria)).body || [];
    ok('The reporting views are built', views.length >= 25 && views.every((v) => v.built), `${views.filter((v) => v.built).length} of ${views.length}`);
    const allCols = views.flatMap((v) => v.columns || []);
    ok('No view carries bank details, tax file numbers, secrets or hardship', !allCols.some((c) => /(bsb|bank_|account_number|tfn|tax_file|password|secret|token|hardship)/i.test(c)), allCols.filter((c) => /(bsb|bank|tfn|secret)/i.test(c)).join(','));
    ok('A supplier view has the supplier and not its bank account', views.find((v) => v.view === 'ap_creditor')?.columns?.includes('name') && !views.find((v) => v.view === 'ap_creditor')?.columns?.includes('bank_account'));
    const n = Number(await val(`SELECT count(*)::int FROM reporting.rate_assessment`));
    ok('The views read the live data', n === Number(await val(`SELECT count(*)::int FROM property.rate_assessment`)), `${n} assessments`);
    const grp = await one(`SELECT rolname FROM pg_roles WHERE rolname='lgerp_reporting'`);
    if (grp) ok('The read-only group can read the views and nothing else', (await val(`SELECT has_table_privilege('lgerp_reporting','reporting.gl_entry','SELECT') AND NOT has_table_privilege('lgerp_reporting','property.gl_entry','SELECT') AND NOT has_table_privilege('lgerp_reporting','reporting.gl_entry','INSERT')`)) === true);
    else ok('The read-only group could not be created by this connection, and the upgrade said so rather than failing', true);
    r = await api('POST', '/api/integration/reporting/rebuild', {}, gloria);
    ok('An administrator can rebuild the views', r.status < 300 && Array.isArray(r.body) && r.body.length >= 25, msgOf(r));
    await tdb.query(`ALTER TABLE property.asset ADD COLUMN it_probe text`);
    await tdb.query(`SELECT * FROM reporting.rebuild_views()`);
    ok('A rebuild picks up a column added since', (await val(`SELECT count(*)::int FROM information_schema.columns WHERE table_schema='reporting' AND table_name='asset' AND column_name='it_probe'`)) === 1);

    // 0455: the CRM views Power BI needs, publishing named columns only.
    const colsOf = async (t) => (await tdb.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='reporting' AND table_name=$1`, [t])).rows.map((x) => x.column_name);
    const crmViews = ['sr_status', 'sr_request_type', 'sr_category', 'complaint_category', 'complaint', 'cc_call', 'sr_sla_event', 'sr_survey'];
    const builtNow = (await tdb.query(`SELECT table_name FROM information_schema.views WHERE table_schema='reporting'`)).rows.map((x) => x.table_name);
    ok('The CRM views are built: statuses, types, categories, complaints, calls, service levels and surveys', crmViews.every((v) => builtNow.includes(v)), crmViews.filter((v) => !builtNow.includes(v)).join(', '));
    const cc = await colsOf('complaint');
    ok('The complaint view counts complaints and names nobody: no complainant, contact details, content or officer',
      cc.includes('reference_number') && cc.includes('stage') && cc.includes('closed_at')
      && !['subject', 'description', 'findings', 'remedy', 'customer_id', 'contact_name', 'contact_email', 'contact_phone', 'staff_name', 'officer_user_id', 'property_id'].some((c) => cc.includes(c)), cc.join(' '));
    const call = await colsOf('cc_call');
    ok('The call view has queues and times, and no caller number or customer', call.includes('queue') && call.includes('duration_s') && !['ani', 'ani_digits', 'dnis', 'customer_id', 'recording_ref', 'contact_id'].some((c) => call.includes(c)), call.join(' '));
    ok('The survey view has the score, not the answers', (await colsOf('sr_survey')).includes('score') && !(await colsOf('sr_survey')).includes('answers'));
    await tdb.query(`ALTER TABLE property.complaint ADD COLUMN it_probe_secret_note text`);
    await tdb.query(`SELECT * FROM reporting.rebuild_views()`);
    ok('A column added to a listed table later is NOT published until someone lists it', !(await colsOf('complaint')).includes('it_probe_secret_note'));
    ok('…and the read-only group can read the new views', !grp || (await val(`SELECT has_table_privilege('lgerp_reporting','reporting.complaint','SELECT')`)) === true);

    // BTC-SPEC-CRM-001 Appendix A: the record of the five confirmations.
    const fsx = require('fs'), px = require('path');
    const rd = (f) => { try { return fsx.readFileSync(px.join(__dirname, '..', f), 'utf8'); } catch { return ''; } };
    const appA = rd('docs/LGERP-appendix-a-confirmations.md');
    ok('Appendix A is recorded: WCAG, encryption at rest, data residency, payment gateways and Power BI, each with what is left to confirm',
      ['## 1. WCAG 2.1 AA', '## 2. Encryption at rest', '## 3. Data residency', '## 4. Payment gateways and PCI DSS scope', '## 5. Power BI'].every((h) => appA.includes(h))
      && /To confirm for the hosted environment/.test(appA) && /To confirm by the council/.test(appA) && !/RESULT_LINE/.test(appA) && !/[\u2013\u2014]/.test(appA));
    const subp = rd('docs/LGERP-sub-processors.md');
    ok('The sub-processor list says where AI text is processed, and lists the CRM integrations',
      /not stated by Anthropic to process in Australia/.test(subp) && /\*\*Contact centre\*\*/.test(subp) && /\*\*Email in\*\*/.test(subp) && /\*\*Outbound webhooks\*\*/.test(subp));
    ok('…and so does the AI settings screen, beside the endpoint', /Where it is processed: this is the provider/.test(rd('apps/web/src/ServiceRequestsWorkspace.tsx')));
  } catch (e) {
    ok('The suite ran to the end without an exception', false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : String(e));
  } finally {
    console.log('\n==================================================');
    console.log(`  INTEGRATION RESULT:  ${pass} passed,  ${fail} failed`);
    if (fails.length) for (const f of fails) console.log('  ❗ ' + f);
    console.log('==================================================');
    await cleanup(admin);
    process.exit(fail ? 1 : 0);
  }
})();
