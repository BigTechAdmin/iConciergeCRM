# iConciergeCRM, Appendix A: items to confirm

BTC-SPEC-CRM-001, Appendix A lists five things the tender response describes as available, and asks for each to be confirmed with its evidence recorded. This document is that record, checked against build `crm-2026-11-04e` on 4 November 2026.

Each item says what the product itself does (confirmed from the running build and its tests), and what only BTC or the council can confirm, because it is a fact about a hosting environment or a contract rather than about the software.

| Item | Product | Still to confirm, and by whom |
|---|---|---|
| WCAG 2.1 AA | Confirmed: an automated check of every resident screen on 4 November 2026 found no failures after one fix | The independent audit BTC arranges before each council's go-live |
| Encryption at rest | Confirmed: documents, backups and stored keys encrypted with AES-256-GCM; the go-live checklist fails until the database disk is recorded as encrypted | BTC with its hosting provider: the hosted server's database volume is encrypted |
| Data residency | Confirmed for hosting (Australia only, BTC, 2 November 2026). AI processing depends on the endpoint the council configures, and the screen and the sub-processor list now say so | BTC: the AI endpoint for each hosted council (an Australian regional endpoint, or disclose the provider as a sub-processor) |
| Payment gateways | Confirmed: BPOINT payment page and PayWay (SAQ A), NAB Transact (SAQ A-EP), BPOINT server-post (SAQ D); Payble, BPAY and Australia Post settlement files | The council, with its bank: the gateway, and the SAQ it completes each year |
| Power BI | Confirmed: read-only reporting views, now including complaints, the contact centre, service levels and surveys, plus the REST API | The council's database administrator: the reporting login |

## 1. WCAG 2.1 AA, the resident app and portal

The resident portal is the resident app served to a browser, so one check covers both.

**The most recent check.** On 4 November 2026 the resident app from this build was driven in a real browser (Chromium, through Playwright), signed in as a resident and again as a councillor. axe-core 4.13 was run on every screen with the WCAG 2.0 and 2.1, A and AA rule sets: the menu destinations and the screens each one opens, 31 screens in all.

- **First run: 2 failures**, both the same one: WCAG 1.4.3 colour contrast, on the status label of the cards on **Orders and notices** and **My invoices**. The warning amber measured 4.44:1 and the danger red 4.47:1 on the pale fill behind them, just under the 4.5:1 that small text needs.
- **Fixed in this build.** The status label now darkens its text, keeping the same hue, until it reads at 4.5:1 or better on its own fill. Every status label in the app uses it.
- **Second run, after the fix: no failures on any of the 31 screens.**

The same run also confirmed that nothing on any resident screen is cut off, and that no resident screen or API response shows another resident's name, address, email or reference.

**What this check is not.** It is automated. It does not replace testing with a screen reader or by people who use assistive technology, and it does not cover every state of every form. `ACCESSIBILITY.md` is the full conformance report (WCAG 2.2 AA, both apps, with its limitations set out), and BTC has confirmed that an independent accessibility audit is arranged before each council's first go-live.

## 2. Encryption at rest

What the product encrypts itself, always or when switched on:

