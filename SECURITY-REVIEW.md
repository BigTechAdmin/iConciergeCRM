# LGERP — Security review & hardening (this build)

A focused hardening pass covering data-leak prevention and penetration-test
readiness. Findings came from a three-angle audit (attachments/file handling,
injection & data-leak vectors, and linking/UX production-readiness). Everything
below that is marked **Fixed** ships in this build with a regression check;
**Open** items are documented honestly with a recommendation and are not yet
implemented.

## Threat model (how tenants stay isolated)

One PostgreSQL database per council. A staff session token is a random opaque
value; only its SHA-256 hash is stored, and it is stored **in that council's own
database**. So a token issued for council A cannot validate against council B —
cross-tenant token replay fails at the database boundary, not just in app code.
Passwords are bcrypt via pgcrypto and never leave the database in plaintext.
Failed-login lockout + a sliding-window throttle blunt brute force.

## Fixed in this build

1. **Broken access control on attachments (critical).** `/api/attachments`
   (list/upload/download/delete) had no authorisation, so any authenticated
   user could read or destroy another module's documents — including hardship
   financial evidence (Centrelink/bank statements). Now every call is authorised
   against the **owning entity's** permission module: `<module>.view` to
   list/download, `<module>.edit` to upload/delete. Entity codes that aren't
   explicitly mapped **fail closed** (403), so a new record type can't be wired
   up without a deliberate access decision.

2. **Stored-XSS via uploaded active content (critical).** Downloads were served
   `inline` with a client-supplied content-type, so an uploaded SVG/HTML with a
   `<script>` could execute in a viewer's authenticated session. Downloads are
   now forced to `Content-Disposition: attachment` with
   `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src
   'none'; sandbox`, and HTML/SVG/XML uploads are refused outright.

3. **Tenant council-code injection / cross-tenant fallback (high).** The
   `X-Council-Code` header was interpolated into a database connection string
   (template mode) with no validation, and an unknown code silently fell through
   to a default database. The code is now restricted to `^[A-Za-z0-9_-]{1,64}$`,
   and once a tenant registry is configured an unknown code **fails closed**
   (404) instead of reaching another database.

4. **Internal-error leakage (medium).** Added a global exception filter:
   framework HTTP errors keep their user-safe messages, but any other error
   (unhandled bug, raw Postgres driver error) is logged server-side and returned
   as a generic 500 — no SQL, table/column names, or stack traces reach clients.

5. **Unvalidated UUID params (medium).** Attachment ids / record ids are
   validated as UUIDs before hitting the database, returning a clean 4xx instead
   of a 500.

6. **Second-order SQL in the metadata grid builder (low).** The two remaining
   spots that interpolated metadata values (a jsonb field code and a lookup-set
   id) into SQL are now charset/UUID-validated, matching the rest of that file.

7. **UX / linking.** The Service Request customer picker now offers inline
   "＋ create customer" (consistent with permits/planning/hardship); removed a
   stale "coming soon" mapping for the now-live Payments/Communications tabs.

Regression coverage: the access-control suite grew from 33 → 54 checks, adding
per-module attachment authorisation (including fail-closed and cross-module
denial), council-code validation (injection rejected, unknown fails closed), and
the XSS download-header/upload-rejection checks. Full suite: **1005 checks across
19 suites, all green.**

## Fixed in a follow-up pass

- **Session token no longer travels in a URL (was medium).** The long-lived
  session token is no longer accepted from `?token=` at all. File/print/export
  links opened in a new tab now use a short-lived, HMAC-signed **download ticket**
  (`?dl=…`, ~5 min, council- and user-bound) that the guard honours **only for GET
  requests**, so a leaked link can never mutate data and expires quickly. The
  client mints and refreshes the ticket automatically. Verified: a session token
  in a URL is rejected (401), a valid ticket authenticates a GET link, a ticket
  cannot be used for a write, a tampered ticket is rejected, and a ticket carries
  the user's own permissions.

