# Development and Remediation Plan: status at build crm-2026-11-56 (corrected in build 57)

The plan was written against build 51 from an earlier assessment, not from the code. Every task was checked against build 55 before anything was changed. This page records, for each task, what was found, what build 56 did, the evidence, and what is still needed. "Specialist" means the task cannot be finished by code: it needs a qualified person's sign-off, an outside body's acceptance or an independent test, and nothing here should be read as that sign-off.

Status values: **Done** (code changed and tested in this build), **Verified** (already in place before this build; evidence named), **Partly done**, **Specialist** (prepared; waits on a named outside sign-off), **Planned** (not started; reason given).

Automated evidence for this build: `db/mlr56test.js` (72 checks), `db/rbac-scan.js`, `db/secret-scan.js`, and the full release gate (267 suites).

## 2. Financial and statutory

| ID | Status | Found at build 55 | Build 56 | Still needed |
|---|---|---|---|---|
| FIN-01 | Done | AP bill lines already carried a fund (ML-07) and posted it; the line in MODULE-COVERAGE saying they did not was out of date. Missing: supplier credit notes, and a report of lines in no fund. | Supplier credit notes, line by line, reversing the expense on the same account, fund, cost centre, project, sub project and job, with GST in proportion; a line cannot be over-credited and a credit cannot exceed what is owed. A report of bill lines that belong to no fund, listed and never assigned. Migration 0516. | A council accountant to decide the fund of any historical unallocated lines the report lists. |
| FIN-02 | Specialist | Capital grants under AASB 1058 are already held as a liability and recognised as they are spent (grants module: liability account, recognition transactions, deferred balance). | No change. | A qualified council accountant to review the recognition rules against real funding agreements (milestones, refunds, disclosures) and approve the scenarios. |
| FIN-03 | Done | Journals are refused unless they balance; closed periods are protected; money is PostgreSQL numeric. But 62 private copies of the rounding function existed in two forms, so 1.005 rounded to 1.00 in some modules and 1.01 in others. | One rounding rule (half away from zero, read to 15 significant digits) in one place, used by every module; 101 copies removed. Tests for 1.005, 2.675, 1234.565 and negative amounts, and for an unbalanced journal. | Accountant to confirm half away from zero is the council's policy (it is the usual one). |
| FIN-04 | Verified, improved | Self-approval refused server-side; supplier bank detail changes need someone else's approval; the same supplier invoice number is refused. | A bill from the same supplier for the same total within fourteen days is now warned about (a statement keyed as an invoice, a re-sent PDF). | None for code. |
| FIN-05 | Verified | The payment run locks each creditor in a fixed order. | Test added: two payment runs pressed at once pay a bill once. ABA and bank file totals are covered by the existing AP suites. | Bank acceptance of the ABA file at the council's bank (operational). |
| RAT-01 | Specialist | The rate peg and SS1 reconciliation exist; the full IPART permissible income framework (special variations, catch-up, valuation adjustments) does not. | No code, by the plan's own rule: obtain a practitioner-approved specification first. COMPLIANCE-REGISTER.md lists what the specification must cover. | A rates practitioner's written specification and reference cases. |
| RAT-02 | Verified | Minimum, base and ad valorem rates, supplementary valuations, pensioner concessions, instalments, interest, hardship, debt recovery and certificates have suites (ratestest and others) that run in the gate. | No change. | Reference scenarios from the council's own rates officer, run in parallel against Practical. |
| PAY-01 | Specialist | STP events are prepared and the officer records the lodgement (named officer, date, channel, ATO receipt); the product never claims a lodgement it did not see. The build 0251 false-success fix has its regression tests (stptest, stplodgetest). | No change. | ATO registration and STP Phase 2 conformance testing through a sending service provider. Live payroll stays off until then. |
| PAY-02 | Specialist | The award engine, leave, super and payroll-to-ledger costing have suites. | No change. | A payroll specialist to sign off parallel pay runs. |
| REG-01 | Partly done | State packs exist and are versioned. | COMPLIANCE-REGISTER.md: the register the plan asks for, NSW first, each obligation with its source, owner, implementation, tests and sign-off column. | Practitioners to fill the sign-off column. |

