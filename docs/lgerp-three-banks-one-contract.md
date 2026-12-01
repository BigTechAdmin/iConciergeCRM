# Three banks, one contract

Build `gateways-2026-10-21e`

You asked for PayWay, NAB Transact and BPOINT, because a council banks with one
of them and not the others, and for the payment screen to be safe to put in an
iframe on the council's own website.

All of it is here: the gateway architecture, **PayWay** (the St George and
Westpac one), **NAB Transact**, and the **embedded payment form** for a council's
own website.

I had planned to deliver it in three parts and ended up with one zip, because
each piece was finished while the previous one's release gate was still running,
and packaging a tree whose source has moved on from what was gated would hand you
a deliverable where the migration and the code disagree. One gate over
everything is the honest version of that.

One thing I said I would build is not here, and it is not an oversight.
**BPOINT's tokenised card capture is not in this delivery because I could not
obtain its specification.** BPOINT's own developer documentation is not reachable
from where this is built, and I will not write a payment adapter against a
guessed wire format. BPOINT therefore keeps working exactly as it did, as a
server-post gateway, with the compliance consequence now printed on the screen
instead of being invisible. If you can get hold of the BPOINT v3 developer guide,
or a copy from a council already using the hosted capture, that adapter is an
afternoon's work on top of what is here.

## The one thing I cannot do for you

Each bank issues test merchant credentials against its own sandbox. This build
has never held a set, and cannot reach a bank from where it is built.

So every adapter is written against the bank's own published integration
reference, and every one is proven end to end in the test suite against a local
server that speaks that bank's wire format and counts what it was sent. That
proves the adapter sends what the specification says to send, in the right
encoding, with the right authentication, and reads the answer correctly.

**It does not prove the specification is current, and a sandbox payment with the
council's own merchant credentials remains a required step before anybody goes
live.** The gateway stays in simulator mode until someone has done it, and the
settings screen says so rather than leaving it to be remembered.

One of the three is worth flagging now: NAB's published Direct Post guide uses
2005 and 2006 dates and gives a test card expiry of 08/08. The product is clearly
still in service, but confirm the current field list with NAB before going live
on it.

## What the specifications changed about the plan

I read all three references rather than working from memory, and two of them
changed the design.

