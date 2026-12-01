# Local Government ERP — Property Module (Foundation)

A modern, multi-tenant SaaS platform for local government, starting with the
**Property module** (the core of the system). Built to be user-friendly, to
scale to 200+ concurrent users, to integrate with many external systems, and to
be driven entirely by database-held configuration — **nothing about fields,
labels, formats, validation or screens is hardcoded**.

## Stack (chosen for maintainability + longevity)

| Layer    | Technology                     | Why |
|----------|--------------------------------|-----|
| Database | PostgreSQL 16                  | One database **per council**; JSONB for custom fields; GIN/trigram indexes for fast filtering at scale. |
| API      | NestJS (TypeScript)            | Modular, DI-based, scales to large teams; typed end-to-end. |
| Web      | React + TypeScript (Vite)      | Metadata-driven grids/forms; the filter-header + cog pattern. |
| Mobile   | React Native (Expo)            | One codebase, shared types with the API. It ships in the package as a prebuilt **resident web PWA**, which is what residents use today. Store binaries are not produced here: that needs Expo's cloud builds and each council's own Apple and Google developer accounts. |

One language (TypeScript) across API, web and mobile = the cheapest long-term
maintenance and the widest hiring pool.

## What "nothing is hardcoded" means here

Every field — core or custom — is a row in **`meta.field_definition`**, carrying
every option you specified:

- Mandatory · Initial value (with tokens `{TODAY} {NOW} {USER} {SEQ}`) · Calculated (business logic)
- Format + format error message · Empty text · Hint text · Input mask
- Regex validation + error message · Range/length limits
- Auto-increment (via `meta.sequence_generator`) · Changeable **form** & **query** labels
- Conditional UI presentation rules (e.g. red for negative amounts) via `meta.ui_presentation_rule`
- File/media fields: max size + allowed types + storage in **database** or **filesystem**/object store

Custom fields an administrator creates at runtime are stored in each record's
`custom_data` JSONB bag and described by the same `field_definition` rows, so the
API, web and mobile render them identically to built-in fields.

Every **search screen** (the iConcierge-style filter-header + cog-menu grid) is
defined in **`meta.grid_view`** / **`meta.grid_column`** — columns, per-column
filters, and the cog row-action menu are all data.

## Data model at a glance

```
platform.*  council instance · users · roles · permissions
meta.*      entity_definition · field_definition · lookup_set/value ·
            sequence_generator · ui_presentation_rule · grid_view/column
property.*  parcel · title_type(+fields) · property · property_parcel ·
            street/suburb/street_type · level_type/unit_type ·
            improvement · property_attribute · attachment
imports.*   source_format · field_mapping · import_batch/row ·
            property_transfer     (NSW LPI + other states/territories)
audit.*     audit_log  (every change to core + config, with the acting user)
```

Parcel-centric (per Civica Authority): each parcel has a unique number and a
configurable title (Lot/Section/Plan e.g. DP/SP/Strata). NSW LPI title
particulars and transfers link on **Lot ID**; other jurisdictions map through the
config-driven `imports.field_mapping`, so no source layout is hardcoded.

## Run it

### Option 0 — Windows, using your existing PostgreSQL (double-click)

If you already have PostgreSQL installed, this is the easiest path — no Docker.

1. Install Node.js LTS from https://nodejs.org (one time).
2. Double-click **`Setup.bat`**. It asks for your PostgreSQL host, port, user and
   password (entered privately) and a database name, then creates the database,
   loads the schema and reference data, and builds the app. Run once.

   It also asks **which kind of install this is**, and the answer matters:

   * **Option 1, a demonstration** (`Setup.bat -Demo`). Reference data plus
     invented properties, ratepayers, requests and staff, so every screen has
     something in it. Sign in as **`gloria` / `lgerp`** and use the system
     straight away.
   * **Option 2, a real council** (`Setup.bat -Clean`). Reference data only,
     every register empty. `gloria` / `lgerp` still signs in, and then reaches
     **nothing but the change-password screen** until a new password is chosen.
     That is deliberate: `lgerp` is printed in this file, so it is public. The
     rule is enforced in the API rather than in the web app, so every other route
     answers 403 with *"You must change your password before you can use the
     system."*, and the password policy will not accept `lgerp` as the new
     password either.

   Choose option 2 for anything that will hold real information.
