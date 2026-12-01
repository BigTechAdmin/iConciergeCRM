# LGERP — Requirements Traceability Matrix

The master checklist of functional & technical requirements and where each is
covered. **This file must be kept current so we never regress or overwrite work.**

**Status key**
- ✅ **Built** — implemented and tested in the system today.
- ⚙️ **Configurable** — supported by the metadata engine *now* (add a field,
  lookup, attribute or number format via the admin screens — no code). Listed
  where the capability exists even if a specific value isn't pre-seeded.
- 🟡 **Partial** — foundations exist; needs more depth.
- 🧩 **Other module** — belongs to a sibling module (Rates, Planning, Compliance,
  Waste, Assets, CRM, Inspections) that is planned separately.
- 🔌 **Integration** — needs an external service/credentials (G-NAF, LRS, VG,
  Spatial Services, IdP). Connection seam described where present.
- ⏳ **Planned** — not started.

Legend of where things live: `property.*` = DB tables; `meta.field_definition` =
data-driven fields; `PROPERTY_ATTRIBUTE` = the attributes list; drawer tabs =
the property view/edit tabs.

---

## 1. Property Register
| Item | Status | Where |
|---|---|---|
| Property ID | ✅ | `property.property_number` (configurable format — Number Formats) |
| Assessment Number | ✅ | `property.rate_assessment_number` + `rate_assessment` |
| Lot / DP | ✅ | `parcel.title_fields` (lot/plan) + formatted title |
| Section | ✅ | field `section` |
| Portion | ✅ | field `portion` |
| Deposited Plan | ✅ | title type DP + plan |
| Strata Plan | ✅ | title type SP |
| Community Title | ✅ | title type + field `community_title_no` |
| Torrens Title | ✅ | title type DP (Torrens) |
| Crown Land identifier | ✅ | title type CROWN + field `crown_land_ref` |
| Property name | ✅ | `property.property_name` / `building_name` |
| Primary address | ✅ | structured address + compose trigger |
| Alternate addresses | ✅ | field `alternate_address` (⚙ unlimited via notes/CRM later) |
| Postal address | ✅ | field `postal_address` |
| GPS coordinates | ✅ | `property.geometry` (lat/lng) + map |
| GIS geometry | 🟡🔌 | point stored; parcel polygons via GIS connector (ArcGIS/IntraMaps) |
| Ward | ✅ | field `ward` (lookup) |
| Riding | ✅ | field `riding` |
| Suburb | ✅ | `suburb` register |
| Locality | ✅ | field `locality` |
| Postcode | ✅ | `suburb.postcode` |
| LGA | ✅ | field `lga` |
| Parish | ✅ | field `parish` |
| County | ✅ | field `county` |
| State | ✅ | field `state` (default NSW) |
| Country | ✅ | field `country` (default Australia) |
| Unlimited aliases | 🟡 | address aliases via fields; full alias table ⏳ |
| Historical addresses | ✅ | audit log keeps prior values; superseded on change |
| Historical property identifiers | ✅ | `parcel` status=historical + transactions |
| Merged properties | ✅ | consolidation (`parcel_transaction`) |
| Subdivided properties | ✅ | subdivision (Torrens/Strata/Company/Part-strata) |
| Parent/child relationships | ✅ | `parcel_transaction` lineage (inputs/outputs) |

## 2. Ownership
| Item | Status | Where |
|---|---|---|
| Current / previous owners, owner history | ✅ | `property_role` (is_current, start/end dates) |
| Ownership percentage | ✅ | `property_role.ownership_share` |
| Ownership type | ✅ | `property_role.ownership_type` |
| Joint / company / trust / government / Aboriginal Land / community / owners corp | ✅ | `customer.kind` + ownership_type options |
| Mortgage details | ✅ | role type `mortgagee` (optional) |
| Settlement / purchase / sale / transfer dates, sale price | ✅ | `property_role` purchase_date, sale_price, transfer_date |
| Land Registry references | ✅ | `property_role.land_registry_ref` |
| One-step change of ownership (sale) | ✅ | `POST :id/ownership/transfer` — ends current owner(s) + records new owner with settlement detail (Owners tab → Transfer ownership) |

