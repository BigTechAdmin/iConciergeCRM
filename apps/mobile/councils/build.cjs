/* =============================================================================
 * LGERP — cut every council's app from one command.
 *
 * ---- WHY THIS IS THE ACTUAL DELIVERABLE -------------------------------------
 * One app per council means one bug fix becomes N store submissions and N
 * reviews. Nothing makes that cheap — but there is a very large difference
 * between "run one command, then approve N submissions" and "follow a checklist
 * N times". The second one is fine for two councils, survivable for five, and
 * wrong by the tenth: somebody will cut Ballina's build with Tamworth's colour
 * at half past five, and nobody will notice until it is in the store.
 *
 * So: everything that can be computed is computed, everything that can be
 * checked is checked BEFORE anything is uploaded, and the only manual steps left
 * are the ones Apple and Google genuinely require a human for.
 *
 *     node councils/build.cjs validate                 every manifest, every rule
 *     node councils/build.cjs config --council BALLINA what this build will be
 *     node councils/build.cjs assets  --all            cut the icons and splashes
 *     node councils/build.cjs prepare --all            validate + assets + eas.json
 *     node councils/build.cjs release --all            prepare, then run `eas build`
 *
 * ---- WHERE IT STOPS, AND WHY ------------------------------------------------
 * `release` is the only verb that needs anything this container does not have.
 * `eas build` compiles in Expo's cloud and signs with credentials held in each
 * COUNCIL's Apple and Google accounts, so it needs the network and it needs
 * somebody signed in. Everything up to that point — validation, asset
 * generation, config resolution, the build profiles — runs offline and is what
 * `prepare` does. `release` without `--run` PRINTS the commands rather than
 * executing them, so the step that leaves this machine is one a person can read
 * before it happens.
 *
 * That is worth naming plainly: `eas build` needs network, and this product's
 * premise is that it does not. The tension is with the BUILD, not the product —
 * the council still installs a server from a zip with the cable out. But it is a
 * change to how BTC works and NATIVE-RELEASE.md says so out loud.
 * ===========================================================================*/
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const councils = require('./resolve.cjs');
const makeAssets = require('./make-assets.cjs');

const MOBILE = path.join(__dirname, '..');
const EAS_JSON = path.join(MOBILE, 'eas.json');

/** The four overrides that must not be in the environment of a store build. */
const OVERRIDES = ['LGERP_API_URL', 'LGERP_COUNCIL', 'LGERP_BRAND_COLOUR', 'LGERP_BRAND_COLOR', 'LGERP_COUNCIL_NAME'];

/* ---- the native modules a store build is not a store build without ---------
 *
 * THIS REPLACES AN INJECTION THAT WAS NEVER BUILT. The plan written into
 * src/util/nativePush.ts was that this file would ADD `expo-notifications` to a
 * store build, on the reasoning that the package must not sit in the tree that
 * produces the PWA. That reasoning does not survive contact with how this
 * product is actually delivered: `apps/mobile/node_modules` is not vendored into
 * LGERP.zip (only `db` and `apps/api` are), and the resident app reaches a
 * council as a prebuilt `dist`, so a dependency here never reaches a council
 * install at all. It is in package.json, where `npx expo install` put it at the
 * version matching the SDK, and Metro resolves it for the native build the same
 * way it resolves every other one.
 *
 * So there is nothing left to inject, and machinery to inject it would be
 * machinery for a problem that does not exist. What IS worth keeping is the half
 * of the promise that has teeth: a store build must not be cut without the
 * native module that its one distinguishing feature depends on. Missing, that
 * binary reaches the App Store, installs, signs in, works, and silently never
 * registers for a notification, which is the whole case for cutting it.
 *
 * Checked as BOTH declared and resolvable: a name in package.json with nothing
 * installed builds a bundle that throws on the first call, and something
 * installed but undeclared vanishes on the next clean checkout. */
const NATIVE_DEPENDENCIES = [
  ['expo-notifications', 'the device token a store build registers for push with. Without it the app installs and works and never receives a notification, which is the one thing a store build exists to do (src/startup/nativeNotifications.ts).'],
];

/**
 * Are the native modules a store build needs both declared and installed?
 * Returns a list of sentences; empty means everything is in place.
 */