**The shape I started with could not describe two of the three banks.** The
existing code's entry point was `authoriseCard(council, { amount, cardNumber,
cvn, expiry })`. That reads like a universal shape and it is not one: it is the
shape of a gateway that expects the council's own server to receive the card
number and forward it. PayWay and NAB Transact are both built so that the card
never arrives there at all, which is the whole point of them. A contract that
begins "here is the card number" forces the one integration model that costs a
council the most compliance work, and forces it on councils whose bank is
offering them a cheaper one.

So the contract is now a **request, then evidence**:

1. Somebody owes something. We write down what, how much and against what,
   before any card exists, with our own unique reference.
2. The gateway says how the card should be captured. Our server does not decide
   this, because only the bank knows what keeps the card away from us.
3. The browser produces evidence: a token, a result posted back from the bank,
   or, on the server-post gateways only, the card itself.
4. The gateway turns evidence into an authorisation. Once.

All five existing card screens still call the old entry point and still work. It
now opens a ledger row and routes through whichever adapter the council's gateway
needs, which is why nothing had to move in rates, permits, venue hire, planning
or the counter in the same change that introduced a second bank.

**Choosing a gateway is a compliance decision, and nothing said so.** The three
banks differ in where the card is typed, and that difference decides which PCI
DSS self-assessment questionnaire the council completes every year:

| | Where the card is typed | What the council signs up to |
|---|---|---|
| **PayWay** | Westpac's own frame, on Westpac's own address | The short assessment. No card number reaches the council. |
| **NAB Transact** | A page the council serves, posted straight to NAB | Narrow, but the page itself is in scope. |
| **BPOINT** | A page the council serves, sent through the council's API | The full annual assessment. The API server, its logs and its backups are all in scope. |

That is the difference between an afternoon and several weeks of somebody's work,
annually, and it was previously invisible on a screen that looked like a list of
bank names. The catalogue now carries the sentence and the settings screen prints
it beside the choice, narrowest first.

## The security fix that came out of this

**The gateway credential was the only major secret in this product stored in
clear text.**

Every other one is sealed by the secret vault with a key held outside the
database, specifically so that a stolen database backup is not a stolen set of
credentials: the single sign-on client secret, the outgoing mail password, the
Microsoft Graph client secret, the AI provider key, the Apple and Google push
credentials, and every staff and resident second-factor seed.

The payment gateway password sat at `config->>'password'`, as plaintext, in a
jsonb column, in every backup. It is also the worst one to lose. The others let
whoever has them read something or send something. This one lets them **take
money from residents' cards through the council's own merchant facility**, which
the council is liable for, and which would not look out of place in the bank's
reporting until the chargebacks arrived.

It now has its own column, is sealed like the others, and is **bound to the
gateway's own code**, so a credential moved from the BPOINT row into the PayWay
row fails to open rather than quietly presenting one bank's credential to
another. That is asserted, along with the fact that it does not appear in a
`pg_dump` of the whole database and is not returned by any endpoint, not even to
an administrator.

Two smaller things went with it. The list endpoint **no longer selects the
column at all**. It previously read the whole config blob and stripped the
password in JavaScript on the way out, which works until somebody adds a field or
logs the row. And configuring a gateway now needs **System configuration**, not
`finance.edit`. That is the one change in this delivery that takes something
away: until now, any officer who could edit a fee could have pointed every live
card authorisation at a host of their choosing, and the first sign of it would
have been a breach notification. A finance manager who needs to do this is
granted the permission on purpose.

## The part that actually protects the money

`property.gateway_request`: one row per attempt to take one payment, written
**before** the bank is asked.

Every expensive payments bug lives in the gap between "we asked the bank" and "we
wrote down what the bank said". A timeout that gets retried becomes two charges.
A browser closed between the authorisation and the receipt becomes money taken
with no record of what it paid for. A result posted back twice becomes two
receipts for one payment. None of those can be fixed afterwards from the payment
register, because the register only ever learns about payments that finished.

The row carries our own reference, our own idempotency key and a status, and the
transition into "handed to the bank" is a **conditional update only one caller
can win**. The loser does not retry and does not call the bank; it is handed what
the winner recorded. That covers the cases careful callers cannot: a resident
double-clicking Pay, a mobile browser replaying a request on reconnect, a gateway
posting its result twice.

Three consequences worth stating:

- **A request found mid-flight is not a decline.** It means the bank was asked
  and the answer never arrived, and retrying it is exactly the thing that charges
  twice. It is settled by asking the bank, which is possible only because the
  reference is unique and ours. A search by assessment number would return every
  payment that assessment ever took.
- **"The bank has not decided" is now a third outcome**, not a decline. PayWay
  reports `pending` and `suspended` alongside approved and declined, and
  flattening those into a boolean is how a resident gets charged and told it
  failed. The simulator can produce it on demand (an amount ending `.77`), because
  it is the one outcome a council cannot rehearse at a real gateway and the one
  most likely to be handled badly.
- **When the sweep finds that the bank did take the money**, it says so and says
  plainly that it has **not** been receipted and must be done by hand. Posting a
  receipt it cannot justify would be worse than saying nothing.

Unanswered payments are shown on the gateways screen, with a button to ask the
bank. In a healthy council that panel is empty, which is precisely why it has to
be there the one time it is not. The alternative is a resident ringing up about
a charge the system has no record of.

## Two bugs the tests found

Both were found by writing the test, not by reading the code, and both were
already there.

**The card checks were attached to one route into the feature.** Luhn and expiry
were checked on the counter path. The request-based path had no such check, so a
card number that failed its own checksum went straight past and was approved by
the simulator. Harmless in simulator mode; in live mode the bank declines it and
the council has spent a transaction finding out something arithmetic could have
told it. The checks are now in one place that both routes pass through. It is the
general lesson about adding a second way into a feature: the checks were not
missing from the design, they were attached to one door, which looks identical
until there are two.

**The upsert updated a subset of what it was given.** Saving a gateway that was
already present in the table silently discarded "active", "default", the merchant
number, the biller code and the surcharge. It updated only the name, the mode
and the config blob. The screen said saved, the row said inactive, and the next
payment said "the PayWay gateway is inactive" with nothing to explain why. That
is the shape of bug an upsert invites: the insert list is the complete set and the
update list is whatever somebody remembered.

**And a third, in the new NAB code, found the same way.** NAB's result codes are
two characters and its examples show them as `08`, so a single digit has to be
padded before it is compared against the approval list. Written in one breath, as
`trim().padStart(2, '0')`, an **absent** code becomes the empty string, which pads
to `00`, and `00` is NAB's code for Approved. A result arriving with no result
code at all would have been recorded as a successful payment. On a gateway whose
results are unsigned and arrive at a publicly reachable address, that is the
difference between needing a live reference and a plausible code, and needing a
live reference and an empty body. Found by the test, fixed, and the reasoning is
written beside the line.

## NAB Transact, and the thing about it a council should know

NAB works the opposite way round from PayWay. Our server asks NAB for a
fingerprint; the browser then posts the card **straight to NAB**; NAB posts the
result back to a URL of the council's and shows the resident whatever that URL
returns. The card never reaches the council's server, and a card posted to our
server for a NAB gateway is **refused** rather than forwarded, because a front end
that did that by accident would silently undo the only reason to choose this
gateway.

Two decisions in it are worth explaining.

**The fingerprint is asked for, not computed.** NAB's guide does not publish the
algorithm: no field order, no separator, no hash function. It publishes an
endpoint that returns one. There are plenty of implementations on the internet
that compute it locally, and they may well be right, but they are a guess about
how a bank authenticates a payment, and a stale guess fails every transaction at
the worst possible moment. So this asks NAB. One extra round trip on a path that
already contains a form submission, and it cannot drift.

**The result arrives unsigned, and that is the real problem with this gateway.**
The result POST carries the code, the text, the transaction id and a `sig` field,
and NAB's own guide says of `sig`, in as many words, "Currently not used". There
is nothing in the result a council can verify, and NAB requires the URL it is
posted to be publicly reachable. Direct Post also has no documented way to ask
afterwards, so unlike PayWay there is no "go and check with the bank" available;
the reconciliation sweep reports **"cannot ask"** for NAB rather than inventing an
answer, because an invented "no record" would close requests the bank actually
charged.

What is done about it, in layers, because no single one is sufficient:

- The result URL is **unguessable**: it carries our own reference, 72 bits of
  randomness generated for that one payment, not an assessment number.
- The result is accepted **once**, by the same ledger claim that stops a double
  charge, so replaying a genuine approval settles nothing twice.
- The result must **match what we sent**: the reference in the body has to equal
  the one in the path, and the request has to still be open and unexpired. A
  result naming a different payment is refused rather than applied to whichever
  request happened to be open, because applying it would settle one resident's
  payment with another's approval.
- The source can be **pinned**. A council can list the addresses NAB posts from
  and anything else is refused. Off by default, because a wrong value here breaks
  every payment and only the council can find out NAB's own ranges.
- And the money is still **reconciled against the bank**. A receipt built from an
  unsigned result is a claim, not proof.

A council that finds that unsatisfactory is right to, and the settings screen
gives the honest advice: if the choice of bank is open, PayWay's integration is
better. NAB also has a newer gateway with client-side tokenisation, and if a
council's NAB facility turns out to be on that rather than on Transact, that is
the one to build.

NAB refunds are **not** available from inside this system, and that is also a
refusal rather than a gap. NAB's guide requires a refund to resend the original
card details, which we deliberately never had and which the same guide forbids
passing through our server. Those two requirements cannot both be met, and the
resolution is not to keep a card number "just for refunds". A NAB refund is
recorded here and performed in NAB Transact, and the product says so rather than
offering a button that reports success for money that never moved.

## The payment form on the council's own website

You asked that the system be safe to reach through an iframe on the council's
site. That sentence has an obvious implementation and it would be the worst
change ever made to this product: relax the framing rules and let the council's
pages frame the application.

**That is not what this does.** Every response from this API answers
`frame-ancestors 'none'` and `X-Frame-Options: DENY`, and those two headers are
what stop a page nobody vetted from framing the **staff** application, or the
resident portal, and driving it with the signed-in person's own session. In an
ERP that would mean clicks an officer never made landing in the rates ledger.
None of that changes, and the test suite asserts it twice: once before the
feature is switched on, and again at the end after it has been configured and
used.

What becomes framable is a separate, deliberately tiny surface that can do one
thing.

**It reads nothing.** This is the decision everything else rests on. The obvious
way to build this is to let the frame look things up, "show the ratepayer their
balance and a Pay button", and that is also how it leaks: whoever held a token
could then read an account, and the token travels in a URL, through the council's
web server, and into browser history. So the council's own web server states the
amount and the description when it asks for a payment form, server to server with
its own key, and the frame renders back only what it was given. It cannot look up
an account, a balance, a name or an assessment. A surface that reads nothing
cannot show one resident another resident's information, which means this
product's central rule is satisfied by construction rather than by a check
somebody has to remember. The test proves it by putting a real resident's name,
email, mobile, customer id, assessment number and balance in the database and
then searching the served page for every one of them.

**One website per payment, not the council's whole list.** A council registers
the sites it may frame from, but each individual payment names exactly one of
them, chosen by the council's server. So the `frame-ancestors` header on that
response names one origin, and even another of the council's own registered sites
cannot show that payment. It also means the message sent back to the parent page
is addressed to one exact origin, never to a wildcard: a message to a wildcard
from inside a frame is readable by whatever framed it, and whatever framed it is
the thing an attacker controls.

**No cookies at all.** A cross-site frame can only carry a cookie as
`SameSite=None`, which browsers are busy blocking anyway, and a frame carrying a
session would be a request-forgery surface. The frame has no session and no
bearer token. It is authorised by a 32-byte token that identifies one payment,
lasts minutes, is usable once, and grants nothing else, so there is nothing for a
forged request to forge. Only the token's **hash** is stored, because a council's
database gets backed up and these are short-lived rather than instantaneous.

The `X-Frame-Options` header is **removed** on that one response and nowhere
else. It has no allowlist form, so it cannot be narrowed; it can only be dropped,
leaving `frame-ancestors` to do the work. The test asserts both halves of that:
absent there, still `DENY` everywhere else.

Three things about it are scoping decisions rather than gaps, and the frame says
so plainly rather than failing oddly:

- **Only PayWay works in the frame.** NAB's flow needs our page to post a form to
  NAB's own address and then NAB's result to land on a page of ours inside the
  council's frame, which is a third-party form target plus a second framable page.
  BPOINT would mean a card number typed into a frame on a public web page and
  posted to our API, and a council's own staff screen can make that compliance
  choice knowingly where a web page cannot make it on the council's behalf.
- **A card number is never accepted on that surface**, whatever is posted to it,
  and the test checks that a posted card reaches neither the bank nor any column
  in the database.
- **Rates allocation is not in it.** A payment can settle an AR invoice the
  council's server names, through the AR sub-ledger that already exists and is
  already tested. A rates receipt posts to the rates ledger and is picked up by
  the rates posting run, and routing an anonymous website payment into a
  ratepayer's account deserves the same care the resident app's path got rather
  than being added alongside a new public surface.

## The bug I found in my own iframe code

Worth writing down because it is the exact shape of mistake the rest of this
delivery is about.

The gateway claim stops a repeated completion **charging** twice: the second
caller loses the claim and is handed the first one's result. But the result it is
handed is an **approved** one, and the obvious next line goes on to write a
receipt. One payment, two receipts, the register disagreeing with the bank by the
amount of the payment, and the first symptom a reconciliation that will not
balance.

The charge and the receipt are two separate things and each needs its own claim.
Both now have one. The test asserts the receipt count, not only the count of
transactions at the bank, because an assertion about the bank alone would have
passed throughout.

## Two things the release gate caught that I had not

Worth reporting because the gate earned its hour twice.

**A trigger I added to the shared simulator broke a venue hire payment three
suites away.** The simulator has magic values so a council can rehearse a
decline on demand, and I added one for "the bank has not decided" as "any amount
whose cents are 77", copying the shape of the decline trigger next to it. An
existing end-to-end journey then failed: a resident who had been able to pay
their hall hire for months could not, and the message said the bank had not
decided, because that booking's fee happened to end in 77.

Nothing was wrong with the pending path. What was wrong is that a magic value in
a simulator **every other test and every demonstration shares** silently
reclassifies some of their amounts. It is the same lesson as the module loaders
whose vocabularies nearly matched their registers' constraints: a near miss is
worse than an obvious mismatch, because it passes everything until it does not.
The trigger is now a card number, which cannot collide with a fee, plus one exact
and implausible amount for the surfaces that take no card, and the test asserts
that an ordinary fee ending in 77 is paid rather than held.

**And a decline test that was passing for the wrong reason.** Checking that a
card ending `0008` declines, I used a test card number that does not pass its own
checksum. It was refused as "invalid card number" and never reached the decline
trigger at all, so the assertion passed while nothing had ever exercised the path
it claimed to cover, which is worse than failing. Every simulator assertion now
checks the bank's own response code rather than merely that the payment was not
approved, and the test cards are valid.

And a third, from the accessibility ratchet: the new settings panel's "could not
load" message had no `role="alert"` on it, so somebody using a screen reader
would have sat looking at a panel that never finished loading and never been told
why. One attribute, and the suite would not let it through without it.

## The ratchet that caught me

Adding a table with a `customer_id` on it **blocked every resident erasure in the
council** until somebody had written down what happens to that row when a
resident exercises their right to be erased. Fifty-eight checks failed on the
first gate run, all from that one cause.

That is the mechanism working exactly as designed, and it is worth saying so,
because it is the part of this product that most easily rots. The decision it
forced is also not the obvious one: a payment request row is the **only** record
in the whole system of a payment handed to a bank that was never answered for. If
a resident's card was charged for money the council never receipted, that row is
how anybody finds out and how they get refunded. So it survives, de-identified:
the card brand and the last four digits go, the money and the bank's references
stay. Destroying it on request would have taken the resident's own remedy away
along with the council's record.

## What was checked

A new suite, `db/gatewaytest.js`, **128 checks, green**. It stands up a server
that speaks PayWay under one path, NAB Transact under another and BPOINT under a
third, and **counts what it was sent**, which is the point of it being a real
server rather than a stub.

- **The wire format.** PayWay's documented field names, form-encoded, with the
  API key as the Basic username and a blank password (the trailing colon is not a
  typo and every request fails without it), a UUID idempotency key, and the
  order number inside its documented twenty-character limit. BPOINT's JSON body,
  amounts in cents, and its pipe-separated credential. NAB's `EPS_` fields, its
  fourteen-character timestamp, and its amounts in **dollars** where BPOINT's are
  in cents, which is exactly the kind of difference an adapter per gateway exists
  to keep apart.
- **The NAB result page itself.** It cannot be framed, cannot load anything, is
  not cached or indexed, and an unknown reference, a malformed one and an unknown
  council all give the **same** answer, because a different message for each is
  how somebody works out which references are real. None of them names a
  resident, an amount or a council.
- **The NAB source pin**, in both directions: a result from an address not on the
  list is refused and the ledger is untouched, and one from an address on it is
  accepted. And a refused result does not tell the resident their payment failed,
  because it did not.
- **NAB's error shape.** Its fingerprint endpoint signals failure with an HTTP
  200 and a body beginning `error =`. A client checking only the status would put
  that string into the form's fingerprint field and the resident would be shown an
  opaque failure by the bank.
- **The card reaches the bank and nothing else.** Not just "we did not mean to
  store it" but "it is not there": searched across **every** text and jsonb column
  in the database, and in a `pg_dump`, because the way a card number gets
  persisted is always a column nobody was thinking about. Within the flow, the
  card reaches the tokenisation call and the charging call never sees it.
- **Completing the same request twice charges once**, asserted by counting
  transactions on the bank's side. An assertion that the second call "returned the
  first answer" would also pass if the bank had been charged twice and the second
  answer thrown away.
- **Every outcome.** Approved, PayWay's `approved*` (which is an approval,
  because the money moved), declined, pending, held by fraud screening, a field
  error that becomes a sentence a person can read rather than the word
  "undefined", and a 5xx reported as "no payment was taken" rather than as a
  decline.
- **Both reconciliation answers.** The bank has no record of it, so nothing was
  charged and the request is closed; and the bank did take it, so say so loudly.
- **Simulator mode reaches no bank at all**, and does not hand the browser the
  bank's real card frame, which would mean a resident typing a real card into
  something that was never going to use it.
- **Nothing lost.** A ratepayer can still pay their rates by card, the receipt is
  written exactly as it was, and a resident token still cannot read the council's
  gateway settings or open a staff payment request.

And a second new suite, `db/embedtest.js`, **87 checks, green**, for the
embedded form. It is not really a payments suite: it asks whether anything else
in the product became framable while that was being built (asserted both before
the feature is switched on and again at the end, after it has been configured and
used), whether a page the council did not register can frame a payment, whether
the frame knows anything it was not handed, and whether the token can do anything
else.

- **The suffix trick**, which is how an allowlist actually gets defeated:
  `https://www.example-shire.nsw.gov.au.attacker.example` ends with the council's
  own domain, and an `endsWith` check would have let it through.
