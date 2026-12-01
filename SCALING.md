# LGERP — scaling & hardening plan (target: ~200,000 concurrent users)

This note is the roadmap for running LGERP at large scale — hundreds of thousands
of staff and residents using it at once — and records the hardening already done
in the code. Reaching that scale is **mostly an infrastructure and architecture
effort**; the application is built to be ready for it (stateless, tenant-isolated,
bounded resources), but a single machine running `Start.bat` is a pilot footprint,
not a 200k-concurrent one.

A key clarification up front: **200,000 concurrent users is not 200,000 requests
per second.** Most "concurrent" users are idle between clicks. Size the system to
the *request rate* it actually produces (measure it — see Load testing below),
not the headline user count.

---

## What's already in place (good foundations)

- **Stateless API, token auth.** Sessions are opaque bearer tokens stored in the
  database (staff `app_session`, resident `portal_session`) — no server-side
  in-memory session, so you can run **many API instances behind a load balancer**
  with no sticky sessions. This is the single most important property for scaling
  horizontally, and it's already true.
- **Tenant isolation = natural sharding.** Each council is its own database. Load
  from one council never touches another, and councils can be spread across
  different database servers.
- **Bounded, self-protecting DB pools.** One pool per council, capped size, plus
  (added in this pass) `statement_timeout`, `query_timeout` and
  `idle_in_transaction_session_timeout` so one slow query can't pin a connection,
  and an idle-client error handler so a dropped connection can't crash a worker.
- **Input hardening.** Global validation (unknown-property stripping), a JSON body
  limit, per-file attachment size caps, a sanitising exception filter, optional
  TLS, and a CORS allow-list.