function nativeDependencyProblems() {
  const problems = [];
  let pkg = {};
  try { pkg = JSON.parse(fs.readFileSync(path.join(MOBILE, 'package.json'), 'utf8')); } catch (e) {
    return [`apps/mobile/package.json could not be read (${e.message}), so there is no way to tell what a store build would be compiled with.`];
  }
  for (const [name, why] of NATIVE_DEPENDENCIES) {
    const declared = (pkg.dependencies || {})[name];
    if (!declared) {
      problems.push(`"${name}" is not in apps/mobile/package.json dependencies. It is ${why} Add it with: cd apps/mobile && npx expo install ${name}  (which picks the version matching the installed Expo SDK rather than the newest).`);
      continue;
    }
    if (!fs.existsSync(path.join(MOBILE, 'node_modules', name, 'package.json'))) {
      problems.push(`"${name}" is declared as ${declared} but is not installed in apps/mobile/node_modules. The bundle would compile against a package that is not there. Run: cd apps/mobile && npm install`);
    }
  }
  return problems;
}

function verbNativeDependencies() {
  const problems = nativeDependencyProblems();
  for (const p of problems) console.log(`  ✗  ${p}`);
  if (!problems.length) console.log(`  ✓  ${NATIVE_DEPENDENCIES.map(([n]) => n).join(', ')} declared and installed.`);
  return problems.length === 0;
}

/* ---- eas.json -------------------------------------------------------------
 * Generated, not hand-written, and one profile per store council. EAS evaluates
 * app.config.ts on ITS OWN worker, where this shell's environment does not
 * exist — so the council has to be named in the profile, or every cloud build
 * would silently come out as the DEMO app. Generating it from the manifests is
 * what stops the profile list and the council list drifting apart. */
/* ---- TWO THINGS THIS FILE REFUSES TO CLAIM ---------------------------------
 *
 * A generated eas.json reads as a statement of what the build system does, and
 * both of these were written into it before the package that makes them true
 * was installed. A profile naming a capability nothing implements is worse than
 * one that does not mention it.
 *
 * `developmentClient: true` needs `expo-dev-client`. Without it the cloud build
 * fails during prebuild with an error about a missing module, which is a
 * confusing way to find out that a profile was aspirational.
 *
 * `channel` is the EAS Update channel, and it needs `expo-updates`. Without it
 * the build SUCCEEDS, the channel is recorded, and nothing is ever delivered
 * through it. That is the dangerous one: somebody reading this file would
 * reasonably conclude that a JavaScript fix can reach an installed app without
 * a store release. It cannot, until the package is installed and `updates.url`
 * is set — and that decision has a side to it this product has to settle first,
 * because the default delivery is Expo's hosted CDN and this product's first
 * constraint is that nothing is hosted. NATIVE-RELEASE.md sets out the choice.
 *
 * So each is emitted only when the package behind it is installed, and the file
 * tells the truth either way. Installing the package and re-running
 * `node councils/build.cjs eas` is all it takes to turn one on. */
function haveDependency(name) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(MOBILE, 'package.json'), 'utf8'));
    if (!(pkg.dependencies || {})[name]) return false;
    return fs.existsSync(path.join(MOBILE, 'node_modules', name, 'package.json'));
  } catch { return false; }
}

/* `have` is a parameter rather than a direct call so that db/nativeapptest.js
   can ask this generator what it WOULD produce if both packages were there.
   Without that, the test could only assert that the keys are absent, and an
   absence also holds on the day the conditional breaks and the keys can never
   be produced at all. */
