# LGERP — production runbook

How to deploy, operate and diagnose LGERP at council scale. `SCALING.md` explains
the architecture and what to build next; this is the operational companion: what
to set, what to watch, and what to do when a number goes the wrong way.

The reference workload throughout is **400 concurrent staff and 100,000
residents on one council database**.

---

## 1. Before the second instance goes up

A single machine running `Start.bat` needs none of this. The moment there is more
than one API instance, three things become mandatory.

| Setting | Why it is mandatory |
|---|---|
| `DOWNLOAD_TICKET_SECRET` — the **same** value on every instance | Download, print and export links are signed with it. Without it each process invents its own secret, so a link minted by node A fails verification on node B: roughly (N-1)/N of all downloads break, intermittently, with no error that points at the cause. |
| Load balancer health check → **`/ready`** (not `/health`) | `/health` is static and answers 200 even when the database is unreachable. Pointed at `/health`, a balancer keeps routing to a broken node and you lose a fraction of all traffic with nothing reporting an outage. |
| `PG_POOL_MAX` sized for the fleet, with **PgBouncer** in front of PostgreSQL | Real connections = instances × pool size × councils touched. Three nodes at the default 20 is already 60 before PgBouncer; PostgreSQL's default `max_connections` is 100. |

Also set `CORS_ORIGINS`, `METRICS_TOKEN` and either `TLS_CERT`/`TLS_KEY` or TLS
termination at the balancer, before the API is reachable beyond localhost.

---

## 2. Deployment shape

```
              ┌── CDN ──────────────┐   staff SPA (apps/web/dist)
              │                     │   resident PWA (apps/mobile/dist)
  browsers ───┤
              │   ┌─────────────┐   ┌──────────┐   ┌────────────┐
              └───┤ LB / WAF    ├───┤ API × N  ├───┤ PgBouncer  ├── PostgreSQL
                  │ rate limits │   │ stateless│   │ txn mode   │   (+ replicas)
                  └─────────────┘   └──────────┘   └────────────┘
```

- **The API is stateless.** Sessions are database-backed bearer tokens, so any
  instance can serve any request and no sticky sessions are needed.
- **The web apps are static.** Serve `apps/web/dist` and `apps/mobile/dist` from
  a CDN or a web server, not from the Node process.
- **Background work needs no extra infrastructure.** The job queue is
  `platform.job` in PostgreSQL, drained by every instance through
  `FOR UPDATE SKIP LOCKED`; periodic housekeeping is guarded by a PostgreSQL
  advisory lock so it runs once per tick across the fleet.
- **One database per council** is unchanged, and is the natural sharding
  boundary: councils can live on different database servers.

---

## 3. What to watch

`/metrics` (Prometheus) and `/metrics.json` (human-readable), both protected by
`METRICS_TOKEN`.

**The four that predict trouble, in the order you should look at them:**

| Metric | Healthy | What it means when it isn't |
|---|---|---|
| `lgerp_db_pool_waiting` | 0 | Requests are queueing for a database connection. No amount of query tuning helps until the pool is sized or PgBouncer is in front. **Look here first** — it explains most bad p99s. |
| `lgerp_http_duration_ms` p95 per route | see §5 | One route degrading is usually a missing index or a data-volume change. Everything degrading together is saturation — see §5. |
| `lgerp_jobs{status="queued"}` | small and flat | Growing means workers are not keeping up (or `JOB_WORKER=false` everywhere). `status="failed"` is the dead-letter queue: those need a human. |
| `lgerp_ai_breaker_state` | 0 (closed) | 2 (open) means the AI provider is failing and intake has fallen back to the on-device matcher. Residents still get a working form; check the provider and the key. |

Also worth alerting on: `lgerp_http_errors_total` rate, and `/ready` returning
503 on any instance.

**Inside PostgreSQL**, enable `pg_stat_statements` and watch total time by query,
plus replica lag if you add read replicas.

---

## 4. Capacity — measured, not asserted

Numbers from `db/loadtest.js` against a database loaded to council size (100,000
customers, 100,000 assessments, 250,000 service requests) on a **2-core**
container running the API *and* PostgreSQL together:

| Concurrent request streams | Throughput | `my requests` p95 | `customer register` p95 | pool queueing |
|---|---|---|---|---|
| 20 (5 staff, 15 resident) | 352 req/s | 123 ms | 83 ms | none |
| 40 (10 staff, 30 resident) | 367 req/s | 229 ms | 171 ms | peak 16 waiting, 98% of the run |
| 80 (20 staff, 60 resident) | 369 req/s | 523 ms | 290 ms | peak 56 waiting, all of the run |
| 160 (40 staff, 120 resident) | 375 req/s | 1,056 ms | 645 ms | peak 139 waiting, all of the run |

*(Re-measured 2026-09-05. The previous table on this page recorded ~165 req/s
flat, from 2026-08-31; the caching and query work done since, plus the fixes in
SCALING.md "What was fixed in this pass", account for the difference. Nothing
regressed.)*

Read that table as a shape, not as a target. **Throughput is flat at ~380 req/s
and latency rises linearly with concurrency** — the textbook signature of a
CPU-saturated system, which two shared cores at this volume is.

**Do not read "no requests waiting for a connection" out of an old run.** The
load test used to sample the pool once, after the run had stopped, which is
exactly when the pool is idle again — so it reported a healthy pool no matter how
saturated the run had been. Sampled during the run, the last column above is what
it actually looks like, while PostgreSQL has only two to four statements
executing. On this footprint the connections are held across a saturated event
loop, not across database work. See §5.1 below before enlarging the pool.

The knee is between twenty and forty concurrent in-flight requests — one per
connection, twenty connections. Twenty streams never queue; forty queue almost
continuously.

The useful consequence: **capacity scales with app-tier cores, and you can size
it arithmetically.** Measure your own peak request rate, divide by the per-node
throughput you measure on your own hardware, and add nodes. Then re-measure —
the point of `db/loadtest.js` is that these numbers come from your environment,
not from an assumption.

To reproduce:

```bash
createdb lgerp_loadtest
DATABASE_URL=postgres://…/lgerp_loadtest node db/run.js migrate
DATABASE_URL=postgres://…/lgerp_loadtest node db/run.js seed
DATABASE_URL=postgres://…/lgerp_loadtest node db/genroll.js 100000        # rating roll
DATABASE_URL=postgres://…/lgerp_loadtest node db/genresidents.js 100000 250000
# start the API against that database, then:
BASE=http://127.0.0.1:3000 STAFF=40 RESIDENTS=120 SECONDS=60 node db/loadtest.js
```

`STAFF` and `RESIDENTS` are **concurrent request streams, not seats**. Four
hundred staff logged in do not produce four hundred simultaneous requests —
people read the screen between clicks. Forty staff streams is already a busy
400-seat council.

`db/genroll.js` will not run twice against the same database (its property
numbers collide) — build the volume you want in one go, or drop and rebuild.

`db/loadtest.js` measures ordinary mixed traffic. For the specific bad mornings —
a cutover running while staff work, a published agenda hitting the public
register, a bulk queue drain, a half-hour soak — use `db/scaleload.js`, whose
header carries the recipes. `SCALING.md`, "What was measured", records what those
scenarios produced and what each result means.

