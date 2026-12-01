# Windows install test plan

**Why this exists.** Sixteen PowerShell scripts (4,954 lines) and eighteen `.bat`
launchers are how every council installs, starts, backs up, upgrades and rolls back
LGERP. They were written and reviewed in a Linux container. Most of them have still
never been *run*.

**What has changed since the last version of this plan.** PowerShell 7.4.6 now runs on
the build machine, and two things followed.

1. **Every `.ps1` file is parsed by the release gate, on every build.** The gate's
   "Every PowerShell file parses" line is a real check now rather than a printed
   SKIPPED. It found one fatal defect immediately: `restore-windows.ps1` had
   `"$targetDb:"` inside a double-quoted string, which PowerShell reads as a scope
   qualifier, so the script did not load at all and **`Restore.bat` would have done
   nothing whatsoever** on the day a council needed a backup. Hunting parse errors by
   hand is no longer a good use of a Windows day.
2. **A new suite, `db/pslogictest.js` with `db/pslogic.ps1` (47 assertions), runs the
   logic inside the scripts.** It pulls the real regexes, format strings and
   expressions out of the shipped `.ps1` files with the PowerShell parser and evaluates
   them, rather than retyping them into a test. It found three more real defects: an
   apostrophe in the install path breaking `configure-network.ps1`, an untrimmed
   `LGERP_ENVIRONMENT` making production's own backups unrestorable, and a
   double-quoted config line making a test install read as production.

So a large slice of what this plan used to ask for is now checked on every build, and
the sections covering it have been cut down to a line. What is left is what a machine
in a Linux container cannot reach.

**The ceiling on all of that, stated plainly.** The build machine has PowerShell
**7.4.6**. Every launcher runs **Windows PowerShell 5.1**, and the `.bat` files run
under **cmd.exe**, which nothing parses at all. A file that parses cleanly under 7.4 is
strong evidence for 5.1 and it is not proof: 5.1 has a different parser, different
default encodings, and a different `$ErrorActionPreference` story around native
commands. **The first thing this exercise does is put the scripts in front of 5.1.**

**What you need:** a Windows 10 or 11 machine, PostgreSQL 16 installed and running,
Node.js 20 or later, and a day. It must be a machine you can break: a VM or a spare
laptop. §4 installs boot tasks and reboots, and §6 changes firewall rules and puts a
certificate in the store.

**Do not unzip into a folder with a square bracket in the path.** `C:\Backup [old]\LGERP`
is a known unfixed dead end: `Test-Path` treats `[` and `]` as wildcards, so Setup
reports "The pre-built website is missing, please use the latest build zip" and
re-downloading fails identically. It is on the list to fix. Confirming it takes thirty
seconds and is in §1; do not spend the day on it.

**How to record it.** Everything below has an expected result. For each box write
**pass**, **fail** or **didn't get there**, and for anything that is not a clean pass,
copy the **whole** console window, as text, not a summary and not a screenshot of the
last three lines. A PowerShell error names a file and a line number, and that line
number is the entire value of the exercise.

---

## The order, and why it is this order

The old plan said to do the product walkthrough first. That advice is now wrong. The
product logic runs through 77 automated suites on every build; the Windows API surface
runs through nothing. So the order is:

1. **§1 and §2 first, because everything else is blocked behind them**, and because
   they are where 5.1 meets the scripts for the first time.
2. **§4, the boot tasks, next, because it needs a reboot** and a reboot is the longest
   single wait in the day. Start it before lunch, not after.
3. **§5, backup and restore, next, because it is the least recoverable.** It is the
   script that was silently broken until last week, it is the one nobody opens until
   the worst day of the year, and its Windows-only parts (`Find-PgTool` probing
   Program Files, real `pg_dump` and `pg_restore`, `robocopy` exit codes) have never
   run anywhere.
4. **§6 and §7 next, because they change the machine** and you want them done while
   you still have hours left to undo them.
5. **§8 and §9 last, because their guards are already proven in Linux.** What is
   untested there is the Windows plumbing around them, not the safety logic. They are
   still worth doing and they are no longer the top of the list.
6. **§3 is a ten minute smoke, not a tour.** It exists to prove the product came up and
   to create the one service request with a document that §9 needs.

**If you only have one hour: do §1 and §2, from a folder whose path contains an
apostrophe.** That single motion puts all sixteen scripts in front of Windows
PowerShell 5.1, proves the vendored trees survived a real Windows extract and a
Defender scan, proves the child-window command payloads survive real `cmd.exe`, and
ends at a build id you can read. If that fails, nothing after it matters.

---

## 0. Before you start

Unzip `LGERP.zip` somewhere you own. **Not the root of `C:\`**: Windows protects it and
Explorer's own zip handler fails there with "Access to the Compressed (zipped) Folder is
denied". **No square brackets in the path** (see above).

Right-click the ZIP itself and choose **Extract All**. Do not open the ZIP and drag
files out of it: a partial drag is one of the things §1 is designed to catch, and you
want it catching a real fault rather than yours.

If Windows Defender objects to the download, **stop and tell me before going further.**
The archive contains no executables at all: no `.exe`, `.dll`, `.node` or anything with
a PE header, and `package.sh` proves that two ways, by name and by reading the first two
bytes of every file in the finished archive and refusing any that begin with `MZ`. A
detection now would be new information and I would want to see exactly what it names.

- [ ] The folder unzipped without an error
- [ ] `lgerp\` is the only top-level folder inside it
- [ ] Windows Defender said nothing

---

## 1. Setup, and Windows PowerShell 5.1

**Do this run from a path with an apostrophe in it.** Windows usernames like `O'Brien`
are ordinary, and an apostrophe in the install path has already broken four launchers
and `configure-network.ps1`. Unzip into, exactly:

    C:\Temp\O'Brien\LGERP

