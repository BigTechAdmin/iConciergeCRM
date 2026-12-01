# LGERP — What stands between this build and a council running it for real

**Build:** `hardened-2026-09-05a`. All 55 suites green; package verified from a
clean extract, installed with no network, and served over TLS through its own
front door. The gate now takes about nineteen minutes and has to be run in the
background — it exceeds a ten-minute tool limit.

Ranked by what would actually bite a council first, not by how hard it is.
Everything under **Closed** is done and proven; everything under **Open** is not,
and the items marked **decision** are yours rather than mine.

`PRODUCTION-READINESS.md` covers functional coverage against Civica Authority.
`MIGRATION.md` covers getting a council's data in. This document is about
operating the thing.

---

## Closed

### A council can now get its data in, and prove it

The cutover system went from about a third of a cutover to a working one:
**seventeen loaders**, a batch worker, and a readiness checklist.

The spine is **upload the file, don't post the rows** — raw CSV in 4 MB chunks, a
batch id, the existing job worker draining it, and polling for progress. That one
change removed the 30 MB body limit, the 30-second statement timeout, the frozen
browser tab and the un-resumable load together. **20,000 properties in about five
seconds** (~3,900 rows/second), against the fifteen to twenty-five *minutes* the
audit measured for the old path.

Every load has a **natural key and is an upsert**, so re-running is the normal way
to work rather than a recovery. Legacy identifiers survive — the assessment
numbers on notices in letterboxes, on BPAY references and on direct-debit
mandates are kept, not re-minted, and sequences are pushed past the highest
imported value afterwards. There is one CSV parser, server-side, and it fixed the
real bug: the old one split on newlines *before* quote-aware parsing, so a line
break inside a quoted owner name corrupted every following row.

The loaders that were missing are the ones that decide whether a cutover
finishes: **ownership** (properties and customers previously had no bulk join at
all, so a council following the wizard end to end got two registers and no
relationship between them — no addressable rate notice, no owner search, no
certificates), **aged arrears**, **valuations**, **opening trial balance**, and
the org chart: `org_unit` → `position` → `employee` → `logins`, two-pass, with a
**reporting-line cycle refusing the file** because a cycle hangs approval
routing. Opening trial balance is now the authority: if one is posted, sub-ledger
loads report their variance against the control account instead of inventing it.

Then the thing that actually makes it "easy": **a readiness checklist**. Roughly
thirty checks in seven groups, each naming the screen that fixes it. It is what
turns a cutover from hope into proof, and it immediately found things nobody had
listed — five sequence generators that collide on a fresh install; that nothing
in the product could change the council's name or code; and that **a council
would have issued rate notices carrying somebody else's ABN**, because the notice
contact block was written once by a seed with demonstration values and had no
editor anywhere in the product.

Four defects worth naming, because they were all silent: the property loader
could **never commit** (`valuation_number` written as a column when it is a jsonb
field); land use had nowhere to go, so every operator pushed it into the zoning
column and every row was rejected; **the shipped CSV template's own example row
carried a value in no lookup set** — download the template, fill it in, and it
fails on the row we handed you; and every dry run promised **zero insertions**
before a commit that inserted rows nobody had been shown.

### Every council gets its own brand, without a rebuild

Asked as "are the colours managed in one style sheet". The honest answer was no,
and worse than no: two theme files duplicated by hand, brand colour hard-coded in
four API services, and **`#4b2367` in 31 places across nine services**, so every
rate notice and certificate was printing in an abandoned purple while the apps
were teal.

A council now picks **one colour**. `deriveBrand()` produces the other nine
tokens; 271 neutral and semantic colours stay fixed, because those carry meaning
(a council whose brand is red does not get a product where success is red) and
because they carry the WCAG guarantees the accessibility report rests on.

The part to trust is the correction. White sits on the brand and the brand sits
on white, but the binding constraint is neither of those pairs — the sidebar's
secondary line is white at 82% over the brand, and it **fails while solid white
still passes**. So `correctBrand()` darkens until *every* check passes, not until
one inequality clears. Testing one inequality and calling it compliance is how a
product ships an accessibility claim it cannot support. The council is shown both
swatches and told what happened; nothing is substituted silently.

Delivery reuses the channel that already existed: `/lgerp-config.js` is the first
tag in `<head>` and runs during parse, while the app bundle is deferred at the end
of `<body>` — so the colour is in place before any module evaluates, which is why
966 `colors.*` references and 56 module-scope `StyleSheet.create` calls picked it
up with no refactor. Precedence is API → `brand.json` → `LGERP_BRAND_*` → the
shipped default, written down once. **A brand change reaches a running app in
about two seconds, with no restart.**

