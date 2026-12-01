# Utilities, Registry & Enterprises, and where every Lockhart and Norfolk Island service is handled (builds crm-2026-11-15b, 17a, 18a and 18b)

Changes for Claude v4 asked for every service offered by Lockhart Shire Council and by Norfolk Island Regional Council to be investigated, and for functionality to be built where iConciergeCRM did not yet manage a service. Both councils' own websites were read on 14 November 2026: lockhart.nsw.gov.au and nirc.gov.au.

Build 14a put every service that did not have an obvious home into a new module called Council Services. On 15 November Gloria pointed out that much of it repeated what other modules already do. Build 15a therefore:

- moves every service another module already handles back to that module (this document names it);
- holds back the Lockhart services that are not handled anywhere yet, until Gloria asks for them;
- keeps only the services no other module handles, renames each by what it is, and renames the module **Utilities, Registry & Enterprises**;
- keeps council names off the staff menu.

## The module: Utilities, Registry & Enterprises

| Menu item | What it holds |
|---|---|
| Dashboard | What is waiting for a decision, live, due for renewal, booked today, and services not yet confirmed |
| Utility Accounts | Electricity Supply Account (metered); Telephone and Internet Service Account |
| Registry & Licensing | None in the pack: business names and liquor licences (build 19a) and workers compensation (build 19b) have their own screens. A council can add its own registry services. |
| Council Enterprises | None in the pack: every enterprise has its own screen (the bonded liquor store and the timber plant, build 20a; lighterage, the airport and radio advertising, build 20b). A council can add its own enterprise services. |
| All Records | Every record, whatever its group |
| Driver Licences, Photo Identity Cards | Driver licensing and photo cards (build 18b). Licensing Fees under Setup and Maintenance |
| Vehicle Registry, Registrations Due | The motor vehicle registry (build 18a). Number Plates and Vehicle Fees under Setup and Maintenance |
| Land Titles Register, Land Dealings, Title Searches | The land titles register (build 17a): every title, who holds it and in what shares, what is registered against it, dealings registered in the order lodged, and title searches. Land Title Fees under Setup and Maintenance |
| Due for Renewal | Registrations, licences and cards ending in the next 30 days |
| Processing, Billing Runs | One invoice per account for a period, from the meter readings |
| Setup and Maintenance, Service Types | The catalogue, each service's fee, term and menu group, and confirming it |
| Setup and Maintenance, Service Packs | Loading the service pack, and the list of services handled in other modules |

Residents apply and see their own records in the app under the same name; fees go on their council account and are paid in My invoices.

**The council confirms every service before it is used.** A service loaded from the pack has no fee and carries a note of what the council must check (its fee, its term, the law it relies on). Until an officer confirms it, nothing can be lodged, billed or offered in the app, and changing the fee or term of a confirmed service clears the confirmation. Norfolk Island is outside the Australian GST zone, so each of these services should be saved with GST unticked.

**A database that loaded the 14a packs** is tidied by migration 0474: the services that moved or are held are switched off and taken out of the app (nothing is deleted, and any record already lodged against one can still be opened under All Records), and the services that stay are renamed where the council has not already changed them.

## Lockhart Shire Council

