/* =============================================================================
 * run-service.js — the process a scheduled LGERP background task actually runs.
 *
 * WHY THIS FILE EXISTS AT ALL
 * ---------------------------
 * LGERP used to install itself as three real Windows services using the npm
 * package `node-windows`. That package vendors three Windows binaries into the
 * archive:
 *
 *     node-windows/bin/winsw/winsw.exe             (a generic service wrapper)
 *     node-windows/bin/sudowin/sudo.exe            (a privilege-elevation tool)
 *     node-windows/bin/sudowin/Sudowin.Common.dll
 *
 * All three are legitimate, and it did not matter. A council downloaded
 * LGERP.zip and Windows Defender classified the archive as
 * `Trojan:Win32/MalUri.A!cl`, severity Severe, and DELETED it. That is the
 * correct behaviour for a heuristic looking at a low-reputation zip that
 * contains a privilege-elevation binary next to a service wrapper — which is
 * exactly the shape of a persistence toolkit — and no council IT department is
 * ever going to whitelist a Severe detection so that they can evaluate a
 * product they have not bought yet. A delivery that antivirus eats is not a
 * delivery.
 *
 * So the package now contains NO executable code for Windows at all: no .exe,
 * no .dll, no .node, no .msi. `package.sh` fails the build if one appears. The
 * background-task install is rebuilt on tooling that is already part of
 * Windows — `schtasks.exe` — and this file is the piece that replaces the
 * wrapper those binaries used to provide.
 *
 * WHAT THIS IS, HONESTLY
 * ----------------------
 * This is a supervisor, not a service host. A scheduled task starts it at boot
 * as SYSTEM; it reads the saved settings, starts one LGERP server as a child
 * process, writes that server's output to a log file (a task has no console
 * window to print into), and restarts the child if it stops. See SERVICE.md for
 * the full list of differences between this and a true Windows service — the
 * short version is that these appear in Task Scheduler, not in services.msc.
 *
 * DEPENDENCIES: none, deliberately and permanently. Only the Node standard
 * library. Adding a package here is how the deleted-by-antivirus problem comes
 * back, because a package is free to vendor whatever binary it likes.
 *
 * Usage:  node run-service.js api|web|resident [port]
 * ===========================================================================*/
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

/* ---------------------------------------------------------------------------
 * Reading the saved settings.
 *
 * `local-config.ps1`, `local-network.ps1` and `local-brand.ps1` are all
 * `$env:NAME = 'VALUE'` files, the format Setup.bat writes and the format the
 * .bat launchers dot-source. Parsing them here rather than shelling out to
 * PowerShell keeps this file runnable (and testable) anywhere, and means a
 * background task does not depend on the machine's PowerShell execution policy.
 *
 * FOUR THINGS THIS READER HAS TO GET RIGHT, each of which it once did not.
 *
 * 1. A COMMENTED-OUT LINE IS NOT A SETTING. Setup writes its examples commented
 *    out on purpose, and they are not harmless examples either: they include
 *    `# $env:ATTACHMENT_DIR = 'D:\lgerp-attachments'` and
 *    `# $env:ATTACHMENT_ENCRYPTION = 'on'`. A reader that scanned the whole file
 *    for an assignment read all of them, so the boot task would have pointed the
 *    attachment store at a folder nobody created and switched encryption on
 *    behind the council's back. This reader is line based and skips comments,
 *    which is exactly what dot-sourcing the file does.
 *
 * 2. BOTH QUOTE STYLES. setup-windows.ps1 deliberately accepts a hand-written
 *    line in either style when it carries it across a re-run, and PowerShell
 *    honours both when the file is dot-sourced. A reader that took only single
 *    quotes meant a double-quoted setting worked perfectly under Start.bat and
 *    was silently ignored under the boot task, which is the worst shape a
 *    settings bug can have: it only appears on the council's server, months
 *    later, after a reboot nobody connects to it.
 *
 * 3. A DOUBLED APOSTROPHE IS ONE APOSTROPHE. `'O''Brien safe'` is how a
 *    single-quoted PowerShell string carries an apostrophe, and a password or a
 *    folder name is entitled to have one. Stopping at the first `''` truncated
 *    the value instead, which for DATABASE_URL is a password that is wrong in a
 *    way nothing can diagnose.
 *
 * 4. THE BYTE ORDER MARK. Setup writes these files as UTF-8 so that an accented
 *    folder name survives, and PowerShell 5.1 writes UTF-8 WITH a BOM. Node
 *    hands that BOM back as the first character of the file, so without the
 *    strip below the FIRST line of local-config.ps1 does not match, and the
 *    first line is DATABASE_URL.
 *
 * Deliberately the same shape as the `$assign` pattern in setup-windows.ps1: one
 * whole-line assignment, either quote style, an optional trailing comment, and
 * nothing else. Anything more elaborate is somebody's own PowerShell, and the
 * rule this file shares with Setup is that it does not move code it has not
 * understood.
 * ------------------------------------------------------------------------- */
