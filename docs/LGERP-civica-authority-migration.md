# Moving from Civica Authority: the migration kit

This kit brings a council's Name and Address Register and its customer request history across from Civica Authority into iConciergeCRM. It covers names, addresses, contact details, the names on each property, requests, actions and notes. It is on **Administration, Set Up Your Council**, under **Moving from Civica Authority**.

The kit writes nothing itself. Every row goes through the loader that already owns that register: Customers, Property Ownership and Roles, Service Request History and Service Request Notes. Each step is therefore a batch that can be read row by row and undone from its own step on the same screen. A second load of the same extract updates what is there. It does not add to it.

## What to ask the Authority administrator for

Civica does not publish Authority's table structures, and every council's Authority is configured a little differently. The layout below is the one this kit asks for, named after the concepts Authority uses. Give this section to the council's Authority administrator. If a column comes out spelled differently, rename it at load time with a column map rather than editing the file. A column with a different **meaning** has to be fixed in the extract.

Format: comma separated, one header row, dates as DD/MM/YYYY. UTF-8 is preferred. A Windows-1252 file (what Authority and Excel usually write) is read correctly and the screen says so.

### NAR_NAME.csv: Names (Name and Address Register)

One row per name number.

| Column | Required | Meaning |
|---|---|---|
| NAR_NO | Yes | The Authority name number. Unique in the file. Kept as the legacy reference NAR:<number>. |
| NAME_TYPE | Yes | P for a person, C for a company, O for any other organisation (trust, association, government body). |
| TITLE |  | Mr, Mrs, Ms, Dr and so on. Persons only. |
| GIVEN_NAMES |  | All given names, first one first. Persons only. |
| SURNAME |  | Family name. Required for a person. |
| COMPANY_NAME |  | The registered name. Required for a company or organisation. |
| ABN |  | For a company or organisation, where Authority holds one. |
| STATUS |  | A active, I inactive, D deceased. Every status is loaded; the reconciliation counts each. |
| MERGED_INTO |  | Where Authority has already merged this name into another, the surviving name number. Blank otherwise. |
| DATE_CREATED |  | When the name was created in Authority (DD/MM/YYYY). For the reconciliation only. |

### NAR_ADDRESS.csv: Addresses of names

One row per address of a name.

| Column | Required | Meaning |
|---|---|---|
| NAR_NO | Yes | The name the address belongs to. |
| ADDRESS_TYPE | Yes | POSTAL or RESIDENTIAL. The current POSTAL address is the postal address loaded; a current RESIDENTIAL one is used when there is no postal one. |
| LINE1 | Yes | First address line (street address or PO Box). |
| LINE2 |  | Second address line. |
| LOCALITY |  | Suburb or town. |
| STATE |  | NSW, VIC and so on. |
| POSTCODE |  | Four digits. |
| IS_CURRENT |  | Y for the address in use today. Blank is read as Y. |

### NAR_CONTACT.csv: Contact details of names

One row per contact detail.

| Column | Required | Meaning |
|---|---|---|
| NAR_NO | Yes | The name the detail belongs to. |
| CONTACT_TYPE | Yes | EMAIL, MOBILE or PHONE. Others (FAX, WEB) are counted and not loaded. |
| VALUE | Yes | The address or number. |
| IS_PREFERRED |  | Y for the one to use where a name has several of a type. |

### NAR_PROPERTY.csv: Name to property associations

One row per name on a property in a role.

| Column | Required | Meaning |
|---|---|---|
| NAR_NO | Yes | The name number of the person or organisation on the property. |
| PROPERTY_NO |  | The Authority property number. Matched first, against the property register. |
| ASSESSMENT_NO |  | The rate assessment number. Matched second. |
| PROPERTY_ADDRESS |  | The property address as Authority formats it. Matched last, against the register's addresses. |
| ROLE | Yes | OWN owner, RPY ratepayer, OCC occupier, AGT agent, TEN tenant. |
| SHARE |  | Ownership share: 0.5, 50 or 1/2 all mean a half. Blank is a whole. |
| START_DATE |  | When the association began (DD/MM/YYYY). |
| END_DATE |  | When it ended. Blank for a current association. Ended associations are loaded as history. |

