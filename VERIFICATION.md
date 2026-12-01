# Verifying LGERP end to end

**Build:** `powershell-parsed-2026-09-12b` (the stamp in `apps/api/src/version.ts`,
which is what this package ships).

**Do this on a demonstration install** (`Setup.bat -Demo`, or option 1 when Setup
asks). The walkthrough below reads seeded properties, ratepayers, notices and
councillors, so it needs them, and the published staff sign-in works there. On a
real council install, or on any install being upgraded whose administrator
password is still `lgerp`, the first sign-in reaches the change-password screen
and nothing else until a new password is chosen. That is deliberate and it is set
out in `RUNBOOK` section 10.

This is the answer to a specific question: *how do I know that service requests,
councillor requests, waste bookings, venue bookings, the concierge and paying
rates all actually work — from both the staff side and the resident side?*

There are two ways to know. One takes a minute and proves it mechanically. The
other takes about twenty minutes and lets you see it with your own eyes. Do the
first before every delivery; do the second before you show anyone.

---

## 1. The one-minute proof

From the unzipped `lgerp` folder:

```
pg_ctlcluster 16 main start
DATABASE_URL="postgres://postgres:postgres@localhost:5432/postgres" bash release-check.sh
```

The gate builds the API and the staff web app, runs the **76 test suites** listed
in `db/testall.js`, and only then repackages `LGERP.zip`. It must end with:

```
== RELEASE GATE PASSED ==
```

Anything else means don't ship it.

One of those suites answers this question directly:

```
DATABASE_URL="postgres://postgres:postgres@localhost:5432/postgres" node db/journeytest.js
```

**132 checks, six modules, both sides.** Every other suite tests one side of the
fence — the resident suites prove the app can lodge things, the staff suites
prove the back office can process them. This one follows a single piece of work
all the way round:

> resident does something → staff sees it and acts → resident sees the result

That is a different question from "does each endpoint work", and it is the one
that matters to a ratepayer. Each module gets the full circuit:

| # | Module | The round trip it proves |
|---|--------|--------------------------|
| 1 | Service requests | Resident lodges → in the staff queue with their details → staff comment + status change → resident reads both, and a different resident sees nothing |
| 2 | Councillor requests | Councillor lodges → staff open it in the same workspace → it is in the councillor queue and **not** the service queue → councillor reads the response → an ordinary resident is refused throughout |
| 3 | Waste bookings | Resident books with answers + an iWasteless listing → staff see the answers → **a staff save does not wipe them** → staff mark it collected → resident sees collected |
| 4 | Venue bookings | Resident books → sees the real amount owed → pays by card → both ledgers agree at nil → a second booking is declined with a reason the resident can read, leaving **no live invoice** |
| 5 | Appointments (concierge) | Resident requests → staff reschedule **without** re-sending the record → subject, notes and location survive → staff confirm → resident sees the new time |
| 6 | Rates | Resident applies for hardship → staff assess → staff approve → **the balance actually falls** → resident reads the reason and conditions. Then **paying**: overpaying refused, a bad card posts nothing, a part payment receipted, the surcharge charged on top rather than off the rates, staff see the receipt. Then a direct debit: set up in the app, held pending, invisible to the run, activated by staff, picked up, cancelled — and the cancellation stops the money |

If that suite passes, the six journeys work. If it fails, the name of the failing
check tells you which half of which journey broke.

---

## 2. The twenty-minute walkthrough

Two windows, two people. Start both servers:

* **Start.bat** → API on **:3000**, staff web on **:5173**
* **Start-Resident-App.bat** → resident app on **:8081**

Before anything else, open <http://localhost:3000/health> and confirm the build it
reports is the one in this package, **`powershell-parsed-2026-09-12b`**. Almost
every "it's not working" turns out to be an old server window still running.
Close the old windows fully first. `/health` also reports `packageId` and
`packageCheck`, which answer the same question from the bytes rather than from a
stamp somebody typed; `RELEASE.md` explains when to reach for those instead.

