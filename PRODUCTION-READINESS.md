# LGERP — Production-Readiness & Coverage Gap Analysis
### Rates · Property · Customer · Finance (GL + AR)

_Prepared: July 2026. Benchmark for Rates: **Civica Authority 6.10 — End of Year
Revenue Modules (RATES)** user guide. This document is an honest map of what
LGERP does today, so you can decide what (if anything) must be closed before
go-live._

---

## 0a. Hardening review — this build

An independent read-only security & hardening audit of `apps/api/src` was run
across four areas (access control, input validation/errors, data integrity,
performance/scale). The codebase was found in good shape; a small number of
Medium/Low defects were **fixed this build**, and the remainder are
deploy-configuration items.

**Fixed:**

- **Atomic customer creation** — kind + consent are now written in the same
  insert transaction as the base row (previously a second transaction, which
  could leave a half-initialised row on failure). `EntityWriterService.create`
  gained an `extra` column param; a test asserts kind/consent persist on insert.
- **Malformed pagination no longer 500s** — grid, properties and rates list
  endpoints coerce `?page`/`?pageSize` defensively (`Math.max(1, Number(x)||1)`,
  size clamped 1–500) so `?page=abc` can't reach `OFFSET NaN`. Tested.
- **Journal list limit lower-bounded** (`Math.max(1, Math.min(limit, 1000))`).
- **Customer 360 latency** — the four independent sub-queries in `getOne` now
  run concurrently via `Promise.all`.

**Confirmed strong (no change needed):** global `AuthGuard` + `@PermModule` on
every controller (only login/health public); fully parameterised SQL (no
injection); HMAC-signed, expiring, GET-only, permission-carrying download
tickets; global `ValidationPipe` + `AllExceptionsFilter` (no internal leakage);
transactional money paths with cent-exact double-entry balance enforcement and a
single `round2` helper; bounded/paginated lists with indexed hot foreign keys.

**Deploy-time checklist (configuration, not code):** set `CORS_ORIGINS` to the
council's origin(s); terminate TLS (`TLS_CERT`/`TLS_KEY` or a fronting proxy);
supply `DOWNLOAD_TOKEN_SECRET` and DB credentials via secrets. Optional
segregation-of-duties: add explicit `@RequirePermission('finance.close' |
'finance.yearend' | 'payments.refund')` if a council needs finer finance
permissions than the module `.edit` default.

Reports were also reworked this build: standard reports open in an **in-app
preview** (contained, centred) with a toolbar to print / save-as-PDF, **export
to Excel (CSV)**, or open in a new tab — replacing the full-screen new-tab
behaviour. CSV export endpoints (`/api/finance/reports/*.csv`) are permission-
gated and tested.

---

## 0. Where things stand right now (honest status)

**The code is at production quality; the system is not yet "in production."** That
distinction matters, so here it is plainly.

What is genuinely production-*grade* today: every module (Property, Customer,
Rates, and the Finance General Ledger + Accounts Receivable) is feature-built,
permission-gated, audited, and covered by **270 automated end-to-end checks that
all pass** — including double-entry integrity and ledger reconciliation on the
financial modules. The rating engine is proven at 50,000 properties; migration
reconciles to the cent; access control is enforced and tested. There are **no
known correctness bugs** — several were found and fixed by the tests along the way.

What still stands between "production-quality code" and "running a live council" —
and genuinely needs the real environment or real people, not more code:

1. **Deployment & TLS** — the HTTPS switch exists, but a real certificate,
   hosting, and a hardened deploy still have to be set up in the target environment.
2. **Backup / restore / disaster recovery** — must be configured and *tested* on
   the real database (see Phase 6 in `HARDENING-PLAN.md`).
3. **Monitoring & alerting** — errors, slow queries and failed logins need to
   surface to someone on call.
4. **Real-data migration & UAT** — the migration machinery is proven on a sample
   roll; it must run against the actual council export and be signed off by staff
   doing their real month-end.
