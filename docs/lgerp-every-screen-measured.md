# Every screen measured

Build `every-screen-measured-2026-10-08d`

The walk is finished. This is the sweep I said I would come back and do
properly, the numbers it produced for the whole product, and the three heaviest
screens converted.

## The walk, and the four ways it failed first

`db/shot-sweep.mjs` opens the real built app in a browser, visits every
destination in the staff menu, and reports two things per screen: its height in
screens (height divided by a 900px laptop viewport), and anything whose own
content it is cutting off.

It took four attempts, and the failures are worth recording because every one of
them was silent. The sweep reported fourteen screens out of a product with two
hundred and fifty and read like a clean bill of health.

1. **The menu is sections of items, and the search box filters the ITEMS.** A
   section with no matching items is not rendered at all, so typing a section's
   own name into the filter, "Administration", "Customers", emptied the whole
   menu. Every entry after that reported "no menu entry found" and the walk had
   no way to tell an empty list from a product with nothing in it.
2. **A section header and a destination look the same** unless you notice that
   only the header carries `aria-expanded`. Clicking a header expands rather than
   navigates, which the walk read as a navigation and measured the previous
   screen under the new name.
3. **The account chip is in the menu markup.** Its label is "GJHi Gloria
   JeanSystem Administrator", and typing that into the filter matched nothing and
   poisoned every iteration after the first.
4. **Opening a record left it open.** A record that opens as a full page has no
   Escape, so the walk carried on with it covering the screen and fifty-two
   entries in a row timed out on an intercepted pointer.

The fix for all four is the same shape: stop using the search box, expand every
section once, tell a header from a destination by `aria-expanded`, and return to
Home after each record. The walk now finds **252 destinations** and reaches them.

## What the product measures

**245 of 252 destinations, with no drill-down:**

| | |
|---|---|
| Median height | **1.1 screens** |
| 90th percentile | **1.3 screens** |
| Over 1.5 screens | **14 of 245** |
| Longest | 3.9 screens |
| Unreachable content | **none** |

That is the tab pass working. The three outliers at the top were the work, and
they are done.

**165 screens with the record drill-down**, including about thirty record
screens, which is where the documents block and most of the product's content
actually live. After the conversions the longest screen in the product is **2.1
screens**, down from 3.9.

## The three converted

**Configure Permit Types, 3.9 screens.** Six tables stacked, one per permit
category, each with its own six-column header, and the last of them four screens
below the fold. Now one tab per category with a count on each. An officer
configuring footpath dining permits is not also reading the busking ones, which
is the test for whether a stack should be tabs.

**Kerbside Collections, 3.4 screens.** Five independent configuration jobs
stacked: the bins, the services, the rounds, who is on what, and what happens at
Christmas. They are numbered because that is the order a council sets them up in,
and the strip keeps the order while making it free to move between. "Who is on
what" opened two and a half screens down and is the one an officer returns to
most. The coverage tiles and the "service with no bins" warning stay above the
strip deliberately: both are about the whole screen, and a warning visible on
only one tab is a warning nobody sees.

**Venue Fee Lines, 3.4 screens, now 1.1.** Every fee section stacked. Discard and
Save changes stay above the strip, and that one matters more than tidiness: the
dirty flag spans every section, so a Save button inside a tab would be a Save for
edits made on another one.

In all three the tab panel does not repeat its own tab's name. That is the same
duplicate-heading fault that was removed from the documents block in the previous
build, and it would have been easy to reintroduce three times over.

## What the clip detector found, and what it learned not to report

**No vertical clips anywhere.** The one structural hole was the migration wizard,
fixed in the previous build. That is the finding that matters: there is no other
screen in the product with content rendered that nothing can scroll to.

Everything it reported was horizontal, and triaging it taught the detector two
things:

- **A form control is not clipped content.** An `<input>` whose value is longer
  than the box always reports more content than it shows, and the browser gives
  it its own internal scrolling, so the cursor and the arrow keys reach the rest.
  Reported as a clip it buried the real findings: one text field came back as
  "cut off to the right by 447px" with nothing out of reach at all. Inputs,
  textareas and selects are now skipped.
- **A deliberate ellipsis is a different fault from a silent cut**, and the
  useful question about one is whether the full text is available any other way.
  The consultation register truncates each summary at 380px, which is right for a
  scannable list, but it was the one call site in that file with no `title`, so
  there was no way to read the rest short of opening the record. It has one now.

## Testing

`db/staffnavtest.js` at **192 checks, 0 failures**, including the ratchet from
the previous build that would have caught the wizard: no stylesheet may force
overflow to a value that removes scrolling, on a wildcard selector, without
excluding the page overlay by name.

## What is still not covered, precisely

The record drill-down reaches the first record on each register and degrades
after about 165 entries, so roughly thirty record screens are measured out of
rather more than that. The registers themselves are all covered. If you want the
rest, the next step is a drill that visits every tab on a record rather than the
first, and that is a bigger harness than this one.

## Running it

Nothing changes. `Start.bat` for the API on port 3000 and the staff app on 5173,
`Start-Resident-App.bat` for the resident app on 8081. Close the old server
window fully before restarting, then check that `http://localhost:3000/health`
shows `every-screen-measured-2026-10-08d`.

To run the sweep yourself, from `db/`:

```
DATABASE_URL=… node shot-sweep.mjs <tag>                    every screen
DATABASE_URL=… node shot-sweep.mjs <tag> --drill            and the first record on each
DATABASE_URL=… node shot-sweep.mjs <tag> --only "Budgets"   one screen
DATABASE_URL=… node shot-sweep.mjs <tag> --shots            keep the screenshots
```

It exits non-zero if anything on any screen is cut off with no way to reach it.