Then double-click `Setup.bat`. It runs `setup-windows.ps1` with `-ExecutionPolicy
Bypass`, so a locked-down execution policy should not stop it. If it does, that is a
finding.

Setup checks Node, checks PostgreSQL, checks the vendored `node_modules` trees are
present and actually load, creates the database, runs the migrations and the seeds, and
writes `local-config.ps1`.

**Expected:** it names each prerequisite it found with versions, creates the database,
applies migrations and seeds without stopping, and finishes telling you to run
`Start.bat`.

- [ ] No parse error. A red block naming a `.ps1` file and a line number here is the
      single most valuable result in this document, because 5.1 has just rejected
      something 7.4 accepted. Send the whole block.
- [ ] Node detected, version reported
- [ ] PostgreSQL detected, version reported
- [ ] It says "Everything needed is already in this folder, nothing to download"
- [ ] Database created; migrations applied; seeds applied; no errors
- [ ] `local-config.ps1` exists in the LGERP folder afterwards
- [ ] Setup finished with a clear "what to do next"

**The vendored tree check is the interesting one.** Setup compares the file count and
the exact byte total of `db\node_modules` and `apps\api\node_modules` against
`vendor-manifest.json`, then proves each tree loads. Those numbers were written on
Linux. If a real Windows extract, or a Defender scan, changes one file by one byte,
Setup refuses to install and says the copy is incomplete.

- [ ] It does **not** say "the copy is incomplete". If it does, copy the whole message:
      the file count and byte total it reports against the ones it expected are the
      finding, and it means the numbers cannot survive the trip to Windows

**A PostgreSQL password that is not plain ASCII.** `setup-windows.ps1` used to write
`local-config.ps1` with `-Encoding ASCII`, which replaces every character outside 7-bit
ASCII with a `?`, silently, on write. It now writes `-Encoding UTF8`, which under
Windows PowerShell 5.1 means UTF-8 with a byte order mark. **This is the check that the
change actually works on 5.1**, which is the only version that matters here: the build
machine round-trips awkward passwords but cannot prove what 5.1 writes to a file or
reads back from one. Two extra Setup runs, about five minutes, and worth it because the
symptom is an authentication failure at 7am that nobody can explain.

The same encoding decides whether an attachment folder with an accented name survives,
which is the other half of this fix: a carried `$env:ATTACHMENT_DIR` line rewritten with
question marks points the API at a folder that does not exist, and the first anybody
hears of it is the nightly backup reporting the attachment store as unreachable.

On the PostgreSQL you are throwing away:

    ALTER ROLE postgres PASSWORD 'Kuche£99ue';

Re-run `Setup.bat`, give it that password, then open `local-config.ps1` in Notepad.

- [ ] The password inside `$env:DATABASE_URL` is the password you typed, character for
      character, with no `?` in it
- [ ] `Start.bat` afterwards connects rather than failing authentication
- [ ] Add a line by hand, save, re-run `Setup.bat`, and check it is carried across
      intact and not turned into question marks:
      `$env:LGERP_KEYRING_BACKUP_LOCATION = 'Safe, Records office, clé de secours'`
- [ ] The boot task reads it too. With the tasks installed (§4), stop and start
      `LGERP API` and check `logs\lgerp-api.log` names that setting in its
      "settings from local-config.ps1" line. A byte order mark that Node could not
      cope with would drop the FIRST line of the file, which is `DATABASE_URL`, so
      the task would refuse to start and say so

**PostgreSQL not installed, or its service stopped.** This one takes two minutes and it
is the most likely first-contact failure in the whole document, because a council
evaluating LGERP often has no PostgreSQL yet. In the Services app, stop
`postgresql-x64-16` (or whichever version you installed), then run `Setup.bat` and give
it any password at all.

- [ ] It asks for the password **once**, not five times
- [ ] It says plainly that nothing is answering at that host and port, that this is
      **not** a password problem, and that PostgreSQL is either not installed or its
      Windows service is stopped
- [ ] It names the concrete step: Start, type `services`, check `postgresql-x64-16` is
      Running
- [ ] It exits rather than looping. Start the service again, re-run `Setup.bat`, and it
      completes normally

Then put the ordinary password back with `ALTER ROLE` and run `Setup.bat` once more, so
the rest of the day runs on a normal install.

**What Setup wrote into `local-config.ps1`.** It is rewritten from scratch on every run,
so anything that can only live there has to be listed in it, commented out, with that
warning beside it. The build already checks that the `EDRMS_DROP_ROOTS` and
`ATTACHMENT_DIR` examples are there and carry a drive letter. Glance at the rest:

- [ ] There is a commented-out `# $env:ATTACHMENT_STORAGE` / `# $env:ATTACHMENT_DIR`
      block, warning that re-running Setup removes anything you add and that the symptom
      is the nightly backup starting to fail
- [ ] There is **no** `.env.example` anywhere in the folder. The settings list is
      `SETTINGS-REFERENCE.txt`. LGERP has no `.env` loader, so a `.env` file would be
      read by nothing and would report no error