function easJson(codes = councils.list(), have = haveDependency) {
  const hasDevClient = have('expo-dev-client');
  const hasUpdates = have('expo-updates');
  const channel = (name) => (hasUpdates ? { channel: name } : {});
  const build = {
    // A build of the product's own default app, for a device, with nothing
    // council-specific in it. Useful for proving a change compiles natively at
    // all without touching a council's identity.
    development: { ...(hasDevClient ? { developmentClient: true } : {}), distribution: 'internal' },
  };
  const submit = {};
  for (const code of codes) {
    const m = councils.readManifest(code);

    /* An INTERNAL manifest gets a profile too, and it is not a lesser one.
     *
     * It is how a council's own app gets onto a desk before it goes anywhere
     * near a store: the real branding, the real bundle identifier, pointed at a
     * laptop, installed from a link. No App Review, no store listing, no privacy
     * policy, because nobody at either store ever sees it.
     *
     * `buildType: 'apk'` is said out loud because the default for Android is an
     * app bundle, and an .aab is a thing Google Play expands into per-device
     * installers. It is not something a person can install by tapping it, which
     * is the whole purpose of this profile.
     *
     * DEMO is skipped: it is the product's own default rather than a council,
     * and the `development` profile above already covers it. */
    if (m.distribution === 'internal') {
      if (code === 'DEMO') continue;
      build[`internal-${code.toLowerCase()}`] = {
        distribution: 'internal',
        ...channel('internal'),
        android: { buildType: 'apk' },
        env: { LGERP_COUNCIL_APP: code },
      };
      continue;
    }

    if (m.distribution !== 'store') continue;
    build[`production-${code.toLowerCase()}`] = {
      distribution: 'store',
      ...channel('production'),
      autoIncrement: true,
      env: { LGERP_COUNCIL_APP: code },
    };
    const ios = {};
    if (m.store.appleTeamId) ios.appleTeamId = m.store.appleTeamId;
    if (m.store.appStoreConnectAppId) ios.ascAppId = m.store.appStoreConnectAppId;
    const android = {};
    if (m.store.googlePlayServiceAccountKeyPath) android.serviceAccountKeyPath = m.store.googlePlayServiceAccountKeyPath;
    submit[`production-${code.toLowerCase()}`] = { ios, android };
  }
  /* THE EAS CLI FLOOR, which is part of what this file generates and therefore
     has to be raised here rather than in eas.json: a hand-edit to the generated
     file drifts, and db/nativeapptest.js fails it the moment it does.
     It read ">= 5.0.0" from the days of SDK 49. The CLI is what uploads a
     binary to each store and what reads the profiles below, and one several
     years older than the SDK fails in ways that name neither. */
  return { cli: { version: '>= 16.0.0', appVersionSource: 'remote' }, build, submit };
}

const easText = (codes) => JSON.stringify(easJson(codes), null, 2) + '\n';

/* ---- verbs ---------------------------------------------------------------- */

function verbValidate() {
  const { errors, warnings, councils: loaded, storeCount } = councils.validateAll();
  for (const w of warnings) console.log(`  !  ${w}`);
  for (const e of errors) console.log(`  ✗  ${e}`);
  console.log(`\n  ${loaded.length} manifest(s), ${storeCount} of them store builds; ${errors.length} error(s), ${warnings.length} warning(s).`);
  return errors.length === 0;
}

function verbConfig(code) {
  const cfg = councils.expoConfig(code, {});
  const r = councils.resolve(code, {});
  console.log(JSON.stringify({
    council: code,
    distribution: r.distribution,
    identity: {
      name: cfg.name, storeName: r.storeName, slug: cfg.slug, scheme: cfg.scheme,
      version: cfg.version, ios: cfg.ios.bundleIdentifier, android: cfg.android.package,
      owner: cfg.owner || null,
    },
    colours: { brand: cfg.primaryColor, splash: cfg.splash.backgroundColor, adaptiveIconBackground: cfg.android.adaptiveIcon.backgroundColor },
    assets: r.assets.present
      ? { source: r.logo ? `supplied logo (${r.logo})` : 'generated from brand.colour', icon: path.relative(MOBILE, cfg.icon), splash: path.relative(MOBILE, cfg.splash.image), adaptiveIcon: path.relative(MOBILE, cfg.android.adaptiveIcon.foregroundImage), notificationIcon: path.relative(MOBILE, cfg.notification.icon) }
      : 'not generated — run: node councils/build.cjs assets --council ' + code,
    // What this build would do about push, printed because both halves are
    // invisible in the finished binary: an unwired notification icon shows as a
    // white blob in the Android status bar, and the wrong aps-environment shows
    // as every iOS send coming back BadDeviceToken months later.
    push: {
      notificationTint: r.assets.present ? cfg.notification.color : null,
      apsEnvironment: r.distribution === 'store' ? 'production' : 'development',
      registrationEnvironment: cfg.extra.pushEnvironment || 'not baked; the app falls back to __DEV__',
    },
    extra: cfg.extra,
  }, null, 2));
  return true;
}

function verbAssets(codes) {
  let ok = true;
  for (const code of codes) {
    try {
      const { stamp, written } = makeAssets.generate(code);
      console.log(`  ✓  ${code}: ${stamp.source}, ${stamp.brandColour} — ${written.map((w) => w.name).join(', ')}`);
    } catch (e) { console.log(`  ✗  ${code}: ${e.message}`); ok = false; }
  }
  return ok;
}

function verbEas(codes) {
  const text = easText(codes);
  const before = fs.existsSync(EAS_JSON) ? fs.readFileSync(EAS_JSON, 'utf8') : null;
  if (before === text) { console.log('  =  eas.json is already up to date.'); return true; }
  fs.writeFileSync(EAS_JSON, text);
  console.log(`  ✓  eas.json ${before === null ? 'written' : 'updated'} — ${Object.keys(easJson(codes).build).length} profile(s).`);
  return true;
}

