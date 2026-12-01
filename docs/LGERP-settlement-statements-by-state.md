# Settlement statements worded for the council's state

Requirements list v0.1, Release 2, M06 WP01.17. Delivered in build `m06-2026-11-01b`.

A settlement agent's request is answered with one statement, laid out for the council's state. The layout follows the council's jurisdiction (set in council identity) and can be chosen explicitly.

## Western Australia: response to orders and requisitions

- The property: assessment, owner on the rate record, title, Landgate valuation number, the gross rental value or unimproved value and its date, and the rating category.
- This year's rates and charges, with rebates, and the emergency services levy.
- The account as it stands: arrears, interest, legal fees, one-off land charges and the current levy, and what is owing or in credit.
- Instalments still to be paid this year, and the interest rate set for the year.
- Rates deferred on the land by a pensioner, which fall due on sale, and the total payable at settlement including them.
- The apportionment between vendor and purchaser for the settlement date.
- Orders and notices recorded against the land that have not been complied with, by number, type, Act and what they require. The person an order was given to is not named.
- A note when a new valuation of the land is still being processed and an interim rate may follow.

## New South Wales: settlement statement

The property, this year's charges, the account, the apportionment and orders, with a paragraph pointing to the certificate under section 603 of the Local Government Act 1993, which is issued separately.

## Wording, for the council to confirm

The paragraphs on each statement (introduction, rates, the emergency services levy, deferred rates, interest, apportionment, orders and validity) are proposed wording. They are edited and confirmed under **Rates > Certificates**, Settlement statement wording, by someone with rates configuration. Until every paragraph for the state is confirmed, the printed statement carries a notice that the wording is a draft.

The proposed WA wording cites the Local Government Act 1995, the Fire and Emergency Services Act 1998 and the Rates and Charges (Rebates and Deferments) Act 1992. It deliberately names no section numbers, so the council's officers or solicitors can add the references they rely on when they confirm it.

## Printing

From an assessment, **Rates apportionment**, enter the settlement date, press **Apportion**, then **Settlement statement** or **Settlement statement (PDF)**.

## Where it lives

| | |
| --- | --- |
| Migration | `0367_settlement_wording.sql` |
| API | `api/rates/settlement` (`rates/settlement-statement.service.ts`, `.controller.ts`); `?layout=WA` or `NSW`, `?format=pdf` |
| Screens | Assessment, Rates apportionment; Rates, Certificates: Settlement statement wording |
| Tests | `db/settlementtest.js` |
