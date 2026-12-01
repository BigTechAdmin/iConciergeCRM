# LGERP, the board and the withdrawal

Build `the-board-and-the-withdrawal-2026-10-02a`.

Four things: a resident can withdraw their own permit application, an officer can refund a permit payment, lodging a permit with a fee goes straight to paying for it, and the Service Requests dashboard has been rebuilt to your design with every figure coming from the register and every element opening what it names.

---

## 1. Withdrawing a permit application

**The line is the issue of the permit, not the payment.** An application, right up to and including one the council has approved but not yet issued, is a request the applicant is entitled to take back: they decided not to do the works. Once it has been issued it is a live permission, policed against, possibly with conditions, an inspection booked or a bond held, and handing that back is a council action. An issued permit says so and says what to do instead.

**A paid fee does not block it**, which is the deliberate difference from the edit window. Somebody who has paid and then finds they do not need the permit is in the situation where withdrawing matters most, and a product that refuses them sends them to the telephone at exactly that moment.

The money is not quietly kept, and it is not quietly reversed either. Before the resident confirms, the screen names the amount they have paid and says the council will arrange the refund. The permit's history records the withdrawal, in the applicant's own words where they gave a reason, with the amount waiting to be refunded on it, so the officer who opens it is not left to notice a payment sitting on a cancelled permit.

It becomes a cancelled permit, which is the status the register already has for "this is not going ahead", so everything downstream behaves: the fee stops being collectable, it drops out of the open work, and it keeps its number and its file. The history is what says the applicant did it rather than the council, because "cancelled" on its own does not.

---

## 2. Refunding a permit payment

There was no way to give a permit payment back. That is the half of a money path that only becomes visible when somebody asks for their money back, and a resident who can now withdraw a permit they have paid for will.

The refund itself runs through the same service every other module refunds through, so the reversing journal, the row lock that stops two officers refunding one receipt twice, the "already refunded" guard and the receipt number are all the ones venue hire uses. Nothing about money is re-implemented for permits.

What the permit route adds is **what a refund means for the fee**. A refund of the whole payment reopens the fees that payment settled: the permit owes again, the register shows it owing, and the resident can pay it again. A part refund does not, and that is deliberate rather than an omission: a permit fee is paid in full, so a part refund is the council returning some of a settled fee rather than a fee becoming half unpaid, and marking it unpaid would make the permit demand the whole fee a second time.

**One defect found by its own assertion, before it shipped.** Refunding $20 of a $120 fee and then the remaining $100 had returned every cent, and the permit still showed as paid, because neither call looked like the whole payment on its own. The test is now whether the payment is fully refunded rather than whether this call returned all of it.

The officer's panel offers "Refund $120.00", states what can still be returned, takes an amount and a reason, and says afterwards whether the fee went back to outstanding or stayed receipted. On a withdrawn permit with money on it, the panel says so first.

---

## 3. Lodging a permit goes straight to paying for it

Lodging used to drop the resident back on the list they started from. If the permit carried a fee they then had to work out for themselves that they were not finished: find the application they had just made, open it, and press Pay. Every other money path in the app lands on the payment.

**What is owing is asked, not guessed.** The type's catalogue fee is not always the fee: it comes from the adopted schedule for the current financial year, so a type showing nothing can still raise a charge. The server already works that out for the Pay screen, so it is asked and the answer decides where the resident lands. A permit with nothing to pay lands on the permit itself, because a payment screen that says "nothing to pay" is a dead end at the end of a form.

---

## 4. The Service Requests dashboard

Rebuilt to your design: five tiles with how each moved against the previous period of the same length, the volume chart, open requests by age, the five most overdue, the status ring, the category and team breakdowns, and the shortcut row.

**Every figure is the register's.** The tiles, the bands, the bars, the ring and the table all come from one pass over one table. Every tile opens the list it counts, and the list and the counter are the same rule written once, so pressing a tile showing 12 and finding 9 is not a state this can reach. Two new list scopes were added for the two new tiles. The five overdue rows open **that request**, not the list it sits in.

