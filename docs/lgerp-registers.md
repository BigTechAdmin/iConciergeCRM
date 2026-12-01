# The three registers: cemetery, leases and licences, legal documents

Build `registers-2026-10-19a`

This is the last of the six absent modules, and the only one in this product
that is about a resident's family rather than about a council's own business.

In the register I sent you, these three were 0 met, 2 partial, **31 absent**.
The two partials were documents and a reminder. Everything else, which is the
whole of all three registers, was absent.

They are one module because of what they share rather than what they are about:
one search across all three, a dashboard each, documents against any record, and
access control strict enough that the legal register is readable only by the
people a council chooses.

## The decision that shaped each one

### The cemetery: a plot's status is a calculation

`status`, `interment_count` and `right_count` on a plot are maintained by a
database trigger from the rights granted and the interments recorded. No screen
in this product writes any of them, and sending "available" for an occupied
grave changes nothing.

The alternative is a status somebody sets by hand, and it goes wrong the first
time two officers work on the same grave. "Available" on an occupied plot is the
one error in this register that cannot be apologised for: the council sells a
plot it has already filled, and the family finds out at the graveside.

So the computation is the only writer, and it recomputes from the whole set
rather than adjusting by a delta, which means correcting an entry cannot leave a
plot saying "occupied" with nothing in it. The one thing an officer CAN assert
about a plot is that the ground will not take a grave, and the computation reads
that and no right or interment can overrule it.

### The leases: rent is a schedule, not a field

Each charge carries the amount, the frequency and **the period it has been
invoiced to**. So "what is due to be invoiced" is a question with one answer,
and running the generator twice cannot bill a tenant twice.

That last part is a unique index in the database rather than a check in code.
The periods are claimed first, in their own transaction, so a second run racing
the first is refused by Postgres before any invoice exists. Then the accounts
receivable invoice is raised, which is the finance module's own transaction.
Then the claim is linked to it. If raising the invoice fails, **the claim is
released**: the rows go and the invoiced-to date is put back, so the period is
left due rather than marked as billed. The other order leaves an invoice a
tenant can see and a register that cannot explain it.

A rent review creates a NEW charge row and closes the old one the day before,
so what the tenant was charged last year survives the review. Changing the
amount of a charge already invoiced is refused, and the refusal says to record a
review instead.

### The legal documents: superseded, never overwritten

A deed of variation does not replace the deed, it follows it. The register is a
chain: each document names the one it supersedes, the version number is
maintained from the chain, and the chain reads from either end. So "what was the
agreement in March" has an answer, and a superseded version cannot be edited,
because somebody relied on it as it was.

## The interment register is never destroyed

Section 61 of the Cemeteries and Crematoria Act 2013 requires an interment
authority to keep a register of interments, and in NSW a burial register is
retained as a State archive. Nothing in this product deletes one.

That reaches further than it looks:

**A resident's right to erasure does not reach it**, and the erasure plan says
so in those words rather than quietly failing to erase. What DOES go is the
living applicant's own name, their own contact detail and the link to their
customer record. The entry about the deceased is not their personal information:
the Privacy and Personal Information Protection Act protects living individuals.

**An exhumation is recorded, not a deletion.** The register has to be able to
say that the body was here and is not, and an exhumation needs the authority for
it written down, because in NSW that is an approval under the Public Health
Regulation and the register is what proves the council had one.

**An interment cannot be moved by editing it.** If a body was moved, that is an
exhumation against this entry and a new interment in the plot it went to, which
is what actually happened. The refusal says exactly that.

**The records classification placeholder says it too.** The decision a records
manager makes for this register is not how long to keep it; it is which class
carries the "required as State archives" action, so that nothing in this product
ever offers to destroy it.

## The cause of death

It is the most sensitive column in this product, and it gets the strictest
handling anything here has.