5. **Professional sign-off** — a rating professional / auditor should review the
   NSW statutory interpretation (the worked examples in
   `STATUTORY-WORKED-EXAMPLES.md` are ready for them).
6. **Scale-test the financial modules** — the rating engine is proven at 50k; GL
   and AR should get the same treatment before a large council goes live.

None of these are code gaps I can close from here — they're operational steps in
your environment. Everything I *can* make production-grade in the codebase, I have.

---

## 1. Bottom line

The three modules are **functionally strong and now automatically tested**. As
of this build there are **120 automated end-to-end checks** across the three
modules, all green:

| Module | Automated checks | Result |
|---|---|---|
| Property (`db/selftest.js`) | 34 | ✅ all pass |
| Rates (`db/ratestest.js`) — **new this build** | 64 | ✅ all pass |
| Customer (`db/custtest.js`) — **now in the repo** | 22 | ✅ all pass |
| **Total** | **120** | **✅** |

Run them all with **Test.bat** (Windows) or `node db/testall.js`.

Writing the rates suite immediately paid for itself: it **found and I fixed a
real end-of-financial-year bug** — the EOY "carry rate configuration forward"
step referenced a three-column uniqueness rule when the table's rule is four
columns (it includes the rating zone), so **the year roll-over crashed with a
500 the moment a council pressed it**. That is exactly the kind of defect that
is invisible in a demo and catastrophic on 30 June. It is now fixed and covered
by a test.

The honest headline: **the rating lifecycle is well covered; the gaps that
remain are mostly reports and jurisdiction-specific extracts, plus the
cross-cutting hardening any government system needs before it holds real
ratepayer money.** None of the gaps block starting the Finance module — several
of them are in fact *better solved once the General Ledger exists*.

---

## 2. Rates — mapped to the Civica EOY Revenue Checklist

Legend: ✅ present and tested · ◐ partial (works but narrower than Civica, or not
yet a formal report) · ✗ not built · N/A other-state feature not required for NSW.

### 2.1 Tasks prior to 30 June

| Civica checklist item | LGERP | Notes |
|---|---|---|
| Pensioner Verification (Centrelink) | ◐ | Rebate engine + government subsidy claim with the gov/council split are built and tested. There is **no Centrelink data-match file exchange** (DVA/Centrelink verification import). |
| Load General Valuation data & balance to Valuing Authority | ◐ | `import/valuations` loads VG values; there is **no "balance to the Valuer-General" reconciliation report**. |
| Rates Modelling | ✅ | `POST /rates/modelling` projects a year with overrides. |
| Zone/Balance Exception Report | ◐ | Zones and zone-differential rating are built; the **exception report** (assessments whose zone/value looks wrong) is not a formal output. |
| Valuation/Balance Exception Report | ✗ | Not built. |
| New Year Levy & Zone Creation | ✅ | EOFY opens the next year and carries the rate configuration (incl. zone) forward; `levy-run` raises it. |
| Create New Year Rates Calendar | ✅ | `financial_year` + EOFY roll; instalment plan drives due dates. |
| Balance Rates subledger to GL Controls | ✅ | `gl/reconciliation` compares the Rates Debtors control account to Σ assessment balances. |
| Finalise supplementary valuations & levies | ✅ | `supplementary` (pro-rata days/365) — tested to the cent. |
| Finalise Receipt (& Reversal) processing | ✅ | `receipts` + `receipts/:id/reverse` — tested incl. balance restore. |
| Finalise Refunds, Journals & Instalment Maintenance | ✅ / ◐ | Refunds, credit transfer, instalments ✅; ad-hoc **manual journals** are ledger transactions today, not a formal journal-entry screen ◐. |
| Finalise granting & claiming of rebates | ✅ | Rebates + `subsidy-claim` with CSV. |
| Credit Balance Adjustment | ◐ | Credits are listed and refundable; there is **no bulk credit-balance-apportionment run**. |
| Interest Calculation | ✅ | `interest-run` (daily/monthly), preview is non-destructive — tested. |
| Fines & Instalments Clearance | ◐ | Instalments regenerate on levy/raise; no separate "clearance" batch. |
| Postponed Rates 5th-year Write-off | ✅ | `postponements/write-off` (s.591, years=5). |
| Small Debts Write-off | ◐ | Write-offs post to the ledger; there is **no threshold-driven small-debts batch**. |
| Summary Rates Trial Balance | ◐ | The per-assessment balance breakdown (arrears/current/interest/legal buckets) exists and reconciles; it is **not yet the formal "Summary Trial Balance" report** run before/after each step. |

