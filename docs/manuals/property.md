# Properties, Streets and Suburbs: user manual

The property register is the council's record of every parcel of land and the addresses built on it. It holds each property's address, land titles (lot and plan), owners and occupiers, attributes and notations, buildings, valuations, certificates and documents. Streets and Suburbs are the address registers that every property address is built from. Property, rates, planning and customer service officers use these registers daily, and records or GIS staff use the extracts and parcel tools.

## Getting there

In the left-hand menu:

- **Properties**
  - **Search Properties**: the property register (headed **Properties**).
  - **Import Titles**: load Title / LPI particulars.
  - **Import / Export**: load properties from a CSV file, or download them.
  - **Configure Fields**: change the fields on property screens (administrators only).
  - **Subdivision / Consolidation Proposals**: plan and register subdivisions and consolidations.
  - **Notifications & Extracts**: adjoining-owner letters, parcel maintenance and flat-file extracts.
  - **Streets** (a folder under **Properties**): **Search Streets**, **Street Address Requests**, **Address Types**, **Import / Export** and **Configure Fields**.
  - **Suburbs** (a folder under **Properties**): **Search Suburbs**, **Import / Export** and **Configure Fields**.

When you open a property in edit mode it has these tabs: **Details**, **Summary**, **Parcels & Titles**, **Attributes**, **Improvements**, **Valuations**, **Owners**, **Certificates**, **Documents**, **Notes** and **Audit**. The **View** summary shows the property, classification, rate assessment, current owner, parcels and titles, attributes, buildings, development applications and location.

## Everyday tasks

### Find a property

1. Choose **Properties > Search Properties**.
2. Type in the **Filter…** box under a column (for example the address or property number).
3. Sort by clicking a column heading, and use **▦ Columns** to choose which columns show.
4. Use **‹ Prev** and **Next ›** to page through results.
5. Open the row's cog menu (**Row actions**) and choose **View** for a summary or **Edit Property** to work on it.

### Create a property

1. On the register press **+ New Property**.
2. Fill in **Details** and **Address**. The property number is assigned by the system.
3. Under **Owner**, search a customer or type a new owner name. Use **＋ Add another owner** for joint owners. You can create the property without an owner and add one later, but every property should have an owner from the customer register.
4. Under **Title & parcel**, choose the **Title type** and enter **Lot**, **Plan**, **LPI Lot ID** and **Land area (m²)**. You can add more parcels later from **Parcels & Titles**.
5. Set the **Location / map** pin if needed.
6. Press **Create property**.

### Update a property

1. Choose **Edit Property** from the row menu.
2. Make your changes on the **Details** tab and press **Save changes**.
3. Use the other tabs to add details:
   - **Parcels & Titles**: press **＋ Add a parcel / title**, fill in the title fields and press **Add parcel**. Use **Edit title** to correct one. Each parcel has its own **Zoning**. For a Norfolk Island title type, enter the **Registered title (land titles register)** reference to link the parcel to its registered title. The table shows each parcel's **Zoning**, its **Owners** and, for a lot in a strata scheme, the **Strata scheme** it belongs to (and the parent scheme for strata on strata).
   - **Attributes**: choose an **Attribute**, add an optional **Message** and **Amount**, tick **Show on certificate** if it should print on certificates, and press **Add attribute**. On a property with more than one parcel, **Applies to** sets whether the attribute is for the whole property or for one parcel; the **Applies to** column shows which. Press **＋ Define new attribute** to create a new attribute name.
   - **Improvements**: record buildings with **Classification**, **Sub-type**, **Building use**, **NCC / occupancy class**, **Construction material**, **Storeys**, **Footprint (m²)**, **Year built**, **Floor area (m²)** and more, then press **Add improvement**.
   - **Valuations**: enter the **Effective date**, **Source** (**Valuer General**, **Council**, **Supplementary** or **Objection**), **Land value ($)**, **Capital improved value ($)**, **Site value ($)** and **VG reference**, then press **Add valuation**. The **Valuation history** lists earlier values.

### Record land parcels and their owners