Also closed on the way: Inter is **vendored locally** (two files, 133 KB, licence
travelling with them), so the staff app no longer calls `fonts.googleapis.com` on
every page load — a host that can never resolve on an offline install and a
question a NSW council will be asked in procurement. The host name appears
nowhere in the shipped HTML, not even in a comment explaining its absence.

### Public holidays are computed, not fetched — because payroll depends on them

`property.public_holiday` was three columns with **no jurisdiction at all**, and a
global `UNIQUE(holiday_date)` asserting something false: every state has
Christmas Day. Meanwhile `award_rules` pays **2.5× on a public holiday** under the
Local Government (State) Award. A missing or wrong holiday is a payroll error.

And the only rows were three 2026 dates that sat *above* the demonstration fence,
so `--clean` kept them: **a real council had three of NSW's thirteen holidays,
for one year**, after which pay runs quietly stopped paying the clause at all.

The install is offline, so "automatically sync" cannot mean an internet call. All
eight jurisdictions are now **computed** from declarative rules citing their own
Act, verified against each government's published lists. Fetching those lists
corrected a wrong assumption about NSW's Anzac Day rule — the four different
substitution rules across the states are exactly the kind of thing that is wrong
if you assume it. WA's King's Birthday is **not computable** (proclaimed
annually), so it generates with `needs_confirmation` and a "check the gazette"
column rather than pretending.

A hand-edited row is protected by a **trigger**, not by service code, and the
latch cannot be cleared by writing `false` to it — that write is itself an
outside update, so it re-latches. Optional sync exists, off by default and
file-first, and it only ever *creates* rows for dates no rule produces, so a CSV
can never argue with the statute.

### The governance module — and a statutory record that cannot be quietly rewritten

The Council Meeting Management System, phases 1–3: migrations 0203–0206, thirteen
API files, five staff screens, 251 assertions.

Its central discipline is that it **reuses rather than duplicates** — no user
table (author, reviewer, authoriser and action owner are employees), no approver
table (an approval names a *requirement*, answered from the position register
beside the existing leave and timesheet delegations), and `councillor` points at
`customer` rather than copying it.

**Three SQL views are the only definition of "public"**. Every unauthenticated
endpoint reads through them; there is no `is_confidential = false` predicate
anywhere in a service, and triggers cascade a later confidentiality change
downstream in the same transaction, including un-publishing a decision already in
the register.

The defect that mattered most was found by driving the finished screens: **a
published minute could be silently rewritten and the public saw the change**, with
no publication record and no way to re-publish. For a statutory record that is the
exact state-of-council risk the module exists to remove. It is fixed
*structurally* — `body` is the working copy, `published_body` is the only thing
the public view reads and the only column the publisher writes — so the guarantee
holds because of the shape of the data, not because a service remembered to
check. Confirmed minutes are final, and the refusal states what a council
actually does instead: correct it by resolution at a subsequent meeting.

### Four hardening passes, and what they found

Offensive, privacy/retention, adversarial verification, then a fix wave — over
code most of which had been written by separate agents that never saw each
other's work. New suite `db/offsectest.js`, 155 assertions.

- **`migration.run` was a skeleton key to System Administrator.** Seventeen
  loaders write registers; one writes the security model. Proven end to end as a
  user holding `finance.view + migration.run` and nothing else: a CSV row created
  a System Administrator and the credentials endpoint handed back its one-time
  password, and a second row **rewrote the real administrator's email** — the
  address that recovers that account. `revert` then deletes those accounts,
  making the same permission an account-deletion primitive. Fixed with a
  per-loader permission enforced on every route including dry runs.
- **An SSRF whose reply landed in a payroll register.** The holiday sync followed
  redirects behind a string test. A loopback address was reached and its response
  body was written into `property.public_holiday` — an injection channel into the
  table payroll reads at 2.5×. Now re-validated at every hop, with the body read
  incrementally against a cap (the old code buffered the whole response *then*
  measured it, so a 10 GB answer was an out-of-memory rather than a rejection).
- **Closed-session debate was being sent to an external language model.** Minute
  drafting selected every resolved item with no confidentiality filter and posted
  its verbatim debate to Anthropic. Confidential items are now never sent,
  whatever the caller holds: *a permission decides who inside a council may read a
  closed item; it cannot consent on the council's behalf to sending it outside.*
  Separately, closed-session transcripts were readable without
  `governance.confidential`, and an empty search returned the whole transcript.