### CRM_REQUEST.csv: Customer requests

One row per request.

| Column | Required | Meaning |
|---|---|---|
| REQUEST_NO | Yes | The Authority request number. Kept as the request reference, because it is on the letters the council sent. |
| REQUEST_TYPE | Yes | The Authority request type code or name. Mapped onto this council's request types. |
| STATUS | Yes | The Authority status code. Mapped by the status table. |
| PRIORITY |  | 1 urgent, 2 high, 3 normal, 4 low. Blank is normal. |
| DATE_RECEIVED | Yes | When the request was received (DD/MM/YYYY). |
| DATE_DUE |  | When it was due. |
| DATE_COMPLETED |  | When it was completed or closed. Required where the status is a closed one. |
| NAR_NO |  | The name of the person who made the request. Blank for a request the council raised itself. |
| PROPERTY_NO |  | The property the request is about, where it is one. Matched as for associations. |
| LOCATION |  | The place in words, where it is not a property. |
| DESCRIPTION |  | What was asked for. |
| OFFICER |  | The responsible officer's name. Kept as text. |
| DEPARTMENT |  | The Authority department. Kept on the request's notes. |

### CRM_ACTION.csv: Request actions

One row per action on a request.

| Column | Required | Meaning |
|---|---|---|
| REQUEST_NO | Yes | The request. |
| ACTION_SEQ |  | The order of the action on the request. |
| ACTION_TYPE | Yes | What the action was (INSPECT, REPAIR, REPLY and so on). |
| ACTION_DATE | Yes | When the action was created (DD/MM/YYYY). |
| OFFICER |  | Who it was assigned to. |
| DUE_DATE |  | When it was due. |
| COMPLETED_DATE |  | When it was done. Blank for an action still open at cutover. |
| ACTION_NOTE |  | What was recorded against it. |

### CRM_NOTE.csv: Request notes

One row per note on a request.

| Column | Required | Meaning |
|---|---|---|
| REQUEST_NO | Yes | The request. |
| NOTE_DATE | Yes | When the note was made (DD/MM/YYYY). |
| AUTHOR |  | Who wrote it. Kept as text. |
| NOTE_TEXT | Yes | The text of the note, as written. |
| EXTERNAL |  | Y only where the person who made the request was shown the note. Blank is staff-only. |


A blank copy of each file (header row only) and an anonymised sample of each can be downloaded from the kit on the screen. The same sample files are in the `civica-authority-sample` folder beside this guide. Every name, address and contact detail in the sample is invented. Its properties are the demonstration council's own register, so the sample loads end to end against the shipped demonstration data.

## How the extract is mapped

| Authority | iConciergeCRM | Notes |
|---|---|---|
| NAR_NAME | Customers | One customer per surviving name number. The legacy reference is `NAR:<number>`, so anyone can find the Authority record again and a re-run updates the same customer. |
| NAR_ADDRESS | The customer's postal address | The current POSTAL address. A current RESIDENTIAL address is used where there is no postal one. |
| NAR_CONTACT | Email, mobile and phone | The preferred one of each type. Fax and web are counted and left out, because the customer register does not hold them. |
| NAR_PROPERTY | Property Ownership and Roles | OWN owner, RPY ratepayer, OCC occupier, AGT agent, TEN tenant. An ended association loads as history and is not current. |
| CRM_REQUEST | Service Request History | The Authority request number is kept as the reference, because it is on the letters the council sent. Every request records that it came from Civica Authority. |
| CRM_ACTION | Request notes | Each action becomes a staff-only note saying it was an Authority action, who it was for, when it was due and when it was done (or that it was still open at cutover). |
| CRM_NOTE | Request notes | Staff-only unless the extract marks the note EXTERNAL. |

### Statuses

| Authority code | Status here |
|---|---|
| O, OPEN, NEW, REC | received |
| I, INPROG, IP, ALLOC, INV | investigation |
| A, ACT, ACTION | actioned |
| W, WAIT | awaiting_customer |
| H, HOLD | on_hold |
| REF | referred_elsewhere |
| C, COMP, COMPLETED, CLOSED, CL | closed |
| F, FIN | finalised |
| X, CANC, CANCELLED | closed, with "Cancelled in Authority" on the request |