## 3. Occupiers
| Item | Status | Where |
|---|---|---|
| Multiple occupiers, tenants, leaseholders, commercial tenants, govt agencies, community orgs | ✅ | `property_role` role types (occupier/tenant/leaseholder/commercial_tenant/government/community) |
| Vacancy status | ✅ | attribute / field `occupancy_status` |
| Occupancy history | ✅ | `property_role` history (start/end, is_current) |

## 4. Land Details
| Item | Status | Where |
|---|---|---|
| Area | ✅ | `parcel.land_area` |
| Frontage / Depth | ✅ | fields `frontage`, `depth` |
| Shape / Topography / Slope | ⚙️ | add fields via Configure Fields |
| Land classification | ✅ | field `land_classification` (lookup) |
| Land use / Zoning | ✅ | `classification` (zoning) |
| Heritage status | ✅ | attributes (Heritage Listed / Conservation Area / Draft Item) |
| Bushfire / Flood / Coastal zone | ✅ | attributes (Bush Fire Prone / Flood Affected / Coastal Hazard) |
| Environmental overlays, acid sulfate, contamination, native veg, biodiversity | ✅ | attributes (Acid Sulfate Soils, Contaminated Land, Biodiversity, …) |
| Easements / Rights of way / Restrictions / Covenants / Encumbrances | ✅ | attributes (Easement, Right of Way) + ⚙ add more |

## 5. Buildings
| Item | Status | Where |
|---|---|---|
| Unlimited buildings, type, construction year, floor area | ✅ | `improvement` (Improvements tab) |
| Storeys / footprint / building use / occupancy & NCC class / accessibility | ✅ | `improvement` storeys, footprint, building_use_id, occupancy_class_id (NCC), accessible (Improvements tab) |
| Pools / outbuildings / sheds / garages / carports / commercial / industrial / public | ✅ | expanded IMPROVEMENT_TYPE lookup (editable — add/rename values) |
| Demolition history | ✅ | `improvement.demolished` + `demolition_date` (status column) + audit |

## 6. Valuations
| Item | Status | Where |
|---|---|---|
| Land value, CIV, site value, annual value, rental value | ✅ | `property.valuation` (Valuations tab) |
| Valuer General values, valuation dates, historical, supplementary | ✅ | valuation rows (source, effective date, type, is_current) |
| Objections / Appeals | 🧩 | Rates/VG workflow — ⏳ |

## 7. Rating Information — 🟡 Rates module (Phase 1 built)
**Phase 1 (built ✅):** rate assessments with a permanent number (not tied to a
financial year), linked to property + ratepayer; rating category + status;
per-financial-year charges with a multi-year (7-year) history; configurable NSW
rating engine (financial years + rate peg, rating categories, charge/levy types,
per-year rate config); ad-valorem + base amount + minimum rate calculation
(raise/recalculate a year), all audited. Tables: `financial_year`,
`rating_category`, `rate_charge`, `rate_config`, `assessment_charge`, extended
`rate_assessment`. UI: Rates → Rate Assessments (register + 360°) and Rates
Configuration.
**Later phases (⏳):** full legislative engine for VIC/QLD/SA/WA/TAS/NT/ACT,
differential/special/environmental levy depth, concessions & pensioner rebates,
interest, instalments, billing/notices, receipting, debt management, objections
& appeals, and the customer portal (see the numbered Rates brief).

## 8. Planning Information — 🧩 Planning module
DAs, CCs, OCs, CDCs, proposals, rezoning, agreements, conditions, approvals.
Cog link **Show Service Requests / Development** scaffolded; DA register ⏳.

## 9. Compliance — 🧩 Compliance module
Fire safety, pools, food premises, env health, onsite sewage, animals, permits,
orders, notices, penalties. Related attributes seeded (Food Premises, Onsite
Sewage, Dangerous Dog, …); compliance case register ⏳.

## 10. Utilities — ⚙️/🧩
Water, sewer, stormwater, electricity, gas, telco, NBN, meters, connections.
⚙️ add as fields/attributes now; full utilities/asset-connection register ⏳.

