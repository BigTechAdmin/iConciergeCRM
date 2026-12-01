#!/usr/bin/env node
/**
 * Minimal, dependency-light migration + seed runner.
 *   node db/run.js migrate       # apply pending migrations (tracked in schema_migrations)
 *   node db/run.js seed          # apply seed files (idempotent)
 *   node db/run.js seed --clean  # reference data only — no demonstration records
 *   node db/run.js migrate --upto 0213
 *                                # apply only up to the file numbered 0213 — how an
 *                                # upgrade from an older build is REHEARSED rather
 *                                # than reasoned about. See uptoArg() below.
 *   node db/run.js reset --yes   # DESTRUCTIVE: drop every schema, then migrate + seed.
 *                                # Refuses without --yes. There is no backup and no undo.
 *
 * Connects with DATABASE_URL (or PG* env). Runs every .sql file in
 * db/migrations (migrate) or db/seed (seed), in filename order.
 *
 * ===========================================================================
 * SEED PROFILES — why `seed --clean` exists
 * ===========================================================================
 * db/seed carries two different kinds of thing in one numbered sequence:
 *
 *   REFERENCE data — the catalogue the product cannot function without: field
 *     and grid definitions, lookup sets, rating categories, the service-request
 *     type catalogue, permit types, fee components, the chart of accounts, PAYG
 *     coefficients, award rules. Every install needs all of it.
 *
 *   DEMONSTRATION data — fictional records that exist so an evaluator can see
 *     the product working: ten properties in Armidale, their ratepayers, forty
 *     service requests, thirteen employees, a driving range, and a resident
 *     portal account whose password is printed in the documentation.
 *
 * Until now Setup loaded both, unconditionally. That is right for an evaluation
 * and wrong for a council: a live property register that starts with invented
 * ratepayers in it is a data-quality problem on day one, and a portal login with
 * a published password is a security one. So the operator now chooses, and
 * `--clean` is the choice a real council makes.
 *
 * HOW A FILE SAYS WHICH IT IS
 * Demonstration data is fenced in the .sql itself:
 *
 *     -- @demo-begin   … any number of statements …   -- @demo-end
 *
 * and `--clean` drops those lines before the file is executed. The fence lives
 * in the SQL rather than in a list kept elsewhere on purpose: a list goes stale
 * the first time somebody adds a seed and forgets it, while a fence travels with
 * the statements it describes and is in front of whoever is writing them. A file
 * with no fence is reference data and always runs in full.
 *
 * A FENCE MUST SIT AT A STATEMENT BOUNDARY. Stripping is by line, so a fence cut
 * through a `DO $$ … END $$;` block would hand Postgres an unterminated
 * dollar-quoted body. stripDemo() refuses such a file up front rather than
 * letting it fail later as a syntax error nobody can place. (0057 is the one
 * file where the reference and demonstration halves genuinely share one DO
 * block; it is fenced whole and its reference half is restated by seed 0083.)
 *
 * WHAT `--clean` DOES NOT REMOVE. The staff administrator account (`gloria`) is
 * created by migration 0055_auth.sql, not by a seed, and no profile removes it —
 * somebody has to be able to sign in on the first run. Its password is published
 * in the product's own documentation and must be changed before the system
 * carries real data. Setup says exactly that at the end of a clean install.
 *
 * EVERY seed file is still RECORDED as applied under a clean install, including
 * ones whose entire body was stripped. That is deliberate: it means demonstration
 * data cannot be back-filled into a live register later by somebody re-running
 * `seed` without `--clean`. The profile is a property of the install, chosen
 * once — not of whichever command is typed next.
 */
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const DIRS = { migrate: 'migrations', seed: 'seed' };

const DEMO_BEGIN = '-- @demo-begin';
const DEMO_END = '-- @demo-end';