| Layer | How | Evidence |
|---|---|---|
| Documents and attachments | AES-256-GCM as each file is written, when `ATTACHMENT_ENCRYPTION` is on | `storage/blob-crypto.ts`, `db/blobcrypttest.js`; System Health shows the setting and the count of sealed files |
| Backups | AES-256-GCM when `LGERP_BACKUP_ENCRYPT` is `1`; Restore opens them | `backup-windows.ps1`, `db/backup-crypt.js`; each backup records whether it was encrypted |
| Stored passwords, keys and secrets | AES-256-GCM, always | `identity/secret-vault.ts` |
| Database files | PostgreSQL has no encryption of its own; the disk it lives on is encrypted (BitLocker, LUKS or the host's volume encryption) | The council or host records it in `LGERP_DISK_ENCRYPTION`, and the go-live check **Encryption at rest: database, documents and backups** fails until it is recorded and the last backup was encrypted |

The full statement is `docs/LGERP-encryption-at-rest.md`.

**To confirm for the hosted environment (BTC, with its hosting provider):** the database volume of each hosted server is encrypted, attachment and backup encryption are switched on, and the go-live check shows green. That is an attestation about the host, so it is recorded on the go-live checklist rather than asserted by the software.

## 3. Data residency

| What | Where |
|---|---|
| Production servers, database and backups | Australia only, confirmed by BTC on 2 November 2026 |
| Test and training copies | The same hosting; made from backups and masked |
| AI processing | **The endpoint the council configures** under AI Intake Settings. See below |
| Everything else that leaves the system | `docs/LGERP-sub-processors.md`, one row per service, each off until configured |

**AI processing.** Every AI feature (intake, search by meaning, suggested replies, triage, the assistants, article drafting) sends its text to the endpoint set under AI Intake Settings, and nowhere else. Anthropic's own public API, the default, is not stated by Anthropic to process in Australia. Anthropic states regional processing for Asia-Pacific, including Australia, through Amazon Bedrock and Google Vertex AI, using regional endpoints. So, for each hosted council, BTC either:

- sets the endpoint to an Australian regional endpoint and records it in the sub-processor list, or
- keeps the default endpoint and lists the provider as a sub-processor that processes outside Australia.

With AI switched off, intake matching runs on the iConciergeCRM server and nothing leaves it. **Changed in this build:** the AI Intake Settings screen now says, beside the endpoint, where the text is processed. The sub-processor list names every AI feature, the contact centre, email in, the records system, outbound webhooks and SAML sign-in, which were added by the CRM work and were not yet listed.

Push notifications go through Apple and Google, outside Australia; each carries only a short title and body the council chooses. This is in the sub-processor list.

## 4. Payment gateways and PCI DSS scope

| Gateway | Where the card is typed | PCI DSS self-assessment for the council |
|---|---|---|
| BPOINT payment page (Commonwealth Bank) | The bank's own page | SAQ A |
| PayWay (Westpac group) | The bank's own frame | SAQ A |
| NAB Transact | The council's page, posted straight to NAB | SAQ A-EP |
| BPOINT server-post (kept for councils not yet moved) | The council's page, through the council's server | SAQ D. The screen says so |
| Payble | Payment plans and settlement, by file or webhook; no card through iConciergeCRM | Not a card channel in iConciergeCRM |
| BPAY, Australia Post Billpay, Centrelink | Settlement files from the bank | Not a card channel |

Evidence: `apps/api/src/payments/gateway.registry.ts` (each gateway states its scope on the Payment gateways screen), `docs/LGERP-hosted-card-payments.md` (the SAQ A answers), `db/bpointhostedtest.js`. Card numbers and security codes are never stored or logged.

**To confirm by the council:** which gateway it uses, and its annual SAQ with its bank. The recommended setup is the BPOINT payment page or PayWay, which keeps the council at SAQ A.

## 5. Power BI

Council analysts connect Power BI to the **reporting schema**: read-only views over the registers, rebuilt from the live tables and published to a read-only group (`lgerp_reporting`). A column whose name marks it as a bank detail, tax file number, password, secret, token, hardship circumstance or date of birth is never published, whatever table it is on.

**Added in this build (migration 0455):** the views a CRM analyst needs. These are request statuses, types and categories (so a request's type and status read as words, not ids), complaints, complaint categories, contact centre calls, service level events and surveys. These publish a **named list of columns only**:

- complaints: volumes, stages, channels, timeliness and outcomes, with no complainant, contact details, content or officer, so a restricted complaint counts in a total and says nothing else;
- calls: queues, agents and times, with no caller number, customer or recording;
- surveys: the score, not the answers.

A column added to one of those tables later is not published until someone lists it. `db/integrationtest.js` holds all of this.

For live or row-level reads, the REST API with an integration client (Administration, Integration) and its OpenAPI description is the other route.

**To confirm by the council:** its database administrator creates a login in the `lgerp_reporting` group (`docs/lgerp-open-to-council-systems.md`), and Power BI connects to it as a PostgreSQL source.

Sources for the third-party statements above: Anthropic, Regional compliance (claude.com/regional-compliance), read 4 November 2026.
