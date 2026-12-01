# Releasing a council's app — the operational half

`NATIVE-APP.md` asked whether to go native and left one question open: **one app
per council, or one app with a council picker.** That question has been answered.

> **It is one app per council.** Every council gets their own app in the App Store
> and Google Play, under their own name, their own icon and their own colour —
> "Armidale Regional Council", not "LGERP".

This page is what that decision costs to operate, said plainly, because the cost
is recurring and most of it lands on the **council**, not on us.

The engineering half — the manifests, the validator, the asset generator and the
build tooling — is in [`apps/mobile/councils/README.md`](apps/mobile/councils/README.md).

---

## The shape of it in one paragraph

A council's app is one JSON file in `apps/mobile/councils/`. One command
validates every manifest, cuts every icon and splash, and regenerates the build
profiles. A second command builds and submits. What that second command cannot
do is skip **Apple's and Google's own processes**, and those are people, accounts,
documents and waiting — per council, and again every year.

---

## What BTC does to onboard a council's app

Roughly a day of work, spread across three or four weeks of waiting on Apple.

1. **Fill in the manifest.** `cp TEMPLATE.json ARMIDALE.json`, then the council's
   name, colour, logo, API hostname, support number and privacy-policy URL. Every
   field is documented in `councils/README.md`, and `build.cjs validate` refuses
   anything the stores would refuse later and more expensively.
2. **Agree the API hostname with the council's IT before it is baked.** This is
   the one decision that is expensive to change: see *The address in the binary*
   below. It must be a name the council controls, on 443, with a certificate.
3. **Stand up the bootstrap document.** A four-line JSON file on the council's
   main website at the `configUrl` in the manifest. It is what lets them move the
   API later without a store submission, and it takes their web team ten minutes.
4. **Cut the assets and the build profile.** `node councils/build.cjs prepare
   --council ARMIDALE`. Look at the icons. They are generated, not guessed, but
   look at them.
5. **Get access to the council's developer accounts** (below) and run
   `eas init` for the council, then paste the resulting project id, Apple team id
   and App Store Connect app id back into the manifest.
6. **Build and submit.** `node councils/build.cjs release --council ARMIDALE --run`.
7. **The store listing itself** — description, screenshots at the sizes Apple
   requires, the privacy nutrition label, the data-collection declaration on
   Google Play, the age rating, the category. This is a form, it takes an hour,
   and it is per council.
8. **Argue guideline 4.2 if it comes up.** Apple rejects apps that are "a
   repackaged website". A council app that is mostly forms is squarely in the
   blast radius. The defence is native push, camera and offline — which the app
   has — but expect to make it at least once.

---

## What the COUNCIL has to do — and this is the part to say out loud in the sale

Apple's rules for apps published on behalf of a client mean the **council must
hold the developer account**, not us. That is not a preference; it is how the
app is allowed to exist.

| | |
|---|---|
| **Apple Developer Program for Organizations** | **US$99/year.** Not the individual membership — the organisation one. |
| **A D-U-N-S number** | Required to open that account. The council may already have one; if not, obtaining it takes **2–4 weeks** the first time, and it is a form the council's finance or governance team has to complete, not us. |
| **A legal entity name that matches** | Apple checks the account name against the D-U-N-S record. A mismatch stalls the account, not the app. |
| **Google Play Developer account** | **US$25, once.** It must be an **organisation** account: Google now requires a personal account to run **20 testers for 14 continuous days** before it can publish publicly, and organisation accounts are exempt. |
| **A published privacy policy at a public URL** | Both stores require it before they will accept a submission. **This is a genuine tension with this product's "nothing public" premise** — the *policy* must be public even though the system is not. It is the council's policy at the council's address, which is the right answer anyway. |
| **Someone with authority to accept agreements** | Apple's and Google's terms change, and an unaccepted agreement silently blocks releases. This needs a named person at the council, not a shared mailbox. |
| **Access for us** | An App Store Connect role and a Play Console role for whoever builds. Not the account owner's password. |

**Budget 2–4 weeks for the first council before a single line of this can be
submitted**, almost all of it the D-U-N-S number.

---

## Every year, per council, forever

This is the part that is easy to agree to and easy to forget.

| | |
|---|---|
| **Apple Developer Program renewal** | US$99. **If it lapses, the council's app is removed from the App Store.** |
| **Certificate and provisioning-profile renewal** | Apple's distribution certificates and profiles expire annually. **If they are not renewed the app stops being installable** — existing installs keep working, new residents cannot get it, and nothing announces this. Put it in a calendar with the council, not in somebody's head. Record the date in the manifest's `notes`. |
| **Apple/Google policy changes** | Every year brings a new required declaration, a new target SDK level, or a new privacy disclosure. Google enforces a minimum `targetSdkVersion` on a rolling schedule and **removes apps that fall behind**. This is an unavoidable release per year even when nothing in the product changed. |
| **Agreement acceptances** | See above. |

