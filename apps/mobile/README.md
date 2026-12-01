# LGERP Resident — native mobile app (Expo / React Native)

The customer-facing app for residents. It sits entirely on the LGERP **resident
self-service portal API** (`apps/api/src/portal`, routes under `/api/portal`) and
ships the first three journeys from the design: **sign in / register**, the
**Digital City Council** home, **My Account**, **My Properties**, and **My
Service Requests** (list, detail, lodge, draft, rate).

One TypeScript codebase builds a real native **iOS** and **Android** app.

## Running it — the easy way (one step, no IP to look up)

**First start the main system** so the API is running (double-click `Start.bat`, or run
the API from `apps/api`). Then:

- **Windows:** double-click **`Start-Mobile.bat`** (in the project root).
- **macOS / Linux:** run **`./start-mobile.sh`** (in the project root).
- **Or from anywhere:** `cd apps/mobile && npm run dev`

That's it. The launcher **auto-detects your computer's IP** (so a phone on the same Wi-Fi
can reach the API), installs the app's dependencies the first time, and starts Expo. When it
opens, press **`i`** (iOS simulator), **`a`** (Android emulator), or **scan the QR code with
the Expo Go app** on your phone. The first run takes a few minutes to install; after that
it's instant.

> On a phone or simulator, "localhost" means the *device*, not your computer — that's why
> the launcher uses your machine's LAN IP automatically. Your phone must be on the **same
> Wi-Fi** as your computer. (On a locked-down network, add `--tunnel`, e.g.
> `npm run dev -- --tunnel`.)

### Overriding anything (optional)

Nothing is hard-coded. Point it somewhere specific without editing code:

```bash
# a specific API + council
npm run dev -- --api http://10.0.0.5:3000 --council DEMO
# or via environment variables
LGERP_API_URL=http://10.0.0.5:3000 LGERP_COUNCIL=DEMO npm run dev
# just change the API port used for auto-detect
LGERP_API_PORT=3001 npm run dev
```

(See `app.config.ts` → `extra`, read in `src/config.ts`.)

### Manual way (if you prefer)

```bash
cd apps/mobile
npm install
LGERP_API_URL=http://<your-machine-ip>:3000 LGERP_COUNCIL=DEMO npx expo start
```

## Type-check

```bash
npm run typecheck   # tsc --noEmit — the whole app is strict-typed
```

## The installable web app (what residents actually get today)

The shipped resident app is the **web export**, served by `serve.cjs` — no Expo,
no Metro, no npm install on the council's PC:

```bash
LGERP_API_URL=http://localhost:3000 LGERP_COUNCIL=DEMO npx expo export --platform web --output-dir dist
node serve.cjs        # http://localhost:8081
```

It is a real, installable **Progressive Web App**: a manifest, a full icon set
(including Android `maskable` variants), and a hand-written service worker that
caches the app shell so it opens with no network — and that **never** caches
anything under `/api`, because a cached resident record would outlive the
session. All of that lives in **`pwa/`** and is served and injected at run time
by `serve.cjs`, deliberately *not* written into `dist`, which the next export
deletes. See **[`pwa/README.md`](pwa/README.md)** for the whole design, including
the one thing that does not work without HTTPS.

Optional, and the only new setting:

```bash
LGERP_COUNCIL_NAME="Blacktown City Council"   # the name in the install prompt
                                              # and under the home-screen icon
```

## Building the store binaries — one app per council

The decision has been made and it is **one app per council**: every council gets
their own app in the App Store and Google Play, under their own name, their own
icon and their own colour. Nothing council-specific lives in `app.config.ts` any
more — it all comes from one JSON file per council in **`councils/`**.

```bash
node councils/build.cjs validate                  # every manifest, every rule
node councils/build.cjs prepare --all             # icons, splashes, build profiles
node councils/build.cjs release --council BALLINA # prints the eas commands
```

`prepare` runs entirely offline and is everything up to the point where bytes
leave this machine. `release` is the step that needs the network and each
council's Apple and Google credentials.

* **`councils/README.md`** — the manifest, field by field, and how to add a council.
* **`../../NATIVE-RELEASE.md`** — what BTC does, what the *council* must do, the
  annual certificate renewal, and what a fix reaching N councils actually costs.

## Structure

```
App.tsx                     providers (SafeArea, Auth) + navigation + offline strip
scripts/start.js            one-command launcher (auto-detects your IP, starts Expo)
serve.cjs                   serves the web export; injects runtime config + PWA tags
pwa/                        manifest, service worker, icons (outside dist on purpose)
app.config.ts               Expo config — holds NO council; resolves councils/
councils/                   one JSON manifest per council + the build tooling
councils/resolve.cjs        the manifest shape, the validator, the resolver
councils/make-assets.cjs    per-council icons / adaptive icon / splash, no deps
councils/build.cjs          validate → assets → eas.json → eas build/submit
native-build/               generated per-council assets (gitignored, not packaged)
src/config.ts               resolves those into API_URL / COUNCIL_CODE
src/theme.ts                design tokens (council-brand purple, matches the web app)
src/api/client.ts           fetch wrapper (council header + bearer token + errors)
src/api/portal.ts           typed calls to every /api/portal endpoint
src/api/types.ts            response types
src/auth/AuthContext.tsx    secure-store session, sign in / register / out, restore
src/components/             Screen, AppHeader (+ slide-out drawer), OfflineBar, ui (…)
src/util/connectivity.ts    tells "you're offline" apart from "the server isn't answering"
src/navigation/             RootNavigator (auth vs app), param-list types
src/screens/                SignIn, Register, Home, Account, ChangePassword,
                            Properties (+ detail), ServiceRequests (+ detail + new)
```

## Security

Every screen calls only the resident portal, which scopes all data to the
signed-in resident's own customer record server-side. The app stores just the
opaque session token (in `expo-secure-store`); it never holds a password, and it
never sees another resident's data.

## Not built here (next rounds)

The **My Bookings** and **Pay my rates** tiles on the home screen are present but
marked *Coming soon* — they light up once the matching portal endpoints (venue/
waste bookings for residents, a hosted card-payment gateway) are added.