## 11. Waste Services — 🧩 Waste module
Service, bin size/type, collection day, missed collections, extra bins,
commercial, bulky, recycling, FOGO, garden organics, history. Foundations:
bin day / collection zone / parking-area fields + cog "Show Waste Bookings".

## 12. Assets — 🧩 Assets module
Assets on a property (roads, footpaths, trees, lights, drainage, signs, water/
sewer/stormwater assets). Cog "Show …" scaffolded; asset register ⏳.

## 13. Environmental — ✅/🧩
Contaminated land, flood/bushfire/coastal mapping, vegetation, species, tree
inventory, waterways, wetlands, constraints. Flags = attributes (✅); mapping
overlays via **GIS** (🔌); tree inventory = Assets (🧩).

## 14. GIS Integration — 🟡🔌
| Item | Status |
|---|---|
| Address search from GIS (ArcGIS/IntraMaps/generic/register) | ✅ (GIS Integration admin + connector) |
| Interactive map / property location | ✅ (Leaflet/Google, click to set) |
| Parcel boundaries / layers / aerial / street view / drawing / spatial & buffer / nearest-asset | 🔌 ⏳ (needs the live GIS services wired) |

## 17. Inspections — 🧩 Inspections module
Scheduling, types, outcomes, photos, notes, defects, actions, officer, GPS,
digital/offline forms. Attachments + attributes exist; inspection module ⏳.

## 18. Address Management
| Item | Status | Where |
|---|---|---|
| Structured AU address, rural/lot addresses, street numbering/naming | ✅ | structured address + Streets/Suburbs registers |
| Address aliases / historical / changes | ✅ | fields + audit history |
| G-NAF integration / AU address validation | 🔌 | via GIS connector seam (G-NAF endpoint pluggable) |

## 19. Search
| Item | Status |
|---|---|
| Address, Owner, Occupier, Lot/DP, Assessment, Property ID, Street, Suburb, Plan no, Rates no | ✅ (grid filter headers + formatted-title search + owners) |
| Business / Phone / Email | 🟡 (customer fields; CRM search ⏳) |
| Map / Coordinates | 🟡🔌 (map exists; spatial search via GIS ⏳) |
| Quick address typeahead (one-click structured fill) | ✅ |
| Natural-language search | 🤖 §27 |

## 20. Workflow
Property creation ✅, **retire (reversible) + permanent delete** ✅ (cog; delete
guarded against live records), **add/fix address for LPI-import placeholders** ✅,
subdivision ✅, amalgamation ✅, ownership transfer ✅
(one-step Change of Ownership: ends current owner(s) + records the new owner with
settlement detail), address changes ✅. Approvals/notifications/reviews = **workflow
engine ⏳** (non-functional §28 lists configurable workflows).
**Read-only View vs Edit** ✅ — the View cog opens a genuinely read-only overview
(no inputs/save, all tabs locked); a ✎ Edit button flips to edit in place. The
edit form uses collapsible sections + a hide/show address detail toggle to stay
approachable.

## 21. Audit — ✅
Full audit history (who/when/old→new) on property, parcel, fields, attributes,
transactions (`audit.audit_log`, GUC user, triggers). "Reason for change" ⏳.

## 22. Security — 🟡 (foundations)
Role/permission tables (`platform.role`, `permission`, `role_permission`,
`user_role`) exist; audit logging ✅; per-council isolation ✅. Field/record
security, confidential/protected properties, MFA, SSO (SAML/OAuth2/OIDC) ⏳.

## 23. Integrations — 🔌
LRS, Valuer General, NSW Spatial Services, G-NAF, Australia Post. GIS connector
(ArcGIS/IntraMaps/generic) ✅ as the first live seam; config-driven import for
title/LPI + generic records ✅; others ⏳ (need endpoints/credentials).

## 24. Reporting — 🟡
CSV export on every grid ✅; SYSTEM-STATUS registers ✅. Dedicated statistics /
valuation / rate / vacant-land / growth / revenue reports & dashboards ⏳.

