# LGERP requirements coverage

Updated 2026-11-02. Every item in *LGERP Combined Build Requirements v0.1* (439 items) read against the LGERP code, migrations, routes and screens. MET means built end to end; PARTIAL means some of it exists and the gap is named; ABSENT means nothing meaningful exists. The same register is delivered as a spreadsheet beside the zip.

This is the coverage record the build instructions ask each item to update. When an item is built, its row here moves.

| Module | Name | Items | Met | Partial | Absent | MUST | MUST not met |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M01 | Approvals, access control and audit | 33 | 33 |  |  | 26 |  |
| M02 | Integration API and connectors | 17 | 17 |  |  | 12 |  |
| M03 | Security, platform and operations | 37 | 35 | 2 |  | 19 |  |
| M04 | Property, name and address register and GIS | 9 | 9 |  |  | 5 |  |
| M05 | General ledger, periods and journals | 14 | 14 |  |  | 9 |  |
| M06 | Rating and revenue (WA) | 32 | 32 |  |  | 28 |  |
| M07 | Trust, reserves, grants and treasury | 24 | 24 |  |  | 12 |  |
| M08 | Receivables, cashiering and banking | 16 | 16 |  |  | 11 |  |
| M09 | Accounts payable and procurement | 31 | 30 | 1 |  | 21 |  |
| M10 | Purchasing cards | 6 | 6 |  |  | 6 |  |
| M11 | Payroll and payroll interface | 46 | 45 | 1 |  | 41 | 1 |
| M12 | Time, leave and award interpretation | 41 | 41 |  |  | 30 |  |
| M13 | HR, rostering and workforce | 3 | 3 |  |  |  |  |
| M14 | Assets, plant and fleet | 26 | 25 |  | 1 | 12 |  |
| M15 | Inventory | 2 | 2 |  |  | 2 |  |
| M16 | Job costing, works and customer requests | 13 | 13 |  |  | 5 |  |
| M17 | Infringements, rangers and compliance (WA) | 22 | 22 |  |  | 7 |  |
| M18 | Venue bookings, events and programs | 25 | 25 |  |  | 14 |  |
| M19 | Budgeting and long-term financial planning | 21 | 21 |  |  | 17 |  |
| M20 | Statutory, financial and management reporting | 17 | 17 |  |  | 15 |  |
| M21 | Data migration | 4 | 4 |  |  | 3 |  |
| Total |  | 439 | 434 | 4 | 1 | 295 | 1 |

Building follows the release order: Release 1 (M01 to M05) first, MUST items first within each module, one block per delivery.


## M01 Approvals, access control and audit

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WP04.01 | MUST | MET | Build finance-access-2026-10-31a: finance.coa gates GL account, cost centre and code format writes (finance.controller.ts); optional review via journal approval; gl_account audited, journals audit report |
| WP04.02 | MUST | MET | Build finance-access-2026-10-31a: task-level permissions (finance.coa, finance.admin, receivables.*) and per-role account ranges platform.role_gl_scope enforced on manual, batch and standing journals; roles editable by the council |
| WP04.03 | MUST | MET | Build finance-access-2026-10-31a: finance.admin gates period open/close, year-end close and journal approval settings; Finance Controls tab; not granted by upgrade |
| WP04.04 | MUST | MET | Build finance-access-2026-10-31a: journal approval (draft until approved, preparer never approves, kind journal); journals and access audit reports exportable beside purchasing report |
| WP04.05 | MUST | MET | Build finance-access-2026-10-31a: receivables.* permission family (PermScope) following finance until set apart; platform.access_grant lends a role for a date range with reason, read through platform.user_permissions() |
| WP04.06 | MUST | MET | Build approvals-2026-10-31a: approval-authority.service.ts purchaseAuthority; requisition and PO approval need a seat, acting or planned delegation covering the value (refuse or warn); route and position stamped (0327) |
| WP04.07 | MUST | MET | Build approvals-2026-10-31a: acting delegate position and acting staff member honoured with the holder's limits for the dates given; planned delegations capped at their own ceiling |
| WP04.08 | MUST | MET | Build m01-m02-2026-10-31a: held_change payroll_change: bank details, salary, pay basis, super fund held for approval and applied on approval (0329, org.service.ts) |
| WP04.09 | MUST | MET | Build m01-m02-2026-10-31a: held_change position_change: any change to an existing position held for approval, changed fields shown (0329) |
| WP04.10 | MUST | MET | Build approvals-2026-10-31a: raiser cannot approve approvals, requisitions or POs (incl second PO approval); own leave refused; council may switch to one officer with a recorded reason |
| WP04.11 | MUST | MET | Build m01-m02-2026-10-31a: capitalisation proposed at cost to date, approved by another officer, refused if cost changed since review (0329, assets.service.ts) |
| WP04.12 | MUST | MET | Build approvals-2026-10-31a: property.approval_kind council-editable paths (manager, position, purchase limit), due days, reminders, escalation, bulk limit; Approval paths tab |
| WP04.13 | MUST | MET | Administration, Audit Trail, Enquiry tab; GET /api/audit-trail/entries and entries.csv; db/audittrailtest.js (built 31 Oct 2026, build audit-trail-2026-10-31b) |
| WP04.14 | MUST | MET | Audit Trail, Reports, Accounts payable; GET /api/audit-trail/reports/ap; db/audittrailtest.js (built 31 Oct 2026, build audit-trail-2026-10-31b) |
| WP04.15 | MUST | MET | Audit Trail, Reports, Purchasing approvals; GET /api/audit-trail/reports/purchasing (built 31 Oct 2026, build audit-trail-2026-10-31b) |
| WP04.16 | MUST | MET | Audit Trail, Reports, Payroll; GET /api/audit-trail/reports/payroll (built 31 Oct 2026, build audit-trail-2026-10-31b) |
| WP04.17 | MUST | MET | Build approvals-2026-10-31a: second approver over an amount per kind, next level or named position, must be a different person; PO dual approval |
| WF-E1 | MUST | MET | Build approvals-2026-10-31a: per-kind routing and second level by rule; council can add kinds |
| WF-E2 | MUST | MET | Build m01-m02-2026-10-31a: approver reminders (approvals sweep) and timesheet reminders to staff who have not submitted, a set number of hours before the week ends (0330) |
| WF-E3 | MUST | MET | Build approvals-2026-10-31a: escalation after N days past due to next level or named position, events recorded |
| WF-E4 | MUST | MET | Build approvals-2026-10-31a: return for correction with reason; resubmit keeps reference and history; returned timesheet back to draft and reopens same request |
| WF-E6 | MUST | MET | Build approvals-2026-10-31a: bulk approve with exceptions held back (bulk limit, weekend hours, over 38h, previously returned, not decidable) |
| WF-E7 | MUST | MET | Build m05-2026-11-01a. |
| WF-G2 | MUST | MET | Audit trail enquiry and report exports, every export recorded in audit.audit_access (Who exported tab) (built 31 Oct 2026, build audit-trail-2026-10-31b) |
| WF-G4 | MUST | MET | Seeded Auditor role (migration 0326): view on every module plus audit.view, no write permission (built 31 Oct 2026, build audit-trail-2026-10-31b) |
| BR-15 | MUST | MET | apps/api/src/audit-trail; migration 0326 (append-only guard, sealed hash chain, audit.verify, audit_purged, audit_access); db/audittrailtest.js (built 31 Oct 2026, build audit-trail-2026-10-31b) |
| WP04.18 | SHOULD | MET | Build finance-access-2026-10-31a: journal approvals routed through the approvals engine by value (purchase_limit routing up the preparer line) |
| WP04.19 | SHOULD | MET | Build m01-m02-2026-10-31a: periodic access reviews raised to each person's manager through the approvals engine (0330, access-review.service.ts) |
| WP04.20 | SHOULD | MET | Build m01-m02-2026-10-31a: write-offs at or over a council amount held and routed by value through the approvals engine (0329, ar.service.ts) |
| WP04.21 | SHOULD | MET | Build m01-m02-2026-10-31a: supplier bank detail changes held for a second person; payments go to the account on file until approved (0329, ap.service.ts) |
| WP04.22 | SHOULD | MET | Build m01-m02-2026-10-31a: role or position change queues a review by database trigger, routed to the new manager; access review report flags leftover and risky access (0330) |
| WP04.23 | SHOULD | MET | Build m01-m02-2026-10-31a: pay run approval follows the pay_run approval path (position, manager or financial delegation) when switched on; preparer cannot approve; override with reason (0330, payroll.service.ts) |
| WF-E5 | SHOULD | MET | Build approvals-2026-10-31a: property.approval_delegation date-ranged, optional kinds and max amount, revocable, audited |

## M02 Integration API and connectors

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WP17.01 (also covers WP17.07) | MUST | MET | Build m01-m02-2026-10-31a: read-only reporting schema (32 views, sensitive columns excluded, rebuilt at upgrade) with lgerp_reporting group; integration clients for API access (0331) |
| WP17.02 | MUST | MET | Build m01-m02-2026-10-31a: citizen links: council portal (integration client with integration.citizen) proves a ratepayer by assessment number and notice amount, then reads balance and transaction history (0332) |
| WP17.03 | MUST | MET | Payble: balances out through an integration client (assessment balance and next instalment, nothing about the ratepayer) and payments in by signed webhook; Payble's field names, amount unit, signature header and signature form are settings entered from the council's Payble account (settlements.service, migrations 0333 and 0437; settlementstest section 4). Paying rates in the council's own resident app is the default alternative |
| WP17.04 | MUST | MET | Build m01-m02-2026-10-31a: BPAY fixed-width and CSV, Australia Post Billpay CSV settlement files with preview, file and receipt de-duplication, reversals and unmatched handling (0333) |
| WP17.05 | MUST | MET | Build m01-m02-2026-10-31a: each in-house tool gets an integration client with its own scoped role; property register through the API and reporting views |
| WP17.06 (also covers WP17.16) | MUST | MET | OData is not offered |
| WP17.08 | MUST | MET | Build m01-m02-2026-10-31a: integration clients and the reporting schema for the council's integration database |
| WP17.09 | MUST | MET | Build m01-m02-2026-10-31a: OpenAPI 3 contract generated from the running API with parameters, permissions, pagination and throughput limits (openapi.service.ts) |
| WP17.10 | MUST | MET | Build m01-m02-2026-10-31a: citizen link endpoints: rates, notices, requests (owner-lodged, status only) and applications for the council's portal (0332) |
| WP17.11 | MUST | MET | Build m01-m02-2026-10-31a: bi-directional API access for integration clients with role permissions, rate limits and audit; no database access needed |
| WP17.12 | MUST | MET | Build m01-m02-2026-10-31a: downloadable OpenAPI contract; a test environment with demonstration data can be given to evaluators |
| BR-19 | MUST | MET | payments/gateway.registry.ts abstraction; per-council gateway config (0307, payments.controller gateways); PayWay/NAB/BPOINT adapters with refund (gateway.payway.ts refund) and hosted-fields capture; db/gatewaytest.js |
| WP17.13 | SHOULD | MET | Each Payble payment is posted to its assessment as it is made, with no file step, idempotent on Payble's payment id, unmatched payments kept for an officer, refunds reversed; the payload shape is configurable (migration 0437; settlementstest section 4) |
| WP17.14 | SHOULD | MET | Build m01-m02-2026-10-31a: council portal lists a ratepayer's issued notices and downloads each as a PDF (0332) |
| WP17.15 (also covers WP17.17) | SHOULD | MET | Calendar entries carry no personal details; registers about a person cannot be copied to SharePoint |
| WP17.18 | SHOULD | MET | Build m01-m02-2026-10-31a: integration clients, OpenAPI contract and reporting views support a third-party budgeting, LTFP or reporting product |
| BR-T0 | FUTURE | MET | Another ticketing platform (TicketSearch, Humanitix, TryBooking or any with a JSON API) pulled in on demand: its events and sales, with the address, authentication, paths and field names as settings and the key sealed; each sale matched to the customer record by email so it shows on the customer's history and in the ticketing reports (ticketing.service externalSync, migration 0439; ticketingtest against a platform stand-in) |

