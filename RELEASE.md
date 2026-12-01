# Releasing LGERP — the anti-regression gate

Every `LGERP.zip` is a **complete, self-contained snapshot** (full source + pre-built
server and website + **the production dependency trees** + all database migrations and
seeds). It is never an incremental patch, so the recipient always runs the **latest zip
only** — `Setup.bat` applies every migration and seed in order, and both steps are
idempotent, so re-running (or installing a newer zip over an existing database) is safe.

To make sure that stays true and a broken build can never be shipped, cut every release
with the gate — not by calling `package.sh` directly:

```bash
DATABASE_URL=postgres://user:pass@localhost:5432/postgres  bash release-check.sh
```

`release-check.sh` refuses to produce `LGERP.zip` unless, in order:

1. **The server and website both build cleanly** — a fresh `dist/` for each. A compile
   error stops the release.
2. **The full automated suite passes** (`db/testall.js`) — every module test **plus** the
   release check (`db/releasecheck.js`). Since build 49 the suites copy a test database
   built once from the real migrations and seeds, and run side by side where they share
   nothing; the pass rule is unchanged. The release check itself always runs the real
   migrations, which:
   - runs exactly what `Setup.bat` runs against a throwaway database (`run.js migrate`
     then `seed`);
   - runs **migrate again and seed again** and proves both are idempotent (re-running
     Setup is safe);
   - confirms every migration **and** seed file on disk is recorded as applied (nothing
     silently dropped);
   - confirms the People & Payroll foundation tables exist;
   - confirms the pre-built artifacts `Setup.bat` checks for are present;
   - **boots the pre-built server exactly as `Start.bat` does** and smoke-tests
     sign-in, the organisation tree, pay runs and the award-rules endpoint;
   - proves **the package installs with no internet connection** (section 5, below); and
   - proves **a clean install leaves no demonstration data** and still works (section 6); and
   - proves **the delivered zip can say which tree it came from**, and fails if the zip
     and the tree hold different content under the same `APP_BUILD` (section 8, and
     "Which build is this?" below).
3. **The package builds and its structure verifies** — a single top-level `lgerp/`
   folder, `dist` included, the vendored production trees included, no development
   dependencies, no symlinks.

Any failure stops the gate and **no zip is produced**, so a regression cannot reach a
delivered package. The release check is also part of the normal `node db/testall.js`
run, so day-to-day testing exercises the install path too.

---

## Which build is this? The content identity

**Read this first on any support call that contains the words "but I thought that was
fixed".**

Every `LGERP.zip` carries two identifiers, and they are not the same thing.

| | What it is | Who decides it |
|---|---|---|
| `build` (`APP_BUILD`) | A short name a person types, like `powershell-parsed-2026-09-12b` | A person |
| `packageId` | Twelve hex characters derived from the bytes that actually shipped, like `9f3a2b1c4d5e` | The files |

The second one exists because the first one is not evidence. A delivered zip once
carried `setup-windows.ps1` at 543 lines while the tree it was supposedly built from
had 733, and **both wore the same `APP_BUILD`**. The install dead end that the longer
version fixed was still in the customer's hands, and `/api/health` said everything was
fine. A stamp somebody types can be right about intention and wrong about content;
`packageId` cannot be wrong, because nobody types it.

### Reading it off a running system

Open `http://localhost:3000/health` (or whichever port the council runs on). You get,
among other things:

```json
{
  "build": "powershell-parsed-2026-09-12b",
  "packageId": "9f3a2b1c4d5e",
  "packageCheck": "matches"
}
```

`packageCheck` is the running system re-hashing every file it shipped with and telling
you whether they are still those files:

| `packageCheck` | What it means | What to do |
|---|---|---|
| `matches` | This install is exactly the package it says it is. | Nothing. Quote `packageId`. |
| `checking` | The check is still running (it starts on the first `/health` call and takes under a second). | Refresh. |
| `differs` | At least one shipped file has been changed, replaced or deleted since the package was made. The reply names up to five of them and the server window logs them all. | See "when they differ" below. |
| `unpackaged` | There is no `build-id.json` above this code. Normal on a development machine, never normal on a council PC. | On a council PC, the folder was not extracted from a real zip. Re-extract. |
| `unreadable` | The identity files are there but could not be read. | Check the extract completed and nothing is locked by antivirus. |

### Reading it off a zip, without installing anything

`build-id.json` sits in the top of the archive, next to `Start.bat`. Double-click into
`LGERP.zip` in Explorer, open it in Notepad, and read `id` and `apiBuild`. It is a few
hundred bytes and needs no tooling.

### Answering "is fix X in this zip?" in ten seconds

