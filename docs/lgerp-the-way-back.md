# LGERP, the way back

Build `the-way-back-2026-10-02c`.

Two things you asked for on the Service Requests dashboard: the filter fields now live under the clickable tiles, and every drill-down can be undone from where it was made.

---

## 1. The filters are under the tiles

All of them, in one band.

They were split across two places. Three (period, date range, team) sat up beside the title, and three (the filter box, officer, category, division) sat in a band under the tiles. That is worse than either arrangement on its own: half the controls were outside the band that says what they scope, and somebody narrowing the board had to look in two places to see what was already applied.

There are now six controls plus the date range in the one band, directly under the five tiles, captioned "Filter the whole dashboard". They read in the order somebody actually narrows a board: the filter box first, then officer, category, division and team, then period and the date range last, because the period already has a sensible answer and the others do not.

The one rule that is still enforced is the rule that put them above the tiles in the first place, and it was never "above": it is that a control which repaints the whole board must not sit inside one card. Three of these used to live in the volume card's header, where picking an officer silently changed the five tiles above it. The band is its own full width surface and is not inside any card, so it can sit under the tiles without that coming back. The suite now asserts the rule and the position: the tiles are first, no filter is drawn before them, and none of them is inside a card.

---

## 2. You can get back out of a drill-down

This was the real fault. Pressing a bar on "Service Requests by category" scoped the board to that category, and the card then held exactly one bar, so the thing you clicked to get in was no longer there to click to get out. The only route back was to find the select and set it to "All categories", which is not an undo, it is a repair.

Three things fixed it.

**Every applied filter is now a chip**, under the controls, reading "Category: Environmental Health" with a cross on it. One press takes that one filter off. Chips matter more than a clear-all because "clear everything" is the wrong size of undo when somebody has picked a team and then a category and wants only the category gone. There is a "Clear all filters" beside them for when it is the right size.

**The card you drilled into says so and offers the way out**, in the card. The category card carries "Showing only Environmental Health" with "Show all categories" next to it, and the team card does the same. That is the undo in the place the action happened, which is where somebody looks for it.

**Every screen a tile opens now has a way back to the board.** This was the other half of the same complaint and it was not limited to the breakdowns: pressing Overdue opened the overdue list, pressing Completed opened the finalised list, and none of those screens offered any route back to the dashboard. The only ways were the left menu and the Home tab strip, neither of which says it is where you came from. Every non-dashboard screen in the Service Requests workspace now carries "Back to the Service Requests dashboard" at the top. Councillor Requests gets it too, because it is the same workspace.

---

## 3. What was checked

Driven in a real browser against the staff app: **49 checks**, up from 33.

New among them: the seven filter controls measured by their drawn position on the page and all confirmed below the bottom of the tiles (not by reading the source, because the complaint was about geometry); the chip appearing with the right name and clearing on its own; two filters at once showing as two separate chips; "Show all categories" and "Show all teams" each putting the whole breakdown back; and, for each of the four tiles, that the list it opens offers the back control and that pressing it really does land on the dashboard again.

The staff navigation suite gained two assertions: all six controls in the one band under the tiles, and a named way back on every screen a tile opens.

Gate green: **82 suites, 0 failures**.

**One thing the gate caught that was not about this change at all.** The upgrade-path suite failed a run with all forty of its own checks green. It was not the product: every suite here builds a throwaway database and drops it at the end with FORCE, which terminates anything still attached, and a connection pool that loses an idle connection raises an error on itself. In node an error raised that way, with nothing listening for it, kills the process no matter what the code around it does, so the suite crashed after it had finished passing. Forty green checks and a non-zero exit is the worst shape a failure can take, because it sends somebody looking for a defect that is not there, and a gate that fails for reasons that are not the code is worse than no gate. Every suite in the project now opens its pools through one place that listens for that and ignores it. Nothing else is suppressed: a query that fails still fails, and every assertion still reads exactly what it read before. Content identity and the build stamp are in `build-id.json` inside the zip, and `node db/buildid.js --verify` re-hashes every shipped file against the manifest.

A fresh screenshot of the board is at `mockups/sr-dashboard.png`.

When you unzip it, `http://localhost:3000/health` should say `the-way-back-2026-10-02c`. If it says anything else, the old server window is still running: close it fully before restarting.

---

## 4. Still open

Unchanged from the register, and none of it was touched by this piece of work: the remaining untested writes on the route ratchet, the staff muted grey measuring 4.38:1 on a dark brand, the stale accessibility conformance report, and the snake case / camel case inconsistency across the API.

Still offered and not started: renaming and reordering the top tab strip to match your mockup, where yours says "Parking Permits" and this council's says "Permits and Approvals". That one changes what a module is called everywhere rather than restyling one screen, so it is its own piece of work whenever you want it.
