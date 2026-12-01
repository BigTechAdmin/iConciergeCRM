# Waste Bookings: user manual

The Waste Bookings module handles bulky waste and other booked collections, and the council's regular kerbside bin service. Customer service officers take bookings for residents and manage the collection calendar, waste officers plan each day's run for the crew, and residents can book through the resident app. The module also runs the iWasteless noticeboard, where residents offer usable items to neighbours before collection, and the **Which Bin? Guide** that tells people how to dispose of an item.

## Getting there

Open **Waste Bookings** in the left-hand menu. It contains:

- **Dashboard**: bookings received, pending, lodged by customer, on iWasteless, weekly volume, who lodged them and a breakdown by type.
- **Kerbside Collections**: bins, services, rounds, which properties are on which round, and published changes such as public holidays.
- **Bookings**: the booking register.
- **Today's Collections**: the collections for a chosen day, with the run sheet.
- **Future Collections**: pending collections grouped by day.
- **Booking Calendar**: current and available bookings for each collection day.
- **Annual Parameters**: which weekdays are collection days and how many pickups each allows.
- **iWasteless Noticeboard**: items residents are giving away.
- **Which Bin? Guide**: the A to Z disposal guide.
- **Collection Slots**: dated collection days with a capacity for each zone or run.
- **Booking Types**: the kinds of collection a resident can book.
- **Collection Zones** (under **Setup and Maintenance**): the council's collection zones, the day each runs and where its cycle starts.

## Everyday tasks

### Take a waste booking

