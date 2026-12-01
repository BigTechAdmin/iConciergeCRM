# LGERP, switching modules off

Build `the-modules-a-council-runs-2026-10-02d`.

A council can now switch any module off, for its own staff and for its residents, from one screen that says what each choice costs before anything is saved. Administration, Modules.

---

## 1. What was there before, and what was not

The resident app already had thirteen switches. The staff app had none at all. There was no way for a council that does not hire out venues, or does not run a driving range, or is not ready to put rates in front of residents in year one, to say so: every officer saw every module, and the only lever was permissions, which answer a different question. Permission answers "may this officer". A switch answers "does this council run it at all", and a council that does not run venues has nobody who should see the Venues section, however senior.

There are now twenty-two staff switches and thirteen resident ones.

---

## 2. The warning you asked for

Switching one module off breaks others, and the person switching it off is an administrator who cannot be expected to know that a permit is a fee and a fee is a receipt. So every module names what it cannot work without, and the screen says what the switch will cost before it is saved.

Pressing Financials off does not switch it off. It says:

> **Switching Financials off also switches off 12 other modules**
> Rates, Waste Bookings, Venues and Fields, Permits and Approvals, Building and Planning, People and Payroll, Procurement, Apply for a Permit (resident app), Book a Venue (resident app), Waste Bookings (resident app), Waste Noticeboard (resident app), Rates (resident app).
> They cannot work without it. Nothing is deleted, and switching Financials back on returns all of them.

Then it offers "Switch off Financials and those 12" or "Leave it on".

Three things about that are deliberate.

**It is computed by the server, not by the screen.** The browser could work it out from a copy of the dependency graph, and then there would be two copies, and a warning worked out by different code than the rule it warns about is a warning that will one day be wrong. The one time it is wrong is the time somebody is relying on it. So the screen asks the server what the pending switches would do, through a call that writes nothing, and the number it shows is the number the server will act on. The suite proves it: what the warning promises is compared against what actually goes off, as a list, not as a count.

**It stays right as you keep going.** What Financials takes with it changes once Rates is already off, so it is recomputed on every press rather than read once when the screen loaded.

**There is no confirmation when nothing goes with it.** A dialog on a switch that costs nothing is a dialog people learn to press through without reading, which is how the ones that matter stop working.

---

## 3. What happens to a module that depended on one you switched off

It goes off, and it says why. Not "Off", which would send an administrator hunting for the switch that did it, but:

> Off, because Financials is off. Switch that back on first.

Its own switch is still on and still remembered, so switching Financials back on returns it exactly as it was. That is the difference between the warning and the guarantee: the warning is a courtesy, and this is the part that means a council can never end up running a half-wired product. An administrator who dismissed the warning, or a council whose switches were set before any of this existed, still gets a coherent system rather than a register filling up with records nothing can process.

---

## 4. Off means off, not hidden

The menu stops offering a module that is switched off, in all three places that offer one: the left menu, the Home tab strip and the search box. That is presentation, and presentation is not a control. An officer with a bookmark, an old tab open since this morning, a saved report pointing into the module, or curl, is not bound by what a menu draws.

So the switch is enforced in the authorisation guard, which is the one place every staff request already passes through, keyed on the same permission module that already governs every route the module owns. Any other key space would leave routes that fell through the mapping answering happily inside a module the council believes it has turned off.

The refusal names the module and says what to do:

> Permits and Approvals is switched off for this council. An administrator can switch it back on under Administration, Modules.

Not "Forbidden", which on a screen that worked yesterday reads as a broken product rather than as a decision somebody made.

**Nothing is deleted.** The records stay exactly where they were, the module stops being offered and stops answering, and switching it back on returns everything. The screen says this in as many words, because an administrator who thinks a switch might destroy a register will never touch it, and one who thinks it only hides a menu entry will switch something off mid-morning and wonder why the counter has stopped.

---

## 5. The two apps cannot disagree

