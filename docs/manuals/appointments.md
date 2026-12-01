# Concierge: user manual

Concierge is your council's appointment diary. It lets residents book time with a named person, such as the Mayor, a councillor or a senior officer, and lets staff book, confirm, check in and check out those appointments. Residents book through the resident app under Concierge, and customer service and executive support staff can also book on a resident's behalf from this module or from the customer record.

## Getting there

Open **Concierge** in the left-hand menu. It has three entries:

- **Customer Appointments**: the list of appointments, with status filter buttons across the top.
- **Appointments Calendar**: a month view of appointments, with search, a host filter and a status filter.
- **Manage Hosts**: the people appointments can be booked with, and when each of them can be seen.

## Everyday tasks

### Book an appointment for a resident

1. Open **Customer Appointments** and press **Create an Appointment**. You can also press **+ Add** on a day in **Appointments Calendar**, or use the book appointment action on a customer's record.
2. Under **Customer**, search by name, ID, email or mobile and pick the resident.
3. Under **With**, choose the host.
4. Choose the **Start date**. A panel shows the host's free times for that day, with taken times struck through. Press a free time to fill in **Start** and **End**, or choose them from the lists yourself.
5. Enter a **Subject** (for example "Meet the Mayor about the community grant"), a **Location** and any **Notes**.
6. Press **Create**. The appointment gets a reference number and the status **Pending confirmation**, and the resident is told it has been booked.

### Book over a clash

1. If the time you chose overlaps another appointment with the same host, the system tells you which appointment it clashes with.
2. Choose another time, or, if you really mean to double book (for example a walk-in), press **Book anyway (override clash)**.

### Confirm an appointment

1. In **Customer Appointments**, find the appointment. Use the **Pending** filter to see those waiting.
2. Open the row menu and choose **Confirm**.
3. The status becomes **Confirmed** and the resident is sent a confirmation, by email with a calendar invite where they have an email address.

### Check a resident in and out

1. When the resident arrives, open the row menu and choose **Check in**. This is available for **Pending confirmation** and **Confirmed** appointments.
2. When the appointment finishes, choose **Check out**. This is available once the resident is **Checked in**.

### Record a no show

1. Open the row menu on a **Pending confirmation** or **Confirmed** appointment.
2. Choose **No show**.

### Change an appointment

1. Open the row menu and choose **Edit**.
2. Change the host, date, times, subject, location or notes.
3. Press **Save changes**. If you moved the time, the resident is told it has moved.

### Cancel an appointment

1. Open the row menu and choose **Cancel**.
2. In **Cancel this appointment?**, type a **Reason (optional)**. Whatever you type here is the reason the resident is given.
3. Press **Cancel the appointment**, or **Keep it** to back out. The time goes back into the host's availability.

### Look at an appointment

1. Open the row menu and choose **View**.
2. The appointment shows the customer, host, subject, times, location, notes, status and, for a cancelled appointment, the **Cancel reason**.

### Use the calendar

1. Open **Appointments Calendar** and choose **Day**, **Week**, **Month** or **Agenda**.
2. **Agenda** lists appointments day by day. Choose **Upcoming** (the next 60 days), **Past** (the last 60 days, most recent first), **Past and upcoming**, or **A month** (move with **← Prev** and **Next →**, or press **Today**).
3. Narrow the view with **Search customer, host or subject…**, the host filter (**All hosts** or one person) and the status filter (**Active only** or **All statuses**).
4. Press **+ Add** on a day to book a new appointment on that day.

When you confirm an appointment, the customer's confirmation email carries a calendar invite (an .ics file) that adds the appointment, with a reminder the day before, to Outlook, Google or Apple Calendar.

## Rules the system enforces

- An appointment must have a customer, a host, a start and an end, and the end must be after the start.
- A booking that clashes with another appointment for the same host is stopped unless you choose **Book anyway (override clash)**.
- Appointment statuses are **Pending confirmation**, **Confirmed**, **Checked in**, **Checked out**, **Cancelled** and **No show**.
- The row menu only offers the next valid step for each appointment: **Confirm** only while pending, **Check in** and **No show** only while pending or confirmed, **Check out** only after check in.
- Appointments that are checked out or cancelled can no longer be edited or cancelled.
- The resident is notified when an appointment is booked by staff, moved, confirmed or cancelled.
- The resident app only offers, and only accepts, times inside each host's availability, at least the host's notice period ahead, and not already taken.
- A host who has any appointments on record cannot be deleted. Untick **Available for booking** instead so their history is kept.
- Officers without edit permission can see appointments but cannot book, change or move them through their statuses.
- The **Customer Appointments** list shows the 1,000 appointments furthest ahead. For a particular day or month use the calendar, and for one resident's history open their customer record.

## For administrators

Hosts are set up under **Manage Hosts**.

1. Press **+ Add host** (or **Edit** on an existing host).
2. Enter the **Name** (for example "Mayor", or a councillor or officer name) and **Title / office** (for example "Office of the Mayor").
3. Set the **Sort order**. Lower numbers appear first in the host list when booking, and hosts with the same number are listed alphabetically.
4. Tick **Available for booking** to offer the host.
5. Under **When they can be seen**, tick the **Days**, and set **From**, **To**, **Slot length (min)** and **Notice (hours)**. These are the only times the resident app will offer or accept.
6. To have the host's appointments appear in their Outlook calendar, enter their Microsoft 365 email address under **Outlook calendar**. This only takes effect once calendars are turned on under **Administration > GIS Integration > Microsoft 365 calendars and SharePoint**.
7. Press **Save**.

Each appointment then goes into that calendar when it is booked, moves when it is moved, and is taken out when it is cancelled or marked as a no show. The calendar entry shows the subject, the time, the place and the appointment number, never who it is with or the notes. An entry deleted in Outlook is put back the next time the appointment is saved.

To retire a host, untick **Available for booking**. **Delete host** only works for a host with no appointments on record.

Permissions: viewing Concierge and editing appointments are separate permissions.

## Frequently asked questions

**Q:** A resident says the app shows no times for the Mayor on a certain day. Why?
A: The day may not be one of the host's available days, it may be inside the host's notice period, or every slot may already be taken. Check the host under **Manage Hosts**.

**Q:** Can I book someone in outside the host's normal hours?
A: Staff can choose any start and end time when booking. The availability window only limits what the resident app offers.

**Q:** I need to fit in a walk-in at a time that is already booked. Is that possible?
A: Yes. The system warns you about the clash, and you can press **Book anyway (override clash)**.

**Q:** Does the resident get told when I confirm?
A: Yes. They receive a confirmation, by email with a calendar invite when they have an email address on file.

**Q:** Does the resident see my cancellation reason?
A: Yes. Whatever you type in **Reason (optional)** is the reason they are given, so write it with that in mind.

**Q:** Why can't I edit an appointment from last week?
A: It has probably been checked out or cancelled. Those appointments are finished and are kept as they are.

**Q:** Why can't I delete a councillor who has left?
A: They have appointments on record. Untick **Available for booking** to stop new bookings while keeping their history.

**Q:** How do I put the Mayor at the top of the host list?
A: Give the Mayor a lower **Sort order** than the other hosts, for example 10.

**Q:** I can't find an appointment from a long time ago in the list. Where is it?
A: The list shows the 1,000 appointments furthest ahead. Use **Appointments Calendar** for a specific month, or open the resident's customer record.

## Related

- [Council Meetings](governance.md)
- [Community Engagement](community.md)
- [Knowledge Base](kb.md)
- [People and Payroll](people.md)
