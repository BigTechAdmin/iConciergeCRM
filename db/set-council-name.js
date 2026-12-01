#!/usr/bin/env node
/**
 * set-council-name.js — name the council, from the command line.
 *
 *   node db/set-council-name.js "Armidale Regional Council"
 *
 * WHY THIS EXISTS
 * A fresh install is called "Demo Regional Council", and that name is printed on
 * every rate notice, certificate, invoice, letter and receipt the system
 * produces. It is the first item on the go-live checklist and, for a real
 * council install, it is the one thing that is certainly wrong before anybody
 * has even signed in. Administration → Council Identity fixes it in the product;
 * this exists so Setup can ask the question at the moment somebody is already
 * answering questions, and so a clean install is never handed over wearing
 * somebody else's name.
 *
 * It writes ONLY the name. The council CODE is the tenant key — it is inside the
 * registry, the clients' X-Council-Code header and the authentication tag on
 * every stored secret — and changing it is a deployment operation, not a field.
 * See apps/api/src/config/council-identity.service.ts for the whole reasoning.
 *
 * Connects with DATABASE_URL (or PG* env), like every other script in db/.
 * Idempotent, and safe to run against a database that already carries data.
 */
const { Client } = require('pg');

const name = String(process.argv[2] ?? '').trim();

(async () => {
  if (!name) {
    console.error('Usage: node set-council-name.js "The Council\'s Name"');
    process.exit(2);
  }
  if (name.length < 3 || name.length > 200) {
    console.error(`"${name}" is not a council name — it must be between 3 and 200 characters.`);
    process.exit(2);
  }
  const client = new Client(
    process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : {});
  try {
    await client.connect();
  } catch (e) {
    console.error(`Could not reach the database (${e.message}). Set DATABASE_URL and try again.`);
    process.exit(2);
  }
  try {
    // Attributed to the system account, so the audit row the trigger writes
    // (migration 0200) names something rather than nobody.
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.current_user_id',
                         COALESCE((SELECT id::text FROM platform.app_user WHERE username='system'), ''), true)`);
    const r = await client.query(
      `UPDATE platform.council SET name = $1, updated_at = now()
        WHERE id = (SELECT id FROM platform.council ORDER BY created_at LIMIT 1)
        RETURNING code::text AS code, name`, [name]);
    await client.query('COMMIT');
    if (!r.rows.length) {
      console.error('There is no council record in this database. Run `node run.js migrate` first.');
      process.exit(1);
    }
    console.log(`  This council is now "${r.rows[0].name}" (code ${r.rows[0].code}).`);
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(`Could not set the council name: ${e.message}`);
    process.exit(1);
  } finally {
    await client.end().catch(() => {});
  }
})();