1. Choose **Waste Bookings > Bookings** and press **New booking** (or **Book a Waste Collection** from the dashboard or a customer's record).
2. Choose the **Booking type**.
3. Search the customer by name, ID, email or mobile. Pick one of their linked properties, or press **use a different address** and search for it.
4. Check the entitlement message. It tells you how many free collections remain for that address this financial year, or that a fee will be raised.
5. List the **Items being disposed of** and how many of each, using **+ Add item** for more.
6. Tick **Oversized collection, needs special handling** if the items need a larger truck or two people.
7. Choose the **Collection day** (only days with capacity are offered) or a slot.
8. Optionally tick **Offer these items on the iWasteless noticeboard** and add a **Photo of the items**.
9. Add **Notes for the crew** and press **Create booking**. The customer is notified.

### Find and open a booking

1. Choose **Waste Bookings > Bookings**.
2. Use the **Filter…** boxes under **Reference**, **Type**, **Address**, **Collection** or **Status**.
3. Choose **View** to open it, or **Edit booking** to change it.

### Change the date or cancel a booking

1. Open the booking.
2. To move it, press **Change date**, choose the **New collection date** and press **Save new date**.
3. To cancel it, press **Cancel booking** and confirm with **Cancel the booking**.
4. After the change cut-off, the booking shows that changes have closed. Staff can still use **Cancel booking (override)** or change the date with an override.

### Add comments and log communications

1. Open the booking.
2. Under **Comments**, type in **Add a comment…**. Tick **Visible to the customer** if they should see it, then press **Add comment**.
3. Under **Communications**, choose how it happened and its direction (**Inbound** or **Outbound**), enter a **Subject / note** and press **Log**.
4. **History** shows every change to the booking.

### Plan and complete the day's collections

1. Choose **Waste Bookings > Today's Collections** and choose the **Collection day**.
2. Press **Navigation Plan** to see the stops in order from the depot with the approximate distance. From there you can **Copy the run**, **Print run sheet** or **Open in Google Maps (new tab)**.
3. Press **Excel (CSV)** to download the day's list.
4. When the crew returns, tick the collections done and press **Complete selected**, or open a single booking and press **Mark collected**.

### See what is coming up

1. **Future Collections** lists pending collections grouped by day, including those **Awaiting a collection date**.
2. **Booking Calendar** shows **Current Bookings** and **Available Bookings** for each collection day between the dates you choose.

### Manage the iWasteless noticeboard

1. Choose **Waste Bookings > iWasteless Noticeboard**.
2. Under **Show**, choose **Available now** or **All listings (history)**.
3. Press **Mark claimed** when a neighbour takes an item, or **Remove** to take a listing down.

### Look up how to dispose of an item

1. Choose **Waste Bookings > Which Bin? Guide**.
2. Type in **Search an item…** (for example fridge, batteries or glass).
3. To add or change an entry, press **New guide entry** or **Edit**, enter the **Item**, **Also known as (synonyms)**, **Disposal method** and **Instructions**, tick **This item needs a booking (not a kerbside bin)** if it applies, and press **Save**.

### Publish a change to kerbside collections

1. Choose **Waste Bookings > Kerbside Collections** and go to section **5. Christmas, Anzac Day and the flooded rounds**.
2. Press **Work out the public holidays** to see the changes the holiday list suggests, then **Publish these**.
3. Or press **Publish a change**, choose the round and bins, enter **The day it was due** and **The day it moves to** (leave it empty if there is no collection at all), and a **Reason** residents will read, such as "Anzac Day". Press **Publish**.

## Rules the system enforces

- A booking needs a booking type, and any required questions on that type must be answered.
- A booking type can limit how many items one booking may hold.
- A collection day that is full cannot be chosen. Days that are not collection days are not offered.
- Each address has a number of free collections per financial year for each booking type. Once used, an over-limit fee is raised, and an accounts receivable invoice is created.
- Residents cannot change or cancel a booking after the cut-off before collection. Staff can override.
- Collected or already cancelled bookings cannot be cancelled or rescheduled.
- A comment needs text.
- A published kerbside change needs the date it was due and a reason. The new date cannot be the same day. Only one change can be published for the same date and bins.
- Setting up bins, services, rounds, which properties are on which round, and booking types needs administration access. Publishing collection changes needs edit access to Waste Bookings.
- A booking type with live collection slots cannot be deleted. Switch the slots off first, or untick **Active (offered to residents)** to withdraw it without deleting anything.

## For administrators

- **Booking Types**: press **New type** and enter the **Name**, **Description**, **Keywords for AI intake (comma-separated)**, **Free collections / year**, **Over-limit fee ($)**, **Over-limit fee attracts GST**, whether to **Offer the iWasteless reuse noticeboard for this type**, **Active (offered to residents)** and any **Custom intake fields** (with **+ Add field**).
- **Collection Slots**: press **New slot** to add a dated collection day for a **Zone / run** with a **Capacity**.
- **Annual Parameters**: press **+ Add calendar year**, then tick the weekdays that are collection days and set the **Max pickups** for each. Set the **Change / cancellation cut-off** (close changes this many hours before the collection day). Under **Scheduled kerbside clean-ups**, set how many clean-up dates each property has in the year (four unless changed, up to twelve).
- **Kerbside Collections**:
  - **1. The bins**: **Add a bin** with its **Name, in full**, **Short name**, **Lid colour**, **Lid colour in words**, **What goes in it** and **What must not**.
  - **2. The services**: **Add a service**, then add each bin with **How often**, **Which week** and an optional **Day**.
  - **3. Collection zones** (also opened from **Setup and Maintenance > Collection Zones**): **Add a collection zone** with its day and **The week the cycle starts from**.
  - **4. Who is on what**: press **Bulk update collection zones**. Choose the properties (a street, whole or between two house numbers, one side or both; a suburb; or an area on the map), press **Count them**, tick **Collection zone and service**, choose them and press **Apply**. One property can be changed on its **Waste & Parking** section.
- **Each bin's day and frequency**: on **2. The services**, each bin has **How often** (weekly, fortnightly, every four weeks) and, if it differs from the zone's day, its own **Day**. A property's Waste & Parking section shows each bin's next collection, day and frequency.
- In **Users & Roles**, the **Waste Bookings** row sets each role's level.

## Frequently asked questions

**Q:** How many free bulky waste collections does a household get?
A: It depends on the booking type, set under **Booking Types** as **Free collections / year**. The booking form shows how many remain for that address this financial year.

**Q:** What happens when a household has used all its free collections?
A: The booking can still be made. The over-limit fee is raised and an accounts receivable invoice is created.

**Q:** Why can't I pick a particular day?
A: It is either not a collection day in **Annual Parameters**, or it is already full.

**Q:** A resident wants to cancel the day before. Can they?
A: Not through the app once changes have closed. Staff can cancel with **Cancel booking (override)**.

**Q:** How does the crew know the order to collect in?
A: Press **Navigation Plan** on **Today's Collections**. It orders the stops from the depot and lets you print a run sheet or open the route in Google Maps.

**Q:** Does printing the run sheet mark the collections as done?
A: No. You must tick them and press **Complete selected**, or **Mark collected** on each booking. That is what updates the resident's booking.

**Q:** What does "Oversized" mean on the run sheet?
A: The booking was flagged as needing special handling, for example items too large for a standard truck.

**Q:** What is shown publicly on the iWasteless noticeboard?
A: The kerbside address, a description of the items, the photo if one was added, and the collection date. Residents opt in when they book.

**Q:** Bins are not being collected on Anzac Day. How do residents find out?
A: Publish a change on **Kerbside Collections**. Residents see the reason and the new day in the app.

**Q:** Can I delete a booking type we no longer offer?
A: Only if nothing live uses it. It is usually better to untick **Active (offered to residents)**.

## Related

- [Customers](customers.md)
- [Properties, Streets and Suburbs](property.md)
- [Service Requests](requests.md)
- [Rates](rates.md)