A resident front door onto a module the council has switched off for its own staff is a door into an empty room: a permit lodged where nobody can open it, a venue booking the counter cannot take. So each resident module names the staff module it is a front door to, and switching the staff one off closes the resident one, with nobody having to remember to.

It does not work the other way round, on purpose. A council can run venues at the counter and keep them off the app, which is how most councils will start.

**Two things are deliberately exempt.** Customers cannot be switched off at all, because everything else is attached to it. Administration cannot be switched off either, and must never be, because the switch screen is itself an administration screen: a council that switched it off could never switch anything back on. My Account is switchable but only takes the tile off a resident's home screen, leaving the endpoints behind it open, because somebody whose rates notices are going to an address they left two years ago has to be able to fix that whatever a council has done to its app menu.

---

## 6. Where the switches live now

Both sets are on **Administration, Modules**. The resident ones moved there from Administration, Resident App, which now holds only the install-versus-browser figures that are genuinely about the app, and a line saying where the switches went. Deciding to switch a module off for residents while leaving it on for the counter is a decision best made looking at both columns at once.

That move also deleted a maintenance tax. The resident switches used to be a hand-written list in the staff app, a matching list in the resident app's home screen and a third in its drawer, with a test suite whose entire job was to catch somebody adding a key to two of the three. There is now one catalogue, in the API, and the screen draws whatever it is handed. It cannot drift from the server because it has nothing to drift from.

---

## 7. What was checked

**A new suite, `db/moduleswitchtest.js`, 30 checks.** The catalogue is coherent (every dependency names a module that exists, nothing depends on itself round a chain); every permission module the API actually uses has a switch a council can reach, and every module in the staff menu resolves to one, which is the ratchet that matters because a new module arriving without a switch would be silently unswitchable; the warning's list is compared against what actually goes off; a switched-off route refuses with a message naming the module; the preview changes nothing; the resident app follows the staff switch; and a switch key this build does not recognise survives a save rather than being quietly dropped, which would turn it back on with nobody told.

**Driven in a browser, 21 checks.** The screen, the warning before anything is saved, "Leave it on", the dependent saying which module is holding it off, the save, the module leaving the left menu without a reload, the API refusing it directly, and everything coming back when it is switched on again.

**Two ratchets added** to the staff navigation suite: all three places that offer a module ask whether the council runs it, and the switch screen is itself reachable from the menu.

**One collision the gate found, and it was right.** Marking My Account as always-on broke a check in the resident portal suite that exists to protect exactly the behaviour described above. The catalogue was wrong, not the test.

Gate green: **83 suites, 0 failures.** Screenshots of the screen and of the warning are in `mockups/modules.png` and `mockups/modules-warning.png` inside the zip.

When you unzip it, `http://localhost:3000/health` should say `the-modules-a-council-runs-2026-10-02d`. If it says anything else, the old server window is still running: close it fully before restarting.

---

## 8. What is still on the register

Nothing on the remaining-checks register was closed by this work, and it is worth being plain about which of them are mine to close.

Closeable here, offline: the 119 untested writes on the route ratchet, the staff app's muted grey, the snake case and camel case inconsistency, the five resident screens never measured for accessibility, and whether the accessibility report is still true of the current build.

**The staff grey is the one I would take next**, and it is more interesting than the register entry makes it sound. The brand screen already refuses a colour whose derived tints make the shared grey unreadable, so the shipped teal is safe. The gap is that the grey is a fixed value while the tints are derived from the council's own colour, so a council with a very dark brand is relying on that refusal rather than on the grey following its brand down. Deriving the grey alongside the tints closes the class rather than the instance, and it touches a token used in roughly nineteen hundred places, so it is its own piece of work rather than something to fold into this one.

The rest of the register is unchanged: the Windows items need a Windows machine, the handset items need a handset, the Content Manager and EDRMS items need a third party, and the review, penetration test, screen reader and usability items need somebody who is not me.