- **The migration ledger was a permanent shadow copy of the resident register.**
  `import_row.raw` held every row of every load as jsonb, indefinitely, outside
  every access control that protects the real tables. Retention is now 30 days
  for applied rows and 90 for error rows — the one verdict a human still has to
  read — keeping natural key, verdict, action and target. A redacted batch cannot
  be reverted, and says so.
- **Housekeeping could stop for ever, silently.** A `DATABASE_URL`-only
  deployment named no council, so the list the job worker and the maintenance
  sweep iterate came back empty: the API answered every request and reported
  healthy while doing **no background work at all** — loads stuck at `queued`,
  sweeps never running. The council is now *derived* from `platform.council`,
  never invented, because that code keys the encryption of every stored secret;
  two councils in one database refuses to guess.
- **The demo seed had expired**, and this is the one a council would have hit on
  day one: financial years stopped at 2025/26 and it is September 2026, so a demo
  install got three readiness failures and **could not levy rates**. The years are
  now generated relative to the install date. The quarterly CPI series had the
  same disease — a 2028 payment would have been indexed at a 2026 figure and
  quietly under-collected.

Two more worth keeping in view because of what they say about testing. Making the
seed relative exposed hard-coded dates in **seven suites that had been passing for
the wrong reason** — `financetest`'s year-end close had always collided with later
undated postings, masked because "today" used to fall outside every seeded year,
so those journals were landing with no year and no period at all. And a
brand-colour check that knew only the *shipped* teal family missed 43 literals
pasted from Tailwind; it was replaced with **hue reservation** — any literal
within ±10° of the brand's hue and above 4% chroma must be a token — and the
classifier is itself run over 20 offenders (all caught) and 29 semantic values
(none refused), so moving the band fails the gate rather than shipping.

### The resident app starts at boot with everything else

It was the last piece that did not. `Install-Service.bat` now registers **three**
things that start at system startup — `LGERP API`, `LGERP Web` and
`LGERP Resident App` — and `Uninstall-Service.bat` removes all three.

**They are scheduled tasks, not Windows services, and that changed after this
was first written.** The original implementation used the npm package
`node-windows`, which vendors `winsw.exe`, `sudo.exe` and `Sudowin.Common.dll`
into the archive; a customer downloaded LGERP.zip and Windows Defender
classified it as `Trojan:Win32/MalUri.A!cl` (Severe) and deleted it. The package
now ships no Windows executables at all and the boot-time install is built on
`schtasks.exe`, which is already part of Windows. What that costs — no entry in
`services.msc`, no dependency on the PostgreSQL service — is set out in
`SERVICE.md`.

This mattered more than its size. The resident-facing half of the product was a
console window somebody had to remember to reopen after every reboot, patch
Tuesday or power cut, and when they forgot **nothing looked wrong**: staff signed
in, the API answered, `/health` was green, and residents simply could not reach
the app until a person noticed.

The resident server now reads brand configuration and the council's name, so the
service has to be given the same environment the launcher gives it — and the
launcher deliberately does **not** dot-source `local-config.ps1`, because that
file holds `DATABASE_URL` and a static file server that answers the public has no
business holding the council's database password. So the service reads
`local-brand.ps1` instead, and reads it through an **allowlist rather than a
pass-through**: eight named, non-secret variables get through and everything else
is dropped and named in the install window. `local-brand.ps1` is a file people
edit in Notepad; sooner or later somebody pastes a `DATABASE_URL` line into it or
copies `local-config.ps1` over the top of it as a shortcut, and with an allowlist
the worst outcome is a line that does nothing.

### An upgrade path with a rollback that is actually a rollback

The upgrade was "uninstall → extract → Setup → reinstall, and keep the old
folder". Keeping the old folder is not a rollback. **Migrations here are
forward-only** — `db/run.js` applies `db/migrations/*.sql` in filename order,
records each in `public.schema_migrations`, and has no `down` files, no `revert`
command and nothing that removes a recorded migration (`run.js reset` drops every
schema and rebuilds it empty; that is destruction). So the old folder rolls back
the code and leaves the new build's schema sitting in the live database.