1. Ask the person which `packageId` they have (from `/health`, or from `build-id.json`
   in their zip).
2. Compare it with the `packageId` of the build that carries the fix. That number is
   printed by `package.sh` at the end of every build, and it is in the covering email
   under "the build inside this package is".
3. Same twelve characters means the same software, whatever the `build` stamp says.
   Different twelve characters means different software, whatever the `build` stamp
   says.

If you need to know *which* files differ between two copies rather than just *that*
they do, both carry `build-manifest.txt`: one `<sha256>  <path>` line per shipped file.
Diff the two manifests and the answer is the changed lines.

### When they differ

`node db/buildid.js --verify`, run from inside the install folder, re-hashes every
shipped file and prints the name of each one that has changed or gone missing. Run it
before anything else, because it turns "something is odd" into a list of file names.

- **A few files changed, and the council has been "just editing one script".** That is
  what it says. The install is no longer the tested software. Re-extract the zip.
- **Everything changed.** Two zips have been extracted over each other. Delete the
  folder and extract once, cleanly.
- **`apps/api/dist/...` changed.** Somebody has rebuilt the server in place. The code
  running is not the code that was tested.
- **`packageId` is not the one you shipped them.** They are running an older delivery.
  This is the case the whole scheme exists for, and it is now impossible to mistake.

### What it covers, and what it does not

It covers every file in the archive **except** `node_modules` (its identity is the
lock files, which are covered, and `vendor-manifest.json` proves the installed tree
separately by count, bytes and a `require()` probe), `SBOM.json` and
`vendor-manifest.json` (both carry a generation timestamp, so hashing them would give
a different answer for the same tree), and `build-id.json` and `build-manifest.txt`
themselves (a manifest cannot contain its own hash). Packaging hashes only files it
does not itself write, which is why two builds of an unchanged tree produce the same
twelve characters.

It answers "has anything that shipped changed", not "is anything missing that should
have shipped". A file that has never been in a package cannot be missing from a
manifest built from the package. That second question belongs to the required-contents
assertions in `package.sh`, which name the files a delivery is not allowed to be
without.

### Where it is enforced

- **`package.sh` refuses to build** a package whose content differs from the last one
  while `APP_BUILD` has not changed, and it deletes `LGERP.zip` when it refuses, so an
  artefact that cannot be told apart from a previous delivery never sits on disk
  waiting to be emailed. There is no override. The fix is to bump `APP_BUILD` in
  `apps/api/src/version.ts`, which the standing release instruction requires anyway.
- **`package.sh` also compares the finished archive against the working tree**, file
  by file, and refuses to ship one that is not the other.
- **`db/releasecheck.js` section 8 fails the gate** when the `LGERP.zip` on disk and
  the tree hold different content under the same `APP_BUILD`. A zip that differs under
  a *different* stamp is just the previous delivery, which is what it is supposed to be
  at that point in the gate, so that is reported and the run continues.

---

## Offline install — what ships and why

`LGERP.zip` carries the **production** `node_modules` for `db`, `apps/api` and
`service`. Setup installs nothing at all.

**Why.** Setup used to run `npm install` three times, and it deleted
`package-lock.json` first. That broke two promises at once:

- **"Works offline."** The PC that holds a council's rates register is usually the one
  that is not allowed on the internet. On that machine Setup failed at step one with
  `ETIMEDOUT` and the product could not be installed at all.
- **"You are running the software we tested."** With the lock file deleted, npm resolved
  fresh versions on every install. The tree that passed this gate and the tree that ran
  at the council were, in general, different software.

**Why it is safe.** Every production dependency of all three trees is pure JavaScript —
no `.node` addons, no `binding.gyp`, no node-gyp, and no package in any of the three lock
files carries an `os`, `cpu` or `libc` constraint. A tree resolved on Linux and a tree
resolved on Windows therefore contain exactly the same files. That is not taken on trust:
`verify_pure_js` in `package.sh` re-proves it on every package run and refuses to build if
it stops being true, and release-check section 5a re-proves it from the lock files.

**About the old "not a valid Win32 application" error.** The comment that used to justify
deleting the lock file blamed a lock generated on another operating system. That error is
real, but it can only come from a **native addon** being handed to the wrong platform —
and there are none here. Deleting the lock file never fixed anything; it only cost
reproducibility. The lock files are now kept, shipped, and required (`npm ci` refuses to
run without one). If a native dependency is ever added, packaging fails loudly at
`verify_pure_js` and the offline story gets revisited on purpose.

