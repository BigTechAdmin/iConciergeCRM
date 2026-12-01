#!/usr/bin/env node
/* =============================================================================
 * THE GATE PASS — does each assertion actually catch the thing it protects?
 *
 * A green suite proves one of two things and does not say which: that the
 * product is right, or that the assertion stopped looking. This finds out the
 * only way it can be found out, by BREAKING the product on purpose, one
 * guarantee at a time, and watching whether the suite that claims to protect it
 * goes red.
 *
 * It is NOT part of `node testall.js` and must not become part of it. It mutates
 * the compiled product and runs a whole suite per mutation, so it costs about
 * twenty minutes and it writes to the tree. It is a tool you run deliberately,
 * on a clean checkout, when you want to know whether the gate still means
 * anything.
 *
 *     node db/gatepass.cjs                # the whole catalogue
 *     node db/gatepass.cjs p8-draft-only-edit s1-staff-session-never-expires
 *
 * `.cjs` deliberately, and not only for the module system: db/routecoveragetest.js
 * walks `db/*.js` and credits every API path a suite file names as a path the
 * gate addresses. This file is a tool rather than a suite, and a tool quoting a
 * route would quietly mark it as covered. The extension keeps it out of that
 * walk, and out of any future one.
 *
 * ---- WHAT IT MUTATES, AND WHY THERE ARE TWO KINDS --------------------------
 *
 * Behavioural guarantees ("a resident cannot read another resident's request")
 * are mutated in the COMPILED output under apps/api/dist, because that is what
 * the suites actually spawn. Source-reading assertions — the resident app's own
 * ratchets, which read .tsx and never run a browser — are mutated in the source.
 *
 * ---- THE FOUR RULES THIS FILE LIVES BY, EACH LEARNED THE HARD WAY ----------
 *
 * 1. THE REFERENCE IS A CLEAN BUILD, NOT WHATEVER WAS ON DISK. The first version
 *    hashed the files as it found them and checked at the end that they were
 *    unchanged. That checks consistency, not correctness, and it let a real
 *    failure straight through: an accidental second run left one mutation
 *    applied, the next run took the already-broken file as its reference,
 *    reported the tree byte-identical at the end, and was perfectly right and
 *    completely useless. `rm -rf dist && npm run build` is the only state on the
 *    machine that is known good, and the rebuild has to be forced, because tsc
 *    is incremental and a dist changed behind its back is one it will happily
 *    leave alone.
 *
 * 2. THE RESTORE IS CHECKED AFTER EVERY MUTATION, not once at the end. A restore
 *    that fails on mutation three must stop the run there, because every verdict
 *    after it would be measured against a product that is still broken and
 *    reported as if it were not.
 *
 * 3. EVERY SUITE IS RUN ONCE UNMUTATED FIRST, and whatever fails then is
 *    subtracted. Without that control a mutation counts as caught whenever the
 *    suite is red for any reason at all, including one that was already there,
 *    which is the same error this whole exercise exists to find, made by the
 *    thing looking for it. It caught one: a development server left running from
 *    earlier made the security suite report sixteen false failures.
 *
 * 4. ONE AT A TIME, enforced with a lock, because two of these running at once
 *    is how rule 1 was learned.
 *
 * ---- WHAT THE CATALOGUE IS FOR ---------------------------------------------
 *
 * Each entry is a guarantee somebody could plausibly break in a refactor, and
 * the suite that is supposed to notice. The privacy and boundary ones come
 * first and they are the ones that matter: a resident must never reach the staff
 * surface, and must never see another resident's information. An assertion that
 * has stopped checking either of those is worse than no assertion, because the
 * green tick is read as a promise.
 *
 * Four of these were BLIND when the catalogue was first run on 1 October 2026,
 * and the assertions that close them were written from this file:
 *
 *   p8  a resident editing a LIVE request rather than only their own draft
 *   s1  an expired staff session still working
 *   s2  a deactivated officer's session still working
 *   r2  a staff API path in the shipped resident PAGE rather than its bundle
 *
 * The other twelve were caught, several of them many times over: breaking the
 * separation between the staff session store and the resident one lights up
 * twenty-eight assertions, and treating every property as the signed-in
 * resident's lights up sixteen.
 * ===========================================================================*/