const PS_ASSIGN = /^\$env:([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:'((?:[^']|'')*)'|"([^"]*)")\s*(?:#.*)?$/;

function readPsSettings(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  // replace(/^\uFEFF/, '') is the BOM; see 4 above.
  const txt = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = PS_ASSIGN.exec(line);
    if (!m) continue;
    // A single-quoted PowerShell string writes one apostrophe as two; a
    // double-quoted one is taken as typed, which is what Setup's carry does too.
    out[m[1]] = m[2] !== undefined ? m[2].replace(/''/g, "'") : m[3];
  }
  return out;
}

/* ---------------------------------------------------------------------------
 * THE RESIDENT APP'S ENVIRONMENT — and the one thing it must never be given.
 *
 * This allowlist is carried over from the old node-windows installer unchanged,
 * because the reasoning behind it has nothing to do with how the process is
 * started and everything to do with what the process is.
 *
 * `local-config.ps1` holds DATABASE_URL. start-resident-app-windows.ps1 goes
 * out of its way NOT to dot-source it, because a static file server that
 * answers the public internet has no business holding the council's database
 * password, and a background task must not undo that decision by the back door.
 * The resident component therefore reads a DIFFERENT file — `local-brand.ps1`,
 * the convention that launcher already established — and nothing derived from
 * local-config.ps1 is ever passed into the resident process.
 *
 * It is an ALLOWLIST, not a pass-through, and that is the load-bearing part.
 * local-brand.ps1 is a file people edit in Notepad; sooner or later somebody
 * will paste a DATABASE_URL line into it, or copy local-config.ps1 over the top
 * of it as a shortcut. A pass-through would quietly hand the database password
 * to the resident server and nothing would look wrong. With an allowlist, the
 * worst case is that the extra line is ignored and named in the log.
 *
 * Every name below is non-secret by construction — a colour, a council's own
 * published name, a logo file name, the address of the API residents' browsers
 * already connect to, and the council code that appears in the headers of every
 * public request. None of them can be used to reach the database.
 * ------------------------------------------------------------------------- */
const RESIDENT_ENV_ALLOWED = [
  'LGERP_BRAND_COLOUR',       // the one colour the council chose
  'LGERP_BRAND_COLOR',        //   …accepted in the US spelling too
  'LGERP_COUNCIL_NAME',       // sign-in, home screen, PWA install prompt
  'LGERP_COUNCIL_SHORT_NAME', // the home-screen label
  'LGERP_BRAND_LOGO',         // a file name in apps\mobile\pwa\, never a path
  'LGERP_COUNCIL',            // the council code sent as X-Council-Code
  'LGERP_API_URL',            // where the API is, if it is not this machine
  'LGERP_API_PORT',           //   …or just its port
];

/* ---------------------------------------------------------------------------
 * The three components, in one table.
 *
 * install-service.js reads this same table (via COMPONENTS below) so that the
 * task it registers and the process this file starts can never drift apart —
 * the failure that would produce is a task that runs at boot and immediately
 * dies with "unknown component", which nobody would see until the next reboot.
 * ------------------------------------------------------------------------- */