| Service on the council's website | Where it is handled |
|---|---|
| Magnolia Lodge independent living units | Registers, Leases and Licences (a tenancy with its rent schedule, invoiced through Accounts Receivable) |
| Youth Flats | Registers, Leases and Licences |
| Lockhart Caravan Park (sites and cabins) | Venues & Fields, Bookings (each site or cabin as a bookable space). The park's own approval to operate is Permits & Approvals (Caravan park / camping ground approval) |
| Hearing Test and Aids | Appointments |
| Lockhart Early Learning Centre | Venues & Fields, Programs (enrolment) |
| Out of School Hours Care | Venues & Fields, Programs (enrolment) |
| Wi-Fi hotspot and public access PC | Venues & Fields, Bookings (the computer as a bookable space) |
| Road Opening Permit | Permits & Approvals (Road / footpath opening) |
| Holding an event in Lockhart Shire | Permits & Approvals (Public event / assembly) |
| Fireworks displays | Permits & Approvals (Fireworks / pyrotechnic display) |
| Community Services Bus | Not built: held until Gloria asks (15 November) |
| Library and library catalogue | Not built: held until Gloria asks |
| Public swimming facilities (season passes at Lockhart and The Rock) | Not built: held until Gloria asks. Pool barrier compliance is Pool & Fire Safety |
| Oversize/Overmass Vehicle Permits | Not built: held until Gloria asks. A council can add it itself as a permit type in Permits & Approvals |
| Rural Addressing | Not built: held until Gloria asks |
| Section 355 Management Committees | Not built: held until Gloria asks |
| Rates and rates payments, Proposed Special Rate Variation | Rates |
| Water and sewerage | Water Billing |
| Waste and recycling, FOGO | Waste Bookings and Rates (domestic waste charges) |
| Shire cemeteries (Yerong Creek, Lockhart, The Rock) | Registers: cemetery |
| Animals and pets, impound fees | Companion Animals |
| Planning, building and development, NSW Planning Portal, heritage, plumbing and drainage, compliance | Building & Planning, Permits & Approvals, Orders & Notices |
| Public health, asbestos | Food & Health Inspections, Service Requests |
| Swimming pools (private pool barriers) | Pool & Fire Safety |
| Grants and funding | Financials, Grants Register; Community Engagement |
| Council meetings, business papers and minutes, policies | Council Meetings |
| Access to information (GIPA) | Information Management |
| Tenders | Procurement |
| Road closures, works programs, nature strips, road safety | Service Requests, Assets, Job Costing; temporary road closures in Permits & Approvals |
| Vegetation and priority weeds, pest animals | Service Requests, Field Inspections |
| Halls and sportsgrounds | Venues & Fields |
| Lockhart Industrial Land, property and real estate | Registers: leases and licences |
| Seniors discount card, business awards, business directory, newsletters, citizenship | Information only on the council's website; nothing to manage |

## Norfolk Island Regional Council

| Service on the council's website | Where it is handled |
|---|---|
| Electricity (Norfolk Island Electricity) | Utilities, Registry & Enterprises: Utility Accounts, Electricity Supply Account (metered), with kWh readings and billing runs |
| Norfolk Telecom | Utility Accounts: Telephone and Internet Service Account |
| Registry and Licencing: motor vehicle registration | Utilities, Registry & Enterprises: Vehicle Registry (build 18a): vehicles, number plate stock, roadworthy inspections, registrations, transfers between operators, cancellations with refunds; residents renew in the app |
| Registry and Licencing: drivers licences | Utilities, Registry & Enterprises: Driver Licences (build 18b): knowledge, driving and eyesight tests, licence classes, renewals, demerit points, suspensions, card printing; residents renew in the app |
| Photo ID cards | Utilities, Registry & Enterprises: Photo Identity Cards (build 18b): proof of identity sighted, photo taken, card printing and replacement |
| Business registration | Business Names (build 19a) |
| Land titles registration | Utilities, Registry & Enterprises: Land Titles Register (build 17a): titles, registered proprietors and shares, mortgages, leases, caveats and easements, dealings lodged and registered in order, title searches with certificates; residents see their own titles and lodge on them in the app |
| Workers compensation | Workers Comp Employers and Workers Comp Claims (build 19b) |
| Liquor licences and renewals | Liquor Licences (build 19a) |
| Liquor Bond | Bonded Liquor Store and Trade Accounts (build 20a): stock in Stores and Inventory, confirmed prices, sales on trade accounts naming the liquor licence, monthly statements |
| Lighterage (ports management) | Council Enterprises: Ship-to-Shore Cargo Handling (Lighterage), by the freight tonne |
| Airport | Airport Movements (build 20b): landings on maximum take-off weight, parking beyond the free days, charged on departure |
| Tanalith (treated timber) | Council Enterprises: Treated Timber Order (Tanalith plant), by the cubic metre |
| Broadcasting (Radio Norfolk) | Council Enterprises: Community Radio Advertising, by the spot |
| Fire Service (fire permits) | Permits & Approvals (Open burning / fire permit) |
| Wastewater management (system registration) | Permits & Approvals (On-site sewage management, operate) |
| Stock and pasturage | Permits & Approvals (Keeping of livestock / poultry; the council can rename it for grazing on the commons) |
| Conservator (use of public reserves) | Permits & Approvals (Public event / assembly, or Sportsground / reserve seasonal hire) |
| Justices of the Peace | Appointments |
| Rawson Hall bookings | Venues & Fields |
| Rates, land valuations, absentee landowners levy | Rates (the levy is a rate charge) |
| Waste management | Waste Bookings and Service Requests |
| Planning and development, current and determined applications | Building & Planning |
| Library | Not built: held, as for Lockhart |
| Skatepark, Awus Art Gallery | Venues & Fields |
| Courts and tribunals, legal aid | Outside a council system: the Commonwealth's courts and the legal aid provider keep their own records |
| Museums and tourism | Venues & Fields ticketing for events and entry; Community Engagement |
| Emergency management, drought response, fuel security plan | Service Requests and Council Meetings (plans). The fuel levy forms are services in Registry & Licensing (see below) |
| Customer care, complaints, feedback | Service Requests and the complaints register |
| Council meetings, advisory committees, policies, freedom of information | Council Meetings, Information Management |
| Grants program | Financials, Grants Register; Community Engagement |
| Works depot | Assets, Job Costing, Plant and Fleet, Stores and Inventory |
| Tenders and EOI | Procurement |