**`node_modules/.bin` is deleted before packaging.** npm fills it with symlinks to CLI
entry points that this product never runs (`node dist/main.js` and `node run.js` are the
only entry points). A symlink inside a zip is a genuine Windows problem — Explorer's
built-in extractor cannot create one without Developer Mode or elevation — so the
directory is removed rather than relying on a zip flag's default behaviour to keep hiding
the issue. `package.sh` then fails if any symlink survived.

**Not vendored:** `apps/web` and `apps/mobile`. Both ship pre-built, and their servers
(`serve.cjs`, `port-guard.cjs`) use only Node built-ins.

**Size.** Vendoring costs about 13 MB in the delivered zip (25.3 MB → 38.6 MB). The
alternative — shipping an offline npm cache of tarballs and running `npm ci --offline` —
measures 8.2 MB zipped, so it saves roughly 5 MB and buys back an install step that can
fail, an npm-version-sensitive cache format, and the loss of "byte-for-byte what we
tested". Vendoring is the right trade.

**Verifying the extract.** `package.sh` writes `vendor-manifest.json` (file count, total
bytes and the direct dependencies of each tree). Setup checks it **before touching the
database**: if the counts do not match, or a dependency will not `require()`, Setup stops
with "this copy of LGERP is incomplete" and tells the operator to extract again. That is a
completeness check for a truncated download or a half-finished extract — deliberately not
a checksum, which would cost real time on a council PC to defend against something a hash
stored next to the files does not defend against anyway.

---

## Demonstration data vs a clean install

`db/seed` holds two different kinds of thing in one numbered sequence:

- **Reference data** every install needs — field and grid definitions, lookup sets,
  rating categories, the service-request catalogue, permit types, fee components, the
  chart of accounts, PAYG coefficients, award rules.
- **Demonstration data** — ten invented Armidale properties, their ratepayers, forty
  service requests, thirteen employees, a driving range, and a resident portal account
  whose password is printed in the documentation.

Setup used to load both, unconditionally, so a real council's register started life with
fiction in it and a known-password portal login. Now the operator chooses:

```
Setup.bat            ask (evaluation or real council)
Setup.bat -Demo      evaluation: sample data included
Setup.bat -Clean     real council: reference data only, every register empty
```

and Setup prints which one it did, at the end, in as many words.

**How a seed file says which it is.** Demonstration statements are fenced in the SQL
itself:

```sql
-- @demo-begin   …statements…   -- @demo-end
```

`node run.js seed --clean` drops those lines before executing the file. A file with no
fence is reference data and always runs in full. The fence lives in the SQL rather than in
a list kept elsewhere because a list goes stale the first time somebody adds a seed and
forgets it.

**A fence must sit at a statement boundary.** Stripping is by line, so a fence cutting
through a `DO $$ … END $$;` block would hand Postgres an unterminated dollar-quoted body.
`run.js` refuses such a file up front, and release-check section 6a lints every seed for
it. `0057_venue_fee_framework.sql` is the one file where the reference and demonstration
halves genuinely share one `DO` block; it is fenced whole, and its reference half is
restated by `0083_venue_fee_framework_reference.sql`.

**Every seed is still recorded as applied under a clean install**, including ones whose
whole body was stripped — so demonstration data cannot be back-filled into a live register
later by somebody re-running `seed` without `--clean`.

**What a clean install still has, and what it cannot do with it.** The administrator
account `gloria` comes from migration `0055_auth.sql`, not from a seed, so no profile
removes it: somebody has to be able to sign in on the first run. Its password is published
in the product's own documentation, so on a clean install that first sign-in reaches the
change-password screen and nothing else. `must_change_password` is enforced in `AuthGuard`,
which allows exactly `POST /api/auth/change-password`, `GET /api/auth/me` and
`POST /api/auth/logout` and answers 403 to everything else, so the rule holds for `curl` as
well as for the web app, and the password policy refuses `lgerp` as the replacement.

**This is the clearest example of the fence deciding a security property rather than a
dataset, and it is worth understanding before you add a fence of your own.** Migration
`0055` sets the flag. Seed `0082_first_run_administrator.sql` clears it again inside a
`-- @demo-begin` fence, so `seed --clean` strips the clearing statement and the flag simply
stays set. A clean install is therefore the **absence** of a step, not the presence of one,
which is exactly why an installer cannot skip it, get it wrong, or be talked out of it. A
demonstration install runs the statement, keeps the published sign-in and stays usable
straight off the page, which is what the profile is for and what every self-test suite
depends on.

Databases that already exist cannot be reached that way, because a seed that has been
applied is never re-run. Migration `0250_shipped_credential_must_change.sql` reaches them
instead, and it is conditional on the password rather than on the profile or the
environment: it sets the flag only where `crypt()` says the password is still the published
one. A council that changed it months ago is untouched. An evaluation install being upgraded
is not, deliberately, because that is the population that goes live on a published password
without anybody deciding to.

