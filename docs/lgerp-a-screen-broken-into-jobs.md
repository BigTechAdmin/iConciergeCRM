# LGERP, a screen broken into jobs

Build `a-screen-broken-into-jobs-2026-10-06b`.

You are right about the administration screens, and EDRMS Drop Folder was the worst of them. I measured it in a real browser before touching anything.

| | Before | After |
|---|---|---|
| Height at a 900px laptop viewport | **2,267px** | **1,016px** |
| Screens of scrolling | 2.5 | 1.1 |
| Before you reach the document queue | about a thousand words | one click |

The first screen and a half was prose and summary. An officer who came to answer "where is that document" read all of it, every time, before reaching the list that answers the question.

---

## What I did not do

I did not cut the explanations, and I want to be plain about why, because it was the tempting move and it would have been the wrong one.

On this screen the words are load-bearing. "Written is not captured" is the idea the whole module exists to protect: claiming custody of a document the EDRMS never received would take it out of both systems' disposal at once. "There is no text box for a path and there must never be one" is a security decision that somebody will otherwise helpfully undo. A screen that is calm because it stopped telling the truth is worse than a screen that is loud.

So nothing was deleted. Every sentence is still there, and the regression suite names eight of them individually and fails if any goes missing.

---

## What I did instead, in two moves

### 1. The screen became the jobs somebody arrives to do

Five tabs: **Overview**, **Queue**, **Send documents**, **Read answers**, **Settings**. Each panel is still exactly where it was, in the tab that uses it. One of them is on the screen at a time.

The chosen tab is remembered for the sitting, so saving a setting and coming back does not throw you onto the first tab. It is session storage rather than permanent, because which tab you were on is a fact about this sitting at the machine, and a shared council PC should not open tomorrow on whatever the last person was doing.

### 2. The paragraph that explains why became one line and a disclosure

The visible line has to carry the whole meaning on its own, because most people will never open the rest:

> **Written is not captured**, and the two are never added together.
> ▸ Why written and captured are counted apart

Each disclosure names what is inside it. Never "Learn more", which makes somebody open it to find out whether they needed it. They are built on the browser's own `<details>`, so the keyboard handling, the triangle and the screen-reader announcement come from the browser rather than from us.

---

## The three ways tabbing a screen loses things, and what stops each

This is the part worth keeping, because it is what makes the pattern safe to roll out.

**A hidden panel cannot warn anybody.** Putting the stale-documents panel behind a tab would hide the one number that means the integration has quietly stopped working, which is the exact failure this module exists to prevent. So the two numbers that matter ride on the tab strip itself as badges: documents written and never answered for, and documents held by a security marking nobody has mapped. Each sits on the tab that fixes it, each is a number rather than a colour, and each carries a title saying what it counts.

**Every control that said "below" breaks.** The summary tiles used to scroll down to the queue and filter it. Once the queue was its own tab, that click would have set a filter on a list nobody could see — a dead tile, and a silently lost feature. The tiles now switch tab and then filter. Four sentences that pointed at "Settings, below" or "the work list below" now name the tab.

**The words go.** Covered above, and asserted sentence by sentence.

---

## It is a pattern, not a one-off

`apps/web/src/ScreenTabs.tsx` is new and shared, which is the answer to your wider question. There were already **eight hand-rolled tab strips** in the staff app, each copied from the one beside it, and between them they got the same three things wrong:

- **No tablist and no tabpanel.** `role="tab"` on its own is not a tab: a screen reader announces "tab" with no set, no position, no "3 of 5", and the panel below belongs to nothing.
- **No arrow keys.** A tab strip is one stop in the tab order and the arrows move within it. Every copy made each tab its own stop, so a keyboard user on a six-tab screen pressed Tab six times to reach the content, and Home and End did nothing.
- **Nothing remembered.**

All three are fixed once, here. The kit also has `TabBadge` for the warnings, `Explainer` for the disclosures and `PanelHead` for block headings, so the next screen does not grow its own set.

**Where I would go next, in this order**, if you want me to keep going: Records Mapping, Disposal Authorities, Set Up Your Council, and System Users. They have the same shape, and the first two have the same records-officer audience as this one.

---

## What was checked

Gate green: **90 suites, 0 failures.**

- **21 new static checks** in `db/staffnavtest.js`, now 179. They hold the tab strip to the full ARIA pattern and the keyboard behaviour, prove the badges exist and are not colour alone, prove the tile still opens the queue, prove no rendered sentence still says "below", and name the eight load-bearing sentences one at a time.
- Verified in a real browser as well as statically, because density is not something a string check can judge: the tile switches tab and filters to `pending`, Arrow, Home and End all move the selection, and all eight sentences are present once the disclosures are opened.
- Re-run green alongside: EDRMS drop folder 178, map-offline 26, resident-app parity.
- `db/shot-edrms.mjs` is new, so the next person changing this screen can look at it rather than guess. It reports the page height in screens.

One small thing the work turned up: the ratchet that counts private chip builders counted the new shared `TabBadge` as a twelfth. The rule is "private to a screen", and a component exported from a kit module is the opposite of that, so the detector now excludes exported builders in a named list of kit modules. The list is named rather than inferred, because the cheap version of that exclusion is how a real private chip would walk through.

When you unzip it, `http://localhost:3000/health` should say `a-screen-broken-into-jobs-2026-10-06b`.
