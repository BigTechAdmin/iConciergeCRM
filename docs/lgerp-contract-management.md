# Contract management

Build `contracts-2026-10-19a`

This is the fifth delivery of the six absent modules, and the one that was
hardest to scope, because the contracts REGISTER was already here. A council
must publish its contracts at or above the GIPA threshold under s.27E of the
Government Information (Public Access) Act, and Procurement already answered
that: a number, a title, a contractor, a value and two dates.

In the register I sent you, contract management was 0 met, 3 partial, **25
absent**. The three partials were the register, the documents against it and the
reminder before its end date. Everything beyond the register, which is the whole
of a contract's working life, was absent.

## The decision that shaped the module

**There is one contract record and two screens over it.**

This module adds no second contract table. `procurement_contract` gains columns,
and everything that hangs off a contract gets a table of its own. Publishing a
register once a year and managing a contract every week are different jobs over
the same agreement, and a second table would mean a council could have a contract
in the register its owner cannot see, and a contract being managed that the
register does not publish. Both have happened in real councils running two
spreadsheets for exactly this reason.

## The idea the module is built on

**A contract's value is a calculation, never a field somebody edits.**

`value` is the ORIGINAL awarded value and is locked the moment the contract is
awarded. The current value is that plus the sum of approved variations, and it is
maintained by a database trigger from the variation table, not by any screen.

The alternative is the universal one and it is why councils keep a spreadsheet
beside the system: somebody raises the contract value when a variation is
approved, and from that moment the awarded figure is gone. The question an
auditor actually asks is "what did this contract start at, what is it now, and
who approved the difference", and a single editable field cannot answer any of
the three parts.

So trying to edit the value after award is refused, and the refusal says to raise
a variation instead. The trigger recomputes from the whole variation table rather
than adjusting by the delta, so correcting a variation cannot leave the total
carrying the old figure.

## How a variation is approved

**Through the ordinary approvals inbox**, the same one a leave request, a
timesheet and a purchase go through, routed up the reporting line to the first
position whose delegation covers the amount. A second approval mechanism for
variations would be a second place for an approval to go missing, and this
product has already had that defect once: a timesheet a manager declined was paid
in full because nothing wrote the decision back.

Two things about it are deliberate:

**It is routed on the contract's NEW TOTAL, not on the variation's own value.**
The delegation question is "may this person commit the council to a contract of
this size", and a $46,000 variation on a $3,000,000 contract is not a $46,000
decision. The approval the Director opens carries the old value, the change and
the new value in its own text.

**The decision reaches the variation in `ApprovalsService.decide`**, which is the
moment the decision exists, through the `approval_id` the variation carries. Not
by polling the inbox from the contracts module, which is a second place for the
same thing to be missed. Approving it is all that has to happen: the contract's
value follows from the trigger, so there is no caller that can do half the job.

A declined variation leaves the value alone. A withdrawn one withdraws the
approval from the Director's inbox as well, rather than leaving it sitting there
for somebody to decide on something nobody wants any more.

## The things that refuse

**A contractor's compliance is a refusal or a named warning, and a certificate
nobody ever supplied counts.** That last part is the half a report cannot do: a
contractor who has never produced a public liability certificate has nothing
expired, so a list of the documents held shows them as perfectly in order. The
module keeps the council's own list of what every contractor must hold, which is
what makes "missing" computable. Whether an expired mandatory document REFUSES a
purchase order or only warns is a council setting, because councils genuinely
differ and a product that refused would be worked around by raising the order
against no contract at all, which is worse than the thing it was preventing.

**There is no state column on a compliance document.** Whether a certificate is
current is a comparison between its expiry date and today. A stored state is a
state that is wrong every morning until something updates it.

**A renewal supersedes the certificate it replaces rather than overwriting it**,
because "were they covered in March" is a question asked after an incident.

**Closure names every reason at once.** A retention still held, a milestone still
pending, a variation still waiting on a decision, a grant-funded milestone met
and never claimed, a performance score never recorded, a required closure item
not ticked: all of them in one message. A closure that fails six times with one
reason each is six trips to find out what the product already knew. It can be
forced, and forcing it requires a reason on the record, because the record is what
somebody reads when they find the guarantee still in the safe.

**A non-compliance notice needs its detail written down**, because that entry is
the one read out at a dispute. It is its own column rather than a category, so
"has this contractor ever been put on notice" is answerable at the next tender
instead of being something somebody has to read free text for.

**A milestone has three outcomes, not a tick.** Met, missed or waived, and waiving
needs a reason. Recording a missed milestone as met-but-late loses a fact about
the contractor that the performance score and the next tender evaluation both
read.

## Retentions, guarantees and security deposits

The obligation most often missed, because nothing goes wrong when it is missed
except to the contractor whose money or bank facility the council is still
holding. The register is what is held and when it falls due, with the journal
referenced where the retention was withheld through accounts payable.

Two details matter. **A part release is the ordinary case**: half the retention at
practical completion and half at the end of the defects liability period, so a
release smaller than the amount held becomes its own closed row and the remainder
stays held with the next date on it. What the council is holding then stays a
simple sum over unreleased rows rather than a part-released state to interpret.

