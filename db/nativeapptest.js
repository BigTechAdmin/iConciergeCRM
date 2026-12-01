/* =============================================================================
 * LGERP — one app per council: the manifests, the assets, and the PWA that must
 * not move.
 *
 * NATIVE-APP.md left one question open and it has been answered: every council
 * gets their OWN app, in their own name, under their own developer account. That
 * decision buys a real cost — one bug fix becomes N store submissions — and the
 * defence against it is that cutting a build is a command rather than a
 * checklist. This suite is what keeps that true.
 *
 * There are four things here that would each ship silently if nothing checked:
 *
 *   1. A MANIFEST THAT IS WRONG IN A WAY THE STORES CARE ABOUT. A duplicate
 *      bundle identifier is not a build error — Apple accepts it as an UPDATE to
 *      the other council's app. A store title over 30 characters is a rejection
 *      two days after upload. A brand colour too light for white text is an
 *      unreadable splash on ten thousand phones. All of these are cheap to
 *      catch here and expensive to catch anywhere else, so this suite runs the
 *      real validator over the real manifests, and then PROVES the validator by
 *      feeding it each of those mistakes on purpose.
 *
 *   2. SOMETHING COUNCIL-SPECIFIC CREEPING BACK INTO app.config.ts. That file
 *      used to hard-code one name, one slug and one bundle identifier for
 *      everybody. The whole point of councils/ is that it no longer does, and
 *      the way that regresses is somebody adding "just this one" back.
 *
 *   3. THE PWA EXPORT MOVING. `apps/mobile/dist` is a shipped artefact and
 *      `expo export --platform web` must keep producing exactly what it produces
 *      today. Only two parts of the Expo config reach that bundle — the app
 *      `name`, which becomes the <title>, and `extra`, which is compiled in — so
 *      this suite pins the DEMO resolution field by field, including the exact
 *      contents of `extra`. Adding a key to `extra` for a native feature would
 *      otherwise change the web bundle for every council with nothing to say so.
 *
 *   4. THE ICONS BEING WRONG IN A WAY YOU CANNOT SEE IN A THUMBNAIL. An iOS icon
 *      with an alpha channel is rejected by App Store Connect. An Android
 *      adaptive foreground with a background baked into it is a square inside the
 *      launcher's circle. A mark drawn outside Android's centre-66% safe zone is
 *      cropped on most launchers and nobody's test device is the one that shows
 *      it. These are properties of the PIXELS, so the pixels are what is checked.
 *
 * No database is needed — this is source and asset analysis, and it runs in
 * about a second.
 * ===========================================================================*/
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const MOBILE = path.join(ROOT, 'apps/mobile');
const COUNCILS = path.join(MOBILE, 'councils');

let failures = 0;
function fail(msg) { console.error(`  ❌  ${msg}`); failures++; }
function pass(msg) { console.log(`  ✅  ${msg}`); }
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
/* Source with comments removed, so a rule is never satisfied by a comment.
 *
 * THE ONE STRIPPER, NOT A TWENTY-THIRD COPY. This was a pair of regular
 * expressions, and so were twenty-two others across these suites. A regular
 * expression cannot do this job, because it does not know about string literals: a
 * file picker's accept attribute containing a star followed by a slash opened a
 * block comment that ran to the next real terminator, and a regex literal ending
 * in an escaped slash opened a line comment. Between them they hid 92 lines of the
 * staff app and 141 lines of the resident app from every source check in the gate,
 * and four real defects had been sitting in those lines the whole time, including
 * two photo pickers that could not be reached from a keyboard at all.
 *
 * Twenty-three copies of a helper is twenty-three chances for one to be fixed and
 * the rest to stay broken, which is precisely what happened. The lexer lives in
 * one place now and every suite asks it. */
const { code: strip } = require('./stripcomments');

let councils, makeAssets, buildTool, png, icons;
try {
  councils = require(path.join(COUNCILS, 'resolve.cjs'));
  makeAssets = require(path.join(COUNCILS, 'make-assets.cjs'));
  buildTool = require(path.join(COUNCILS, 'build.cjs'));
  png = require(path.join(COUNCILS, 'png.cjs'));
  icons = require(path.join(MOBILE, 'pwa/icon-render.cjs'));
} catch (e) {
  console.error(`  ❌  The per-council build tooling would not load: ${e.message}`);
  console.log('\n❗  1 issue(s) found — see above.');
  process.exit(1);
}

/* =============================================================================
 * 1. The manifests as shipped
 * ===========================================================================*/
console.log('\n  Council manifests');
{
  const { errors, warnings, councils: loaded, storeCount } = councils.validateAll();
  if (errors.length) {
    fail(`The council manifests do not validate, so no council's app can be built:\n      ${errors.join('\n      ')}`);
  } else {
    pass(`All ${loaded.length} council manifest(s) validate (${storeCount} store builds, ${warnings.length} warning(s)).`);
  }

  // The default build must exist and must be the one that is NOT a council.
  const demo = loaded.find((l) => l.code === councils.DEFAULT_CODE);
  if (!demo) {
    fail(`There is no ${councils.DEFAULT_CODE}.json. It is the product's own default build — the one \`expo export --platform web\` resolves against when no council is selected — and without it the PWA export has no identity at all.`);
  } else if (demo.manifest.distribution !== 'internal') {
    fail(`${councils.DEFAULT_CODE}.json is marked "${demo.manifest.distribution}". It must be "internal": it is the product's default build, it goes to no store, and marking it "store" would apply the store rules to the PWA export and stop it.`);
  } else if (demo.manifest.council.name !== '') {
    fail(`${councils.DEFAULT_CODE}.json now names a council ("${demo.manifest.council.name}"). It must be empty. That name is compiled into the resident bundle every council runs, so one council's name here is one council's name on every other council's sign-in screen — the defect src/config.ts's COUNCIL_NAME comment exists because of.`);
  } else {
    pass(`${councils.DEFAULT_CODE} is the default build, is not a store build, and names no council.`);
  }

  // A template a person can copy, that does not itself pretend to be a council.
  if (!fs.existsSync(path.join(COUNCILS, 'TEMPLATE.json'))) {
    fail('councils/TEMPLATE.json is gone. It is what a new council is copied from, and without it the shape has to be reverse-engineered from another council\'s file — which is how one council ships with another\'s bundle identifier.');
  } else if (councils.list().includes('TEMPLATE')) {
    fail('councils/TEMPLATE.json is being treated as a real council. It must be excluded from the council list, or every build would try to cut an app called REPLACE_ME.');
  } else {
    pass('There is a TEMPLATE.json to copy, and it is not itself treated as a council.');
  }
}

/* =============================================================================
 * 2. The validator, proved against the mistakes it exists to catch
 *
 * A check nobody has watched fail is a check nobody knows the shape of. Each
 * case below takes the DEMO manifest, promotes it to a store build, breaks ONE
 * thing, and asserts the validator says so. They run through validateSet — the
 * same function the shipped manifests go through — so this cannot drift from it.
 * ===========================================================================*/