Ownership is recorded against land parcels. A parcel can be recorded on its own, its owners added, and a property made from one parcel or several.

1. Open **Properties**, **Search Land Parcels**. The register shows each parcel's title, zoning, area, **Owners Name** and the property it is part of. The predefined filters are **Not yet in a property**, **In a property**, **No owner recorded** and **Retired**.
2. Press **+ New Land Parcel**. Choose the **Title type** and fill in its fields, then the **Land area (m²)**, **LPI Lot ID** and **Zoning**. For a Norfolk Island title type, enter the **Registered title (land titles register)**.
3. Under **Owners**, search for each owner or type a new name, with their **Share** and **Ownership type**. Press **+ Add another owner** for more. Press **Create land parcel**.
4. Open a parcel to see its owners, current and ended. Use **Add an owner** to add one and **End** to end one, and **Edit the parcel** to change its area, zoning or LPI Lot ID.

### Make a property from land parcels

1. On **Search Land Parcels**, tick one or more parcels that are not yet part of a property.
2. Press **Create a property from**. The **New Property** form opens with the parcels listed under **Land parcels**, and their owners under **Owner**.
3. Enter the address and anything else, and press **Create property**. The property takes the parcels, every parcel's owners come with them, and its zoning is the zoning of the largest parcel.

On **Search Properties**, **Owners Name** is the owners of every parcel of the property, each name once; for a property of one parcel it is that parcel's owners. When an owner is added to a property of one parcel, they are recorded as the owner of that parcel.

### Record owners, occupiers and contacts

1. Open **Edit Property** and go to the **Owners** tab.
2. Under **Add an owner, occupier or contact**, choose the **Customer** and a **Role** (for example **Owner**, **Ratepayer**, **Occupier**, **Tenant**, **Leaseholder**, **Agent** or **Notice Recipient**).
3. Enter the **Ownership type**, **Share**, **Purchase date** and tick **Primary owner** if it applies, then press **Add**.
   On a property with more than one parcel, **Owns** sets whether the owner holds the whole property or one parcel. The **Owns** column shows which.
4. Use **Make primary** or **End** on an existing link.

### Record a change of ownership (sale)

1. On the **Owners** tab press **⇄ Transfer ownership**.
2. Under **Transfer to a new owner**, search for the **New owner** or type a new name.
3. Enter the **Ownership type**, **Transfer / settlement date**, **Sale price ($)**, **Share** and **Land registry ref**.
4. On a property with more than one parcel, choose the **Parcel transferred**, or leave it as the whole property. When one parcel is sold, the owners of the other parcels are kept.
5. Leave **End the current owner(s) as part of this transfer** ticked to end the old owners in the same step.
6. Press **Complete transfer**.

### Issue a property certificate

1. Open **Edit Property** and go to **Certificates**.
2. Press **＋ Issue a certificate** and choose the **Certificate type**.
3. Optionally link a customer, and enter the **Applicant** and **Applicant reference**.
4. Check the **Fee** shown. Add your own matters with **＋ Add a matter**, and any **Additional information**.
5. Press **Issue & print**. The certificate appears under **Certificates issued**.

### Attach a document

1. Open **Edit Property** and go to **Documents**.
2. Under **Attach a document (file)**, choose a file to upload.
3. The file appears under **Files attached to this property**. Documents generated from templates are listed under **Generated documents (from templates)**.

### Apply attributes to many properties at once

1. On the register, tick the box beside each property.
2. Press **Apply attributes to** (followed by the number selected).
3. Choose each **Attribute**, add an optional **Message**, and press **Apply**.

### Subdivide a property

1. Choose **Subdivide** from the property's row menu.
2. Choose the plan type: **Torrens lots**, **Strata plan**, **Company title** or **Part-strata**.
3. Enter the plan number, the **Number of lots**, and press **Generate rows**. Fill in each lot, using **+ Add lot** or **Remove this lot** as needed.
4. Press **Execute subdivision**.
5. Optionally tick **Create a rates assessment for each new parcel**, choose a **Rating category** and **Rateable value ($)**, and press **Create assessments**.

### Consolidate properties