const COMPONENTS = {
  api: {
    label: 'LGERP API',
    taskName: 'LGERP API',
    description: 'LGERP staff API server (started at boot by Task Scheduler).',
    cwd: path.join(ROOT, 'apps', 'api'),
    script: path.join(ROOT, 'apps', 'api', 'dist', 'main.js'),
    defaultPort: '3000',
    portEnvVar: 'LGERP_API_PORT',
    /* The API is the only component that needs the database, so it is the only
     * one given local-config.ps1, and it is given ALL of it.
     *
     * WHY THIS IS A PASS-THROUGH AND NOT A LIST OF NAMES.
     *
     * It used to hand over three settings: DATABASE_URL, DEFAULT_COUNCIL and
     * TENANT_REGISTRY. Everything else in the file was dropped on the floor, in
     * silence, and only when LGERP was installed to start at boot. Under
     * Start.bat the API window dot-sources the whole of local-config.ps1 (which
     * ends by dot-sourcing local-network.ps1), so every setting was there; under
     * the scheduled task only those three survived. The API reads the rest
     * straight off the process environment, because there is no .env loader in
     * it and never has been, so a setting that is not in this object does not
     * exist as far as the server is concerned.
     *
     * What that silently cost a council that had configured any of it:
     *
     *   ATTACHMENT_STORAGE / ATTACHMENT_DIR   attachments quietly revert to the
     *       database, and every file already written to D: becomes unreachable.
     *   ATTACHMENT_ENCRYPTION                 new uploads are written IN THE
     *       CLEAR while the council believes they are encrypted. This is the
     *       worst one in the list: nothing looks wrong, and the belief is what
     *       the risk assessment was signed off against.
     *   EDRMS_DROP_ROOTS                      the drop folder stops being
     *       written, so the records system is simply not fed.
     *   TLS_CERT / TLS_KEY / LGERP_TLS_*      the API serves plain HTTP after
     *       Configure-Network.bat set up HTTPS.
     *   DOWNLOAD_TICKET_SECRET                regenerated on every restart, so
     *       every download link issued before the reboot stops working.
     *   CORS_ORIGINS, METRICS_TOKEN, LGERP_HSTS   the hardening a council was
     *       told to apply is not applied.
     *
     * So the rule is the same one the launcher follows: the API gets the
     * council's whole configuration, and the two ways of starting it cannot
     * disagree about what it was given. An allowlist here would have to be kept
     * in step with every setting the product will ever read, and the failure
     * mode of forgetting one is silence.
     *
     * Note that this is the OPPOSITE of the resident component below, and
     * deliberately so. That one is a public file server and gets an allowlist.
     * This one IS the server: it already holds the database password, so there
     * is nothing in the council's own configuration file it should be kept from.
     *
     * local-network.ps1 is read second because that is the order PowerShell
     * loads them in: local-config.ps1 ends with a line that dot-sources it, so
     * the network file wins where both name the same setting. */
    env(log) {
      const cfg = readPsSettings(path.join(ROOT, 'local-config.ps1'));
      const net = readPsSettings(path.join(ROOT, 'local-network.ps1'));
      const all = Object.assign({}, cfg, net);
      if (!all.DATABASE_URL) {
        throw new Error('DATABASE_URL is missing from local-config.ps1. Run Setup.bat.');
      }
      // The two Setup always writes. Defaulted here rather than assumed
      // elsewhere, exactly as before, so a hand-trimmed file still starts.
      if (!all.DEFAULT_COUNCIL) all.DEFAULT_COUNCIL = 'DEMO';
      if (!all.TENANT_REGISTRY) all.TENANT_REGISTRY = '';
      /* Names only, never values: DATABASE_URL holds the council's database
       * password and this log file is read over a shoulder on a support call.
       * The names are worth having, because "was my setting actually loaded?"
       * is otherwise unanswerable for a process with no console window. */
      if (log) {
        log('settings from local-config.ps1: ' + (Object.keys(cfg).sort().join(', ') || 'none'));
        if (Object.keys(net).length) {
          log('settings from local-network.ps1: ' + Object.keys(net).sort().join(', '));
        }
      }
      return all;
    },
  },
  web: {
    label: 'LGERP Web',
    taskName: 'LGERP Web',
    description: 'LGERP staff website server (started at boot by Task Scheduler).',
    cwd: path.join(ROOT, 'apps', 'web'),
    script: path.join(ROOT, 'apps', 'web', 'serve.cjs'),
    defaultPort: '5173',
    portEnvVar: 'LGERP_WEB_PORT',
    // Serves pre-built files. It needs a port and nothing else.
    env() { return {}; },
  },
  resident: {
    label: 'LGERP Resident App',
    taskName: 'LGERP Resident App',
    description: 'LGERP resident app server (started at boot by Task Scheduler).',
    cwd: path.join(ROOT, 'apps', 'mobile'),
    script: path.join(ROOT, 'apps', 'mobile', 'serve.cjs'),
    defaultPort: '8081',
    portEnvVar: 'LGERP_RESIDENT_PORT',
    /* The allowlist above governs what local-brand.ps1 can add. This governs
     * what the supervisor's OWN environment can pass through, which is the
     * other half of the same promise and easy to forget: a child inherits its
     * parent's environment, so an administrator who ran
     * `set DATABASE_URL=… && node service\run-service.js resident` from a
     * console to test something would hand the database password to a public
     * file server without doing anything that looked wrong. These are stripped
     * from the resident process unconditionally. None of them is a setting
     * serve.cjs reads, so removing them costs nothing. */
    scrubEnv: [
      'DATABASE_URL',              // the council's database password
      'METRICS_TOKEN',             // reads /metrics on the API
      'DOWNLOAD_TICKET_SECRET',    // signs attachment download tickets
      'LGERP_TLS_PFX_PASSWORD',    // the certificate password
    ],
    env(log) {
      const brandFile = path.join(ROOT, 'local-brand.ps1');
      const brand = readPsSettings(brandFile);
      const allowed = {};
      const dropped = [];
      for (const [name, value] of Object.entries(brand)) {
        if (RESIDENT_ENV_ALLOWED.includes(name)) allowed[name] = value;
        else dropped.push(name);
      }
      // Say what the resident app was given and what it was refused. An
      // operator who has just edited local-brand.ps1 and restarted the task
      // should be able to see from the log whether the file was read at all —
      // the same thing the RESIDENT APP console window prints, in the one place
      // a background task has instead of a window.
      if (Object.keys(allowed).length) {
        log('brand settings from local-brand.ps1: ' + Object.keys(allowed).join(', '));
      } else if (fs.existsSync(brandFile)) {
        log('local-brand.ps1 is present but sets none of the brand values.');
      }
      if (dropped.length) {
        log('ignored in local-brand.ps1 (not passed to a public file server): ' + dropped.join(', '));
        if (dropped.includes('DATABASE_URL')) {
          log('** DATABASE_URL is in local-brand.ps1. It was NOT given to the resident app,');
          log('   but please remove it from that file: brand settings are read by a server');
          log('   that answers the public, and the database password is not one. **');
        }
      }
      return allowed;
    },
  },
};

