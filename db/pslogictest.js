/* =============================================================================
 * LGERP self-test — THE WINDOWS SCRIPTS, ACTUALLY RUN.
 *
 * ============================ WHY THIS SUITE EXISTS ==========================
 *
 * Sixteen PowerShell scripts and eighteen .bat launchers are how a council
 * installs, starts, backs up, upgrades and rolls back this product. Until very
 * recently not one line of them had ever been executed, or even parsed: they
 * were written and reviewed in a Linux container with no PowerShell in it, and
 * INSTALL-TEST-PLAN.md says so.
 *
 * Parsing them is now done, by db/releasecheck.js, and it immediately found a
 * fatal one: "$targetDb:" inside a double-quoted string is a SCOPE QUALIFIER to
 * PowerShell, so restore-windows.ps1 did not load at all and Restore.bat would
 * have done nothing whatsoever on the day a council needed a backup.
 *
 * A parse is a low bar. It says the file is PowerShell; it says nothing about
 * whether the file is RIGHT. And a great deal of what these scripts do is
 * ordinary computation that behaves identically on Linux and on Windows:
 * regular expressions, string building, sanitising a value, comparing versions,
 * picking a name apart, reading a setting back out of a file. All of that can be
 * run here, today, which turns a long list of "needs a Windows machine" into
 * settled facts and leaves a much shorter list that genuinely does.
 *
 * =================== WHAT IS ASSERTED, AND WHAT IT PREVENTS ==================
 *
 *  1. THE TEST-DUMP-OVER-PRODUCTION GUARD, DRIVEN END TO END. backup-windows.ps1
 *     writes the environment into the dump's file name and restore-windows.ps1
 *     reads it back out to refuse a test dump aimed at the council's live
 *     register. The two had never seen each other's output. Every environment
 *     name a council could set is pushed through the real expressions of both,
 *     and the pair must agree for all of them. When they do not, nothing says
 *     so: the restore succeeds and the missing week of payments is found later.
 *
 *  2. ROTATION. `lgerp_*.dump` also matches `lgerp_test_*.dump`, so a filter one
 *     character less careful lets a busy test environment delete production's
 *     backups. The real selection expression is run over a real folder of real
 *     names and must select only its own.
 *
 *  3. AN APOSTROPHE IN THE INSTALL PATH. C:\Users\O'Brien\LGERP is an ordinary
 *     Windows home folder and it used to kill both child windows with a parse
 *     error. Each launcher's command payload is built exactly as the launcher
 *     builds it and then parsed, which is the same question the child window
 *     asks. The unescaped form is built too, and must fail, or the check could
 *     be passing for the wrong reason.
 *
 *  4. THE SETTINGS FILES. local-config.ps1 and local-network.ps1 are PowerShell
 *     written by one script and dot-sourced by another. A value that cannot
 *     survive being put between single quotes does not give a wrong setting, it
 *     gives a file that will not load, and then Start.bat stops working with a
 *     parse error naming a line nobody typed.
 *
 *  5. READING A SETTING BACK. Four scripts read LGERP_ENVIRONMENT out of
 *     local-config.ps1, and the API's own error message tells councils to write
 *     that line by hand. The reader has to cope with what a person types.
 *
 *  6. THE DRIVE LETTER. A Windows path carries a colon, which is why ';' is the
 *     documented separator for EDRMS_DROP_ROOTS and RECORDS_EXPORT_ROOTS. The
 *     example Setup writes and the splitter the API uses are checked against
 *     each other, so `D:\edrms-in` can never become the two roots "D" and
 *     "\edrms-in".
 *
 *  7. THE TWO READERS OF local-config.ps1, DRIVEN OVER ONE FILE. Start.bat
 *     dot-sources it, so PowerShell decides what the settings are; the boot-time
 *     task parses it in JavaScript, so that a scheduled task does not depend on
 *     the machine's execution policy. They had drifted: the task took
 *     single-quoted values only and scanned the whole file rather than reading
 *     it line by line, so a double-quoted setting was silently ignored at boot
 *     and the COMMENTED-OUT `# $env:ATTACHMENT_ENCRYPTION = 'on'` example Setup
 *     writes was read as a setting. The two are now required to agree key for
 *     key and value for value on the same deliberately awkward file.
 *
 *  8. WHAT THE SCHEDULED TASK HANDS THE API, in a throwaway install folder with
 *     real settings files in it. It used to be three settings out of the file,
 *     silently, so a council moving from Start.bat to the boot tasks lost
 *     attachment storage, attachment encryption, the EDRMS drop folder, the TLS
 *     certificate and the download-ticket secret, with nothing looking wrong.
 *     The resident app's allowlist and its scrub are asserted in the same place,
 *     because widening what the API is given must never widen what a public file
 *     server is given.
 *
 *  9. THE STALE SERVER, WHICH IS THE MOST COMMON REAL REPORT ON THIS PROJECT.
 *     Closing a window does not reliably stop what it started, so Start.bat used
 *     to get its 200 from YESTERDAY'S API and print "The server is up" naming a
 *     build that was never started. The launcher now records the build before it
 *     starts anything and refuses to report success if it did not change, and
 *     that comparison is EVALUATED here rather than read. Its sibling, the
 *     .runtime-port file that outlives a hard-killed server, is checked by
 *     position as well as presence: deleting it after the server starts would
 *     read exactly like deleting it before.
 *
 * ======================= WHAT THIS SUITE DOES NOT DO =========================
 *
 * Nothing here touches Windows itself: no schtasks, no New-NetFirewallRule, no
 * registry, no Task Scheduler, no drive letters used as real paths, no
 * `net session`, no elevation, no certificate store, no service install. Those
 * still need a Windows machine and INSTALL-TEST-PLAN.md should go on saying so.
 *
 * ============================ AND IF THERE IS NO pwsh ========================
 *
 * It skips, loudly, and says the checks did not run. A check that skips quietly
 * reads as a tick, which is worse than having no check at all.
 *
 * Run with:  node pslogictest.js
 * ===========================================================================*/
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const HARNESS = path.join(__dirname, 'pslogic.ps1');

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name + (detail ? '   ' + detail : '')); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }

console.log('LGERP self-test — the Windows scripts, actually run\n');

// ---------------------------------------------------------------------------
// The part that needs no PowerShell at all: the drive-letter separator.
//
// It lives here rather than in the harness because the other half of the pair is
// TypeScript. Setup writes `D:\edrms-in` as the example, and the API splits the
// setting into folders. If that splitter ever treated a colon as a separator,
// the council's drop folder would become the two roots "D" and "\edrms-in",
// neither of which exists, and every screen that mentions the drop folder would
// report it unusable with nothing to say why.
// ---------------------------------------------------------------------------
section('0. A Windows path carries a colon, and must not be split on it');
{
  const fence = path.join(ROOT, 'apps/api/dist/common/path-fence.js');
  if (!fs.existsSync(fence)) {
    // The compiled API is what ships; without it there is nothing honest to say.
    console.log('  ⚠  apps/api/dist is not built, so the splitter could not be exercised.');
    console.log('     Build the API (the release gate does) and run this again.');
  } else {
    const { splitDeclaredRoots } = require(fence);
    const setup = fs.readFileSync(path.join(ROOT, 'setup-windows.ps1'), 'utf8');
    const example = (setup.match(/EDRMS_DROP_ROOTS = '([^']+)'/) || [])[1];
    ok('Setup writes an EDRMS_DROP_ROOTS example with a drive letter', /^[A-Za-z]:\\/.test(example || ''), example || 'NOT FOUND');
    ok('…and the API keeps that example whole rather than splitting it on the colon',
      JSON.stringify(splitDeclaredRoots(example || '')) === JSON.stringify([example]),
      JSON.stringify(splitDeclaredRoots(example || '')));
    ok('…and two Windows folders separated by a semicolon come back as two folders',
      JSON.stringify(splitDeclaredRoots('D:\\edrms-in;E:\\edrms-in-2')) === JSON.stringify(['D:\\edrms-in', 'E:\\edrms-in-2']),
      JSON.stringify(splitDeclaredRoots('D:\\edrms-in;E:\\edrms-in-2')));
    ok('…and a forward-slash Windows path is treated the same way',
      JSON.stringify(splitDeclaredRoots('D:/edrms-in')) === JSON.stringify(['D:/edrms-in']),
      JSON.stringify(splitDeclaredRoots('D:/edrms-in')));
    // The POSIX form still has to work, because the same setting is read on the
    // build machine and in every test in this folder.
    ok('…while two POSIX folders separated by a colon are still two folders',
      JSON.stringify(splitDeclaredRoots('/srv/a:/srv/b')) === JSON.stringify(['/srv/a', '/srv/b']),
      JSON.stringify(splitDeclaredRoots('/srv/a:/srv/b')));
  }
}

