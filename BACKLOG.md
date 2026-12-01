# LGERP — Backlog / future improvements

Ideas and deferred work noted during development. Nothing here is a bug — the
system is fully working and all suites are green. These are optimisations to pick
up when they matter.

## Resident app — service-request photo thumbnails (performance)

**Status:** deferred (works today; this is a leaner-data optimisation).

Today the "My Service Requests" list inlines each request's reported photo as a
base64 data URL (`thumb`) in the list response. This was done so the thumbnail
renders everywhere — including the web preview, where a React Native `<Image>`
can't send an auth header to a protected endpoint. It's simple and correct.

The trade-off: for a resident with a long list of photo-heavy requests, the list
payload is larger than it needs to be (each card carries a full image, not a
small thumbnail).

**Proper fix when it matters:** generate a small server-side thumbnail (e.g.
~160px JPEG, a few KB each) rather than inlining the full image. That needs an
image library added to the API deploy (e.g. `sharp`), which introduces the first
native binary dependency — hence deferred, since it adds a moving part to the
Windows install for a benefit only visible on large, photo-heavy lists.

- Inlining lives in `apps/api/src/portal/portal.service.ts` → `attachHasPhoto`
  (returns `hasPhoto` + `thumb` per row).
- Card render: `apps/mobile/src/screens/ServiceRequestsScreen.tsx` (`r.thumb`).
- An authenticated stream endpoint already exists and could serve resized
  thumbnails once a resizer is available: `GET /api/portal/service-requests/:id/photo`.
