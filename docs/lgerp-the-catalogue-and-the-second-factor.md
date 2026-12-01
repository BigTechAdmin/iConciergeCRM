# The catalogue, and the second factor

Build `the-catalogue-and-the-second-factor-2026-10-14a`

You asked two questions. They turned out to be the same question twice: in both
cases the product had a column, a screen or a comment that implied the thing
existed, and the thing did not exist.

1. The setup wizard could load a council's service request HISTORY and could not
   load the request types, categories, statuses, departments or questions that
   history refers to. Its own guidance said so out loud: "Set up your request
   types, statuses and departments in Service Requests first."
2. A resident could not complete multi-factor authentication when signing in,
   because there was nothing to complete. Every line of MFA in this product was
   bound to a staff user.

Both are closed here.

## Part one: the catalogue the wizard could not load

Six new steps, loaded in the order they depend on each other, each one safe to
run twice:

| Step | What it loads | Needs first |
|---|---|---|
| Service Request Departments | the units requests are routed to | |
| Service Request Categories | the grouping a resident sees | |
| Service Request Statuses | the lifecycle, including which ones are final | |
| Service Request Action Groups | the standard actions a type raises | departments |
| Service Request Types | the catalogue itself, with targets and visibility | categories, departments, action groups |
| Service Request Questions | the fields each type asks for | types |

They sit between the documents and the service request history, which has been
moved to run after them and now declares its dependency on the types and the
statuses rather than describing it in a sentence.

### Three things it refuses to load, and why

A loader that accepts anything produces a council that cannot work out why
nothing closes.

- **A status set with nothing marked final.** Refused as a gate before a single
  row is written. Without a final status, no request in the council can ever be
  closed, every report of overdue work counts everything ever lodged, and the
  fault shows up weeks later as "the numbers are wrong".
- **A question of type "select" with no choices.** It would load, and then put
  an empty dropdown in front of a resident with no way past it.
- **A required question that is not shown to the public.** The resident cannot
  answer it and cannot submit, so the type is unusable from the app while
  looking perfectly healthy on the staff screen.

It also deliberately does NOT load two things, and says so in the file: vendor
routing and workflow definitions. Both reference records a council loads later,
and a half-loaded workflow is worse than none.

### One fault the screenshot showed

The step rail groups the steps under headings. It was computing the heading from
the whole number of the step order, so everything between 8.0 and 9.0 fell under
"Recordkeeping". Service Request History and Service Request Notes were drawn
under the recordkeeping heading, interleaved with the disposal steps, which is
visible in the picture you sent. The rail now bands by range rather than by
rounding, and the service request steps have a heading of their own: "Service
requests, the catalogue then the history".

`db/cutovertest.js` grew a section for all of this: 189 checks, 0 failures.

## Part two: how a resident completes multi-factor authentication

Short answer: they turn it on themselves, in the app, and the council cannot
make them.

Looking at the question turned up two holes underneath it, and they are fixed in
the order they depend on each other.

### 1. The email address had never been proven

`portal_account.email_verified` has existed since migration 0124. It was written
on the row and read nowhere, and the portal service said as much in a comment.
That matters for the three things a council actually does with a resident's
address: send the rate notice, send a one time code, and recover the account. It
has to be fixed before anything is sent as a factor, or the factor is delivered
to an address nobody ever checked.

A verification is now its own row rather than a column, because a CHANGE of
address has to prove the new one while the old one still works. The code goes to
the new address; the account keeps the old one until the code comes back. A
mistyped address cannot lock anybody out, and the council's post keeps arriving
somewhere real in the meantime.

### 2. A second factor the resident chooses

The same RFC 6238 machinery the staff side uses, the same secret vault, the same
replay rule, the same single use recovery codes. One implementation of this in
the product rather than two that drift.

**With one column deliberately absent.** Staff users and staff roles both carry
`mfa_required`, because a council can reasonably insist on a second factor from
the officer who runs the payment file. There is no equivalent for a resident and
that is a decision rather than an omission: a resident portal that demands an
authenticator app turns every resident without a smartphone into a phone call or
a counter visit, which is the thing the app exists to prevent. A resident who
wants the protection can have it. A council cannot impose it. The reasoning is
written into the migration rather than a column being left ready, so if it is
ever revisited it is revisited in the open.

### 3. A step up, because a session is not a decision

Most of what a resident does is read their own information and report a pothole.
Three things are different in kind: changing the email the account signs in with,
pointing a direct debit at a bank account, and paying. A session that has been
open on a kitchen table since last Tuesday should not be enough for those.

