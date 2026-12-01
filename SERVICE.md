# Starting LGERP at boot (no windows to keep open)

By default you start LGERP with `Start.bat` and `Start-Resident-App.bat`, which
open windows you leave running. If you'd rather it just be *always on* — starting
automatically when the PC boots — run `Install-Service.bat`. **On a council
server this is the right choice**, and it is the only thing that keeps the
resident app up across a reboot.

> **Read this first: these are scheduled tasks, not Windows services.**
> They appear in **Task Scheduler**, not in `services.msc`. The scripts are named
> `Install-Service.bat` / `Uninstall-Service.bat` for continuity with earlier
> builds and with every council's own documentation, but what they create is a
> scheduled task and this page will not pretend otherwise. The difference is set
> out in full below, and it is not cosmetic.

## One-time install

1. Run `Setup.bat` once first if you never have (it saves your database settings).
2. **Right-click `Install-Service.bat` → "Run as administrator".**

That registers three tasks, each triggered at system startup, running as
`SYSTEM`:

| Task                 | What it is             | Address                  |
|----------------------|------------------------|--------------------------|
| `LGERP API`          | the staff API server   | http://localhost:3000    |
| `LGERP Web`          | the staff website      | http://localhost:5173    |
| `LGERP Resident App` | the resident app       | http://localhost:8081    |

When it finishes, open **http://localhost:5173** in your browser (bookmark it),
and give residents **http://localhost:8081** — or, more usefully, this PC's own
address on those ports, or the hostnames you set up with `Configure-Network.bat`.

From now on all three are running in the background the moment you turn the PC on
— you never need to run `Start.bat` or `Start-Resident-App.bat` again.

Administrator rights are required, and the script checks for them and says so
plainly rather than failing with "Access is denied" halfway through.

### Why the resident app is on this list

It used to be the one half of the product that did not start on its own. That
meant the resident-facing app was a console window somebody had to remember to
reopen after every reboot, patch Tuesday or power cut. When they forgot,
**nothing looked wrong**: staff signed in, the API answered, `/health` was green
— and residents simply could not reach the app until a person noticed. On a
council server that is an outage with no alarm on it.

---

## Why a scheduled task and not a real Windows service

**Because a real Windows service would mean shipping an executable, and shipping
an executable got a customer's download deleted.**

Until build `ai-nlu-2026-08-27e`, `Install-Service.bat` registered three genuine
Windows services using the npm package `node-windows`. That package vendors three
Windows binaries into whatever ships it: `winsw.exe` (a generic wrapper that runs
an arbitrary executable as a service), `sudo.exe` and `Sudowin.Common.dll` (a
privilege-elevation tool).

A customer downloaded LGERP.zip and Windows Defender classified the archive as
**`Trojan:Win32/MalUri.A!cl`, severity Severe** — "A threat or app was removed
from this device" — and deleted the file.

Nothing in the package was malicious, and it did not matter. A low-prevalence zip
containing a privilege-elevation binary next to a service wrapper is exactly the
shape that heuristic exists to catch, and no council IT department whitelists a
Severe detection so that they can evaluate a product they have not bought. The
delivery simply did not arrive.

The technical reason a wrapper was needed in the first place is worth stating,
because it is the reason this cannot be fixed by trying harder:

> `node.exe` is not a Windows service binary. Point `sc.exe create` at it and the
> Service Control Manager waits for a process that never calls
> `StartServiceCtrlDispatcher`, then kills it after 30 seconds with **"Error
> 1053: The service did not respond to the start request in a timely fashion."**
> Turning a Node process into a real service requires a wrapper executable that
> speaks the service control protocol on its behalf. That wrapper is precisely
> what got the download deleted.

So LGERP now ships **no Windows executables at all** — no `.exe`, `.dll`,
`.node`, `.msi`, `.scr` or `.com`, anywhere in the archive. `package.sh` fails
the build if one appears, and the release gate fails before that. See
`RUNBOOK.md` §11 for the version of this you can hand to an IT department.

### What you get, and what you give up

| | Scheduled task (what LGERP installs) | True Windows service |
|---|---|---|
| Starts at boot with nobody logged in | **Yes** | Yes |
| Runs as `SYSTEM` | **Yes** | Yes |
| Survives a reboot | **Yes** | Yes |
| Stop / start / remove | **Yes** (`schtasks`, or Task Scheduler) | Yes (`services.msc`, `sc`, `net`) |
| Restarts if the server crashes | **Yes** — supervised by `service\run-service.js`, plus Task Scheduler's own 3 retries | Yes, via SCM recovery actions |
| Appears in `services.msc` | **No** — Task Scheduler only | Yes |
| Visible to monitoring that watches service state | **No** | Yes |
| Can declare a dependency on the PostgreSQL service | **No** — see below | Yes |
| Needs a third-party binary in the package | **No** | Yes |