/** The commands that leave this machine. Printed, and only run with --run. */
function releaseCommands(code) {
  const p = `production-${code.toLowerCase()}`;
  return [
    ['eas', ['build', '--profile', p, '--platform', 'all', '--non-interactive']],
    ['eas', ['submit', '--profile', p, '--platform', 'all', '--non-interactive']],
  ];
}

/* ---- WHAT A NON-INTERACTIVE RELEASE NEEDS THAT A VALID MANIFEST DOES NOT ----
 *
 * `validate` answers "is this manifest well formed and self-consistent", and a
 * worked example with no store accounts in it passes that and should: ARMIDALE,
 * TAMWORTH and BALLINA are fixtures, not customers.
 *
 * `release` is a different question — "will these two commands run" — and both
 * of them are `--non-interactive`, which is the only sane way to cut four
 * councils in a row. In that mode `eas` does not prompt, it exits. So a missing
 * account id is not a prompt somebody answers, it is a failure in the middle of
 * a batch, after the first council has already been uploaded.
 *
 * Each sentence names the command that will fail and why, because "easProjectId
 * is required" tells somebody what to type and not what it is for.
 */
const RELEASE_REQUIREMENTS = [
  ['expoOwner', 'eas build', 'the Expo account or organisation the build belongs to. Without it `eas build --non-interactive` has no project to build against and exits rather than offering to create one.'],
  ['easProjectId', 'eas build', 'the id of that Expo project. It is also what `extra.eas.projectId` is set from, which is what ties a build to the right project when app.config.ts is evaluated on Expo\'s worker.'],
  ['appleTeamId', 'eas submit', 'the Apple Developer team that owns the app. Without it the iOS half of the submission cannot resolve which account to upload to.'],
  ['appStoreConnectAppId', 'eas submit', 'the App Store Connect app record to upload the build to. The record has to be created in App Store Connect first; this is its id.'],
  ['googlePlayServiceAccountKeyPath', 'eas submit', 'the path to the Google Play service-account key. Without it the Android half of the submission cannot authenticate, and a key committed into this repository would be a credential in a deliverable, so it is a path to one held outside it.'],
];

function releaseGaps(code) {
  const m = councils.readManifest(code);
  return RELEASE_REQUIREMENTS
    .filter(([field]) => !String((m.store || {})[field] || '').trim())
    .map(([field, cmd, why]) => `${code}: "store.${field}" is empty, so \`${cmd} --non-interactive\` will exit rather than prompt. It is ${why}`);
}

function verbRelease(codes, run) {
  let ok = true;
  for (const code of codes) {
    const m = councils.readManifest(code);
    if (m.distribution !== 'store') { console.log(`  -  ${code}: not a store build, skipped.`); continue; }
    console.log(`\n  ${code} — ${m.app.storeName}`);
    const gaps = releaseGaps(code);
    if (gaps.length) {
      for (const g of gaps) console.log(`  ✗  ${g}`);
      /* Refused rather than attempted, and only when --run was asked for.
         Printing the commands for a council that is not ready is still useful:
         it is how somebody sees what the release WOULD be while they are
         filling the manifest in. */
      if (run) { console.log(`  ✗  ${code}: not released. Fill those in on councils/${code}.json first.`); ok = false; continue; }
    }
    for (const [cmd, args] of releaseCommands(code)) {
      console.log(`     ${cmd} ${args.join(' ')}`);
      if (!run) continue;
      const r = spawnSync(cmd, args, { cwd: MOBILE, stdio: 'inherit', env: { ...process.env } });
      if (r.error || r.status !== 0) {
        console.log(`  ✗  ${code}: \`${cmd} ${args[0]}\` did not complete${r.error ? ` (${r.error.code === 'ENOENT' ? 'the eas command is not installed here' : r.error.message})` : ` (exit ${r.status})`}.`);
        ok = false;
        break;
      }
    }
  }
  if (!run) {
    console.log('\n  Nothing was run. These two commands are the whole of what leaves this machine, and');
    console.log('  both need the network and a signed-in Expo account with each council\'s Apple and');
    console.log('  Google credentials attached. Add --run to execute them. See NATIVE-RELEASE.md.');
  }
  return ok;
}

