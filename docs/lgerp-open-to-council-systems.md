# LGERP, open to council systems

Requirements list v0.1, Release 1, module M02 (integration API and connectors). Delivered in build `m03-2026-10-31b` with the last two M01 blocks.

## What this delivers

| Item | What it asked | Now |
| --- | --- | --- |
| WP17.06, WP17.11 | Standards-based REST access for authorised council applications to read, create, update and delete, without database access | Built: **integration clients** with OAuth 2.0 client credentials |
| WP17.09, WP17.12 | Endpoint-level API documentation with fields, pagination and throughput limits | Built: an **OpenAPI 3** contract generated from the API itself |
| WP17.08 | Populating the council's integration database from day one | Built: integration clients and the **reporting schema** |
| WP17.01, WP17.18 | Power BI and third-party reporting or budgeting | Built: the read-only **reporting schema** |
| WP17.05 | Re-pointing in-house tools to the property data | Built: each tool gets its own integration client and role |
| WP17.02, WP17.10, WP17.14 | The council's own resident portal showing rates, balances, history, notices as PDF, requests and applications | Built: **citizen links**, for a ratepayer who proves they hold the notice |
| WP17.04 | Dedicated BPAY and Australia Post Billpay settlement files | Built: **Payment Settlements** under Rates |
| WP17.03, WP17.13 | Payble: balances out, payments in, with no file step | Built to a signed webhook and a balance lookup; Payble's field names, amount unit and signature header and form are settings on the connection (migration 0437), entered from the council's Payble account |

Not in this delivery: Microsoft 365 calendar, SharePoint and OneDrive (WP17.15, a SHOULD), which needs a council's Microsoft tenant to build and test against.

## Integration clients

Administration, **Integration**, Integration clients. Each council system gets its own client:

- **Sign-in.** The system signs in with a client id and secret (OAuth 2.0 client credentials) at `POST /api/integration/token`. It receives a bearer token that lasts an hour unless changed. Both form-encoded and HTTP Basic client authentication work, as client libraries expect.
- **A service account holding a role.** What the system can read, create, update and delete is exactly that role's permissions. Make a role for each system with only what it needs. A client can never be a full administrator.
- **The secret.** Shown once, when the client is added or given a new secret. LGERP holds only a hash of it. **New secret** and **Revoke** end every token the client holds at once.
- **Throughput limits.** Each client has a requests-a-minute limit (120 unless changed). Over it, the API answers 429 with Retry-After, as HTTP clients expect.
- **Audit and sign-in.** Every write is in the audit trail under the client's own service account. A service account cannot sign in with a password.

## The API contract

Administration, Integration, **API contract**, Download. This is an OpenAPI 3 document generated from the API that is running, so it always matches the build. For every staff operation it lists:

- the method and path;
- its path and query parameters;
- whether it takes a body;
- the permission it needs.

It also describes signing in, the page size (500 rows), and the throughput limits. It loads into Swagger UI or Postman for the council's IT team to try calls against a test environment. The resident portal and public routes are not part of it.

## The reporting schema

For Power BI or a nightly copy into the council's integration database, a read-only database login is simpler and faster than paging the API. Thirty-two read-only views in the `reporting` schema cover the registers and the ledger:

- properties, parcels, streets and suburbs;
- rates assessments, charges, transactions, instalments, receipts and levy runs;
- the chart of accounts, journals, ledger lines, periods and budgets;
- suppliers, invoices and payments;
- debtors and their invoices;
- assets, requisitions, purchase orders, jobs and service requests;
- the organisation structure and positions.

The views are built from the tables themselves and never include bank details, tax file numbers, passwords, secrets, tokens, hardship circumstances or dates of birth. They are rebuilt at every upgrade, so a column added to a table appears in its view. **Rebuild the views now** does it on demand.

A database administrator gives the reporting login access through the `lgerp_reporting` group:

```
CREATE ROLE powerbi LOGIN PASSWORD 'choose-a-long-one';
GRANT lgerp_reporting TO powerbi;
```

