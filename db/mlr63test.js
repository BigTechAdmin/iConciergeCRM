#!/usr/bin/env node
/* =============================================================================
 * Build 63: a test copy with no backup script of its own.
 *
 * Build 62 reached the NIRC server's test copy and stopped at the backup:
 * "/usr/local/sbin/lgerp-test-backup.sh: No such file or directory". The copy had
 * never been given a backup script. release.sh 63 takes the backup itself for a copy
 * that is not live and has none, through that copy's own containers, and checks the
 * migration script is there before anything is done. Live keeps its own backup
 * script and never gets the fallback.
 *
 * The release script is run here with a stand-in for docker, so no server is needed.
 * ============================================================================== */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓  ${n}`); } else { fail++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };

const rel = read('deploy/release.sh');
ok('release.sh reports release_script 63 or later, so the deploy installs it on the server', /"release_script": (6[3-9]|[7-9][0-9])/.test(rel));
ok('…and the deploy updates any server script older than 63', /if \(\$scriptVer -lt (6[3-9]|[7-9][0-9])\)/.test(read('deploy/Deploy-LGERP.ps1')));
ok('The release backs up through take_backup, never by calling the script blind', /take_backup \|\| die "the backup failed, so nothing was changed\."/.test(rel) && !/^\s*"\$BACKUP_SCRIPT" \|\| die/m.test(rel));
ok('…the fallback is only for a copy that is not live', /if \[ -n "\$COPY" \]; then copy_backup; return \$\?; fi/.test(rel));
ok('The migration script is checked before the backup, so a missing one changes nothing',
  rel.indexOf('[ -x "$MIGRATE" ] || die') > 0 && rel.indexOf('[ -x "$MIGRATE" ] || die') < rel.indexOf('take_backup || die "the backup failed, so nothing was changed."'));
ok('The test copy\'s readiness warning no longer calls it "the live API"', /WHICH="The \$COPY copy's"/.test(rel));

/* The council list read inside the API container: codes out, connection strings only by index. */
const js = execFileSync('bash', ['-c', `eval "$(grep '^COUNCIL_LIST_JS=' "$1")"; printf %s "$COUNCIL_LIST_JS"`, 'x', path.join(ROOT, 'deploy/release.sh')]).toString();
const reg = JSON.stringify([{ code: 'nirc', connectionString: 'postgres://u:secret@db/nirc_test' }, { code: 'DEMO', connectionString: 'postgres://u:secret@db/demo' }]);
const codes = execFileSync('node', ['-e', js], { env: { PATH: process.env.PATH, TENANT_REGISTRY: reg } }).toString();
ok('Inside the API container the council list gives codes only, never a password', codes === 'NIRC\nDEMO' && !/secret/.test(codes), JSON.stringify(codes));
const url1 = execFileSync('node', ['-e', js], { env: { PATH: process.env.PATH, TENANT_REGISTRY: reg, LGERP_DUMP_INDEX: '1' } }).toString();
ok('…and the connection string for one council by its position', url1 === 'postgres://u:secret@db/demo');
const single = execFileSync('node', ['-e', js], { env: { PATH: process.env.PATH, DATABASE_URL: 'postgres://u:p@db/x', DEFAULT_COUNCIL: 'nirc' } }).toString();
ok('…and a single DATABASE_URL server is one council', single === 'NIRC');

/* Run it, with a stand-in docker. */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-mlr63-'));
const copy = path.join(tmp, 'lgerp-test');
const bin = path.join(tmp, 'bin');
const calls = path.join(tmp, 'docker-calls.log');
for (const d of [path.join(copy, 'ops'), path.join(copy, 'lgerp', 'apps'), path.join(copy, 'releases'), bin]) fs.mkdirSync(d, { recursive: true });
fs.copyFileSync(path.join(ROOT, 'deploy/release.sh'), path.join(copy, 'ops', 'release.sh'));
fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/bash
echo "$*" >> "${calls}"
args="$*"
case "$args" in
  "compose ps --services --status running") printf 'api\\nweb\\n' ;;
  "compose exec -T api node -e "*) printf 'NIRC\\nDEMO' ;;
  "compose exec -T -e LGERP_DUMP_INDEX="*" api sh -c "*) printf 'PGDMP fake dump %s' "$args" ;;
  "compose exec -T api pg_restore --list") head -c 5 | grep -q PGDMP ;;
  *) exit 9 ;;
esac
`, { mode: 0o755 });
const okFile = path.join(tmp, 'backups', 'test', 'LAST_SUCCESS');
fs.mkdirSync(path.dirname(okFile), { recursive: true });
const env = { PATH: `${bin}:${process.env.PATH}`, LGERP_BACKUP_OK: okFile, LGERP_BACKUP_SCRIPT: path.join(tmp, 'no-such-backup.sh') };
const run = spawnSync('bash', [path.join(copy, 'ops', 'release.sh'), '--backup'], { env, encoding: 'utf8' });
const dumps = fs.existsSync(path.join(tmp, 'backups', 'test', 'db')) ? fs.readdirSync(path.join(tmp, 'backups', 'test', 'db')) : [];
ok('A test copy with no backup script backs itself up through its own API container', run.status === 0 && /Backup done\./.test(run.stdout), (run.stdout + run.stderr).slice(-400) + ' CALLS: ' + (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : 'none'));
ok('…one checked file per council, beside LAST_SUCCESS', dumps.length === 2 && dumps.some((f) => /^lgerp-test-NIRC-\d{8}-\d{6}\.dump$/.test(f)) && dumps.some((f) => /^lgerp-test-DEMO-/.test(f)), dumps.join(', '));
ok('…readable only by root', dumps.every((f) => (fs.statSync(path.join(tmp, 'backups', 'test', 'db', f)).mode & 0o077) === 0));
ok('…and LAST_SUCCESS is touched, so the release goes on', fs.existsSync(okFile) && Date.now() - fs.statSync(okFile).mtimeMs < 60000);
const log = fs.readFileSync(calls, 'utf8');
ok('No connection string is passed on a command line', !/postgres:\/\//.test(log), log);

/* A copy whose own backup script exists uses it, and docker is not touched. */
fs.writeFileSync(calls, '');
const own = path.join(tmp, 'own-backup.sh');
fs.writeFileSync(own, `#!/bin/bash\ntouch "${okFile}"\necho OWN-SCRIPT-RAN\n`, { mode: 0o755 });
const run2 = spawnSync('bash', [path.join(copy, 'ops', 'release.sh'), '--backup'], { env: { ...env, LGERP_BACKUP_SCRIPT: own }, encoding: 'utf8' });
ok('A copy with its own backup script still uses that script', run2.status === 0 && /OWN-SCRIPT-RAN/.test(run2.stdout) && fs.readFileSync(calls, 'utf8') === '', run2.stdout + run2.stderr);

/* A broken stand-in: the release stops rather than going on without a backup. */
fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/bash\necho "$*" >> "${calls}"\n[ "$*" = "compose ps --services --status running" ] && { echo api; exit 0; }\nexit 1\n`, { mode: 0o755 });
fs.rmSync(okFile, { force: true });
const run3 = spawnSync('bash', [path.join(copy, 'ops', 'release.sh'), '--backup'], { env, encoding: 'utf8' });
ok('When the copy cannot be backed up, it stops and says so', run3.status !== 0 && /STOPPED: the backup failed/.test(run3.stdout + run3.stderr) && !fs.existsSync(okFile), run3.stdout + run3.stderr);

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
ok('The build is stamped 63 or later', /crm-2026-1[12]-(6[3-9]|[7-9][0-9])/.test(read('apps/api/src/version.ts')));

console.log(`\nBuild 63: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
