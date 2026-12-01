# The four things, finished

Build `setup-2026-10-24f`

You told me to work through and fix everything I had just called an issue.
There were four. The first was delivered last time; these are the other three,
and a fourth thing fell out of doing them that was worse than any of them.

Along the way I went back to Woollahra's own page to settle the two fee
caveats, and one of the things I told you last time turns out to have been
wrong. That correction is in here too, at the end, because a figure seeded into
this product is a figure the product is asserting.

## 1. The screen budgets, and the one that was real debt

Of the three numbers I quoted you, **only one was real**: the 33 screens still
using the browser's own confirm box.

The other two I will not pretend about. The 69 "save gaps" and the 11 "missing
filter chips" had each already been read twice by earlier passes, every site
commented in place with the reason it is correct, and the file that holds the
budget says in so many words: do not lower this by converting one of the rest,
read its comment first. Lowering either number would have been churning code to
move a number, which is the opposite of what you asked for.

So the confirm boxes are gone: **33 files converted** to the product's own
confirmation dialog, and the budget is now **nil**. A browser confirm box is a
grey system box with OK and Cancel in it; the product's own says what will
happen, names the consequence, and asks for a reason where one belongs.

Then I went looking for the gap that was genuinely still there, and found it.
Of 69 disabled buttons across the staff app, **68 said nothing on the button
itself** about why they were disabled. An officer hovering a dead Save got
nothing. All 65 that needed one now carry a sentence, and there is a **new
ratchet at nil** so the next one cannot arrive quietly.

## 2. The resident app's five

Done, and the interesting part is why they were there. Four of the five were
tap targets below the 44-pixel minimum: a close button at 24 pixels, a clear
button, a back arrow at 40 by 32, a remove button, a star. Every one of them
had a `hitSlop` on it, which is React Native's way of enlarging a tap target
without enlarging the button.

**`hitSlop` does nothing on the web.** The resident app ships as a web PWA, so
every one of those was a 24-pixel target on a phone with a developer's comment
beside it saying it was 44. They are now actually 44, and the budget is nil.

The checker was also taught to resolve a style reference to the stylesheet it
comes from, with its own probes, because the old one could be satisfied by a
number written in a comment.

## 3. Appointment hosts and the council's letters

Both of these were on the "set up on the screen" list with a reason written
beside each, and when I read the reasons again neither one held up.

**The hosts.** The reason said a host's availability is "a decision about how
the counter runs rather than rows anybody holds in a file". Both halves are
true and the conclusion does not follow: a decision about how the counter runs
is exactly the thing a council HAS written down, usually as the roster. A
council with thirty hosts was being asked to key thirty weekly patterns into a
screen one at a time. The thing that genuinely cannot be loaded is the
**appointments**. A booking is a commitment to a resident on a date, the old
system keeps making them until the day it is switched off, and a week of loaded
bookings is wrong by the weekend. That argument is about the bookings and it was
being used to justify not loading the hosts.

There is now a loader, and it reads a roster the way a roster is written:
`Mon-Fri` is expanded, `Monday, Wednesday` is a list, `9:30am`, `1000` and `9`
are all times of day. Four things are refused rather than loaded, and none of
them is something the database would have caught: hours the wrong way round, an
appointment longer than the host's own window, a range that runs backwards
through the week, and a word that is not a day. Each of those produces a host
the app offers and no time under, which a council would discover from a resident
who could not get an appointment.

**The letters.** The reason said a loader "would move the words and not the
approval, which is the part that matters, and would leave a council sending
letters nobody had read". That is a real risk and the answer to it is not to
make somebody retype forty letters. It is to load every template **switched
off**, so the words come across and the approval does not. A loaded template
cannot be picked by an officer until somebody opens it, checks its merge fields
and switches it on, which is the same gate the old reason was asking for, now
enforced instead of achieved by making the import impossible. The load reports
how many are waiting, as a warning rather than a clean finish, because it is the
one thing left to do.