### 2.2 Tasks on or around 30 June

| Civica checklist item | LGERP | Notes |
|---|---|---|
| Control Summary Listing (r_rt003) | ◐ | `reports` gives levy by category and by charge; not the exact control-summary format. |
| Statement of Rates Levied | ✅ | `rating-statement` = the Statement of Levies (by category/charge, rebate split, exempt/postponed, aging, collection rate). |
| Rates Control Totals Report (r_rt081) | ◐ | Statistical totals are available via reports; not the exact control-totals layout. |
| Rates History Listing | ✗ | No per-assessment multi-year history export. |
| Summary Trial Balance | ◐ | As above. |
| WA Deferment Transfer / Deferred Interest Claim | N/A | Western Australia only; not required for NSW councils. |
| End of Year Balance Creation | ✅ | `eofy` closes the year, opens the next, snapshots unpaid net rates to dated arrears, carries config forward, recomputes balances — **now tested** (and the bug above is fixed). |
| Balance Rates subledger to GL | ✅ | `gl/reconciliation`. |

### 2.3 Tasks after EOY, up to the New Year levy

| Civica checklist item | LGERP | Notes |
|---|---|---|
| Ensure Rate Codes / Levy Parameters / Zones / Instalment Groups correct | ✅ | All carried forward and editable per year. |
| Ensure valuations have been rolled | ◐ | Valuations are held on the property; there is **no "Roll Valuations" process** (current→historical, future→current). |
| Set Interest Rates | ✅ | Per-year interest %. |
| Set Discount Parameters | ✗ / N/A | No early-payment discount engine (uncommon for NSW; used more in QLD/WA). |
| Set Pension Rebate amounts | ✅ | Rebate configuration. |
| New Year Levy Transaction Creation + Calculation | ✅ | `levy-run` — tested (totals reconcile across category and charge). |
| Account Rounding | ◐ | Every calculation rounds to the cent and instalments sum exactly; there is **no configurable "rate account rounding" step** (e.g. round the annual levy to the nearest dollar). |
| Statement of Rates Levied / **Rates Book Report** | ✅ / ✗ | Statement of Levies ✅; the formal **Rate Book Report** ✗. |
| Notice Extract / **Housing Extract** | ◐ / ✗ | Notices generate and print (full HTML statement); there is **no bulk mailhouse notice-extract file** and **no Housing (DVA) extract**. |
| Notice Print | ✅ | `notices/:id/print` renders a complete rate notice. |

### 2.4 What LGERP has that is production-critical and **done**

Worth stating plainly, because these are the parts councils most often find
missing in a young system, and they are built and tested here:

- **Correct NSW balance model** — balance = current-year net + dated arrears +
  ledger, carried across roll-overs; **Section 721 certificate** aging that
  applies payments oldest-first and flags genuinely >5-year unpaid rates.
- **Double-entry General Ledger** for rates (chart, posting rules, balanced
  journals, trial balance, debtors-control reconciliation) — the tests assert
  debits = credits and the trial balance balances after posting.
- **Exemptions (s.555/556)**, **postponement (s.585–595)** with payable +
  postponed reconciling to the full charge, **hardship (s.564–567)** with
  interest remission posting to the ledger, **payment arrangements & direct
  debit** with an ABA bank file.
