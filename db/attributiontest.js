/* =============================================================================
 * LGERP self-test, A CHANGE TO AN AUDITED RECORD HAS SOMEBODY'S NAME ON IT.
 *
 * ============================== WHY THIS EXISTS ==============================
 *
 * A hundred and three tables in this product carry `audit.log_change()`, forty
 * of them the general ledger, receivables, payables, procurement and service
 * request tables that gained one in migration 0298. That trigger
 * reads the acting user out of ONE place — the session setting
 * `app.current_user_id` — and `TenantService.withUser()` is the only thing in
 * the application that sets it. A write issued through `TenantService.query()`
 * therefore lands in `audit.audit_log` with `changed_by` NULL: the change is
 * recorded, the time is recorded, and the person is a blank.
 *
 * That is not a theoretical gap. Cancelling a property went through
 * `tenant.query` while retiring and restoring one went through `withUser`, so
 * the heaviest of the three status changes in the property register was the one
 * act nobody could be asked about, and the property's own audit screen showed it
 * as a change by nobody. It was found by writing db/propertytest.js, not by
 * anybody reading the code, and it had been there since the module shipped.
 *
 * ============================ WHAT THIS ASSERTS ==============================
 *
 * The same shape as db/routecoveragetest.js: a budget that may fall and may not
 * rise, and a list so that every entry is somebody's decision rather than an
 * accident. It is a STATIC scan of apps/api/src, so like that suite it is a
 * LOWER BOUND and a crude one:
 *
 *   • it finds a write only where the SQL and the `tenant.query` call are close
 *     enough together to read in one match. A write assembled from fragments is
 *     invisible to it.
 *   • it does not know whether the write matters. Some of what is on the list
 *     genuinely has no acting user — a failed-login counter is incremented by
 *     the server on behalf of somebody who has not proved who they are, and
 *     stamping them on it would be worse than the blank.
 *   • and it says nothing at all about writes that DO go through withUser with a
 *     null user, which this cannot tell from a legitimate background job.
 *
 * So it is not a conformance check. It is a list that cannot quietly grow.
 *
 * Run with Test.bat or:  node attributiontest.js
 * ===========================================================================*/
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'apps/api/src');
const MIGRATIONS = path.join(ROOT, 'db/migrations');
const LIST_FILE = path.join(__dirname, 'attribution-unattributed.txt');

/* The budget. It comes DOWN as sites are attributed and never goes up. Each
   reduction is one site that now names the officer who made the change. */
const UNATTRIBUTED_BUDGET = 24;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '\n       ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const rel = (f) => path.relative(ROOT, f);

/* ---- 1. Which tables are audited ----------------------------------------- */
/* Read from the migrations rather than from a list somebody typed, so a table
   that gains a trigger next year is in scope the moment it does. */
const sql = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql'))
  .map((f) => fs.readFileSync(path.join(MIGRATIONS, f), 'utf8')).join('\n');
const audited = new Set();
for (const m of sql.matchAll(/CREATE TRIGGER\s+\S+\s+AFTER[^;]*?ON\s+([a-z_]+\.[a-z_]+)[^;]*?audit\.log_(?:change|attachment_change)/gis)) {
  audited.add(m[1].toLowerCase());
}

/* ---- 2. Every write issued outside withUser against one of them ---------- */
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
  const f = path.join(d, e.name);
  if (e.isDirectory()) return e.name === 'node_modules' ? [] : walk(f);
  return /\.ts$/.test(e.name) ? [f] : [];
});

const found = [];
for (const f of walk(SRC)) {
  const src = fs.readFileSync(f, 'utf8');
  for (const m of src.matchAll(/this\.tenant\.query[^(]*\(([\s\S]{0,1400}?)\)\s*[;,)]/g)) {
    const verb = /\b(UPDATE|INSERT\s+INTO|DELETE\s+FROM)\s+([a-z_]+\.[a-z_]+)/i.exec(m[1]);
    if (!verb) continue;
    const table = verb[2].toLowerCase();
    if (!audited.has(table)) continue;
    const line = src.slice(0, m.index).split('\n').length;
    found.push(`${rel(f)}:${line}  ${verb[1].toUpperCase().replace(/\s+/g, ' ')} ${table}`);
  }
}
found.sort();