const fs = require('fs');
const path = require('path');
const { execSync, spawnSync } = require('child_process');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const DB = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres';
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

const touched = new Map();   // absolute path -> original bytes
function edit(rel, find, replace) {
  const f = path.join(ROOT, rel);
  const before = fs.readFileSync(f);
  if (!touched.has(f)) touched.set(f, before);
  const s = before.toString('utf8');
  const n = s.split(find).length - 1;
  if (n !== 1) throw new Error(`mutation anchor matched ${n} times in ${rel}: ${find.slice(0, 80)}`);
  fs.writeFileSync(f, s.replace(find, replace));
}
function restore() {
  for (const [f, buf] of touched) fs.writeFileSync(f, buf);
  touched.clear();
}
process.on('SIGINT', () => { restore(); process.exit(130); });
process.on('SIGTERM', () => { restore(); process.exit(143); });
process.on('uncaughtException', (e) => { restore(); console.error('THREW, tree restored:', e.message); process.exit(2); });

/* A CLEAN MACHINE, OR NOTHING.
 *
 * The first controlled run reported securitytest.js as already failing sixteen
 * assertions before anything had been broken, which would have made every
 * mutation measured against it meaningless. It was not the suite and it was not
 * the product: a development API left running from earlier in the session was
 * answering on the port, and the suite's own instance was talking past it. On a
 * clean machine the same suite passes 427 of 427.
 *
 * That is the shape of mistake this whole pass exists to find, so the harness is
 * not allowed to make it. Every stray server is stopped before a suite runs, and
 * the control run is what would have caught it anyway. */
function stopStrayServers() {
  try {
    execSync("ps ax -o pid=,args= | grep -E '[d]ist/main.js|[s]erve\\.cjs' | awk '{print $1}' | xargs -r kill", { stdio: 'ignore' });
  } catch { /* nothing to stop */ }
}

function runSuite(suite, timeoutMs = 900000) {
  stopStrayServers();
  const r = spawnSync('node', [suite], {
    cwd: path.join(ROOT, 'db'), env: { ...process.env, DATABASE_URL: DB },
    encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024,
  });
  const out = (r.stdout || '') + (r.stderr || '');
  /* The NAMES of the assertions that failed, not merely "something failed".
     Without the names a mutation counts as caught whenever the suite is red for
     ANY reason, including one that was already there — which is the same error
     this whole pass exists to find, made by the thing looking for it. */
  const names = new Set((out.match(/✗\s+(.{0,140})/g) || [])
    .map((x) => x.replace(/^✗\s+/, '').replace(/\s+/g, ' ').trim().slice(0, 90)));
  return { names, status: r.status, crashed: r.status !== 0 && names.size === 0, out };
}

/* THE CONTROL. Every suite is run once with the product untouched, and whatever
 * fails THEN is subtracted from every mutated run. A mutation counts as caught
 * only if it produced a failure that was not already there.
 *
 * It is also a finding in its own right: a suite that is red before anything has
 * been broken is a suite whose every green means nothing. */
const BASELINE = new Map();
function baselineFor(suite) {
  if (!BASELINE.has(suite)) {
    process.stdout.write(`   (control run of ${suite} … `);
    const r = runSuite(suite);
    try { fs.writeFileSync(path.join(require('os').tmpdir(), `lgerp-gatepass-control-${suite}.log`), r.out); } catch {}
    console.log(r.names.size ? `${r.names.size} ALREADY FAILING)` : 'clean)');
    BASELINE.set(suite, r);
  }
  return BASELINE.get(suite);
}

/* ONE AT A TIME, AND IT REFUSES TO BE TWO.
 * The first thing this harness did when it was run twice by accident was exactly
 * what it exists to prevent: two processes mutating the same file, one restoring
 * while the other was still reading. The lock is taken with O_EXCL and released
 * on every exit path, because the failure it guards against leaves a mutated
 * product on disk and a green gate on the screen. */
const LOCK = path.join(require('os').tmpdir(), 'lgerp-gatepass.lock');
try { fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' }); }
catch { console.error('Another gate pass is already running (' + (fs.existsSync(LOCK) ? fs.readFileSync(LOCK, 'utf8') : '?') + '). Refusing to start a second.'); process.exit(3); }
const dropLock = () => { try { fs.unlinkSync(LOCK); } catch {} };
process.on('exit', dropLock);

const MUTATIONS = require('./gatepass-catalogue.cjs');
const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));