A real rollback is **restore the pre-upgrade dump and run the old code against
it, together** — which is only possible if a dump was taken before the migrations
ran. So `Upgrade.bat` takes one itself and **stops, having changed nothing, if it
cannot**. It also verifies the package against `vendor-manifest.json`, carries the
council's settings and branding across, removes the boot-time tasks from the
*old* folder (a scheduled task records the full path of the script it runs, and
so did the Windows services earlier builds used — `Uninstall-Service.bat`
removes both), writes
`upgrade-state.json` *before* migrating, and finishes by proving the new build is
what answers `/health` and that `schema_migrations` has as many rows as
`db/migrations` has files. `Rollback.bat` reads that record and does both halves.

**The keyring survives all of it, and that is checked rather than assumed.** The
key that decrypts the mail password, the SSO secret, the AI key, every staff
authenticator seed and every encrypted attachment lives at
`%PROGRAMDATA%\LGERP\secret-keyring.json` — outside the install folder precisely
so an extract-over-the-top cannot destroy it. Neither script writes to, moves or
deletes it. `Upgrade.bat` **refuses to run** if somebody has moved it inside an
install folder, because that is the one arrangement an upgrade destroys silently,
and the symptom would be email and single sign-on failing weeks later, long after
the folder left anybody's recycle bin.

The council-facing procedure, with every failure branch written out, is
`UPDATE-AND-VERIFY.txt`.

### Still true from earlier passes

- **The resident app is a real, installable PWA.** Manifest, service worker and
  icons, injected at serve time and never written into `dist` (which
  `expo export` rewrites). The worker's first rule is that **`/api` is never
  cached** — a cached resident record served from a phone would break the privacy
  model the product rests on — and the gate fails if anyone loosens it.
- **There is a secure front door.** `Start-Secure.bat` binds all three servers to
  localhost and puts a dependency-free TLS reverse proxy in front, with two
  hostnames on one proxy so staff and resident code never share a `localStorage`
  jar. `TRUST_PROXY` and the loopback binding are set together and nowhere else,
  and the gate checks plain `Start.bat` sets neither.
- **The system says when it is broken.** Rotating file logs with a scrubber that
  fails *closed*; a watchdog with eight checks including backup freshness; one
  digest email per tick rather than one per check; a recovery notice; and — since
  an alert about email failing, sent by email, is a joke — every alert recorded
  with whether it was delivered, and a System Health screen that needs no mail
  server and no internet.
- **Setup needs no internet.** Production dependency trees are vendored into the
  zip and checked against `vendor-manifest.json` before Setup touches a database,
  so the software a council runs is byte-for-byte the software that passed the
  gate.
- **A clean install has no demonstration data.** Fenced in the SQL itself, so a
  list cannot go stale, and verified by snapshotting row counts across all tables
  before and after.
- **SSO, MFA, resident erasure and the accessibility remediation** all landed
  earlier and are unchanged. Detail in `claude/lgerp-go-live-pass.md` and
  `ACCESSIBILITY.md`.

---

## Checked again on 26 October 2026, on a CLEAN install

The whole menu was opened against an install carrying **no demonstration data at
all**, which is the install a council goes live on and is not the one this
product normally measures: 303 destinations in the menu, **295 measured, 0
unreachable, 0 screens that failed to come up, 0 clipped regions**. Empty
registers, dashboards with nothing to count and charts with no rows all behave.
`LGERP_SWEEP_CLEAN=1 node db/shot-sweep.mjs` runs it again.

Two things that run made visible, both now closed: eighteen register cells were
shortened with no way to read the rest, and ten of this repo's own browser walks
typed a new password the policy refuses, so on a clean install they never got
past the change-password screen and reported an empty menu rather than failing.

The route ratchet closed on 24 October: every HTTP route this product registers
is named by at least one suite in `db/`, and both budgets are 0.

Item 1 below is unchanged and is still the first thing to do.

## Open — ranked

### 1. Nobody has ever run the install scripts

**This is the single largest untested surface in the product, and it is how every
council installs.** Thirteen PowerShell scripts, **2,847 lines**, plus fourteen
`.bat` launchers: Setup, the certificate helper, the network configuration, the
secure launcher, backup, restore, and now upgrade and rollback. They have been
**reviewed and balance-checked only — there is no PowerShell in the environment
they were written in**, so not one of them has ever been parsed by PowerShell,
let alone executed.

The release gate is honest about this rather than quiet: it checks every
here-string is closed, it attempts a real parse with `pwsh` when a machine has
one, and when there is none it **prints that the check was skipped** — because a
check that skips silently reads as a tick.