It is **not in any list response**, for anybody. It is **not in the download**,
because a spreadsheet leaves the council's control the moment it is saved and
the register the Act requires does not need a cause of death to be a register.
It is **not on the printed plot record**, which is what gets handed across a
counter to a family.

In the one place it is served, the detail of a single interment, the service
**strips it from the response** unless the caller holds `registers.sensitive`.
Not hidden by a screen: a field a screen declines to draw is still in the
response body and still in the browser's network log, and the next screen built
off that endpoint will draw it. The response says a cause IS recorded and why it
is not shown, so a withheld cause does not read as no cause.

And **it has a save of its own**, which is the only field in this module that
does. Writing a cause of death is the same authority as reading one: a field the
ordinary interment save could set is a field the ordinary save does set, and the
officer who typed it would then not be allowed to read it back, which is a
product telling somebody their own entry is none of their business. So the
ordinary save ignores it entirely, and the route that sets it requires the
permission. Clearing it is the same act, because a cause recorded in error has
to be removable.

## A right of burial is an interest in land

Not a booking. It can be transferred, it can be inherited, and it is the
authority on which the council permits the next interment in the plot.

**A transfer is a new record.** The old right is marked transferred and names
the one it went to, so a right that changed hands in 1998 and again in 2014 is
three facts rather than one current value. The council needs all three.

**The term and the expiry go with the right, not with the holder.** A renewable
twenty-five year right transferred in its tenth year has ten years left, not a
fresh term. Resetting it on transfer would quietly extend the council's
obligation by a whole term, and that is the kind of thing nobody notices for
fifteen years.

**A plot cannot be granted twice.** Rights held plus interments made cannot
exceed what the ground takes, and the refusal has the figures in the sentence.

**The holder's name survives a resident erasure.** It is the one place in this
product where a name is kept on a record about a living resident, and the reason
is that a council which could not say who holds a right could neither honour it
nor refuse somebody else. What goes is the phone number and the postal address
the council kept in order to write to them.

## The two things that cost a council money quietly

**A lease that renewed itself.** A lease requiring sixty or a hundred and eighty
days written notice either way extends itself for another term when nobody
writes, and the council then cannot go to market or recover the premises. So the
notice date is DERIVED from the end date and the notice period rather than typed,
it moves when an option moves the end date, and it is what the reminder watches.
The demo data ships a telecommunications lease in holdover for exactly this
reason, so you can see what it looks like.

**A deed whose original the council cannot find.** A land title or an executed
deed under seal has an original that matters, and a council that has scanned it
and cannot say which safe it is in has lost it in every practical sense: nobody
discovers the gap until there is a dealing to lodge. So the record carries
whether the council holds the paper and where, and the dashboard names every
instrument where it says yes to the first and nothing to the second.

## What refuses, and what it says

**Community land.** Leasing or licensing community land requires public notice
under section 47 or 47A of the Local Government Act, and a term over five years
can require the Minister's consent. The product cannot give the consent. What it
does is refuse to make the lease current with the steps missing, name every
missing step at once, and cite the section. It can be forced, and forcing it
writes onto the lease that the steps were outstanding and the reason given,
because the record is what the next person reading the file has.

**A cemetery fee with nowhere to post.** No revenue account chosen means the
invoice route refuses and names the screen, rather than posting somewhere
plausible. Both accounts arrive empty, on the rule this product follows
everywhere: an account that arrives in a seed is a decision nobody made.

**An action date with nothing beside it.** A legal document's action date needs
a note saying what has to be done, because a date on its own produces a reminder
nobody can act on, and that is the reminder a council turns off.

**A lease with no debtor is NAMED, not skipped.** The invoice generator reports
it with the reason, because a charge nobody invoices is a charge a council finds
out about at the end of the year. The demo data ships a peppercorn community
tenancy with no debtor for that reason.

**Closing a lease stops its charges**, and says what is still owed rather than
implying the debt went with the lease. An active charge on a closed lease is how
a council invoices a tenant who left.

