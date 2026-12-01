# One product, two halves, both swept

Build `one-product-two-halves-2026-10-10c`

You asked for a sweep of the staff application and the resident app, for the
text-heavy screens to be addressed, for the two to look and feel like one
product, for no holes anywhere, and for privacy to hold. This is what the
sweep measured, what it found, and what was changed.

Four things are worth saying before the numbers, because all four are cases of
a measurement being wrong in a way that read as good news.

## The resident app had never been measured, and the first attempt measured nothing

`db/shot-resident-sweep.mjs` is new. It is the resident app's half of the walk
the staff app has had since the last build: it opens the real built PWA in a
browser at a phone viewport, visits every destination in the menu, opens the
first record behind each register, and asks three questions per screen.

Its first run reported **every screen in the product at exactly 1.0 screens**
and passed every check. That was not a short, tidy app. The staff app scrolls
the window, so document height is screen length there. The resident app is a
React Native app: every screen is a full-height flex box with a ScrollView
inside it, so **the document is exactly one viewport tall on every screen there
is**. The harness was measuring the window and reporting the window back.

It now finds the scroll container each screen actually scrolls and measures
inside it, and there is a check that would have caught the first version: a
measurement that cannot tell twenty-eight screens apart is not a measurement,
so the sweep asserts that it reports more than four distinct heights.

## Height cannot answer "is this screen text heavy", and on a register it answers the wrong question

My Service Requests measures **3.8 screens**, the longest in the resident app.
Every pixel of it is the resident's own request cards. A long list of records is
a list.

So both sweeps now count **prose** as a separate number: text that is not the
label of something you can press, not a heading, and long enough to be a
sentence rather than a value. The total, and the longest single run, because one
eight-hundred-character paragraph is harder to read than the same characters
spread over a form's field hints. Counted the same way on both halves, so the
numbers are comparable.

That is the number that found the actual text-heavy screens, and it disagrees
with height almost everywhere. My Service Requests, the longest screen in the
resident app, carries **zero** characters of prose.

## The staff walk stopped covering a third of the product, silently

The last build reported 245 screens of 252 and read as near-complete coverage.
Run again it reached 166 and then printed `click failed` for **every one of the
remaining 86 entries**, in a row.

The entries were fine. Something a record screen opened, a drawer or a
full-page record with no Escape, was covering the menu and intercepting the
pointer, and clicking Home could not clear it because Home was underneath it
too. The output was 166 clean screens and an exit code of zero.

A failed click is no longer a verdict about the entry. It reloads the app, which
no overlay survives, re-expands the menu and tries the same entry once more.
Only a second failure is reported. And the walk now prints its **reach** and
exits non-zero if it could not get to the product, because a sweep that quietly
stops covering a third of the app is worse than no sweep.

With that fixed: **303 screens measured, 0 destinations unreachable.**

## What the two halves measure

**The staff application, 303 screens including the record behind each register and every tab on it:**

| | |
|---|---|
| Destinations found | 252 |
| Screens measured | **303** |
| Could not be reached | **0** |
| Longest screen | 2.8 screens (Kanban Board) |
| Vertical clips, anywhere | **none** |
| Horizontal clips | 10, all deliberate ellipses, all now titled |

**The resident app, 29 screens across two roles:**

| | |
|---|---|
| Destinations in the menu | 17 as a resident, 18 as a councillor |
| Screens measured | **29**, in two roles |
| Longest screen | 3.8 screens (My Service Requests, all of it records) |
| Most prose, before | 1,221 characters (Notification Settings) |
| Most prose, after | **687** |
| Vertical clips, anywhere | **none** |

## The text-heavy screens, and the one that was genuinely heavy

The resident app had exactly one, and the number named it: **Notification
Settings, 1,221 characters of prose, the most of any screen, on a screen whose
whole content is a column of switches.**

