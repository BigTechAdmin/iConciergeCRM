# LGERP, rates notices through a notice production supplier

Requirements list v0.1, Release 2, M06 WP01.01 and WP01.27. Delivered in build `m06-2026-11-01a`.

## Sending (WP01.01)

**Rates, Notice Dispatch, Notice production supplier** makes a print file of the notices LGERP has raised: annual, instalment, interim (supplementary), reminder and final. Each run is logged with its counts, total and a SHA-256 hash of the file, and each notice records the run it went in, so a notice is never sent twice unless an officer asks.

Two layouts are offered. Both are **proposed**: the supplier confirms its field list before the first live run.

**Record file** (pipe-delimited, one record per line):

| Record | Fields |
| --- | --- |
| `H` header | LGERP, council code, council name, date, notice type, financial year, notice count |
| `N` notice | notice number, assessment number, type code (A annual, I instalment, S interim, R reminder, F final), issue date, due date, ratepayer name, address lines 1 and 2, suburb, state, postcode, property address, delivery (P post, E email), email address, rating category, valuation, levy, rebate, arrears, interest, legal costs, total due, amount due now, BPAY biller code, BPAY reference, instalment count |
| `L` line | notice number, line number, charge, rate in the dollar, rateable value or service count, amount |
| `I` instalment | notice number, instalment number, due date, amount |
| `T` trailer | notice count, line count, total due |

The trailer lets the supplier prove it received the whole run. No field can carry the delimiter or a line break.

**Flat CSV**: one row per notice with the same notice fields, up to twelve charge lines and four instalments in their own columns.

## Receiving (WP01.27)

- **The status file** (CSV with a header row: `notice_number`, `status`, and optionally `channel`, `date`, `note`). Printed and emailed notices are marked sent; returned mail and failures are kept with their reason. Rows that match no notice, and statuses LGERP does not know, are listed rather than ignored.
- **The notice PDFs**, each named with its notice number. Each is filed against its assessment as a rates notice document, and the ratepayer sees it under **Payment history, Your notices** in the resident app and can open it.

## The ratepayer

A ratepayer chooses email or post in the resident app, or a rates officer records it on their word. The next print file marks their notices for email with their address.

A resident sees only the notices on their own accounts. Opening a notice that is not theirs answers exactly as for a notice that does not exist.

## Where it lives

| | |
| --- | --- |
| Migration | `0355_rates_notice_production.sql` |
| API | `rates/notice-production.service.ts`, `rates/notice-production.controller.ts`; resident routes in `portal/` |
| Screens | Rates, Notice Dispatch; resident app, Payment history |
| Tests | `db/noticeprodtest.js`, `db/securitytest.js` |

## WA notice content, the mail house and the Australia Post barcode (WP01.32)

Added in build `m06-2026-11-01b`.

- **WA lines.** Each notice now carries the emergency services levy included in it and the rates deferred on the land. In the record file these are a `W` record after the notice's instalments (notice number, ESL, deferred rates); in the flat file they are the `esl` and `deferred_rates` columns.
- **The Australia Post 4-state barcode.** Where the ratepayer's postal address has an 8-digit DPID (from address validation), the notice carries the customer barcode (format control code 11) as its 37 bar states: a `B` record (notice number, format code, DPID, bars) or the `dpid` and `barcode` columns, for the mail house to print in the barcode font. A notice without a DPID carries no barcode. The barcode is computed by LGERP from the DPID; the DPID itself comes from the council's address validation, which is what AMAS certification covers.
- **Presorted.** **Presort for the mail house** orders the file with barcoded paper notices first by postcode, then paper notices without a barcode by postcode, then notices going by email.
- **Print-ready paper notices.** **Print-ready paper notices** (or **As a PDF**) opens every paper notice of the kind for the year, presorted, a page each, with the barcode above the address and the WA lines. Notices going by email are left out because they are not posted.

The W and B records sit between a notice's lines and the trailer, so a supplier's existing parser for H, N, L, I and T records still reads the file; the supplier is asked to confirm it reads the two new records before relying on them.

Tests: `db/wanoticetest.js`.