- **Efficient ownership checks.** Resident request lookups fetch a single row by
  indexed id (not a scan of the resident's whole history).

## Hardening done in the 2026-08-31 pass (measured, tested, in the gate)

This pass closed the application-side gaps below. Every item is covered by
assertions in `db/hardeningtest.js`, which is registered in the release gate, and
the capacity numbers in `RUNBOOK.md` §4 come from `db/loadtest.js` against a
council-sized database rather than from estimation.

**Running more than one instance**
- `/ready` — a readiness probe that actually touches the database, separate from
  the static `/health` liveness probe. Without it a load balancer keeps routing
  to an instance whose database has died, because `/health` cannot tell.
- A **PostgreSQL advisory lock** guards the periodic housekeeping sweep, so it
  runs once per tick across the fleet rather than once per instance.
- A startup warning when `DOWNLOAD_TICKET_SECRET` is unset — the silent,
  baffling multi-node failure where (N-1)/N of downloads break.
- Rate-limit keying fixed: `scope:'user'` limits read a client-supplied header
  because global guards run before the auth guards that populate the principal.
  They now key on a hash of the bearer token, which is available immediately and
  cannot be rotated to another person's bucket.

**Slow work off the request path**
- A durable job queue in `platform.job`, drained by every instance through
  `SELECT … FOR UPDATE SKIP LOCKED`, with retries, exponential backoff and a
  dead-letter state. Deliberately PostgreSQL rather than Redis/BullMQ: LGERP is
  installed on a council's own machine, sometimes without internet access, and a
  queue that needs another server stood up would not get used.
- Bulk email (the AR dunning run) is queued rather than sent inline — it was
  serialising hundreds of SMTP round trips into one HTTP request.
- SMTP and Microsoft Graph sends now have hard timeouts; the Graph OAuth token is
  cached per council instead of being re-fetched for every single message.
- A **circuit breaker and concurrency cap** on the AI provider. When it is down,
  every resident submission used to pay the full timeout before falling back —
  twice over on `ai-create`, so ~24 seconds to reach an answer the on-device
  matcher could produce immediately.

**Caching the reads every request paid for**
- Role permissions, grid metadata, council settings and AI configuration are
  cached in-process, with cross-instance invalidation through
  `platform.cache_signal` (a generation number each instance polls). No Redis.
- Concurrent cache misses are collapsed to a single loader call, so a cold cache
  under load produces one query rather than four hundred.
- `last_seen_at` on both session tables is written at most once a minute instead
  of on every request — it was a second round trip and a real row write on every
  authenticated call.
- Session-validation caching exists but is **off by default**, because it delays
  token revocation; it is a dial to turn on after measuring, not a default.

**Query and index work**
- The resident "my requests" list was `customer_id = $1 OR EXISTS (…)`, and
  PostgreSQL cannot use an index through an `OR`: it scanned every live request
  in date order. Rewritten as a `UNION` of two indexed branches — measured at
  135ms → 0.4ms on 250,000 requests, on the most-visited screen in the resident
  app. **Half the story; see "The 0.4 ms query that cost 25 ms" below** — that
  0.4 ms was the EXECUTION, and inlining the `UNION` into an already seven-way
  join pushed the planner past `from_collapse_limit` and cost 17–21 ms of
  PLANNING on every call. Fixed 2026-09-05.
- Grid row counts are cached against their filter set, so paging and refining no
  longer re-count; grid metadata is no longer re-read per keystroke.
- Every grid `ORDER BY` now ends with the primary key. Without a unique
  tiebreaker, `OFFSET` paging over rows sharing a sort value can show a row twice
  or skip it entirely.
- Address typeahead N+1s collapsed: up to eleven sequential round trips per
  keystroke became one `LATERAL` query. Same for a service request's comment
  attachments, which was one query per comment.
- Trigram and composite indexes for the searches and sorts that had none —
  `customer.full_name` had no index of any kind, so the register's default sort
  and its search were both full scans of 100,000 rows.
- CSV export asked for 10,000 rows while the query layer clamped it to 200:
  "export all customers" silently produced the first 200. It now exports the full
  filtered set, or refuses with an explanation.

**Correctness under concurrency** (these are defects that only appear at scale)
- Eleven human-facing reference numbers were generated with `count(*)+1` against
  a `UNIQUE` column. Two concurrent creates collide and one 500s — and after any
  deletion the count goes backwards, so the next reference collides with
  certainty. All moved to real PostgreSQL sequences, formats unchanged.
- Money: the clamp deciding how much of a payment to take ran outside the
  transaction that applied it, so two concurrent part-payments could each take
  the full outstanding balance. Refunds had the same shape and could pay out
  twice. Balance reads now happen under a row lock, in the transaction that
  writes them, with a documented lock ordering.
- Optimistic locking on service requests: two officers editing the same request
  meant the second save silently discarded the first's work.
- Venue double-booking is now prevented by an exclusion constraint in the
  database, not only by a check running outside the insert's transaction.
- A resident can corroborate a request once, enforced by a unique index.

**Operations**
- `/metrics` in Prometheus format and `/metrics.json`: per-route latency
  histograms, error rates, **database pool saturation**, queue depth, and AI
  breaker state.
- Housekeeping that never existed: expired sessions (neither table was ever
  pruned), spent idempotency keys (previously deleted on the request path, on
  essentially every mutation), old login events, stale and finished jobs.
- SSRF guard on the knowledge base's "generate from this URL", which fetched
  whatever a staff member typed — including internal consoles and the cloud
  metadata endpoint.

## Hardening done in the earlier pass

- DB connection safety valves (statement/query/idle-transaction timeouts, keepAlive,
  pool error handler) — all env-tunable (`PG_STATEMENT_TIMEOUT_MS`, `PG_POOL_MAX`, …).
- Portal request-detail / comment / feedback now do an **O(1) indexed lookup**
  instead of loading up to 2,000 rows per call.
- **Attachment size + type cap** on resident uploads (`PORTAL_MAX_IMAGE_BYTES`,
  default 8 MB; images only) so a flood of large uploads can't exhaust memory.
- The in-memory login throttle is **size-bounded** so it can't leak memory under a
  flood of distinct keys (and is documented as per-instance/best-effort — real
  rate limiting belongs at the gateway).

---

# What was measured — 2026-09-05

Everything above this line describes work that was done. This section describes
what a stopwatch says about it, on a database loaded to the size a mid-size NSW
council actually runs at. It replaces the figures recorded on 2026-08-31, which
predate the migration system, per-council branding, the public-holiday engine,
the governance module and three hardening passes.

## Read the shape, not the number

**The measuring rig is two shared cores running the API, PostgreSQL *and* the
load generator together.** Nothing here is a statement about how fast LGERP is on
a council's server. What is transferable is the SHAPE of each result — which
resource runs out first, in what order, and how each number moves when you change
one thing — and the shape is what the rest of this section is about. Where a
number is an artefact of the container rather than a property of the product, it
says so.

## The database that was measured

```bash
createdb lgerp_scaleload
export DATABASE_URL=postgres://postgres:postgres@localhost:5432/lgerp_scaleload
node db/run.js migrate && node db/run.js seed
node db/genroll.js 100000                  # 100,000 properties + rate assessments
node db/genresidents.js 100000 250000      # 100,000 customers, 50,000 portal
                                           # accounts, 250,000 service requests
```

Plus, for the scenarios below: 125,000 request photos with stored thumbnails, and
ten years of governance history (240 published meetings, 6,000 agenda items,
5,500 resolutions, 6,000 minute items). `db/genroll.js` is not re-runnable
against a database it has already filled — build the volume in one go.

## Throughput and latency

`db/loadtest.js`, 45-second measured windows, warm-up discarded. "Streams" are
concurrent request streams, not seats: forty staff streams is already a busy
400-seat council.

| Concurrent streams | 2026-08-31 | 2026-09-05, before this pass | 2026-09-05, after |
|---|---|---|---|
| 20 (5 staff, 15 resident) | 162 req/s | 235 req/s | **352 req/s** |
| 40 (10 staff, 30 resident) | 164 req/s | 253 req/s | **367 req/s** |
| 80 (20 staff, 60 resident) | 166 req/s | 253 req/s | **369 req/s** |
| 160 (40 staff, 120 resident) | 158 req/s | 246 req/s | **375 req/s** |

`my requests` — the most-visited screen in the resident app — p95, same runs:

| Concurrent streams | 2026-08-31 | before | after |
|---|---|---|---|
| 20 | 349 ms | 252 ms | **123 ms** |
| 40 | 615 ms | 367 ms | **229 ms** |
| 80 | 1,364 ms | 649 ms | **523 ms** |
| 160 | 2,657 ms | 1,841 ms | **1,056 ms** |

(The "after" runs were taken on a database that had *grown* in the meantime —
125,000 request photos with thumbnails, ten years of governance history and the
20,000 properties a cutover scenario loaded — so they are, if anything,
pessimistic against the "before" column.)

**Nothing regressed.** Throughput was already half again what it had been before
this pass started — the caching and query work done since August was real. The
remaining gain came from the three fixes described below.

The shape is unchanged and is the important part: **throughput is flat and
latency rises linearly with concurrency.** That is the signature of a
CPU-saturated system, which two shared cores at this volume is, and it means
capacity scales with app-tier cores and can be sized arithmetically — measure
your own peak request rate, divide by the per-node throughput you measure on your
own hardware, add nodes, re-measure.

## The 0.4 ms query that cost 25 ms

The single biggest win in this pass, and a lesson worth keeping beside the "you
cannot index through an `OR`" one:

```
resident "my requests", 250,000 requests, resident with 3 of them
  Execution Time:   0.2 – 0.5 ms      ← what the last pass measured, correctly
  Planning Time:   17 – 21 ms         ← 98% of the database time, every call
```

`baseSelect()` joins seven tables. Inlining `sr.id IN (SELECT … UNION SELECT …)`
made it **nine relations**, past PostgreSQL's `from_collapse_limit` of 8, and the
planner switched to an exhaustive search of the join space — on SQL assembled
per request, so there is no plan to reuse. The screen the `UNION` was written to
make fast was spending its time in the planner instead of the executor.

Things that were measured and do **not** fix it:

- a `MATERIALIZED` CTE — still a from-item, still a ninth relation, plans in the
  same 17 ms;
- `join_collapse_limit = 1` — plans in 0.5 ms and then **executes in 102 ms**.

What fixes it is running the two-branch `UNION` as its own statement and passing
the ids in: seven relations, 1.9 ms planning, one extra round trip on two index
scans. End to end the endpoint went **25 ms → 12 ms idle**, and its p95 under 160
concurrent streams halved.

**The general rule:** a hot query whose execution time is already small is
measured with `EXPLAIN (ANALYZE)` and read on the *Planning Time* line as well as
the Execution one. Watch the relation count against `from_collapse_limit`.

## Reading pool saturation honestly

`RUNBOOK.md` says to look at `lgerp_db_pool_waiting` first. That is good advice
about a metric that was, until this pass, impossible to observe from the load
test: `db/loadtest.js` read `/metrics.json` **once, after the run had stopped**,
which is exactly the moment the pool is idle again. It printed "20 idle, 0
waiting" on every run ever taken with it, and never once fired the "requests were
queueing" warning it exists to give. It now samples once a second during the
measured window (and so does `db/scaleload.js`).

With that fixed, here is what an ordinary council load actually looks like:

| Condition | pool during the run |
|---|---|
| 20 streams | 20 open, never fully checked out, **0** waiting |
| 40 streams | 20/20 checked out, peak **16** waiting, queueing in 98% of samples |
| 80 streams | 20/20 checked out, peak **56** waiting, 100% of samples |
| 160 streams | 20/20 checked out, peak **139** waiting, 100% of samples |
| 40 streams + a 20,000-row cutover | 20/20 checked out, peak 17 waiting, queueing in 82% of samples |
| 20 streams + 60 anonymous register readers | 20/20 checked out, peak **46** waiting |

The interesting row is the first: **twenty streams never queue at all.** The knee
is between 20 and 40 concurrent in-flight requests on this footprint — one
request per connection, twenty connections — and everything above it is the queue
growing linearly with offered concurrency while throughput stays flat.

And at the same moments, from PostgreSQL's own side:

```
select count(*) filter (where state='active') from pg_stat_activity;   →  2 – 4
```

**Twenty connections checked out, and PostgreSQL executing three statements.**
The connections are not held while the database works; they are held while the
*Node process* is busy, because under event-loop saturation the release and the
waiting acquire callbacks queue behind everything else.

So `pool_waiting > 0` on this footprint does **not** mean the database is the
bottleneck, and raising `PG_POOL_MAX` in response would be treating the symptom.
The diagnostic order that actually works:

1. `pool_waiting > 0` **and** PostgreSQL mostly `active` → the database is the
   bottleneck: indexes, plans, PgBouncer, replicas.
2. `pool_waiting > 0` **and** PostgreSQL mostly idle → the app tier is the
   bottleneck: more cores, more instances. More connections will not help.

## What breaks first, and what a council would see

Ranked by what actually happened on the rig, not by what sounds worst.

**1. The public governance register takes the council's own system down with it —
without erroring.** Sixty anonymous clients reading `/api/portal/meetings` and
`/api/portal/decisions` (211 req/s, every response a 200) cut the signed-in
council's throughput from **356 req/s to 153**, and pushed the resident home
screen's p95 from **127 ms to 826 ms**; pool waiting peaked at 46. The shipped
per-IP limit (`PORTAL_QUERY_RATE_LIMIT`, 240/min) permits almost exactly this:
sixty separate addresses are allowed 14,400 requests a minute between them.

*What a council sees:* the morning after a contentious meeting, staff screens go
from a quarter of a second to nearly a second, nobody gets an error, and nothing
in the product says why. The public register itself stays up.

*Why:* unauthenticated public reads and authenticated staff work share one
process and one pool with no separation and no priority. **Those figures were
measured after the register's own per-request cost had already been cut from
42 ms to 16 ms** (below) — the query fix helps and does not change the property.
The structural answer is an edge cache or a short TTL on a register that changes
a few times a month, and separating the public read path from the staff app tier.
Both are architecture, not a patch, so they are recommendations here rather than
changes.

**2. The job queue's ceiling is arithmetic, and it is low.** A worker claims
`JOB_BATCH` jobs, runs them, then waits `JOB_POLL_MS`. Measured across three
instances: **exactly 7.5 jobs/second — 2.5 per instance**, precisely 5 ÷ 2 s,
independent of how fast the handler is. 1,500 jobs took 200 seconds.

*What a council sees:* an AR dunning run of 20,000 notices takes over two hours on
one instance, and everything queued behind it — resident notifications, a privacy
erasure, a migration load — waits its turn, because claims are ordered by
priority then `run_at`.

*Good news from the same run:* all 1,500 jobs finished with `attempts = 1`. `FOR
UPDATE SKIP LOCKED` never handed one row to two workers, so the queue is correct;
it is only slow. Raising `JOB_BATCH` (or lowering `JOB_POLL_MS`) is a one-line
change, but it should be made with a bounded-concurrency handler in mind, so it is
called out rather than done blind.

**3. Housekeeping could stop for ever, silently.** The maintenance sweep is one
transaction, and about twenty of its statements end in `.catch(() => undefined)`
so a not-yet-migrated database does not crash-loop. In PostgreSQL a statement
that *errors* aborts the whole transaction; every later statement fails with
`25P02`, each failure is swallowed by its own `.catch()`, and `COMMIT` on an
aborted transaction returns `ROLLBACK` rather than raising. The sweep then reports
success having done nothing. The migration-ledger redaction sits in the middle of
that sweep and issued an unbounded `UPDATE` over every row of up to 25 finished
batches — measured at 1.1 s per 100,000 rows, so cutover-sized batches reach the
30-second `statement_timeout`.

*What a council sees:* nothing, which is the problem. Sessions stop being pruned,
the audit log and the notification archive grow for ever, and the only symptom is
a database that gets slowly larger. Fixed twice over: every sweep statement now
runs in its own `SAVEPOINT`, and the ledger redaction is bounded like the audit
and notification sweeps beside it. Proven in `db/hardeningtest.js` §18.

**4. A daily background job was running every minute.** `dedupeKey` is enforced by
a partial unique index over jobs that are still `queued` or `running`. The moment
a job finishes it leaves that index, so a hook that enqueues on every 60-second
maintenance tick enqueues a fresh copy every tick. Observed on an idle API: one
completed `holidays.recompute` per minute, each logging "66 refreshed" — about
1,400 jobs and 95,000 no-op upserts a day, per council, for work whose answer
changes once a year. Fixed; proven in `db/hardeningtest.js` §18b.

**5. The resident request list had no bound on the bytes it inlined.** Thumbnails
are base64'd into the JSON, one per row, and the portal list is not paged (up to
500 rows). A stored thumbnail may be 64 KB, so the worst case was a
tens-of-megabytes response on the app's home screen. Measured with a customer
holding 237 live requests and quarter-size thumbnails: **1.45 MB and 74 ms**. Now
the newest 40 rows carry inline thumbnails and the rest use the signed `photoUrl`
that every row already had: **0.43 MB and 30–43 ms**, with `hasPhoto` and
`photoUrl` unchanged on every row.

