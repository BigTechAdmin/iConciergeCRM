# Packaging the resident app as a native mobile app

**Status: the decision is made, and the engineering behind it is built.**

> ### The decision
> **One app per council. Always.** Each council gets their own app in the App Store and
> Google Play — their name, their icon, their colour, their bundle identifier, their
> developer account. Not one app with a council picker.
>
> ### What is now built
> - **The per-council build pipeline** — `apps/mobile/councils/`. One JSON manifest per
>   council drives everything the stores see; `node councils/build.cjs prepare --all`
>   validates them and generates every council's icons and splash, offline. See
>   **`NATIVE-RELEASE.md`** for the operational half.
> - **Native push** — APNs and FCM alongside the existing Web Push, hand-rolled on
>   `node:http2` and `node:crypto` with no new dependencies, per-council credentials in
>   the encrypted vault. This is the one thing native actually buys, so it is the part
>   that had to be right.
> - **A start-up bootstrap and a named failure screen**, so a baked-in address that stops
>   answering is recoverable without a store submission.
> - The iOS **Add-to-Home-Screen card** and the installed-versus-browser **counter** —
>   built earlier, and still the cheapest way to learn how much of this is needed.
>
> ### What is not, and cannot be, done here
> **No binary has ever been produced, and no notification has ever reached a real
> handset.** `eas build` needs Expo's cloud and each council's Apple and Google
> credentials; APNs and FCM were tested against local servers that speak their protocols
> and verify our signatures — which proves what we *send*, and cannot prove what Apple and
> Google *accept*. The first real device will find things, and that is expected.
>
> ### The recommendation has not changed
> The PWA is still how the product ships today, and the stores are still a trade of
> instant, reversible delivery for slow, partial, irreversible delivery — now multiplied
> by the number of councils. What has changed is that going native is a switch to throw
> rather than a project to start.

---

## Where we are now

`apps/mobile` is an **Expo / React Native** app. That is the important fact, and it was
the right call made early: React Native is the same source that produces an iOS app, an
Android app and a web app. Today we run `expo export --platform web`, which produces
`apps/mobile/dist` — the PWA a council serves on port 8081.

So the resident app is **already a native app that we have chosen not to build natively.**
Going native is not a rewrite. It is turning on a build target we already have, and then
taking on everything that comes with the app stores.

---

## What a resident gets today, without any of this

The PWA already does the things people assume need a native app:

| | PWA today |
|---|---|
| Home-screen icon | **Yes** — "Add to Home Screen", full-screen, no browser chrome |
| Works offline | **Yes** — service worker shell, cached screens, queued writes |
| Push notifications | **Yes on Android.** On iOS, **only after** the resident adds it to the home screen |
| Camera / photo upload | **Yes** |
| Location | **Yes** |
| Updates | **Instant** — the council serves a new build, everyone has it on next open |
| Cost to the council | **Nil** |

The gap is narrower than it looks, and it is narrowing every year.

---

## What going native actually buys

Only four things. It is worth being precise, because the rest of the pitch for native is
usually things the PWA already does.

1. **iOS push that works without a ritual.** This is the real one. On iOS, web push only
   works once the resident has tapped Share → Add to Home Screen. Most people never will,
   and **there is no way for the app to detect that they haven't, or to prompt them.** So on
   iPhone, push is a feature we cannot rely on. Native fixes this outright.
2. **Store presence.** A resident who searches the App Store for "Armidale Council" finds
   nothing today. For some councils that absence is the whole objection — it reads as "they
   don't have an app" regardless of what the website offers.
3. **Background location and geofencing** — "you're near the tip, it closes in 20 minutes".
   Not in the product, and I would not add it: it is a privacy conversation, not a feature.
4. **Biometric sign-in** (Face ID / fingerprint). Possible on the web with passkeys, but
   materially easier native.

Everything else — offline, camera, photos, home-screen icon, speed — the PWA already has.

---

## What it costs

### Money, per council, every year