Two paragraphs at the top, and then the second of them again once per category,
differing only by the category's own name, which the heading above it already
carried. Six categories meant six near-identical paragraphs. That is the same
duplicate-sentence defect taken out of the staff app's documents block in the
previous build: a reader comparing two statements of one thing looks for the
difference between them, and there was none.

The sentence a resident needs before touching a switch is the first one, that it
stops future messages and leaves the ones they already have. Everything else
answers a question they have not asked, so it is put away behind a label that
says what it holds. **687 characters, down 44 per cent**, and the per-category
repetition is gone.

### The staff app's heavy screens are heavy because they show the council's own writing

The top of the staff list is **Reports to Council at 3,035 characters** and
**Conditions Library at 1,044**. Both were left alone, deliberately. A report to
Council IS its sections, written by an officer; the Conditions Library IS the
full wording of each standard condition, because that wording prints on the
consent. Those screens exist to show that text. Shortening them would be
shortening the product.

That distinction is the main reason the prose number is worth having: it tells
you where the words are, and then you still have to decide whose words they are.

## Making the two halves one product

Four measured inconsistencies, all four fixed.

**The resident app had no way to put a long explanation away.** The staff app has
had `Explainer` for several builds: anything worth saying but not worth reading
every time goes behind a disclosure whose label NAMES what is inside it, never
"More". The resident kit had no such control, so every explanation it owned was
permanently open. It has one now, with the same naming rule, and the rule is
asserted in both apps rather than written down in one of them.

**The one paragraph a screen opens with was drawn five different ways.** Five
resident screens each defined their own `intro` style: `type.body` in the ink
colour, `type.small` in the dim colour, 13/19, 13.5/20, 13/19. Same sentence,
five sizes, two colours. There is one `Lede` now, and no screen may define its
own.

**A privacy consequence was drawn quieter than a field hint.** This is the one
that mattered most. Two sentences about the same act, listing an item on the
noticeboard publishes your collection address to every resident signed in: the
board's version in the ink colour, the booking form's in `hintTight`, which is
the colour and weight of "Helps the crew know what they are collecting". A hint
tells a resident how to fill a box in. This tells them what strangers will be
able to see. The consequence of an action cannot be drawn quieter than the
instructions for performing it. Both are now one `PrivacyNote`, in the ink
colour, with a lock beside it, because a warning distinguished from a hint only
by being slightly darker is distinguished from it by nothing at all for a reader
who cannot see colour well.

**Secondary body text in the staff app was seven greys.** #374151 at 140 uses,
#555 at 83, #3f4552 at 17, #4b5563 at 14, #444 at 8, #333 at 3, and #6b7280 at
5. All seven pass AA, so this was never an accessibility defect: it is the same
sentence in visibly different weights depending on which screen an officer is
on, which is exactly the question you asked. The **125 minority uses in a text
role were converted to the dominant one**, which is no lighter than any of them,
so every one of them gained contrast rather than losing it.

`#6b7280` is left alone and is named in the test as an exception: it is
MigrationWizard's `STEP_TODO`, which has its own contrast note beside it saying
why it is a step lighter, and the stroke colour of the process diagram's arrows.
A ratchet that cannot tell a considered exception from an accident is a ratchet
somebody turns off.

**Normalised by value, not by token, and that is a deliberate limit.** The
resident app is properly tokenised: 1,226 `colors.*` references across 74 files
and eleven raw hex values in the whole tree. The staff app has no token module at all; every one of
these is an inline style. Introducing one and converting six hundred call sites
is not a change to make in the same delivery as a sweep. This holds the line at
seven greys becoming one. It does not pretend the staff app has a design-token
layer.

## The holes

**No vertical clips anywhere, in either half.** That is the finding that matters
most: across 303 staff screens and 29 resident screens there is nothing rendered
that no amount of scrolling reaches. The migration wizard was the one of those
and it was fixed in the previous build.

Eleven horizontal clips in the staff app, and triaging them split them in two.