**6. The staff service-request list returns 500 rows every time, and `limit` is
not a query parameter it accepts.** 495 KB of JSON per call, on one of the
busiest staff screens, and it is why that endpoint costs 24–30 ms while every
other staff read costs 3–4 ms. Left alone deliberately: capping it changes what
the staff web app receives, which is a product decision rather than a performance
patch. It is the single biggest remaining win on the staff side.

## The things that held up

- **`BrandService`'s cache.** 300 simultaneous `/api/brand` reads on a warm cache
  issued **zero** queries. After a cross-instance invalidation through
  `platform.cache_signal`, 200 simultaneous readers issued **exactly one** brand
  SELECT and one logo-metadata SELECT — single-flight collapsing the stampede,
  as designed. TTL expiry and signal invalidation were both observed working.
- **Exactly-once job claiming across instances**, as above.
- **The governance public views are not quadratic.** They are plain joins;
  `v_public_resolution` reads in 0.6 ms at 5,500 published resolutions, including
  the `ILIKE` search. The cost in the register was never the views.
- **A concurrent cutover does not starve the pool.** A 20,000-property load ran in
  **5.7 s idle** and **19.8 s** under a 40-stream load; it moved pool saturation
  by four percentage points against a 40-stream baseline that was already
  saturated, and produced no errors. The chunked design (1,000 rows per
  transaction, run as a job) is doing its job — the `session_replication_role`
  transaction is short and per-chunk, not per-file. The 36-second figure recorded
  for the same load previously no longer reproduces.
