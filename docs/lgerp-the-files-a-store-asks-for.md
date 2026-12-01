# The files a store asks for

Build `the-files-a-store-asks-for-2026-10-08b`

You asked for the files needed to package the resident app through EAS. I went
through what is already in the repository against what Apple and Google actually
ask for, and this is what I found and what I changed.

## Most of it was already there

The per-council packaging was built in an earlier pass and it is in better shape
than I expected. It is worth saying what you already have, because the answer to
"what files do I need" is mostly "these, and they exist".

- **One JSON manifest per council** in `apps/mobile/councils/`. Everything a
  store and a phone sees comes out of it: the display name, the store name, the
  slug, the bundle identifier, the Android package, the URL scheme, the version,
  the brand colour, the API address, the support details and the store account
  ids. Nothing council-specific is written in `app.config.ts` at all, and
  `db/nativeapptest.js` fails the build if anything ever is.
- **A generator**, `councils/build.cjs`, with `validate`, `config`, `assets`,
  `eas`, `prepare` and `release`. `prepare` is everything that runs offline.
  `release` prints the two commands that leave the machine, and only runs them
  with `--run`.
- **Generated icons, adaptive icons, splash images and notification
  silhouettes**, at the right sizes, with the right alpha rules, drawn with no
  dependencies at all.
- **A generated `eas.json`**, one profile per council, each naming its council
  in the profile environment, because EAS evaluates the config on its own worker
  where your shell does not exist.
- **Refusals that matter**: `prepare` and `release` will not run while a
  development override is set in the shell, so a binary pointed at somebody's
  laptop cannot follow a build into the App Store.
- `NATIVE-RELEASE.md`, `NATIVE-APP.md` and `councils/README.md`, which between
  them already set out the operational side.

## What was missing, and all of it would have stopped a build

### The camera, which is the serious one

The first thing a resident does in this app is photograph a pothole.
`src/util/image.ts` calls `launchCameraAsync` and `launchImageLibraryAsync`, and
the intake screen deliberately offers the camera first so that somebody standing
over the pothole does not have to go hunting inside a picker.

On iOS, calling either of those without a usage string in `Info.plist` does not
fail politely. The system terminates the process. So the app would have
installed, signed in, and crashed on the single action it exists for, and App
Review would have found it in the first minute.

Both strings are now generated from the council's own manifest, and they are
written for the resident reading a system alert rather than for the reviewer.
For Armidale:

> Take a photo of what you are reporting so that Armidale Regional Council can
> see it. The photo is attached to your request and is not used for anything
> else.

Apple rejects a generic string under guideline 5.1.1, so the suite checks that
each one names the council, says what becomes of the photo, and does not begin
"this app". It also decides which keys are required by reading what
`src/util/image.ts` actually calls, so adding a picker to another screen cannot
quietly leave the configuration behind.

### The microphone, refused on purpose

`expo-image-picker` writes `NSMicrophoneUsageDescription` by default, because the
same picker can record video. This app records nothing. An unexplained
microphone permission is a question at review and a row on the App Store privacy
label that we would answer "no" to anyway, so it is now refused explicitly.

### The encryption declaration

Every submission to App Store Connect is held until somebody answers "does your
app use encryption". This app uses HTTPS and the platform keychain, which is the
exempt case, so the answer is the same on every release and now lives in the
build as `usesNonExemptEncryption: false`.

### Android permissions as an allow-list

Expo's default is the union of everything any installed module might want, and
every extra permission is a line in the Play Console Data Safety form and a
sentence in the install dialog. It is now the five this app uses: internet,
camera, read media images, post notifications, vibrate.

`READ_EXTERNAL_STORAGE` and `WRITE_EXTERNAL_STORAGE` are blocked. The picker
brings them along, Android 13 replaced them with `READ_MEDIA_IMAGES`, and asking
for the old ones now gets an app flagged rather than permitted.

### Two profiles that claimed something nothing implemented

This is the one I would most want you to know about, because it is the kind of
thing that is read as a promise.

`eas.json` carried `"channel": "production"` on every council profile.
A channel is EAS Update, and EAS Update needs `expo-updates`, which is not
installed. A build with a channel and no `expo-updates` **succeeds**, records the
channel, and delivers nothing through it, for ever. Anybody reading the file
would reasonably conclude that a JavaScript fix could reach an installed app
without a store release. It could not.

It also carried `developmentClient: true` on the development profile, which needs
`expo-dev-client`, also not installed. That one at least fails loudly, with a
confusing error about a missing module during prebuild.

Both are now emitted only when the package behind them is actually installed, so
the file tells the truth either way, and the suite fails the build if the file
and the installed dependencies ever disagree, in either direction. Installing the
package and re-running `node councils/build.cjs eas` is all it takes to turn
either one on.

### The five ids a release cannot prompt for