A council adds its own codes in the status table on the screen. A request whose status is in neither is not loaded, and the report names the status. It is never loaded as something it was not.

### Request types

Authority request types are matched against this council's request types by code or name. A type spelled differently goes in the request type table on the screen (for example `RD-POTHOLE = POTHOLE`). A type that still does not match is refused by the request loader, and the report lists the request and the reason.

### Priority

1 urgent, 2 high, 3 normal, 4 low. Blank is normal.

## The matching rules

**Names to one customer.**
- A name Authority already merged (MERGED_INTO) goes to its target.
- Two names are merged into the lower number when they are the same type, have the same name once normalised (case, punctuation, Pty Ltd and the like), and have the same current postal address or email.
- The same name at a different address is **not** merged. It is listed as a possible duplicate for an officer to decide, because two people of the same name in one shire are common, and a wrong merge is not undone by loading again.

**Names to properties.**
1. By property number, against the property register.
2. By rate assessment number.
3. By address, against the register's addresses once both are normalised (Street and St, Avenue and Ave and so on). Two properties at one normalised address is not a match, because it is a guess, and a guess puts an owner on somebody else's lot.

An association whose property cannot be found is not loaded and is listed with its reason. Load or correct the property and run the kit again. Two associations that become the same customer, property and role after merging are collapsed into one, and the reconciliation counts them.

## The reconciliation

After a load, the kit counts what is in the register **from the database**, not from the loaders' own totals, and checks for each of names, associations, requests, and actions with notes:

    rows in the extract = rows in the register
                        + rows merged or collapsed into another (each listed with its reason)
                        + rows not loaded (each listed with its reason)

It then takes the first three customers and the first three requests and compares them field by field with the extract: name, email, mobile, postcode and number of property associations, and status, request type, date received, customer and number of notes. The load balances only when every line balances and every sampled record matches.

## Trial load and cutover runbook

**Weeks before cutover: the trial load**
1. Ask the Authority administrator for the extract in the layout above, and the list of Authority request types and statuses in use.
2. Load the property register, request types, request statuses and departments into a **test** copy of iConciergeCRM. Use the steps on Set Up Your Council, then a refreshed test copy (see the environments guide).
3. In the kit, choose the seven files and choose **Check the extract**. Nothing is written. Work through what it reports:
   - missing columns: rename with a column map, or ask for a corrected extract;
   - statuses it does not know: add them to the status table;
   - request types it cannot match: add them to the request type table, or add the type to the catalogue;
   - properties not found: correct the property register or the extract;
   - possible duplicates: decide each one in Authority (merge it there) or leave both.
4. Choose **Load into the register** on the test copy. Keep the reconciliation. It must balance.
5. Open several customers' Customer 360 view and check that their properties and historical requests are there and read correctly. Have a customer service officer check them too.
6. Repeat from step 1 with a fresh extract until a load balances with nothing unexpected in the lists. Record the status and request type tables you settled on: they are the cutover's tables.

**Cutover**
1. Freeze new names and requests in Authority (read-only, or a set cutover time agreed with customer service).
2. Take the final extract.
3. Load properties and the request catalogue into production if they are not already there.
4. In the kit, choose the final extract, enter the settled status and request type tables, choose **Check the extract**, then **Load into the register**.
5. Keep the reconciliation with the cutover records. It must balance. If it does not, do not open the system to customer service until every line is explained.
6. Check a sample of customers in Customer 360 with customer service.
7. Open iConciergeCRM to customer service, and leave Authority read-only for reference.

**If something is wrong after cutover.** Correct the extract and load it again: a second load updates the same customers, links, requests and notes rather than adding to them. To take a load out entirely, undo each step's batch from its own step on Set Up Your Council, in reverse order (notes, requests, ownership, customers).

## What the kit does not do

- It does not load Authority's property, rating or financial data. Those have their own steps on Set Up Your Council.
- It does not load documents attached to requests. Use the Scanned Documents and Files step with a manifest.
- It does not decide possible duplicates. An officer does.
- The layout has been built from Authority's concepts and tested with the anonymised sample. It has not yet been run against a real Authority extract. The first council's extract should go through the trial load above before cutover is planned.
