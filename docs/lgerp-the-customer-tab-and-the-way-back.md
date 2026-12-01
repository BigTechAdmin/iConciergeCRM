# LGERP, the customer tab and the way back

Build `the-customer-tab-and-the-way-back-2026-10-06a`.

Two screens, and underneath them the same fault: a control built for the officer, left sitting on the surface that exists to show what somebody else sees.

---

## 1. The External (customer) tab was showing the council's filing decisions

The knowledge base article has two tabs, and they are not two layouts of one article. Internal (staff) is the officer's view of a council record. External (customer) is what the article looks like to the customer, and it is what an officer reads down before pressing "Email to customer".

The records classification and disposal panel was drawn on both. So under a heading that says **External (customer)** sat a retention class, a disposal authority, the trigger event the retention runs from and a link to Records Mapping. The whole records file came with it: the "Filed under" column, the classification filter, and the actions that change where a document is filed.

None of that is anything a customer is shown, and presenting it as though it were is the kind of wrong an officer then acts on, either by worrying about what the resident can see or by assuming the resident has been told something they have not.

**The documents, which genuinely are the customer's business, were the half that was missing.** A customer told "the form is attached" has to be able to see the form, and the only list on that tab was a records file with internal documents mixed into it.

### What the external tab shows now

A single clear list, **Documents the customer can open**, with the file name, its size and a link, and nothing filed, classified or actionable around it.

It is chosen by the **same shareable flag "Email to customer" attaches**, so the preview cannot disagree with what actually gets sent. A preview that shows a document the email would not attach is worse than no preview at all.

And it says what it is not showing. If two documents on the article are marked internal, it says so in a line, because an officer who cannot see that will tell a resident to open something that was never sent to them. It names the **count and not the filenames** — a filename is often the most revealing thing about an internal document, and this is the customer-facing half of the screen. The internal tab lists them in full, which is where that belongs.

When nothing on the article is shareable it says the customer receives the words above and no documents, rather than drawing an empty space that could mean either.

---

## 2. The navigation plan had one way out and it was a one-way door

"Open in Google Maps" was the only way to take the run off that screen, and it opens a **new browser tab on somebody else's website with no history behind it**. The browser's Back button does nothing in a tab like that, and nothing on the page said LGERP was still sitting in the tab underneath. That is what being stranded feels like, and it is a dead end even though technically nothing is broken.

It is worse on the machine you found it on. The map above it had already failed to load, because LGERP draws maps from OpenStreetMap over the internet and a council machine behind a proxy cannot reach it. So on that machine the one way out of the screen was also the one that could not work.

### What a driver actually needs

**Print run sheet** is now the first thing offered. It prints the numbered run, the reference and address for each stop, the leg distances and a blank **Collected** column for the crew to tick off. It needs no internet, and it leaves the product open behind it. That is what gets carried in a truck.

**Copy the run** puts the whole run on the clipboard for somebody who wants it in a phone's own maps app. It never leaves the page, so there is nothing to come back from.

**Open in Google Maps** is still there, because a crew that wants turn-by-turn should have it. What has changed is that it no longer surprises anybody:

- the button says **"Open in Google Maps (new tab)"**,
- a line under the run says it opens a separate tab, that you come back by closing that tab or clicking this one, and that **the Back button will not work there because the new tab has nothing behind it**,
- it says it needs internet access, and **when this machine has just failed to reach the map provider it says that too**, so you are not sent to a page that cannot load,
- and it says the stops' coordinates are sent to Google. That is one line, it is true, and it is the sentence a records officer would want to have been given. Whether a council is content with resident addresses going to Google is a decision for the council, and it is now a decision they can make.

A blocked pop-up on the print window is said on the screen rather than in an alert box, which a screen reader never sees.

### And one print window, not two

The printable sheet was built privately inside the venue bookings screen. Rather than copy it, it has moved to the shared kit and both screens call it. Two print windows is two answers to "did the pop-up get blocked", and the second copy is always the one that forgets to say so.

---

## 3. What was checked

Gate green: **90 suites, 0 failures.**

- **17 new static checks** in `db/staffnavtest.js`, now 158. They hold the records file and the labelled attachment list to the internal branch by position rather than by presence, prove the external list reads the same flag the email attaches, prove the held-back count is named while the filenames are not, and hold every sentence on the navigation hand-off, including that only one print window exists in the whole app.
- Re-run green alongside: Knowledge Base 40, Waste Bookings 134, Venue Hire 289, map-offline 26.
- These are static because neither fault could fail anything. Both screens render perfectly, which is exactly why nobody found them until somebody opened them.

When you unzip it, `http://localhost:3000/health` should say `the-customer-tab-and-the-way-back-2026-10-06a`. If it says anything else the old server window is still running: close it fully before restarting.
