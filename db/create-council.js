#!/usr/bin/env node
/* =============================================================================
 * create-council.js: A NEW, EMPTY COUNCIL BESIDE THE ONES ALREADY RUNNING
 * (build 56; first for Lockhart Shire Council's demonstration).
 *
 *   DATABASE_URL=postgres://<admin>@<server>/postgres \
 *     node db/create-council.js --code LOCKHART --name "Lockhart Shire Council"
 *
 *   --database lgerp_lockhart   the database to create (default lgerp_<code>)
 *   --state NSW                 the council's state (default NSW)
 *
 * What it does, in order, and nothing else:
 *   1. Refuses if the database already exists. It never resets, drops or seeds
 *      a database that is already there, so it cannot touch a live council or
 *      the demonstration database.
 *   2. Creates the database and runs every migration.
 *   3. Seeds it CLEAN (node run.js seed --clean): the reference lists (lookups,
 *      public holidays, standard settings) and none of the demonstration
 *      customers, properties, rates, requests or bookings.
 *   4. Gives it the council's code and name, before anything is encrypted under
 *      the code, and puts the administrator account under a forced password
 *      change.
 *   5. Prints the entry to add to the server's TENANT_REGISTRY.
 *
 * Then load the council's own data through Administration, Set Up Your Council
 * (docs/LGERP-practical-migration.md says in what order, for a council moving
 * from Practical).
 * ===========================================================================*/
const { Client } = require('pg');
const { execFileSync } = require('child_process');
const path = require('path');

const arg = (name, dflt = '') => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? String(process.argv[i + 1]) : dflt; };
const code = arg('code').toUpperCase();
const name = arg('name').trim();
const state = arg('state', 'NSW').toUpperCase();
const database = arg('database', `lgerp_${code.toLowerCase()}`);

function fail(msg) { console.error(msg); process.exit(2); }
if (!/^[A-Z][A-Z0-9_]{1,30}$/.test(code)) fail('Give the council a code: --code LOCKHART (capitals, digits or _, starting with a letter).');
if (code === 'DEMO') fail('DEMO is the demonstration council. Choose the council\'s own code.');
if (name.length < 3 || name.length > 200) fail('Give the council\'s name: --name "Lockhart Shire Council".');
if (!/^[a-z][a-z0-9_]{1,62}$/.test(database)) fail(`"${database}" is not a database name this tool will create (lower case, digits and _).`);
if (!['NSW', 'VIC', 'QLD', 'SA', 'WA', 'TAS', 'NT', 'ACT'].includes(state)) fail(`"${state}" is not an Australian state or territory code.`);
if (!process.env.DATABASE_URL) fail('Set DATABASE_URL to the server\'s postgres (administration) database.');

(async () => {
  const adminUrl = new URL(process.env.DATABASE_URL); adminUrl.pathname = '/postgres';
  const admin = new Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    const exists = (await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [database])).rowCount;
    if (exists) fail(`The database ${database} already exists. This tool only ever makes a new one, so it has changed nothing.`);
    await admin.query(`CREATE DATABASE "${database}"`);
  } finally { await admin.end(); }

  const target = new URL(process.env.DATABASE_URL); target.pathname = '/' + database;
  const env = { ...process.env, DATABASE_URL: target.toString(), LGERP_SEED_PROFILE: 'clean' };
  delete env.LGERP_TEMPLATE_STATE;
  console.log(`Created ${database}. Migrating...`);
  execFileSync('node', ['run.js', 'migrate'], { cwd: __dirname, env, stdio: 'inherit' });
  console.log('Seeding the reference lists only (no demonstration data)...');
  execFileSync('node', ['run.js', 'seed', '--clean'], { cwd: __dirname, env, stdio: 'inherit' });

  const db = new Client({ connectionString: target.toString() });
  await db.connect();
  try {
    await db.query('BEGIN');
    const n = (await db.query(`SELECT count(*)::int AS n FROM platform.council`)).rows[0].n;
    if (n !== 1) throw new Error(`Expected one council row in the new database, found ${n}.`);
    await db.query(`UPDATE platform.council SET code=$1, name=$2, jurisdiction=$3, updated_at=now()`, [code, name, state]);
    await db.query(`UPDATE platform.app_user SET must_change_password=true WHERE NOT is_service_account`);
    await db.query('COMMIT');
    const counts = (await db.query(`SELECT (SELECT count(*) FROM property.customer)::int AS customers, (SELECT count(*) FROM property.property)::int AS properties`)).rows[0];
    console.log(`\n${name} (${code}) is ready in ${database}: ${counts.customers} customers, ${counts.properties} properties.`);
  } catch (e) { await db.query('ROLLBACK').catch(() => {}); throw e; } finally { await db.end(); }

  const masked = new URL(target.toString()); if (masked.password) masked.password = '********';
  console.log('\nAdd this entry to TENANT_REGISTRY in the server\'s .env (with the real password), then restart the API:');
  console.log(`  {"code":"${code}","connectionString":"${masked.toString()}"}`);
  console.log('\nSign in as gloria with the install\'s starting password; you will be asked to change it.');
  console.log('Then: Administration, Council Identity (logo and details), and Set Up Your Council to load the data.');
})().catch((e) => { console.error(`create-council stopped: ${e.message}`); process.exit(1); });
