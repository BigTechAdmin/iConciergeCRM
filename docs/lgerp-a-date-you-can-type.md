# A date you can type

Build `setup-2026-10-26e`

You asked for three things: let people type a date, tell you what else needs
fixing before a council goes live, and say whether everything works. All three
are below, and the first one turned out to be hiding something worse than a
missing convenience.

## 1. A date you can type

Every date in the resident app was a button that dropped a month calendar down.
There was no way to type one at all.

**And the calendar refused every day before today.** Put those two together and
the date of birth on the identity screen could not be answered by any means: the
box could not be typed in, and every day that could have been somebody's
birthday was greyed out. The same was true of the date on a document the council
asks to see, which is always in the past.

The control is now a text box with the calendar beside it, in one shared
component, so every date in the app changed at once:

- It takes the shapes a person actually types, day first, which is what an
  Australian writes: `27/10/2026`, `27-10-2026`, `27.10.26`, `27102026`,
  `27 Oct 2026`, `27 October 2026`, and `2026-10-27` because that is what comes
  out of a spreadsheet.
- **It never rolls a wrong date over.** `31/02/2026` is refused with a sentence
  rather than quietly becoming 3 March. A date box that silently changes what
  somebody typed is worse than one that asks again, because nobody looks twice.
- A field that asks for a historical date now accepts one, in the box and on the
  calendar. A field that will not take a past date says so when one is typed,
  so the keyboard cannot put in what the calendar refuses.
- Whatever cannot be read is **kept on screen** with a line saying what is
  wanted. Clearing the box because it could not be understood loses the typing
  and explains nothing.

The staff app already uses the browser's own date control everywhere, which has
always been typeable.

## 2. Two things the measurement found

**My own regression from the last build.** Shortening register cells to one line
put a tooltip on the cells that held plain text and not on the ones that held
anything else, so on four screens text was cut off with no ellipsis, no tooltip
and no way to read the rest. Eighteen cells. The tooltip is now taken from the
whole cell whatever it holds, and the clip is on the cell and on nothing inside
it. The sweep that found it reports **0 unreachable regions** on all 295
screens.

**Our own walk scripts could not get into a real council install.** Ten of them
sign in and, when asked to change the published password, type `Lgerp!2026`,
which the password policy correctly refuses because it is built from the
product's own name. On a demonstration install the change is not asked for, so
this never showed; on a **clean** install, which is what a council goes live on,
every one of those scripts stopped at the change-password screen and reported
that the menu had no entries. Fixed, and worth knowing: the policy does what it
says.

## 3. Does everything work

I ran the whole menu against an install with **no demonstration data at all**,
which is the install a council actually goes live on and is not the one we
normally measure. 303 destinations, **295 measured, 0 unreachable, 0 screens
that failed to come up, 0 clipped regions**. Empty registers, dashboards with
nothing to count and charts with no rows all behave.

Plus the gate: 113 suites, 0 failures, every HTTP route named by at least one
suite, a fresh install built and booted from the packaged zip.

That is as far as this environment can take it, and the honest answer to "does
everything work" is: everything that can be checked here, does.

## 4. What is actually left before a council goes live

Ranked by what would hurt, and separated by whether I can close it from here.

### Must happen first, and none of it can be done in this environment

1. **Nobody has ever run the Windows installers.** Thirteen PowerShell scripts
   and fourteen launchers: Setup, Start, the service installer, Backup, Restore,
   Upgrade, Rollback. They are parsed and balance-checked and **not one has ever
   been executed**, because there is no PowerShell here. A single unbalanced
   brace is a council that cannot install at all. This is half a day on one
   Windows machine and it is the first thing I would do.
2. **Restore a backup, for real.** `Restore.bat` has never been run. A backup
   nobody has restored is a belief, not a control, and it is the first evidence
   an ISO 27001 auditor asks for.
3. **Rehearse the upgrade and the rollback** on the pilot's own data, before
   there is a reason to need them.
4. **The council's own credentials.** Email, the payment gateway password,
   identity checks, push. Each screen says what is still missing before it can
   go live, and nothing is guessed on the council's behalf.
5. **Two decisions that are theirs, not ours.** The retention defaults need the
   council's records manager to confirm them, and encryption at rest is off by
   default. Both are defensible as they stand and neither should be decided by
   us.

### Should happen before or during a pilot

6. **An independent code and security review, and a penetration test by a
   person.** Every suite that is green was written by me against code written by
   me. Ten thousand checks is a measure of effort, not of correctness.
7. **A screen reader, used by somebody who depends on one.** The audit driver
   reads Chrome's accessibility tree, which is much better than nothing and is
   not the same thing.
8. **A rates officer, a records officer and a payroll officer on their own
   modules**, a day each, with the demonstration data. That will find more than
   another week of my testing.
9. **The resident app on a real phone**, and web push on a real iPhone, where it
   works only after the resident adds the app to their home screen.
10. **Edge on Windows.** Chromium on Linux is all that has ever rendered this.

### Known not built, so nobody is surprised

Infringements and penalty notices; companion animals beyond the dangerous-dog
register; a council-wide orders and notices register; a recurring food and
health inspection program; pool barriers and fire safety statements;
sundry-debtor dunning; the contributions works schedule; tenders and quotes.

### Built as seams, not integrations

Single Touch Payroll prepares and does not lodge. The Planning Portal has a
working inbound half. SMS, speech to text and the per-council native apps are
seams. **The Content Manager adapter is the one a council will assume works**,
because BTC resells the licences: the queue, the mapping, the retry and the
pending and failed states are real and the wire call is deliberately not.

### Two scale limits, measured rather than guessed

The public register shares a process with the staff app, so a busy public
register slows staff screens (356 to 153 requests a second under sixty
anonymous readers). And the job queue runs at 2.5 jobs a second per instance, so
a 20,000-notice dunning run takes over two hours with everything behind it
waiting. Both are fine at pilot size and both are real at council size.

## In the zip

Gate green, 113 suites, 0 failures.

Start as always, with the old server window fully closed first:

- `Start.bat` for the API on :3000 and the staff app on :5173
- `Start-Resident-App.bat` for the resident app on :8081
- `http://localhost:3000/health` should show `setup-2026-10-26e`