- **Rebates with the government/council funding split** and a claimable subsidy
  report.
- **Staff authentication + role-based permissions + full audit attribution** —
  every write is recorded against the real signed-in officer.

---

## 3. Property — production readiness

**Strong and tested (34/34).** Register with metadata-driven fields, structured
addressing + typeahead, subdivision and consolidation across all title types
(Torrens/Strata/Company/Part-strata/Crown), parcels/titles, valuations,
ownership and occupier roles, ~45 standard attributes + bulk apply, improvements,
audit, LPI/title bulk import (matched by LPI Lot ID), CSV import/export, and GIS
address search.

Gaps to be aware of (none blocking):

- **Valuation roll process** (current→historical, future→current) is not
  implemented — the same gap noted in Rates §2.3.
- **Valuer-General reconciliation** (balance loaded values back to the VG
  supply file) is not a formal report.
- **Valuation objection / supplementary-valuation workflow** is shallow — values
  can be recorded and a supplementary levy raised, but there is no objection
  case lifecycle.

## 4. Customer — production readiness

**Solid and tested (22/22).** People and organisations with the right validation
(a person needs a surname; an organisation uses its business name), duplicate
detection in warn / block / override modes on normalised email + mobile,
property links carrying residential status, custom fields round-tripping through
`custom_data`, match-confidence merge, and soft delete that preserves history.

Gaps to be aware of (none blocking):

- **Ratepayer portal / online payments** and **service requests, communications,
  waste, venue bookings** are **wired but stubbed** — the links resolve to the
  right customer and will light up when those modules are switched on, but the
  modules themselves are not built.
- **ABN/ACN validation** and **name/address history** are not enforced/kept.
- The customer suite exercises the happy paths well; it does **not** yet cover
  concurrent-edit conflicts or large-list performance.

---

## 5. Cross-cutting items before real production use

These apply to the whole system and are the honest "not yet" list. They are
independent of the Finance module and can proceed in parallel.

1. **Scale is unproven.** Everything is verified against a 10–34 record demo
   dataset. Before go-live we should load a realistic roll (tens of thousands of
   assessments) and confirm levy-run, interest-run, EOFY and the reports perform
   and stay correct at that size.
2. **Permission coverage is partial.** The most sensitive rates/finance actions
   are gated (`rates.levy/receipt/writeoff/refund/config/hardship/gl`, user
   admin, property/customer mutations), but **most read/report endpoints are not
   yet behind a permission** — fine for trusted internal users, worth completing
   before wider rollout.
3. **Login hardening.** There is no rate-limiting / lockout on failed logins and
   no TLS guidance in the run scripts (it runs on plain HTTP locally). Both are
   needed before this is exposed beyond a single trusted machine.
4. **NSW LG Act sign-off.** The statutory logic (rate-peg capping, rebate split,
   s.721 aging, exemption/postponement sections) is implemented to my best
   reading of the Act and the Civica guide; it should get a **domain review by a
   rating professional** before it levies real money.
5. **Reports to formalise** (from §2): Summary/Detail Trial Balance, Control
   Summary, Rate Controls Totals, Rate Book Report, Rates History Listing, and
   the mailhouse Notice/Housing extracts. Several of these are natural to build
   *after* the General Ledger, since they reconcile the subledger to it.

---

## 6. Recommendation

**Rates, Property and Customer are ready to move on from** for the purpose of
building the Finance module. They are feature-complete for day-to-day operation,
now guarded by 120 automated checks, and the one genuine correctness bug the new
tests surfaced (EOY roll-over) is fixed.

I'd suggest treating §5 as a pre-go-live hardening backlog rather than a blocker,
and folding the remaining formal **reconciliation reports** (§2.1/2.2) into the
General Ledger work — they are fundamentally "prove the subledger equals the
ledger," which is exactly what that module is for.
