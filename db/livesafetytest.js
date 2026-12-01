/* =============================================================================
 * livesafetytest.js: what a build must hold to be safe on the live server.
 *
 * From 3 November 2026 LGERP runs live (UpCloud Sydney), and builds reach it
 * through deploy\deploy-live.bat and the server's release.sh. The release brief
 * of that date sets the rules. This suite turns each rule that the code can
 * break into a check, so a build that would break one fails here, in the gate,
 * instead of on the live server.
 *
 *   1. A released migration is never edited, renamed or removed. The server
 *      skips files it has already applied, so an edit would never run there
 *      and release.sh stops the whole release when it sees one.
 *   2. New migrations are numbered straight on from the highest, with no gaps
 *      and no duplicates.
 *   3. New migrations only add. DROP TABLE, DROP COLUMN, TRUNCATE and DELETE
 *      FROM need agreeing with Nabil first, and the line must say so.
 *   4. The staff app's service worker never caches a path the API serves
 *      outside /api (the "Environment unknown" fault), the built sw.js matches
 *      its source, and the resident app has no service worker of its own.
 *   5. The council code stays DEMO in the staff app.
 *   6. `run.js reset` refuses a database on another machine.
 *   7. The deploy folder ships, with release.sh in Unix line endings.
 *
 * Needs no database.
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const MIG = path.join(ROOT, 'db', 'migrations');
let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓  ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? '   ' + detail : ''}`); }
};
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

console.log('\n== 1. Released migrations are unchanged ==');
const released = JSON.parse(read('db/migrations-released.json'));
const frozen = released.files || {};
const files = fs.readdirSync(MIG).filter((f) => f.endsWith('.sql')).sort();
const changed = [], missing = [];
for (const [f, h] of Object.entries(frozen)) {
  const p = path.join(MIG, f);
  if (!fs.existsSync(p)) missing.push(f);
  else if (sha(p) !== h) changed.push(f);
}
ok('the released list is not empty', Object.keys(frozen).length > 400, String(Object.keys(frozen).length));
ok('no released migration has been removed or renamed', missing.length === 0, missing.join(', '));
ok('no released migration has been edited (make a new file instead)', changed.length === 0, changed.join(', '));
ok('only .sql files in db/migrations', fs.readdirSync(MIG).every((f) => f.endsWith('.sql')));

console.log('\n== 2. New migrations continue the numbering ==');
const num = (f) => parseInt(f.slice(0, f.search(/[^0-9]/)), 10);
const nums = files.map(num);
ok('every migration starts with its number', nums.every((n) => Number.isInteger(n)));
ok('no two migrations share a number', new Set(nums).size === nums.length);
const highestReleased = Math.max(...Object.keys(frozen).map(num));
const fresh = files.filter((f) => !(f in frozen));
const freshNums = fresh.map(num).sort((a, b) => a - b);
ok('every new migration is numbered above the released ones', freshNums.every((n) => n > highestReleased), fresh.join(', '));
ok('new migrations run on with no gaps', freshNums.every((n, i) => n === highestReleased + 1 + i), freshNums.join(', '));
console.log(`     released: ${Object.keys(frozen).length} (to ${String(highestReleased).padStart(4, '0')}), new in this build: ${fresh.length}`);

console.log('\n== 3. New migrations only add ==');
const DESTRUCTIVE = /\b(DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE|DELETE\s+FROM)\b/i;
const unagreed = [];
for (const f of fresh) {
  const lines = fs.readFileSync(path.join(MIG, f), 'utf8').split(/\r?\n/);
  lines.forEach((l, i) => {
    const code = l.replace(/--.*$/, '');
    if (DESTRUCTIVE.test(code) && !/--\s*agreed with Nabil/i.test(l)) unagreed.push(`${f}:${i + 1}`);
  });
}
ok('no new migration drops, truncates or deletes without "-- agreed with Nabil" on the line', unagreed.length === 0, unagreed.join(', '));

console.log('\n== 4. The service worker ==');
const swSrc = read('apps/web/public/sw.js');
const m = swSrc.match(/function neverCache\(pathname\)\s*\{([\s\S]*?)\n\}/);
ok('apps/web/public/sw.js has neverCache()', !!m);
const body = m ? m[1] : '';
const listed = new Set([...body.matchAll(/pathname === '([^']+)'/g)].map((x) => x[1]));
ok('/api and everything under it is never cached', /pathname === '\/api'/.test(body) && /startsWith\('\/api\/'\)/.test(body));
// Every route the API serves outside /api: controllers with no prefix.
const apiRoot = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.ts')) {
      const t = fs.readFileSync(p, 'utf8');
      const parts = t.split(/@Controller\(/).slice(1);
      for (const part of parts) {
        const prefix = (part.match(/^\s*['"]([^'"]*)['"]/) || [])[1];
        if (prefix && prefix.replace(/^\//, '').split('/')[0] === 'api') continue;
        const end = part.search(/@Controller\(/);
        const seg = end >= 0 ? part.slice(0, end) : part;
        for (const g of seg.matchAll(/@(?:Get|All)\(\s*['"]([^'"]*)['"]/g)) {
          const full = '/' + [prefix, g[1]].filter(Boolean).join('/').replace(/^\/+/, '');
          if (!full.startsWith('/api/') && full !== '/api') apiRoot.push(full);
        }
      }
    }
  }
})(path.join(ROOT, 'apps', 'api', 'src'));
ok('the API serves some paths outside /api (so this check is looking)', apiRoot.length >= 4, apiRoot.join(' '));
for (const r of apiRoot) ok(`${r} (served by the API) is never cached`, listed.has(r));
for (const r of ['/environment', '/health', '/ready', '/lgerp-config.js', '/manifest.webmanifest']) {
  ok(`${r} is never cached`, listed.has(r));
}
const distSw = path.join(ROOT, 'apps', 'web', 'dist', 'sw.js');
if (fs.existsSync(distSw)) ok('the built apps/web/dist/sw.js is the source sw.js', sha(distSw) === sha(path.join(ROOT, 'apps/web/public/sw.js')));
else console.log('     (apps/web/dist not built yet, so the built copy is checked by the release gate)');
for (const app of ['mobile', 'MobileApp']) {
  for (const sub of ['dist', 'public']) {
    const p = path.join(ROOT, 'apps', app, sub, 'sw.js');
    if (fs.existsSync(p)) ok(`apps/${app}/${sub}/sw.js never caches /environment`, fs.readFileSync(p, 'utf8').includes("'/environment'"));
  }
}
ok('the resident app registers no service worker of its own', !fs.existsSync(path.join(ROOT, 'apps/mobile/dist/sw.js')));

console.log('\n== 5. The council code ==');
const apiTs = read('apps/web/src/api.ts');
ok("the staff app names council DEMO in X-Council-Code", /['"]DEMO['"]/.test(apiTs) && /X-Council-Code/i.test(apiTs));

console.log('\n== 6. reset refuses a database on another machine ==');
const tryReset = (url, extra = {}) => spawnSync(process.execPath, [path.join(ROOT, 'db', 'run.js'), 'reset', '--yes'],
  { env: { ...process.env, DATABASE_URL: url, ...extra }, encoding: 'utf8', timeout: 20000 });
const r1 = tryReset('postgres://u:p@lgerp-live-db-01.example.invalid:5432/lgerp');
ok('reset --yes against a named remote host stops with exit 2', r1.status === 2, `exit ${r1.status}`);
ok('it says why, and points to migrate', /another machine/.test(r1.stderr || '') && /migrate/.test(r1.stderr || ''));
ok('it never prints the password', !/u:p@/.test((r1.stderr || '') + (r1.stdout || '')));
const r2 = tryReset('postgres://u:p@10.20.30.40:5432/lgerp');
ok('reset --yes against a private address stops with exit 2', r2.status === 2, `exit ${r2.status}`);
const runJs = read('db/run.js');
ok('localhost, loopback and a local socket count as this machine', /h === 'localhost'/.test(runJs) && /127\\\.\\d\+/.test(runJs) && /startsWith\('\/'\)/.test(runJs));

console.log('\n== 7. The deploy folder ==');
for (const f of ['deploy/deploy-live.bat', 'deploy/Deploy-LGERP.ps1', 'deploy/release.sh', 'deploy/README.txt']) {
  ok(`${f} is present`, fs.existsSync(path.join(ROOT, f)));
}
const rel = fs.existsSync(path.join(ROOT, 'deploy/release.sh')) ? fs.readFileSync(path.join(ROOT, 'deploy/release.sh')) : Buffer.from('');
ok('deploy/release.sh has Unix line endings', !rel.includes(13));
ok('release.sh stops on an edited released migration', rel.toString().includes('a migration that is already on the server has been edited'));
const ps1 = read('deploy/Deploy-LGERP.ps1');
ok('deploy/deploy-test.bat is present and passes -Test', fs.existsSync(path.join(ROOT, 'deploy/deploy-test.bat')) && read('deploy/deploy-test.bat').includes('-Test %*'));
ok('the deploy script has a -Test switch that uses the test copy on the server', /\[switch\]\$Test/.test(ps1) && ps1.includes("/opt/lgerp-test/ops/release.sh"));
ok('live stays the default target', ps1.includes("$ServerScript = '/opt/lgerp/ops/release.sh'") && ps1.includes("$Where = 'LIVE'"));
ok('the README explains how to set up the test copy', read('deploy/README.txt').includes('Test environment on the server') && read('deploy/README.txt').includes('LGERP_ROOT=/opt/lgerp-test'));
ok('the NIRC server\'s own deploy commands ship in every build (deploy-nirc-live.bat, deploy-nirc-test.bat with -Test)', fs.existsSync(path.join(ROOT, 'deploy/deploy-nirc-live.bat')) && read('deploy/deploy-nirc-test.bat').includes('-Test') && read('package.sh').includes('deploy/deploy-nirc-live.bat deploy/deploy-nirc-test.bat'));
ok('package.sh refuses a zip without the deploy folder', read('package.sh').includes('Production deployment needs the whole deploy folder'));

console.log(`\n  LIVE SAFETY RESULT:  ${pass} passed,  ${fail} failed`);
process.exit(fail ? 1 : 0);
