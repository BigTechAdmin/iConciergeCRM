# One app per council — the manifests

Every council gets **their own app** in the App Store and Google Play: their name,
their icon, their colour, their developer account. Not "LGERP", and not one app
with a council picker on first run.

Everything that differs between councils lives in **one JSON file per council in
this folder**. Nothing council-specific lives in `app.config.ts`, and nothing
should ever be added to it — `db/nativeapptest.js` fails the build if it is.

The operational side — what BTC does, what the **council** must do, what it costs
them every year, and what happens when one fix has to reach ten councils — is in
[`../../../NATIVE-RELEASE.md`](../../../NATIVE-RELEASE.md).

---

## Adding a council

```bash
cp TEMPLATE.json ARMIDALE.json          # file name = council code, in CAPITALS
$EDITOR ARMIDALE.json                   # fill it in — every field is below
node councils/build.cjs prepare --council ARMIDALE
```

`prepare` validates the manifest, cuts the icons and the splash, and regenerates
the build profiles. It runs offline. Nothing leaves the machine until `release`.

---

## The fields

Run `node councils/build.cjs validate` after any change. Every rule below is
enforced, and every failure says what to do about it.

### `code` · `distribution` · `notes`

| | |
|---|---|
| `code` | The council code, in CAPITALS. Must match the file name. |
| `distribution` | `"store"` for a real council app. `"internal"` for the product's own default build and anything that never leaves a test device. **Every rule marked (store) below applies only to `"store"`.** |
| `notes` | Free text. Who holds the Apple account, when the certificates were last renewed, who signs off a release. `null` if you have nothing to say yet. |

### `council` — who they are

| | |
|---|---|
| `name` | "Armidale Regional Council". Appears on the sign-in screen, the Home screen and About. **(store)** required. |
| `shortName` | "Armidale". Used where the long name will not fit. |
| `state` | "NSW". |

### `app` — what the stores and the phone see

| | |
|---|---|
| `displayName` | The name under the icon on the home screen. **iOS truncates at about 12 characters**, so this is the short form — "Armidale", not "Armidale Regional Council". Over 15 is refused. |
| `storeName` | The App Store / Google Play listing title. **Both stores cap it at 30 characters and reject the submission over it** — a rejection you would otherwise discover two days after upload. |
| `slug` | Expo project slug, lowercase and hyphenated. Unique across councils. |
| `scheme` | The URL scheme that opens this app from a link. At least four characters, unique — a short generic one is a scheme another app can claim. |
| `version` | `1.0.0`. Both stores order releases by it. |
| `iosBundleIdentifier`<br>`androidPackage` | Reverse-DNS, at least three segments — `au.gov.nsw.armidale.resident`. **These cannot be changed after the first submission.** A different one is a different app that no existing resident is upgraded to. Both must be unique across councils: Apple treats a duplicate as an *update* to the other council's app, and Google Play refuses it outright. |

### `api` — where the app talks to, and how to change it later

This is the part that matters most, because **a native app has no page host to
work its API address out from.** The PWA resolves the address when it runs; a
store binary cannot, so the address is baked in — and a baked address that goes
stale is normally a store submission and a two-day review away from being fixed.

Three things push back on that:

| | |
|---|---|
| `url` | **(store)** must be `https://` plus a **name the council controls** — no IP address, no port, no `localhost`. This is the important one: **DNS is the indirection.** Moving hosts, providers or data centres then becomes a CNAME and a certificate, and the app never notices. Baking `https://203.0.113.9:3000` into a store binary means a review every time anything moves, and it is refused. |
| `configUrl` | **(store)** required. A small JSON document the app can re-read its **current** API address out of — the escape hatch for the day the API host itself changes. Put it on the council's **most durable** name, normally their main website, *not* the ERP host: a bootstrap living on the host it exists to survive the loss of cannot do its job, and you get a warning if you try. Its shape is the same object the static server already injects into the PWA:<br>`{ "apiUrl": "https://resident.armidale.nsw.gov.au", "councilCode": "ARMIDALE" }` |
| `councilCode` | The `X-Council-Code` header sent on every request. Unique across councils. |

What is left after all three is the case where a council loses the domain
altogether with no notice. That one genuinely needs a new build, and
`NATIVE-RELEASE.md` says so rather than pretending otherwise.

### `brand` — the colour, and the artwork if they have any

| | |
|---|---|
| `colour` | One hex colour. It becomes the splash background, the Android adaptive-icon background and the generated mark's tile. It is written **straight into a platform manifest uncorrected**, so it is checked against the same luminance gate `src/brand.ts` enforces: white text has to be readable on it. A colour that fails is refused, and the message gives you the corrected value. |
| `logo` | A path inside this folder — `"logos/armidale.png"` — or `null`. |

**A council who supplies only a colour** gets the product's own mark — the ring,
the building and the wifi arc — drawn in *their* colour, at all four native
shapes. That is a finished icon set, not a placeholder.

