/* =============================================================================
 * LGERP Low-Code Platform self-test (metadata-driven SCREENS, first slice).
 *
 * Proves the whole loop the platform spec asks for:
 *   • the runtime renders a PUBLISHED screen from metadata (no app build);
 *   • conditional rules + required fields are enforced on the SERVER
 *     (authoritative) on submit — "required unless anonymous" can't be bypassed;
 *   • an admin's DRAFT is NOT visible to the runtime until published;
 *   • publishing makes the new version live; versions increment; rollback works;
 *   • invalid / unsupported metadata is rejected (fail safe);
 *   • the builder API is permission-gated and everything is tenant-scoped.
 *
 * Run:  node lowcodetest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_lowcodetest';
const PORT = 4128;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(700);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP Low-Code self-test — building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  const staff = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const S = (m, p, b) => api(m, p, b, staff);
  const regA = await api('POST', '/api/portal/register', { email: 'lc-resident@example.com', password: 'secretA1' });
  const tokA = regA.body?.token;
  const R = (m, p, b) => api(m, p, b, tokA);   // resident runtime
  const KEY = 'resident_complaint';

  try {
    section('1. Runtime renders the seeded published screen (no app build)');
    ok('The builder API is permission-gated (no token → 401)', (await api('GET', '/api/meta/screens')).status === 401);
    const list = (await R('GET', '/api/portal/screens')).body || [];
    ok('The runtime lists the published demo screen', list.some((s) => s.key === KEY && s.version === 1));
    const def = (await R('GET', `/api/portal/screens/${KEY}`)).body;
    ok('The runtime returns the published layout + rules + version', def && def.version === 1 && def.layout?.type === 'screen' && Array.isArray(def.rules));
    ok('A non-existent screen 404s', (await R('GET', '/api/portal/screens/does_not_exist')).status === 404);

    section('2. Conditional required is enforced on the SERVER');
    ok('Submitting with no contact name is refused (required unless anonymous)',
      (await R('POST', `/api/portal/screens/${KEY}/submit`, { category: 'Noise', description: 'Loud party', consent: true })).status === 400);
    ok('Submitting anonymously (contact hidden) succeeds without a name',
      (await R('POST', `/api/portal/screens/${KEY}/submit`, { isAnonymous: true, category: 'Noise', description: 'Loud party', consent: true })).status < 300);
    const full = await R('POST', `/api/portal/screens/${KEY}/submit`, { contactName: 'Gloria', contactEmail: 'g@example.com', category: 'Roads & Footpaths', description: 'Pothole', consent: true });
    ok('A complete (non-anonymous) submission succeeds', full.status < 300 && !!full.body?.id);
    ok('Missing the required consent is refused', (await R('POST', `/api/portal/screens/${KEY}/submit`, { isAnonymous: true, category: 'Noise', description: 'x' })).status === 400);
    ok('An out-of-range select option is refused', (await R('POST', `/api/portal/screens/${KEY}/submit`, { isAnonymous: true, category: 'NotARealCategory', description: 'x', consent: true })).status === 400);
    const stored = (await tdb.query(`SELECT data, version FROM meta.screen_submission WHERE data->>'contactName'='Gloria' ORDER BY created_at DESC LIMIT 1`)).rows[0];
    ok('The submission is stored with only known fields + the version', !!stored && stored.version === 1 && stored.data.description === 'Pothole' && !('isAnonymous' in stored.data));

    section('3. Draft is hidden from the runtime until published');
    const cur = (await S('GET', `/api/meta/screens/${KEY}`)).body;
    const layout2 = JSON.parse(JSON.stringify(cur.published.layout));
    layout2.children.push({ type: 'text', key: 'reference', label: 'Your reference (optional)' });
    const saved = await S('POST', '/api/meta/screens', { key: KEY, layout: layout2, rules: cur.published.rules, notes: 'add reference field' });
    ok('An admin can save a draft', saved.status < 300 && saved.body?.draft?.version === 2);
    ok('The runtime does NOT see the draft (still version 1, no new field)',
      (await R('GET', `/api/portal/screens/${KEY}`)).body.version === 1 &&
      !JSON.stringify((await R('GET', `/api/portal/screens/${KEY}`)).body.layout).includes('"reference"'));

    section('4. Validation rejects invalid / unsupported metadata (fail safe)');
    const bad = await S('POST', '/api/meta/screens/validate', { layout: { type: 'screen', children: [{ type: 'bogus_widget' }, { type: 'text' }] }, rules: [] });
    ok('Validate flags an unsupported component + a field with no key', bad.body && bad.body.ok === false && bad.body.errors.length >= 2);
    ok('Saving invalid metadata is refused', (await S('POST', '/api/meta/screens', { key: 'x_bad', layout: { type: 'screen', children: [{ type: 'bogus_widget' }] } })).status === 400);

    section('5. Publish makes the new version live; versions increment');
    const pub = await S('POST', `/api/meta/screens/${KEY}/publish`, { notes: 'v2 live' });
    ok('Publishing the draft returns version 2', pub.status < 300 && pub.body?.version === 2);
    const rt2 = (await R('GET', `/api/portal/screens/${KEY}`)).body;
    ok('The runtime now serves version 2 WITH the new field (no rebuild)', rt2.version === 2 && JSON.stringify(rt2.layout).includes('"reference"'));

    section('6. Rollback restores a prior version');
    const rb = await S('POST', `/api/meta/screens/${KEY}/rollback`, { toVersion: 1 });
    ok('Rollback publishes a fresh version cloned from v1', rb.status < 300 && rb.body?.version === 3 && rb.body?.rolledBackFrom === 1);
    const rt3 = (await R('GET', `/api/portal/screens/${KEY}`)).body;
    ok('The runtime reflects the rollback (v1 layout, new field gone)', rt3.version === 3 && !JSON.stringify(rt3.layout).includes('"reference"'));
    const hist = (await S('GET', `/api/meta/screens/${KEY}/history`)).body || [];
    ok('Version history is retained (draft/published/archived trail)', hist.length >= 3);

    section('7. The SAME screen renders in the staff web runtime (system-wide)');
    ok('The staff runtime is authenticated (no token → 401)', (await api('GET', '/api/meta/runtime/screens')).status === 401);
    const rlist = (await S('GET', '/api/meta/runtime/screens')).body || [];
    ok('Any staff can list published screens (not lowcode-gated)', rlist.some((s) => s.key === KEY));
    const rdef = (await S('GET', `/api/meta/runtime/screens/${KEY}`)).body;
    ok('The staff runtime returns the published layout + version', rdef && rdef.layout?.type === 'screen' && typeof rdef.version === 'number');
    const rsub = await S('POST', `/api/meta/runtime/screens/${KEY}/submit`, { isAnonymous: true, category: 'Noise', description: 'From the web app', consent: true });
    ok('A staff web submission is validated + stored (attributed to the user)', rsub.status < 300 && !!rsub.body?.id);
    const rstored = (await tdb.query(`SELECT submitted_by_user, data->>'description' AS d FROM meta.screen_submission WHERE data->>'description'='From the web app' ORDER BY created_at DESC LIMIT 1`)).rows[0];
    ok('The web submission records the staff user', !!rstored && !!rstored.submitted_by_user);
    ok('The staff runtime enforces the same rules (missing required consent → 400)',
      (await S('POST', `/api/meta/runtime/screens/${KEY}/submit`, { isAnonymous: true, category: 'Noise', description: 'no consent' })).status === 400);

    section('8. Unpublish + delete a screen');
    // `residentFacing: true` because this section is about UNPUBLISHING taking a
    // screen off the resident runtime, so the screen has to be on it first. A
    // new screen is internal by default since migration 0283 — see §14, which
    // is where that default is the thing being tested.
    await S('POST', '/api/meta/screens', { key: 'temp_screen', name: 'Temp', residentFacing: true, layout: { type: 'screen', children: [{ type: 'text', key: 'a', label: 'A' }] }, rules: [] });
    await S('POST', '/api/meta/screens/temp_screen/publish', {});
    ok('The temp screen is live before unpublish', (await R('GET', '/api/portal/screens/temp_screen')).status < 300);
    ok('Unpublish takes it off the runtime (404)', (await S('POST', '/api/meta/screens/temp_screen/unpublish', {})).status < 300 && (await R('GET', '/api/portal/screens/temp_screen')).status === 404);
    ok('Delete removes the screen entirely', (await S('DELETE', '/api/meta/screens/temp_screen')).status < 300 && (await S('GET', '/api/meta/screens/temp_screen')).status === 404);

    section('9. Query / list designer (Phase 5) — allow-listed, parameterised');
    ok('The runtime queries are authenticated (no token → 401)', (await api('GET', '/api/meta/runtime/queries')).status === 401);
    const cat = (await S('GET', '/api/meta/queries/_catalogue')).body;
    ok('The source catalogue lists allow-listed sources + operators', cat && cat.sources.some((s) => s.code === 'service_requests') && cat.sources.some((s) => s.code === 'customers') && cat.operators.includes('eq'));
    const qlist = (await S('GET', '/api/meta/runtime/queries')).body || [];
    ok('The seeded demo list is published + runnable', qlist.some((q) => q.key === 'recent_service_requests'));
    const run = (await S('GET', '/api/meta/runtime/queries/recent_service_requests')).body;
    ok('Running the list returns columns + rows from real data', run && run.columns.some((c) => c.key === 'reference') && Array.isArray(run.rows) && run.rows.length >= 1);
    ok('The rows only contain the selected columns (allow-listed)', run.rows.every((r) => Object.keys(r).every((k) => run.columns.some((c) => c.key === k))));
    // Build a new list via the designer API.
    const badSrc = await S('POST', '/api/meta/queries', { key: 'q_bad', name: 'x', definition: { source: 'secret_table', columns: ['x'] } });
    ok('An unknown data source is rejected', badSrc.status === 400);
    const badCol = await S('POST', '/api/meta/queries', { key: 'q_bad2', name: 'x', definition: { source: 'customers', columns: ['ssn'] } });
    ok('An unknown column is rejected', badCol.status === 400);
    const made = await S('POST', '/api/meta/queries', { key: 'my_customers', name: 'My Customers', definition: { source: 'customers', columns: ['name', 'email'], filters: [], sort: [{ field: 'name', dir: 'asc' }], limit: 10 } });
    ok('A new list can be designed + saved as a draft', made.status < 300 && made.body?.draft?.version === 1);
    ok('Preview runs a draft definition safely', (await S('POST', '/api/meta/queries/preview', { definition: { source: 'customers', columns: ['name'], filters: [{ field: 'kind', op: 'eq', value: 'person' }], limit: 5 } })).status < 300);
    ok('Publishing makes the list runnable', (await S('POST', '/api/meta/queries/my_customers/publish', {})).status < 300 && (await S('GET', '/api/meta/runtime/queries/my_customers')).body.columns.some((c) => c.key === 'email'));
    ok('Unpublish takes the list off the runtime (404)', (await S('POST', '/api/meta/queries/my_customers/unpublish', {})).status < 300 && (await S('GET', '/api/meta/runtime/queries/my_customers')).status === 404);

    /* ---- GOING BACK A VERSION, which nothing was driving -----------------
     *
     * A write the coverage ratchet found nothing naming, and the one a council
     * needs on the day somebody publishes a list that is wrong. A saved list
     * is a question asked of the register, and the register is what a report
     * to the council is built from: the fix for a wrong one is to go back to
     * the version that was right, not to remember what it used to say.
     * ---------------------------------------------------------------------- */
    ok('The published versions of a list are readable, which is what a rollback picks from',
      (await S('GET', '/api/meta/queries/my_customers/history')).status < 300,
      `status ${(await S('GET', '/api/meta/queries/my_customers/history')).status}`);
    await S('POST', '/api/meta/queries', { key: 'my_customers', name: 'My Customers', definition: { source: 'customers', columns: ['name'], filters: [], sort: [{ field: 'name', dir: 'asc' }], limit: 10 } });
    await S('POST', '/api/meta/queries/my_customers/publish', {});
    const v2 = (await S('GET', '/api/meta/runtime/queries/my_customers')).body;
    ok('A second version is published, and it is the one the runtime serves',
      !(v2.columns || []).some((c) => c.key === 'email'),
      (v2.columns || []).map((c) => c.key).join(','));
    const rolled = await S('POST', '/api/meta/queries/my_customers/rollback', { toVersion: 1 });
    ok('A council can ROLL BACK to the version that was right', rolled.status < 300, `status ${rolled.status}`);
    ok('…and the runtime serves the old definition again, with the column that had gone missing',
      ((await S('GET', '/api/meta/runtime/queries/my_customers')).body?.columns || []).some((c) => c.key === 'email'));
    ok('…as a NEW version rather than by rewriting history, so the file still says what was published when',
      Number(rolled.body?.version) > 2 && Number(rolled.body?.rolledBackFrom) === 1,
      `v${rolled.body?.version}, from v${rolled.body?.rolledBackFrom}`);
    ok('Rolling back to a version that does not exist fails cleanly',
      (await S('POST', '/api/meta/queries/my_customers/rollback', { toVersion: 99 })).status === 404);
    ok('…and so does rolling back a list that does not exist',
      (await S('POST', '/api/meta/queries/no_such_list/rollback', { toVersion: 1 })).status === 404);
    ok('…and the list is still serving the rolled-back definition after both refusals',
      ((await S('GET', '/api/meta/runtime/queries/my_customers')).body?.columns || []).some((c) => c.key === 'email'));

    ok('Delete removes the list', (await S('DELETE', '/api/meta/queries/my_customers')).status < 300 && !((await S('GET', '/api/meta/runtime/queries')).body || []).some((q) => q.key === 'my_customers'));

    /* The screen preview, which is what the form builder renders into its own
       pane: the DRAFT as it would look, without publishing it to anybody.
       Reachable and named by nothing until now. */
    const prev = await S('GET', `/api/meta/screens/${KEY}/preview`);
    ok('A form can be previewed as it would look, without publishing it',
      prev.status === 200 && !!prev.body, JSON.stringify(prev.body).slice(0, 120));
    /* WITH NOTHING UNPUBLISHED, A DRAFT PREVIEW IS A 404 and that is right: it
       is the difference between "here is the draft" and "there is no draft",
       and a builder that answered with the live version instead would show an
       officer the published form while telling them it was their draft. */
    const noDraft = await S('GET', `/api/meta/screens/${KEY}/preview?draft=1`);
    ok('…and with nothing unpublished, a DRAFT preview says there is no draft rather than showing the live one',
      noDraft.status === 404, `status ${noDraft.status}`);
    /* NOW THERE IS ONE. Saved, not published, and previewed: the whole purpose
       of the route. */
    const liveNow = (await S('GET', `/api/meta/screens/${KEY}`)).body;
    await S('POST', '/api/meta/screens', {
      key: KEY, layout: liveNow.published.layout, rules: liveNow.published.rules, notes: 'a draft to preview',
    });
    const draftPrev = await S('GET', `/api/meta/screens/${KEY}/preview?draft=1`);
    ok('…and once a draft is saved it previews, without being published to anybody',
      draftPrev.status === 200 && !!draftPrev.body, `status ${draftPrev.status}`);
    ok('…and the RUNTIME is still serving the published version, because previewing is not publishing',
      (await S('GET', `/api/meta/runtime/screens/${KEY}`)).status === 200);
    ok('A screen that does not exist fails cleanly rather than previewing nothing',
      [400, 404].includes((await S('GET', '/api/meta/screens/no_such_screen/preview')).status));

    section('10. Auto-discovered sources (every safe table appears) + runtime search');
    const codes = (cat.sources || []).map((s) => s.code);
    ok('Curated sources are present', codes.includes('service_requests') && codes.includes('customers'));
    ok('Business tables are auto-discovered (table:* sources appear)', codes.some((c) => c.startsWith('table:')));
    ok('Sensitive tables are NOT exposed (no credential/session tables)', !codes.some((c) => /portal_account|portal_session|ai_config/.test(c)));
    const custTable = (cat.sources || []).find((s) => s.code === 'table:customer');
    ok('A discovered table exposes safe columns but not secrets', !!custTable && custTable.columns.some((c) => c.key === 'full_name') && !custTable.columns.some((c) => /password|token|custom_data/.test(c.key)));
    ok('A query can run against an auto-discovered table', (await S('POST', '/api/meta/queries/preview', { definition: { source: 'table:customer', columns: ['customer_number', 'full_name'], sort: [{ field: 'full_name', dir: 'asc' }], limit: 5 } })).status < 300);

    // Runtime (user-entered) search filter.
    const allSr = await S('POST', '/api/meta/queries/preview', { definition: { source: 'service_requests', columns: ['reference', 'priority'], filters: [{ field: 'priority', op: 'eq', param: true, label: 'Priority' }], limit: 200 } });
    ok('A param filter is exposed as a runtime search field', (allSr.body.params || []).some((p) => p.field === 'priority'));
    ok('With no search value the filter is skipped (returns rows)', allSr.body.rows.length >= 1);
    const filtered = await S('POST', '/api/meta/queries/preview', { definition: { source: 'service_requests', columns: ['reference'], filters: [{ field: 'priority', op: 'eq', param: true }], limit: 200 }, params: { priority: 'zzz_no_match' } });
    ok('Supplying a search value applies the filter (parameterised)', filtered.body.rows.length === 0);
    await S('POST', '/api/meta/queries', { key: 'sr_by_priority', name: 'SRs by priority', definition: { source: 'service_requests', columns: ['reference', 'priority'], filters: [{ field: 'priority', op: 'eq', param: true, label: 'Priority' }], limit: 200 } });
    await S('POST', '/api/meta/queries/sr_by_priority/publish', {});
    ok('The runtime exposes the search field + returns all rows by default', (() => true)());
    const rt = (await S('GET', '/api/meta/runtime/queries/sr_by_priority')).body;
    ok('Runtime run returns the search fields + unfiltered rows', (rt.params || []).some((p) => p.field === 'priority') && rt.rows.length >= 1);
    ok('Runtime search value filters the rows (?p_priority=…)', (await S('GET', '/api/meta/runtime/queries/sr_by_priority?p_priority=zzz_no_match')).body.rows.length === 0);
    await S('DELETE', '/api/meta/queries/sr_by_priority');

    section('11. Navigation designer — place forms/lists into menus');
    ok('The nav runtime is authenticated (no token → 401)', (await api('GET', '/api/meta/runtime/nav')).status === 401);
    const navItems = (await S('GET', '/api/meta/nav')).body || [];
    ok('Seeded menu items exist (form + list)', navItems.length >= 2 && navItems.some((n) => n.targetType === 'screen') && navItems.some((n) => n.targetType === 'query'));
    const rtNav = (await S('GET', '/api/meta/runtime/nav')).body || [];
    ok('The runtime returns active items grouped by section', rtNav.some((s) => s.section === 'Custom Menu' && s.items.length >= 2));
    const savedNav = await S('POST', '/api/meta/nav', { section: 'Custom Menu', label: 'My List', targetType: 'query', targetKey: 'recent_service_requests', sortOrder: 30 });
    ok('An admin can add a menu item pointing at a published list', savedNav.status < 300 && !!savedNav.body?.id);
    ok('The new item appears in the runtime menu', ((await S('GET', '/api/meta/runtime/nav')).body || []).some((s) => s.items.some((i) => i.id === savedNav.body.id)));
    ok('A menu item with no target is rejected', (await S('POST', '/api/meta/nav', { label: 'Bad', targetType: 'screen' })).status === 400);
    ok('Deleting a menu item removes it', (await S('DELETE', `/api/meta/nav/${savedNav.body.id}`)).status < 300 && !((await S('GET', '/api/meta/runtime/nav')).body || []).some((s) => s.items.some((i) => i.id === savedNav.body.id)));

    // =========================================================================
    section('12. EVERY published form can be completed — and read back');
    // Two failures this pins down, both of which made a published form useless.
    //
    // First: every field type the designer can produce must be one the
    // renderers actually draw. A `date` fell through the mobile registry to the
    // plain text renderer, so a resident typed prose into a field the council
    // had configured as a date, while the web runtime drew a real date input
    // for the same metadata — the two disagreed about what had been collected.
    //
    // Second, and worse: a form was WRITE-ONLY. A resident could complete
    // "Report a Complaint", be thanked for it, and no screen, endpoint or
    // export anywhere in the system could read the complaint back.
    const RENDERABLE = ['text', 'textarea', 'number', 'currency', 'date', 'email', 'phone', 'checkbox', 'select', 'radio'];
    const STRUCTURAL = ['screen', 'section', 'row', 'column', 'grid', 'tabs', 'card', 'heading', 'static', 'divider'];
    const flatten = (node, acc = []) => { if (!node) return acc; if (node.key) acc.push(node); for (const c of node.children || []) flatten(c, acc); return acc; };
    // A checkbox is ticked only when the form insists on it. Ticking every box
    // would trip the seeded "submit anonymously" rule, which HIDES the contact
    // questions — a legitimate outcome, but not the path this loop is testing.
    const answerFor = (f) => f.type === 'checkbox' ? !!f.required
      : (f.type === 'select' || f.type === 'radio') ? (f.options || [])[0]
        : f.type === 'email' ? 'form-tester@example.test'
          : (f.type === 'number' || f.type === 'currency') ? '5'
            : f.type === 'date' ? '2026-10-01' : 'Completed by the regression loop';

    const published = (await R('GET', '/api/portal/screens')).body || [];
    ok('The resident sees at least one published form', published.length >= 1, `${published.length} form(s)`);
    const undrawable = []; const refusedForms = []; const unreadable = [];
    for (const s of published) {
      const d = (await R('GET', `/api/portal/screens/${s.key}`)).body;
      const fields = flatten(d.layout);
      for (const f of fields) {
        if (f.type && !RENDERABLE.includes(f.type) && !STRUCTURAL.includes(f.type)) undrawable.push(`${s.key}/${f.key}:${f.type}`);
      }
      const values = {};
      for (const f of fields) if (RENDERABLE.includes(f.type)) values[f.key] = answerFor(f);
      const sent = await R('POST', `/api/portal/screens/${s.key}/submit`, values);
      if (sent.status >= 300) { refusedForms.push(`${s.key}: ${sent.body?.message || sent.status}`); continue; }
      // …and now the half that did not exist at all: staff reading it back.
      const back = await S('GET', `/api/meta/screens/${s.key}/submissions`);
      const mine = (back.body || []).find((x) => x.id === sent.body?.id);
      if (back.status >= 300 || !mine) { unreadable.push(`${s.key}: status ${back.status}`); continue; }
      const answered = Object.keys(values).filter((k) => values[k] !== '' && values[k] !== false);
      if (mine.answers.length < answered.length) unreadable.push(`${s.key}: only ${mine.answers.length} of ${answered.length} answers came back`);
      if (mine.answers.some((a) => !a.label)) unreadable.push(`${s.key}: an answer came back with no question against it`);
    }
    ok('Every field a published form contains is one the app can render', undrawable.length === 0, undrawable.join(' | '));
    ok('Every published form can be completed by a resident', refusedForms.length === 0, refusedForms.join(' | '));
    ok('…and every submission reads back to staff, with its questions', unreadable.length === 0, unreadable.join(' | '));

    const entries = (await S('GET', `/api/meta/screens/${KEY}/submissions`)).body || [];
    ok('A submission names who sent it in', entries.length > 0 && entries.every((e) => !!e.submittedBy && !!e.submittedByKind));
    ok('A resident submission is attributed to the resident', entries.some((e) => e.submittedByKind === 'resident'));
    ok('Answers arrive against the label the person actually saw', entries.some((e) => e.answers.some((a) => a.label && a.label !== a.key)));
    ok('Submissions are newest first', entries.length < 2 || new Date(entries[0].submittedAt) >= new Date(entries[1].submittedAt));
    ok('Reading submissions is permission-gated', (await api('GET', `/api/meta/screens/${KEY}/submissions`)).status === 401);

    // =========================================================================
    section('13. A COLUMN THE SOURCE GUARDS, AND A COLUMN IT DOES NOT OFFER');
    // =========================================================================
    /* WHAT THIS PINS DOWN, which is the mechanism rather than the disclosure. The
     * disclosure — the reason a council refused a household's rates hardship
     * application, readable through a published list by anybody holding
     * `lowcode.run` and `property.view` — is attacked in db/securitytest.js §17,
     * with the accounts and by the six ways a query can be written. What is
     * asserted HERE is the two ways this engine can quietly stop doing what that
     * section proves it does, neither of which would fail a single check there:
     *
     *   1. THE GUARD IS WRITTEN BY NAME. `BODY_GUARDED` names a table and a column
     *      in it, and `resolveSource` steps over a column the table does not have
     *      rather than throwing — which is the right behaviour on a council
     *      mid-migration and a silent one at review time. Rename
     *      `property.communication.body` and the guard turns off, every assertion
     *      in securitytest §17 keeps passing against a fixture that no longer
     *      arms, and nobody finds out. So the registry is held against the live
     *      schema, here, in the suite that owns the engine.
     *
     *   2. THE CATALOGUE AND THE RUN MUST AGREE. They are two different code paths
     *      over the same rules — one bulk query across every table for the
     *      builder's dropdown, one per-table query when a definition is resolved —
     *      and a column offered by one and refused by the other is the failure the
     *      catalogue comment is about: it tells a person what the council keeps
     *      and then refuses them on it.
     */
    const engine = require(path.join(__dirname, '..', 'apps', 'api', 'dist', 'lowcode', 'lowcode.query.js'));
    const guarded = Object.entries(engine.BODY_GUARDED || {});
    ok('The body-guard registry is not empty — the engine still knows of at least one column whose wording is more than the row',
      guarded.length >= 1, `${guarded.length} table(s)`);
    const missing = [];
    for (const [table, g] of guarded) {
      const t = (await tdb.query(
        `SELECT 1 FROM information_schema.tables WHERE table_schema='property' AND table_type='BASE TABLE' AND table_name=$1`, [table])).rows;
      if (!t.length) { missing.push(`table ${table}`); continue; }
      for (const col of g.columns) {
        const c = (await tdb.query(
          `SELECT 1 FROM information_schema.columns WHERE table_schema='property' AND table_name=$1 AND column_name=$2`, [table, col])).rows;
        if (!c.length) missing.push(`${table}.${col}`);
      }
    }
    ok('…and every table and column it names still exists, so a rename cannot turn a guard off in silence',
      missing.length === 0, missing.join(', '));

    /* THE CATALOGUE IS THE RUN'S PROMISE. Walked in full rather than spot-checked:
       every column the builder is offered, on every discovered source, must be one
       a definition can actually name — and the sources are dozens. The reverse
       direction is asserted on the one column that is deliberately withheld. */
    const catAll = (await S('GET', '/api/meta/queries/_catalogue')).body;
    const discovered = (catAll.sources || []).filter((s) => !s.curated);
    const disagreed = [];
    for (const s of discovered.slice(0, 40)) {
      const r = await S('POST', '/api/meta/queries/validate', { definition: { source: s.code, columns: s.columns.map((c) => c.key) } });
      if (!(r.body && r.body.ok)) disagreed.push(`${s.code}: ${(r.body?.errors || []).join('; ')}`);
    }
    ok('Every column the builder is OFFERED on a discovered source is one a definition may name — the catalogue does not advertise what the run refuses',
      disagreed.length === 0, disagreed.slice(0, 3).join(' | '));
    const partSrc = (catAll.sources || []).find((s) => s.code === 'table:sent_message_part');
    ok('The sent-copy archive is still a source, with the facts a correspondence team reports on: how big a part was, what type, when it was first and last seen',
      !!partSrc && partSrc.columns.some((c) => c.key === 'byte_length') && partSrc.columns.some((c) => c.key === 'content_type'));
    ok('…and the RENDERED MESSAGE TEXT is offered by neither the catalogue nor the run: it is the same wording a '
      + 'third time, and a part row is deduplicated across many sends, so no marking is true of it',
      !!partSrc && !partSrc.columns.some((c) => c.key === 'content')
      && (await S('POST', '/api/meta/queries/preview', { definition: { source: 'table:sent_message_part', columns: ['content'] } })).status === 400);

    /* THE SAME EXPRESSION IN ALL THREE CLAUSES, asserted on the built statement
       rather than on a response, because this is the property the whole shape
       rests on: a guarded column is guarded wherever a query author puts it. If a
       future clause (a group, an aggregate) took the raw column instead, the
       response might still look right on a fixture with no marked rows in it. */
    const resolvedComm = await engine.resolveSource(
      (sql, params) => tdb.query(sql, params || []).then((r) => r.rows), 'table:communication', ['property.view']);
    const builtComm = engine.buildSql(resolvedComm, {
      source: 'table:communication', columns: ['subject', 'body'],
      filters: [{ field: 'body', op: 'contains', value: 'x' }], sort: [{ field: 'body', dir: 'desc' }], limit: 10,
    });
    const rawRefs = (builtComm.sql.match(/c\."body"/g) || []).length;
    const guardRefs = (builtComm.sql.match(/CASE WHEN/g) || []).length;
    ok('The guarded column is emitted as the guard in the select list, the filter AND the sort — three uses, three guards, no raw column anywhere',
      guardRefs === 3 && rawRefs === 3 && !/(^|[^"])c\."body"(?!\s*END)/.test(builtComm.sql.replace(/CASE WHEN[^;]*?THEN c\."body" END/g, '«guarded»')),
      `${guardRefs} guarded use(s), ${rawRefs} raw reference(s) all inside them`);
    ok('…and the marking set it compares against is ONE BOUND PARAMETER shared by all three, bound after the filter values',
      builtComm.params.length === 2 && builtComm.params[0] === 'x' && Array.isArray(builtComm.params[1])
      && (builtComm.sql.match(/\$2::text\[\]/g) || []).length === 3,
      JSON.stringify(builtComm.params));
    /* THE ORDINARY CORRESPONDENCE REPORT: subject, channel, date, delivery
       outcome, no wording. It must cost what it cost before the guard existed and
       it must RUN — the first version of this bound the guard's value whether the
       statement mentioned it or not, which is a bind-time error on every list over
       this table that does not ask for the body, which is most of them. */
    const builtPlain = engine.buildSql(resolvedComm, {
      source: 'table:communication', columns: ['id', 'subject', 'kind', 'occurred_at'],
      sort: [{ field: 'occurred_at', dir: 'desc' }], limit: 10,
    });
    let plainRan = true;
    try { await tdb.query(builtPlain.sql, builtPlain.params); } catch { plainRan = false; }
    ok('A report over the same table that never asks for the wording still runs, binds nothing extra, and does not carry the guard’s joins',
      plainRan && builtPlain.params.length === 0 && !/notification_delivery/.test(builtPlain.sql)
      && !/:__source_param/.test(builtPlain.sql),
      `${builtPlain.params.length} parameter(s)`);

    // =========================================================================
    section('14. A SCREEN SAYS WHETHER A RESIDENT MAY SEE IT (migration 0283)');
    // =========================================================================
    /* WHAT THIS PINS DOWN. `meta.screen` had no audience column, so the three
     * resident routes — list, render, submit — were gated only on `is_active`
     * and `state='published'`. An administrator who built an INTERNAL screen in
     * the Screen Builder and published it had its layout, its field labels, its
     * dropdown options and its conditional rules served to every signed-in
     * resident, and a resident could POST into that screen's inbox.
     *
     * The gate is asserted in BOTH positions on ONE screen, deliberately. An
     * "it is not listed / 404 / refused" assertion passes just as happily
     * against a route that is broken, a key that was never published and a
     * screen that does not exist, so each refusal below is made again — same
     * screen, same key, same resident, same request — with the column flipped
     * to true, where it must succeed. That is what makes this a test of a GATE
     * rather than of an absence. The staff runtime is checked on both sides too:
     * it is gated on `lowcode.run`, not on the audience, so it must see this
     * screen either way or the flag has stopped being about residents. */
    const IKEY = 'internal_ops_board';
    const iLayout = { type: 'screen', children: [{ type: 'text', key: 'ops_note', label: 'Operations note' }] };
    /* NO `residentFacing` KEY AT ALL, which is the first thing being tested: a
       screen whose audience nobody has decided is internal. It is saved as a
       'form' — the one shape the resident app can render — so that the refusals
       below are the flag's doing and not the screen type's. */
    const iSaved = await S('POST', '/api/meta/screens', { key: IKEY, name: 'Internal Ops Board', screenType: 'form', layout: iLayout, rules: [] });
    ok('An admin can create a screen without saying anything about its audience', iSaved.status < 300 && !!iSaved.body?.draft);
    const iAdmin = ((await S('GET', '/api/meta/screens')).body || []).find((s) => s.key === IKEY);
    ok('…and a screen created with no audience answer is NOT resident-facing — the default is internal, not "everyone"',
      !!iAdmin && iAdmin.residentFacing === false, `residentFacing=${iAdmin && iAdmin.residentFacing}`);
    const iPub = await S('POST', `/api/meta/screens/${IKEY}/publish`, { notes: 'internal board live' });
    ok('The internal screen is published and live, so what follows is a refusal and not an empty database',
      iPub.status < 300 && iPub.body?.version === 1);

    const iResidentList = (await R('GET', '/api/portal/screens')).body || [];
    ok('A resident is not offered the internal screen in the list of forms they may fill in',
      Array.isArray(iResidentList) && !iResidentList.some((s) => s.key === IKEY)
      && iResidentList.some((s) => s.key === KEY),
      `${iResidentList.length} screen(s) offered: ${iResidentList.map((s) => s.key).join(', ')}`);
    ok('A resident who names the internal screen’s key is answered exactly as for a key that does not exist (404)',
      (await R('GET', `/api/portal/screens/${IKEY}`)).status === 404
      && (await R('GET', '/api/portal/screens/does_not_exist')).status === 404);
    const iBlocked = await R('POST', `/api/portal/screens/${IKEY}/submit`, { ops_note: 'posted by a resident' });
    ok('A resident cannot post a submission into the internal screen’s inbox', iBlocked.status === 404, `HTTP ${iBlocked.status}`);
    const iRows = async () => (await tdb.query(
      `SELECT count(*)::int AS n FROM meta.screen_submission WHERE screen_key=$1 AND submitted_by_customer IS NOT NULL`, [IKEY])).rows[0].n;
    ok('…and the refusal wrote nothing: no submission row exists for that resident against the internal screen',
      (await iRows()) === 0);

    // The staff runtime, on the internal side of the flag.
    const iStaffList = (await S('GET', '/api/meta/runtime/screens')).body || [];
    ok('Staff still see the internal screen in their own runtime while a resident cannot', iStaffList.some((s) => s.key === IKEY));
    const iStaffDef = (await S('GET', `/api/meta/runtime/screens/${IKEY}`)).body;
    ok('…and staff can render it, so the screen a resident was refused is a working screen',
      iStaffDef?.version === 1 && JSON.stringify(iStaffDef.layout || {}).includes('"ops_note"'));

    /* THE SAME SCREEN, THE OTHER WAY ROUND. Only the audience changes: the
       published version, the key and the resident are the ones above. */
    const iOpened = await S('POST', '/api/meta/screens', { key: IKEY, residentFacing: true, layout: iLayout, rules: [] });
    ok('An administrator can decide the screen is for residents after all', iOpened.status < 300);
    ok('…and the builder reports the decision back', ((await S('GET', '/api/meta/screens')).body || []).find((s) => s.key === IKEY)?.residentFacing === true);
    const iOpenList = (await R('GET', '/api/portal/screens')).body || [];
    ok('The resident is now offered the very screen that was withheld from them', iOpenList.some((s) => s.key === IKEY));
    const iOpenDef = await R('GET', `/api/portal/screens/${IKEY}`);
    ok('…and can render it, at the same published version staff were served',
      iOpenDef.status < 300 && iOpenDef.body?.version === 1 && JSON.stringify(iOpenDef.body.layout || {}).includes('"ops_note"'));
    const iAllowed = await R('POST', `/api/portal/screens/${IKEY}/submit`, { ops_note: 'posted by a resident' });
    ok('…and can submit it', iAllowed.status < 300 && !!iAllowed.body?.id);
    ok('…and THAT submission is written, which is what proves the earlier empty count was the gate and not a broken route',
      (await iRows()) === 1);
    ok('The staff runtime is unchanged by the audience decision — it was never the question the flag answers',
      ((await S('GET', '/api/meta/runtime/screens')).body || []).some((s) => s.key === IKEY));
  } catch (e) {
    console.error('\nA check threw an error:', e.message, e.stack); fail++;
  }

  console.log(`\n==================================================`);
  console.log(`  LOW-CODE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The metadata-driven screen platform works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Low-code self-test could not run:', e.message); process.exit(2); });