console.log('\n  The validator catches what it is for');
{
  const base = () => {
    const m = JSON.parse(JSON.stringify(councils.readManifest(councils.DEFAULT_CODE)));
    m.code = 'TESTCO';
    m.distribution = 'store';
    m.council = { name: 'Test Shire Council', shortName: 'Test', state: 'NSW' };
    m.app = {
      displayName: 'Test', storeName: 'Test Shire Council', slug: 'test-resident',
      scheme: 'testcouncil', version: '1.0.0',
      iosBundleIdentifier: 'au.gov.nsw.test.resident', androidPackage: 'au.gov.nsw.test.resident',
    };
    m.api = { url: 'https://resident.test.nsw.gov.au', configUrl: 'https://www.test.nsw.gov.au/.well-known/lgerp-resident.json', councilCode: 'TESTCO' };
    m.brand = { colour: '#14304f', logo: null };
    m.support = { phone: '02 0000 0000', url: null, email: null };
    m.store = { expoOwner: null, easProjectId: null, appleTeamId: null, appStoreConnectAppId: null, googlePlayServiceAccountKeyPath: null, privacyPolicyUrl: 'https://www.test.nsw.gov.au/privacy' };
    return m;
  };
  const errorsFor = (mutate, extra = []) => {
    const m = base();
    mutate(m);
    return councils.validateSet([{ code: 'TESTCO', manifest: m }, ...extra]).errors;
  };

  // The control: the fixture itself must be clean, or every case below passes
  // for the wrong reason.
  const control = errorsFor(() => {});
  if (control.length) {
    fail(`The test fixture does not validate on its own, so nothing below proves anything:\n      ${control.join('\n      ')}`);
  } else {
    pass('The fixture used for the cases below is itself a valid store manifest.');
  }

  const CASES = [
    ['a duplicate iOS bundle identifier', (m) => { m.app.slug = 'other-resident'; }, /both use "app.iosBundleIdentifier"/,
      [{ code: 'OTHER', manifest: Object.assign(base(), { code: 'OTHER', api: Object.assign(base().api, { councilCode: 'OTHER' }), app: Object.assign(base().app, { slug: 'o-resident', scheme: 'othercouncil' }) }) }]],
    /* Two SHIPPED apps against one council's register is a real fault: the
     * residents were handed two front doors and only one is maintained. */
    ['two store builds against one tenant', (m) => { m.api.councilCode = 'SHARED'; }, /both STORE builds and both use "api\.councilCode"/,
      [{ code: 'OTHER', manifest: Object.assign(base(), { code: 'OTHER', api: Object.assign(base().api, { councilCode: 'SHARED' }), app: Object.assign(base().app, { slug: 'o-resident', scheme: 'othercouncil', iosBundleIdentifier: 'au.gov.nsw.other.resident', androidPackage: 'au.gov.nsw.other.resident' }) }) }]],
    ['a missing API address', (m) => { m.api.url = ''; }, /"api\.url" is empty/],
    ['an API address that is an IP rather than a name', (m) => { m.api.url = 'https://203.0.113.9'; }, /Bake a NAME, never an address/],
    ['an API address on plain http', (m) => { m.api.url = 'http://resident.test.nsw.gov.au'; }, /must be https/],
    ['an API address carrying a port number', (m) => { m.api.url = 'https://resident.test.nsw.gov.au:3000'; }, /names a port/],
    ['a brand colour too light to carry white text', (m) => { m.brand.colour = '#f2b705'; }, /too light to carry white text/],
    ['a brand colour that is not a colour', (m) => { m.brand.colour = 'navy'; }, /is not a colour/],
    ['a store listing title over the 30-character cap', (m) => { m.app.storeName = 'The Municipal Council of Somewhere Rather Long'; }, /cap a listing title at 30/],
    ['a home-screen name nobody could read', (m) => { m.app.displayName = 'Armidale Regional Council'; }, /iOS shows about 12/],
    ['a bundle identifier that is not reverse-DNS', (m) => { m.app.iosBundleIdentifier = 'ArmidaleApp'; }, /at least three dot-separated/],
    ['an Android package using a Java keyword', (m) => { m.app.androidPackage = 'au.gov.nsw.public.resident'; }, /is a Java keyword/],
    ['no support contact at all', (m) => { m.support = { phone: null, url: null, email: null }; }, /instead of a spinner/],
    ['no privacy policy', (m) => { m.store.privacyPolicyUrl = null; }, /REQUIRE a privacy policy/],
    ['no bootstrap document', (m) => { m.api.configUrl = null; }, /"api\.configUrl" is missing/],
    ['a mistyped field name', (m) => { m.app.bundleId = 'au.gov.nsw.test.resident'; }, /unknown field "app\.bundleId"/],
    ['a logo that is not there', (m) => { m.brand.logo = 'logos/nothing-here.png'; }, /which is not there/],
    ['a logo that would be invisible on the brand colour', (m) => { m.brand.colour = '#1a1a1a'; m.brand.logo = '.test-fixtures/dark-on-dark.png'; }, /close to invisible on the icon/],
    ['a private key pasted into a manifest', (m) => { m.store.googlePlayServiceAccountKeyPath = '-----BEGIN PRIVATE KEY-----\nabc'; }, /looks like it contains a private key/],
    ['a code that does not match the file name', (m) => { m.code = 'SOMETHINGELSE'; }, /the file is TESTCO\.json/],
  ];

  // One fixture on disk for the contrast case: a near-black mark, which is what
  // a council sends when they forward the version of their logo made for a white
  // letterhead. It has to be a real file, because the check reads real pixels —
  // and it has to be INSIDE councils/, because a manifest may only name a logo
  // inside councils/. So it goes in a dot-directory that is created and removed
  // around this block, rather than beside the councils' actual artwork.
  const fixtures = path.join(COUNCILS, '.test-fixtures');
  const darkLogo = path.join(fixtures, 'dark-on-dark.png');
  try {
    {
      const size = 512;
      const buf = Buffer.alloc(size * size * 4);
      for (let i = 0; i < size * size; i++) {
        const x = i % size, y = (i / size) | 0;
        const on = x > 128 && x < 384 && y > 128 && y < 384;
        buf[i * 4] = buf[i * 4 + 1] = buf[i * 4 + 2] = 0x12;
        buf[i * 4 + 3] = on ? 255 : 0;
      }
      fs.mkdirSync(fixtures, { recursive: true });
      fs.writeFileSync(darkLogo, icons.encodePng(buf, size));
    }
    const missed = [];
    for (const [what, mutate, expect, extra] of CASES) {
      const errs = errorsFor(mutate, extra || []);
      if (!errs.some((e) => expect.test(e))) missed.push(`${what} — nothing matched ${expect}${errs.length ? ` (it said: ${errs[0]})` : ' (it reported no error at all)'}`);
    }
    if (missed.length) {
      fail(`The manifest validator no longer catches:\n      ${missed.join('\n      ')}\n      Every one of these reaches a store, a reviewer or a resident if it is not caught here.`);
    } else {
      pass(`All ${CASES.length} mistakes a manifest can make — duplicate identifiers, a missing or unreachable API address, an unreadable colour, an over-long store title, a mistyped field, a leaked key — are refused at build time.`);
    }

    /* The counterpart to the "two store builds against one tenant" case above,
     * and the reason that rule is scoped to store builds rather than applied to
     * every manifest. An INTERNAL build pointing at a tenant a store build also
     * serves is the ordinary case: it is how a council's own app gets onto a desk,
     * against a laptop, before it goes anywhere near a store. Without this the
     * only ways out were to invent a tenant the API does not have, or to relax
     * the rule in a hurry with a worse reason. */
    const shared = base();
    shared.api.councilCode = 'SHARED';
    const deviceBuild = Object.assign(base(), {
      code: 'TESTCO_DEV',
      distribution: 'internal',
      api: Object.assign(base().api, { councilCode: 'SHARED', url: 'http://10.0.0.5:3000', configUrl: null }),
      app: Object.assign(base().app, {
        slug: 'testco-resident-dev', scheme: 'testcodev',
        iosBundleIdentifier: 'au.gov.nsw.test.resident.dev',
        androidPackage: 'au.gov.nsw.test.resident.dev',
      }),
      store: Object.assign(base().store, { privacyPolicyUrl: null }),
    });
    const pairErrors = councils.validateSet([
      { code: 'TESTCO', manifest: shared },
      { code: 'TESTCO_DEV', manifest: deviceBuild },
    ]).errors;
    if (pairErrors.length) {
      fail(`A device build may not share a tenant with the store build of the same council, and it must be able to:\n      ${pairErrors.join('\n      ')}`);
    } else {
      pass('An internal device build may point at the same tenant as a store build, over plain http to a private address, which a store build is still refused.');
    }
  } finally {
    fs.rmSync(fixtures, { recursive: true, force: true });
  }
}

/* =============================================================================
 * 3. Nothing council-specific is hard-coded any more
 * ===========================================================================*/
console.log('\n  app.config.ts holds no council');
{
  const cfgSrc = read(path.join(MOBILE, 'app.config.ts'));
  const code = strip(cfgSrc);
  if (!cfgSrc) {
    fail('apps/mobile/app.config.ts is missing.');
  } else if (!/councils\/resolve\.cjs/.test(code)) {
    fail('app.config.ts no longer resolves its identity from councils/resolve.cjs. Whatever replaced it is a second place that decides what a council\'s app is called, and the two will disagree.');
  } else {
    // The literals it used to contain, plus every identity value of every real
    // council. None of them belongs in this file any more.
    const banned = [
      ['LGERP Resident', 'the default app name before the product was named iConciergeCRM'],
      ['iConciergeCRM', 'the default app name'],
      ['lgerp-resident', 'the default Expo slug'],
      ['au.gov.lgerp.resident', 'the default bundle identifier'],
      ['#0b5e56', 'the product\'s own colour'],
      ['localhost:3000', 'the default API address'],
    ];
    for (const c of councils.list()) {
      if (c === councils.DEFAULT_CODE) continue;
      const m = councils.readManifest(c);
      banned.push([m.app.displayName, `${c}'s app name`], [m.app.iosBundleIdentifier, `${c}'s bundle identifier`], [m.brand.colour, `${c}'s colour`], [m.api.url, `${c}'s API address`]);
    }
    const found = banned.filter(([lit]) => code.includes(lit));
    if (found.length) {
      fail(`app.config.ts has council-specific values written into it again: ${found.map(([lit, why]) => `"${lit}" (${why})`).join(', ')}. Every one of these belongs in a councils/*.json file. The moment one lives here, onboarding a council means editing code, and the tenth council is a merge conflict in a file that decides what is in the App Store.`);
    } else {
      pass('app.config.ts contains no council name, slug, bundle identifier, colour or API address — every one of them comes from the manifest.');
    }
  }
}

/* =============================================================================
 * 4. The PWA export cannot move
 *
 * Only `name` and `extra` reach the exported web bundle: `name` becomes the
 * <title> in dist/index.html and `extra` is compiled into the JavaScript. So the
 * DEMO resolution is pinned exactly. If a native feature needs a new value, it
 * goes in `extra` ONLY for the councils that have it — which is what
 * resolve.cjs's conditional keys are for — and this assertion is what says so.
 * ===========================================================================*/
