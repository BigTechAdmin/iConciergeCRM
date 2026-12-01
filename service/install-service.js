/* =============================================================================
 * install-service.js — register LGERP to start automatically at boot, using
 * only tooling that is already part of Windows.
 *
 * Run this via Install-Service.bat AS ADMINISTRATOR.
 *
 * -----------------------------------------------------------------------------
 * WHY THIS WAS REWRITTEN
 * -----------------------------------------------------------------------------
 * This file used to create three real Windows services through the npm package
 * `node-windows`, which vendors `winsw.exe` (a generic service wrapper),
 * `sudo.exe` and `Sudowin.Common.dll` (a privilege-elevation tool) into
 * whatever ships it. A council downloaded LGERP.zip and Windows Defender
 * classified the archive as `Trojan:Win32/MalUri.A!cl`, Severe, and deleted it.
 *
 * The detection was not wrong about the shape of the thing: a low-reputation
 * zip containing a privilege-elevation binary next to a service wrapper is what
 * that heuristic is for. It was fatal anyway — no council IT department
 * whitelists a Severe detection to evaluate a product, so the delivery simply
 * did not arrive. The package now contains no Windows executables at all, and
 * package.sh fails the build if one reappears.
 *
 * -----------------------------------------------------------------------------
 * WHAT THIS CREATES, STATED PLAINLY
 * -----------------------------------------------------------------------------
 * Three SCHEDULED TASKS, not Windows services:
 *
 *     LGERP API            -> service\run-service.js api        (port 3000)
 *     LGERP Web            -> service\run-service.js web        (port 5173)
 *     LGERP Resident App   -> service\run-service.js resident   (port 8081)
 *
 * Each is triggered "at system startup", runs as SYSTEM, has no execution time
 * limit, and is supervised by run-service.js so the server comes back if it
 * stops. They appear in **Task Scheduler**, NOT in services.msc.
 *
 * WHY NOT A REAL SERVICE. `sc.exe create` can point the Service Control Manager
 * at node.exe, and node.exe is not a service binary: it never calls
 * StartServiceCtrlDispatcher, so the SCM waits for a service that never reports
 * itself started and kills it after 30 seconds with "Error 1053: The service
 * did not respond to the start request in a timely fashion". Making that work
 * needs a wrapper process — which is precisely the winsw.exe we just removed,
 * and precisely what got the download deleted. A scheduled task at startup
 * gives an administrator the properties that actually matter here (starts
 * without anyone logged in, survives a reboot, runs as SYSTEM, stoppable,
 * startable, removable) with nothing vendored.
 *
 * An administrator who genuinely needs entries in services.msc — for a
 * monitoring system that watches service state, or a documented recovery
 * policy — should install NSSM (https://nssm.cc) or a similar wrapper
 * THEMSELVES, from a source their organisation trusts, and point it at
 * `node service\run-service.js <component>`. LGERP will not ship one. See
 * SERVICE.md.
 *
 * DEPENDENCIES: none. Node standard library and schtasks.exe only.
 * ===========================================================================*/
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { COMPONENTS } = require('./run-service.js');

const ROOT = path.join(__dirname, '..');
const RUNNER = path.join(__dirname, 'run-service.js');

/* --- 0. This only means anything on Windows -------------------------------- */
if (process.platform !== 'win32') {
  console.error('\nThis registers Windows scheduled tasks and only works on Windows.');
  console.error('On Linux or macOS, run the servers directly (see start-resident-app.sh) or');
  console.error('use systemd/launchd.\n');
  process.exit(1);
}

/* --- 1. Elevation ----------------------------------------------------------
 * Install-Service.bat checks this first and gives the friendlier message, but a
 * person can also run `node service\install-service.js` from a command prompt.
 * Without the check, schtasks fails with "Access is denied." and an exit code,
 * which reads as a broken product rather than a missing right-click. */
const elevated = spawnSync('net', ['session'], { stdio: 'ignore', windowsHide: true });
if (elevated.status !== 0) {
  console.error('\n  This needs to run as Administrator.');
  console.error('  Close this window, then RIGHT-CLICK Install-Service.bat and choose');
  console.error('  "Run as administrator".\n');
  process.exit(1);
}

