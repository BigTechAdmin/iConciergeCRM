#!/usr/bin/env node
/* =============================================================================
 * Build 65: a test copy whose ready address the server cannot reach.
 *
 * Build 64's test deploy on the NIRC server showed why the API "did not become
 * ready": the test API had started ("Nest application successfully started",
 * listening on 0.0.0.0:3000), but the check asked
 * https://staff-test.lgerp.bigtechnology.com.au/ready, BTC's test address from the
 * release-test.env template, and the NIRC server answered "Could not resolve host".
 * The release then undid a working API.
 *
 * release.sh 65 asks a copy that is not live inside its own container when its
 * ready address does not answer, says so once before the release, and keeps live's
 * address check as it was. Run here with a stand-in docker.
 * ============================================================================== */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓  ${n}`); } else { fail++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };

const rel = read('deploy/release.sh');
const dep = read('deploy/Deploy-LGERP.ps1');
ok('release.sh reports release_script 65 or later', /"release_script": (6[5-9]|[7-9][0-9])/.test(rel));
ok('…and the deploy installs it on a server whose script is older than 65', /if \(\$scriptVer -lt (6[5-9]|[7-9][0-9])\)/.test(dep));
ok('The deploy script is still plain ASCII', !/[^\x00-\x7F]/.test(dep));
ok('Only a copy that is not live falls back to its container; live still has to answer at its address',
  /\[ -n "\$COPY" \] \|\| \{ printf '%s' "\$out" >&2; return 1; \}/.test(rel));
ok('The release says once, before it starts, when the copy\'s ready address does not answer', /^note_ready_url$/m.test(rel));
ok('The test settings template says its addresses are BTC\'s', /These are BTC's test/.test(read('deploy/release-test.env')));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-mlr65-'));
const copy = path.join(tmp, 'lgerp-test');
const bin = path.join(tmp, 'bin');
for (const d of [path.join(copy, 'ops'), path.join(copy, 'lgerp', 'apps'), path.join(copy, 'releases'), bin]) fs.mkdirSync(d, { recursive: true });
fs.copyFileSync(path.join(ROOT, 'deploy/release.sh'), path.join(copy, 'ops', 'release.sh'));
/* An address nothing answers, as the NIRC server's DNS did for BTC's test address. */
fs.writeFileSync(path.join(copy, 'ops', 'release.env'), 'export LGERP_READY_URL=https://127.0.0.1:1/ready\nexport LGERP_STAFF_URL=\nexport LGERP_RESIDENT_URL=\n');
fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/bash
case "$*" in
  "compose exec -T api node -e "*) printf '%s' '{"status":"ready","build":"crm-2026-11-65","councils":[{"council":"NIRC","ok":true}]}' ;;
  "compose ps api") echo "nirc-test-api   Up" ;;
  "compose logs --no-color --tail=40 api") echo "Nest application successfully started" ;;
  *) exit 0 ;;
esac
`, { mode: 0o755 });
const env = { PATH: `${bin}:${process.env.PATH}` };
const r = spawnSync('bash', [path.join(copy, 'ops', 'release.sh'), '--diagnose'], { env, encoding: 'utf8', timeout: 60000 });
const out = r.stdout + r.stderr;
ok('A test copy whose ready address does not answer is asked inside its container, and is ready', /The API is ready, build crm-2026-11-65\./.test(out), out);
ok('…and the answer is shown in words', /council NIRC: database answers/.test(out), out);

/* The same copy, but the container says not ready: still reported as not ready. */
fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/bash
case "$*" in
  "compose exec -T api node -e "*) printf '%s' '{"status":"not-ready","build":"crm-2026-11-65","councils":[{"council":"NIRC","ok":false}]}' ;;
  *) exit 0 ;;
esac
`, { mode: 0o755 });
const r2 = spawnSync('bash', [path.join(copy, 'ops', 'release.sh'), '--diagnose'], { env, encoding: 'utf8', timeout: 60000 });
ok('…and a copy that really is not ready is still reported as not ready', /WARNING: the API is not reporting ready/.test(r2.stdout + r2.stderr) && /DATABASE NOT ANSWERING/.test(r2.stdout + r2.stderr), r2.stdout + r2.stderr);

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
ok('The build is stamped 65 or later', /crm-2026-1[12]-(6[5-9]|[7-9][0-9])/.test(read('apps/api/src/version.ts')));
console.log(`\nBuild 65: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