3. Double-click **`Start.bat`**. It starts the server and website and opens your
   browser to the app at http://localhost:5173. To stop, close the two windows.

**Nothing is downloaded to install LGERP or to run it.** The server, the website,
the resident app and every runtime dependency ship inside the package already
built, so Setup and day-to-day use work with the network cable out.

There is one exception and it is worth knowing before go-live: **the map
backdrop**. Screens that draw a map fetch the mapping library and the map tiles
from the internet (unpkg.com and tile.openstreetmap.org). On a PC with no
internet those screens still work and still show the council's own data; after
about twenty seconds the map area says plainly that the backdrop could not be
loaded, rather than sitting blank. Nothing else in the product needs the
internet.

**Upgrading an existing install?** Run `Upgrade.bat` from a freshly extracted
copy of the new package. Expect one thing that is new in this build: if the
administrator password on that install is still `lgerp`, the next sign-in will
ask for a new one before it will let that account do anything. It reaches
demonstration installs that a council quietly started using for real, which is
the population it exists for, and it leaves alone any install whose password was
changed at some point. A change-password screen straight after an upgrade is the
feature working, not a failed upgrade. The upgrade procedure itself, with every
failure branch, is `UPDATE-AND-VERIFY.txt`; `RUNBOOK` section 10 covers the
password change.

### Option A — Docker (one command)

```bash
docker compose up --build
```

This starts Postgres, applies all migrations + seed, starts the API on
`http://localhost:3000`, and the web grid on `http://localhost:5173`.

### Option B — local

```bash
# 1. Postgres running locally, then:
createdb LGERP
export DATABASE_URL=postgres://USER@localhost:5432/LGERP
node db/run.js migrate && node db/run.js seed

# 2. API
> **These two commands are the DEVELOPER build path and need the internet.**
> A council never runs them: the zip ships the built server, the built website,
> the built resident app and their production dependencies, and `Setup.bat`
> installs nothing at all.

cd apps/api && npm install && npm run build
export TENANT_REGISTRY='[{"code":"DEMO","connectionString":"'"$DATABASE_URL"'"}]'
export DEFAULT_COUNCIL=DEMO
npm run start:prod            # http://localhost:3000

# 3. Web
cd ../web && npm install && npm run dev   # http://localhost:5173
```

### Try the API

```bash
# The All Properties grid (columns + rows + cog actions)
curl "http://localhost:3000/api/properties" -H "X-Council-Code: DEMO"

# Filter (contains) across a real column and a custom JSONB field, combined:
curl "http://localhost:3000/api/properties?f_formatted_address=Armidale&f_bin_collection_day=Wed" -H "X-Council-Code: DEMO"

# Field configuration a client renders from (masks, regex, initial values, rules)
curl "http://localhost:3000/api/metadata/entities/property/fields" -H "X-Council-Code: DEMO"

# A lookup list
curl "http://localhost:3000/api/metadata/lookups/COLLECTION_ZONE" -H "X-Council-Code: DEMO"
```

`apps/web/preview-property.html` is a standalone, no-build preview of the
All Properties screen with the seeded data.

## Multi-tenancy (one database per council)

The API resolves the council from the `X-Council-Code` header and connects to
that council's database (registry in `TENANT_REGISTRY`, or a
`DATABASE_URL_TEMPLATE`). Each council gets its own pool. Adding a council =
create its database, run migrations + seed, add a registry entry.

## Where this goes next

- Write endpoints (create/update) that enforce the field-config metadata server-side
- The LPI/title import worker that parses feeds via `imports.field_mapping`
- Auth (OIDC/SAML SSO) + permission enforcement on the cog actions
- React Native resident app (service requests, waste calendar, property lookup)
- Additional modules (Rating, Regulatory, Requests) reusing the same engine

See `docs/` — this README plus the inline SQL comments are the current design record.
```
