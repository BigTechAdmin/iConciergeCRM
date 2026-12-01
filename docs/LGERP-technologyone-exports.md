# LGERP, exports for TechnologyOne and other finance systems

Requirements list v0.1, Release 1, module M03, BR-E04. Delivered in build `m05-2026-11-01a`.

## Status statement

- **What exists.** From build `m05-2026-11-01a`, LGERP exports its general ledger postings, its debtor master and its receipts as files laid out for another finance system to import. Starting layouts are supplied for TechnologyOne: a general ledger journal, a debtor master and Enterprise Cashiering receipts.
- **What does not yet exist.** There is no direct connection to TechnologyOne's own interfaces. The exchange is a file the council's TechnologyOne team imports.
- **In production.** These exports are not in production at any customer. The starting layouts have not been matched to any council's TechnologyOne import templates, because each TechnologyOne site configures its own. Matching them is part of implementation with the council's TechnologyOne team.

## How it works

**Finance** holds one export profile per file. A profile lists each column: its heading, the LGERP field in it (from a fixed list for the general ledger, debtors or receipts, so a profile can never reach a field it should not), and a format for dates (dd/mm/yyyy, yyyy-mm-dd or yyyymmdd) or amounts in cents. A column can also hold a fixed value, such as the ledger code. A profile can use a comma, a pipe or a tab between columns, and can leave out the heading row.

- **The general ledger** exports every posted line in a date range: journal, date, period, account, cost centre, job, amount signed (debit positive), description, source, fund and category.
- **Debtors** export the active debtor master with addresses, terms and balance.
- **Receipts** export every approved receipt in a date range: receipt number, date, amount, GST, surcharge, tender, customer, module, description, bank reference and the journal it posted.

Every export is logged with its range, row count, total and a hash of the file. Exporting exactly the same file again is recognised and reported, so a double import can be caught before it happens. A profile is marked confirmed once it has been matched to the council's template, and every file says whether its layout has been confirmed.

## Where it lives

| | |
| --- | --- |
| Migration | `0353_ledger_exports.sql` |
| API | `ledger-export/` (`GET /api/ledger-exports`, `POST /api/ledger-exports`, `GET /api/ledger-exports/:code/file`, `GET /api/ledger-exports/:code/runs`) |
| Tests | `db/closingtest.js` section 10 |