/**
 * Remove every `-- @demo-begin … -- @demo-end` region from a seed file.
 *
 * Returns { sql, stripped } where `stripped` is the number of fenced regions
 * removed, so the caller can say plainly what it did. Throws on a malformed or
 * unsafe fence — an unclosed region, a stray end marker, or a strip that leaves
 * an odd number of `$$` dollar-quote delimiters behind (the tell-tale of a fence
 * placed inside a DO block). Failing here is much kinder than a Postgres syntax
 * error pointing at a line the operator never wrote.
 */
function stripDemo(sql, label) {
  const lines = sql.split('\n');
  const kept = [];
  let inDemo = false, stripped = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith(DEMO_BEGIN)) {
      if (inDemo) throw new Error(`${label}: nested ${DEMO_BEGIN} at line ${i + 1}`);
      inDemo = true; stripped++; continue;
    }
    if (line.startsWith(DEMO_END)) {
      if (!inDemo) throw new Error(`${label}: ${DEMO_END} without a matching ${DEMO_BEGIN} at line ${i + 1}`);
      inDemo = false; continue;
    }
    if (!inDemo) kept.push(line);
  }
  if (inDemo) throw new Error(`${label}: ${DEMO_BEGIN} is never closed by ${DEMO_END}`);
  const out = kept.join('\n');
  if (stripped && ((out.match(/\$\$/g) || []).length % 2)) {
    throw new Error(
      `${label}: stripping the demonstration data left an unbalanced $$ dollar quote — ` +
      `a @demo fence has been placed inside a DO $$ … END $$; block. Move the fence to a ` +
      `statement boundary, or fence the whole file and restate its reference half in a new seed.`,
    );
  }
  return { sql: out, stripped };
}

/** The host a DATABASE_URL names ('' for a local socket). */
function databaseHost(url) {
  try {
    const u = new URL(url || '');
    const viaQuery = u.searchParams.get('host');
    if (viaQuery) return viaQuery;
    return decodeURIComponent(u.hostname || '').replace(/^\[|\]$/g, '');
  } catch { return ''; }
}
/** True when the database is on this machine: a socket, localhost or loopback. */
function isLocalDatabase(url) {
  const h = databaseHost(url).toLowerCase();
  return h === '' || h.startsWith('/') || h === 'localhost' || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h);
}

/* ===========================================================================
 * TEST TEMPLATES (build 49) — a test database copied rather than rebuilt.
 *
 * Every test suite builds its own throwaway database by running all the
 * migrations and then all the seeds: about fourteen seconds, two hundred and
 * fifty times in one release check, which was half of it. When the test runner
 * (db/testall.js) has prepared template databases built by this same runner, a
 * suite's `migrate` and `seed` copy the matching template instead
 * (CREATE DATABASE ... TEMPLATE, under a second), giving the same database.
 *
 * It only ever happens when ALL of these hold, and otherwise the real migrate or
 * seed runs exactly as before:
 *   - LGERP_TEMPLATE_STATE names the runner's state file (only testall sets it);
 *   - the database is on this machine and named lgerp_*, and is not a template;
 *   - for migrate, the database is empty; for seed, it is still the untouched
 *     copy of the migrated template made a moment ago, and the runner has said
 *     (LGERP_TEMPLATE_SEED=1) that nothing happens between the suite's migrate
 *     and its seed;
 *   - no --upto, --clean or reset, and the environment that shapes what the SQL
 *     writes (LGERP_ENVIRONMENT, LGERP_SEED_PROFILE) is the template's.
 * The migrations themselves are still applied for real once per release check
 * (building the template) and by the fresh-install release check suite.
 * ======================================================================== */
