# Venue hire: terms, pricing rules, resources, closures and changes (M18, first part)

Migration 0397. Test: `db/venuehiretest.js`. Screens: Venues, Hire Terms, Pricing & Resources; Venues, Closures & Changes.

Setting these up needs `admin.config`. Using them on a booking is ordinary venue work (`venue.edit`).

## Hire terms by hirer type

Terms can be set at four levels: for one venue and one hirer type, for one venue, for one hirer type at every venue, or for the council as a whole. A hirer is shown the most specific current terms that apply.

Changing terms makes a new version. Earlier versions stay on record, and on every booking that accepted them.

A resident booking in the app is shown the terms for the venue and their hirer type, and must accept them to book. The booking keeps:

- which terms and which version were accepted;
- when;
- the network address they were accepted from.

The resident can read back the terms they accepted; staff see who accepted which version. A version that is not the current one for the booking is refused.

## Pricing rules

The quote applies these by itself, in this order:

1. **Minimum hire.** A booking shorter than the minimum is charged the minimum, with "Minimum hire of 3 hours; 2 booked" shown as the reason.
2. **Surcharges.** A percentage on the hours that fall in the rule's window: certain days of the week, a time of day (after 6 pm, say), or a peak date range. A Saturday evening is priced at the weekend evening rate automatically.
3. **Packages.** A half or full day price replaces the hire when the booking is long enough and the package is cheaper.
4. **Hirer type discounts.** A percentage or an amount off for a hirer type.

A rule can be for one venue or every venue, and for one hirer type or every hirer type. Each adjustment is its own line on the quote and the invoice, named by the rule. Times are read on the same clock as the venue's opening hours.

## Resources

Microphones, chairs, marquees, catering equipment or a technician can be booked with a space. Each resource has:

- whoever holds it (a venue, or a shared pool for every venue);
- a quantity;
- a price per booking, per hour or per day;
- set-up and pack-down time.

A booking cannot take more than are free across the bookings that overlap it, including set-up and pack-down time. The refusal says how many are free.

Resource charges are on the quote and on the invoice raised at approval. A resource added after the booking was invoiced is raised as an adjustment.

A resource can be marked staff only (a technician, say). Staff-only resources are not offered to residents, and a resident who asks for one is refused. The events team can see what is booked of each resource on any day.

## Direct confirmation

A rule names any of:

- a venue;
- a hirer type;
- a kind of event;
- the most people.

A resident's booking that meets every condition of a rule is confirmed without an officer, even at a venue that otherwise needs approval. For example, community groups of up to 50 at the community hall. A number of people the hirer did not give never meets a limit.

## Closures

A closure covers a venue (or every venue) for a period, planned or reactive, with a reason. The preview lists every booking it touches. Applying it cancels each booking:

- with no cancellation fee;
- refunding what was paid;
- releasing any bond;
- cancelling any unpaid invoice;
- telling the hirer the reason.

New bookings in a closure are refused, with the reason.

## Changes

A change rule sets, for a venue and a kind of change (date and time, venue, number of people, details):

- the fee;
- the notice it needs;
- whether it is made at once or waits for staff.

A resident asks for a change in the app:

- **Not enough notice:** they are told to contact the council.
- **Made at once:** the booking changes straight away and the fee is raised as its own invoice line.
- **Staff review:** it waits until staff make the change or decline it with a reason.

Staff can make any change for a hirer at any time. A resident sees their own changes and where each one is up to, and nobody else's.

## Copying a booking to new dates (BR-20)

On Closures & Changes, **Copy a booking to new dates** takes a booking number and one or more dates. Each copy has the same venue, times, hirer, event details and resources, and is priced at today's rates. Each date goes through the same checks as a new booking: clashes, closures, the hirer's debtor status and the direct confirmation rules. A date that cannot be booked is listed with the reason, and the other copies are still made. The original booking's history records where it was copied to.
