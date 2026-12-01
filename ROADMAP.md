# LGERP — Roadmap & Standing Commitments

> This file is the durable memory of where LGERP is going. It is kept in the
> repository on purpose: it travels with the code, survives across sessions, and
> is the first place to look before starting new work. Update it whenever scope,
> priorities, or the regression policy change.

_Last reviewed: 2026 build (finance core completed; Property, Rates, Customer,
Financials built to a deployable code standard)._

## The vision

LGERP is being built to be **the most modern local-government ERP on the
market** — and, critically, one that is:

- **Natively multi-tenant SaaS** — one metadata-driven platform, one database per
  council in a shared `property` schema, tenant-resolved per request. Not a
  desktop product retrofitted to the web.
- **Metadata-driven and configurable** — configurable fields, lookups, grids,
  sequences and document templates across every module, so a council can shape
  the system without code changes.
- **Paired with a native mobile app** — a first-class mobile surface (field
  officers, inspections, meter/asset capture, approvals on the go), not a
  responsive afterthought. This is a core differentiator: competing offerings are
  not built as native SaaS with a native mobile companion, and LGERP should keep
  that lead.

Every new module is judged against that bar: modern, practical, user-friendly,
consistent with the rest of the system, and reconciled/tested end to end.

## Committed — must build (flagged, not yet started)

These were explicitly identified and deferred; they are on the critical path to a
council actually closing its books and are recorded here so they are never lost.

### 0. ~~Service Requests / CRM module~~ — **DONE**
Built as the **Service Requests** module (migration 0066 + seed 0029). A council's
customer request management, linked to customer + property throughout: log a
request against a customer and property, classified by a category + request type
that carries its own SLA, routing (action group / department / responsible email)
and per-type **workflow**; drive it Received → Under Investigation → Being Actioned
→ Finalised with SLA-derived due dates, an audited status history, comments,
communications (shared timeline) and a satisfaction rating. Full UI: a dashboard
(KPI tiles, monthly line chart, lodged-by + SLA donuts), a searchable list with the
per-row action menu (View/Comment/Change Status/Finalise/History/Assign/Reallocate/
Customer/Communication/Edit/Delete), a **kanban board**, create/edit + rich detail
with the workflow, the **request-type catalogue** with the full config modal,
ratings, and the statistics breakdowns (division/department/section/type, monthly
bar, service-standards/SLA reporting). Linked back from the **Customer 360**
(Service Requests tab + cog). Covered by the **Service Requests / CRM** suite (36
checks). Still open as future depth: a Property-360 requests tab, drag-and-drop on
the kanban, group/child requests UI, request-attachments, customer self-service
portal submission, and outbound email/SMS on status change.

### 1. ~~Fixed-asset register with depreciation~~ — **DONE** (Assets module)
Built as the **Assets** module (migration 0064): register with **componentisation**
(AASB 116), straight-line **depreciation posting by function** via the
cost-centre dimension, **revaluation** (net method → Asset Revaluation Reserve),
**disposals** (gain/loss), and **Special Schedule 7** condition capture. PP&E
(1400) and accumulated depreciation (1490) are now register-backed and reconcile
to the ledger at every step. **Strategic Asset Management (IP&R) — DONE** (migration
0085): condition-assessment history (deterioration over time), criticality &
target condition, a renewal forecast (remaining life → renewal-year demand profile),
a forward works program (renewal/maintenance/upgrade/new, funded vs unfunded gap),
levels of service per class, an Asset Management Plan register, and a completed
Special Schedule 7 / Report on Infrastructure Assets with the backlog, required-vs-
actual maintenance and the three IP&R ratios (backlog / maintenance / renewals).
**Strategic Asset Management phase 2 — DONE** (migration 0086 + seed 0044):
**predictive deterioration modelling** (per-class models with an intervention
condition; each asset's decline rate derived from its own assessment history, else
the class model, else useful life; a projected 10-year network condition profile
and the assets reaching intervention within the horizon), **work-order-level
maintenance management** (planned/reactive/inspection/breakdown work orders with
priority, status, estimated vs actual cost and a summary), **work-in-progress
capitalisation** (WIP asset → Dr 1450 costs → capitalise Dr PP&E / Cr 1450, then
depreciate; account **1450 Work in Progress** added and folded into the register
reconciliation so assets under construction still tie to the GL), **impairment**
(AASB 136: Dr **5900** Asset Impairment Losses / Cr 1490, from a recoverable amount
or a direct write-down), **spatial/GIS location** (latitude/longitude on every asset
with an on-screen map), and **configurable custom fields** on the asset entity. The
Asset Management Plans now carry the full IP&R narrative (lifecycle strategy, demand
forecast, risk summary, financial summary, improvement plan, key assumptions and a
data-confidence grade). Still open as future depth: write-down/diminishing
depreciation methods.