A single unbalanced brace in `setup-windows.ps1` is a council that cannot install
at all, in a window that then closes. The precedent is not hypothetical: a
duplicate `const port` once shipped in a green build and the resident app would
not start, because launchers are the one class of file nothing compiles and no
suite executes.

**What to do before the pilot, in this order and on a real Windows box:**

1. Parse all thirteen — run the gate on a machine with PowerShell, or
   `Get-ChildItem *.ps1 | ForEach-Object { [System.Management.Automation.Language.Parser]::ParseFile(...) }`.
   This costs minutes and removes the whole "it will not even start" class.
2. Run **Setup** on a clean Windows VM, both `-Clean` and `-Demo`.
3. Run **Start**, **Start-Resident-App**, **Install-Service** (as administrator),
   reboot, and confirm all three scheduled tasks come back. Check them in Task
   Scheduler, not in `services.msc` — they are tasks, and `SERVICE.md` says why.
   Also confirm `Uninstall-Service.bat` removes them, and that upgrading a PC
   that has the OLD node-windows *services* on it removes those too.
4. Run **Backup**, then **Restore into a scratch database** — a backup nobody has
   restored is a hope, not a plan.
5. Run **Upgrade** from a previous zip into this one, and then **Rollback** from
   it. Rehearse the rollback on the pilot's own data before you need it; that is
   the only way to find out whether the pilot's PostgreSQL, permissions and
   folder layout let it work.
6. Run **Configure-Network** and the **certificate helper**, on the council's own
   certificate.

Until that is done, treat every install-path statement in this document as a
design claim, not a tested one.

### 2. The shipped `gloria` credential forces a password change (**closed**)

This was an open decision. It is settled, and it is settled in the product rather
than in a handover step somebody has to remember to witness. It keeps its number
here so that every reference to items 3 to 9 below still points at what it always
pointed at.

**On a real council install** (Setup option 2, "real council use"), the first
sign-in as `gloria` with the password printed in this product's documentation
reaches the change-password screen and nothing else. It is not the web app being
polite: `must_change_password` is enforced by `AuthGuard`, so a session holding
that flag reaches exactly three endpoints, `POST /api/auth/change-password`,
`GET /api/auth/me` and `POST /api/auth/logout`, and everything else answers 403
with "You must change your password before you can use the system." `curl` gets
the same answer the browser does. The password policy then closes the other end:
`lgerp` is five characters against a floor of eight and is on the blocked
organisation-word list, so the published password cannot be chosen again on the
way out.

**On a demonstration install** (Setup option 1) nothing changes: `gloria` /
`lgerp` signs in and works. That is deliberate and it is not a weaker version of
the same install. An evaluation is meant to be two words typed off the page with
every screen full of data, the documentation has to stay true, and all 43
self-test suites sign in with that account. Choosing the demonstration profile
for a real council is not a quiet way around this either, because it also loads
ten invented Armidale properties and their invented ratepayers into the register.

**How the two are told apart.** Seed `0082_first_run_administrator.sql` clears
the flag inside a `-- @demo-begin` fence, and `node run.js seed --clean` strips
every fenced region before the file runs. So the clean install is the ABSENCE of
a step rather than the presence of one, which is not something an installer can
skip. Databases that already exist are reached by migration
`0250_shipped_credential_must_change.sql`, which sets the flag on that one
account **and only while the password is still the published one**, so a council
that changed it months ago is not signed out of their own system for no reason.

**What a person sees.** Setup says, before it finishes, that the first sign-in
will ask for a new password and to have somebody ready to write it down safely.
The change-password screen then says why: this is a published credential, not a
fault and not an expired password.

**What has not changed.** The account is still fully privileged and it is still
the flagged break-glass administrator that stops a misconfigured identity
provider locking a council out. The go-live checklist still reports it as
enabled, and still says to create a named administrator and stand this one down
once there is one, because an action taken as `gloria` has nobody's name on it.

### 3. A cutover has no bulk path for documents or attachments

Seventeen loaders cover the registers. They do not cover the **documents** — the
scanned DAs, the certificates, the correspondence, the photographs attached to
years of service requests. There is also **no service-request history import**,
no wizard step for permits and DAs, and reserves, investments, borrowings, grants
and budgets are still entered by hand. `.xlsx` is deliberately not read (it would
mean an offline dependency); councils get "Excel → Save As → CSV UTF-8", stated
on every step.