**One was a real fault, and it had two faults in one string.**

The Assets dashboard's split meter cut its own segment off by 32 pixels. The
existing rule was right and its threshold was not big enough: a label that does
not fit is dropped rather than cropped, below a sixth of the bar. The
"Depreciated" segment is well over a sixth and still did not fit, because what
it printed was the name AND the figure: `Depreciated 2037000`.

Only one of those two faults was the width. **`2037000` is a dollar amount with
no separators**, which the eye cannot read at a glance whether or not it fits:
you cannot tell two million from two hundred thousand without counting digits.
So the figure moved to the legend, which prints every part already and has the
room to format it, and the segment keeps the name alone, eleven characters
instead of twenty-two. The accessible name is formatted too, because a screen
reader saying "two zero three seven zero zero zero" is the same defect with
nobody able to see past it. The clip is gone on the re-run.

**The other ten were all deliberate ellipses**, and the triage is the interesting
part, because two of them had me chasing the wrong element. "CP2019 · Armidale
Regional s7.11 Contributions Plan" cut off by 29 pixels on the Contributions
dashboard is not the plan row in the main column, which is what it looks like.
It is the "Outstanding by plan" worklist in the narrow rail beside it, which
truncates on purpose. The same for "Accounts Payable Officer · FY26 Mid-year
check-in" on Performance, and the four consultation summaries reported twice
over because the register is drawn on two screens.

All ten are correct as truncations. **What was wrong was that they said nothing
about what they had hidden**, and that turned out to be far more widespread than
these ten.

The previous build drew the distinction between a silent cut and a deliberate
ellipsis and fixed one call site with it. Measured across the whole staff app:
**38 call sites truncate text on purpose, and 33 of them had no `title` at
all.** A cost centre, a performance review's subject line, an attachment's
filename, a drawer's own heading: all ended in three dots with no way to read
the rest short of opening the record to find out whether it was the one you
wanted.

All 33 now carry the text they truncate. Two are exempt and are named in the
test with the reason: `EnvironmentChip`, whose ellipsis is inside a style
function with the title on the element that calls it, and `ScreenChrome`, whose
truncating branch is the one where the breadcrumb is a React node rather than a
string, and a node has no string form to put in a title.

The contributions plan row in the main column was widened anyway, because the
look at it was worth having: a flex row with `space-between` and no wrap gives
the balance on the right its full width and takes the remainder off the name,
and the plan's name is the one thing on that row that says which plan the two
bars underneath are about. It wraps now.

**And one register explained itself twice on the day it is empty.** A tab that
opens with a description AND hands the grid an `empty=` sentence shows both on a
council's first day, one above the other, in two weights. Two of these existed,
both in Fees & Charges. The only difference between the two sentences was that
the empty state's version points at the next step, so on an empty register the
empty state is the one that survives.

## Privacy, proved in the browser rather than at the API

`db/securitytest.js` drives 145 resident-reachable routes as resident B against
resident A's objects. It is thorough and it is about the API.

This is about the screen, and that is a different question. A response can be
correctly scoped and the app can still put somebody else's name in front of a
resident: a list cached across a sign-out, a duplicate-request panel naming the
original reporter, a notification body composed for somebody else, a summary
tile counting the whole council. None of those are API faults and none of them
would fail that suite.

So the sweep creates two residents whose details are deliberately unmistakable:
a surname, a first name, an email, a street and a request reference that occur
nowhere else in the demonstration data. Resident B lodges a request at B's own
address. Resident A then signs in, and **every screen's rendered text is scanned
for all five of B's tokens** on the way past.

Scanned in both spellings, on purpose. `innerText` is what a person can read;
`textContent` also returns what is in the DOM but hidden: a collapsed panel, an
aria-hidden node, a row scrolled out of a virtualised list. For a privacy scan
the hidden copy is the more interesting one, because a name that is in the page
is a stylesheet change or a View Source away from being read.

