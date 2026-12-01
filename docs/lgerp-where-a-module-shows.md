# LGERP, where a module shows and whose application it is

Build `where-a-module-shows-and-whose-application-2026-10-04b`, content identity `d2bb32b46adf`, 1,807 files.

Three things in this one: a council can now choose where each resident module appears, the five resident screens the accessibility report had never measured have been measured, and the development application tracking screen's privacy is held by the property register rather than by a reference number.

---

## 1. Where a module appears, which is not whether it is on

Under Administration, Modules, every resident module now carries two tick boxes: **On the home screen** and **In the menu**. A council that wants Rates on the home screen and the noticeboard only in the menu can have that, without switching anything off.

**It is presentation and nothing else, and the code is arranged so it stays that way.** The app is told two separate maps. `modules` is access and is enforced on the server; `placement` is layout and is read only by the home screen and the drawer. Folding them into one map would make "not on the home screen" and "switched off" the same fact, and the first one must never close a door. A module taken off the home screen still answers from the menu, from a notification and from a deep link, and the suite asserts exactly that by calling the endpoints behind a module that has just been taken off the tiles.

**A module in neither place is refused, in words, on its own row.** Unticking the last one would leave something that is On and that nobody can reach, which looks exactly like being off except that the switch still says On. "Off" is a decision with a warning attached that says what it costs; being quietly unreachable is that decision without the warning. The refusal now prints next to the tick boxes rather than at the top of the page, because the resident list is fourteen cards long and a message several screens above where somebody is looking is the same as no message.

**A council that has set nothing gets both places.** That default is the right way round for one reason: a council upgrading into this feature has an empty placement map, and the wrong default is an empty home screen on the morning after an upgrade.

### The thing that was wrong and would have bitten somebody

The switch screen and the resident app were calling the same module two different names. The catalogue describes a service and the app titles a tile, and they had drifted:

| The switch said | The resident sees |
|---|---|
| Report a Problem | Service Requests |
| Apply for a Permit | Permits |
| Book a Venue | Venue Bookings |
| Waste Noticeboard | iWasteless Noticeboard |
| Rates | My Rates |
| Book an Appointment | Concierge |
| Have Your Say | Community Consultations |

Harmless until somebody has to act on it. An administrator asked to take **Concierge** off the home screen would not find a row called that, and one switching off **Have Your Say** could not tell which of fourteen tiles was about to disappear. Each row now prints the name on the resident's own phone beside its own, and `db/residentmoduletest.js` checks the two against the home screen itself, so a tile renamed next year is caught here rather than by an administrator switching off the wrong module and hearing about it from a resident.

---

## 2. The five resident screens that had never been measured

They have been, and two councillor screens went with them because they are reached the same way. Seven screen states: sign-in, Notification Settings, the new service request flow, My Rates, Pay my rates, the councillor voting history and the interests register.

**0 axe violating nodes, 0 focusable controls with no accessible name, 0 targets under 24 by 24 pixels.**

The method is written out in `ACCESSIBILITY.md` §1.6 and is deliberately narrower than that report's own. axe-core 4.13.0 restricted to the WCAG A and AA tag sets, with best-practice rules excluded because they are advice rather than conformance failures and including them would overstate the position. Driven against the **shipped bundle** rather than a development server, because that is what a council runs and this project has had the source and the bundle disagree before. And a **fresh browser context for every screen**: React Navigation keeps earlier screens mounted and persists its state across a reload, so a second screen measured in the same context audits whatever the first one left on the stack, which is how a driver like this quietly measures nothing and reports it as clean.

### One real defect, on the screen it mattered most on

Notification Settings carries thirteen switches in a column. react-native-web draws a `<Switch>` at **40 by 20 CSS pixels**, and 20 is under the 24 that WCAG 2.2 AA asks of a target. That is the screen somebody opens precisely because they are struggling with how much the council is sending them, and every control on it was short.

Fixed in one shared style. The suite now asserts both that the style is still exported **and that every `<Switch>` in the app wears it**, because a style nobody applies is not a fix, and it walks the app rather than checking a list of known files, because the switch that matters is the one somebody adds to a screen nobody thought of.

**What this does not close.** Seven screen states by one machine on one build is not a conformance finding and is not offered as one. No screen reader has been run and no assistive technology user has been involved. That is still on the register, under the things that need a person who is not me.

---

## 3. Whose development application it is

The tracking form takes an application reference. A reference proves nothing: they are sequential and they are printed on the notice stuck to the fence. So the claim is checked against the council's own property register, through the same entitlement the rates and property screens are scoped by, with `is_current` stopping a previous owner claiming an application on the house they sold.

**When it does not match, it says the same sentence every time** — whether the reference is unknown, is somebody else's, or is on a property they do not own. A refusal that distinguishes those three is a lookup tool for the whole register, and the suite asserts the two messages are byte for byte identical.

**Following is not the same as paying.** Somebody on an application because they own the land can read its progress; only the applicant or the owner named on it can pay its fees, and the refusal says why rather than just saying no.

**And guessing is throttled**, per account, counting failures only, so working through reference numbers stops being free.

---

## 4. What was checked

Gate green: **84 suites, 0 failures.**

- **Module switches: 44 checks**, including the placement map, the two names, and the endpoints behind a module taken off the tiles.
- **Resident portal: 763 checks.**
- **Security: 427 checks.**
- **Driven in a browser, staff side: 32 checks** on Administration, Modules, from the warning before a switch is saved through to the tick boxes and what the resident app is then told.
- **Driven in a browser, resident side: 8 checks** against the shipped bundle: a module in both places, off the home screen and still in the menu, on the home screen and out of the menu, with the modules beside it untouched each time.
- **Accessibility: 7 screen states**, as above.

Screenshots are at `mockups/modules-placement.png` and `mockups/modules-warning.png` inside the zip.

When you unzip it, `http://localhost:3000/health` should say `where-a-module-shows-and-whose-application-2026-10-04b`. If it says anything else the old server window is still running: close it fully before restarting.

**Still open on the register.** A1, the untested writes, with properties the next cluster. A7, the document migration loader against a realistic synthetic export. Both are a day each and both can be done from here.