Then allow that login in `pg_hba.conf` from the reporting server only. If the upgrade could not create the group (a hardened install), it says so in its log, and the administrator runs:

```
CREATE ROLE lgerp_reporting NOLOGIN;
GRANT USAGE ON SCHEMA reporting TO lgerp_reporting;
GRANT SELECT ON ALL TABLES IN SCHEMA reporting TO lgerp_reporting;
```

## The council's own resident portal

The council keeps its own portal. It becomes an integration client whose role holds **Integration client: act for a verified ratepayer**, which is under Customers and Ratepayers in the role editor.

1. **Linking.** A citizen proves to the portal, once, that they hold the rates notice, by the assessment number and the amount on their latest notice. This is the same proof LGERP's own app uses. LGERP checks it and gives the portal a link.
2. **Reading.** Through the link, and only that link, the portal reads:
   - the assessment, its address, balance and next instalment;
   - its transactions (paged) and instalments;
   - its issued notices, and each one as a PDF;
   - service requests lodged by the property's owners or ratepayers, as status only;
   - development applications on the property.

Privacy rules hold throughout:

- A request a neighbour lodged about the property is never shown. That would tell an owner who complained.
- No request carries a name or a description.
- A wrong proof never says which half was wrong.
- Five wrong proofs lock that assessment for that portal for 24 hours, so the check cannot be used to guess assessment numbers.
- One portal cannot use another's links.
- The portal can revoke a link when the citizen unlinks.

## Payment settlements

Rates, **Payment Settlements**.

**BPAY and Australia Post files.** Choose the channel and the file, and **Preview**. The preview shows what was read from every line, which assessment each payment will reach, which match nothing, which were posted before, and every line that could not be read, with why. Then post.

- BPAY: the bank's fixed-width biller file, or its CSV export.
- Australia Post: the Billpay CSV, with the columns found by their names.

Then:

- **Duplicates.** The same file cannot be loaded twice. The same receipt cannot be posted twice from a second file.
- **Reversals** post as the opposite of the payment.
- **Unmatched payments.** A payment whose reference matches no assessment is kept under Unmatched payments. An officer applies it to the right assessment. It is never dropped.
- **Check digits.** A customer reference matches an assessment number with punctuation taken off. Failing that, it matches with its last digit taken off, because a BPAY CRN is usually the assessment number with a check digit.
- **Files loaded** lists each file with what it posted, to tick off against the bank statement.

Bank layouts vary at the edges, so preview the first file from each bank before posting it.

**Payble.** Under Payble, store the webhook secret Payble provides (sealed like every other credential) and switch it on. Payble then posts each payment to `/api/integration/payble/webhook` as it is made, with no file to download.

- **Signatures.** Each payment is signed with the secret. Unsigned, wrongly signed or stale deliveries are refused.
- **Repeats.** Payble repeating a delivery is recognised and not posted twice.
- **Unknown references** wait as unmatched payments.
- **Balances.** Payble reads an assessment's balance and next instalment by its reference through an integration client holding **read an assessment's balance by its reference**. Nothing about the ratepayer is returned.

**What Payble sends is a setting** (migration 0437, `db/settlementstest.js`). The field names for the payment id, the reference, the amount, the date paid and payment or refund (a field inside another is written with a dot, such as `payment.id`), whether amounts are dollars or cents, the signature header, and whether the signature is timestamped (`t=…,v1=…`) or an HMAC of the body in hex or base64, are all entered on the Payble connection from the council's Payble account. The defaults are what LGERP read before, so nothing changes until a council changes them. Ratepayers can also pay their rates in the council's own resident app with no third party; Payble is there for councils that already use it.

The generic payments import (Rates, BPAY Import) is unchanged.

## Where it lives

| | |
| --- | --- |
| Migrations | `0331_integration_clients.sql`, `0332_citizen_links.sql`, `0333_payment_settlements.sql` |
| API | `apps/api/src/integration/` (clients, token, OpenAPI, citizens), `apps/api/src/settlements/` |
| Screens | Administration, Integration; Rates, Payment Settlements |
| Tests | `db/integrationtest.js`, `db/settlementstest.js` |