- **No leaks over a 30-minute soak.** ~24 concurrent streams plus a continuous
  four-client anonymous register trickle (most of which the per-IP rate limit
  correctly refused), ~450,000 requests, **zero errors**. Resident memory flat at
  323–327 MB throughout and back to 122 MB when the load stopped — a working set,
  not a leak. PostgreSQL backends flat at 21, in-process cache entries flat at 10
  (bounded, as designed), the job queue at zero live jobs on every sample, and no
  temp-file or log growth attributable to the API. Throughput over fifteen
  consecutive 110-second cycles: 234 → 297 req/s, i.e. it got slightly *faster*
  as caches warmed and never degraded.
- **The daily-job fix holds over time.** After 33 minutes of uptime the queue held
  exactly one `holidays.recompute` row. Before the fix it would have held 33.

## What was fixed in this pass

| Fix | Where | Effect |
|---|---|---|
| Resident/staff request list: `UNION` semi-join run as its own statement | `apps/api/src/servicerequests/sr.service.ts` | 25 ms → 12 ms per call; planner back under `from_collapse_limit` |
| Resident-app module switches read through the COUNCIL cache | `apps/api/src/portal/portal.service.ts`, `config.controller.ts` | one `platform.council` SELECT removed from all 65 portal endpoints |
| Public meetings list: two correlated `count(*)` subqueries → one grouped pass, plus a primary-key tiebreaker | `apps/api/src/governance/publishing.service.ts` | 42 ms → 16 ms; **38,298 → 894** shared buffer hits per page |
| Inline thumbnails bounded to the rows a card list draws | `apps/api/src/portal/portal.service.ts` | 1.45 MB → 0.43 MB on a heavy customer |
| Every housekeeping statement wrapped in a `SAVEPOINT` | `apps/api/src/jobs/maintenance.service.ts` | a failing statement no longer silently cancels the rest of the sweep |
| Migration-ledger redaction bounded to `RETENTION_BATCH` per tick | `apps/api/src/jobs/maintenance.service.ts` | no unbounded UPDATE, no `statement_timeout`, no WAL spike |
| Daily recompute enqueued once a day, not once a tick | `apps/api/src/public-holidays/public-holidays.service.ts` | ~1,400 jobs and 95,000 writes a day removed, per council |
| Pool sampled during the run instead of after it | `db/loadtest.js` | the saturation warning can now actually fire |

