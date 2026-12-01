# Stores and inventory

Build `stores-2026-10-18a`

This is the third delivery of the six absent modules, and the one that closes the
last gap in a works cost. Up to now the only way a bag of cold mix reached a job
was as a supplier bill coded to it by hand, which means the cost arrived weeks
after the work, in the wrong month, attributed by somebody reading a docket.

In the register I sent you, inventory management was 0 met, 0 partial, **22
absent** (20 functional, 2 non-functional). There was nothing underneath it at
all: no item, no location, no quantity, no movement.

## The one decision that shaped the module

**Stock on hand is a ledger of movements, not a field.**

Every receipt, issue, return, stocktake adjustment, transfer and revaluation is a
row in `property.stock_movement`, and nothing else in the module writes anywhere
else. The quantity and value shown against an item at a location live in
`property.stock_item_location`, and that table is documented in the migration as
a **cache**: it is the running total of the movements and can be rebuilt from
them to the cent.

The alternative is the usual one. Keep a quantity on the item, add to it on a
receipt, take from it on an issue. It is less code, it is faster, and it works
until the first time somebody asks why the figure says 46. Then there is no
answer, because the number is not derived from anything. Worse, there is no way
back: a quantity that has drifted cannot be corrected except by typing over it,
which is the same act that caused the drift.

So the module can answer three questions with three different computations and
assert that they agree:

| What is asked | Where the answer comes from |
| --- | --- |
| What does the store say it holds? | the sum of `stock_item_location.value_on_hand` |
| What has actually moved? | the sum of `stock_movement.value` |
| What does the council's balance sheet carry? | the balance of account `1500 Stores Inventory` |

The Stock Valuation screen shows all three side by side, and **names both
differences separately** when they disagree, because they mean different things.
The cache being out from its own movement ledger is a fault in this module. The
movement ledger being out from the general ledger means a journal was posted to,
or reversed out of, the inventory account from outside stores: a manual journal,
or an accounts payable invoice coded straight to inventory. Collapsing those into
one "difference" figure would send a council looking in the wrong place.

## The things that refuse, and why

Almost everything that goes wrong in a store goes wrong quietly, so most of what
was built is a refusal that names the item.

**Stock that would go negative is refused at the counter.** Not at the end of the
month, and not silently absorbed. The refusal says what the location holds, what
is being issued, and what it would take it to. The one exception is an item
marked as allowed to go negative, which is what a **bulk tank** is: a tank is
dipped rather than counted, so a litre of apparent overdraw is its ordinary
state. On a box of bolts it is a mistake somebody has to find, and finding it
later is the expensive way.

**The refusal comes before the press.** An issue batch returns, with its lines,
what is on hand at that location for each one, and the refusals it would hit. So
a storeman standing at the counter is told about the line that cannot be met
while the person is still in front of him, rather than after he has keyed forty
lines and pressed Post. Posting is still refused outright if it is attempted, and
refused before any journal exists, so a batch is never half posted.

**An uncounted stocktake line is left exactly as it was.** It is not a line
counted at zero. A sheet somebody got half way through would otherwise write off
the part of the store nobody reached, and the first time that happens a council
stops believing its own stocktakes. The posting reports how many lines it
adjusted and how many were never counted, as two separate numbers.

**A stocktake variance has somebody's name on it.** Recording a count without
saying who counted it is refused, because posting the variance writes a write-off
to the general ledger and one with nobody's name on it is not an adjustment
anybody can stand behind.

**Nothing in a fuel file is guessed.** A plant reference the council does not
recognise is named, every row in the file is kept exactly as it arrived, and the
import cannot be posted until a person has mapped each unrecognised row,
corrected it, or excluded it. Dropping the rows that did not resolve would be
worse than refusing: a litre of diesel guessed onto the nearest grader is a works
cost on the wrong road and a fuel tax credit claim that cannot be substantiated.