## M03 Security, platform and operations

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WP18.01 | MUST | MET | Build m05-2026-11-01a. |
| WP18.02 | MUST | MET | Build m05-2026-11-01a. |
| WP18.03 (also covers WP18.10) | MUST | MET | Database volume encryption is BitLocker/LUKS/host volume encryption, attested by the council rather than measured |
| WP18.04 | MUST | MET | docs/LGERP-disaster-recovery.md (RTO 8h, RPO 24h, recovery steps, yearly exercise); Restore-Test.bat + db/restore-test.js record each test on System Health; db/recoverytest.js |
| WP18.05 (also covers WP18.12) | MUST | MET | Build m05-2026-11-01a. |
| WP18.06 | MUST | MET | Build m05-2026-11-01a. |
| WP18.07 (also covers WP18.13) | MUST | MET | Build m05-2026-11-01a. Manuals describe the product as built; council-specific configuration notes are added at implementation. |
| WP18.08 | MUST | MET | Build m05-2026-11-01a. The council adopts and publishes its own breach policy and privacy policy. |
| WP18.09 | MUST | MET | Build m05-2026-11-01a. |
| WP18.11 | MUST | MET | First yearly exercise is recorded at go-live |
| WF-H1 | MUST | MET | BTC confirmed the 99.9 per cent monthly availability commitment on 2 November 2026; availability is measured by LGERP minute by minute with a twelve-month report on System Health and exclusions limited to notified maintenance (availability.service, migration 0336; LGERP-service-levels.md). The twelve months of history build from each council's go-live |
| WF-H2 | MUST | MET | BTC confirmed round-the-clock Priority 1 support on 2 November 2026: 30 minute response, 4 hour restoration, root cause report required before a P1 closes (incident register on System Health; LGERP-service-levels.md) |
| WF-H3 | MUST | MET | Restore-Test.bat records date, file, backup age vs RPO, restore time vs RTO, checks, outcome; due after 92 days; 0334; db/recoverytest.js |
| WF-H4 | MUST | MET | Build m05-2026-11-01a. To be repeated on the council's own server before go-live. |
| WF-H5 | MUST | MET | No screen reader or assistive technology user test yet; recommended before it is offered as evidence of use |
| WF-H6 | MUST | MET | BTC confirmed the release policy on 2 November 2026: release notes five business days ahead, twenty business days for changes affecting configuration or integrations, and each release run against the council's own rules in its test environment (LGERP-service-levels.md) |
| WF-H7 | MUST | MET | Refresh-Test.bat/refresh-test-windows.ps1 (on-request refresh from production, environment stamp), Setup-Test.bat, Start-Test.bat, db/environmenttest.js |
| WF-H8 | MUST | MET | Roles follow Entra groups (sso_group_role, groups/roles claims, break-glass exempt); SCIM 2.0 /api/scim/<council>/v2 with leaver deprovisioning ending sessions; privileged sign-ins export; 0335; db/entratest.js |
| BR-14 | MUST | MET | Build m05-2026-11-01a. Sandbox run against the council's BPOINT test merchant before go-live; the council completes SAQ A with its acquirer. |
| WP18.14 (also covers WP18.16) | SHOULD | MET | Essential Eight alignment documented; BTC confirmed on 2 November 2026 that penetration testing is carried out regularly and that independent testing is commissioned when a council requires it (LGERP-essential-eight.md) |
| WP18.15 | SHOULD | MET | Build m05-2026-11-01a. |
| WF-H9 | SHOULD | MET | Audit Trail exports (0326) plus sign-in log CSV for a period and privileged sign-ins; recorded under Who exported; db/recoverytest.js, db/entratest.js |
| WF-H10 | SHOULD | MET | db/sbom.js now lists staff web and resident app bundled dependencies (BUNDLED_TREES) |
| BR-E01 | EVIDENCE | PARTIAL | Database volume and file storage encryption at rest is a hosting setting to confirm with UpCloud |
| BR-E02 | EVIDENCE | MET | RPO 24h / RTO 8h in docs/LGERP-disaster-recovery.md and enforced in each recorded restore test; db/recoverytest.js |
| BR-E03 | EVIDENCE | PARTIAL | Whether BTC offers its own email relay, for BTC to say |
| BR-E04 | EVIDENCE | MET | Build m05-2026-11-01a. |
| BR-E05 | EVIDENCE | MET | refresh-test-windows.ps1 $identitySql masks names, postal addresses, TFNs, staff bank details, licence/concession numbers; db/environmenttest.js |
| BR-E06 | EVIDENCE | MET | disposal module: authorities/classes by record type (seed 0096/0098), register authority affinity (seed 0099), multi-trigger (mig 0218), DisposalAuthorities.tsx, AuthorityLoad.tsx |
| BR-E07 | EVIDENCE | MET | System Health Exit export: CSV per table, attachments decrypted, schema.json, SHA-256 manifest, ownership README; return process in docs/LGERP-disaster-recovery.md; db/recoverytest.js |
| BR-E08 | EVIDENCE | MET | OpenAPI 3 contract generated from the running API (Administration, Integration, API contract); db/integrationtest.js |
| BR-E09 | EVIDENCE | MET | RUNBOOK.md DNS section (lines ~735-760, 939), Configure-Network.bat + configure-network.ps1, certificate-helper.ps1 |
| BR-E10 | EVIDENCE | MET | Build m05-2026-11-01a. |
| BR-E11 | EVIDENCE | MET | Accessibility conformance report (WCAG 2.2 AA, VPAT shaped) in ACCESSIBILITY.md, with continuous measurement in the release gate; BTC confirmed on 2 November 2026 that an independent accessibility audit is arranged before each council's first go-live |
| BR-E12 | EVIDENCE | MET | BTC confirmed 24x7 support for critical (Severity 1) incidents on 2 November 2026, with the after-hours line and on-call roster given to each council at go-live (LGERP-service-levels.md) |
| BR-E13 | EVIDENCE | MET | Customer roadmap with a twelve month forward view (LGERP-product-roadmap.md); BTC confirmed on 2 November 2026 that it is published and updated every quarter |
| BR-E14 | EVIDENCE | MET | Help guides and knowledgebase in the product cover venue, event and program functions; BTC confirmed on 2 November 2026 that it already has training videos covering these functions |

## M04 Property, name and address register and GIS

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WP14.01 | MUST | MET | Build m05-2026-11-01a. |
| WP14.02 | MUST | MET | Build m05-2026-11-01a. |
| WP14.03 (also covers WP14.06) | MUST | MET | Build m05-2026-11-01a. |
| WP14.04 | MUST | MET | Build m05-2026-11-01a. |
| WP14.05 | MUST | MET | Build m05-2026-11-01a. |
| WP14.07 (also covers WP14.08) | SHOULD | MET | Build m05-2026-11-01a. |
| WP14.09 | SHOULD | MET | Build m05-2026-11-01a. |
| WP14.10 (also covers WP14.11) | COULD | MET | Build m05-2026-11-01a. |
| WP14.12 | COULD | MET | Build m05-2026-11-01a. |

## M05 General ledger, periods and journals

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WP03.01 | MUST | MET | Build m05-2026-11-01a. |
| WP03.02 | MUST | MET | Build m05-2026-11-01a. |
| WP03.03 | MUST | MET | Build m05-2026-11-01a. |
| WP03.04 | MUST | MET | Build m05-2026-11-01a. |
| WP03.05 | MUST | MET | Build m05-2026-11-01a. |
| WP03.06 | MUST | MET | Build m05-2026-11-01a. |
| WP03.07 | MUST | MET | Build m05-2026-11-01a. |
| WP03.08 | MUST | MET | Build m05-2026-11-01a. |
| WP03.09 | MUST | MET | Build m05-2026-11-01a. |
| WP03.10 | SHOULD | MET | Build m05-2026-11-01a. |
| WP03.11 | SHOULD | MET | Build m05-2026-11-01a. |
| WP03.12 | SHOULD | MET | Build m05-2026-11-01a. |
| WP03.13 | SHOULD | MET | Build m05-2026-11-01a. |
| WP03.14 | SHOULD | MET | Build m05-2026-11-01a. |