## How to run it again

A full load run does **not** belong in the release gate: it needs a
council-sized database and minutes of wall clock, and its answer is a set of
numbers to read rather than a pass or a fail. What went into the gate is the
small deterministic residue — `db/hardeningtest.js` §18 and §18b prove the two
*behaviours* found here (a poisoned housekeeping transaction, a daily job
enqueued every tick) in a couple of seconds, with no volume and no timing.

Everything else is `db/loadtest.js` for throughput and latency, and
`db/scaleload.js` for the scenarios — brand cache, queue drain, cutover,
public-register flood, soak. Read the header of each file; `db/scaleload.js`
carries the build recipe and the argument list.

```bash
BASE=http://127.0.0.1:3100 STAFF=10 RESIDENTS=30 SECONDS=45 node db/loadtest.js
BASE=http://127.0.0.1:3100 node db/scaleload.js register 60 35
```

## Ranked: what to fix next

1. **Separate the public register from the staff app tier**, or put an edge/TTL
   cache in front of it. It is the one path where anonymous traffic degrades paid
   staff, and no query tuning removes that property.
2. **Page the staff service-request list**, or accept `limit`. 495 KB per call is
   the largest single payload in the product.
3. **Raise the job queue's ceiling** (`JOB_BATCH` / `JOB_POLL_MS`) with a
   concurrency bound on the handler, so a dunning run is minutes rather than
   hours and does not sit in front of everything else.
