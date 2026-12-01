# LGERP → Low-Code Platform: assessment, design & first slice

This document is the architecture assessment and design for turning LGERP into a
metadata-driven, multi-tenant low-code platform, plus the **first working vertical
slice** (already shipped and tested in this build). It follows the "progressively
refactor, don't rewrite" principle — LGERP already has a strong metadata engine,
and this extends it rather than replacing it.

---

## 1. Current-state assessment (what already exists)

LGERP is a NestJS + PostgreSQL system with a **metadata engine** under the `meta`
schema and a metadata-driven writer:

- `meta.entity_definition` — the configurable entities.
- `meta.field_definition` — per-field config: `data_type_code`, `storage_kind`
  (`column` | `jsonb` | `virtual`), `storage_column`, `form_label`, `query_label`,
  `field_group`, `is_mandatory`, `is_readonly`, `is_visible`, `is_unique`,
  `display_order`, initial-value tokens (`{TODAY}{NOW}{USER}{COUNCIL}{SEQ}`).
- `meta.lookup_set` / `meta.lookup_value` — selection options.
- `meta.grid_view` / `meta.grid_column` — list/query column config.
- `meta.ui_presentation_rule` — some conditional UI behaviour.
- `meta.data_type`, `meta.code_format`, `meta.sequence_generator` — types, number
  formats, sequences.
- `EntityWriterService` — validation, lookup resolution, custom-field storage,
  configurable numbering — applied uniformly across modules.
- **Tenancy:** one PostgreSQL database per council (`TenantService` resolves the
  pool per `X-Council-Code`). Tenant isolation is structural, not a `WHERE` clause.
- **Auth:** bearer tokens (staff `app_session`, resident `portal_session`) stored
  in the DB → the API tier is already stateless and horizontally scalable.
- **Clients:** a pre-built React web app (staff) and a React Native/Expo app
  (residents), plus the resident portal API.

So the **field layer** is already configurable (types, labels, help, mandatory,
validation, options, formatting, visibility, read-only, DB mapping).

## 2. Gap analysis (what a low-code platform needs that was missing)

| Capability | Before | Now (this slice) | Roadmap |
|---|---|---|---|
| Field config | ✅ `meta.field_definition` | ✅ | — |
| **Screen/layout model** (component tree, containers) | ❌ | ✅ `meta.screen` + `screen_version` | extend component palette |
| **Draft → publish versioning** | ❌ (meta was live) | ✅ per-screen draft/published/archived | apply to all metadata |
| **Dynamic runtime renderer** (RN) | ❌ hard-coded screens | ✅ `DynamicForm` + component registry | more component types |
| Safe conditional rules | partial | ✅ structured rule engine (no eval) | rule builder UI |
| Query/list designer | grid_view exists | roadmap | Phase 5 |
| Dashboard designer | coded | roadmap | Phase 6 |
| Navigation as metadata | coded | roadmap | Phase 5 |
| Action framework | coded | roadmap | Phase 6 |
| Workflow engine | SR workflow only | roadmap | Phase 7 |
| Visual builder (web) | ❌ | API ready; UI is Phase 4 | Phase 4 |
| AI-assisted config | SR AI extract | roadmap (reuse `sr_ai_config`) | Phase 8 |

## 3. Target architecture

Five clean layers, matching the spec's separation of concerns:

1. **Metadata store** (`meta.*` in each council DB) — data, screen, rule, query,
   dashboard, navigation, action, workflow, permission definitions, all versioned.
2. **Metadata API** (`/api/meta/*`, admin, permission-gated) — read/write/validate/
   publish/version/rollback/preview. Never executes customer SQL/JS/native code.
3. **Runtime API** (staff & `/api/portal/*` for residents) — serves **published**
   metadata + data, and executes only **allow-listed** actions/queries.
4. **Runtime renderers** — a **component registry** in React Native (and the web
   app) maps each metadata component type to an approved component. Placement,
   props, bindings and behaviour come from metadata.
5. **Builder** (Phase 4, responsive web app) — visual designers that write metadata
   through the Metadata API; drafts, preview, publish, version history, rollback.

## 4. Metadata schema (this slice) + roadmap tables

**Shipped now** (migration `0127_lowcode_screens.sql`):

