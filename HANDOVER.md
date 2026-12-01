# LGERP — Handover / start-here guide

**If you are a new AI assistant or developer picking this up: read this file
first, then the docs it points to. This zip is a complete, working snapshot —
everything you need to continue is in here.**

---

## How to continue in a new chat (or with a new developer)

1. Upload **this whole zip** (the newest one — a zip is a point-in-time snapshot;
   an older zip is missing the latest changes).
2. Tell the assistant, roughly:
   > "This is my LGERP project. Read HANDOVER.md, then SYSTEM-STATUS.md and
   > REQUIREMENTS.md, so you know what's built before changing anything. Never
   > regress or overwrite existing work. Then let's continue with <what you want>."
3. That's it. The assistant should read the docs below before writing code.

To get a fresh, clean handover point at any time, ask the current chat to
**"package the latest"** — it will re-zip and send a complete snapshot.

---

## What this project is

A modern, multi-tenant **Local Government ERP** ("LGERP"). Built so far: the
**Property** module and the **Customer** module. It runs on a council's own
Windows PC against their local **PostgreSQL** (database name `LGERP`) by
double-clicking `Setup.bat` once, then `Start.bat`.

Everything about fields, screens, labels, validation, dropdowns and numbering is
**data-driven** (held in `meta.*` tables), not hardcoded — so councils configure
the system without code changes.

## The documents that track everything (the "register of record")

Read them in this order:

1. **HANDOVER.md** — this file (orientation).
2. **SYSTEM-STATUS.md** — the single source of truth: modules, DB schemas &
   tables, fields, API endpoints, migrations & seeds, identifiers, and a
   changelog. **Update this whenever anything changes.**
3. **REQUIREMENTS.md** — the full functional/technical requirements as a
   traceability matrix (Built ✅ / Configurable ⚙️ / Partial 🟡 / Other module /
   Integration 🔌 / Planned ⏳), plus a per-module scope note.
4. **WHATS-NEW.md** — the human-readable changelog, newest first.
5. **MOBILE.md** — the native-mobile-app strategy (API-first; how we build so a
   native app reuses the same endpoints and metadata).
6. **TESTING.md** — how to test (A: automated self-test, B: database check,
   C: manual walkthrough).

## Architecture at a glance

- **API** — NestJS (TypeScript, pinned `typescript@5.6.3`). Stateless; one
  connection pool per council. Business logic lives here, never in a screen.
- **Web** — React + TypeScript (Vite). A thin client over the API.
- **DB** — PostgreSQL 16, **one database per council**. Schemas: `platform`,
  `meta` (the field-config engine), `property` (incl. `customer`), `imports`,
  `audit`.
- **Metadata engine** — `meta.entity_definition` / `field_definition` /
  `lookup_set` / `lookup_value` / `sequence_generator` / `grid_view` /
  `grid_column`. New modules register here to get a configurable grid, editable
  dropdowns, custom fields and a council-controlled number format "for free".
- **EntityWriterService** — the metadata-driven create/update path (validation,
  lookup resolution, custom fields into `custom_data` JSONB). Prefer it for new
  create/update endpoints.
- **Audit** — a generic trigger writes every insert/update/delete to
  `audit.audit_log` (who/when/what), surfaced in the app and in `Check-Database.bat`.

## Conventions & decisions worth knowing

- **Never regress.** The user's first and standing instruction: keep the tracking
  docs current and don't overwrite existing functionality. After any change, run
  the property self-test (`Test.bat`) — it should stay at 34/34.
- **Migrations run before seeds.** New seed files run once on both fresh and
  existing databases (tracked in `public.schema_migrations`). Migrations that
  `UPDATE` the council row no-op on a fresh install (the council is created by a
  seed), so put such changes in a seed, not a migration.
- **The `property.customer` table is shared.** It backs both property ownership
  (`property_role`, `addRole`, `transferOwnership`) and the Customer module.
  Extend it; don't break those flows. A name-compose trigger only recomputes
  `full_name` when name parts are supplied, so legacy direct-`full_name` inserts
  still work.
- **Customer numbers** are sequential and council-controllable in Number Formats
  (`CUSTOMER_NUMBER` sequence). Property/parcel numbers likewise.
- **Duplicate detection** (customers) is council-controlled: warn (default) /
  block / off, on email and/or mobile (mobile match ignores formatting). Stored
  in `platform.council.settings.customer`.
- **Person vs business** customers share one form via a toggle; `kind` is
  `person`|`organisation` (CHECK constraint — infer `organisation` for
  company-type roles/ownership).
- **Soft delete** for customers (`is_active=false`), kept for history; hidden
  from the grid via the view's base filter.
- **One Drawer, full-screen capable.** Every screen opened from a cog/action menu
  uses `apps/web/src/Drawer.tsx` (built-in pop-out-to-full-screen). Embed related
  editing rather than stacking modals (mobile-first — see MOBILE.md).
- **Identifiers:** `parcel.parcel_number` is system-generated (always unique);
  `parcel.lpi_lot_id` is the external NSW-LPI match key (never generated by us).

## Build / run / test

- **Setup (once):** `Setup.bat` — asks for PostgreSQL details, creates/loads the
  `LGERP` database (runs `db/run.js migrate` then `seed`), builds the API,
  prepares the web. Writes `local-config.ps1` (the connection; stays on the PC).
- **Run:** `Start.bat` — opens the API (`node dist/main.js`, port 3000) and the
  web (`npm run dev`, port 5173), then the browser.
- **Automated self-test:** `Test.bat` — builds a throwaway copy of the DB and runs
  ~34 checks across the property module (never touches real data). Log in
  `selftest-log.txt`.
- **Database check:** `Check-Database.bat` — read-only; shows what's stored in the
  **real** DB and recent changes (confirms writes are landing).
- Applying new migrations/seeds to an existing install: just re-run `Setup.bat`
  (idempotent) — it applies anything new.

## Where things live (code map)

- `db/migrations/*.sql`, `db/seed/*.sql` — schema + metadata + sample data.
- `db/run.js` (migrate/seed), `db/selftest.js`, `db/check.js`.
- `apps/api/src/` — NestJS modules: `properties`, `property-detail`,
  `property-ops`, `customers`, `imports`, `metadata`, `grid`, `gis`, `write`
  (EntityWriter), `database` (TenantService), `common` (decorators).
- `apps/web/src/` — React screens: `App` (shell/nav), `PropertyScreen` +
  `PropertyDrawer` + `PropertyForm`/`PropertyView`, `CustomerScreen` +
  `CustomerForm`/`CustomerView`/`CustomerProperties`/`CustomerMerge` +
  `CustomerPropertyLinks`, `EntityGrid`, `FieldDesigner`, `Drawer`, `api.ts`.

## What's built vs what's next

- **Built:** Property module (register, subdivision/consolidation, titles,
  attributes, improvements/buildings, valuations, owners + one-step change of
  ownership, structured address, GIS connector, imports, read-only View vs Edit);
  Customer module (register, person/business create/edit, 360° view, duplicate
  detection, merge, property links with residential status, custom fields);
  cross-cutting: metadata engine, audit, number formats, import/export, self-test
  + DB check, full-screen action screens. See REQUIREMENTS.md / SYSTEM-STATUS.md
  for the authoritative status.
- **Likely next:** Rates, Service Requests, and the other "coming soon" modules;
  wiring the property→customer cog link now that customers exist; staff SSO +
  permissions; a native mobile app (per MOBILE.md).
