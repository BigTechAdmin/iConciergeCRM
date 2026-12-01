# LGERP service levels

Requirements list v0.1, Release 1, module M03: WF-H1, WF-H2, WF-H6, BR-E12. Delivered in build `m03-2026-10-31b`.

**Confirmed by Big Technology Consulting on 2 November 2026:** the 99.9 per cent availability target, round-the-clock cover for Priority 1 incidents, and the release notice periods (five business days for release notes, twenty for changes affecting configuration or integrations). The measuring, the incident register and the root cause report are built into LGERP. The service credit scale below is still a proposal for Big Technology Consulting to set in each council's contract.

## Availability

| | |
| --- | --- |
| **Target** | 99.9 per cent of each calendar month (confirmed) |
| **What it allows** | about 43 minutes of unplanned downtime in a 30-day month |
| **How it is measured** | by LGERP itself: every running server records each minute that it is up, and any time no server was up is downtime. System Health, **Availability**, shows each of the last twelve months, the minutes down, and every outage of the last ninety days |
| **What is excluded** | planned maintenance the council was told about **at least seven days** before it started, recorded on System Health, **Planned maintenance**. Nothing else. Maintenance with less notice counts as downtime |
| **Reporting** | the twelve-month table on System Health is the monthly report; a council can read it at any time without asking |

Measurement starts when a council's server first runs, so twelve months of history builds up over the first year. Time before measuring began is shown as not measured, never as up.

### Proposed service credits

| Monthly availability | Credit on that month's subscription |
| --- | --- |
| 99.9 per cent or more | none |
| 99.5 to under 99.9 | 5 per cent |
| 99.0 to under 99.5 | 10 per cent |
| under 99.0 | 25 per cent |

A credit is applied to the next invoice without the council having to claim it, using the figure on System Health.

## Incidents

Every incident is recorded on System Health, **Incidents**, with the time it was reported, responded to and restored. LGERP works out each time against its target and shows met or missed.

| Priority | Meaning | Respond within | Restore within |
| --- | --- | --- | --- |
| **P1** | The system is down or unusable for the council | 30 minutes | 4 hours |
| **P2** | A module or a key process is down, with no workaround | 1 hour | 8 hours |
| **P3** | A fault with a workaround | 4 hours | 3 days |
| **P4** | A question or a minor fault | 1 business day | in a planned release |

Targets run in clock hours for P1 and P2, and business hours for P3 and P4.

**Root cause report.** A Priority 1 incident cannot be closed in LGERP until its root cause report is complete: the impact, the cause, what restored service, and what will stop it happening again. **Root cause report** on the incident saves it as a document with the times against the targets, for Big Technology Consulting to send the council within five business days of restoration.

### On-call arrangement (confirmed)

- Priority 1 is covered around the clock, every day of the year, by an on-call engineer at Big Technology Consulting.
- A council reports a Priority 1 outside business hours by phone on the after-hours line, answered within 10 minutes, and by email to the support address. The number and the roster are given to the council at go-live and kept current.
- P2 to P4 are handled in business hours, 8.30 am to 5 pm, Monday to Friday, excluding NSW public holidays.

## Releases (confirmed)

- **Release notes five business days ahead.** Every release reaches the council's contact with its notes at least five business days before it is installed.
- **Twenty business days for anything that changes configuration or an integration.** A release that changes how a council-configured rule behaves, a file format, an API contract or an integration is announced at least twenty business days ahead, with what the council needs to check.
- **Tested against the council's own rules.** Before a release is installed, it is run against a copy of that council's data in the test environment (Refresh-Test.bat) and the council's own rule sets (rates categories, fees, award rules, approval paths) are checked there. The build identifier on System Health and at `/health` shows which release is running.
- **Planned maintenance** to install a release is recorded on System Health with the date the council was told, which is what takes it out of the availability figure.

## Where it lives

| | |
| --- | --- |
| Migration | `0336_availability_incidents.sql` |
| API | `apps/api/src/ops/availability.service.ts` |
| Screens | Administration, System Health (Availability, Planned maintenance, Incidents) |
| Tests | `db/servicelevelstest.js` |
