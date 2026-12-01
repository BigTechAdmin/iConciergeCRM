# One line at a time

Build `setup-2026-10-26d`

Two things, from the screen you sent: the registers now read the way that one
does, and the explanations that opened every screen have been put behind their
first sentence.

## 1. A register is one line per row

Your screenshot is a list somebody can scan. Ours was not, and the reason was
not the colours: a cell that WRAPPED turned four records into a screenful. On
Service Requests, a description ran to five lines, a customer name to three, and
four rows filled the window. The same screen now shows fifteen.

What changed, in one place so every register in the product follows:

- **A data cell keeps to one line** and shortens with an ellipsis. Nothing is
  lost: the whole value is in the cell's own tooltip, so hovering shows it, and
  the browser's own find still reaches it. A cell that deliberately stacks two
  lines (a name over a code) still stacks, and each line shortens on its own.
- **The rows, the header and the filter boxes are tighter.** Roughly a third
  more of a register fits on the screen without anything becoming small.
- **The row menu is pinned to the right edge.** A register with a dozen columns
  scrolls sideways, and the ⋯ menu was the only way to reach Open, Edit and
  Delete: it used to scroll off the end. It now stays where it can be reached,
  whatever the width of the register.

It is one change to the shared register, not a change to each screen, so a
screen added next year gets it without anybody remembering.

## 2. The screen explains itself in one line

Every screen opens by saying what it is for. Read once, that paragraph is why
the screen makes sense. Read every day, it is a wall between an officer and the
work, which is what you are seeing.

**Ninety-six of those paragraphs now show their first sentence** and keep the
rest behind a disclosure that says "The rest of this note". Nothing is deleted
and nothing is truncated: both halves are in the page either way, so a search of
the page, a screen reader and the measurement below all still reach every word.

Three things about how the cut is made, because a bad split is worse than a long
paragraph:

- It cuts **at a full stop**, never at a word count, so the line left on screen
  is a sentence that stands on its own.
- A lead with emphasis in the middle of it is still one sentence. The cut walks
  through the bold and the plain text together, so "the other organisations that
  own things inside this council's area, as **this council** records them" stays
  whole instead of ending at the bold.
- **A short lead is left alone.** A disclosure on one line is more furniture
  than the prose was.

## What it measures

There is a sweep in this product that opens every screen in the menu and counts
the words on it. It said **61,470 characters across 295 screens** before this,
and it was wrong, in a way worth telling you about: it counted only elements
with no children, so the moment a paragraph contained a **bold** word it was
skipped entirely. It was blind to almost exactly the prose it exists to find.

Corrected, it sees **76,344 characters** on those 295 screens. That is the real
number, and it is the one to judge the next pass by. Against it, this build puts
**2,302 characters on 8 of the worst screens** behind a disclosure, and leaves
96 leads shortened across 40 screens.

So this is a first pass with an honest measure under it rather than a finished
job. The screens still carrying the most are Push Credentials, the two Requests
reports, Possible Hazards and Conditions Library, and they are text heavy in a
different way: many short paragraphs rather than one wall. Say the word and I
will work down that list.

## What has NOT changed

The resident app. Nothing in this build touches it.

## In the zip

Gate green, 113 suites, 0 failures.

Start as always, with the old server window fully closed first:

- `Start.bat` for the API on :3000 and the staff app on :5173
- `Start-Resident-App.bat` for the resident app on :8081
- `http://localhost:3000/health` should show `setup-2026-10-26d`