**The square bracket, thirty seconds.** Copy the unzipped folder to
`C:\Temp\LGERP [old]\LGERP` and run `Setup.bat` there.

- [ ] It fails, and the message it gives is the misleading one about the pre-built
      website being missing. Confirm the symptom, then delete that folder and move on.
      If it now refuses with a clear message naming the bracket, that guard has landed
      and this box is a pass

---

## 2. Start, and the build id

Double-click `Start.bat`, from the apostrophe folder.

**Expected:** two child windows open, SERVER and WEBSITE, and stay open. The API serves
on **:3000**, the staff web app on **:5173**, and a browser opens.

Then confirm the build, which catches a stale server more often than anything else on
this project:

    http://localhost:3000/health

- [ ] Both child windows opened and neither closed with a parse error about an
      unterminated string
- [ ] `/health` reports the build id from the message that sent you this zip, and
      `"environment":"production"` beside it
- [ ] The staff app loads at http://localhost:5173
- [ ] Sign in as `gloria` / `lgerp` works
- [ ] The yellow warning about that account being a published credential appears

Then, still from the apostrophe folder:

- [ ] `Start-Secure.bat` and `Start-Resident-App.bat` also open their windows without a
      parse error

> Already checked on every build: the command payload each launcher hands to its child
> window is built exactly as the launcher builds it, escaped, and parsed, across 8
> payloads and 5 install paths, and the unescaped form is confirmed to fail so the check
> cannot pass for the wrong reason. What you are adding here is real `cmd.exe` and real
> 5.1.

**THE STALE SERVER, DELIBERATELY.** This is the single most common real-world "it's not
working" report on this project, and until this build the launcher reported SUCCESS
while the old build went on serving. Reproduce it on purpose. With LGERP running,
double-click `Start.bat` a second time without closing anything.

- [ ] Before it starts anything, it says that something is ALREADY answering on port
      3000 and names the build
- [ ] The new SERVER window does **not** sit there with a raw Node stack trace in it. It
      says, in words, that port 3000 is already in use, that the older server is still
      answering so the app will look like it is working, and what to do about it
- [ ] The launcher window does **not** say "The server is up". It says in red that this
      is the server that was already running and that nothing new started
- [ ] Close every SERVER window, run `Start.bat` again, and it reports success normally

**THE STALE PORT FILE.** `serve.cjs` writes `apps\web\.runtime-port` and deletes it on
exit, but a hard kill runs no exit handler, so the file used to survive and the launcher
opened the browser at whatever port it named. Fake it: with LGERP stopped, create
`apps\web\.runtime-port` in Notepad containing just `5999`, then run `Start.bat`.

- [ ] The browser opens at **http://localhost:5173**, not 5999
- [ ] The same with `apps\mobile\.runtime-port` set to `8999` and `Start-Resident-App.bat`:
      it opens 8081

**THE COUNCIL'S BRAND, WITHOUT A TOOLCHAIN.** Both `brand.json` files now ship.

- [ ] `apps\web\brand.json` and `apps\mobile\brand.json` are both in the extracted
      folder, and both open in Notepad with every key present and an explanation above
      each one
- [ ] Put `#7b1f3a` in `colour` and a council name in `councilName` in both, restart both
      windows, and the staff app and the resident app are in that colour with that name
- [ ] Break one on purpose (delete a comma) and restart: the window says it could not
      read the file and starts with the default brand rather than refusing to start

**Now start `Test.bat` and leave it running while you do §3.** It loads your saved
connection settings, builds throwaway databases, runs eighteen of the automated suites
against your Windows PostgreSQL, drops them again, and writes `selftest-log.txt`. It is
one double-click and it is the cheapest Windows coverage in the document.

- [ ] `Test.bat` runs to the end and reports every suite passing
- [ ] `selftest-log.txt` exists and holds the same output

---

## 3. Ten minute smoke, which also sets up §9

Not a tour. This is the shortest walk that proves the chain came up, plus the one
service request §9 needs.

- [ ] **Administration → Disposal Authorities**: ten authorities, each in force with its
      classes loaded. FA450 shows **122** classes; GA28 shows **1,016**
- [ ] **Administration → Records Mapping**: the unmapped count is the first and largest
      number on the screen. Click into a service request type and the classification
      chooser opens on **browse**, not on an empty search box. Search `rates notice` and
      `450.20.05 Payment and non-payment of rates` comes back near the top
- [ ] **Open a service request and attach a document.** Its Records tab says what it is
      classified as and how long it is kept; its Documents tab shows the document.
      **Keep this one, §9 uses it**
- [ ] The resident app you started in §2 serves the prebuilt bundle on **:8081** with no
      Expo, no Metro and no npm. If it tries to build anything, that is a finding
- [ ] Register a resident, sign in, report a request **with a photo**. The photo appears
      as a thumbnail in "My Service Requests"
- [ ] Back in the staff app that request shows the photo, and its Records tab says it is
      already classified, **with no staff action in between**

**Offline.** Pull the network cable out and leave it out for the next two boxes. Nothing
in LGERP needs the internet except the map backdrop, which fetches its library and tiles
from `unpkg.com`.

- [ ] A map screen still loads and still shows the council's own data, and after about
      twenty seconds the map area says plainly that the backdrop could not be loaded,
      rather than sitting blank
- [ ] `Check-Database.bat` still runs with no network. This was the last script in the
      product that fell back to `npm install`, so on an air-gapped PC it used to sit
      until npm timed out and then fail with `MODULE_NOT_FOUND`. It should now check the
      shipped tools are present and, if they are not, say the copy of LGERP is
      incomplete. Not yet run on Windows

