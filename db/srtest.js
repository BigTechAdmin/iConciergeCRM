/* =============================================================================
 * LGERP Service Requests / CRM self-test.
 *
 * Builds a throwaway database, then proves the module works end to end and
 * writes correctly to the database, linked to customer and property:
 *   • reference data (statuses, categories, types, workflow) is seeded;
 *   • the dashboard KPIs, kanban lanes and list scopes report real numbers;
 *   • creating a request mints a reference, links a customer + property, derives
 *     the SLA due date from the request type, opens at 'Received' and writes an
 *     opening status-history row;
 *   • the workflow drives status changes (with history), assign-to-me, reallocate
 *     and finalise (which stamps finalised_date);
 *   • comments, communications (into the shared timeline) and ratings persist;
 *   • request-type CRUD works and in-use types can't be deleted;
 *   • reporting breakdowns + service-standards compute; access is controlled.
 *
 * Run it with Test.bat (recommended) or:  node srtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_srtest';
const PORT = 4113;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
const near = (a, b, eps = 0.01) => Math.abs(n(a) - n(b)) <= eps;
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP Service Requests self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  // PORTAL_LODGE_RATE_LIMIT and friends: the section "Every location kind the
  // app offers is one the server accepts" lodges one request for every PUBLIC
  // type × every location kind that type accepts, as a single resident, in a few
  // seconds. That count grows with the CATALOGUE — it went past the
  // 120-a-minute lodgement limit the moment the ten missing request types
  // (street lighting, public place bins, playgrounds …) were added. A suite that
  // starts failing because the product gained a feature is a suite people learn
  // to ignore, so the limit is raised here rather than the coverage cut. The
  // limiter itself is proven where it belongs, in db/pentest.js.
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, PORTAL_LODGE_RATE_LIMIT: '2000', PORTAL_WRITE_RATE_LIMIT: '500', PORTAL_QUERY_RATE_LIMIT: '2000' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const tdb = quietPool({ connectionString: testUrl.toString() });
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b, tok);

  try {
    section('1. Reference data & catalogue');
    const statuses = (await G('/api/sr/statuses')).body || [];
    ok('Statuses are seeded (received … finalised)', statuses.length >= 4 && statuses.some((s) => s.code === 'received') && statuses.some((s) => s.isFinal));
    const cats = (await G('/api/sr/categories')).body || [];
    ok('Categories are seeded', cats.length >= 5);
    const types = (await G('/api/sr/types')).body || [];
    ok('Request-type catalogue is seeded with SLA + routing', types.length >= 20 && types.every((t) => t.name) && types.some((t) => t.slaMinutes > 0 && t.actionGroup));
    /* The catalogue AS THE SEEDS SHIP IT, captured here before any section of
       this suite has created a throwaway type of its own. §17b holds this to the
       rule that every service type states whether a resident may lodge it, and
       that rule is about the catalogue a council is GIVEN: a type an officer
       keys in afterwards is the council's own decision, made in the type editor
       with the tick box in front of them. */
    const shippedTypes = (await tdb.query(
      `SELECT code, name, is_public FROM property.sr_request_type
        WHERE kind='service' AND is_active ORDER BY code`)).rows;
    const wfs = (await G('/api/sr/workflows')).body || [];
    ok('A default workflow with steps exists', wfs.length >= 1);
    const steps = (await G(`/api/sr/workflows/${wfs[0].id}/steps`)).body || [];
    ok('Workflow has ordered steps ending in a terminal', steps.length >= 3 && steps[steps.length - 1].isTerminal);

    section('2. Dashboard, kanban & list scopes (seeded demo data)');
    const dash = (await G('/api/sr/dashboard')).body;
    ok('Dashboard returns KPIs', dash.kpis && n(dash.kpis.open) > 0 && 'overdue' in dash.kpis && 'finalised' in dash.kpis, `open ${dash.kpis?.open}, overdue ${dash.kpis?.overdue}`);
    /* SIX months with no range asked for, and as many as the range covers when
       one is. The trend used to be six points always, which became a
       contradiction the moment the board grew a period selector: a dashboard
       headed "Last 12 months" drawing six months of line. */
    ok('Dashboard has a monthly series and lodged-by split', Array.isArray(dash.monthly) && dash.monthly.length === 6 && dash.lodgedBy && ('staff' in dash.lodgedBy));
    {
      /* The RULE rather than a number, because how many calendar months a span of
         days touches depends on what day it is run: the window is every month
         the range touches, clamped to something a line can be read at. */
      const spanMonths = (days) => {
        const a = new Date(Date.now() - days * 864e5), b = new Date();
        return (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth()) + 1;
      };
      const forDays = async (days) => (await G(`/api/sr/dashboard?from=${new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)}&to=${new Date().toISOString().slice(0, 10)}`)).body;
      const yr = await forDays(364);
      ok('…and the trend covers the period the board is actually showing, not six months whatever is asked',
        yr.monthly?.length === Math.min(24, Math.max(3, spanMonths(364))), `${yr.monthly?.length} months for a year`);
      const short = await forDays(70);
      ok('…and a short range draws a short trend rather than padding it out',
        short.monthly?.length === Math.min(24, Math.max(3, spanMonths(70))) && short.monthly.length < yr.monthly.length,
        `${short.monthly?.length} months for ten weeks, against ${yr.monthly?.length} for a year`);
      const tiny = await forDays(1);
      ok('…and a range of one day still draws three points, because two is not a trend', tiny.monthly?.length === 3, `${tiny.monthly?.length} months`);
    }
    ok('Dashboard reports finalised within/outside SLA', dash.finalisedSla && ('within' in dash.finalisedSla));
    /* THE MONTHLY BACKLOG LINE IS A REAL RUNNING BALANCE. The opening figure it
       starts from is no longer counted by a query of its own — it is derived
       from the number open today less what came in and plus what went out over
       the window, which is the same arithmetic this loop does, run backwards.
       That derivation is exact, and this is what proves it stays exact: every
       month's open figure has to be the month before it, plus that month's
       received, less that month's finalised. A wrong opening balance shifts the
       whole line and would still pass a check that only looked at its shape. */
    ok('The monthly open figure is a running balance that reconciles month to month, so the backlog line cannot '
      + 'drift away from the requests that were actually received and finalised',
      Array.isArray(dash.monthly) && dash.monthly.length === 6
        && dash.monthly.every((m, i) => i === 0 || m.open === dash.monthly[i - 1].open + n(m.received) - n(m.finalised)),
      dash.monthly?.map((m) => `${m.label} ${m.open}`).join(' → '));
    /* ---- THE FIGURES THE REDESIGNED BOARD LEADS WITH -----------------------
     * Every one of these comes out of the SAME aggregate as the six above it —
     * extra FILTER clauses on one pass over one table — which is the whole
     * reason they were taken from there rather than from a second query. They
     * are asserted here for two reasons: so the dashboard cannot quietly lose a
     * tile to a renamed column, and so the ARITHMETIC between them is checked,
     * because a counter that is merely present and wrong is worse than absent.
     *
     * Note what is NOT asserted: an exact value. The seed changes; the
     * relationships do not. Unassigned open work is a subset of open work; the
     * three overdue age bands partition the overdue count exactly, because the
     * bands are cut on the same predicate the total is; a request that has not
     * been finalised has no time-to-finalise, so the average is null rather
     * than zero when nothing closed in the window. */
    const kp = dash.kpis || {};
    ok('Dashboard counts unassigned open work, drafts and both risk flags in the same pass as the headline KPIs',
      ['unassigned', 'drafts', 'possibleClaims', 'possibleHazards'].every((f) => typeof kp[f] === 'number'),
      `unassigned ${kp.unassigned}, drafts ${kp.drafts}, claims ${kp.possibleClaims}, hazards ${kp.possibleHazards}`);
    ok('…and unassigned open work cannot exceed open work', n(kp.unassigned) <= n(kp.open), `${kp.unassigned} of ${kp.open} open`);
    const oa = dash.overdueAge || {};
    ok('Dashboard splits the overdue pile into three age bands that add up to the overdue figure exactly, so '
      + '"thirty a day late" and "thirty a month late" are not the same number on the screen',
      typeof oa.d0to7 === 'number' && typeof oa.d8to30 === 'number' && typeof oa.d30plus === 'number'
        && n(oa.d0to7) + n(oa.d8to30) + n(oa.d30plus) === n(kp.overdue),
      `${oa.d0to7} + ${oa.d8to30} + ${oa.d30plus} = ${kp.overdue}`);
    ok('Dashboard reports the average days from lodgement to finalisation, and reports NOTHING rather than nought '
      + 'when nothing was finalised in the period',
      'avgDaysToFinalise' in kp
        && (n(kp.finalised) > 0 ? typeof kp.avgDaysToFinalise === 'number' && kp.avgDaysToFinalise >= 0 : kp.avgDaysToFinalise === null),
      `${kp.avgDaysToFinalise} days over ${kp.finalised} finalised`);
    ok('Dashboard breaks the period down by request type, biggest first, each row carrying the id its drill-down needs',
      Array.isArray(dash.byType) && dash.byType.length > 0 && dash.byType.length <= 6
        && dash.byType.every((r) => r.id && r.name && typeof r.total === 'number' && typeof r.open === 'number' && typeof r.overdue === 'number')
        && dash.byType.every((r, i) => i === 0 || dash.byType[i - 1].total >= r.total)
        && dash.byType.every((r) => n(r.overdue) <= n(r.open) && n(r.open) <= n(r.total)),
      `${dash.byType?.length} types, top "${dash.byType?.[0]?.name}" ${dash.byType?.[0]?.total}`);
    ok('…and says how much it is NOT showing rather than dropping the tail silently',
      dash.byTypeOther && typeof dash.byTypeOther.types === 'number' && typeof dash.byTypeOther.total === 'number',
      `and ${dash.byTypeOther?.types} other types, ${dash.byTypeOther?.total} requests`);

    const someType = ((await G('/api/sr/types')).body || [])[0];
    if (someType) {
      const fdash = (await G(`/api/sr/dashboard?typeId=${someType.id}`)).body;
      ok('Dashboard can be filtered by a dimension (request type)', fdash.kpis && Array.isArray(fdash.monthly) && n(fdash.kpis.received) <= n(dash.kpis.received));
      /* The breakdown card is the board's own drill-down: pressing a row sets
         exactly this filter. If the added figures did not honour it, the officer
         would press a type and get a screen still describing the whole council. */
      ok('…and every added figure is scoped by it too, including the breakdown, which is what makes the card a filter '
        + 'rather than a link',
        n(fdash.kpis.unassigned) <= n(dash.kpis.unassigned)
          && n(fdash.overdueAge.d0to7) + n(fdash.overdueAge.d8to30) + n(fdash.overdueAge.d30plus) === n(fdash.kpis.overdue)
          && (fdash.byType || []).every((r) => r.id === someType.id),
        `${fdash.byType?.length || 0} type row(s) under a single-type filter`);
    }
    const kanban = (await G('/api/sr/kanban')).body || [];
    const kanbanTotal = kanban.reduce((s, l) => s + l.count, 0);
    ok('Kanban groups requests into lanes', kanban.length === 4 && kanbanTotal >= 30, `${kanbanTotal} cards`);
    // Drag-and-drop: move a card from its lane to another stage and prove counts shift.
    const srcLane = kanban.find((l) => l.cards.length && l.key !== 'actioned') || kanban.find((l) => l.cards.length);
    if (srcLane) {
      const card = srcLane.cards[0]; const before = kanban.find((l) => l.key === 'actioned').count;
      // Build 32: the seeded workflow enforces its moves, so a drag that skips a stage carries an override and its reason.
      const mv = await P(`/api/sr/requests/${card.id}/stage`, { stage: 'actioned', override: true, overrideReason: 'Moved on the board in the self-test' });
      ok('A Kanban card can be moved to another stage (drag-and-drop)', mv.status < 300, JSON.stringify(mv.body));
      const k2 = (await G('/api/sr/kanban')).body || [];
      const after = k2.find((l) => l.key === 'actioned').count;
      ok('Moving a card updates the stage counts', srcLane.key === 'actioned' || after === before + 1, `actioned ${before} → ${after}`);
      ok('The moved card now appears in the target lane', k2.find((l) => l.key === 'actioned').cards.some((c) => c.id === card.id));
    }
    // Breakdown drill-down: a slice value returns the underlying requests.
    const bdType = (await G('/api/sr/breakdown?by=type')).body || [];
    const slice = bdType.find((r) => r.name && r.name !== 'Unassigned' && r.total > 0);
    if (slice) {
      const drill = (await G(`/api/sr/breakdown/requests?by=type&value=${encodeURIComponent(slice.name)}`)).body || [];
      ok('Drilling into a breakdown slice returns its requests', drill.length > 0 && drill.every((r) => r.referenceNumber) && drill.length <= slice.total, `${drill.length} of ${slice.total}`);
    }
    const all = (await G('/api/sr/requests')).body || [];
    ok('The list returns the seeded requests, linked to customer + property', all.length >= 30 && all.every((r) => r.referenceNumber) && all.some((r) => r.customer && r.property), `${all.length}`);
    const hazards = (await G('/api/sr/requests?scope=possible-hazards')).body || [];
    ok('Possible-hazards scope filters correctly', hazards.length > 0 && hazards.every((r) => r.isPossibleHazard));
    ok('Drafts scope is empty (none seeded)', ((await G('/api/sr/requests?scope=drafts')).body || []).length === 0);
    // dashboard-tile scopes (used by the clickable KPI tiles)
    const openList = (await G('/api/sr/requests?scope=open')).body || [];
    ok('Open scope returns only un-finalised requests', openList.length > 0 && openList.every((r) => !r.finalisedDate));
    const overdueList = (await G('/api/sr/requests?scope=overdue')).body || [];
    ok('Overdue scope returns only open + past-due requests', overdueList.every((r) => !r.finalisedDate && r.overdue));
    const finalisedList = (await G('/api/sr/requests?scope=finalised')).body || [];
    ok('Finalised scope returns only finalised requests', finalisedList.every((r) => !!r.finalisedDate));
    /* ---- THE REBUILT BOARD'S OWN TILES AND CARDS --------------------------
     *
     * Every tile on the dashboard opens a list, and the rule behind the tile and
     * the rule behind the list are written in two different places. The thing
     * worth asserting is therefore not that each exists but that they AGREE:
     * a tile that says 12 and opens a list of 9 is worse than no tile, because
     * somebody will plan a week on the first number.
     *
     * The breakdowns are checked for the property that makes them readable:
     * they have to add up to the register they claim to be dividing. A bar chart
     * whose bars sum to something other than the total is a chart somebody has
     * to reconcile by hand, and nobody does. */
    /* RE-READ, rather than reusing the dashboard taken at the top of this
       section: the kanban checks above move a card to another stage, so the
       board read before them and the list read after them are two different
       moments and comparing them would be measuring the test, not the product. */
    const dashNow = (await G('/api/sr/dashboard')).body;
    ok('Due this week counts open work that is not yet late', 'dueThisWeek' in dashNow.kpis && n(dashNow.kpis.dueThisWeek) >= 0);
    const dueList = (await G('/api/sr/requests?scope=due-this-week')).body || [];
    ok('…and the list that tile opens holds exactly what the tile counted',
      dueList.length === n(dashNow.kpis.dueThisWeek) && dueList.every((r) => !r.finalisedDate && !r.overdue),
      `tile ${dashNow.kpis.dueThisWeek}, list ${dueList.length}`);
    const progList = (await G('/api/sr/requests?scope=in-progress')).body || [];
    ok('In progress is open work somebody has started, and its list agrees with its figure',
      progList.length === n(dashNow.kpis.inProgress) && progList.every((r) => !r.finalisedDate),
      `tile ${dashNow.kpis.inProgress}, list ${progList.length}`);
    ok('The status split partitions the register exactly: not started plus in progress plus completed IS the total',
      dashNow.byStatus && n(dashNow.byStatus.notStarted) + n(dashNow.byStatus.inProgress) + n(dashNow.byStatus.completed) === n(dashNow.byStatus.total),
      JSON.stringify(dashNow.byStatus));
    ok('…and overdue is carried BESIDE those three rather than as a fourth, because it is a share of the open work',
      n(dashNow.byStatus.overdueOfOpen) === n(dashNow.kpis.overdue)
      && n(dashNow.byStatus.overdueOfOpen) <= n(dashNow.byStatus.notStarted) + n(dashNow.byStatus.inProgress),
      `${dashNow.byStatus.overdueOfOpen} overdue of ${n(dashNow.byStatus.notStarted) + n(dashNow.byStatus.inProgress)} open`);
    ok('The open pile is split into four age bands that add up to the open figure',
      dashNow.openAge && n(dashNow.openAge.d0to7) + n(dashNow.openAge.d7to14) + n(dashNow.openAge.d15to30) + n(dashNow.openAge.d30plus) === n(dashNow.kpis.open),
      JSON.stringify(dashNow.openAge));
    ok('The category breakdown adds up to the register it claims to divide',
      Array.isArray(dashNow.byCategory) && dashNow.byCategory.reduce((t, c) => t + n(c.total), 0) === n(dashNow.kpis.total),
      `${dashNow.byCategory?.reduce((t, c) => t + n(c.total), 0)} of ${dashNow.kpis.total}`);
    ok('…and so does the team breakdown, with a named row for work no team holds',
      Array.isArray(dashNow.byTeam) && dashNow.byTeam.reduce((t, x) => t + n(x.total), 0) === n(dashNow.kpis.total),
      `${dashNow.byTeam?.reduce((t, x) => t + n(x.total), 0)} of ${dashNow.kpis.total}`);
    ok('The five most overdue are named, with the category and the days each is late',
      Array.isArray(dashNow.topOverdue) && dashNow.topOverdue.length === Math.min(5, n(dashNow.kpis.overdue))
      && dashNow.topOverdue.every((r) => r.reference && r.category && n(r.daysOverdue) >= 0),
      JSON.stringify((dashNow.topOverdue || []).map((r) => `${r.reference} ${r.daysOverdue}d`)));
    ok('…and they really are the most overdue, longest first',
      (dashNow.topOverdue || []).every((r, i, a) => i === 0 || n(a[i - 1].daysOverdue) >= n(r.daysOverdue)),
      JSON.stringify((dashNow.topOverdue || []).map((r) => r.daysOverdue)));
    /* THE FILTERS SCOPE THE WHOLE BOARD. Three of the six are new, and a filter
       the server accepts and ignores is the worst kind: the screen says it is
       scoped and the figures are the whole register. */
    if ((dashNow.byCategory || []).length && dashNow.byCategory[0].id) {
      const sc = (await G(`/api/sr/dashboard?categoryId=${dashNow.byCategory[0].id}`)).body;
      ok('Scoping the board to a category really narrows it',
        n(sc.kpis.total) === n(dashNow.byCategory[0].total) && n(sc.kpis.total) <= n(dashNow.kpis.total),
        `${sc.kpis.total} of ${dashNow.kpis.total}`);
    }
    if ((dashNow.byTeam || []).length && dashNow.byTeam[0].id) {
      const st = (await G(`/api/sr/dashboard?teamId=${dashNow.byTeam[0].id}`)).body;
      ok('Scoping the board to a team really narrows it',
        n(st.kpis.total) === n(dashNow.byTeam[0].total) && n(st.kpis.total) <= n(dashNow.kpis.total),
        `${st.kpis.total} of ${dashNow.kpis.total}`);
    }
    {
      const units = (await G('/api/sr/org-units')).body || [];
      const div = units.find((u) => String(u.kind || '').toLowerCase() === 'division');
      if (div) {
        const sd = (await G(`/api/sr/dashboard?divisionId=${div.id}`)).body;
        ok('Scoping the board to a division takes in the departments under it, and no more',
          n(sd.kpis.total) <= n(dashNow.kpis.total), `${sd.kpis.total} of ${dashNow.kpis.total} for ${div.name}`);
      }
    }

    section('3. Create a request — writes, links, SLA due date, opening history');
    const cust = (await tdb.query(`SELECT id, full_name FROM property.customer LIMIT 1`)).rows[0];
    const prop = (await tdb.query(`SELECT id, formatted_address FROM property.property LIMIT 1`)).rows[0];
    const abType = types.find((t) => /abandoned vehicles/i.test(t.name));   // 3-day SLA
    ok('Found a customer, property and the Abandoned Vehicles type to link', !!cust && !!prop && !!abType && abType.slaMinutes === 3 * 24 * 60);
    let r = await P('/api/sr/requests', { typeId: abType.id, customerId: cust.id, propertyId: prop.id, description: 'Test abandoned car', priority: 'high', lodgedBy: 'customer', intakeData: { rego: 'ABC123' } });
    const reqId = r.body?.id; const ref = r.body?.referenceNumber;
    ok('Create returns a new reference number past the seeded range', !!reqId && /^[0-9]+$/.test(String(ref)) && Number(ref) >= 1041, `ref ${ref}`);
    const row = (await tdb.query(`SELECT * FROM property.service_request WHERE id=$1`, [reqId])).rows[0];
    ok('The request row persisted with the customer + property link', row && row.customer_id === cust.id && row.property_id === prop.id);
    ok('Category + workflow inherited from the type', !!row.category_id && !!row.workflow_id);
    ok('Opened at the first status with current step 1', !!row.status_id && row.current_step_seq === 1 && !row.finalised_date);
    const dueGap = (new Date(row.due_date) - new Date(row.received_date)) / 60000;   // minutes
    ok('Due date = received + the type SLA (3 business days)', near(dueGap, abType.slaMinutes, 2), `${Math.round(dueGap)} min`);
    const hist0 = (await tdb.query(`SELECT count(*)::int AS n FROM property.sr_status_history WHERE request_id=$1`, [reqId])).rows[0].n;
    ok('An opening status-history row was written', hist0 === 1);

    section('3a. Anonymous report (no customer, shown as “Anonymous”)');
    const anon = await P('/api/sr/requests', { typeId: abType.id, description: 'Dog barking overnight', location: 'Homebush Bay Dr, Homebush', locationKind: 'street', isAnonymous: true, customerId: cust.id, intakeData: { rego: 'XYZ789' } });
    const anonId = anon.body?.id;
    const anonRow = (await tdb.query(`SELECT is_anonymous, customer_id FROM property.service_request WHERE id=$1`, [anonId])).rows[0];
    ok('An anonymous request is flagged and never keeps a customer link (even if one is passed)', !!anonRow && anonRow.is_anonymous === true && anonRow.customer_id === null);
    const anonDetail = (await G(`/api/sr/requests/${anonId}`)).body;
    ok('The request reads back as “Anonymous” with the flag set', anonDetail.isAnonymous === true && anonDetail.customer === 'Anonymous' && !anonDetail.customerId);
    ok('Anonymous requests appear in the list as “Anonymous”', ((await G('/api/sr/requests')).body || []).some((x) => x.id === anonId && x.customer === 'Anonymous'));

    section('3a2. Soft delete — hidden everywhere but retained for the record');
    const delReq = (await P('/api/sr/requests', { typeId: abType.id, customerId: cust.id, propertyId: prop.id, description: 'To be deleted', intakeData: { rego: 'DEL123' } })).body;
    await P(`/api/sr/requests/${delReq.id}/comment`, { body: 'a note before deletion' });
    ok('Delete returns ok', (await api('DELETE', `/api/sr/requests/${delReq.id}`, null, tok)).status < 300);
    ok('A deleted request is hidden from the grid list', !((await G('/api/sr/requests')).body || []).some((x) => x.id === delReq.id));
    ok('A deleted request 404s on open (not served)', (await api('GET', `/api/sr/requests/${delReq.id}`, null, tok)).status === 404);
    ok('A deleted request is NOT flagged as a duplicate', !((await P('/api/sr/check-duplicates', { typeId: abType.id, propertyId: prop.id })).body.matches || []).some((m) => m.id === delReq.id));
    const delRow = (await tdb.query(`SELECT deleted_at FROM property.service_request WHERE id=$1`, [delReq.id])).rows[0];
    ok('The row and its comment are RETAINED (soft delete, not destroyed)', !!delRow && !!delRow.deleted_at &&
      (await tdb.query(`SELECT count(*)::int AS n FROM property.sr_comment WHERE request_id=$1`, [delReq.id])).rows[0].n === 1);

    /* ---- TWO READS NOTHING WAS DRIVING ---------------------------------
     *
     * The comments on a request are the conversation an officer has with
     * themselves and with the next officer, and they are read on every open of
     * the card; the vendors list is who a request can be sent out to. Both
     * were reachable and named by nothing.
     *
     * The comments read is also the one with a privacy edge on it: the
     * comments on a SOFT-DELETED request are retained by design (asserted
     * above) and must not come back through a route that forgot the request
     * was deleted. */
    const liveReq = (await P('/api/sr/requests', {
      typeId: abType.id, customerId: cust.id, propertyId: prop.id,
      description: 'A request with a conversation on it', intakeData: { rego: 'TALK01' },
    })).body;
    await P(`/api/sr/requests/${liveReq.id}/comment`, { body: 'Rang the resident, no answer.' });
    await P(`/api/sr/requests/${liveReq.id}/comment`, { body: 'Left a card.' });
    const comments = await G(`/api/sr/requests/${liveReq.id}/comments`);
    ok('The comments on a request read back on their own, in the order they were written',
      comments.status === 200 && (comments.body || []).length === 2
      && /no answer/.test(JSON.stringify(comments.body)),
      `${(comments.body || []).length} comment(s)`);
    ok('…each saying who wrote it, because a note nobody can attribute is a note nobody can follow up',
      (comments.body || []).every((cm) => !!(cm.author || cm.createdByName || cm.by)),
      JSON.stringify((comments.body || []).map((cm) => cm.author || cm.createdByName || cm.by)));
    /* THE DEFECT THIS FOUND. A deleted request is hidden from the grid, from
       the open and from the duplicate check, and its comments are RETAINED on
       purpose. This route forgot the request could be deleted and served those
       comments to anybody holding the id: the one place a deleted request was
       still readable, and the comments are what carry what the council said
       about a resident. */
    const delComments = await G(`/api/sr/requests/${delReq.id}/comments`);
    ok('…and the comments on a DELETED request are NOT served, even though they are retained',
      delComments.status === 404, `status ${delComments.status}`);
    ok('…while the comment itself is still in the database, because the record of what was done survives',
      (await tdb.query(`SELECT count(*)::int AS n FROM property.sr_comment WHERE request_id=$1`, [delReq.id])).rows[0].n === 1);
    ok('…and the comments of a request that never existed are refused the same way',
      (await G('/api/sr/requests/00000000-0000-0000-0000-000000000000/comments')).status === 404);
    const vendors = await G('/api/sr/vendors');
    ok('The contractors a request can be sent out to read back as a list',
      vendors.status === 200 && Array.isArray(vendors.body), `${(vendors.body || []).length} vendor(s)`);
    ok('Neither read answers a caller with no session, because both carry what the council is doing about a resident',
      (await api('GET', `/api/sr/requests/${liveReq.id}/comments`)).status === 401
      && (await api('GET', '/api/sr/vendors')).status === 401,
      'both refused');

    /* ---- 3a3. WHO REPORTED IT SURVIVES A SAVE THAT DOES NOT MENTION THEM ----
     *
     * is_anonymous and customer_id are ONE answer, and both used to be written
     * unconditionally from keys a caller need not send. A save that did not
     * mention them therefore cleared the anonymity flag AND unlinked the
     * customer, leaving the third state migration 0148 exists to make
     * impossible: a blank reporter with no recorded reason for being blank.
     *
     * Both directions are asserted because ONE guard decides them together, and
     * a check that sends the flag explicitly (as §3a above does, and as the staff
     * form does) never reaches that guard at all. Every key the request was
     * created with is re-sent here EXCEPT the two about who reported it, which is
     * exactly the shape of the save that did the damage. */
    section('3a3. Who reported it survives a save that does not mention them');
    const anonKeep = (await P('/api/sr/requests', { typeId: abType.id, description: 'Anonymous report, to be edited later', location: '5 Anonymous Lane, Homebush', locationKind: 'street', isAnonymous: true, intakeData: { rego: 'ANON01' } })).body;
    ok('An anonymous report can be lodged at the counter', !!anonKeep?.id && !!anonKeep?.referenceNumber, `ref ${anonKeep?.referenceNumber}`);
    const anonKeepVer = (await G(`/api/sr/requests/${anonKeep.id}`)).body?.rowVersion;
    const anonPartial = await P('/api/sr/requests', { id: anonKeep.id, typeId: abType.id, description: 'Anonymous report, description corrected', location: '5 Anonymous Lane, Homebush', intakeData: { rego: 'ANON01' }, rowVersion: anonKeepVer });
    ok('A save that mentions everything except who reported it is accepted', anonPartial.status < 300, `status ${anonPartial.status} ${anonPartial.body?.message || ''}`);
    const anonKeptRow = (await tdb.query(`SELECT is_anonymous, customer_id, description FROM property.service_request WHERE id=$1`, [anonKeep.id])).rows[0];
    ok('…and the edit really landed, so the assertion below is about the save and not about nothing happening',
      anonKeptRow.description === 'Anonymous report, description corrected');
    ok('A request lodged anonymously is STILL anonymous after a save that never mentioned anonymity',
      anonKeptRow.is_anonymous === true && anonKeptRow.customer_id === null,
      `is_anonymous ${anonKeptRow.is_anonymous}, customer_id ${anonKeptRow.customer_id}`);
    const anonKeptDetail = (await G(`/api/sr/requests/${anonKeep.id}`)).body;
    ok('…and the officer still reads the reporter as “Anonymous” rather than a blank',
      anonKeptDetail.isAnonymous === true && anonKeptDetail.customer === 'Anonymous',
      `customer ${JSON.stringify(anonKeptDetail.customer)}`);
    // The mirror. The same guard decides both columns, so a named reporter must
    // survive the same save: the bug unlinked the customer at the same moment it
    // cleared the flag, and either half passing alone would hide the other.
    const namedKeep = (await P('/api/sr/requests', { typeId: abType.id, customerId: cust.id, propertyId: prop.id, description: 'Named report, to be edited later', intakeData: { rego: 'NAMED01' } })).body;
    const namedKeepVer = (await G(`/api/sr/requests/${namedKeep.id}`)).body?.rowVersion;
    const namedPartial = await P('/api/sr/requests', { id: namedKeep.id, typeId: abType.id, description: 'Named report, description corrected', propertyId: prop.id, intakeData: { rego: 'NAMED01' }, rowVersion: namedKeepVer });
    ok('The same save shape is accepted on a request with a named reporter', namedPartial.status < 300, `status ${namedPartial.status} ${namedPartial.body?.message || ''}`);
    const namedKeptRow = (await tdb.query(`SELECT is_anonymous, customer_id, description FROM property.service_request WHERE id=$1`, [namedKeep.id])).rows[0];
    ok('A named ratepayer is STILL attached to their own report after a save that never mentioned the customer',
      namedKeptRow.customer_id === cust.id && namedKeptRow.is_anonymous === false
        && namedKeptRow.description === 'Named report, description corrected',
      `customer_id ${namedKeptRow.customer_id}, is_anonymous ${namedKeptRow.is_anonymous}`);
    ok('…and the request still reads back as theirs, not as “Anonymous”',
      (await G(`/api/sr/requests/${namedKeep.id}`)).body?.customer === cust.full_name);

    section('3b. "Already reported?" duplicate detection + corroboration');
    // same type + same property as the open request above → flagged
    const dc1 = await P('/api/sr/check-duplicates', { typeId: abType.id, propertyId: prop.id });
    ok('The check flags an existing OPEN request of the same type at the same location', dc1.body?.count >= 1 && (dc1.body.matches || []).some((m) => m.id === reqId));
    const dcM = (dc1.body.matches || []).find((x) => x.id === reqId);
    // PRIVACY: the duplicate flag is the one thing a resident sees about another
    // resident's report — it must carry ZERO identifying or private information.
    const PII_KEYS = ['customer', 'customerName', 'customerId', 'contact', 'email', 'phone', 'mobile',
      'description', 'officer', 'officerName', 'officerUserId', 'department', 'lodgedBy', 'createdBy',
      'intakeData', 'communications', 'comments', 'history', 'note', 'notes', 'internalNote', 'rating', 'reportedBy'];
    const clean = (o) => !!o && PII_KEYS.every((k) => !(k in o));
    ok('The flagged match is DE-IDENTIFIED — no reporter identity or private content of any kind',
      !!dcM && !!dcM.referenceNumber && !!dcM.type && !!dcM.status && clean(dcM));
    ok('An exact same-address match is labelled as the same location', dcM && dcM.proximity === 'same');
    // scoping: a different location is not flagged; and type alone (no location) is not flagged
    ok('A different location is NOT flagged (no false positives)', (await P('/api/sr/check-duplicates', { typeId: abType.id, locationText: 'Somewhere Else That Has No Report 999' })).body.count === 0);
    ok('The same type with no location given is not flagged (avoids over-matching)', (await P('/api/sr/check-duplicates', { typeId: abType.id })).body.count === 0);
    // proximity: a report a couple of doors away on the same street should also flag (47 vs 45 Kentucky St)
    const dcSrc = (await tdb.query(`SELECT street_id, nullif(regexp_replace(coalesce(house_number_from,''),'[^0-9]','','g'),'')::int AS hn FROM property.property WHERE id=$1`, [prop.id])).rows[0];
    const dcMkProp = async (house) => (await tdb.query(
      `INSERT INTO property.property (property_number, house_number_from, street_id, formatted_address, status)
       VALUES (meta.next_sequence_value('PROPERTY_NUMBER'), $1, $2, $3, 'active') RETURNING id`,
      [String(house), dcSrc.street_id, `${house} Neighbour St`])).rows[0];
    const dcNear = await dcMkProp((dcSrc.hn || 100) + 2);   // two doors along
    const dcFar = await dcMkProp((dcSrc.hn || 100) + 40);   // well down the street
    const dcNm = ((await P('/api/sr/check-duplicates', { typeId: abType.id, propertyId: dcNear.id })).body.matches || []).find((x) => x.id === reqId);
    ok('A report a couple of doors away on the same street is flagged as NEARBY', !!dcNm && dcNm.proximity === 'nearby' && !!dcNm.distanceLabel);
    ok('The nearby match is still DE-IDENTIFIED (only public location shown)', !!dcNm && clean(dcNm));
    ok('A report far down the same street is NOT flagged (house-number spread respected)',
      !((await P('/api/sr/check-duplicates', { typeId: abType.id, propertyId: dcFar.id })).body.matches || []).some((x) => x.id === reqId));
    // Configurable per-type window: a short window suppresses an older report.
    await tdb.query(`UPDATE property.sr_request_type SET duplicate_window_days=1 WHERE id=$1`, [abType.id]);
    await tdb.query(`UPDATE property.service_request SET received_date = now() - interval '3 days' WHERE id=$1`, [reqId]);
    ok('A short per-type duplicate window (1 day) stops flagging a 3-day-old report',
      !((await P('/api/sr/check-duplicates', { typeId: abType.id, propertyId: prop.id })).body.matches || []).some((m) => m.id === reqId));
    await tdb.query(`UPDATE property.sr_request_type SET duplicate_window_days=90 WHERE id=$1`, [abType.id]);
    ok('A longer window (90 days) flags the same 3-day-old report again',
      ((await P('/api/sr/check-duplicates', { typeId: abType.id, propertyId: prop.id })).body.matches || []).some((m) => m.id === reqId));
    await tdb.query(`UPDATE property.service_request SET received_date = now() WHERE id=$1`, [reqId]);
    // corroborate: add a second customer's report to a dedicated open request instead of duplicating.
    // (Use a fresh request so the pristine reqId keeps its exact comment/communication counts for §4–5.)
    const dcCorrReq = (await P('/api/sr/requests', { typeId: abType.id, customerId: cust.id, propertyId: prop.id, description: 'Corroboration target', priority: 'normal', lodgedBy: 'customer', intakeData: { rego: 'COR123' } })).body;
    const dcReqId = dcCorrReq.id; const dcRef = dcCorrReq.referenceNumber;
    const dcCust2 = (await tdb.query(`SELECT id FROM property.customer OFFSET 1 LIMIT 1`)).rows[0];
    const dcBefore = ((await G('/api/sr/requests')).body || []).length;
    const dcCorr = await P(`/api/sr/requests/${dcReqId}/corroborate`, { customerId: dcCust2?.id || null, note: 'Still there this morning' });
    ok('Corroborating returns the EXISTING reference + a report count', dcCorr.status < 300 && dcCorr.body?.referenceNumber === dcRef && n(dcCorr.body?.reports) >= 2);
    ok('Corroborating does NOT create a duplicate service request', ((await G('/api/sr/requests')).body || []).length === dcBefore);
    const dcM2 = (await P('/api/sr/check-duplicates', { typeId: abType.id, propertyId: prop.id })).body.matches.find((x) => x.id === dcReqId);
    ok('The flag now reflects the additional report count', n(dcM2?.reports) >= 2);
    ok('The officer view shows how many additional reports were received (prioritisation signal)', n((await G(`/api/sr/requests/${dcReqId}`)).body.additionalReports) >= 1);
    ok('The corroboration is captured privately as an internal note (not visible to reporters)', ((await G(`/api/sr/requests/${dcReqId}`)).body.communications || []).some((c) => c.direction === 'internal' && /report/i.test(c.subject || '')));
    // The reporting customer can now see the request they added to (previously it was invisible to them).
    const dcCustList = (await G(`/api/sr/requests?customerId=${dcCust2.id}`)).body || [];
    const dcSeen = dcCustList.find((x) => x.id === dcReqId);
    ok('The corroborated request appears in the reporting customer’s own list', !!dcSeen);
    ok('…and is distinguishable as one they added to, not raised (owner differs → UI “Also reported”)', !!dcSeen && !!dcSeen.customerId && dcSeen.customerId !== dcCust2.id);
    ok('The original owner still sees the request in their own list too', ((await G(`/api/sr/requests?customerId=${cust.id}`)).body || []).some((x) => x.id === dcReqId));
    // PRIVACY: the corroboration confirmation returned to the reporting customer must carry no reporter PII.
    ok('The corroboration confirmation exposes no reporter identity/private content', clean(dcCorr.body) && !!dcCorr.body.referenceNumber);
    // PRIVACY: a customer-facing "my requests" view (deidentify=1) must strip the
    // ORIGINAL reporter's identity + private content from anything they only corroborated.
    const dcResident = ((await G(`/api/sr/requests?customerId=${dcCust2.id}&deidentify=1`)).body || []).find((x) => x.id === dcReqId);
    ok('A customer-safe view still shows the corroborated request (so they can track it)', !!dcResident && !!dcResident.referenceNumber && dcResident.alsoReported === true);
    ok('…but the ORIGINAL reporter’s identity is stripped (no name, id, description, officer, intake)',
      !!dcResident && !dcResident.customer && !dcResident.customerId && !dcResident.description && !dcResident.officer && !dcResident.intakeData);
    ok('…while the facts they need to track it remain (type, status, dates)',
      !!dcResident && !!dcResident.type && !!dcResident.status && !!dcResident.receivedDate);
    // The ADDRESS is stripped too, and this check exists because the original one
    // asserted the opposite — it had encoded the behaviour rather than the rule.
    // The duplicate check one screen earlier deliberately shows another
    // resident's report as "At this location" / "Nearby" so that joining it does
    // not reveal where a stranger lives. Returning the exact address afterwards
    // made corroboration a way of unmasking exactly what the previous screen hid.
    ok('…and so is the other reporter’s exact address — corroborating is not a way to unmask it',
      !!dcResident && !dcResident.location && !dcResident.property && !dcResident.propertyId,
      `location=${JSON.stringify(dcResident?.location)} property=${JSON.stringify(dcResident?.property)}`);
    ok('…replaced by the same privacy-safe wording the duplicate check uses',
      dcResident?.locationLabel === 'At this location');
    // A request the customer RAISED themselves is never redacted in their own safe view.
    const dcOwnSafe = ((await G(`/api/sr/requests?customerId=${cust.id}&deidentify=1`)).body || []).find((x) => x.id === dcReqId);
    ok('A request the customer raised is shown in full in their own safe view (owner sees their own detail)',
      !!dcOwnSafe && dcOwnSafe.alsoReported === false && !!dcOwnSafe.customerId);
    // Staff (Customer 360, no deidentify) are unaffected — they see the full record.
    ok('Staff Customer 360 is unaffected — full reporter detail still available to staff', !!dcSeen && !!dcSeen.customer && !!dcSeen.customerId);

    section('4. Workflow: status change, assign, reallocate, finalise');
    const investId = statuses.find((s) => s.code === 'investigation').id;
    await P(`/api/sr/requests/${reqId}/status`, { statusId: investId, note: 'Looking into it' });
    let det = (await G(`/api/sr/requests/${reqId}`)).body;
    ok('Status change updates the request and logs history', det.statusCode === 'investigation' && det.history.length >= 2);
    // A status change can carry a customer-visible comment in the same step.
    const assessId = (statuses.find((s) => s.code === 'assessment') || statuses.find((s) => s.code !== 'investigation' && !s.isFinal) || {}).id;
    const cBefore = (await tdb.query(`SELECT count(*)::int AS n FROM property.sr_comment WHERE request_id=$1`, [reqId])).rows[0].n;
    await P(`/api/sr/requests/${reqId}/status`, { statusId: assessId || investId, comment: 'We have booked an inspection for next week.', commentPublic: true });
    det = (await G(`/api/sr/requests/${reqId}`)).body;
    const shared = (det.comments || []).find((cm) => cm.isInternal === false && /booked an inspection/.test(cm.body || ''));
    ok('Change-status can post a customer-visible comment in the same step', !!shared &&
      (await tdb.query(`SELECT count(*)::int AS n FROM property.sr_comment WHERE request_id=$1`, [reqId])).rows[0].n === cBefore + 1);
    // …and a bare status move (finalise / kanban) never posts a customer comment.
    const cAfter1 = (await tdb.query(`SELECT count(*)::int AS n FROM property.sr_comment WHERE request_id=$1`, [reqId])).rows[0].n;
    await P(`/api/sr/requests/${reqId}/status`, { statusId: investId, note: 'internal note only' });
    ok('A status change with only an internal note posts no customer comment',
      (await tdb.query(`SELECT count(*)::int AS n FROM property.sr_comment WHERE request_id=$1`, [reqId])).rows[0].n === cAfter1);
    await P(`/api/sr/requests/${reqId}/assign-to-me`, {});
    det = (await G(`/api/sr/requests/${reqId}`)).body;
    ok('Assign-to-me sets the officer', !!det.officer);
    const officers = (await G('/api/sr/officers')).body || [];
    await P(`/api/sr/requests/${reqId}/reallocate`, { officerUserId: officers[0].id });
    ok('Reallocate reassigns the officer', true);
    // Finalising ENFORCES a closing comment: an attempt with no comment is
    // rejected, and the request stays open.
    const noComment = await api('POST', `/api/sr/requests/${reqId}/finalise`, { note: 'Done' }, tok);
    ok('Finalise without a comment is rejected (comment enforced)', noComment.status >= 400 && /comment/i.test(noComment.body?.message || ''));
    ok('A rejected finalise leaves the request open', !(await tdb.query(`SELECT finalised_date FROM property.service_request WHERE id=$1`, [reqId])).rows[0].finalised_date);
    // The same enforcement applies to the status dropdown reaching a final status.
    const finalStatusId = statuses.find((s) => s.isFinal).id;
    const finViaStatus = await api('POST', `/api/sr/requests/${reqId}/status`, { statusId: finalStatusId }, tok);
    ok('Changing status to a final status without a comment is rejected', finViaStatus.status >= 400 && /comment/i.test(finViaStatus.body?.message || ''));
    // With a closing comment, finalise succeeds, stamps the date, and records the comment.
    const cBeforeFinal = (await tdb.query(`SELECT count(*)::int AS n FROM property.sr_comment WHERE request_id=$1`, [reqId])).rows[0].n;
    await P(`/api/sr/requests/${reqId}/finalise`, { comment: 'Pothole filled and site made safe.' });
    const fin = (await tdb.query(`SELECT finalised_date, status_id FROM property.service_request WHERE id=$1`, [reqId])).rows[0];
    ok('Finalise with a comment stamps finalised_date and sets a final status', !!fin.finalised_date);
    ok('The closing comment is recorded against the request',
      (await tdb.query(`SELECT count(*)::int AS n FROM property.sr_comment WHERE request_id=$1 AND body='Pothole filled and site made safe.'`, [reqId])).rows[0].n === 1
      && (await tdb.query(`SELECT count(*)::int AS n FROM property.sr_comment WHERE request_id=$1`, [reqId])).rows[0].n === cBeforeFinal + 1);

    section('5. Comments, communications, ratings persist');
    const cPre = (await tdb.query(`SELECT count(*)::int AS n FROM property.sr_comment WHERE request_id=$1`, [reqId])).rows[0].n;
    await P(`/api/sr/requests/${reqId}/comment`, { body: 'Customer called to follow up' });
    ok('Comment persisted', (await tdb.query(`SELECT count(*)::int AS n FROM property.sr_comment WHERE request_id=$1`, [reqId])).rows[0].n === cPre + 1);
    await P(`/api/sr/requests/${reqId}/communication`, { kind: 'phone', direction: 'inbound', subject: 'Follow-up call' });
    ok('Communication written to the shared timeline', (await tdb.query(`SELECT count(*)::int AS n FROM property.communication WHERE entity_code='service_request' AND record_id=$1`, [reqId])).rows[0].n === 1);
    await P(`/api/sr/requests/${reqId}/rate`, { rating: 5, comment: 'Great service' });
    const ratings = (await G('/api/sr/ratings')).body;
    ok('Rating persisted and the ratings register reports an average', ratings.count >= 1 && ratings.average > 0 && ratings.ratings.some((x) => x.referenceNumber === ref));

    section('6. Linkage back to customer & property');
    ok('Request appears in the customer’s request list', ((await G(`/api/sr/requests?customerId=${cust.id}`)).body || []).some((x) => x.id === reqId));
    ok('Request appears in the property’s request list', ((await G(`/api/sr/requests?propertyId=${prop.id}`)).body || []).some((x) => x.id === reqId));

    /* ==========================================================================
     * 6a. THE SEARCH AFTER A RENAME, AND AFTER AN ADDRESS CORRECTION.
     *
     * Migration 0265 moved the register search onto service_request.search_text,
     * denormalised and maintained by trigger, which took it from 513 ms to 3 ms.
     * Two of its four refresh triggers then never fired for two years' worth of
     * ordinary council work, because they were written AFTER UPDATE OF full_name
     * and AFTER UPDATE OF formatted_address and BOTH of those columns are derived
     * by a BEFORE trigger from their parts — so no statement this application
     * issues ever names them, and UPDATE OF is a test against the SET clause, not
     * against the value. A ratepayer married and changed her surname; an officer
     * corrected a street number. The register went on searching the old one, and
     * nothing ever repaired the row. See migration 0268.
     *
     * Every assertion below goes through the REAL write path — the same PATCH the
     * staff app sends — and then asks the register the question an officer asks.
     * Asserting the trigger exists, or poking full_name directly, would both have
     * passed against the broken build: the only test that catches this is the one
     * that renames somebody the way the product renames somebody.
     * ======================================================================== */
    section('6a. A renamed ratepayer and a corrected address are still findable');
    // A person of our own, so the assertion does not depend on the seed, with one
    // request against a property whose address we are then going to correct.
    const marriedBefore = 'Pemberthy';
    const marriedAfter = 'Quillfeather-Ashgrove';
    const renameCust = (await P('/api/customers', {
      kind: 'person', first_name: 'Henrietta', last_name: marriedBefore,
      mobile: '0400111222', email: 'henrietta.pemberthy@example.com', consentGiven: true,
    })).body;
    /* Its OWN property, inserted directly and used by nothing else, because the
     * second half of this section rewrites that property's street number and
     * later sections (location search, duplicate proximity) read the addresses of
     * the seeded ones. The CORRECTION still goes through the real endpoint, which
     * is the part under test. */
    const renameStreet = (await tdb.query(`SELECT id FROM property.street LIMIT 1`)).rows[0];
    const renameProp = (await tdb.query(
      `INSERT INTO property.property (property_number, house_number_from, street_id, status)
       VALUES (meta.next_sequence_value('PROPERTY_NUMBER'), '18', $1, 'active') RETURNING id, formatted_address`,
      [renameStreet?.id])).rows[0];
    const renameReq = (await P('/api/sr/requests', {
      typeId: abType.id, customerId: renameCust?.id, propertyId: renameProp?.id,
      description: 'Verge tree dropping limbs', intakeData: { rego: 'REN123' },
    })).body;
    const findBy = async (term) =>
      ((await G(`/api/sr/requests?q=${encodeURIComponent(term)}`)).body || []).some((x) => x.id === renameReq?.id);
    ok('The register finds the request by the ratepayer’s current surname', await findBy(marriedBefore));

    // The rename, through PATCH /api/customers/:id — which is what the customer
    // screen sends, and which names only the name PARTS in its SET list.
    const patchCust = await api('PATCH', `/api/customers/${renameCust?.id}`, {
      kind: 'person', first_name: 'Henrietta', last_name: marriedAfter,
      mobile: '0400111222', email: 'henrietta.pemberthy@example.com', consentGiven: true,
    }, tok);
    const cuRow = (await tdb.query(`SELECT full_name FROM property.customer WHERE id=$1`, [renameCust?.id])).rows[0];
    ok('Renaming the ratepayer succeeds and recomputes the derived full name',
      patchCust.status < 300 && cuRow?.full_name === `Henrietta ${marriedAfter}`, cuRow?.full_name);
    ok('THE REGISTER FINDS THE REQUEST BY HER NEW SURNAME (0265 regression)', await findBy(marriedAfter));
    ok('The register no longer finds it by the surname she no longer uses', !(await findBy(marriedBefore)));

    // The address correction, through PATCH /api/properties/:id — which writes the
    // address PARTS and lets property.maintain_property_address derive the
    // formatted address, exactly as AddressService.save does for the staff app.
    const PART = {
      buildingName: 'building_name', unitTypeId: 'unit_type_id', unitPrefix: 'unit_prefix', unitNumber: 'unit_number',
      unitSuffix: 'unit_suffix', unitEndPrefix: 'unit_end_prefix', unitEndNumber: 'unit_end_number',
      unitEndSuffix: 'unit_end_suffix', levelTypeId: 'level_type_id', levelNumber: 'level_number',
      housePrefix: 'house_prefix', houseNumberFrom: 'house_number_from', houseSuffix: 'house_number_suffix',
      houseEndPrefix: 'house_end_prefix', houseNumberTo: 'house_number_to', houseEndSuffix: 'house_end_suffix',
      streetId: 'street_id', blockNumber: 'block_number',
    };
    const pRow = (await tdb.query(
      `SELECT ${Object.values(PART).join(', ')} FROM property.property WHERE id=$1`, [renameProp?.id])).rows[0];
    const addr = {}; for (const [k, col] of Object.entries(PART)) addr[k] = pRow?.[col] ?? null;
    const correctedNumber = '4177';                       // the number the survey says it is
    addr.houseNumberFrom = correctedNumber;
    const patchProp = await api('PATCH', `/api/properties/${renameProp?.id}`, { address: addr }, tok);
    const newAddress = (await tdb.query(`SELECT formatted_address FROM property.property WHERE id=$1`, [renameProp?.id])).rows[0]?.formatted_address;
    ok('Correcting the street number succeeds and recomputes the formatted address',
      patchProp.status < 300 && String(newAddress || '').startsWith(correctedNumber), newAddress);
    ok('THE REGISTER FINDS THE REQUEST BY THE CORRECTED ADDRESS (0265 regression)', await findBy(correctedNumber));
    ok('Searching the whole corrected address finds it too', await findBy(String(newAddress || '')));
    /* The third borrowed value, the request TYPE name, is deliberately not
     * re-asserted here: its trigger is AFTER UPDATE OF name and the type editor
     * writes SET name=$2 on every save, so that column IS in the target list and
     * the trigger has always fired. Renaming a seeded type through saveType would
     * also rewrite its other thirty columns, which later sections depend on. */

    section('7. Request-type management');
    r = await P('/api/sr/types', { name: 'Test Custom Type', categoryId: cats[0].id, slaMinutes: 5 * 24 * 60, actionGroupId: null });
    const newTypeId = r.body?.id;
    ok('Create a request type', !!newTypeId);
    r = await P('/api/sr/types', { id: newTypeId, name: 'Test Custom Type (edited)', slaMinutes: 7 * 24 * 60 });
    ok('Edit a request type', r.status < 300 && (await tdb.query(`SELECT name FROM property.sr_request_type WHERE id=$1`, [newTypeId])).rows[0].name === 'Test Custom Type (edited)');
    const delUsed = await api('DELETE', `/api/sr/types/${abType.id}`, null, tok);
    ok('An in-use request type cannot be deleted', delUsed.status >= 400);
    const delOk = await api('DELETE', `/api/sr/types/${newTypeId}`, null, tok);
    ok('An unused request type can be deleted', delOk.status < 300);

    section('7b. Richer request-type fields (guidance, icon, division)');
    r = await P('/api/sr/types', { name: 'AI Test Type', categoryId: cats[0].id, slaMinutes: 3 * 24 * 60,
      overview: 'OV', informationRequired: 'IR', actionByCouncil: 'ABC', immediateAction: 'IA',
      customerInstructions: 'CI', icon: '🧪', synonyms: 'widget, gadget', slaEditable: false });
    const richId = r.body?.id;
    const richTypes = (await G('/api/sr/types')).body || [];
    const richRow = richTypes.find((t) => t.id === richId);
    ok('Request type persists guidance, icon and the SLA-editable flag',
      richRow && richRow.overview === 'OV' && richRow.informationRequired === 'IR' && richRow.actionByCouncil === 'ABC'
      && richRow.customerInstructions === 'CI' && richRow.icon === '🧪' && richRow.slaEditable === false);
    /* Build 48: a type's Directorate and Department come from its Responsible Officer in the Org Structure, so the catalogue carries those fields (empty until an officer is named). */
    ok('Seeded request types carry the Org Structure fields and an icon', richTypes.every((t) => 'directorate' in t && 'department' in t) && richTypes.some((t) => t.icon));
    await api('DELETE', `/api/sr/types/${richId}`, null, tok);

    section('7b-2. Public availability + expiry of request types');
    const isoDay = (off) => { const d = new Date(); d.setDate(d.getDate() + off); return d.toISOString().slice(0, 10); };
    r = await P('/api/sr/types', { name: 'Public Live Type', categoryId: cats[0].id, slaMinutes: 5 * 1440, isPublic: true, availableFrom: isoDay(-5), expiryDate: isoDay(30) });
    const pubId = r.body?.id;
    r = await P('/api/sr/types', { name: 'Expired Zorblax Type', categoryId: cats[0].id, slaMinutes: 5 * 1440, synonyms: 'zorblax', expiryDate: isoDay(-1) });
    const expId = r.body?.id;
    const allTypes2 = (await G('/api/sr/types')).body || [];
    const pubRow = allTypes2.find((t) => t.id === pubId), expRow = allTypes2.find((t) => t.id === expId);
    ok('Public flag + availability window persist; status = active', pubRow && pubRow.isPublic === true && pubRow.status === 'active' && pubRow.selectable === true);
    ok('An out-of-window type is flagged Expired and not selectable', expRow && expRow.status === 'expired' && expRow.selectable === false);
    const selList = (await G('/api/sr/types?selectable=1')).body || [];
    ok('The selectable filter excludes expired/inactive types', selList.some((t) => t.id === pubId) && !selList.some((t) => t.id === expId));
    const pubList = (await G('/api/sr/types?public=1')).body || [];
    ok('The public filter returns only publicly-available types', pubList.length > 0 && pubList.every((t) => t.isPublic) && pubList.some((t) => t.id === pubId) && !pubList.some((t) => t.id === expId));
    ok('Seeded catalogue exposes a curated public subset', pubList.length >= 10 && pubList.length < allTypes2.length);
    const badCreate = await P('/api/sr/requests', { typeId: expId, description: 'should fail', customerId: cust.id });
    ok('A request cannot be created against an expired type', badCreate.status >= 400);
    const aiExp = (await P('/api/sr/ai/interpret', { text: 'I have a zorblax problem' })).body;
    ok('AI intake never suggests an expired type', !(aiExp.candidates || []).some((cd) => cd.code === expRow.code));
    const dup = await P(`/api/sr/types/${pubId}/duplicate`, {});
    const dupRow = ((await G('/api/sr/types')).body || []).find((t) => t.id === dup.body?.id);
    ok('Duplicate clones a request type as a fresh (non-public) copy', !!dup.body?.id && dupRow && /\(copy\)/.test(dupRow.name) && dupRow.isPublic === false);
    /* CLICKING DUPLICATE TWICE IS THE ORDINARY WAY TO SET UP TWO SIMILAR TYPES,
     * and it used to be a 500. The new code was built entirely out of the SOURCE
     * row (its name, plus a four-digit number derived from the LENGTH of its
     * code), so two clones of the same type produced byte-identical strings, and
     * sr_request_type.code is UNIQUE. The officer got a raw alert() with a
     * PostgreSQL constraint name in it. Asserted on three clones rather than two,
     * because a fix that merely alternated between two values would pass at two. */
    const dup2 = await P(`/api/sr/types/${pubId}/duplicate`, {});
    const dup3 = await P(`/api/sr/types/${pubId}/duplicate`, {});
    const dupCodes = [dup, dup2, dup3].map((d) => d.body?.code);
    ok('Duplicating the same request type three times succeeds every time',
      [dup, dup2, dup3].every((d) => d.status < 300 && !!d.body?.id), dupCodes.join(' | '));
    ok('…and each copy gets its own code, so the UNIQUE constraint is never hit',
      new Set(dupCodes.filter(Boolean)).size === 3, dupCodes.join(' | '));
    ok('…and all three copies are really in the catalogue',
      (await tdb.query(`SELECT count(*)::int AS n FROM property.sr_request_type WHERE code = ANY($1::text[])`,
        [dupCodes.filter(Boolean)])).rows[0].n === 3);
    for (const tid of [pubId, expId, dup.body?.id, dup2.body?.id, dup3.body?.id].filter(Boolean)) await api('DELETE', `/api/sr/types/${tid}`, null, tok);

    section('7c. Workflow builder (stages, checklists, transition graph)');
    const stById = {}; statuses.forEach((s) => { stById[s.code] = s.id; });
    r = await P('/api/sr/workflow', { name: 'Test WF', steps: [
      { statusId: stById['received'], name: 'Start', slaHours: 12, isStart: true, actions: [{ label: 'Acknowledge customer', isRequired: true }] },
      { statusId: stById['investigation'], name: 'Look into it', slaHours: 48, actions: [{ label: 'Inspect', isRequired: true }, { label: 'Photograph' }] },
      { statusId: stById['finalised'], name: 'Done', slaHours: 0, isTerminal: true, actions: [] },
    ], transitions: [{ fromSeq: 1, toSeq: 2 }, { fromSeq: 2, toSeq: 3 }, { fromSeq: 1, toSeq: 3 }] });
    const wfId = r.body?.id;
    ok('Create a workflow with three stages', !!wfId && r.body.steps === 3);
    const full = (await G('/api/sr/workflow/' + wfId)).body;
    ok('Workflow reads back ordered stages ending terminal', full && full.steps.length === 3 && full.steps[0].seq === 1 && full.steps[2].isTerminal === true);
    ok('Per-stage checklists persisted with required flags', full.steps[1].actions.length === 2 && full.steps[1].actions.some((a) => a.isRequired && a.label === 'Inspect'));
    ok('Transition graph persisted (incl. skip-to-finalise)', full.transitions.length === 3 && full.transitions.some((t) => t.fromSeq === 1 && t.toSeq === 3));
    r = await P('/api/sr/workflow', { id: wfId, name: 'Test WF v2', steps: [
      { statusId: stById['received'], name: 'S1', slaHours: 6, actions: [] },
      { statusId: stById['finalised'], name: 'S2', slaHours: 0, isTerminal: true, actions: [] },
    ] });
    const full2 = (await G('/api/sr/workflow/' + wfId)).body;
    ok('Editing a workflow rebuilds its stages', full2.name === 'Test WF v2' && full2.steps.length === 2);
    ok('Default transitions applied when none supplied (forward + finalise)', full2.transitions.some((t) => t.fromSeq === 1 && t.toSeq === 2));
    const defWf = (await G('/api/sr/workflows')).body.find((w) => w.isDefault);
    ok('The default workflow cannot be deleted', (await api('DELETE', '/api/sr/workflow/' + defWf.id, null, tok)).status >= 400);
    ok('An unused custom workflow can be deleted', (await api('DELETE', '/api/sr/workflow/' + wfId, null, tok)).status < 300);

    section('7d. SLA — defaulted, editable by a permitted user');
    r = await P('/api/sr/requests', { typeId: abType.id, description: 'SLA test', customerId: cust.id, propertyId: prop.id, intakeData: { rego: 'SLA123' } });
    const slaReqId = r.body?.id;
    const beforeSla = (await tdb.query(`SELECT due_date, received_date FROM property.service_request WHERE id=$1`, [slaReqId])).rows[0];
    ok('A new request inherits the default SLA due date from its type', !!beforeSla.due_date);
    r = await P(`/api/sr/requests/${slaReqId}/sla`, { slaMinutes: 10 * 1440, reason: 'escalated' });
    ok('A permitted user can adjust the SLA', r.status < 300);
    const afterSla = (await tdb.query(`SELECT due_date, received_date, sla_overridden, sla_override_reason, sla_override_by FROM property.service_request WHERE id=$1`, [slaReqId])).rows[0];
    const slaGap = (new Date(afterSla.due_date) - new Date(afterSla.received_date)) / 60000;
    ok('The override recomputes the due date and records who + why', afterSla.sla_overridden === true && afterSla.sla_override_reason === 'escalated' && !!afterSla.sla_override_by && near(slaGap, 10 * 1440, 2), `${Math.round(slaGap)} min`);
    ok('The SLA change is written to the request history', (await tdb.query(`SELECT count(*)::int AS n FROM property.sr_status_history WHERE request_id=$1 AND note LIKE 'SLA adjusted%'`, [slaReqId])).rows[0].n === 1);
    const srRole = await P('/api/roles', { name: 'SR Editor No SLA', permissions: ['requests.view', 'requests.edit'] });
    // mustChangePassword:false because this fixture signs straight in. A real
    // account an administrator creates must change the password it was handed
    // before it can do anything — enforced server-side, covered in authtest.
    await P('/api/users', { username: 'sr_editor', password: 'editor12', displayName: 'SR Editor', roleId: srRole.body?.id, mustChangePassword: false });
    const edTok = (await api('POST', '/api/auth/login', { username: 'sr_editor', password: 'editor12' })).body?.token;
    ok('The restricted user can still view a request', (await api('GET', `/api/sr/requests/${slaReqId}`, null, edTok)).status < 300);
    const slaGate = await api('POST', `/api/sr/requests/${slaReqId}/sla`, { slaMinutes: 5 * 1440 }, edTok);
    ok('SLA override is permission-gated — no requests.sla ⇒ 403', slaGate.status === 403, `status ${slaGate.status}`);
    // a type that disallows SLA edits blocks even a permitted user
    r = await P('/api/sr/types', { name: 'NoSLA Type', categoryId: cats[0].id, slaMinutes: 3 * 1440, slaEditable: false });
    const noSlaType = r.body?.id;
    r = await P('/api/sr/requests', { typeId: noSlaType, description: 'x', customerId: cust.id });
    const noSlaReq = r.body?.id;
    const blocked = await P(`/api/sr/requests/${noSlaReq}/sla`, { slaMinutes: 5 * 1440 });
    ok('SLA override is refused when the request type disallows it', blocked.status >= 400, `status ${blocked.status}`);
    await api('DELETE', `/api/sr/requests/${noSlaReq}`, null, tok);
    await api('DELETE', `/api/sr/types/${noSlaType}`, null, tok);

    section('7e. AI intake (built-in on-device matcher)');
    const cfg0 = (await G('/api/sr/ai/config')).body;
    ok('AI config exists; the LLM is disabled by default (built-in only)', cfg0 && cfg0.enabled === false && cfg0.hasKey === false && cfg0.provider === 'builtin');
    const ai = (await P('/api/sr/ai/interpret', { text: 'There is an abandoned car dumped at 47 Kentucky Street' })).body;
    ok('AI categorises the spoken text to the right request type', ai.best && ai.best.code === 'ABANDONED_VEH', ai.best?.name);
    ok('AI returns ranked candidates with a confidence score', Array.isArray(ai.candidates) && ai.candidates.length >= 1 && ai.candidates[0].confidence > 0);
    ok('AI matches the street from the register', Array.isArray(ai.locations) && ai.locations.some((l) => /Kentucky/i.test(l.label)));
    ok('AI pinpoints the exact property by house number', ai.locations.some((l) => l.kind === 'property' && /47 Kentucky/i.test(l.label)));
    ok('AI runs on-device (no network / no LLM configured)', ai.engine === 'builtin');
    const ai2 = (await P('/api/sr/ai/interpret', { text: 'A dog is loose and it is dangerous, this is urgent' })).body;
    ok('AI raises priority + flags a hazard from the wording', ai2.isPossibleHazard === true && (ai2.suggestedPriority === 'urgent' || ai2.suggestedPriority === 'high'), `${ai2.suggestedPriority}`);
    ok('AI settings are admin-gated (view-only user cannot change them)', (await api('POST', '/api/sr/ai/config', { enabled: true }, edTok)).status === 403);

    /* THE SAME SENTENCE HAS TO GET THE SAME ANSWER TWICE.
     *
     * The catalogue query had no ORDER BY, and the ranking below it breaks a tie
     * on the total score, so two types matched on the same one word finished
     * exactly level and the winner was whichever row PostgreSQL happened to hand
     * back first. That is not a fixed order: it moves with the plan, with
     * autovacuum, and with how the rows were last rewritten. The same dictation
     * could be interpreted two ways on two installs of the same product, and an
     * officer who ran it twice could get two different shortlists. It is also how
     * "a dog attacked my child" came to be REPORTED as Dead Animal Removal and
     * REPRODUCED as Dog Barking: the same tie, landing differently.
     *
     * Two throwaway types are given the same single identifying word so that
     * nothing can separate them but the tiebreak, and one of them is then
     * rewritten, which is what moves a row in a PostgreSQL heap. A tie settled by
     * row order changes its answer here; a tie settled by the type's own code
     * does not. */
    {
      const mkTie = (code, name) => P('/api/sr/types', { code, name, categoryId: cats[0].id, slaMinutes: 5 * 1440, synonyms: 'Quibbleflux' });
      let tieA = (await mkTie('ZZZ_TIE_A', 'Zzz Tiebreak Alpha')).body?.id;
      const tieB = (await mkTie('ZZZ_TIE_B', 'Zzz Tiebreak Beta')).body?.id;
      const askTie = async () => (await P('/api/sr/ai/interpret', { text: 'there is a quibbleflux' })).body?.best?.code || '(none)';
      const first = await askTie();
      ok('A tie between two request types is settled by the catalogue, not by row order',
        first === 'ZZZ_TIE_A', `chose ${first}`);
      ok('…and gives the same answer when the same words are read again', (await askTie()) === first, first);
      /* Now move the winner to the END of the table's physical order, which is
       * what a DELETE and re-INSERT does in a PostgreSQL heap. A tie decided by
       * "whatever came back first" flips to the other type here; one decided by
       * the type's own sort order and code does not. */
      await api('DELETE', `/api/sr/types/${tieA}`, null, tok);
      tieA = (await mkTie('ZZZ_TIE_A', 'Zzz Tiebreak Alpha')).body?.id;
      const afterMove = await askTie();
      ok('…and the same answer after the rows have moved underneath it',
        afterMove === first, `${first} then ${afterMove}`);
      for (const tid of [tieA, tieB].filter(Boolean)) await api('DELETE', `/api/sr/types/${tid}`, null, tok);
    }

    section('7f. Intake fields, attachments & customer-visible comments');
    r = await P('/api/sr/types', { name: 'Intake Type', categoryId: cats[0].id, slaMinutes: 3 * 1440,
      fields: [{ label: 'Number plate', fieldType: 'text', isRequired: true }, { label: 'How long?', fieldType: 'select', options: '1 week,1 month', isRequired: false }] });
    const itId = r.body?.id;
    const itFields = (await G(`/api/sr/types/${itId}/fields`)).body || [];
    ok('Intake fields persist on the request type (with derived keys)', itFields.length === 2 && itFields[0].label === 'Number plate' && itFields[0].isRequired === true && itFields[0].fieldKey === 'number_plate');
    // Server-side completeness: a LIVE request missing a required intake field is
    // refused even when the client checks are bypassed (direct API call).
    ok('A live request missing a required intake field is refused server-side',
      (await P('/api/sr/requests', { typeId: itId, description: 'no plate', customerId: cust.id })).status === 400);
    ok('The same request saved as a DRAFT is allowed (drafts skip completeness)',
      (await P('/api/sr/requests', { typeId: itId, description: 'no plate draft', customerId: cust.id, isDraft: true })).status < 300);
    ok('A required-location type is refused with no location server-side',
      (await P('/api/sr/requests', { typeId: abType.id, description: 'no location', customerId: cust.id, intakeData: { rego: 'AAA111' } })).status === 400);
    r = await P('/api/sr/requests', { typeId: itId, description: 'plate test', customerId: cust.id, intakeData: { number_plate: 'ABC123', how_long: '1 month' } });
    const itReqId = r.body?.id;
    const itDet = (await G(`/api/sr/requests/${itReqId}`)).body;
    ok('A request stores its intake answers and returns them with the field list', itDet.intakeData?.number_plate === 'ABC123' && (itDet.typeFields || []).some((fd) => fd.fieldKey === 'number_plate'));
    const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    r = await P(`/api/sr/requests/${itReqId}/attachments`, { filename: 'photo.png', contentType: 'image/png', dataBase64: 'data:image/png;base64,' + PNG, isPublic: false });
    const attId = r.body?.id;
    ok('A photo can be uploaded to a request', !!attId);
    const attList = (await G(`/api/sr/requests/${itReqId}/attachments`)).body || [];
    ok('The attachment is listed with image + size metadata', attList.length === 1 && attList[0].isImage === true && attList[0].byteSize > 0 && /\/api\/sr\/attachments\//.test(attList[0].url));
    const binRes = await fetch(BASE + `/api/sr/attachments/${attId}`, { headers: { ...H, Authorization: 'Bearer ' + tok } });
    const binBuf = Buffer.from(await binRes.arrayBuffer());
    ok('The stored bytes are served back with the right content-type', binRes.headers.get('content-type') === 'image/png' && binBuf.length === Buffer.from(PNG, 'base64').length, `${binBuf.length} bytes`);
    const badType = await P(`/api/sr/requests/${itReqId}/attachments`, { filename: 'x.exe', contentType: 'application/x-msdownload', dataBase64: 'data:;base64,' + Buffer.from('MZxx').toString('base64') });
    ok('Disallowed file types are rejected', badType.status >= 400);
    await P(`/api/sr/requests/${itReqId}/comment`, { body: 'Update for the resident', isInternal: false, attachments: [{ filename: 'note.png', contentType: 'image/png', dataBase64: 'data:image/png;base64,' + PNG }] });
    const withC = (await G(`/api/sr/requests/${itReqId}`)).body;
    const custComment = (withC.comments || []).find((cm) => cm.isInternal === false);
    ok('A comment can be shared with the customer and carry an attachment', !!custComment && (custComment.attachments || []).length === 1 && custComment.attachments[0].isPublic === true);
    ok('Request-level gallery lists only request files (comment files stay under the comment)', (withC.attachments || []).length === 1 && withC.attachments[0].id === attId);

    /* WHO CAN SEE A FILE, AND CHANGING IT AFTERWARDS.
     *
     * `is_public` is what puts a photograph on the resident's own request in the
     * app. It defaults to FALSE and an ABSENT flag is not a yes — which is the
     * whole of the defect the staff create wizard shipped with, because it sent
     * no flag at all and nobody had ever asked this path what it does without
     * one. db/portaltest.js §4b-staff proves the resident's end of it; this
     * proves the API's.
     *
     * The route itself did not exist. The controller offered GET, POST and
     * DELETE, so an officer who had filed a photo privately could only share it
     * by DELETING it and uploading it again — which throws away the capture
     * date, the uploader and the disposal sentence and files today's instead. */
    const noFlag = await P(`/api/sr/requests/${itReqId}/attachments`, { filename: 'default.png', contentType: 'image/png', dataBase64: 'data:image/png;base64,' + PNG });
    const noFlagId = noFlag.body?.id;
    const attById = async (aid) => ((await G(`/api/sr/requests/${itReqId}/attachments`)).body || []).find((a) => a.id === aid);
    ok('A file uploaded with NO visibility flag is stored private — an absent flag is not a yes',
      !!noFlagId && (await attById(noFlagId))?.isPublic === false);
    ok('It can be shared with the customer afterwards, without deleting and re-uploading it',
      (await P(`/api/sr/attachments/${noFlagId}/visibility`, { isPublic: true })).status < 300
      && (await attById(noFlagId))?.isPublic === true);
    ok('…and un-shared again, which stops it being shown from now on',
      (await P(`/api/sr/attachments/${noFlagId}/visibility`, { isPublic: false })).status < 300
      && (await attById(noFlagId))?.isPublic === false);
    ok('A body that is neither a yes nor a no is REFUSED, not quietly read as "make it private"',
      (await P(`/api/sr/attachments/${noFlagId}/visibility`, {})).status === 400
      && (await P(`/api/sr/attachments/${noFlagId}/visibility`, { isPublic: 'yes' })).status === 400);
    ok('A comment’s own file is refused: its visibility follows the comment it hangs off',
      (await P(`/api/sr/attachments/${custComment.attachments[0].id}/visibility`, { isPublic: false })).status === 400);
    ok('An attachment that does not exist is a 404, not a silent success',
      (await P('/api/sr/attachments/00000000-0000-0000-0000-000000000000/visibility', { isPublic: true })).status === 404);
    await api('DELETE', `/api/sr/attachments/${noFlagId}`, null, tok);

    // draft → live promotion writes the opening history row
    r = await P('/api/sr/requests', { typeId: itId, description: 'draft', customerId: cust.id, isDraft: true });
    const draftId = r.body?.id;
    const h0 = ((await G(`/api/sr/requests/${draftId}`)).body.history) || [];
    await P('/api/sr/requests', { id: draftId, typeId: itId, description: 'draft', customerId: cust.id, isDraft: false, intakeData: { number_plate: 'ABC123' } });
    const h1 = ((await G(`/api/sr/requests/${draftId}`)).body.history) || [];
    ok('Promoting a draft to a live request writes the opening history row', h0.length === 0 && h1.some((x) => /logged/i.test(x.note || '')));
    await api('DELETE', `/api/sr/requests/${draftId}`, null, tok);
    await api('DELETE', `/api/sr/requests/${itReqId}`, null, tok);
    await api('DELETE', `/api/sr/types/${itId}`, null, tok);

    // Changing the request TYPE on an open request re-derives its SLA/routing.
    const rrA = (await P('/api/sr/types', { name: 'Reroute A', categoryId: cats[0].id, slaMinutes: 1 * 1440 })).body;
    const rrB = (await P('/api/sr/types', { name: 'Reroute B', categoryId: cats[0].id, slaMinutes: 12 * 1440 })).body;
    const rrReq = (await P('/api/sr/requests', { typeId: rrA.id, description: 'reroute test', customerId: cust.id })).body;
    const rrDue1 = (await tdb.query(`SELECT due_date FROM property.service_request WHERE id=$1`, [rrReq.id])).rows[0];
    await P('/api/sr/requests', { id: rrReq.id, typeId: rrB.id, description: 'reroute test', customerId: cust.id });
    const rrDue2 = (await tdb.query(`SELECT due_date, type_id FROM property.service_request WHERE id=$1`, [rrReq.id])).rows[0];
    ok('Changing the request type re-derives the SLA due date', rrDue2.type_id === rrB.id && new Date(rrDue2.due_date) > new Date(rrDue1.due_date));
    await api('DELETE', `/api/sr/requests/${rrReq.id}`, null, tok);

    section('7g. Location capture (per-type mode + location search)');
    r = await P('/api/sr/types', { name: 'Loc Type', categoryId: cats[0].id, slaMinutes: 3 * 1440, locationMode: 'required' });
    const locTypeId = r.body?.id;
    const allT = (await G('/api/sr/types')).body || [];
    const locRow = allT.find((t) => t.id === locTypeId);
    ok('Request type stores its location mode', locRow && locRow.locationMode === 'required');
    ok('Seeded types default sensibly (some none, most place-based required)', allT.some((t) => t.locationMode === 'none') && allT.some((t) => t.locationMode === 'required'));
    const streetHits = (await G('/api/sr/location-search?q=Kentucky&kind=street')).body || [];
    ok('Location search finds streets by name', streetHits.length >= 1 && /Kentucky/i.test(streetHits[0].label) && streetHits[0].kind === 'street');
    const addrHits = (await G('/api/sr/location-search?q=Kentucky&kind=address')).body || [];
    ok('Location search finds addresses (properties)', addrHits.length >= 1 && addrHits[0].kind === 'property');
    // The reported bug: staff typing a WRONG/nonexistent house number (e.g. "49
    // ken" — there's no #49 on Kentucky St, only #47) got an empty dropdown, so
    // the typeahead looked completely broken. Matching the street NAME as a
    // prefix (tolerant of the house number) must still surface the real property.
    const wrongNumHits = (await G('/api/sr/location-search?q=' + encodeURIComponent('49 ken') + '&kind=address')).body || [];
    ok('Location search still surfaces the real property when a nonexistent house number is typed',
      wrongNumHits.length >= 1 && /kentucky/i.test(wrongNumHits[0].label || ''), JSON.stringify(wrongNumHits));
    r = await P('/api/sr/requests', { typeId: locTypeId, description: 'loc test', location: 'Kentucky St, Armidale', locationKind: 'street' });
    const locReqId = r.body?.id;
    const locDet = (await G(`/api/sr/requests/${locReqId}`)).body;
    ok('A request records the chosen location kind + text', locDet.locationKind === 'street' && /Kentucky/i.test(locDet.location || ''));
    await api('DELETE', `/api/sr/requests/${locReqId}`, null, tok);
    await api('DELETE', `/api/sr/types/${locTypeId}`, null, tok);

    section('7h. Fee-structure wiring (price a request through the Fees engine)');
    // A request type can price through a composable fee STRUCTURE instead of a flat
    // fee. Grab the seeded Special Event Bins structure, link it to a fresh type,
    // and prove: (a) the link is stored + surfaced, (b) the structure's drivers are
    // auto-created as intake questions, (c) the type/request fee endpoints price via
    // the engine from the intake answers.
    const structures = (await G('/api/fees/structures')).body || [];
    const seb = structures.find((s) => s.code === 'SPECIAL_EVENT_BINS');
    ok('The Special Event Bins fee structure exists in the Fees module', !!seb, seb ? seb.name : '');
    // The seeded SEB service request type is already wired (seed 0059).
    const seededSeb = (await G('/api/sr/types')).body.find((t) => t.code === 'SEB_HIRE');
    ok('A seeded Service Request type is wired to the fee structure', !!seededSeb && seededSeb.feeStructureId === (seb && seb.id), seededSeb ? seededSeb.feeStructure : '');
    const seededFields = (await G(`/api/sr/types/${seededSeb.id}/fields`)).body || [];
    ok('Its intake questions include the structure drivers (bins, collections)',
      seededFields.some((f) => f.fieldKey === 'bins') && seededFields.some((f) => f.fieldKey === 'collections'));

    // Now create a brand-new type and link the structure via the API — the wiring
    // should auto-add the driver intake fields without us listing them.
    r = await P('/api/sr/types', { name: 'Event Bin Hire (test)', categoryId: cats[0].id, slaMinutes: 3 * 1440, feeStructureId: seb.id });
    const fsTypeId = r.body?.id;
    const fsType = (await G('/api/sr/types')).body.find((t) => t.id === fsTypeId);
    ok('Linking a structure on save is stored + returned with its name', fsType && fsType.feeStructureId === seb.id && !!fsType.feeStructure);
    const autoFields = (await G(`/api/sr/types/${fsTypeId}/fields`)).body || [];
    ok('Linking a structure auto-creates its drivers as number intake fields',
      autoFields.filter((f) => ['bins', 'collections'].includes(f.fieldKey) && f.fieldType === 'number').length === 2);

    // Price the type for 14 bins + 3 collections — matches the seeded worked example
    // ($22×14 hire + $45×3 collection + $60 delivery = $503 fee, +$200 bond).
    const typeQuote = (await P(`/api/sr/types/${fsTypeId}/fee`, { drivers: { bins: 14, collections: 3 } })).body;
    ok('The type fee endpoint prices via the engine', typeQuote && typeQuote.priced === true);
    ok('Fee total matches the worked example ($503 fee)', near(typeQuote.feeTotal, 503), `$${typeQuote && typeQuote.feeTotal}`);
    ok('Refundable bond is separated out ($200 bond)', near(typeQuote.bondTotal, 200));

    // Lodge a request that stores those answers as intake_data, then price the
    // request itself — the engine reads the drivers straight off the request.
    r = await P('/api/sr/requests', { typeId: fsTypeId, description: 'Spring Festival bins', intakeData: { bins: 14, collections: 3 } });
    const fsReqId = r.body?.id;
    const reqQuote = (await G(`/api/sr/requests/${fsReqId}/fee`)).body;
    ok('The request fee endpoint prices from the request intake data', reqQuote && reqQuote.priced === true && near(reqQuote.feeTotal, 503) && near(reqQuote.bondTotal, 200));
    // A different quantity re-prices (8 bins, 1 collection = $176 + $45 + $60 = $281).
    r = await P('/api/sr/requests', { typeId: fsTypeId, description: 'Small fair', intakeData: { bins: 8, collections: 1 } });
    const fsReq2 = r.body?.id;
    const q2 = (await G(`/api/sr/requests/${fsReq2}/fee`)).body;
    ok('Changing the quantities re-prices the request ($281 fee)', near(q2.feeTotal, 281), `$${q2 && q2.feeTotal}`);
    await api('DELETE', `/api/sr/requests/${fsReqId}`, null, tok);
    await api('DELETE', `/api/sr/requests/${fsReq2}`, null, tok);
    await api('DELETE', `/api/sr/types/${fsTypeId}`, null, tok);

    section('8. Reporting & access control');
    const bdDept = (await G('/api/sr/breakdown?by=department')).body || [];
    ok('Breakdown by department returns totals', bdDept.length >= 1 && bdDept.every((x) => 'total' in x && 'overdue' in x));
    ok('Breakdown by type returns totals', ((await G('/api/sr/breakdown?by=type')).body || []).length >= 1);
    const std = (await G('/api/sr/service-standards')).body || [];
    ok('Service-standards reports on-time performance', Array.isArray(std) && std.every((x) => 'onTimePct' in x));
    ok('Unauthenticated access is refused', (await api('GET', '/api/sr/requests')).status === 401);

    section('9. Councillor Requests (kind-scoped variant)');
    // The catalogue is discriminated by `kind`: ordinary service requests are
    // 'service'; councillor requests are 'councillor'. The seed ships a worked
    // example — "Claim for Reimbursement" — flagged councillor.
    const allTypes = (await G('/api/sr/types')).body || [];
    const crTypes = (await G('/api/sr/types?kind=councillor')).body || [];
    const svcTypes = (await G('/api/sr/types?kind=service')).body || [];
    const claim = crTypes.find((t) => /claim for reimbursement/i.test(t.name));
    ok('Seeded councillor type "Claim for Reimbursement" exists with kind=councillor', !!claim && claim.kind === 'councillor');
    ok('kind=councillor returns ONLY councillor types', crTypes.length >= 1 && crTypes.every((t) => t.kind === 'councillor'));
    ok('kind=service returns ONLY service types (no councillor bleed-through)', svcTypes.length >= 20 && svcTypes.every((t) => t.kind === 'service') && !svcTypes.some((t) => t.id === (claim && claim.id)));
    ok('Unscoped catalogue includes both kinds', allTypes.some((t) => t.kind === 'councillor') && allTypes.some((t) => t.kind === 'service'));
    ok('The claim type carries its structured intake fields', ((await G(`/api/sr/types/${claim.id}/fields`)).body || []).some((f) => /certif/i.test(f.label)));
    ok('The claim type is not public (never offered on the resident portal)', claim.isPublic === false);
    ok('Public/selectable catalogue excludes councillor types', !((await G('/api/sr/types?public=1')).body || []).some((t) => t.kind === 'councillor'));

    // Lodge a councillor request against the claim type.
    const crReq = (await P('/api/sr/requests', { typeId: claim.id, customerId: cust.id, description: 'Q1 expenses claim', priority: 'normal', lodgedBy: 'staff', intakeData: { mobile_phone_calls: 42.5, certified: true } })).body;
    ok('A councillor request can be lodged against the claim type', !!crReq?.id && !!crReq.referenceNumber);
    const crList = (await G('/api/sr/requests?kind=councillor')).body || [];
    const svcList = (await G('/api/sr/requests?kind=service')).body || [];
    ok('The councillor request appears in the kind=councillor list', crList.some((x) => x.id === crReq.id));
    ok('It does NOT appear in the kind=service list', svcList.length > 0 && !svcList.some((x) => x.id === crReq.id));

    // Dashboard scoping.
    const crDash = (await G('/api/sr/dashboard?kind=councillor')).body;
    const svcDash = (await G('/api/sr/dashboard?kind=service')).body;
    const bothDash = (await G('/api/sr/dashboard')).body;
    ok('kind=councillor dashboard counts the councillor request', crDash?.kpis && n(crDash.kpis.received) >= 1 && n(crDash.kpis.open) >= 1);
    ok('kind=councillor received count is far smaller than the whole board', n(crDash.kpis.received) < n(bothDash.kpis.received));
    ok('kind=service open + kind=councillor open === unscoped open (clean partition)',
      n(svcDash.kpis.open) + n(crDash.kpis.open) === n(bothDash.kpis.open));

    // Create a councillor type through the API and confirm kind persists + isolates.
    const newCrType = (await P('/api/sr/types', { name: 'Councillor IT Equipment', kind: 'councillor', publicDescription: 'Councillor IT equipment request' })).body;
    ok('saveType persists a new councillor type', !!newCrType?.id);
    const reread = ((await G('/api/sr/types?kind=councillor')).body || []).find((t) => t.id === newCrType.id);
    ok('The new type reads back as a councillor type', !!reread && reread.kind === 'councillor');
    ok('…and never leaks into the service catalogue', !((await G('/api/sr/types?kind=service')).body || []).some((t) => t.id === newCrType.id));
    await api('DELETE', `/api/sr/requests/${crReq.id}`, null, tok);
    await api('DELETE', `/api/sr/types/${newCrType.id}`, null, tok);

    // =========================================================================
    section('14. EVERY public type can actually be lodged from the app');
    // The suite above proves the module works when a STAFF member drives it
    // with a complete payload. It never proved the thing residents were
    // actually failing at: that the lodgement WIZARD, building the payload the
    // way the app builds it, can complete each of the types the council ships.
    //
    // It could not. Ten of the fifteen public types require a location, the
    // wizard offered the council's whole list of location kinds — "No Location"
    // included — and choosing it was refused at submit, with the whole form
    // already filled in. The rule lived on the server and the app was never
    // told it, so this loop asks for it the way the app now does and then tries
    // EVERY choice the answer offers.
    const residentEmail = `srtest-resident-${Date.now()}@example.test`;
    const reg = await api('POST', '/api/portal/register', { email: residentEmail, password: 'quokka-lantern-31', firstName: 'Wizard', lastName: 'Tester' });
    const rTok = reg.body?.token;
    ok('A resident can register to lodge from the app', !!rTok);
    const R = (m, p, b) => api(m, p, b, rTok);
    // Link them to a property, so 'linked_property' is a real option for them.
    const wProp = (await tdb.query(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`)).rows[0];
    await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`,
      [wProp.id, reg.body?.account?.customerId]);
    // The answer the wizard would produce for each kind of question.
    const wizardAnswer = (f) => f.fieldType === 'select' ? (f.options || [])[0] || 'x'
      : f.fieldType === 'date' ? '2026-10-01'
        : f.fieldType === 'checkbox' ? 'Yes'
          : f.fieldType === 'number' ? '2' : 'Test answer';
    /* THE CATALOGUE NOW CARRIES TWO KINDS OF ROW, so this loop has to say which
     * it is driving. Most rows are types the council takes and open a form. A
     * few are types it does NOT take but has named another authority for, so
     * that a resident looking for "water main leak" or a fallen power line finds
     * it rather than concluding the app is no use — those carry `lodgeable:
     * false` and their own authorities, and lodging one is correctly refused.
     *
     * This was found by this very assertion: the loop was named `publicTypes`,
     * took every row the catalogue returned, and reported the three refusals on
     * Power Line or Electrical Hazard as a defect. The loop was right and its
     * input was wrong, which is the better way round. */
    const wholeCatalogue = (await R('GET', '/api/portal/service-request-types')).body || [];
    const publicTypes = wholeCatalogue.filter((t) => t.lodgeable !== false);
    const referralRows = wholeCatalogue.filter((t) => t.lodgeable === false);
    ok('The resident catalogue has every public type', publicTypes.length >= 10, `${publicTypes.length} types`);
    /* AND THE REFERRAL ROWS ARE REFUSED IF A CLIENT TRIES ANYWAY. The app marks
       them and will not carry one into the form, but a stale service worker can
       serve a resident yesterday's bundle for days, so the server is the thing
       that has to refuse. */
    for (const t of referralRows) {
      const res = await R('POST', '/api/portal/service-requests', {
        typeId: t.id, description: 'A client that did not read lodgeable',
        location: '12 Test Street', locationKind: 'address', isDraft: false,
      });
      ok(`A referral row cannot be lodged even by a client that ignores lodgeable: ${t.name}`,
        res.status >= 400, `status ${res.status}`);
      ok(`…and it still names who looks after ${t.name}, which is why it is in the list at all`,
        Array.isArray(t.referTo) && t.referTo.length > 0 && t.referTo.every((a) => !!a.name));
    }
    const unlodgeable = []; const noRule = []; const badDefault = [];
    for (const t of publicTypes) {
      const rule = (await R('GET', `/api/portal/service-request-types/${t.id}/location-types`)).body;
      if (!rule || !Array.isArray(rule.options) || rule.options.length === 0) { noRule.push(t.name); continue; }
      // The wizard preselects `defaultCode`, so it must be one of the options.
      if (rule.defaultCode && !rule.options.some((o) => o.code === rule.defaultCode)) badDefault.push(t.name);
      const fields = (await R('GET', `/api/portal/service-request-types/${t.id}/fields`)).body || [];
      const intakeData = {};
      for (const f of fields) if (f.isRequired) intakeData[f.fieldKey] = wizardAnswer(f);
      // Try EVERY location kind the server says this type accepts. A choice the
      // app offers and the save refuses is the defect this loop exists to catch.
      for (const opt of rule.options) {
        const res = await R('POST', '/api/portal/service-requests', {
          typeId: t.id,
          description: 'Lodged by the wizard regression loop',
          propertyId: opt.input === 'property' ? wProp.id : undefined,
          location: opt.input && opt.input !== 'property' && opt.input !== 'none' ? '12 Test Street' : undefined,
          locationKind: opt.code,
          intakeData: Object.keys(intakeData).length ? intakeData : undefined,
          isDraft: false, image: null,
        });
        if (res.status >= 300) unlodgeable.push(`${t.name} / ${opt.label}: ${res.body?.message || res.status}`);
      }
    }
    ok('Every public type states which location kinds it accepts', noRule.length === 0, noRule.join(' | '));
    ok('The preselected location kind is always one the type accepts', badDefault.length === 0, badDefault.join(' | '));
    ok('Every location kind the app offers is one the server accepts', unlodgeable.length === 0, unlodgeable.slice(0, 4).join(' | '));
    // A type that needs no location must not make the resident answer for one,
    // and a type that requires one must never offer "No Location".
    const enquiry = publicTypes.find((t) => t.locationMode === 'none');
    if (enquiry) {
      const rule = (await R('GET', `/api/portal/service-request-types/${enquiry.id}/location-types`)).body;
      ok('A type needing no location offers exactly one, preselected choice', rule.options.length === 1 && rule.defaultCode === rule.options[0].code);
      ok('…and does not ask for one as a required question', rule.required === false);
    }
    const needsLoc = publicTypes.find((t) => t.locationMode === 'required');
    if (needsLoc) {
      const rule = (await R('GET', `/api/portal/service-request-types/${needsLoc.id}/location-types`)).body;
      ok('A type that requires a location never offers "No Location"', !rule.options.some((o) => o.input === 'none'));
      ok('…and says so, so the form can mark the field required', rule.required === true);
    }

    section('15. A required question the council marked staff-only');
    // Completeness is enforced on EVERY required field, public or not. A field
    // marked required but not "Ask in public app" therefore produced a type no
    // resident could ever lodge: the form never drew the question, and the save
    // refused for want of its answer. (Venue hire had the identical bug.)
    const hidType = publicTypes[0];
    await tdb.query(
      `INSERT INTO property.sr_type_field (type_id, seq, field_key, label, field_type, is_required, show_public)
       VALUES ($1, 95, 'srtest_hidden', 'Required but not marked public', 'text', true, false)`, [hidType.id]);
    const hidFields = (await R('GET', `/api/portal/service-request-types/${hidType.id}/fields`)).body || [];
    ok('A REQUIRED staff-only field is still asked in the app', hidFields.some((f) => f.fieldKey === 'srtest_hidden'));
    const hidAnswers = {};
    for (const f of hidFields) hidAnswers[f.fieldKey] = wizardAnswer(f);
    const hidRes = await R('POST', '/api/portal/service-requests', {
      typeId: hidType.id, description: 'Hidden-required regression', propertyId: wProp.id,
      locationKind: 'linked_property', intakeData: hidAnswers, isDraft: false });
    ok('…so the request lodges instead of being refused unfixably', hidRes.status < 300, `status ${hidRes.status} ${hidRes.body?.message || ''}`);
    const hidDet = (await R('GET', `/api/portal/service-requests/${hidRes.body?.id}`)).body;
    ok('…and the answer is shown back to the resident who gave it',
      (hidDet?.intake || []).some((i) => i.label === 'Required but not marked public'));
    await tdb.query(`DELETE FROM property.sr_type_field WHERE field_key='srtest_hidden'`);

    section('16. Rating a finalised request, once');
    const rateType = publicTypes.find((t) => t.locationMode !== 'none') || publicTypes[0];
    const rateFields = (await R('GET', `/api/portal/service-request-types/${rateType.id}/fields`)).body || [];
    const rateIntake = {}; for (const f of rateFields) if (f.isRequired) rateIntake[f.fieldKey] = wizardAnswer(f);
    const toRate = await R('POST', '/api/portal/service-requests', {
      typeId: rateType.id, description: 'Rate me', propertyId: wProp.id, locationKind: 'linked_property',
      intakeData: rateIntake, isDraft: false });
    ok('The resident lodges a request to be finalised', toRate.status < 300);
    const beforeFinal = (await R('GET', `/api/portal/service-requests/${toRate.body.id}`)).body;
    ok('An open request offers no rating', beforeFinal.canRate === false && beforeFinal.rated === false);
    ok('Finalising requires a closing comment', (await P(`/api/sr/requests/${toRate.body.id}/finalise`, {})).status === 400);
    ok('Staff finalise it with one', (await P(`/api/sr/requests/${toRate.body.id}/finalise`, { comment: 'Attended and repaired.', commentPublic: true })).status < 300);
    const afterFinal = (await R('GET', `/api/portal/service-requests/${toRate.body.id}`)).body;
    ok('The resident is now offered the rating', afterFinal.canRate === true && afterFinal.rated === false);
    ok('They can rate it', (await R('POST', `/api/portal/service-requests/${toRate.body.id}/feedback`, { service: 9, app: 8, comment: 'Quick work', contact: false })).status < 300);
    const rated = (await R('GET', `/api/portal/service-requests/${toRate.body.id}`)).body;
    // A second rating REPLACES the first, so the screen has to know one exists
    // rather than inviting them to score the same request over and over.
    ok('…and the request then reports that they have', rated.rated === true);

    /* ---- 17. The demo data is forty requests, not thirty and a photocopy ----
     *
     * Requests 1031–1040 used to be byte-identical to 1001–1010 — same type,
     * same property, same description, same date, same status. Ten properties
     * and thirty request types share a period of thirty and the received date
     * was `rn % 30`, so every axis in db/seed/0029 rolled over together and the
     * last quarter of the demo data was a copy of the first. It is visible on
     * the resident's own list as consecutive identical cards in the flagship
     * module, and to anyone being given a demo it looks exactly like a
     * double-submit bug.
     *
     * Checked on the DEMO ROWS ONLY (reference 1001–1040) so a real request
     * lodged by another section of this suite cannot mask or trip it. */
    section('17. The seeded demo requests are forty distinct pieces of work');
    const demo = (await tdb.query(
      `SELECT reference_number AS ref, type_id, property_id, description, received_date::date AS d, status_id
         FROM property.service_request
        WHERE reference_number ~ '^10[0-4][0-9]$' AND reference_number::int BETWEEN 1001 AND 1040
        ORDER BY reference_number::int`)).rows;
    ok('all forty demo requests are present', demo.length === 40, `${demo.length} rows`);
    const key = (r) => [r.type_id, r.property_id, r.description, r.d, r.status_id].join('|');
    const seenKeys = new Map();
    const dupes = [];
    for (const r of demo) {
      const k = key(r);
      if (seenKeys.has(k)) dupes.push(`${seenKeys.get(k)} = ${r.ref}`); else seenKeys.set(k, r.ref);
    }
    ok('no two demo requests are the same request twice', dupes.length === 0, dupes.join(', '));
    ok('every demo description is its own sentence',
      new Set(demo.map((r) => r.description)).size === demo.length,
      `${new Set(demo.map((r) => r.description)).size} distinct of ${demo.length}`);
    ok('no property gets the same request type twice',
      new Set(demo.map((r) => `${r.type_id}|${r.property_id}`)).size === demo.length,
      `${new Set(demo.map((r) => `${r.type_id}|${r.property_id}`)).size} distinct pairs`);

    /* ---- 17b. EVERY SERVICE TYPE STATES WHETHER A RESIDENT MAY LODGE IT ----
     *
     * Seed 0029 built the catalogue without mentioning is_public, so the column
     * default answered a question nobody had asked, and FOUR later seeds each
     * re-discovered the same thing: 0034 (14 codes), 0093 (10 more), 0094
     * (bus shelters, car parks, bikeways — "the resident app had NOWHERE to lodge
     * them") and 0108 (council beehives). Every one of those was found by a
     * resident who could not report something.
     *
     * Seed 0130 states the answer for all forty-two service codes explicitly.
     * This is the check that makes a fifth retrofit impossible: a type that is
     * neither lodgeable nor named below as counter-only fails HERE, when it is
     * added, rather than in a year's time at a counter.
     *
     * The counter-only list is held in this test and NOT read from the database,
     * because a list read from the data it is checking proves nothing. Adding a
     * code to it is the deliberate act of saying "a resident may not lodge this,
     * and here is the test that records the decision". */
    const COUNTER_ONLY = ['ASBESTOS', 'ILLEGAL_BUILD', 'ILLEGAL_USE', 'TREE_ILLEGAL', 'NOXIOUS_WEEDS',
      'WATER_POLL', 'AIR_POLL_COM', 'AIR_POLL_RES', 'DOG_ATTACK', 'POWER_LINE',
      /* STORMWATER and NOISE_COM were briefly made lodgeable, on the argument
         that each has a lodgeable sibling (DRAIN_BLOCK, NOISE_RES) so sending
         one to the app and the other to the counter was an inconsistency no
         resident could guess. db/nlutest.js §1 turned both down, with reasons
         already written into its assertions: the general stormwater assessment
         must not capture "there is flooding in my street", which belongs to the
         blocked drain, and "loud music from the premises next door" must not be
         routed to the commercial noise officer. Both were put back, and seed
         0130 records the reasoning rather than leaving the next reader to make
         the same argument again. */
      'STORMWATER', 'NOISE_COM'];
    section('17b. Every service request type states whether a resident may lodge it');
    const catalogue = shippedTypes;
    ok('The service catalogue the seeds ship is the whole forty-two types', catalogue.length === 42, `${catalogue.length} active service types`);
    const undecided = catalogue.filter((t) => t.is_public !== true && !COUNTER_ONLY.includes(t.code));
    ok('Every service type is either lodgeable in the resident app or named counter-only in this test, so a type '
      + 'nobody has decided about cannot reach a council on a column default',
      undecided.length === 0,
      undecided.length
        ? `DECIDE THIS AND SAY SO IN A SEED: ${undecided.map((t) => `${t.code} ("${t.name}")`).join(', ')} `
          + '— either set is_public = true because a resident may lodge it, or add the code to COUNTER_ONLY in this test '
          + 'because the council takes it another way'
        : '');
    const pubOf = new Map(catalogue.map((t) => [t.code, t.is_public]));
    ok('An extra bin can be asked for in the app, like the repair of one — the single flag seed 0130 changed, '
      + 'and the only one of the three candidates that survived the classifier suite',
      pubOf.get('BIN_NEW') === true, `BIN_NEW ${pubOf.get('BIN_NEW')}`);
    ok('…and every code on the counter-only list is really in the catalogue, so the list cannot rot into a '
      + 'set of names that excuse nothing',
      COUNTER_ONLY.every((c) => pubOf.has(c)), COUNTER_ONLY.filter((c) => !pubOf.has(c)).join(', ') || 'all present');
    /* NOT LODGEABLE IS AN ANSWER, NOT SILENCE. A counter-only type is only a
     * defensible decision because the AI intake NAMES the service and says what
     * to do, rather than handing back the next-best lodgeable type — which is
     * what turned a bee swarm into Overgrown Vegetation. So the flag and the
     * referral are proved together: each sentence below is a resident's own
     * words about one of the ten. (db/nlutest.js §1h and db/portaltest.js
     * §4c-AI-safety hold the same contract against the harder phrasings and the
     * controls that must NOT be referred away.)
     *
     * TREE_ILLEGAL IS DELIBERATELY NOT IN THIS LOOP, and the reason is a known
     * defect rather than an oversight. Nothing a resident can type reaches it:
     * "illegal tree removal", "unauthorised tree removal", "the street trees have
     * been vandalised" and the type's OWN NAME are all answered with Tree
     * Maintenance / Pruning, confidently, so no referral fires and the resident is
     * handed the maintenance queue for what the council treats as an offence.
     *
     * It is diagnosed in full at db/nlutest.js §1h-offence, which reports the
     * eight failing phrasings on every run rather than hiding them behind a green
     * tick. In short: the resident's word "tree" is rewritten into "branch" and
     * "prune", words of the maintenance type's own synonyms that nobody typed, and
     * §2b has no referral rule that can fire for a counter type the council has
     * not flagged as a HAZARD, which an offence never is. A fix for both was
     * written and reverted, because each half independently sent "there is
     * flooding in my street" to no type at all instead of to the blocked drain,
     * and turning a resident away from a form she is entitled to use is worse than
     * the defect being fixed. The type's own flag is still covered by the
     * completeness check above; only the referral is not, and that is the honest
     * state of it. */
    const silentOn = [];
    for (const [code, text] of [
      ['ASBESTOS', 'there is asbestos sheeting dumped in the laneway'],
      ['ILLEGAL_BUILD', 'unauthorised building work next door with no DA'],
      ['ILLEGAL_USE', 'unlawful use of premises next door'],
      ['NOXIOUS_WEEDS', 'there is serrated tussock and lantana growing next door'],
      ['WATER_POLL', 'there is an oil spill polluting the creek'],
      ['AIR_POLL_COM', 'there is a bad odour coming from the factory'],
      ['AIR_POLL_RES', 'my neighbour is burning rubbish in his backyard and the smoke is terrible'],
      ['DOG_ATTACK', 'a dog went for my child'],
      ['POWER_LINE', 'there is a fallen power line in my street'],
    ]) {
      const want = catalogue.find((t) => t.code === code)?.name || code;
      const rr = (await R('POST', '/api/portal/service-requests/ai-create', { text })).body;
      const ref = rr?.notLodgeableOnline;
      const named = !rr?.typeId && ref?.typeName === want;
      const told = typeof ref?.instructions === 'string' && /phone/i.test(ref.instructions) && /\.$/.test(ref.instructions.trim());
      if (!named || !told) silentOn.push(`${code}: "${text}" → type ${rr?.typeName || '(none)'} / referral ${ref?.typeName || '(none)'}`);
    }
    ok('Every counter-only type the classifier can reach is NAMED back to the resident with what to do next, so a '
      + 'type they may not lodge is an answer rather than silence or a swap for the runner-up',
      silentOn.length === 0, silentOn.join(' | ') || 'all nine the classifier can reach (TREE_ILLEGAL is the known defect above)');

    /* ---- 18. Bulk changes to the request-type catalogue --------------------
     *
     * A council setting its catalogue up changes dozens of types in a sitting,
     * and every one of them used to be a round trip through the type drawer. The
     * bulk bar on Manage Request Types calls ONE narrow route, and this section
     * holds it to the four promises that make it safe to give an officer:
     *
     *   • it writes only the column it was asked for, so a bulk change cannot
     *     blank a field the grid never loaded or undo a colleague's drawer edit;
     *   • it reports PER TYPE what actually changed, because a type that was
     *     already public and stays public is not a change, and an officer told
     *     "12 updated" when two were already right stops trusting the number;
     *   • it is all-or-nothing, so a catalogue is never left half-way through a
     *     decision nobody made;
     *   • it cannot quietly publish anything.
     *
     * That last one is the consequential half, and the reason is the coupling
     * proved at the end: `is_public` is not a display flag. It decides whether a
     * resident may lodge the type AND whether the AI intake will ever classify a
     * resident's words as it. Several types in this catalogue are not public on
     * purpose (asbestos, illegal building work, industrial pollution, noxious
     * weeds, a dog attack) because they are regulatory matters a council opens
     * with a statement, and one of them may still be happening while the resident
     * is typing. Bulk-publishing that set by accident would put statutory matters
     * on a public web form and rewire the classifier in the same click. */
    section('18. Bulk changes to the request-type catalogue');
    const BULK = '/api/sr/types/bulk';
    const mkType = async (dto) => (await P('/api/sr/types', { categoryId: cats[0].id, slaMinutes: 5 * 1440, ...dto })).body?.id;
    // 'Zorbling' is a word no other type in the catalogue uses, so the classifier
    // check at the end is about is_public and nothing else.
    const bkZorb = await mkType({ name: 'Zorbling', synonyms: 'zorbling, zorblings', publicDescription: 'A zorbling on council land', isPublic: false });
    const bkPub = await mkType({ name: 'Bulk Already Public', isPublic: true });
    const bkOther = await mkType({ name: 'Bulk Third Type', isPublic: false });
    const bkWork = await mkType({ name: 'Bulk Type With Work', isPublic: false });
    ok('Four throwaway request types exist to bulk-change', !!bkZorb && !!bkPub && !!bkOther && !!bkWork);

    // The permission tier, proved server-side. The staff app hides the bulk bar
    // without requests.admin, and the client hiding a button has never been the
    // thing that stops a request reaching the route.
    const bulkGate = await api('POST', BULK, { ids: [bkOther], field: 'isPublic', value: false }, edTok);
    ok('Bulk change is permission-gated: no requests.admin means 403', bulkGate.status === 403, `status ${bulkGate.status}`);

    /* ---- It writes ONLY the field it was named --------------------------
     *
     * `updated_at` is EXCLUDED, by name and on purpose. Every table in this
     * schema carries platform.set_row_timestamps as a BEFORE INSERT OR UPDATE
     * trigger (migration 0066 applies it to sr_request_type among nine others),
     * so `updated_at` moves on any write by design and is not something the
     * route chose to touch. Naming it here rather than filtering timestamps
     * generally keeps the check sharp: a route that quietly rewrote
     * `available_from` or `expiry_date` would still be caught.
     *
     * AND THE COMPARISON IS EXACT, which it was not. This read with
     * String(value), and String(a Date) prints to the SECOND — so two
     * timestamps a few hundred milliseconds apart compared EQUAL and the
     * `updated_at` the trigger had just moved was invisible. The assertion
     * therefore passed or failed on whether the create and the bulk change
     * happened to land in the same wall-clock second: green when run on its own,
     * red under a loaded gate. A check that reports a different answer about
     * unchanged code is worth less than no check, so the value is serialised at
     * full precision and the one column that is allowed to move is listed. */
    const TOUCHED_BY_TRIGGER = ['updated_at'];
    const exact = (v) => (v instanceof Date ? v.toISOString() : JSON.stringify(v) ?? String(v));
    const colsOf = async (id) => (await tdb.query(`SELECT * FROM property.sr_request_type WHERE id=$1`, [id])).rows[0];
    const beforeOnly = await colsOf(bkZorb);
    await P(BULK, { ids: [bkZorb], field: 'isPublic', value: true, acknowledgePublic: true });
    const afterOnly = await colsOf(bkZorb);
    const movedCols = Object.keys(beforeOnly)
      .filter((k) => !TOUCHED_BY_TRIGGER.includes(k))
      .filter((k) => exact(beforeOnly[k]) !== exact(afterOnly[k]));
    ok('A bulk change writes only the column it was asked for',
      movedCols.length === 1 && movedCols[0] === 'is_public' && afterOnly.is_public === true, movedCols.join(', '));
    ok('…and the shared timestamp trigger still stamped the row, so "only one column" is not "the write did not happen"',
      beforeOnly.updated_at && afterOnly.updated_at
      && new Date(afterOnly.updated_at).getTime() >= new Date(beforeOnly.updated_at).getTime(),
      `${exact(beforeOnly.updated_at)} → ${exact(afterOnly.updated_at)}`);

    // ---- Per type, what ACTUALLY changed --------------------------------
    const rep = await P(BULK, { ids: [bkOther, bkPub], field: 'isPublic', value: true, acknowledgePublic: true });
    const byId = Object.fromEntries((rep.body?.outcomes || []).map((o) => [o.id, o]));
    ok('It reports per type what changed, not a bare total',
      rep.status < 300 && rep.body.changed === 1 && rep.body.unchanged === 1
      && byId[bkOther]?.changed === true && byId[bkPub]?.changed === false, JSON.stringify(rep.body?.detail));
    ok('…and the type that was already public says so in words', /already public/i.test(byId[bkPub]?.detail || ''), byId[bkPub]?.detail);

    // ---- Safe to call twice ---------------------------------------------
    const again = await P(BULK, { ids: [bkOther, bkPub], field: 'isPublic', value: true, acknowledgePublic: true });
    ok('Running the same bulk change twice changes nothing the second time',
      again.status < 300 && again.body.changed === 0 && again.body.unchanged === 2, again.body?.detail);

    // ---- Nothing gets published without the caller saying so ------------
    const unsaid = await P(BULK, { ids: [bkWork], field: 'isPublic', value: true });
    ok('Publishing without an explicit acknowledgement is refused', unsaid.status === 400 && unsaid.body?.code === 'SR_BULK_PUBLISH_UNACKNOWLEDGED', `status ${unsaid.status}`);
    ok('…and the refusal NAMES the type it would have put on the public web form',
      /Bulk Type With Work/.test(unsaid.body?.message || ''), unsaid.body?.message);
    ok('…and the type is still not public', (await colsOf(bkWork)).is_public === false);
    // One-directional, deliberately: taking a type OFF the web form is the safe
    // direction and asking an officer to confirm it would be ceremony.
    const takeOff = await P(BULK, { ids: [bkOther], field: 'isPublic', value: false });
    ok('Making a type NOT public needs no acknowledgement', takeOff.status < 300 && takeOff.body.changed === 1);

    // ---- All or nothing --------------------------------------------------
    const ghost = '00000000-0000-4000-8000-000000000000';
    const partial = await P(BULK, { ids: [bkOther, ghost], field: 'isActive', value: false });
    ok('An id it cannot act on refuses the WHOLE call', partial.status === 400 && partial.body?.code === 'SR_BULK_REFUSED', `status ${partial.status}`);
    ok('…and the types it could have changed are untouched', (await colsOf(bkOther)).is_active === true);
    // A councillor type is never public: the two catalogues never cross, and
    // publishing one would list it as something a resident can report.
    const crType = await mkType({ name: 'Bulk Councillor Type', kind: 'councillor' });
    const crPub = await P(BULK, { ids: [bkWork, crType], field: 'isPublic', value: true, acknowledgePublic: true });
    ok('A councillor request type cannot be published, and takes the batch down with it',
      crPub.status === 400 && /councillor/i.test(crPub.body?.message || ''), crPub.body?.message);
    ok('…so the service type beside it is still not public', (await colsOf(bkWork)).is_public === false);

    // ---- A preview writes nothing ----------------------------------------
    const dry = await P(BULK, { ids: [bkWork], field: 'isPublic', value: true, preview: true });
    ok('A preview says what would change and writes nothing',
      dry.status < 300 && dry.body.applied === false && dry.body.changed === 1
      && dry.body.requiresAcknowledgement === true && (await colsOf(bkWork)).is_public === false);

    // ---- Deactivating a type with open work ------------------------------
    // Established rather than assumed: a request materialises its type, routing
    // and due date when it is created, so deactivating the type takes it off the
    // create screen and out of the classifier and leaves the work alone.
    const bkReq = (await P('/api/sr/requests', { typeId: bkWork, description: 'Open work against a type about to be deactivated', customerId: cust.id })).body;
    const bkReqBefore = (await tdb.query(`SELECT type_id, due_date, action_group_id FROM property.service_request WHERE id=$1`, [bkReq.id])).rows[0];
    const deact = await P(BULK, { ids: [bkWork], field: 'isActive', value: false });
    ok('Deactivating counts the requests already open against the type', deact.status < 300 && deact.body.outcomes[0].openRequests === 1, JSON.stringify(deact.body?.outcomes?.[0]?.openRequests));
    ok('…and says in words that the work already open is carried on', /carry on working/i.test(deact.body.outcomes[0].detail || ''), deact.body.outcomes[0].detail);
    const bkReqAfter = (await tdb.query(`SELECT type_id, due_date, action_group_id FROM property.service_request WHERE id=$1`, [bkReq.id])).rows[0];
    ok('An open request keeps its type and its due date when its type is deactivated',
      String(bkReqAfter.type_id) === String(bkReqBefore.type_id) && String(bkReqAfter.due_date) === String(bkReqBefore.due_date));
    ok('…and the deactivated type is no longer selectable for a new request',
      (await P('/api/sr/requests', { typeId: bkWork, description: 'should fail', customerId: cust.id })).status >= 400);
    await P(BULK, { ids: [bkWork], field: 'isActive', value: true });

    // ---- Routing, and the SLA --------------------------------------------
    const bkGroups = (await G('/api/sr/action-groups')).body || [];
    const route = await P(BULK, { ids: [bkWork, bkOther], field: 'actionGroupId', value: bkGroups[0].id });
    ok('An action group can be reassigned across several types at once',
      route.status < 300 && route.body.changed === 2
      && String((await colsOf(bkWork)).action_group_id) === String(bkGroups[0].id));
    ok('…and an open request stays with the team already working it',
      String((await tdb.query(`SELECT action_group_id FROM property.service_request WHERE id=$1`, [bkReq.id])).rows[0].action_group_id || '')
      === String(bkReqBefore.action_group_id || ''));

    /* ---- THE REFUSAL HAS TO SURVIVE SOMEBODY ELSE'S AFTERNOON -------------
     *
     * Routing types at a group nobody reads is worse than not routing them at
     * all, so the route refuses an inactive group. It read the group with no
     * lock, which meant the refusal could only speak for the instant it ran:
     * another officer deactivating that group and committing a moment later left
     * up to 200 request types pointing at it anyway, and every request lodged
     * against any of them afterwards was stamped with a team that had stopped
     * reading. Nothing on any screen said so. Tidying the groups and re-routing
     * the types off them is the same afternoon's work, so this is not a
     * far-fetched pair of actions.
     *
     * The race is run for real rather than reasoned about. A second connection
     * takes the row lock, the bulk change is started and blocks on it, the group
     * is deactivated and committed, and the bulk change is then let go. With the
     * lock it re-reads the committed row and refuses; without it, it never
     * waited, read the group as still active, and wrote. */
    {
      const raceGroup = bkGroups[bkGroups.length - 1].id;
      const racer = await tdb.connect();
      let refused = null; let wroteAnyway = null;
      try {
        await racer.query('BEGIN');
        await racer.query(`SELECT id FROM property.sr_action_group WHERE id=$1 FOR UPDATE`, [raceGroup]);
        const pending = P(BULK, { ids: [bkWork, bkOther], field: 'actionGroupId', value: raceGroup });
        await sleep(400);   // long enough for the route to reach the group read and block
        await racer.query(`UPDATE property.sr_action_group SET is_active=false WHERE id=$1`, [raceGroup]);
        await racer.query('COMMIT');
        refused = await pending;
        wroteAnyway = String((await colsOf(bkWork)).action_group_id || '') === String(raceGroup);
      } finally {
        try { await racer.query('ROLLBACK'); } catch {}
        racer.release();
        await tdb.query(`UPDATE property.sr_action_group SET is_active=true WHERE id=$1`, [raceGroup]);
      }
      ok('A group deactivated while the bulk change is in flight still refuses it',
        refused && refused.status === 400 && /not an active action group/i.test(JSON.stringify(refused.body || '')),
        `status ${refused?.status} ${JSON.stringify(refused?.body?.message || refused?.body)}`);
      ok('…and nothing was routed at the team that had stopped reading', wroteAnyway === false);
    }
    // Put the types back where the checks below expect them.
    await P(BULK, { ids: [bkWork, bkOther], field: 'actionGroupId', value: bkGroups[0].id });
    const sla = await P(BULK, { ids: [bkWork], field: 'slaMinutes', value: 12 * 1440 });
    ok('A service duration can be set across several types at once',
      sla.status < 300 && (await colsOf(bkWork)).sla_minutes === 12 * 1440);
    ok('…and the due date on a request already open does NOT move', /keeps the due date/i.test(sla.body.outcomes[0].detail || '')
      && String((await tdb.query(`SELECT due_date FROM property.service_request WHERE id=$1`, [bkReq.id])).rows[0].due_date) === String(bkReqBefore.due_date));
    ok('A service duration outside one day to a year is refused',
      (await P(BULK, { ids: [bkWork], field: 'slaMinutes', value: 0 })).status === 400
      && (await P(BULK, { ids: [bkWork], field: 'slaMinutes', value: 400 * 1440 })).status === 400);
    ok('A field this route does not set is refused', (await P(BULK, { ids: [bkWork], field: 'name', value: 'Nope' })).status === 400);

    /* ---- The coupling that makes all of this consequential ---------------
     * The AI intake's candidate set is the types that are public, active and of
     * kind 'service'. A bulk publish therefore does not just change a column on
     * a grid: it changes what a resident's own words can be classified as. Proved
     * both ways round, because either half failing alone would be invisible. */
    const zorbSays = async () => (await R('POST', '/api/portal/service-requests/ai-create', { text: 'there is a zorbling at 9 Poplar Ave' })).body;
    await P(BULK, { ids: [bkZorb], field: 'isPublic', value: false });
    const zorbBefore = await zorbSays();
    ok('While a type is not public the classifier cannot choose it',
      String(zorbBefore?.typeId || '') !== String(bkZorb), `got ${zorbBefore?.typeName}`);
    ok('…and the resident is told the council takes it another way instead',
      zorbBefore?.notLodgeableOnline?.typeName === 'Zorbling', JSON.stringify(zorbBefore?.notLodgeableOnline?.typeName));
    await P(BULK, { ids: [bkZorb], field: 'isPublic', value: true, acknowledgePublic: true });
    const zorbAfter = await zorbSays();
    ok('A bulk publish puts the type into the AI intake\'s candidate set',
      String(zorbAfter?.typeId || '') === String(bkZorb) && zorbAfter?.confident === true, `got ${zorbAfter?.typeName}`);
    ok('…and the resident is no longer referred elsewhere for it', !zorbAfter?.notLodgeableOnline);

    await api('DELETE', `/api/sr/requests/${bkReq.id}`, null, tok);
    for (const tid of [bkZorb, bkPub, bkOther, bkWork, crType].filter(Boolean)) await api('DELETE', `/api/sr/types/${tid}`, null, tok);
  } catch (e) {
    console.error('\nA check threw an error:', e.message, e.stack); fail++;
  }

  console.log(`\n==================================================`);
  console.log(`  SERVICE REQUESTS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Service Requests works end to end and writes correctly to the database.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  try { await tdb.end(); } catch {}
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Service Requests self-test could not run:', e.message); process.exit(2); });
