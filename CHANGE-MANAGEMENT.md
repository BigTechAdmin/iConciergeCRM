# LGERP — Change Management & Deployment Playbook

**Purpose.** This is the definitive guide for making a change to LGERP and getting
it safely into a council's live production system. It is written so that *any*
future session — a returning AI assistant with no memory of past work, or a human
developer — can pick up the codebase and make a correct, tested, deployable change
without guesswork. Read this together with `HANDOVER.md` (start-here), `SYSTEM-STATUS.md`
(what's built) and `REQUIREMENTS.md` (why).

The codebase is the single source of truth. Nothing about how to change this
system lives in anyone's memory — it lives here.

---

## 1. The three tiers of change

Every change request falls into one of three tiers. Classifying it correctly is
the first job, because it decides how the change is made and how it deploys.

### Tier 1 — Configuration (no code, no developer, no downtime)
The large majority of "we want to change how X works" requests. Because the
system is **metadata-driven**, an authorised council administrator (or you) makes
these in the running app, and they take effect immediately **for that council only**:

- Add / hide / reorder / relabel fields on a screen — *Configure Fields* and the
  in-context *Design this screen* tool (needs the `admin.config` permission).
- Change a register's numbering format — *Number Formats*.
- Add / retire lookup values — *Property Attributes*, venue facility / event / venue
  types, and other managed lookups.
- Roles & permissions — *Users & Roles*.
- Service-request types, routing and SLA; venue fee schedules, operating hours,
  minimum-notice days and tentative-hold policy; document templates & merge fields;
  knowledge-base categories & articles.
- Build new screens / views with the low-code tools — *Screen Builder*, *Forms*,
  *Query Builder*, *Navigation Designer*, *Reports*.

**A Tier-1 change is scoped to one council's database and cannot affect any other
council.** This is the safest kind of change and the one to steer requests toward.

### Tier 2 — Metadata + a database migration (developer-assisted)
When the change needs a new column, a new entity, a new sequence, or a new
configurable option the metadata engine doesn't yet expose. This is a **migration**
(a numbered, idempotent SQL file). Additive and low-risk, but it ships through a
release rather than a click. See §3 for migration rules.

### Tier 3 — Application code + redeploy
Genuinely new behaviour — a new calculation, integration, or workflow the engine
can't express as configuration. This is TypeScript in the NestJS API and/or the
React web app, usually with a migration. Follows the full release path: write →
test → build → deploy.

> **Rule of thumb:** push as much as possible into Tier 1. Over time, turning a
> recurring Tier-2/3 request into a Tier-1 configurable option is the highest-value
> investment you can make — it keeps the product scalable and the support load low.

---

## 2. Per-council vs platform-wide (the multi-tenant rule)

LGERP runs **one PostgreSQL database per council** (multi-tenant). This governs how
a change should be built:

- **Tier-1 configuration lives in a single council's database** — so a change one
  council wants is naturally isolated from the others.
- **Tier-2/3 code and migrations are platform-wide** — the same code and the same
  migrations run for every council. A change one council asks for must therefore be
  tested against the whole product before it ships.

**Never fork the code for one council.** If a single council needs different
behaviour, implement it as configuration or a **switch/option scoped to that
council's database**, not as a hardcoded branch. Forking the codebase per council
is how a product becomes unmaintainable. When a change comes in, always establish
first: *is this for every council, or just one?* — and build accordingly.

---

## 3. Repository conventions (must follow)

**Layout**
- `apps/api` — NestJS + TypeScript API. Modules under `apps/api/src/<module>/`.
- `apps/web` — React + TypeScript (Vite) staff web app. `apps/web/src/`.
- `apps/mobile` — Expo / React Native resident app (web-export capable).
- `db/migrations` — numbered SQL migrations. `db/seed` — idempotent seed data.
- `db/*.js` — the automated test suites. `db/run.js` — migration/seed runner.

**Migrations**
- One numbered file per change, e.g. `0156_my_change.sql`, applied in filename order.
- **Idempotent** — safe to run more than once (`IF NOT EXISTS`, `ON CONFLICT DO NOTHING`,
  guarded `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`). The tracker table
  `schema_migrations` records what's applied; idempotency is the safety net.
- **Additive first.** Prefer adding columns/tables over destructive changes. Never
  drop or rewrite data a council depends on without an explicit backup + plan.
- Migrations run **before** seeds. A migration that reads a column must run after the
  migration that adds it (filename order guarantees this).

**Metadata engine (why most changes are config, not code)**
- `meta.entity_definition`, `meta.field_definition` — entities and their fields
  (labels, types, validation, storage: column or `custom_data` JSONB).
- `meta.grid_view` + `row_actions` — list screens: filterable columns + the ⚙ cog menu.
- `meta.sequence_generator` + `meta.next_sequence_value('CODE')` — numbering.
- `EntityWriterService` (`apps/api/src/write/`) — the guarded writer used by
  metadata-driven creates/updates (mass-assignment protection; readonly/auto-increment
  identifiers are system-populated, except trusted imports that pass `allowAuto`).

**Front-end consistency**
- Every search/list screen uses the shared `DataGrid` (or metadata `EntityGrid`):
  a filter-header row + a right-hand ⚙ cog action menu + create + pager. New list
  screens must follow this pattern — do not hand-roll a bare table.
- Drawers use the shared `Drawer` component (consistent header, close ×, full-screen
  toggle). Dashboards reuse the shared `DashKit` (`KpiRow`, charts, shortcuts).

**Confidentiality**
- LGERP's internal architecture is confidential. Do not share internal design,
  schema, or logic outside the owner's controlled environment. Keep the repo private.

---

## 4. Making a change — the workflow

1. **Classify** the request (Tier 1 / 2 / 3) and establish **scope** (one council or
   platform-wide).
2. If **Tier 1**, do it in the app (or write down the exact config steps for the
   council's admin). Stop here — no release needed.
3. For **Tier 2/3**, make the change in the codebase:
   - Add a numbered, idempotent migration if the schema changes.
   - Write the API and/or web code, following the conventions in §3.
   - **Add or extend a test** in `db/*.js` that proves the change writes back to the
     database correctly (this is how regressions are caught).
4. **Build** (see §5). **Run the test suite** — it must be green before shipping.
5. **Package** the deployable zip (see §5).
6. **Deploy** to the council following the safe-deploy checklist (§6).

---

## 5. Commands (exact)

Run Postgres locally first (dev/test): the suites build throwaway databases from
the migrations + seeds. Local demo DB used in this repo:
`postgresql://postgres:postgres@localhost:5432/lgerp_demo`, council code `DEMO`.

```bash
# --- Database ---
cd db
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/lgerp_demo node run.js migrate   # apply pending migrations
DATABASE_URL=...                                                        node run.js seed      # apply idempotent seeds
# node run.js reset   # drop + recreate, then migrate + seed (dev only)

# --- Build (produces the pre-built dist that the package REQUIRES) ---
cd apps/api && npm run build        # nest build -> apps/api/dist/main.js
cd apps/web && npm run build        # tsc && vite build -> apps/web/dist/index.html

# --- Test (the safety net; must be green before shipping) ---
cd db && DATABASE_URL=postgresql://postgres:postgres@localhost:5432/lgerp_demo node testall.js   # ALL suites
#         ... node ratestest.js     # a single suite while iterating

# --- Package the deployable zip ---
bash package.sh     # -> ../LGERP.zip : ONE top-level folder, INCLUDES pre-built dist,
                    #    EXCLUDES node_modules/.git/logs. Guarded to fail if dist is missing.
```

**Packaging rules (from `package.sh`, do not break):** the archive must contain a
**single top-level folder** (unzips to one folder, not loose files), must **include**
the pre-built `apps/api/dist/main.js` and `apps/web/dist/index.html` (Setup fails
without them), and must **exclude** `node_modules`, `.git`, logs and `.env`.

---

## 6. Safe-deploy checklist (per council, per release)

Building and de-risking a change is done in the repo; **applying it to a council's
live production database is an operational step in the council's/owner's environment**
— it is not done from a development session. For each deployment:

1. ✅ Test suite green (`node testall.js`) and both `dist` builds present.
2. ✅ The council extracts the new zip into a **fresh, empty folder** and runs
   **`Upgrade.bat` from it**, which performs steps 3–6 in the right order and
   refuses to begin without a backup. The full procedure, with every failure
   branch spelled out, is `UPDATE-AND-VERIFY.txt`.
3. ✅ **Back up the council's production database** before applying anything —
   `Backup.bat` (`pg_dump --format=custom`, keeps 14, records `platform.backup_run`).
   `Upgrade.bat` does this itself and **stops, having changed nothing, if it fails**.
4. ✅ Apply pending migrations: `node run.js migrate` against the council's DB
   (idempotent; safe to re-run), then `node run.js seed --clean` on a real
   council, so a *new* seed's demonstration half is never loaded into a live
   register.
5. ✅ Deploy the new build (the packaged zip / the boot-time scheduled tasks —
   see `SERVICE.md`, and note they are scheduled tasks, not Windows services).
   They must be removed **from the old folder**, not the new one: a scheduled
   task records the full path of the script it runs, and so did the Windows
   services builds before `ai-nlu-2026-08-27e` used.
6. ✅ **Verify.** `/health` reports the new build id, and `public.schema_migrations`
   has as many rows as `db/migrations` has files. `Upgrade.bat -VerifyOnly`
   re-runs both, plus the boot-time-task and resident-app checks. An upgrade that has
   not been verified is not finished — nearly every "the update did not work"
   report this product has had was a server that was never actually restarted.
7. ✅ Smoke-test the changed area in the running app; confirm with the council.
8. **Rollback plan — stated precisely, because the old wording here was wrong.**
   **Migrations are forward-only.** `db/run.js` applies `db/migrations/*.sql` in
   filename order, records each in `public.schema_migrations`, and has **no
   down-migration mechanism**: no `down` files, no `revert` command, nothing that
   removes a recorded migration. (`run.js reset` drops every schema and rebuilds
   it empty; that is destruction, not rollback.) So "redeploy the previous build"
   rolls back the *code* and leaves the new build's schema in the live database,
   which is not a state anyone tested.

   A rollback is therefore **two things done together**: restore the pre-upgrade
   dump **and** run the old folder's code against it. `Rollback.bat` does both,
   from the `upgrade-state.json` record `Upgrade.bat` writes *before* it changes
   anything. Its cost is every record created since that backup, and no version
   of it avoids that cost — which is the argument for keeping migrations
   additive and idempotent, not a substitute for it.

   The **keyring** (`%PROGRAMDATA%\LGERP\secret-keyring.json`) sits outside both
   install folders and outside the dump. Neither script touches it, and
   `Upgrade.bat` refuses to run if somebody has moved it *inside* an install
   folder — the one arrangement an extract-over-the-top destroys silently.

   Never ship a destructive migration without a tested restore path.

Keep a short **change log** (git history + a one-line note per release) so there is
always a record of who changed what, when, and for which council(s). Auditors will
expect this.

---

## 7. Version control

The repository is under **git**. Commit every change with a clear message; the git
history *is* the change log and the rollback mechanism. Push to a **private** remote
(the owner's) — never a public one. A returning session should `git log` to see what
changed most recently before making further changes.