/* ---- command line --------------------------------------------------------- */
function main(argv) {
  const verb = argv[0];
  const flag = (name) => argv.indexOf(name);
  const all = flag('--all') > -1;
  const one = flag('--council') > -1 ? argv[flag('--council') + 1] : null;
  const run = flag('--run') > -1;

  const known = councils.list();
  let codes;
  if (all) codes = known;
  else if (one) {
    if (!known.includes(one)) {
      console.error(`\nThere is no manifest for "${one}". The councils with one are: ${known.join(', ')}.\nTo add a council: cp councils/TEMPLATE.json councils/${one}.json and fill it in (councils/README.md).\n`);
      return 2;
    }
    codes = [one];
  } else if (['validate', 'eas'].includes(verb)) codes = known;
  else {
    console.error('\nSay which council: --council ARMIDALE, or --all.\n');
    return 2;
  }

  // A store build must not inherit a development override. Checked here rather
  // than in resolve.cjs, because the override is legitimate everywhere else.
  if (['prepare', 'release'].includes(verb)) {
    const set = OVERRIDES.filter((v) => (process.env[v] || '').trim());
    const storeCodes = codes.filter((c) => { try { return councils.readManifest(c).distribution === 'store'; } catch { return false; } });
    if (set.length && storeCodes.length) {
      console.error(`\n${set.join(', ')} ${set.length > 1 ? 'are' : 'is'} set in this shell, and ${storeCodes.join(', ')} ${storeCodes.length > 1 ? 'are store builds' : 'is a store build'}.\nThose variables override the manifest, so the binary would go to the store pointing somewhere the manifest does not say — which is exactly the class of mistake nobody catches until residents cannot sign in.\nUnset them and run this again.\n`);
      return 2;
    }
  }

  switch (verb) {
    case 'validate': return verbValidate() ? 0 : 1;
    case 'config': return codes.every((c) => verbConfig(c)) ? 0 : 1;
    case 'assets': return verbAssets(codes) ? 0 : 1;
    case 'eas': return verbEas(known) ? 0 : 1;
    case 'prepare': {
      console.log('\nValidating manifests');
      if (!verbValidate()) { console.log('\n  Nothing was generated. Fix the errors above first.\n'); return 1; }
      if (codes.some((c) => { try { return councils.readManifest(c).distribution === 'store'; } catch { return false; } })) {
        console.log('\nNative modules');
        if (!verbNativeDependencies()) { console.log('\n  Nothing was generated. A store build without these is a binary that cannot do the thing it was cut for.\n'); return 1; }
      }
      console.log('\nGenerating assets');
      if (!verbAssets(codes)) return 1;
      console.log('\nBuild profiles');
      verbEas(known);
      console.log('\nResolved identity');
      for (const c of codes) {
        const r = councils.resolve(c, {});
        console.log(`  ${c.padEnd(10)} ${r.name.padEnd(16)} ${r.iosBundleIdentifier.padEnd(30)} ${r.colour}  ${r.apiUrl}`);
      }
      console.log(`\n  Ready. To build and submit:  node councils/build.cjs release ${all ? '--all' : '--council ' + codes[0]}\n`);
      return 0;
    }
    case 'release': {
      console.log('\nValidating manifests');
      if (!verbValidate()) { console.log('\n  Nothing was built. Fix the errors above first.\n'); return 1; }
      if (codes.some((c) => { try { return councils.readManifest(c).distribution === 'store'; } catch { return false; } })) {
        console.log('\nNative modules');
        if (!verbNativeDependencies()) { console.log('\n  Nothing was built. A store build without these is a binary that cannot do the thing it was cut for.\n'); return 1; }
      }
      if (!verbAssets(codes)) return 1;
      verbEas(known);
      return verbRelease(codes, run) ? 0 : 1;
    }
    default:
      console.error(`
Usage: node councils/build.cjs <verb> [--council CODE | --all] [--run]

  validate   check every manifest against every rule (no output written)
  config     print the identity, colours and assets one build would have
  assets     generate the native icon / adaptive icon / splash / notification set
  eas        regenerate eas.json — one build profile per store council
  prepare    validate, then assets, then eas.json. Everything that runs offline.
  release    prepare, then print (or with --run, execute) the eas build/submit
             commands. This is the only verb that needs the network.

Councils with a manifest: ${councils.list().join(', ')}
`);
      return 2;
  }
}

module.exports = {
  easJson, easText, releaseCommands, OVERRIDES, EAS_JSON,
  NATIVE_DEPENDENCIES, nativeDependencyProblems, haveDependency,
  RELEASE_REQUIREMENTS, releaseGaps,
};

if (require.main === module) {
  try { process.exit(main(process.argv.slice(2))); } catch (e) {
    console.error('\n' + String(e.message || e) + '\n');
    process.exit(1);
  }
}