// ---------------------------------------------------------------------------
// WHAT THE BOOT-TIME TASK ACTUALLY HANDS THE SERVER.
//
// This is the other half of the settings story, and it is JavaScript rather than
// PowerShell because the reader is: `service/run-service.js` parses
// local-config.ps1 itself rather than shelling out to PowerShell, so that a
// scheduled task does not depend on the machine's execution policy.
//
// TWO DEFECTS LIVED HERE AT ONCE, AND BOTH WERE INVISIBLE.
//
//  1. The task passed the API three settings out of the file and dropped the
//     rest in silence. Under Start.bat the API window dot-sources the WHOLE
//     file, so everything worked; under the boot task a council lost attachment
//     storage (files already on D: become unreachable), attachment ENCRYPTION
//     (new uploads written in the clear while the council believed otherwise),
//     the EDRMS drop folder, the TLS certificate, and the download-ticket
//     secret. Nothing looked wrong in any of those cases, which is what makes
//     "only under the boot task" the worst shape a settings bug can have.
//
//  2. The reader took single-quoted values only, while setup-windows.ps1
//     deliberately accepts both quote styles when it carries a hand-written line
//     across a re-run and PowerShell honours both. So a double-quoted setting
//     worked perfectly by hand and was ignored at boot.
//
// The function is DRIVEN here rather than read, over the shapes a real
// local-config.ps1 contains, including the commented-out examples Setup writes
// on purpose. Those matter more than they look: `# $env:ATTACHMENT_ENCRYPTION =
// 'on'` is one of them, and a reader that scanned the file for an assignment
// rather than reading it line by line would have switched encryption on behind
// the council's back the first time anybody installed the boot tasks.
// ---------------------------------------------------------------------------
section('0a. The settings the scheduled task reads out of local-config.ps1');
const { readPsSettings, COMPONENTS, RESIDENT_ENV_ALLOWED } = require(path.join(ROOT, 'service', 'run-service.js'));

// A realistic file: what Setup writes, plus the lines a council can only add by
// hand, plus somebody's own PowerShell. A BOM on the front because Setup now
// writes UTF8 and Windows PowerShell 5.1 puts one there, and Node hands it back
// as the first character of the file - which is the first line, which is
// DATABASE_URL.
const SAMPLE_CONFIG = '\uFEFF' + [
  "$env:DATABASE_URL = 'postgres://postgres:p%40ss@localhost:5432/LGERP'",
  "$env:DEFAULT_COUNCIL = 'ARMIDALE'",
  '# ---------------------------------------------------------------',
  '# Attachment storage: where uploaded files are KEPT.',
  "# $env:ATTACHMENT_STORAGE = 'filesystem'",
  "# $env:ATTACHMENT_DIR = 'D:\\lgerp-attachments'",
  "# $env:ATTACHMENT_ENCRYPTION = 'on'",
  "$env:ATTACHMENT_STORAGE = 'filesystem'",
  "$env:ATTACHMENT_DIR = 'E:\\real attachments'",
  "$env:LGERP_KEYRING_BACKUP_LOCATION = 'O''Brien safe, Records office'",
  '$env:LGERP_TEST_ALLOW_HOSTS = "gis.council.internal"',
  "$env:EDRMS_DROP_ROOTS = 'D:\\edrms-in;E:\\edrms-2'   # both watched",
  "Write-Host 'a line somebody added themselves'",
  '',
].join('\r\n');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-svc-'));
{
  const f = path.join(tmpRoot, 'sample-config.ps1');
  fs.writeFileSync(f, SAMPLE_CONFIG);
  const s = readPsSettings(f);
  ok('The first line of the file survives the byte order mark Windows PowerShell writes',
    s.DATABASE_URL === 'postgres://postgres:p%40ss@localhost:5432/LGERP',
    JSON.stringify(s.DATABASE_URL));
  ok('A double-quoted setting is read, because Setup carries either quote style across a re-run',
    s.LGERP_TEST_ALLOW_HOSTS === 'gis.council.internal', JSON.stringify(s.LGERP_TEST_ALLOW_HOSTS));
  ok('A doubled apostrophe is one apostrophe, not the end of the value',
    s.LGERP_KEYRING_BACKUP_LOCATION === "O'Brien safe, Records office",
    JSON.stringify(s.LGERP_KEYRING_BACKUP_LOCATION));
  ok('A trailing comment is not part of the value, so a drop folder is not two folders and a sentence',
    s.EDRMS_DROP_ROOTS === 'D:\\edrms-in;E:\\edrms-2', JSON.stringify(s.EDRMS_DROP_ROOTS));
  ok('A COMMENTED-OUT example is not a setting, so the boot task cannot switch attachment encryption on by itself',
    !('ATTACHMENT_ENCRYPTION' in s), JSON.stringify(s.ATTACHMENT_ENCRYPTION));
  ok('…and the real line below a commented example of the same name is still read',
    s.ATTACHMENT_DIR === 'E:\\real attachments', JSON.stringify(s.ATTACHMENT_DIR));
  ok('A line of somebody else’s PowerShell is not mistaken for a setting',
    Object.keys(s).length === 7, Object.keys(s).join(', '));
}