console.log('\n  The exported PWA is unchanged');
{
  const EXPECTED_EXTRA = { apiUrl: 'http://localhost:3000', councilCode: 'DEMO', brandColour: '', councilName: '' };
  let cfg = null;
  try { cfg = councils.expoConfig(councils.DEFAULT_CODE, {}); } catch (e) { fail(`Resolving the default Expo config threw: ${e.message}`); }
  if (cfg) {
    const identity = [
      /* The product is iConciergeCRM (3 November 2026). The NAME is what a person
         reads, so it changed; the slug, scheme and bundle identifiers are what
         every existing installation identifies itself by, so they did not. */
      ['name', 'iConciergeCRM'], ['slug', 'lgerp-resident'], ['scheme', 'lgerp'],
      ['version', '0.1.0'], ['orientation', 'portrait'], ['userInterfaceStyle', 'light'],
      ['primaryColor', '#0b5e56'],
    ];
    const wrong = identity.filter(([k, v]) => cfg[k] !== v).map(([k, v]) => `${k} is ${JSON.stringify(cfg[k])}, was ${JSON.stringify(v)}`);
    if (cfg.ios.bundleIdentifier !== 'au.gov.lgerp.resident') wrong.push(`ios.bundleIdentifier is ${cfg.ios.bundleIdentifier}`);
    if (cfg.android.package !== 'au.gov.lgerp.resident') wrong.push(`android.package is ${cfg.android.package}`);
    if (cfg.splash.backgroundColor !== '#0b5e56') wrong.push(`splash.backgroundColor is ${cfg.splash.backgroundColor}`);
    if (cfg.android.adaptiveIcon.backgroundColor !== '#0b5e56') wrong.push(`android.adaptiveIcon.backgroundColor is ${cfg.android.adaptiveIcon.backgroundColor}`);
    if (wrong.length) {
      fail(`The default build's identity has changed: ${wrong.join('; ')}. \`name\` becomes the <title> of the exported dist/index.html, so changing it changes a shipped artefact; the rest is what every existing installation identifies itself as.`);
    } else {
      pass('The default build still resolves to exactly the identity the shipped PWA was exported with.');
    }

    const keys = Object.keys(cfg.extra).sort();
    const expectKeys = Object.keys(EXPECTED_EXTRA).sort();
    const badValues = expectKeys.filter((k) => cfg.extra[k] !== EXPECTED_EXTRA[k]);
    if (keys.join(',') !== expectKeys.join(',')) {
      fail(`The default build's \`extra\` is now { ${keys.join(', ')} } rather than { ${expectKeys.join(', ')} }. \`extra\` is compiled INTO the JavaScript bundle, so any key added here changes apps/mobile/dist for every council — including the two suites that assert what that folder contains. A value only a native build needs must be added conditionally, the way configUrl and support are.`);
    } else if (badValues.length) {
      fail(`The default build's \`extra\` values have changed: ${badValues.map((k) => `${k} is ${JSON.stringify(cfg.extra[k])}, was ${JSON.stringify(EXPECTED_EXTRA[k])}`).join('; ')}. Same reason: this object is compiled into the shipped bundle.`);
    } else {
      pass('`extra` — the only part of the config compiled into the web bundle — is byte-for-byte the four values the shipped PWA has.');
    }

    // The product's own colour is baked as '' rather than as itself, precisely so
    // that this stays true. Assert the rule, not just its result.
    const other = councils.list().find((c) => c !== councils.DEFAULT_CODE);
    if (other) {
      const o = councils.expoConfig(other, {});
      if (o.extra.brandColour !== councils.readManifest(other).brand.colour) {
        fail(`A real council's colour is not being baked into its native build (${other} got ${JSON.stringify(o.extra.brandColour)}). A native binary has no static server to inject one, so this is the only place their colour can come from.`);
      } else {
        pass('A real council\'s colour IS baked into their native build, while the product\'s own colour is left empty so the web bundle does not move.');
      }
    }
  }

  // The generated assets must never be written into dist, which expo rewrites.
  const distDir = path.join(MOBILE, 'dist');
  const strays = Object.values(councils.ASSET_FILES).filter((n) => fs.existsSync(path.join(distDir, n)));
  if (strays.length) {
    fail(`Generated native assets have been written into apps/mobile/dist (${strays.join(', ')}). That folder is the shipped PWA and \`expo export\` rewrites it wholesale; anything else in there is both one export away from vanishing and a change to a delivered artefact.`);
  } else if (!councils.BUILD_DIR.startsWith(MOBILE) || councils.BUILD_DIR.includes(`${path.sep}dist`)) {
    fail(`The native asset output directory is ${councils.BUILD_DIR}, which is not a build folder of its own.`);
  } else {
    pass('Native assets are generated into apps/mobile/native-build, outside the exported PWA.');
  }

  // …and must not travel in the delivered zip: they are build inputs for BTC,
  // several megabytes of them, and a council has no use for another council's icon.
  const ignore = read(path.join(MOBILE, '.gitignore'));
  const pkg = read(path.join(ROOT, 'package.sh'));
  if (!/^native-build\/?$/m.test(ignore)) {
    fail('apps/mobile/.gitignore does not ignore native-build/. It is generated output — icons for every council — and it does not belong in the repository.');
  } else if (!/apps\/mobile\/native-build/.test(pkg)) {
    fail('package.sh does not exclude apps/mobile/native-build. Every council\'s icons would ship inside every council\'s LGERP.zip.');
  } else {
    pass('The generated native assets are ignored by git and excluded from the delivered package.');
  }

  /* ===========================================================================
   * AND THE SHIPPED BUNDLE NAMES NO PATH FROM THE MACHINE THAT BUILT IT.
   *
   * The Expo config is compiled into the exported JavaScript, so whatever is in
   * it travels to the council. While the per-council icons were handed to the
   * config as ABSOLUTE paths, the resident PWA shipped with
   *
   *     "icon":"/root/lgerp/apps/mobile/native-build/DEMO/assets/icon.png"
   *
   * inside it: the supplier's directory layout, in a file served to the public,
   * pointing at something that cannot exist on the council's PC. It also broke
   * the package check that guards the app's own assets, because the tail of that
   * path is indistinguishable from an exported asset reference, so the build was
   * refused over three files that were never needed.
   *
   * Checked against the export rather than against the config, because the
   * export is the thing that ships. See councils/resolve.cjs.
   * ========================================================================= */
  const bundle = (() => {
    const dir = path.join(MOBILE, 'dist', '_expo', 'static', 'js', 'web');
    try {
      const f = fs.readdirSync(dir).filter((n) => n.endsWith('.js')).sort()[0];
      return f ? read(path.join(dir, f)) : null;
    } catch { return null; }
  })();
  if (!bundle) {
    // Not a failure: a tree that has never been exported has nothing to check.
    pass('No exported resident bundle in this tree, so there is nothing shipped to read paths out of.');
  } else {
    const leaked = [...new Set(
      (bundle.match(/(?:\/(?:root|home|Users|builds?)|[A-Za-z]:\\\\?)[^"'`\\\s,;)}\]]{6,80}/g) || [])
        .filter((s) => /lgerp|native-build|node_modules\//i.test(s)))].slice(0, 5);
    if (leaked.length) {
      fail(`The exported resident bundle names absolute paths from the machine that built it: ${leaked.join(', ')}. The Expo config is compiled into that bundle and the bundle is served to the public, so a path in it is both a dead reference on the council's PC and a description of the supplier's build machine. Hand the config relative paths (councils/resolve.cjs).`);
    } else {
      pass('The exported resident bundle names no absolute path from the machine that built it.');
    }
  }
}

/* =============================================================================
 * 5. The assets themselves — properties of the pixels
 * ===========================================================================*/
console.log('\n  Generated native assets');
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-native-'));
  try {
    const withLogo = councils.list().find((c) => (councils.readManifest(c).brand.logo || '').trim());
    const withoutLogo = councils.list().find((c) => c !== councils.DEFAULT_CODE && !(councils.readManifest(c).brand.logo || '').trim());
    if (!withLogo || !withoutLogo) {
      fail('There is no longer both a council with a supplied logo and a council with only a colour among the manifests. Both paths through the asset generator need one, or half of it is never exercised.');
    } else {
      const A = makeAssets.generate(withLogo, path.join(tmp, withLogo));
      const B = makeAssets.generate(withoutLogo, path.join(tmp, withoutLogo));
      const load = (r, name) => png.decodePng(fs.readFileSync(path.join(r.outDir, name)));

      // (a) every file is the size the stores ask for.
      const sizes = [['icon.png', 1024], ['adaptive-icon.png', 1024], ['splash.png', 1024], ['notification-icon.png', 96]];
      const wrong = [];
      for (const r of [A, B]) {
        for (const [name, n] of sizes) {
          const i = load(r, name);
          if (i.width !== n || i.height !== n) wrong.push(`${r.stamp.council}/${name} is ${i.width}x${i.height}, expected ${n}x${n}`);
        }
      }
      if (wrong.length) fail(`Generated assets are not the sizes the platforms expect: ${wrong.join('; ')}.`);
      else pass('Every generated asset is the size iOS and Android ask for (1024 sources, a 96px notification icon).');

      // (b) the iOS icon has NO alpha. App Store Connect rejects one that has.
      const iosAlpha = [A, B].filter((r) => png.hasAlpha(load(r, 'icon.png').rgba)).map((r) => r.stamp.council);
      if (iosAlpha.length) {
        fail(`${iosAlpha.join(' and ')}: icon.png carries an alpha channel. App Store Connect refuses an app icon with transparency — and it refuses it AFTER the upload, by email, hours later. It must be flattened onto the brand colour.`);
      } else {
        pass('The iOS icon is fully opaque, so App Store Connect will accept it.');
      }

      // (c) the adaptive foreground and the splash are transparent at the edges.
      //     A tile baked into either is a square inside the launcher's circle and
      //     a square in the middle of the launch screen.
      const opaqueLayer = [];
      for (const r of [A, B]) {
        for (const name of ['adaptive-icon.png', 'splash.png']) {
          const i = load(r, name);
          const corner = (x, y) => i.rgba[(y * i.width + x) * 4 + 3];
          if (corner(0, 0) !== 0 || corner(i.width - 1, 0) !== 0 || corner(0, i.height - 1) !== 0 || corner(i.width - 1, i.height - 1) !== 0) {
            opaqueLayer.push(`${r.stamp.council}/${name}`);
          }
        }
      }
      if (opaqueLayer.length) {
        fail(`${opaqueLayer.join(', ')} has opaque corners. The Android adaptive icon's foreground sits OVER a background layer the launcher animates separately, and the splash image sits over a full-screen field of the brand colour — a layer that paints its own tile shows as a visible square in both.`);
      } else {
        pass('The Android adaptive foreground and the splash are transparent outside the mark, so neither paints a square of its own.');
      }

      // (d) the mark stays inside Android's safe zone. Android guarantees only
      //     the centre 66% of an adaptive icon survives the launcher's mask.
      const outside = [];
      for (const r of [A, B]) {
        const i = load(r, 'adaptive-icon.png');
        const lo = Math.floor(i.width * 0.17), hi = Math.ceil(i.width * 0.83);   // the outer 17% on each side
        let bleed = 0;
        for (let y = 0; y < i.height; y++) {
          for (let x = 0; x < i.width; x++) {
            if (x >= lo && x < hi && y >= lo && y < hi) continue;
            if (i.rgba[(y * i.width + x) * 4 + 3] > 8) bleed++;
          }
        }
        if (bleed) outside.push(`${r.stamp.council} (${bleed} px)`);
      }
      if (outside.length) {
        fail(`The adaptive icon's mark reaches outside Android's centre-66% safe zone: ${outside.join(', ')}. Every launcher that is not a plain square crops it, and the one device it looks right on is the one it was checked on.`);
      } else {
        pass('The adaptive icon\'s mark sits entirely inside Android\'s centre-66% safe zone, so no launcher shape can crop it.');
      }

      // (e) a supplied logo is actually USED, and a colour-only council gets the
      //     product mark in THEIR colour rather than the supplier's teal.
      const logoIcon = fs.readFileSync(path.join(A.outDir, 'adaptive-icon.png'));
      const genIcon = fs.readFileSync(path.join(B.outDir, 'adaptive-icon.png'));
      const genMark = icons.renderRgba(1024, { brand: [255, 255, 255], radiusFrac: 0, markFrac: makeAssets.MARK.adaptive, tile: false });
      const sameAsGenerated = Buffer.compare(png.decodePng(logoIcon).rgba, genMark) === 0;
      if (sameAsGenerated) {
        fail(`${withLogo} supplied a logo (${councils.readManifest(withLogo).brand.logo}) and the generated adaptive icon is still the product's own mark. A council that sends artwork and gets the supplier's mark back has not been branded.`);
      } else if (Buffer.compare(png.decodePng(genIcon).rgba, genMark) !== 0) {
        fail(`${withoutLogo} supplied no logo, so its adaptive foreground should be exactly the product mark drawn on transparency, and it is not. Something else is being composited into it.`);
      } else {
        pass(`A council who supplied a logo gets THEIR logo (${withLogo}); a council who supplied only a colour gets the product's mark, drawn on their colour (${withoutLogo}).`);
      }

      // (f) the tile colour on the iOS icon is the council's, not the product's.
      const wrongTile = [];
      for (const r of [A, B]) {
        const i = load(r, 'icon.png');
        const [cr, cg, cb] = councils.parseHex(r.stamp.brandColour);
        const o = (4 * i.width + 4) * 4;                        // a pixel in the margin
        if (i.rgba[o] !== cr || i.rgba[o + 1] !== cg || i.rgba[o + 2] !== cb) {
          wrongTile.push(`${r.stamp.council} icon.png is rgb(${i.rgba[o]},${i.rgba[o + 1]},${i.rgba[o + 2]}) where ${r.stamp.brandColour} was expected`);
        }
      }
      if (wrongTile.length) fail(`The icon is not in the council's colour: ${wrongTile.join('; ')}.`);
      else pass('Each council\'s icon is filled with that council\'s own colour, taken from their manifest.');

      // (g) the notification silhouette is WHITE. Android repaints every
      //     non-transparent pixel of a small icon in the system's tint colour,
      //     so the only thing that survives is the shape. But a mark drawn in
      //     the council's colour still reads as correct in a file browser and
      //     as a white blob on the phone, which is why this is checked on the
      //     pixels rather than on the code that draws them.
      const tinted = [];
      for (const r of [A, B]) {
        const i = load(r, 'notification-icon.png');
        let ink = 0, offWhite = 0;
        for (let p = 0; p < i.width * i.height; p++) {
          if (i.rgba[p * 4 + 3] < 8) continue;
          ink++;
          if (i.rgba[p * 4] !== 255 || i.rgba[p * 4 + 1] !== 255 || i.rgba[p * 4 + 2] !== 255) offWhite++;
        }
        if (!ink) tinted.push(`${r.stamp.council}/notification-icon.png is entirely transparent`);
        else if (offWhite) tinted.push(`${r.stamp.council}/notification-icon.png has ${offWhite} non-white pixel(s)`);
      }
      if (tinted.length) {
        fail(`The Android notification icon is not a white silhouette: ${tinted.join('; ')}. Android paints every non-transparent pixel in the system tint regardless of its colour, so anything that is not a white mark on transparency comes out as the well-known white blob in the status bar, on every notice the council sends, on every Android handset.`);
      } else {
        pass('The Android notification icon is a white mark on transparency, which is the only thing Android will not turn into a blob.');
      }

      // (h) the record of what these were cut from travels with them.
      if (!fs.existsSync(path.join(A.outDir, 'assets.json'))) {
        fail('The generator no longer writes assets.json beside the icons. A folder of PNGs on somebody\'s disk then cannot answer "which council, which colour, which logo" — which is the question asked when an icon looks wrong.');
      } else {
        pass('Each generated set carries an assets.json saying which council, which colour and which source it was cut from.');
      }
    }
  } catch (e) {
    fail(`Generating the native assets threw: ${e.message}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/* =============================================================================
 * 6. The PWA icon renderer is unchanged by all of this
 *
 * pwa/icon-render.cjs gained a mark-only mode and a non-square PNG encoder for
 * the native set. Both are additions, and both are on a path the web icons do
 * not take — but "should not have changed anything" is exactly the claim that
 * needs a number against it. These hashes were taken from the renderer BEFORE
 * the native work began.
 * ===========================================================================*/
console.log('\n  The shipped PWA icons are byte-for-byte unchanged');
{
  const crypto = require('crypto');
  const h = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);
  const PINNED = {
    'icon-192.png': 'ef19268fb72da4dd',
    'icon-512.png': '28f81dea8ed69fa4',
    'icon-maskable-192.png': '58542e1cc5f6e9f4',
    'icon-maskable-512.png': 'a60dd1f7562abde1',
    'apple-touch-icon-180.png': '22ec7a4def4df5d0',
    'favicon-32.png': '353ded18d9db4417',
  };
  const moved = Object.entries(PINNED)
    .filter(([name, want]) => h(icons.renderPng(name, councils.DEFAULT_BRAND)) !== want)
    .map(([name]) => name);
  const icoMoved = h(icons.renderIco(councils.DEFAULT_BRAND)) !== '45f50ffc96c554e3';
  if (moved.length || icoMoved) {
    fail(`The PWA icon renderer's output has changed: ${[...moved, icoMoved ? 'favicon.ico' : ''].filter(Boolean).join(', ')}. serve.cjs renders these in memory on every resident's first request, so a change here changes the icon on every installed resident app — deliberately or not.`);
  } else {
    pass('Every icon serve.cjs renders for the PWA is byte-for-byte what it was before the native asset work.');
  }
}

/* =============================================================================
 * 7. The copied brand constants have not drifted from brand.ts
 * ===========================================================================*/
console.log('\n  The brand constants are still the product\'s');
{
  const brandTs = read(path.join(MOBILE, 'src/brand.ts'));
  const def = (brandTs.match(/DEFAULT_BRAND\s*=\s*'(#[0-9a-fA-F]{6})'/) || [])[1];
  const lum = (brandTs.match(/MAX_BRAND_LUMINANCE\s*=\s*([0-9.]+)/) || [])[1];
  if (!def || !lum) {
    fail('Could not read DEFAULT_BRAND / MAX_BRAND_LUMINANCE out of apps/mobile/src/brand.ts — has its shape changed?');
  } else if (def !== councils.DEFAULT_BRAND || Number(lum) !== councils.MAX_BRAND_LUMINANCE) {
    fail(`councils/resolve.cjs copies DEFAULT_BRAND=${councils.DEFAULT_BRAND} and MAX_BRAND_LUMINANCE=${councils.MAX_BRAND_LUMINANCE}; brand.ts now says ${def} and ${lum}. The copy is what the manifest validator judges a council's colour against, so a drift means the build accepts a colour the product will not render — or refuses one it would.`);
  } else {
    pass('The colour constants the manifest validator uses still match src/brand.ts.');
  }
}

/* =============================================================================
 * 8. The build profiles are generated, not hand-maintained
 * ===========================================================================*/
console.log('\n  Build profiles');
{
  const easPath = buildTool.EAS_JSON;
  const onDisk = read(easPath);
  if (!onDisk) {
    fail('apps/mobile/eas.json is missing. `eas build` reads its profiles from it, and each council\'s profile is what names that council on Expo\'s build worker — where this shell\'s environment does not exist. Run: node councils/build.cjs eas');
  } else if (onDisk !== buildTool.easText()) {
    fail('apps/mobile/eas.json no longer matches the manifests it is generated from. A profile that has drifted is a cloud build that comes out as the wrong council — with the right name in the log and the wrong app in the store. Run: node councils/build.cjs eas');
  } else {
    const json = JSON.parse(onDisk);
    const store = councils.list().filter((c) => councils.readManifest(c).distribution === 'store');
    const missing = store.filter((c) => !json.build[`production-${c.toLowerCase()}`]);
    const unnamed = store.filter((c) => (json.build[`production-${c.toLowerCase()}`] || {}).env?.LGERP_COUNCIL_APP !== c);
    if (missing.length) fail(`eas.json has no build profile for ${missing.join(', ')}.`);
    else if (unnamed.length) fail(`The build profile for ${unnamed.join(', ')} does not set LGERP_COUNCIL_APP. Expo evaluates app.config.ts on its own worker, so a profile that does not name its council builds the DEMO app under that council's name.`);
    else pass(`eas.json is generated from the manifests and carries a profile naming each of the ${store.length} store council(s).`);
  }
}

/* =============================================================================
 * 8b. AND IT DOES NOT CLAIM A CAPABILITY NOTHING IMPLEMENTS
 *
 * eas.json carried `developmentClient: true` and a `channel` on every profile
 * before either package was installed. The first fails a cloud build with an
 * error about a missing module, which is at least loud. The second is the one
 * that matters: a build with a channel and no `expo-updates` SUCCEEDS, the
 * channel is recorded, and nothing is ever delivered through it — so the file
 * reads as though a JavaScript fix could reach an installed app without a store
 * release, and it cannot.
 *
 * Checked in BOTH directions, because a check that only asserts absence goes
 * green on the day somebody installs the package and forgets to regenerate.
 * ===========================================================================*/
{
  const json = JSON.parse(read(buildTool.EAS_JSON) || '{}');
  /* `development` is the product's own build of DEMO and is excluded from the
     channel expectation on both sides: it is not a council, nothing is ever
     published to it, and an update channel there would mean nothing. */
  const profiles = Object.entries(json.build || {}).filter(([n]) => n !== 'development');
  const hasUpdates = buildTool.haveDependency('expo-updates');
  const hasDevClient = buildTool.haveDependency('expo-dev-client');
  const channelled = profiles.filter(([, p]) => p.channel).map(([n]) => n);
  const devClient = Object.entries(json.build || {}).filter(([, p]) => p.developmentClient).map(([n]) => n);

  if (!profiles.length) {
    fail('eas.json carries no build profiles at all, so the two checks below would pass by measuring nothing.');
  } else if (hasUpdates && channelled.length !== profiles.length) {
    fail(`expo-updates is installed but ${profiles.length - channelled.length} build profile(s) carry no update channel, so a fix published to a channel would reach some councils and not others. Run: node councils/build.cjs eas`);
  } else if (!hasUpdates && channelled.length) {
    fail(`eas.json names an EAS Update channel on ${channelled.join(', ')} and expo-updates is not installed. The build would succeed and the channel would be inert, which reads as "a JavaScript fix can reach an installed app" and is not true. Run: node councils/build.cjs eas — or install expo-updates, having first settled where updates are served from (NATIVE-RELEASE.md).`);
  } else if (hasDevClient !== (devClient.length > 0)) {
    fail(`eas.json ${devClient.length ? 'asks for' : 'does not ask for'} a development client while expo-dev-client is ${hasDevClient ? '' : 'not '}installed. Run: node councils/build.cjs eas`);
  } else {
    pass(`eas.json claims only what is installed: ${hasUpdates ? 'an update channel on every profile' : 'no update channel'}, ${hasDevClient ? 'a development client' : 'no development client'}.`);
  }

  /* AND THE GENERATOR CAN STILL PRODUCE THE KEYS. The check above is an
     absence, and an absence also holds on the day the conditional breaks and
     the keys can never be emitted at all. So the generator is run against a
     probe that says yes to everything, and has to produce them. */
  const fake = buildTool.easJson(undefined, () => true);
  const fakeNames = Object.keys((fake || {}).build || {}).filter((n) => n !== 'development');
  if (!fakeNames.length) {
    fail('The eas.json generator produced no council profiles when asked to pretend every package is installed.');
  } else if (!fakeNames.every((n) => fake.build[n].channel) || !fake.build.development.developmentClient) {
    fail('With every package reported as installed, the generator still does not emit an update channel on each profile and a development client. The check above would then pass because the keys can no longer be produced at all, rather than because they are correctly absent.');
  } else {
    pass('…and the generator does emit both the moment the packages are there, so the check above is about what is installed rather than about a conditional that has stopped working.');
  }

  /* ---- AND A RELEASE REFUSES RATHER THAN FAILING HALFWAY ------------------
   *
   * `validate` asks whether a manifest is well formed, and a worked example
   * with no store accounts in it passes that and should. `release` asks a
   * different question — will these two commands run — and both of them are
   * `--non-interactive`, which is the only sane way to cut four councils in a
   * row. In that mode a missing account id is not a prompt somebody answers, it
   * is an exit in the middle of a batch, after the first council has already
   * been uploaded. */
  const reqs = buildTool.RELEASE_REQUIREMENTS || [];
  const names = reqs.map(([f]) => f);
  const wanted = ['expoOwner', 'easProjectId', 'appleTeamId', 'appStoreConnectAppId', 'googlePlayServiceAccountKeyPath'];
  const notChecked = wanted.filter((w) => !names.includes(w));
  const storeOne = councils.list().find((c) => councils.readManifest(c).distribution === 'store');
  const gaps = storeOne ? buildTool.releaseGaps(storeOne) : [];
  const silent = reqs.filter(([, cmd, why]) => !cmd || !why || why.length < 40).map(([f]) => f);
  if (notChecked.length) {
    fail(`A release does not check for ${notChecked.join(', ')} before running. Each one is an id \`eas\` cannot prompt for in non-interactive mode, so a batch of four councils stops on the one that is missing it, having already uploaded the ones before it.`);
  } else if (silent.length) {
    fail(`The release requirement(s) ${silent.join(', ')} do not name the command that fails and what the field is for. "easProjectId is required" tells somebody what to type and not what it is.`);
  } else if (storeOne && !gaps.length && !wanted.every((w) => String((councils.readManifest(storeOne).store || {})[w] || '').trim())) {
    fail(`releaseGaps() reports nothing for ${storeOne} while its manifest is missing at least one of the five. The check is not reading the manifest.`);
  } else {
    pass(`A release checks all ${names.length} store account ids first and says which command each one is for — ${storeOne}: ${gaps.length ? `${gaps.length} still to fill in` : 'ready'}.`);
  }
}

/* =============================================================================
 * 8c. WHAT THE PHONE ASKS THE RESIDENT, AND WHAT THE STORES ASK US
 *
 * These are the fields that are worth nothing to the PWA and stop a store build
 * dead, and every one of them was missing.
 *
 * THE CAMERA IS THE SERIOUS ONE. The first thing a resident does in this app is
 * photograph a pothole, and on iOS calling the camera with no usage string in
 * Info.plist does not fail politely — the system kills the process. The app
 * would install, sign in, and crash on the one action it exists for.
 * ===========================================================================*/
console.log('\n  What the phone asks the resident, and what the stores ask us');
{
  const storeCodes = councils.list().filter((c) => councils.readManifest(c).distribution === 'store');
  const code = storeCodes[0] || 'DEMO';
  const cfg = councils.expoConfig(code, {});
  const plist = (cfg.ios || {}).infoPlist || {};
  const picker = (cfg.plugins || []).find((p) => Array.isArray(p) && p[0] === 'expo-image-picker');
  const uses = strip(read(path.join(MOBILE, 'src/util/image.ts')) || '');
  const wantsCamera = /launchCameraAsync/.test(uses);
  const wantsLibrary = /launchImageLibraryAsync/.test(uses);
  const councilName = councils.readManifest(code).council.name;

  /* WHAT iOS MUST BE TOLD IS DECIDED BY WHAT THE APP ACTUALLY DOES, rather than
     by a list written out here that would go stale the day somebody adds a
     picker to another screen. */
  const missing = [];
  if (wantsCamera && !plist.NSCameraUsageDescription) missing.push('NSCameraUsageDescription');
  if (wantsLibrary && !plist.NSPhotoLibraryUsageDescription) missing.push('NSPhotoLibraryUsageDescription');
  if (!wantsCamera && !wantsLibrary) {
    fail('src/util/image.ts no longer calls the camera or the photo library, or the scan has stopped matching. This section decides what iOS must be told from what the app actually does, so a scan that reads nothing makes every check below vacuous.');
  } else if (missing.length) {
    fail(`${code}'s iOS config is missing ${missing.join(' and ')}, and src/util/image.ts calls the API that needs it. iOS does not refuse that call, it terminates the process — so the app installs, signs in, and crashes on the one action it exists for, which App Review would find in the first minute.`);
  } else if (!picker) {
    fail('The expo-image-picker config plugin is not in the resolved config. The Info.plist keys above are what the config SAYS; the plugin is what prebuild acts on, and without it the generated project has neither.');
  } else if (picker[1].cameraPermission !== plist.NSCameraUsageDescription || picker[1].photosPermission !== plist.NSPhotoLibraryUsageDescription) {
    fail('The expo-image-picker plugin and the iOS infoPlist give DIFFERENT wording for the same two permissions. One value, two consumers — the way the notification icon is done — or the build and the config disagree about what the resident was told.');
  } else {
    pass('A store build asks for the camera and the photo library in words, through both the config and the plugin prebuild acts on.');
  }

  /* AND THE WORDS HAVE TO BE WORDS. Apple rejects a generic usage string under
     guideline 5.1.1, and a resident reading a system alert deserves to know who
     is asking and what becomes of the photo. */
  const generic = /^(this app|the app)\b/i;
  const bad = ['NSCameraUsageDescription', 'NSPhotoLibraryUsageDescription']
    .filter((k) => plist[k] && (plist[k].length < 40 || generic.test(plist[k]) || !plist[k].includes(councilName)));
  if (!councilName) {
    pass('(The probe build carries no council name, so the "names the council" half is not asserted against it.)');
  } else if (bad.length) {
    fail(`These usage strings are too short, start with "this app", or do not name ${councilName}: ${bad.join(', ')}. Apple rejects a generic string under 5.1.1, and a resident handing over their camera should be told which council is asking and what becomes of the photo.`);
  } else {
    pass(`…naming ${councilName}, saying what becomes of the photo, in strings a reviewer will accept.`);
  }

  /* THE MICROPHONE IS REFUSED. expo-image-picker writes
     NSMicrophoneUsageDescription by default because the same picker records
     video. This app records nothing, and an unexplained microphone key is a
     question at review and a row on the privacy label. */
  if (picker && picker[1].microphonePermission !== false) {
    fail('expo-image-picker is not told to drop the microphone permission. It writes NSMicrophoneUsageDescription by default, for the video recording this app never does — which is a question at App Review and a row on the App Store privacy label we would answer "no" to anyway.');
  } else if (plist.NSMicrophoneUsageDescription) {
    fail('The iOS config asks for the microphone. Nothing in this app records audio.');
  } else {
    pass('The microphone is refused explicitly, rather than arriving by default with the image picker.');
  }

  /* THE ENCRYPTION DECLARATION, said once in the build instead of by hand on
     every submission. */
  if (((cfg.ios || {}).config || {}).usesNonExemptEncryption !== false) {
    fail('ios.config.usesNonExemptEncryption is not declared false. Every submission to App Store Connect is then held until somebody answers the encryption question by hand. This app uses HTTPS and the platform keychain, which is the exempt case, so the answer is the same every time and belongs in the build.');
  } else {
    pass('The export-encryption question is answered in the build, so a submission is not held waiting for somebody to answer it again.');
  }

  /* ANDROID PERMISSIONS ARE AN ALLOW-LIST, and the legacy storage ones are
     refused. Android 13 replaced READ_EXTERNAL_STORAGE with READ_MEDIA_IMAGES,
     and asking for the old one now gets an app flagged rather than permitted. */
  const perms = (cfg.android || {}).permissions;
  const blocked = (cfg.android || {}).blockedPermissions || [];
  const needed = ['android.permission.CAMERA', 'android.permission.READ_MEDIA_IMAGES', 'android.permission.POST_NOTIFICATIONS'];
  const absent = needed.filter((p) => !(perms || []).includes(p));
  const legacy = ['android.permission.READ_EXTERNAL_STORAGE', 'android.permission.WRITE_EXTERNAL_STORAGE']
    .filter((p) => !blocked.includes(p));
  if (!Array.isArray(perms) || !perms.length) {
    fail('android.permissions is not an allow-list. Expo then requests the union of everything any installed module might want, and every extra one is a line in the Play Console Data Safety form and a sentence in the install dialog.');
  } else if (absent.length) {
    fail(`The Android allow-list is missing ${absent.join(', ')}, which this app uses. An allow-list that is too narrow is an app that cannot take a photo.`);
  } else if (legacy.length) {
    fail(`${legacy.join(' and ')} is not blocked. Android 13 replaced it with READ_MEDIA_IMAGES, and asking for the old one now gets an app flagged rather than permitted.`);
  } else {
    pass(`Android asks for exactly the ${perms.length} permissions this app uses, and the legacy storage ones the picker brings along are refused.`);
  }

  /* AND NONE OF IT REACHES THE WEB BUNDLE. `extra` is the only part of this
     config compiled into the JavaScript, and the exported PWA is a shipped
     artefact. */
  const demoExtra = Object.keys(councils.expoConfig('DEMO', {}).extra || {}).sort().join(',');
  if (demoExtra !== 'apiUrl,brandColour,councilCode,councilName') {
    fail(`The default build's \`extra\` is now "${demoExtra}". That object is the only part of the Expo config compiled into the JavaScript bundle, so a key added to it changes the exported PWA — a shipped artefact — even when its value means nothing on the web.`);
  } else {
    pass('None of the store configuration reaches `extra`, so the exported PWA is byte-for-byte what it was.');
  }
}

/* =============================================================================
 * 9. A store build cannot inherit a development override
 * ===========================================================================*/
console.log('\n  A store build cannot be pointed somewhere the manifest does not say');
{
  const src = strip(read(path.join(COUNCILS, 'build.cjs')));
  const guarded = ['LGERP_API_URL', 'LGERP_COUNCIL', 'LGERP_BRAND_COLOUR', 'LGERP_COUNCIL_NAME'].filter((v) => !buildTool.OVERRIDES.includes(v));
  if (guarded.length) {
    fail(`build.cjs no longer refuses a store build when ${guarded.join(', ')} is set. Those variables override the manifest, so the binary in the App Store would point somewhere the manifest does not say — and nobody finds out until residents cannot sign in.`);
  } else if (!/prepare.*release|release.*prepare/s.test(src) || !/return 2/.test(src)) {
    fail('build.cjs no longer stops on that check; it must refuse rather than warn.');
  } else {
    pass('`prepare` and `release` refuse to run while a development override is set in the environment.');
  }
}

/* =============================================================================
 * 10. Push: the native module, and the two things a build has to say about it
 *
 * A store build's whole justification is iOS push that works without a resident
 * finding Share → Add to Home Screen. Three things have to be true for that, and
 * all three are invisible in a finished binary:
 *
 *   * the NATIVE MODULE is compiled in. Without it the app installs, signs in,
 *     works, and silently never registers for a notification;
 *   * the NOTIFICATION ICON is configured. Without it Android falls back to the
 *     full-colour app icon and repaints it as a white blob in the status bar,
 *     on every notice, on every handset;
 *   * the APS-ENVIRONMENT is 'production'. Built with the plugin's default
 *     ('development') a store binary gets sandbox tokens, every send comes back
 *     BadDeviceToken, and the council's server prunes the registration as though
 *     the resident had uninstalled the app.
 *
 * None of the three shows up in a screenshot or a smoke test, and the last two
 * only show up months later as silence. So they are checked here.
 * ===========================================================================*/
/* =============================================================================
 * THE TWO STORES, AND THE DATES THEY STOPPED ACCEPTING OLDER BUILDS.
 *
 * ========================== WHY THIS IS A TEST ==============================
 *
 * An app in the App Store and on Google Play is the one part of this product a
 * council cannot fix by restarting a server. When a store raises its floor the
 * old binary keeps working on every phone that has it and CANNOT BE UPDATED, so
 * the failure is silent for months and then total: a council with a defect in
 * its resident app discovers it cannot ship the fix.
 *
 * Both floors moved in 2026:
 *
 *   GOOGLE PLAY. From 31 August 2026 a new app, and an update to an existing
 *   app, has to target Android 16 (API level 36). Eligible developers could
 *   request an extension to 1 November 2026. An app that has not been rebuilt
 *   since then cannot be updated at all; one targeting API 35 or lower also
 *   stops being offered to new users on recent Android versions.
 *
 *   APPLE. From 28 April 2026 anything uploaded to App Store Connect has to be
 *   built with Xcode 26 or later against an iOS 26 SDK.
 *
 * WHAT THIS SUITE CAN AND CANNOT CHECK. It cannot compile an .aab or an .ipa:
 * there is no Android SDK and no Xcode in this container, and there never will
 * be. What it CAN check is the thing that decides both of those outputs, which
 * is the Expo SDK the app is pinned to, because Expo fixes the Android target
 * API level and the Xcode image per SDK. SDK 56 is the first that builds Android
 * against API 36 and iOS with Xcode 26, so the floor this suite enforces is the
 * SDK version, and it enforces it as a MINIMUM rather than an equality: a later
 * SDK is a later Xcode and a later API level, and should not fail this. This app
 * is on SDK 58, which is ahead of the floor and stays on Android API 36.
 *
 * WHAT A MINIMUM CANNOT SEE, and the reason there are two more checks below it.
 * A later SDK is not free: it pins its own React Native, and sooner or later it
 * raises the iOS deployment target, which takes a generation of iPhones out of
 * the store listing without anything failing. So the React Native pairing is
 * asked of the installed SDK rather than typed, and the iOS floor is recorded
 * here and compared with the SDK's own podspec, so that moving it is a decision
 * somebody makes and writes down rather than a side effect of an upgrade.
 *
 * AND IT CHECKS THAT NOTHING OVERRIDES IT. An `image` pinned in eas.json wins
 * over the SDK's default, so a profile pinned to an old macOS image would be
 * rejected by Apple however new the SDK was. That is the one way this can be
 * quietly undone, so it is the other half of the check.
 * ===========================================================================*/
console.log('\n  The two stores, and the floors they raised in 2026');
{
  const pkgPath = path.join(MOBILE, 'package.json');
  let pkg = {};
  try { pkg = JSON.parse(read(pkgPath)); } catch { /* reported below */ }
  const deps = pkg.dependencies || {};
  const majorOf = (range) => {
    const m = String(range || '').match(/(\d+)\./);
    return m ? Number(m[1]) : null;
  };
  /* THE FLOOR, in one place. Raise this when a store raises its own, and the
     comment above says which store and which date. It is the STORE's figure and
     not the app's: the app is free to be ahead of it, and is. */
  const MIN_EXPO_SDK = 56;
  /* The last-resort React Native minor, used only when the installed Expo SDK
     cannot be read. The real pairing check below asks the SDK ITSELF, because a
     typed pair goes stale the moment the SDK moves and then quietly asserts last
     year's pairing against this year's build. */
  const MIN_RN_MINOR = 85;

  const expoMajor = majorOf(deps.expo);
  if (!deps.expo) {
    fail('apps/mobile/package.json does not declare expo at all, so there is no SDK to check the store floors against.');
  } else if (expoMajor === null) {
    fail(`Could not read an SDK major out of expo "${deps.expo}". This check reads the first number of the range, so a range it cannot parse is a check that silently stops working.`);
  } else if (expoMajor < MIN_EXPO_SDK) {
    fail(`apps/mobile is on Expo SDK ${expoMajor}. Google Play has required Android 16 (API 36) for new apps and for UPDATES since 31 August 2026, and Apple has required Xcode 26 with an iOS 26 SDK since 28 April 2026. Expo SDK ${MIN_EXPO_SDK} is the first that builds against both. On SDK ${expoMajor} a council's app cannot be updated in either store: the binary already installed keeps working, and a fix cannot be shipped. Upgrade with \`npx expo install expo@^${MIN_EXPO_SDK}.0.0 --fix\` from apps/mobile.`);
  } else {
    pass(`Expo SDK ${expoMajor} — at or above the ${MIN_EXPO_SDK} floor, so an Android build targets API 36 and an iOS build is cut with Xcode 26 or later. Both stores accept it.`);
  }

  const rnMinor = (() => {
    const m = String(deps['react-native'] || '').match(/0\.(\d+)/);
    return m ? Number(m[1]) : null;
  })();
  /* ---- THE PAIRING, ASKED OF THE SDK RATHER THAN TYPED HERE ---------------
   * The Expo package ships `bundledNativeModules.json`, which is the list the
   * SDK's own `expo install` resolves against: it is what THIS SDK is built
   * against, by definition, and it is on disk. So the check compares the React
   * Native pinned in package.json against the one the installed SDK bundles,
   * which keeps working across an SDK bump instead of asserting the pairing
   * that was current when this line was written. The typed floor above is only
   * the fallback for a tree with no node_modules. */
  const sdkBundled = (() => {
    try {
      return JSON.parse(read(path.join(MOBILE, 'node_modules', 'expo', 'bundledNativeModules.json')));
    } catch { return null; }
  })();
  const wantRn = sdkBundled && String(sdkBundled['react-native'] || '').match(/0\.(\d+)/);
  const wantRnMinor = wantRn ? Number(wantRn[1]) : null;
  if (rnMinor === null) {
    fail(`Could not read a React Native minor out of "${deps['react-native']}".`);
  } else if (wantRnMinor !== null && rnMinor !== wantRnMinor) {
    fail(`package.json pins react-native 0.${rnMinor} and the installed Expo SDK is built against 0.${wantRnMinor} (${sdkBundled['react-native']}). The pair has to move together: an Expo SDK compiled against one React Native and a package.json asking for another fails in the cloud build, minutes in, naming a Gradle or CocoaPods file rather than this one.`);
  } else if (wantRnMinor === null && rnMinor < MIN_RN_MINOR) {
    fail(`react-native 0.${rnMinor} is below the 0.${MIN_RN_MINOR} floor, and the installed Expo SDK could not be read to check the pairing properly. Run npm install in apps/mobile and try again.`);
  } else {
    pass(`react-native 0.${rnMinor}, which is exactly what the installed Expo SDK is built against.`);
  }

  /* ---- AND WHICH PHONES THAT COSTS, WHICH IS THE PART A RESIDENT NOTICES ---
   *
   * Every Expo SDK raises the iOS deployment target sooner or later, and the
   * day it does, a generation of iPhones can no longer install the council's
   * app. Nobody at the council chose that and nobody would be told: the build
   * succeeds, the stores accept it, and the only symptom is a resident on an
   * older phone being offered an update that will not install.
   *
   * So the floor is RECORDED here and read off the installed SDK's own podspec,
   * and this check fails when the SDK's figure is higher than the recorded one.
   * It is not a bug when it fires. It is the one moment somebody has to decide,
   * write the new number down, and say so in the delivery note. SDK 56 moved it
   * to 16.4 and SDK 58 leaves it there. */
  const IOS_FLOOR_ON_RECORD = 16.4;
  const podspecFloor = (() => {
    try {
      const m = read(path.join(MOBILE, 'node_modules', 'expo', 'Expo.podspec'))
        .match(/:ios\s*=>\s*'([0-9.]+)'/);
      return m ? Number(m[1]) : null;
    } catch { return null; }
  })();
  if (podspecFloor === null) {
    fail('Could not read the iOS deployment target out of the installed Expo podspec, so nothing here knows which phones this build leaves behind.');
  } else if (podspecFloor > IOS_FLOOR_ON_RECORD) {
    fail(`The installed Expo SDK builds against iOS ${podspecFloor} and the floor recorded in this suite is ${IOS_FLOOR_ON_RECORD}. That is a generation of iPhones that can no longer install the council's app, and it is a decision rather than a side effect: raise IOS_FLOOR_ON_RECORD, and say in the delivery note which phones it costs.`);
  } else {
    pass(`The native app installs on iOS ${podspecFloor} and later, which is the floor on record, so no phone has quietly dropped off.`);
  }

  /* ---- AND THE NEW ARCHITECTURE, which is no longer optional -------------- */
  // Expo SDK 54 was the last to support the old architecture. From SDK 55 there
  // is only the new one, so an app on 56 is on it whether or not anything says
  // so — and a leftover `newArchEnabled: false` would now be a build that fails
  // rather than a build that opts out.
  const resolvedCfg = (() => {
    try { return JSON.stringify(councils.expoConfig('DEMO', {})); } catch { return ''; }
  })();
  if (/"newArchEnabled"\s*:\s*false/.test(resolvedCfg)) {
    fail('The resolved Expo config still sets newArchEnabled: false. From SDK 55 there is no old architecture to fall back to, so this is not an opt-out any more: it is a build that fails.');
  } else {
    pass('Nothing opts the app out of the New Architecture, which from SDK 55 is the only one there is.');
  }

  /* ---- NOTHING IN eas.json PINS AN OLD BUILD IMAGE ----------------------- */
  let eas = {};
  try { eas = JSON.parse(read(path.join(MOBILE, 'eas.json'))); } catch { eas = {}; }
  const profiles = Object.entries((eas.build || {}));
  const pinnedOld = profiles.filter(([, p]) => {
    const img = String(((p || {}).ios || {}).image || '');
    if (!img || img === 'latest') return false;
    const m = img.match(/xcode-(\d+)/);
    return m ? Number(m[1]) < 26 : false;
  }).map(([n]) => n);
  if (!profiles.length) {
    fail('eas.json declares no build profiles, so there is nothing to cut a store build from.');
  } else if (pinnedOld.length) {
    fail(`These EAS build profiles pin an iOS image older than Xcode 26: ${pinnedOld.join(', ')}. A pinned image WINS over the SDK's own default, so these would be rejected by App Store Connect however new the Expo SDK is. Remove the pin and let the SDK choose, which is what Expo recommends from SDK 54 onwards.`);
  } else {
    pass(`None of the ${profiles.length} EAS build profiles pins an iOS image older than Xcode 26, so each one is cut with whatever the SDK's own default is.`);
  }

  /* ---- AND THE EAS CLI FLOOR IS NOT FROM THREE YEARS AGO ----------------- */
  const cliFloor = (() => {
    const m = String(((eas.cli || {}).version) || '').match(/(\d+)/);
    return m ? Number(m[1]) : null;
  })();
  if (cliFloor === null) {
    fail('eas.json sets no cli.version floor, so a build can be attempted with a CLI far older than this SDK.');
  } else if (cliFloor < 16) {
    fail(`eas.json asks for EAS CLI >= ${cliFloor}, which predates this Expo SDK by several years. The CLI is what uploads the binary and what reads this file, and an old one fails in ways that name neither.`);
  } else {
    pass(`eas.json requires EAS CLI >= ${cliFloor}, which is contemporary with this Expo SDK.`);
  }
}

console.log('\n  Push: the native module and the notification configuration');
{
  /* --- the dependency, and the version rule that picks it ------------------ */
  const pkgPath = path.join(MOBILE, 'package.json');
  let pkg = {};
  try { pkg = JSON.parse(read(pkgPath)); } catch { /* reported below */ }
  const declared = (pkg.dependencies || {})['expo-notifications'];
  let bundled = null;
  try { bundled = require(path.join(MOBILE, 'node_modules/expo/bundledNativeModules.json'))['expo-notifications']; } catch { bundled = null; }
  if (!declared) {
    fail('expo-notifications is not in apps/mobile/package.json. It is the only source of a device token, so without it src/startup/nativeNotifications.ts cannot register an adapter, util/nativePush.ts stays at `unsupported` for ever, and the per-council store builds exist for a feature they cannot perform. Add it with `npx expo install expo-notifications` from apps/mobile.');
  } else if (bundled && declared !== bundled) {
    fail(`apps/mobile declares expo-notifications ${declared}, but this Expo SDK is built against ${bundled}. \`npx expo install\` picks the matching version for a reason: a native module a version out from its SDK fails in the cloud build, several minutes in, with an error that names a Gradle or CocoaPods file rather than this one.`);
  } else if (!fs.existsSync(path.join(MOBILE, 'node_modules/expo-notifications/package.json'))) {
    fail('expo-notifications is declared but not installed in apps/mobile/node_modules. The bundle would be compiled against a package that is not there.');
  } else {
    pass(`expo-notifications ${declared} is declared and installed, and matches the version this Expo SDK is built against.`);
  }

  /* --- and build.cjs refuses a store build without it ---------------------- */
  // Proved by asking the real check, not by reading it: the promise in
  // nativePush.ts was that build.cjs would deal with this dependency, and for a
  // long time it did nothing of the kind.
  if (typeof buildTool.nativeDependencyProblems !== 'function') {
    fail('councils/build.cjs no longer exports nativeDependencyProblems. It is what `prepare` and `release` refuse a store build on, and it is exported so this suite can ask it rather than grep for it.');
  } else if (buildTool.nativeDependencyProblems().length) {
    fail(`build.cjs would refuse to prepare a store build right now: ${buildTool.nativeDependencyProblems().join(' ')}`);
  } else if (!(buildTool.NATIVE_DEPENDENCIES || []).some(([n]) => n === 'expo-notifications')) {
    fail('expo-notifications is no longer on build.cjs\'s list of modules a store build cannot be cut without. A binary that reaches the App Store without it installs, works, and never receives a notification, which is the entire reason that binary was cut.');
  } else {
    pass('`prepare` and `release` refuse to cut a store build without the native modules push depends on.');
  }

  /* --- the notification icon and tint reach the Expo config ---------------- */
  const store = councils.list().find((c) => councils.readManifest(c).distribution === 'store');
  if (!store) {
    fail('There is no store manifest to resolve, so none of the store-build push configuration was checked.');
  } else {
    const m = councils.readManifest(store);
    let cfg = null;
    try { cfg = councils.expoConfig(store, {}); } catch (e) { fail(`Resolving ${store}'s Expo config threw: ${e.message}`); }
    if (cfg) {
      const n = cfg.notification || {};
      const plugin = (cfg.plugins || []).find((p) => (Array.isArray(p) ? p[0] : p) === 'expo-notifications');
      const props = Array.isArray(plugin) ? (plugin[1] || {}) : {};
      if (!/notification-icon\.png$/.test(String(n.icon || ''))) {
        fail(`${store}'s Expo config has no notification icon (notification.icon = ${JSON.stringify(n.icon)}). make-assets.cjs has been generating a 96px white silhouette for every council since the asset set was written; unwired, Android falls back to the full-colour app icon and every notification the council sends shows as a white blob in the status bar.`);
      } else if (n.color !== m.brand.colour) {
        fail(`${store}'s notification tint is ${JSON.stringify(n.color)} rather than their brand colour ${m.brand.colour}. The tint is the only colour in an Android notification that is the council's, because the icon itself is reduced to a silhouette.`);
      } else if (!plugin) {
        fail(`${store}'s Expo config does not list the expo-notifications config plugin. The \`notification\` field alone is inert: the plugin is what copies the icon into the Android drawable set at every density, writes the tint as a colour resource, and sets the iOS aps-environment entitlement. Without it the field is a value nothing reads.`);
      } else if (props.mode !== 'production') {
        fail(`${store} is a store build and the expo-notifications plugin is set to mode ${JSON.stringify(props.mode)}. The plugin's default is 'development', which writes aps-environment=development into the binary, so every device token comes from Apple's SANDBOX service, every send to the production service returns BadDeviceToken, and the council's server prunes live registrations as though those residents had uninstalled the app. Nothing shows this at build time and nothing shows it at install time; it shows as silence.`);
      } else if (cfg.extra.pushEnvironment !== 'production') {
        fail(`${store}'s extra.pushEnvironment is ${JSON.stringify(cfg.extra.pushEnvironment)} rather than "production". It is the same decision as the plugin's mode, baked where the app can read it back (src/startup/nativeNotifications.ts), and it is what a registration tells the council's server the token belongs to. If the two can disagree, the field is worse than useless: it would confidently name the wrong one of Apple's two services.`);
      } else {
        pass(`${store} ships the generated notification silhouette, tinted in their own colour, with aps-environment=production baked and reported.`);
      }
    }
  }

  /* --- …and none of it moves the exported PWA ----------------------------- */
  // Section 4 pins DEMO's `extra` to four keys because `extra` is the only part
  // of this config compiled into the web bundle. pushEnvironment is keyed off
  // `distribution` rather than off the generated assets precisely so it can
  // never appear there, because DEMO is permanently 'internal'.
  let demoCfg = null;
  try { demoCfg = councils.expoConfig(councils.DEFAULT_CODE, {}); } catch { demoCfg = null; }
  if (demoCfg && 'pushEnvironment' in demoCfg.extra) {
    fail('The default build\'s `extra` has gained pushEnvironment. That object is compiled into apps/mobile/dist for every council, so a native-only value in it changes a shipped artefact. Key it off distribution, the way it was, not off anything that can become true for DEMO.');
  } else if (demoCfg) {
    pass('None of the push configuration reaches `extra` on the default build, so the exported PWA is untouched by it.');
  }
}

/* =============================================================================
 * 11. …and the resident can actually reach the switch.
 *
 * Everything in section 10 is about a binary being BUILT able to receive a
 * notification. None of it is about a resident being able to say yes.
 *
 * For the whole of the push work, `PushCard` on Notification Settings opened
 * with `if (Platform.OS !== 'web') return null;`. That was correct while
 * util/push.ts was Web Push and nothing else: there was no browser to talk
 * about and nothing behind the switch. The moment push.ts learned to delegate to
 * the native path it became the opposite: the token plumbing worked, the adapter
 * registered, the council's server was ready, and the ONE CONTROL that turns any
 * of it on rendered nothing at all on the only platform it applies to. Push is
 * the single thing a per-council binary buys over the PWA, and it would have
 * shipped unreachable, with every check in section 10 green.
 *
 * That defect is invisible in three separate ways: the card is drawn on the web
 * so a reviewer sees it, the guard reads as a deliberate, commented decision,
 * and nothing throws. Hence a check.
 *
 * The second half of this section is the constraint that made the guard look
 * like the safe option in the first place. `PushCard` is SHARED, so a sentence
 * about a device Settings screen written into it is compiled into the bundle
 * every council serves. The answer is the same platform extension the rest of
 * this work uses (util/pushCopy.ts, util/pushCopy.web.ts), and it is checked
 * here so the next person does not reach for a Platform.OS test, which resolves
 * at RUN time and would ship both sets of words everywhere.
 * ===========================================================================*/
console.log('\n  Push: the resident can turn it on');
{
  const SCREEN = path.join(MOBILE, 'src/screens/NotificationSettingsScreen.tsx');
  const screen = strip(read(SCREEN));
  const nativeCopyRaw = read(path.join(MOBILE, 'src/util/pushCopy.ts'));
  const webCopyRaw = read(path.join(MOBILE, 'src/util/pushCopy.web.ts'));
  const nativeCopy = strip(nativeCopyRaw);
  const webCopy = strip(webCopyRaw);

  /* --- 1. The card is not switched off on native ------------------------- */
  // Comment-stripped, because the source now EXPLAINS the guard it used to have
  // and a check reading the file as written would find its own subject described
  // in a comment and fail for ever. Anything that returns early on a platform
  // test is caught, not just the exact line that was there.
  const platformBail = /Platform\.OS\s*[!=]==\s*'web'[\s\S]{0,80}?return null/.test(screen)
    || /return null[\s\S]{0,40}?Platform\.OS\s*[!=]==\s*'web'/.test(screen);
  const usesCopy = /pushExplanation\s*\(/.test(screen) && /from '\.\.\/util\/pushCopy'/.test(screen);
  if (platformBail) {
    fail('NotificationSettingsScreen renders nothing for "Alerts on this device" on a native build again (a Platform.OS test returning null inside PushCard). util/push.ts delegates pushStatus/enablePush/disablePush to the native path, so the mechanism works and the CONTROL is missing: a resident on a store binary has no way anywhere in the app to turn alerts on, which is the one thing that binary exists for. Drop the guard and let util/pushCopy.ts carry the platform difference in the WORDING instead.');
  } else if (!usesCopy) {
    fail('PushCard no longer takes its wording from util/pushCopy.ts. That split is what lets the card render on both platforms without the store build\'s sentences (an operating-system permission, a device Settings screen) being compiled into the PWA every council serves. A Platform.OS test is not a substitute: it is decided at run time, so both sets of words would ship in both bundles.');
  } else {
    pass('"Alerts on this device" renders on a store build, with wording Metro resolves per platform.');
  }

  /* --- 2. Both halves of the platform extension exist and stay apart ------ */
  // The web half must not carry the native sentences and the native half must
  // not carry the browser's, because each is simply untrue on the other
  // platform: there is no service worker in a binary and no device Settings
  // screen for a web page.
  const nativeStateNames = (() => {
    const t = read(path.join(MOBILE, 'src/api/types.ts'));
    const m = t.match(/export type PushState\s*=\s*([^;]+);/);
    return m ? [...m[1].matchAll(/'([a-z]+)'/g)].map((x) => x[1]) : [];
  })();
  const missingNative = nativeStateNames.filter((s) => !new RegExp(`\\b${s}\\s*:`).test(nativeCopy));
  const missingWeb = nativeStateNames.filter((s) => !new RegExp(`\\b${s}\\s*:`).test(webCopy));
  const webTalksNative = /device settings|Open Settings/i.test(webCopy);
  const nativeTalksWeb = /browser|service worker|https/i.test(nativeCopy);
  if (!nativeCopyRaw || !webCopyRaw) {
    fail('apps/mobile/src/util/pushCopy.ts or its .web.ts sibling is gone. Both are required: with only one file Metro resolves it for BOTH platforms, so whichever set of sentences survives is wrong on the other one, and the native ones would be compiled into the exported PWA.');
  } else if (nativeStateNames.length !== 7) {
    fail(`Could not read the PushState union out of apps/mobile/src/api/types.ts (found ${nativeStateNames.length}: ${nativeStateNames.join(', ') || 'none'}). The copy tables are checked against it rather than against a list written here, so the check cannot drift from the type.`);
  } else if (missingNative.length || missingWeb.length) {
    fail(`A push state has no sentence (native: ${missingNative.join(', ') || 'none missing'}; web: ${missingWeb.join(', ') || 'none missing'}). Both tables are total on purpose: an unanswered state falls through to a default that says something untrue, on the one screen whose job is to say exactly what is happening and what the resident can do about it.`);
  } else if (webTalksNative || nativeTalksWeb) {
    fail(`The two copy tables have leaked into each other (web mentions device settings: ${webTalksNative}; native mentions a browser, a service worker or https: ${nativeTalksWeb}). Each platform's reasons do not exist on the other, and the whole point of the split is that neither bundle carries the other's words.`);
  } else {
    pass('Both halves of the push wording exist, answer every PushState, and keep the other platform\'s reasons out.');
  }

  /* --- 3. No switch is ever drawn that could not work --------------------- */
  // The honesty rule this screen is built on, and it matters MORE now than it
  // did: on a binary, `denied` means the operating system has recorded a refusal
  // and the app can never raise the prompt again. A switch there would be a
  // control that silently does nothing, for ever, with no way back.
  const toggleLine = (screen.match(/const canToggle\s*=([^;]+);/) || [])[1] || '';
  const allowsDead = /'unsupported'|'insecure'|'unavailable'|'denied'/.test(toggleLine);
  const deniedSaysSettings = /Open Settings, find this app/.test(nativeCopyRaw)
    && /can’t ask you again|can't ask you again/.test(nativeCopyRaw);
  const switchMatchesTheOthers = /accessibilityState=\{\{ checked: on, disabled: busy \}\}/.test(screen)
    && /\{\.\.\.switchTakesEnterToo\(/.test(screen);
  if (!toggleLine || allowsDead) {
    fail(`PushCard's canToggle no longer excludes the states a press cannot change (${toggleLine.trim() || 'not found'}). unsupported, insecure, unavailable and denied all mean no alert could arrive however the switch is set, so the card must show the sentence and no control. A switch that silently does nothing is the outcome this screen exists to prevent.`);
  } else if (!deniedSaysSettings) {
    fail('The native `denied` sentence no longer tells the resident to open their device settings, or no longer says the app cannot ask again. Both halves are the point: once iOS or Android has recorded a refusal there is no way back from code, so the only useful thing left to say is where the switch really lives.');
  } else if (!switchMatchesTheOthers) {
    fail('The "Alerts on this device" switch no longer carries accessibilityState and switchTakesEnterToo the way every other switch on this screen does. It is now drawn on native as well, where accessibilityState is the only thing that reports checked/disabled at all; on the web the same screen has twelve switches that answer to Enter as well as Space, and one that does not is WCAG 3.2.4 (AA).');
  } else {
    pass('No switch is drawn in a state it could not change, a resident who has refused at the OS level is told where to undo it, and the switch matches the others on the screen.');
  }
}

console.log(failures ? `\n❗  ${failures} issue(s) found — see above.` : '\n✅  Per-council native app check passed.');
process.exit(failures ? 1 : 0);