## 3. Security and privacy

| ID | Status | Found at build 55 | Build 56 | Still needed |
|---|---|---|---|---|
| SEC-01 | Done | A certificate named but unreadable fell back to plain HTTP. | It now stops the start (TLS_ALLOW_HTTP_FALLBACK turns that into a reported fault). On a server deployment, plain HTTP with no declared TLS proxy is shown on System Health and in the log; LGERP_REQUIRE_TLS=true refuses to start. | The server's administrator to set TRUST_PROXY (behind the proxy) or the certificates, then LGERP_REQUIRE_TLS=true. |
| SEC-02 | Done | Any origin was allowed when CORS_ORIGINS was unset. | Allow-list by default: the API's own host and its sister hosts (staff.x and api.x), localhost outside production; CORS_ORIGINS is exact; `*` is the explicit old behaviour. Credentials only for an allowed origin. | Set CORS_ORIGINS on the server to the two app addresses. |
| SEC-03 | Done, with fallback | The staff session token lived in localStorage. | The session is put in an HttpOnly, SameSite=Lax cookie scoped to the sign-in routes; the page keeps the token in memory and gets it back after a reload with a CSRF header from an allowed origin. Every other request is unchanged. SESSION_COOKIES=off, or a browser that will not send the cookie back, falls back to the old storage automatically. | Confirm on the live server that sign-in survives a reload with the cookie (the staff and API addresses must be sister hosts). |
| SEC-04 | Done | The repository's compose file published the database on every interface with password lgerp. | docker-compose.yml is now development only (database on 127.0.0.1, development password). docker-compose.production.yml has no default secrets (compose refuses to start without them), publishes no database port and installs nothing at start-up. A well-known database password on a server is shown on System Health; LGERP_STRICT_SECRETS=true refuses to start. | Rotate the live database password if it is a default, then set LGERP_STRICT_SECRETS=true. |
| SEC-05 | Done | 30 MB for every request. | A request with no session is refused above 256 KB (12 MB on the public resident, applicant and webhook paths) before its body is read; signed-in uploads keep 30 MB and each service's own file caps. | None. |
| SEC-06 | Done | Covered for single routes in authtest. | Two councils on one server: a session, a download ticket or a session cookie from one is refused by the other (mlr56). | Independent penetration test (SEC-10). |
| SEC-07 | Done | Writes are gated by @PermModule or @RequirePermission. | db/rbac-scan.js lists every write with no permission decision; all ten left are the officer's own records or signed callbacks, reviewed with reasons in mlr56. Found and fixed: any signed-in officer could re-send a message to an outside agency; it now needs the same permission as cancelling it. | Council to approve the permission matrix (Administration, Roles). |
| SEC-08 | Verified | Entra SSO, MFA, session expiry and SCIM deprovisioning exist. | Test added: deactivating an officer ends their session at once and they cannot sign in. | Break-glass procedure tested on the council's tenant (operational). |
| SEC-09 | Verified | Non-production environments cannot reach anything outside the server's network (outbound guard), secrets are encrypted under a keyring, logs are redacted. | No change. | Key recovery drill on the server. |
| SEC-10 | Partly done | SBOM.json exists. | Secret scan (db/secret-scan.js, in the gate through mlr56). It found the Google Maps key that earlier packages shipped inside migration 0187. Build 56 replaced it with a fingerprint, but live servers refuse any edit to a migration they already hold (the build 56 deploy stopped on it, changing nothing), so build 57 puts the file back exactly as released. Dependency audit: the critical (proxy-addr) and two high findings fixed by in-range updates; four high remain that need a major NestJS upgrade (body-parser, multer through @nestjs/platform-express) or nodemailer 10. | Revoke the old Google Maps key in the Google Cloud console: it stays in migration 0187, which cannot change. The NestJS 12 upgrade (ARC-08). Independent penetration test of both apps. |