Sign in as staff (`gloria` / `lgerp`) and as a resident in the app. On a
demonstration install that account signs straight in, which is the point of the
profile. If you are looking at a change-password screen, you are on a clean
install or an upgraded one: choose a new password, then come back, and note that
the walkthrough below will have no seeded data to show you.

**Service request.** Lodge one in the app. Find it in *Service Requests* in the
staff app — the resident's name and property should be on it. Add a comment with
**Visible to customer** on, and move the status. Pull to refresh in the app: the
new status and your comment are on the request's timeline.

**Councillor request.** Sign into the app as `councillor@demo.nsw.gov.au` /
`councillor`. The councillor menu offers the councillor catalogue and the same
two-step wizard as a service request. Lodge one. In staff, it appears under
Councillor Requests and **not** under Service Requests. Sign back in as an
ordinary resident — the councillor menu is gone, and so is the catalogue.

**Waste booking.** Book a collection in the app. **The calendar only offers days
the council actually collects on** — everything else is dimmed and says why. Add a
photo, answer the questions, tick the iWasteless listing. Your photo appears on
the noticeboard, and a neighbour can claim the items from their own app. In staff,
open the booking: your answers are there. Change only the internal notes and save.
**Re-open it — the answers, the photo and the listing are still there.** Mark it
collected; the app shows collected.

**Venue booking.** Book a hall in the app. **The wizard only offers dates and times
the venue is actually open for**, past the minimum notice, with the venue's own
reason and the next available dates when it can't take one. The booking shows what is owed. Pay by
card (`4111 1111 1111 1111`, any future expiry, any CVN). The balance goes to
nil, and the staff finance panel agrees. Now book a second one and **decline** it
in staff with a reason. In the app it reads *Declined* **with your reason**, and
there is no invoice left on the account — a hire that isn't happening should
never leave a debt behind.

**Concierge.** Request an appointment in the app. **The times offered are the
host's real availability**, with taken slots greyed — not an invented 9-to-5.
Give it a subject, notes and a location. In staff, drag it to a new time (or change the time and save). **The
subject, notes and location are all still there.** Confirm it; the app shows the
new time and *Confirmed*.

**Rates.** In the app, open your rates account and apply for hardship — pick
*Waive interest charges* and describe your circumstances. In staff, *Rates →
Hardship*: the application is there with you named as the applicant. Record your
assessment and save. Re-open it: **you are still the applicant, and it is still
an interest-waiver application.** Now approve it. It will refuse without an
amount, which is deliberate: approving interest relief with no amount used to be
recorded as an approval that changed nothing at all. Enter an amount, a reason
and conditions. The balance falls, and the app shows the fall, the reason and the
conditions.

**Pay your rates.** Open **My Rates** from the home screen (or the menu). It shows what you owe on each account, and how the council accepts payment — card, BPAY, direct debit, in person. Choose to pay the whole balance or part of it. The surcharge is shown **before** the card form, not after, so the number you agree to is the number you are charged. Pay with `4111 1111 1111 1111`, any future expiry, any CVN. You get a receipt showing what came off the rates, what the surcharge was, and your new balance. Try to pay more than you owe and it is refused rather than quietly accepted. In staff, *Rates → Receipts* shows the same receipt against the account, marked as paid in the app.

**Payment history.** *Payment history*, from the rates screen or the property. Your receipts, and the account activity behind the balance — what was levied, what you paid, what relief was granted, in plain words.

**Notifications.** Open **Notifications** from the home screen or the menu. Two demo notices are already there. Tap one to expand it; a service update taps through to the request it is about. Now open **Notification Settings**: three categories, each with a switch, a Subscribed pill and topic chips. Turn *Road closures* off. In staff, **Notifications → Categories & topics** shows the same catalogue, and **Subscribers** shows the count for that topic drop by one.

Compose one: **Notifications → + New notification**, pick *Events & alerts → Road closures*, write it, and watch the line that says how many residents it will reach — the count excludes the resident who just opted out. Send it (it asks you to confirm the number, because there is no un-send). The resident who opted out does not receive it; everyone else does. **View recipients** shows who was told and who has read it.

Then turn a whole category off in the app and send an "All residents" notice in it: it still does not arrive. "All residents" means everyone willing to hear from the council, not everyone regardless.