**A council who supplies a logo** gets their logo. It is trimmed to its ink (so
the crest is centred, not the canvas it was exported on), scaled by its longer
side, never stretched, and composited at each shape. It is refused if it is
smaller than 256px, more than three times wider than it is tall, entirely
transparent, or averages less than **3:1 contrast against the brand colour** it
will sit on — most councils have a reversed (white) version, and that is the one
to ask for. Interlaced PNGs are refused rather than mis-decoded.

### `support` — what the app says when it cannot reach the API

**(store)** at least one of `phone`, `url`, `email` is required. This is what an
app that cannot reach its API puts on the screen **instead of a spinner**: which
council it is, which address it tried, and who to ring. A resident can read that
to a help desk and a help desk can act on it. A stale address with no contact is
an app that silently does nothing.

### `store` — the accounts and credentials

| | |
|---|---|
| `expoOwner` | The Expo account or organisation that owns the project. |
| `easProjectId` | Filled in after `eas init` for that council. |
| `appleTeamId` · `appStoreConnectAppId` | From the **council's** Apple Developer account. |
| `googlePlayServiceAccountKeyPath` | A **path** to the key file, never the key. Manifests are checked in and packaged; a manifest containing something that looks like a private key is refused. |
| `privacyPolicyUrl` | **(store)** required. Both stores demand a privacy policy at a publicly reachable URL before they will accept a submission. |

---

## The commands

```
node councils/build.cjs validate                   every manifest, every rule
node councils/build.cjs config  --council BALLINA  what this build would be
node councils/build.cjs assets  --all              cut icons / adaptive / splash
node councils/build.cjs eas                        regenerate eas.json
node councils/build.cjs prepare --all              validate + assets + profiles
node councils/build.cjs release --all              print the eas commands
node councils/build.cjs release --all --run        …and actually run them
```

`prepare` is everything that runs **offline**. `release` is the only step that
needs the network, an Expo login, and each council's Apple and Google
credentials — and without `--run` it prints the commands rather than executing
them, so the step that leaves the machine is one a person reads first.

`prepare` and `release` **refuse to run** while `LGERP_API_URL`, `LGERP_COUNCIL`,
`LGERP_BRAND_COLOUR` or `LGERP_COUNCIL_NAME` is set in the shell. Those override
the manifest, and a binary in the App Store pointing somewhere the manifest does
not say is the class of mistake nobody catches until residents cannot sign in.

---

## What is generated, and where

`apps/mobile/native-build/<CODE>/assets/` — gitignored, excluded from
`package.sh`, rewritten on every run.

| file | | |
|---|---|---|
| `icon.png` | 1024², **opaque**, square | Apple rejects an icon with an alpha channel and rounds the corners itself. |
| `adaptive-icon.png` | 1024², **transparent**, mark only | Android composites it over `backgroundColor`; a tile of its own shows as a square inside the launcher's circle. Drawn inside the centre-66% safe zone. |
| `splash.png` | 1024², **transparent**, mark only | Composited over a full-screen field of the brand colour. |
| `notification-icon.png` | 96², transparent, white | Android draws a notification's small icon as a **silhouette**. Ready for whoever lands native push. |
| `assets.json` | | Which council, which colour, which source, when — so a folder of PNGs can still answer "why does this look wrong". |

No dependencies are used to produce any of it: `pwa/icon-render.cjs` writes PNGs
over `zlib`, and `png.cjs` reads them the same way.

---

## Proving the PWA has not moved

Every council still runs the PWA, and `apps/mobile/dist` is a shipped artefact.
Nothing in this folder is allowed to change it. `db/nativeapptest.js` pins the
cause — the default build's `name` and the exact contents of `extra`, which are
the only parts of the Expo config that reach the web bundle — and you can prove
the effect directly:

```bash
cd apps/mobile
npx expo export --platform web --output-dir /tmp/dist-check
( cd /tmp/dist-check && find . -type f -print0 | sort -z | xargs -0 sha256sum ) > /tmp/after
( cd dist          && find . -type f -print0 | sort -z | xargs -0 sha256sum ) > /tmp/before
diff /tmp/before /tmp/after && echo "identical"
```

That is 33 files, and it is identical: selecting a council is opt-in, so an
export with no `LGERP_COUNCIL_APP` set resolves `DEMO` and produces exactly what
it produced before any of this existed. The native `icon`, `splash.image` and
`adaptiveIcon.foregroundImage` fields are ignored by the web exporter — verified,
not assumed — and are omitted anyway on a build whose assets are not generated.

## The example councils

`ARMIDALE`, `TAMWORTH` and `BALLINA` are **worked examples, not customers**, and
`logos/armidale.png` is stand-in artwork drawn for this repository — not the
council's crest. They exist so that both paths through the generator (supplied
logo, colour only) are always exercised, and they are the fixtures
`db/nativeapptest.js` runs against. `DEMO` is not an example: it is the product's
own default build, and it is what `expo export --platform web` resolves against.