Multiply every row by the number of councils.

---

## When one fix has to reach N councils

This is what the decision actually bought, and it is worth being blunt.

**Today (PWA):** the council restarts the server and every resident has the fix on
the next open. Instant, total, reversible.

**Native, per council:**

```bash
node councils/build.cjs prepare --all          # offline: validate, assets, profiles
node councils/build.cjs release --all --run    # N builds, N submissions
```

Two commands, and then:

- **N store reviews.** Usually 24–48 hours each, occasionally a week, occasionally
  a rejection over something unrelated to the change.
- **N sets of release notes**, because each listing is a different council's.
- **Residents update on their own schedule.** Months after a fix, some proportion
  of each council's residents are still on the old build. **The API has to keep
  working for all of them**, indefinitely.
- **A bad build cannot be rolled back.** It has to be superseded by another build,
  which has to be reviewed. Plan for a staged rollout on Google Play, which can be
  halted; iOS phased release can be paused but not reversed.
- **Two release channels, forever.** The PWA does not go away — it is how a
  desktop resident, or one who cannot install, reaches the council. Every change
  ships twice and must work on both.

The tooling makes the *cutting* of N builds free. It does not make the *reviewing*
of them free, and nothing can.

### What no longer needs a build at all

That list shrank when the resident menu stopped being compiled in. A council's
**menus, the wording on them, the home-screen arrangement, which modules are on
and where each one shows, and every form they publish** are read from their own
API at run time and re-read whenever a resident brings the app back to the
foreground. None of it needs a build, a review or a reinstall, on native or on
the PWA. See `docs/lgerp-a-menu-the-council-can-change.md`.

So the N-reviews problem is now only about changes to the app's **own code**: a
new screen, a fixed bug, a new field type in the renderer.

### And the one thing that would shrink it further, which is a decision

**EAS Update** delivers a new JavaScript bundle to an already-installed binary.
Apple permits it explicitly, and it is how a one-line fix reaches every resident
in minutes rather than in N reviews. It is deliberately **not configured**, and
the reason is not laziness:

- **It needs a dependency.** `expo-updates`, which is native code in the binary.
- **Its default delivery is Expo's hosted CDN.** This product's first constraint
  is that nothing is published, hosted or exposed online. Pushing the app's own
  JavaScript to somebody else's CDN is exactly that, and it is not a call to make
  quietly inside a build script.
- **There is an alternative that fits this product unusually well.**
  `expo-updates` takes a custom `updates.url`, and every council already runs an
  API the app already talks to. A council serving their own updates from their
  own server keeps the constraint intact and removes a dependency on anybody
  else's uptime. It is more work than pointing at the CDN, and it is the version
  worth building.
- **It improves the rollback story**, which is the one thing a store release can
  never do: an update can be withdrawn in seconds.
- **It does not cover everything.** Anything that changes native configuration —
  a permission, an icon, the app's name, a new native module — still needs a
  build and a review, because none of that lives in the JavaScript bundle.

Until that is settled, `eas.json` **does not name an update channel**. A channel
with no `expo-updates` behind it builds and submits perfectly happily and
delivers nothing, which reads to anybody looking at the file as though a fix
could already reach an installed app. `councils/build.cjs` emits the channel only
when the package is installed, and `db/nativeapptest.js` fails the build if the
file and the installed dependencies ever disagree, in either direction.

---

## What the phone asks the resident, and what the stores ask us

These are worth nothing to the PWA and each one of them stops a store build, so
they are generated from the manifest rather than remembered.

| | what it is | what happens without it |
|---|---|---|
| `NSCameraUsageDescription` | why the app wants the camera, naming the council | **iOS terminates the process** on the first call. The app installs, signs in, and dies on the one action it exists for. |
| `NSPhotoLibraryUsageDescription` | the same, for choosing an existing photo | the same |
| `microphonePermission: false` | refusing the key the image picker adds by default for video | an unexplained microphone permission, a question at App Review, and a row on the privacy label |
| `usesNonExemptEncryption: false` | this app uses HTTPS and the keychain, which is the exempt case | every submission held until somebody answers the encryption question by hand |
| `android.permissions` | an allow-list of the five the app uses | Expo requests the union of what every installed module might want, and each one is a line in the Play Console Data Safety form and a sentence in the install dialog |
| `blockedPermissions` | refusing `READ_EXTERNAL_STORAGE` and `WRITE_EXTERNAL_STORAGE` | Android 13 replaced them with `READ_MEDIA_IMAGES`, and asking for the old ones now gets an app flagged rather than permitted |

The two usage strings are written for the **resident** reading a system alert,
not for the reviewer: they name the council, say what is taken and say what
becomes of it. Apple rejects a generic string under guideline 5.1.1.

`db/nativeapptest.js` decides which of them are required by reading what
`src/util/image.ts` actually calls, so adding a picker to another screen cannot
quietly leave the config behind.