| | |
|---|---|
| Apple Developer Program | **US$99/year**, and it must be an **Apple Developer Program for Organizations** account — which needs a **D-U-N-S number** for the council. Allow 2–4 weeks to obtain one the first time. |
| Google Play Developer | **US$25 once** |
| Apple, ongoing | Certificates and provisioning profiles expire annually and **must be renewed or the app stops being installable** |

Small money. The cost is not the money.

### The thing that actually costs: releases stop being ours

Today a fix reaches every resident the moment the council restarts the server. Natively:

- Every change goes through **App Store review** — usually 24–48 hours, occasionally a week,
  occasionally a rejection over something unrelated to the change.
- **Residents update on their own schedule.** Months after a fix, some proportion of the
  council's residents are still on the old build. The API has to keep working for all of them.
- A **bad build cannot be rolled back** the way a served file can. It has to be superseded by
  another build, which has to be reviewed.
- Google Play now requires **20 testers for 14 continuous days** before a new personal
  developer account can publish publicly. Organisation accounts are exempt, but the council
  must be set up as one.

That is the real trade: we would be exchanging *instant, total, reversible* delivery for
*slow, partial, irreversible* delivery. For a system a council is still shaking down, that
is a bad trade. For a mature system, it is an acceptable one.

### Review risk specific to this app

Apple's guideline 4.2 rejects apps that are "a repackaged website". A council app that is
mostly forms is squarely in the blast radius. The defence is native push, camera and offline
— which we have — but expect to argue it at least once. Councils are also often submitted
under Apple's rules for apps published on behalf of a client, which means the **council** must
hold the developer account, not us.

---

## The honest recommendation

**Not yet — but keep the door open, and it already is.**

Three reasons:

1. **The system is still moving.** We shipped four builds this week. Ship velocity and app
   review are opposed; going native now would slow every fix down by a day or more, at exactly
   the moment we most want them fast.
2. **Nothing in the product needs it.** Every resident feature works on the PWA. The single
   real gap is iOS push, and that gap only exists for residents who have not added the app to
   their home screen — which is a prompt-and-education problem before it is a packaging one.
3. **It is not a one-way door.** Because the app is already React Native, the day the answer
   changes we are looking at roughly **two to three weeks of work**, not a rebuild.

### What I would do first instead — both now built

- **Make "Add to Home Screen" impossible to miss on iOS.** ✅ Built.
  `apps/mobile/src/components/InstallPrompt.tsx`. A one-time, dismissible card on the resident
  Home screen, shown only to an iPhone or iPad in **Safari** that is **not already installed**
  and has **not dismissed it before**. It leads with what the resident gets — "Notifications
  only reach an iPhone once this app is on your home screen" — and then says which two taps.
  It appears on nothing else: not Android, which has a real one-tap install prompt of its own;
  not desktop, which has no home screen; not Chrome or Firefox on iOS, whose share sheets
  differ and from which a saved page does not get the standalone push behaviour the card is
  promising. iPadOS reports itself as a Mac, so the test uses `maxTouchPoints` to tell them
  apart, and `navigator.standalone` **and** `display-mode: standalone` are both checked because
  an older iOS answers only the first.

- **Measure it.** ✅ Built, and deliberately small.
  The app reports, at most once per browser per calendar day, two coarse values: the platform
  (`ios` / `android` / `other`) and whether it was launched from the home screen. The server
  adds one to an integer. That is the whole of it — `platform.resident_app_reach` is four
  columns wide (a date, a platform, installed-or-not, a count) and contains **no customer, no
  account, no session, no device or installation identifier, no IP address, no user-agent
  string and no time of day**. See `db/migrations/0210_resident_app_reach.sql`.

  **Why a counter and not a log.** This is a council's resident app: whatever is recorded is
  recorded about members of the public who had no say in it. The only question worth asking
  here — "what share of opens are installed?" — is answerable by a count, so a count is all
  that exists. The protection is the *shape of the data*, not a policy written next to it:
  there is nothing in the table to disclose under a GIPA application, nothing to erase under an
  erasure request, and nothing to re-identify, because there is nothing in it about a person.
  `db/residentmoduletest.js` fails the build if a column is added to it.

  **What it deliberately cannot tell you.** Nothing about an individual, ever. Nothing about
  residents who never sign in — the report is made by the signed-in app, because that is the
  population push is for. And nothing exact: the once-a-day de-duplication lives in the
  browser's own storage and never leaves the device, so a resident using two browsers counts
  twice. It is a proportion, not a headcount, and it is presented as one.

  **Administration → Resident App** shows installed versus in-browser per platform over 90
  days, with the iOS row the one that decides this page.