**29 screens across two roles, 5 tokens, no hit.**

Then the same five tokens against **every resident API endpoint that takes no
path parameter, twice, once per role: 39 of 41 as a resident and 41 of 41 as a
councillor, 80 responses in all, none carrying a token.** The two a resident
cannot read are the councillor endpoints, which returned 403 to a resident who
is not a councillor, which is the product being right. Why it runs twice rather
than once is in the section on the gaps below, and it is the more interesting
half of the story.

The last of those calls is the one worth naming. `check-duplicates` is the one
endpoint in the product whose entire job is to tell a resident about somebody
else's report, so it is given **B's own request type at B's own address**, which
is the input most likely to produce a leak and the one a kinder test would never
send. The response carries the other report's type, status, report count and
relative position, and no name, no customer id and no exact address.

**And the probe tokens are proved to be findable.** A scan that matched nothing
because it was looking for nothing reads exactly like a clean app, so B's
request is read back through a staff session, where it certainly should appear,
and the sweep fails if staff cannot see it either.

## Testing

Every finding above is held by a ratchet, because a measurement taken once is a
fact about one afternoon.

`db/staffnavtest.js` at **204 checks, 0 failures.** Five new sections: secondary
body text is one grey; no register explains itself twice on the day it is empty;
every deliberate ellipsis says what it hid; the split meter prints a name it can
fit and a figure somebody can read; and the browser walk still reaches the whole
product.

`db/residentmoduletest.js` gains a section of six: both controls live in the
kit rather than in a screen, every disclosure names its own contents, no screen
defines its own opening paragraph, the in-app-delivery sentence is composed
once, a privacy consequence is never drawn as a field hint, and the browser walk
that produced these numbers still does the five things it exists for, the
councillor pass and the two-role scan among them.

`db/staffnavtest.js` also holds the walk itself to three properties it lost once
each, every loss of which read as good news: it reloads when a click fails, it
reports its reach and exits non-zero when it could not get to the product, and
its record drill opens every tab rather than the one called Documents. A harness
cannot check that it has not been simplified, so the suite does it.

Each section carries a recognition control, and this delivery is the reason they
are not optional. Three of the four staff sections scan for a pattern that has
been removed from the product, which means a broken scan and a clean app look
identical. The ellipsis section is proved against the 38 call sites that are
still there; the grey section against the 256 uses of the colour that is
supposed to be there; the empty-register section against the conditional form
the two call sites were converted to.

### One check in the gate was reporting on the build machine, not the product

Worth telling you because it cost a gate run. The public-holidays suite asserts
that an ordinary public address IS accepted for the holiday sync, which is the
other half of the promise that an address inside the council's own network is
refused. The product decides which of the two an address is by resolving it.

On your PC that resolves. In the isolated container these builds are made in it
does not, so the product correctly answered "that web address could not be
resolved" and the suite called it a failure. The product was right and the check
was reporting on its own network.

The check now asks the network first, with the same lookup the product makes.
Where there is public DNS the assertion is unchanged. Where there is not, what
is asserted instead is the half that is still provable and is the half that
matters: that the refusal says "could not be resolved" and NOT "inside the local
network", so the SSRF guard cannot have quietly become a blanket refusal that
passes the suite by refusing everything.

### The gate

`DATABASE_URL=… bash release-check.sh` green on all 95 suites, then packaged and
verified from a clean extract of the zip. The file count, the content identity
and the suite total go with the delivery rather than in here: they are computed
FROM this file among others, so a copy of them inside it could never be right
about the package it is part of.

## The two gaps I left open, now closed

I said two things were not covered. Both are, and the second one paid for
itself twice.

### Every tab on a record, not the first

The drill used to open the first row of a register, click the tab called
Documents if there was one, and measure that panel. A record with fourteen
panels contributed one number. I called finishing it a bigger harness than that
one; it was not. A record's tab strip is the `ScreenTabs` component, every tab
in it carries `role="tab"`, and the panels are reached by clicking them.

