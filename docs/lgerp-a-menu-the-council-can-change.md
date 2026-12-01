# A menu the council can change

Build `a-menu-the-council-can-change-2026-10-08a`

You asked that changes to menus, forms and queries be reflected in the resident
app where required, without us having to repackage the app. Here is what I found
when I traced it, what I changed, and the one thing I have deliberately refused.

## What already worked, and I am glad it did

Forms are fully runtime resolved. The Council Forms list asks
`/api/portal/screens` every time it is opened, and the form itself asks for the
published definition by key on every open. A form published in the Form Builder
appears in the app with no build at all. The same is true of the per type intake
fields on service requests, councillor requests, permits, waste types and venue
bookings, and of the custom account fields on My Account.

Which modules a council runs, and whether each shows on the home screen, in the
menu or both, already came from `/api/portal/app-config`. The API address,
council name, brand colour, logo and contact details already resolve at runtime
from the page the app was served by.

## The three things that did not

**The menu itself was compiled in.** The labels, the lines underneath, the order
and the three home screen headings were a fixed array in the app's header
component and a fixed set of tiles in the home screen. A council that wanted
Concierge called something else, or wanted one of their own published forms on
the home screen rather than two taps down inside Council Forms, needed a new
build of the resident app.

The frustrating part is that the table for this has existed since migration 0129,
and that migration's own header says what it was for: *"the runtimes (staff web
sidebar; the resident app menu later) render the active items."* The later never
happened, and the table had no way to say an item was for residents at all.

**The configuration was read once.** `loadModules()` ran at launch and at sign
in and never again. A resident who has added the app to their home screen, which
on an iPhone is the only way a notification reaches them, does not cold start the
app. They foreground it. So an administrator who switched a module on watched it
reach nobody until each resident happened to sign in again, which is weeks, and
is indistinguishable from the switch not working.

**And a query cannot go to residents at all.** More on that below, because it is
the one thing on your list I have not built.

## What a council can now do, with no new app

On the staff Navigation screen, a menu entry now says who sees it: the office
sidebar, the residents' app, or both. Every entry that already existed is marked
for staff, so a council's sidebar is byte for byte what it was and no resident
sees anything new until somebody decides they should.

A resident entry does one of two different jobs.

**It adds something.** A form the council published, or a web link. It goes in
the resident's menu, and on their home screen too if the box is ticked, with the
council's own label and its own line underneath. Before this, a published form
could only ever be reached inside Council Forms.

**Or it changes something already there.** "Opens: a part of the resident app"
points the entry at a built in module, and the label, the line underneath, the
section and the order typed by the council replace the ones compiled into the
app. That is the one that means Concierge can be called "Book time with an
officer" and moved from My Bookings up to the top of My Services, in thirty
seconds, with no build and no reinstall.

Both land on the resident's next look at the app rather than their next
reinstall: the menu and the module switches are re-read whenever the app comes
back to the foreground, and on a pull to refresh of the home screen, with a one
minute floor so a tab switch is not a request.

## Four things a menu entry is not allowed to do

**It cannot name a list, for residents.** This is the piece of your request I
have refused rather than built, and I want to be plain about why. A low code list
is a SELECT over an allow listed business source, service requests, customers,
tendered prices. The runtime that runs one requires the `lowcode.run` permission
plus the data permission for that source. There is nothing in that engine that
scopes a row to one person, and there is no resident scoped source to point one
at. So a resident facing list is a list of other residents' records, which is the
one thing this product's privacy model exists to prevent.

It is refused three times: the designer does not offer it and says why, the
resident runtime drops it, and migration 0294 carries a CHECK constraint that
refuses to store it. Three because the first two are code and code gets edited. A
resident facing list would need resident scoped sources built into the query
engine first, and whoever builds those will have to come here and change the
constraint, which is about the right amount of friction for it.

**It cannot re-open a door a switch closed.** An entry pointing at a module the
council has switched off is dropped. The endpoints behind it refuse anyway, which
is exactly why the tile must not be offered.

**It cannot show a resident a form that is not theirs.** A screen is only served
if it is active, marked for residents and has a published version, which is the
same question migration 0283 asks at the forms list, asked again at this second
door onto the same renderer. A form that is unpublished after being placed stops
appearing rather than appearing and failing on the tap.

**And it cannot send the app anywhere.** This is the quiet one. The app's
navigator already checks a destination arriving from outside against an allow
list rather than trusting it, because a crafted push destination could once put a
signed in resident on a staff screen. A menu typed by staff into a database is
outside the app in exactly the same sense. So a module entry carries a KEY, the
app matches it against its own registry of destinations, and no route ever
crosses the wire. A key the server knows and an installed app does not is skipped
rather than drawn, which is also what makes an older install safe to leave alone.

