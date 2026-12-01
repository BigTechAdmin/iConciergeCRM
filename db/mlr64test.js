#!/usr/bin/env node
/* =============================================================================
 * Build 64: the test copy's readiness check, and its own backups folder.
 *
 * Build 63's test deploy on the NIRC server backed up, migrated and built, then
 * reported "the API did not become ready in 2 minutes", undid the API and said the
 * previous one "did not come back" either. The same check had already said, before
 * the release, that the test API was not ready, while its container was answering
 * pg_dump. A copy with no web address is asked from inside its own container, and
 * build 61 asked only http://127.0.0.1: an API that listens on a set HOST, or that
 * serves https with its own certificate, never answers that. release.sh 64 tries the
 * API's HOST, 127.0.0.1 and localhost over http and https, and when the API is not
 * ready it prints what the API answered and the end of its log.
 *
 * The same run wrote a backups folder override for the TEST API pointing at LIVE's
 * /mnt/lgerp-backups/manual. A copy now keeps /mnt/lgerp-backups/<copy>/manual, and an
 * override release.sh wrote for another folder is written again.
 * ============================================================================== */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync, spawn } = require('child_process');
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓  ${n}`); } else { fail++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const rel = read('deploy/release.sh');
  const dep = read('deploy/Deploy-LGERP.ps1');
  ok('release.sh reports release_script 64 or later', /"release_script": (6[4-9]|[7-9][0-9])/.test(rel));
  ok('…and the deploy installs it on a server whose script is older than 64', /if \(\$scriptVer -lt (6[4-9]|[7-9][0-9])\)/.test(dep));
  ok('The deploy script is still plain ASCII', !/[^\x00-\x7F]/.test(dep));
  ok('When the new API is not ready, the release says what it answered and shows the end of its log',
    /warn "the API did not become ready in 2 minutes"; diagnose_api; return 1;/.test(rel)
    && /warn "the API stopped being ready"; diagnose_api; return 1;/.test(rel)
    && /warn "the previous API did not come back\."; diagnose_api;/.test(rel));
  ok('…and it can be asked on its own: release.sh --diagnose', /"\$\{1:-\}" = "--diagnose"/.test(rel));
  ok('A copy keeps its own backups folder, never live\'s', /if \[ -n "\$COPY" \]; then BACKUP_HOST_DIR="\$\{LGERP_BACKUP_HOST_DIR:-\/mnt\/lgerp-backups\/\$COPY\/manual\}"/.test(rel));

  /* The in-container probe, against a stand-in API on http and on https. */
  const js = execFileSync('bash', ['-c', `eval "$(grep '^READY_JS=' "$1")"; printf %s "$READY_JS"`, 'x', path.join(ROOT, 'deploy/release.sh')]).toString();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-mlr64-'));
  const answer = JSON.stringify({ status: 'ready', build: 'crm-test', councils: [{ council: 'NIRC', ok: true }] });
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(tmp, 'k.pem'), '-out', path.join(tmp, 'c.pem'), '-days', '1', '-subj', '/CN=localhost'], { stdio: 'ignore' });
  const srv = (port, tls) => spawn('node', ['-e', `
    const a = ${JSON.stringify(answer)};
    const h = (q, r) => { r.setHeader('content-type', 'application/json'); r.end(q.url === '/ready' ? a : '{}'); };
    ${tls ? `require('https').createServer({ key: require('fs').readFileSync(${JSON.stringify(path.join(tmp, 'k.pem'))}), cert: require('fs').readFileSync(${JSON.stringify(path.join(tmp, 'c.pem'))}) }, h)` : `require('http').createServer(h)`}.listen(${port}, '127.0.0.1');
    setTimeout(() => process.exit(0), 20000);`], { stdio: 'ignore' });
  const a = srv(39171, false), b = srv(39172, true);
  await sleep(1200);
  const probe = (env) => spawnSync('node', ['-e', js], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8', timeout: 30000 });
  let r = probe({ PORT: '39171', HOST: '0.0.0.0' });
  ok('The probe reads /ready from an API on http', r.status === 0 && r.stdout === answer, r.stdout + r.stderr);
  r = probe({ PORT: '39172' });
  ok('…and from an API that serves https with its own certificate (build 61 asked only http)', r.status === 0 && r.stdout === answer, r.stdout + r.stderr);
  r = probe({ PORT: '39173', HOST: '127.0.0.1' });
  ok('…and when nothing answers, it says what it tried', r.status === 1 && /http:\/\/127\.0\.0\.1:39173/.test(r.stderr) && /https:\/\/localhost:39173/.test(r.stderr), r.stderr);
  try { a.kill(); b.kill(); } catch {}

  /* The release script, with a stand-in docker. */
  const copy = path.join(tmp, 'lgerp-test');
  const bin = path.join(tmp, 'bin');
  for (const d of [path.join(copy, 'ops'), path.join(copy, 'lgerp', 'apps'), path.join(copy, 'releases'), bin]) fs.mkdirSync(d, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'deploy/release.sh'), path.join(copy, 'ops', 'release.sh'));
  fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/bash
case "$*" in
  "compose config") echo "services:"; echo "  api:"; exit 0 ;;
  "compose exec -T api node -e "*) printf '%s' '{"status":"not-ready","build":"crm-old","councils":[{"council":"NIRC","ok":false}]}' ;;
  "compose ps api") echo "nirc-test-api   Up 2 minutes" ;;
  "compose logs --no-color --tail=40 api") echo "Nest could not connect to postgres://lgerp:SuperSecret1@db:5432/NIRC" ;;
  *) exit 0 ;;
esac
`, { mode: 0o755 });
  const env = { PATH: `${bin}:${process.env.PATH}` };
  r = spawnSync('bash', [path.join(copy, 'ops', 'release.sh'), '--diagnose'], { env, encoding: 'utf8' });
  const out = r.stdout + r.stderr;
  ok('--diagnose says in plain words which council\'s database is not answering', /council NIRC: DATABASE NOT ANSWERING/.test(out) && /status: not-ready\s+build: crm-old/.test(out), out);
  ok('…shows the end of the API log', /Nest could not connect/.test(out));
  ok('…with the database password masked', /postgres:\/\/lgerp:\*\*\*\*@db/.test(out) && !/SuperSecret1/.test(out), out);

  const manual = path.join(tmp, 'test-manual');
  const ov = path.join(copy, 'docker-compose.override.yml');
  fs.writeFileSync(ov, '# Written by release.sh (build 58): the folder Administration, Backups writes to and\nservices:\n  api:\n    environment:\n      BACKUP_DIR: /backups\n    volumes:\n      - /mnt/lgerp-backups/manual:/backups\n');
  r = spawnSync('bash', [path.join(copy, 'ops', 'release.sh'), '--backup-folder'], { env: { ...env, LGERP_BACKUP_HOST_DIR: manual }, encoding: 'utf8' });
  const ovNow = fs.existsSync(ov) ? fs.readFileSync(ov, 'utf8') : '';
  ok('An override release.sh wrote for live\'s folder is written again with the copy\'s own', ovNow.includes(`- ${manual}:/backups`) && !ovNow.includes('/mnt/lgerp-backups/manual:/backups') && fs.existsSync(manual), (r.stdout + r.stderr) + ovNow);
  const councils = '# The council\'s own settings\nservices:\n  api:\n    volumes:\n      - /srv/whatever:/backups\n';
  fs.writeFileSync(ov, councils);
  spawnSync('bash', [path.join(copy, 'ops', 'release.sh'), '--backup-folder'], { env: { ...env, LGERP_BACKUP_HOST_DIR: manual }, encoding: 'utf8' });
  ok('…and an override the council wrote is never touched', fs.readFileSync(ov, 'utf8') === councils);

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  ok('The build is stamped 64 or later', /crm-2026-1[12]-(6[4-9]|[7-9][0-9])/.test(read('apps/api/src/version.ts')));
  console.log(`\nBuild 64: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('Build 64 test could not run:', e.message); process.exit(2); });