So the session records when it was last re-authenticated, and those three acts
require it to be recent. A session is born elevated, because the resident typed
their password a moment ago and asking again four seconds later protects nothing
and teaches people the prompt is noise. The elevation then decays after ten
minutes. It lives on the SESSION and not in a token, so signing out ends it.

In the app, the refusal is not shown as an error. It is a question, so the screen
asks it: the direct debit form and the rates payment form each put up a password
box and then retry what the resident was already doing, with everything they had
typed still where they left it.

### What a resident sees

- **Account Details, Sign-in & Security.** Their address and whether it is
  confirmed; two factor on or off with the enrolment in place; and the account's
  own recent activity.
- **Recovery codes shown exactly once**, at the moment two factor is turned on,
  with the screen saying twice that this is the only time.
- **At sign in**, the password box, then a code box. "I do not have my phone"
  offers the recovery code. "Lost both" gives the council's phone number, on the
  one screen in the app where the resident cannot go and look it up.

### What an officer sees

A new action on the customer record: **Reset Two-Factor Sign-in**. Behind
`customers.edit`, with a confirmation that names what is being undone rather than
asking "are you sure". It clears the live seed, any half finished enrolment and
the unused recovery codes, writes the reset to the account's event log, and
raises a communication on the customer record so the resident is told. Switching
off somebody else's protection must never be quiet.

Without it the feature would be a trapdoor: a resident enrols, loses the phone,
loses the codes, and nobody in the council can reach the account either.

### A resident event log, because there was none

`platform.login_event` references a staff user, so a resident's sign-ins, lock
outs and password changes had never been recorded anywhere. That was survivable
while the account did one thing. It stops being survivable the moment the account
can prove an address, carry a second factor and elevate itself to change bank
details, because those produce exactly the questions a council is asked months
later: was that address ever actually verified, when did two factor go on, who
reset it, did somebody re-authenticate before the direct debit changed.

It records that an event happened, to which account, from what sort of device.
It holds nothing a resident typed: no codes, no tokens, no content. A log that
holds the thing it is protecting is a second copy of the risk.

## What is proved, and the ones that matter

`db/portaltest.js` is at **819 checks, 0 failures**, 56 of them new. The ones the
feature stands on are the negative ones, because a second factor that can be
walked around is worse than none, since it is believed in.

- Signing in with the right password no longer returns a session once the
  resident has a second factor. It returns a challenge, and the challenge is
  refused as a bearer token.
- A challenge re-pointed at another account is refused, because the signature
  covers the account id.
- The same code cannot be used twice inside its own window, which is the
  difference between a second factor and a second password.
- A recovery code works once and is then spent.
- Turning two factor off asks for the password, so a borrowed phone with a live
  session cannot strip the protection off the account.
- The stored verification is a bcrypt hash, and a run of guesses against it gets
  nowhere.
- A direct debit is refused by an hours old session and reached by the same
  session once the password is re-entered, so the gate is a condition and not a
  wall.

## Three things the release gate caught, which are worth knowing about

None of these were in the feature as written. All three were caught by checks
this product already had, which is the argument for having them.

**1. A new table that holds personal information blocks every erasure until
somebody classifies it.** The two new tables were not in the erasure plan, and
the privacy assessment correctly refused to let a single erasure request proceed
anywhere in the product until they were. The decisions made:

- The confirmations in progress are **deleted**. An address being proven, and a
  hashed code that would prove it, are not a record of anything the council
  decided.
- The recovery codes are **deleted**. A written-down credential left lying about
  after an erasure request is still a credential left lying about.
- The security history is **redacted rather than deleted**, and that is the one
  worth arguing about. The log exists to answer the questions a council is asked
  long after the fact. Deleting it on an erasure request would destroy the
  council's own record that it acted properly, at the request of the one person
  it is about. So the event, its time and the link to the account stay, and the
  email address, the network address and the device all go.

**2. An email the council could not word.** The rule in this product is that
every email a resident receives can have its wording written by the council, and
the confirmation code email had its wording typed into the service that sends
it. It is now in the message catalogue as "Confirm your email address". The one
thing a council cannot change is the code itself: if the saved wording does not
place it, the product appends it, so a template saved without `{code}` cannot
send a confirmation with nothing to confirm.

**3. Ten routes that nothing had classified.** The security suite holds a table
naming every resident-reachable route and what kind of thing it is. All ten new
ones are "answers about whoever is asking": none takes an identifier, so none can
be pointed at another resident, and each is now driven as a second resident with
the whole response walked for the first one's details.

## One thing worth knowing about the sign-in you may notice

A resident who turns two factor on and immediately signs out and in again will be
asked to wait for the next code. That is correct rather than awkward: the code
that completed enrolment is spent, and the replay rule refuses a time step that
has already been used. Staff behave the same way.