- **Certificate fees now come from the schedule and post to the GL (was high).**
  Certificate types are mapped to the adopted Fees & Charges schedule; issuing a
  certificate takes its fee + GL revenue account from the schedule (no free text),
  receipts it into the unified Payments register (Dr Cash at Bank / Cr revenue),
  and cancelling a receipted certificate posts a reversal — so certificate income
  reconciles like every other fee. A concession waiver issues at $0 with no
  posting. Verified end to end against the trial balance.

## Open items (recommended next, not yet done)

- **No global `ValidationPipe` with typed DTOs (medium, defense-in-depth).**
  Mass assignment is currently prevented by per-service column allow-lists, which
  are applied consistently today. Adding whitelisting DTOs would make that
  guarantee structural rather than by-convention, and restricting CORS to known
  origins (currently `cors: true`) is worth doing before public exposure.

- **Raw import/migration row errors returned to the user (low).** These disclose
  DB constraint text; they're also genuinely useful for fixing a bad CSV and are
  behind admin-level import permissions. Left as-is deliberately; revisit if the
  import surface is ever exposed to lower-privilege users.

- **Native mobile app — not started.** Out of scope this build; noted so the
  roadmap stays honest.

---

# Hardening pass — Customer action menu, Community Engagement & Portal

A second focused audit run against the newer surfaces (the customer action-menu
operations, the Community Engagement / Consultations module, and the resident
portal's public consultation endpoints). Two independent review angles were run
— (1) authorization / tenant & customer isolation, and (2) SQL injection, input
validation and sensitive-data handling — and every finding was confirmed against
the code before fixing. Each fix ships with a regression check.

## Confirmed solid (no change needed)

- **Authorization.** Every new customer action endpoint (`setFlags`, `sendSms`,
  `generatePortalPassword`, `addDirectDebit`, `cancelDirectDebit`) carries
  `@RequirePermission('customers.edit')`; the read (`listDirectDebits`) inherits
  `customers.view`. The Community controller is entirely `@PermModule('community')`
  with no `@Public()` route, so the only unauthenticated path to that data is the
  resident portal.
- **Tenant isolation.** Every id-only mutation runs on the council's own physical
  database pool, so an id from another council simply doesn't exist → `404`, never
  a cross-tenant edit. (Documented as a standing dependency: if the platform ever
  moves to a shared DB with a tenant column, these `WHERE id=$1` statements would
  each need an explicit tenant predicate.)
- **No participant spoofing.** On the portal, the engagement participant is always
  derived from the signed-in resident's session (`ensureParticipant`), never from
  client input. The staff endpoints that accept an explicit `participantId` are
  `@PermModule('community')`-gated and unreachable from the portal.
- **No staff-field leak.** `publicConsultation` returns an explicit field
  whitelist — it strips the preview token, project-manager email, draft/unpublished
  projects and non-approved comments.
- **No injection.** The report queries interpolate only hard-coded literals
  (`'suburb'`/`'age_band'`/`'gender'`, `'occurred_at'`, etc.); all request-derived
  values (filters, ranges, ids, segment lists) are bound as `$n` parameters. The
  one dynamic `ORDER BY` (query builder) is column-whitelisted.
- **No mass assignment.** `is_councillor`/`is_mayor` are plain columns with no
  metadata `field_definition`, so the generic `PATCH /customers/:id` writer ignores
  them; they are settable only via the gated `/flags` endpoint.
- **Sensitive data.** Bank accounts store only a masked last-3 (`••• 456`) — the
  full number never reaches the DB, audit or communication rows. Card payments
  store only `card_type` + `card_last4`. Portal & generated passwords are bcrypt
  only, and a generated password is returned exactly once (never logged).

## Fixed in this pass

- **400-not-500 on malformed input.** `sendSms` and `submitComment` now coerce the
  body with `String(...)` (a non-string body previously threw `TypeError` → 500);
  both also cap length (1600 / 5000). Regression checks assert no 500.
- **Direct-debit amount validation.** `addDirectDebit` now rejects non-finite /
  negative / absurd amounts (previously `Number("abc")` → `NaN` was stored in the
  `numeric` column). Checked by test.
- **Payment list bound.** `paymentsList` limit is now `Math.max(1, min(…, 2000))`
  so `?limit=-1` can't produce a negative `LIMIT` → 500.
- **Participant email validation.** `registerParticipant` now validates email
  format + length before insert (the portal path already did; the staff route did
  not).
- **Consistent password work factor.** Engagement-participant passwords now hash
  at bcrypt cost 10, matching staff/portal accounts (was the pgcrypto default 6).
- **Reduced secret surface.** The community contact detail no longer returns the
  `verify_token` (the UI never used it).
- **Business-rule gap closed.** A resident can no longer submit a survey response
  to a **closed/unpublished** consultation — `respondToConsultation` now asserts
  the project is open, matching the comment path. Checked by portal test.

## Regression coverage added

- Customer suite: malformed SMS/direct-debit input → 400/no-500, non-existent DD
  → 404.
- Community suite: invalid / non-string participant email → 400; non-string
  comment body → no 500.
- Portal suite: response to a closed/unpublished consultation → 400.

All 25 suites remain green after the pass.

---

# Hardening pass 2 — abuse resistance, security headers & authz sweep

## Added

- **Rate limiting (`common/rate-limit.guard.ts`).** A dependency-free, global
  `RateLimitGuard` driven by a `@RateLimit({ limit, windowMs, scope })` decorator
  — a per-instance sliding window, size-bounded so it can't leak memory. Applied
  to the abuse-prone surfaces:
  - Public resident consultation endpoints (keyed by client IP): browse 120/min,
    page-view 60/min — so the unauthenticated surface can't be flooded to inflate
    visitation numbers or as a cheap DoS.
  - Resident participation (keyed by resident): comment 20/min, response 30/min,
    subscribe 30/min — blunts comment-spam / moderation-queue flooding.
  - Sensitive staff actions (keyed by staff user): Send SMS 30/min, Generate
    Password 15/min.
  Registered as the FIRST global guard so throttling happens before auth work.
  Best-effort per-process (behind a load balancer the authoritative limit belongs
  at the gateway/WAF — see SCALING.md).

- **Baseline security headers (main.ts).** Every response now carries
  `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`, and `Strict-Transport-Security` when TLS is on.
  Chosen so they don't break the SPA's cross-origin JSON/image fetches.

- **Optional proxy trust (main.ts).** `TRUST_PROXY` env enables Express
  `trust proxy` so client IPs (for rate limiting) are accurate behind a real
  proxy — off by default so `X-Forwarded-For` can't be spoofed to evade limits
  when there is no proxy.

## Authorization completeness sweep

Reviewed every controller for write endpoints (POST/PATCH/PUT/DELETE) lacking an
authorization gate. Result: **no unprotected writes.** Every mutating endpoint is
covered by one of: a class-level `@PermModule(...)` (reads need `<mod>.view`,
writes `<mod>.edit`), an inline `@RequirePermission(...)`, or — for the low-code
runtime submit — the global `AuthGuard` (a valid staff session). The only
class-ungated GET (`/api/config`) still requires a staff session and returns only
a client-side maps key + council name/settings (no secrets).

## Regression coverage added

- Portal suite: the public consultation view endpoint returns **429** under a
  flood; baseline security headers are present on responses.

All 25 suites remain green.

---

# Hardening pass 3 — TLS front door for a single-council install

The findings above are written against a fleet deployment. This pass addresses
the shape LGERP is actually delivered in: **one Windows PC, three plain-HTTP
servers, on a council LAN.**

## The state before this pass

| | |
|---|---|
| Transport | **None.** Staff sign-in, session tokens and resident passwords crossed the LAN in clear text. |
| `CORS_ORIGINS` | Unset by default, and the API's fallback is `cors: true` — it reflects **any** origin. |
| `/metrics` | Unauthenticated unless `METRICS_TOKEN` was set by hand, which nothing prompted for. |
| Binding | All three servers on `0.0.0.0`. |
| Resident PWA | Service workers require a secure context, so on `http://<ip>:8081` there was **no offline support and no Android install prompt** at all. |

The API has supported `TLS_CERT`/`TLS_KEY` for some time, but that is the wrong
shape for a council: it secures one of the three origins, leaves the two static
servers in the clear, and needs a certificate per origin.

## What was added

A reverse proxy (`proxy/proxy.cjs`, Node standard library only), a certificate
helper, a re-runnable `Configure-Network.bat`, and `Start-Secure.bat`.

### Two hostnames, not one origin with path prefixes

The single-origin design was rejected, and the reasoning is a security argument
as much as a build one:

- **One origin is one storage jar.** `localStorage`, IndexedDB and Cache Storage
  are per-origin. The staff session token lives in `localStorage['lgerp.token']`.
  Serving the resident app from the same origin would put resident-facing code in
  the same jar as a staff bearer token — collapsing the boundary the whole
  privacy model rests on.
- **Both apps need root service-worker scope**, and only one file can be at
  `/sw.js` per origin.
- **Staff and residents are different exposure decisions.** Two hostnames make
  "publish the resident app, keep staff internal" a DNS-and-firewall decision.
  One origin makes it a path rule in somebody else's appliance.

The API is served at `/api` under both hostnames. Every request either app makes
is therefore same-origin, and CORS never engages.

### The `TRUST_PROXY` trap, closed structurally

`TRUST_PROXY` makes the API believe `X-Forwarded-For`, which is what its rate
limits key on. Set with no proxy in front, any client can forge an address and
walk through every limit including the sign-in limiter.

Two mechanisms, both structural rather than advisory:

1. **`TRUST_PROXY` is never written to a settings file.** It is set by
   `start-secure-windows.ps1`, in the API child process, in the same statement as
   `HOST=127.0.0.1`. The API that trusts the header is by construction an API
   nothing off the machine can reach. Plain `Start.bat` loads the same settings
   file and gets neither.
2. **The proxy overwrites the forwarding headers, never appends.** Inbound
   `X-Forwarded-For`, `X-Forwarded-Proto`, `X-Forwarded-Host`, `X-Forwarded-Port`,
   `X-Real-IP` and `Forwarded` are dropped and replaced from the socket. Verified:
   a request carrying `X-Forwarded-For: 198.51.100.66` and `Forwarded: for=1.2.3.4`
   reaches the API as `x-forwarded-for: 127.0.0.1`, `forwarded: (absent)`.

### HSTS, gated on the certificate rather than on configuration

HSTS removes the browser's "continue anyway" link. Combined with a self-signed
certificate that would lock every user out of a system that was working a minute
earlier.

So the proxy **reads back the certificate it is actually serving** over a
loopback TLS handshake at start-up, and switches HSTS off whenever that
certificate turns out to be self-signed — regardless of what the settings say.
The default is off until proven otherwise, which fails towards "reachable".

`includeSubDomains` is never sent (it would apply to every other service on the
council's domain) and neither is `preload` (close to irreversible). `max-age`
defaults to **one day**, not the customary year: on a LAN name with an internal
CA, a botched renewal is a real Tuesday-morning event and a one-day memory ages
the mistake out over lunch.

**Risk accepted:** on a LAN hostname, HSTS still means that if the certificate
expires or is replaced with an untrusted one, users get a hard failure for up to
`max-age` with no click-through. That is the intended behaviour of HSTS and the
mitigation is the short max-age plus the expiry warning the proxy prints at
start-up.

### Other headers

`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
`Content-Security-Policy: frame-ancestors 'none'`, `Referrer-Policy: no-referrer`,
`Cross-Origin-Opener-Policy: same-origin`,
`X-Permitted-Cross-Domain-Policies: none`, and a `Permissions-Policy` denying
microphone, payment, USB, serial, Bluetooth, MIDI and display capture.

A **full CSP is deliberately not imposed**. The staff app loads its typeface from
`fonts.googleapis.com` and carries inline `<style>`; the resident bundle is
generated by Expo. A policy written blind against two apps the proxy cannot
modify would break them in ways nobody would trace back to the proxy.
`frame-ancestors` is the one directive that cannot break rendering.

### Secrets are generated

`Configure-Network.bat` generates `METRICS_TOKEN` and `DOWNLOAD_TICKET_SECRET`
as 32 random bytes, preserves them across re-runs, and writes
`local-network.ps1` with an ACL restricted to Administrators and SYSTEM.
`CORS_ORIGINS` is set to the council's own addresses plus the two `localhost`
origins that keep plain `Start.bat` working on the machine itself.

Certificate passwords are generated too. A council exporting from their own CA
never has to invent, type or store a password.

## Finding: the staff service worker would cache the API

**Severity: high (correctness and privacy). Fix belongs in `apps/web/public/sw.js`.**

`apps/web/public/sw.js` caches every **same-origin** GET, cache-first, with no
expiry and no revalidation. It decides "same origin" by comparing origins — which
was safe only because the API genuinely was a different origin
(`http://host:3000`).

Putting the API on the staff app's own origin, which is exactly what a
single-origin front door does, brings every `/api/...` GET inside that rule:

- the staff app freezes in time — a cached list of properties is served ahead of
  the network indefinitely, so edits appear not to save; and
- resident personal information is written to a persistent Cache Storage jar on
  what may be a shared workstation, readable after sign-out.

The resident worker (`apps/mobile/pwa/sw.js`) has had the correct rule from the
start and is unaffected.

**Interim mitigation, in place now:** the proxy checks the shipped staff worker
at start-up. If it does not exclude `/api`, the proxy serves a **tombstone
worker** in its place — one that unregisters itself and deletes every cache. That
costs the staff app its offline shell (a convenience) and protects correctness
and privacy (not conveniences). It also heals a browser that already registered
the unsafe worker, which no change to the source file can do. When a fixed worker
ships, the check passes and the real file is served untouched.

**Permanent fix required**, mirroring the resident worker:

```js
// in apps/web/public/sw.js, inside the fetch handler, BEFORE the static-asset branch
const p = url.pathname;
if (p === '/api' || p.startsWith('/api/') ||
    p === '/health' || p === '/ready' ||
    p === '/metrics' || p === '/metrics.json') return;   // never cached
```

## Finding: nothing can bind to localhost yet

**Severity: medium. Fix belongs in `apps/api/src/main.ts` and both `serve.cjs`.**

`Start-Secure.bat` sets `HOST=127.0.0.1` for all three servers. **All three
ignore it** — `app.listen(port)` and `server.listen(PORT, cb)` take no host — so
the servers stay on `0.0.0.0` and remain reachable directly from the LAN,
bypassing the front door and its TLS.

Until those three one-line changes land, the boundary is Windows Firewall:
`Configure-Network.bat` installs **block** rules for inbound 3000, 5173 and 8081.
That is a real boundary but a weaker one than not listening — it depends on the
rules being applied (which needs administrator rights) and on nobody removing
them.

## Residual risk

- **Certificate trust is outside the software.** A self-signed certificate
  encrypts but does not authenticate. Residents' own phones cannot be reached by
  Group Policy, so a council exposing the resident app beyond its own network
  needs a certificate from a CA those phones already trust.
- **The front door is a single process on a single PC.** No redundancy. That is
  inherent to the delivery shape, not to this change.
- **No rate limiting at the proxy.** The API's own limiter does the work, and now
  sees accurate client addresses for the first time.