**Service updates — every module now.** Move a service request status, schedule or collect a **waste booking**, approve/decline/cancel a **venue booking** or take a payment on one, confirm or reschedule an **appointment**, receipt a **rates payment**, decide a **hardship application**, activate a **direct debit**, or issue/refuse a **permit** — each one notifies the resident it concerns, in plain words, linking back to the record. Tick **Visible to customer** on a service-request comment and the notification carries your actual words rather than just the status name.

**Email and text.** In Notification Settings, each category has Email and Text switches under its topics. In-app is always on and says so, because it is the record, and the way to stop hearing about something is to switch the whole category off, which stops every channel at once. Turn Email on for General Notifications and send one from staff: the resident gets it in the app *and* by email.

**Text messages are simulated, in every install.** There is no SMS gateway in this product and no phone has ever rung from one. Send a notice with Text on and the message is written to the customer's communications timeline and goes no further; the delivery is recorded as **simulated**, not delivered, and the compose screen and the recipients view both say so in words. Administration → Messaging has a live mode for the day a provider is wired in, and until one is it refuses the send with a message saying exactly that rather than pretending. Read `simulated` as "the council pressed Send, the resident was reachable, and nothing left the building".

If the council has no email address or mobile number for someone, that channel shows as **skipped** in the staff recipients view rather than silently doing nothing. That list is the one to work through to collect the missing numbers. The resident's own settings screen says the same thing from their side, with a link to add the detail.

**Direct debit.** Set one up in the app: choose the rates account, enter the bank
details and an amount. The app says it is awaiting confirmation — and it means
it. In staff, *Rates → Payment Arrangements*, the **Awaiting verification** tab
holds it, marked *Set up in the resident app*. Run a direct-debit run first: it
is **not** in it. Then **Verify & activate** it, and run again: now it is. Cancel
it from the app; the schedule that takes the money is cancelled with it.

---

## 3. What to look at when something is wrong

0. **Every screen has the same chrome.** A back arrow whenever there is somewhere
   to go back to, and the menu on the right, always. If you find a screen missing
   either, that is a bug — the header derives both from the navigator and no
   screen is allowed to override it.
0. **Give it a few seconds.** Start.bat now waits for the server to answer
   before opening your browser, and the sign-in button stays greyed out with
   "Waiting for the server…" until it is genuinely ready. If you see that, the
   app is fine — it is starting.
1. **The build stamp.** <http://localhost:3000/health>. If it is not
   `powershell-parsed-2026-09-12b`, you are looking at an old server. Close every
   server window and start again. If it says the right build but a fix you
   expected is missing, check `packageCheck` on the same response: that is the
   case `RELEASE.md` was written for.
2. **The failing check's name.** The journey suite names each check in plain
   words; the name tells you which step of which journey broke.
3. **One suite at a time.** `node db/portaltest.js`, `node db/ratestest.js`,
   `node db/venuetest.js` and so on each run standalone against a throwaway
   database and leave nothing behind.
4. **The ports.** Both launchers reclaim their own leftover process and step
   aside from anybody else's, so a closed window no longer blocks a restart. If a
   launcher says it started on a different port, something else already had the
   usual one.

---

## 4. What is deliberately still not built

Named here so nobody mistakes them for faults:

* **A resident-facing waste history with staff comments.** The app lists the
  resident's bookings and their status, not the internal conversation.
* **Saving a card for next time.** Every rates payment is entered fresh. Storing
  a card means holding a gateway token, which is a decision about PCI scope
  rather than a screen, so it is not built.
* **Paying more than one account in one go.** Each rates account is paid
  separately, because each posts to its own ledger and gets its own receipt.

Everything else in the six modules is covered by the journey suite above.

Wider than these six journeys, five things in the product are **seams** rather
than working integrations: STP lodgement to the ATO, SMS, speech to text, the
outbound half of the NSW Planning Portal, and native app binaries. Each is built
to the shape an integration would plug into and says so on the screen that owns
it. `MODULE-COVERAGE.md` lists them module by module and `GO-LIVE.md` item 8
covers what to say about them to a council.
