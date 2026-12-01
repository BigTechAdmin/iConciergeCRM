# What you could not reach

Build `what-you-could-not-reach-2026-10-08c`

Three things in your message: the setup screen you cannot scroll, the Documents
section that is confusing for an end user, and a sweep for anything else of the
same kind. Two are done and verified. The third is partly done and I would
rather tell you where it stopped than imply it is finished.

## The setup wizard, and why it was worse than it looked

You could not scroll to the steps past "Staff Sign-ins". Measured in a browser
at a 900px window: **1,721 pixels of content in a 900 pixel box, with
`scrollTop` refusing to move off zero**. Fourteen of the thirty-two steps were
rendered, in the page, and unreachable by any amount of scrolling.

The cause is one line, and it is not in the wizard. `App.tsx` renders a small
stylesheet for focus mode:

```
.lg-focus > * { min-height: 100vh; overflow: visible !important; }
```

It is there so the full-bleed card is not clipped by its own `overflow: hidden`,
which is reasonable. But `> *` is every direct child of `<main>`, and one of
those children is the page overlay that the wizard and the field designer are
drawn inside: a `position: fixed` box pinned to the viewport that does its own
scrolling.

Forcing a fixed box's overflow to `visible` does not spill its content onto the
page. **It strands it.** A fixed element does not extend the document, so the
window has nothing extra to scroll, and the box itself has stopped being a
scroll container. And focus mode is the default, so this was every session
rather than an unusual one.

Three changes:

- The override now excludes the page overlay by name. That restores scrolling on
  every screen drawn inside one.
- **The step rail scrolls inside itself**, sticky beside the step, which is the
  right shape for a thirty-two item contents list anyway: scrolling the page to
  reach step 30 used to take the step you were filling in off the screen with
  it. It also no longer depends on an ancestor scrolling, which is the property
  it was missing when a stylesheet three components away turned its scrolling
  off.
- The current step is scrolled into view, so arriving at step 21 from a deep
  link shows step 21.

**And the rail stopped truncating its own labels.** Both lines were set to one
line with an ellipsis in a 268 pixel column. Measured, the longest step name lost
192 pixels of itself: "Disposal Class Mapping (superseded authority…", where the
parenthesis is the part that says which mapping it is. The second line fared the
same way, so "needs Chart of Accounts, Opening Trial Balance first" became
"needs Chart of Ac…", which answers none of the question it was written to
answer. The labels wrap now. Vertical space costs nothing in a rail that scrolls.

## The Documents section

It is drawn on **thirteen record screens**, so this is one change in one file.
The person who meets it most often is not a records officer. It is a health
officer with a food registration open who wants to attach an inspection report,
and this is what they met, in this order:

1. a heading, "Records classification & disposal";
2. "Not mapped yet, documents on this record are counted as unsentenced rather
   than filed under something nobody chose";
3. **the same sentence again** in grey underneath;
4. where to go and map it, which is not their screen and not their job;
5. "Record type: Food business registration";
6. a second heading;
7. "Nothing has been filed on this record yet", plus a sentence about what
   inherits what;
8. the upload control, at last;
9. a six column table whose header row is a row of filter boxes;
10. "No documents on this file yet", the third time of saying it.

Three empty states and two statements of the same warning, before the button
they came for.

**The duplicate was a real defect, not just repetition.** The component had the
sentence hard-coded and the server composes a near-identical one in
`sourceLabel` (`disposal/record-headline.ts`). Both rendered, one bold, one grey.
An officer reading them looks for the difference between the two, because two
statements in two weights are two statements. There was none. The server keeps
the long form; the headline now says "Not filed under a records class yet" and
nothing else.

What the block does now:

- **The order follows what the person is doing**: what is here, how to add one,
  the list, and the records answer last.
