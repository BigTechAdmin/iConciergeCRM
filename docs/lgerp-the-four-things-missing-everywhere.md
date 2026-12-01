# The four things that were missing everywhere

Build `the-four-things-missing-everywhere-2026-10-16a`

You sent me `Detailed_Requirements.xlsx` and asked that we had catered for all of
it. I read all **627** requirements against the code, one at a time, and the
honest count was 110 met, 201 partial, 316 absent. The register I sent you has
every line with its verdict and its evidence.

Looking at the 201 partials, most of them were partial for the same four
reasons, and none of those four belonged to a module. You picked them to build
first, and this is them.

## 1. The tables that move money now have an audit trail

Sixty-five tables in this product carried `audit.log_change()`. The general
ledger was not one of them. Neither was receivables, payables, procurement, the
payment gateway record or the service request.

That was not a decision somebody made. Migrations 0047, 0057, 0058, 0059, 0060,
0072, 0079 and 0108 do not contain the word "audit" at all: the finance tables
were never considered, which is a different and worse thing than being
deliberately excluded. A council could not ask who changed a creditor's bank
account, who edited a purchase order after it was approved, who altered an
invoice's amount or who deleted a posted journal line. Those are the questions
an auditor asks first.

**Forty tables gained one.** The ledger and its lines, the journals, the
accounts, the periods, the budget; every receivables and payables document and
sub-ledger; the whole procurement chain from requisition to contract; the payment
gateway and the card transaction; and the service request.

Three of them redact a column, on the same terms the password hash has since
2026: the column stays named in the trail so the change is visible, and the value
does not.

| Table | Redacted | Why |
|---|---|---|
| `ap_creditor.bank_account` | the account number | The council has to hold one copy to pay suppliers by EFT. A copy in every audit row for seven years is not the same thing. |
| `payment_gateway.config` | the gateway settings | The same argument as the council's own settings blob, redacted since 2026. |
| `payment_transaction.auth_code` | the card authorisation code | `card_last4` is deliberately NOT redacted: four digits are what a receipt prints and what a refund is matched on. |

Two things about how this was done rather than what it does.

**The triggers are written out one by one, forty times, and that is on purpose.**
A `DO $$ ... format('CREATE TRIGGER ...') $$` loop is shorter and ten migrations
in this product use one. `db/attributiontest.js` works out which tables are
audited by reading the migrations, and a trigger created inside a format string
is invisible to it, so fifty-eight tables are already outside that protection
without anybody deciding they should be. The whole value of these forty triggers
is that a change has a name on it, so they are written where the thing that
checks for the name can see them.

**And it found one.** With the triggers visible, the ratchet named two writes in
the dunning run that would have landed with nobody's name on them. They now carry
the name of the officer who pressed the button.

## 2. The paper behind the money has somewhere to go

A council could attach a document to a property, a rate assessment, a hardship
application, a customer, a permit, a development application, an asset, a
request, a booking, a knowledge-base article, a position, a WHS incident and a
report to Council. It could not attach one to anything in finance or
procurement.

That is the wrong way round from how a council works. **The supplier's own
invoice is the most-filed document in a finance team, and it was the one document
this product had nowhere to put**: the bill register held our numbers for a bill
and no copy of the bill, so approving a payment meant trusting a keyed figure
against a piece of paper in somebody else's drawer.

Seven new registers: the sundry invoice, the supplier bill, the journal, the
requisition, the purchase order, the tender and the contract. Two sub-objects are
parts of those files rather than files of their own, because nobody asks for
either by number without already holding the thing it belongs to: a **delivery
docket** on the purchase order, and a **tender response** on the tender.

Each one is reachable from a screen. The purchase order, the requisition, the
tender and the journal have the documents panel inside the view that was already
there; the bill, the invoice and the contract had no detail screen at all, so the
panel opens over the register from a row action. That is the smaller change
rather than the better one and the code says so: when one of those registers
grows a real detail screen, that dialog's job is to be deleted and replaced by a
Documents tab on it.

Three things went with them, because a document that is stored and unclassified
is the failure the records module exists to prevent:

- **A fallback classification for each register**, with the NSW authority's own
  words and class numbers read off the published schedules this product already
  ships. The disposal class is left empty, as it is on every other register: a
  retention decision that arrives in a seed is a decision nobody made.
- **The two cases where one mapping cannot say both answers** are called out by
  name for the records officer. A tender file holds the tender (GA28-21.00.01,
  seven years) and the unsuccessful submissions (GA28-21.00.02, two years), so a
  council that maps the register once and stops will hold losing bids (other
  companies' pricing) for five years longer than the authority asks. A contract
  is 12-or-7 years from its expiry, under a different class depending on whether
  it came from a tender, and the authority's own note says the agreement itself
  may set a longer period.
- **An erasure reaches the one of the seven that can be about a resident.** A
  sundry invoice is raised against a debtor, and a debtor can be a person. The
  paperwork filed against it is destroyed; the invoice, the amount and the
  payments against it are a financial transaction the council must keep and are
  not touched. The other six are records of dealings with businesses, and the
  file says why that is a decision rather than an omission.

While doing that I found two clauses missing from the list that tells a records
officer an erasure is about to destroy a file still under retention. One had been
missing since the hardship-documents entry was written. Neither changed any
shipped behaviour, because LGERP ships no retention mapping at all and an
unsentenced record cannot be in conflict, which is exactly why neither was ever
going to be noticed by running the product.

## 3. Every document comes out as a real PDF

This product produced no PDF at all. Twenty-three routes return a printable
document: the rate notice, the tax invoice, the statement of account, the
remittance advice, the s10.7 certificate, the business paper, the finance
reports, the certificate of disposal. Every one of them returned HTML with a "Print
/ Save as PDF" button on it.

That button is a person at a keyboard choosing a printer. It is not a document a
council can attach to an email, post to a mail house, file in its EDRMS or hand
to an auditor. **And what this product was emailing residents instead was .html
files**: a statement of account, a tax invoice, a dunning notice, a certificate
and a generated letter, five senders, every one of them `text/html`. On the
recipient's side that is a file that opens in a browser rather than a reader,
renders differently in each one, is refused by a good many corporate mail filters
because an HTML attachment is what phishing looks like, and frequently will not
open on a phone at all.

**`?format=pdf` now works on every one of them**, through one interceptor rather
than twenty-three changed controllers, so a document written next year is a PDF
the day it is a page. "Download PDF" is on the report viewer, the invoice and
bill registers, the rate notice register, the receipts, the certificates and the
statement of account; the emails carry a PDF.

The writer is built on the Node standard library and nothing else, on the same
argument that produced the Excel writer in this product: a twelfth runtime
dependency needs a reason that survives an argument, and `pdfkit` or a headless
browser is not something to put inside a council's offline install. What it does:
A4, measured text and line wrapping in the base-14 fonts every reader already
has, headings, tables with their headings reprinted on each page they continue
onto, lists, page numbers, and PNG images decoded by hand so **the BPAY QR code
travels onto the rate notice**, because a rates PDF without it is one a ratepayer cannot
pay from their phone. What it does not do is CSS: the PDF is the document's
content in a consistent layout, and the HTML remains the rich form. Both come
from the same source, which is what stops them disagreeing about the money.

Two defects worth recording, because both answered 200 and neither would have
been caught by anything that did not open the bytes:

- The first version returned the PDF as a Buffer from an interceptor, which Nest
  serialised to `{"type":"Buffer","data":[...]}`. Content type `application/pdf`,
  thirty thousand numbers in the body.
- The second returned a structurally valid, completely **empty** PDF for every
  document, because the rate notice's own stylesheet contains a CSS comment that
  quotes the words "`<style>` block". A comment about a colour broke every
  printed document in the product.

**And printing a tax invoice is how I found that it was not one.** The invoice
carried the debtor's name, the lines, the GST and the total, and said nothing at
all about who was invoicing: no council name, no ABN, nothing to pay it to. A
recipient cannot claim an input tax credit from a document like that. The same
was true of the statement of account, and of the remittance advice, which goes to
a supplier to tell them what the money in their account was for and never said
who had paid it. All three now carry the council's name and ABN, from the same
setting the rate notice already reads.

## 4. Something fires before a date

Nineteen places in this product compute "due" or "overdue". The planning clock, a
service request's due date and its 48-hour nearly-due filter, a permit's expiry
and the count of permits expiring within thirty days, an asset work order, a WHS
action, an action from a Council resolution, a process review. **Every one of
them only displays it.** The product's answer to "tell me before this falls due"
was: open the screen and look.

Two specific defects came with that:

- **`PermitsService.expireOverdue` describes itself as an unattended overnight
  sweep and nothing ever called it except a button.** A permit past its expiry
  kept `status='active'` until an officer pressed it, while the register's own
  flag read correctly off the date: the screen said expired and the record said
  current.
- **Nothing anywhere ever compared a contract's end date to anything.** No code
  moved a contract to expired, so the contracts register, which is a public
  document under GIPA s.27E, listed contracts as active years after they ended.

There is now a watch list, a register of what was sent, and a sweep on the
maintenance tick this product already has. Eight watches:

| To the resident | To the council |
|---|---|
| A permit is about to expire | A contract is about to end |
| A sundry invoice is about to fall due | A tender is about to close |
| A rates instalment is about to fall due | Asset work is about to fall due |
| | A work health and safety action is about to fall due |
| | An action from a Council resolution is about to fall due |

**Every one of them arrives switched off.** Installing a release must never start
sending mail to residents, which is the rule the community reminders already
follow. A council turns each one on in Administration → Reminders, where the lead
time is theirs too: twenty-one days before a permit expires is a guess, and a
council that posts letters needs twenty-eight. A second, closer reminder is
optional and cannot be set at the same distance as the first, which would be one
reminder sent twice.

Three things are deliberate.

**A reminder is sent once, and the thing that guarantees it is a constraint
rather than a flag.** The tick runs every sixty seconds. Each notice writes a row
in a register of what was sent, in the same transaction, with a unique index
behind it. The claim is written *before* the notice goes out, so a crash
costs at most one reminder nobody got rather than one reminder sent for ever. The
register is keyed on the due date as well as the record, so **extending a
permit's expiry is a new obligation and is reminded about again**.

**A council reminder is one email a day listing everything in the window**, not
one per item. Fifty emails is a filter rule somebody writes, and then the
reminder has been switched off without anybody deciding to. A council-facing
watch cannot be switched on without an address to send it to: a reminder that
looks switched on and sends nothing is worse than the gap it was meant to close.

**"What is coming up" answers for a reminder that is off.** A council deciding
whether to switch one on can see exactly who would be told and about what, before
anybody is told anything.

The two status corrections, the permit sweep that always claimed to be scheduled
and the contract expiry that never existed, are on because they send nothing.
They make a record agree with a date it already carries.

## What is proved

| Suite | |
|---|---|
| `db/pdftest.js` | **new, 38 checks.** Opens the bytes: the trailer, every cross-reference offset, the words inflated out of each content stream, the pagination, the QR image, the characters a council types, and that a CSV export and an ABA banking file are untouched by the parameter |
| `db/duetest.js` | **new, 35 checks.** Every reminder off on arrival; sent once; four more sweeps send nothing; outside the window and after the date send nothing; moving the date sends again; a council watch refuses to start without an address; both status corrections |
| `db/financeroutestest.js` | 111, up from 91. Every change to the money carries a name, the account number is redacted on both sides of the change, and a supplier's invoice files against its bill, is described in the right register and is sentenced |
| `db/attributiontest.js` | the audited set is 103 tables, up from 65, with the unattributed count unchanged at 24 |
| `db/routecoveragetest.js` | two more routes are named by something in `db/`; the budget comes down to 93 |

The whole gate is **97 suites** (two new ones), green.

## What this does to the register

The four of these move about **seventy requirements** from partial or absent
towards met, across every module rather than inside one. I will send you the
refreshed register with the next delivery rather than re-reading all 627 now.

What is still absent is still absent, and it is the six modules: water billing,
plant, inventory, job costing, contract management beyond the register, and the
cemetery, leases and legal registers. Those are the next conversation, in the
order you set.