For a pilot this is the item most likely to be discovered *during* the cutover
weekend, which is the worst possible time. Decide up front what the pilot council
is bringing across and what stays in the legacy system as a read-only archive,
and put that in writing before the first load.

### 4. Retention windows are defensible defaults, not a records manager's decision (**decision**)

The machinery is built, the personal-data census is derived rather than assumed
(four mechanical rules, **106 tables**, and anything unclassified fails the
build), and the statutory keeps are stated with a basis each. The **numbers** are
not ours to set:

- the retention period per record class, from the council's own disposal
  authority;
- what counts as "activity" that restarts the clock;
- who holds the delegation to authorise a disposal under the State Records Act,
  and whether that is the same person who may approve a privacy erasure;
- whether a disposal must also be entered in the council's disposal register;
- whether residents are notified before disposal;
- whether the uploaded load **file** is itself a record with its own retention —
  if so, `MIGRATION_LEDGER_RETENTION_DAYS` goes up, or to zero;
- whether a former councillor's contact details should be cleared at all, or only
  after a stated period.

`/api/privacy/retention/candidates` will list what is due and **deliberately
refuses to act**. Until a records manager signs the numbers, leave it that way.

### 5. Encryption at rest is optional and off by default (**decision**)

This used to read "there is no encryption at rest". That is no longer true. The
five stored credentials are sealed with AES-256-GCM, and **attachment bytes can
be** — same keyring, same AEAD, a 45-byte binary envelope so a 3 MB photo is not
base64'd into a 4 MB one, and an AAD binding each file to its own row, so
ciphertext copied between records refuses to decrypt. Rotation keeps the previous
key so nothing becomes unreadable at the moment of rotation. A wrong or missing
key fails closed and loudly, naming the key and the remedy, never silently.

**Attachment encryption is off by default, and that is a deliberate choice, not
an oversight.** Losing the keyring after it is switched on loses every
attachment, permanently — every resident photo, every certificate, every scanned
document. For a council that has not copied the key somewhere safe, that is a
worse outcome than an unencrypted backup.

Flipping that default is your decision, and it has an order to it: copy the
keyring somewhere that is **not** the backups folder, record where that copy is,
*then* set `ATTACHMENT_ENCRYPTION=on` and run the conversion sweep to zero. In
that order. `RUNBOOK` 7.2 and 8.1.

Three things that used to make that order impossible to follow are now in the
product, and they are worth having whichever way the default eventually goes.
`Backup.bat` names the keyring on every run, records its path and each key's
fingerprint in `last-backup.json`, and says plainly that it does not copy it and
must not. Setup writes `ATTACHMENT_ENCRYPTION` as a commented example with the
trade stated in one sentence beside it, and a line you add to `local-config.ps1`
by hand now survives a re-run of Setup instead of being deleted in silence. And
the go-live checklist carries an item for where the off-machine copy of the
keyring is, which is an attestation rather than a check and says so.

Two related gaps stay open and both are the council's: there is **no TDE and no
encrypted backups** — the PostgreSQL data directory and the fourteen dumps in
`.\backups` are plaintext, and the keyring is on the same machine, so a stolen
server or disk image is not defended; and there is **no HSM or key-management
service integration**, and the cryptographic policy itself (who holds the copy,
where, how rotation is authorised) is a document the council must write.

### 6. No screen reader has been used

`ACCESSIBILITY.md` is a real conformance report, and its limitations section is
the part to read: every "Supports" means *no failure was found by the methods
described*, and those methods were automated tooling and programmatic keyboard
testing — not NVDA, JAWS, VoiceOver, TalkBack, voice control or switch access.

Those methods catch a large share of WCAG failures but not the ones that matter
most to somebody actually using a screen reader: whether a live region interrupts
at the right moment, whether an editable grid reports row and column context
sensibly, whether a long form reads in a sensible order. A 273-screen ERP can be
technically correct and still read as an unbroken wall of speech.

Budget a day of NVDA on the staff registers and VoiceOver on the resident app
before a council relies on the report without qualification.

### 7. Two scale limits, both fine at pilot size and both real at council size

The load rig measured these; they are not projections.

- **The public register shares a process and a connection pool with the staff
  app.** Sixty anonymous clients reading the public meetings and decisions
  endpoints — 211 requests/second, every response a 200 — cut the signed-in
  council's throughput from **356 to 153 requests/second** and pushed the
  resident home screen's p95 from **127 ms to 826 ms**. What a council sees is
  the morning after a contentious meeting: staff screens go from a quarter of a
  second to nearly a second, nobody gets an error, and nothing in the product
  says why. The structural answer is an edge cache or a short TTL on a register
  that changes a few times a month, plus separating the public read path from the
  staff tier. That is architecture, not a patch.
