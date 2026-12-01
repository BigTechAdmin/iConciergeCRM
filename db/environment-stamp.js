#!/usr/bin/env node
/* =============================================================================
 * environment-stamp.js — read, check and set the environment a database IS.
 *
 * =============================================================================
 * WHY A DATABASE NEEDS TO KNOW WHAT IT IS
 * =============================================================================
 * LGERP_ENVIRONMENT in local-config.ps1 tells the API SERVER whether it is
 * production or test, and it is the source of truth. It deliberately lives
 * outside the database, because a test database is a RESTORED COPY of the
 * production one — anything stored inside is copied along with it, so a
 * database-held flag arrives at the test install saying "production".
 *
 * The stamp this tool manages is the SECOND OPINION. The API sends nothing
 * unless the server's configuration AND the database's stamp both say
 * production, which closes the two mismatches neither can see alone:
 *
 *   * a production install accidentally pointed at the test database;
 *   * a test install serving a database restored from production minutes ago.
 *
 * It can only ever make the system safer: it turns "send" into "do not send",
 * never the other way round.
 *
 * =============================================================================
 * AND WHY THIS IS ALSO THE THING THAT REFUSES A RESTORE
 * =============================================================================
 * The dangerous operation in this whole feature is refreshing test from
 * production, and the dangerous MISTAKE inside it is doing it backwards: naming
 * production as the target and overwriting a live council's register with
 * yesterday's copy. There is no undo for that, and by the time anybody notices,
 * every payment, request and rate adjustment made since the backup is gone.
 *
 * `--refuse-production` is what refresh-test-windows.ps1 runs against the TARGET
 * before it lets pg_restore anywhere near it. If the target is stamped
 * production, this exits non-zero and the refresh stops. It is a Node script
 * rather than a line of PowerShell so that db/environmenttest.js can drive the
 * real refusal rather than a re-implementation of it.
 *
 * =============================================================================
 * USAGE
 * =============================================================================
 *   node db/environment-stamp.js                     show the current stamp
 *   node db/environment-stamp.js test                stamp this database 'test'
 *   node db/environment-stamp.js test --by refresh-test --note "..."
 *   node db/environment-stamp.js --require production   exit 1 unless production
 *   node db/environment-stamp.js --refuse-production    exit 1 IF production
 *   node db/environment-stamp.js --json              machine-readable output
 *
 * Connects with DATABASE_URL, like every other tool in this folder.
 * ===========================================================================*/
const quietPool = require('./quietpool');

/* A three-line argument parser rather than a dependency, because this script has
 * to run on a council PC with no internet and nothing installed. `--by`,
 * `--note` and `--require` take a value; everything else beginning with `--` is
 * a switch; anything left over is the environment name to set. */
const TAKES_VALUE = new Set(['by', 'note', 'require']);
const argv = process.argv.slice(2);
const switches = new Set();
const values = {};
const positional = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    const name = a.slice(2);
    if (TAKES_VALUE.has(name)) { values[name] = argv[++i] ?? ''; } else { switches.add(name); }
  } else {
    positional.push(a);
  }
}
const flag = (name) => switches.has(name);
const value = (name) => (Object.prototype.hasOwnProperty.call(values, name) ? values[name] : null);

const JSON_OUT = flag('json');
function say(msg) { if (!JSON_OUT) console.log(msg); }
function die(code, payload, msg) {
  if (JSON_OUT) console.log(JSON.stringify(payload));
  else console.error(msg);
  process.exit(code);
}

/** The SAME normalisation as apps/api/src/config/environment.ts and seed 0106.
 *  Three copies of one rule is two too many, and they are kept together on
 *  purpose: if they ever disagree, the disagreement is about whether a system
 *  sends four thousand emails. db/environmenttest.js asserts they agree. */
function normalise(raw) {
  const v = String(raw ?? '').trim().toLowerCase()
    .replace(/[^a-z0-9 _-]/g, '').replace(/\s+/g, ' ').slice(0, 32);
  if (!v || ['production', 'prod', 'prd', 'live'].includes(v)) return 'production';
  return v;
}