**A location still holding stock cannot be closed, and an item still holding
stock cannot be archived.** Either would leave value on the balance sheet with
nothing on screen pointing at it.

## The two places the obvious answer is wrong

**An issue does not change what the rest of the stock is worth.** The rolling
average is recomputed only when stock comes IN. The obvious implementation
divides the remaining value by the remaining quantity after every issue, which
drifts by a cent at a time and ends the year somewhere else. Handing stock over a
counter cannot make the remainder worth more or less, so it does not.

**A return is priced at what the job was charged, not at today's average.** A
return line that names the movement it is reversing takes that movement's unit
cost. This is what the requirement means by matching the original issue price for
accurate budget crediting, and the difference is real: the suite proves it by
taking a delivery at a higher price between the issue and the return, so that
today's average and the price the job paid are two different numbers. Crediting
the job at the average would leave it wrong by the gap, and nobody would ever
look.

## The rest of what it does

**A receipt** takes a delivery into a location at the cost on the docket and
posts one journal: the inventory account debited, and the credit going to the
account each line's purchase order names, or to the accrual account where there
is no order behind it. A line with no cost on it is refused outright, because
accepting it would put the stock on the balance sheet at nothing and drag the
average of everything already there down with it.

**An issue batch** is saved line by line as it is typed. That is the whole shape:
a line is a row in the database the moment it is entered, and posting is a
separate act. Forty lines held in a browser is a storeman's afternoon, and a
timeout should not cost it.

**A transfer** moves stock between locations immediately, at the sending
location's own average cost, and writes **no journal at all**. The same council
owns the same diesel, valued the same way, so there is nothing for the ledger to
say. The obvious implementation posts a journal to itself and leaves a council
reconciling a pair of entries that cancel. It is refused out-first, so a transfer
of more than the sender holds has not arrived anywhere.

**A stocktake** generates a sheet for a location, a category or a run of bins,
and snapshots the expected quantity on each line at that moment. The snapshot is
the point: comparing a count taken on Tuesday against the quantity on Thursday
measures the week's issues rather than the discrepancy. A count can be taken in
an **alternative unit**, 460 kilograms of M16 bolts rather than 3,082 bolts,
and both figures are kept, because a variance nobody can check against the sheet
in the counter's hand is a variance nobody will accept.

**The stock cost file** is what the requirement asks for by name: what was
receipted, what was invoiced, and the difference, with three states rather than
two. "No invoice yet" is the ordinary state of a receipt taken yesterday and is
not a variance; it becomes one when the invoice arrives at a different price, and
the council's own threshold decides which of those are material.

**A value adjustment** moves the value and not the quantity, needs a reason, and
is a separate permission. It is for emulsion that has gone off, not for a
quantity that is wrong: a wrong quantity is counted on a stocktake.

**The reorder report** says what is below a minimum and what is below a safe
level, as two lists, with the shortfall and what to order. An item appears only
once it has a level set on it, because an item with neither has not been given a
level to be below, and guessing one would fill the screen with noise.

## Who may do what

The requirement asks for stores access to be controlled by role, and the
read-and-edit ladder cannot express what a store actually needs. Four acts are
named separately:

* **stores.issue**, handing stock over the counter and taking a return.
* **stores.receipt**, receipting a delivery onto the balance sheet.
* **stores.adjust**, covering a stocktake variance, a value adjustment, a reversal:
  every way the figures can change without anything physically arriving or
  leaving.
* **stores.config**, the units, categories, locations and the three accounts
  every issue in the council posts through.

The third is the one that matters. A store where the person who counts the shelf
is also the person who may post what the count found does not have a stocktake,
it has a formality. A storeman holds view, edit, issue and receipt, and can do
the whole day's work without either of the last two.

## Where it sits in the ledger