4. **Give the maintenance sweep a `last_swept_at`.** The advisory lock stops two
   instances sweeping *simultaneously*, but staggered timers mean N instances
   still sweep N times a minute — measured 16 sweeps in ten minutes across three
   instances where ten were intended. Harmless today (the statements are
   idempotent no-ops after the first) but it multiplies every retention batch by
   the number of instances.
5. **Bound phase 2 of the migration-ledger sweep** the way phase 1 now is. Its
   exposure is smaller (error rows only) and a failure can no longer poison the
   transaction, so it is a tidy-up rather than a defect.
6. **Cache the grid count separately from grid metadata.** They share the
   `grid_meta` namespace and its 2,000-entry cap, so a user paging through many
   distinct filter sets evicts the metadata every request path needs.

---

## The architecture for 200k concurrent

### 1. Horizontal API tier (autoscaled)
Run **N stateless API instances** behind a load balancer (e.g. an ALB / Nginx /
cloud LB), in an autoscaling group keyed on CPU and request latency. Because auth
is DB-token based, any instance can serve any request. Start with a handful and
let autoscaling add more; each instance keeps a **small** DB pool (10–20).

### 2. A connection pooler in front of Postgres (PgBouncer)
Postgres handles a few hundred connections well, not tens of thousands. Put
**PgBouncer in transaction pooling mode** between the API and Postgres. Each API
instance connects to PgBouncer; PgBouncer multiplexes a large number of client
connections onto a small pool of real Postgres connections. This is what makes
"many instances × a pool each" safe. (Rule of thumb: keep total *server*
connections ≈ 2–4 × CPU cores of the DB host.)

