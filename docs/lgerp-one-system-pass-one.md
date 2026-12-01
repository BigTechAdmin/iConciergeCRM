# Making the screens feel like one system, pass one

Build `consistency-2026-10-20a`

You said the screens are not consistent: the search and list screens should all
have filters at the top, the dashboards should all be consistent with clickable
tiles and should all be listed first, and the whole thing is still too text
heavy.

Before changing anything I measured all three, because three of the four
problems turned out to be different from what they look like.

## What the measurement found

| | |
|---|---|
| Modules whose first tab is the Dashboard | 18 |
| Modules with no dashboard at all | **5** (Rates with 30 tabs, People and Payroll with 19, Registers with 11, Governance with 7, Process with 6) |
| KPI tiles across the app | 154 |
| Tiles with no click target | **32** |
| Tiles that were clickable and did not look it | **122, which is all of them** |
| Screens using the shared grid, which has filters built in | 150 |
| Screens using a hand-rolled table with no filter row | **336** |
| Screen leads longer than 200 characters | **101** |

The tile finding is the one worth dwelling on. The tiles have been clickable
since the dashboard kit was written. A clickable tile was drawn **exactly** like
a dead one until the pointer was over it, so the affordance existed only for
somebody who had already guessed it was there, which is the one person who did
not need it. Everybody else reads a dashboard of eight tiles, tries none of
them, and reports it as a wall of numbers. A screenshot cannot tell the two
kinds apart at all, which is how it survived four modules being built on top of
it.

## What this delivery changes

### 1. A tile that opens something now looks like it does

One change, in one component, so every dashboard in the product changes at once.
A tile with a destination carries a chevron at rest, in muted ink, brightening
under the pointer. A tile without one carries nothing.

That makes the property a promise to the officer rather than an implementation
detail, which in turn made it worth deciding properly. The rule is now written
into the kit:

- **A tile that counts a list must open that list**, filtered to what it
  counted. "6 ending soon" with no way to see which six is half a feature.
- **A tile that describes the record on screen is a fact, not a destination.**
  The step count of the process map you are already looking at opens nothing,
  and neither does a sum of money, because there is no list of dollars to show.

32 tiles had no destination. 25 remain, and every one of those is a fact of the
second kind. The number is now held to a budget by the test suite so it can fall
and cannot quietly grow.

### 2. The tiles that should have opened a list now do

The leases dashboard and the legal document register were the worst: thirteen
figures between them, not one of which could be got to. Every one is now a link.

The important part is how. **The list a tile opens is defined by the same
predicate that produced its count**, written once on the server as a named view,
used by both the list and the "matching" tally. A second copy written next to
the grid would drift the first time somebody changed a notice period, and a tile
that says six and opens five is worse than one that opens nothing: it reads as
the register having lost a lease.

The views are on the filter row too, as an ordinary "Needing attention" dropdown,
so what a tile did can be seen and cleared like any other filter rather than
silently narrowing the register. A view nobody defined is refused rather than
quietly returning everything, because a filter that looks applied and is not is
the worst of the three outcomes.

Kerbside's five setup tiles and the delegation check's two now open what they
count as well.

### 3. A screen's lead is one sentence, and the rest is put away

101 screens opened with more than two hundred characters of prose, and nineteen
with more than three hundred and fifty.

Those paragraphs are good writing in the wrong place. They are read once, by
whoever sets the module up, and skipped every morning after that by the officer
who already knows what the screen is for, pushing the actual work below the fold
on a screen they open forty times a day. That is the "text heavy" complaint, and
it is not that the words are wrong. It is that all of them are at the top.

So the shared screen frame now keeps the **first sentence** and puts the
remainder behind a disclosure that names what is inside it. One change, 101
screens, and nothing for a new screen to remember.

That split is almost always the right cut here, because the leads are written
the same way throughout: the first sentence says what the screen is, and
everything after it says why it works as it does. "A tenant or licensee
occupying council property" is what an officer needs at a glance. "A lease
grants exclusive possession and a licence does not, which is a real difference
in law" is what they need once.

Three rules keep it honest:

- **Nothing is deleted and nothing is truncated.** The whole text is in the page
  either way, so the browser's own find, a screen reader and the measurement
  sweep all still reach every word.
- **A short lead is left alone.** A disclosure on a one-line blurb is more
  furniture than prose.
- **A first sentence that is itself long is not hidden.** Hiding the opening
  line of a screen would be worse than a long one.

Six screens had a paragraph over 300 characters that was not a screen lead.
Three were settings rationale, read once, and have gone behind disclosures. Two
are empty states, where the explanation is the only thing on the screen and
earns its place, and have been left alone. One is a statutory definition whose
first sentence is itself the lead.

### 4. The measurement could not see any of this, so it was fixed too

The browser sweep counts prose, and it counted text inside a **closed**
disclosure exactly as it counted a wall of text at the top. A screen that had
just been fixed measured the same as before.

That is the third time a harness in this product has measured something it could
not distinguish, and it is the same lesson each time: a measurement that cannot
tell its subjects apart is not a measurement. The sweep now counts text behind a
closed disclosure separately and reports it as "put away", so the prose figure
falls when a screen is improved and the put-away figure rises. Hiding prose from
the officer can no longer hide it from the measure.

Visible prose, measured before and after, on the screens this touched:

| Screen | Longest visible paragraph, before | After |
|---|---|---|
| Codes and Job Types | 211 | 122 |
| Contract Types and Checklists | 247 | 247, with 237 put away |
| Cemetery | 346 | 264, with 346 put away |
| Leases and Licences | 321 | out of the top twenty entirely |

## What is NOT in this delivery, and when it is

Two of the four things you asked for are bigger than one delivery, and doing
them badly would be worse than doing them next.

**The five missing dashboards.** Rates has thirty tabs and no overview, which is
the most-used module in a council. People and Payroll has nineteen. Neither has
a dashboard endpoint behind it either, so this is five service methods and five
screens, not five tab reorderings. That is pass two.

**The 336 hand-rolled tables.** The shared grid already carries per-column
filters, a column chooser, sorting, selection and an honest empty state, and 150
screens use it. The other 336 tables are hand-written, and a good proportion of
them are not list screens at all: they are two-column summaries inside dashboard
cards, document control grids and fact tables, which should stay as they are.
Converting the ones that genuinely are registers, module by module, is pass
three. I would rather give you a list of which is which first than convert 336
tables and regress something.

## What was checked

- The three consistency rules are now **ratchets in `db/staffnavtest.js`**: the
  chevron is drawn from the click target so it cannot appear on a tile that goes
  nowhere, the count of tiles with no destination is held to a budget, the screen
  frame splits the lead rather than truncating it, and the sweep can tell put
  away prose from visible prose. Each one has a recognition control, so a scan
  that silently stopped matching anything fails rather than passes.
- **A tile's count and the list it opens are the same question**, asserted for
  every named view on the leases and legal registers: the filtered list, its own
  tally and the dashboard figure all agree, the filtered list is narrower than
  the register, and an undefined view is refused by name.
- The staff sweep ran again over all 298 screens: **nothing clipped, nothing
  unreachable**, which is where it was before this work.
- Nothing lost: every filter, column, action and export that was on these screens
  is still there, and the full text of every lead is still in the page.
