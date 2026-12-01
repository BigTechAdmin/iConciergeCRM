# What the bank actually said

Build `setup-2026-10-26b`

Two things: the gateways have moved to Administration, and I went looking for
why BPoint would not work. I found four things wrong, three of which would
produce exactly what you are seeing, and I have added the one thing that will
tell us which of them you actually hit.

## Where it is now

**Administration, then Payment Gateways.**

It was a drawer behind a button on Payment Transactions, which was wrong twice
over. It put the council's merchant credentials inside a register of money that
has already moved, and the button needed `finance.edit` while saving needs
`admin.config`, so the one place the screen could be found was a screen where
half the people who could open it could not use it. The button is gone from
Payment Transactions. It is the same screen, wrapped rather than copied, so the
two cannot drift apart.

## Why it would not work

I could not call BPoint from here, so I went through the integration itself
looking for what a council meets. Four things, in the order they would bite you.

### 1. Every failure said "Declined"

This is the one I think you hit, and it is the reason nothing else was
diagnosable.

The adapter never read the HTTP status. Everything the bank said that was not a
transaction response fell through to the same two lines, so a **refused
merchant credential**, a **rejected request** and a **genuinely declined card**
all reached you as the single word "Declined" with no code beside it. Three
completely different problems, three completely different fixes, one useless
word.

Each now says which it was, in the council's terms:

- **401 or 403**: the bank refused the credential. The sentence also says that
  BPoint signs in with the username and merchant number joined together, so any
  one of the three being wrong looks identical from this end and all three are
  worth checking.
- **4xx**: the bank rejected the request rather than the card, which is a
  configuration problem at this end.
- **5xx**: the bank's own fault, nothing charged, try again shortly.

Whatever BPoint said in its own words is appended, so you see the bank's
sentence as well as ours. No card number appears anywhere in any of it.

### 2. Two fields BPoint expects were never sent

BPoint's transaction request takes a **Type** and a **SubType**. This adapter
sent neither, which leaves the shape of every payment at the bank's discretion
rather than the council's. They are now sent as `internet` and `single`, which
is a one-off card payment taken on a website, and both are overridable from the
gateway's configuration for a council whose facility is set up differently.

### 3. There was no way to run a test transaction

`TestMode` was hardcoded to **false**. Every council going live with BPoint does
the same first thing, run transactions against the bank's own test merchant to
prove the integration before any resident's card is involved, and this product
had that nailed shut. The choice was a real payment or nothing.

There is now a tick box on a live gateway: **"Send to the bank's TEST facility,
not its real one."** This is **not** the same as the simulator and the
difference is the whole point:

- The **simulator** answers payments itself and contacts nobody. It proves this
  product works and proves nothing at all about the council's merchant facility.
- **Test mode** is a real call to the real bank against its test merchant. The
  credential, the network, the request shape and the bank's own validation are
  all exercised, and no money moves.

The row says so while it is on, because it affects payments residents make in
the app too, and it is not a thing to leave ticked.

### 4. The connection test checked the wrong gate

The button I added last time asked the outbound guard about a channel this
product has never had, so a test install would have been told about "an
outbound message on the unrecognised channel payment" rather than about its
payment gateway. It also used the synchronous guard, which checks the process
only, while a real payment uses the one that **also reads the database's own
environment stamp**. A council restored from a production backup onto a test
database could have been told the connection was fine and still had every
payment withheld.

It now asks the same guard, on the same channel, as a real payment. A test that
checks something other than the thing it is testing is worse than no test.

## The thing that will actually tell us

Beside each live gateway there is now **Test a transaction**.

It sends **one real transaction to the real bank**, against the bank's test
facility, with the test card your bank publishes, and shows you the bank's own
answer word for word: approved or not, the response code, the response text, the
auth code and the receipt number.

Four things make it safe to put on a configuration screen:

- **Test mode is forced on** for that one call, whatever the tick box above says.
  You cannot accidentally charge a card from the gateway screen.
- **Nothing is recorded as a payment.** No request, no transaction, no receipt.
  A test that left a dollar in the register would be a test somebody has to
  explain to an auditor.
- **The amount is capped at five dollars**, however it is asked for.
- **The card is never stored**, exactly as a real payment's is not. What comes
  back carries the card type and the last four digits and nothing else.

So the sequence from here is: Administration, Payment Gateways, Edit BPoint,
paste the password, set the mode to live, tick the bank's test facility, Save.
Then **Test the connection** (proves the credential and the network) and **Test
a transaction** (proves the request). If either of them fails now, the sentence
it gives you will say which of the four things above it is. Untick the test
facility when the bank has approved one.

## One thing to watch for

If your install was set up with `-Test`, this product will refuse to open a
connection to a payment gateway at all, whatever is configured. That is the
guard that stops a copy of a council's database charging real cards, and it is
working rather than broken. Both buttons now say so plainly instead of failing
with a socket error. A normal install has no such restriction.

## In the zip

Gate green, 113 suites, 0 failures. The payment gateway suite is at 158 checks,
route coverage still at nil uncovered routes.

Start as always, with the old server window fully closed first:

- `Start.bat` for the API on :3000 and the staff app on :5173
- `Start-Resident-App.bat` for the resident app on :8081
- `http://localhost:3000/health` should show `setup-2026-10-26b`
