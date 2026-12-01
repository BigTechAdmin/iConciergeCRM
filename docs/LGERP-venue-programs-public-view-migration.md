# Programs, the public venue view, and bringing bookings across (M18, third part)

Migration 0399. Test: `db/venueprogtest.js`. Screens: Venues, Programs & Public View; Migration, Venue Bookings. Resident app: the hire terms and equipment are on the payment step of a booking.

## Programs

A program (a workshop, class or school holiday program) has:

- sessions;
- a number of places;
- a fee;
- optionally a youngest and an oldest age;
- the hours a family has to accept an offered place (48 unless the council changes it).

### Registering

A parent adds the children they register as participants on their own account, each with a date of birth. Staff can do the same for a parent on the phone. A parent sees and acts on their own participants and registrations only.

Ages are checked at registration against the child's age on the first session. A child outside the range is refused with the reason, for example "Archie will be 5 when Junior coding club starts. This program is for ages 8 to 12".

A registration with a place free is registered, and the fee is raised as an invoice for payment. A program that is full puts the registration on the waitlist and says where it is in line.

### When a place comes free

A place comes free when a registration is cancelled, an offer is declined or lapses, or the program's places are increased. The next person waiting is then offered it automatically, with a message (by email, and by text where they have that switched on) and a deadline to accept.

- **Accepting** registers them and raises the fee for payment.
- **Declining** moves the place on.
- **Not answering** in time lapses the offer and moves the place on. This is checked continuously, not once a day.

Cancelling a registration cancels its unpaid fee invoice.

### Attendance and conversion

Attendance is marked per session, for registered participants only.

The waitlist conversion report gives, for each program:

- registrations;
- how many joined the waitlist;
- offers made, accepted, declined and lapsed;
- the conversion rate;
- attendances.

## The public venue view

Anybody can browse the council's venues and see when each is free or booked, without an account. Signing in is needed only to book. The calendar is start and end times only: no hirer, booking number or event name ever appears. Closures are shown as closed.

On the Programs & Public View screen, a council can keep a venue off the public view entirely, or show it with only its name, type and capacity. A hidden venue cannot be opened by its address either.

## The hire terms and equipment in the resident app

On the payment step of a booking, the resident app now shows:

- the hire terms for the venue and their hirer type, which they read and accept before they can book;
- the equipment they may add, with quantities and prices, repricing the quote as they go.

Staff-only resources are not offered.

## Bringing bookings across from the old system

The Venue Bookings step of the migration wizard loads future bookings, and past bookings as history, from the incumbent system. Each row carries:

- the booking reference in the old system;
- the venue code;
- the hirer's customer number;
- the date, start and end times (an end before the start runs past midnight);
- the status;
- the event and attendees;
- the hire fee, the bond, whether the bond is held, and the amount paid.

The old reference is kept on the booking, so two trial loads into Test and the final load run from the same mapping, and each updates what the last one loaded rather than adding to it. The framework's dry run and revert apply as for every other step.

No invoice is raised and no bond is journalled, because the balances come across in the opening trial balance and raising them again would charge the hirer twice.

After each load, the reconciliation gives:

- the number of bookings loaded;
- how many are still to come and their value in hire fees;
- the bonds held;
- the amounts paid.

Every row that could not be loaded is listed with the reason. Any hirer who appears on more than one customer record is named, so somebody can decide which record is real before go-live.