Plug the cable back in.

---

## 4. The boot tasks, and the reboot

**Start this before lunch.** The reboot is the longest wait in the day.

**Right-click `Install-Service.bat` → Run as administrator.** Run it *without*
elevation first: it checks with `net session` and should say so clearly.

LGERP no longer bundles the `node-windows` package or its `winsw.exe` and `sudo.exe`
binaries; those are what got a council's download deleted as
`Trojan:Win32/MalUri.A!cl`. In their place `service\install-service.js` registers **three
scheduled tasks** with Windows' own `schtasks`: `LGERP API`, `LGERP Web`, `LGERP
Resident App`. They are scheduled tasks, not Windows services. They start at boot as
SYSTEM and restart on failure, they do **not** appear in `services.msc`, and they cannot
declare a dependency on PostgreSQL, so a 30 second boot delay and a restart loop cover
that instead.

**The failure to watch for is `ERROR: The task XML is malformed.`** The XML is generated
by code that has never spoken to Task Scheduler. The build gate greps it for two
elements (`<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>` and a `<BootTrigger>` running
as `S-1-5-18`) and that is all: nothing validates the document or the element order. If
you see this, stop and send me the whole output. It is a small fix and I need the
message.

- [ ] Without elevation, it explains clearly what to do
- [ ] With elevation, three tasks are created and started
- [ ] All three appear in Task Scheduler
- [ ] The API answers on :3000 with no console window open
- [ ] **Reboot.** All three come back by themselves, with nobody logged in
- [ ] `Uninstall-Service.bat` removes all three and leaves nothing behind

**THE TASK GETS ALL YOUR SETTINGS, NOT THREE OF THEM.** Until this build the boot task
handed the API only `DATABASE_URL`, `DEFAULT_COUNCIL` and `TENANT_REGISTRY` and dropped
everything else in silence, so a council that had configured attachment storage,
attachment encryption, EDRMS or TLS lost all of it the moment they moved from
`Start.bat` to the boot tasks, with nothing looking wrong. Prove it is fixed.

With the tasks installed, add these to `local-config.ps1` by hand (a folder you have
actually created), then `schtasks /end /tn "LGERP API"` and `schtasks /run /tn "LGERP API"`:

    $env:ATTACHMENT_STORAGE = 'filesystem'
    $env:ATTACHMENT_DIR = 'D:\lgerp-attachments'
    $env:EDRMS_DROP_ROOTS = 'C:\edrms-in'

- [ ] `logs\lgerp-api.log` has a line beginning "settings from local-config.ps1:" and it
      names `ATTACHMENT_STORAGE`, `ATTACHMENT_DIR` and `EDRMS_DROP_ROOTS` among them
- [ ] It does **not** name the settings that are still commented out in that file. A
      commented example is not a setting, and reading one would have switched attachment
      encryption on behind your back
- [ ] **Administration → Encryption & Storage** reports the filesystem store at that
      folder, the same as it does under `Start.bat`
- [ ] **Administration → EDRMS Drop Folder** lists `C:\edrms-in`
- [ ] With `Configure-Network.bat` already run, the task's API serves **https**, not
      plain http. (Before this build it reverted to http and nothing said so.)
- [ ] A value with a double-quoted line, `$env:DEFAULT_COUNCIL = "DEMO"`, is read by the
      task as well as by `Start.bat`. Either quote style has to work, because Setup
      carries either one across a re-run

**AND `Start.bat` REFUSES TO FIGHT THE TASKS.** With the three tasks installed and
running, double-click `Start.bat`.

- [ ] It says LGERP is already installed to start at boot, lists the tasks it found,
      gives the staff and resident addresses, mentions `Uninstall-Service.bat`, and
      closes **without opening a SERVER or WEBSITE window**
- [ ] `Start-Test.bat` still works normally on the same machine, because the test
      environment is on its own ports (3100 / 5273) and does not collide

---

## 5. Backup and restore

The least recoverable section in the document. Do it on a machine with data you can
afford to lose.

> Already checked on every build, and not worth your time: the environment name is
> written into the dump's file name by `backup-windows.ps1` and read back out by
> `restore-windows.ps1`, and the pair is driven end to end across 22 environment names,
> so a test dump can never be restored over production and a genuine production dump is
> never refused. The rotation filter is run over a real folder of real names and never
> selects a dump belonging to another environment, a hand-named dump, or a dump without
> a full timestamp. The date stamp keeps its shape under 9 display languages. The
> database name is pulled correctly out of 6 URL shapes.

What has never run is the Windows plumbing.

**`Find-PgTool`.** All three scripts look for `pg_dump`, `pg_restore` and `psql` on PATH
and, failing that, in `C:\Program Files\PostgreSQL\<version>\bin`. That probe has never
executed.

- [ ] With the PostgreSQL `bin` folder **not** on PATH, `Backup.bat` still finds
      `pg_dump` and says nothing about it
- [ ] Rename or hide `C:\Program Files\PostgreSQL` temporarily: the message names
      `pg_dump`, says it comes with PostgreSQL, and gives the folder shape to add to
      PATH. Put it back

**A backup and a restore.**

- [ ] `Backup.bat` runs, produces a file, and says where it is
- [ ] It exits non-zero if it only covered half the data. This is deliberate: a backup
      that silently misses the attachments is worse than none
- [ ] `Restore.bat` takes that file and brings the system back
- [ ] After restore, `/health` reports the same build and the data is there

**Verifying a backup without touching the live database.** This is the documented safe
path and it has never been run on Windows. Run it exactly:

    Restore.bat -File backups\<the dump you just made> -Into lgerp_restore_test

- [ ] It creates the scratch database and restores into it
- [ ] It reports a sensible table count, not 0. The old failure was a scratch database
      that was never created, followed by "the restore did NOT work, only 0 tables are
      present", which reads as a verdict on the operator's backup
- [ ] It says plainly that the live database was NOT touched
- [ ] Running the same line a second time, with the scratch database already there,
      still works
- [ ] The live database is genuinely unchanged afterwards

**`robocopy`, when attachments live outside the database.** Set `ATTACHMENT_DIR` in
`local-config.ps1`, put a few files in it, and back up again. `backup-windows.ps1` treats
robocopy exit codes 0 to 7 as success and 8 or above as failure, which has never been
observed on a real robocopy.

- [ ] The backup copies the attachment folder and does not report a robocopy failure for
      an ordinary successful copy. Exit codes 1, 2 and 3 are normal robocopy success and
      must not be read as failure
- [ ] Make one file in the attachment folder unreadable (deny yourself read on it) and
      back up again: the attachment copy is reported as FAILED, with the robocopy exit
      code in the message, and the backup's own exit code says the database is covered
      and the files are not

**Scheduling it, which is what the runbook tells a council to do.** Every launcher ends
by waiting for a keypress, and a scheduled task has no console to press one at. The
guard is `if not "%LGERP_NONINTERACTIVE%"=="1" pause`, in seventeen of the eighteen
`.bat` files, and nothing anywhere parses a `.bat` file. This is the highest-yield check
in §5.

Create a task set to **"Run whether user is logged on or not"**, with the action:

    Program:   powershell
    Arguments: -ExecutionPolicy Bypass -NoProfile -File "C:\Temp\O'Brien\LGERP\backup-windows.ps1"

- [ ] It runs to completion and does **not** sit at **Running**
- [ ] It produces a dump
- [ ] The task's **Last Run Result** is 0 for a complete backup

Then a second task, calling the launcher instead, with the environment variable
`LGERP_NONINTERACTIVE=1` set in the task:

    Program:   C:\Temp\O'Brien\LGERP\Backup.bat

- [ ] It also runs to completion and does not sit at Running
- [ ] Its **Last Run Result** is the script's own exit code, not 0 regardless
- [ ] Double-clicking `Backup.bat` by hand **still pauses** at the end, as it always
      did. The guard must not take that away from the person watching

---

## 6. Network and certificates

Only on a machine you can break. Everything in this section is Windows API that has
never been called.

- [ ] `Configure-Network.bat` runs. Check what it says it will open before you say yes
- [ ] It detects elevation correctly (`WindowsPrincipal.IsInRole`) and detects the
      machine's domain membership (`Get-CimInstance Win32_ComputerSystem`)
- [ ] The three **Allow** rules (80, 443, 8443) are created on the **Domain** and
      **Private** profiles only, and **not** on Public. Check on the rule's Advanced tab
      in Windows Defender Firewall with Advanced Security. They used to be created on
      all three, which meant that any time Windows could not identify the network (a
      hotspot, a site visit, the first boot after a network card change) the council's
      whole system was answering that network
- [ ] The three **Block** rules (3000, 5173, 8081) are still on **all** profiles
- [ ] `local-network.ps1` is written, and `Set-Acl` has actually narrowed its
      permissions. Right-click it, Properties, Security: it holds the certificate
      password, so ordinary Users must not be able to read it
- [ ] Run `Configure-Network.bat` a second time. Every setting you entered the first
      time comes back as the current value rather than blank
- [ ] `certificate-helper.ps1` creates a self-signed certificate
      (`New-SelfSignedCertificate`), exports it (`Export-PfxCertificate`), and the
      instructions for importing it to Trusted Root are followed by a browser that then
      trusts the site
- [ ] `Start-Secure.bat` starts and serves HTTPS. Binding 80 and 443 is the part that
      needs elevation or a URL ACL; if it fails, the message should say which
- [ ] With the Allow rules narrowed, the system is still reachable from another PC on
      the council's own network. If it is not, the network is on the Public profile, and
      that is worth knowing on its own

---

## 7. Upgrade and rollback

Matters most for a council already live. Migrations are forward-only, so **rollback
restores a backup**; it does not un-run a migration.

**Setting it up.** Rename your working install to `C:\Temp\O'Brien\LGERP-old`, unzip a
fresh copy to `C:\Temp\O'Brien\LGERP`, and from the fresh copy run, exactly:

    Upgrade.bat -From "C:\Temp\O'Brien\LGERP-old"