- `meta.screen(id, key, name, screen_type, entity_code, description, is_active, audit)`
- `meta.screen_version(id, screen_id, version, state[draft|published|archived],
  layout jsonb, rules jsonb, notes, created_by, published_by, published_at)`
  with partial unique indexes: at most one `draft` and one `published` per screen.
- `meta.screen_submission(id, screen_id, screen_key, version, data jsonb,
  submitted_by_customer, submitted_by_user, created_at)`

Relational columns for identity/ownership/version/state (searchable, FK-safe);
JSONB for the component tree (`layout`) and rule tree (`rules`) — extensible bags.

**Roadmap tables** (same pattern — relational identity + versioning, JSONB bodies):
`queries`/`query_versions`, `dashboards`/`dashboard_widgets`, `navigation_items`,
`actions`, `workflows`/`workflow_versions`, `configuration_releases` (bundle several
screen/query/etc. versions into one atomic publish), `themes`. Indexes on
`screen_id/state`, and GIN indexes on hot JSONB paths as query/dashboard land.

## 5. TypeScript metadata interfaces (authoritative shapes)

See `apps/api/src/lowcode/lowcode.rules.ts` (server) and
`apps/mobile/src/lowcode/rules.ts` (client mirror):

```ts
type ComponentType =
  | 'screen' | 'section' | 'row' | 'column' | 'grid' | 'tabs' | 'card'   // containers
  | 'text' | 'textarea' | 'number' | 'currency' | 'date' | 'email'
  | 'phone' | 'checkbox' | 'select' | 'radio'                            // fields
  | 'heading' | 'static' | 'divider';                                    // static

interface Node {
  type: ComponentType; key?: string; label?: string; text?: string; title?: string;
  required?: boolean; readonly?: boolean; visible?: boolean; options?: string[];
  placeholder?: string; helpText?: string; children?: Node[];
}
interface Condition { field?: string; op?: 'eq'|'ne'|'in'|'nin'|'empty'|'notEmpty'|'gt'|'lt';
  value?: any; all?: Condition[]; any?: Condition[]; }
interface Effect { target: string; action: 'show'|'hide'|'require'|'optional'|'readonly'|'editable'|'setValue'; value?: any; }
interface Rule { when: Condition; effects: Effect[]; }
```

## 6. Example metadata (the seeded `resident_complaint` form)

A published screen with a conditional rule expressing *"require contact details
unless the complaint is anonymous"* — exactly the spec's example. Layout: heading +
intro + two sections; fields `isAnonymous`, `contactName`(required), `contactEmail`
(required), `category`(select, required), `description`(required), `location`,
`priority`(select), `consent`(required). Rule:

```json
{ "when": { "field": "isAnonymous", "op": "eq", "value": true },
  "effects": [
    { "target": "contactName",  "action": "hide" },
    { "target": "contactName",  "action": "optional" },
    { "target": "contactEmail", "action": "hide" },
    { "target": "contactEmail", "action": "optional" } ] }
```

(Full JSON is seeded in `db/migrations/0127_lowcode_screens.sql`.)

## 7. API endpoints

**Builder (admin, `@PermModule('lowcode')`):**
`GET /api/meta/screens` · `GET /api/meta/screens/:key` · `GET /api/meta/screens/:key/history`
· `GET /api/meta/screens/:key/preview?draft=1` · `POST /api/meta/screens/validate`
· `POST /api/meta/screens` (save draft) · `POST /api/meta/screens/:key/publish`
· `POST /api/meta/screens/:key/rollback`.

**Runtime (resident portal):**
`GET /api/portal/screens` · `GET /api/portal/screens/:key` (published only)
· `POST /api/portal/screens/:key/submit` (server re-validates rules).

## 8. Security model

- **Server-enforced, never UI-hidden.** The builder API is gated by the `lowcode`
  permission; the runtime only ever serves *published* definitions.
- **No arbitrary code.** Conditional logic is structured data run by a fixed
  interpreter — no `eval`, no customer JS/SQL/native code. Components are
  allow-listed; unknown types are rejected at save and render as a safe placeholder.
- **Authoritative validation.** Submit re-computes rule state on the server and
  enforces required/visible/allowed-option — a client can't bypass "required unless
  anonymous". Only known fields are stored.