- **The records answer is not removed.** The standing rule is that the way a
  record maps to its disposal reads the same everywhere, and this is twelve of
  the places it is drawn. It moved below the documents, with one readable line
  of status and the classification numbers, the provenance and the route to the
  mapping screen behind a disclosure that **names what is inside it** rather than
  saying "more".
- On a file with no documents the records panel goes inside the disclosure
  entirely. Nothing is filed for a classification to govern, so leading with a
  warning about how nothing would be classified is a warning about nothing.
- **The table is not drawn at all on an empty file.** An empty six column grid
  under a sentence that already says the file is empty is a second answer to a
  question that has been answered. A file with documents and a search that
  matches none of them still shows the grid, because there the row that says to
  clear the boxes is the useful answer.
- **One heading, not two.** The permit screen wrapped the block in a Section
  called "Documents" and then passed "Documents on this permit" as well, so it
  carried two headings for one thing, one inside the other. A caller that has
  already drawn a heading can now say so.

## The hole-finder, and what it did and did not reach

`db/shot-sweep.mjs` is new. It opens the real built app in a browser and, for
every element on a screen, reports anything whose own content it is cutting off:
`scrollHeight` beyond `clientHeight` by more than a rounding margin while its own
overflow is `hidden` or `clip`, on both axes. That is the test that found the
wizard, and it is a different question from "is this screen long". A long screen
is a nuisance. **A clipped one has content rendered that nothing can scroll to,
and the two are indistinguishable in a screenshot.**

Its single-screen mode works and is what every measurement in this document came
from. **Its menu walk does not reliably reach the whole product yet**, and I am
saying so rather than reporting a clean sweep over fourteen screens out of a
hundred and letting that read as a clean bill of health. The staff menu filters
rather than expands, children of a collapsed module are not in the page at all,
and the walk kept losing its place. I would rather finish it properly than quote
a number it did not earn.

So the durable protection went where this product keeps it instead.

### A ratchet, so this class of fault cannot come back

`db/staffnavtest.js` gains a section with a floor: **no stylesheet may force
overflow to a value that removes scrolling, on a selector containing a wildcard,
without excluding the page overlay by name.**

It is narrowed to `visible`, `hidden` and `clip` on purpose. Forcing `auto` or
`scroll` onto a wildcard is noisy and harmless, because it can only add a scroll
container and never strand anything inside one. That narrowing is also what lets
the one real exception through honestly: the narrow-viewport reflow rule
`#lg-main *:has(> table) { overflow-x: auto !important }` is a wildcard, is
deliberate, and could not strand anything if it tried.

It carries the usual recognition control, and that control earned its place
twice. The first version asserted "at least three such rules exist", which broke
the moment the pattern was correctly narrowed, because a count is the wrong way
to prove a scan is alive. It now asserts that the scan can still see the
focus-mode rule inside `App.tsx` specifically, which is the one the section
exists for and the hardest to parse because it is CSS embedded in TypeScript.

Seven more assertions hold the Documents block: that the upload control comes
before the classification, that the classification is put away rather than
deleted, that the duplicated sentence is composed in one place, that an empty
file is announced once, and that the permit screen draws one heading.

`db/staffnavtest.js` is at **192 checks, 0 failures**.

## What is still open, honestly

- **The menu walk.** Worth finishing, and the payoff is a measurement of every
  screen in the product rather than of the ones somebody already looked at.
- **The remaining text-heavy screens.** The fourteen the walk did reach all
  measure between 1.1 and 1.4 screens, which is fine. I cannot tell you about the
  rest from measurement, and I would rather not tell you from memory.
- **Record screens.** The drill-down into the first row of a register is written
  and does not fire on every register, so the record screens, which is where most
  of the product's content lives, are the half I have least evidence about.

## Running it

Nothing changes. `Start.bat` for the API on port 3000 and the staff app on 5173,
`Start-Resident-App.bat` for the resident app on 8081. Close the old server
window fully before restarting, then check that `http://localhost:3000/health`
shows `what-you-could-not-reach-2026-10-08c`.