**The database-ordering point is the one that matters operationally.** Task
Scheduler has no equivalent of a service dependency, so there is no way to say
"start after PostgreSQL". Two things cover it:

- the boot trigger has a **30-second delay**, which covers the ordinary case; and
- `run-service.js` **restarts the server for as long as the task runs**, backing
  off from 2 seconds to a maximum of 1 minute. A database that takes two minutes
  to come up costs you a few lines in the log, not an outage.

**If you genuinely need entries in `services.msc`** — because your monitoring
watches service state, or your change policy requires SCM recovery actions —
install [NSSM](https://nssm.cc) or an equivalent wrapper **yourself**, from a
source your organisation trusts and has scanned, and point it at:

```
node "C:\path\to\lgerp\service\run-service.js" api
```

…and the same for `web` and `resident`. That is a supported way to run LGERP.
What LGERP will not do is put somebody else's service wrapper inside its own
download.

---

## Managing the tasks

**In Task Scheduler:** press Start, type "Task Scheduler", open it, and look in
the Task Scheduler Library for `LGERP API`, `LGERP Web` and
`LGERP Resident App`. Right-click → Run / End / Delete.

**From an administrator command prompt:**

```
schtasks /query /tn "LGERP API"      REM  is it there, and is it running?
schtasks /run   /tn "LGERP API"      REM  start it now
schtasks /end   /tn "LGERP API"      REM  stop it now
```

A task showing **`Ready`** is registered but *not currently running* — that is
the normal state of a boot task whose server has stopped. **`Running`** is the
only state that means the server is up.

**Logs.** A scheduled task has no console window, so each component's output goes
to a file:

```
logs\lgerp-api.log        logs\lgerp-web.log        logs\lgerp-resident.log
```

That is where the messages that used to be in the `Start.bat` windows went. Each
rolls over to `.log.1` at 5 MB and keeps one generation, so a server left alone
for a year cannot fill the C: drive with an LGERP log. **This is the first place
to look when something is not answering.**

**Remove them** (go back to the `.bat` launchers): right-click
`Uninstall-Service.bat` → "Run as administrator". Run it **from the folder the
tasks were installed from** — a scheduled task records the full path of the
script it runs, so one left behind will try to start a folder you have replaced.

`Uninstall-Service.bat` **also removes the three real Windows services** that
builds before `ai-nlu-2026-08-27e` registered. A council upgrading from one of
those would otherwise end up with an old service and a new task fighting over
ports 3000, 5173 and 8081. Removing them uses `sc.exe`, which is part of Windows.

**After installing a new build:** use `Upgrade.bat`, which does this in the right
order and takes a database backup first. See `UPDATE-AND-VERIFY.txt`.

---

## What the API is given

**All of your settings, exactly as `Start.bat` gives them.** The `LGERP API` task
reads `local-config.ps1` and then `local-network.ps1`, in that order, and passes
every setting in them to the server. That is the same order, and the same result,
as the `Start.bat` server window dot-sourcing `local-config.ps1` (which ends by
pulling in `local-network.ps1`), so the two ways of starting LGERP cannot
disagree about how it is configured.

This matters because **the API reads its settings straight off the process
environment**. There is no `.env` loader in it and never has been, so a setting
that is not handed to the process does not exist as far as the server is
concerned.

> **Fixed in this build, and worth checking if you installed the tasks from an
> earlier one.** The boot task used to pass only three settings, `DATABASE_URL`,
> `DEFAULT_COUNCIL` and `TENANT_REGISTRY`, and drop everything else in silence.
> On a council that had configured any of the rest, that meant attachments
> quietly reverting to the database (and files already on `D:` becoming
> unreachable), **new uploads written in the clear after `ATTACHMENT_ENCRYPTION`
> was switched on**, the EDRMS drop folder not being written, the API serving
> plain HTTP after `Configure-Network.bat` had set up HTTPS, and download links
> breaking on every restart. Nothing about any of it looked wrong. If your tasks
> were installed from an older build, run `Uninstall-Service.bat` and then
> `Install-Service.bat` from the new folder, both as administrator, and check
> `logs\lgerp-api.log`: it now lists, by name, every setting it loaded from each
> file.

Two details about the settings files themselves, because they decide whether a
line you typed is actually read:

- **A commented-out line is not a setting.** `Setup.bat` writes its examples
  commented out, `ATTACHMENT_DIR` and `ATTACHMENT_ENCRYPTION` among them. Remove
  the `#` to switch one on, exactly as the file says.
- **Either quote style works**, `'like this'` or `"like this"`, and an apostrophe
  inside a single-quoted value is written twice: `'O''Brien'`.

## What the resident app is given, and what it is not

The resident server is a **static file server that answers the public**. It gets:

- `PORT` (8081 unless you override it — see Notes);
- the branding it needs — from `apps\mobile\brand.json` first, and from
  `local-brand.ps1` if that file exists.

`apps\mobile\brand.json` **ships with the product** as a filled-out template: the
keys are all there, all empty, each with a line above it saying what it is for.
Open it in Notepad, fill in what you want and leave the rest empty. The staff
website has its own copy of the same file at `apps\web\brand.json`.

It is **deliberately not given `local-config.ps1`**, because that file holds
`DATABASE_URL` — the council's database password. The launcher made that decision
first (see the comment block in `start-resident-app-windows.ps1`) and the
boot-time task keeps it.

`local-brand.ps1` is read through an **allowlist**, not copied wholesale. Only
these names are passed on:

```
LGERP_BRAND_COLOUR   LGERP_BRAND_COLOR    LGERP_COUNCIL_NAME
LGERP_COUNCIL_SHORT_NAME                  LGERP_BRAND_LOGO
LGERP_COUNCIL        LGERP_API_URL        LGERP_API_PORT
```

Anything else in that file is ignored and named in `logs\lgerp-resident.log`.
That matters because `local-brand.ps1` is a file people edit in Notepad, and
sooner or later somebody pastes a `DATABASE_URL` line into it or copies
`local-config.ps1` over the top of it as a shortcut. With an allowlist the worst
outcome is a line that does nothing; without one it would be the database
password handed to a public file server, with nothing looking wrong.

For the same reason, `run-service.js` **strips** `DATABASE_URL`, `METRICS_TOKEN`,
`DOWNLOAD_TICKET_SECRET` and `LGERP_TLS_PFX_PASSWORD` from the resident process's
inherited environment, and says in the log when it has. None of them is a setting
`serve.cjs` reads, so removing them costs nothing and closes the case where an
administrator tested something from a console that had one of them set.

**A brand change still reaches a running task in about two seconds** without a
restart, because the server polls the API's `/api/brand`. `brand.json` and
`local-brand.ps1` are the fallbacks used before the API answers and when a
council has not set a brand in *Administration → Council Identity*.

---

## Notes

- **Nothing is downloaded and nothing is installed.** This step used to run
  `npm install` in `service\` to fetch the `node-windows` helper. There is no
  helper package any more — `service\` contains three plain JavaScript files that
  use only the Node standard library, `schtasks.exe` and `sc.exe` — so this works
  with the network cable out.
- Don't run `Start.bat` or `Start-Resident-App.bat` at the same time as the
  tasks — they'd both try to use ports 3000 / 5173 / 8081. Use one or the other.
  `Start.bat` now checks for itself: if the tasks are registered it says so,
  tells you the addresses to open, and closes without starting anything.
- Ports can be overridden before installing, e.g. from an admin command prompt in
  this folder:
  `set LGERP_WEB_PORT=8080 && set LGERP_RESIDENT_PORT=8090 && node service\install-service.js`
  The resolved port is written into the task's own command line
  (`run-service.js web 8080`), not into an environment variable — a scheduled
  task has no per-task environment, so a variable set in your console would be
  gone by the next boot. Changing a port therefore means re-running the install,
  and you can read the port straight off the task in Task Scheduler.
- **"LGERP Resident App was not registered"** from `Uninstall-Service.bat` is
  normal on a PC set up from a build before the resident app started at boot.
- If `apps\mobile\dist` is missing from the package, the two staff tasks are
  registered anyway and the window says the resident one was skipped. A pruned
  resident build should not be able to keep a council's staff system down.
- If a hardened SOE has removed or blocked `schtasks.exe`, `Install-Service.bat`
  says so and stops. Use `Start.bat` and `Start-Resident-App.bat`, or ask your IT
  team to start `node service\run-service.js api` at boot by whatever means they
  do allow.