- **The job queue's ceiling is arithmetic, and it is low** — exactly **2.5 jobs
  per second per instance**, independent of how fast the handler is. An AR
  dunning run of 20,000 notices takes over two hours on one instance, and
  everything queued behind it waits. The queue is *correct* (1,500 jobs, all with
  `attempts = 1`, no row ever handed to two workers); it is only slow. Raising
  `JOB_BATCH` or lowering `JOB_POLL_MS` is a one-line change that should be made
  with a bounded-concurrency handler in mind, which is why it is called out
  rather than done blind.

`SCALING.md` has the method, the numbers and the diagnostic order (in particular:
`pool_waiting > 0` with PostgreSQL mostly idle means the app tier is the
bottleneck, and adding connections will not help).

### 8. Outside connections: what is real, what is a connector, what is a seam

`MODULE-COVERAGE.md` is the file kept in step with the code, connection by
connection, and the release check refuses a build whose coverage record names a
different build. In short, as at build crm-2026-11-13b:

- **Single Touch Payroll: real, with production waiting on the ATO.** LGERP
  signs and sends the Phase 2 pay event and the finalisation declaration to the
  ATO over SBR, and stores the ATO's receipt or reasons. Production opens once
  BTC has passed the ATO's conformance testing and the council has notified the
  ATO. Until migration `0251` the product showed a green **Lodged** chip for a
  lodgement that never left the machine; that history is why this section exists.
- **SMS: real.** Texts go through MessageMedia or another HTTPS gateway the
  council names. With no provider, or in test mode, nothing is sent and the
  screens say so (migrations `0252` and `0352`).
- **Connectors (13b): Planning Portal outbound, fines enforcement referral, the
  Pet Registry, meeting speech to text.** The code that sends exists and is
  tested in the release check against a stand-in for each agency: it sends,
  records the agency's reference, retries a failure and shows a refusal. Each is
  off until the council enters the address and credential the agency gave it,
  and none has yet been certified against the agency's live service, which needs
  the council's own registration. While off, the screens behave as before.
  Transcription refuses to switch on until the council has confirmed the service
  keeps recordings in Australia.
- **Native app binaries: a seam.** The per-council manifests, identity, icons,
  asset pipeline, validator and build tooling are real. Producing and
  publishing the binaries needs Expo's build service and each council's own
  Apple and Google developer accounts. The resident PWA is what ships.

One more of the same shape, kept here rather than dropped, and not counted in the
five because it only reaches a council that already runs the system it plugs
into: **OpenText Content Manager capture has no tested adapter.** The capture
queue, the classification/container/access-control mapping, the retry and the
visible pending and failed states are built; the wire call is not, because there
is no instance to test against. `GET /api/governance/records/config` reports
`adapterAvailable: false` **with the reason**, and no capture row ever claims
`captured`. Councils running Content Manager, Objective or TechnologyOne are
served today by the EDRMS drop folder and the export, both of which are real.

**State all of this in the tender response**, in these words: a connector is
more than a seam and less than a proven integration, and a council reading a
feature list will assume a connector is proven unless it is told otherwise.

### 9. Smaller, but real

- **AI intake sends resident free text — usually including their address — to an
  external model** when a council switches it on. It is off by default and
  degrades cleanly to the on-device matcher, but it needs a line in the council's
  privacy statement and a note on the settings screen before anyone ticks the
  box. (Closed-session governance material is now structurally excluded from
  every external call, whatever the caller holds.)
- **`/metrics` is unauthenticated unless `METRICS_TOKEN` is set.**
  `Configure-Network.bat` generates one; a council that never runs it does not
  have one.
- **A pay run dated before the earliest `award_rule.effective_from` silently
  falls back to hard-coded constants** in the payroll service, citing no award
  clause. Pre-existing, and the readiness checklist does not cover it.
- **WA's King's Birthday needs a human.** It is proclaimed annually and is not
  computable; it generates flagged for gazette confirmation. Only relevant if a
  WA council is ever in scope.
- **A handful of status chips stay supplier-teal on a non-teal council** (Venue,
  Procurement, Appointments). They are composited with an alpha suffix, which
  needs a real hex, and a status must not move with the brand or it stops meaning
  a status. Moving them out of the brand's hue is a status-palette decision worth
  making.
