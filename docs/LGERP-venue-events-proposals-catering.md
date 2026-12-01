# Venue events: pipelines, proposals, catering, event orders and reminders (M18, second part)

Migration 0398. Test: `db/venueeventtest.js`. Screen: Venues, Events, Proposals & Orders.

Setting up pipelines, catering menus and reminder rules needs `admin.config`. Working events is ordinary venue work (`venue.edit`).

## Events and their pipelines

An event (a performance, exhibition, catered function or workshop) links one or more bookings. Each kind of event can have its own status pipeline, or use the council's default:

1. Enquiry
2. Proposal sent
3. Contract signed
4. Confirmed
5. In delivery
6. Completed
7. Cancelled

A council adds, renames and reorders statuses without a release. A status that events are at cannot be removed until they move. Every status change is recorded with who made it and when. The pipeline view shows every enquiry and event by stage.

**Major events.** A status can be marked as needing a contract. A major event cannot reach such a status (Confirmed, say) until its hire contract is signed. A standard hire follows the simple booking flow.

## Proposals and the hire contract

From an event, staff issue a proposal: the spaces and times, the resources on each, the catering and the fees. Each space is held tentatively until the proposal expires (1 to 90 days).

The hirer is sent a secure link. Only its hash is kept; the link itself is shown to the officer once. Opening the link needs no sign-in and shows that one proposal and nothing else. The page works in any browser, with plain forms and no script.

Accepting the proposal (by typing a name):

- turns the holds into bookings, without re-keying;
- records the version of the hire terms accepted on each booking;
- produces the hire contract.

The hirer then signs the contract by typing their name and confirming they agree, and the event moves to Contract signed. The accepted proposal and the signed contract are kept on the event.

An expired proposal says so when opened, cannot be accepted, and its holds lapse by themselves.

## Catering

Each venue (or every venue) has menu items and packages, priced per head or per item, with a caterer and a minimum. A venue with no catering offers none.

- **Per-head items** follow the event's numbers, so changing the numbers recalculates them.
- **Below an item's minimum** is refused, saying the minimum.
- **After the final numbers cut-off**, neither the numbers nor the catering can change unless staff tick the override, and the reason is recorded on the event.

The catering can be invoiced to the hirer, and it flows into the event order.

## Run sheets and event orders

A run sheet lists the event's activities in time order, with who runs each and where. It prints.

The event order (a banquet event order for a catered event) is produced in one step and holds:

- contacts and expected numbers;
- spaces and timings;
- room set-up;
- catering and dietary requirements;
- AV and resources;
- staffing;
- special instructions;
- the run sheet.

Issuing again with nothing changed returns the same version. A change to catering, timings, resources or arrangements flags the order for reissue, and reissuing makes a new version. The internal teams named on the event see their upcoming events, the latest order and whether it needs reissuing.

## Reminder rules

A rule sends a reminder a set number of days before a booking, per venue or kind of event. It can be for:

- the booking itself;
- insurance (only while no certificate has been accepted);
- final numbers;
- payment;
- anything else.

Reminders go once a day, once per booking and rule, and never for a cancelled, declined or lapsed booking. Each is kept on the booking's history and on the hirer's notifications. The wording can include {venue}, {date} and {booking}.