### 3. Database: primary + read replicas
Most resident traffic is reads (view my requests, my properties, dashboards).
Add **read replicas** and route read-only portal GETs to them, keeping writes on
the primary. For a very large single council, add **table partitioning** (e.g.
`service_request` by month) and ensure the hot indexes exist (they do:
`customer_id`, `property_role(customer_id)`, session token hash, `sr_comment(request_id)`).
Tune autovacuum for the high-write tables.

### 4. Move attachments to object storage + CDN
**Built — turn it on with `ATTACHMENT_STORAGE`, and move the history with
`POST /api/admin/attachments/relocate`.** Photos and scanned documents were stored
inline as `bytea`, which is right for a pilot and wrong at 100,000 residents.

**The argument is the backup, not read speed.** A `pg_dump` of scanned documents
is roughly the size of the documents, because TIFFs and JPEGs do not compress:

| Document holding | Nightly dump | 14-day rotation |
|---|---|---|
| 5 GB (pilot) | a couple of minutes | ~70 GB |
| 50 GB | tens of minutes | ~700 GB |
| **200 GB** (a real DA / certificate / correspondence migration) | **hours** | **~2.8 TB** |

A backup that finished before anyone arrived becomes one still running at 9am, and
`.\backups` becomes nearly three terabytes of near-identical copies of the same
photographs. Restore time, base backups and WAL all grow the same way. **So the
decision belongs BEFORE a bulk document import, not after** — loading a council's
document history into `bytea` and moving it out afterwards costs one enormous
`UPDATE` that rewrites every page and re-writes the whole holding to the WAL, on
top of a dump that has already become the problem.

Bytes are pluggable — `database` (the unchanged default), `filesystem`, or any
S3-compatible object store (AWS S3, MinIO on the council's own hardware, R2,
Wasabi; no new npm dependency, see `apps/api/src/storage/object-store.ts`) — and
**all seven attachment tables** go through it: service-request photos, record and
property attachments, HR/WHS/timesheet documents, waste photos, knowledge-base
files and venue certificates of currency. (Four of those used to ignore the
setting and land in the database regardless, which is worse than not offering the
setting at all.)

The property that makes it safe to adopt: **each row records where its bytes are,
and reads follow the row, not the configuration.** So a council can switch with no
migration, no flag day, and no moment when a file is unreachable — and can switch
back. The **relocation** of existing files is bounded, resumable and verified: it
writes the file, reads it back and compares every byte, and only then clears the
`bytea`. Interrupt it at any instant and every file is still readable.