## 4. Architecture and deployment

| ID | Status | Build 56 | Still needed |
|---|---|---|---|
| ARC-01 | Planned | App.tsx is 3,042 lines. Not split in this build: 36 suites read its structure, and a split is safest as its own build with nothing else changing. | A dedicated refactoring build. |
| ARC-02 | Partly done | api.ts holds one transport; the new session code sits beside it. The domain split is planned with ARC-01. | As ARC-01. |
| ARC-03 | Done | The API image installs the locked tree (npm ci); the production compose runs built images and static servers, with images tagged by release. Runs as root because the backups folder on the existing server is owned by root. | Change the backup folder's owner on the server, then add `USER node`. |
| ARC-04 | Verified | Registers are capped with counts (register-cap), list endpoints are paged; load test at 150,000 assessments in LOADTEST.md. | Re-run QA-02 on this build. |
| ARC-05 | Verified | Durable jobs with retry, dead letter and the watchdog exist. | None. |
| ARC-06 | Verified, improved | /health, /ready, /metrics.json, file logging and the watchdog exist. /ready now also reports how many transport or secret faults start-up found (the count only), and System Health has a TLS, CORS and secrets check. | None. |
| ARC-07 | Verified | Backups, WAL archiving for point-in-time recovery, per-council restore and the recovery screens exist. | A restore drill against the council's agreed RPO and RTO, signed off. |
| ARC-08 | Done | DEPENDENCY-LIFECYCLE.md: the versions in use, the policy and the upgrade order (NestJS 10 to 12 first, for the remaining audit findings). | The upgrades themselves, one per build. |

## 5. UI and styling

| ID | Status | Build 56 | Still needed |
|---|---|---|---|
| Density | Done | Compact or comfortable view, per officer, from the account menu. | None. |
| UX-01 | Planned | Workspace grouping of the menu is a proposal the plan itself says is not approved. The Menu Layout screen already lets a council group sections and folders. | Gloria to approve a grouping; it can then be shipped as a Menu Layout preset. |
| UX-02 | Planned | Service request dashboard redesign: waits for the mockup the plan refers to. | The mockup. |
| UX-03 | Verified | Shared form validation, required marks, unsaved-change warnings and error summaries exist; build 55 added the one form row, checkbox and read-only style. | None. |
| UX-04 | Verified | The shared DataGrid has sorting, filtering, paging, column choice, saved views and permission-aware exports. | None. |
| UX-05 | Partly done | ACCESSIBILITY.md is a WCAG 2.2 AA report on an earlier build. The screens changed in builds 55 and 56 were checked with axe in this build (see the screenshots note). | A full re-audit, and testing with a screen reader user. |
| UX-06 | Verified | The theme regression tool photographs the reference screens before and after a theme change. | None. |
| UX-07 | Verified | Submissions are collapsed in flight and keyed for replay, so a double click makes one record. | None. |

## 6. Functional additions

ADD-01 to ADD-08 were checked: role dashboards, global search, customer and property views, integrations (Entra, ArcGIS, Content Manager, payment gateways, banking), low-code versioning, the resident app and reporting views all exist. Each needs the pilot council's acceptance evidence rather than new code. ADD-08 (shared services) stays a future business case.

## 7 and 8. Quality assurance, compliance and operations

QA-01: 267 suites in the release gate, run on every build; results are in each build's gate log. QA-02 and QA-03 (load and soak on this build), QA-04 (migration rehearsal from Practical, using docs/LGERP-practical-migration.md and db/create-council.js), QA-05 (UAT), QA-06 (upgrade and browser matrix) and GOV-01 to GOV-05 need the pilot council and the specialists named above. COMPLIANCE-REGISTER.md is where their sign-offs are recorded.
