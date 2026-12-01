# Switched on, with nothing behind it

Build `switched-on-with-nothing-behind-it-2026-10-14c`

You asked whether I was confident that a council could fill in the templates in
"Set up your council" and have everything set up. I was not, so I measured it
rather than guessing: a council database built the way a real one starts
(migrations plus the reference seed, no demonstration data), every register in
it counted, and the result compared against the thirty-six wizard steps and the
go-live checklist.

The answer was no, in three different ways, and all three are closed here. The
wizard now has **forty-eight steps**.

## What the audit found

**The templates covered what a council BRINGS and not what it BUILDS.** That
split is correct and nobody owned the gap between it. The ledger, the roll, the
customers, the assets and the request history all had a template; the halls the
council hires out, its committees, its elected members and its contributions
plans did not, because those are registers a council designs in a screen made
for them. For a council with four halls that screen is the right answer. For one
with eighty halls, seven days of opening hours each and a dozen fee lines
against the year, it is nine hundred cells keyed by hand in the week before
go-live by somebody who already has the spreadsheet open.

**Three things a council HAS, in bulk, had no template at all.** The other
people on a customer's record. The direct debit mandates already running against
their rates accounts. And what the sundry-debtor and creditor balances are made
of: the templates took one opening balance per party, which is a clean cutover
and is not an aged one, so on day one nobody could see which invoice was ninety
days old.

**And nothing told a council about any of it.** The go-live checklist asks
thirty-odd good questions about identity, the financial calendar, security,
number sequences, the property register, the org chart, opening balances and
recordkeeping. It never asked whether a module that is switched on has anything
behind it. On a clean install every resident module is on, so a council could
work through the checklist until every line was green and go live with a
resident app whose "Book a Venue" tile lists nothing and whose bin calendar is
blank for everybody.

## 1. The checklist now asks the question

A new group, **"Modules that are switched on"**, naming every module that is on
and has no register behind it. Venues, kerbside collection rounds, elected
members, committees, consultations, contributions plans and asset management
plans, with two more that count the problem rather than the thing: venues with
no opening hours, and properties on no collection round.

Three things about it are deliberate.

**Every item offers two fixes, and both are navigable.** There are always two
ways to answer an empty module, fill it in or switch it off because this council
does not do that at all, and which one is right is the council's business. A checklist whose only button fills in a register the council does not
want is a checklist that gets the wrong answer, so Administration → Modules is
named as often as the register is.

**A module a RESIDENT can see is a failure, not a warning.** An empty staff
register is an officer opening a screen and finding nothing, which is a day's
work outstanding. An empty resident module is the council publishing a service
to the public that it cannot deliver, and the checklist's own vocabulary says a
failure is something a council should not go live with.

**A register that fills with use is not checked at all.** Service requests,
bookings, permits, applications and knowledge-base articles are empty on day one
at every council that ever went live. An item saying so would be the kind of
noise that teaches people to scroll past the page.

Nothing is checked when its module is off, and the effective state is asked for
rather than the raw switches, so a module that is off because its dependency is
off produces no line.

## 2. Three templates for what a council has and could not load

| Step | What it carries |
|---|---|
| Additional Customer Contacts | The partner, the managing agent, the person to ring about the property |
| Direct Debit Mandates | Every mandate already running against a rates account |
| Open Sundry Debtor Invoices | What the debtor balance is made of, so the ageing is right on day one |
| Open Creditor Invoices | The same, on the other side |

Three refusals in there are worth knowing about.

**A mandate creates the payment arrangement behind it, or it is refused.** A
bank account filed against an account with no schedule attached appears in no
queue, debits nothing, and tells the ratepayer the council will be in touch.
That exact defect has happened in this product once already, on the resident
app's own direct debit form, which is why the loader does both or neither.

**The account number column takes the last four digits and refuses anything
longer.** It is the one field in the whole wizard that refuses a value for being
too complete. LGERP does not store a full bank account number for anybody, the
resident app says so on the screen where a resident types one, and a migration
is the single moment when somebody would hand it four thousand of them in a
spreadsheet.

**An invoice on top of an opening balance is refused by name.** The two are
alternatives, not additions: loading both counts the same money twice, in the
sub-ledger and in the general ledger. The refusal names the choice rather than
saying the row is invalid. The open invoices tie to the control account on the
same terms every other opening balance does, and where an opening trial balance
has been posted, that remains the authority and nothing is posted twice.

## 3. Eight templates for the registers a council builds

Venues, their opening hours and their fee schedule; contributions plans, their
rates and their works schedules; committees and elected members. The staff
screens remain the primary way to do all of this, and both paths write the same
rows through the same refusals.

Two of those refusals are about things that are wrong in a way no screen would
show you.

**A venue that closes before it opens can never be booked**, and nothing
downstream says so: the availability search simply offers no date, and the venue
reads as a council that will not take the booking. The same goes for a day with
an opening time and no closing time, which looks open on the screen.

**A council has one mayor.** Two rows flagged as mayor is an extract that has
brought a previous term across with it, and the flag is not decoration: the
Mayor is an ex officio member of every committee, which is what decides who may
read a confidential business paper. The second one is refused, and the refusal
names who already holds the office.

The step rail has a new heading for them, "What the council hires out, and what
a development contributes", between the organisation and the paper, because that
is the order a council does the work in.

## Four things fixed along the way

- **A payment schedule could not say it came from a data load.** `source` on a
  payment arrangement allowed 'staff' and 'resident', and a migrated mandate was
  neither. Recording it as 'staff' would have said an officer in this council
  keyed it, which nobody did, on the record that moves a ratepayer's money.
  Migration 0297 adds the third value rather than dropping the constraint.
- **A blank cell is "use the default", and five columns on a venue would have
  refused the whole file instead.** The first run of the venue loader failed
  exactly that way; the rates, the bond, the minimum hours and the revenue
  account now fall through to their defaults.
- **A blank due date on an open invoice did the same thing.** The template says
  a blank uses the terms on the account, and now it does.
- **The checklist's group order was an accident.** The records group has always
  been last on purpose, because sentencing is only meaningful once the rest of
  the council is in, and that was true only for as long as it was the one
  contributed group. A second contributor registering a moment earlier would
  have moved it, on nothing more than which module Nest happened to initialise
  first. Contributed groups now carry an order.

## What is proved

`db/cutovertest.js` is at **244 checks, 0 failures**, up from 189. Every one of
the twelve new steps loads, re-loads as a correction rather than a second copy,
and refuses the rows that would be wrong afterwards.

## And what a council still keys by hand

Being straight about the line this stops at. After forty-eight templates, a
council still builds these in the screens made for them, and the go-live
checklist now tells them when one is empty and switched on: kerbside collection
rounds and which properties are on them (the Kerbside screen assigns a whole
street or suburb at once, which is a better shape than a spreadsheet);
consultation projects; asset management plans and levels of service; performance
review cycles; and the council's own message wording. None of those is bulk data
a council arrives with. If any of them turns out to be, it is a template away,
and the pattern for writing one is now in three files rather than one.