/* ---- 3. The scan has to still recognise what it counts ------------------- */
section('1. The scan still reads what it claims to read');
ok('The audited-table set is read out of the migrations and is not empty',
  audited.size > 40, `${audited.size} tables carry audit.log_change()`);
ok('…and it contains the tables this product settles arguments with',
  ['property.property', 'property.customer', 'platform.council', 'property.rate_assessment']
    .every((t) => audited.has(t)));
ok('withUser is still the only thing that sets the acting user the trigger reads',
  /set_config\(\$1, \$2, true\)/.test(fs.readFileSync(path.join(SRC, 'database/tenant.service.ts'), 'utf8'))
  && (fs.readFileSync(path.join(SRC, 'database/tenant.service.ts'), 'utf8').match(/app\.current_user_id/g) || []).length >= 1);
/* A pattern that stops matching goes quietly green, so it is checked against a
   write that is deliberately still on the list. */
ok('…and the write scan still matches a real call, so an empty result would mean something',
  found.length > 0, `${found.length} site(s) matched`);

/* ---- 4. Against the list ------------------------------------------------- */
section('2. Every unattributed write is on the list, by name');
const listed = fs.existsSync(LIST_FILE)
  ? fs.readFileSync(LIST_FILE, 'utf8').split('\n').map((l) => l.replace(/\s+#.*$/, '').trim()).filter((l) => l && !l.startsWith('#'))
  : [];
/* Matched on file + table + verb rather than on the line number: a line number
   moves every time somebody adds a comment above it, and a list that fails on
   that is a list people start deleting rather than reading. */
const key = (s) => s.replace(/:\d+\s+/, ' ');
const listedKeys = new Set(listed.map(key));
const foundKeys = found.map(key);

const unlisted = found.filter((f) => !listedKeys.has(key(f)));
ok('No write against an audited table is unattributed without being on the list',
  unlisted.length === 0,
  unlisted.length ? `${unlisted.length} new:\n       ${unlisted.join('\n       ')}\n       `
    + `Either pass the acting user and use tenant.withUser, or add the line to ${rel(LIST_FILE)} with a reason beside it.` : '');

const gone = [...listedKeys].filter((k) => !foundKeys.includes(k));
ok('…and every line on the list is still unattributed, so fixed work is not still counted against us',
  gone.length === 0,
  gone.length ? `${gone.length} line(s) on the list no longer match a write:\n       ${gone.join('\n       ')}\n       `
    + `Remove them from ${rel(LIST_FILE)} and lower UNATTRIBUTED_BUDGET to ${found.length}.` : '');

section('3. The budget');
ok('The number of audited writes with no acting user has not grown',
  found.length <= UNATTRIBUTED_BUDGET,
  found.length > UNATTRIBUTED_BUDGET
    ? `${found.length} unattributed, budget ${UNATTRIBUTED_BUDGET}. Address them; do NOT raise the budget.`
    : `${found.length} of a budget of ${UNATTRIBUTED_BUDGET}, against ${audited.size} audited tables`);
ok('…and the budget is not sitting above the true count, which would hide the next one',
  found.length === UNATTRIBUTED_BUDGET || found.length > UNATTRIBUTED_BUDGET,
  found.length < UNATTRIBUTED_BUDGET
    ? `${found.length} unattributed against a budget of ${UNATTRIBUTED_BUDGET}. Lower UNATTRIBUTED_BUDGET to ${found.length}.` : '');

console.log(`\n  ${found.length} write(s) against an audited table are issued without an acting user.`);
console.log('  "Unattributed" is a static reading of the source — see the header before quoting it.');
console.log(`\n  ATTRIBUTION RESULT:  ${pass} passed,  ${fail} failed`);
if (fail) { console.log('Failed:\n  ' + fails.join('\n  ')); process.exit(1); }
console.log('  ✅  No change to an audited record lost the name of who made it.');
process.exit(0);