---

## Delivering a release to a council that is already live

The zip is a whole snapshot, not a patch, so an upgrade is "extract it and let
`run.js migrate` catch the database up". Two things about that are not obvious,
and both belong here rather than in a council's head.

**Migrations are forward-only, and that is not a gap to be closed later.**
`db/run.js` applies `db/migrations/*.sql` in filename order and records each in
`public.schema_migrations`. There are no `down` files, no `revert` command and
nothing that removes a recorded migration. `run.js reset` drops every schema and
rebuilds it empty — that is destruction, not rollback. Idempotency (below) makes
re-running safe; it does not make un-running possible.

The consequence for a council is the sentence the old advice got wrong: **keeping
the old folder is not a rollback.** It rolls back the code and leaves the new
build's schema in the live database. A real rollback is *restore the pre-upgrade
dump* **and** *run the old folder's code against it* — both, together — which is
only possible if a dump was taken before the migrations ran.

**So the upgrade takes one itself.** `Upgrade.bat` (→ `upgrade-windows.ps1`) is
run from the newly extracted folder and, in order: verifies the package against
`vendor-manifest.json`; refuses to continue if the encryption keyring has been
moved *inside* an install folder (the one arrangement an extract-over-the-top
destroys silently); carries `local-config.ps1`, `local-network.ps1`,
`local-brand.ps1`, both `brand.json` files and any council-supplied logo across;
removes whatever starts the old folder at boot **from the old folder** (the
scheduled tasks this build registers, and the node-windows services builds up to
`ai-nlu-2026-08-27e` registered); takes a backup and **stops, having changed
nothing, if it cannot**; writes `upgrade-state.json` *before* migrating; runs
`migrate` then `seed --clean`; registers the boot-time tasks against the new
folder; and then proves the new build is what answers `/health` and that
`schema_migrations` has as many rows as `db/migrations` has files.

**One thing this build changes about what an upgrade looks like from the
council's side, and it is the kind of thing that has to be in the release note
rather than discovered.** Because the upgrade runs `migrate`, migration `0250`
runs too, and any install still signing in as `gloria` with the published
password `lgerp` is asked for a new one at the next sign-in and can do nothing
else until it has one. That includes evaluation installs a council quietly went
live on, which is the population it exists for. To an operator who was not told,
a change-password screen straight after an upgrade reads as a broken upgrade, so
`Upgrade.bat` says it will happen, and so do `README.md` and `RUNBOOK` section
10. `UPDATE-AND-VERIFY.txt` is the council-facing procedure and does not mention
it yet; it should. An install whose password was changed at some point sees
nothing different.

`Rollback.bat` (→ `rollback-windows.ps1`) reads that record and does both halves:
restore the recorded dump, put the old folder back in service, re-check
`/health`. `Upgrade.bat -VerifyOnly` re-runs the verification on its own.

The council-facing procedure, with each failure branch written out, is
**`UPDATE-AND-VERIFY.txt`**. `CHANGE-MANAGEMENT.md` §6 is the same thing from the
release side.

**What this means for what you write.** A migration that cannot be rolled back is
the only kind there is, so:

- prefer additive changes, and never rewrite or drop data a council depends on in
  the same migration that adds its replacement — ship the addition, let a release
  go by, then remove;
- a migration that transforms data should be re-runnable against its own output,
  because the recovery path from a partial failure is a restore and the operator
  will re-run afterwards;
- if a change genuinely cannot be made additively, say so in the release note.
  "Rollback is restore-only" is something a council's IT manager is entitled to
  schedule around, and not something to discover from `Upgrade.bat`.

---

## Adding new work without breaking the promise

- New schema goes in a **new numbered migration** (`db/migrations/NNNN_*.sql`), written
  idempotently (`IF NOT EXISTS`, guarded `DO` blocks, `ON CONFLICT`). Never edit an
  already-released migration — add a new one.
- New reference data goes in a **new numbered seed** (`db/seed/NNNN_*.sql`), idempotent,
  with no fence.
- New **demonstration** data goes in a new numbered seed too, wrapped in
  `-- @demo-begin` / `-- @demo-end`. If a seed carries both, fence only the demonstration
  half, at a statement boundary.
- New **runtime** dependencies: add them to `package.json`, run `npm install` so
  `package-lock.json` is updated, and keep the lock file. If the dependency has a native
  addon, `package.sh` will refuse to package — that is the signal to find a pure-JS
  alternative, not to bypass the check.
- Add or extend a module test so the new behaviour is covered, then run the gate. The
  release check will confirm the fresh-install path still works before anything ships.