// ---------------------------------------------------------------------------
// The API's environment, end to end, in a throwaway install folder.
//
// run-service.js resolves its paths from its own location, so a real copy of it
// in a real folder with real settings files beside it is the only honest way to
// ask what a scheduled task would hand the server.
// ---------------------------------------------------------------------------
{
  const fakeInstall = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-install-'));
  fs.mkdirSync(path.join(fakeInstall, 'service'));
  fs.copyFileSync(path.join(ROOT, 'service', 'run-service.js'),
    path.join(fakeInstall, 'service', 'run-service.js'));
  fs.writeFileSync(path.join(fakeInstall, 'local-config.ps1'), SAMPLE_CONFIG +
    "$env:LGERP_HSTS = 'off'\r\n");
  // Configure-Network.bat writes this one, and Setup's own file ends by
  // dot-sourcing it - so it is loaded SECOND and wins where both name a setting.
  fs.writeFileSync(path.join(fakeInstall, 'local-network.ps1'), [
    "$env:TLS_CERT = 'C:\\ProgramData\\LGERP\\council.crt'",
    "$env:TLS_KEY = 'C:\\ProgramData\\LGERP\\council.key'",
    "$env:DOWNLOAD_TICKET_SECRET = 'a-secret-that-must-not-change-on-restart'",
    '$env:CORS_ORIGINS = "https://staff.council.nsw.gov.au"',
    "$env:METRICS_TOKEN = 'metrics-token'",
    "$env:LGERP_HSTS = 'on'",
    '',
  ].join('\r\n'));
  fs.writeFileSync(path.join(fakeInstall, 'local-brand.ps1'), [
    "$env:LGERP_COUNCIL_NAME = 'Armidale Regional Council'",
    "$env:LGERP_BRAND_COLOUR = '#003b5c'",
    // The line somebody pastes in sooner or later. It must be refused.
    "$env:DATABASE_URL = 'postgres://postgres:p%40ss@localhost:5432/LGERP'",
    '',
  ].join('\r\n'));

  const svc = require(path.join(fakeInstall, 'service', 'run-service.js'));
  const logged = [];
  const apiEnv = svc.COMPONENTS.api.env((m) => logged.push(m));

  const mustCarry = ['DATABASE_URL', 'DEFAULT_COUNCIL', 'ATTACHMENT_STORAGE', 'ATTACHMENT_DIR',
    'EDRMS_DROP_ROOTS', 'TLS_CERT', 'TLS_KEY', 'DOWNLOAD_TICKET_SECRET', 'CORS_ORIGINS',
    'METRICS_TOKEN', 'LGERP_TEST_ALLOW_HOSTS'];
  const missing = mustCarry.filter((n) => !(n in apiEnv));
  ok('The boot task hands the API the WHOLE of the council’s configuration, not three settings out of it',
    missing.length === 0, missing.length ? 'missing: ' + missing.join(', ') : Object.keys(apiEnv).sort().join(', '));
  ok('…including the TLS certificate, so the task does not serve plain http after Configure-Network.bat set up https',
    apiEnv.TLS_CERT === 'C:\\ProgramData\\LGERP\\council.crt');
  ok('…and the download-ticket secret, so attachment links do not break on every restart',
    apiEnv.DOWNLOAD_TICKET_SECRET === 'a-secret-that-must-not-change-on-restart');
  ok('local-network.ps1 is loaded second and wins, which is the order PowerShell loads them in',
    apiEnv.LGERP_HSTS === 'on', String(apiEnv.LGERP_HSTS));
  ok('…and a commented-out example still never becomes a setting, on this path either',
    !('ATTACHMENT_ENCRYPTION' in apiEnv));
  ok('The log names the settings that were loaded, because a process with no window has no other way to say so',
    logged.some((l) => /settings from local-config\.ps1:/.test(l) && /ATTACHMENT_DIR/.test(l)),
    logged.join(' | '));
  ok('…and never prints a value, because DATABASE_URL is the council’s database password',
    !logged.some((l) => /p%40ss|postgres:\/\//.test(l)), logged.join(' | '));

  // The one error it must keep. A task that starts the API with no database is a
  // restart loop with nothing in the log to explain it.
  const emptyInstall = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-empty-'));
  fs.mkdirSync(path.join(emptyInstall, 'service'));
  fs.copyFileSync(path.join(ROOT, 'service', 'run-service.js'),
    path.join(emptyInstall, 'service', 'run-service.js'));
  let threw = '';
  try { require(path.join(emptyInstall, 'service', 'run-service.js')).COMPONENTS.api.env(() => {}); }
  catch (e) { threw = e.message; }
  ok('With no DATABASE_URL it still refuses to start and says to run Setup.bat',
    /DATABASE_URL/.test(threw) && /Setup\.bat/.test(threw), threw);

  // THE SCRUB, UNCHANGED. Widening what the API is given must never widen what
  // the PUBLIC file server is given, and the two live in the same table.
  const resEnv = svc.COMPONENTS.resident.env(() => {});
  ok('The resident app is still an allowlist and still never sees the database password',
    !('DATABASE_URL' in resEnv) && resEnv.LGERP_COUNCIL_NAME === 'Armidale Regional Council',
    Object.keys(resEnv).join(', '));
  ok('…and the four secrets are still stripped from its inherited environment as well',
    ['DATABASE_URL', 'METRICS_TOKEN', 'DOWNLOAD_TICKET_SECRET', 'LGERP_TLS_PFX_PASSWORD']
      .every((n) => (svc.COMPONENTS.resident.scrubEnv || []).includes(n)),
    (svc.COMPONENTS.resident.scrubEnv || []).join(', '));
  ok('…and nothing secret has crept into the resident allowlist',
    !RESIDENT_ENV_ALLOWED.some((n) => /DATABASE|SECRET|TOKEN|PASSWORD|KEY/i.test(n)),
    RESIDENT_ENV_ALLOWED.join(', '));

  fs.rmSync(fakeInstall, { recursive: true, force: true });
  fs.rmSync(emptyInstall, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// THE KEYRING FINGERPRINT, COMPUTED BY THE PRODUCT AND HANDED TO THE HARNESS.
//
// backup-windows.ps1 now names the encryption keyring on every run and records a
// fingerprint of each key in it, so that a council restoring onto new hardware
// can prove the keyring they found is the one that sealed their documents. That
// fingerprint is only worth anything if it is the SAME value the product derives
// (`lgs1.<key id>.…` on every sealed value, "Key fingerprint" on the secrets
// screen, `last_key_id` in the sweep's state row). A PowerShell reimplementation
// that quietly disagreed would print twelve reassuring characters that match
// nothing, which is worse than printing none.
//
// So the expected value is produced HERE, by the shipped SecretVault itself,
// over a fixed key, and passed to the harness in the environment. The keyring
// file written for it carries a DELIBERATELY WRONG `id` field, because both
// sides are supposed to DERIVE the id from the key material rather than believe
// what the file says: a hand-rebuilt keyring, or a copied one, would otherwise
// be "proved" correct by a value somebody typed.
// ---------------------------------------------------------------------------
let keyringTmp = null;
{
  const vaultJs = path.join(ROOT, 'apps/api/dist/identity/secret-vault.js');
  if (!fs.existsSync(vaultJs)) {
    console.log('\n  ⚠  apps/api/dist is not built, so the keyring fingerprint could not be checked');
    console.log('     against the product\'s own key id. Build the API and run this again.');
  } else {
    const { SecretVault } = require(vaultJs);
    // Fixed rather than random: a failure has to be reproducible from the
    // message, and there is nothing secret about a key that exists for 40ms.
    const material = Buffer.alloc(32);
    for (let i = 0; i < 32; i++) material[i] = (i * 7 + 3) & 0xff;
    keyringTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-keyring-'));
    const file = path.join(keyringTmp, 'secret-keyring.json');
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      keys: [{ id: 'deadbeefdead', createdAt: '2026-01-01T00:00:00.000Z', key: material.toString('base64') }],
    }, null, 2));
    const v = new SecretVault(file);
    process.env.LGERP_PSLOGIC_KEY_MATERIAL = material.toString('base64');
    process.env.LGERP_PSLOGIC_KEY_ID = v.activeKeyId() || '';
    process.env.LGERP_PSLOGIC_KEYRING_FILE = file;
    ok('The product derives a key id from the key material, not from the id written in the file',
      /^[0-9a-f]{12}$/.test(process.env.LGERP_PSLOGIC_KEY_ID) && process.env.LGERP_PSLOGIC_KEY_ID !== 'deadbeefdead',
      process.env.LGERP_PSLOGIC_KEY_ID);
  }
}

// ---------------------------------------------------------------------------
// Find PowerShell. `/opt/pwsh/pwsh` is in the list because PowerShell on Linux
// is a tarball rather than a package: it unpacks wherever it was put and never
// reaches PATH, and leaving the absolute path off the list is how a machine that
// HAS a parser goes on printing SKIPPED for a year.
// ---------------------------------------------------------------------------
const pwsh = ['pwsh', 'powershell', '/opt/pwsh/pwsh'].find((exe) => {
  const r = spawnSync(exe, ['-NoLogo', '-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8' });
  return r.status === 0;
});

if (!pwsh) {
  console.log('\n  ⚠  SKIPPED — there is no PowerShell on this machine.');
  console.log('     The logic inside the sixteen .ps1 scripts was NOT exercised by this run:');
  console.log('     not the test-dump-over-production guard, not the backup rotation, not the');
  console.log('     apostrophe in the install path, not the settings files they write and load.');
  console.log('     Install PowerShell (any Windows box, or the Linux tarball at /opt/pwsh)');
  console.log('     and run this again before a release.');
  console.log(`\n${pass} passed, ${fail} failed, the PowerShell section skipped`);
  if (fail) { console.log('Failed:\n  ' + fails.join('\n  ')); process.exit(1); }
  process.exit(0);
}
console.log(`\n  (PowerShell found at ${pwsh})`);

// ---------------------------------------------------------------------------
// THE CROSS-CHECK THAT MATTERS: WHAT POWERSHELL REALLY SETS, AGAINST WHAT THE
// SCHEDULED TASK REALLY READS.
//
// There are two readers of local-config.ps1 and they are written in different
// languages. Start.bat dot-sources it, so PowerShell itself decides what the
// settings are. The boot task parses it in JavaScript, because a scheduled task
// must not depend on the machine's execution policy. Every assertion above
// exercises ONE of those two. This one drives both over the same file and
// requires them to agree, key for key and value for value, which is the only
// form of this check that can catch the next disagreement rather than the last
// one.
//
// The file is deliberately awkward: a byte order mark, both quote styles, a
// doubled apostrophe, a trailing comment, commented-out examples of settings
// that are never set for real, and a line of somebody's own PowerShell.
// ---------------------------------------------------------------------------
section('0b. The two readers of local-config.ps1 agree about what is in it');
{
  const f = path.join(tmpRoot, 'cross-check.ps1');
  fs.writeFileSync(f, SAMPLE_CONFIG.replace("Write-Host 'a line somebody added themselves'",
    '$somebodysOwnVariable = 1'));
  // Report only what dot-sourcing CHANGED, so this machine's own environment
  // cannot make the two sides look like they agree or disagree.
  const probe = [
    '$before = @{}',
    'Get-ChildItem Env: | ForEach-Object { $before[$_.Name] = $_.Value }',
    `. '${f.replace(/'/g, "''")}'`,
    '$out = @{}',
    'Get-ChildItem Env: | ForEach-Object {',
    '  if (-not $before.ContainsKey($_.Name) -or $before[$_.Name] -ne $_.Value) { $out[$_.Name] = $_.Value } }',
    '$out | ConvertTo-Json -Compress',
  ].join('\n');
  const r2 = spawnSync(pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', probe],
    { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  const lastLine = (r2.stdout || '').split(/\r?\n/).filter((l) => l.trim()).pop() || '';
  let fromPowerShell = null;
  try { fromPowerShell = JSON.parse(lastLine); } catch { /* reported below */ }
  ok('PowerShell can be asked what dot-sourcing the file actually sets',
    fromPowerShell && typeof fromPowerShell === 'object',
    (r2.stderr || '').trim().split('\n')[0] || lastLine.slice(0, 120));
  if (fromPowerShell) {
    const fromTask = readPsSettings(f);
    const names = [...new Set([...Object.keys(fromPowerShell), ...Object.keys(fromTask)])].sort();
    const disagree = names.filter((n) => fromPowerShell[n] !== fromTask[n]);
    ok('…and the scheduled task reads exactly the same settings, with exactly the same values',
      disagree.length === 0,
      disagree.length
        ? disagree.map((n) => `${n}: PowerShell ${JSON.stringify(fromPowerShell[n])} vs task ${JSON.stringify(fromTask[n])}`).join(' | ')
        : names.join(', '));
    // Said separately, because a deep comparison that matched on both sides
    // being wrong would pass. Neither may invent the commented-out setting.
    ok('…and NEITHER of them treats the commented-out ATTACHMENT_ENCRYPTION example as a setting',
      !('ATTACHMENT_ENCRYPTION' in fromPowerShell) && !('ATTACHMENT_ENCRYPTION' in fromTask));
  }
}

// ---------------------------------------------------------------------------
// The task names, in the launcher and in the installer, from the real files.
//
// Start.bat now refuses to start a second copy of LGERP on a PC where the boot
// tasks are registered, and it finds them by name. The names are quoted strings
// in two files written in two languages, so a rename in one of them is a guard
// that silently never fires again - and the failure it stops being able to stop
// is a port fight where the website ends up on 5174 while every bookmark and the
// TLS front door still point at 5173.
//
// The launcher's list is pulled out with the PowerShell parser rather than a
// regular expression here, so a list that moved or changed shape fails this
// check instead of quietly matching nothing.
// ---------------------------------------------------------------------------
{
  const extract = [
    '$e = $null',
    `$ast = [System.Management.Automation.Language.Parser]::ParseFile('${path.join(ROOT, 'start-windows.ps1').replace(/'/g, "''")}', [ref]$null, [ref]$e)`,
    'if ($e -and $e.Count) { exit 3 }',
    '$loop = $ast.Find({ $args[0] -is [System.Management.Automation.Language.ForEachStatementAst] -and',
    '                    $args[0].Variable.Extent.Text -eq \'$taskName\' }, $true)',
    'if (-not $loop) { exit 4 }',
    '@(Invoke-Expression $loop.Condition.Extent.Text) | ForEach-Object { Write-Output $_ }',
  ].join('\n');
  const r3 = spawnSync(pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', extract],
    { encoding: 'utf8' });
  const launcherNames = (r3.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).sort();
  const installerNames = Object.values(COMPONENTS).map((c) => c.taskName).sort();
  ok('The names Start.bat looks for are exactly the tasks Install-Service.bat registers',
    launcherNames.length === 3 && JSON.stringify(launcherNames) === JSON.stringify(installerNames),
    `launcher: ${launcherNames.join(', ') || '(none found)'}  |  installer: ${installerNames.join(', ')}`);
}

// ---------------------------------------------------------------------------
// NOTHING THIS PRODUCT DOES IS EVER A PROXY'S BUSINESS.
//
// Every address in every launcher is on the operator's own machine. Windows
// PowerShell 5.1 nonetheless routes Invoke-WebRequest through the system proxy
// by default, WPAD discovery included, and on a council SOE with a proxy script
// configured that turns one health check on localhost into tens of seconds.
// Start.bat polls sixty times. The launcher sat for the better part of twenty
// minutes telling the operator the server was "taking longer than usual" while
// the server had been answering the whole time, and it was reported as the
// product being slow to start, which is exactly what it looked like.
//
// The progress bar is the same shape of problem: in 5.1, drawing it into a
// console costs more than the request that it is reporting on.
//
// So every launcher that makes an HTTP request turns both off, process-scoped,
// and this is the assertion that keeps it that way. A new launcher added
// without these two lines fails here, by name, rather than being discovered by
// a council with a stopwatch.
// ---------------------------------------------------------------------------
{
  const httpScripts = fs.readdirSync(ROOT)
    .filter((f) => f.endsWith('.ps1'))
    .filter((f) => /Invoke-WebRequest|Invoke-RestMethod/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  ok('Every Windows script that makes an HTTP request was found',
    httpScripts.length >= 4, httpScripts.join(', '));
  const noProxy = httpScripts.filter((f) => !/DefaultWebProxy/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  ok('…and every one of them takes the system proxy out of the way first, so a localhost health check '
    + 'cannot wait on a WPAD lookup that nothing will answer',
    noProxy.length === 0, noProxy.length ? `missing in: ${noProxy.join(', ')}` : '');
  const noProgress = httpScripts.filter((f) => !/\$ProgressPreference\s*=\s*'SilentlyContinue'/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  ok('…and silences the progress bar, which in Windows PowerShell 5.1 costs more than the request',
    noProgress.length === 0, noProgress.length ? `missing in: ${noProgress.join(', ')}` : '');
  // The one that actually waits on a cold server. A TCP connect that is refused
  // returns in microseconds; an HTTP request to a port with nothing behind it
  // does not, on this platform, for the reason above.
  const starter = fs.readFileSync(path.join(ROOT, 'start-windows.ps1'), 'utf8');
  ok('Start.bat checks whether anything is LISTENING before it builds an HTTP request, so a server that is '
    + 'still booting costs a TCP refusal rather than a proxy round trip',
    /function Test-PortOpen/.test(starter) && /if \(-not \(Test-PortOpen/.test(starter));
  ok('…and it reports how long it actually waited, measured on a clock rather than counted in passes — '
    + 'the old counter called its thirtieth pass "30 seconds" when each pass was taking twenty',
    /\$waitStart = Get-Date/.test(starter) && /TotalSeconds/.test(starter) && /The server answered after/.test(starter));
}

// ---------------------------------------------------------------------------
// THE WINDOW TITLE AND THE API MUST AGREE ABOUT WHAT "PRODUCTION" MEANS.
//
// The launchers write the environment into every window title so that a council
// running the test system and the real one on the same desks can tell them
// apart in the TASKBAR, before clicking. The title is decided by
// Get-EnvironmentTag, in PowerShell, from local-config.ps1; whether anything is
// allowed to reach a real person is decided by resolveEnvironment, in
// TypeScript, from the same setting. Two languages, one question.
//
// If they ever came to disagree on a single word, the failure is silent and it
// is the bad way round: a window titled PRODUCTION over a system the API is
// blocking, or - far worse - a window titled TEST over the API that really does
// send email. So every value is pushed through BOTH and the answers must match.
//
// The tag is extracted from the shipped launcher with the PowerShell parser and
// run; nothing here retypes the word list.
// ---------------------------------------------------------------------------
section('0c. The window title and the API agree about which words mean production');
{
  const envJs = path.join(ROOT, 'apps/api/dist/config/environment.js');
  if (!fs.existsSync(envJs)) {
    console.log('  ⚠  apps/api/dist is not built, so the launcher\'s window-title tag could not be');
    console.log('     checked against the API\'s own answer. Build the API and run this again.');
  } else {
    const { resolveEnvironment } = require(envJs);
    // Words that mean the real system, words a council types for a copy, and
    // the typos that are the reason the API leans non-production.
    const cases = ['', 'production', 'PRODUCTION', ' prod ', 'prd', 'live',
      'test', 'tst', 'uat', 'staging', 'stage', 'training', 'train', 'sandpit',
      'sandbox', 'dev', 'development', 'preprod', 'pre-production',
      'tset', 'prodction', 'prodcution', 'live-ish', 'copy of prod', 'test2',
      'PROD_OLD', 'rehearsal', '!!!', 'x'.repeat(80)];
    const launcher = path.join(ROOT, 'start-windows.ps1').replace(/'/g, "''");
    const script = [
      '$e = $null',
      `$ast = [System.Management.Automation.Language.Parser]::ParseFile('${launcher}', [ref]$null, [ref]$e)`,
      'if ($e -and $e.Count) { exit 3 }',
      "$fn = $ast.Find({ $args[0] -is [System.Management.Automation.Language.FunctionDefinitionAst] -and",
      "                  $args[0].Name -eq 'Get-EnvironmentTag' }, $true)",
      'if (-not $fn) { exit 4 }',
      'Invoke-Expression $fn.Extent.Text',
      '$in = [Console]::In.ReadToEnd() | ConvertFrom-Json',
      '$out = @($in | ForEach-Object { Get-EnvironmentTag $_ })',
      'ConvertTo-Json -Compress -InputObject $out',
    ].join('\n');
    const r4 = spawnSync(pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', input: JSON.stringify(cases), maxBuffer: 8 * 1024 * 1024 });
    let tags = null;
    try { tags = JSON.parse(((r4.stdout || '').split(/\r?\n/).filter((l) => l.trim()).pop() || '')); } catch { /* below */ }
    ok('The launcher\'s own Get-EnvironmentTag can be pulled out of the shipped file and run',
      Array.isArray(tags) && tags.length === cases.length,
      (r4.stderr || '').trim().split('\n')[0] || String(r4.status));
    if (Array.isArray(tags) && tags.length === cases.length) {
      const disagree = [];
      cases.forEach((v, i) => {
        const api = resolveEnvironment({ LGERP_ENVIRONMENT: v }).isProduction;
        const title = tags[i] === 'PRODUCTION';
        if (api !== title) disagree.push(`${JSON.stringify(v)}: API isProduction=${api} but the title says ${JSON.stringify(tags[i])}`);
      });
      ok('and it says PRODUCTION for exactly the values the API itself calls production, and no others',
        disagree.length === 0, disagree.join(' | '));
      // Said separately, because a pair that agreed on everything being
      // production would satisfy the check above. The typo is the case the
      // whole asymmetry exists for.
      const typo = tags[cases.indexOf('prodction')];
      ok('…and a typed environment name the build does not recognise is never titled as production',
        typo !== 'PRODUCTION' && /^NOT LIVE/.test(typo) &&
          resolveEnvironment({ LGERP_ENVIRONMENT: 'prodction' }).isProduction === false,
        typo);
    }
  }
}

// ---------------------------------------------------------------------------
// Run the harness and render what it reports. It prints one line per assertion
// in a tiny protocol; the fields are separated by |~| so that a detail message
// containing a pipe or a colon cannot split a line in the wrong place.
// ---------------------------------------------------------------------------
const r = spawnSync(pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', HARNESS], {
  encoding: 'utf8', cwd: ROOT, maxBuffer: 32 * 1024 * 1024,
});

let sawEnd = false;
for (const line of (r.stdout || '').split(/\r?\n/)) {
  if (line.startsWith('#SEC#|~|')) { section(line.slice(8)); continue; }
  if (line.startsWith('#OK#|~|')) {
    const [good, name, detail] = line.slice(7).split('|~|');
    ok(name, good === '1', detail || '');
    continue;
  }
  if (line.startsWith('#END#|~|')) { sawEnd = true; continue; }
  if (line.trim()) console.log('     ' + line);
}

// A harness that stopped half way through has to fail, not pass with fewer
// checks. This is the failure mode of every "run a script and read its output"
// test and it is the reason the harness prints an end marker.
if (!sawEnd) {
  fail++;
  fails.push('the PowerShell harness did not run to completion');
  console.log('\n  ✗  the PowerShell harness did not run to completion' +
    (r.status === null ? ' (it was killed)' : ` (exit ${r.status})`));
  const err = (r.stderr || '').trim();
  if (err) console.log('     ' + err.split('\n').slice(0, 12).join('\n     '));
}

// The throwaway keyring goes now that the harness has read it. It holds a key
// nothing was ever sealed with, but leaving a file called secret-keyring.json
// lying in the temp folder of a build machine is a bad habit to teach.
if (keyringTmp) { try { fs.rmSync(keyringTmp, { recursive: true, force: true }); } catch { /* a temp folder */ } }
try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* a temp folder */ }

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log('Failed:\n  ' + fails.join('\n  ')); process.exit(1); }
console.log('  ✅  The logic inside the Windows scripts does what it says.');
