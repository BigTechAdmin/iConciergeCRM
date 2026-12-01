/* =============================================================================
 * LGERP — port guard.
 *
 * A deliberate copy of apps/mobile/port-guard.cjs. Both servers are shipped as
 * standalone, dependency-free files that must run straight out of the delivered
 * zip, so each keeps its own copy rather than reaching across app folders.
 *
 * The problem it solves was reported against the resident app — "the start
 * mobile, if it gets closed, I get presented with this error when I run it
 * again" — but the website has the identical trap on port 5173.
 *
 * What actually happens is that closing the console window does not reliably
 * stop what it started. On Windows the launcher opens a SEPARATE PowerShell
 * window (Start-Process), and Expo/Metro spawns its own children — so closing
 * the window you were looking at can leave a Node process still listening on
 * 8081. The next run then finds the port taken and either dies with EADDRINUSE
 * (serve.cjs) or, worse, stops on an interactive prompt — "Use port 8082
 * instead? (Y/n)" — inside a window that was double-clicked and is not being
 * watched. It looks like a broken app when it is just yesterday's process.
 *
 * There is a second way to hit it: Start-Mobile.bat (Expo) and
 * Start-Resident-App.bat (the pre-built server) both use 8081, so running one
 * while the other is open collides in exactly the same way.
 *
 * The rule this file implements: **reclaim our own port, never touch anyone
 * else's, and never block on a question.**
 *
 *   1. Find what is listening on the port.
 *   2. If it is one of OUR processes — a Node process whose command line points
 *      into this LGERP folder — stop it and carry on. That is the "I closed the
 *      window and started it again" case, and it should just work.
 *   3. If it is something else (someone's own dev server, an unrelated app),
 *      leave it strictly alone, say what has it, and move to the next free port.
 *
 * Dependency-free and standalone, like the servers it protects: the delivered
 * package installs no modules for these, and a launcher that needs an npm
 * install to tell you a port is busy would be its own kind of broken.
 * ===========================================================================*/
const { execFileSync } = require('child_process');
const net = require('net');
const path = require('path');

const IS_WIN = process.platform === 'win32';

/** Run a command and return stdout, or '' if it fails for any reason. */
function run(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000 }) || '';
  } catch {
    return '';
  }
}

/** PIDs listening on a TCP port. */
function listenersOn(port) {
  const pids = new Set();
  if (IS_WIN) {
    // netstat is present on every Windows install; PowerShell's Get-NetTCPConnection
    // is not available in every edition/host, so this is the portable choice.
    for (const line of run('netstat', ['-ano', '-p', 'tcp']).split(/\r?\n/)) {
      if (!/LISTENING/i.test(line)) continue;
      const m = line.trim().split(/\s+/);
      const local = m[1] || '';
      // Match ":8081" at the end, so 18081 and 8081 are not confused.
      if (!local.endsWith(':' + port)) continue;
      const pid = Number(m[m.length - 1]);
      if (Number.isFinite(pid) && pid > 0) pids.add(pid);
    }
  } else {
    for (const v of run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']).split(/\s+/)) {
      const pid = Number(v);
      if (Number.isFinite(pid) && pid > 0) pids.add(pid);
    }
  }
  pids.delete(process.pid);
  return [...pids];
}

/** The full command line of a process, for deciding whether it is ours. */
function commandLineOf(pid) {
  if (IS_WIN) {
    const out = run('powershell', ['-NoProfile', '-Command',
      `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`]);
    return out.trim();
  }
  return run('ps', ['-o', 'command=', '-p', String(pid)]).trim();
}

/**
 * Is this process one of ours?
 *
 * Deliberately conservative. We only ever stop a process we can positively
 * identify as belonging to THIS installation — its command line has to mention
 * this folder, or one of our own launcher scripts. A developer's unrelated
 * server on 8081 is left running and reported, never killed. Getting this wrong
 * in the other direction would mean a launcher that silently terminates
 * someone's work, which is far worse than a port message.
 */
function isOurs(cmdline, appDir) {
  if (!cmdline) return false;
  const c = cmdline.toLowerCase();
  const dir = appDir.toLowerCase().replace(/\\/g, '/');
  const normalised = c.replace(/\\/g, '/');
  if (normalised.includes(dir)) return true;
  // A child spawned with a relative path still names the script it is running.
  return /serve\.cjs/.test(normalised) || /scripts\/start\.js/.test(normalised);
}

function stop(pid) {
  if (IS_WIN) {
    // /T so Expo's own children go with it, /F because Metro ignores a polite ask.
    run('taskkill', ['/PID', String(pid), '/T', '/F']);
    return;
  }
  try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
}

/** True once nothing is listening on the port. */
function free(port, timeoutMs = 4000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (listenersOn(port).length === 0) return true;
    // Deliberately synchronous: this runs before the server starts, and a
    // launcher that returns before the port is actually free just fails later.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
  }
  return listenersOn(port).length === 0;
}

/** The next port at or after `from` that nothing is listening on. */
function nextFreePort(from, tries = 20) {
  for (let p = from; p < from + tries; p++) {
    if (listenersOn(p).length === 0) return p;
  }
  return from;
}

/**
 * Make `port` usable, and return the port to actually use.
 *
 * Returns the requested port when it was free or we reclaimed it, or the next
 * free one when somebody else's process has it. Never throws, never prompts.
 *
 * @param {number} port      the port we want
 * @param {string} appDir    the folder that identifies "our" processes
 * @param {string} label     what to call the thing in messages
 */
function claimPort(port, appDir, label) {
  const holders = listenersOn(port);
  if (holders.length === 0) return port;

  const ours = [];
  const theirs = [];
  for (const pid of holders) {
    (isOurs(commandLineOf(pid), appDir) ? ours : theirs).push(pid);
  }

  if (theirs.length === 0 && ours.length > 0) {
    console.log(`\n  Port ${port} was still held by a previous ${label} (process ${ours.join(', ')}).`);
    console.log('  Closing the window does not always stop it, so stopping it now and reusing the port.');
    for (const pid of ours) stop(pid);
    if (free(port)) {
      console.log(`  Port ${port} is free again.\n`);
      return port;
    }
    const alt = nextFreePort(port + 1);
    console.log(`  It did not let go, so using port ${alt} instead.\n`);
    return alt;
  }

  // Something that is not ours. Leave it completely alone.
  const alt = nextFreePort(port + 1);
  console.log(`\n  Port ${port} is in use by another program (process ${theirs.join(', ')}) — leaving it alone.`);
  console.log(`  Starting the ${label} on port ${alt} instead.\n`);
  return alt;
}

module.exports = { claimPort, listenersOn, nextFreePort };