**Six filters, and all six scope the whole board**: period, date range, team, officer, category and division. They sit above everything they scope rather than inside the volume card, which is where your design draws three of them and the one place they must not be: a control inside one card that silently repaints the tiles above it reads as belonging to that card. The filter box applies as you type and says what it matched, or that it matched nothing.

**One thing in the design was read rather than copied.** The status ring in the mockup shows Open, In Progress, Completed and Overdue as four slices adding to 137% of a total they do not add up to. Overdue is not a status in this register and could not be: it is a property of open work, and both of the first two slices can be overdue. Drawn as a fourth slice it would double-count those requests and the ring would be a lie about a register somebody is making decisions from. So the ring is the three states that partition the register exactly, and overdue is drawn underneath as what it is, a marked share of the open work, still one press from its list.

**The trend now covers the period the board is showing.** It was six months always, which became a contradiction the moment the period selector arrived: a dashboard headed "Last 12 months" drawing six months of line.

---

## 5. What the gate caught in my own work

Worth reading, because all four were mine and the suites found them rather than you.

**The volume chart lost its table view.** A line chart cannot be read by a screen reader, cannot be read at all by somebody who cannot see it, and cannot be pasted into an email. The staff navigation suite requires the chart and its table twin in the same card, and the rebuild dropped it. Restored.

**Three filters were inside the volume card**, which is the exact failure a previous pass fixed and wrote down: picking an officer silently repaints the five tiles above. The suite caught it. They are above the tiles now.

**A colour was typed in rather than taken from the validated palette.** The design draws the Completed slice grey; a hex beside a validated set has been through none of the checks the set has.

**A search box that only worked on Enter.** A key nobody is told to press is a box that does nothing. It is debounced at 300 milliseconds like the rest of the product, and labelled "Filter by" rather than "Search", because it scopes the board and does not search the register.

**Two assertions were restated rather than the product changed**, and both deserve naming because weakening a check to make a change pass is the easiest dishonest move available here.

The first required a validated single-hue ramp on this board's ordered bands. That was right while they were a sequential colour encoding; they are a bar list now, where the bar length carries the magnitude and the colour carries nothing, so one flat palette hue is the honest encoding and a ramp would be decoration. The check now asks the rule underneath, which is that an ordered set is never drawn as a set of categorical identities and never borrows the status tokens. The validated ramp stays in the kit with its validator run recorded, because the next person who needs one should re-use it rather than re-derive it. I could not run the validator myself in this environment, which is the reason I did not add a four-step ramp and claim one.

The second named the specific component the filter used to be. It asks the thing it meant now: the controls that re-scope the board are above the tiles and not inside a card. It caught the regression either way.

---

## 6. Suites and packaging

Gate green. New assertions: the withdrawal window in both directions and the money left waiting, the refund in both directions including the part-then-rest case that found the defect, the dashboard's tiles against the lists they open, and the breakdowns against the totals they claim to divide. Two new gate pass mutations, each watched failing first: widening the withdrawal window to an issued permit, and a refund that leaves the fee paid. Both caught.

The route ratchet moved down one, from 236 to 235, because a lookup the dashboard now uses is covered.

Driven in a browser: the rebuilt dashboard 33 checks, every tile, every filter and a named overdue row; lodging, paying and withdrawing 7 checks.

A screenshot of the rebuilt board is in `mockups/sr-dashboard.png` inside the zip.

When you unzip it, `http://localhost:3000/health` should say `the-board-and-the-withdrawal-2026-10-02a`. If it says anything else the old server window is still running: close it fully before restarting.

---

## 7. One thing I did not do

The top navigation in your image (Service Requests, Customers, Councillor Requests, Waste Bookings, Venue Hire, Parking Permits, Accounts and Payments, Assets, Building and Planning, Community, Reports) is the app's own tab strip and it is close to that already, but not identical: this council's strip is built from the modules it has switched on, and it says "Permits and Approvals" where yours says "Parking Permits". I have left it alone, because changing it means changing what every module is called everywhere rather than restyling one screen. Tell me if you want the names and the order changed and I will do that as its own piece of work.