The drill now measures the record as it opens and then every tab on it, capped
at sixteen per record so that one long strip cannot turn a sweep of the product
into a sweep of one record. **The cap is reported when it bites** rather than
applied quietly, because a cap nobody is told about is the same silence this
sweep exists to break. No record in the product reached it.

**303 screens measured, 0 destinations unreachable**, and the extra panels turned
up no new faults. What they did turn up is worth knowing: **only two records in
the whole staff app have a tab strip at all.** Reports to Council has three
panels and the Process Register has six. Every other record in the product
stacks, and the ones that stack measure between 1.1 and 1.2 screens, so the
stacking is not costing anything. The heaviest of them, the employee record at
1,588 characters, is 1.2 screens tall with a longest single run of 287
characters: eight field-level notes, each attached to the control it is about,
and two of them about a field that moves money. That is the product doing its
job, not a wall of text, and it was left alone.

### The app as a councillor, which nobody had ever measured

`property.customer.is_councillor` is set by staff on the Customer 360 screen and
the server resolves it on every portal request, because Councillor Requests are
an elected member's channel into the organisation rather than a resident
service. So a councillor's drawer is a different drawer, and the sweep had only
ever signed in as an ordinary resident.

The sweep now walks it twice: once as a resident, then it sets the flag, reloads
and walks **only the entries that are new**, because measuring the shared ones
twice would pad the numbers while telling nobody anything. **18 destinations as
a councillor, 1 of them new**, and it is scanned for the same five tokens as
everything else. It matters more there than anywhere: a councillor screen is the
one place in the resident app whose job is to show work that came from other
people.

That pass found something about the sweep itself. With the flag set, the two
councillor endpoints that refuse an ordinary resident start answering, and the
API scan jumped from 39 of 41 to **41 of 41**. That looked like better coverage.
It was a weaker test: the scan had stopped being a scan of what a RESIDENT can
read. So it runs twice as well, once per role, and it is now asserted that the
resident pass still collects its two refusals and the councillor pass does not.
**80 responses across two roles**, five tokens each, no hit.

## What is still not covered, precisely

- **A resident with no linked property** would walk a third menu, and does not
  get a pass of its own. The module switches, which change the drawer in the
  same way, are covered by `residentmoduletest.js` statically rather than in a
  browser.
- **The drill opens the first row of each register**, so the record screens
  measured are one per register rather than a sample across them.
- **The staff app has no design-token module**, so the grey normalisation holds a
  line rather than removing the possibility. A council changing their brand
  colour still only changes one value; these greys are neutrals and were never
  theirs.
- **Horizontal reflow at 200 per cent zoom** is covered by its own suite and not
  by this walk, which runs at one width per app.

## Running it

Nothing changes. `Start.bat` for the API on port 3000 and the staff app on 5173,
`Start-Resident-App.bat` for the resident app on 8081. Close the old server
window fully before restarting, then check that `http://localhost:3000/health`
shows `one-product-two-halves-2026-10-10c`.

To run either sweep yourself, from `db/`:

```
DATABASE_URL=… node shot-sweep.mjs <tag> --drill            the staff app
DATABASE_URL=… node shot-resident-sweep.mjs <tag> --drill   the resident app
DATABASE_URL=… node shot-sweep.mjs <tag> --only "Budgets"   one staff screen
```

`--drill` is what opens the record behind each register and every tab on it, and
it roughly doubles the staff run to about thirty-five minutes. Add `--shots` to
either to keep the screenshots.

Both exit non-zero if anything on any screen is cut off with no way to reach it.
The staff one also fails if it could not reach the product, which is the check
that would have caught a run reporting 166 clean screens out of 252. The
resident one fails if any of the other resident's five details appears on any
screen or in any response, in either role, or if the councillor flag stops
changing what the app offers.