## An obligation that recurs does not end

Satisfying a recurring obligation sets the next due date rather than closing it.
An annual certificate of currency produced this year is due again next year, and
an obligation that went quiet after the first certificate is how a council finds
out in year three that its tenant has been trading on council land uninsured.
The demo data ships a commercial kiosk whose public liability certificate expired
last month, because that is the case the register exists for and it cannot be
demonstrated with everything in order.

## The four dates a council is held to

Added to the reminders module, which is where every other date in this product is
watched from, and all four arrive switched off:

* **A right of burial expiring.** A renewable interment right that lapses
  unnoticed is a plot the council may resell while a family still believes they
  hold it.
* **A lease's notice date.** The dangerous one. See above.
* **A lease obligation**, which is where the insurance certificate sits.
* **A legal document's action or expiry date**, whichever comes first.

## Who may do what

Four acts beyond view and edit, and **two of them gate a READ**, which is
unusual in this product and deliberate in both cases:

* **registers.legal** is the whole of the legal document register, reading
  included. The unified search leaves legal documents OUT rather than marking
  them hidden, because a result saying "one legal document matched, you may not
  see it" tells the user most of what they wanted to know.
* **registers.sensitive** is the cause of death, read and write.
* **registers.invoice** raises a cemetery fee or a quarter's rent.
* **registers.config** is the cemeteries, their sections and the plot ranges,
  which are the shape of the register rather than what is in it.

A register officer holds view, edit and invoice, and can do the whole day's work
without the other two: find a grave, grant a right, record an interment, open a
lease, tick an obligation, raise the rent.

## What ships filled in, and what does not

**No cemetery, no section and no plot.** A cemetery is real ground with a
council's own numbering on it and none of it can be guessed. What ships instead
is the way to set one up quickly: a plot range creates a whole row of numbered
plots in one act, and re-running an overlapping range skips what is already
there and says so, because extending a row by ten is the ordinary use of it.

**A records classification placeholder for each of the four registers**, with
the authority and the reading on it. The interment one says it is never
destroyed. The right of burial one warns that a perpetual right has no end date,
so a retention triggered on expiry would never fire. The lease one explains that
a community land lease is a longer proposition than an ordinary contract and that
the register carries the flag to sentence them separately. The legal one says the
register wants to be TYPED rather than mapped once, because a title and a piece
of legal advice are not kept for the same length of time.

**Not one disposal class.** That is the rule for every register in this product:
a sentence that arrives in a seed is a sentence nobody made.

## What is deliberately not in this delivery

**No GIS drawing of its own.** Plots carry a latitude and a longitude, and the
GIS module reads them and draws them. Coordinates are stored as numbers rather
than as a PostGIS geometry, for the same reason the rest of this product stores
them that way: PostGIS is not a dependency a council installing this on a
Windows box should need, and a plot is a point. A plot with no position is still
found by section, row and number, and the go-live checklist counts them without
calling a paper plan a fault.

**No CPI feed.** A CPI review reads the two index numbers an officer enters off
the Australian Bureau of Statistics release, because the series a lease names is
the lease's own term and a product that guessed the series would be wrong
quietly. What the module does instead is keep both numbers and the series name
with the review, so the tenant can be shown the working.

**No resident-facing cemetery search.** A council that wants one has the data
for it, and nothing in the requirements asks for one. More to the point, a
public burial search is a decision about what a council publishes about the
recently bereaved, and that is a council's decision rather than this product's.

## What runs this

**Registers** in the staff menu, eleven screens: the cemetery dashboard, plots
and graves, interments, rights of burial, memorials, leases and licences, rent
to invoice, legal documents, the search across all three, cemeteries and
sections, and the settings.

Switching the module off in Administration, Modules takes every route away and
says which module did it. It follows the property register and the customer
register off as well, because a lease is over council land and a right holder is
in the customer register.

Nothing is public, and nothing in these registers reaches a resident.