/* --- 2. The things a boot-time task cannot ask a human for ----------------- */
const cfg = path.join(ROOT, 'local-config.ps1');
if (!fs.existsSync(cfg)) {
  console.error('\nlocal-config.ps1 was not found. Please run Setup.bat first, then Install-Service.bat.\n');
  process.exit(1);
}
if (!fs.existsSync(RUNNER)) {
  console.error('\nservice\\run-service.js is missing — extract a complete LGERP.zip and try again.\n');
  process.exit(1);
}

/* The staff halves are required; a package without them cannot serve anybody.
 * The resident app is checked but NOT fatal — a package whose apps\mobile\dist
 * has been pruned should still be able to get the staff system back on a
 * council server, and refusing the whole install would turn a missing resident
 * build into an outage of everything. It is said out loud instead. */
for (const c of ['api', 'web']) {
  if (!fs.existsSync(COMPONENTS[c].script)) {
    console.error('\nMissing ' + COMPONENTS[c].script + ' — use the latest build zip and run Setup.bat.\n');
    process.exit(1);
  }
}
const residentReady = fs.existsSync(COMPONENTS.resident.script)
  && fs.existsSync(path.join(ROOT, 'apps', 'mobile', 'dist', 'index.html'));

/* --- 3. The task definition ------------------------------------------------
 * `schtasks /create` on the command line cannot express two settings this needs,
 * so the task is defined as XML and registered with /xml:
 *
 *   ExecutionTimeLimit. A task created from the command line gets Windows'
 *   default of 72 hours and is then KILLED. A council server that had been up
 *   three days would have lost its API with no message anywhere. PT0S means no
 *   limit.
 *
 *   RestartOnFailure. A backstop under run-service.js's own supervision, for
 *   the case where the supervisor itself cannot start.
 *
 * StartWhenAvailable is on so a task that missed its boot trigger (the machine
 * was hibernated, or Task Scheduler was still catching up) runs anyway rather
 * than waiting for the next reboot. The battery settings are off because this
 * runs on a council server, and "the laptop was unplugged" must not be a reason
 * the resident app is unreachable.
 *
 * The 30-second boot delay is for PostgreSQL. Task Scheduler has no equivalent
 * of a service dependency, so there is no way to say "start after the database".
 * The delay covers the ordinary case and run-service.js's restart loop covers
 * the rest — a database that takes two minutes costs a few log lines, not an
 * outage.
 * ------------------------------------------------------------------------- */
const xmlEscape = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;');