- [ ] Upgrade detects the existing install, including one installed as scheduled tasks
      *and* one installed as the old Windows services, since both shapes exist in the
      field
- [ ] It backs up before it changes anything
- [ ] It removes the OLD folder's boot tasks and says it did. This calls
      `node service\uninstall-service.js` in the old folder directly rather than its
      `.bat`. If it fails, the old build starts against the newly migrated database at
      the next reboot, so confirm in Task Scheduler that nothing is left pointing at the
      old folder
- [ ] After upgrade, `/health` reports the new build
- [ ] `Rollback.bat` restores the previous state

**Exit codes**, which were always 0 before and are what a council's own scripting relies
on. Nothing parses or runs a `.bat` file anywhere in the build, so this is untested
ground. In the same window, immediately afterwards, run `echo %ERRORLEVEL%`.

- [ ] `Upgrade.bat -VerifyOnly` on a good install returns **0**
- [ ] `Upgrade.bat -VerifyOnly -From "C:\Windows\Temp"`, which it must refuse because
      that is not an LGERP install, returns **non-zero**. A verification that can never
      report failure is not a verification
- [ ] `Rollback.bat` likewise returns non-zero when it refuses

**On an install with attachments outside the database** (`ATTACHMENT_STORAGE` set, §7.3
of the runbook), which used to make upgrading impossible:

- [ ] Upgrade does **not** stop with "No backup was produced" when a good `.dump` has in
      fact been written. The backup exits 2 in that situation, meaning "the database is
      covered, the attachment files are not", and that must not be read as "no backup"
- [ ] It prints a yellow warning saying the rollback point covers the database but not
      the attachment store

---

## 8. The test environment

A council runs a test environment beside production, on its own database and its own
ports: API **3100**, staff web **5273**, resident app **8181**. Production is untouched
on 3000 / 5173 / 8081.

The point of it is that **a test environment cannot contact a resident.** It holds a
copy of production, which means every resident's email address, mobile number and push
subscription, so email, SMS, push and payment gateway calls are refused twice: at the
channel, and again at the socket, so something added next year that never asked is
refused too.

> Already checked on every build: the outbound guard itself, and the scramble's column
> coverage. `db/environmenttest.js` section 9 lists every contact-shaped column in the
> database from `information_schema` and fails if one is not covered, which is what
> caught the original defect (the scramble covered the customer register and two device
> tables and nothing else, so a copy handed to an implementation partner still carried
> every resident's portal login and a per-message record of where every notice went).
> Fifty-one columns across thirty-one tables are covered now. **What has never been
> done is running the refresh itself on Windows.**

**Setup and separation.**

- [ ] `Setup-Test.bat` creates the test database without touching production
- [ ] `local-config-test.ps1` has a commented-out `# $env:LGERP_TEST_ALLOW_HOSTS` block
      with the warning that re-running Setup rewrites the file. This is the variable the
      outbound guard's own refusal message tells the operator to set, into a file Setup
      rewrites
- [ ] `Start-Test.bat` starts on 3100 / 5273 and its window title says **Test**
- [ ] http://localhost:3100/health reports `"environment":"test"`, and
      http://localhost:3000/health still reports `"environment":"production"`, at the
      same time, with neither having disturbed the other
- [ ] The staff app on **5273** carries a band across the top reading **"You are logged
      into the Test environment"** which cannot be dismissed, and
      `Start-Resident-App-Test.bat` on 8181 carries the same band
- [ ] The staff app on **5173** carries no band at all

**The refusal, seen once with your own eyes.** In the test environment do something that
would normally send: a notification, an email test, an overdue reminder.

- [ ] Nothing is sent, and it **says** it withheld it and how many, rather than
      appearing to succeed
- [ ] The same action in production still sends normally

**The refresh**, on a machine whose test data you can lose. This is the Windows-only
part: `Refresh-Test.bat` runs a real `pg_dump` of production and a real `pg_restore`
into the test database, through `Find-PgTool`, and then runs the scramble.

- [ ] It asks whether to keep or scramble resident contact details, and states the cost
      of each rather than choosing for you. Answer **S**
- [ ] It backs up production first
- [ ] It refuses to run if both configs point at the same database
- [ ] Restoring a test backup over production is refused, with no override
- [ ] It finishes green, not with the red "THE SCRAMBLE FAILED" block. A scramble that
      aborts is safe but leaves the copy unusable
- [ ] Afterwards the test environment has production's data and **still** sends nothing
- [ ] It takes a sensible length of time on a full-size council database

**The scramble, checked against the database rather than against the message.** One
query, run against the **TEST** database. Paste it exactly:

    SELECT 'customer.email' AS col, count(*) FILTER (WHERE email <> '' AND email NOT LIKE '%@example.%') AS still_real FROM property.customer
    UNION ALL SELECT 'portal_account.email',   count(*) FILTER (WHERE email <> '' AND email NOT LIKE '%@example.%') FROM property.portal_account
    UNION ALL SELECT 'app_user.email',         count(*) FILTER (WHERE email <> '' AND email NOT LIKE '%@example.%') FROM platform.app_user
    UNION ALL SELECT 'employee.email',         count(*) FILTER (WHERE email <> '' AND email NOT LIKE '%@example.%') FROM property.employee
    UNION ALL SELECT 'applicant.email',        count(*) FILTER (WHERE email <> '' AND email NOT LIKE '%@example.%') FROM property.applicant
    UNION ALL SELECT 'councillor.email',       count(*) FILTER (WHERE email <> '' AND email NOT LIKE '%@example.%') FROM property.councillor
    UNION ALL SELECT 'engagement_participant', count(*) FILTER (WHERE email <> '' AND email NOT LIKE '%@example.%') FROM property.engagement_participant
    UNION ALL SELECT 'campaign_recipient',     count(*) FILTER (WHERE to_address LIKE '%@%' AND to_address NOT LIKE '%@example.%') FROM property.community_campaign_recipient
    UNION ALL SELECT 'notification_delivery',  count(*) FILTER (WHERE sent_to LIKE '%@%' AND sent_to NOT LIKE '%@example.%') FROM property.notification_delivery;

- [ ] Every row reads **0** in `still_real`. Any other number is the finding, and the
      row name says which table
- [ ] `SELECT phone FROM property.employee LIMIT 20` against TEST returns invented
      numbers beginning `0491570`, not real ones
- [ ] Staff can still sign in to the test environment. They sign in by username, not
      email, so a scrambled copy stays usable
- [ ] Pick one real resident's email address out of PRODUCTION and run
      `SELECT count(*) FROM property.customer WHERE email = '<paste it>';` against TEST.
      It returns 0

**The record the refresh keeps of itself.**

- [ ] Run `Refresh-Test.bat` twice in a row. The second one works
- [ ] Interrupt a refresh by closing the window part way. The next one refuses, and the
      refusal explains **both** causes (another refresh running, or a previous one that
      died before closing its record) and prints this to run by hand:

          SELECT * FROM platform.environment_refresh WHERE finished_at IS NULL;
          UPDATE platform.environment_refresh
             SET finished_at = now(), outcome = 'abandoned'
           WHERE finished_at IS NULL;

- [ ] After running that against the TEST database, the next refresh works

---

## 9. The EDRMS drop folder

**Never run against a real EDRMS.** There is no Content Manager, Objective or
TechnologyOne in the environment this was written in and there never has been, so
nothing in this adapter has ever been picked up by a real ingestion.

> Already checked on every build, and this is a long list, so read it before you plan
> your time. `db/edrmsdroptest.js` is 178 assertions covering the claim file and the
> refusal to share a folder, the queue trigger, a marking with no mapping being held
> rather than dropped, `staging\` being empty after a pass, **the sidecar never landing
> before its document**, every written document being byte for byte what LGERP holds,
> the manifest being written last, custody never being optimistic, **an unmatched return
> line being kept and shown**, **a test environment refusing production's folder with no
> override and recording the refusal as a batch row**, and the rule that nothing here
> deletes anything. The drive letter not splitting on its colon is checked twice, in
> that suite and against the API's own splitter in `db/pslogictest.js`.

So do not re-derive the adapter's behaviour by hand. Four things are Windows only, and
they are what this section is:

1. a real Windows path with a drive letter surviving the whole round trip, from Notepad
   to the screen to a file name on disk,
2. a dropped document opening in the application it belongs to,
3. Explorer's own view of the ordering, on NTFS, with a real rename,
4. a second real install on the same machine pointed at the same folder.

**What you need:** two empty folders you make by hand, `C:\edrms-in` and
`C:\edrms-in-test`. LGERP will not create a drop folder, because the real one is your
ingestion's and a path that is not there is a typo.

### 9.1 Declare it, switch it on, write one pass

In `local-config.ps1`, exactly:

    $env:EDRMS_DROP_ROOTS = 'C:\edrms-in;C:\edrms-in-test'

**Fully close the server window before restarting.** A stale server is the single most
common cause of "it didn't work" on this project. Then `Start.bat`, then
**Administration → EDRMS Drop Folder**.

- [ ] Two folders are listed, `C:\edrms-in` and `C:\edrms-in-test`, each spelled exactly
      as typed, neither split in two, neither reported as unusable
- [ ] Press **Check first (writes nothing)** with the adapter still off. It says the drop
      is switched off, and `C:\edrms-in` in Explorer is **still completely empty**: no
      `outbox`, no `staging`, no `return`, no claim file
- [ ] Choose `C:\edrms-in` in **Write into** and tick **Send documents to the council's
      records system**. Saving that claims the folder: `outbox\`, `staging\`, `return\`,
      `return\processed\` and `_lgerp-drop.json` appear now, and `_lgerp-drop.json` in
      Notepad names the **production** environment, the database, the council and the
      build
- [ ] Press **Queue the backlog**, then **Write one pass** and confirm. The pass reports
      what it wrote, with a size
- [ ] `outbox\` holds one document per row named `lg-xxxxxxxx-xxxxxxxx-<title>`, each
      with a `.json` sidecar of the same name, plus one `_lgerp-manifest-….csv`, and
      **`staging\` is empty**
- [ ] Every document on the screen says **"Written, the EDRMS has not answered"**, and
      nothing says captured

### 9.2 Open a dropped document

Find the document you attached in §3 in `outbox\` and double-click it.

- [ ] It opens in the application it belongs to, complete and readable, and it is the
      **same** document you attached
- [ ] Its `.json` sidecar describes **that** document: title, date, container, retention
      sentence

**The garbled case is the one to be careful about.** Documents are written **decrypted**,
deliberately, because an ingestion given ciphertext would file it as a PDF and it would
look like it had worked. If what opens is binary rubbish, stop and tell me: that is
encryption not being undone, and it is the failure that looks most like success.

### 9.3 Explorer's view of the ordering

The suite already asserts that a sidecar never lands before its document. This confirms
it survives NTFS and a real rename. Run this in PowerShell, exactly:

    Get-ChildItem C:\edrms-in\outbox -File |
      Select-Object Name, @{n='Written';e={$_.LastWriteTime.ToString('HH:mm:ss.fff')}} |
      Sort-Object Written | Format-Table -AutoSize

- [ ] For every pair, the `.json` sidecar's time is the same as or later than its
      document's, and **never earlier**
- [ ] The `_lgerp-manifest-….csv` is at or after the last document in the pass

Equal times to the millisecond are fine on a fast disk. A sidecar written before its
document is a real failure: send me the whole table.

### 9.4 One return file, by hand

Custody passing is worth seeing once with your own eyes. Copy a token off the screen:
each queue row shows `lg-xxxxxxxx-xxxxxxxx` under the document title, and it is also the
start of the file name in `outbox\`.

In Notepad, make `C:\edrms-in\return\answer.csv` with exactly this, substituting your
token:

    lgerp_token,record_number
    lg-xxxxxxxx-xxxxxxxx,REC-2026-0001

Save as plain text. Encoding does not matter: UTF-8 and the UTF-16 that Content Manager
writes are both read.

- [ ] **Read the return folder** reports **1 file read, 1 document captured, 0 lines that
      matched nothing**
- [ ] That document says **"Captured, the EDRMS holds this"** and the row names
      `REC-2026-0001`
- [ ] `answer.csv` has **moved** into `return\processed\` with the time in front of its
      name. Moved, not deleted
- [ ] **Administration → Disposal & Holds**: that document is under the **EDRMS custody**
      chip, is not offered for a disposal run, and the screen says the EDRMS holds the
      disposal and anything LGERP still has is a cache

### 9.5 A second install pointed at the same folder

§8's danger through the filesystem. A test environment refreshed from production holds
every document the council has, and pointed at the live ingestion folder it would push
the whole corpus through the council's EDRMS a second time. The refusal itself, and the
absence of any override, is proven in Linux. What is not is two real installs on one
Windows machine reading the same real folder.

Copy the line between the machines the way it actually goes wrong. Put the **same**
folder in `local-config-test.ps1`:

    $env:EDRMS_DROP_ROOTS = 'C:\edrms-in'

Start the test environment, open the staff app on **5273**, go to **Administration →
EDRMS Drop Folder**.

- [ ] It refuses, and **names both environments**: this folder belongs to production, and
      this is test. If test was refreshed from production the adapter is already on and
      you get a band at the top; if test is a fresh `Setup-Test.bat` the **Save itself**
      refuses and the tick box goes back to off
- [ ] There is no override, no "write anyway", no tick box to get past it
- [ ] **Write one pass** is recorded as **refused**, with the sentence on it, in the pass
      history beside the passes that wrote
- [ ] `C:\edrms-in\outbox` has no new files, `_lgerp-drop.json` still names
      **production** unchanged, and production on 3000 is unaffected
- [ ] Give test its own folder (`C:\edrms-in-test` in `local-config-test.ps1`, restart
      the test API, choose it on the test screen): test claims its own folder and writes
      there happily, `C:\edrms-in-test\_lgerp-drop.json` names the **test** environment,
      and production's folder is still untouched

**If anything in this section fails**, send the whole screen as well as the console: the
pass history line, the return file's lines, and a directory listing of `C:\edrms-in` with
timestamps. This adapter's failures are about *order* and *what is where*, and a summary
loses exactly the part I need.

---

## Absorbed by the build, so not in this plan any more

Listed so you know the ground is covered rather than skipped. All of it runs on every
build, in `db/pslogictest.js` with `db/pslogic.ps1` (47 assertions), `db/releasecheck.js`,
`db/edrmsdroptest.js` and `db/environmenttest.js`.

| What used to be a manual step | Where it is checked now |
| --- | --- |
| Every `.ps1` parses | The gate parses all sixteen with the real PowerShell parser |
| A test dump cannot be restored over production | Driven end to end across 22 environment names |
| A production dump is never wrongly refused | Same suite, including dumps named by older builds |
| Backup rotation never deletes another environment's dumps | The real selection expression, over a real folder |
| The backup file name on a machine that is not in English | 9 display languages, including th-TH and ar-SA |
| An apostrophe in the install path | 8 command payloads across 5 install paths, escaped and unescaped |
| `local-config.ps1` surviving an awkward database password | 12 password shapes, written and dot-sourced back |
| `local-network.ps1` surviving an apostrophe | Written, parsed and read back |
| Reading `LGERP_ENVIRONMENT` out of the config | Every spelling a person is likely to type, all four readers |
| `EDRMS_DROP_ROOTS` not splitting `D:\edrms-in` on its colon | Setup's example against the API's own splitter |
| Which database a URL points at | 6 URL shapes, including port, query string and escaped password |
| Contact columns the scramble must cover | `information_schema`, every contact-shaped column, on every build |
| The EDRMS adapter's behaviour, all of it | 178 assertions: custody, claim file, returns, held markings, empty `staging\`, sidecar ordering, byte-for-byte content, the test-environment refusal, deleting nothing |

**Two known gaps that are nobody's Windows day.** Setup checks only that `node --version`
does not throw, and no script checks PostgreSQL's version at all, so a council on Node 14
gets past Setup and fails later. Both are decisions for me, not defects for you to
reproduce.

---

## What to send me

For anything that is not a clean pass:

1. **The whole console output**, as text
2. Which script and which step
3. What you expected and what happened

A parse error under Windows PowerShell 5.1 is still the best possible outcome of this
exercise. It names a file and a line, it is something 7.4 accepted and 5.1 did not, and I
can fix it in minutes.

The bad outcome is a script that runs, appears to work, and leaves something subtly
wrong. That is why §2's build check, §3's "no staff action in between", §4's reboot,
§5's Last Run Result, §7's `%ERRORLEVEL%` and §9.3's timestamps are in here, and it is
why none of them can be replaced by "it seemed fine".