(async () => {
  /* ---- THE REFERENCE, AND WHY IT IS NOT "WHATEVER WAS ON DISK" -------------
   *
   * This used to hash the files as it found them and check at the end that they
   * were unchanged. That checks CONSISTENCY, not correctness, and it let a real
   * failure through: an earlier accidental double-run left one mutation applied,
   * the next run hashed the already-broken file as its reference, reported the
   * tree byte-identical at the end, and was perfectly right and completely
   * useless. The product was broken for the whole run and the harness said so to
   * nobody.
   *
   * The reference is now a CLEAN BUILD FROM SOURCE. Source is never mutated by
   * this harness, so a rebuild is the one thing on the machine that is known
   * good. It also has to be a forced rebuild: tsc is incremental and compares
   * source mtimes, so a dist changed behind its back is a dist it will happily
   * leave alone, which is exactly how the mutation survived the first repair. */
  console.log('Rebuilding apps/api from source, so the reference is known good rather than merely unchanged…');
  execSync('rm -rf dist && npm run build', { cwd: path.join(ROOT, 'apps/api'), stdio: 'ignore' });
  const baseline = new Map();
  for (const m of MUTATIONS) for (const e of m.edits) {
    const f = path.join(ROOT, e.file);
    if (!baseline.has(f)) baseline.set(f, sha(f));
  }
  /* Checked after EVERY mutation, not once at the end. A restore that fails on
   * mutation three must stop the run there: every verdict after it would be
   * measured against a product that is still broken, and reported as if it were
   * not. */
  const assertRestored = (afterWhat) => {
    const bad = [...baseline].filter(([f, h]) => sha(f) !== h).map(([f]) => f);
    if (bad.length) {
      console.error(`\n!!!! THE TREE WAS NOT RESTORED after ${afterWhat}. Stopping; everything after this would be measured against a broken product.\n  ${bad.join('\n  ')}`);
      process.exit(2);
    }
  };
  const results = [];
  const list = only.length ? MUTATIONS.filter((m) => only.includes(m.id)) : MUTATIONS;
  list.sort((a, b) => a.suite.localeCompare(b.suite));   // one control run per suite
  for (const m of list) {
    process.stdout.write(`\n[${m.id}] ${m.what}\n   breaking: ${m.breaks}\n   suite: ${m.suite} … `);
    const base = baselineFor(m.suite);
    process.stdout.write('   mutated run … ');
    let res;
    try {
      for (const e of m.edits) edit(e.file, e.find, e.replace);
      res = runSuite(m.suite);
    } finally {
      restore();
    }
    const fresh = [...res.names].filter((n) => !base.names.has(n));
    const caught = fresh.length > 0 || (res.crashed && !base.crashed);
    console.log((caught ? 'CAUGHT' : 'NOT CAUGHT')
      + (caught ? ` (${fresh.length} assertion(s) that were passing before)` : '   <<<<<< the suite stayed exactly as green with this broken'));
    for (const n of fresh.slice(0, 3)) console.log('      ' + n);
    assertRestored(`[${m.id}]`);
    results.push({ ...m, caught, fresh: fresh.slice(0, 6) });
  }

  // THE RULE. Nothing is reported unless the tree is byte-identical to how it started.
  assertRestored('the whole run');
  console.log('\n==================================================');
  console.log(`  ${results.filter((r) => r.caught).length} of ${results.length} mutations were caught.`);
  for (const [suite, b] of BASELINE) {
    if (b.names.size) console.log(`  NOTE: ${suite} was ALREADY failing ${b.names.size} assertion(s) before anything was broken: ${[...b.names].slice(0, 3).join(' | ')}`);
  }
  const blind = results.filter((r) => !r.caught);
  if (blind.length) { console.log('  BLIND:'); for (const b of blind) console.log(`    [${b.id}] ${b.what}  (${b.suite})`); }
  console.log('  Tree verified byte-identical to the start of the run.');
  console.log('==================================================');
  fs.writeFileSync(path.join(require('os').tmpdir(), 'lgerp-gatepass-results.json'), JSON.stringify(results.map(({ out, ...r }) => r), null, 1));
})();