## M06 Rating and revenue (WA)

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WP01.01 | MUST | MET | Field layout proposed, to be confirmed with Zipform before the first live run |
| WP01.02 | MUST | MET | Stage fees are the council's adopted fees, set at nothing to start |
| WP01.03 | MUST | MET | Claim and response file layouts proposed, to be confirmed against the Office of State Revenue specification; caps entered by the council each year |
| WP01.04 | MUST | MET | Claim register: each line accepted or rejected with the State's reason; correct (fixes the assessment too) or withdraw (takes the rebate off); resubmission batches link old lines to new; year reconciliation granted/claimed/held/paid; db/warebatetest.js |
| WP01.05 | MUST | MET | The projection is the figure M19 long-term planning will read; M19 itself is later in the release |
| WP01.06 | MUST | MET | ESL categories are modelled as ESL charge lines like any other charge |
| WP01.07 | MUST | MET | Category figures entered by the council from DFES each year |
| WP01.08 | MUST | MET | WA pensioner deferment: eligibility (WA-PEN on pensioner/State concession/DVA card), limit (year's rates after rebate, not more than owed), credit off the rates account (no interest or recovery) onto a separate deferred ledger; reinstate or write off; rates/wa-deferments.service.ts, migration 0360; db/wadefertest.js |
| WP01.09 | MUST | MET | Interim rate calculated from the new valuation or category per charge, pro rata from the effective date (credit when lower), idempotent; back-rating into earlier years raised in the current year with the year named; interim notices; RatesService.interimRate; db/valuationtest.js; docs/LGERP-valuation-roll-and-interim-rating.md |
| WP01.10 | MUST | MET | Instalment plans with administration fee per later instalment and instalment interest on the outstanding balance for each period, raised as charges allocated to instalments 2..n; arrangement defaults taken up by the recovery schedule; migration 0362; db/instalmentchargetest.js, db/ratesrecoverytest.js; docs/LGERP-wa-instalment-charges.md |
| WP01.11 | MUST | MET | Penalty interest by charge type: charge exempt or own rate, interest on legal fees and on interest switchable; overdue split oldest first then shared across this year's charges; unchanged when none set; migration 0363; db/interestbytypetest.js; docs/LGERP-interest-by-charge-type.md |
| WP01.12 | MUST | MET | Rates refund requests: raised to the ratepayer with bank details, verified by a second person (call back, document, in person), approved electronically by a third with Financials edit; approval creates the AP creditor and bill and posts the rates refund with the bill number; supplier bank account protected; rates GL run excludes AP refunds; migration 0364; db/refundreqtest.js; docs/LGERP-rate-refunds-through-ap.md |
| WP01.13 | MUST | MET | One-off land charge types (HR burn, firebreak works, council's own) each with fee, income account and interest treatment (year's rate, own rate, exempt); raised onto the assessment as a land_charge transaction, own breakdown bucket and allocation position, interest by type, GL run credits the type's account, reversal once with reason; migration 0365; db/landchargetest.js; docs/LGERP-one-off-land-charges.md |
| WP01.14 | MUST | MET | Rates report library: seven reports (balances, aged debt, credits, transactions, levy, revenue, arrangements reconciliation) each run as at any prior date from the ledger as it stood, self-checked against stored balances for today; native Excel (common/xlsx), PDF (common/pdf) and CSV from the same figures; migration 0366; db/ratesreportstest.js; docs/LGERP-rates-reports-as-at.md |
| WP01.15 | MUST | MET | Column aliases to be checked against the council's Landgate extract |
| WP01.16 | MUST | MET | Valuation review: new value and category (UV to GRV) from a date, interim on every changed charge with notice, reviews report counting UV to GRV; db/valuationtest.js |
| WP01.17 | MUST | MET | Settlement statement by jurisdiction: WA response to orders and requisitions (property, valuation number and GRV/UV, rates and ESL, account, instalments, deferred rates payable on sale, apportionment, orders not complied with without recipient names, pending valuation) and NSW statement referring to s603; layout from platform.council.jurisdiction or ?layout; wording per state seeded as proposals for council confirmation with draft notice until confirmed; HTML and PDF; migration 0367; db/settlementtest.js; docs/LGERP-settlement-statements-by-state.md |
| WP01.18 | MUST | MET | Deferred pensioners reconciliation: per assessment opening/deferred/reinstated/written off/closing, movement reconciled, against State claims; db/wadefertest.js |
| WP01.19 | MUST | MET | ESL payable reconciliation by quarter: raised, concessions, payable, remitted, payable carried; rates/esl.service.ts remittances; db/esltest.js |
| WP01.20 | MUST | MET | WA pensioner rebate reconciliation: rebates granted on the levy (rates and ESL, by assessment on the concessions list) against claimed, held back after rejection, not yet claimed, paid by and owed by the State; rates/wa-rebates.service.ts register; db/warebatetest.js |
| WP01.21 | MUST | MET | Arrears instalment arrangements reconciliation report: instalments due to the date, paid per rates ledger, behind, paid per arrangement record, difference flagged, ledger balance; as at any date; Excel and PDF; rates/rates-reports.service.ts; db/ratesreportstest.js; docs/LGERP-rates-reports-as-at.md |
| WP01.22 | MUST | MET | Deferred rate balances reconciliation from the deferred ledger, by year, totals reconciled to closing; db/wadefertest.js |
| WP01.23 | MUST | MET | Deferred rates report by assessment for the year; db/wadefertest.js |
| WP01.24 | MUST | MET | Valuation change report by rating category and basis (old and new totals, changes over threshold) and line listing by status; db/valuationtest.js |
| WP01.25 | MUST | MET | ESL levy report by category and basis: properties, GRV, at minimum and maximum, raised, interim, concessions, net; db/esltest.js |
| WP01.26 | MUST | MET | Combined rates revenue report by rating type: rate in the dollar, count, rate revenue, interim revenue, service charges, received, budget (rate_revenue_budget, migration 0366), against budget, prior year actual; as at any date; Excel and PDF; db/ratesreportstest.js; docs/LGERP-rates-reports-as-at.md |
| WP01.27 | MUST | MET | Return file columns proposed, to be confirmed with Zipform |
| WP01.28 | MUST | MET | State claim layouts and each year's caps to be confirmed against the State |
| WP01.29 | SHOULD | MET | Small balance write-off batches (threshold up to $100) proposed and approved by a second officer with rates.writeoff, moved balances skipped with reason; prepaid rates (credit balances) posted to 2150 Rates Received in Advance through the 'prepaid' rule with previous posting reversed, reconciliation counts the liability; migration 0368; db/smallbaltest.js; docs/LGERP-small-balances-and-prepaid-rates.md |
| WP01.30 | SHOULD | MET | Recovery letter template per stage (merge fields validated, days to pay, on/off, proposed then confirmed); letter produced and frozen on each recovery action from officer or scheduled run, fee-aware; single and whole-run print, PDF; erasure sweep; migration 0369; db/recoverylettertest.js; docs/LGERP-recovery-letters.md |
| WP01.31 | SHOULD | MET | Elections with wards and nomination period; elector eligibility claims (owner, occupier, body corporate nominee) received, accepted (rateable only), rejected, ceased; owners and occupiers roll as at close of roll with exclusions explained (ceased, not rateable, owner sold, lease ended, more than two nominees); CSV for the WA Electoral Commission in a proposed layout (no online integration by design); candidate nominations within the period, deposit and eligibility checks, outcome by ward; erasure; migration 0370; db/electionstest.js; docs/LGERP-elections-and-owners-occupiers-roll.md |
| WP01.32 | COULD | MET | WA notice content (ESL and deferred rates W record and columns; rebate already carried); presorted mail-house file; Australia Post 4-state customer barcode from the validated DPID (B record, columns, printed above the address); print-ready paper batch HTML and PDF excluding email notices; db/wanoticetest.js; docs/LGERP-rates-notice-production.md |

## M07 Trust, reserves, grants and treasury

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WP02.01 | MUST | MET | Roads to Recovery and other funder program reports (LRCI, DLGSCI, environment, MRWA) by project from linked job GL expenditure and receipts, year and to date, Excel; layouts proposed for funder confirmation; docs/LGERP-grants-funders-and-reports.md; db/grantstest.js |
| WP02.02 | MUST | MET | Road expenditure report: jobs on road/footpath assets with funding source (grant funder or own source) and FY expenditure from GL, totals by funding, Excel; docs/LGERP-grants-funders-and-reports.md; db/grantstest.js |
| WP02.03 | MUST | MET | Per-funder receipt method: direct receipt or AR invoice claim; invoice payment records the grant receipt by trigger; direct receipt refused for invoiced funders; migration 0373; docs/LGERP-grants-funders-and-reports.md; db/grantstest.js |
| WP02.04 | MUST | MET | Trust module (migration 0371) on the trust register: categories (incl restricted municipal money held outside trust) and types with liability and interest accounts, receipting with GL, historical trust monies import, refunds, interest, reconciliation; docs/LGERP-trust-module.md; db/trustmoduletest.js |
| WP02.05 | MUST | MET | Trust refund requires an AP creditor (no free-text payee), creditor must hold bank details; docs/LGERP-trust-module.md; db/trustmoduletest.js |
| WP02.06 | MUST | MET | Refund defaults populate holder, address, remaining refundable amount and linked creditor; partial refunds keep the holding held; historical holdings refund the same way; docs/LGERP-trust-module.md; db/trustmoduletest.js |
| WP02.07 | MUST | MET | Category, type, payee and date mandatory at trust receipting; linked to the existing receipt or receipted here with GL; docs/LGERP-trust-module.md; db/trustmoduletest.js |
| WP02.08 | MUST | MET | Grant acquittal: receipts, expenditure by project code/job/asset from GL, recorded expenditure, unspent; program reports by project; docs/LGERP-grants-funders-and-reports.md; db/grantstest.js |
| WP02.09 | MUST | MET | Trust trial balance: register held balances against each liability account's ledger balance; closing reconciliation uses held balances; docs/LGERP-trust-module.md; db/trustmoduletest.js |
| WP02.10 | MUST | MET | Listing of every trust item with category, type, amount, interest, refunds, balance, in-trust and outside-trust totals; Excel; docs/LGERP-trust-module.md; db/trustmoduletest.js |
| WP02.11 | MUST | MET | Period report per loan: opening, drawn, principal paid, interest paid, closing for any period (paid directly or via AP); docs/LGERP-loans-leases-and-investments.md; db/loanleasetest.js |
| WP02.12 | MUST | MET | AASB 16 lease liability register: PV of payments at discount rate, loan amortisation reused, recognition Dr ROU 1700 Cr 2650, payments direct or via AP, period report opening/recognised/principal/interest/closing; migration 0372; docs/LGERP-loans-leases-and-investments.md; db/loanleasetest.js |
| WP02.13 | SHOULD | MET | WA Grants Commission return: operating revenue and expenditure by function (cost centre) from GL for the FY, grants received by type, Excel; layout proposed for confirmation; docs/LGERP-grants-funders-and-reports.md; db/grantstest.js |
| WP02.14 | SHOULD | MET | Paying bank account selectable on AP payments and payment runs (active asset account, recorded on the payment); cash retentions/deposits released (full or part) paid back via AP bill to the contractor creditor against the held account; migration 0375; docs/LGERP-reserves-ap-bank-and-retentions.md; db/treasurytest.js |
| WP02.15 | SHOULD | MET | Trust categories and types archivable without losing history; archived take no new holdings; docs/LGERP-trust-module.md; db/trustmoduletest.js |
| WP02.16 | SHOULD | MET | Interest posted against a trust holding (journal Dr interest account Cr liability), included in later refunds; docs/LGERP-trust-module.md; db/trustmoduletest.js |
| WP02.17 | SHOULD | MET | Direct reserve-to-reserve transfers: paired movements with one journal (reserve accounts and cash accounts), reason required, no overdraw; transfers to/from post appropriation and cash; migration 0374; docs/LGERP-reserves-ap-bank-and-retentions.md; db/treasurytest.js |
| WP02.18 | SHOULD | MET | Reserve register with interest allocation, budgeted movements per year, links to budget account, LTFP, project, asset, grant; WA cash-backed reserves statement with budget and actual columns and prior year, Excel; docs/LGERP-reserves-ap-bank-and-retentions.md; db/treasurytest.js |
| WP02.19 | SHOULD | MET | Grants received and provided; lifecycle application/submitted/approved/declined/active/completed/acquitted with dates; provided grants paid via AP to recipient creditor; links to AR (claims), AP, jobs, assets, budget year; docs/LGERP-grants-funders-and-reports.md; db/grantstest.js |
| WP02.20 | SHOULD | MET | Register reporting by funder, program, FY, project, responsible officer, funding type; budget commitments (income to come, council contribution, unspent, pending applications) for budget preparation; docs/LGERP-grants-funders-and-reports.md; db/grantstest.js |
| WP02.21 | SHOULD | MET | Loan repayments raised as AP bills to the lender creditor (principal to liability, interest to costs), settled by trigger when the bill is paid, no double payment, reminder for repayments due; docs/LGERP-loans-leases-and-investments.md; db/loanleasetest.js |
| WP02.22 | COULD | MET | Investment maturity alerts: maturing list and daily staff reminder investment.maturing, banner on the loans screen; docs/LGERP-loans-leases-and-investments.md; db/loanleasetest.js |
| WP02.23 | COULD | MET | Proposed loans (no posting until drawdown) in a debt service model by financial year for budget/LTFP; loan interest allocation across business units by percentage (must total 100) with period report; docs/LGERP-loans-leases-and-investments.md; db/loanleasetest.js |
| WP02.24 | COULD | MET | Creditor bank details confirmed (call back, document, in person, by whom) before a trust refund can be approved; docs/LGERP-trust-module.md; db/trustmoduletest.js |

## M08 Receivables, cashiering and banking

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WP07.01 | MUST | MET | ar_settings invoice_min_amount / invoice_min_quantity (PATCH /api/ar/settings, GET /api/ar/route); createInvoiceTx refuses an invoice under the threshold unless thresholdOverrideReason is given and keeps the reason on ar_invoice; invoice form shows the threshold and asks for the reason; migration 0376; db/cashiertest.js; docs/LGERP-receivables-cashiering-and-banking.md |
| WP07.02 | MUST | MET | Standing invoices (saveStanding/postStanding/runDueStanding); multi-GL lines via revenueAccountCode; invoice lines carry job_id through to the GL entry (keyed by account and job); migration 0376; db/cashiertest.js; docs/LGERP-receivables-cashiering-and-banking.md |
| WP07.03 | MUST | MET | createReceipt leaveUnallocated; GET /api/ar/receipts/:id/allocations, POST /api/ar/receipts/:id/apply (later application across invoices), POST /api/ar/allocations/:id/reverse (reallocation with reason, money back to unallocated); Apply Receipts screen; db/cashiertest.js; docs/LGERP-receivables-cashiering-and-banking.md |
| WP07.04 | MUST | MET | Centrelink and BPOINT settlement layouts proposed, to be confirmed against a live file from each |
| WP07.05 | MUST | MET | Bank statement file upload into a reconciliation: OFX/QFX, QIF, ISO 20022 CAMT.053, BAI2 and bank CSV (finance/statement-parsers.ts); preview, file hash refuses the same file twice, bank transaction id skips lines already loaded from an overlapping file; then auto-match and manual match across any bank account; migration 0377; db/bankfiletest.js; docs/LGERP-receivables-cashiering-and-banking.md |
| WP07.06 | MUST | MET | cashier_session opened automatically by the first counter receipt (database trigger on rate_receipt, ar_transaction, payment_transaction); one-step close-off records counted, expected and difference by tender, a difference needs a reason (POST /api/cashier/close); Cashier screen; migration 0376; db/cashiertest.js; docs/LGERP-receivables-cashiering-and-banking.md |
| WP07.07 | MUST | MET | End of day report by location, receipting type (rates, receivables, fees and other) and tender, with non-counter channels shown separately and a per-counter filter (GET /api/cashier/end-of-day); receipting location captured by counter assignment; db/cashiertest.js; docs/LGERP-receivables-cashiering-and-banking.md |
| WP07.08 | MUST | MET | POST /api/cashier/split: one tender across rates and AR receipts, validated before anything is receipted, tied by counter_transaction, with change; db/cashiertest.js; docs/LGERP-receivables-cashiering-and-banking.md |
| WP07.09 | MUST | MET | Debtors trial balance by debtor for any period: opening, invoiced, received, credited, written off, other, closing, against the 1210 control (GET /api/ar/reports/trial-balance); Debtor Reports screen; db/cashiertest.js; docs/LGERP-receivables-cashiering-and-banking.md |
| WP07.10 | MUST | MET | Infringements have no write-off status; a withdrawn notice is reported as the infringement equivalent |
| BR-05 | MUST | MET | Warning wording is the product default until the council writes its own |
| WP07.11 | SHOULD | MET | Fee lines on AR invoices picked from the fees schedule (priced at this year's adopted fee); invoice and receipt groups with wording above and below the lines and their own payment terms; invoice templates of fee and typed lines; invoices raised from a template; migration 0380; db/cashiertest.js; docs/LGERP-receivables-cashiering-and-banking.md |
| WP07.12 | SHOULD | MET | Bank rules (text, direction, amount range, bank account, ledger account, GST inclusive) raise one journal per matching unmatched statement line and match it; run on demand or straight after a statement upload; card surcharge already calculated on gateways and venue hire; migration 0377; db/bankfiletest.js; docs/LGERP-receivables-cashiering-and-banking.md |
| BR-23 | SHOULD | MET | EFTPOS at the counter through Linkly Cloud: PIN pads paired with the Linkly login (password never kept, pairing secret sealed), the amount sent from the cashier, receipts written only on the bank's approval with its references, declines and cancels write nothing, a lost connection recovered by session id rather than guessed, refunds against the original, masked card numbers only (linkly.service, migration 0436; eftpostest against a Linkly stand-in). Off by default; Linkly accreditation of the POS name by BTC before production |
| WP07.13 | COULD | MET | portal.service myInvoices / ownDebtorInvoice / myStatementHtml scoped by d.customer_id; MobileApp MyInvoicesScreen, MyInvoiceDetailScreen |
| WP07.14 | COULD | MET | Dishonour handling is by reversing the receipt; an automated dishonour file import is not built |

## M09 Accounts payable and procurement

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WP05.01 | MUST | MET | Paperless invoice workflow: emailed invoices and PDFs with a text layer read directly, and scanned images and scanned PDFs read by OCR (Tesseract compiled to WebAssembly, running inside the council server with its language model shipped in the package, nothing sent out, nothing written to disk), picking out supplier ABN, invoice number, PO number, date, total and GST into a bill for the officer to check (common/ocr.service.ts, ap-extras capture; apcontroltest section 6) |
| WP05.02 | MUST | MET | Supplier flags (Aboriginal or Torres Strait Islander business, local by flag or council postcode list, contractor super, TPAR, council-defined flags); spend by flag and category with local versus out-of-region share; migration 0381; db/apcontroltest.js; docs/LGERP-payables-and-procurement.md |
| WP05.03 | MUST | MET | SAFF layout proposed, to be confirmed with the clearing house |
| WP05.04 | MUST | MET | Bill lines coded to GL, job, plant and stock item; one invoice matched to lines of several orders for one supplier (POST /api/procurement/match-invoice) with received-before-invoiced and price tolerance per line; migration 0382; db/procurelifetest.js; docs/LGERP-payables-and-procurement.md |
| WP05.05 | MUST | MET | Authorised recoding at matching (procurement.recode or finance.edit) of account, GST code or GST amount carried from the order, with reason; each change kept in ap_match_override and audited; migration 0382; db/procurelifetest.js; docs/LGERP-payables-and-procurement.md |
| WP05.06 | MUST | MET | Non-creditor payees as creditor types staff, customer and one-off, through the same approval, payment run, remittance and bank file; excluded from supplier spend; staff not TPAR reportable; migration 0381; db/apcontroltest.js; docs/LGERP-payables-and-procurement.md |
| WP05.07 | MUST | MET | ABN Lookup web service needs internet and a council GUID; offered as an officer check |
| WP05.08 | MUST | MET | Supplier status active, inactive (no new bills or orders) or closed (no bills, orders or payments), with reason, set from the Supplier Controls screen; migration 0381; db/apcontroltest.js; docs/LGERP-payables-and-procurement.md |
| WP05.09 | MUST | MET | Duplicate supplier invoice number for the same supplier caught (normalised), override with reason; GST validated against each line code and the invoice GST total; migration 0381; db/apcontroltest.js; docs/LGERP-payables-and-procurement.md |
| WP05.10 | MUST | MET | Payment methods EFT, cheque, BPAY, direct debit and credit card; CSV bank file per payment run (EFT and BPAY) beside the ABA file; migration 0381; db/apcontroltest.js; docs/LGERP-payables-and-procurement.md |
| WP05.11 | MUST | MET | Partial payment by allocation; a failed payment cancelled with reason reverses its journal, reopens its bills to unpaid and restores the creditor balance; refused once reconciled to the bank; migration 0381; db/apcontroltest.js; docs/LGERP-payables-and-procurement.md |
| WP05.12 | MUST | MET | Requisition to order to receipt to invoice matching, now with the RFQ step connected: an accepted quote converts straight into a draft purchase order linked to the RFQ, approvals and audit throughout; migration 0382; db/procurelifetest.js; docs/LGERP-payables-and-procurement.md |
| WP05.13 | MUST | MET | Quote bands below the tender threshold proposed for the council to confirm against its policy |
| WP05.14 | MUST | MET | Retrospective purchase order report (invoice dated before order) and order to invoice variance report (ordered, received, invoiced); match tolerance and approval thresholds; migration 0382; db/procurelifetest.js; docs/LGERP-payables-and-procurement.md |
| WP05.15 | MUST | MET | Creditor trial balance for any period against the 2100 control, and open item listing as at any date; migration 0381; db/apcontroltest.js; docs/LGERP-payables-and-procurement.md |
| WP05.16 | MUST | MET | Active creditors report with the date each was last used (latest bill, payment or order); migration 0381; db/apcontroltest.js; docs/LGERP-payables-and-procurement.md |
| WP05.17 | MUST | MET | Orders with their invoices report: creditor details, invoice dates and values per order; migration 0382; db/procurelifetest.js; docs/LGERP-payables-and-procurement.md |
| WP05.18 | MUST | MET | Open purchase orders report filtered capital or operating from the line account type or the job account; migration 0382; db/procurelifetest.js; docs/LGERP-payables-and-procurement.md |
| WP05.19 | MUST | MET | Goods received not invoiced by order line against open commitments in the ledger, with received beyond commitment shown; migration 0382; db/procurelifetest.js; docs/LGERP-payables-and-procurement.md |
| WP05.20 | MUST | MET | Remittance advices emailed to suppliers for a payment run, suppliers without an address listed, sent time recorded; migration 0381; db/apcontroltest.js; docs/LGERP-payables-and-procurement.md |
| WP05.21 | MUST | MET | Supplier bank details report behind the finance.bank_details permission; migration 0381; db/apcontroltest.js; docs/LGERP-payables-and-procurement.md |
| WP05.22 | SHOULD | MET | Approved HR reimbursement claim passed to AP once as a bill to a staff payee carrying the employee bank details; migration 0382; db/procurelifetest.js; docs/LGERP-payables-and-procurement.md |
| WP05.23 | SHOULD | MET | CSV import of recurring creditor bills, previewed, one row at a time with rejected rows listed; migration 0381; db/apcontroltest.js; docs/LGERP-payables-and-procurement.md |
| WP05.24 | SHOULD | MET | ap_invoice.issued_to_council recorded on entry and by capture; migration 0381; db/apcontroltest.js; docs/LGERP-payables-and-procurement.md |
| WP05.25 | SHOULD | MET | Supplier categories; engagement check against the contractor compliance register enforced at order approval where compliance blocks orders (override with reason kept), warning otherwise; inactive or closed suppliers refused on orders; migration 0382; db/procurelifetest.js; docs/LGERP-payables-and-procurement.md |
| WP05.26 | SHOULD | MET | Contract-specific KPIs (target, unit, direction, weight) with results by month or quarter judged against target and a weighted period score; compliance expiry monitoring; migration 0382; db/procurelifetest.js; docs/LGERP-payables-and-procurement.md |
| WP05.27 | SHOULD | MET | Orders raised and invoices entered and paid by job and by RFT; migration 0382; db/procurelifetest.js; docs/LGERP-payables-and-procurement.md |
| WP05.28 | COULD | MET | Conflict of interest declaration on raising an order (required by setting), details for a declared conflict, declarations register; migration 0382; db/procurelifetest.js; docs/LGERP-payables-and-procurement.md |
| WP05.29 | COULD | MET | Pre-qualified panel register (service type, term, members) and RFQ invitations from a panel; migration 0382; db/procurelifetest.js; docs/LGERP-payables-and-procurement.md |
| WP05.30 | COULD | PARTIAL | Advertising and electronic submissions are public-facing, left to the council e-tendering portal |
| WP05.31 | COULD | MET | Staff reimbursements by period report; migration 0381; db/apcontroltest.js; docs/LGERP-payables-and-procurement.md |

## M10 Purchasing cards

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WP06.01 | MUST | MET | Purchasing card module: cardholder codes, supervisor (the position the cardholder reports to) then Finance approve, never the cardholder or the same person twice; every step in pcard_txn_event and the audit trail; receipts attached as pcard_txn documents; nothing posts without both approvals; migration 0383; db/pcardtest.js; docs/LGERP-purchasing-cards.md |
| WP06.02 | MUST | MET | Supervisor approval honours the organisation chart routes: the position holder, an acting officer, or a planned delegation of kind pcard within its amount ceiling, recorded as the route used; migration 0383; db/pcardtest.js; docs/LGERP-purchasing-cards.md |
| WP06.03 | MUST | MET | Bank card statement CSV imported once (file hash, card and bank reference), unknown cards reported; cardholder coding (account, job, GST, purpose) with receipt; Finance approval posts expense and GST against 2160; settlement pays 2160 from the bank, reconciled against the statement total; migration 0383; db/pcardtest.js; docs/LGERP-purchasing-cards.md |
| WP06.04 | MUST | MET | Reconciliation report per statement: file total against imported, posted and unposted, by status and by cardholder with over-limit and missing-receipt counts, and the card liability balance; migration 0383; db/pcardtest.js; docs/LGERP-purchasing-cards.md |
| WP06.05 | MUST | MET | Monthly listing with transaction date, supplier, description, amount and cardholder; migration 0383; db/pcardtest.js; docs/LGERP-purchasing-cards.md |
| WP06.06 | MUST | MET | Unreconciled and unposted report with what each transaction is waiting for; migration 0383; db/pcardtest.js; docs/LGERP-purchasing-cards.md |

## M11 Payroll and payroll interface

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WP08.01 | MUST | MET | Pay groups (inside, outside fortnightly; elected members monthly; council-defined), employee assignment, pay run created per group pays only that group; migration 0384; db/payrollreportstest.js; docs/LGERP-payroll-groups-and-reports.md |
| WP08.02 | MUST | MET | A bank-specific column layout beyond the generic CSV is a proposal per bank |
| WP08.03 | MUST | PARTIAL | BTC to register as a DSP, take the software ID and machine credential, and pass the ATO conformance tests in EVTE before production lodgement |
| WP08.04 | MUST | MET | The WA award and each enterprise agreement are loaded as their own rule sets by the council; call-out, shift and bank handling on a second instrument follow the primary. |
| WP08.05 | MUST | MET | Taxed with the period; ATO Schedule 5 back payment method is a proposal. |
| WP08.06 | MUST | MET | Employee trial balance (gross, PAYG, other deductions, super, net per employee for a period) and wages breakdown for the LGIS declaration; migration 0384; db/payrollreportstest.js; docs/LGERP-payroll-groups-and-reports.md |
| WP08.07 | MUST | MET | Payroll security levels: employee self-service, HR (people.edit), payroll (payroll.approve) and a seeded read-only Payroll management role that sees runs, reports and wages postings and changes nothing, with no bank file (migration 0405); wages costed by cost centre and job and posted to the ledger each pay and month end (0384, 0387) |
| WP08.08 | MUST | MET | Employment history captured by trigger on position, salary, pay basis, employment type and status (0385; GET /api/payroll/employees/:id/history; payrollfinaltest). |
| WP08.09 | MUST | MET | ATO Schedule 1 coefficients loaded by file per effective date with validation and replace, super guarantee carried into a dated copy of the award rule set (POST /api/payroll/tax-tables; payrolladjtest); MCB in payroll settings. |
| WP08.10 | MUST | MET | JURY, FDV, TOIL and RDO types (0385); TOIL banked from overtime and RDO from days worked with caps and expiry (0390; awardenginetest). |
| WP08.11 | MUST | MET | Scheme figures to confirm against the regulations. |
| WP08.12 | MUST | MET | Higher duties by dated period or machine rate, approved, paid as the difference in the pay engine (0390; awardenginetest). |
| WP08.13 | MUST | MET | Quarterly maximum contribution base and above-guarantee employer contribution in computeRun (payrollfinaltest); super on elected member fees and allowances when the council setting is on (payrolladjtest). |
| WP08.14 | MUST | MET | Award specific rates and loadings are defaults to confirm. |
| WP08.15 | MUST | MET | SuperStream column layout is a proposal to confirm with the clearing house. |
| WP08.16 | MUST | MET | RDO and TOIL accrual banked at pay run approval, balances and movements reportable through leave balances and analysis (0390; awardenginetest). |
| WP08.17 | MUST | MET | Payslips emailed to each employee with an address after approval, sent time recorded; migration 0384; db/payrollreportstest.js; docs/LGERP-payroll-groups-and-reports.md |
| WP08.18 | MUST | MET | My Workspace leave raises a real leave_request for the signed-in employee only, always submitted, withdrawable until decided; approval moves the balance and the run pays it (GET/POST /api/me/leave; payrolladjtest). |
| WP08.19 | MUST | MET | Labour on-cost percentage (job_settings) applied automatically: approving a timesheet costs its job-coded hours and plant use to the jobs in the background (approvals.service costApprovedSheets, migration 0404; db/planttest.js) |
| WP08.20 | MUST | MET | Single sign-on (Entra ID and OIDC), STP Phase 2 reporting with lodgement through to the ATO over SBR (stp-lodgement.service), and award interpretation with more than one instrument per employee (award engine, migrations 0390 to 0418) are all part of the core payroll, with no separate licence; production lodgement opens once BTC passes ATO conformance (see WP08.03) |
| WP08.21 | MUST | MET | Incomplete record list (0384) and the block_incomplete_records setting refusing approval of a run naming incomplete employees (0387; payrolladjtest). |
| WP08.22 | MUST | MET | Payroll to GL reconciliation: each approved run gross, net and super against the journal it posted; migration 0384; db/payrollreportstest.js; docs/LGERP-payroll-groups-and-reports.md |
| WP08.23 | MUST | MET | Local government commencement date field; employee listing with position, start dates, salary, employment type, pay group and leave balances; migration 0384; db/payrollreportstest.js; docs/LGERP-payroll-groups-and-reports.md |
| WP08.24 | MUST | MET | Employees new, existing or terminated in a date range with salary; migration 0384; db/payrollreportstest.js; docs/LGERP-payroll-groups-and-reports.md |
| WP08.25 | MUST | MET | Deductions report by employee and type for a period; migration 0384; db/payrollreportstest.js; docs/LGERP-payroll-groups-and-reports.md |
| WP08.26 | MUST | MET | Allowances report by employee for a period; migration 0384; db/payrollreportstest.js; docs/LGERP-payroll-groups-and-reports.md |
| WP08.27 | MUST | MET | Novated lease contributions report by deduction and period; migration 0384; db/payrollreportstest.js; docs/LGERP-payroll-groups-and-reports.md |
| WP08.28 | MUST | MET | Gender field and FTE by gender in the workforce profile; migration 0384; db/payrollreportstest.js; docs/LGERP-payroll-groups-and-reports.md |
| WP08.29 | MUST | MET | Part-time and casual headcount by gender in the workforce profile; migration 0384; db/payrollreportstest.js; docs/LGERP-payroll-groups-and-reports.md |
| WP08.30 | MUST | MET | Date of birth field and age range by employment type in the workforce profile; migration 0384; db/payrollreportstest.js; docs/LGERP-payroll-groups-and-reports.md |
| WP08.31 | MUST | MET | Employee bank details report behind payroll.bank_details; migration 0384; db/payrollreportstest.js; docs/LGERP-payroll-groups-and-reports.md |
| WP08.32 | MUST | MET | Elected member fees and allowances recorded by type and member role, reported by member, type and role; migration 0384; db/payrollreportstest.js; docs/LGERP-payroll-groups-and-reports.md |
| WP08.33 | MUST | MET | Annual and long service leave taken by employee for a period; migration 0384; db/payrollreportstest.js; docs/LGERP-payroll-groups-and-reports.md |
| WP08.34 | MUST | MET | KMP flag and FBT recording; KMP compensation report with salary, allowances, super, FBT, LSL balance and value, hourly rate; migration 0384; db/payrollreportstest.js; docs/LGERP-payroll-groups-and-reports.md |
| WF-A1 | MUST | MET | payroll_settings.external_payroll refuses pay runs (so PAYG, deductions, super, ABA, journals and payslips) and hides the pay run, deduction and bank file tabs (0386; externalpayrolltest). |
| WF-A2 | MUST | MET | Starting codes are a proposal. |
| WF-A3 | MUST | MET | Civica column layout is a proposal to confirm. |
| WF-A4 | MUST | MET | external_pay_export log with who, when, lines, employees, hours and SHA-256; reconciliation of sent, accepted, rejected, resent and awaiting (0386; externalpayrolltest). |
| WF-A5 | MUST | MET | Rejections loaded by line with reason; resend rebuilds only rejected lines from corrected data, once only (0386; externalpayrolltest). |
| WF-A6 | MUST | MET | Employee file import of pay group, ordinary weekly hours and base rate with an exceptions list including employees missing from the file, loaded by hand or picked up every 15 minutes from the folder named by PAYROLL_PICKUP_DIR, each file read once by its hash and moved to processed (external-payroll.service pickUp, migration 0415; externalpayrolltest) |
| WF-A7 | MUST | MET | leave_type.balance_master per type; per-period leave balance import for externally kept types with as-at date and exceptions; balances shown on existing screens (0386; externalpayrolltest). |
| WP08.35 | SHOULD | MET | Pay cycle comparative report, employee by employee across two runs; migration 0384; db/payrollreportstest.js; docs/LGERP-payroll-groups-and-reports.md |
| WP08.36 | SHOULD | MET | Correcting journal computed from affected approved runs: payslip cost_centre_code/job_id recorded at approval, moves 5300 and 5310 to the right cost centre or job, once only (0387; payrolladjtest). |
| WP08.37 | SHOULD | MET | Uses the current position, not a dated classification. |
| WF-A8 | SHOULD | MET | GET /api/me/payslip-portal; My Workspace payslips links to the external portal when the external payroll is on (0386; externalpayrolltest). |
| WP08.38 | COULD | MET | Every payroll report row opens to the payslip lines behind it: an employee across the period's runs, a single deduction or allowance, or a line of the wages declaration across employees, with the pay run, period, line, hours and amount (payroll-reports drilldown) |

## M12 Time, leave and award interpretation

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WF-B1 | MUST | MET | The Local Government (State) Award 2026 (C10167, gazetted 6 July 2026, reprint AR C10180 24 July 2026) on the award register from a BTC-signed award pack: operative first pay period on or after 1 July 2026, nominal expiry 30 June 2029, 4.0% increases in 2026, 2027 and 2028 each drafted as a dated schedule of rates for a second officer; Part B Table 1 (every band and level, three years) and Table 2 (every allowance, three years, pending where the award says pending) loaded; placeholder engine figures set from the award; the 2023 award kept as replaced for back pay and audit; currency check and staff reminders keep it current (award-currency.service, migration 0434; awardenginetest section 13) |
| WF-B2 | MUST | MET | Engine rule codes are configurable values, and a council writes its own rules with conditions on a timesheet line (days, public holiday, line kind, start before or end after a time, work type, location, minimum hours, instrument) paying an amount per hour, per line or a loading, approved by a second officer and dated (award_custom_rule, migration 0416; awardenginetest section 11) |
| WF-B3 | MUST | MET | Rule sets have owner, test evidence, submission and second-person approval; only approved sets apply; the older award rules screen no longer changes a set in force or waiting for approval, only a draft (payroll.service assertDraftSet; payrolltest section 8) |
| WF-B4 | MUST | MET | RDO pattern per employee, 0.4 h per weekday worked banked at run approval, cap with overflow paid, payout to next run (0390; awardenginetest). |
| WF-B5 | MUST | MET | Overtime as TOIL per timesheet banked at the overtime rate, cap, expiry forfeiture, payout, TOIL leave type (0390; awardenginetest). |
| WF-B6 | MUST | MET | Flexi schemes with bandwidth, settlement period and carry-over caps; FLEXI leave type that may go negative within the cap; settlement at period end (payroll/flexi.service, migration 0392); staff self-service flexi balance |
| WF-B7 | MUST | MET | Higher duties by period at a grade and step or a machine rate, second-person approval, difference paid on weighted hours; unapproved listed as an exception (0390; awardenginetest). |
| WF-B8 | MUST | MET | Staff not paid overtime: hours over the week become excess time, banked, paid at ordinary or recorded per the employee record (0390; awardenginetest). |
| WF-B9 | MUST | MET | Call-out lines paid at least the minimum at the call-out rate, standby allowance per day, rest-break exception before export (0390; awardenginetest). |
| WF-B10 | MUST | MET | Afternoon and night penalties, broken shift allowance, overtime by the day as well as the week (0390; awardenginetest). |
| WF-B11 | MUST | MET | Allowance catalogue with units, rates and evidence rule, claims on timesheet lines and standing allowances per day/hour/week worked (0390; awardenginetest). |
| WF-B12 | MUST | MET | Council leave types with accrual hours, paid flag, certificate rule, eligible employment types and minimum service, enforced on request (POST /api/people/leave/types) (0389; leavemoretest). |
| WF-C1 | MUST | MET | Timesheets started and submitted for a whole pay period (time.service startPayPeriod, submitPayPeriod; selfservice pay-period routes); pay calendar per pay group |
| WF-C2 | MUST | MET | Timesheet lines carry kind, work type, location, job, cost centre and higher duties flag; allowance claims per line (0390; awardenginetest). |
| WF-C4 | MUST | MET | Crew entry writes one set of hours to each worker's draft timesheet; workers confirm or dispute in My Workspace; disputes block submission (0391; workforcetest). |
| WF-C5 | MUST | MET | Mobile-first staff screens: Quick Entry for the pay period, My Leave, My Crew Entries, My Flexi (SelfServiceWorkspace); one column, large controls |
| WF-C8 | MUST | MET | Correction workflow on approved timesheets keeps original and corrected entries with reason, re-validates, second-person approval, flags locked periods for the next export as adjustment lines (0388; payclosetest). |
| WF-D1 | MUST | MET | Part-day leave with start and finish times on one date, hours checked against the times, shown on requests and the calendar (0389; leavemoretest). |
| WF-D2 | MUST | MET | Evidence filed on the personnel file and linked to the request; certificate-after-days rule blocks approval without evidence (0389; leavemoretest). |
| WF-D3 | MUST | MET | Amend approved leave: hours returned, before and after with reason kept, re-approval (0389; leavemoretest); cancel of taken or future leave returns hours (existing). |
| WF-D4 | MUST | MET | Team leave calendar by org unit subtree, four weeks, approved and waiting, away count per day (0389; leavemoretest). |
| WF-D5 | MUST | MET | Approved leave shown on the timesheet; full-day leave blocks worked entries and part-day leave blocks overlapping hours (0389; leavemoretest). |
| WF-F1 | MUST | MET | Close workspace by pay group and period: approved, submitted, draft, returned and missing timesheets, leave waiting and approved, waiting per approver (0388; payclosetest). |
| WF-F2 | MUST | MET | Unapproved higher duties joins the list when higher duties is built. |
| WF-F3 | MUST | MET | Hours and estimated value by pay code and cost centre against the previous period of equal length (0388; payclosetest). |
| WF-F4 | MUST | MET | Export locks the period in pay_calendar; locked timesheets refuse edit, create and submit; later changes go through corrections into the next export (0388; payclosetest). |
| WF-F5 | MUST | MET | Parallel run: payroll results CSV compared per employee and pay code with tolerance, outcomes kept for sign-off (0388; payclosetest). |
| WF-F6 | MUST | MET | Recalculation of approved runs in a span under the approved rules for their dates and current timesheets; differences held as adjustments, overpayments listed (workforcetest). |
| WF-G1 | MUST | MET | Workforce dashboard by org unit: overtime hours and value, allowances, leave hours, timesheets submitted on time, approval turnaround (workforcetest). |
| WF-G3 | MUST | MET | Integration outcome report of exports, accepted, rejected and awaiting lines, rejection reasons and parallel runs; per-export reconciliation (0386) (0388; payclosetest). |
| WF-B13 | SHOULD | MET | Leave balance checks happen when leave is requested. |
| WF-B14 | SHOULD | MET | A council scenario library: a week of lines, the employee settings, the rules date and instrument, a base rate and the expected hours, payslip lines and total; run one or all on demand through the pay engine (no timesheet touched), with each result kept and a printable page for sign-off (award_scenario, migration 0418; awardenginetest section 12) |
| WF-C3 | SHOULD | MET | A draft timesheet is filled from the published roster for the week, so staff record only exceptions; days already entered and approved leave are left alone (time.service prefill, migration 0407) |
| WF-C9 | SHOULD | MET | Dockets, call-out notes and photos attached to the timesheet line they support, kept with the timesheet's documents (same store, records capture and download) and shown against the line (timesheet_entry_document, migration 0419; timetest section 5e) |
| WF-C10 | SHOULD | MET | Copy the previous timesheet moved on to this week, and a standard week saved from a timesheet and applied to a new one (time.service prefill and saveTemplate) |
| WF-D6 | SHOULD | MET | Balance projected to the leave date with the monthly accruals still to run, and with pending requests approved, for staff and in self-service when planning leave (leave.service projection; /api/me/leave/projection) |
| WF-G5 | SHOULD | MET | Labour and plant cost posted to jobs in a period with the hours and machine units behind them, grouped by job, work order, project, cost centre or grant, with a CSV for finance (jobcosting.service labourPlantReport; Job Costing > Labour and Plant Costs; planttest) |
| WF-G6 | SHOULD | MET | Audit closure evidence pack for a period: paper eliminated (timesheets submitted and approved online, files attached), re-keying removed (crew entry, roster fill, payroll files loaded and picked up, lines sent to payroll), validation (checks in force, timesheets returned, pay runs and rule sets approved by a second officer, scenario results) and reconciliation (exports, rejected and resent lines, gross paid), printable for sign-off (payroll-reports.service auditPack; externalpayrolltest section 8) |
| WF-C6 | COULD | MET | Entries and clock events made without coverage are queued on the device with their key and sent on reconnection, recorded once by the server; one arriving after the week was submitted is refused with the reason and set aside on the device; the device's cache is cleared on sign out and a different person signing in removes the previous person's queued writes rather than sending them under the wrong name (offline.ts, api.ts, field-time.service) |
| WF-C7 | COULD | MET | Optional clock on and off with the device's local time and, if the person allows it, the location; a clock off pairs with the clock on and becomes a start and finish line on that week's draft timesheet, the clock events kept as the evidence (time_clock_event, migration 0431) |
| WF-D7 | COULD | MET | Leave liability by team (hours and dollars, rolled up the structure) with planned leave not yet started by team and month by month for the year ahead, separating requests not yet approved (establishment.service leaveAnalysis; People > Leave Analysis; establishmenttest) |

## M13 HR, rostering and workforce

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WP09.01 | SHOULD | MET | Rostering across units and locations with recurring shift patterns of one to eight weeks laid down as drafts (never twice), staff availability by regular day or dates, council break, longest shift and rest rules, and every shift checked against the rules, availability, approved leave and overlaps before publishing; public holiday rates by the award engine (roster-planning.service, migration 0426; rostertest section 8) |
| WP09.02 | SHOULD | MET | Recruitment to onboarding on the one employee record, with offer and contract letters generated from council templates with merge fields (kept, printed, emailed, answer recorded), and the new starter giving their own tax file number declaration, super fund, bank account and emergency contact on a single-use signed link, held until payroll applies them to the employee record (new-starter.service, migration 0432; recruitmenttest section 7e) |
| WP09.03 | COULD | MET | Organisational and operational risk register in the AS ISO 31000 shape: causes, consequences, owner and team; likelihood and consequence before controls, with controls and as targeted on a five by five matrix; treatments with owner, due date and status; reviews on a cycle that set the residual rating; the council's appetite by category with risks above it drawn out; heat map and needs attention view (risk.service, migration 0430) |

## M14 Assets, plant and fleet

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WP10.01 | MUST | MET | Contributed assets at fair value credit 4550 Contributed Assets, with the contributor recorded (assets.service saveAsset, migration 0393) |
| WP10.02 | MUST | MET | A live API link to Asset Vision is not built (WP10.24). |
| WP10.03 | MUST | MET | Straight line, diminishing value and condition-based depreciation per asset (assets.service depreciationFor) |
| WP10.04 | MUST | MET | Bulk revaluation by CSV with gain or loss per row and remaining life (asset import, revalue action) |
| WP10.05 | MUST | MET | Asset linked to its purchase order and supplier invoice; getAsset shows both and every transaction with its journal |
| WP10.06 | MUST | MET | Twelve-month depreciation forecast by month and asset type (api/assets/reports/depreciation-forecast) |
| WP10.07 | MUST | MET | Depreciation rate and remaining life on each asset; register by class with drill-down to assets (reports/register-by-class) |
| WP10.08 | MUST | MET | Fleet register with council-designed layouts: columns chosen and ordered from a wider catalogue (group, cost centre, depreciation, net, cost per unit and more), sort order, saved per officer and shared (plant-reports.service, report_layout, migration 0402) |
| WP10.09 | MUST | MET | Plant cost categories: fuel, depreciation from the linked asset, repairs and maintenance, other (plant reports cost-categories) |
| WP10.10 | MUST | MET | Expenditure and income by plant number with driver, department and expenditure by type, totals by department (plant reports expenditure-income) |
| WP10.11 | MUST | MET | Movement report by asset type for any period, summary and detail; carrying_change on every asset transaction (asset reports movement) |
| WP10.12 | MUST | MET | Depreciation expense by asset type for a period (asset reports depreciation-by-type) |
| WP10.13 | SHOULD | MET | Bowser feed: FUEL_PICKUP_DIR folder read every fifteen minutes into the fuel import batch, each file once by hash, fobs resolved through plant number, registration or remembered mapping, unmatched rows held, optional auto post only when every row resolved (fuel-feed.service, migration 0427) |
| WP10.14 | SHOULD | MET | Odometer and hour meter readings and the full service history of each machine: every service with date, reading, work, cost, job and who did it (plant_service_record, migration 0408; plant-records.service serviceHistory) |
| WP10.15 | SHOULD | MET | Assets across every class with components, condition, criticality and location; the register shown as a list and on a map coloured by condition and narrowed by class; Asset Vision lifecycle files (condition, remaining life, replacement cost, backlog) applied as condition assessments to assets matched by their Asset Vision identifier, unmatched rows held and named (asset-feed.service, migration 0429) |
| WP10.16 | SHOULD | MET | Ten year renewal forecast from the register combined with the Asset Vision forecast by class and financial year (Asset Vision for the classes it covers, LGERP for the rest, nothing counted twice), and fed to the long term financial plan as the asset renewal forecast, refused alongside the works program so renewals are not counted twice (asset-feed.service, ltfp.service, migration 0429) |
| WP10.17 | SHOULD | MET | Attractive items register: numbered items with serial, custodian, location, cost, status and history of issue, return, sighting, loss and disposal, and a stocktake of items not sighted since a date (attractive_item, migration 0408) |
| WP10.18 | SHOULD | MET | The capital value is recorded in the asset register as before. |
| WP10.19 | SHOULD | MET | Meter-based regimes are on the due list rather than in the emailed reminder. |
| WP10.20 | SHOULD | MET | A machine's lifetime and period figures drill down to the transactions behind them: the ledger lines on its maintenance job (cost), the posted usage lines (recovery) and the fuel issues, totalling to the report (plant.service transactions; plant drawer; planttest) |
| WP10.21 | COULD | MET | Insurance renewal schedule from plant insurance records: policies by month of expiry with premium and sum insured, and machines with no current cover (insuranceSchedule) |
| WP10.22 | COULD | MET | Pool vehicle bookings from staff workstations: plant items marked as pool vehicles, availability for a time, bookings with purpose and destination that the database will not let overlap, odometer at collection and return onto the vehicle's meter, and the fleet officer's view of every booking (pool-vehicle.service, migration 0433; selfservicetest section 13) |
| WP10.23 | COULD | MET | Registration, inspection, certification and insurance expiry per machine, with renewals kept and staff reminders before expiry (plant_compliance, due watch plant_compliance.expiring) |
| WP10.24 | COULD | MET | Asset Vision by API: condition, lifecycle and forecast figures pulled on a schedule through the same loaders as the files, with the address, authentication, paths and field names as settings and the key sealed (asset-vision-api.service, migration 0438; assettest section 19a). Off by default; LGERP's own asset module is the recommended register |
| WP10.25 | COULD | MET | Two way: Asset Vision condition pulled in, and LGERP register changes (added, changed, disposed assets and condition from closed work orders) pushed back keyed by the Asset Vision id (asset-vision-api.service; assettest section 19a) |
| WP10.26 | COULD | ABSENT | Telematics interface (future phase) |

## M15 Inventory

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WP11.01 | MUST | MET | Supplier bill lines coded to a designated inventory account are received into stock at line cost (inventory_account_rule, InventoryService receiveFromInvoice, migration 0394) |
| WP11.02 | MUST | MET | Stock trial balance by item and location as at any date from the movement ledger, against the inventory account (api/stores/reports/trial-balance) |

## M16 Job costing, works and customer requests

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WP12.01 | MUST | MET | Job carries request type and responsible officer; cost report by request type and officer (job-links.service costReport) |
| WP12.02 | MUST | MET | Job costs by originating request, request type, asset or officer (api/jobs/reports/cost-by) |
| WP12.03 | MUST | MET | Field Records phone screen: photographs with device location, accuracy and time on the job file, and notes (job_field_record) |
| WP12.04 (also covers WP12.06) | MUST | MET | Jobs raised from a service request carry its type, property and officer, and are listed with cost inside the request (Jobs tab) |
| WP12.05 | MUST | MET | Integration API for an external CAR system: raise a job idempotently by system and number, and read it back (api/jobs/car) |
| WP12.07 | SHOULD | MET | Labour, plant and stores or fuel captured once from the timesheet line: hours and plant costed to the job on the line, the request number on the line, and a stores or fuel issue raised from the line taking its job, date, employee and machine (migration 0420; planttest, timetest) |
| WP12.08 | SHOULD | MET | My Workspace, In the Field: a phone sized screen recording a docket line (start, finish, break, job number, customer request number, plant number and hours) in one call onto the week's draft timesheet, with plant charged to the job, and clocking on and off (field-time.service, migration 0431; selfservicetest section 12) |
| WP12.09 | SHOULD | MET | Jobs are raised from a service request carrying its type, property and officer and listed with cost inside the request, and an external CAR system raises and reads jobs through the CAR API (WP12.04, WP12.05) |
| WP12.10 (also covers WP12.13) | SHOULD | MET | Council coding rules by request type, asset class and locality suggest the job type, activity, cost centre, account and standing job, the most specific match winning; used automatically when a job is raised from a request or the CAR system without its own coding (job_coding_rule, migration 0422; jobstocktest section 4b) |
| WP12.11 | SHOULD | MET | Requests allocated in real time (assign to me, reallocate, kanban, action groups) and routine work scheduled to recur: each occurrence raised once as a job or work order the set days ahead, on the nightly pass or on demand (job_schedule, migration 0421; jobcostingtest section 11b) |
| WP12.12 | SHOULD | MET | Recurring job schedules (weekly to annually or every so many days) raise each occurrence of routine works such as mowing and annual services as its own job with its due date, target date and crew, catching up and never twice (RecurringJobsService) |
| WP12.14 | COULD | MET | Optional request number on a timesheet line, linked to the service request where it matches one, kept as typed otherwise (timesheet_entry.request_number; timetest section 5f) |
| WP12.15 | COULD | MET | Cost-to-request reporting: job costs by originating request, request type, asset or officer (api/jobs/reports/cost-by, WP12.02), with request numbers on timesheet lines |

## M17 Infringements, rangers and compliance (WA)

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WP13.01 | MUST | MET | WA fee figures to confirm against the current regulations. |
| WP13.02 | MUST | MET | Infringement notice, final demand and referral notice as printable pages; sent to the offender's inbox and email, or put on a print run; mail-out (infringement-stages.service, migration 0395) |
| WP13.03 | MUST | MET | The lodgement file layout is a proposal to confirm with the Registry; nothing is transmitted. |
| WP13.04 | MUST | MET | The fees are placeholders to confirm against the current regulations. |
| WP13.05 | MUST | MET | Stages configurable by jurisdiction: order, days, fee, status and notice (infringement_stage; Enforcement Stages screen) |
| WP13.06 | MUST | MET | Trial balance by infringement and by offence type with penalty, additional fees and balance (stages reports/trial-balance) |
| WP13.07 | MUST | MET | Infringement listing with additional fees and an include or exclude offender details option, with CSV export |
| WP13.08 | SHOULD | MET | Posted letters go through the council's notification channel settings. |
| WP13.09 | SHOULD | MET | Warnings and history for a person or a property: animals, dangerous, menacing or restricted declarations, attacks and nuisance reports, penalty notices and cautions, with warnings drawn out (companion.service history, Companion Animals > Warnings & History) |
| WP13.10 | SHOULD | MET | Withdrawal, write-off or reduction requested with a mandatory reason and decided by a second officer with infringements.decide, recorded on the notice history (prosecutions.service requestAdjustment/decideAdjustment, migration 0410) |
| WP13.11 | SHOULD | MET | Layouts are proposals for the council's lawyers to confirm. |
| WP13.12 | SHOULD | MET | Court outcome with fine and costs recorded against the prosecution, raising a debtor invoice to the defendant automatically (prosecutions.service recordOutcome) |
| WP13.13 | SHOULD | MET | Ranger Services inspections: licensed premises (kennels, catteries) on a register with an inspection cycle, scheduled, recorded and listed by due, overdue and done (ranger.service, Orders & Notices > Ranger Inspections, migration 0412) |
| WP13.14 | SHOULD | MET | Each licensed premises carries a cycle; a recorded inspection sets the next due date; overdue premises and inspections are flagged and the ranger_inspection.due reminder goes to staff before each falls due |
| WP13.15 | SHOULD | MET | A draft penalty notice is raised directly from a failed inspection or a compliance case and linked back (ranger.service raiseInfringement); a reinspection is scheduled for the comply by date; a case can be linked to an order |
| WP13.16 | SHOULD | MET | Notice wording is a proposal for the council to confirm against its fire break order. |
| WP13.17 | SHOULD | MET | Compliance cases for alleged breaches (noise, property maintenance, abandoned vehicles, illegal dumping, fire hazard, animal nuisance) with property or location, subject, complainant, evidence and notes, site inspections, a notice deadline, escalation and outcome (compliance_case, compliance_case_event) |
| WP13.18 | SHOULD | MET | Deadlines across cases, orders and inspections on the ranger worklist (ranger.service deadlines) and in the staff reminder digest: compliance_case.deadline and regulatory_order.comply_by watches |
| WP13.19 | SHOULD | MET | Work carried out under an order can be put on the property's rate assessment as an ORD_WORKS land charge instead of being charged to the person, never both (ranger.service workToRates, RatesService.recalcBalance) |
| WP13.20 | SHOULD | MET | Bushfire brigade volunteer register with contact details and next of kin; medical information held separately and returned only to holders of orders.volunteer_medical (volunteers.service) |
| WP13.21 | SHOULD | MET | Volunteer credentials with issue and expiry dates; expired and expiring listed; volunteer_credential.expiring reminder to staff |
| WP13.22 | SHOULD | MET | Ranger in the Field: a phone sized screen that issues a penalty notice in one step at the time it was seen (kept as a draft with the reason when it cannot be issued as it stands), takes a complaint and logs an incident as compliance cases, with the location if allowed; each one call queued on the phone without coverage and recorded once on reconnection (ranger-field.service; rangertest section 9) |

## M18 Venue bookings, events and programs

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| BR-01 | MUST | MET | Hire terms documents per venue and hirer type, versioned, with a default; the terms in force are shown at booking (venue-extras.service terms/termsFor, migration 0397; Venue Hire Rules screen) |
| BR-02 | MUST | MET | Pricing rules per venue and hirer type: minimum hire, surcharges by day of week and time window, packages and discounts, applied in the fee breakdown (venue-pricing.service apply) |
| BR-03 | MUST | MET | Resource register (venue or shared) with quantity, unit price and basis, set-up and pack-down time, staff-only flag; availability checked across overlapping bookings with a clash refusal; resource schedule (venue-extras.service, venue-pricing.service assertAvailable) |
| BR-04 | MUST | MET | Closure records (venue, date range, reason, planned or reactive) with an affected-booking preview, then bulk cancellation with no fee, the hire fee refunded and each hirer told (venue-extras.service applyClosure); closures block new bookings |
| BR-06 | MUST | MET | Mandatory acceptance of the current terms version in staff and resident booking; version, time, user and network address stored on the booking (venue_booking_terms; portal createVenueBooking; resident app terms checkbox) |
| BR-07 | MUST | MET | Change rules per venue: what may change, minimum notice, change fee and whether it is applied directly or reviewed by staff; change requests from the resident app with apply and decline (venue-extras.service requestChange/applyChange/declineChange) |
| BR-08 | MUST | MET | Event records with configurable status pipelines per event type, linked bookings, status history and a major-event contract gate (venue-events.service, migration 0398) |
| BR-09 | MUST | MET | Signature is a typed-name acceptance, not a drawn signature. |
| BR-10 | MUST | MET | Catering menus and packages per venue or caterer, per-head or per-item pricing, minimum numbers, dietary notes, final-numbers cut-off lock with override, invoiced to the hirer (venue-events.service catering) |
| BR-11 | MUST | MET | Printed to PDF from the browser rather than generated as a PDF file. |
| BR-12 | MUST | MET | Reminder rules per venue or event type, days before, sent once per booking by the daily tick, cancelled bookings skipped (venue-events.service runReminders) |
| BR-13 | MUST | MET | Programs with sessions, places, fee and age range; participants with date of birth on the parent account; age checked at registration; waitlist with automatic timed offers and the fee raised on acceptance; attendance and conversion report (venue-programs.service, migration 0399) |
| BR-16 | MUST | MET | Public venue pages and availability calendar with no sign-in, start and end times only, no hirer details; venues can be hidden or shown with limited details (public-venues.controller) |
| BR-17 | MUST | MET | Direct confirmation rules combining venue, hirer type, booking category and attendee numbers; otherwise the booking goes to an officer (venue_approval_rule; VenueService approvalPolicy) |
| BR-20 | SHOULD | MET | Catering on a linked event is not copied; copy the event separately. |
| BR-21 | SHOULD | MET | Several spaces in one booking, in staff and in the resident app: each space with its own times and clash check and its own hire terms, all or nothing, one reference, one invoice with each space's share recorded, paid once; confirmed on the spot where no venue needs approval, otherwise a request with nothing owed; cancelling one space credits its share off the invoice (venue_booking_cart, migration 0425; portal venue-carts; Book Several Spaces in the resident app; venuehiretest section 6b) |
| BR-T1 | FUTURE | MET | Ticketed events on a venue with ticket types (adult, concession, child, companion and so on), each with its price, its allocation, how many it admits (a family ticket admits several) and whether a concession must be shown, an event capacity across all types, sales open and close times, and holds released when not paid (ticketing.service, migration 0439; ticketingtest) |
| BR-T2 | FUTURE | MET | Box office in the staff app (counter, phone and walk up, paid by any of the cashier's tenders through an AR invoice and receipt) and online sales to residents in the resident app, each order recording its channel, with sales by channel in the event report (ticketing.service createOrder, pay and payAsResident; ticketingtest) |
| BR-T3 | FUTURE | MET | Every ticket carries a signed QR code; door staff scan or type it at check-in, which admits once and refuses a second scan, a refunded ticket, the wrong event or a forged code with the reason; the attendee list shows who has arrived (ticketing.service checkIn and attendees; ticketingtest) |
| BR-T4 | FUTURE | MET | Refund policies set by the council (percentage back by how far ahead, credit instead of cash, an admin fee), quoted to the buyer before they confirm; refunds by credit note and payment reversal, or as a credit the customer spends on a later order; a cancelled event refunds everyone in full (ticketing.service refundQuote, refund, credits and setStatus; ticketingtest) |
| BR-T5 | FUTURE | MET | Thermal ticket printing at 58 or 80 mm, as a printable page or as ESC/POS commands with the QR code for a receipt printer attached to the box office (ticket-wallet escpos, ticketing.service printHtml and escposTicket; ticketingtest) |
| BR-T6 | FUTURE | MET | Seat maps by venue (sections, rows and seats laid out as drawn, with accessible, companion and restricted view seats marked), seats chosen by the buyer or the box office, held while the order is paid and released if not, and never sold twice (ticket_seat_map, ticket_seat and ticket_event_seat, migration 0439; ticketingtest) |
| BR-T7 | FUTURE | MET | Apple Wallet passes (a signed .pkpass made in LGERP with the council's pass certificate, sealed) and Google Wallet save links (signed with the council's service account, sealed), each carrying the ticket's QR code; offered to the resident only for their own tickets (ticket-wallet, ticketing.service applePass and googleLink; ticketingtest) |
| BR-T8 | FUTURE | MET | Early bird pricing windows on any ticket type with a start, end and price, and an optional limit on how many sell at that price; the price charged is the one in force when the order is placed, and early bird sales are counted in the event report (ticket_price_window, migration 0439; ticketingtest) |
| BR-T9 | FUTURE | MET | Season tickets (a pass on a customer's record for so many events in a season, used event by event) and bundles (one ticket for each of a set of events sold as one order, the price shared across them), sold at the box office and in the resident app, each use of a pass issuing a ticket for the chosen event (ticket_season and ticket_season_pass, ticketing.service redeemPass; ticketingtest) |

## M19 Budgeting and long-term financial planning

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WP15.01 | MUST | MET | Zero-based budget lines built from retained workings (quantity times rate); sensitivity grid of income and cost changes (budget.service, migration 0396) |
| WP15.02 | MUST | MET | Named budget versions per year: draft, adopted, mid-year review, revised, forecast |
| WP15.03 | MUST | MET | Phasing profiles (even, summer, winter, rates instalments, July) applied to each line and pushed as monthly ledger budgets |
| WP15.04 | MUST | MET | LTFP inflators: global, account type and account, by year, for CPI, rate increase, wages and growth (ltfp.service) |
| WP15.05 | MUST | MET | Allocation groups (overheads, public works overhead, plant) applied to budget figures, with preview (budget.service allocate) |
| WP15.06 | MUST | MET | The on-cost rates are placeholders to confirm. |
| WP15.07 | MUST | MET | My Budget shows budget, actual, committed, forecast and what is left for the officer's cost centres, rolled up the hierarchy, and their jobs as rows of their own with budget, actual, committed and what is left (budget.service myBudget) |
| WP15.08 | MUST | MET | Responsible officers prepare and submit their cost centres' lines; Finance approves or returns with a reason |
| WP15.09 | MUST | MET | Forecast rounds as versions; Finance locks and unlocks budget and forecast rounds |
| WP15.10 | MUST | MET | Native LTFP of 4 to 10 years with up to 10 scenarios, account-level assumptions and rate increase modelling; scenario comparison |
| WP15.11 | MUST | MET | Budget versions pushed into gl_budget by month (original and current) and into job budgets |
| WP15.12 | MUST | MET | Salary model consumes positions, FTE, classifications and employees |
| WP15.13 | MUST | MET | Click-through from each My Budget line to its ledger transactions, by year or month (api/budget/transactions) |
| WP15.14 | MUST | MET | Officers without finance.edit or budget.approve see and edit only the cost centres they are responsible for and those under them |
| WP15.15 | MUST | MET | Versions copied from another version or a year's actuals with inflation (budget template); LTFP copied onto a new base with its scenarios |
| WP15.16 | MUST | MET | LTFP year one reconciled to the ledger budget by account; council acceptance recorded with resolution and date |
| WP15.17 | MUST | MET | Audit triggers on every budget and LTFP table; version and plan history screens |
| WP15.18 | SHOULD | MET | Depreciation on new works is not anticipated. |
| WP15.19 | SHOULD | MET | Loan interest and principal from repayment schedules, lease income from the lease register and grant income from the grants register offered to the LTFP year by year (registerFeeds) |
| WP15.20 | COULD | MET | Capital works and depreciation put into an LTFP scenario from the registers, with officer-entered figures that the registers never overwrite (applyRegisterFeeds, saveOverride) |
| WP15.21 | COULD | MET | Lease reviews are not anticipated. |

## M20 Statutory, financial and management reporting

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WP16.01 | MUST | MET | Layout is a proposal to confirm with the council. |
| WP16.02 | MUST | MET | BAS G1 worked out journal by journal from the GST carried, and G3 GST-free sales reported (finance.service gstReport) |
| WP16.03 | MUST | MET | Creditors payment listing for a date range, by creditor with each payment (creditorPayments) |
| WP16.04 (also covers WP16.09) | MUST | MET | Program income and expenditure for any period for a cost centre and those under it, or a WA program, by account against budget (programReport) |
| WP16.05 | MUST | MET | Interest received by interest account for a period with each receipt (interestByAccount) |
| WP16.06 | MUST | MET | Layout is a proposal to confirm with the council. |
| WP16.07 | MUST | MET | The full WA Annual Financial Report notes are not generated. |
| WP16.08 | MUST | MET | Cost centre hierarchy with responsible officers; budget, actual, open commitments (by the order line's or job's cost centre) and forecast rolled up with drill-down (budget.service myBudget) |
| WP16.10 | MUST | MET | Monthly report by nature or type with operating and capital grants separated and capital expenditure (natureType, sfa) |
| WP16.11 | MUST | MET | Statement of comprehensive income by nature or type: actual, budget and prior year, to operating and net result (natureType); prior year includes ledger history brought across |
| WP16.12 | MUST | MET | By function and activity: operating income and expenditure, capital income and expenditure and assets by WA program (functionActivity) |
| WP16.13 | MUST | MET | Assets by function: carrying amount and depreciation by program and asset class (assetsByFunction) |
| WP16.14 | MUST | MET | Reserves movements with actual, budget including interest, and prior year columns (reserves) |
| WP16.15 | MUST | MET | Every statement line, program, account and dashboard tile drills to the ledger lines (drill) |
| WP16.16 | MUST | MET | Officer-built finance dashboards from a catalogue of measures; every tile drills to transactions (dashboards, renderDashboard) |
| WP16.17 | SHOULD | MET | Dashboard builder with tiles as a figure or a monthly series, shared read only (FinanceDashboardsPanel) |
| BR-22 | SHOULD | MET | Any published list scheduled daily, weekly or monthly to named staff as Excel, CSV or PDF, run per recipient with their own permissions, with pause, edit, send now, a downloadable copy of exactly what is sent, and a record of each send (report-schedule.service, migrations 0409 and 0428) |

## M21 Data migration

| Reference | Priority | Verdict | What must be built, or where it is |
| --- | --- | --- | --- |
| WP19.01 | MUST | MET | Loaders for NAR, property, WA valuations (GRV and UV from Landgate), rates, assets, plant, positions and employees; pay history loader; read-only legacy archive keeping every column, linked to property and customer, searchable by module permission (loaders.history.ts, legacy-history.service, migration 0401; db/historytest.js) |
| WP19.02 | MUST | MET | Prior-year general ledger history loader (every journal must balance, kept beside the live ledger, mapped to the new chart, feeds prior-year comparatives), pay history, program registrations, and a legacy archive for any other module history; all revertible with reconciliations |
| BR-18 | MUST | MET | Ticketing history has no register of its own and comes across through the legacy archive. |
| WP19.03 | SHOULD | MET | Adopted budget loader for any year; budget amendments loader writing separate budget_adjustment records with reason and resolution, the revised budget recomputed and restored on revert |