Three things in a letter body are refused by name rather than stripped
silently: a script tag, a stylesheet and an inline event handler. None of those
is ever part of a letter. Everything else is kept **exactly as the council wrote
it, inline styles and all**: this loader deliberately does NOT use the
knowledge-base sanitiser, because that one drops `style` and the print route
honours a template's own styling on purpose. Sanitising here would quietly
restyle a council's letterhead to look like somebody else's.

The resident **notice** templates are still not loadable and should not be: each
one is keyed to an event this product raises rather than to anything another
system had, so the list ships complete and a council changes the wording of the
ones it uses.

### And the defect that fell out of it

Switching a loaded letter on is the step the operator is told to take next, and
doing it **raised a raw database error**. The schema allows one ACTIVE wording
per generated letter, with retired wordings keeping theirs on purpose, and
nothing in the product knew that. What reached the officer was
`duplicate key value violates unique constraint
"uq_document_template_correspondence_kind"`, which says neither what is wrong
nor what to do.

This was reachable from the screen before any of this work; the loader made it
easy to reach. Switching one on now retires the one it replaces, in the same
transaction, and says which. The retired wording is kept rather than deleted,
because somebody will one day be asked to produce the letter that was actually
sent.

## 4. The parking rules that could not be expressed

Two gaps, both found by setting a real council's published scheme up and
discovering the module could not hold it.

### One fewer permit for each off-street space

The module had three answers to a garage: ignore it, record it, or refuse the
permit outright. The commonest rule in NSW is the fourth one, **one fewer
permit for each off-street space**: two permits a household becomes one where
there is a garage, and none where there are two. With only `refuse` available
that rule had to be modelled as "a garage means no permit", which is wrong in
the direction that matters: it refuses a household entitled to one.

There is now a fourth value, and the resident is shown the arithmetic rather
than the answer: "this area allows 2 a household, reduced by one for each
off-street space. With 1 space declared, 1 is available." The reduction comes
off the cap **before** the cap is tested, so the household gets the permit it is
entitled to, and the second application is refused by the reduced allowance
rather than by the area's cap.

The officer can now **set** that rule, too. The grid behind the parking rules
drawer promised that a permit type "is created in Permits & Approvals and given
its parking rules here", and there was nowhere here to give them: the route had
existed since the module was built and nothing in the staff app drove it. An
officer could read every type-level rule on that screen and change none of them.
They can now, including the visitor yearly cap, which the save route was not
writing at all.

### A permit that can be replaced

Woollahra publishes a **$35 replacement permit** fee and this module had nowhere
to put it, because every parking fee row was priced by which of the household's
permits it was. A replacement is not the household's third permit: it is the
same permit, printed again, because the first one was lost.

A fee row now has a **purpose**, so a reprint is priced once per type rather
than as a sequence tier, which is what it would have become, undercutting the
first permit's own price.

What a replacement changes, and what it does not, is the whole design:

- the **display code does not change**. It is on infringement notices, in
  officers' notes and in the permit register, and a permit whose public
  identifier moved because a sticker was reprinted would break all three.
- the **check number does**. The lost permit is a piece of paper somebody else
  now holds, and that number is what validates the permit offline. A
  replacement that left it alone would be a replacement that replaced nothing.
- the dates, the area, the vehicle and the entitlement are untouched. A
  resident who lost their permit has not bought another year, and a reprint
  that extended the permit would be twelve months for thirty-five dollars.

The fee is added to the permit rather than taken separately, so it is paid,
receipted and chased by the same routes as every other permit fee. A council's
own printing mistake is quoted at **nil** without anybody having to remember to
waive it, because a tick box somebody has to remember is a tick box somebody
forgets and a resident charged for the council's error. A staff waiver needs a
sentence. A resident can ask from the app and cannot waive their own fee. Two
officers pressing Replace at the same moment do not charge the resident twice.
An expired permit is refused with the reason: renewing costs the same and lasts
a year.

