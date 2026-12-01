# Ticketing (BR-T0 to BR-T9)

Migration 0439. Test: `db/ticketingtest.js`. Screens: **Venues and Events → Ticketing** in the staff app, and **Events and tickets** and **My tickets** in the resident app (under Venue bookings).

Ticketing is part of Venues and Events and is switched on with venue bookings. Selling, checking in and refunding are venue staff work. The settings, refund policies, seat maps, wallet credentials and another platform's connection need venue configuration permission.

## Events and ticket types

An event sits on a venue with its start and end, doors open time, sales open and close times and an overall capacity. Each event has ticket types (adult, concession, child, family and so on), each with its own price, its own allocation, how many people it admits, and whether a concession card must be shown at the door. An event is a draft until it is put on sale, and can be closed to sales, completed or cancelled. **Cancelling an event refunds every ticket in full**, whatever the refund policy says.

## Early bird prices

Any ticket type can have one or more price windows with a start, an end and a price, and optionally a limit on how many sell at that price. The price charged is the one in force when the order is placed. Early bird sales are counted separately in the event report.

## Seat maps

A seat map belongs to a venue and lays out sections, rows and seats as drawn, with accessible, companion and restricted view seats marked. An event with a seat map sells chosen seats: the buyer or the box office picks them, they are held while the order is paid and released if it is not, and the database will not let a seat be sold twice.

## Selling

- **Box office.** Staff sell at the counter, on the phone or at the door. The order is raised as an accounts receivable invoice and paid by any of the cashier's tenders, so every ticket sale lands in the ledger, receipting and banking like any other payment.
- **Online.** Residents buy in the resident app, signed in, and pay with the council's card payment. A resident sees only their own orders and tickets.
- Unpaid orders hold their tickets and seats for a set time and are then released.

Each order records its channel, and the event report shows sales by channel and ticket type, tickets checked in and tickets returned.

## Season tickets and bundles

A season pass is held on a customer's record and covers so many events in the season, used one event at a time. A bundle sells one ticket for each of a set of events as one order, with the price shared across them. Each time a pass is used for an event, a ticket is issued for that event, so check-in works the same way.

## Check-in

Every ticket carries a QR code with its ticket number and a random token. Door staff scan it, or type the ticket number, on any device signed in to the staff app. A ticket admits once. A second scan, a refunded or unpaid ticket, a ticket for a different event or a code that matches nothing is refused with the reason. The attendee list shows who has arrived.

## Refunds and credits

Refund policies are the council's to set: how much comes back by how far ahead of the event, whether a credit is offered instead of cash, and any administration fee. The standard policy shipped is a proposal for the council to confirm. The buyer is shown a quote before they confirm a refund. A refund is made by credit note and payment reversal. A credit is held for the customer and spent on a later order, and outstanding credits are reported as money the council holds.

## Printing and wallets

- **Thermal printing.** Tickets print at 58 or 80 mm, either as a printable page or as ESC/POS commands (the command set nearly every receipt printer uses) with the QR code.
- **Apple Wallet.** LGERP makes and signs the pass itself with the council's pass certificate, which is sealed in the database. Nothing is sent to Apple.
- **Google Wallet.** LGERP gives a save link signed with the council's service account, also sealed. Nothing is sent to Google until the holder taps it.

Both are offered to a resident only for their own tickets, and are switched off until the council enters its credentials.

## Another ticketing platform

A council that also sells through TicketSearch, Humanitix, TryBooking or another platform with a JSON API can pull its events and sales into LGERP. The address, authentication, paths and field names are settings, and the key is sealed. Each sale is matched to a customer by email, so it shows on that customer's history and in the ticketing reports. Nothing in LGERP is sent to the platform.

## Privacy

On erasure, the buyer's name, email and phone on an order and the holder's name on tickets and passes are removed, and the order, its tickets and its money stay as the financial record of the sale. Credits are kept until used, refunded or expired. Sales pulled from another platform lose the buyer's name, email and the match to the customer.
