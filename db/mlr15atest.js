/* =============================================================================
 * LGERP build 15a: Utilities, Registry & Enterprises.
 *
 *   1. The module holds only what no other module does: one pack, no
 *      council named on the menu, every service named by what it is, and the
 *      services handled elsewhere listed with where they are handled.
 *   2. The three menu groups filter the records.
 *   3. Migration 0474 tidies a database that loaded the 14a packs, without
 *      deleting anything or overwriting a council's own wording.
 *   4. The menu, the resident app, the assistant, the document and the stamp.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr15a-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr15atest';
const PORT = 4415;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'apps', 'web', 'src');
const API = path.join(ROOT, 'apps', 'api', 'src');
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
/** A calendar date, built from local components (never toISOString). */
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plusDays = (n) => { const d = new Date(); return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };
const asYmd = (v) => (v instanceof Date ? ymd(v) : String(v || '').slice(0, 10));
/** Source with comment furniture stripped, so a check never passes on a comment. */
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;,{}()])\/\/[^\n]*/gm, '$1');

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP 15a self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false',
      LGERP_SECRET_KEY_FILE: KEYRING, AGENCY_DISPATCH: 'false', TRANSCRIPT_POLL: 'false' }, stdio: process.env.MLR_DEBUG ? 'inherit' : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const login = async (u, p) => (await api('POST', '/api/auth/login', { username: u, password: p })).body?.token;
    const staff = await login('gloria', 'lgerp');
    ok('The administrator signs in', !!staff);
    const P = (p, b, t = staff) => api('POST', p, b, t);
    const G = (p, t = staff) => api('GET', p, null, t);
    const PUT = (p, b, t = staff) => api('PUT', p, b, t);

    /* ===================================================================== */
    section('1. One pack, named by what each service is');
    const packs = await G('/api/council-services/packs');
    ok('Only one service pack is offered', packs.status === 200 && packs.body.length === 1, JSON.stringify((packs.body || []).map((p) => p.code)));
    const pk = (packs.body || [])[0] || { names: [], handledElsewhere: [] };
    ok('…and it names no council in its title', !/lockhart|norfolk/i.test(pk.council), pk.council);
    const names = pk.names.map((n) => n.name);
    ok('Every service in it is named by what it is, with no council in the name', names.length >= 2 && names.every((n) => !/lockhart|norfolk|radio norfolk/i.test(n)), names.join('; '));
    ok('…the electricity and telecom accounts',
      ['Electricity Supply Account (metered)', 'Telephone and Internet Service Account'].every((n) => names.includes(n)));
    ok('No service another module already handles is in the pack (fire permit, wastewater, stock, reserve use, Justice of the Peace)',
      !pk.names.some((n) => /fire permit|wastewater|stock and pasturage|reserve use|justice of the peace/i.test(n.name)));
    ok('Every service sits in one of the three menu groups', pk.names.every((n) => ['Utilities', 'Registry and licensing', 'Council enterprises'].includes(n.category)));
    const he = pk.handledElsewhere || [];
    ok('The pack lists the services handled in another module, with the module', he.length >= 10 && he.every((h) => h.service && h.where)
      && he.some((h) => /Appointments/.test(h.where)) && he.some((h) => /Permits & Approvals \(Open burning/.test(h.where)) && he.some((h) => /Programs/.test(h.where)) && he.some((h) => /Leases and Licences/.test(h.where)));
    const types = (await one(`SELECT count(*)::int AS n FROM property.permit_type WHERE code IN ('BURNING','OSSM_OPERATE','KEEP_LIVESTOCK','PUBLIC_EVENT','ROAD_OPENING','FIREWORKS','PARK_HIRE','CARAVAN_PARK')`)).n;
    ok('…and each permit it points to really is a permit type in Permits & Approvals', types === 8, String(types));
    const groups = await G('/api/council-services/groups');
    ok('The three menu groups are Utility Accounts, Registry & Licensing and Council Enterprises', groups.status === 200 && groups.body.map((g) => g.label).join('|') === 'Utility Accounts|Registry & Licensing|Council Enterprises');

    /* ===================================================================== */
    section('2. The menu groups filter the records');
    const ld = await P('/api/council-services/packs/norfolk/load', {});
    ok('The pack loads', ld.status < 300 && ld.body.added === pk.names.length, msgOf(ld));
    await P('/api/council-services/types', { code: 'ENT-OWN', name: 'Council Enterprise Service', category: 'Council enterprises', kind: 'licence', termMonths: 12 });
    await P('/api/council-services/types', { code: 'REG-OWN', name: 'Council Registry Licence', category: 'Registry and licensing', kind: 'licence', termMonths: 12 });
    const all = (await G('/api/council-services/types')).body || [];
    const T = (c) => all.find((t) => t.code === c);
    const cust = (await one(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`)).id;
    for (const [c, fee, details] of [['NIRC-TELECOM', 40, { service: 'Mobile', plan: 'Basic' }], ['REG-OWN', 95, {}], ['ENT-OWN', 25, {}]]) {
      const t = T(c); await PUT(`/api/council-services/types/${t.id}`, { ...t, feeAmount: fee, feeTaxable: false }); await P(`/api/council-services/types/${t.id}/confirm`, {});
      const r = await P('/api/council-services/records', { typeId: t.id, customerId: cust, details, bookedFor: t.kind === 'booking' ? plusDays(2) : undefined, quantity: t.kind === 'booking' ? 1 : undefined });
      if (r.status >= 300) console.log('    (lodging', c, 'failed:', msgOf(r), ')');
    }
    const gU = await G('/api/council-services/records?group=utilities'), gR = await G('/api/council-services/records?group=registry'), gE = await G('/api/council-services/records?group=enterprises'), gA = await G('/api/council-services/records');
    ok('Utility Accounts lists only the utility records', gU.status === 200 && gU.body.length === 1 && gU.body.every((r) => r.category === 'Utilities'), JSON.stringify(gU.body?.map((r) => r.typeName)));
    ok('Registry & Licensing lists only the registry records', gR.status === 200 && gR.body.length === 1 && gR.body[0].typeName === 'Council Registry Licence');
    ok('Council Enterprises lists only the enterprise records', gE.status === 200 && gE.body.length === 1 && gE.body[0].typeName === 'Council Enterprise Service');
    ok('All Records lists all three', gA.status === 200 && gA.body.length === 3);
    const gX = await G('/api/council-services/records?group=atlantis');
    ok('…and a group the menu does not list is refused', gX.status === 400);

    /* ===================================================================== */
    section('3. Migration 0474 on a database that loaded the 14a packs');
    const mig = read(path.join(__dirname, 'migrations', '0474_utilities_registry_enterprises_15a.sql'));
    // A database as 14a left it: the Lockhart pack, the old Norfolk names, one renamed by the council.
    await tdb.query(`DELETE FROM property.csvc_record`); await tdb.query(`DELETE FROM property.csvc_type`);
    await tdb.query(`INSERT INTO property.csvc_type (code, name, category, kind, pack, resident_online, is_active, description) VALUES
      ('LSC-POOLPASS','Swimming pool season pass','Recreation and pools','membership','lockhart',true,true,'x'),
      ('NIRC-BURN','Fire permit','Fire and emergency','licence','norfolk',true,true,'x'),
      ('NIRC-JP','Justice of the Peace appointment','Customer services','booking','norfolk',true,true,'x'),
      ('NIRC-ELEC','Electricity supply account','Utilities','account','norfolk',true,true,'A Norfolk Island Electricity supply to a premises: a supply charge each period and a charge for each unit used, from meter readings.'),
      ('NIRC-LIGHTER','Lighterage cargo','Ports and transport','booking','norfolk',true,true,'x'),
      ('NIRC-TELECOM','Our island phone service','Utilities','account','norfolk',true,true,'x')`);
    await tdb.query(`UPDATE property.csvc_type SET billing_cycle='monthly' WHERE kind='account'`).catch(() => {});
    const pool = await one(`SELECT id FROM property.csvc_type WHERE code='LSC-POOLPASS'`);
    const kept = await one(`INSERT INTO property.csvc_record (reference, type_id, customer_id, status, details) VALUES ('POOL-9001',$1,$2,'active','{}'::jsonb) RETURNING id`, [pool.id, cust]);
    await tdb.query(mig);
    const row = async (c) => one(`SELECT name, category, description, is_active, resident_online FROM property.csvc_type WHERE code=$1`, [c]);
    const pp = await row('LSC-POOLPASS'), fb = await row('NIRC-BURN'), jp = await row('NIRC-JP');
    ok('A service from the Lockhart pack is switched off and taken out of the app, not deleted', pp && pp.is_active === false && pp.resident_online === false);
    ok('…and so are the Norfolk services other modules handle (fire permit, Justice of the Peace)', fb.is_active === false && jp.is_active === false && fb.resident_online === false);
    ok('…a record already lodged against one is still there and can be opened', (await G(`/api/council-services/records/${kept.id}`)).status === 200);
    const el = await row('NIRC-ELEC'), lt = await row('NIRC-LIGHTER'), tc = await row('NIRC-TELECOM');
    ok('A service that stays is renamed by what it is, with its description', el.name === 'Electricity Supply Account (metered)' && el.is_active && !/Norfolk/.test(el.description), JSON.stringify(el));
    ok('…cargo moves into Council enterprises with its new name', lt.name === 'Ship-to-Shore Cargo Handling (Lighterage)' && lt.category === 'Council enterprises');
    ok('…but a name the council changed itself is left alone', tc.name === 'Our island phone service');
    await tdb.query(mig);
    ok('Running it again changes nothing more', (await row('NIRC-TELECOM')).name === 'Our island phone service' && (await row('NIRC-ELEC')).name === 'Electricity Supply Account (metered)');
    ok('The migration deletes nothing', !/\bDELETE\b|\bDROP\b|\bTRUNCATE\b/i.test(mig));

    /* ===================================================================== */
    section('4. The menu, the app, the assistant, the document and the stamp');
    const app = code(path.join(WEB, 'App.tsx'));
    const ws = read(path.join(WEB, 'CouncilServicesWorkspace.tsx'));
    const mods = read(path.join(WEB, 'Modules.ts'));
    ok('The menu heading is Utilities, Registry & Enterprises', /key: 'councilsvc', menu: 'Utilities, Registry & Enterprises'/.test(mods));
    ok('The menu lists Utility Accounts, Registry & Licensing and Council Enterprises', /\['dashboard', 'utilities', 'registry', 'enterprises', 'records', 'due'/.test(app)
      && /label: 'Utility Accounts'/.test(ws) && /label: 'Registry & Licensing'/.test(ws) && /label: 'Council Enterprises'/.test(ws) && /label: 'Service Packs'/.test(ws));
    const menuRows = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
    ok('Nothing on the staff menu names Lockhart or Norfolk', !menuRows.some((r) => /lockhart|norfolk/i.test(`${r.label} ${r.section}`)) && !/(label|menu|name): '[^']*(Lockhart|Norfolk)/.test(mods + code(path.join(WEB, 'App.tsx'))));
    ok('…and the menu record knows the module by its new name', menuRows.filter((r) => r.section === 'Utilities, Registry & Enterprises').length >= 9 && !menuRows.some((r) => r.section === 'Council Services'));
    ok('The type form chooses its menu group from the list', /Menu group/.test(ws) && /SERVICE_GROUP_TABS\.map\(\(g\) => <option key=\{g\.key\} value=\{g\.category\}>/.test(ws));
    ok('The Service Packs screen shows what is handled in another module', /Already handled in another module/.test(ws) && /handledElsewhere/.test(ws));
    const cat = read(path.join(API, 'config', 'modules.catalogue.ts'));
    ok('The module switches carry the new name on both sides', /key: 'councilsvc', side: 'staff', label: 'Utilities, Registry & Enterprises'/.test(cat) && /key: 'council_services', side: 'resident', label: 'Utilities, Registry & Enterprises'/.test(cat) && /covers: \['Utilities, Registry & Enterprises'\]/.test(cat));
    for (const dir of [MOB, MOB2]) {
      const home = read(path.join(dir, 'screens', 'HomeScreen.tsx')), hdr = read(path.join(dir, 'components', 'AppHeader.tsx')), scr = read(path.join(dir, 'screens', 'CouncilServicesScreen.tsx'));
      ok(`The resident app uses the new name on the home tile and the menu, and a title that fits a phone on the screen (${path.basename(path.dirname(dir))})`, /label: 'Utilities, Registry & Enterprises'/.test(home) && /label: 'Utilities, Registry & Enterprises'/.test(hdr) && /title="Utilities & Registry"/.test(scr) && !/'Council Services'/.test(home + hdr));
    }
    const sa = read(path.join(API, 'staffassist', 'staffassist.service.ts'));
    ok('Ask iConcierge sends each kind of service to its own menu item, and no longer sends a pool pass, the bus or a caravan park here',
      /screen: \/\^Utility Accounts\$\/i/.test(sa) && /screen: \/\^Registry & Licensing\$\/i/.test(sa) && /screen: \/\^Council Enterprises\$\/i/.test(sa) && !/caravan park\|pool|community bus\|independent living/.test(sa) && !/section: \/Council Services\/i/.test(sa));
    const doc = read(path.join(ROOT, 'docs', 'lgerp-council-services.md'));
    ok('The document maps every service of both councils, saying which module handles it or that it is held', /Magnolia Lodge independent living units \| Registers, Leases and Licences/.test(doc) && /Community Services Bus \| Not built: held/.test(doc) && /Fire Service \(fire permits\) \| Permits & Approvals/.test(doc) && /Justices of the Peace \| Appointments/.test(doc) && !/Council Services \(new\)/.test(doc));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-15a', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    const top = wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'));
    ok('What\'s New records this delivery', wn.includes('Utilities, Registry & Enterprises: build crm-2026-11-15'));
    const words = [ws, doc, top, mig, read(path.join(API, 'council-services', 'council-packs.ts')), read(path.join(MOB, 'screens', 'CouncilServicesScreen.tsx'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