## The five ids a release cannot prompt for

`node councils/build.cjs release --all --run` runs `eas build` and `eas submit`
`--non-interactive`, because that is the only sane way to cut four councils in a
row. In that mode `eas` does not ask, it exits — so a missing account id is not a
prompt somebody answers, it is a failure in the middle of a batch, after the
councils before it have already been uploaded.

So `release` checks all five first and names the command each one is for:

| field | needed by |
|---|---|
| `store.expoOwner` | `eas build` — the Expo account or organisation the build belongs to |
| `store.easProjectId` | `eas build` — the Expo project, and what `extra.eas.projectId` is set from |
| `store.appleTeamId` | `eas submit` — the Apple Developer team that owns the app |
| `store.appStoreConnectAppId` | `eas submit` — the App Store Connect record to upload to, created there first |
| `store.googlePlayServiceAccountKeyPath` | `eas submit` — a **path** to the Google Play key, held outside this repository, because a key committed into it would be a credential inside a deliverable |

`validate` still passes without them, deliberately: the worked-example councils
are fixtures rather than customers, and "is this manifest well formed" is a
different question from "will these two commands run".

---

## The address in the binary

A native app has no page host to resolve its API from, so the address is a build
constant — which means a council changing their domain would normally break every
resident's app until a new binary clears review. Three things are done about it,
and the first is the one that matters:

1. **What is baked is a name, not an address.** `api.url` on a store build is
   required to be `https://` plus a hostname the council controls: no IP, no port,
   no `localhost`. **DNS is the indirection.** Moving servers, providers or data
   centres is then a CNAME and a certificate — the common case stops being a store
   submission at all. The build refuses anything else.
2. **A bootstrap document.** `api.configUrl` names a small JSON file on the
   council's most durable name — normally their main website — that the app
   re-reads its *current* API address from. It exists for the day the ERP host
   itself changes, which is why it must not live on the ERP host.
3. **A named failure, never a spinner.** The council's name, the address the app
   tried and their help-desk number are baked in, so an app that cannot connect
   says which council it is, where it looked and who to ring. A store build with
   no support contact at all is refused.

**What is left.** If a council loses the domain outright, with no notice and no
redirect, that needs a new build and a review. Nothing can prevent that; what can
be prevented is it happening for a *planned* move, and it is.

> **Wired up.** `apps/mobile/src/startup/` is the app's half. At launch a store
> build reads `api.configUrl`, falls back to the last address that actually
> answered and then to the baked one, probes `/health` on each in turn, and — if
> none answers — renders the named failure with the council's name, every address
> it tried and the baked support contacts, plus a "Try again". A bootstrap
> document that is missing, slow, unparseable or broken is a non-event: the app
> opens on the baked address, which is what it would have used before any of this
> existed. It will not follow a bootstrap document from `https` down to `http`.
>
> **None of it reaches the PWA.** `bootstrap.web.ts` and `Bootstrap.web.tsx` are
> inert pass-throughs and Metro resolves those for `expo export --platform web`,
> because the web build has a page host to resolve its address from and no baked
> address that can go stale. `db/residentmoduletest.js` asserts all of that,
> including that none of the native start-up strings appear in the shipped
> `apps/mobile/dist` bundle.

---

## The offline tension, named

`eas build` compiles in Expo's cloud and signs with credentials held in each
council's Apple and Google accounts. **It needs the network**, and this product's
premise is that it does not.

The tension is with the **build**, not the product: the council still installs a
server from a zip with the cable out, and nothing about the delivered system
changes. But *we* would need network and a signed-in Expo account to produce the
binaries, and that is a change to how BTC works. It should be a decision somebody
makes, not something discovered on the day.

That is why `build.cjs` is split the way it is. `prepare` — validation, asset
generation, config resolution, build profiles — runs **entirely offline**, and is
everything up to the point where bytes leave the machine. `release` without
`--run` **prints** the two commands rather than executing them. The step that
leaves this machine is a step a person reads first.

---

## What is checked automatically, so it is not checked by hand

`db/nativeapptest.js` runs in the release gate and fails the build on:

- a manifest that would be rejected by a store — a duplicate bundle identifier, a
  listing title over 30 characters, an `http://` or IP-address API address, a
  brand colour too light for white text, a missing privacy policy, a missing
  support contact, a mistyped field, a private key pasted into a manifest;
- anything council-specific creeping back into `app.config.ts`;
- any change to the **default build's identity or `extra`**, because those are the
  only parts of the config that reach the exported PWA every council runs today;
- an iOS icon with an alpha channel, an Android adaptive foreground that paints
  its own background, a mark outside Android's centre-66% safe zone, or an icon in
  the wrong council's colour;
- `eas.json` drifting from the manifests it is generated from.

It also proves the validator by feeding it each of those mistakes on purpose, so
the checks are known to fire rather than merely present.