### When to revisit

Revisit when **any one** of these is true:

- A council asks for it in a tender, in writing — then it is a sales requirement, not an
  engineering judgement.
- Installed-PWA adoption on iOS proves to be low after the prompt above — **now shipped** —
  has been in front of residents for a quarter. That number exists as of build
  `hardened-2026-09-05a`; before it, this bullet was unanswerable and the whole page was
  argument rather than evidence.
- The product has been stable for a quarter, with no urgent fixes.

---

## If the answer becomes yes — what the work is

Roughly two to three weeks, and this is the whole list.

1. **Build service** — `eas build` produces the `.ipa` and `.aab` in Expo's cloud.
   **This conflicts with our offline constraint** for the *build*, not the product: the
   council still installs the server from the zip, but *we* would need network to produce the
   binaries. That is a change to how we work and should be a conscious decision.
2. **Native push** — replace the Web Push path (RFC 8291, which we hand-rolled) with APNs and
   FCM. The server side of this is real work: a second delivery channel alongside the existing
   one, because the PWA does not go away.
3. **Store assets** — icons at every size, splash screens, 6.7"/6.5"/5.5" screenshots for iOS
   and Android, a privacy nutrition label, and a **published privacy policy at a public URL**
   (note: this is a genuine tension with "nothing public" — the *policy* must be public even
   though the system is not).
4. **Per-council configuration. ✅ SETTLED — and built.**

   > **It is ONE APP PER COUNCIL.** Every council gets their own app in the App Store and
   > Google Play, under their own name, their own icon and their own colour — "Armidale
   > Regional Council", not "LGERP". Not one app with a council picker on first run: that
   > is simpler for us and worse for the council, who wanted their own app in the store.

   This page said this should be settled before any code was written. It was, and then the
   code was written against it. Everything that differs between councils now lives in **one
   JSON file per council** in `apps/mobile/councils/`; `app.config.ts` holds no council at
   all; the icons, adaptive icons and splash screens are generated per council from the
   brand colour or the council's own logo, dependency-free; and one command validates every
   manifest, cuts every asset and prepares every build.

   - **`apps/mobile/councils/README.md`** — the manifest, field by field.
   - **`NATIVE-RELEASE.md`** — the operational half: what BTC does per council, what the
     **council** must do (an Apple Developer Program for Organizations account and a D-U-N-S
     number, 2–4 weeks the first time), the annual certificate renewal that breaks
     installability if it is missed, and what one fix reaching N councils actually costs.

   What the decision buys is the thing to keep in view: **one bug fix becomes N store
   submissions and N reviews.** The tooling makes cutting N builds free. Nothing makes
   reviewing them free.

   The hard consequence, and what was done about it: a native app has no page host to
   resolve its API address from, so the address becomes a build constant — and a council
   changing their domain would otherwise break every resident's app until a new binary
   cleared review. The answer is that **what is baked is a NAME, not an address**: a store
   build must point at `https://` plus a hostname the council controls, no IP and no port,
   which makes DNS the indirection and turns the common case into a CNAME. A bootstrap
   document on the council's most durable name, and a baked-in support contact so a failure
   names the council, the address and who to ring rather than spinning, cover the rest.
   `NATIVE-RELEASE.md` says which part of that is still to be wired into the app's start-up.
5. **Two release channels forever.** The PWA cannot be retired — it is how a resident on a
   desktop, or on a device that cannot install, reaches the council. So every future change
   ships twice and must work on both.

Point 4 is the one to think about now, because it changes the answer to "what does a council
buy". Everything else is mechanical.
