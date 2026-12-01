# Staff Mobile View, Workflow Structures, Maps and Registers: user manual

Build 53 adds a mobile view of the staff app for officers in the field, lets any organisation structure drive Service Requests and approvals, puts the council's chosen map on every map, offers Edit and Delete on the registers, makes the resident app's photo and location reporting more accurate, gives Set up your council more space, and fixes Translate everything now.

## Getting there

- **Staff mobile view**: open the staff app's address with /mobile on the end (for example http://localhost:5173/mobile), or choose Mobile view (for the field) from the account menu at the top of the left menu.
- **What the mobile view offers**: Administration, Modules, Staff mobile view (at the foot of the screen).
- **Which structure a workflow follows**: People & Payroll, Structures, the Which workflows use them tab.
- **The map**: Administration, GIS Integration (or Administration, Integrations, Maps and GIS).
- **Languages**: Administration, Languages.

## Everyday tasks

### Working from a phone

1. On the phone, open the staff app's address with /mobile on the end and sign in as usual.
2. The home screen shows a tile for each thing you can do in the field, for example My service requests, Log a service request, My jobs, Inspections, My approvals and My timesheets and leave.
3. Tap a tile. The same screen as the staff app opens, full width, with larger buttons.
4. Tap Home at the top left to go back to the tiles. The ⋯ button opens the full staff app or signs you out.

### Waste collections in the field

1. In the mobile view, tap Waste collections. Today's bookings show, in route order from the depot. Tap By booking to list them by booking number, or the arrows to see another day.
2. Each booking shows the address, what is to be collected, and a warning when it is oversized.
3. Tap Mark collected when it is done. Tap Photo to photograph what was (or was not) out; the photo goes on the booking.
4. If something could not be collected, tap Could not collect, say why, and save. The note goes on the booking for the office to follow up.
5. Tap Directions to open the way there in Google Maps.

Waste bookings opens the full list of bookings, to find, check and change one.

### Arranging your tiles

1. On the mobile home screen, tap Arrange tiles.
2. Drag a tile to where you want it (with a finger or the mouse), or use the arrows on each tile.
3. Tap Done. Your order is kept on every device you sign in on. Use the council's order puts them back.

### Reporting from a photo in the resident app

1. In the resident app, start a service request and choose Report from a photo.
2. On an iPhone, when choosing the photo, tap Options and turn on Location, so the photo keeps where it was taken.
3. The address comes from where the photo was taken. If the photo has no location and you took it in the last twenty minutes, where your phone is now is used instead, and the screen says so.
4. Check the address and change it if the problem is somewhere else.

### Use where I am now

The phone is asked for its position for a few seconds and the most accurate answer is used. A property's address is filled in only when that property is close enough to be the place (within 50 metres, or within the phone's own accuracy up to 120 metres). Further away, the nearest addresses are offered for you to choose, and with Google Maps chosen, Google's address for the spot is offered. You can always type the address or pick the spot on the map.

### Editing or deleting a record in a register

1. Open the register and press the cog at the end of the row.
2. Choose View to see the whole record, Edit to open it for changes, or Delete.
3. Delete asks you to confirm. If other records still use the record, it is switched off instead (kept for history and no longer offered), or you are told what uses it.

## Rules the system enforces

- Edit and Delete appear only for roles with the permission for that register. The server checks again when you delete.
- Ledger entries, journals, payments, rates, invoices, bills and payroll are never deleted from a register; they keep their own reverse, cancel or void actions.
- The staff mobile view shows a tile only when it is switched on for the mobile view, its module is switched on for the staff app, and your role allows the screen.
- A structure chosen for a workflow must be in use. With none chosen, the operational structure is used.
- With Google Maps chosen, map tiles come through the council's server, so the Google key is never sent to a resident's browser.

## For administrators

- **Staff mobile view**: Administration, Modules, Staff mobile view. Tick the tiles the mobile view offers, and set their order by dragging a row or with the arrows. Officers who have not arranged their own tiles see this order. Each row says which staff module and which permission it needs.
- **Workflow structures**: build the structure (People & Payroll, Structures), give each unit its manager (Edit units), place people in it (Who is in them), then on Which workflows use them choose it for Service Requests or for a kind of approval. Service Requests then places each request type in the unit of its Responsible Officer (or team) in that structure, escalates to that unit's manager and above, and limits who sees which requests when visibility follows the structure. Payroll always follows the operational structure.
- **Google Maps on every map**: on GIS Integration, choose Google Maps, save the key, and press Test key. The key needs Maps JavaScript API, Places API (New) and Map Tiles API. If Google refuses the tiles, the maps use OpenStreetMap and Test key says why.
- **Translate everything now**: needs the AI provider set up in AI Intake Settings. Progress shows in the Translated column; you can leave the screen. If the server is restarted during a run, the language shows Stopped and pressing the button again carries on. If the list of the product's wording is missing from the installation, the screen says so in a banner.

## Frequently asked questions

**Q: Is the mobile view a separate app to install?**
No. It is the staff app at /mobile. On a phone you can add it to the home screen from the browser's share menu.

**Q: Can I put the tiles I use most at the top?**
Yes. Tap Arrange tiles, drag them into place and tap Done. The order is yours alone.

**Q: Who can mark a waste booking collected from the phone?**
Anyone whose role can change waste bookings. Others can see the day's collections but not change them.

**Q: Why can a colleague see more tiles than me?**
Tiles follow each person's role. Ask an administrator if you need another tile.

**Q: Why did my photo not give an address?**
The photo had no location in it. On an iPhone, turn on Options, Location when choosing the photo, or use Use where I am now while you are at the problem.

**Q: Why was the address not filled in when I used Use where I am now?**
The nearest property in the council's register was too far away to be sure. Choose one of the nearby addresses offered, type the address, or pick the spot on the map.

**Q: Why did Delete switch the record off instead?**
Other records still use it. Deleting it would break them, so it is kept for history and no longer offered.

**Q: Which structure does Service Requests use?**
The one chosen on People & Payroll, Structures, Which workflows use them. With none chosen, the operational structure.

**Q: I chose Google Maps but some maps still look like OpenStreetMap.**
Press Test key on GIS Integration. The key needs the Map Tiles API switched on in the Google Cloud console. Reload the app after saving.

**Q: Translate everything now shows 0 of 0. What does that mean?**
The installation is missing the list of the product's wording. On a server that runs the system in a container, deploying build 54 or later fixes it, because the container now carries the list. Elsewhere, copying the whole release package again and restarting the server fixes it.
