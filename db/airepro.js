/* Focused reproduction: does the AI request classify "barking dog at 9 Poplar
 * Avenue" to Dog Barking and extract the address? Boots a throwaway DB + API. */
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_airepro';
const PORT = 3987;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL not set'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(600);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}
(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
  execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('server did not start'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  // Confirm the seeded catalogue.
  const dog = (await tdb.query(`SELECT id, name, synonyms, is_public, is_active, kind FROM property.sr_request_type WHERE code='DOG_BARKING'`)).rows[0];
  console.log('DOG_BARKING seed row:', JSON.stringify(dog));
  const pubCount = (await tdb.query(`SELECT count(*) FROM property.sr_request_type WHERE is_public AND is_active AND kind='service'`)).rows[0].count;
  console.log('public service types:', pubCount);

  // Register resident + property.
  const custA = (await tdb.query(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`)).rows[0];
  await tdb.query(`UPDATE property.customer SET email='airepro@example.com' WHERE id=$1`, [custA.id]);
  const prop = (await tdb.query(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`)).rows[0];
  await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`, [prop.id, custA.id]);
  const reg = await api('POST', '/api/portal/register', { email: 'airepro@example.com', password: 'secretA1' });
  const tok = reg.body?.token;
  console.log('register status', reg.status, 'tok?', !!tok);

  const cases = [
    'barking dog at 9 Poplar Avenue',
    'Barking dog at 9 Poplar Ave',
    'There is a dog barking constantly next door at 9 Poplar Avenue',
    'noisy dog keeps barking all night 12 Oak Street',
    'pothole on 65 Homebush Rd',
    'the pavement is damaged outside 3 Smith Street',
  ];
  for (const text of cases) {
    const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
    console.log(`\nINPUT: "${text}"`);
    if (r.status >= 300) { console.log('  STATUS', r.status, r.text?.slice(0, 200)); continue; }
    const b = r.body;
    console.log(`  -> type: ${b.typeName}  category: ${b.category}  confident: ${b.confident}  engine: ${b.engine}`);
    console.log(`  -> address: ${JSON.stringify(b.address)}  locationKind: ${b.locationKind}`);
    console.log(`  -> candidates: ${JSON.stringify(b.candidates)}`);
    console.log(`  -> fields: ${JSON.stringify(b.fields)}`);
  }
  await cleanup(admin);
  process.exit(0);
})().catch(async (e) => { console.error('ERR', e); process.exit(1); });