## 25. Mobile — ⏳ (resident + officer apps)
Responsive web works; native mobile (offline, GPS, photos, signatures, barcode/
QR, voice) = **React Native app (planned)**.

## 26. Notifications — ⏳
Scaffolding via cog actions + banners; event notifications (ownership/valuation/
subdivision/approval/compliance/inspection/rate/waste) = **notification service ⏳**.

## 27. AI Features — 🤖 ⏳
NL search, summaries, affected-property detection, service recommendations, data
cleansing, correspondence classification, conversational assistant, predictive
analytics, AI reports. Not started (a later cross-cutting layer).

## 28. Non-functional
| Item | Status |
|---|---|
| Multi-user, enterprise scalability | ✅ (per-council pools, indexed, stateless API) |
| Cloud or on-prem deployment | ✅ (Node/Postgres; no IIS; UpCloud-ready) |
| Australian data sovereignty | ✅ (self-hosted Postgres, one DB per council) |
| High availability / DR | 🟡 (standard Postgres HA/backup — deployment concern) |
| Configurable workflows & business rules | 🟡 (fields/rules/calcs/attributes configurable; workflow engine ⏳) |
| REST APIs & webhooks | ✅ REST; webhooks ⏳ |
| Bulk import/export | ✅ (wizard: property/streets/suburbs/title-LPI + CSV export) |
| WCAG 2.2 AA | 🟡 (semantic, keyboard-usable; formal audit ⏳) |
| Mobile responsive | ✅ |
| Comprehensive audit logging | ✅ |
| Configurable dashboards | ⏳ |
| Fast search across millions of records | ✅ (trigram/GIN indexes, server-side paging) |
| AU LG standards & addressing | ✅ (G-NAF-style structured address) |
| IdP: SAML / OAuth2 / OIDC | ⏳ |

---

## Customer module (first release)
| Item | Status | Where |
|---|---|---|
| Customer register (ID, Title, Name, Phone, Mobile, Email) with filters | ✅ | grid `ALL_CUSTOMERS` (metadata-driven, configurable columns) |
| Council-controlled customer number (sequential) | ✅ | `CUSTOMER_NUMBER` sequence — editable in Number Formats |
| Create / edit — person **or** business | ✅ | Person/Business toggle; person = title/first/middle/last, business = business name + company category |
| Ratepayer / renter / business / owner / occupier type | ✅ | `customer_type` lookup (editable) |
| Contact: phone, mobile, email | ✅ | mandatory mobile + email |
| Account: debtor number, subsidy %, pensioner flag | ✅ | `debtor_number`, `subsidy_percentage`, `is_pensioner` |
| Consent capture (electronic correspondence agreement) | ✅ | `consent_given` + `consent_at` |
| Customer with **no property** (postal address only) | ✅ | `postal_line1/2`, `postal_suburb/state/postcode` |
| Link customer ↔ one or many properties with residential status | ✅ | `property_role` + `residential_status` lookup; "Show Property Information" |
| Duplicate detection on email/mobile — councils control | ✅ | `GET /customers/check/duplicate`; setting warn/block/off + match fields |
| Merge / de-duplicate customers | ✅ | `POST /customers/:id/merge` (survivor + sources → links move, sources retired) |
| 360° View (read-only overview) | ✅ | `CustomerView` — details, linked properties, recent changes |
| Custom fields | ✅ | Customers → Configure Fields (same engine as Property) |
| Soft delete (kept for history) | ✅ | `is_active=false`; hidden from the grid |
| Cog actions for other modules (service requests, venue/waste bookings, payments, communications, generate password, councillors) | 🟡 | wired per-customer; show "coming soon" until those modules exist |

This also advances two property items: **§2 company/trust/business ownership**
(customers now carry a business kind + company category) and **§19 search by
business name / phone / email** (`GET /customers/search/find`).

---

## Property-module scope status (this is the "core" we complete first)
Sections **1–6, 13(flags), 18, 19, 20(core), 21** are the property module itself
and are **built or configurable** as above. Sections **7–12, 17, 22(SSO), 24–27**
are sibling modules / cross-cutting services delivered after the property core.