### 1b. ~~Legacy data-import layer + guided migration wizard~~ — **DONE**
Built as the **Migration / onboarding** module (`apps/api/src/migration`, no new
DB tables — it writes through the existing schema). A guided **Set Up Your
Council** wizard (Administration menu) loads each legacy dataset in the correct
order — chart of accounts → properties → customers → rate assessments → sundry
debtors → creditors → fixed assets → verify — with upload → auto-column-match →
**preview** (validate, no writes) → **load** (commit). Every money dataset posts a
balanced opening journal and reconciles to its GL control account (rates→1200,
AR→1210, AP→2100, assets→1400/1490); the final Verify step confirms the trial
balance and every sub-ledger tie. Covered by the **Onboarding / migration wizard**
suite (45 checks). Property/customer master data reuse the existing metadata
importer. Still open as future depth: opening-balance dates tied to a chosen
go-live period; rate-arrears aging by origin year on import; asset componentised
opening balances; a downloadable pre-flight reconciliation report.

### 2. ~~Statutory annual financial statements~~ — **DONE** (GPFS module)
Built as the **Statements** module (`apps/api/src/statements`, no new DB tables —
it reads the ledger). The NSW **Code of Accounting Practice / AASB general-purpose
financial statements**, each reconciling to the GL and carrying a prior-year
comparative:
- **Income Statement** and **Statement of Financial Position** (with comparatives).
- **Statement of Cash Flows** (direct method; operating/investing/financing tie to
  the movement in cash & cash equivalents = accounts 1100 + 1150).
- **Statement of Changes in Equity** (opening + net result + revaluation +
  transfers = closing = balance-sheet equity).
- **Special Schedule 2** (income & expenses by function) and **Special Schedule 7**
  (asset condition & replacement cost).
- **Notes** — cash, receivables, payables, IPP&E movement (opening / additions /
  revaluation / disposals / depreciation / closing), restricted reserves.
- A combined **annual package** with a printable HTML set, and an
  **Annual Statements (GPFS)** screen in Financials with a year selector.
- **Performance measurement ratios** — the NSW OLG "Your Council" indicators
  (operating performance, own-source revenue, unrestricted current, debt service
  cover, rates & annual charges outstanding %, cash expense cover) plus the SS7
  infrastructure ratios (asset renewals, backlog, maintenance). Each shows its
  value, the OLG benchmark and a Meets/Review result; ratios needing data the
  system doesn't yet model (borrowings, a maintenance register, a
  cost-to-satisfactory-standard estimate) are flagged **Needs data** rather than
  fabricated. On the GPFS screen and in the printable package.
Covered by the **Annual financial statements (GPFS)** suite (39 checks). Still open
as future depth: full note disclosures (employee benefits, contingencies,
related parties), the cash-flow reconciliation note (indirect method), capturing
the data behind the "Needs data" ratios, and audit-certificate formatting.

**All committed items are complete** — Service Requests / CRM (section 0), Assets,
the migration wizard, and the statutory statements + ratios. Also delivered since:
the grid permission gate, property import templates, and **subdivision proposals**
(the i_pr050 proposal form, a rates assessment for each subdivided parcel, and
parcel maintenance). Candidate next builds: the procurement chain (see Backlog),
customer self-service portal, or the native mobile surface.

## Backlog — known deferred capability

Surfaced by the four-module completeness review. Not yet scheduled; grouped by
area. (Bank reconciliation, BAS/GST, and the cost-centre/function dimension were
in this list and are now **done**.)

