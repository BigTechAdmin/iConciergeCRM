# LGERP — Hardening Plan to Production
### A concrete, sequenced path from "feature-complete & tested" to "ready to run a real council"

_Companion to `PRODUCTION-READINESS.md`. That document says **what** is and isn't
ready; this one says **in what order to close the gap, why that order, and roughly
how big each piece is.**_

**How to read the sizes.** S / M / L are *relative effort at our current build
cadence*, not calendar promises: **S** ≈ a focused sitting or two, **M** ≈ a
solid chunk of work, **L** ≈ a multi-part effort with an external dependency or
real unknowns. Every item has a **"done when"** — a concrete, checkable finish
line, in the same spirit as the test suites (if you can't prove it, it isn't
done).

**Two gates to aim for, not one.** There's a big difference between *piloting*
(running LGERP in parallel alongside the council's existing system, no real money
riding on it) and *cutting over* (LGERP is the system of record). The plan is
sequenced so you reach the **pilot gate** as early as possible and retire the
scary unknowns there, then finish the rest before **go-live**.

---

## The shape of it

```
Phase 1  Prove it holds at scale        ─┐  (retire the biggest unknown first)
Phase 2  Lock down access                ├─ run in parallel
Phase 4  Statutory sign-off (external)  ─┘   start day one, long lead time
Phase 3  Get the council's real data in  ──  gates the PILOT
Phase 5  Financial reports & extracts    ──  attach to the Finance/GL module
Phase 6  Operational readiness           ──  gates GO-LIVE
```

Critical path is **1 → 3 → 6**. Phase 2 slides in alongside 1 (it's cheap and
must land before any real data does). Phase 4 is external, so it starts now and
runs the whole time. Phase 5 rides with the Finance module because most of those
reports reconcile the subledger *to the general ledger*.

---

## Phase 1 — Prove it holds at scale  ·  ✅ DONE

> **Result:** all three items complete. The prediction was right — the risk was
> algorithmic, not indexing. The levy ran **row-by-row (~22 queries per
> assessment)**; on a **50,000-assessment** roll that extrapolated to **~5.4
> minutes**. It was rebuilt to compute in memory and write set-based, and now runs
> in **~40 seconds — about 8× faster — with every correctness invariant still
> holding** (levy totals reconcile, GL balances Dr=Cr, subsidy splits to the cent).
> The interactive paths are all fast at 50k: register list **23 ms**, revenue
> report **0.7 s**, statutory statement **0.8 s**, s.721 aging **0.4 s**. EOFY
> roll-over of the full roll **~19 s**, interest preview **~12 s**.

| # | Work | Size | Status |
|---|---|---|---|
| 1.1 | **Bulk data generator** (`db/genroll.js`) — seeds *N* realistic assessments (categories, values, arrears, rebates, instalments), deterministic, ~3 s for 50k. | S | ✅ `node db/genroll.js 50000` |
| 1.2 | **Correctness at scale** (`db/scaletest.js`) — runs the rates invariants against the 50k roll: totals reconcile, GL balances, subsidy split. **16/16 pass at 50k.** | M | ✅ |
| 1.3 | **Profile & fix the hotspots** — found the row-by-row levy; rewrote it set-based (bulk charge insert + batch rebates + batch instalments), **8× faster**, correctness preserved (64/64 rates checks still green). | M–L | ✅ |

**What's left in this phase (optional, incremental):** the levy's remaining time
is in the bulk `INSERT` (~18 s of the 40 s) and the balance recompute (~11 s);
switching the insert to `COPY` and making the balance update set-based would take
a 50k levy toward ~15 s. Not required — 40 s for a once-a-year batch is fine, and
the daily interactive paths are already sub-second — but the headroom is there if
a much larger council needs it.

---

## Phase 2 — Lock down access  ·  ✅ DONE

> **Result:** all three items complete and covered by a new **27-check access-control
> test** (`db/authtest.js`), now part of the standard suite (total **147 checks**,
> all green). A Read-Only user is provably blocked (403) from every kind of write
> across property, customer and rates; role boundaries hold (a Finance user can
> receipt but cannot levy or change configuration); repeated wrong passwords lock
> an account (per-account, cleared by an administrator reset); and the API can
> serve HTTPS when given a certificate.

