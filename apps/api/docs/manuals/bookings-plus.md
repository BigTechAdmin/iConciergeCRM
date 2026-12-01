# Fleet, Sportsground Seasons, Internal Rooms and Libraries: user manual

These four parts of Bookings sit with the modules they belong to. Pool vehicle drivers and keys are in **Plant and Fleet**. Sportsground seasonal allocation, the council's internal meeting rooms, and library loans and membership are in **Venue Hire**. Staff book internal rooms and pool vehicles from **My Workspace**. Clubs and library members use the resident app.

## Getting there

- **Plant and Fleet**, then **Pool Vehicle Drivers & Keys**: the register of drivers, each pool vehicle's licence class, key and Outlook mailbox, the keys on each booking, and the settings.
- **Venue Hire**, then **Sportsground Seasons**: seasons, club applications, the fixture grid, wet weather closures and ground condition.
- **Venue Hire**, then **Internal Rooms**: the rooms, their bookings, panels and occupancy.
- **Venue Hire**, then **Library Loans & Membership**: loans and waitlists, items to lend, and the library system connection.
- **My Workspace**, then **Book a Room** and **Pool Vehicles**.
- In the resident app, **Venues**, then **Sportsground seasons** or **Library loans**.

## Everyday tasks

### Register a driver (fleet officer)

1. Open **Pool Vehicle Drivers & Keys**, then **Drivers**, and press **Add a driver**.
2. Choose the member of staff, and give the licence number, its classes and expiry date, and when the fleet induction was completed.
3. If the council issues licences in its own **Driver Licences** register, give that record instead; the licence status, classes and expiry are then read from it.
4. Give the PIN or card number the driver uses at the key cabinet, if the council has one.
5. Press **I have sighted the licence: save and verify**. Changing the licence number later clears the verification until it is sighted again.

### Book a pool vehicle (any member of staff)

1. Open **My Workspace**, then **Pool Vehicles**, and choose the time.
2. A vehicle in the workshop, or due for a service before the booking ends, is shown with the reason and cannot be booked.
3. If the council checks drivers, the booking is refused with every reason when you are not on the register, your licence has expired or does not cover the vehicle's class, or you have not done the induction.
4. The booking goes into your Outlook calendar when the council has switched that on.

### Keys

When the key cabinet is connected, booking a vehicle authorises your PIN or card for its key for the time booked. Key out and key in are read back onto the booking every minute, and a key returned after the booking ends (and the grace period) is flagged late. When the cabinet is not connected, the fleet officer opens the booking under **Bookings and Keys** and records **Key issued** and **Key returned**.

### Run a sportsground season (venue officer)

1. Open **Sportsground Seasons** and press **New season**. Give the dates, when applications close, the seasonal fee category and the documents every club must send.
2. Tick the grounds in the season. For each, say how many teams it takes at once, whether it is lit, and the time it can be used until (the lights going off, or dusk for an unlit ground).
3. Press **Open to clubs**. Clubs apply in the app with their teams, age groups, training or matches, preferred grounds, days and start times.
4. When applications have closed, press **Close applications and allocate**.
5. On **Fixture Grid**, choose the day, press a team on the left, then the cell where it goes. A clash is listed above the grid and the team is outlined: more teams than the ground takes, a time past the lights or dusk, or an existing booking of the ground. Press an allocation to move or remove it.
6. Press **Issue the allocations as bookings**. Each allocation becomes a weekly seasonal booking for the season, approved, which raises its invoice. Each club is told.

### Close grounds for wet weather

On **Wet Weather**, tick the grounds, choose the day, give the reason and press **Close and tell the clubs**. Every booking on those grounds that day is cancelled with no cancellation fee, and each club is told by the app, email and SMS, as its contact has chosen.

### Book an internal room (any member of staff)