- **⭐ s7.11 developer-contributions register** — **DONE** (Contributions module,
  migration 0082): contribution **plans** (s7.11 / s7.12 / planning agreement) each
  with a **rate schedule** (per dwelling / per lot / per m² / % of cost / fixed);
  contributions **levied** against a development application from a rate (amount
  computed from the app's dwellings/lots/cost); **receipting** posts the income to
  the GL (Dr Cash / Cr the plan's contribution-income account) so the money
  reconciles; **expenditure** drawdown against the plan; and each plan reports its
  **restricted balance = received − spent**. Surfaced as a "Developer Contributions"
  workspace (Dashboard / Plans / Register) and a Contributions tab on the
  application. 22 checks within the planning suite. _Still open contributions
  depth:_ full restricted-reserve transfer accounting (recognise → transfer to a
  reserve equity account → draw back on spend) rather than income-on-receipt +
  register memo; catchment mapping; and the formal s7.11 annual expenditure return.

- **Finance:** ~~procurement chain (requisition → PO → goods receipt → 3-way match
  → liquidation, with commitments netting against budget)~~ — **DONE** (Procurement
  & Purchasing module, migration 0079): requisition → PO → goods receipt → 3-way
  match → AP bill, with GL commitment accounting that reserves budget on approval
  and liquidates it as matched invoices post; requisition-required + dual-approval
  thresholds; PO carry-forward of open commitments at year end; budget-availability
  screen. 31-check suite. _Still open finance depth:_ investments/treasury register
  (s625 compliance); grants register & acquittals with restricted-cash tie-out;
  quarterly budget review (QBRS) and original-vs-revised budgets; cheque run /
  positive-pay for AP; goods-received-not-invoiced (GRNI) accrual on receipt;
  AP invoice-approval workflow and journal authorisation (segregation of duties
  beyond the single `finance.edit`).
- **Customer / CRM:** service requests / cases; customer self-service portal;
  outbound email/SMS wired to the communications timeline with templates and
  delivery tracking; enforcement of `do_not_contact` / `preferred_channel`.
- **Building & Planning / Development Assessment:** ~~development applications,
  subdivisions, complying development, certificates, NSW Planning Portal~~ —
  **DONE** (Planning module, migration 0080): a unified application register where
  the TYPE (DA / CDC / CC / OC / Subdivision Certificate / s68 / s4.55 modification)
  drives the workflow, the NSW **statutory assessment clock** (net days, with
  stop-the-clock while awaiting information), notification, referrals (internal +
  external concurrence), standard conditions-of-consent library, public
  submissions, fees (receipting posts income to the GL), determination
  (approve/refuse/defer with consent + lapse dates) onto a public register, plus a
  clock watchlist dashboard and statistics. **Portal-ready** for the NSW Planning
  Portal (ePlanning): the PAN + lodgement source are stored and a config-gated
  ingest endpoint accepts a portal payload — live two-way sync needs the council's
  ePlanning API credentials and is off by default. _Depth pass (migration 0081):_
  multi-role **parties** (applicant / owner / builder / certifier(PCA) / surveyor /
  engineer / architect / objector), each optionally linked to a customer with a
  licence number and notification preference; **multiple properties** per
  application with a subject-vs-neighbour flag (adjoining-owner backbone);
  **inspections** (book + record outcome); **appeals/reviews** and
  **breach/enforcement** registers tied to the consent; a configurable lodgement
  **checklist** that gates determination until required items are satisfied; and
  **related applications / child certificates** (create a CC/OC/Subdivision from an
  approved DA, copying property + parties). The tabs are surfaced as left-hand menu
  items and the linked property + owner open from the application's action menu and
  detail (cross-module deep links). _Second depth pass:_ the per-category **search
  screens** (Development Applications / Modifications / Complying Development /
  Construction & Occupation Certificates / Subdivisions / s68 — each its own
  left-hand menu item filtering the register), the in-workspace tab pills removed
  in favour of the sidebar, the **s7.11 contributions register** (migration 0082,
  see the starred item), and the **statutory fee-scale calculator + saved quotes**
  (migration 0083 + seed 0042: the NSW cost-of-works fee scale as configurable
  bands → base + rate/$1,000; a saved, recallable fee quote that applies to the
  application as a payable fee). 104-check suite. _Still open planning depth
  (next tranche):_ binary document/plan attachments (→ EDRMS/records phase),
  templated acknowledgement letters/notices tied to parties + workflow actions,
  multi-line ABS-coded development detail with the monthly ABS building-activity
  return, and the resident-facing view once the native mobile app is built.
- **New modules (sidebar "coming soon"):** Permits; Waste/booking; venue bookings.
- **Property/GIS:** true spatial (PostGIS) geometry + boundary editing; live
  s10.7 planning-certificate content from a planning/LEP dataset.
- **Property (Authority 6.10 coverage review):** ✅ **Done this build** — structured
  attribute types carrying up to 4 coded sub-fields + an amount (feeding the s10.7
  certificate notations); adjoining-owner notification letter generation (owner +
  occupier) from a property multi-select; building-improvement characteristic code
  tables with the improvement type→classification→sub-type hierarchy (+ lining /
  ceiling / quality / condition); user-extensible parcel status types (with sort +
  plot-on-map/QAS attribute flags); legacy pipe-delimited flat-file extracts
  (parcels-for-mapping / building-development / companion-animal-owners / DataWorks);
  and the custom-fields-always-in-import/export-templates guarantee. _Still deferred:_
  true spatial (PostGIS) geometry so notifications can be genuinely map/adjacency
  driven; street block segmentation + directory reference + per-suburb web-mapping
  flag. (Level/Unit-type address code tables were added the prior build.)
- **Platform:** the **native mobile app**; certified AusPost address-validation
  provider; deployment/ops hardening (see `PRODUCTION-READINESS.md`).
- **Records / EDRMS integration (flagged for later — important):** every
  attachment and every system-generated document (service-request photos/files,
  rate notices, letters, certificates, receipts, statements, etc.) must be able to
  be pushed to the council's **EDRMS** (e.g. Micro Focus / OpenText **Content
  Manager** (formerly TRIM/HP RM), Objective, or similar) **and/or** into the
  **Records Management module we will build later**. Design implication for
  everything built from now on: route all binary content through a **single
  document/attachment service** with a stable abstraction (id, entity link,
  title, classification, mime, bytes/URI, metadata) rather than per-module
  storage, so a records backend can be swapped in behind it. The current
  `sr_attachment` (bytea-in-DB) is deliberately behind a small service boundary
  for exactly this reason — a future records layer should offer pluggable targets:
  keep-in-DB, object storage, and **EDRMS connector(s)** that register the document
  against a record/container with the right retention class and return the EDRMS
  reference. New document/attachment features should NOT hard-code DB storage;
  they should call the shared service so EDRMS routing is a config concern, not a
  rewrite. (Ties to the earlier note about optional object-storage offload for
  attachments.)

## People & Payroll — module roadmap (Employment-Hero-parity + beyond)

The People & Payroll suite is being built to match and exceed Employment Hero.
Progress and the explicitly-requested wishlist:

- ✅ **Payroll with real Award interpretation** — data-driven `award_rule` engine
  (NSW LG (State) Award 2023), **now maintainable in-app** (a coordinator can
  edit a rate / clause or add a council rule without a code change; core
  interpretation codes are value-editable but not deletable).
- ✅ **ATO PAYG (Schedule 1)** and ✅ **Single Touch Payroll Phase 2** (report +
  register).
- ✅ **Org structure (variable depth), positions, onboarding & offboarding** —
  onboarding **can create a brand-new starter inline** when they are not yet in
  the system.
- ✅ **HR forms (editable field defs), performance, salary reviews, WHS, Time &
  Attendance** (per-day comment + "not in that day").
- ✅ **Employee self-service portal ("My Workspace")** — profile, roster,
  timesheets, payslips, forms/leave, reviews; scoped to the acting user only.
- ✅ **Rostering / scheduling** — weekly grid, draft → publish, coverage, open
  shifts, weekend/PH award flags; feeds self-service "My Roster".
- ⏸️ **PARKED (come back to these): integrated LMS** and **e-signature contract
  packs.** Deferred at the user's request on the 2026 People-suite build; both
  are buildable modules — resume when parity/offline work is settled.
- ⏳ **Still open (buildable):** benefits / discounts marketplace.
- 🚫 **Cannot ship as working software here (need licensing / app-store /
  certification):** the **native mobile app** and a **native payments / super
  clearing house.** LGERP can still produce what these consume — a responsive
  PWA/offline surface (see below) and ABA / SuperStream files.

## Offline-first — standing requirement (applies to EVERY module, current & future)

The web app **and** the eventual native mobile app must keep working when the
user loses connectivity, **without ever causing a data-integrity problem** in
anything already built or built later. This is a standing design rule, not a
one-off feature: every new screen/endpoint is judged against it.

Design (the generic framework, so it covers future modules automatically):

- **App shell offline** — a service worker precaches the built SPA so it loads
  with no network.
- **Reads offline** — successful GETs are cached (IndexedDB) at the single
  `api.ts` transport choke point; offline reads are served from that cache and
  clearly badged as "showing saved data".
- **Writes offline** — mutating calls are placed in a durable **outbox**
  (IndexedDB) with a client-generated **idempotency key**, and shown to the user
  as **"pending sync"** (never silently pretended-committed). On reconnect the
  outbox replays **in order**.
- **No double-posts / no silent overwrites (the integrity guarantees):**
  - the server honours the **idempotency key** (`platform.idempotency_key`): a
    replayed key returns the stored response instead of re-executing, so a lost
    response can never create a duplicate;
  - queued writes replay in submission order; a replay that fails validation or
    hits a conflict is **surfaced to the user to resolve**, not dropped or forced;
  - offline creates that need a server id stay flagged as pending until the sync
    returns the real id (no fabricated ids leak into later edits).
- **Native mobile** reuses the same outbox + idempotency contract, so the phone
  and the web app converge safely on the same API.

## Driving Range (Hudson Park) — module roadmap

Built as a sub-section of **Venues & Fields** (it's a bookable facility, but with
distinct mechanics that warrant tailored screens). Delivered this build (staff /
admin Phase-1 "Must" core):

- ✅ **Bays** — individually-numbered hitting positions with attributes (covered,
  floodlit, accessible, coaching, left-handed, target, dispenser) and in-service /
  out-of-service / maintenance status.
- ✅ **Products** — ball buckets, prepaid value cards, club hire, Kids Club, with
  balls-granted + price + GST; seeded from the indicative fee schedule.
- ✅ **Prepaid ball-credit ledger** — per-customer balance in balls, backed by an
  **append-only** `range_ball_movement` ledger (DB trigger blocks UPDATE/DELETE);
  value-card purchase credits balls, check-in / top-up dispenses them, staff
  adjust with a mandatory reason, running balance on every row, and a liability
  report (balls + $ estimate).
- ✅ **Bay bookings** — book a bay for a date/time/duration, clash-prevented,
  peak/off-peak band from the weekday's peak window, `HP######` reference + token,
  concurrent-booking limit; check-in (dispenses from balance), no-show, complete,
  move bay, buy more balls mid-session.
- ✅ **Bay board** — a live per-day grid of every bay for the front counter, with
  the quick actions inline.
- ✅ **Config** — booking rules (window, lead, durations, grace, max concurrent,
  walk-up hold %, peak surcharge, ref prefix, value-card expiry) + trading hours
  and peak bands per weekday.

Delivered this build (staff / admin **Phase-2**, migration `0171` + seed `0071`):

- ✅ **Coaches & lessons** — accredited coaches with permit number/expiry (expired
  permits flagged), credentials, fee arrangement and status; weekly availability
  windows per coach/bay; lesson booking (`LS######`) that enforces the coach's
  availability window, prevents coach double-booking and bay clashes (against both
  bookings and other lessons); complete / no-show / cancel with attendance.
- ✅ **Programs & enrolments (Kids Club etc.)** — programs with type, age band,
  capacity, price, inclusions and sessions; enrolment (`EN######`) that validates
  junior age against the band, auto-waitlists past capacity, and promotes from the
  waitlist (capacity-checked).
- ✅ **Household members** — dependants under a customer account (DOB→age,
  emergency contact, medical notes) used for junior enrolment.
- ✅ **Gift vouchers & promotions** — dollar/product vouchers with an **ACL 3-year
  minimum expiry** enforced, redeem/void with running remaining balance; promo
  codes (percent/amount, window, max-uses) with an apply/validate endpoint.
- ✅ **Closures & waiting list** — range/bay closures that cancel the bookings they
  cover and apply the refund treatment (a full refund credits prepaid balls back);
  per-day waiting list with offer (timed claim window) / claim / cancel.
- ✅ **Devices** — ball dispensers, kiosks and POS terminals with status
  (online/offline/fault), firmware, health and heartbeat (last-seen, stale flag).
- ✅ **Notifications** — template catalogue (email/sms/push, merge fields) and an
  outbound send-and-log with rendered content.
- ✅ **Orders & payments** — counter orders (`OR######`) with part-payment, voucher
  redemption as a tender, refund (reverses captured payments) and cancel; an
  append order/payment trail for the counter.

**Deferred to later phases** (in the spec, not yet built): the customer-facing
web/app booking journey and wallet passes; a self-service coach portal; SMS/email
delivery gateways (messages are rendered and logged, not yet dispatched);
degraded-mode / offline handling for on-site hardware; live dispenser telemetry;
and the full finance reconciliation/BPOINT settlement wiring (orders price and
record; payment capture reuses the existing payments register when connected).

## UI placeholders — visible but not yet functional (as of this build)

An honest map of everything the UI shows that doesn't do real work yet, so it's
never a surprise. Grouped by *why* it isn't functional.

**A. Needs a whole new module (deferred — see Backlog above):**
- Customer grid cog + 360 tabs: Service Requests (AI / Create / Show), Venue
  Bookings (Create / Show), Waste (Book / Show), Councillors, Generate Password
  (Customer Portal).
- Property grid cog: Show Service Requests, Show Waste Bookings, Add / View
  Dangerous Dog (Animals).
- Sidebar "Coming soon": Permits, Service Requests. (Assets is now a live module.)

**B. Data already exists — buildable now without a new module:**
- ~~**Show Customer Payments** (customer cog)~~ — **DONE**: now opens the 360 on a
  live **Payments** tab showing rates + AR receipts with a total.
- ~~**Show Customer Communications** (customer cog)~~ — **DONE**: now opens the 360
  on the live Communications tab.
- ~~**Merge review → Communications tab**~~ — **DONE**: now lists both customers'
  communications and shows they'll be carried to the survivor.
- Property cog **Pay Rates / Show Payments** — currently open the rates
  assessment ledger; could route to a dedicated receipting flow. _(still open)_

**C. Config-gated integrations (functional once connected — not stubs):**
- AusPost address validation (needs a certified provider URL/key).
- GIS external geocoding (falls back to the internal street register until set).

Note: on the Property side, **Show Customer** and **Show Rates** cog actions are
fully live. The dead customer-side cogs are Payments and Communications only.

## Standing commitment — no regressions

Correctness is not allowed to go backwards. The rule for every change:

1. **Every module ships with an automated test suite.** They live in `db/*test.js`
   and each builds a throwaway database, migrates + seeds, starts the API, and
   asserts behaviour and (for anything touching money) **reconciliation to the
   general ledger**.
2. **The full suite must be green before any delivery.** `node db/testall.js`
   runs all suites; the Windows path is `test-windows.ps1` / `Test.bat`. As of
   this build: **19 suites, 1071 checks, all passing** — Property (81), Rates (133, incl. per-fund GL attribution, Special Schedule 1, SPFS + a full NSW-compliant rates notice), Service Requests / CRM (86), Building & Planning (122, incl. contribution indexation), Permits & Approvals (47), Fixed Assets (82), Onboarding (48), Finance GL (118, incl. Investment/Borrowings/Grants/Reserves registers, QBRS/revised budget and fund accounting), GPFS (42, incl. Note 17 borrowings, debt-service ratio, SS1 + SPFS), Procurement (31), Fees & Charges (31), Payments (24), Cost Allocation (20), Customer,
   Access control (60, incl. grid-view permission gating, per-module attachment authorisation, tenant council-code validation and GET-only download tickets), Data migration,
   Statutory worked examples, Finance GL, AR, AP, Fixed Assets, Onboarding /
   migration wizard, and Annual financial statements (GPFS, 39). The Service
   Requests suite grew from 36 → 60 with the workflow-builder, editable-SLA and
   AI-intake coverage added this build.
3. **New features extend the suites** — a feature isn't done until it has checks,
   and existing checks still pass. Bugs found get a regression check so they
   can't come back.
4. **Migrations install clean-room** — the whole schema builds from an empty
   database in order, every time.
5. **The delivered package is always ONE folder.** Build `LGERP.zip` with
   `bash package.sh` — never by hand. The archive MUST contain a single
   top-level `lgerp/` folder (so unzipping gives one folder, not loose files),
   MUST include the pre-built `dist` for api and web, and MUST exclude
   `node_modules`/`.git`. The script zips from the parent directory (never
   `cd`s in and zips `.`) and self-verifies all three before finishing.

If a change would trade any of this away for speed, that trade-off is raised
first, not made silently.

## How this file is maintained

- Move an item from **Committed/Backlog** into a module build when it's started;
  record the outcome in `WHATS-NEW.md` and the detail in `SYSTEM-STATUS.md`.
- Keep the "done" notes here honest — strike items as they land (as bank rec,
  BAS, and cost-centres were this build).