`release --run` runs `eas build` and `eas submit` with `--non-interactive`,
because that is the only sane way to cut four councils in a row. In that mode
`eas` does not ask, it exits. So a missing account id was not a prompt somebody
answers, it was a failure in the middle of a batch, after the councils before it
had already been uploaded.

`release` now checks all five before it runs anything, and each refusal names the
command that would fail and what the field is for rather than saying the field is
required:

| field | needed by |
|---|---|
| `store.expoOwner` | `eas build`, the Expo account or organisation |
| `store.easProjectId` | `eas build`, the Expo project |
| `store.appleTeamId` | `eas submit`, the Apple Developer team |
| `store.appStoreConnectAppId` | `eas submit`, the App Store Connect record |
| `store.googlePlayServiceAccountKeyPath` | `eas submit`, a path to the Play key |

`validate` still passes without them, deliberately. The worked-example councils
are fixtures rather than customers, and "is this manifest well formed" is a
different question from "will these two commands run".

## The decision I have not made for you

**EAS Update is the thing that would make a code fix reach residents without a
store review**, and I have left it unconfigured on purpose rather than quietly
turning it on. Three reasons, and the second is the one that is yours:

1. It adds a dependency, `expo-updates`, which is native code in the binary.
2. **Its default delivery is Expo's hosted CDN.** Your first constraint on this
   product is that nothing is published, hosted or exposed online, and pushing
   the app's own JavaScript to a third party's CDN is exactly that. It is not a
   call to make inside a build script.
3. There is a version of it that fits this product unusually well.
   `expo-updates` takes a custom `updates.url`, and every council already runs an
   API that the app already talks to. A council serving their own updates from
   their own server keeps the constraint intact and removes a dependency on
   anybody else's uptime. It is more work than pointing at the CDN and I think it
   is the version worth building.

Worth being clear about what it would and would not buy, now that yesterday's
work has landed. **Menus, the wording on them, the home-screen arrangement, which
modules are on and where they show, and every form a council publishes already
need no build at all**, on native or on the PWA. EAS Update is only about changes
to the app's **own code**: a new screen, a fixed bug, a new field type in the
renderer. It also would not cover a permission, an icon, the app's name or a new
native module, because none of those live in the JavaScript bundle.

Say the word and I will build the self-hosted version.

## What else a council has to supply, which no file can

Nothing in the repository can produce these, and they are the long pole:

- An **Apple Developer Program** membership in the council's own name, at
  US$99 a year, with somebody at the council as the account holder. It cannot be
  BTC's account if the app is published as the council's.
- A **Google Play Developer** account, US$25 once, plus Google's organisation
  verification, which takes real time.
- A **privacy policy at a publicly reachable URL**. Both stores require it before
  they will accept a submission. `validate` already refuses a store manifest
  without one, and the error says what it is: the council's policy at the
  council's address, and the one genuinely public thing this product needs.
- **Store listing copy and screenshots** per council, and an **App Store privacy
  label** and a **Play Data Safety form** per council. Shortening the Android
  permission list above makes the second of those noticeably shorter.

## Testing

`db/nativeapptest.js` gains eleven checks across three new sections, and the
whole suite is green:

- what iOS must be told, decided from what `src/util/image.ts` actually calls
  rather than from a list that would go stale;
- that the config and the `expo-image-picker` plugin give the **same** wording
  for the same permission, one value and two consumers, the way the notification
  icon is already done;
- that the usage strings name the council and are not generic;
- that the microphone is refused, and the encryption question answered;
- that the Android permissions are an allow-list that contains what the app uses
  and blocks the legacy storage pair;
- that `eas.json` claims only what is installed, **checked in both directions**,
  with a recognition control that runs the generator against a probe saying every
  package is present and requires it to emit the keys, so the check cannot pass
  one day because the conditional broke rather than because the keys are
  correctly absent;
- that a release refuses on the five ids and names the command each is for;
- and that none of this reaches `extra`, which is the only part of the Expo
  config compiled into the JavaScript bundle.

The exported PWA was re-exported and diffed file by file against the shipped one:
**33 files, byte for byte identical.** That is the thing all of this has to not
break, and it is checked rather than assumed.

## Running it

Nothing changes for a council. `Start.bat` for the API on port 3000 and the staff
app on 5173, `Start-Resident-App.bat` for the resident app on 8081. Close the old
server window fully before restarting, then check that
`http://localhost:3000/health` shows `the-files-a-store-asks-for-2026-10-08b`.

For the packaging itself, from `apps/mobile`:

```
node councils/build.cjs validate                     every manifest, every rule
node councils/build.cjs config  --council BALLINA    what this build would be
node councils/build.cjs prepare --all                offline: validate, assets, profiles
node councils/build.cjs release --all                print the commands
node councils/build.cjs release --all --run          and run them
```
