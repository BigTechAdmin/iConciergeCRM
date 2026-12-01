# Building for the native mobile app

We want a native mobile app (staff and, later, residents) as a first-class client
— not an afterthought. This note captures the principles we build to **now**, so
nothing we add has to be re-worked to support mobile later.

## The one rule: logic lives in the API, never in a screen

Every business rule — validation, number generation, lookup resolution, duplicate
detection, merge, ownership transfer, residential status — lives **server-side**
(NestJS + the metadata engine), reached over plain REST/JSON. The web screens are
a *thin* client over those endpoints. A native app (React Native, Swift, Kotlin)
calls the exact same endpoints and gets the exact same behaviour, for free.

Concretely, that means when we build a feature we add:

1. A DB migration/seed (schema + metadata).
2. An API endpoint that does the real work (via `EntityWriter` where possible, so
   custom fields + validation are automatic).
3. A thin web screen that just calls it.

Steps 1–2 are the product; step 3 is one of several possible faces. The native
app is another face over 1–2.

## What that gives the native app today

- **Everything is an endpoint.** Customers, properties, links, merge, dedup,
  settings, search, grids — all JSON. No logic is trapped in the browser.
- **Metadata-driven forms.** `GET /api/metadata/entities/:entity/fields` returns
  the fields (type, label, required, lookup set, custom-or-not). A native form can
  render itself from that same metadata the web form uses — so a council's custom
  fields appear on mobile automatically, with no app release.
- **Metadata-driven lists.** `GET /api/grid/:view` returns columns + rows +
  row-actions. A native list screen renders from the same view definition.
- **Council-controlled config travels.** Number formats, dropdown options,
  duplicate policy, GIS provider — all read from the API, so mobile honours each
  council's settings without hardcoding.

## UI patterns we standardise on (mobile-friendly by construction)

- **One Drawer component, full-screen capable.** Every screen opened from a cog /
  action menu uses `Drawer` (`apps/web/src/Drawer.tsx`), which has a built-in
  **pop-out-to-full-screen** toggle. On a phone a drawer is already ~full width;
  full-screen makes it edge-to-edge — the same layout the native app will present
  as a full page. Because there is one wrapper, "screen opened from an action" is a
  single, consistent, mobile-shaped concept.
- **Avoid deep modal stacks.** We prefer embedding related editing in one screen
  (e.g. linked properties now live *inside* Edit Customer) over stacking modals,
  because stacked overlays are awkward on a small screen. When a sub-task is big
  enough to be its own screen, it's a full-screen-capable Drawer, i.e. a page.
- **Responsive widths.** Drawers cap at `96vw`, so they already fit a phone; the
  full-screen toggle gives a true page view.
- **Touch-sized controls, single-column friendly.** Two-column rows collapse
  sensibly; primary actions sit in a footer bar (thumb-reachable).

## When we build the actual native app

- Reuse the **same REST endpoints** and the **same metadata** — no parallel API.
- Generate forms/lists from metadata (as the web does) so custom fields and
  per-council config work without app updates.
- Add only mobile-specific concerns there: offline cache/sync, device camera for
  attachments, push notifications, biometric login, GPS for "property near me".
- Auth will be token-based (the API is already stateless per request); the acting
  user flows through the same `X-User-Id` / council headers the web uses.

## Checklist for every new feature (so it stays mobile-ready)

- [ ] Business logic is in the API, not the screen.
- [ ] There's an endpoint that returns/accepts JSON for the whole operation.
- [ ] Forms/lists read from metadata where practical (custom fields survive).
- [ ] Any new "screen from an action" uses the `Drawer` (full-screen capable).
- [ ] No logic depends on browser-only APIs; nothing blocks a native client.