1. On the register tick two or more properties.
2. Press **Consolidate** (followed by the number selected).
3. Enter the **New Deposited Plan number**, **New lot number** and **Address of consolidated property**.
4. Press **Execute consolidation**.

### Work with a subdivision or consolidation proposal

1. Choose **Properties > Subdivision / Consolidation Proposals** and press **Create a Proposal**.
2. Choose the **Proposal Type** and, for a subdivision, the **Subdivision Method**.
3. Enter the consent details (**Consent Type**, **Consent Year**, **Consent Number**, **Consent Part**), the **Proposed Plan Number**, **Number of Lots in Plan**, **Start Lot Number** and **End Lot Number**.
4. Search and press **Set parent parcel** for the **Parcel Attribute Title**. Add **Other Parent Titles** with **+ Add parent title**.
5. Press **Save draft** to keep working on it later.
6. When the plan is registered, press **Register subdivision** or **Register consolidation**. The new lots are listed under **Registered Lots**.

### Retire, cancel, restore or delete a property

1. From the row menu choose **Retire property** or **Cancel property**. The property leaves the active list.
2. To see it again, tick **Show retired** on the register. Then choose **Restore property** to bring it back.
3. **Delete permanently** removes the property and its parcels, links, attributes and improvements. You are asked to confirm, and offered **Retire** instead.

### Send adjoining-owner notifications

1. Choose **Properties > Notifications & Extracts**.
2. Under **Adjoining-owner notifications**, search and choose the **Subject property (the proposal site)**.
3. Search and add each property under **Affected / adjoining properties**.
4. Edit the **Letter subject**, **Reference (optional)** and **Letter body**. Tick **Also address a letter "To the Occupier"** if needed.
5. Press **Generate letter(s)**. Each letter is saved to the property's notes and communications.

### Retire or delete a parcel

1. On **Notifications & Extracts**, go to **Parcel maintenance** and search by number, title or address.
2. Choose **Retire parcel…** or **Delete parcel…** (the system offers whichever is allowed) and confirm.

### Download an extract for GIS or records

1. On **Notifications & Extracts**, go to **Legacy flat-file extracts**.
2. Choose **Parcels for mapping**, **Building / development**, **Companion animal / owners** or **DataWorks / records**.
3. Press **Download extract**. The file is pipe-delimited with a header row.

### Import title particulars

1. Choose **Properties > Import Titles**.
2. Choose the **Source format**, then choose a **File** or paste the data.
3. Press **Run import**. Rows are matched to parcels by their LPI Lot ID, and the result shows how many were matched and updated, and any errors.

### Add or change a street or suburb

1. Open **Properties**, then the **Streets** folder and **Search Streets** (or the **Suburbs** folder and **Search Suburbs**).
2. Press **Create Street** (or **Create Suburb**), or choose **Edit** on a row.
3. For a street enter the **Street name**, **Street type** and **Suburb**. For a suburb enter the **Suburb name**, **Post code** and **State**.
4. Press **Create** or **Save**. If you rename a street or suburb, the addresses of properties on it are rewritten to match, and the message tells you how many.

### See everything held about a property

1. Open the property and choose the **Summary** tab.
2. Each card shows how many records a module holds for this property and how many are current, with the money where there is money.
3. Below them, each section lists the most recent rows. Press **Open** on a section to go to the module that holds them.
4. A module your role does not open is not shown. The summary names those modules at the bottom, so an empty list is never mistaken for "none".

### Ask the rating team to look at a property

1. On the property's **Summary** tab, press **Ask the rating team to review this property**.
2. Say what may have changed, and press **Ask**. The review appears in **Rates, Rating Reviews**.

### Compare street addresses with the land registry

1. Choose **Properties > Notifications & Extracts** and go to **Addresses and the Land Registry**.
2. To load the registry's addresses, open **Load registry addresses from a land registry extract**, paste one line per parcel (the lot or parcel number, a comma or tab, then the address) and press **Load and compare**.
3. The list shows each property whose street address differs, and what differs: the number, the postcode or a word.
4. Fix a mistake on the property's **Details** tab, or press **Accept as right** and say why (a corner lot the registry names by its other street).
5. An accepted difference is asked about again if either address changes.