- **Everything a careless administrator would type**: a wildcard, a wildcard
  subdomain, a plain http site, a page instead of a site, and something that is
  not an address at all. Each is refused with a message saying what to put
  instead, and switching the feature on with no sites at all is refused because
  it would do nothing.
- **The token as a credential**, on the staff payments register, the gateway
  settings, the resident portal and the staff user list. And a staff payment's
  reference tried as an embed token.
- **One receipt, not two**, for a repeated completion, which is a different
  claim from not charging twice.
- **Switching it off** stops new payments being created and does not break a
  form somebody already has open, which is the right way round: a resident
  mid-payment should not be told their link is invalid because an administrator
  changed a setting.
- **An administrator cannot break out of the frame's script block.** Two values
  on that page come from a person rather than from the product, and
  `JSON.stringify` is correct JSON and not safe inside a script block: it leaves
  `<` alone, so a gateway key containing a closing script tag would end the block
  and whatever followed would be markup. Both the encoding and the page's script
  nonce are asserted, because a page that depends on exactly one of them breaks
  badly the day somebody edits the other.

The release gate is green across all 106 suites with no failures.

## How a council's web developer uses the form

Two calls, and the key never leaves their server.

Their server asks for a payment form, with the council's key in a header:

```
POST /api/payments/embed/requests
X-Council-Code: DEMO
X-LGERP-Embed-Key: <the key from the settings screen>

{ "parentOrigin": "https://www.yourcouncil.nsw.gov.au",
  "amount": 42.50,
  "description": "Dog registration 2026/27",
  "reference": "DOG-8812" }
```

and gets back a path to frame, good for the configured few minutes:

```
{ "reference": "LG...", "chargeAmount": 42.50, "expiresAt": "...",
  "embedPath": "/api/payments/embed/DEMO/<token>" }
```

Their page frames that path and listens for one message, which arrives from the
payment's own origin and reports `ready`, `resize`, `paid`, `declined`,
`pending`, `expired` or `unavailable`, with the receipt number on a `paid`.
Nothing else in this system becomes framable, and the frame can tell them nothing
their own server did not already know.

## What is still to come

**BPOINT's hosted capture**, if you can get me the specification. See the top of
this note for why it is not here.

**NAB Transact inside the frame**, which needs a pass of its own for the reason
given above.

**Rates allocation from a website payment.** An invoice can be settled from the
frame today. A rates receipt posts to the rates ledger and is picked up by the
rates posting run, and routing an anonymous website payment into a ratepayer's
account should get the same care the resident app's path did.