| # | Work | Size | Status |
|---|---|---|---|
| 2.1 | **Finish permission coverage** — a controller-level `@PermModule` tag now makes the guard require `<module>.view` for reads and `<module>.edit` for writes by default, so **every mutating endpoint is gated** (explicit `@RequirePermission` still wins for finer control, e.g. `rates.receipt`). | M | ✅ Read-Only blocked from all writes; asserted by the test. |
| 2.2 | **Login hardening** — persisted per-account lockout (5 wrong passwords → 15-minute lock, reset on success or admin reset) plus a lightweight in-memory per-account attempt throttle. Migration 0056. | S | ✅ Proven by the test. |
| 2.3 | **TLS / HTTPS** — the API serves HTTPS when `TLS_CERT` and `TLS_KEY` point to a certificate and key; otherwise HTTP (fine on a trusted localhost machine). | S–M | ✅ See "Turning on HTTPS" below. |

**Turning on HTTPS.** Set two environment variables before starting the API (in
`local-config.ps1` alongside `DATABASE_URL`), pointing at a certificate and its
private key:

```
$env:TLS_CERT = "C:\lgerp\certs\server.crt"
$env:TLS_KEY  = "C:\lgerp\certs\server.key"
```

With both set, the API listens on `https://…` and sign-in / session tokens are
never sent in the clear; without them it stays on HTTP (unchanged, fine for a
single trusted machine). For a multi-user or networked deployment, use a real
certificate (an internal CA or Let's Encrypt) rather than a self-signed one.

**Note on scope.** All seeded roles currently hold every module's `.view`, so
finishing coverage did not change what today's users can *read*; its effect is
that **writes now require the matching `.edit`/action permission**, which is the
security property that mattered. Read-level restrictions (e.g. a role that can
see rates but not customers) are already expressible with this same taxonomy if a
council wants them later.

---

## Phase 4 — Statutory sign-off  ·  ◐ worked examples done; professional review still needed

> **Result:** since there's no rating professional available yet, I did the part
> that doesn't need one — a **worked-examples validation**. `STATUTORY-WORKED-EXAMPLES.md`
> sets out, by hand, how each NSW figure is calculated (ad valorem + minimum s.548;
> pensioner concession 50%/$250/55% s.575; rate-peg cap s.506–508; full and
> ordinary-only exemptions s.555/556; postponement s.585–590; s.721 arrears aging)
> with the Act reference and the expected number, and a **24-check test**
> (`db/statutorytest.js`) runs the real engine on a controlled scenario and
> confirms every figure to the cent. This proves the *arithmetic* is right and
> gives a reviewer a precise document to check the *interpretation* against.
>
> **Still open:** this is a maths check, not a legal opinion. A rating
> professional / auditor should still review which sections apply and confirm
> eligibility — that's the one part of this whole plan that genuinely needs a
> human with the Act, and it's ready for them whenever one is available.

| # | Work | Size | Status |
|---|---|---|---|
| 4.0 | **Worked-examples validation** — hand-calculated NSW scenarios + a test asserting the engine matches, to the cent. | M | ✅ 24/24; `STATUTORY-WORKED-EXAMPLES.md` |
| 4.1 | **Professional review** — a rating specialist checks interpretation/eligibility against the worked examples. | L (external) | ⏳ needs a professional |
| 4.2 | **Fix what they flag** — each finding → a fix + a regression test. | M | ⏳ after 4.1 |

---

## Phase 3 — Get the council's real data in  ·  ✅ DONE (against a sample roll)

> **Result:** built end-to-end and covered by a **28-check migration test**
> (`db/migrationtest.js`). Because there's no real council dataset to hand, I
> generated a believable **legacy-council export** (a fictional NSW council,
> `sample-migration/roll.csv` — 2,000 assessments, ~$1.93 B land value, ~$1.5 M
> opening arrears, with its own control-totals file) standing in for what a
> council would supply. The migration loader (`db/migrate-roll.js`) brings the
> roll into LGERP — properties, owners, assessments, pensioner concessions and
> the opening balances brought forward — and it **reconciles to the cent** against
> the source control totals, per category and overall. After migration the new
> year's levy runs correctly on the roll (each balance = opening balance + new
> levy). When a real council's export arrives, the work is remapping the loader's
> column names to their format — the reconciliation harness is reusable as-is.