async function templateShortcut(cmd) {
  const stateFile = process.env.LGERP_TEMPLATE_STATE;
  if (!stateFile || !['migrate', 'seed'].includes(cmd)) return null;
  if (process.argv.some((a) => a === '--upto' || a.startsWith('--upto=') || a === '--clean')) return null;
  let state;
  try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return null; }
  const key = `${String(process.env.LGERP_ENVIRONMENT || '').trim().toLowerCase()}|${process.env.LGERP_SEED_PROFILE || ''}`;
  if (!state || state.key !== key) return null;
  const url = process.env.DATABASE_URL || '';
  if (!isLocalDatabase(url)) return null;
  let target;
  try { target = decodeURIComponent(new URL(url).pathname.replace(/^\//, '')); } catch { return null; }
  if (!/^lgerp_[a-z0-9_]+$/.test(target) || target.startsWith('lgerp_tpl_')) return null;
  const marker = path.join(path.dirname(stateFile), `clone-${target}`);
  let tpl, stage;
  if (cmd === 'migrate') {
    if (!state.migrated) return null;
    const c = new Client({ connectionString: url });
    try {
      await c.connect();
      const n = (await c.query(`SELECT (SELECT count(*) FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
                                          WHERE s.nspname NOT IN ('pg_catalog','information_schema','pg_toast'))
                                     + (SELECT count(*) FROM pg_extension WHERE extname <> 'plpgsql')
                                     + (SELECT count(*) FROM pg_namespace WHERE nspname NOT IN ('pg_catalog','information_schema','pg_toast','public') AND nspname NOT LIKE 'pg_temp%' AND nspname NOT LIKE 'pg_toast_temp%')
                                     + (SELECT count(*) FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace WHERE s.nspname = 'public')
                                     AS n`)).rows[0].n;
      if (n > 0) return null;
    } catch { return null; } finally { await c.end().catch(() => {}); }
    tpl = state.migrated; stage = 'migrated';
  } else {
    if (!state.seeded || process.env.LGERP_TEMPLATE_SEED !== '1') return null;
    let m; try { m = JSON.parse(fs.readFileSync(marker, 'utf8')); } catch { return null; }
    if (!m || m.stage !== 'migrated' || m.template !== state.migrated) return null;
    tpl = state.seeded; stage = 'seeded';
  }
  const admin = new URL(url); admin.pathname = '/postgres';
  const a = new Client({ connectionString: admin.toString() });
  const q = (x) => '"' + x.replace(/"/g, '""') + '"';
  try {
    await a.connect();
    /* What a suite set on its database before migrating (a setting such as
       track_functions, an owner, a comment, a connection limit) belongs to the
       database, not to its contents, so it is read now and put back on the copy. */
    const db = (await a.query(`SELECT d.oid, pg_get_userbyid(d.datdba) AS owner, d.datconnlimit, shobj_description(d.oid, 'pg_database') AS comment
                                 FROM pg_database d WHERE d.datname=$1`, [target])).rows[0];
    if (!db) return null;
    const settings = (await a.query(`SELECT s.setrole, pg_get_userbyid(s.setrole) AS role, unnest(s.setconfig) AS kv
                                       FROM pg_db_role_setting s WHERE s.setdatabase=$1`, [db.oid])).rows;
    try { await a.query(`DROP DATABASE IF EXISTS ${q(target)}`); }
    catch { return null; }   // somebody is connected to it: leave it to the real thing
    const restore = async () => {
      await a.query(`ALTER DATABASE ${q(target)} OWNER TO ${q(db.owner)}`);
      if (Number(db.datconnlimit) !== -1) await a.query(`ALTER DATABASE ${q(target)} CONNECTION LIMIT ${Number(db.datconnlimit)}`);
      if (db.comment != null) await a.query(`COMMENT ON DATABASE ${q(target)} IS ${"'" + String(db.comment).replace(/'/g, "''") + "'"}`);
      for (const st of settings) {
        const k0 = String(st.kv).indexOf('='); const k = String(st.kv).slice(0, k0); const v = String(st.kv).slice(k0 + 1);
        if (!/^[a-z_][a-z0-9_.]*$/i.test(k)) throw new Error(`unexpected setting ${k}`);
        const lit = "'" + v.replace(/'/g, "''") + "'";
        await a.query(Number(st.setrole) === 0
          ? `ALTER DATABASE ${q(target)} SET ${k} = ${lit}`
          : `ALTER ROLE ${q(st.role)} IN DATABASE ${q(target)} SET ${k} = ${lit}`);
      }
    };
    /* Anything going wrong from here puts back an empty database carrying what
       the suite set on it, and the real migrate or seed runs as before. */
    const fallBack = async () => {
      await a.query(`DROP DATABASE IF EXISTS ${q(target)}`).catch(() => {});
      await a.query(`CREATE DATABASE ${q(target)}`);
      await restore().catch(() => {});
      try { fs.unlinkSync(marker); } catch {}
      return null;
    };
    let copied = false;
    for (let i = 0; i < 40 && !copied; i++) {
      try { await a.query(`CREATE DATABASE ${q(target)} TEMPLATE ${q(tpl)}`); copied = true; }
      catch (e) {
        // 55006: another suite is copying the same template this instant.
        if (e && e.code === '55006') { await new Promise((r) => setTimeout(r, 250)); continue; }
        break;
      }
    }
    if (!copied) return fallBack();
    try { await restore(); } catch { return fallBack(); }
  } catch {
    // Whatever happened, the suite gets a database to run the real thing on.
    await a.query(`CREATE DATABASE ${q(target)}`).catch(() => {});
    try { fs.unlinkSync(marker); } catch {}
    return null;
  } finally { await a.end().catch(() => {}); }
  try { fs.writeFileSync(marker, JSON.stringify({ stage, template: stage === 'migrated' ? tpl : state.migrated })); } catch {}
  return `${cmd}: copied the prepared ${stage} test database (${tpl}).`;
}

async function main() {
  const cmd = process.argv[2] || 'migrate';
  {
    const done = await templateShortcut(cmd);
    if (done) { console.log(done); console.log('Done.'); return; }
  }
  // The clean profile is opt-IN. A caller that says nothing gets the historical
  // behaviour — every seed, demonstration data included — so the 43 test suites
  // and every existing script keep working untouched.
  const cleanProfile = process.argv.includes('--clean') || process.env.LGERP_SEED_PROFILE === 'clean';
  /* RESET NEVER REACHES A DATABASE ON ANOTHER MACHINE.
   * From 3 November 2026 the live system's database is a managed PostgreSQL
   * server that only the live server can reach, and the release brief's first
   * rule for it is that no create, drop or reset script is ever run against it.
   * `--yes` proves the operator meant to reset SOMETHING; it does not prove they
   * meant that one. So a reset whose DATABASE_URL names any host other than this
   * machine stops here, before a connection is even opened, unless
   * LGERP_RESET_REMOTE=yes is set as well. Every test suite resets its own
   * throwaway database on localhost and is unaffected. */
  if (cmd === 'reset' && !isLocalDatabase(process.env.DATABASE_URL) && process.env.LGERP_RESET_REMOTE !== 'yes') {
    console.error(
      `\nRefusing to reset a database on another machine (${databaseHost(process.env.DATABASE_URL)}).\n\n` +
      `  reset deletes every record and has no undo. It only runs against a database\n` +
      `  on this computer. A live database is never reset: apply an update with\n` +
      `  node db/run.js migrate instead.\n`,
    );
    process.exit(2);
  }
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  /* A WARNING FROM A SEED IS THE SEED TELLING YOU SOMETHING IT COULD NOT DO.
   * `node-postgres` collects notices on the client and nothing was listening, so
   * a RAISE WARNING — "these FA450 classes are not loaded, so the rules that
   * need them were NOT created" — went to the floor, and the seed printed "ok".
   * A load that half worked and said "ok" is the failure this whole module keeps
   * finding in other people's systems. */
  client.on('notice', (n) => {
    if (n && n.message) console.log(`\n  ${n.severity || 'NOTICE'}: ${n.message}`);
  });
  await client.connect();

  await client.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
      filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);

  /* ---------------------------------------------------------------------------
   * `--upto NNNN` — STOP AFTER THE FILE NUMBERED NNNN.
   *
   * Migrations are forward-only and councils upgrade IN PLACE, so the state that
   * actually matters is not a fresh install: it is a database built by an OLDER
   * build, carrying a council's records, with every migration since applied on
   * top of it. Nothing could construct that state, because `migrate` has always
   * meant "apply all of them" — so the upgrade path could be reasoned about and
   * never RUN, which is exactly how a migration that is right on an empty
   * database and wrong on a full one reaches a council.
   *
   * db/upgradetest.js uses this to build the "before" database. It is also the
   * honest way for an operator to rehearse an upgrade: restore a copy of the live
   * database, apply `--upto` the build they are on, then apply the rest and look
   * at what happened before doing it for real.
   *
   * The comparison is on the four-digit prefix as a STRING, which is why every
   * file in both directories is zero-padded: '0099' < '0100' holds as text only
   * because of the padding, and a file that lost it would silently change the
   * order the whole product applies in.
   * ------------------------------------------------------------------------ */
  const uptoArg = () => {
    const i = process.argv.indexOf('--upto');
    const raw = i >= 0 ? process.argv[i + 1] : (process.argv.find((a) => a.startsWith('--upto=')) || '').split('=')[1];
    if (!raw) return null;
    if (!/^\d{4}$/.test(raw)) {
      console.error(`\n--upto takes the four-digit number of the last file to apply, e.g. --upto 0213. Got "${raw}".\n`);
      process.exit(2);
    }
    return raw;
  };
  const upto = uptoArg();

  const run = async (kind) => {
    const dir = path.join(__dirname, DIRS[kind]);
    let files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    if (upto) {
      const total = files.length;
      files = files.filter((f) => f.slice(0, 4) <= upto);
      console.log(`Stopping at ${upto}: applying ${files.length} of ${total} ${kind} file(s).`);
    }
    /* THE REPORTING VIEWS STEP ASIDE FOR A MIGRATION (0331). A view over a
     * table stops a later migration changing or dropping that table's columns,
     * so before any migration is applied the views in the `reporting` schema
     * are dropped, and once every migration has gone in they are rebuilt from
     * the catalogue, picking up whatever columns the tables now have. */
    let viewsDropped = false;
    if (kind === 'migrate') {
      const applied = new Set((await client.query(`SELECT filename FROM public.schema_migrations WHERE filename LIKE 'migrate:%'`)).rows.map((r) => r.filename));
      const pending = files.some((f) => !applied.has(`migrate:${f}`));
      const hasViews = (await client.query(`SELECT to_regprocedure('reporting.rebuild_views()') IS NOT NULL AS ok`)).rows[0].ok;
      if (pending && hasViews) {
        await client.query(`DO $$ DECLARE v record; BEGIN
          FOR v IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'reporting' AND c.relkind = 'v' LOOP
            EXECUTE format('DROP VIEW IF EXISTS reporting.%I CASCADE', v.relname);
          END LOOP; END $$`);
        viewsDropped = true;
      }
    }
    for (const file of files) {
      const key = `${kind}:${file}`;
      const done = await client.query('SELECT 1 FROM public.schema_migrations WHERE filename=$1', [key]);
      if (done.rowCount) {
        console.log(`skip   ${file} (already applied)`);
        continue;
      }
      let sql = fs.readFileSync(path.join(dir, file), 'utf8');
      let note = '';
      // Only seeds carry demonstration data. Migrations are schema and are never
      // filtered — a clean install and a demo install must have identical schemas,
      // or an upgrade path between them stops being a single sequence.
      if (kind === 'seed' && cleanProfile) {
        const r = stripDemo(sql, file);
        sql = r.sql;
        if (r.stripped) note = ` (${r.stripped} demonstration block${r.stripped > 1 ? 's' : ''} skipped)`;
      }
      process.stdout.write(`apply  ${file} ... `);
      await client.query('BEGIN');
      try {
        /*
         * Tell the SQL which environment it is being loaded into.
         *
         * Seed 0106 stamps the database `production` or `test` so the API can
         * check the SERVER's configuration against the DATABASE's own idea of
         * what it is (migration 0237) and refuse to send when they disagree.
         * SQL cannot read an environment variable and nothing inside the file
         * can know, so the runner passes it in as a session setting — the same
         * mechanism `withUser` uses to pass the acting user into an audited
         * transaction.
         *
         * `set_config(..., true)` is SET LOCAL: it lasts for this file's
         * transaction and no longer. A setting that leaked back into the pool
         * would outlive the reason it was set.
         *
         * Unset means production, which is the same asymmetry the API applies
         * and for the same reason: every install that exists today has no
         * LGERP_ENVIRONMENT, and every one of them is real. See
         * apps/api/src/config/environment.ts.
         */
        await client.query('SELECT set_config($1, $2, true)',
          ['app.lgerp_environment', String(process.env.LGERP_ENVIRONMENT || '').trim().toLowerCase()]);
        await client.query(sql);
        await client.query(
          'INSERT INTO public.schema_migrations(filename) VALUES ($1) ON CONFLICT DO NOTHING',
          [key],
        );
        await client.query('COMMIT');
        console.log('ok' + note);
      } catch (e) {
        await client.query('ROLLBACK');
        console.error('FAILED\n', e.message);
        process.exit(1);
      }
    }
    if (viewsDropped) {
      const rebuilt = (await client.query(`SELECT count(*)::int AS n FROM reporting.rebuild_views() WHERE skipped IS NULL`)).rows[0].n;
      await client.query(`DO $$ BEGIN GRANT SELECT ON ALL TABLES IN SCHEMA reporting TO lgerp_reporting; EXCEPTION WHEN OTHERS THEN NULL; END $$`);
      console.log(`reporting views rebuilt: ${rebuilt}`);
    }
  };

  if (cmd === 'reset') {
    // `reset` DESTROYS the database. It is documented three lines below `migrate`
    // and `seed` in this file's header — the two commands a council operator is
    // actually told to run — and one mistyped word away from either of them.
    // There is no backup taken here and no undo, so it now refuses unless the
    // caller has said, in as many words, that they mean it. The test suites pass
    // --yes because each of them builds and drops its OWN throwaway database.
    const confirmed = process.argv.includes('--yes') || process.env.LGERP_RESET_CONFIRM === 'yes';
    if (!confirmed) {
      const target = (process.env.DATABASE_URL || '').replace(/\/\/[^@]*@/, '//***@');
      console.error(
        `\nRefusing to reset.\n\n` +
        `  This deletes EVERY record in the database and cannot be undone:\n` +
        `    ${target || '(DATABASE_URL not set)'}\n\n` +
        `  Nothing is backed up first. If this is a live council database, its\n` +
        `  properties, customers, requests, bookings and rates ledger all go.\n\n` +
        `  If that is genuinely what you want:  node db/run.js reset --yes\n` +
        `  If you meant to apply an update:     node db/run.js migrate\n`,
      );
      await client.end();
      process.exit(2);
    }
    console.log('Resetting schemas...');
    /* ------------------------------------------------------------------------
     * THE LIST IS DERIVED FROM THE CATALOGUE, NOT WRITTEN DOWN HERE.
     *
     * It used to name five schemas — audit, imports, property, meta, platform.
     * The database has seven. `disposal` arrived with migration 0215 and
     * `records` with 0226, and neither was ever added to this line, so the
     * command whose own refusal banner says "This deletes EVERY record in the
     * database" did not. Three separate failures came out of that, and all three
     * were silent:
     *
     *   • Every row in disposal.* and records.file_parent SURVIVED, against a
     *     property schema that had just been rebuilt from nothing. The link from
     *     disposal.record_sentence to a record is polymorphic (entity_code +
     *     row_id) and therefore has no foreign key to notice, so those sentences
     *     went on pointing at row ids that no longer existed.
     *
     *   • `DROP SCHEMA platform CASCADE` took with it the twelve foreign keys
     *     from disposal into platform.app_user — and when 0215 onwards re-ran,
     *     every statement in them is `CREATE TABLE IF NOT EXISTS`. The tables
     *     were still there, the statements were no-ops, and the keys never came
     *     back. The database was then permanently and invisibly divergent from
     *     every other install, which is the worst kind of divergent.
     *
     *   • Seed 0098 re-ran against the 1,491 classes that had survived, its own
     *     count check passed, and the whole thing printed `Done.`
     *
     * So it asks Postgres. The next schema somebody adds cannot be forgotten the
     * same way, because there is no longer a list to forget it from.
     * --------------------------------------------------------------------- */
    const found = await client.query(
      `SELECT nspname FROM pg_namespace
        WHERE nspname NOT IN ('public', 'information_schema')
          AND nspname NOT LIKE 'pg\\_%'
        ORDER BY nspname`);
    const schemas = found.rows.map((r) => r.nspname);
    if (schemas.length) {
      // Named out loud. An operator who has just discovered this command drops
      // something they did not expect should read it here, not in a diff.
      console.log('  dropping: ' + schemas.join(', '));
      /* ----------------------------------------------------------------------
       * DROPPED IN BATCHES, AND NOT IN ONE STATEMENT.
       *
       * It used to be one `DROP SCHEMA a, b, c CASCADE`, which is tidy and
       * which stopped working the day the schema grew past the server's lock
       * table: a single statement takes a lock on every object it drops and on
       * everything that depends on one, and `property` alone is now over
       * fifteen hundred relations once its indexes, sequences and constraints
       * are counted. Postgres answered
       *
       *     out of shared memory
       *     HINT: You might need to increase max_locks_per_transaction.
       *
       * and `reset` failed outright — on a DEFAULT Postgres install, which is
       * what a council runs. Telling an operator to tune `postgresql.conf`
       * before they can rebuild a test database is the wrong answer: the
       * product grew, so the product's own command is what has to cope.
       *
       * So the tables go first, a hundred at a time, each batch its own
       * statement and therefore its own transaction and its own lock set; the
       * list is re-read each round, because CASCADE routinely takes more than
       * the batch asked for (a partition with its parent, a dependent view) and
       * a list read once would then name tables that had already gone. The
       * empty schema is dropped afterwards, which is what clears the handful of
       * views, sequences, types and functions left in it.
       *
       * Quoted throughout, because these names come from the catalogue rather
       * than from this file. Nothing the product creates needs quoting; a
       * derived list must not depend on that staying true.
       * ------------------------------------------------------------------- */
      const q = (n) => `"${String(n).replace(/"/g, '""')}"`;
      let dropped = 0;
      for (const schema of schemas) {
        for (let round = 0; round < 200; round++) {
          const batch = await client.query(
            `SELECT c.relname FROM pg_class c
               JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'f')
              ORDER BY c.relname LIMIT 100`, [schema]);
          if (!batch.rows.length) break;
          const names = batch.rows.map((r) => `${q(schema)}.${q(r.relname)}`).join(', ');
          await client.query(`DROP TABLE IF EXISTS ${names} CASCADE`);
          dropped += batch.rows.length;
        }
        await client.query(`DROP SCHEMA IF EXISTS ${q(schema)} CASCADE`);
      }
      console.log(`  dropped ${dropped} table(s) in batches, then the schemas themselves`);
    }
    /* `public` is excluded above and must stay excluded: pgcrypto, citext,
     * pg_trgm, btree_gin and btree_gist are installed into it, and dropping it
     * would take gen_random_uuid() with them — every migration would then fail
     * on the first column default it declares. The only thing public holds that
     * is ours is the ledger of applied files, and emptying that is what makes
     * the rebuild below apply every migration again instead of skipping all of
     * them. The table itself is left standing (it is created at startup, above)
     * so the rebuild has somewhere to record what it applies. */
    await client.query('TRUNCATE public.schema_migrations');
    await run('migrate');
    await run('seed');
  } else if (cmd === 'seed') {
    // Say which profile is running BEFORE anything is written, so an operator who
    // has just realised they typed the wrong one can still stop it.
    console.log(cleanProfile
      ? 'Seed profile: CLEAN — reference data only, no demonstration records.'
      : 'Seed profile: DEMONSTRATION — reference data plus sample records.');
    await run('seed');
  } else {
    await run('migrate');
  }

  await client.end();
  console.log('Done.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