Two accounts arrive with the module. `1500 Stores Inventory` is the balance sheet
account the value of the store sits in; the existing `1400 Property, Plant &
Equipment` is for assets the council depreciates and a pallet of road base is not
one. `5420 Stores Write-offs & Adjustments` is where a stocktake variance goes,
deliberately its own account rather than a line in materials, because an auditor
asks what the stores discrepancy was for the year and "it is in with the
materials" is not an answer.

## Three defects found and fixed on the way through

All three were in code written this session, and all three were found by a suite
rather than by reading:

* **A receipt line with no cost was accepted at zero.** The check was written as
  "the cost must not be negative", and an absent cost reads as zero, which is not
  negative. A delivery of forty tonnes of road base would have gone onto the
  balance sheet worth nothing.
* **A stocktake line counted and found exactly right was never stamped as
  counted.** The stamp was inside the loop over the variances. The best outcome a
  stocktake has was the one case left reading "never counted", which is the
  figure a council uses to decide which aisles still need checking, so it would
  have sent somebody back to count the shelves that were already done.
* **The fuel file was read as UTF-8.** Almost no council export is: a file out of
  a fleet system is routinely Windows-1252, and read as UTF-8 every apostrophe
  and accent in it becomes a replacement character, so a docket reference stops
  matching the paper. It now goes through the shared decoder the other import
  screens use, which works out the character set and says on screen what it
  decided rather than deciding quietly.

## What runs this

* **Stores and Inventory** in the staff menu, thirteen screens: the dashboard,
  the catalogue, issues and returns, receipts, stocktakes, transfers, fuel
  imports, the movement ledger, the valuation, the stock cost file, the reorder
  report, the reference lists, and the settings.
* Switching the module off in Administration → Modules takes every route away and
  says which module did it. Nothing already in the ledger moves, because the
  value was always an ordinary asset balance.
* A sample fuel file is in `docs/sample-fuel-import.csv`, with two deliberately
  unrecognised plant references in it so the refusal can be seen working.

Nothing is public, and nothing about this module reaches a resident: a bag of
cold mix going out to a council road involves no customer at all.

## What is next

Three of the six absent modules remain: contract management beyond the register,
and the cemetery, leases and licences, and legal matters registers. Contract
management is next, because a contract is what most of a council's materials and
most of its plant hire are bought under, and the register on its own cannot tell
anybody what has been drawn down against one.

## The bowser feed (WP10.13)

Migration 0427. Screen: Stores and Inventory, Fuel imports, then Bowser feed.

Once the council's fob-based bowser system is operational, it writes its transaction file to a folder on the server, either directly or through the vendor's file drop. LGERP reads that folder every fifteen minutes.

- **Setting it up.** The administrator sets `FUEL_PICKUP_DIR` in the API's environment file to that folder and restarts the API. The folder is never typed on a screen. Where one server hosts several councils, a subfolder named by the council code is used when it exists. A stores officer with stores.config then says which tank the bowser draws from and which stock item it dispenses, names the bowser system, and switches the feed on.
- **Each file once.** A file is recognised by the hash of its contents, so a file the bowser writes twice is never loaded twice. A file that has been read is moved to a `processed` folder beside it. A file refused outright (for example, one with no litres column) is left where it is and reported.
- **The same batch as a file loaded by hand.** The fob or plant reference resolves through the plant number, the registration, or a mapping made before, so a fob mapped once is recognised in every later file. A column headed Fob, Fob ID or Tag is read as the machine, as Plant, Vehicle, Unit and Asset already were.
- **Nothing is guessed.** A fob nobody has mapped is held on the batch for an officer to map, correct or exclude, exactly as before.
- **Posting.** By default a batch from the feed waits in Fuel imports for an officer to post it. A council can choose to have a batch posted straight away, but only when every row in it resolved; a batch with anything held is never posted by the feed.
- **Read the folder now** does the same thing on demand.

The file layout follows the existing fuel import (columns found by name). The exact export from the council's chosen bowser system is to be confirmed when the hardware is installed.