Each reprint is a **row**, not a counter, with its reason from a fixed list of
five, the resident's own words, the fee, and whether it came through the app or
over the counter. A council charging to replace a permit is asked sooner or
later why a resident was charged twice, and "the counter says three" is not an
answer.

### The question the replacement fee forced

This product's position is that **the permit is the record**: an officer looks a
plate up, nothing has to be on the windscreen, and the resident app says in so
many words that there is nothing to print. That is the better scheme and it is
still the default for every permit type.

But many NSW councils post a physical permit as well, and a council that posts
one is a council that gets asked to post another. So a permit type now says
whether the council posts one, **off by default**, so nothing changes for a
council running the record-only scheme: no replacement is offered, the resident
app keeps saying there is nothing to print, and the check number stays unused.

### And the column nothing read

The check number has existed since the module was built, with a documented
purpose, confirming a permit where an officer has no signal, and **no route in
the product ever read it**. An officer could not confirm a permit from the number
printed on it, and the holder was never shown their own.

Both halves are closed. The officer's check screen has a second panel, below the
plate lookup and deliberately not instead of it, for the case the plate cannot
serve: a resident holding a permit up at a counter. It answers in one sentence,
names the printing, and **names nobody**: no name, no address, no household,
so a number read off a windscreen cannot become a way of finding out who lives
where. A wrong number and a permit that does not exist get the same answer, so
it cannot be used to discover which permit codes are real.

The holder is shown their own number, but only where the council posts a permit
and only while that permit is current. This reverses a decision this product
made earlier and the reversal is argued in the code: withholding it was aimed at
stopping a screenshot working as a permit, which enforcement by plate lookup had
already made impossible, and the cost was a column with a purpose nothing served.

## The Woollahra fees, and a correction

I checked the council's own resident parking permit page again. Of the two
caveats, one is settled, one is not, and **a third thing I told you last time
was wrong**.

**Settled.** The resident fees carry the sentence "The following fees and
charges are applicable until 30 June 2027" on the council's own page, so they
are current rather than last year's. All five are now seeded, including the
$35.00 replacement permit, which is the fee the work above made it possible to
hold.

**Still open.** The conditions document that would settle the visitor period
could not be read. The entitlement is published as "per year" in one place and
"per financial year" in another, and it stays seeded as the financial year,
which is what the resident-facing wording implies and what a council sets fees
against. I would rather leave that written down than close it with a guess.

**Corrected, twice.** Last time I told you the pensioner second permit was
$89.00 and not the $40.85 in the seed. **That was wrong. $40.85 is what the
council publishes**, and the seed was right all along. The seed is unchanged and
I am sorry for the noise.

And the general off-street rule I attributed to Woollahra is **not on their
page**. Their only off-street rule is the Rose Bay exception for three named
streets, which this seed already carried correctly as the stricter "any space
refuses". So the `reduce` rule above exists because the shape is real in NSW,
**not** because this council publishes it, and the seed does not pretend it does.
Their resident permit type keeps `ignore`.

One inference remains in that file, and it is now labelled as one: the two
permits a household. The page prices a "1st permit holder" and a "2nd permit
holder" and stops, which is a fee table rather than a cap, and the council
states no maximum anywhere that could be read.

## One thing I have not done, and want your view on

There are **109 strings in the staff app** that contain an em dash or an en
dash, all of them pre-existing product prose in tooltips and labels. Your rule
about long dashes is one I follow in everything I write for you, and I have not
assumed it extends to text inside the product. Say the word and I will sweep
them in the next delivery; they are a mechanical change and the suites would
catch anything that moved.

## In the zip

Gate green, 113 suites, 0 failures. Parking is at 304 checks, the module
onboarding suite at 319, route coverage still at **nil** uncovered routes.

Start as always, with the old server window fully closed first:

- `Start.bat` for the API on :3000 and the staff app on :5173
- `Start-Resident-App.bat` for the resident app on :8081
- `http://localhost:3000/health` should show `setup-2026-10-24f`
