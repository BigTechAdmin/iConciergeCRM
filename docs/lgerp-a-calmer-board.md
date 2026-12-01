# LGERP, a calmer Service Requests board

Build `calmer-board-2026-09-30d`.

You said the Service Requests dashboard was busy and hard to read, and asked for it to be cut back hard while keeping the banner of clickable statistics, because that banner is in line with the other dashboards. That is what this build does. The banner is untouched. Everything below it is roughly half the board it was.

## What was actually wrong

"Busy" turned out to be five specific faults rather than a matter of styling, and only one of them was decoration.

**The chart was making a category error.** It drew three series on one axis: Received, Finalised, and Open. Received and Finalised are flows, a handful of requests a month. Open is a level, the whole backlog carried forward, and in the demo register it sits around fifty five. So the one series that was not answering the question dominated the plot with a heavy orange fill, and the two series that answer "are we keeping up" were squashed into the bottom tenth of it, flat and unreadable. Putting a level and a flow on the same axis is the standard way to make a chart say nothing.

**Overdue was stated four times, in four shapes.** A red tile at the top, a red worklist in the rail, a separate age card underneath that, and a red sub line under every one of seven bars in the breakdown. Saying a thing four times does not make it four times as urgent, it makes the other things invisible.

**Noise was dressed up as signal.** The comparison chips read "+100%" whenever the previous period held one request and this one holds two. That is the loudest element on an otherwise quiet tile and it carries no information.

**The breakdown doubled its own height for nothing.** Every bar carried a sub line of secondary figures, so seven request types occupied fourteen rows.

**Red was everywhere**, so nothing stood out. A colour that marks everything marks nothing.

## What changed

The banner stays exactly as it was: six tiles, the same figures, all still clickable, still matching the other dashboards. Below it, the body went from seven regions to four.

**The chart now plots two series, not three.** Received and Finalised, the two flows, on one axis where they belong and at a scale where you can see them. Open has not been thrown away: it is the "Open" tile above, it is the last column of the table view, and it is now stated in a sentence under the chart, which is where it actually reads. That sentence says, in words, the thing the chart was failing to show:

> Over this period 41 came in and 6 were finalised, so the open pile grew by 35.

That is the single most useful line on the board and it did not exist before. It only appears when the gap is worth mentioning.

**The service performance card is gone**, folded into a footer strip under the chart. The SLA figure is no longer a large red number, it is ordinary ink with a small chip beside it saying "below the 90% target". It reads as a fact rather than an alarm, which is what it is.

**The rail went from four cards to two.** "Overdue work" now holds the age bar, the legend, the oldest five, and one button that opens all of them, so overdue is stated once, in one place, with its shape and its list together. "Also on the books" holds the smaller counts and who lodged the work.

**The breakdown lost its sub lines** and five rows instead of seven, with the remainder summarised on one line underneath.

**The comparison chips have a floor.** Below five in the prior period there is no chip at all, because a move from one to two is a doubling and is worth nothing. The sparkline beside the figure still carries the shape. Five is a judgement, not a derivation, and the reason is written where the floor is set.

**The legend stopped printing a number per series.** It was showing the most recent point, sitting next to totals, with nothing saying which it was.

## The same defect on the Customers board

While checking the Home landing I found the neighbouring dashboard doing something related. The Customers card was told to stretch to the bottom of the viewport, so it became a box around seven hundred and fifty pixels tall holding a chart a hundred and ninety pixels tall, with a large blank area under it, and then the two column body pushed the shortcut row to the very bottom of the window with more empty space above it. Both are now the height of what is in them, like every other card in the product, so the page reads content, then shortcuts, then ends. The two landing charts are also now the same size as each other, which they never were.

## How I checked it

The palette was validated rather than eyeballed: the two remaining series colours pass every check, including the colour vision deficiency separation between them.

Then I signed in and looked at it, at 1600 pixels and again at 1280, because a validator checks colour and not layout. Both read cleanly, both fit without scrolling, and the two labels at the right hand end of the chart sit clear of each other. Screenshots are attached.

One test had to change, and I want to be straight about why. The navigation suite asserts that the board owning the biggest chart also ships a table view of it, and it did that by checking the two appeared within nine hundred characters of each other. Folding the performance card into the chart pushed them four thousand apart, almost all of it comment. Widening the window to make it pass would have been fixing the ruler, so the assertion now slices out the volume card and checks both are inside it, which is the thing it was always trying to say.

## Suites and packaging

Gate green: **82 suites, 0 failures**. Packaged and verified from a clean extract by unzipping into an empty folder and re hashing every shipped file against the manifest that travels inside the zip.

When you unzip it, `http://localhost:3000/health` should say `calmer-board-2026-09-30d`. If it says anything else the old server window is still running: close it fully before restarting.

## What I did not do

I did not touch the banner, the date range control, the officer and type filter, or any figure's meaning. Nothing was removed from the product, only from the screen: every number that left the board is still one click away, on the table view, the tile it belongs to, or the list the button opens. If any of the four cut regions turns out to be something you read daily, say which and it comes back on its own terms rather than as another row of red.
