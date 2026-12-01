# Resident app — Progressive Web App assets

Everything in this folder makes the exported resident app **installable** and
able to **open without a network**. None of it is produced by `expo export`.

## Why these files live here and not in `dist/`

```
cd apps/mobile && LGERP_API_URL=... npx expo export --platform web --output-dir dist
```

deletes and rewrites `dist` on every run, and names the JS bundle with a content
hash that changes each time. Anything the PWA needs that lived in `dist` would be
one export away from vanishing, and nothing would notice until a resident opened
the app with no signal. So the PWA assets sit **outside** `dist` and `serve.cjs`
serves them from here, alongside the exported app. A re-export cannot touch them.

`serve.cjs` also injects the `<link>`/`<meta>`/`<script>` tags into `index.html`
**at serve time**, for the same reason it already injects `/lgerp-config.js`:
editing the exported `index.html` would be undone by the next export.

## Contents

| File | Served at | Notes |
|---|---|---|
| `manifest.webmanifest` | `/manifest.webmanifest` | The default manifest. `serve.cjs` overlays the council's own name from `LGERP_COUNCIL_NAME` before serving it — the council's name is per-tenant configuration, not a build constant. |
| `sw.js` | `/sw.js` | The service worker. **Must** be served from the root path or it cannot control the whole app. Sent `no-store` so updates are picked up. |
| `register.js` | `/lgerp-pwa.js` | Registers the worker, defensively. Silent and harmless when there is no secure context. |
| `icons/` | `/pwa/*` | App icons, `any` and `maskable`. |
| `favicon.ico` | `/favicon.ico` | Multi-size (16/32/48). |
| `icon.svg` | `/pwa/icon.svg` | Scalable icon, generated from the same geometry as the PNGs. |
| `make-icons.py` | — | The generator. The icons are checked in; this is how to make them again. |

## Regenerating the icons

```
python3 apps/mobile/pwa/make-icons.py
```

Needs Pillow only. Read the comments at the top of that file before changing the
mark — in particular, the `maskable` variants carry deliberate padding because
Android crops a maskable icon to the launcher's own shape and only guarantees
the centre 80%.

## What does not work without HTTPS

A browser will only run a service worker in a **secure context**: `https://`, or
a host that is literally `localhost`. Opened at `http://192.168.1.5:8081` — the
default address on a council LAN — a resident gets:

* **no offline support** (the app needs a connection to start), and
* **no Android install prompt** (Chrome requires a service worker before it will
  offer "Install app").

The app itself works completely normally. iOS "Add to Home Screen" still works
and still picks up the name and icon, because Safari reads the manifest and the
`apple-touch-icon` without needing a service worker.

The fix is a TLS front end, not a change here. `serve.cjs` says which of the two
situations it is in every time it starts, and `register.js` says so again in the
browser console. Neither pretends.