| # | Work | Size | Status |
|---|---|---|---|
| 3.0 | **Sample legacy dataset** — `sample-migration/make-sample.js` writes a realistic roll + control totals (deterministic). | S | ✅ |
| 3.1 | **Migration mapping** — `db/migrate-roll.js` loads the roll (properties, owners+roles, assessments, rebates, opening balances as dated arrears); fast, set-based, triggers disabled during load. | L (real source will need column remapping) | ✅ against the sample |
| 3.2 | **Balance reconciliation** — Σ migrated balances = source control totals, per category and total, **to the cent**; plus data-integrity checks (every assessment has an owner + address; pensioners carried across). | M | ✅ 28/28 |

**PILOT GATE:** Phases 1, 2 and 3 complete; Phase 4 validated by worked examples.
The remaining real-world step is running the loader against an *actual* council
export (remap columns) and reconciling that — the machinery is proven.

---

## Phase 5 — Financial reports & extracts  ·  with the Finance module

The remaining Civica reports — **Summary/Detail Trial Balance, Control Summary,
Rate Controls Totals, Rate Book Report, Rates History Listing**, and the
**mailhouse Notice extract + Housing (DVA) extract** — are mostly "prove the
subledger equals the ledger." That's what the General Ledger module is *for*, so
build these against it rather than before it.

| # | Work | Size | Done when |
|---|---|---|---|
| 5.1 | **Reconciliation reports** — Trial Balance (summary + detail), Control Summary, Rate Controls Totals. | M | Each matches the subledger and the GL for the same period. |
| 5.2 | **Statutory listings** — Rate Book Report, Rates History Listing. | M | Output matches worked examples from the Civica guide. |
| 5.3 | **Extracts** — bulk notice-extract file (mailhouse) and Housing extract. | M | A mailhouse can consume the notice file; the Housing extract matches the required format. |

---

## Phase 6 — Operational readiness  ·  the go-live gate

Nothing to do with features; everything to do with whether it survives the real
world. Non-negotiable before cutover.

| # | Work | Size | Done when |
|---|---|---|---|
| 6.1 | **Backup & restore** — automated backups, and a *restore that has actually been tested*. | M | You have restored the DB from a backup into a working system, on the clock. |
| 6.2 | **Disaster recovery & runbook** — what to do when it breaks, who does it, how long it takes. | S–M | A written runbook someone other than the author can follow. |
| 6.3 | **Monitoring & logging** — errors, slow queries and failed logins are visible and alert someone. | M | A deliberately-triggered error shows up where staff will see it. |
| 6.4 | **Staff UAT** — real council officers run their real month-end on the pilot data. | M | Sign-off from the people who'll use it daily. |

**GO-LIVE GATE:** all phases complete, Phase 4 **signed off**, Phase 6 done, and a
successful parallel run where LGERP matched the old system for at least one full
rating cycle.

---

## The honest summary

The distance from here to go-live is **not** more features — it's **proof**:
proof it's fast and correct at real size (Phase 1), proof it's locked down
(Phase 2), proof the real data comes across clean (Phase 3), proof the maths is
lawful (Phase 4), and proof it can be operated and recovered (Phase 6). Phase 5
is genuinely better done alongside the Finance module.

If you want the fastest route to *learning whether this is real*, drive straight
down the critical path to the **pilot gate** (Phases 1 → 2 → 3) and start Phase 4
in parallel today. A parallel run on one council's real roll will teach you more
than any amount of further building.

My suggestion for the very next step: **Phase 1.1 — the bulk data generator.**
It's small, it unlocks all of Phase 1, and it turns "we think it scales" into
something the test suite can actually check.