## Rechecked 20 November 2026 (build 29): every form on the council's forms pages

The council's forms pages were read again on 20 November 2026: Finance forms (accounts, finance, rates and telecom), Infrastructure forms (electricity, fuel, lighterage, sale of rock and works depot), Customer Service forms (associations, registry, lands, courts and tribunals) and Council forms (boards, council premises). Each form is now a service in the pack, or handled in another module.

| Form on the council's website | Where it is handled |
|---|---|
| 106 Application for Supply of Electricity | Utility Accounts: Electricity Supply Account (metered), which now asks whether it is a new connection, a temporary supply or taking over an account |
| 110 Notice of Change of Owner or Occupier; 109 Notice of Ceasing to Occupy Land | Utility Accounts: Change of Owner or Occupier, or Moving Out (electricity) |
| 104 Relocation of Solar Panels; 111 Notice of Intention to Disconnect Solar Panels | Utility Accounts: Relocate or Disconnect Solar Panels |
| 107 and 108 Contractors Certificate of Completion, Ready to Test (and Solar) | Utility Accounts: Electrical Work Ready to Test (contractor certificate) |
| 101 and 105 Electrical Contractors Licence, new and renewal | Utility Accounts: Electrical Contractor Licence (yearly, renewed from the record) |
| 103 Prohibited Article under the Electricity Supply Act | Utility Accounts: Approval to Use a Prohibited Article (electricity supply) |
| Application for Over 65 Electricity Rebate | Utility Accounts: Seniors Electricity Rebate (65 and over) |
| 102 Electricity Financial Hardship; Financial Hardship General Application | Utility Accounts: Financial Hardship Help with a Council Account (rates hardship stays in Rates) |
| Authority to Release and Provide Private Account Information | Utility Accounts: Authority to Share My Account Information |
| Telecom: landline, mobile and internet connection (ADSL connection) | Utility Accounts: Telephone and Internet Service Account |
| Telecom: relocation, change to landline service, ADSL multilink, ADSL rate plan change, termination | Utility Accounts: Change, Move or End a Telephone or Internet Service |
| Association forms (Form 1A, 2A, 2B, 6, 43) | Registry & Licensing: Incorporated Association Lodgement |
| Lotteries and Fund Raising Application | Registry & Licensing: Lottery or Fundraising Approval |
| Brands and Marks forms | Registry & Licensing: Stock Brand or Mark Registration |
| Conservator controlled activity permit | Registry & Licensing: Controlled Activity Permit (parks and reserves) |
| Registry Transcript Order Form | Registry & Licensing: Court Transcript Order |
| Statutory Officeholder; Application for Appointment to Boards | Registry & Licensing: Appointment to a Board or Committee |
| Cheques (Duty) Act Return of Authorised Banker | Registry & Licensing: Cheques Duty Return (authorised banker), lodged by staff |
| Fuel Levy Form 1 (registered fuel importer) | Registry & Licensing: Registered Fuel Importer |
| Fuel Levy Form 2 (storage facility) | Registry & Licensing: Approval of a Fuel Storage Facility |
| Fuel Levy Form 3 (exemption certificate) | Registry & Licensing: Fuel Levy Exemption Certificate |
| Fuel Levy Form 4 (return of fuel drawn) | Registry & Licensing: Return of Fuel Drawn from Storage (the levy is invoiced in Accounts Receivable once checked) |
| 198 and 199 Sale of Rock (Portion 44a stockpile, Portion 5a Cascade) | Council Enterprises: Sale of Rock from a Council Stockpile, by the tonne, collected on a chosen day |
| 211 Hire of Lighterage Plant Equipment; Application for Hire of Council Equipment | Council Enterprises: Hire of Council Plant or Equipment, by the day |
| 209 Driveway Access from a Public Roadway | Permits & Approvals (Vehicle crossing / driveway) |
| 212 Pipeline or Conduit Crossing in a Public Roadway | Permits & Approvals (Structure over / under public road, or Road / footpath opening) |
| Application to Close Road | Permits & Approvals (Temporary road closure) |
| Application to Register Dogs | Companion Animals |
| Hairdresser Registration | Food and Health Inspections (regulated premises) |
| Sale of food licence | Permits & Approvals (Food business registration) |
| Pasturage application | Permits & Approvals (Keeping of livestock / poultry) |
| Application to Construct a Sanitary Facility | Building & Planning |
| Rates: notice of transfer of land, change in category, pensioner concession, rate relief for hardship | Rates |
| Application for Rates and Charges Certificate | Certificates |
| Statutory Declaration | Appointments (Justice of the Peace) |
| Lands forms (transfer, lease, mortgage, caveat, transmission, lost title declaration) | Land Titles Register and Land Dealings |
| Application for Hire of a Council Premises | Venues & Fields, Bookings |
| Feedback Form (Customer Service Charter) | Service Requests |
| Apprehended violence orders, Administrative Review Tribunal and courts forms | Not handled online: lodged in person with the court registry, which keeps them apart from council records |

**One-off applications.** Most of these forms are not a licence, an account, a booking or a membership: they are a single application or notice that is decided and then acted on. They are the new kind "One-off application or notice". An officer approves or declines it; once approved it shows as "Approved, being actioned" and the officer marks it Done. A fee, if the council sets one, is raised when it is approved.

**How to apply.** Staff: open Utility Accounts, Registry & Licensing or Council Enterprises. Each starts with "Apply or lodge", a card for every service with a Lodge for a customer button, and cards that open the registers with a screen of their own. Residents: open Utilities & Registry in the app and press Apply for a service; every service is listed under a plain heading with Apply on each card, and the registers (vehicles, licence, business, land titles, workers compensation, timber, cargo) follow, each saying what can be done there.

## What the council does before using a service

1. Open Utilities, Registry & Enterprises, Setup and Maintenance, Service Packs and load the pack.
2. Open Service Types. For each service the council runs, check the note "What the council confirms", set the fee (and the charge for each unit for a metered account), the term, whether GST applies, the menu group, the reference prefix and whether residents may apply in the app.
3. Press Confirm the fee, term and rules. The service can now be lodged, billed, and offered in the app.
4. Services the council does not run can be left unconfirmed, or untick Offered.