module.exports = { COMPONENTS, RESIDENT_ENV_ALLOWED, readPsSettings };

/* ---------------------------------------------------------------------------
 * Logging.
 *
 * A scheduled task has no console. Without this, everything the server prints —
 * including the reason it will not start — goes nowhere, and the operator's
 * only evidence is a task that keeps restarting. node-windows solved this with
 * a `daemon` folder beside each script; this writes one plain text file per
 * component under `logs\`, which is already the folder the rest of the product
 * uses and is already excluded from the delivered package.
 *
 * Rotation is one generation at a fixed size. A council server left alone for a
 * year must not fill its C: drive with an LGERP log, and a log that has been
 * rotated away is a smaller problem than a disk that is full.
 * ------------------------------------------------------------------------- */
const LOG_MAX_BYTES = 5 * 1024 * 1024;

function makeLogger(component) {
  const dir = path.join(ROOT, 'logs');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `lgerp-${component}.log`);

  const rotateIfBig = () => {
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > LOG_MAX_BYTES) {
        fs.rmSync(file + '.1', { force: true });
        fs.renameSync(file, file + '.1');
      }
    } catch { /* a log that cannot rotate must not stop the server starting */ }
  };

  rotateIfBig();
  let stream = fs.createWriteStream(file, { flags: 'a' });
  // Never let a logging failure take the server down with it. A full disk or a
  // file lock is a reason to lose the log, not a reason to stop serving.
  stream.on('error', () => {});

  const write = (line) => {
    try { stream.write(line); } catch { /* see above */ }
  };
  const log = (msg) => write(`[${new Date().toISOString()}] [lgerp] ${msg}\n`);
  return { log, write, file, rotateIfBig };
}

/* ---------------------------------------------------------------------------
 * The supervisor.
 *
 * The scheduled task's Settings ask Task Scheduler to restart the task if it
 * fails, but only three times — that is a backstop, not a strategy. The case
 * that actually happens on a council server is that Windows finished booting
 * and started this task before PostgreSQL had finished starting its own
 * service, so the API exits within a second because it cannot connect. A task
 * that gave up after three tries at one-minute intervals would leave the
 * council's system down after a power cut, with nothing on screen to say why.
 *
 * So the child is restarted for as long as the task runs, with a backoff that
 * starts at two seconds and tops out at a minute: fast enough that a database
 * five seconds behind us costs nobody anything, slow enough that a genuinely
 * broken install writes one line a minute to the log instead of filling the
 * disk with a restart loop.
 * ------------------------------------------------------------------------- */