**What a council takes on by doing this**, and it is not small: two things to back
up instead of one, and nothing in PostgreSQL notices when they disagree. Restore
the database to Tuesday with the share at Thursday and you get rows pointing at
files that do not exist. `Backup.bat` now mirrors a reachable attachment folder
and **fails with exit code 2** when it cannot, `Restore.bat` exits 2 when the
files are still outstanding, `/ready` and the ops watchdog report an unreachable
store by name, and a **consistency check** finds missing files, orphans and size
mismatches. Read `RUNBOOK.md` §7.3 before making the change; it is the honest
list of what changes hands. Proven in `db/attachstoretest.js` (120 checks) and
`db/hardeningtest.js` §15.

The list thumbnails deliberately **stay in the database** in every mode: read on
every list render, capped at 64 KB, and moving them would turn one query into
that query plus six round trips to the share.

Still to do: serve them through a **CDN** with short-lived signed URLs rather than
through the API process.

### 5. Rate limiting & WAF at the edge
Put per-IP and per-account **rate limiting at the gateway / WAF** (Cloudflare,
CloudFront + WAF, or an API gateway). The public resident endpoints
(`/api/portal/login`, `/register`, `/ai-extract`) are the ones to protect against
abuse and cost blow-outs. The in-app throttle is only a per-instance backstop.

### 6. Cache the hot, static-ish reads
Reference data barely changes: request types, categories, **location types**,
KB articles. Serve these with HTTP cache headers via the CDN, and/or a **Redis**
cache. Redis is also the right home for shared **rate-limit counters** and, if
needed, a session-validation cache to spare the DB on every request.

### 7. Push slow work off the request path (queues)
Email sending, **AI extraction/classification**, report/statement generation, and
image processing should run on a **job queue** (BullMQ + Redis, or SQS + workers)
rather than blocking an HTTP request. The AI calls have a 12-second timeout (twice over on the resident
`ai-create` path), a circuit breaker, a concurrency cap and a heuristic fallback,
and the endpoints are rate limited per session. Caching identical classifications
is the remaining win.

### 8. Web delivery
The staff web app is a pre-built static SPA — serve it from a **CDN**, not the Node
process, so the app tier only handles API calls.

### 9. Observability & load testing (do this before launch)
- Metrics (Prometheus/CloudWatch): request rate, p95/p99 latency, error rate, DB
  pool saturation, PgBouncer wait, replica lag.
- Structured logs + distributed tracing; alerting on the above.
- A **readiness** probe distinct from liveness so the LB only sends traffic to
  instances with a working DB connection.
- **Load test to the real target** with k6/Gatling against a production-like
  environment, ramping to the measured peak request rate, and fix the first
  bottleneck you hit (usually DB connections or a missing index) before going live.

---

## Suggested rollout order

1. **Object storage + CDN for attachments** (data-layer change; do first).
2. **PgBouncer** in front of Postgres; shrink per-instance pools.
3. **Multiple API instances + load balancer + autoscaling**; CDN for the web SPA.
4. **Gateway rate limiting / WAF** on the public portal routes.
5. **Read replicas** + route portal reads; add **Redis** for cache + rate limits.
6. **Queues** for email / AI / reports.
7. **Load test** to the target, tune, then launch.

## Environment knobs added for tuning

| Variable | Default | Purpose |
|---|---|---|
| `PG_POOL_MAX` | 20 | Max DB connections **per instance** (keep small behind PgBouncer). |
| `PG_STATEMENT_TIMEOUT_MS` | 30000 | Kill any single statement over this. |
| `PG_QUERY_TIMEOUT_MS` | 30000 | Client-side query timeout. |
| `PG_IDLE_TX_MS` | 30000 | Kill idle-in-transaction sessions. |
| `PG_IDLE_MS` / `PG_CONNECT_MS` | 30000 / 10000 | Idle / connect timeouts. |
| `PORTAL_MAX_IMAGE_BYTES` | 8 MB | Max resident photo upload. |
| `CORS_ORIGINS` | (open) | Restrict to known web/app origins in production. |
| `TLS_CERT` / `TLS_KEY` | — | Serve HTTPS directly (or terminate TLS at the LB). |

None of these change behaviour at pilot scale; they're the dials you turn when you
put LGERP behind real infrastructure.