### Zoning, owners and titles across several parcels

- **Zoning** is held on each parcel. The property's classification follows the zoning of its largest zoned parcel. On a property of one parcel, changing the property's classification also changes the parcel's zoning. Bulk **Update many properties at once** changes the zoning of every current parcel of the chosen properties.
- **Owners** on the property are the distinct names of every current owner, whether they own the whole property or one parcel, together with the registered proprietors of any linked land title. A name is shown once even if it owns several parcels.
- **Rates** and **valuations** stay on the property: the one Valuer General valuation covers all of its parcels.
- **Strata on strata** is recorded with **Subdivide**, **Part-strata** on a lot that already belongs to a strata scheme. The **Strata scheme** column on **Parcels & Titles** shows the scheme and its parent scheme.

### Set a property's collection zone, bin days and clean-up dates

1. Open the property and press **Edit**, or create a new property.
2. Open **Waste & Parking**. Choose the **Collection zone** and the **Service**. The collection zones are set up under **Waste Bookings > Setup and Maintenance > Collection Zones**.
3. For a saved property, the table shows each bin, its next collection, its day and how often it is collected.
4. Under **Scheduled kerbside clean-up dates**, enter the property's clean-up dates (up to the number a year set in Annual Parameters). Press **+ Another date** for more, or **Remove** to take one off.
5. Press **Save changes**. Residents see the clean-up dates for their own property in the app.

### Update many properties at once

1. On the property list, tick the properties to change (or tick none), and press **Bulk update**.
2. Under **1. Which properties**, choose **The ticked**, **A street** (whole, or **From number** and **To number**, with **Side**), **A suburb**, or **An area on the map** (click its corners). Press **Count them** to see how many match and a sample of addresses.
3. Under **2. What to change**, tick each thing to change: **Planning classification**, **Planning attributes**, **Collection zone and service** (which sets each bin's collection day), **Scheduled kerbside clean-up dates** (replace each property's dates in those years, or add to them), **Resident parking area** and **Ward**. Choosing the blank option clears the value.
4. Press **Apply to** the number of properties. The screen lists what changed. If the selection now matches a different number of properties, count them again first.
5. Changing the collection zone of many properties needs System configuration; clean-up dates need edit access to Waste Bookings.

### Select everything in an area

1. On **Notifications & Extracts**, go to **Select by area**.
2. Click the corners of the area on the map, then press **Select**.
3. iConciergeCRM lists the properties, assets, applications and service requests inside the area that your role can open. Tick a GIS layer to include its features too.
4. Press **Bulk update these properties** to change the properties found.

## Rules the system enforces

- Creating and editing properties, subdividing, consolidating, changing ownership and the retire, cancel and restore actions need edit access to Property. **Delete permanently** needs delete access.
- A property that is already retired, cancelled or active cannot be put into that same state again.
- A property cannot be permanently deleted while certificates, letters or notices, service requests, development applications, venue bookings, waste bookings or waste noticeboard entries are recorded against it. Retire it instead.
- If a property still has current owner or occupier links, you are asked to remove them or confirm permanent deletion.
- A subdivision must produce at least two lots. Strata and company title lot values must add up to the aggregate entitlement or shares.
- Part-strata is only available for a lot that already belongs to a strata scheme.
- A consolidation needs at least two parcels, and a parcel that is already superseded cannot be used again.
- A proposal needs its parent parcel (**Parcel Attribute Title**) set, and a valid start and end lot number, before it can be registered. A registered proposal cannot be deleted or registered again.
- Only a current link with the role **Owner** can be the primary owner.
- An attribute, owner or transfer for one parcel must name a parcel of that property.
- A property can only be made from current land parcels that are not already part of a current property.
- The same person cannot be a current owner of the same parcel twice.
- A parcel's zoning must be on the council's zoning list.
- A transfer needs a new owner.
- A street needs a name and a suburb. A street cannot be deleted while properties are on it; reassign them first.
- A suburb needs a name and a post code.
- A parcel that was created by a transaction or carries a rate assessment can only be retired, not deleted.