And the screen **names any guarantee that expires on its own terms before the
council is due to release it**. That is the one case where doing nothing costs the
council rather than the contractor: the security is gone and the obligation it
secured is not.

## The financial position

Five figures the requirement asks to be comparable, each from the system of
record for it: the original value and the approved variations from this module,
the orders raised from `purchase_order`, the expenditure and what is paid from
`ap_invoice` and its allocations, and the total cost on the job from the general
ledger. Nothing here is a total this module keeps, which is why it cannot drift
from the finance module's own answer.

Beside them, two figures a contract manager is actually watching: how far the
orders raised have gone past the contract value, and what the contract would be
worth if everything waiting on a Director were approved. The second is shown
beside the current value rather than instead of it, because a committed-plus-
pending figure presented as the contract value is a number the council is not yet
committed to.

**An order that would take the contract over its value is named with the figures
in the sentence**, with a tolerance a council sets as a percentage rather than a
dollar amount, because a tolerance on a forty thousand dollar contract and on a
four million dollar one are not the same question.

## The three dates a council is held to

The register already watched a contract's end date. Three more watches were added
to the reminders module, which is where every other date in this product is
watched from:

* **A milestone or notice date.** The dangerous one. A services contract
  requiring sixty days written notice either way EXTENDS ITSELF by another term
  when nobody writes, and the council then cannot go to market.
* **A retention or guarantee release.**
* **A compliance document expiry.**

All three arrive switched off, like every other watch in the product.

## Contractor performance, and the one permission that gates a read

Scored per contract per period against quality, timeliness, safety, cost control
and communication, with the number of non-compliance notices the contractor has
ever been sent beside the average.

The COMMENT is the part the non-functional requirement is about, and it is
handled by not sending it: the service strips it from every response that does
not hold `contracts.performance`, rather than relying on a screen not to draw it.
A field a screen declines to show is still in the response body and still in the
browser's network log, and the next person to build a screen off that endpoint
will draw it. The response says a comment exists and why it is not shown, so a
withheld comment does not look like no comment.

That is the only permission in this product that gates a READ as well as a write.

## Who may do what

Three acts beyond view and edit:

* **contracts.vary**, submitting or withdrawing a variation and releasing a
  retention or guarantee. Both change what the council is committed to or what it
  is holding.
* **contracts.performance**, reading and writing a performance score and its
  comment.
* **contracts.config**, the types, the checklists, the compliance list and the
  settings, which decide what every contract in the council is held to.

A contract officer holds view, edit and vary, and can do the whole day's work
without the other two.

## What ships filled in, and why that is the exception

Everywhere else in this product a council's own procedure arrives empty, on the
principle that a decision which arrives in a seed is a decision nobody made. The
nine contract types and their planning and closure checklists are the exception,
and the reason is that each item is a statutory or insurance prerequisite rather
than a preference: a council cannot lawfully execute a construction contract
without confirming the contractor's workers compensation cover, and a council
that adopted an empty checklist would not learn that from the product.

Every item is editable and deletable, every one says why it is there, and not one
of them carries a date, a dollar figure, a retention percentage or any contract
wording, because those are the parts that really are a council's own. Removing an
item from a type leaves what is already ticked on a contract exactly as it is: a
tick is the evidence that the item was done while it was required, and withdrawing
the procedure should not withdraw the evidence.

## What is deliberately not in this delivery

**The two-way integration with Magiq and SkyTrust that the non-functional
requirements ask for is not built, and could not be.** Both are external systems
this product has no access to and no specification for, and the first constraint
on this work is that nothing goes public: there is no endpoint here to integrate
with and no credential to integrate using. What is here instead is everything the
integration would need to be built on top of later: the contract file is a
records register with a classification, documents attach to it through the same
attachment machinery every other register uses, and the EDRMS export already
produces a human-readable tree with an index. If you get a Magiq specification and
a test endpoint, the connector is a week, not a module.

**A contractor-facing portal is not built.** Nothing in the twenty-eight
requirements asks for one, and a contractor logging in to upload their own
certificate of currency would be a genuinely good thing that nobody has asked
for, while a module you did ask for is still absent.

## What runs this

**Contract Management** in the staff menu, ten screens: the dashboard, the
register, variations, milestones and reviews, retentions and guarantees,
contractor compliance, contractor performance, lessons learned, the types and
their checklists, and the settings.

Switching the module off in Administration → Modules takes every route away and
says which module did it. The statutory register stays where it is, in
Procurement, and stays publishable: switching off the management of a contract
cannot switch off a disclosure the Act requires.

Nothing is public, and nothing in this module reaches a resident. A contract is an
agreement with a business, and the one case worth naming is in the privacy
classification: a sole trader contracting with the council is a person, and their
name is on the register the Act requires the council to publish, which is a
disclosure Parliament decided rather than one this product can undo.

## What is next

The last of the six: the cemetery, the leases and licences, and the legal
document registers. All three are in one module in your requirements, they share a
unified search and a dashboard each, and the cemetery one is the only register in
this product that is about a resident's family rather than about a council's own
business.