A web link opens beside the app in a new window rather than navigating the app
away, which is your own report about the map link with no way back, and the
scheme is checked both at the designer and at the line that opens it.

## What I found on the way, which matters more than the menu

The harness reloads the page, because a resident does not sign in again when
their council renames a menu entry. It met the sign in screen.

**In the exported PWA, the session was never persisted at all.** Every page
reload was a fresh sign in. `util/storage.ts` exists to fix precisely this, and
its header describes the defect in detail, and the fix did not work: it decided
whether the secure keychain was available by asking whether
`SecureStore.setItemAsync` is a function. It always is. That function lives in
expo-secure-store's own JavaScript, which is the same file on every platform;
what differs is the native module underneath it, and on web that module is
literally `export default {}`. So on the web build the probe said yes, the call
went to the keychain, the native call was not a function, it threw, and the catch
swallowed it. Measured through a browser against the exported build: after a
successful sign in, local storage held one key, the install prompt counter, and
no session token.

The same module is what saves wizard drafts, so the draft preservation rule this
product makes a point of, that editing a half finished report never drops saved
fields, was a no op in the shipped resident app as well.

Two changes rather than one. The probe now asks the platform, which is the
question it was always trying to ask and which a wrapper that exists everywhere
cannot fool. And every write now falls back to the browser store if the secure
path throws, rather than swallowing it, so that a wrong guess in future costs the
security of the keychain on that platform, which is visible and arguable, instead
of costing persistence altogether, which was invisible for as long as nobody
reloaded the page.

## Testing

**`db/residentnavtest.js`, new, at 69 checks**, through the real doors: the staff
designer writes and the resident endpoint reads. Among them, every refusal has
its own check, including the database constraint itself, and including forcing a
list into the table with the constraint lifted to prove the runtime drops it
anyway. The seeded menu items are asserted to be staff only, which is the
assertion that matters on the morning after an upgrade.

**`db/shot-resident-menu.mjs`, new, 17 checks in a real browser.** This runs the
exported `apps/mobile/dist`, the same bundle that goes in the zip and that
`Start-Resident-App.bat` serves, against a live API, and looks at what a resident
sees. "Is this actually drawn" is not a question a source read can answer and it
is the whole question here. It checks the app as shipped, then the composed
version, then that a switched off module stays gone, then that the app falls back
to its own wording when the menu endpoint refuses, which is the state every
council that never opens the Navigation screen is in for ever. It is also what
found the session defect above.

Worth recording: its first version failed on the drawer and the app was right.
The drawer's footer reads "Powered by iConcierge CRM", so a text search for
"Concierge" found the footer and reported that the app's shipped wording was
still on the menu after the council had replaced it. Menu entries are now counted
by role and exact name.

**`db/residentmoduletest.js`** gains seven checks holding the parts that cannot
be seen from a screen: that both the home screen and the drawer apply a
relabelling, since one without the other would show a resident two different
names for one thing; that the destination registry lives in the app and covers
every working tile, so there is nothing a council can see and not rename; that
nothing navigable arrives from the server; that a link opens beside the app; and
that both the menu and the module switches are re-read on foreground.

**`db/staffnavtest.js`** is at 181 with `CONFIRM_BUDGET` lowered from 34 to 33:
the Navigation screen's browser confirm became a real dialog, because removing a
menu entry costs different things depending on what the entry is, and for one
that was renaming part of the resident app it costs the council's wording. A
`confirm()` string cannot say that in two paragraphs and cannot be read aloud.

**`db/securitytest.js` 427**, with the new endpoint classified in the resident
surface table as a catalogue and walked for another resident's traces, which is
exactly where a list would turn up if one were ever let through. `portaltest.js`
763, `lowcodetest.js` 91, `moduleswitchtest.js` 44, `authtest.js` 493 and the
route coverage ratchets all re-run green.

## Running it

Nothing changes. `Start.bat` for the API on port 3000 and the staff app on 5173,
`Start-Resident-App.bat` for the resident app on 8081. Close the old server
window fully before restarting, then check that `http://localhost:3000/health`
shows `a-menu-the-council-can-change-2026-10-08a`.

The Navigation screen is under Administration. Add a menu item, set "Who sees it"
to residents, and the rest of the form changes to suit.

## Why this came before the EAS packaging you asked about

An app built through EAS and shipped to a store cannot be re-exported. Anything
resolved at build time becomes a store resubmission and a review, which is weeks,
and for a word on a menu it is not a thing a council would ever buy. So the menu,
the wording and the arrangement had to stop being build time facts before
packaging for a store was a sensible thing to do. They have.

The EAS files are the next thing. `apps/mobile/eas.json` and
`apps/mobile/native-build/` already exist and I will go through them against what
a store actually asks for.