## For administrators

- **Configure Fields** (under Properties, and in its Streets and Suburbs folders) lets you add, rename, reorder, show or hide fields. It needs administration access.
- **Administration > Property Attributes** holds the attribute list used on the **Attributes** tab and printed on certificates.
- **Administration > Number Formats** controls how numbers such as the property number are formed.
- **Administration > GIS Integration** sets up mapping and the Australia Post connection.
- **Properties > Title Types** lists every title format. Press **Add a title type** to define one: its code, name, state, kind, the parts it has (for example Lot, Section, Portion and Sheet) and a template that reads them out, such as `[Lot: {lot}] [Sec: {section}] [Por: {portion}] [Sh: {sheet}]`. A part in square brackets drops out when it is empty. Use **Try it** to check the result. Norfolk Island titles, company titles and the historic identifiers of every state are included; switch on the ones the council uses.
- The property export carries the unit, house numbers, **Street Name**, **Street Type**, **Suburb**, post code and **Title Fields**. On import the street is matched to the register by name, type and suburb; a street that is not in the register is listed and the address is kept as written.
- **Import / Export** on the Properties menu exports every property with every field: the columns the import takes first, so the file can be corrected and loaded back, then every other field, including fields hidden from the form, the owners' names, all of a property's parcels, its total land area, each parcel's zoning, the LPI Lot IDs, the primary owner, the kerbside collection zone and service, the map position, the status and the date created. A field added later is in the next export without anyone adding it. The Customers export carries every customer field the same way.
- **Administration**, **Set Up Your Council** gives a template for each load. The **Properties** template carries the unit, house number range and suffix, street name and type, suburb and post code, title type and title fields, lot, section and plan, land area, zoning, description, locality, parish, county, portion, community title, Crown land reference, GIS reference, postal address, frontage, depth, resident parking area and occupancy status. The **Parcels and Titles** template adds further parcels to a property, each with its title and zoning; **Property Attributes** loads attributes for a property or one parcel; and **Property Ownership & Roles** takes an optional **parcel** for an owner of one parcel.
- Roles, ownership types, improvement classifications and certificate types come from the council's lookup lists.
- In **Users & Roles**, the **Property** row sets each role's level: **No access**, **Read only**, **Read & add / edit**, **Read, add / edit & delete** or **Administrator**. Streets and Suburbs use the same Property access.

## Frequently asked questions

**Q:** What is the difference between retiring and cancelling a property?
A: Both take the property off the active list and keep it on record. You can see either by ticking **Show retired**, and bring them back with **Restore property**.

**Q:** Why can't I delete a property?
A: Something statutory is recorded against it, such as a certificate, service request, development application or booking. The message lists what. Retire the property instead so everything stays readable.

**Q:** How do I record that a property has been sold?
A: Open **Edit Property**, go to **Owners**, press **⇄ Transfer ownership**, enter the new owner and settlement details, and press **Complete transfer**.

**Q:** Can a property have more than one owner?
A: Yes. Add each owner with a share, and mark one as **Primary owner**.

**Q:** Where do I see a property's rates?
A: Choose **Show Rates** from the row menu. It opens the property's rate assessment in the Rates module.

**Q:** I renamed a street. Do the property addresses change?
A: Yes. Every address on that street is rewritten to match, and the message tells you how many.

**Q:** Why won't the system let me delete a street?
A: Properties are still on it. Move them to the correct street first.

**Q:** What happens to the parcels when I subdivide?
A: The parent parcel is superseded and new parcels are created for each lot. You can then raise a rates assessment for each new parcel in the same window.

**Q:** Where do adjoining-owner letters go?
A: Into each affected property's notes and communications timeline, ready to print or send.

**Q:** Can I see who changed a property?
A: Yes. Open **Edit Property** and go to the **Audit** tab.

## Related

- [Customers](customers.md)
- [Rates](rates.md)
- [Service Requests](requests.md)
- [Water Billing](water.md)
- [Waste Bookings](waste.md)
- [Venues and Fields](venue.md)
