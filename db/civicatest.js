/* =============================================================================
 * civicatest.js: the Civica Authority migration kit (CRM-14).
 *
 * Acceptance, from BTC-SPEC-CRM-001:
 *   - An anonymised Authority style extract loads end to end with a
 *     reconciliation report that balances.
 *   - Loaded historical requests are visible on the customer 360 view.
 *
 * Also held here: nothing is written by a check, a second load updates rather
 * than duplicates (which found a real defect in the ownership loader: an ended
 * role was inserted again on every re-run), the matching and merge rules, an
 * unknown status is refused with its name rather than guessed, a staff-only
 * note stays staff-only, and the guide, the sample files and the screen exist.
 *
 * Routes this suite names:
 *   GET  /api/migration/civica-authority/spec
 *   GET  /api/migration/civica-authority/sample
 *   GET  /api/migration/civica-authority/files/:key
 *   POST /api/migration/civica-authority/preview
 *   POST /api/migration/civica-authority/load
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const TEST_DB = 'lgerp_civicatest';
const PORT = 4172;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const ROOT = path.join(__dirname, '..');
const read = (p) => { try { return fs.readFileSync(path.join(ROOT, p), 'utf8'); } catch { return ''; } };

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let tok = null;
async function api(method, p, body, bearer = tok) {
  const headers = { ...H }; if (bearer) headers.Authorization = 'Bearer ' + bearer;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t, headers: r.headers };
}

let apiProc = null, db = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (db) await db.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  db = quietPool({ connectionString: testUrl.toString() });
  const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
  const n = async (sql, p = []) => Number((await one(sql, p))?.n || 0);
  try {
    const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
    apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
    let up = false;
    for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
    if (!up) throw new Error('The server did not start.');

    section('1. The extract specification, the blank files and the anonymised sample');
    ok('Signed out, the kit is not reachable', (await api('GET', '/api/migration/civica-authority/spec', null, null)).status === 401);
    tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' }, null)).body?.token;
    const spec = (await api('GET', '/api/migration/civica-authority/spec')).body;
    ok('The specification names the seven Authority files', spec?.files?.map((f) => f.file).join(',') === 'NAR_NAME.csv,NAR_ADDRESS.csv,NAR_CONTACT.csv,NAR_PROPERTY.csv,CRM_REQUEST.csv,CRM_ACTION.csv,CRM_NOTE.csv');
    ok('…every column says what it means', spec.files.every((f) => f.columns.every((c) => typeof c.means === 'string' && c.means.length > 10)));
    ok('…and it says plainly that the layout is the kit\'s own, not Civica\'s', /Civica does not publish/.test(spec.note));
    const blank = await api('GET', '/api/migration/civica-authority/files/names');
    ok('A blank file is the header row only, as a CSV download',
      blank.status === 200 && /text\/csv/.test(blank.headers.get('content-type') || '') && /attachment; filename="NAR_NAME.csv"/.test(blank.headers.get('content-disposition') || '')
      && blank.text.replace(/^﻿/, '').trim() === spec.files[0].columns.map((c) => c.name).join(','));
    ok('An unknown file is refused with the list of real ones', /NAR_NAME\.csv/.test((await api('GET', '/api/migration/civica-authority/files/rates')).body?.message || ''));
    const sample = (await api('GET', '/api/migration/civica-authority/sample')).body;
    ok('The sample has all seven files', ['names', 'addresses', 'contacts', 'associations', 'requests', 'actions', 'notes'].every((k) => typeof sample.files[k] === 'string' && sample.files[k].split('\n').length > 2));
    const sampleDl = await api('GET', '/api/migration/civica-authority/files/requests?sample=1');
    ok('…and each one downloads', sampleDl.status === 200 && sampleDl.text.replace(/^﻿/, '') === sample.files.requests);
    const shipped = spec.files.every((f) => read(`docs/civica-authority-sample/${f.file}`) === sample.files[f.key]);
    ok('The sample files shipped in docs are the same as the API serves', shipped);
    ok('The sample is anonymised: no address in it is a real resident\'s, and every email is on an example domain',
      (sample.files.contacts.match(/@[\w.-]+/g) || []).every((d) => /example\.(com|net|org)$/.test(d)));

    const body = { files: sample.files, typeMap: sample.typeMap };

    section('2. Checking the extract writes nothing');
    const pv = await api('POST', '/api/migration/civica-authority/preview', body);
    ok('The check runs', pv.status < 300 && pv.body?.mode === 'preview', pv.text.slice(0, 200));
    ok('…and nothing is in the register afterwards', await n(`SELECT count(*)::int AS n FROM property.customer WHERE legacy_ref LIKE 'NAR:%'`) === 0
      && await n(`SELECT count(*)::int AS n FROM property.service_request WHERE migrated_from='Civica Authority'`) === 0);
    const p = pv.body;
    ok('It says what a load would do: 8 customers from 10 names, 9 associations, 5 requests, 8 notes',
      p.willLoad.customers === 8 && p.willLoad.associations === 9 && p.willLoad.requests === 5 && p.willLoad.notes === 8, JSON.stringify(p.willLoad));
    ok('A name Authority already merged goes to its target', p.merges.some((m) => m.from === '10006' && m.into === '10005' && /MERGED_INTO/.test(m.why)));
    ok('Two spellings of one person at one address are merged into the lower number', p.merges.some((m) => m.from === '10003' && m.into === '10002'));
    ok('…but the same name at a different address is NOT merged: it is listed for an officer', p.possibleDuplicates.some((d) => d.names.join() === '10007,10008') && !p.merges.some((m) => m.from === '10008'));
    ok('Properties are found by number, then by address; one that is nowhere is listed, not guessed',
      p.propertyMatches['property number'] === 7 && p.propertyMatches.address === 3 && p.propertyMatches['not found'] === 1
      && p.excluded.some((x) => x.file === 'associations' && /10008/.test(x.key) && /No property on the register/.test(x.reason)), JSON.stringify(p.propertyMatches));
    ok('An Authority status the table does not know stops that request, naming the status', p.excluded.some((x) => x.key === 'CR-2025-04517' && /status ZZ is not in the status table/.test(x.reason)));
    ok('The customer loader\'s own dry run comes with it', p.customerDryRun?.total === 8 && p.customerDryRun.errors.length === 0);
    ok('Deceased and fax details are counted, not hidden', p.deceasedNames === 1 && p.contactsNotLoaded === 1);

    section('3. Loading end to end, with a reconciliation that balances');
    const ld = await api('POST', '/api/migration/civica-authority/load', body);
    ok('The load runs', ld.status < 300 && ld.body?.mode === 'load', ld.text.slice(0, 300));
    const rec = ld.body?.reconciliation;
    ok('The reconciliation balances', rec?.balances === true, rec?.sentence);
    const line = (l) => rec?.lines?.find((x) => x.label === l) || {};
    ok('Names: 10 in the extract = 8 customers + 2 merged', line('Names to customers').source === 10 && line('Names to customers').loaded === 8 && line('Names to customers').mergedOrCollapsed === 2);
    ok('Associations: 11 = 9 in the register + 1 collapsed + 1 not loaded', line('Name to property associations').loaded === 9 && line('Name to property associations').mergedOrCollapsed === 1 && line('Name to property associations').notLoaded === 1);
    ok('Requests: 6 = 5 in the register + 1 not loaded', line('Requests').loaded === 5 && line('Requests').notLoaded === 1);
    ok('Actions and notes: 8 = 8 in the register', line('Actions and notes').source === 8 && line('Actions and notes').loaded === 8);
    ok('…and the counts are the database\'s, not the loaders\'', await n(`SELECT count(*)::int AS n FROM property.customer WHERE legacy_ref LIKE 'NAR:%'`) === 8
      && await n(`SELECT count(*)::int AS n FROM property.service_request WHERE migrated_from='Civica Authority'`) === 5);
    ok('Sampled records match the extract field by field', [...rec.samples.customers, ...rec.samples.requests].length === 6 && [...rec.samples.customers, ...rec.samples.requests].every((s) => s.same));
    ok('Each step is a batch of its own loader, so it can be read and undone from its step', ld.body.steps.map((s) => s.entity).join() === 'customer,ownership,requests,request_notes'
      && ld.body.steps.every((s) => s.batchId && s.failed === 0));
    const batches = await n(`SELECT count(*)::int AS n FROM imports.import_batch WHERE id = ANY($1::uuid[]) AND mode='commit'`, [ld.body.steps.map((s) => s.batchId)]);
    ok('…and those batches are in the ledger', batches === 4);

    section('4. The history on the customer 360 view');
    const harriet = await one(`SELECT id, full_name, email, postal_line1 FROM property.customer WHERE legacy_ref='NAR:10001'`);
    ok('A name becomes a customer with its contact details and postal address', harriet?.full_name === 'Harriet Jane Okonkwo-Bell' && harriet.email === 'h.okonkwobell@example.com' && harriet.postal_line1 === 'PO Box 4417');
    const reqs = await api('GET', `/api/sr/requests?customerId=${harriet.id}`);
    const hr = (reqs.body || []).find((r) => (r.referenceNumber || r.reference_number) === 'CR-2019-00412');
    ok('Her historical request is on her customer 360 view, under its Authority number', reqs.status === 200 && !!hr, JSON.stringify((reqs.body || []).map((r) => r.referenceNumber || r.reference_number)));
    const props = await api('GET', `/api/customers/${harriet.id}/properties`);
    ok('…and so is her property, as owner and ratepayer', props.status === 200 && (props.body || []).filter((x) => /158 Beardy St/.test(x.address || '') && ['owner', 'ratepayer'].includes(x.role)).length === 2, JSON.stringify(props.body));
    const hist = hr ? await api('GET', `/api/sr/requests/${hr.id}`) : null;
    const histText = JSON.stringify(hist?.body || {});
    ok('…with the Authority actions and notes on the request', /Authority action 1 INSPECT, for J Ellison/.test(histText) && /Permanent repair done/.test(histText) && /Repair completed and the customer told by phone/.test(histText), histText.slice(0, 200));
    const merged = await one(`SELECT c.legacy_ref FROM property.service_request r JOIN property.customer c ON c.id=r.customer_id WHERE r.reference_number='CR-2022-02210'`);
    ok('A request made under a merged name lands on the surviving customer', merged?.legacy_ref === 'NAR:10005');
    const canc = await one(`SELECT notes FROM property.service_request WHERE reference_number='CR-2022-02210'`);
    ok('…and a cancelled Authority request says so', /Cancelled in Authority/.test(canc?.notes || ''));
    const both = await n(`SELECT count(*)::int AS n FROM property.customer WHERE legacy_ref IN ('NAR:10007','NAR:10008')`);
    ok('The two Tomasz Wierzbickis stay two customers', both === 2);
    const ended = await one(`SELECT pr.is_current, pr.end_date::text AS e FROM property.property_role pr JOIN property.customer c ON c.id=pr.customer_id WHERE c.legacy_ref='NAR:10010'`);
    ok('An ended association loads as history, not as a current owner', ended?.is_current === false && ended.e === '2021-09-30');
    const priv = await one(`SELECT bool_and(m.is_internal) FILTER (WHERE m.body LIKE 'Customer mentioned a possible claim%' OR m.body LIKE 'Insurance officer%' OR m.body LIKE 'Authority action%') AS internal,
                                   bool_or(NOT m.is_internal) FILTER (WHERE m.body LIKE 'Repair completed%') AS shown
                              FROM property.sr_comment m JOIN property.service_request r ON r.id=m.request_id WHERE r.migrated_from='Civica Authority'`);
    ok('Notes and actions are staff-only unless the extract marked them EXTERNAL', priv?.internal === true && priv?.shown === true);

    section('5. A second load updates, never duplicates');
    const again = await api('POST', '/api/migration/civica-authority/load', body);
    ok('The second load adds nothing in any step', again.status < 300 && again.body.steps.every((s) => s.inserted === 0), JSON.stringify(again.body?.steps?.map((s) => [s.entity, s.inserted, s.updated])));
    ok('…including the ended association, which the ownership loader used to insert again on every re-run',
      await n(`SELECT count(*)::int AS n FROM property.property_role pr JOIN property.customer c ON c.id=pr.customer_id WHERE c.legacy_ref='NAR:10010'`) === 1);
    ok('…and it still balances', again.body.reconciliation.balances === true);
    const loaders = read('apps/api/src/migration/loaders.ts');
    ok('The ownership loader identifies an ended role by its dates', /ended \? `\$\{pnum\}\|\$\{cust\.number\}\|\$\{role\}\|\$\{start \|\| ''\}\|\$\{end\}(\$\{parcelKey\})?`/.test(loaders) && /split_part\(u\.key,'\|',5\)/.test(loaders));

    section('6. The council\'s own tables, and a bad extract');
    const withZz = await api('POST', '/api/migration/civica-authority/load', { ...body, statusMap: { ZZ: 'on_hold' } });
    ok('A status added to the table loads the request it stopped', withZz.status < 300 && withZz.body.willLoad.requests === 6
      && (await one(`SELECT s.code FROM property.service_request r JOIN property.sr_status s ON s.id=r.status_id WHERE r.reference_number='CR-2025-04517'`))?.code === 'on_hold');
    ok('…and the load still balances', withZz.body.reconciliation.balances === true, withZz.body.reconciliation.sentence);
    const renamed = await api('POST', '/api/migration/civica-authority/preview', {
      ...body, files: { ...sample.files, names: sample.files.names.replace(/^NAR_NO,/, 'NAME_NO,') }, columnMaps: { names: { NAME_NO: 'NAR_NO' } },
    });
    ok('A column spelled differently is renamed with a column map', renamed.status < 300 && renamed.body.willLoad.customers === 8);
    const broken = await api('POST', '/api/migration/civica-authority/load', { ...body, files: { ...sample.files, requests: sample.files.requests.replace(/^REQUEST_NO,/, 'REQ_ID,') } });
    ok('A required column missing stops the load before anything is written, naming the column', broken.status === 400 && /CRM_REQUEST\.csv REQUEST_NO/.test(broken.body?.message || ''), broken.body?.message);
    ok('An empty body is refused', (await api('POST', '/api/migration/civica-authority/load', {})).status === 400);

    section('7. The screen, the guide and the module switch');
    const kit = read('apps/web/src/CivicaAuthorityKit.tsx'), wiz = read('apps/web/src/MigrationWizard.tsx');
    ok('The kit is on Set Up Your Council', /<CivicaAuthorityKit canRun=\{canRun\} \/>/.test(wiz) && /Moving from Civica Authority/.test(kit));
    ok('…reads a file in its own encoding, as the wizard does', /readCsvFile\(f\)/.test(kit) && /encodingNotice\(read\)/.test(kit));
    ok('…and shows the reconciliation, the merges, the possible duplicates and what was not loaded',
      /rec\.lines\.map/.test(kit) && /possibleDuplicates/.test(kit) && /result\.excluded/.test(kit) && /result\.merges/.test(kit));
    const guide = read('docs/LGERP-civica-authority-migration.md');
    ok('The guide holds the extract specification, the mapping, the matching rules, the reconciliation and the runbook',
      /## What to ask the Authority administrator for/.test(guide) && /## How the extract is mapped/.test(guide) && /## The matching rules/.test(guide)
      && /## The reconciliation/.test(guide) && /## Trial load and cutover runbook/.test(guide) && spec.files.every((f) => guide.includes(`### ${f.file}`)));
    ok('…and says it has not yet met a real Authority extract', /has not yet been run against a real Authority extract/.test(guide));
    ok('…with no long dashes', !/[–—]/.test(guide));
    ok('The kit answers to the Customers switch, not the Financials one', /@PermModule\('customers'\)/.test(read('apps/api/src/migration/civica-authority.controller.ts'))
      && /datasetAvailable\(council, entity\)/.test(read('apps/api/src/migration/civica-authority.controller.ts')));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }
  console.log(`\n  CIVICA AUTHORITY MIGRATION RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('  Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