- **API print stylesheets use `#888` for muted captions** (~3.5:1), in documents
  that go to a printer.
- **Several integrations fetch council-configured URLs unguarded** (GIS,
  AusPost, payment gateway, service-request webhooks). This is consistent with
  the codebase's stated doctrine that a council may point configuration at its
  own network, and it is reported rather than changed — but it is a doctrine
  worth re-examining now that one of the same shape turned out to be an SSRF into
  a payroll register.
- **`meta.sequence_generator` and `meta.next_ref` remain two numbering schemes**,
  and 175 hand-rolled inner tables still carry their own header tokens.

---

## Native apps: the question is now much smaller

**Recommendation: still not yet — and the reason has changed.**

Push notifications are **built and working as Web Push** — the same standard the
browsers implement, no app store, no Mac, no signing custodian, no loss of
same-day fixes, and it still ships in the zip. VAPID signing and RFC 8291
`aes128gcm` encryption are implemented against `node:crypto` alone, and the
encryption is asserted byte-for-byte against the RFC's own published test vector,
which is the only way to know it is right without a real push service.

**What a lock screen may say** was decided structurally rather than as a banned
word list. A notice addressed to one resident shows no staff-written text at all
— just the council, the category, and "Open the app to read it". Only a
broadcast, which by definition says the same sentence to everyone, may show its
own headline. "Your rates hardship application was declined" appearing on a lock
screen in front of someone's family is a real harm, and no send-time check can vet
free text.

Two silent defects fell out of building it. **The job queue's retry was completely
inert for every notification channel** — a failed attempt wrote `failed` to the
delivery row before rethrowing, so the retry found a non-queued row, decided it
was already handled, and completed the job successfully **without sending
anything**. Every configured retry ran and none did any work. And the fan-out
evaluated each recipient's contact expression twice.

### What Web Push still cannot do

- **iOS is the sharp edge.** Web Push works on iOS 16.4+ **only when the app has
  been added to the home screen** — not in a Safari tab. There is no way to detect
  that a resident is in Safari and never installed it, and Apple's flow is three
  taps behind a share sheet. A meaningful share of iPhone residents will never
  receive a push, and neither you nor they will know which.
- **No store presence.** A resident searching their council's name in the App
  Store finds nothing, and for a lot of people that is the difference between
  using it and not.
- No background sync on iOS Safari; no biometric unlock; no native-quality
  geolocation for "report where I'm standing".
- **HTTPS is load-bearing.** No front door means no service worker, so no push
  and no install prompt.

**The question has narrowed from "push" to "iOS reach and store
discoverability"** — a much smaller thing to buy a Mac for. There is also a
commercial decision underneath it that nobody has made: the resident app resolves
its API address at run time, which is why one build serves every council, and
**a store app cannot do that**. Either one app per council (one review and one
release cycle *each*) or one app with a council picker on first run. Settle that
before any code is written.

**Do first instead:** a one-time, dismissible card shown only to iOS Safari
visitors who are not already installed, explaining Add to Home Screen in one line
— then *measure* installed versus in-browser. Right now we are guessing at the
size of the only problem native solves.

---

## Suggested sequence from here

1. **Run the install path on real Windows** (open item 1). Everything else in
   this document assumes it works, and nothing has ever proved it. Parse first,
   then Setup, then the boot-time tasks and a reboot, then a backup/restore rehearsal, then
   an upgrade and a rollback.
2. **Decide whether attachment encryption goes on** (item 5). It is one sentence
   from you and it cannot be decided from here. The other credentials question,
   `gloria`, is no longer one of these: item 2 is closed, and a real council
   install now forces that password to be changed at the first sign-in, while a
   demonstration install keeps the published one so an evaluation still works
   straight off the page. Whichever way item 5 goes, make the off-machine copy
   of the keyring and record where it is; the go-live checklist asks for that
   now and the nightly backup names the file and its fingerprint every run.
3. **Agree what the pilot council is actually migrating** (item 3), in writing,
   before the first load. Documents are the part that has no path.
4. Stand the front door up on a real hostname with a real certificate — the PWA,
   push and SSO all depend on it.
5. Get the disposal-authority answers so retention-driven erasure can be switched
   on (item 4).
6. Book the screen-reader pass (item 6). It is the last thing between
   `ACCESSIBILITY.md` and a report a council can rely on without qualification.
7. Revisit native only if iPhone reach or store presence becomes a funded
   requirement.