- **Tenant isolation** is structural (one DB per council); the runtime is
  additionally council-scoped by header. Submissions record who (customer or staff).
- **Audit + versioning.** Every version is retained (draft/published/archived) with
  who/when; rollback is forward-only (clones a prior version into a new one).

## 9. Configuration versioning & publishing

One working **draft** per screen; publishing archives the current published version
and promotes the draft (version numbers monotonically increase); **rollback** clones
any prior version to a new published one. The runtime reads only `published` (or a
draft explicitly via the admin `preview` endpoint). Roadmap: **configuration
releases** to publish many screens/queries atomically, plus scheduled publishing and
config diff/compare.

## 10. Phased plan (and where we are)

- **Phase 1 – Assessment:** ✅ this document.
- **Phase 2 – Metadata foundation:** ✅ screen schema, versioning, publish lifecycle,
  metadata API, schema validation (for screens; the pattern generalises).
- **Phase 3 – Dynamic form renderer:** ✅ component registry + `DynamicForm`,
  validation, conditional visibility/required, fail-safe rendering.
- **Phase 4 – Visual form builder (web):** ✅ `apps/web/src/ScreenBuilder.tsx`
  (Administration → Form Builder) — palette + canvas tree (add/reorder/delete),
  a properties panel, a visual conditional-rule editor, a live interactive
  preview, and draft / validate / publish / rollback + version history, all
  writing to the Metadata API. No JSON editing, no code.
- **Phase 5 – Query / list designer:** ✅ (queries) — `meta.query` + `query_version`
  (draft/publish/rollback/unpublish/delete), a safe **allow-listed query engine**
  (`lowcode.query.ts`: curated sources + fixed column expressions + allow-listed
  operators → parameterised SQL; customers never write SQL), a visual
  `QueryBuilder.tsx` (source → columns → filters → sort → limit, live preview),
  and a **Reports** runtime that renders published lists as tables. Screens +
  queries both gained **unpublish** and **delete**. Navigation designer: next.
- **Phase 5 (auto-discovery + runtime search):** ✅ — the query engine now
  **auto-discovers every safe business table** (schema introspection + a
  credential/secret denylist) so sources appear automatically, and filters can be
  **user-entered at runtime** (parameterised search boxes).
- **Phase 5 (navigation designer):** ✅ — `meta.nav_item` + `NavigationDesigner.tsx`
  lets admins place published forms/lists into menu sections; they render as a
  **Custom Menu** in the staff sidebar (`CustomTarget` opens the form/list).
- **Phase 5 (remaining) – 6 – dashboards & actions**,
  **7 – workflow engine**, **8 – AI-assisted config** — as per the spec, each a
  vertical slice with migrations, API, types, renderers, tests.

## 11. Risks & assumptions

- **Scope discipline:** the platform is large; each phase ships as a tested vertical
  slice (this build is Phases 1–3). Avoid a big-bang rewrite.
- **Backward compatibility:** existing hard-coded screens keep working; screens
  migrate to metadata one at a time behind the runtime.
- **Performance at scale:** metadata must be cached with version stamps (see
  `SCALING.md`); the runtime already returns a `version` per screen for cache
  invalidation. Full incremental metadata sync is a Phase-4+ item.
- **Builder safety:** administrators configure via validated metadata only; new
  component/action types are added by developers, then exposed via metadata.

## 12. First vertical slice — shipped in this build

Demonstrates the end-to-end loop the spec asks for:

1. An admin saves a form as **draft** (`POST /api/meta/screens`, validated).
2. Previews it (`/preview?draft=1`).
3. Validation runs (`/validate`, and again on publish).
4. Publishes it (`/publish`) — version increments, prior version archived.
5. The **React Native app detects the new version** and **renders it with no app
   build** — open *Home → Report a Complaint* (`DynamicScreen` → `GET
   /api/portal/screens/resident_complaint` → `DynamicForm`).
6. Submitting re-validates the rules **on the server**.

**Verify:** `node db/lowcodetest.js` (19 checks) proves draft-hidden-from-runtime,
publish-goes-live, version increment, rollback, invalid/unsupported-metadata
rejection, and server-authoritative conditional-required. In the app, open *Report a
Complaint*, toggle *Submit anonymously*, and watch the contact fields appear/disappear
and the required-ness change — all driven by the published metadata.