1. Open **My Workspace**, then **Book a Room**. Choose the time and how many people, and press **Find a room**.
2. Choose the layout and equipment you need and press **Book**.
3. Check in when you arrive, from My Workspace or the room's panel. A booking nobody checks in to is released after the room's set minutes, and you are told.

### Set up a room panel (venue officer)

1. On **Internal Rooms**, press **Panel address** on the room.
2. Open that address full screen on the tablet or panel outside the room. It shows whether the room is free ("Available until 2:00 pm") or in use, the next bookings, and **Check in** when a booking is due.
3. A new address replaces the old one at once.

### Lend library equipment

1. On **Library Loans & Membership**, then **Items to Lend**, add each item with how many there are, the loan period and how long it is held for collection.
2. Residents ask in the app. If one is free it is held for them; otherwise they join the waitlist.
3. On **Loans and Waitlists**, press **Hand over** when it is collected and **Returned** when it comes back. The next person waiting is offered it and told.

## Rules the system enforces

- With maintenance blocks switched on (they arrive off), a pool vehicle in the workshop cannot be booked, nor can one overdue for a service, or due for one before the booking ends.
- With the driver check on, a booking needs a current, verified licence of a class covering the vehicle's (a heavier class covers the lighter ones), and the induction where it is required.
- One pool vehicle, one room, one time: an overlapping booking is refused, whichever side it was made from.
- A season's allocations become bookings only through Venue Hire, at the season's fee category, so invoices and refunds follow Venue Hire's rules.
- A club sends its application only with every document the season asks for, and only while applications are open.
- A booking made in Outlook that overlaps one made here is not taken, and the room says so.
- Residents never see the council's internal rooms.
- Only the last four characters of a library member number are kept. A number that is not current is offered the guest rate.
- An item lent to members only needs a current member number.

## For administrators

- **Permissions.** Pool vehicle settings need the Plant and Fleet rates permission. Seasons, issuing allocations, rooms and panel addresses, and the library system need the Venue Hire configuration permission. Booking a room or a vehicle needs no permission.
- **Key cabinet.** Under **Pool Vehicle Drivers & Keys**, **Settings**: the key cabinet service address and its key, the site, and the minutes after a booking before a key is late. The connection speaks a simple service contract (authorise, withdraw, and read key events); KeyWatcher and Traka are reached through their integration services. **Test the key cabinet** proves it.
- **Outlook.** Pool vehicle and room bookings use the council's Microsoft Graph app registration (Email settings) and the Microsoft 365 calendar switch. Each room needs its room mailbox; a vehicle can have a resource mailbox.
- **Library system.** SIP2 (host, port, institution, and a sign in where the system needs one) or a REST lookup (address and key). Choose the member and guest fee categories and tick the library venues.

## Frequently asked questions

**Q: Can staff still book a pool vehicle without being on the register?**
A: Yes, until the fleet officer switches the driver check on. The register can be built first.

**Q: Why can a vehicle not be booked when it looks fine?**
A: Its service is overdue, or falls due before your booking ends, in Plant and Fleet. The reason is shown beside it.

**Q: What if the key cabinet is down?**
A: The booking is still made. The key authorisation is marked as not sent, with the reason, and the fleet officer can hand the key over by hand.

**Q: How does a club know its allocation?**
A: When the allocations are issued the club is told, and the seasonal bookings and invoice appear under Venue Bookings in the app.

**Q: Can two teams share a ground?**
A: Yes, as many as the ground takes at once in the season's settings. One more is flagged as a clash.

**Q: How quickly do Outlook bookings appear?**
A: Each room's Outlook calendar is read every minute. **Read Outlook now** reads it at once.

**Q: Does the panel show who booked the room?**
A: No. It shows the meeting's subject and times, never the organiser.

**Q: What happens to a library hold nobody collects?**
A: It is cancelled after the hold period and the item is offered to the next person waiting.

**Q: Does the council keep library member numbers?**
A: Only the last four characters, to show which card was used.