function supervise(component, portArg) {
  const spec = COMPONENTS[component];
  const { log, write, file } = makeLogger(component);

  if (!fs.existsSync(spec.script)) {
    log(`FATAL: ${spec.script} is missing. Extract a complete LGERP.zip and run Setup.bat.`);
    process.exitCode = 1;
    return;
  }

  let extra;
  try {
    extra = spec.env(log);
  } catch (e) {
    log(`FATAL: ${(e && e.message) || e}`);
    process.exitCode = 1;
    return;
  }

  /* The port, in precedence order: the argument, then this process's own
   * environment, then the default.
   *
   * The ARGUMENT is the one that matters, and it exists because Task Scheduler
   * has no per-task environment. An administrator who ran
   * `set LGERP_WEB_PORT=8080 && node service\install-service.js` would set the
   * variable in their console, install-service.js would resolve it and print
   * "8080" — and then at every boot this process would start in a SYSTEM
   * environment where that variable does not exist and serve 5173 instead. The
   * installer writes the resolved port into the task's command line so what was
   * asked for is what actually runs, and so an administrator reading the task in
   * Task Scheduler can see the port without reading any code. */
  const port = portArg || process.env[spec.portEnvVar] || spec.defaultPort;
  const childEnv = Object.assign({}, process.env, extra, { PORT: port });
  for (const name of spec.scrubEnv || []) {
    if (name in childEnv) {
      delete childEnv[name];
      log(`removed ${name} from the environment of ${spec.label} — it has no business holding it.`);
    }
  }

  log(`${spec.label}: starting ${spec.script} on port ${port}`);
  log(`log file: ${file}`);

  let child = null;
  let stopping = false;
  let backoffMs = 2000;
  const BACKOFF_MAX_MS = 60000;

  const start = () => {
    child = spawn(process.execPath, [spec.script], {
      cwd: spec.cwd,
      env: childEnv,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const startedAt = Date.now();

    child.stdout.on('data', (b) => write(b.toString()));
    child.stderr.on('data', (b) => write(b.toString()));

    child.on('error', (e) => log(`could not start Node: ${(e && e.message) || e}`));

    child.on('exit', (code, signal) => {
      child = null;
      if (stopping) return;
      // A child that ran for a good while and then died is a fresh problem, not
      // a continuing one, so it gets the short delay again. Only a process that
      // keeps failing immediately is backed off.
      if (Date.now() - startedAt > 60000) backoffMs = 2000;
      log(`${spec.label} stopped (${signal ? 'signal ' + signal : 'exit code ' + code}); restarting in ${Math.round(backoffMs / 1000)}s`);
      // Deliberately NOT unref'd. The restart timer is the only thing holding
      // the event loop open while we wait; unref it and the supervisor exits
      // during the pause, Task Scheduler records the task as finished
      // successfully, and the council's server is down with a green tick
      // against it.
      setTimeout(start, backoffMs);
      backoffMs = Math.min(backoffMs * 2, BACKOFF_MAX_MS);
    });
  };

  /* `schtasks /end` terminates the task's whole process tree, so in normal use
   * this handler never runs. It is here for the administrator who stops the
   * supervisor directly, so the server is stopped with it rather than being
   * orphaned and left holding port 3000 against the next start. */
  const stop = () => {
    stopping = true;
    log(`${spec.label}: stopping.`);
    if (child) { try { child.kill(); } catch { /* already gone */ } }
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  start();
}

/* Run only when invoked directly — install-service.js requires this file for
 * the COMPONENTS table and must not start a server by doing so. */
if (require.main === module) {
  const component = (process.argv[2] || '').toLowerCase();
  if (!COMPONENTS[component]) {
    console.error(`Usage: node run-service.js ${Object.keys(COMPONENTS).join('|')} [port]`);
    process.exit(2);
  }
  const portArg = process.argv[3];
  if (portArg !== undefined && !/^\d{1,5}$/.test(portArg)) {
    console.error(`run-service.js: "${portArg}" is not a port number.`);
    process.exit(2);
  }
  supervise(component, portArg);
}