function taskXml(spec, component, port) {
  // process.execPath is the node.exe the administrator just used to run this,
  // so the task runs the same Node the operator tested with — rather than
  // whatever a SYSTEM PATH lookup at boot might resolve `node` to, which on a
  // machine with several Node installs is a coin toss.
  const nodeExe = process.execPath;
  // The port goes on the command line, NOT into an environment variable, because
  // a scheduled task has no per-task environment. An administrator who ran
  // `set LGERP_WEB_PORT=8080 && node service\install-service.js` would otherwise
  // be told 8080 and get 5173 at every boot, since the SYSTEM environment the
  // task starts in has never heard of that variable.
  const args = `"${RUNNER}" ${component} ${port}`;
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Author>LGERP</Author>
    <Description>${xmlEscape(spec.description)} Installed from ${xmlEscape(ROOT)} by Install-Service.bat. Remove with Uninstall-Service.bat.</Description>
  </RegistrationInfo>
  <Triggers>
    <BootTrigger>
      <Enabled>true</Enabled>
      <Delay>PT30S</Delay>
    </BootTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>S-1-5-18</UserId>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>3</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xmlEscape(nodeExe)}</Command>
      <Arguments>${xmlEscape(args)}</Arguments>
      <WorkingDirectory>${xmlEscape(spec.cwd)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

/* schtasks /xml wants a Unicode file, and the declaration above says UTF-16.
 * Writing it as UTF-8 produces "ERROR: The task XML is malformed", which is a
 * confusing thing to hit at 4pm on a go-live day. BOM included. */
function writeXml(file, xml) {
  fs.writeFileSync(file, Buffer.from('﻿' + xml, 'utf16le'));
}

function schtasks(args) {
  const r = spawnSync('schtasks.exe', args, { encoding: 'utf8', windowsHide: true });
  return {
    ok: r.status === 0,
    out: ((r.stdout || '') + (r.stderr || '')).trim(),
    status: r.status,
  };
}

/* --- 4. Register ---------------------------------------------------------- */
console.log('\nRegistering LGERP to start at boot...\n');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-task-'));
const wanted = ['api', 'web'].concat(residentReady ? ['resident'] : []);
let failures = 0;

try {
  for (const component of wanted) {
    const spec = COMPONENTS[component];
    const port = process.env[spec.portEnvVar] || spec.defaultPort;
    if (!/^\d{1,5}$/.test(port)) {
      failures++;
      console.error(`  FAILED: ${spec.portEnvVar}="${port}" is not a port number.`);
      continue;
    }
    const xmlFile = path.join(tmpDir, component + '.xml');
    writeXml(xmlFile, taskXml(spec, component, port));

    // /f replaces an existing task of the same name, which is what makes this
    // re-runnable after an upgrade: the old task points at the previous folder
    // and must be overwritten, not added beside.
    const created = schtasks(['/create', '/tn', spec.taskName, '/xml', xmlFile, '/f']);
    if (!created.ok) {
      failures++;
      console.error(`  FAILED to register "${spec.taskName}": ${created.out || 'schtasks exit code ' + created.status}`);
      continue;
    }
    console.log(`  registered: ${spec.taskName}  (scheduled task, runs at system startup as SYSTEM)`);

    // Start it now, so the administrator does not have to reboot to find out
    // whether this worked.
    const started = schtasks(['/run', '/tn', spec.taskName]);
    if (started.ok) {
      console.log(`  started:    ${spec.taskName}  ->  http://localhost:${port}`);
    } else {
      console.log(`  registered but did not start: ${spec.taskName} — ${started.out || 'schtasks exit code ' + started.status}`);
      console.log(`              It will start at the next reboot. Check logs\\lgerp-${component}.log for why.`);
    }
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

if (!residentReady) {
  console.log('\n  NOT registered: LGERP Resident App — apps\\mobile\\dist is missing from this');
  console.log('  package. The staff tasks above are registered and running. To get the');
  console.log('  resident app starting at boot too, extract a complete LGERP.zip and run');
  console.log('  Install-Service.bat again.');
}

/* --- 5. Say what this is, and what it is not ------------------------------ */
console.log('');
console.log('  These are SCHEDULED TASKS, not Windows services.');
console.log('  * Find them in Task Scheduler (press Start, type "Task Scheduler"),');
console.log('    in the Task Scheduler Library — NOT in services.msc.');
console.log('  * Stop one:    schtasks /end    /tn "LGERP API"');
console.log('    Start one:   schtasks /run    /tn "LGERP API"');
console.log('    Check them:  schtasks /query  /tn "LGERP API"');
console.log('  * Remove them: Uninstall-Service.bat, as administrator.');
console.log('  * Output goes to logs\\lgerp-api.log, logs\\lgerp-web.log and');
console.log('    logs\\lgerp-resident.log — a task has no console window.');
console.log('');
console.log('  Why a task and not a service: node.exe is not a Windows service binary,');
console.log('  so making one needs a third-party wrapper. LGERP ships no executables at');
console.log('  all, on purpose — antivirus deleted a customer\'s download over the ones it');
console.log('  used to ship. If you need real service entries for monitoring, install NSSM');
console.log('  yourself and point it at:  node "' + RUNNER + '" api');
console.log('');

if (failures) {
  console.error(`  ${failures} task(s) could not be registered. Nothing else was changed.`);
  process.exit(1);
}

const webPort = process.env.LGERP_WEB_PORT || COMPONENTS.web.defaultPort;
const residentPort = process.env.LGERP_RESIDENT_PORT || COMPONENTS.resident.defaultPort;
console.log('  Staff open      http://localhost:' + webPort);
if (residentReady) console.log('  Residents open  http://localhost:' + residentPort);
console.log('  LGERP now starts automatically every time this PC boots.\n');
