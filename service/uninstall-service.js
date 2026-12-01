/* =============================================================================
 * uninstall-service.js — remove the scheduled tasks Install-Service.bat created.
 * Run via Uninstall-Service.bat as Administrator.
 *
 * All three go — API, staff website and resident app. A task
 * install-service.js can create must be removable by this file, or an upgrade
 * leaves a boot-time task pointing at a folder that is no longer there, and the
 * council's server tries to start the OLD build every morning.
 *
 * This also removes the three Windows SERVICES that builds up to and including
 * ai-nlu-2026-08-27e registered through node-windows. A council upgrading from
 * one of those has real services on the machine; if this only knew about tasks,
 * those services would survive the upgrade, keep pointing at the old folder,
 * and fight the new tasks for ports 3000, 5173 and 8081. Removing them is done
 * with `sc.exe`, which is part of Windows — nothing is vendored to do it.
 *
 * DEPENDENCIES: none. Node standard library, schtasks.exe and sc.exe only.
 * ===========================================================================*/
'use strict';

const { spawnSync } = require('node:child_process');
const { COMPONENTS } = require('./run-service.js');

if (process.platform !== 'win32') {
  console.error('\nThis removes Windows scheduled tasks and only works on Windows.\n');
  process.exit(1);
}

const elevated = spawnSync('net', ['session'], { stdio: 'ignore', windowsHide: true });
if (elevated.status !== 0) {
  console.error('\n  This needs to run as Administrator.');
  console.error('  Close this window, then RIGHT-CLICK Uninstall-Service.bat and choose');
  console.error('  "Run as administrator".\n');
  process.exit(1);
}

const run = (exe, args) => {
  const r = spawnSync(exe, args, { encoding: 'utf8', windowsHide: true });
  return { ok: r.status === 0, out: ((r.stdout || '') + (r.stderr || '')).trim(), status: r.status };
};

console.log('\nRemoving the LGERP background tasks...\n');

let failures = 0;

for (const component of Object.keys(COMPONENTS)) {
  const name = COMPONENTS[component].taskName;

  // Is it there at all? Asking first is what lets this tell the difference
  // between "removed" and "was never installed" — and on a PC whose tasks were
  // registered from an older build, "was never installed" is a normal, correct
  // outcome rather than a fault. Saying "removed" either way would hide a real
  // failure behind a reassuring message.
  const present = run('schtasks.exe', ['/query', '/tn', name]).ok;
  if (!present) {
    console.log(`  ${name} was not registered as a scheduled task.`);
    continue;
  }

  // Stop it before deleting it. /end terminates the task's process tree, so the
  // server lets go of its port; deleting a running task leaves the process
  // alive and the next Install-Service.bat finds port 3000 already taken.
  run('schtasks.exe', ['/end', '/tn', name]);

  const deleted = run('schtasks.exe', ['/delete', '/tn', name, '/f']);
  if (deleted.ok) {
    console.log(`  removed: ${name}`);
  } else {
    failures++;
    console.error(`  FAILED to remove ${name}: ${deleted.out || 'schtasks exit code ' + deleted.status}`);
  }
}

/* --- The old node-windows services, if this machine has any ----------------
 *
 * sc.exe works on a service's KEY NAME, not the name shown in services.msc, and
 * the two are different here. node-windows derives the key from the display
 * name by stripping every non-word character and lowercasing what is left, so
 * "LGERP API" was registered as `lgerpapi`. Asking sc.exe for "LGERP API" would
 * return "service does not exist", this script would report nothing to remove,
 * and the old service would survive the upgrade still pointing at the old
 * folder — the exact outcome this whole block exists to prevent.
 *
 * Both are tried: the derived key first, then the display name, in case a
 * machine was set up by hand or by a version that named it differently.
 * ------------------------------------------------------------------------- */
console.log('');
let foundOldService = false;
for (const component of Object.keys(COMPONENTS)) {
  const display = COMPONENTS[component].taskName;
  const candidates = [display.replace(/[^\w]/g, '').toLowerCase(), display];

  // `sc query` on a name that does not exist returns 1060 and a message; that is
  // the ordinary case on any machine installed after this change, so it is not
  // reported as anything.
  const key = candidates.find((c) => run('sc.exe', ['query', c]).ok);
  if (!key) continue;

  foundOldService = true;
  console.log(`  Found the old Windows service "${display}" (${key}) from a previous build — removing it.`);
  run('sc.exe', ['stop', key]);
  const del = run('sc.exe', ['delete', key]);
  if (del.ok) {
    console.log(`  removed old service: ${display}`);
  } else {
    failures++;
    console.error(`  FAILED to remove the old service ${display} (${key}): ${del.out || 'sc exit code ' + del.status}`);
  }
}
if (foundOldService) {
  console.log('');
  console.log('  Those services were installed by an older LGERP that shipped a third-party');
  console.log('  service wrapper. This build ships no executables at all, and starts at boot');
  console.log('  with a scheduled task instead — see SERVICE.md.');
}

console.log('');
if (failures) {
  console.error(`  ${failures} item(s) could not be removed. Check that this window is elevated,`);
  console.error('  then run Uninstall-Service.bat again as administrator.\n');
  process.exit(1);
}
console.log('  Done. You can go back to using Start.bat and Start-Resident-App.bat, or run');
console.log('  Install-Service.bat again to re-enable starting at boot.\n');