---

## 5. Diagnosing a slow system

Work down this list; it is ordered by how often each turns out to be the cause.

1. **`lgerp_db_pool_waiting` above zero.** Requests are queueing for a
   connection — but that alone does not say *for what*. See §5.1; ask PostgreSQL
   before you enlarge the pool.
2. **One route slow, the rest fine.** A missing index or a query whose plan
   changed as data grew. `pg_stat_statements` will name it; `EXPLAIN (ANALYZE,
   BUFFERS)` will explain it. Watch for `OR` in a `WHERE` clause — PostgreSQL
   cannot use an index through one, and that single pattern was a 135ms-to-0.4ms
   fix on the resident request list. **Read the Planning Time line as well as the
   Execution one:** the same query later turned out to cost 0.4 ms to run and
   17–21 ms to *plan*, because a `UNION` inlined into a seven-way join pushed the
   planner past `from_collapse_limit`. A hot query whose execution is already fast
   can still be slow.
3. **Everything slow together, throughput flat.** Saturation. Add app-tier
   capacity; see §4.
4. **Slow only at a particular time.** A batch run (rates levy, EOFY, dunning)
   competing with interactive traffic. Move reporting to a read replica.
   Also check the **public** side: an agenda or a contentious decision landing on
   the public register drives anonymous traffic that shares this process and this
   pool with your staff. Measured, sixty anonymous register readers halved staff
   throughput and multiplied resident-app latency by six, with no errors anywhere.
5. **Slow for one council only.** That council's database — check its size,
   autovacuum, and whether a bulk import is running.
6. **Background work that has quietly stopped.** `lgerp_jobs{status="queued"}`
   growing means the workers are not keeping up: one worker drains at most
   `JOB_BATCH ÷ JOB_POLL_MS` jobs a second (2.5/s on the defaults), whatever the
   handler does. And if housekeeping seems not to be running at all, look for a
   sweep statement that is failing — the sweep is one transaction, so one broken
   statement used to cancel everything after it in silence (fixed 2026-09-05,
   proven in `db/hardeningtest.js` §18).

### 5.1 Is the pool the bottleneck, or the app tier?

`pool_waiting > 0` means requests are queueing for a connection. It does **not**
mean the database is busy. Ask it:

```sql
select count(*) filter (where state='active')      as executing,
       count(*)                                    as backends
  from pg_stat_activity where datname = current_database();
```

- **Executing is close to the pool size** → the database is the bottleneck.
  Indexes, plans, PgBouncer, read replicas, a bigger database host.
- **Executing is a handful while the pool is fully checked out** → the *app tier*
  is the bottleneck. Connections are being held across a saturated Node event
  loop, not across database work, and raising `PG_POOL_MAX` will not help. Add
  app-tier cores or instances.

The second is what a single-node pilot footprint looks like under load, and it is
what was measured here: 20/20 connections checked out with 2–4 statements
actually executing.

---

## 6. Routine operations

**Deploying a new build.** Migrations are additive and idempotent, so a rolling
deploy is safe: run `node db/run.js migrate` against the council database (after
a backup), then restart instances one at a time, checking `/ready` on each before
moving to the next. Confirm the build at `/health`.

**Rehearsing an upgrade before doing it for real.** Migrations are forward-only
and applied in place, so the state that decides whether an upgrade is safe is not
a fresh install — it is *your* database with your records in it. Restore a copy
under another name, then:

```
DATABASE_URL=…/copy node db/run.js migrate --upto NNNN   # the build you are on
DATABASE_URL=…/copy node db/run.js migrate               # everything since
DATABASE_URL=…/copy node db/run.js seed
```

`--upto` takes the four-digit number of the last file to apply. Look at the copy
before touching the live database: the counts on Administration → Disposal, a
file you know well, and `SELECT state, count(*) FROM disposal.record_sentence
GROUP BY 1` before and after — a record that has become `due` and was not is a
record the upgrade offered up. `db/upgradetest.js` runs this same sequence on a
throwaway database and asserts that nothing is lost, nothing is re-sentenced and
nothing becomes due; it does it with sample data, and yours is yours.

**Draining an instance.** It will stop accepting new work once `/ready` fails or
the balancer removes it; in-flight jobs it has claimed are reclaimed
automatically after `JOB_STALE_MS`.

**A stuck job queue.** `SELECT queue, status, count(*) FROM platform.job GROUP BY
1,2;` — `failed` rows are the dead-letter queue and carry `last_error`. Fix the
cause, then `UPDATE platform.job SET status='queued', attempts=0 WHERE id=…` to
retry.

**Emails not arriving.** Check `platform.job WHERE queue='email' AND
status='failed'`. A misconfigured mail server surfaces here rather than silently
succeeding — that is deliberate.

**A configuration change has not taken effect.** Role permissions, grid metadata,
council settings and the AI configuration are cached in each instance. Changes
made through the application invalidate that cache across the fleet within
`CACHE_SIGNAL_POLL_MS` (5s by default). A change made by **editing the database
directly** cannot be noticed that way — it takes effect after the namespace's TTL
(30–60s), or immediately if you bump it yourself:

```sql
UPDATE platform.cache_signal SET generation = generation + 1, bumped_at = now()
 WHERE namespace = 'ai_config';   -- or role | grid_meta | council | sr_types
```

**A resident reports seeing someone else's data.** This should be impossible —
every portal read is scoped to the signed-in resident's `customer_id`, caching
holds only council-level configuration and never resident data, and
`db/hardeningtest.js` §12 and `db/portaltest.js` both assert it. Treat any such
report as a serious incident, capture the exact request, and stop the release.

---

## 7. Backups and recovery

- Take a base backup plus continuous WAL archiving; **test the restore**, on a
  schedule, into a throwaway database. An untested backup is a hope.
- Attachments are stored in the database (`bytea`) **by default**, so they are
  inside the backup — convenient now, and the main reason database size grows
  quickly. **If you have set `ATTACHMENT_STORAGE`, that sentence is no longer
  true and one dump is no longer a whole backup: read 7.3 before your next
  restore, not after.** `Backup.bat` will tell you which of the two situations
  you are in, every run.
- **That backup contains every photograph, certificate and HR document in
  readable form** unless you turn on `ATTACHMENT_ENCRYPTION` — see 7.2. Whether
  you do or not, the backup files themselves need protecting: see 8.1.
- Migrations are additive, so rolling back a release is normally "redeploy the
  previous build" without touching the schema.

### 7.1 The one file a database backup does NOT contain

Five values in the database are credentials rather than data — the single
sign-on client secret, every staff member's authenticator seed, the outgoing
mail password and Microsoft Graph client secret, the AI provider key, and the
Web Push private key. Since build `secrets-at-rest`, all five are **encrypted at
rest**, and the key is deliberately **outside the database**. That is the whole
control: a key stored beside the ciphertext would protect nothing from the dump
it is sitting in, and `Backup.bat` writes fourteen unencrypted dumps into
`.\backups`.

The key lives in a small **keyring file**, created automatically the first time
the API needs one — no operator action, no prompt, nothing to invent:

| | Where |
|---|---|
| Windows | `%PROGRAMDATA%\LGERP\secret-keyring.json` (normally `C:\ProgramData\LGERP\`) |
| Linux / a developer machine | `~/.lgerp/secret-keyring.json` |
| Anywhere, if you say so | `LGERP_SECRET_KEY_FILE=<path>`, or the key itself in `LGERP_SECRET_KEY` |

It is **outside the program folder on purpose**, because the documented upgrade
path is "extract the new zip, run Setup, keep the old folder" — a key inside
`C:\LGERP` would be destroyed by the first upgrade, silently, and the symptom
would be email and single sign-on quietly failing a week later.

**Copy it somewhere safe, and somewhere OTHER than your database backups.** It
changes only when you rotate it, so this is a one-off job, not a nightly one.
Keeping it beside the dumps would undo the separation that makes the encryption
worth anything.

`Backup.bat` will not let you forget the file exists. Every run prints its path,
how many keys are in it, and each key's **fingerprint** (twelve hex characters
derived from the key, never any part of the key itself), and writes the same
details into `last-backup.json` beside the dumps. It deliberately does **not**
copy the keyring into the backup folder, and says so, for the reason in the
paragraph above. Those fingerprints are the same twelve characters
**Administration → Encryption & Storage** shows as "Key fingerprint", so after a
restore onto a new machine you can compare the two and know you have the right
keyring *before* you rely on it, rather than finding out from the first file that
will not open.

Write down where you put that copy, in the system as well as on paper: add
`$env:LGERP_KEYRING_BACKUP_LOCATION = 'the safe in the Records office'` to
`local-config.ps1` and restart. Setup writes a commented example of the line, and
it survives a re-run of Setup. Nothing reads the value except the go-live
checklist, which cannot see a safe or a USB stick and does not pretend to: the
item is your statement that the copy exists, and it says so in those words.

**If you restore a backup onto a different machine without it**, nothing is
bricked and nobody is locked out — but those five values cannot be read, and
each degrades honestly rather than silently: email reports "not set up", single
sign-on reports a configuration error, the AI intake falls back to its on-device
matcher, push stops, and an affected staff member's second factor **refuses**
(it does not wave them through) until an administrator resets it.
**Administration → System Users → Secrets** names exactly which of the five are
unreadable, so the answer takes two minutes instead of a fortnight.

**Rotating the key** (a laptop with a copy was stolen, say): the same screen has
a Rotate action. It mints a new key, keeps the old one so nothing already stored
becomes unreadable, and re-encrypts every protected value under the new one.
Back the file up again afterwards — it has changed.

### 7.2 Encrypting the attachments — and the risk you take on by doing it

Everything in 7.1 is about five credentials. This is about the other, much
larger thing in the backup: **every uploaded file** — resident photographs,
certificates of currency, employment contracts, WHS incident evidence, hardship
paperwork. By volume, those files are the council's personal-data holding.

Turn it on with one line in `local-config.ps1`, then restart:

    $env:ATTACHMENT_ENCRYPTION = 'on'

Setup writes that exact line into `local-config.ps1` for you, commented out, with
the trade stated beside it, so you can uncomment it rather than type it from
memory.

(There is no `.env` file in this product and nothing reads one: on Windows every
setting is an environment variable set by `local-config.ps1`. `SETTINGS-REFERENCE.txt`
lists them all and explains the translation.)

**This line used to disappear.** Re-running `Setup.bat` rewrites
`local-config.ps1` from scratch, and until recently it took `ATTACHMENT_ENCRYPTION`
with it, silently, along with `EDRMS_DROP_ROOTS`, `ATTACHMENT_DIR`,
`ATTACHMENT_STORAGE` and `LGERP_TEST_ALLOW_HOSTS`. Nothing failed at the time;
new uploads simply stopped being encrypted while everyone went on believing they
were. **Setup now carries those lines across.** It keeps every
`$env:NAME = 'value'` line it did not write itself, verbatim, and at the end of
the run it prints three lists: what it kept, what it has just changed back to its
own value (`DATABASE_URL`, `DEFAULT_COUNCIL` and `TENANT_REGISTRY` are always
Setup's own answers, never carried, because carrying them would point the new
install at the old database), and any line it could not move safely, printed in
full so you can paste it back. **Read that block when Setup finishes.** It only
appears when the file already existed.

New files are then encrypted with AES-256-GCM before they are stored, using the
**same keyring file as 7.1** — the one that is not in your database backup.
A stolen dump, a copied `.\backups` folder, or a restored database on somebody
else's laptop is then ciphertext.

#### Read this before you turn it on

**If you lose the keyring file, every encrypted attachment is gone. Not locked —
gone.** Nobody can reverse it, including us. That is a genuinely worse failure
than the one it prevents, for a council that has not made a copy of the key: the
five credentials in 7.1 can all be re-entered, and a photograph cannot. So the
order of operations is not optional:

1. Find the keyring file. 7.1 says where it is, and the last `Backup.bat` run
   printed the path and the fingerprints.
2. Copy it somewhere that is **not** the backup folder, not the LGERP folder, and
   not the same machine — a sealed envelope in the safe with the other
   credentials is a perfectly good answer for a single-site council.
3. Prove you can find that copy again. Write down where it is, in the same place
   you write down where the backups are, and record it in the system too:
   `$env:LGERP_KEYRING_BACKUP_LOCATION = '...'` in `local-config.ps1`. Until you
   do, the go-live checklist reports it, and once attachment encryption is on it
   reports it as a failure rather than a warning.
4. Only then set `ATTACHMENT_ENCRYPTION=on`.

When it is on, the API says so in its log at every start, names the key
fingerprint and the file, and repeats the warning. That line is not noise; it is
the only place the deal is stated.

#### Nothing is rewritten when you turn it on

Existing files are **not** migrated during the restart. Nothing is rewritten,
nothing is briefly unreadable, and there is no long upgrade window — a council
with 200 GB of photographs would otherwise be looking at hours of table rewrite
at exactly the wrong moment. Instead:

- new uploads are encrypted immediately;
- old files keep working, because the read path looks at each file rather than at
  the setting;
- you convert the history **afterwards, at your own pace**.

Converting is a bounded, repeatable job. `POST /api/admin/attachments/encrypt`
(administrator, `admin.users`) converts up to 200 files and tells you how many
are left; run it again until it reports nothing left. It is safe to stop, safe to
re-run, and every file is readable at every moment in between.
`GET /api/admin/attachments/encryption` shows how far it has got, per table, and
— importantly — whether anything is sealed under a key this server no longer has.

#### If a file will not open

You will see HTTP 503 and a message saying the file is intact and the key is what
is missing. That is the design: a wrong or absent key **fails loudly on the first
file**, rather than producing "some photos don't load". Restore the keyring file
from your copy, restart, and the files open again. Do not delete or re-upload
anything in the meantime, and do not run the conversion sweep hoping it will fix
it — the sweep deliberately **skips** files it cannot open and reports them,
because re-sealing an unreadable file would write encrypted rubbish over the only
copy.

#### Rotating the key does NOT re-key the attachments

The Rotate action re-encrypts the five credentials in one transaction, which is
five rows. Attachments are a different scale of operation: re-keying a million
files means reading and rewriting the council's entire byte volume. So rotation
leaves them alone, the **old key stays in the keyring**, and everything keeps
opening. To actually move them onto the new key, run the same conversion sweep
until it reports nothing left — over hours or days if need be. **Keep the old key
in the keyring file until it does.** The status page reaching zero pending is the
only thing that tells you the old key can be retired.

### 7.3 Moving attachments to a file server — and the backup you take on

**Everything in section 7 up to here rests on one property: attachments are
`bytea`, so one `pg_dump` is the whole backup and a row and its bytes can never
disagree.** This section is about deliberately giving that up, when to, and what
you own afterwards.

#### When a council should do this

Not for read speed. The argument is the backup:

| Scanned-document holding | Nightly `pg_dump` | 14-day rotation on disk |
|---|---|---|
| 5 GB (a pilot) | a couple of minutes | ~70 GB |
| 50 GB | tens of minutes | ~700 GB |
| **200 GB** (a real DA/certificate/correspondence migration) | **hours** | **~2.8 TB** |

Those are compressed custom-format dumps, and scanned TIFFs and JPEGs do not
compress — so the dump is roughly the size of the documents. A 200 GB holding
turns a backup that finished before anyone arrived into one that is still running
at 9am, and turns `.\backups` into nearly three terabytes of near-identical
copies of the same photographs. Restore time grows the same way, and so does
every base backup and every WAL segment. **That** is the reason to move them.

So: **decide before the bulk document import runs, not after.** Loading a
council's document history into the database and moving it out afterwards costs
one enormous `UPDATE` that rewrites every page and writes the whole lot to the
WAL a second time, on top of a dump that has already become the problem. Landing
it in the right place first costs nothing.

A council whose attachments are a few gigabytes of resident photos should leave
them in the database. It is genuinely the better engineering for that size.

#### How to move them

1. Set `ATTACHMENT_STORAGE` (`filesystem` with `ATTACHMENT_DIR`, or `object_store`
   with the S3 settings) in `local-config.ps1` and restart. New uploads go there
   immediately; nothing already stored moves, and nothing becomes unreadable.

   > **These are PowerShell lines in `local-config.ps1`, not a `.env` file.**
   > LGERP has no `.env` loader - no `dotenv`, no `@nestjs/config` - so a `.env`
   > file placed beside the server is read by nothing and reports no error. You
   > would believe the attachments had been relocated while every byte was still
   > in the database, and find out at a restore. Write them as:
   >
   >     $env:ATTACHMENT_STORAGE = 'filesystem'
   >     $env:ATTACHMENT_DIR = 'D:\lgerp-attachments'
   >
   > `Setup.bat` writes both out commented out, with the same warning beside
   > them, and **re-running Setup rewrites `local-config.ps1` from scratch and
   > removes anything you added**. Keep a copy of these lines outside the install
   > folder. The symptom of losing them is not an error at Setup: it is the next
   > nightly backup starting to fail because it no longer knows where the files
   > are. `SETTINGS-REFERENCE.txt` lists every setting and explains this.
2. **`GET /api/admin/attachments/storage`** shows how many files are still in the
   database. **`POST /api/admin/attachments/relocate`** (`{"direction":"external"}`)
   moves a batch; repeat until it says nothing is left. Both need the
   `admin.users` permission. There is no staff screen for these yet — same as the
   attachment encryption sweep in 7.2. It is bounded,
   repeatable, and safe to stop at any instant — every file is readable
   throughout, because each row records where its own bytes are and reads follow
   the row rather than the setting.
3. Run the consistency check. It should be clean.

Going back is the same operation in the other direction, and it works — a council
that tries a share and abandons it is not stranded on it.

Two rules that are easy to get wrong:

- **Leave `ATTACHMENT_DIR` set after moving to a bucket.** Reads follow the row,
  so files left on the old share are still reached through that setting. Remove
  it and those rows become unreadable, with the files perfectly intact on a disk
  the server has been told to forget.
- **A file share must be shared storage** (NFS, a mounted volume) if you run more
  than one API instance, or one instance will not find what another wrote.

The list **thumbnails stay in the database in every mode**, on purpose. They are
read on every render of every list card, they are capped at 64 KB by a constraint,
and moving them would turn one query into that query plus six round trips to the
share — on the mobile path, which is the one that matters most.

#### What you take on the moment you do this

**You now have two things to back up, and nothing in PostgreSQL will notice when
they disagree.** Concretely:

- **`Backup.bat` is no longer the whole backup.** It now says so. If the
  attachment store is a folder this machine can reach, it mirrors it into
  `.\backups\attachments` and records the backup as complete. If it cannot
  (object storage, or a share this machine cannot see) **the run fails with exit
  code 2** — the dump is still written and kept, but a scheduled task will report
  failure rather than going green every night while backing up half the data.
  Once you have arranged to back the store up another way, run it with
  `-AcceptIncomplete`; that acknowledgement is recorded with the backup.
- **The mirror is one copy, not a rotation.** The dumps rotate fourteen deep; the
  attachment mirror matches the newest dump only. Restoring last Tuesday's dump
  against it gives you rows pointing at files deleted since. If you need
  attachments recoverable to an arbitrary point in time, that is snapshotting or
  object versioning **on the store itself** — and it is part of the price.
- **`Restore.bat` is no longer the whole restore.** It asks the restored database
  whether it expects files it does not contain, offers to put back the
  `attachments` folder beside the dump, and **exits 2 if they are still
  outstanding.** "The database is restored" and "the council has its documents"
  are now two different sentences.
- **A test restore SHARES THE LIVE STORE.** `Restore.bat -Into lgerp_restore_test`
  gives you a scratch database that does not reference anything uploaded since
  that backup. Run a consistency check against it and it will call the LIVE
  council's photographs orphans. **Never run a clean-up, a relocation or a
  deletion against a test restore.** The script refuses to touch the store for
  `-Into` for exactly this reason.
- **The store is now a runtime dependency.** When it is unreachable, no photo,
  certificate or document opens. `/ready` reports it by name (set
  `READY_REQUIRE_ATTACHMENT_STORE=true` if you would rather the instance leave
  the load balancer's rotation — bear in mind every instance shares the store, so
  that turns "photographs are unavailable" into "the council has no system").
  **Administration → System Health** carries an *Attachment store* check that goes
  red and emails, which is what actually gets it fixed.

#### The consistency check, and what each finding means

`POST /api/admin/attachments/storage/check` (and `GET .../storage/check` reads
back the last result without re-running it). It stats or HEADs each file — it
never downloads one — so it is cheap enough to run nightly on a hundred thousand
files. Three findings, three different answers:

| Finding | What it is | What to do |
|---|---|---|
| **missing** | A row says its file is on the store; it is not there. | Data loss. Restore the store from the copy that matches this database. Only delete the row once you are sure, because for a resident-uploaded photo that row is the only record it existed. |
| **orphan** | A file is on the store; no row points at it. | Usually an interrupted relocation. **Do not delete it** unless this database is the only one using the store (see the test-restore trap above). It can also be a file a privacy erasure was meant to destroy while the store was unreachable — check the erasure register first. |
| **mismatch** | The file is there and is the wrong size. | Truncation, usually a disk that filled mid-write. The file will not open. Restore it from the store's own backup. |

If the store cannot be reached, the check says **unreachable** and reports zero
missing files. That distinction is deliberate: "I could not ask" and "they are
gone" must never look the same.

#### Encryption keeps working, in every mode

`ATTACHMENT_ENCRYPTION` seals bytes **before** the storage driver is chosen, so
what lands on a share or in a bucket is ciphertext — which matters more there
than in the database, because those bytes sit outside the database's permissions
entirely and are readable by anyone who can list the directory or holds the
bucket credentials. The re-keying sweep (7.2) reaches external files too. The
relocation deliberately does **not** decrypt: it moves the sealed envelope
verbatim, so files can be moved even while a key is missing, and moving a file
never changes whether it is encrypted.

---

### 7.4 Encrypted backups, restore tests, and the disaster recovery plan

The plan, with the 24 hour RPO and 8 hour RTO, is `docs/LGERP-disaster-recovery.md`. In short:

- `Backup.bat -Encrypt`, or `$env:LGERP_BACKUP_ENCRYPT = '1'` in `local-config.ps1`, encrypts each dump with AES-256-GCM from the keyring in 7.1. Restore.bat opens an encrypted dump itself. Without the keyring an encrypted dump cannot be opened, which is the point and the risk: keep the keyring copy from 7.1.
- `Restore-Test.bat` restores the newest backup into a scratch database, compares it with the live one, drops it and records the result on System Health. Schedule it quarterly; System Health says when one is due.
- The yearly recovery onto another machine is recorded by hand on System Health, Restore tests.
- System Health, Exit export, writes all of the council's data as CSV and files for the day it leaves.

### 7.4a A one hour recovery point: continuous archiving (ML-43)

The nightly backup is a whole copy of the database, so on its own a failure can
lose up to a day of work. Continuous archiving narrows that to minutes: the
database copies every completed write-ahead log segment to the backup store as
soon as it fills, or after five minutes at most, and a restore replays them on
top of the last base backup to any moment you choose.

Switching it on (database server, as root, once):

    deploy/lgerp-wal-archiving.sh enable        # asks before restarting PostgreSQL
    deploy/lgerp-wal-archiving.sh basebackup    # the first base backup

Then from cron:

    15 2 * * 0  /opt/lgerp/deploy/lgerp-wal-archiving.sh basebackup   # weekly
    45 3 * * *  /opt/lgerp/deploy/lgerp-wal-archiving.sh prune 35     # daily

System Health, Restore tests, now says whether archiving is on, when it last
archived a segment and whether the last attempt failed. The objective is met
only when archiving is on, archive_timeout is an hour or less, the last segment
went within the hour and nothing has failed since. The nightly backup carries
on as before: it is the copy you take off site.

Restoring to a point in time (into a scratch server first, always):

1. Stop PostgreSQL on the target. Move its data directory aside.
2. Unpack the newest base backup taken BEFORE the moment you want:
   `tar -xzf base.tar.gz -C <data directory>` (and `pg_wal.tar.gz` if present).
3. In `postgresql.auto.conf` set
   `restore_command = 'cp /mnt/lgerp-backups/wal/%f %p'` and
   `recovery_target_time = '2026-11-13 10:42:00+11'`, then create an empty
   file `recovery.signal` in the data directory.
4. Start PostgreSQL. It replays the segments and stops at the target time.
   Check the data, then run `SELECT pg_wal_replay_resume();` to open it.
5. Record the restore on System Health, Restore tests, with the backup age as
   the minutes between the target time and the failure.

The secret keyring (7.1) is still needed after a restore, exactly as with a
nightly dump.

### 7.5 Test and training environments, refreshed at the right point in the year

`Setup-Test.bat` and `Setup-Training.bat` build two non-production installs beside production, each with its own database and ports (test 3100 and 5273, training 3200 and 5373). Neither can send anything to anybody. `Refresh-Test.bat` and `Refresh-Training.bat` copy production into them, and `-Point YearEnd`, `-Point RateStrike` or `-Point Revaluation` records which moment the copy is of, so its band says so. The full description is `docs/LGERP-environments.md`.

## 8. Security settings that are not on by default

| Setting | Turn it on when |
|---|---|
| `CORS_ORIGINS` | Always, before the API is reachable beyond localhost. |
| `METRICS_TOKEN` | Same. Route names and queue depths are reconnaissance. |
| `TLS_CERT`/`TLS_KEY`, or TLS at the balancer | Always. |
| `TRUST_PROXY` | Only when genuinely behind a trusted proxy — otherwise clients can spoof `X-Forwarded-For` and evade rate limits. |
| `ALLOW_PRIVATE_URL_FETCH` | Only if the knowledge base must pull from your own intranet. It disables the guard that stops a staff-supplied URL reaching internal services. |
| `LGERP_SECRET_KEY` / `LGERP_SECRET_KEY_FILE` | Only if you run more than one API instance, or you have somewhere proper to keep a secret. Every instance must end up with the SAME key, or each will be unable to read what the others stored. A single machine needs neither — see 7.1. |
| `ATTACHMENT_ENCRYPTION` | When you have made, and can find, a copy of the keyring file that is kept away from the backups. Then always. See 7.2 — including what it costs you if the key is lost. |

### Password rules

There is one rule for staff and residents alike, and it is set in
**Administration → System Users → Sign-in policy**: a **minimum length**
(8 by default, raise it to 12 or 14 if your ISMS says so — it cannot be set
lower) and a **reuse depth** (5 by default). Beyond that the system blocks the
passwords attackers try first, decorated versions of them, keyboard runs,
repeats, and anything built from the person's own name or the council's.

Two things it deliberately does **not** do, both on the current NIST SP 800-63B
advice, and both worth being able to explain to an auditor:

- **No forced composition.** Requiring a capital, a digit and a symbol produces
  `Password1!`, not a better password. Length is what is asked for instead.
- **No expiry.** Nothing makes anyone change a password on a timer, because that
  produces `Autumn2026!` followed by `Summer2027!` and a workforce that writes
  them down. The DATE each password was set is recorded (System Users →
  "Password set") so you can still report on age; nothing acts on it.

On upgrade, **nobody is locked out**: existing passwords keep working and the
new rules apply the next time each one is changed. Accounts that have not yet
done so show as "before the rules", and one button on that screen asks all of
them to choose a new password at their next sign-in when you are ready.

There is one exception and it is deliberate. If the shipped `gloria` account is
still on the published password `lgerp`, this build asks for a new one at the
next sign-in and will not let that account do anything else until it has one.
That is not expiry and it has nothing to do with the age of the password: it is
because that particular password is printed in the documentation. Any account
whose password has been changed, `gloria` included, is untouched. Section 10 has
the mechanism and what an operator sees.

### 8.1 What LGERP cannot do for you: the three things the council owns

Application-level encryption covers exactly one threat, and it is worth being
blunt about the edges rather than letting a certificate of comfort form around
them. LGERP encrypts the CONTENTS of attachments and of five credentials. It
does not, and cannot, encrypt the machine those things live on. Three controls
sit with the council's IT, and without them the application's encryption is a
smaller thing than it looks.

**1. Full-disk encryption on the database server.** This is the one that matters
most, and it is the one LGERP genuinely cannot substitute for. The keyring file
sits on the same machine as the database. A stolen *backup file* is therefore
protected by `ATTACHMENT_ENCRYPTION`; a stolen *server*, or an image of its
system disk, is not — the thief has the ciphertext and the key, because they
have the whole computer. Full-disk encryption is what closes that.

- Windows Server / Windows 10-11 Pro: **BitLocker** on the volume holding the
  PostgreSQL data directory (normally `C:`), with the recovery key escrowed in
  Active Directory or printed and put in the safe — not saved to the same disk.
- Linux: **LUKS** on the filesystem holding `/var/lib/postgresql`.
- Either way, a machine that is left powered on and unlocked is not protected by
  this. It defends theft and disposal, which is what actually happens.
- **Decommissioning is part of it.** A council disposing of a server or a disk
  must wipe or destroy it. Full-disk encryption makes that survivable if the step
  is missed; nothing else does.

**2. The backup location must be encrypted, and it is not by default.**
`Backup.bat` writes plain `pg_dump` files into `.ackups` and keeps fourteen of
them. That folder is the single most portable copy of the council's entire
records holding.

- Put it on a BitLocker-protected volume, or on a share whose storage is
  encrypted, and restrict NTFS permissions to the service account and the
  administrators who need it — not "Everyone", and not a folder that is
  incidentally inside a synced cloud drive.
- Off-site copies (tape, a cloud bucket, a consultant's laptop for a data load)
  must be encrypted **in transit and at rest**, and that is a contract term as
  much as a technical setting.
- If you send a dump to a supplier for support, treat it as a disclosure of every
  resident record in it, because that is what it is.

**3. Where the keyring lives, relative to those two.** The rule has one sentence:
**the key must not travel with the ciphertext.**

| | Keep it | Do not keep it |
|---|---|---|
| The keyring file itself | On the server, at `%PROGRAMDATA%\LGERP\` — protected by the server's full-disk encryption | Inside `C:\LGERP` (an upgrade replaces that folder) |
| Your copy of it | In the safe, in the password manager, or in the same place as the domain administrator credentials | In `.\backups`, on the backup tape, or in the same cloud folder as the dumps |
| A second copy | Anywhere the first copy is not, if losing one would end the council | Emailed to anybody |

If the keyring copy and the backup copy end up in the same box, in the same
bucket or in the same envelope, the encryption has been undone by filing — and
that failure looks like nothing at all until the day it matters.

**Who signs off.** These three are IT-manager decisions with a budget and a
schedule attached, not settings in this product. The place to record that they
have been done is the council's ISMS: see `ISO27001.md` A.8.24 (cryptography),
A.5.33 (protection of records), A.8.13 (backup) and A.7 (physical controls).

---

# 9. Secure (https) access for a single-council install

Everything above is written for a fleet of API instances behind a load balancer.
This section is for the far more common case: **one Windows PC in a council
office, serving staff on the LAN and residents on their phones.**

It is addressed to a council IT person. You do not need to know Node.

## 9.1 What this replaces, and why it matters

Out of the box LGERP runs three plain-HTTP servers on one machine:

| | Port | Who talks to it |
|---|---|---|
| API | 3000 | both apps |
| Staff website | 5173 | staff browsers |
| Resident app | 8081 | residents' phones |

Nothing is encrypted. Every staff sign-in and every session token crosses your
network in a form anybody on that network can read. And because browsers only
run a service worker in a **secure context** (https, or a host literally named
`localhost`), the resident app on `http://192.168.1.5:8081` gets **no offline
support and no install prompt on Android** — the PWA is simply switched off.

`Start-Secure.bat` fixes both. It starts the same three servers, keeps them on
the machine, and puts one HTTPS front door in front of them.

## 9.2 The two addresses

LGERP is **two separate apps**, and each needs a web address of its own:

```
https://my.yourcouncil.nsw.gov.au/     residents
https://staff.yourcouncil.nsw.gov.au/  council staff
```

They cannot share one address. Both are built to occupy the root of a site — the
same file paths, the same service worker location, the same browser storage — so
on one address they would overwrite each other, and the resident app would share
a storage jar with staff session tokens.

Ask whoever runs your DNS for **two names pointing at this PC**. They are two
lines in a zone file. Both go on the same certificate.

**Only got one name?** That works too. `Configure-Network.bat` will put residents
on 443 and staff on **8443** on the same name. A different port is a different
site as far as a browser is concerned, and one certificate covers both. Staff
just get a port number in their bookmark.

The API is served at `/api` **under both addresses**, from the same server. That
is what lets the apps find it with no configuration, and it means neither app
ever makes a cross-site request.

## 9.3 Setting it up

1. `Setup.bat` — once, for the database. (Already done.)
2. Get your two DNS names pointed at this PC.
3. Right-click **`Configure-Network.bat`** → **Run as administrator**.
4. From then on, start LGERP with **`Start-Secure.bat`**, not `Start.bat`.

`Configure-Network.bat` also generates the secrets you would otherwise have to
invent (`METRICS_TOKEN`, `DOWNLOAD_TICKET_SECRET`), locks `CORS_ORIGINS` down to
your own addresses, and sets Windows Firewall rules that **block** inbound 3000,
5173 and 8081 so nobody can go round the front door. It writes everything to
`local-network.ps1`.

> `local-network.ps1` contains a certificate password and two signing secrets.
> Do not email it, and do not include it when you zip the LGERP folder for
> support.

## 9.4 The three certificate situations

### A. You run your own certificate authority (most likely)

If your council runs Active Directory, you almost certainly run **Active
Directory Certificate Services**, and every domain-joined PC already trusts it.
This is the best answer available to you.

`Configure-Network.bat` looks in this machine's certificate store first. If AD CS
auto-enrolment has already issued a certificate that covers your names, it offers
it and you press Enter. Nothing else to do; no warnings anywhere.

If not, request one from your CA with:

- **Subject Alternative Names** for *both* addresses (`my.…` and `staff.…`).
  The Common Name alone is not enough — Chrome, Edge and Safari read only the
  SAN list.
- **Enhanced Key Usage: Server Authentication**.
- A template that allows the **private key to be exported**. Many templates do
  not, and a non-exportable key cannot be handed to LGERP. If yours is locked
  down, ask the CA operator for a `.pfx` export instead.

Then run `Configure-Network.bat` and give it the `.pfx`.

### B. You have a public certificate

Because the resident app is going on a real internet name. You will have a
`.pfx`, or a `.pem`/`.crt` with a separate `.key`. Run `Configure-Network.bat`
and give it the file.

If your CA supplied an **intermediate** certificate, append it to the end of the
certificate file (certificate first, then intermediate). Desktop browsers often
paper over a missing intermediate; phones do not, and the symptom is "it works on
my PC but not on any phone".

### C. You have nothing yet

`Configure-Network.bat` will make a **self-signed** certificate with PowerShell's
`New-SelfSignedCertificate` and write it to `certs\lgerp.pfx`.

Be clear about what that buys you:

| | Self-signed |
|---|---|
| Traffic encrypted on your network | **Yes** |
| Resident app installable, offline support works | **Yes** |
| Browser proves this is really your server | **No** |
| Browsers show a warning | **Yes, until you deploy it** |

It is a genuine improvement on plain HTTP and it is **not the finished job**.

To remove the warning on council PCs, give IT the `.cer` file the script writes
next to the `.pfx` and have them deploy it by Group Policy to **Trusted Root
Certification Authorities** (Computer Configuration → Policies → Windows Settings
→ Security Settings → Public Key Policies). One policy covers every domain PC.

**You cannot do this for residents' own phones.** If residents outside the
council will use the system, a self-signed certificate is not enough — they will
see a warning you cannot fix, and residents must never be trained to click
through certificate warnings. Use option A or B for the resident address.

## 9.5 Renewing a certificate

Certificates expire. A public one may expire every 90 days.

1. Get the new certificate.
2. Right-click `Configure-Network.bat` → Run as administrator, and point it at
   the new file. It keeps your existing secrets and settings.
3. Close **all four** LGERP windows and run `Start-Secure.bat` again.

That is the whole procedure. Nothing else changes on renewal — not the addresses,
not the secrets, not the database.

The **SECURE ACCESS** window prints the expiry date every time it starts and warns
when there are fewer than 30 days left. Put a calendar reminder in as well; a
window nobody reads is not a monitoring system.

## 9.6 Checking it is actually working

After `Start-Secure.bat`, four windows should be open: SERVER, WEBSITE, RESIDENT
APP, SECURE ACCESS.

**Read the SECURE ACCESS window first.** It prints who the certificate was issued
to, who issued it, when it expires, which addresses it covers, and — the line
that matters most — anything that will make a browser complain.

Then, from **another** PC on the network:

1. Open `https://staff.yourcouncil.nsw.gov.au/` — the staff sign-in page, with a
   padlock and no warning.
2. Sign in. If sign-in works, the API is being reached through the front door.
3. Open `http://staff.yourcouncil.nsw.gov.au/` (no "s"). It must bounce to the
   https address.
4. Open `https://my.yourcouncil.nsw.gov.au/` on an **Android phone**. Chrome's
   menu should offer "Install app" / "Add to Home screen". If it does, the secure
   context is real and the service worker is running — that is the single best
   end-to-end proof that this whole thing is working.
5. Try `http://<this PC's IP>:5173/` from that other PC. It must **fail**. If it
   loads, the firewall rules did not apply and staff data is still available in
   the clear — see 9.8.

From the server PC itself, from a Command Prompt:

```
curl -I https://staff.yourcouncil.nsw.gov.au/
```

You should see `HTTP/1.1 200`, `X-Content-Type-Options: nosniff`,
`X-Frame-Options: DENY`, and — if your certificate is a trusted one —
`Strict-Transport-Security`.

## 9.7 "Your connection is not private" — what to check

Work down this list; they are in order of likelihood.

1. **Is the certificate self-signed?** The SECURE ACCESS window says so plainly.
   If yes, this warning is expected until IT deploys it (9.4 C).
2. **Did you type the IP address instead of the name?** A certificate is issued
   for a name, never for an address, so `https://192.168.1.5/` always warns. The
   front door serves a page listing the correct addresses when you do this.
3. **Does the certificate cover the name you typed?** The SECURE ACCESS window
   lists exactly which names it covers, and names it if one is missing. A
   certificate can be perfectly valid and still warn on an address that is not in
   its SAN list.
4. **Has it expired?** Also printed at start-up. Chrome says "NET::ERR_CERT_DATE_INVALID".
5. **Is the issuing CA trusted on the machine you are browsing from?** A
   domain-joined PC trusts your internal CA; a personal laptop on the guest
   Wi-Fi does not, and neither does a resident's phone.
6. **Is an intermediate certificate missing?** Classic symptom: fine on Windows,
   fails on every phone. Append the intermediate to the certificate file.
7. **HSTS is deliberately switched off with a self-signed certificate**, so you
   still get the "continue anyway" link. If you ever see a warning with *no way
   through* on a trusted certificate that has just expired, HSTS is why: the fix
   is to install a valid certificate, and there is no way around it from the
   browser. That is HSTS doing its job.

## 9.8 If the firewall rules did not apply

`Configure-Network.bat` needs administrator rights to set them. Without them,
ports 3000, 5173 and 8081 stay reachable from your network and anyone on it can
bypass https entirely.

Ask IT to allow inbound TCP **80** and **443** (and **8443** if staff are on it)
to this PC, and to **block** inbound TCP **3000**, **5173** and **8081**.

## 9.9 Ports, and what to do when one is taken

| Port | Used by | If something else has it |
|---|---|---|
| 443 | the secure front door | usually IIS. Stop it, or give LGERP a different port. |
| 80 | http → https redirect | LGERP carries on without it; people must type `https://`. Set `LGERP_HTTP_REDIRECT_PORT` to `off` in `local-network.ps1` to stop it trying. |
| 3000 / 5173 / 8081 | internal only | LGERP's own port guard steps aside onto the next free port and the front door follows it automatically. |

Ports below 1024 need administrator rights on Windows. If the SECURE ACCESS
window says port 443 was refused, that is why: run `Start-Secure.bat` as
administrator.

## 9.10 The staff app's offline shell

The staff app can keep a copy of its own files so it opens without a network.
Behind the secure front door the API shares the staff app's address, and the
version of that offline feature in this build would also keep a copy of council
**data** — permanently, and ahead of the live server, on what may be a shared
workstation.

Rather than let that happen, the front door switches the staff offline shell off
and says so in its start-up window. The staff app works entirely normally; only
working-while-disconnected is unavailable. **The resident app's offline support
is unaffected** and is the one that matters, because it is the one used away from
a desk.

## 9.11 What no script can do for you

Three things, and they are the three that most often stall a go-live:

1. **DNS.** Somebody has to make `my.…` and `staff.…` point at this PC. Nothing
   in LGERP can create a DNS record.
2. **Certificate trust.** A certificate is only trusted because a CA your
   machines already trust issued it. Getting one issued, and deploying an
   internal root by Group Policy, is your CA operator's job.
3. **Deciding what is exposed.** Whether the resident address is reachable from
   the internet — and how, through which firewall or reverse-publishing gateway
   — is a council decision with a risk owner. LGERP gives you two separate
   addresses precisely so you can expose one and not the other; which one, and to
   whom, is not a technical question.

---

## 10. Installing: which Setup, and what it needs

`Setup.bat` needs **no internet connection**. The zip ships the built server, the
built website, the built resident app and every production dependency, so Setup
creates the database and configures the machine — it downloads nothing. (The
`npm install` lines in `README.md` are the developer build path and are not part
of a council install.)

Two profiles, and the choice matters:

| Command | Use it for | What you get |
|---|---|---|
| `Setup.bat -Clean` | **A real council** | Reference data only — the catalogues, lookups, chart of accounts, award rules. No records. |
| `Setup.bat -Demo` | Evaluation and training | The above plus fictional properties, ratepayers, requests and staff, so the product can be demonstrated. |

A demo install puts invented ratepayers in the property register and creates a
resident portal login whose password is published in this product's own
documentation. That is right for an evaluation and wrong for a live council, so
**choose `-Clean` for anything that will hold real data.** Setup prints which
profile it used at the end; if you are unsure which you got, read that line.

The staff administrator account (`gloria`) exists on both, because somebody has to
be able to sign in on the first run. Its password is published in this product's
own documentation, so treat it as public knowledge. Since this build the product
acts on that itself, rather than relying on somebody remembering to.

**On a clean install, that first sign-in goes to the change-password screen and
nowhere else.** It is not the web app being polite. `must_change_password` is
enforced in `AuthGuard`, so a session carrying the flag reaches exactly three
endpoints: `POST /api/auth/change-password`, `GET /api/auth/me` and
`POST /api/auth/logout`. Everything else answers **403** with *"You must change
your password before you can use the system."*, and `curl` gets the same answer
the browser does. The password policy closes the other end: `lgerp` is five
characters against a floor of eight and is on the blocked organisation-word list,
so it cannot be chosen again on the way out. Have somebody at the keyboard who
can write the new password down safely. Setup says so before it finishes.

**On a demo install nothing changes.** `gloria` / `lgerp` signs in and works, so
an evaluation is still two words typed off the page. Choosing the demo profile to
dodge the password change is not a quiet option, because it also loads invented
ratepayers into the property register.

**On an upgrade, expect the same screen if the password is still `lgerp`.**
Migration `0250` sets the flag on that one account, and only while the password is
still the published one, so an install where somebody changed it months ago is
untouched and nobody is signed out of their own system for no reason. It reaches
evaluation installs that are being upgraded on purpose, because a council that
liked the evaluation and quietly started using it for real is the case it exists
for. **A change-password screen at the first sign-in after an upgrade is the
feature working, not a failed upgrade.** Choose a new password and carry on;
nothing else about the install is affected, and no data is touched.

The account is still fully privileged and it is still the flagged break-glass
administrator that stops a misconfigured identity provider locking a council out.
Create a named administrator and stand this one down once there is one: an action
taken as `gloria` has nobody's name on it.

### After Setup, in order

1. `Configure-Network.bat` — only if anything other than this PC will use the
   system. It sets up the certificate, the hostnames and the secrets, and can be
   re-run whenever the certificate is renewed.
2. `Start-Secure.bat` if you ran step 1, `Start.bat` if you did not.
3. Schedule the backup (daily, out of hours) and **copy the backups folder
   somewhere off this machine.** Then restore one once, with
   `Restore.bat -Into lgerp_restore_test`, to prove it works before you need it.

   **Schedule the PowerShell script, not the .bat**, with the task action set to:

       Program:   powershell
       Arguments: -ExecutionPolicy Bypass -NoProfile -File "C:\LGERP\backup-windows.ps1"

   `Backup.bat` is written for somebody double-clicking it, so it ends by waiting
   for a keypress. Under a task set to *"Run whether user is logged on or not"*
   there is no console to press a key at: the task would sit at **Running** for
   ever, the next night's run would be suppressed as an instance already running,
   and Task Scheduler would never show a failure. **No backups would be
   produced, and nothing would say so.**

   If you would rather schedule the `.bat`, set the environment variable
   `LGERP_NONINTERACTIVE=1` in the task, which tells every LGERP launcher to skip
   that final pause.

   Either way the exit code is the answer: **0** is a complete backup, **2** means
   the database dump is good but the attachment files outside it were not copied
   (see 7.3), and **1** is a failed backup. Set the task to report a failure on
   anything other than 0.
4. Set `OPS_ALERT_EMAIL` so somebody is told when a backup stops running.
   Administration → System Health shows the same picture with no email at all.

### Starting at boot

`Install-Service.bat` (right-click → Run as administrator) makes LGERP start
itself when the PC boots, so nobody has to remember to double-click `Start.bat`
after a patch Tuesday or a power cut. On a council server this is the right
choice.

It registers three **scheduled tasks** — not Windows services. They are in Task
Scheduler, not `services.msc`. `SERVICE.md` sets out what that does and does not
give you, and how to stop, start and remove them.

---

## 11. Why there are no executables in this package

A council's IT department is entitled to ask why a zip from a small supplier is
safe to run. Part of the answer is checkable in about ten seconds, without
trusting anything we say:

**LGERP.zip contains no Windows executable code at all.** No `.exe`, no `.dll`,
no `.node`, no `.msi`, no `.scr`, no `.com`. It is JavaScript, SQL, JSON,
documents and images. The only program that runs is Node.js, which the council
installs themselves from nodejs.org and can verify with Microsoft's own
signature. Search the extracted folder for `*.exe` and you will find nothing;
`package.sh` fails the build if that ever stops being true, and
`db/releasecheck.js` fails the release gate before it gets that far.

**This is a scar, not a boast.** Until build `ai-nlu-2026-08-27e`, LGERP
installed itself as three real Windows services using the npm package
`node-windows`, which vendors three Windows binaries into whatever ships it:

| File | What it is |
|---|---|
| `winsw.exe` | a generic wrapper that runs an arbitrary executable as a Windows service |
| `sudo.exe` | a privilege-elevation tool (Sudowin) |
| `Sudowin.Common.dll` | its supporting library |

All three are legitimate, widely used, open-source components. It made no
difference. A customer downloaded LGERP.zip and Windows Defender classified the
**archive** as `Trojan:Win32/MalUri.A!cl`, severity **Severe** — "A threat or app
was removed from this device" — and deleted it. That verdict is defensible: a
low-prevalence zip containing a privilege-elevation binary next to a service
wrapper has the shape of a persistence toolkit, and a heuristic cannot read our
intentions. What it meant in practice is that the product did not arrive, and no
council IT department is going to whitelist a Severe detection so that they can
evaluate software they have not bought.

So the dependency is gone, the binaries are gone, and starting at boot was
rebuilt on `schtasks.exe`, which is already part of Windows. The cost of that is
honest and is written down in `SERVICE.md`: what you get is a scheduled task, not
a true Windows service.

**If your own scanner still flags something**, tell us which file and which
detection name. Two things in the package are worth knowing about in advance,
because both are ordinary and both can look unusual to a scanner that has not
seen this product before:

- **Large minified JavaScript bundles.** `apps/web/dist/assets/index-*.js` is
  2.7 MB, with a single line of roughly 460,000 characters; the resident app's
  `apps/mobile/dist/_expo/static/js/web/index-*.js` is 1.6 MB. That is what a
  production build of a React app looks like — minified is not obfuscated, but
  heuristics do not always distinguish the two. The readable sources they were
  built from ship in the same package (`apps/web/src`, `apps/mobile`), so the
  bundles can be checked against them.
- **13 PowerShell scripts and 14 `.bat` files** at the top level — `Setup`,
  `Start`, `Backup`, `Restore`, `Upgrade`, `Rollback`, `Configure-Network` and
  the rest. Some products score bundled scripting heavily. All of them are plain
  text and short enough to read; none is encoded, compressed or obfuscated, and
  none downloads anything on the normal install path.
- **About 200 npm packages** under `apps/api/node_modules` and `db/node_modules`,
  listed with versions, licences and npm's own integrity hashes in `SBOM.json`.
  Every one is pure JavaScript; `package.sh` refuses to build a package
  containing a compiled addon.