(async () => {
  const url = process.env.DATABASE_URL;
  if (!url) die(2, { ok: false, error: 'DATABASE_URL is not set' }, 'DATABASE_URL is not set.');
  const pool = quietPool({ connectionString: url, max: 1 });
  try {
    let current = null;
    try {
      const r = await pool.query(
        `SELECT environment, stamped_at, stamped_by, note
           FROM platform.environment_stamp WHERE superseded_at IS NULL LIMIT 1`);
      current = r.rows[0] || null;
    } catch (e) {
      // No table: a database from before migration 0237, or one that has not
      // been migrated at all. That is NOT "production" — it is "unknown", and
      // the two must not be confused by anything that guards a restore.
      die(3, { ok: false, error: 'not-stamped', detail: e.message },
        'This database has no environment stamp table (migration 0237 has not been applied).\n'
        + 'Run  node db/run.js migrate  first. Until then nothing can tell whether this database is\n'
        + 'production or a copy, and no restore should be pointed at it.');
    }

    // ---- The two guards ----------------------------------------------------
    const required = value('require');
    if (required) {
      const want = normalise(required);
      if (!current) {
        die(3, { ok: false, environment: null, required: want },
          `This database carries no environment stamp, so it cannot be confirmed as "${want}".`);
      }
      if (current.environment !== want) {
        die(1, { ok: false, environment: current.environment, required: want },
          `REFUSED. This database is stamped "${current.environment}", not "${want}".`);
      }
      say(`This database is stamped "${current.environment}", as required.`);
      if (JSON_OUT) console.log(JSON.stringify({ ok: true, environment: current.environment }));
      return;
    }

    if (flag('refuse-production')) {
      /*
       * THE GUARD THAT STOPS A COUNCIL LOSING ITS REGISTER.
       *
       * Run against the TARGET of a refresh, before pg_restore is allowed to
       * touch it. Restoring a backup over production is not a recoverable
       * mistake: every payment, service request and rate adjustment made since
       * the backup is gone, silently, and nobody notices until a resident rings.
       *
       * An UNSTAMPED database is refused too. "We could not tell" is not "it is
       * safe" — the whole reason for the stamp is that a copy of production is
       * indistinguishable from production by looking at the data in it.
       */
      if (!current) {
        die(3, { ok: false, environment: null, refused: true },
          'REFUSED. This database carries no environment stamp, so it cannot be shown to be a test\n'
          + 'environment — and a copy of production is indistinguishable from production by looking at it.\n'
          + 'Stamp it first:  node db/environment-stamp.js test --by operator');
      }
      if (current.environment === 'production') {
        die(1, { ok: false, environment: 'production', refused: true },
          '================================================================\n'
          + ' REFUSED — THIS IS THE PRODUCTION DATABASE.\n'
          + '================================================================\n'
          + ' Nothing may be restored over production by this tool, ever.\n'
          + ' Restoring a backup here would replace the council\'s live register:\n'
          + ' every payment, service request, rate adjustment and document filed\n'
          + ' since that backup would be gone, with no undo and nothing to say so.\n'
          + '\n'
          + ' If you are trying to REFRESH TEST, you have the two databases the\n'
          + ' wrong way round. Check DATABASE_URL in local-config-test.ps1.\n'
          + '\n'
          + ' If you are genuinely recovering production from a backup, that is a\n'
          + ' different operation with a different script: Restore.bat, which asks\n'
          + ' twice and tells you what you are about to overwrite.\n'
          + '================================================================');
      }
      say(`This database is stamped "${current.environment}" — safe to restore into.`);
      if (JSON_OUT) console.log(JSON.stringify({ ok: true, environment: current.environment, refused: false }));
      return;
    }

    // ---- Set --------------------------------------------------------------
    const wanted = positional[0];
    if (wanted) {
      const env = normalise(wanted);
      const by = value('by') || 'environment-stamp.js';
      const note = value('note') || '';
      /*
       * Supersede then insert, in one transaction.
       *
       * The partial unique index `uq_environment_stamp_current` allows exactly
       * one row with `superseded_at IS NULL`, so doing this in two statements
       * outside a transaction would leave a window with none — during which the
       * API would read "no opinion" and, if the server said production, send.
       * Inside a transaction there is never a moment when the database has no
       * answer, only a moment when the answer is the old one.
       *
       * The old row is KEPT. "This database was production until Tuesday, when
       * it was refreshed into test" is the question asked after an incident, and
       * an UPDATE in place cannot answer it.
       */
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `UPDATE platform.environment_stamp SET superseded_at = now() WHERE superseded_at IS NULL`);
        await client.query(
          `INSERT INTO platform.environment_stamp (environment, stamped_by, note) VALUES ($1,$2,$3)`,
          [env, String(by).slice(0, 100), note.slice(0, 500)]);
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
      const was = current ? current.environment : '(unstamped)';
      say(`Stamped this database as "${env}" (was ${was}).`);
      if (env !== 'production') {
        say('Nothing sent from a server configured for this database will reach a real person,');
        say('as long as LGERP_ENVIRONMENT in that server\'s local-config also names a non-production environment.');
      }
      if (JSON_OUT) console.log(JSON.stringify({ ok: true, environment: env, previous: current ? current.environment : null }));
      return;
    }

    // ---- Report ------------------------------------------------------------
    if (JSON_OUT) {
      console.log(JSON.stringify({ ok: true, environment: current ? current.environment : null, stamp: current }));
    } else if (!current) {
      console.log('This database carries no environment stamp.');
    } else {
      console.log(`Environment : ${current.environment}`);
      console.log(`Stamped     : ${new Date(current.stamped_at).toISOString()} by ${current.stamped_by}`);
      if (current.note) console.log(`Note        : ${current.note}`);
    }
  } finally {
    await pool.end().catch(() => {});
  }
})().catch((e) => {
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, error: String(e && e.message || e) }));
  else console.error(String(e && e.message || e));
  process.exit(2);
});
